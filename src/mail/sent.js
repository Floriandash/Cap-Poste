/**
 * DOSSIER « ENVOYÉS » (lecture seule) : pour retrouver les candidatures envoyées hors de l'outil.
 * Seules les ENVELOPPES sont lues (date, destinataires, objet). Aucun corps de message n'est lu ni conservé.
 * La boîte est ouverte en lecture seule : aucun message n'est marqué, déplacé ou supprimé.
 */
import { connectImap } from './imap-connect.js';
import { draftsFolderName } from './draft.js';

/** Nom du dossier « Envoyés » : attribut serveur « \Sent », sinon les noms usuels. */
export function sentFolderName(list) {
  const special = list.find((f) => (f.specialUse ?? '') === '\\Sent');
  if (special) return special.path;
  const usual = ['Sent', 'Sent Items', 'Envoyés', '[Gmail]/Messages envoyés', 'INBOX.Sent'];
  return list.find((f) => usual.includes(f.path))?.path ?? 'Sent';
}

/** @returns {Promise<{folder:string, messages:{uid:number, date:string, to:string[], subject:string}[]}>} */
export async function readSentEnvelopes({ account, getSecret, clientFactory, sinceDays = 60, now = new Date() }) {
  const client = await connectImap({ account, getSecret, clientFactory });
  try {
    const folder = sentFolderName(await client.list());
    const lock = await client.getMailboxLock(folder, { readOnly: true });
    try {
      const since = new Date(now.getTime() - sinceDays * 86400_000);
      const messages = [];
      for await (const m of client.fetch({ since }, { envelope: true, internalDate: true, uid: true }, { uid: true })) {
        const env = m.envelope ?? {};
        messages.push({
          uid: m.uid,
          date: new Date(m.internalDate ?? env.date ?? Date.now()).toISOString(),
          to: (env.to ?? []).map((a) => String(a.address ?? '').toLowerCase()).filter(Boolean),
          subject: String(env.subject ?? '').slice(0, 200),
        });
      }
      return { folder, messages };
    } finally {
      lock.release();
    }
  } finally {
    await client.logout().catch(() => {});
  }
}
