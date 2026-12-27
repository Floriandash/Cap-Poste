import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildEml } from '../src/mail/eml.js';
import { createMailer } from '../src/mail/index.js';
import { offerRecommendedEmail, oneLine, digestEmail } from '../src/mail/templates.js';
import { sendNotification, notifyRecommended } from '../src/notify.js';
import { sendApplication as sendRaw, QUEUE_SEND } from '../src/apply.js';
const sendApplication = (ctx, id, o = {}) => sendRaw(ctx, id, { via: QUEUE_SEND, ...o });
import { runSearchPipeline } from '../src/pipeline.js';
import { saveOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { prepareApplication, approve, updateDraft } from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { seededCtx, offerBase, tmpDir, makeCtx, withLetterModel } from './helpers.js';
import { buildConfig } from '../src/config.js';

/** Transport de test « réel » : enregistre les messages (même forme que l'ancien envoi) ; aucun réseau. */
function realMailer(ctx, { fail = false } = {}) {
  const sent = [];
  const mailer = {
    kind: 'test',
    real: true,
    async send({ to, subject, text, html, attachments = [] }) {
      if (fail) throw new Error('Envoi refusé (test)');
      sent.push({ message: { subject, toRecipients: [].concat(to).map((address) => ({ emailAddress: { address } })), body: html ? { content: html } : { content: text }, attachments: attachments.map((x) => ({ name: x.name, contentType: x.contentType, contentBytes: Buffer.from(x.content).toString('base64') })) } });
      return { real: true, id: `t${sent.length}` };
    },
  };
  const config = buildConfig({ DATA_DIR: ctx.dir, NOTIFY_EMAIL: 'moi@example.org', CANDIDATE_EMAIL: 'moi@example.org', AUTO_APPLY: 'true', AUTO_APPLY_THRESHOLD: '85' });
  return { mailer, sent, config };
}

test('EML : sujet encodé, multipart, pièces jointes base64', () => {
  const eml = buildEml({ from: 'a@x.fr', to: 'b@y.fr', subject: '[Candidature] Offre recommandée – Société É', text: 'Bonjour é', html: '<p>Bonjour</p>', attachments: [{ name: 'CV é.pdf', contentType: 'application/pdf', content: Buffer.from('%PDF-1') }] });
  assert.match(eml, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(eml, /multipart\/mixed/);
  assert.match(eml, /Content-Disposition: attachment/);
  assert.ok(eml.includes(Buffer.from('%PDF-1').toString('base64')));
});

test('transport fichier : écrit dans outbox, n’envoie rien (real=false)', async () => {
  const ctx = makeCtx();
  const m = createMailer(ctx.config);
  assert.equal(m.real, false);
  const r = await m.send({ to: 'x@y.fr', subject: 'Test é', text: 'corps', html: '<b>corps</b>', attachments: [{ name: 'a.pdf', contentType: 'application/pdf', content: Buffer.from('x') }] });
  assert.equal(r.real, false);
  const files = fs.readdirSync(ctx.config.outboxDir);
  assert.ok(files.some((f) => f.endsWith('.eml')) && files.some((f) => f.endsWith('.txt')));
});

test('gabarits : formats d’objet demandés, contenu complet, injection neutralisée', async () => {
  const ctx = withLetterModel(await seededCtx());
  saveOffer(ctx.db, offerBase({ title: 'Chargé de communication\r\nBcc: evil@x.fr', company: '<b>Acme</b>', url: 'https://t/e1', sourceId: 'e1' }));
  await scorePending(ctx, {});
  await prepareApplication(ctx, 1, { prepareDocuments });
  const { getFull } = await import('../src/applications.js');
  const f = getFull(ctx.db, 1);
  const mail = offerRecommendedEmail({ offer: f.offer, app: f.app, why: f.why, vigilance: f.vigilance, resumeLabel: 'CV_ATS', baseUrl: 'http://127.0.0.1:3000' });
  assert.ok(!/[\r\n]/.test(mail.subject));
  assert.match(mail.subject, /^\[Candidature\] Offre recommandée – <b>Acme<\/b> – Chargé de communication Bcc: evil@x\.fr$/);
  for (const t of ['Entreprise :', 'Poste :', 'Localisation :', 'Contrat :', 'Salaire :', 'Score :', 'Pourquoi cette offre correspond', 'Points de vigilance', "Lien vers l'offre", 'CV recommandé : CV_ATS', 'Lettre générée']) assert.ok(mail.text.includes(t), t);
  assert.ok(mail.html.includes('&lt;b&gt;Acme&lt;/b&gt;') && !mail.html.includes('<b>Acme</b>'));
  assert.equal(oneLine('a\r\nb\tc'), 'a b c');
  assert.match(digestEmail({ date: '2026-10-07', stats: { newToday: 3, good: 80, goodCount: 1, reviewCount: 2, applied: 0, responses: 0, interviews: 0 }, top: [], pendingApproval: [], awaiting: [] }).subject, /^\[Résumé\] Recherche d'emploi – 3 nouvelles offres – 2026-10-07$/);
});

test('notifications : une seule par offre, destinataire = NOTIFY_EMAIL, plafond, seuil', async () => {
  const ctx = await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } });
  for (let i = 0; i < 3; i++) saveOffer(ctx.db, offerBase({ title: `Chargé de communication interne ${i}`, company: `Société ${i}`, url: `https://t/n${i}`, sourceId: `n${i}`, location: '92 - COURBEVOIE' }));
  saveOffer(ctx.db, offerBase({ title: 'Comptable', company: 'Z', url: 'https://t/z', sourceId: 'z', description: 'compta' }));
  await scorePending(ctx, {});
  const r1 = await notifyRecommended(ctx, { max: 2 });
  assert.deepEqual([r1.candidates, r1.sent], [2, 2]);
  const r2 = await notifyRecommended(ctx, { max: 10 });
  assert.equal(r2.sent, 1, 'reste 1 seule offre, les 2 premières ne sont pas renvoyées');
  assert.equal((await notifyRecommended(ctx, {})).sent, 0);
  const txt = fs.readdirSync(ctx.config.outboxDir).filter((f) => f.endsWith('.txt'));
  assert.equal(txt.length, 3);
  assert.match(fs.readFileSync(path.join(ctx.config.outboxDir, txt[0]), 'utf8'), /À : moi@example\.org/);
  const none = withLetterModel(await seededCtx({ env: { NOTIFY_EMAIL: '', CANDIDATE_EMAIL: '' } }));
  assert.equal((await sendNotification(none, { kind: 'x', refId: 1, email: { subject: 's', text: 't', html: '' } })).reason, 'no-recipient');
});

