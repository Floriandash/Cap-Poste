import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_PROVIDERS, API_IDS, FAMILIES, modelVar } from './providers.js';
import { ENGINE_IDS, GROUPS, isEngineEnabled } from './routing.js';
import { ENGINE_NAMES, PRIVACY } from './info.js';
import { scrubEnv } from './client.js';
import { KNOWN_MODELS } from './modes.js';
import { scrubCodexEnv } from './codex-engine.js';
import { scrubGeminiEnv, geminiHome } from './gemini-engine.js';
import { scrubAntigravityEnv } from './antigravity-engine.js';

/**
 * SERVICE des réglages d'IA du tableau de bord (web/server.js) :
 * vue d'un moteur, fiches par fournisseur, modèle choisi, moteur par défaut, connexion / déconnexion des programmes officiels.
 * Aucune clé n'apparaît dans une vue (seulement « …abcd ») ; elles vivent dans le coffre chiffré (keys.js).
 */

/** Variable .env du modèle choisi pour un moteur. */
export const MODEL_ENV = { claude: 'CLAUDE_CODE_MODEL', codex: 'CODEX_MODEL', gemini: 'GEMINI_MODEL', ollama: 'OLLAMA_MODEL', ...Object.fromEntries(API_IDS.map((id) => [id, modelVar(id)])) };

export function engineView(llm, ai, id) {
  const e = llm.engines[id];
  const d = e.detection;
  return {
    id, name: ENGINE_NAMES[id], label: e.label, kind: e.kind ?? 'subscription', enabled: isEngineEnabled(ai, id),
    state: d.state, ready: d.state === 'ready', reason: d.state === 'ready' ? (e.reason ?? null) : d.reason,
    version: d.version ?? null, model: d.state === 'ready' ? e.model : (API_IDS.includes(id) ? e.model : null),
    hasKey: API_IDS.includes(id) ? Boolean(llm.keys?.has(id)) : null, keyHint: API_IDS.includes(id) ? llm.keys?.hint(id) ?? null : null,
    configuredModel: { claude: ai.model, codex: ai.codexModel, gemini: ai.geminiModel, antigravity: '', ollama: ai.ollamaModel }[id] ?? ai.apiModels?.[id] ?? '',
    light: ai.lightModels?.[id] ?? '', strong: ai.strongModels?.[id] ?? '', known: KNOWN_MODELS[id] ?? null, tiers: id !== 'antigravity', // Antigravity n'accepte pas de choix de modèle
    models: d.models ?? null, perDay: llm.usage?.caps?.[id]?.perDay ?? 0, today: llm.usage?.perDay?.(id) ?? 0, privacy: PRIVACY[id],
  };
}

/** Fiches par fournisseur (abonnement et/ou clé d'API, ou local). */
export function familyViews(llm, ai) {
  return FAMILIES.map((f) => ({
    id: f.id, group: f.group, label: f.label, login: f.login ?? null,
    sub: f.sub ? { ...engineView(llm, ai, f.sub), note: f.subNote ?? null, pkg: CLI_PACKAGES[f.sub] ?? null, programName: { claude: 'Claude Code', codex: 'Codex CLI', gemini: 'Gemini CLI' }[f.sub] ?? f.sub } : null,
    api: f.api ? { ...engineView(llm, ai, f.api), keyUrl: API_PROVIDERS[f.api].keyUrl, suggested: API_PROVIDERS[f.api].model, canList: API_PROVIDERS[f.api].models, optionalKey: Boolean(API_PROVIDERS[f.api].keyOptional), customUrl: f.api === 'custom' ? ai.customUrl : null, customName: f.api === 'custom' ? ai.customName : null } : null,
    local: f.local ? { ...engineView(llm, ai, f.local), host: ai.ollamaHost, allowRemote: ai.ollamaAllowRemote } : null,
  }));
}

