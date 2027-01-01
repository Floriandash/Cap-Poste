/**
 * FOURNISSEURS D'IA À CLÉ D'API (option). Tous parlent le protocole « chat/completions » compatible OpenAI : un seul moteur (api-engine.js)
 * les sert. Aucun de ces fournisseurs ne propose de connexion OAuth pour son API : un abonnement ChatGPT, Claude Pro ou Gemini n'ouvre PAS
 * l'accès à l'API (facturée à part). La connexion par navigateur n'existe que pour les programmes officiels (claude, codex, gemini),
 * déjà gérés par leurs moteurs d'abonnement ; les flux non officiels (réutilisation des jetons de ces programmes) ne sont pas utilisés.
 * Les clés sont chiffrées dans data/ai-vault.json (keys.js), jamais dans .env, jamais affichées, jamais envoyées à une IA.
 *
 * format : 'strict' = json_schema strict · 'schema' = json_schema · 'object' = json_object · 'none' = consigne dans le texte seulement.
 * sampling: false = ce fournisseur refuse le réglage « temperature » sur ses modèles récents : il n'est pas envoyé.
 * Les modèles par défaut sont modifiables (réglage AI_MODEL_<FOURNISSEUR>) ; « Lister les modèles » interroge le fournisseur.
 */
export const API_PROVIDERS = {
  openai: { label: 'OpenAI (API)', base: 'https://api.openai.com/v1', model: 'gpt-4o-mini', format: 'strict', keyUrl: 'https://platform.openai.com/api-keys', models: true },
  anthropic: { label: 'Claude (API Anthropic)', base: 'https://api.anthropic.com/v1', model: 'claude-sonnet-5-5', format: 'none', sampling: false, keyUrl: 'https://console.anthropic.com/settings/keys', models: true },
  google: { label: 'Gemini (API Google AI Studio)', base: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', format: 'strict', keyUrl: 'https://aistudio.google.com/apikey', models: true },
  mistral: { label: 'Mistral', base: 'https://api.mistral.ai/v1', model: 'mistral-small-latest', format: 'schema', keyUrl: 'https://console.mistral.ai/api-keys', models: true },
  grok: { label: 'Grok (xAI)', base: 'https://api.x.ai/v1', model: 'grok-3-mini', format: 'strict', keyUrl: 'https://console.x.ai', models: true },
  deepseek: { label: 'DeepSeek', base: 'https://api.deepseek.com', model: 'deepseek-chat', format: 'object', keyUrl: 'https://platform.deepseek.com/api_keys', models: true },
  kimi: { label: 'Kimi (Moonshot)', base: 'https://api.moonshot.ai/v1', model: 'moonshot-v1-8k', format: 'object', keyUrl: 'https://platform.moonshot.ai/console/api-keys', models: true },
  perplexity: { label: 'Perplexity', base: 'https://api.perplexity.ai', model: 'sonar', format: 'schema', keyUrl: 'https://www.perplexity.ai/settings/api', models: false },
  custom: { label: 'Autre fournisseur (compatible OpenAI)', base: '', model: '', format: 'object', keyUrl: null, models: true, keyOptional: true },
};
export const API_IDS = Object.keys(API_PROVIDERS);

/** Fiches affichées (terminal et web) : un fournisseur = un moteur par abonnement et/ou un moteur à clé d'API, ou le local. */
export const FAMILIES = [
  { id: 'openai', group: 'browser', label: 'OpenAI / ChatGPT', sub: 'codex', api: 'openai', login: 'codex' },
  { id: 'claude', group: 'browser', label: 'Claude (Anthropic)', sub: 'claude', api: 'anthropic', login: 'claude' },
  { id: 'gemini', group: 'browser', label: 'Google Gemini (Antigravity - API Key)', sub: 'antigravity', api: 'google', login: 'antigravity', subNote: 'Expérimental, désactivé par défaut : programme officiel « agy », connexion Google faite une fois dans un terminal. Les limites d’usage des comptes personnels ne sont pas publiées.' },
  { id: 'mistral', group: 'api', label: 'Mistral', api: 'mistral' },
  { id: 'grok', group: 'api', label: 'Grok (xAI)', api: 'grok' },
  { id: 'deepseek', group: 'api', label: 'DeepSeek', api: 'deepseek' },
  { id: 'kimi', group: 'api', label: 'Kimi (Moonshot)', api: 'kimi' },
  { id: 'perplexity', group: 'api', label: 'Perplexity', api: 'perplexity' },
  { id: 'custom', group: 'api', label: 'Autre fournisseur (compatible OpenAI)', api: 'custom' },
  { id: 'ollama', group: 'local', label: 'Ollama (local)', local: 'ollama' },
];

/** Pastilles de marque (couleur + signe). Ce sont des repères stylisés, pas les logos officiels (marques déposées) : déposez le vrai logo dans assets/logos/<id>.svg pour le remplacer. */
export const BRANDS = {
  openai: ['#10a37f', 'GPT'], claude: ['#d97757', 'C'], gemini: ['#4285f4', 'G'], mistral: ['#fa520f', 'M'], grok: ['#444444', 'X'],
  deepseek: ['#4d6bfe', 'DS'], kimi: ['#1783ff', 'K'], perplexity: ['#20808d', 'P'], custom: ['#6b7280', '+'], ollama: ['#7c7c7c', 'O'],
};


/** Où partent les données avec une clé d'API. */
export const API_PRIVACY = (id) => `Vos CV, offres et messages sont envoyés à ${API_PROVIDERS[id].label.replace(/ \(.*/, '')} par son API, facturée à l'usage par le fournisseur (distincte d'un abonnement grand public).`;

/** Variable d'environnement du modèle choisi pour un fournisseur à clé. */
export const modelVar = (id) => `AI_MODEL_${id.toUpperCase()}`;
