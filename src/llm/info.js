import { API_PROVIDERS, API_IDS, API_PRIVACY } from './providers.js';

/** Textes de la page Intelligence artificielle. */
export const CODEX_INSTALL_HELP = [
  'Installer Codex CLI (une seule fois) : bouton « Installer » de cette fiche.',
  'Puis la connexion avec votre compte ChatGPT : bouton « Se connecter (navigateur) ».',
  'Documentation : https://developers.openai.com/codex/cli',
  'Codex est inclus dans les offres ChatGPT Free, Go, Plus et Pro, dans des limites d’usage que OpenAI ne publie pas en chiffres ; ce n’est PAS l’API OpenAI facturée à l’usage, qui n’est jamais utilisée.',
];
export const GEMINI_INSTALL_HELP = [
  'Important : Google a arrêté Gemini CLI pour les comptes Google personnels (erreur IneligibleTierError, renvoi vers Antigravity). Il ne fonctionne plus qu’avec une licence Code Assist payante ou Google Workspace. Pour un usage personnel : clé d’API Google AI Studio (quota gratuit) dans la fiche Gemini, ou un autre fournisseur.',
  'Installer Gemini CLI (une seule fois) : bouton « Installer » de cette fiche.',
  'Puis bouton « Se connecter (navigateur) » : Gemini CLI ouvre la page Google dans votre navigateur (« Login with Google »).',
  'Quota gratuit avec un compte Google personnel : 60 requêtes par minute et 1 000 par jour (https://github.com/google-gemini/gemini-cli). Aucune clé d’API n’est utilisée ; une configuration « clé d’API » ou « Vertex » est refusée.',
];
export const ANTIGRAVITY_INSTALL_HELP = [
  'EXPÉRIMENTAL : Antigravity CLI (commande « agy ») de Google, avec votre compte Google personnel, sans clé d’API.',
  'Installer Antigravity CLI : antigravity.google/download (programme officiel, pas de paquet npm).',
  'Se connecter une seule fois, dans un terminal : lancez « agy » et suivez la connexion Google. Candidature ne lit ni ne copie aucun jeton.',
  'Non vérifié : les limites d’usage des comptes personnels et l’autorisation d’un usage par un autre programme ne sont pas documentées par Google. Désactivé par défaut ; testez avec le bouton « Tester » avant de vous y fier.',
];
export const OLLAMA_INSTALL_HELP = [
  'Installer Ollama (une seule fois) : https://ollama.com/download',
  'Ouvrez l’application Ollama et téléchargez-y un modèle, par exemple qwen2.5:7b.',
  'Tout reste sur votre ordinateur (aucun compte, aucun abonnement). Les petits modèles locaux sont moins fiables en français : ils servent de secours ou d’économie.',
];

export const ENGINE_LABELS = { auto: 'Automatique (recommandé)', claude: 'Claude seul', codex: 'ChatGPT (Codex) seul', gemini: 'Gemini seul', antigravity: 'Antigravity (expérimental) seul', ollama: 'Ollama (local) seul', both: 'Claude + ChatGPT couplés', ...Object.fromEntries(API_IDS.map((id) => [id, `${API_PROVIDERS[id].label} seul (clé d'API)`])) };
export const ENGINE_NAMES = { claude: 'Claude Code', codex: 'ChatGPT (Codex)', gemini: 'Gemini CLI', antigravity: 'Antigravity CLI', ollama: 'Ollama (local)', ...Object.fromEntries(Object.entries(API_PROVIDERS).map(([k, v]) => [k, v.label])) };
/** Texte d'information affiché avant d'activer un moteur (où partent les données ?). */
export const PRIVACY = {
  claude: 'Vos CV, offres et messages sont envoyés à Anthropic via votre abonnement Claude.',
  codex: 'Vos CV, offres et messages sont envoyés à OpenAI via votre compte ChatGPT.',
  gemini: 'Vos CV, offres et messages sont envoyés à Google via votre compte Gemini (comptes personnels : arrêté par Google pour Gemini CLI, voir l’aide).',
  antigravity: 'Vos CV, offres et messages sont envoyés à Google via votre compte Google connecté dans Antigravity CLI (expérimental).',
  ollama: 'Tout reste sur votre ordinateur : aucun envoi vers Internet.',
  ...Object.fromEntries(API_IDS.map((id) => [id, API_PRIVACY(id)])),
};
