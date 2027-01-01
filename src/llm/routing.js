/**
 * ROUTAGE PAR TÂCHE. Chaque appel IA porte une `task` ; elle appartient à un groupe pour lequel vous choisissez un moteur
 * (« auto » = l'ordre recommandé ci-dessous, avec repli sur le moteur suivant disponible).
 *
 *  - prefilter  : ciblage des métiers, règles de lieu, de contrat, d'ancienneté → TOUJOURS local, sans IA (jamais routé) ;
 *  - analysis   : première analyse des offres, choix du CV, pistes d'amélioration, suggestion de métiers ;
 *  - letter     : lettres de motivation, et réponses que vous écrivez aux recruteurs (tâche « answer ») ;
 *  - reply      : classement des réponses des recruteurs ;
 *  - interview  : préparation d'entretien et réponses ;
 *  - profile    : lecture des CV (les PDF ne sont lus que par Claude Code ; le texte seul peut aller ailleurs).
 */
import { API_IDS } from './providers.js';

/** Moteurs par abonnement ou locaux, puis moteurs à clé d'API (option, toujours en dernier recours dans l'ordre automatique). */
export const BASE_ENGINE_IDS = ['claude', 'codex', 'gemini', 'ollama', 'antigravity'];
export const ENGINE_IDS = [...BASE_ENGINE_IDS, ...API_IDS];

export const GROUPS = ['analysis', 'letter', 'reply', 'interview', 'profile'];
export const GROUP_LABELS = {
  analysis: 'Première analyse des offres',
  letter: 'Lettres de motivation',
  reply: 'Réponses des recruteurs',
  interview: 'Entretiens',
  profile: 'Lecture des CV',
};

const TASK_GROUP = { score: 'analysis', cv: 'analysis', insights: 'analysis', stats: 'analysis', suggest: 'analysis', letter: 'letter', answer: 'letter', classify: 'reply', interview: 'interview', profile: 'profile' };
export const groupOf = (task) => TASK_GROUP[task] ?? 'interview'; // tâche inconnue : traitée comme « moteur disponible »

/**
 * Ordre recommandé (mode Automatique) : l'analyse des offres et le tri des réponses vont d'abord à Gemini et Mistral, puis ChatGPT et Claude ;
 * les lettres et les entretiens vont à Claude, puis ChatGPT (ou en alternance si vous le choisissez). Gemini n'est appelé que s'il est connecté et
 * activé (moteurs à clé d'API ajoutés par `extra` quand ils sont actifs). Antigravity suit la même règle : activé et connecté.
 */
export const AUTO_ORDER = {
  analysis: ['google', 'gemini', 'mistral', 'antigravity', 'codex', 'claude', 'ollama'],
  letter: ['claude', 'codex', 'google', 'gemini', 'antigravity', 'ollama'],
  reply: ['google', 'gemini', 'mistral', 'antigravity', 'codex', 'claude', 'ollama'],
  interview: ['claude', 'codex', 'google', 'gemini', 'antigravity', 'ollama'],
  profile: ['claude', 'codex', 'google', 'gemini', 'antigravity', 'ollama'],
};

/** Choix « alterner » : seules les deux IA les plus performantes pour rédiger se relaient. */
export const ALTERNATE = new Set(['claude', 'codex']);

/** Un même compte compte ensemble : programme par abonnement ou clé d'API. */
export const familyOf = (id) => ({ anthropic: 'claude', openai: 'codex', google: 'gemini', antigravity: 'gemini' }[id] ?? id);

/**
 * RÉPARTITION de l'usage (mode automatique) : le compte le moins sollicité aujourd'hui passe devant ; à égalité, l'ordre recommandé.
 * Ollama (local) reste le dernier recours.
 */
export function balance(ids, countOf) {
  const load = new Map();
  for (const id of ENGINE_IDS) load.set(familyOf(id), (load.get(familyOf(id)) ?? 0) + countOf(id));
  const rank = (id) => (id === 'ollama' ? Number.MAX_SAFE_INTEGER : load.get(familyOf(id)) ?? 0);
  return ids.map((id, i) => ({ id, i })).sort((a, b) => rank(a.id) - rank(b.id) || a.i - b.i).map((x) => x.id);
}

/**
 * Liste ordonnée des moteurs à essayer pour une tâche.
 * @param {object} p  { task, routes: {groupe: 'auto'|id|'local'}, master: 'auto'|id|'both', excluded: Set, fast, main, fallback, extra: moteurs à clé d'API ajoutés à la fin }
 * @returns {string[]|null} null = tâche volontairement sans IA (local)
 */
export function resolveChain({ task, routes = {}, master = 'auto', excluded = new Set(), fast = 'codex', main = 'claude', fallback = true, extra = [] }) {
  const group = groupOf(task);
  const allowed = (id) => !excluded.has(id);
  if (ENGINE_IDS.includes(master)) return allowed(master) ? [master] : []; // un seul moteur imposé (comportement historique)
  if (master === 'both') {
    // couplage historique Claude + ChatGPT : analyse → moteur rapide ; le reste → moteur principal ; repli de l'un sur l'autre
    const first = group === 'analysis' || group === 'reply' ? fast : main;
    return [first, ...['claude', 'codex'].filter((i) => i !== first)].filter(allowed);
  }
  const choice = routes[group] ?? 'auto';
  if (choice === 'local') return null;
  // moteurs à clé d'API (Gemini, etc.) : seulement s'ils sont activés et configurés (`extra`) ; le reste de l'ordre tient d'abord
  const active = new Set(extra);
  const auto = [...AUTO_ORDER[group].filter((id) => !API_IDS.includes(id) || active.has(id)), ...extra.filter((id) => !AUTO_ORDER[group].includes(id))].filter(allowed);
  if (choice === 'auto' || !ENGINE_IDS.includes(choice)) return auto;
  if (!allowed(choice)) return auto;
  return fallback ? [choice, ...auto.filter((i) => i !== choice)] : [choice];
}

/** Un moteur est-il activé ? (moteurs à clé d'API : liste AI_API_ENABLED ; les autres : absents de AI_EXCLUDE) */
export const isEngineEnabled = (ai, id) => (API_IDS.includes(id) ? (ai.apiEnabled ?? []).includes(id) : !(ai.exclude ?? []).includes(id));

/** Variables .env à écrire pour activer / désactiver un moteur (mêmes réglages pour le terminal et le web). */
export function enableEnv(ai, id, on) {
  if (API_IDS.includes(id)) {
    const cur = new Set(ai.apiEnabled ?? []);
    on ? cur.add(id) : cur.delete(id);
    return { AI_API_ENABLED: [...cur].join(',') || null };
  }
  const cur = new Set(ai.exclude ?? []);
  on ? cur.delete(id) : cur.add(id);
  return { AI_EXCLUDE: [...cur].join(',') || 'none' };
}