/** Réglages à écrire pour faire d'un moteur le choix par défaut de toutes les tâches (les moteurs de secours restent actifs). */
export const defaultEnv = (id) => ({ AI_ENGINE: 'auto', ...Object.fromEntries(GROUPS.map((g) => [`AI_ROUTE_${g.toUpperCase()}`, id])) });

/** Moteur par défaut actuel (le même pour toutes les tâches), ou null. */
export function currentDefault(ai) {
  const set = new Set(GROUPS.map((g) => ai.routes[g]));
  return ai.engine === 'auto' && set.size === 1 && ENGINE_IDS.includes([...set][0]) ? [...set][0] : ai.engine !== 'auto' && ENGINE_IDS.includes(ai.engine) ? ai.engine : null;
}

const cliOf = (id, ai, env) => ({
  claude: { bin: ai.bin, login: ['auth', 'login'], logout: ['auth', 'logout'], env: scrubEnv(env) },
  codex: { bin: ai.codexBin, login: ['login'], logout: ['logout'], env: scrubCodexEnv(env) },
  gemini: { bin: ai.geminiBin, login: null, logout: null, env: scrubGeminiEnv(env) },
  antigravity: { bin: ai.antigravityBin, login: null, logout: null, env: scrubAntigravityEnv(env) },
}[id]);

const GEMINI_CREDS = ['oauth_creds.json', 'google_accounts.json'];
const geminiCredsFile = (env) => path.join(geminiHome(env), 'oauth_creds.json');

/**
 * Connexion de Gemini CLI (« Login with Google ») SANS passer par un terminal : on lance le programme officiel en mode non interactif,
 * on répond « oui » à sa question « Ouvrir la page d'authentification dans votre navigateur ? », il ouvre lui-même la page Google ;
 * on attend l'apparition de ses identifiants (fichier du programme, jamais lu par Candidature), puis on l'arrête.
 * Sans navigateur utilisable (serveur sans écran, SSH), le programme refuse : le message l'explique.
 * `wait: true` (terminal) attend la fin de la connexion ; sinon (web) on rend la main après `waitMs` et la connexion continue en arrière-plan.
 */