let seq = 0;
async function approvedWithEmail(ctx, { email = 'rh@acme.fr', score, company = `Acme ${++seq}`, title = 'Chargé de communication interne' } = {}) {
  saveOffer(ctx.db, offerBase({ title, company, url: `https://t/a${Math.random()}`, sourceId: String(Math.random()), contactEmail: email, location: '92 - SURESNES' }));
  await scorePending(ctx, {});
  const id = ctx.db.prepare('SELECT MAX(id) id FROM job_offers').get().id;
  await prepareApplication(ctx, id, { prepareDocuments });
  if (score != null) ctx.db.prepare('UPDATE applications SET match_score = ? WHERE job_id = ?').run(score, id);
  return id;
}

test('envoi d’une candidature : refus si non approuvée / sans courriel publié ; simulation ≠ envoi', async () => {
  const ctx = withLetterModel(await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } }));
  const id = await approvedWithEmail(ctx);
  await assert.rejects(() => sendApplication(ctx, id), /approuvées/);
  approve({ ...ctx, requireLetter: true }, id);
  const sim = await sendApplication(ctx, id);
  assert.equal(sim.simulated, true);
  assert.equal(ctx.db.prepare('SELECT status, applied_at FROM applications WHERE job_id = ?').get(id).status, 'APPROVED', 'statut inchangé en simulation');
  assert.ok(fs.readdirSync(ctx.config.outboxDir).some((f) => /candidature/i.test(f) && f.endsWith('.eml')));
  const noMail = await approvedWithEmail(ctx, { email: null });
  approve({ ...ctx, requireLetter: true }, noMail);
  await assert.rejects(() => sendApplication(ctx, noMail), /Aucune adresse e-mail de candidature publiée/);
});

test('envoi réel (transport de test) : APPLIED, contact, événement, notification, jamais deux fois', async () => {
  const base = withLetterModel(await seededCtx());
  const { mailer, sent, config } = realMailer(base);
  const ctx = { ...base, config, mailer };
  const id = await approvedWithEmail(ctx);
  approve({ ...ctx, requireLetter: true }, id);
  const dry = await sendApplication(ctx, id, { dryRun: true });
  assert.equal(sent.length, 0);
  assert.equal(dry.to, 'rh@acme.fr');
  const r = await sendApplication(ctx, id);
  assert.equal(r.sent, true);
  const [m1, m2] = sent;
  assert.equal(m1.message.toRecipients[0].emailAddress.address, 'rh@acme.fr');
  assert.deepEqual(m1.message.attachments.map((a) => a.name), ['CV - Jeanne Exemple.pdf', 'Lettre de motivation - Jeanne Exemple.pdf']);
  assert.ok(Buffer.from(m1.message.attachments[0].contentBytes, 'base64').subarray(0, 4).toString() === '%PDF');
  assert.match(m1.message.subject, /^Candidature : Chargé de communication interne, Jeanne Exemple/);
  assert.equal(m2.message.toRecipients[0].emailAddress.address, 'moi@example.org', 'notification « Candidature envoyée » à votre adresse');
  assert.match(m2.message.subject, /^\[Candidature envoyée\] Acme \d+ – /);
  const app = ctx.db.prepare('SELECT status, applied_at FROM applications WHERE job_id = ?').get(id);
  assert.equal(app.status, 'APPLIED');
  assert.ok(app.applied_at);
  assert.equal(ctx.db.prepare('SELECT submitted_via FROM applications WHERE job_id = ?').get(id).submitted_via, 'email', 'envoi confirmé par le transport');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM contacts').get().c, 1);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM email_events WHERE direction='out'").get().c, 1);
  await assert.rejects(() => sendApplication(ctx, id), /approuvées/);
  assert.equal(sent.length, 2);
});

