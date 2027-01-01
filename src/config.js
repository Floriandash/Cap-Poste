import fs from 'node:fs';
import { ENGINE_IDS, BASE_ENGINE_IDS } from './llm/routing.js';
import { API_IDS, modelVar } from './llm/providers.js';
import { GROUPS } from './llm/routing.js';
import { KNOWN_MODELS, levelOf, lightVar, limitsFor, parseTaskModel, strongVar, taskModelVar } from './llm/modes.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { loadSearchConfig } from './search-config.js';
import { keepPreviousSearch } from './keep-settings.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const bool = (v, d = false) => (v === undefined || v === '' ? d : /^(1|true|yes|oui)$/i.test(String(v)));
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

/** Plafonds et appels facultatifs de l'IA : `asked` = vos réglages ; le reste = ce que le mode applique réellement (Faible peut seulement réduire). */
function aiLimits(env) {
  const asked = {
    scoreMax: Math.max(0, num(env.AI_AUTO_ANALYSES, 0)), // offres analysées par l'IA par recherche (les mieux classées par les règles)
    draftMax: Math.max(0, num(env.AI_AUTO_DRAFTS, 0)), // dossiers préparés sans clic après une recherche : aucun par défaut ; même valeur que .env.example
    letterReview: bool(env.AI_LETTER_REVIEW, false), // relecture IA systématique des lettres (1 appel de plus) : désactivée, les contrôles automatiques suffisent
    analysisDeep: bool(env.AI_ANALYSIS_DEEP, false), // complément IA de l'analyse d'offre à la préparation (1 appel de plus) : désactivé
    cvSelectAi: bool(env.AI_CV_SELECT, false), // avis de l'IA sur le choix du CV (1 appel de plus par offre) : désactivé, la règle suffit
    crosscheck: bool(env.AI_CROSSCHECK, false), // 2 moteurs notent chaque offre : moyenne (plus précis, plus lent)
  };
  return { asked, ...limitsFor(levelOf(env.AI_LEVEL), asked) };
}

/**
 * Construit la configuration à partir d'un objet d'environnement.
 * Aucune valeur secrète n'est écrite ailleurs que dans .env (non versionné).
 */
