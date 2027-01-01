/**
 * MODES D'UTILISATION DE L'IA : Faible, Équilibré (défaut), Extra. Un mode ne change ni les fournisseurs ni les garde-fous : il choisit,
 * pour chaque tâche, un modèle léger, habituel ou performant du moteur retenu, et décide des appels facultatifs.
 *   - un choix fait à la main (moteur ou modèle par type de travail) l'emporte toujours sur le mode ;
 *   - aucun mode n'ajoute d'appel tout seul (ni relance, ni relecture).
 * Module sans accès réseau ni disque : les pages l'affichent sans déclencher le moindre appel.
 */
import { groupOf } from './routing.js';

export const LEVELS = {
  faible: { label: 'Faible', hint: 'Le moins de consommation : petit modèle (Haiku avec Claude) pour tout, lettres comprises.' },
  equilibre: { label: 'Équilibré', hint: 'Lettres avec votre modèle habituel (Sonnet avec Claude), petit modèle pour trier et classer. Recommandé.' },
  extra: { label: 'Extra', hint: 'Le modèle le plus performant pour rédiger (Opus avec Claude) : consomme le plus.' },
};
export const DEFAULT_LEVEL = 'equilibre';
export const levelOf = (v) => {
  const k = String(v ?? '').trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  return LEVELS[k] ? k : DEFAULT_LEVEL;
};

export const TIERS = { light: 'modèle léger', usual: 'modèle habituel', strong: 'modèle performant' };

/** Tâches réelles de l'application, dites en clair. `simple` : tri, classement, extraction ; sinon rédaction ou lecture exigeante. */
export const TASKS = {
  score: { label: 'Analyse des offres', simple: true },
  cv: { label: 'Choix du CV pour une offre', simple: true },
  classify: { label: 'Tri des réponses reçues', simple: true },
  insights: { label: 'Pistes d’amélioration', simple: true },
  stats: { label: 'Commentaire des statistiques', simple: true },
  suggest: { label: 'Suggestions de métiers', simple: true },
  letter: { label: 'Lettres et messages de candidature' },
  answer: { label: 'Réponses aux recruteurs' },
  interview: { label: 'Préparation d’entretien' },
  profile: { label: 'Lecture des CV' },
};
export const isSimple = (task) => Boolean(TASKS[task]?.simple);

/** Tâches qui ont une règle locale fiable : en mode Faible, l'IA n'est pas sollicitée pour elles. */
const RULES_FIRST = new Set(['classify', 'cv']);
export const rulesOnly = (level, task) => level === 'faible' && RULES_FIRST.has(task);

/** Niveau de modèle d'une tâche selon le mode (null sans mode : comportement d'origine du moteur). */
export function tierOf(level, task) {
  if (!level) return null;
  if (isSimple(task)) return level === 'extra' ? 'usual' : 'light';
  return level === 'extra' ? 'strong' : level === 'faible' && task !== 'profile' ? 'light' : 'usual'; // la lecture des CV garde le modèle habituel
}

/** Plafonds et options facultatives réellement appliqués : Faible ne fait que réduire ce que vous avez réglé, il ne l'augmente jamais. */
export function limitsFor(level, asked) {
  if (level !== 'faible') return { ...asked };
  return { ...asked, scoreMax: Math.min(asked.scoreMax, 10), draftMax: Math.min(asked.draftMax, 3), letterReview: false, analysisDeep: false, cvSelectAi: false, crosscheck: false };
}

/**
 * Modèle à demander à un moteur pour une tâche, avec la raison en clair.
 * @param {object} ai  config.ai ({ level, taskModels: {groupe: {engine, model}}, lightModels, strongModels })
 * @returns {{model: string|null, tier: string|null, manual: boolean, why: string}}  model null = modèle habituel du moteur
 */
export function chooseModel(ai, engineId, task) {
  const mine = ai.taskModels?.[groupOf(task)];
  if (mine?.model && mine.engine === engineId) return { model: mine.model, tier: null, manual: true, why: 'modèle choisi par vous pour ce travail' };
  const tier = tierOf(ai.level, task);
  if (!tier) return { model: null, tier: null, manual: false, why: '' };
  const kind = isSimple(task) ? 'tâche simple' : 'rédaction ou lecture exigeante';
  const model = tier === 'light' ? ai.lightModels?.[engineId] : tier === 'strong' ? ai.strongModels?.[engineId] : null;
  if (tier === 'usual') return { model: null, tier, manual: false, why: `${kind} : modèle habituel` };
  if (!model) return { model: null, tier: 'usual', manual: false, why: `${kind} : modèle habituel (aucun ${TIERS[tier]} indiqué pour cette IA)` };
  return { model, tier, manual: false, why: `${kind} : ${TIERS[tier]}` };
}

/** Modèles légers et performants connus d'avance. Seuls ceux de Claude sont fournis ; pour les autres, vous les indiquez dans leur fiche. */
export const KNOWN_MODELS = {
  claude: { light: 'haiku', strong: 'opus' }, // alias du programme officiel : ils suivent les versions
  anthropic: { light: 'claude-haiku-5-5', strong: 'claude-opus-5-6' },
};
export const lightVar = (id) => (id === 'claude' ? 'CLAUDE_CODE_MODEL_FAST' : `AI_LIGHT_MODEL_${id.toUpperCase()}`);
export const strongVar = (id) => `AI_STRONG_MODEL_${id.toUpperCase()}`;
export const taskModelVar = (group) => `AI_TASK_MODEL_${group.toUpperCase()}`;

/** « moteur:modèle » → { engine, model } (le nom d'un modèle peut lui-même contenir « : »). */
export function parseTaskModel(v, engineIds) {
  const m = String(v ?? '').trim().match(/^([a-z]+):(.+)$/i);
  return m && engineIds.includes(m[1].toLowerCase()) ? { engine: m[1].toLowerCase(), model: m[2].trim() } : null;
}