test('échec d’envoi : statut inchangé, erreur journalisée', async () => {
  const base = withLetterModel(await seededCtx());
  const { mailer, config } = realMailer(base, { fail: true });
  const ctx = { ...base, config, mailer };
  const id = await approvedWithEmail(ctx);
  approve({ ...ctx, requireLetter: true }, id);
  await assert.rejects(() => sendApplication(ctx, id), /refusé/);
  assert.equal(ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(id).status, 'APPROVED');
  assert.ok(ctx.db.prepare("SELECT 1 FROM action_log WHERE action='apply.send' AND error IS NOT NULL").get());
});

test('CV adapté joint quand choisi (contenu différent de l’original)', async () => {
  const base = withLetterModel(await seededCtx());
  const { mailer, sent, config } = realMailer(base);
  const ctx = { ...base, config, mailer };
  const id = await approvedWithEmail(ctx);
  updateDraft(ctx, id, { cv_variant: 'adapted' });
  approve({ ...ctx, requireLetter: true }, id);
  await sendApplication(ctx, id);
  const cv = Buffer.from(sent[0].message.attachments[0].contentBytes, 'base64');
  const orig = fs.readFileSync(ctx.db.prepare('SELECT path FROM resumes WHERE id = (SELECT cv_resume_id FROM applications WHERE job_id = ?)').get(id).path);
  assert.notDeepEqual(cv, orig);
});

test('pipeline complet : recherche → score → brouillons → notifications, sans aucune candidature', async () => {
  const ctx = withLetterModel(await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } }));
  const offers = [
    { source: 'fake', sourceId: '1', url: 'https://x/1', title: 'Chargé de communication interne H/F', company: 'Groupe A', location: '92 - COURBEVOIE', contractType: 'CDI', description: 'Communication interne, newsletters, événements internes, WordPress, Canva. 3 ans.', contactEmail: 'rh@a.fr', publishedAt: new Date().toISOString() },
    { source: 'fake', sourceId: '2', url: 'https://x/2', title: 'Plombier', company: 'B', location: '92 - SURESNES', contractType: 'CDI', description: 'tuyaux', publishedAt: new Date().toISOString() },
  ];
  const r = await runSearchPipeline(ctx, { sources: [{ name: 'fake', enabled: true, fetch: async () => offers }], prepare: true });
  // « Plombier » est hors des métiers recherchés : écarté dès l'arrivée, ni enregistré ni analysé
  assert.equal(r.collected.inserted.length, 1);
  assert.equal(r.collected.rejected, 1);
  assert.equal(r.scored, 1);
  assert.equal(r.prepared, 1);
  assert.equal(r.notified.sent, 1);
  const st = ctx.db.prepare('SELECT status, cover_letter FROM applications ORDER BY job_id').all();
  assert.equal(st[0].status, 'READY');
  assert.ok(st[0].cover_letter);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM applications WHERE status = 'APPLIED' OR applied_at IS NOT NULL").get().c, 0);
  const r2 = await runSearchPipeline(ctx, { sources: [{ name: 'fake', enabled: true, fetch: async () => offers }] });
  assert.equal(r2.collected.inserted.length, 0);
  assert.equal(r2.notified.sent, 0, 'pas de seconde notification');
});

test('en-têtes d’e-mail : aucun saut de ligne injecté depuis un intitulé d’offre (EML et objet de candidature)', async () => {
  const ctx = withLetterModel(await seededCtx());
  const eml = buildEml({ from: 'a@x.fr', to: 'b@y.fr\r\nBcc: evil@x.fr', subject: 'Salut\r\nBcc: evil@x.fr', text: 't' });
  assert.ok(!/^Bcc:/m.test(eml), 'aucun en-tête Bcc injecté');
  const { buildApplicationEmail } = await import('../src/documents/application-email.js');
  const mail = buildApplicationEmail({ offer: { title: 'Chargé de com\r\nBcc: evil@x.fr', company: 'A', source: 'x' }, profile: ctx.profile });
  assert.ok(!/[\r\n]/.test(mail.subject));
});