function geminiLogin(ai, env, { spawnImpl = spawn, onDone = () => {}, waitMs = 4000, timeoutMs = 5 * 60_000, pollMs = 500, wait = false, fsImpl = fs } = {}) {
  const creds = geminiCredsFile(env);
  if (fsImpl.existsSync(creds)) return Promise.resolve({ started: false, already: true, message: 'Gemini CLI est déjà connecté (compte Google). Pour changer de compte, cliquez d’abord sur « Se déconnecter ».' });
  const loginEnv = { ...scrubGeminiEnv(env), GEMINI_CLI_TRUST_WORKSPACE: 'true' };
  delete loginEnv.NO_BROWSER; // c'est le programme qui ouvre le navigateur de cet ordinateur
  delete loginEnv.CI;
  delete loginEnv.DEBIAN_FRONTEND;
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    let over = false;
    let child;
    const timers = [];
    const answer = (r) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    // fin de la connexion : arrêt du programme, des minuteries, et notification
    const end = (r, { kill = true, notify = false } = {}) => {
      if (over) return;
      over = true;
      timers.forEach((t) => (clearInterval(t), clearTimeout(t)));
      if (kill) try { child?.kill(); } catch { /* déjà terminé */ }
      if (notify) onDone(Boolean(r.connected));
      answer(r);
    };
    try {
      child = spawnImpl(ai.geminiBin, ['-p', 'ok'], { env: loginEnv, cwd: os.tmpdir(), stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (e) {
      return resolve({ started: false, message: `Gemini CLI introuvable (« ${ai.geminiBin} ») : ${e.message}` });
    }
    const grab = (d) => (out += d);
    child.stdout?.on('data', grab);
    child.stderr?.on('data', grab);
    child.stdin?.on?.('error', () => {});
    child.stdin?.write?.('y\n');
    child.on('error', () => end({ started: false, message: `Gemini CLI introuvable (« ${ai.geminiBin} ») : installez-le d'abord (npm install -g @google/gemini-cli).` }, { kill: false }));
    child.on('close', () => {
      if (fsImpl.existsSync(creds)) return end({ started: true, connected: true, message: 'Gemini CLI connecté.' }, { kill: false, notify: true });
      const why = /non-interactive|Manual authorization/i.test(out) ? 'Aucun navigateur n’est utilisable sur cet ordinateur (serveur sans écran ou session SSH) : faites la connexion sur un ordinateur avec un navigateur, ou utilisez une clé d’API.' : `Connexion non terminée${out.trim() ? ` : ${out.trim().split('\n').pop().slice(0, 160)}` : ''}.`;
      end({ started: false, message: why }, { kill: false, notify: true });
    });
    timers.push(setInterval(() => {
      if (fsImpl.existsSync(creds)) end({ started: true, connected: true, message: 'Gemini CLI connecté.' }, { notify: true });
    }, pollMs));
    if (!wait) {
      // web : on rend la main tôt (la connexion continue en arrière-plan), sauf si elle a déjà échoué
      timers.push(setTimeout(() => answer({ started: true, url: out.match(/https?:\/\/[^\s"')]+/)?.[0] ?? null, message: 'Gemini CLI ouvre la page de connexion Google dans votre navigateur : connectez-vous, puis cliquez sur « Actualiser ».' }), waitMs));
    }
    timers.push(setTimeout(() => end({ started: false, message: 'Délai dépassé (5 min) : la connexion Google n’a pas été terminée.' }, { notify: true }), timeoutMs));
  });
}

/**
 * Lance la connexion OFFICIELLE du programme (navigateur), sur cet ordinateur (elle ouvre le navigateur).
 * Aucun jeton n'est lu par Candidature. Renvoie l'adresse de connexion affichée par le programme (à ouvrir si le navigateur ne s'ouvre pas).
 */
export function startLogin(id, ai, env, opts = {}) {
  const { spawnImpl = spawn, onDone = () => {}, waitMs = 4000 } = opts;
  if (id === 'gemini') return geminiLogin(ai, env, { ...opts, onDone });
  if (id === 'antigravity') return Promise.resolve({ started: false, message: 'La connexion se fait dans un terminal : lancez « agy » une fois et connectez votre compte Google. Candidature ne lit aucun jeton. Revenez ensuite cliquer sur « Tester ».' });
  const c = cliOf(id, ai, env);
  if (!c) return Promise.resolve({ started: false, message: 'Pas de connexion par navigateur pour ce moteur.' });
  return new Promise((resolve) => {
    let out = '';
    let settled = false;
    const finish = (r) => {
      if (!settled) {
        settled = true;
        resolve(r);
      }
    };
    let child;
    try {
      child = spawnImpl(c.bin, c.login, { env: c.env, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return finish({ started: false, message: `Programme introuvable (${c.bin}) : ${e.message}` });
    }
    const grab = (d) => {
      out += d;
      const m = out.match(/https?:\/\/[^\s"')]+/);
      if (m) finish({ started: true, url: m[0] });
    };
    child.stdout?.on('data', grab);
    child.stderr?.on('data', grab);
    child.on('error', () => finish({ started: false, message: `Programme introuvable (« ${c.bin} ») : installez-le d'abord (voir l'aide du moteur).` }));
    child.on('close', (code) => {
      onDone(code === 0);
      finish({ started: code === 0, message: code === 0 ? 'Connexion terminée.' : 'Connexion non terminée.' });
    });
    setTimeout(() => finish({ started: true, url: null }), waitMs).unref?.();
  });
}

/** Déconnexion du programme officiel (supprime ses identifiants locaux). */
export function logoutCli(id, ai, env, { spawnSyncImpl = spawnSync, fsImpl = fs } = {}) {
  if (id === 'gemini') {
    // Gemini CLI n'a pas de commande de déconnexion : on supprime ses fichiers d'identifiants Google (dossier ~/.gemini), rien d'autre
    const dir = geminiHome(env);
    let n = 0;
    for (const f of GEMINI_CREDS) {
      try {
        fsImpl.rmSync(path.join(dir, f), { force: true });
        n += 1;
      } catch { /* absent */ }
    }
    return { ok: true, message: n ? 'Gemini CLI déconnecté : ses identifiants Google locaux sont supprimés (le reste de ~/.gemini est conservé).' : 'Gemini CLI n’était pas connecté.' };
  }
  const c = cliOf(id, ai, env);
  if (!c) return { ok: false, message: 'Pas de déconnexion pour ce moteur.' };
  if (id === 'antigravity') return { ok: false, message: 'Pour vous déconnecter d’Antigravity, utilisez la commande de déconnexion de « agy » dans un terminal.' };
  if (!c.logout) return { ok: false, message: 'Pour Gemini CLI : supprimez le dossier ~/.gemini/ (identifiants Google) ou changez de compte dans « gemini ».' };
  const r = spawnSyncImpl(c.bin, c.logout, { env: c.env, encoding: 'utf8', timeout: 30000 });
  return r.error || r.status !== 0 ? { ok: false, message: `Déconnexion impossible (${c.bin} ${c.logout.join(' ')}) : ${String(r.stderr || r.error?.message || '').slice(0, 160)}` } : { ok: true, message: 'Déconnecté : les identifiants locaux du programme sont supprimés.' };
}


/** Paquets npm des programmes officiels (installation globale proposée par l'application, avec confirmation). */
export const CLI_PACKAGES = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex', gemini: '@google/gemini-cli' };

/** Étapes à suivre quand le programme officiel d'un moteur n'est pas installé (message affiché au clic sur « Se connecter »). */
export function installSteps(id) {
  const pkg = CLI_PACKAGES[id];
  if (!pkg) return [];
  const name = { claude: 'Claude Code', codex: 'Codex CLI (ChatGPT)', gemini: 'Gemini CLI' }[id];
  return [
    `${name} n'est pas installé sur cet ordinateur : la connexion passe d'abord par ce programme officiel.`,
    `Étape 1 — l'installer : bouton « Installer ${name} » de cette fiche (il lance npm install -g ${pkg})`,
    `Étape 2 — revenir ici et cliquer sur « Se connecter (navigateur) » : la page de connexion du fournisseur s'ouvre.`,
  ];
}

/** Installe le programme officiel avec npm (installation globale). Pas de shell sauf Windows (arguments fixes, aucune saisie utilisateur). */
export function installCli(id, { spawnImpl = spawn, timeoutMs = 5 * 60_000 } = {}) {
  const pkg = CLI_PACKAGES[id];
  if (!pkg) return Promise.resolve({ ok: false, message: 'Aucun programme à installer pour ce moteur.' });
  return new Promise((resolve) => {
    let out = '';
    let child;
    try {
      child = spawnImpl(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['install', '-g', pkg], { stdio: ['ignore', 'pipe', 'pipe'], shell: process.platform === 'win32' });
    } catch (e) {
      return resolve({ ok: false, message: `npm introuvable (${e.message}) : installez Node.js (nodejs.org).` });
    }
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* terminé */ }
      resolve({ ok: false, message: 'Installation trop longue (5 min) : vérifiez la connexion internet puis recliquez sur « Installer ».' });
    }, timeoutMs);
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (out += d));
    child.on('error', () => (clearTimeout(timer), resolve({ ok: false, message: 'npm introuvable : installez Node.js (nodejs.org).' })));
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) return resolve({ ok: true, message: `${pkg} installé.` });
      const perm = /EACCES|permission denied/i.test(out);
      resolve({ ok: false, message: perm ? `Droits insuffisants pour installer ${pkg} depuis l’application. Utilisez plutôt une clé d’API dans la même fiche.` : `Installation impossible : ${out.trim().split('\n').slice(-2).join(' ').slice(0, 220)}` });
    });
  });
}
