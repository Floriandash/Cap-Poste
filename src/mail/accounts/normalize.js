import crypto from 'node:crypto';
import { htmlToText, norm } from '../../util/text.js';

/**
 * Forme UNIQUE d'un message, quel que soit le fournisseur (Gmail API, IMAP, Microsoft Graph, Outlook Web). La couche métier
 * (réponses des recruteurs) ne connaît que cette forme.
 *
 * @typedef {object} NormalizedMessage
 * @property {string} uid           identifiant stable propre au compte (« gmail:<id> », « imap:<compte>:<validité>:<uid> »…)
 * @property {string|null} messageId  en-tête Message-ID (RFC 5322), commun à toutes les boîtes qui ont reçu ce message
 * @property {string} accountId
 * @property {string} provider
 * @property {string} from  @property {string} fromName  @property {string} subject
 * @property {string} receivedAt   ISO
 * @property {string} text         texte brut (ou issu du HTML)
 * @property {string} html
 * @property {string|null} threadId
 * @property {object} headers      quelques en-têtes utiles (auto-submitted, list-unsubscribe)
 * @property {string} fingerprint  empreinte de contenu (expéditeur + objet + minute + début du texte)
 */
export function fingerprintOf({ from, subject, receivedAt, text }) {
  const minute = String(receivedAt ?? '').slice(0, 16);
  const subj = norm(String(subject ?? '').replace(/^((re|tr|fw|fwd)\s*:\s*)+/i, ''));
  const body = norm(text).slice(0, 200);
  return crypto.createHash('sha1').update(`${String(from ?? '').toLowerCase()}|${subj}|${minute}|${body}`).digest('hex');
}

export function makeMessage({ uid, messageId = null, accountId, provider, from, fromName = '', subject = '', receivedAt, text = '', html = '', threadId = null, headers = {} }) {
  const body = text || (html ? htmlToText(html) : '');
  const when = receivedAt ? new Date(receivedAt).toISOString() : new Date().toISOString();
  const msg = { uid, messageId: messageId ? String(messageId).replace(/^<|>$/g, '') : null, accountId, provider, from: String(from ?? '').toLowerCase(), fromName, subject, receivedAt: when, text: body, html, threadId, headers };
  return { ...msg, fingerprint: fingerprintOf(msg) };
}

/** Message au format Microsoft Graph (aussi produit par la lecture d'Outlook Web) → forme unique. */
export function fromGraphMessage(m, { accountId = 'legacy', provider = 'outlook' } = {}) {
  const isHtml = m.body?.contentType?.toLowerCase() === 'html';
  return makeMessage({
    uid: `graph:${m.id}`,
    messageId: m.internetMessageId ?? null,
    accountId,
    provider,
    from: m.from?.emailAddress?.address ?? '',
    fromName: m.from?.emailAddress?.name ?? '',
    subject: m.subject ?? '',
    receivedAt: m.receivedDateTime,
    text: isHtml ? '' : (m.body?.content ?? m.bodyPreview ?? ''),
    html: isHtml ? m.body.content : '',
    threadId: m.conversationId ?? null,
    headers: Object.fromEntries((m.internetMessageHeaders ?? []).map((h) => [h.name.toLowerCase(), h.value])),
  });
}

/** Forme unique → message Graph minimal (pour ce qui lit encore ce format). */
export function toGraphShape(m) {
  return {
    id: m.uid,
    internetMessageId: m.messageId,
    subject: m.subject,
    from: { emailAddress: { address: m.from, name: m.fromName } },
    receivedDateTime: m.receivedAt,
    bodyPreview: m.text.slice(0, 255),
    body: m.html ? { contentType: 'html', content: m.html } : { contentType: 'text', content: m.text },
    conversationId: m.threadId,
  };
}
