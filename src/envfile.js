import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';

/**
 * Lecture / écriture du fichier .env SANS l'ouvrir à la main : commentaires et ordre conservés, droits 0600,
 * valeurs secrètes jamais affichées. Le fichier .env est ignoré par Git (voir .gitignore).
 */

/** Variables connues, regroupées par menu. `secret` : jamais affichée en clair. `id` : identifiant, affiché abrégé. */
export const VARS = [
  { key: 'FT_CLIENT_ID', group: 'francetravail', label: 'Client ID France Travail', kind: 'id' },
  { key: 'FT_CLIENT_SECRET', group: 'francetravail', label: 'Client Secret France Travail', kind: 'secret' },
  { key: 'MAIL_TRANSPORT', group: 'outlook', label: 'Envoi des e-mails', type: 'choice', choices: [['file', 'Simulation (écrit dans data/outbox, rien ne part)'], ['browser', 'Lecture d’Outlook Web par navigateur (envoi simulé)'], ['imap', 'Lecture d’une autre messagerie par IMAP : Gmail, Proton, Orange, Free… (envoi simulé)']], def: 'file' },
  { key: 'OUTLOOK_WEB_URL', group: 'outlook', label: 'Adresse d’Outlook Web', help: 'compte professionnel : https://outlook.office.com/mail/', def: 'https://outlook.live.com/mail/0/inbox' },
  { key: 'OUTLOOK_WEB_MAX_MESSAGES', group: 'outlook', label: 'Outlook Web : messages lus par passage', type: 'number', def: '30' },
  { key: 'OUTLOOK_WEB_HEADLESS', group: 'outlook', label: 'Outlook Web : navigateur invisible', type: 'bool', def: 'true' },
  { key: 'OUTLOOK_WEB_BROWSER', group: 'outlook', label: 'Outlook Web : navigateur (chrome ou msedge)' },
  { key: 'OUTLOOK_WEB_BROWSER_PATH', group: 'outlook', label: 'Outlook Web : chemin du navigateur' },
  { key: 'OUTLOOK_WEB_DATE_ORDER', group: 'outlook', label: 'Outlook Web : ordre des dates (dmy ou mdy)', def: 'dmy' },
  { key: 'MAIL_IMAP_PROVIDER', group: 'mailing', label: 'Messagerie : fournisseur' },
  { key: 'MAIL_IMAP_USER', group: 'mailing', label: 'Messagerie : adresse / identifiant' },
  { key: 'MAIL_IMAP_PASSWORD', group: 'mailing', label: 'Messagerie : mot de passe d’application', kind: 'secret' },
  { key: 'MAIL_IMAP_HOST', group: 'mailing', label: 'Messagerie : serveur IMAP', help: 'vide : réglé par le fournisseur' },
  { key: 'MAIL_IMAP_PORT', group: 'mailing', label: 'Messagerie : port IMAP', type: 'number' },
  { key: 'MAIL_IMAP_MAX_MESSAGES', group: 'mailing', label: 'Messagerie : messages lus par passage', type: 'number', def: '100' },
  { key: 'TOKEN_ENCRYPTION_KEY', group: 'security', label: 'Phrase de chiffrement des jetons Outlook', kind: 'secret' },
  { key: 'AI_LEVEL', group: 'claude', label: 'Économie ou qualité', type: 'choice', choices: [['faible', 'Faible : le moins d’appels possible'], ['equilibre', 'Équilibré (recommandé)'], ['extra', 'Extra : modèle performant pour rédiger']], def: 'equilibre' },
  { key: 'AI_MODE', group: 'claude', label: 'Mode IA', type: 'choice', choices: [['auto', 'Claude Code si disponible'], ['local', 'Jamais d’IA (tout reste local)']], def: 'auto' },
  { key: 'CLAUDE_CODE_MODEL', group: 'claude', label: 'Modèle Claude', def: 'sonnet' },
  { key: 'AI_ENGINE', group: 'claude', label: 'Moteur IA', type: 'choice', choices: [['auto', 'Automatique (recommandé) : le meilleur moteur disponible par tâche'], ['claude', 'Claude Code seul'], ['codex', 'ChatGPT (Codex) seul'], ['gemini', 'Gemini CLI seul'], ['ollama', 'Ollama (local) seul'], ['both', 'Claude + ChatGPT couplés']], def: 'auto' },
  { key: 'AI_ROUTE_ANALYSIS', group: 'claude', label: 'Moteur : première analyse des offres', type: 'choice', choices: [['auto', 'Automatique (recommandé)'], ['claude', 'Claude Code'], ['codex', 'ChatGPT (Codex)'], ['gemini', 'Gemini CLI'], ['ollama', 'Ollama (local)'], ['local', 'Sans IA (règles locales)']], def: 'auto' },
  { key: 'AI_ROUTE_LETTER', group: 'claude', label: 'Moteur : lettres de motivation', type: 'choice', choices: [['auto', 'Automatique (recommandé)'], ['claude', 'Claude Code'], ['codex', 'ChatGPT (Codex)'], ['gemini', 'Gemini CLI'], ['ollama', 'Ollama (local)'], ['local', 'Sans IA (règles locales)']], def: 'auto' },
  { key: 'AI_ROUTE_REPLY', group: 'claude', label: 'Moteur : réponses des recruteurs', type: 'choice', choices: [['auto', 'Automatique (recommandé)'], ['claude', 'Claude Code'], ['codex', 'ChatGPT (Codex)'], ['gemini', 'Gemini CLI'], ['ollama', 'Ollama (local)'], ['local', 'Sans IA (règles locales)']], def: 'auto' },
  { key: 'AI_ROUTE_INTERVIEW', group: 'claude', label: 'Moteur : entretiens', type: 'choice', choices: [['auto', 'Automatique (recommandé)'], ['claude', 'Claude Code'], ['codex', 'ChatGPT (Codex)'], ['gemini', 'Gemini CLI'], ['ollama', 'Ollama (local)'], ['local', 'Sans IA (règles locales)']], def: 'auto' },
  { key: 'AI_ROUTE_PROFILE', group: 'claude', label: 'Moteur : lecture des CV', type: 'choice', choices: [['auto', 'Automatique (recommandé)'], ['claude', 'Claude Code'], ['codex', 'ChatGPT (Codex)'], ['gemini', 'Gemini CLI'], ['ollama', 'Ollama (local)'], ['local', 'Sans IA (règles locales)']], def: 'auto' },
  { key: 'AI_FALLBACK', group: 'claude', label: 'Moteur de secours si le moteur choisi est indisponible', type: 'bool', def: 'true' },
  { key: 'AI_EXCLUDE', group: 'claude', label: 'Moteurs désactivés (claude, codex, gemini, ollama ; « none » = aucun)', help: 'défaut : gemini,ollama (à activer depuis le menu IA)' },
  { key: 'GEMINI_BIN', group: 'claude', label: 'Chemin de la commande gemini', def: 'gemini' },
  { key: 'GEMINI_MODEL', group: 'claude', label: 'Modèle Gemini (vide = défaut)' },
  { key: 'OLLAMA_HOST', group: 'claude', label: 'Adresse d’Ollama', def: 'http://127.0.0.1:11434' },
  { key: 'OLLAMA_MODEL', group: 'claude', label: 'Modèle Ollama (vide = premier modèle installé)' },
  { key: 'OLLAMA_ALLOW_REMOTE', group: 'claude', label: 'Autoriser un Ollama sur un autre ordinateur (vos CV y seraient envoyés)', type: 'bool', def: 'false' },
  { key: 'AI_MAX_CALLS_CODEX', group: 'claude', label: 'Plafond d’appels ChatGPT (Codex) par exécution (0 = aucun)', type: 'number', def: '60' },
  { key: 'AI_MAX_CALLS_GEMINI', group: 'claude', label: 'Plafond d’appels Gemini par exécution (0 = aucun)', type: 'number', def: '60' },
  { key: 'AI_MAX_CALLS_OLLAMA', group: 'claude', label: 'Plafond d’appels Ollama par exécution (0 = aucun)', type: 'number', def: '0' },
  { key: 'AI_API_ENABLED', group: 'claude', label: 'Fournisseurs à clé d’API activés (openai, anthropic, google, mistral, grok, deepseek, kimi, perplexity, custom)', help: 'vide : aucun. Les clés elles-mêmes sont dans le coffre chiffré data/ai-vault.json (menu IA → Fournisseurs), jamais dans .env' },
  { key: 'AI_CUSTOM_URL', group: 'claude', label: 'Autre fournisseur : adresse de l’API compatible OpenAI', help: 'ex. https://openrouter.ai/api/v1' },
  { key: 'AI_CUSTOM_NAME', group: 'claude', label: 'Autre fournisseur : nom affiché' },
  { key: 'AI_MAX_CALLS_API', group: 'claude', label: 'Plafond d’appels par exécution pour chaque moteur à clé d’API (0 = aucun)', type: 'number', def: '60' },
  { key: 'AI_DAILY_API', group: 'claude', label: 'Plafond d’appels par jour pour chaque moteur à clé d’API (0 = aucun)', type: 'number', def: '300' },
  { key: 'AI_MODEL_OPENAI', group: 'claude', label: 'Modèle OpenAI (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_ANTHROPIC', group: 'claude', label: 'Modèle Claude (API) (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_GOOGLE', group: 'claude', label: 'Modèle Gemini (API) (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_MISTRAL', group: 'claude', label: 'Modèle Mistral (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_GROK', group: 'claude', label: 'Modèle Grok (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_DEEPSEEK', group: 'claude', label: 'Modèle DeepSeek (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_KIMI', group: 'claude', label: 'Modèle Kimi (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_PERPLEXITY', group: 'claude', label: 'Modèle Perplexity (clé d’API ; vide = défaut)' },
  { key: 'AI_MODEL_CUSTOM', group: 'claude', label: 'Modèle autre fournisseur (clé d’API ; vide = défaut)' },
  { key: 'AI_DAILY_CLAUDE', group: 'claude', label: 'Plafond d’appels Claude par jour (0 = aucun)', type: 'number', def: '0' },
  { key: 'AI_DAILY_CODEX', group: 'claude', label: 'Plafond d’appels ChatGPT (Codex) par jour (0 = aucun)', type: 'number', def: '0' },
  { key: 'AI_DAILY_GEMINI', group: 'claude', label: 'Plafond d’appels Gemini par jour (quota gratuit Google : 1 000)', type: 'number', def: '900' },
  { key: 'AI_CACHE', group: 'claude', label: 'Cache des réponses IA (une même demande ne rappelle pas un moteur)', type: 'bool', def: 'true' },
  { key: 'AI_CACHE_DAYS', group: 'claude', label: 'Durée de conservation du cache (jours)', type: 'number', def: '30' },
  { key: 'CODEX_MODEL', group: 'claude', label: 'Modèle Codex (vide = défaut)' },
  { key: 'CODEX_BIN', group: 'claude', label: 'Chemin de la commande codex', def: 'codex' },
  { key: 'CLAUDE_CODE_MODEL_FAST', group: 'claude', label: 'Modèle Claude pour l’analyse des offres (vide = le même)', help: 'ex. haiku : plus rapide' },
  { key: 'AI_BATCH_SIZE', group: 'claude', label: 'Offres analysées par appel IA', type: 'number', def: '5' },
  { key: 'AI_CONCURRENCY', group: 'claude', label: 'Appels IA en parallèle (1 à 4)', type: 'number', def: '2' },
  { key: 'AI_AUTO_ANALYSES', group: 'claude', label: 'Offres analysées par l’IA par recherche (0 = score sans IA)', type: 'number', def: '0' },
  { key: 'AI_SEARCH_REFINE', group: 'claude', label: 'Analyse IA des offres prometteuses après la recherche (true/false)', type: 'text', def: 'true' },
  { key: 'AI_AUTO_DRAFTS', group: 'claude', label: 'Brouillons (CV + lettre) préparés sans clic par recherche', type: 'number', def: '0' },
  { key: 'AI_CV_SELECT', group: 'claude', label: 'Avis de l’IA pour choisir le CV (1 appel de plus par offre)', type: 'bool', def: 'false' },
  { key: 'AI_MAX_CALLS', group: 'claude', label: 'Appels IA maximum par exécution', type: 'number', def: '40' },
  { key: 'AI_TIMEOUT_SECONDS', group: 'claude', label: 'Délai maximal par appel IA (secondes)', type: 'number', def: '240' },
  { key: 'CLAUDE_BIN', group: 'claude', label: 'Chemin de la commande claude', def: 'claude' },
  { key: 'CANDIDATE_EMAIL', group: 'email', label: 'Votre adresse e-mail de candidature', help: 'vide : reprise depuis votre CV' },
  { key: 'NOTIFY_EMAIL', group: 'email', label: 'Adresse qui reçoit les notifications', help: 'vide : la même adresse' },
  { key: 'MAX_OFFER_EMAILS', group: 'email', label: 'E-mails « Offre recommandée » max par recherche', type: 'number', def: '10' },
  { key: 'MAX_DISTANCE_KM', group: 'search', label: 'Distance maximale (force le réglage)', type: 'number', help: 'vide : utilise le menu Recherche' },
  { key: 'HOME_CITY', group: 'search', label: 'Point de départ (force le réglage)' },
  { key: 'INCLUDE_REMOTE', group: 'search', label: 'Télétravail complet (force le réglage)', type: 'bool' },
  { key: 'UNKNOWN_LOCATION', group: 'search', label: 'Lieu inconnu (force le réglage)' },
  { key: 'SEARCH_TARGETS', group: 'search', label: 'Métiers ciblés (force le réglage)' },
  { key: 'MAX_AGE_DAYS', group: 'search', label: 'Ancienneté max des offres (force le réglage)', type: 'number' },
  { key: 'JOBSPY_PYTHON', group: 'search', label: 'JobSpy : commande Python', help: 'vide : python3' },
  { key: 'SCORE_GOOD', group: 'advanced', label: 'Seuil « très bonne correspondance »', type: 'number', def: '80' },
  { key: 'SCORE_REVIEW', group: 'advanced', label: 'Seuil « à examiner »', type: 'number', def: '60' },
  { key: 'DAILY_APPLICATION_GOAL', group: 'advanced', label: 'Objectif de candidatures par jour (tableau de bord)', type: 'number', def: '10' },
  { key: 'PORT', group: 'advanced', label: 'Port de l’interface web', type: 'number', def: '3000' },
  { key: 'DATA_DIR', group: 'advanced', label: 'Dossier des données', def: './data' },
];
export const varOf = (key) => VARS.find((v) => v.key === key);
export const isSecret = (key) => varOf(key)?.kind === 'secret' || /(SECRET|PASSWORD|TOKEN|_KEY$|API_KEY)/i.test(key);

