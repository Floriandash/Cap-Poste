import dns from 'node:dns/promises';

/**
 * CATALOGUE des fournisseurs de messagerie. Un compte se connecte par IMAP avec un mot de passe d'application (jamais le mot de passe
 * principal), ou par le navigateur (Outlook Web, voir mail/outlook-web.js). Lecture seule. La connexion OAuth a été retirée en 0.12.0.
 *
 *  - `imap`  : réglages du serveur ; `guide` : étapes à suivre chez le fournisseur.
 *  - `validated` : ce qui a été vérifié (documentation officielle ou connexion réelle). Rien ici n'a été exercé avec un vrai compte pendant le développement.
 */
export const PROVIDERS = {
  gmail: {
    label: 'Gmail (Google)',
    domains: ['gmail.com', 'googlemail.com'],
    mx: [/google\.com\.?$/i, /googlemail\.com\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.gmail.com', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.gmail.com', port: 465, security: 'ssl' },
    guide: ['IMAP Gmail : activez la validation en 2 étapes, puis créez un « mot de passe d’application » sur myaccount.google.com/apppasswords et utilisez-le ici (jamais votre mot de passe Google).'],
    validated: 'Réglages IMAP publics de Google ; à valider avec un vrai compte.',
  },
  yahoo: {
    label: 'Yahoo Mail',
    domains: ['yahoo.fr', 'yahoo.com', 'ymail.com', 'rocketmail.com'],
    mx: [/yahoodns\.net\.?$/i, /yahoo\.com\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.mail.yahoo.com', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.mail.yahoo.com', port: 465, security: 'ssl' },
    guide: ['Yahoo → Sécurité du compte → « Générer un mot de passe d’application », puis utilisez-le ici (jamais votre mot de passe Yahoo).'],
    validated: 'Réglages IMAP publics de Yahoo ; à valider avec un vrai compte.',
  },
  outlook: {
    label: 'Outlook / Hotmail / Live / Microsoft 365',
    domains: ['outlook.com', 'outlook.fr', 'hotmail.com', 'hotmail.fr', 'live.com', 'live.fr', 'msn.com'],
    mx: [/olc\.protection\.outlook\.com\.?$/i, /hotmail\.com\.?$/i],
    methods: ['imap'],
    imap: { host: 'outlook.office365.com', port: 993, security: 'ssl' },
    smtp: { host: 'smtp-mail.outlook.com', port: 587, security: 'starttls' },
    guide: ['IMAP avec mot de passe d’application (comptes personnels, validation en 2 étapes requise : account.microsoft.com → Sécurité) : Microsoft le refuse souvent (et jamais pour les comptes professionnels ou scolaires) : utilisez alors la connexion par navigateur (Outlook Web).'],
    validated: 'Réglages IMAP publics de Microsoft ; à valider avec un vrai compte.',
  },
  icloud: {
    label: 'iCloud Mail',
    domains: ['icloud.com', 'me.com', 'mac.com'],
    mx: [/icloud\.com\.?$/i, /me\.com\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.mail.me.com', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.mail.me.com', port: 587, security: 'starttls' },
    guide: ['appleid.apple.com → Connexion et sécurité → « Mots de passe pour app », puis utilisez votre adresse iCloud complète comme identifiant.'],
    validated: 'Réglages IMAP publics d’Apple.',
  },
  orange: {
    label: 'Orange / Wanadoo',
    domains: ['orange.fr', 'wanadoo.fr'],
    mx: [/orange\.fr\.?$/i, /wanadoo\.fr\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.orange.fr', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.orange.fr', port: 465, security: 'ssl' },
    guide: ['Identifiant : votre adresse Orange complète. Mot de passe : celui de votre messagerie Orange ; si l’accès est refusé, créez un mot de passe dédié aux applications dans votre espace client Orange (Messagerie → Sécurité).', 'Vérifiez dans les paramètres de la messagerie Orange que l’accès par un logiciel (IMAP) est autorisé.'],
    validated: 'Réglages IMAP publics d’Orange ; à valider avec un vrai compte.',
  },
  free: {
    label: 'Free',
    domains: ['free.fr'],
    mx: [/free\.fr\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.free.fr', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.free.fr', port: 465, security: 'ssl' },
    guide: ['Identifiant : votre adresse Free complète. Mot de passe : celui de votre messagerie Free (espace abonné → Mes options → Messagerie).'],
    validated: 'Réglages IMAP publics de Free ; à valider avec un vrai compte.',
  },
  sfr: {
    label: 'SFR / Neuf',
    domains: ['sfr.fr', 'neuf.fr', 'cegetel.net'],
    mx: [/sfr\.fr\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.sfr.fr', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.sfr.fr', port: 465, security: 'ssl' },
    guide: ['Identifiant : votre adresse SFR complète. Mot de passe : celui de votre messagerie SFR (espace client → Mail → Paramètres).'],
    validated: 'Réglages IMAP publics de SFR ; à valider avec un vrai compte.',
  },
  laposte: {
    label: 'La Poste (laposte.net)',
    domains: ['laposte.net'],
    mx: [/laposte\.net\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.laposte.net', port: 993, security: 'ssl' },
    smtp: { host: 'smtp.laposte.net', port: 465, security: 'ssl' },
    guide: ['Mot de passe de votre messagerie laposte.net.'],
    validated: 'Réglages IMAP publics.',
  },
  gmx: {
    label: 'GMX',
    domains: ['gmx.fr', 'gmx.com', 'gmx.net'],
    mx: [/gmx\.(net|com|fr)\.?$/i],
    methods: ['imap'],
    imap: { host: 'imap.gmx.net', port: 993, security: 'ssl' },
    smtp: { host: 'mail.gmx.net', port: 587, security: 'starttls' },
    guide: ['GMX → Paramètres → POP3/IMAP : activez l’accès IMAP, puis utilisez le mot de passe du compte.'],
    validated: 'Réglages IMAP publics.',
  },
  proton: {
    label: 'Proton Mail (via Proton Mail Bridge)',
    domains: ['proton.me', 'protonmail.com', 'pm.me', 'protonmail.ch'],
    mx: [/protonmail\.ch\.?$/i, /proton\.me\.?$/i],
    methods: ['imap'],
    local: true,
    imap: { host: '127.0.0.1', port: 1143, security: 'starttls' },
    smtp: { host: '127.0.0.1', port: 1025, security: 'starttls' },
    guide: [
      'Proton Mail ne propose pas d’accès direct : installez l’application « Proton Mail Bridge » (https://proton.me/mail/bridge ; elle exige un abonnement Proton payant) et connectez-vous-y. Laissez-la ouverte.',
      'Dans Bridge → Paramètres de la boîte → copiez le NOM D’UTILISATEUR et le MOT DE PASSE générés par Bridge (différents de votre mot de passe Proton).',
      'Bridge écoute en local (127.0.0.1, port IMAP 1143 par défaut, STARTTLS) : rien ne passe par Internet sans chiffrement.',
    ],
    validated: 'Réglages par défaut de Proton Mail Bridge ; à valider avec un vrai compte.',
  },
  custom: {
    label: 'Autre fournisseur (IMAP)',
    domains: [],
    mx: [],
    methods: ['imap'],
    imap: { host: '', port: 993, security: 'ssl' },
    smtp: { host: '', port: 465, security: 'ssl' },
    guide: ['Renseignez le serveur IMAP, le port, le mode de sécurité (SSL/TLS sur 993, ou STARTTLS sur 143) et le mot de passe fournis par votre messagerie. Un mot de passe d’application est préférable quand le fournisseur en propose.'],
    validated: 'IMAP générique.',
  },
};

/** Envoi (SMTP) : réglages publics des fournisseurs, NON validés avec un vrai compte pendant le développement ; modifiables par compte. */
export const SMTP_VALIDATED = 'Réglages SMTP publics du fournisseur, non validés avec un vrai compte : utilisez « Tester la connexion d’envoi » (aucun message n’est envoyé) avant de vous y fier.';

export const SECURITY_MODES = { ssl: 'SSL/TLS (port 993, recommandé)', starttls: 'STARTTLS (port 143)' };

export const providerIds = () => Object.keys(PROVIDERS);

/** Fournisseur d'après le domaine de l'adresse. */
export function providerForEmail(email) {
  const d = String(email ?? '').split('@')[1]?.toLowerCase().trim();
  if (!d) return null;
  return providerIds().find((k) => PROVIDERS[k].domains.includes(d)) ?? null;
}

/**
 * Détection automatique : domaine connu, sinon enregistrements MX (Google Workspace, Microsoft 365, Proton avec domaine personnalisé…).
 * @returns {Promise<{provider:string|null, via:'domain'|'mx'|null, mx?:string[]}>}
 */
export async function detectProvider(email, { resolveMx = (d) => dns.resolveMx(d) } = {}) {
  const direct = providerForEmail(email);
  if (direct) return { provider: direct, via: 'domain' };
  const domain = String(email ?? '').split('@')[1]?.toLowerCase().trim();
  if (!domain) return { provider: null, via: null };
  try {
    const mx = (await resolveMx(domain)).sort((a, b) => a.priority - b.priority).map((r) => r.exchange);
    // Microsoft 365 (domaine professionnel ou scolaire) : l'IMAP à mot de passe d'application n'y est en général pas ouvert → navigateur
    if (mx.some((h) => /protection\.outlook\.com\.?$/i.test(h) && !/olc\.protection\.outlook\.com\.?$/i.test(h))) return { provider: 'outlook', via: 'mx', mx, hint: 'microsoft365' };
    for (const [id, p] of Object.entries(PROVIDERS)) if (mx.some((h) => p.mx.some((re) => re.test(h)))) return { provider: id, via: 'mx', mx };
    return { provider: null, via: 'mx', mx };
  } catch {
    return { provider: null, via: null };
  }
}