export function buildConfig(env = process.env, { searchConfigPath } = {}) {
  const dataDir = path.resolve(ROOT, env.DATA_DIR || './data');
  // la base des réglages : config/search.json (réglages livrés), ou un fichier figé pour les tests (CANDIDATURE_SEARCH_BASE)
  const searchPath = searchConfigPath || process.env.CANDIDATURE_SEARCH_BASE || path.join(ROOT, 'config', 'search.json');
  const searchLocalPath = path.join(dataDir, 'search.local.json');
  if (!searchConfigPath && !process.env.CANDIDATURE_SEARCH_BASE) keepPreviousSearch({ root: ROOT, dbPath: path.join(dataDir, 'app.db'), localPath: searchLocalPath });
  const search = loadSearchConfig({ basePath: searchPath, localPath: searchLocalPath, env });
  return {
    root: ROOT,
    dataDir,
    dbPath: path.join(dataDir, 'app.db'),
    cvDir: path.join(dataDir, 'cv'),
    outDir: path.join(dataDir, 'generated'),
    packDir: path.join(dataDir, 'applications'),
    outboxDir: path.join(dataDir, 'outbox'),
    logDir: path.join(dataDir, 'logs'),
    search,
    searchPaths: { basePath: searchPath, localPath: searchLocalPath },
    jobspy: { python: env.JOBSPY_PYTHON || '' },
    // IA : abonnements (Claude Code, Codex/ChatGPT, Gemini CLI), modèles locaux (Ollama) ou, en option, clés d'API chiffrées dans data/ai-vault.json
    ai: {
      mode: /^(local|off|none)$/i.test(env.AI_MODE || '') ? 'local' : 'auto',
      // moteurs : auto (recommandé : meilleur moteur disponible par tâche), claude, codex (ChatGPT), gemini (Google), ollama (local), both (Claude + ChatGPT couplés)
      engine: new RegExp(`^(auto|both|${ENGINE_IDS.join('|')})$`, 'i').test(env.AI_ENGINE || '') ? env.AI_ENGINE.toLowerCase() : 'auto',
      // choix par type de tâche (auto = ordre recommandé, un moteur précis, ou local = sans IA)
      routes: Object.fromEntries(['analysis', 'letter', 'reply', 'interview', 'profile'].map((g) => {
        const v = String(env[`AI_ROUTE_${g.toUpperCase()}`] || 'auto').toLowerCase();
        return [g, v === 'auto' || v === 'local' || (v === 'alterne' && ['letter', 'interview'].includes(g)) || ENGINE_IDS.includes(v) ? v : 'auto'];
      })),
      // moteurs désactivés : Gemini (compte Google) et Ollama sont À ACTIVER par vous (menu IA / page web IA) ; « none » = tous activés
      // désactivés par défaut : Gemini (compte Google) et Ollama, à activer par vous ; « none » = tous activés. Moteurs à clé d'API : AI_API_ENABLED (aucun par défaut)
      exclude: env.AI_EXCLUDE === undefined || env.AI_EXCLUDE === '' ? ['gemini', 'ollama', 'antigravity'] : String(env.AI_EXCLUDE).toLowerCase().split(/[\s,;]+/).filter((x) => BASE_ENGINE_IDS.includes(x)),
      apiEnabled: String(env.AI_API_ENABLED || '').toLowerCase().split(/[\s,;]+/).filter((x) => API_IDS.includes(x)),
      apiModels: Object.fromEntries(API_IDS.map((id) => [id, env[modelVar(id)] || ''])),
      customUrl: env.AI_CUSTOM_URL || '',
      customName: env.AI_CUSTOM_NAME || '',
      // mode Faible / Équilibré / Extra (llm/modes.js) et modèles : un choix manuel par type de travail l'emporte sur le mode
      level: levelOf(env.AI_LEVEL),
      taskModels: Object.fromEntries(GROUPS.map((g) => [g, parseTaskModel(env[taskModelVar(g)], ENGINE_IDS)]).filter(([, v]) => v)),
      lightModels: Object.fromEntries(ENGINE_IDS.map((id) => [id, env[lightVar(id)] || KNOWN_MODELS[id]?.light || '']).filter(([, v]) => v)),
      strongModels: Object.fromEntries(ENGINE_IDS.map((id) => [id, env[strongVar(id)] || KNOWN_MODELS[id]?.strong || '']).filter(([, v]) => v)),
      fallback: bool(env.AI_FALLBACK, true), // moteur de secours quand le moteur choisi est indisponible
      fastEngine: /^claude$/i.test(env.AI_FAST_ENGINE || '') ? 'claude' : 'codex', // mode both : tâches rapides
      mainEngine: /^codex$/i.test(env.AI_MAIN_ENGINE || '') ? 'codex' : 'claude', // mode both : tâches de qualité
      bin: env.CLAUDE_BIN || 'claude',
      model: env.CLAUDE_CODE_MODEL || 'sonnet',
      fastModel: env.CLAUDE_CODE_MODEL_FAST || '', // ex. haiku pour l'analyse des offres
      codexBin: env.CODEX_BIN || 'codex',
      codexModel: env.CODEX_MODEL || '',
      antigravityBin: env.ANTIGRAVITY_BIN || 'agy',
      geminiBin: env.GEMINI_BIN || 'gemini',
      geminiModel: env.GEMINI_MODEL || '',
      ollamaHost: env.OLLAMA_HOST || 'http://127.0.0.1:11434',
      ollamaModel: env.OLLAMA_MODEL || '',
      ollamaAllowRemote: bool(env.OLLAMA_ALLOW_REMOTE, false),
      timeoutMs: Number(env.AI_TIMEOUT_SECONDS || 240) * 1000,
      maxCalls: Number(env.AI_MAX_CALLS || 40), // plafond d'appels Claude par exécution
      // plafonds des autres moteurs (0 = aucun) ; Gemini : quota gratuit Google 60/minute et 1 000/jour avec un compte personnel
      limits: {
        claude: { perDay: num(env.AI_DAILY_CLAUDE, 0) },
        codex: { perRun: num(env.AI_MAX_CALLS_CODEX, 60), perDay: num(env.AI_DAILY_CODEX, 0) },
        gemini: { perRun: num(env.AI_MAX_CALLS_GEMINI, 60), perDay: num(env.AI_DAILY_GEMINI, 900), minGapMs: 1100 },
        antigravity: { perRun: num(env.AI_MAX_CALLS_ANTIGRAVITY, 30), perDay: num(env.AI_DAILY_ANTIGRAVITY, 100), minGapMs: 2000 }, // plafonds prudents : limites des comptes personnels non publiées
        ollama: { perRun: num(env.AI_MAX_CALLS_OLLAMA, 0) },
        // moteurs à clé d'API (facturés à l'usage par le fournisseur) : plafonds prudents par exécution et par jour
        api: { perRun: num(env.AI_MAX_CALLS_API, 60), perDay: num(env.AI_DAILY_API, 300) },
      },
      cache: bool(env.AI_CACHE, true), // une même demande ne rappelle jamais un moteur (data/ai-cache, hors Git)
      cacheDays: Math.max(1, num(env.AI_CACHE_DAYS, 30)),
      persist: true, // cache et compteurs du jour sur disque (data/)
      concurrency: Math.max(1, Math.min(4, num(env.AI_CONCURRENCY, 2))), // appels IA en parallèle
      batchSize: Math.max(1, Math.min(10, num(env.AI_BATCH_SIZE, 5))), // offres analysées par appel
      ...aiLimits(env),
      refine: bool(env.AI_SEARCH_REFINE, true), // 2e temps après la recherche : l'IA n'analyse que les offres prometteuses
      draftParallel: Math.max(1, Math.min(3, num(env.AI_DRAFT_PARALLEL, 3))), // dossiers préparés en parallèle (2 ou 3)
    },
    ft: { clientId: env.FT_CLIENT_ID || '', clientSecret: env.FT_CLIENT_SECRET || '' },
    candidate: {
      email: env.CANDIDATE_EMAIL || '',
      notifyEmail: env.NOTIFY_EMAIL || env.CANDIDATE_EMAIL || '',
    },
    mail: {
      // file (simulation) par défaut ; « graph » n'existe plus : une ancienne valeur retombe sur la simulation
      transport: (env.MAIL_TRANSPORT || 'file').toLowerCase(),
      // lecture d'Outlook Web par navigateur piloté (MAIL_TRANSPORT=browser)
      webUrl: env.OUTLOOK_WEB_URL || 'https://outlook.live.com/mail/0/inbox',
      webHeadless: !/^(0|false|no|non)$/i.test(env.OUTLOOK_WEB_HEADLESS || ''),
      webMax: num(env.OUTLOOK_WEB_MAX_MESSAGES, 150), // plafond de messages lus par passage (la fenêtre de lecture s'applique avant)
      webChannel: env.OUTLOOK_WEB_BROWSER || '',
      webExecutable: env.OUTLOOK_WEB_BROWSER_PATH || '',
      // lecture IMAP (Gmail, Proton Bridge, Orange, Free, SFR, Yahoo, iCloud…) : MAIL_TRANSPORT=imap
      imap: {
        provider: (env.MAIL_IMAP_PROVIDER || '').toLowerCase(),
        host: env.MAIL_IMAP_HOST || '',
        port: num(env.MAIL_IMAP_PORT, 0),
        secure: env.MAIL_IMAP_SECURE === undefined || env.MAIL_IMAP_SECURE === '' ? undefined : bool(env.MAIL_IMAP_SECURE, true),
        user: env.MAIL_IMAP_USER || '',
        password: env.MAIL_IMAP_PASSWORD || '',
        max: num(env.MAIL_IMAP_MAX_MESSAGES, 100),
      },
      webDateOrder: /^mdy$/i.test(env.OUTLOOK_WEB_DATE_ORDER || '') ? 'mdy' : 'dmy',
    },
    // envoi sécurisé : plafond de validations par jour (réglable sur l'écran « À valider »)
    send: { dailyMax: Math.max(1, num(env.SEND_DAILY_MAX, 5)) },
    maxOfferEmails: num(env.MAX_OFFER_EMAILS, 10),
    scoreGood: num(env.SCORE_GOOD, 80),
    scoreReview: num(env.SCORE_REVIEW, 60),
    // objectif de candidatures envoyées par jour (tableau de bord) ; 10 par défaut
    dailyGoal: num(env.DAILY_APPLICATION_GOAL, 10),
    port: num(env.PORT, 3000),
  };
}

export function loadConfig() {
  dotenv.config({ path: path.join(ROOT, '.env'), quiet: true });
  return buildConfig(process.env);
}

export function ensureDirs(config) {
  for (const d of [config.dataDir, config.cvDir, config.outDir, config.outboxDir, config.logDir]) {
    fs.mkdirSync(d, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(config.dataDir, 0o700); // CV, candidatures et réglages : lisibles par votre seul compte
  } catch {
    /* disque sans droits d'accès (clé USB, partage) */
  }
}

/** Adresse non configurée : reprend celle du profil (CV). Mutation volontaire de la config de l'instance. */
export function applyProfileEmailFallback(config, profile) {
  const email = profile?.identity?.email;
  if (email) {
    config.candidate.email ||= email;
    config.candidate.notifyEmail ||= config.candidate.email;
  }
  return config;
}