/** Affichage sûr : un secret n'est JAMAIS montré, un identifiant est abrégé. */
export function display(key, value) {
  if (value === undefined || value === null || value === '') return 'non défini';
  const v = varOf(key);
  if (isSecret(key)) return '•••••••• (défini)';
  if (v?.kind === 'id') return `${String(value).slice(0, 4)}… (défini)`;
  return String(value);
}

const KV = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

export function formatValue(value) {
  const v = String(value);
  if (/[\r\n]/.test(v)) throw new Error('Valeur invalide : les retours à la ligne ne sont pas pris en charge');
  if (v === '' || /^[\w@%+=:,./~-]+$/.test(v)) return v;
  if (!v.includes('"')) return `"${v}"`;
  if (!v.includes("'")) return `'${v}'`;
  throw new Error('Valeur invalide : mélange de guillemets simples et doubles non pris en charge');
}

/** Lit les valeurs du fichier ({} s'il n'existe pas). */
export function readEnv(file) {
  return fs.existsSync(file) ? dotenv.parse(fs.readFileSync(file, 'utf8')) : {};
}

/**
 * Écrit des valeurs dans le .env en conservant le reste du fichier. `null` ⇒ la variable est vidée (KEY=).
 * Si le fichier n'existe pas, il est créé à partir de `template` (.env.example).
 */
export function setEnvValues(file, values, { template } = {}) {
  let text = '';
  if (fs.existsSync(file)) text = fs.readFileSync(file, 'utf8');
  else if (template && fs.existsSync(template)) text = fs.readFileSync(template, 'utf8');
  const lines = text === '' ? [] : text.replace(/\r\n/g, '\n').split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const pending = new Map(Object.entries(values));
  const out = [];
  for (const line of lines) {
    const m = line.match(KV);
    if (m && pending.has(m[1])) {
      const v = pending.get(m[1]);
      out.push(`${m[1]}=${v === null ? '' : formatValue(v)}`);
      pending.delete(m[1]);
      pending.set(`__done__${m[1]}`, true);
    } else if (m && pending.has(`__done__${m[1]}`)) {
      continue; // doublon : on ne garde que la première occurrence
    } else out.push(line);
  }
  for (const [k, v] of pending) if (!k.startsWith('__done__')) out.push(`${k}=${v === null ? '' : formatValue(v)}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${out.join('\n')}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return Object.keys(values);
}
