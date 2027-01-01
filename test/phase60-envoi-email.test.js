import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { sendApplication as sendRaw, QUEUE_SEND } from '../src/apply.js';
const sendApplication = (ctx, id, o = {}) => sendRaw(ctx, id, { via: QUEUE_SEND, ...o });
import { saveOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { prepareApplication, approve } from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { accountsOf, AccountError } from '../src/mail/accounts/hub.js';
import { accountSender } from '../src/mail/sender.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

/** Faux serveur SMTP : enregistre ce qui serait envoyé ; aucun réseau. */
function fakeSmtp({ verifyError = null, sendError = null, rejected = [] } = {}) {
  const log = { options: [], sent: [], verified: 0 };
  const factory = (options) => {
    log.options.push(options);
    return {
      async verify() { log.verified++; if (verifyError) throw verifyError; return true; },
      async sendMail(msg) { if (sendError) throw sendError; log.sent.push(msg); return { messageId: `<id${log.sent.length}@test>`, response: '250 OK', rejected }; },
      close() {},
    };
  };
  return { factory, log };
}

async function setup({ smtp = fakeSmtp(), sending = true } = {}) {
  const ctx = withLetterModel(await seededCtx());
  ctx.mailDeps = { smtpFactory: smtp.factory };
  const hub = accountsOf(ctx);
  const acc = hub.addImap({ address: 'moi@gmail.com', provider: 'gmail', password: 'MOT-DE-PASSE-SYNTHETIQUE' });
  if (sending) hub.setSending(acc.id, true);
  saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne', company: 'Acme SA', url: 'https://t/x1', sourceId: 'x1', contactEmail: 'rh@acme.fr', location: '92 - SURESNES' }));
  await scorePending(ctx, {});
  const id = ctx.db.prepare('SELECT MAX(id) id FROM job_offers').get().id;
  await prepareApplication(ctx, id, { prepareDocuments });
  approve({ ...ctx, requireLetter: true }, id);
  return { ctx, hub, acc, id, smtp };
}
const status = (ctx, id) => ctx.db.prepare('SELECT status, applied_at FROM applications WHERE job_id = ?').get(id);

test('envoi par compte : désactivé par défaut, activation explicite, seulement les comptes IMAP ; aucun envoi sans compte autorisé', async () => {
  const { ctx, hub, acc, id } = await setup({ sending: false });
  assert.equal(accountSender(ctx), null, 'envoi désactivé par défaut');
  const sim = await sendApplication(ctx, id);
  assert.equal(sim.simulated, true, 'sans compte autorisé : simulation seulement');
  assert.equal(status(ctx, id).status, 'APPROVED');
  assert.throws(() => hub.setSending('inconnu', true), AccountError);
  hub.setSending(acc.id, true);
  assert.equal(accountSender(ctx).account.address, 'moi@gmail.com');
  hub.setSending(acc.id, false);
  assert.equal(accountSender(ctx), null);
  // le compte désactivé pour la lecture ne peut pas envoyer
  hub.setSending(acc.id, true);
  hub.setEnabled(acc.id, false);
  assert.equal(accountSender(ctx), null);
});

test('envoi par compte : confirmation obligatoire liée au destinataire, pièces jointes, un seul envoi, statut et suivi', async () => {
  const { ctx, id, smtp } = await setup();
  const dry = await sendApplication(ctx, id, { dryRun: true });
  assert.equal(dry.real, true);
  assert.equal(dry.from, 'moi@gmail.com');
  assert.equal(smtp.log.sent.length, 0, 'aperçu : rien n’est envoyé');
  await assert.rejects(() => sendApplication(ctx, id), /Confirmation requise/);
  await assert.rejects(() => sendApplication(ctx, id, { confirmedTo: 'autre@acme.fr' }), /Confirmation requise/, 'destinataire différent de celui affiché');
  assert.equal(smtp.log.sent.length, 0);
  assert.equal(status(ctx, id).status, 'APPROVED');
  const r = await sendApplication(ctx, id, { confirmedTo: 'RH@acme.fr' });
  assert.equal(r.sent, true);
  assert.equal(smtp.log.sent.length, 1);
  const m = smtp.log.sent[0];
  assert.equal(m.from, 'moi@gmail.com');
  assert.equal(m.to, 'rh@acme.fr');
  assert.ok(m.attachments.some((a) => /^CV - /.test(a.filename)));
  assert.ok(m.attachments.every((a) => Buffer.isBuffer(a.content) || a.content instanceof Uint8Array));
  assert.equal(status(ctx, id).status, 'APPLIED');
  const ev = ctx.db.prepare("SELECT from_addr, category FROM email_events WHERE direction = 'out'").get();
  assert.equal(ev.category, 'APPLICATION');
  assert.equal(ev.from_addr, 'moi@gmail.com');
  await assert.rejects(() => sendApplication(ctx, id, { confirmedTo: 'rh@acme.fr' }), /approuvées|déjà été envoyé/, 'jamais deux fois');
  assert.equal(smtp.log.sent.length, 1);
});

test('envoi par compte : échec du serveur → statut inchangé, message clair sans mot de passe ; destinataire refusé', async () => {
  const auth = Object.assign(new Error('Invalid login: 535 5.7.8 MOT-DE-PASSE-SYNTHETIQUE rejected'), { code: 'EAUTH', responseCode: 535 });
  const a = await setup({ smtp: fakeSmtp({ sendError: auth }) });
  await assert.rejects(() => sendApplication(a.ctx, a.id, { confirmedTo: 'rh@acme.fr' }), (e) => /Authentification refusée/.test(e.message) && !e.message.includes('MOT-DE-PASSE'));
  assert.equal(status(a.ctx, a.id).status, 'APPROVED');
  assert.equal(a.ctx.db.prepare("SELECT COUNT(*) n FROM email_events WHERE direction = 'out'").get().n, 0);
  const net = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
  const b = await setup({ smtp: fakeSmtp({ sendError: net }) });
  await assert.rejects(() => sendApplication(b.ctx, b.id, { confirmedTo: 'rh@acme.fr' }), /injoignable/);
  assert.equal(status(b.ctx, b.id).status, 'APPROVED');
  const c = await setup({ smtp: fakeSmtp({ rejected: ['rh@acme.fr'] }) });
  await assert.rejects(() => sendApplication(c.ctx, c.id, { confirmedTo: 'rh@acme.fr' }), /refusé le destinataire/);
  assert.equal(status(c.ctx, c.id).status, 'APPROVED');
});

test('test de connexion d’envoi : vérifie sans envoyer ; sécurité chiffrée imposée ; mot de passe jamais dans les options visibles', async () => {
  const smtp = fakeSmtp();
  const { hub, acc } = await setup({ smtp });
  const r = await hub.smtpTest(acc.id);
  assert.equal(r.host, 'smtp.gmail.com');
  assert.equal(smtp.log.verified, 1);
  assert.equal(smtp.log.sent.length, 0, 'aucun message envoyé par le test');
  const o = smtp.log.options[0];
  assert.equal(o.secure, true);
  assert.equal(o.port, 465);
  assert.throws(() => hub.setSending(acc.id, true, { host: 'smtp.exemple.fr', port: 25, security: 'none' }), /jamais en clair/);
  assert.ok(!JSON.stringify(hub.registry.get(acc.id)).includes('MOT-DE-PASSE'), 'le mot de passe n’est que dans le coffre');
  const bad = await setup({ smtp: fakeSmtp({ verifyError: Object.assign(new Error('x'), { code: 'EAUTH' }) }) });
  await assert.rejects(() => bad.hub.smtpTest(bad.acc.id), /Authentification refusée/);
});

