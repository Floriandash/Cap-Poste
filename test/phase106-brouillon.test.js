import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { buildDraftRaw, draftsFolderName, appendDraftImap } from '../src/mail/draft.js';
import { createDraftInMailbox, draftEmlFile } from '../src/apply.js';
import { prepareDocuments } from '../src/documents/prepare.js';

/** Faux client IMAP : enregistre chaque appel. Un envoi, une suppression ou un déplacement ferait échouer le test. */
function fakeImap({ list = [{ path: 'INBOX' }, { path: 'Brouillons', specialUse: '\\Drafts' }] } = {}) {
  const calls = [];
  const client = {
    on() {},
    async connect() { calls.push(['connect']); },
    async list() { calls.push(['list']); return list; },
    async append(folder, raw, flags) { calls.push(['append', folder, flags, Buffer.from(raw).toString('utf8')]); return { uid: 1 }; },
    async logout() { calls.push(['logout']); },
  };
  return { client, calls, factory: () => client };
}

const ACCOUNT = { id: 'acc1', address: 'candidat@example.test', method: 'imap', imap: { host: 'imap.example.test', port: 993, security: 'ssl' } };

test('brouillon : en-têtes, pièces jointes, indicateur « non envoyé », aucun envoi', async () => {
  const raw = (await buildDraftRaw({ from: 'candidat@example.test', to: 'rh@mairie-test.fr', subject: 'Candidature : chargé de communication', text: 'Madame, Monsieur,\n\nCorps.', attachments: [{ name: 'CV.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-fictif') }] })).toString('utf8');
  assert.match(raw, /^To: rh@mairie-test\.fr/m);
  assert.match(raw, /^Subject: =\?UTF-8\?/m, 'objet accentué encodé proprement');
  assert.match(raw, /X-Unsent: 1/);
  assert.match(raw, /filename=CV\.pdf/);
  assert.ok(!/^Bcc:/m.test(raw), 'aucun destinataire caché ajouté');
});

test('dossier des brouillons : celui annoncé par le serveur, sinon les noms usuels', () => {
  assert.equal(draftsFolderName([{ path: 'INBOX' }, { path: 'Sent Items', specialUse: '\\Sent' }, { path: 'Ébauches', specialUse: '\\Drafts' }]), 'Ébauches');
  assert.equal(draftsFolderName([{ path: 'INBOX' }, { path: '[Gmail]/Brouillons' }]), '[Gmail]/Brouillons');
  assert.equal(draftsFolderName([{ path: 'INBOX' }]), 'Drafts');
});

test('dépôt IMAP : APPEND dans Brouillons avec l’indicateur brouillon, puis déconnexion ; aucune autre commande', async () => {
  const fake = fakeImap();
  const r = await appendDraftImap({ account: ACCOUNT, getSecret: async () => ({ password: 'x' }), clientFactory: fake.factory, raw: Buffer.from('To: a@b.test\r\nSubject: s\r\n\r\ncorps') });
  assert.equal(r.folder, 'Brouillons');
  const names = fake.calls.map((c) => c[0]);
  assert.deepEqual(names, ['connect', 'list', 'append', 'logout']);
  const append = fake.calls.find((c) => c[0] === 'append');
  assert.deepEqual(append[2], ['\\Draft', '\\Seen']);
});

test('candidature : le brouillon est déposé avec le CV et la lettre, jamais envoyé', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'dr1', company: 'Mairie de Test', contactEmail: 'rh@mairie-test.fr' })).id;
  await prepareDocuments(ctx, id, { force: true });
  A.setStatus(ctx, id, 'REVIEW');
  ctx.db.prepare('UPDATE applications SET cv_resume_id = (SELECT id FROM resumes LIMIT 1), email_subject = ?, email_body = ? WHERE job_id = ?')
    .run('Candidature : chargé de communication', 'Madame, Monsieur,\n\nJe me permets de postuler.', id);
  const fake = fakeImap();
  const hub = { draftAccount: () => ACCOUNT, createDraft: async (accId, raw) => {
    const r = await appendDraftImap({ account: ACCOUNT, getSecret: async () => ({}), clientFactory: fake.factory, raw });
    return { folder: r.folder };
  } };
  const out = await createDraftInMailbox(ctx, id, { hub });
  assert.equal(out.folder, 'Brouillons');
  const appended = fake.calls.find((c) => c[0] === 'append')[3];
  assert.match(appended, /^To: rh@mairie-test\.fr/m);
  assert.match(appended, /^Subject: =\?UTF-8\?/m);
  assert.match(appended, /filename="?CV - /);
  assert.match(appended, /filename="?Lettre de motivation - /);
  assert.equal(A.getApplicationByJob(ctx.db, id).status, 'REVIEW', 'le statut ne change pas : rien n’est envoyé');
  assert.ok(!fake.calls.some((c) => /send|delete|move|store/i.test(c[0])));
});

test('sans boîte connectée : le brouillon reste disponible en fichier .eml', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'dr2', company: 'Acme', contactEmail: 'rh@acme.example.test' })).id;
  await prepareDocuments(ctx, id, { force: true });
  ctx.db.prepare('UPDATE applications SET cv_resume_id = (SELECT id FROM resumes LIMIT 1), email_subject = ?, email_body = ? WHERE job_id = ?').run('Objet', 'Corps du mail.', id);
  await assert.rejects(createDraftInMailbox(ctx, id, { hub: { draftAccount: () => null } }), /téléchargez le brouillon/);
  const eml = (await draftEmlFile(ctx, id)).toString('utf8');
  assert.match(eml, /^To: rh@acme\.example\.test/m);
  assert.match(eml, /X-Unsent: 1/);
});

test('candidature déjà envoyée : aucun brouillon', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'dr3' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ?, cv_resume_id = (SELECT id FROM resumes LIMIT 1), email_body = 'x' WHERE job_id = ?").run(new Date().toISOString(), id);
  await assert.rejects(draftEmlFile(ctx, id), /déjà envoyée/);
});

test('règle de sécurité : la seule écriture dans la boîte est le dépôt de brouillon (aucun envoi, suppression ni déplacement)', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const files = [];
  const walk = (d) => { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } };
  walk('src');
  // écritures IMAP uniquement (URLSearchParams.append n'a rien à voir avec la boîte)
  const writes = files.filter((f) => /\b(client|c)\.append\(|\.(messageDelete|messageMove|messageCopy|messageFlagsAdd|messageFlagsSet|messageFlagsRemove|mailboxCreate|mailboxDelete|mailboxRename)\(/.test(fs.readFileSync(f, 'utf8')));
  assert.deepEqual(writes.map((f) => path.normalize(f)), [path.normalize('src/mail/draft.js')]);
  const src = fs.readFileSync('src/mail/draft.js', 'utf8');
  assert.ok(!/messageDelete|messageMove|messageFlagsAdd|send/.test(src.replace(/\/\/.*$/gm, '').replace(/nodemailer|\bsendMail\b/g, '')), 'le module de brouillon n’envoie ni ne supprime rien');
});
