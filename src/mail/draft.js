/**
 * BROUILLON DE CANDIDATURE : le message est déposé dans le dossier « Brouillons » de votre boîte (IMAP APPEND), relu puis envoyé par vous.
 * Rien n'est envoyé, rien n'est supprimé ni déplacé. Sans compte connecté, le même message est proposé en fichier .eml à ouvrir dans Outlook ou Gmail.
 */
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { connectImap } from './imap-connect.js';

/** Message brut (RFC 5322) prêt à être déposé dans un dossier ou téléchargé. */
export async function buildDraftRaw({ from = '', to = '', subject = '', text = '', attachments = [], inReplyTo = null, references = [] }) {
  const composer = new MailComposer({
    ...(from ? { from } : {}),
    ...(to ? { to } : {}),
    subject,
    text,
    ...(inReplyTo ? { inReplyTo } : {}), // réponse : le brouillon rejoint le fil de discussion d'origine
    ...(references.length ? { references } : {}),
    attachments: attachments.map((a) => ({ filename: a.name, content: a.content, contentType: a.contentType })),
    headers: { 'X-Unsent': '1' }, // indicateur « brouillon » reconnu par Outlook : ouvert comme nouveau message, pas comme message reçu
  });
  return composer.compile().build();
}

/** Nom du dossier des brouillons : celui annoncé par le serveur (attribut « \Drafts »), sinon les noms usuels. */
export function draftsFolderName(list) {
  const special = list.find((f) => (f.specialUse ?? '') === '\\Drafts');
  if (special) return special.path;
  const usual = ['Drafts', 'Brouillons', '[Gmail]/Brouillons', 'INBOX.Drafts'];
  return list.find((f) => usual.includes(f.path))?.path ?? 'Drafts';
}

/**
 * Dépose UN brouillon dans le dossier des brouillons du compte (IMAP APPEND, marqué « brouillon » et « lu »). Aucun envoi.
 * @returns {Promise<{folder:string}>}
 */
export async function appendDraftImap({ account, getSecret, clientFactory, raw }) {
  const client = await connectImap({ account, getSecret, clientFactory });
  try {
    const folder = draftsFolderName(await client.list());
    await client.append(folder, raw, ['\\Draft', '\\Seen']);
    return { folder };
  } finally {
    await client.logout().catch(() => {});
  }
}
