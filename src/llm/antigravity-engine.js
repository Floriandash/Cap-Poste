import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseJsonAnswer, schemaPrompt, classifyFailure, GUARD_TEXT } from './common.js';

/**
 * Moteur Antigravity CLI (Google, commande `agy`) — EXPÉRIMENTAL, désactivé par défaut.
 * Il appelle le programme officiel en mode non interactif (`agy -p « consigne »`) avec VOTRE compte Google connecté dans ce programme
 * (connexion faite une fois, dans un terminal, par `agy`). AUCUNE clé d'API : les variables de clé / projet Google sont retirées de l'environnement.
 * Aucun drapeau de contournement des autorisations n'est utilisé : le programme tourne dans un dossier vide, sans outil approuvé.
 *
 * Ce qui n'est PAS vérifié (aucune documentation officielle publiée à la date d'écriture) : le format exact de la sortie, les limites d'usage
 * des comptes personnels et l'autorisation d'un usage par un autre programme. La sortie est lue comme du texte contenant un objet JSON ; tout échec
 * est signalé tel quel. À tester par vous (bouton « Tester ») avant de s'y fier.
 */
export class AntigravityUnavailableError extends Error {
  unavailable = true;
}

const FORBIDDEN = /^(GEMINI_API_KEY|GOOGLE_API_KEY|GOOGLE_GENAI_|GOOGLE_CLOUD_|GOOGLE_APPLICATION_CREDENTIALS|ANTHROPIC_|OPENAI_|CODEX_API_KEY|ANTIGRAVITY_API_KEY)/;
/** Environnement du sous-processus : sans clé d'API ni projet cloud, sans ouverture de navigateur en arrière-plan. */
export function scrubAntigravityEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env)) if (!FORBIDDEN.test(k) && v !== undefined) out[k] = v;
  out.NO_BROWSER = 'true';
  return out;
}

/** Détection : la commande répond-elle ? (La connexion se vérifie au premier appel : aucun jeton n'est lu.) */
export function detectAntigravity({ bin = 'agy', env = process.env, spawnSyncImpl = spawnSync } = {}) {
  const v = spawnSyncImpl(bin, ['--version'], { env: scrubAntigravityEnv(env), encoding: 'utf8', timeout: 20000 });
  if (v.error || v.status !== 0) return { state: 'missing', reason: `Antigravity CLI introuvable (« ${bin} ») : installez-le depuis antigravity.google/download, puis lancez « agy » une fois dans un terminal pour vous connecter avec votre compte Google` };
  return { state: 'ready', version: String(v.stdout).trim().split('\n')[0] || null, authMethod: 'google' };
}

/**
 * @param {object} ai      config.ai (antigravityBin, timeoutMs)
 * @param {object} deps    { runner, detect, env }
 */
export function createAntigravityEngine(ai, { runner, detect = detectAntigravity, env = process.env } = {}) {
  const bin = ai.antigravityBin || 'agy';
  let detection = null;
  let tripped = null;
  const stats = { calls: 0, errors: 0 };
  const getDetection = () => {
    if (detection) return detection;
    const d = detect({ bin, env });
    if (d.state !== 'checking') detection = d;
    return d;
  };
  return {
    id: 'antigravity',
    label: 'Antigravity CLI (Google, expérimental)',
    kind: 'subscription',
    caps: { pdf: false },
    stats,
    get model() {
      return 'modèle par défaut d’Antigravity';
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
    async call({ system, text, schema, report = null }) {
      const why = this.reason;
      if (why) throw new AntigravityUnavailableError(why);
      const work = fs.mkdtempSync(path.join(os.tmpdir(), 'candidature-agy-'));
      try {
        const ask = async (extra = '') => {
          const prompt = `${system}\n\n${GUARD_TEXT}\n\n${schemaPrompt(schema)}${extra}\n\n${text}`;
          // un seul drapeau : -p (consigne). Pas de contournement d'autorisation, dossier de travail vide.
          stats.calls += 1;
          let res;
          try {
            res = await runner({ bin, args: ['-p', prompt], input: '', env: scrubAntigravityEnv(env), cwd: work, timeoutMs: ai.timeoutMs });
          } catch (e) {
            tripped = `Antigravity CLI inutilisable (${e.code ?? e.message})`;
            throw new AntigravityUnavailableError(tripped);
          }
          if (res.timedOut) throw new Error(`Antigravity CLI n’a pas répondu en ${Math.round(ai.timeoutMs / 1000)} s`);
          const blob = `${res.stderr}\n${String(res.stdout).slice(0, 400)}`;
          if (res.code !== 0) {
            const kind = classifyFailure(blob);
            if (kind === 'auth' || /sign in|log ?in|authenticate|not authenticated/i.test(blob)) {
              tripped = 'Antigravity CLI n’est pas connecté : lancez « agy » dans un terminal et connectez votre compte Google';
              throw new AntigravityUnavailableError(tripped);
            }
            if (kind === 'limit') {
              tripped = 'limite d’usage d’Antigravity atteinte : désactivé pour cette exécution';
              throw new AntigravityUnavailableError(tripped);
            }
            throw new Error(`Antigravity CLI a échoué (code ${res.code}) ${String(res.stderr).slice(0, 200)}`.trim());
          }
          return parseJsonAnswer(String(res.stdout), schema);
        };
        let r = await ask();
        if (!r.ok) report?.({ retry: true });
        if (!r.ok) r = await ask('\nTA RÉPONSE PRÉCÉDENTE ÉTAIT INVALIDE : renvoie uniquement l’objet JSON demandé.'); // une seule relance
        if (!r.ok) {
          stats.errors += 1;
          throw new Error(`Réponse Antigravity ${r.error}`);
        }
        return r.data;
      } finally {
        fs.rmSync(work, { recursive: true, force: true });
      }
    },
  };
}
