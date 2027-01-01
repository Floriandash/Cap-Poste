import crypto from 'node:crypto';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

/**
 * Lecture d'une boîte e-mail quelconque par IMAP (Gmail, Proton Mail via Proton Bridge, Orange, Free, SFR, Yahoo, iCloud, Outlook.com…).
 *  - LECTURE SEULE : dossier ouvert en consultation (EXAMINE), messages lus sans les marquer « lus » (BODY.PEEK), aucune suppression ni déplacement ;
 *  - authentification par « mot de passe d'application » (jamais votre mot de passe principal) ou, pour Proton, par le mot de passe généré par Bridge ;
 *  - le mot de passe reste dans .env (ignoré par Git), jamais affiché, journalisé ni transmis à une IA.
 */
export const PROVIDERS = {
  gmail: {
    label: 'Gmail', host: 'imap.gmail.com', port: 993, secure: true, domains: ['gmail.com', 'googlemail.com'],
    help: ['Activez la validation en 2 étapes sur votre compte Google, puis créez un « mot de passe d’application » : myaccount.google.com/apppasswords.', 'Utilisez ce mot de passe de 16 lettres ici (pas votre mot de passe Google).'],
  },
  outlook: {
    label: 'Outlook.com / Hotmail / Live', host: 'outlook.office365.com', port: 993, secure: true, domains: ['outlook.com', 'outlook.fr', 'hotmail.com', 'hotmail.fr', 'live.com', 'live.fr', 'msn.com'],
    help: ['Compte Microsoft personnel : activez la validation en 2 étapes puis créez un « mot de passe d’application » (account.microsoft.com → Sécurité).', 'Si Microsoft refuse, utilisez plutôt « Outlook Web (navigateur) ».'],
  },
  yahoo: {
    label: 'Yahoo Mail', host: 'imap.mail.yahoo.com', port: 993, secure: true, domains: ['yahoo.fr', 'yahoo.com', 'ymail.com'],
    help: ['Yahoo → Sécurité du compte → « Générer un mot de passe d’application ».'],
  },
  icloud: {
    label: 'iCloud Mail', host: 'imap.mail.me.com', port: 993, secure: true, domains: ['icloud.com', 'me.com', 'mac.com'],
    help: ['appleid.apple.com → Connexion et sécurité → « Mots de passe pour app », puis utilisez votre adresse iCloud complète.'],
  },
  orange: {
    label: 'Orange / Wanadoo', host: 'imap.orange.fr', port: 993, secure: true, domains: ['orange.fr', 'wanadoo.fr'],
    help: ['Mot de passe de votre messagerie Orange ; si l’accès est refusé, créez un mot de passe d’application dans votre espace client Orange.'],
  },
  free: {
    label: 'Free', host: 'imap.free.fr', port: 993, secure: true, domains: ['free.fr'],
    help: ['Mot de passe de votre messagerie Free (espace abonné → Mes options → Messagerie).'],
  },
  sfr: {
    label: 'SFR / Neuf', host: 'imap.sfr.fr', port: 993, secure: true, domains: ['sfr.fr', 'neuf.fr', 'cegetel.net'],
    help: ['Mot de passe de votre messagerie SFR (espace client → Mail → Paramètres).'],
  },
  laposte: {
    label: 'La Poste (laposte.net)', host: 'imap.laposte.net', port: 993, secure: true, domains: ['laposte.net'],
    help: ['Mot de passe de votre messagerie laposte.net.'],
  },
  gmx: {
    label: 'GMX', host: 'imap.gmx.net', port: 993, secure: true, domains: ['gmx.fr', 'gmx.com', 'gmx.net'],
    help: ['GMX → Paramètres → POP3/IMAP : activez l’accès IMAP, puis utilisez le mot de passe du compte.'],
  },
  proton: {
    label: 'Proton Mail (via Proton Bridge)', host: '127.0.0.1', port: 1143, secure: false, domains: ['proton.me', 'protonmail.com', 'pm.me', 'protonmail.ch'], local: true,
    help: ['Proton Mail ne propose pas d’accès direct : installez l’application gratuite « Proton Mail Bridge » (abonnement payant requis par Proton), connectez-vous-y et laissez-la ouverte.', 'Dans Bridge → Paramètres de la boîte → copiez le NOM D’UTILISATEUR et le MOT DE PASSE générés par Bridge (différents de votre mot de passe Proton) et saisissez-les ici.'],
  },
  custom: { label: 'Autre fournisseur (IMAP)', host: '', port: 993, secure: true, domains: [], help: ['Renseignez le serveur IMAP, le port et le mot de passe fournis par votre messagerie.'] },
};

export const providerForEmail = (email) => {
  const d = String(email ?? '').split('@')[1]?.toLowerCase();
  return Object.keys(PROVIDERS).find((k) => PROVIDERS[k].domains.includes(d)) ?? null;
};

/** Paramètres de connexion effectifs (réglages explicites > préréglage du fournisseur). */
export function imapSettings(config) {
  const m = config.mail.imap ?? {};
  const preset = PROVIDERS[m.provider] ?? PROVIDERS.custom;
  return {
    provider: m.provider || 'custom',
    host: m.host || preset.host,
    port: m.port || preset.port,
    secure: m.host || m.port ? (m.secure ?? preset.secure) : preset.secure,
    user: m.user || '',
    password: m.password || '',
    local: Boolean(preset.local) || /^(127\.|localhost|::1)/.test(m.host || preset.host),
  };
}
export const imapConfigured = (config) => {
  const s = imapSettings(config);
  return Boolean(s.host && s.user && s.password);
};

