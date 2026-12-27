import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJsonAnswer, schemaPrompt, classifyFailure, GUARD_TEXT } from './common.js';

/**
 * Moteur Gemini CLI (Google) en mode non interactif (`gemini -p … --output-format json`), connecté avec VOTRE compte Google
 * (« Login with Google » : quota gratuit de Google, vérifié dans le README du dépôt google-gemini/gemini-cli : 60 requêtes/minute
 * et 1 000 requêtes/jour pour un compte personnel). AUCUNE clé d'API : GEMINI_API_KEY, GOOGLE_API_KEY et Vertex AI sont retirés de
 * l'environnement et une configuration « clé d'API » ou « Vertex » de la CLI est REFUSÉE. Aucun jeton n'est lu (seule la présence du fichier de
 * connexion est testée). Vérifié sur la CLI 0.63 : sans connexion, sortie 41 « Manual authorization is required » ; le réglage `security.auth.selectedType`
 * de settings.json l'emporte sur les variables d'environnement, d'où sa lecture (le type seulement).
 */
/** Google a arrêté l'accès de Gemini CLI aux comptes personnels : erreur côté serveur, que ni la connexion ni un nouvel essai ne règlent. */
export const GEMINI_INELIGIBLE = 'Google n’accepte plus Gemini CLI avec un compte Google personnel (« Gemini Code Assist for individuals » est arrêté ; Google renvoie vers Antigravity). Alternatives : une clé d’API Google AI Studio (fiche Gemini → Clé d’API, quota gratuit), une licence Code Assist payante / Google Workspace, ou un autre fournisseur.';
export const isIneligible = (text) => /IneligibleTierError|no longer supported for Gemini Code Assist/i.test(String(text ?? ''));

export class GeminiUnavailableError extends Error {
  unavailable = true;
}

const FORBIDDEN = /^(GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENAI_USE_VERTEXAI|GOOGLE_GENAI_USE_GCA|GOOGLE_CLOUD_LOCATION|ANTHROPIC_|OPENAI_|CODEX_API_KEY)/;
/** Environnement du sous-processus : sans clé d'API, avec « Login with Google » imposé. */
export function scrubGeminiEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!FORBIDDEN.test(k) && v !== undefined) out[k] = v;
  out.GOOGLE_GENAI_USE_GCA = 'true';
  out.NO_BROWSER = 'true'; // jamais d'ouverture de navigateur en arrière-plan
  return out;
}

const API_TYPES = new Set(['gemini-api-key', 'vertex-ai', 'USE_GEMINI', 'USE_VERTEX_AI']);

export function geminiHome(env = process.env) {
  return path.join(env.GEMINI_CLI_HOME || os.homedir(), '.gemini');
}

/** Détection synchrone : binaire présent ? connecté avec un compte Google (accepté) ou configuré avec une clé d'API / Vertex (refusé) ? */
export function detectGemini({ bin = 'gemini', env = process.env, spawnSyncImpl = spawnSync, fsImpl = fs } = {}) {
  const v = spawnSyncImpl(bin, ['--version'], { env: scrubGeminiEnv(env), encoding: 'utf8', timeout: 20000 });
  if (v.error || v.status !== 0) return { state: 'missing', reason: `Gemini CLI introuvable (« ${bin} ») : npm install -g @google/gemini-cli, puis lancez « gemini » et choisissez « Login with Google »` };
  const version = String(v.stdout).trim().split('\n')[0];
  const dir = geminiHome(env);
  let type = null;
  try {
    const s = JSON.parse(fsImpl.readFileSync(path.join(dir, 'settings.json'), 'utf8'));
    type = s?.security?.auth?.selectedType ?? s?.selectedAuthType ?? null;
  } catch {
    /* pas de réglages */
  }
  if (type && API_TYPES.has(type)) {
    return { state: 'refused', version, authMethod: type, reason: `Gemini CLI est configuré avec « ${type} » (clé d’API / Vertex, facturation à l’usage) : refusé. Lancez « gemini », tapez /auth et choisissez « Login with Google », ou supprimez ce réglage dans ~/.gemini/settings.json` };
  }
  if (!fsImpl.existsSync(path.join(dir, 'oauth_creds.json'))) {
    return { state: 'not-logged-in', version, reason: 'Gemini CLI n’est pas connecté : bouton « Se connecter (navigateur) » (page web IA) ou menu IA → Fournisseurs → Gemini (compte Google, quota gratuit)' };
  }
  return { state: 'ready', version, authMethod: 'google' };
}

/**
 * @param {object} ai      config.ai (geminiBin, geminiModel, timeoutMs)
 * @param {object} deps    { runner, detect, env }
 */
