import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { makeMessage } from './normalize.js';
import { explainImapError } from '../imap.js';

/**
 * Lecture d'une boîte IMAP, LECTURE SEULE : dossier INBOX ouvert en consultation (EXAMINE), messages lus sans être marqués « lus » (BODY.PEEK).
 * Synchronisation INCRÉMENTALE par UID : on retient (UIDVALIDITY, dernier UID vu) ; au passage suivant seuls les UID supérieurs sont lus.
 * Si UIDVALIDITY change (boîte reconstruite), nouvelle lecture par date.
 * Authentification : mot de passe d'application.
 */
export function createImapSource({ account, getSecret, clientFactory }) {
  const settings = () => {
    const i = account.imap ?? {};
    const local = /^(127\.|localhost|::1)/.test(i.host ?? '');
    return { host: i.host, port: i.port || 993, security: i.security ?? 'ssl', local };
  };
  const makeClient = async () => {
    const s = settings();
    const secret = await getSecret();
    const auth = { user: secret.user || account.address, pass: secret.password };
    const opts = {
      host: s.host, port: s.port, secure: s.security === 'ssl', doSTARTTLS: s.security === 'starttls' ? true : undefined, auth, logger: false,
      ...(s.local ? { tls: { rejectUnauthorized: false } } : {}), // Proton Bridge : certificat local auto-signé, connexion 127.0.0.1 uniquement
    };
    const c = clientFactory ? clientFactory(opts) : new ImapFlow(opts);
    c.on?.('error', () => {});
    return { client: c, s };
  };
  const toMessage = async (source, uid, validity) => {
    const p = await simpleParser(source);
    return makeMessage({
      uid: `imap:${account.id}:${validity}:${uid}`,
      messageId: p.messageId ?? null,
      accountId: account.id,
      provider: account.provider,
      from: p.from?.value?.[0]?.address ?? '',
      fromName: p.from?.value?.[0]?.name ?? '',
      subject: p.subject ?? '',
      receivedAt: p.date ?? new Date(),
      text: p.text ?? '',
      html: p.html ? String(p.html) : '',
      threadId: null,
      headers: { 'auto-submitted': p.headers?.get('auto-submitted') ?? '', 'list-unsubscribe': p.headers?.get('list-unsubscribe') ?? '', 'in-reply-to': p.inReplyTo ?? '', references: [].concat(p.references ?? []).join(' ') },
    });
  };
  return {
    kind: 'imap',
    async test() {
      const { client, s } = await makeClient();
      try {
        await client.connect();
        const lock = await client.getMailboxLock('INBOX', { readOnly: true });
        try {
          return { address: account.address, messages: client.mailbox?.exists ?? 0 };
        } finally {
          lock.release();
        }
      } catch (e) {
        throw new Error(explainImapError(e, s));
      } finally {
        try { await client.logout(); } catch { /* déjà fermée */ }
      }
    },
    async fetchNew({ sinceDays = 30, max = 150, state = {} } = {}) {
      const { client, s } = await makeClient();
      const messages = [];
      let next = { ...state };
      let mode = 'full';
      try {
        await client.connect();
        const lock = await client.getMailboxLock('INBOX', { readOnly: true });
        try {
          const validity = String(client.mailbox?.uidValidity ?? '0');
          let uids;
          if (state.uidValidity === validity && state.lastUid) {
            uids = ((await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true })) || []).filter((u) => u > state.lastUid);
            mode = 'incremental';
          } else {
            uids = (await client.search({ since: new Date(Date.now() - sinceDays * 86400_000) }, { uid: true })) || [];
          }
          let lastUid = state.uidValidity === validity ? state.lastUid ?? 0 : 0;
          // incrémental : les plus anciens d'abord (aucun message sauté si plus de `max` nouveaux) ; première lecture : les plus récents
          const picked = mode === 'incremental' ? uids.slice(0, max) : uids.slice(-max);
          for (const uid of picked) {
            const m = await client.fetchOne(String(uid), { source: true }, { uid: true }); // BODY.PEEK : le message reste « non lu »
            if (m?.source) messages.push(await toMessage(m.source, uid, validity));
            lastUid = Math.max(lastUid, uid);
          }
          next = { uidValidity: validity, lastUid, syncedAt: new Date().toISOString() };
        } finally {
          lock.release();
        }
      } catch (e) {
        throw new Error(explainImapError(e, s));
      } finally {
        try { await client.logout(); } catch { /* déjà fermée */ }
      }
      return { messages, state: next, mode };
    },
  };
}
