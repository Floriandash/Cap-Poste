import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { buildConfig } from '../src/config.js';
import { sendApplication, QUEUE_SEND } from '../src/apply.js';
import { reviewChecks, validateApplication, processSendQueue, correctDeadline, newIdemKey, setSetting } from '../src/sending/queue.js';

const MIN = 60000;
let seq = 0;
async function setup() {
  const ctx = withLetterModel(await seededCtx({}));
  const sent = [];
  ctx.mailer = { kind: 'test', real: true, async send(m) { if (/^Candidature/.test(m.subject)) sent.push(m); return { real: true, id: `t${sent.length}` }; } };
  ctx.config = { ...ctx.config, ...buildConfig({ DATA_DIR: ctx.dir, CANDIDATE_EMAIL: 'moi@example.org' }) };
  setSetting(ctx.db, 'trial_off', '1');
  return { ctx, sent };
}
async function prepared(ctx, extra = {}) {
  const n = ++seq;
  const id = saveOffer(ctx.db, offerBase({ sourceId: `g${n}`, company: `Beta ${n}`, contactEmail: 'rh@beta.fr', url: `https://t.example/g${n}`, ...extra })).id;
  await A.prepareApplication(ctx, id, { prepareDocuments });
  return id;
}
const validate = (ctx, id, at) => validateApplication(ctx, id, { idemKey: newIdemKey(), fingerprint: reviewChecks(ctx, id, { at }).fingerprint, at });

test('date limite dépassée = blocage dur ; correction journalisée si mal extraite, puis validable', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  const raw = JSON.parse(ctx.db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(id).raw ?? '{}');
  ctx.db.prepare('UPDATE job_offers SET raw = ? WHERE id = ?').run(JSON.stringify({ ...raw, deadline: '2020-01-31' }), id);
  const c = reviewChecks(ctx, id);
  assert.ok(c.blocks.some((b) => /date limite dépassée/.test(b)));
  assert.throws(() => validate(ctx, id), /date limite dépassée/);
  assert.throws(() => correctDeadline(ctx, id, '31/12/2030'), /AAAA-MM-JJ/);
  correctDeadline(ctx, id, '2099-12-31');
  assert.ok(!reviewChecks(ctx, id).blocks.some((b) => /date limite/.test(b)));
  const log = ctx.db.prepare("SELECT detail FROM app_events WHERE detail LIKE 'date limite corrigée%'").all().map((r) => r.detail);
  assert.ok(log.some((d) => /2020-01-31 → 2099-12-31/.test(d)), 'correction journalisée');
  assert.ok(validate(ctx, id).row);
});

test('même entreprise sous 30 jours = blocage dur', async () => {
  const { ctx } = await setup();
  const a = await prepared(ctx, { company: 'Gamma SA' });
  const b = await prepared(ctx, { company: 'Gamma SA', title: 'Autre poste de communication' });
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = datetime('now','-5 days') WHERE job_id = ?").run(a);
  assert.ok(reviewChecks(ctx, b).blocks.some((x) => /déjà candidaté chez Gamma SA/.test(x)));
  assert.throws(() => validate(ctx, b), /déjà candidaté/);
});

test('envoi différé dépassé de plus d’une heure : il ne part pas, retour « à valider » avec alerte de reconfirmation', async () => {
  const { ctx, sent } = await setup();
  const id = await prepared(ctx);
  const t0 = new Date();
  validate(ctx, id, t0);
  const out = await processSendQueue(ctx, { at: new Date(t0.getTime() + 10 * MIN + 61 * MIN) });
  assert.equal(out.cancelled, 1);
  assert.equal(sent.length, 0, 'rien n’est parti');
  assert.equal(A.getApplicationByJob(ctx.db, id).status, 'READY');
  assert.ok(reviewChecks(ctx, id).alerts.some((a) => /reconfirmez/.test(a)));
  // un retard raisonnable (< 1 h) part bien
  const id2 = await prepared(ctx);
  validate(ctx, id2, t0);
  assert.equal((await processSendQueue(ctx, { at: new Date(t0.getTime() + 20 * MIN) })).sent, 1);
});

test('après une simulation (mode essai) la candidature repasse « à valider » avec un état clair', async () => {
  const { ctx, sent } = await setup();
  ctx.db.prepare("DELETE FROM app_settings WHERE key = 'trial_off'").run();
  const id = await prepared(ctx);
  const t0 = new Date();
  validate(ctx, id, t0);
  assert.equal((await processSendQueue(ctx, { at: new Date(t0.getTime() + 11 * MIN) })).simulated, 1);
  assert.equal(sent.length, 0);
  assert.equal(A.getApplicationByJob(ctx.db, id).status, 'READY');
  assert.ok(reviewChecks(ctx, id).alerts.some((a) => /déjà simulée en mode essai/.test(a)));
});