export function createGeminiEngine(ai, { runner, detect = detectGemini, env = process.env, markerFile = null } = {}) {
  const bin = ai.geminiBin || 'gemini';
  let detection = null;
  let tripped = null;
  const stats = { calls: 0, errors: 0 };
  // refus de Google mémorisé (fichier marqueur) : la page IA doit dire « refusé », pas « connecté », même après un redémarrage
  const markedIneligible = () => Boolean(markerFile && fs.existsSync(markerFile));
  const remember = (on) => {
    if (!markerFile) return;
    try {
      if (on) fs.writeFileSync(markerFile, `${new Date().toISOString()}\n`, { mode: 0o600 });
      else fs.rmSync(markerFile, { force: true });
    } catch {
      /* marqueur facultatif */
    }
  };
  const getDetection = () => {
    if (detection) return detection;
    const d = detect({ bin, env });
    if (d.state === 'checking') return d;
    detection = d.state === 'ready' && markedIneligible() ? { ...d, state: 'refused', reason: GEMINI_INELIGIBLE } : d;
    return detection;
  };
  return {
    id: 'gemini',
    label: 'Gemini CLI (Google)',
    kind: 'subscription',
    caps: { pdf: false },
    stats,
    get model() {
      return ai.geminiModel || 'modèle par défaut de Gemini CLI';
    },
    get detection() {
      return getDetection();
    },
    reset() {
      detection = null;
      tripped = null;
    },
    get reason() {
      const d = getDetection();
      if (d.state !== 'ready') return d.reason;
      return tripped;
    },
    get available() {
      return this.reason === null;
    },
    async call({ system, text, schema, model: wanted = null, report = null }) {
      const model = wanted ?? ai.geminiModel;
      // refus seulement MÉMORISÉ : un essai reste possible (le compte a pu changer) ; le routage, lui, continue de l'écarter
      const why = getDetection().state === 'refused' && markedIneligible() ? null : this.reason;
      if (why) throw new GeminiUnavailableError(why);
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'candidature-gemini-'));
      try {
        const ask = async (extra = '') => {
          const prompt = `${system}\n\n${GUARD_TEXT}\n\n${schemaPrompt(schema)}${extra}\n\n${text}`;
          // pas de --yolo : aucun outil ne peut s'exécuter sans approbation, impossible en mode non interactif ; dossier vide
          const args = ['-p', prompt, '--output-format', 'json', '--skip-trust', ...(model ? ['-m', model] : [])];
          stats.calls += 1;
          let res;
          try {
            res = await runner({ bin, args, input: '', env: scrubGeminiEnv(env), cwd: work, timeoutMs: ai.timeoutMs });
          } catch (e) {
            tripped = `Gemini CLI inutilisable (${e.code ?? e.message})`;
            throw new GeminiUnavailableError(tripped);
          }
          if (res.timedOut) throw new Error(`Gemini CLI n’a pas répondu en ${Math.round(ai.timeoutMs / 1000)} s`);
          let out = null;
          try {
            out = JSON.parse(res.stdout);
          } catch {
            /* sortie non JSON */
          }
          const blob = `${res.stderr}\n${out?.error?.message ?? ''}\n${res.stdout.slice(0, 400)}`;
          if (!out || out.error || res.code !== 0) {
            const kind = classifyFailure(blob);
            if (isIneligible(blob)) {
              tripped = GEMINI_INELIGIBLE;
              remember(true);
              detection = { ...getDetection(), state: 'refused', reason: GEMINI_INELIGIBLE };
              throw new GeminiUnavailableError(tripped);
            }
            if (res.code === 41 || kind === 'auth') {
              tripped = 'Gemini CLI n’est plus connecté : lancez « gemini » et choisissez « Login with Google »';
              throw new GeminiUnavailableError(tripped);
            }
            if (kind === 'limit') {
              tripped = 'quota de Gemini atteint (60 requêtes/minute, 1 000/jour avec un compte Google personnel) : Gemini désactivé pour cette exécution';
              throw new GeminiUnavailableError(tripped);
            }
            throw new Error(`Gemini CLI a échoué (code ${res.code}) ${String(res.stderr).slice(0, 200)}`.trim());
          }
          return parseJsonAnswer(out.response, schema);
        };
        let r = await ask();
        if (!r.ok) report?.({ retry: true });
        if (!r.ok) r = await ask('\nTA RÉPONSE PRÉCÉDENTE ÉTAIT INVALIDE : renvoie uniquement l’objet JSON demandé.'); // une seule relance
        if (!r.ok) {
          stats.errors += 1;
          throw new Error(`Réponse Gemini ${r.error}`);
        }
        remember(false); // réponse reçue : ce compte est accepté (le marqueur éventuel est levé)
        return r.data;
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    },
  };
}