/** Messages d'erreur clairs (le mot de passe n'y figure jamais). */
export function explainImapError(e, s = {}) {
  const t = `${e?.code ?? ''} ${e?.responseText || e?.message || e}`;
  if (e?.authenticationFailed || /auth|login|credentials|invalid/i.test(t)) {
    return s.local ? 'Identifiants refusés par Proton Bridge : recopiez le nom d’utilisateur et le mot de passe affichés dans Bridge.'
      : 'Identifiants refusés : utilisez un « mot de passe d’application » (pas le mot de passe principal), et vérifiez que l’accès IMAP est activé chez votre fournisseur.';
  }
  if (/ECONNREFUSED/.test(t)) return s.local ? 'Proton Bridge ne répond pas : lancez l’application Bridge et vérifiez qu’elle est connectée.' : 'Connexion refusée par le serveur : vérifiez le serveur et le port IMAP.';
  if (/ENOTFOUND|EAI_AGAIN/.test(t)) return 'Serveur introuvable : vérifiez l’adresse du serveur IMAP et votre connexion Internet.';
  if (/ETIMEDOUT|timeout/i.test(t)) return 'Le serveur ne répond pas (délai dépassé).';
  return t.slice(0, 200);
}

function makeClient(s, factory) {
  const opts = {
    host: s.host, port: s.port, secure: s.secure, auth: { user: s.user, pass: s.password }, logger: false,
    ...(s.local ? { tls: { rejectUnauthorized: false } } : {}), // Proton Bridge : certificat local auto-signé, connexion sur 127.0.0.1 uniquement
  };
  return factory ? factory(opts) : new ImapFlow(opts);
}

const toGraph = (parsed, uid) => ({
  id: `imap:${uid}:${crypto.createHash('sha1').update(String(parsed.messageId ?? `${parsed.subject}|${parsed.date}`)).digest('hex').slice(0, 10)}`,
  internetMessageId: parsed.messageId ?? null,
  subject: parsed.subject ?? '',
  from: { emailAddress: { address: parsed.from?.value?.[0]?.address ?? '', name: parsed.from?.value?.[0]?.name ?? '' } },
  receivedDateTime: (parsed.date ?? new Date()).toISOString(),
  bodyPreview: String(parsed.text ?? '').replace(/\s+/g, ' ').slice(0, 255),
  internetMessageHeaders: [['in-reply-to', parsed.inReplyTo], ['references', [].concat(parsed.references ?? []).join(' ')], ['list-unsubscribe', parsed.headers?.has?.('list-unsubscribe') ? 'oui' : '']].filter(([, v]) => v).map(([name, value]) => ({ name, value: String(value) })),
  body: parsed.html ? { contentType: 'html', content: String(parsed.html) } : { contentType: 'text', content: String(parsed.text ?? '') },
});

/**
 * Imite `mailer.graph` pour les requêtes GET de la boîte de réception : le reste du programme (réponses) n'a rien à changer.
 * Un seul passage par exécution (résultat gardé 10 min).
 */
export function createImapReader(config, { clientFactory, now = () => new Date(), cacheMs = 10 * 60 * 1000 } = {}) {
  let cache = null;
  async function load(since) {
    if (cache && now().getTime() - cache.at < cacheMs && cache.since <= since.getTime()) return cache.messages;
    const s = imapSettings(config);
    if (!s.host || !s.user || !s.password) throw new Error('Messagerie non configurée : renseignez l’adresse et le mot de passe d’application.');
    const client = makeClient(s, clientFactory);
    client.on?.('error', () => {});
    const max = Math.max(10, Math.min(300, config.mail.imap?.max ?? 100));
    const messages = [];
    try {
      await client.connect();
      const lock = await client.getMailboxLock('INBOX', { readOnly: true }); // consultation seule
      try {
        const uids = (await client.search({ since }, { uid: true })) || [];
        for (const uid of uids.slice(-max).reverse()) {
          const m = await client.fetchOne(String(uid), { source: true }, { uid: true }); // BODY.PEEK : le message reste « non lu »
          if (!m?.source) continue;
          messages.push(toGraph(await simpleParser(m.source), uid));
        }
      } finally {
        lock.release();
      }
    } catch (e) {
      throw new Error(explainImapError(e, s));
    } finally {
      try { await client.logout(); } catch { /* connexion déjà fermée */ }
    }
    cache = { at: now().getTime(), since: since.getTime(), messages };
    return messages;
  }
  return {
    kind: 'imap',
    async get(url) {
      if (!/\/me\/mailFolders\/inbox\/messages/.test(url)) throw new Error(`Requête non prise en charge par la lecture IMAP : ${url.split('?')[0]}`);
      const sinceIso = decodeURIComponent(url).match(/receivedDateTime ge ([0-9T:.\-Z]+)/)?.[1];
      const since = sinceIso ? new Date(sinceIso) : new Date(now().getTime() - 30 * 86400_000);
      const top = Number(url.match(/\$top=(\d+)/)?.[1] ?? 50);
      const all = await load(since);
      return { value: all.filter((m) => m.receivedDateTime >= since.toISOString()).slice(0, top) };
    },
  };
}

/** Test de connexion : combien de messages dans la boîte de réception ? (aucun contenu lu) */
export async function testImap(config, { clientFactory } = {}) {
  const s = imapSettings(config);
  if (!s.host || !s.user || !s.password) throw new Error('Messagerie non configurée : renseignez l’adresse et le mot de passe d’application.');
  const client = makeClient(s, clientFactory);
  client.on?.('error', () => {});
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX', { readOnly: true });
    try {
      return { account: s.user, host: s.host, messages: client.mailbox?.exists ?? 0 };
    } finally {
      lock.release();
    }
  } catch (e) {
    throw new Error(explainImapError(e, s));
  } finally {
    try { await client.logout(); } catch { /* ok */ }
  }
}
