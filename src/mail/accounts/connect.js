/**
 * « Connecter ma messagerie » : textes et données communs au terminal et au tableau de bord web pour les deux méthodes, dans cet ordre :
 *   1. navigateur  — vous ouvrez le webmail officiel et vous vous connectez vous-même (session locale, jamais de mot de passe ici) ;
 *   2. app-password — mot de passe d'application (activer la validation en 2 étapes, générer un mot de passe dédié) avec IMAP ;
 * Rien ici n'est fictif : la lecture automatique par navigateur n'existe que pour Outlook / Hotmail (voir mail/outlook-web.js).
 */
export const METHODS = [
  { id: 'browser', title: '1. Connexion par le navigateur', short: 'Vous ouvrez le webmail officiel et vous vous connectez vous-même.' },
  { id: 'app-password', title: '2. IMAP avec un mot de passe d’application', short: 'Validation en 2 étapes activée, puis un mot de passe unique dédié à Candidature : Gmail, Outlook, Yahoo, Orange, Free, Proton (Bridge), iCloud, autre IMAP.' },
];

/** Webmail officiel de chaque fournisseur (liens d'ouverture ; Candidature n'y saisit jamais rien). */
export const WEBMAIL = {
  gmail: ['Gmail', 'https://mail.google.com'],
  outlook: ['Outlook / Hotmail', 'https://outlook.live.com/mail/'],
  yahoo: ['Yahoo Mail', 'https://mail.yahoo.com'],
  icloud: ['iCloud Mail', 'https://www.icloud.com/mail'],
  proton: ['Proton Mail', 'https://mail.proton.me'],
  orange: ['Orange', 'https://messagerie.orange.fr'],
  free: ['Free', 'https://webmail.free.fr'],
  laposte: ['La Poste', 'https://www.laposte.net'],
  gmx: ['GMX', 'https://www.gmx.fr'],
};

/** Lecture automatique par navigateur : seulement là où elle est réellement programmée et vérifiée. */
export const BROWSER_READERS = ['outlook'];

export const APP_PASSWORD_NOTE = 'Un mot de passe d’application est un mot de passe unique, créé chez votre fournisseur pour UNE application (ici Candidature). Il est différent du code de la validation en 2 étapes reçu par SMS ou affiché par une application d’authentification, et différent de votre mot de passe principal, que Candidature ne demande jamais. Vous pouvez le révoquer à tout moment chez le fournisseur sans changer votre mot de passe.';

/** Où générer un mot de passe d'application, selon le fournisseur ; `available:false` = méthode non prévue ou peu fiable → alternative. */
export const APP_PASSWORD = {
  gmail: { available: true, url: 'https://myaccount.google.com/apppasswords', steps: ['Activez la validation en 2 étapes sur votre compte Google (myaccount.google.com → Sécurité).', 'Ouvrez myaccount.google.com/apppasswords, donnez un nom (par exemple « Candidature ») et créez le mot de passe : 16 lettres, à copier tout de suite.', 'Dans Gmail, vérifiez que l’IMAP est activé (Paramètres → Transfert et POP/IMAP).'], alternative: 'Pas de page « mots de passe d’application » (compte professionnel dont l’administrateur l’interdit, ou Advanced Protection) : utilisez la connexion par navigateur pour consulter votre boîte, ou demandez à l’administrateur d’autoriser les mots de passe d’application.' },
  outlook: { available: true, url: 'https://account.microsoft.com/security', steps: ['Activez la vérification en deux étapes (account.microsoft.com → Sécurité → Options de sécurité avancées).', 'Dans la même page, section « Mots de passe d’application » : créez-en un et copiez-le.', 'L’IMAP d’Outlook.com doit être autorisé (Outlook → Paramètres → Courrier → Synchroniser le courrier).'], alternative: 'Microsoft refuse souvent les mots de passe d’application, et ne les propose pas pour les comptes professionnels ou scolaires : utilisez alors la connexion par navigateur (Outlook Web).' },
  yahoo: { available: true, url: 'https://login.yahoo.com/account/security', steps: ['Activez la vérification en deux étapes (Sécurité du compte Yahoo).', 'Dans la même page : « Générer un mot de passe d’application », nom « Candidature », puis copiez le mot de passe affiché.'], alternative: 'Si Yahoo ne propose pas l’option : utilisez la connexion par navigateur pour consulter votre boîte.' },
  icloud: { available: true, url: 'https://account.apple.com', steps: ['Activez l’authentification à deux facteurs sur votre identifiant Apple.', 'Connexion et sécurité → « Mots de passe pour app » → créez-en un pour Candidature. L’identifiant est votre adresse iCloud complète.'], alternative: null },
  orange: { available: true, url: 'https://messagerie.orange.fr', steps: ['Votre espace client Orange → Messagerie → Sécurité : créez un mot de passe dédié aux applications si l’accès est refusé avec le mot de passe habituel.', 'Autorisez l’accès par logiciel (IMAP) dans les paramètres de la messagerie.'], alternative: null },
  free: { available: true, url: 'https://webmail.free.fr', steps: ['Identifiant : votre adresse Free complète ; mot de passe : celui de la messagerie Free (compte dédié à la messagerie).', 'Vérifiez que l’IMAP est activé dans les paramètres de la messagerie.'], alternative: null },
  proton: { available: false, url: 'https://proton.me/mail/bridge', steps: [], alternative: 'Proton ne propose pas de mot de passe d’application : installez Proton Bridge (payant côté Proton, local), qui génère un mot de passe dédié au logiciel et un serveur IMAP local — choisissez « Proton » dans le formulaire IMAP.' },
};
