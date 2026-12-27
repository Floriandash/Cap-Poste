import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { processSendQueue, recoverInterrupted, resolveUncertain, reviewChecks, approvedWithoutQueue, sendJournal } from '../src/sending/queue.js';
import { checkOfferOnline, cleanClosedOffers } from '../src/triage.js';
import { syncAutoTasks } from '../src/org-auto.js';
import { deleteTask, updateTask } from '../src/organisation.js';

const status = (db, id) => A.getApplicationByJob(db, id).status;
let seq = 0;
function ready(ctx) {
  const n = ++seq;
  const id = saveOffer(ctx.db, offerBase({ sourceId: `c${n}`, url: `https://ok.example.test/${n}`, company: `Société ${n}`, title: `Chargé de communication ${n}` })).id;
  ctx.db.prepare("UPDATE job_offers SET contact_email = 'rh@acme-test.fr' WHERE id = ?").run(id);
  ctx.db.prepare("UPDATE applications SET status = 'READY', cv_resume_id = (SELECT id FROM resumes LIMIT 1), cover_letter = 'Madame, Monsieur', email_subject = 'Candidature', email_body = 'Bonjour' WHERE job_id = ?").run(id);
  return id;
}
/** Ligne de file telle qu'un arrêt brutal la laisse. */
function interrupted(ctx, jobId, { trial = 0 } = {}) {
  A.approve({ ...ctx, requireLetter: false }, jobId);
  const app = A.getApplicationByJob(ctx.db, jobId);
  return Number(ctx.db.prepare(`INSERT INTO send_queue (application_id, job_id, idem_key, channel, fingerprint, recipient, trial, status, due_at, created_at)
    VALUES (?,?,?,'email','x','rh@acme-test.fr',?,'sending',?,?)`).run(app.id, jobId, `crash${jobId}abcdef`, trial, new Date().toISOString(), new Date().toISOString()).lastInsertRowid);
}
const row = (ctx, q) => ctx.db.prepare('SELECT * FROM send_queue WHERE id = ?').get(q);
const never = async () => assert.fail('aucun envoi ne doit être tenté');
async function web(ctx) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(srv.url + p)).text();
  const post = (p, form = {}) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { get, post, close: () => srv.server.close() };
}

test('bug 1 : la fiche renvoie vers « À valider » ; une approbation sans envoi est expliquée et se reprend', async () => {
  const ctx = await seededCtx({});
  const id = ready(ctx);
  const w = await web(ctx);
  try {
    assert.match(await w.get(`/offer/${id}`), new RegExp(`href="/a-valider\\?id=${id}"`));
    const r = await w.post(`/offer/${id}/approve`);
    assert.equal(r.headers.get('location'), `/a-valider?id=${id}`);
    assert.equal(status(ctx.db, id), 'READY');
    A.approve({ ...ctx, requireLetter: false }, id); // état laissé par l'ancien bouton
    assert.deepEqual(approvedWithoutQueue(ctx.db).map((x) => x.job_id), [id]);
    assert.match(await w.get(`/offer/${id}`), /aucun envoi n’est programmé/);
    assert.match(await w.get('/a-valider'), /Approuvées sans envoi programmé/);
    assert.equal((await w.post(`/offer/${id}/revoke`, { vers: 'a-valider' })).headers.get('location'), `/a-valider?id=${id}`);
    assert.equal(status(ctx.db, id), 'READY');
    assert.equal(approvedWithoutQueue(ctx.db).length, 0);
  } finally { w.close(); }
});

test('bug 1 : retirer l’approbation annule l’envoi programmé (jamais deux lignes en attente)', async () => {
  const ctx = await seededCtx({});
  const id = ready(ctx);
  A.approve({ ...ctx, requireLetter: false }, id);
  const app = A.getApplicationByJob(ctx.db, id);
  ctx.db.prepare("INSERT INTO send_queue (application_id, job_id, idem_key, channel, fingerprint, status, due_at, created_at) VALUES (?,?,'k1abcdef','email','x','pending',?,?)").run(app.id, id, new Date().toISOString(), new Date().toISOString());
  A.revoke(ctx, id);
  assert.equal(ctx.db.prepare('SELECT status FROM send_queue').get().status, 'cancelled');
});

test('bug 2 : une mention dans les offres similaires n’écarte pas l’annonce ; le doute est signalé', async () => {
  const page = (html) => ({ fetchImpl: async (u) => (String(u).endsWith('robots.txt') ? new Response('', { status: 404 }) : new Response(html)) });
  const check = async (html) => (await checkOfferOnline('https://a.example/o', page(html))).status;
  const open = '<h1>Chargé de communication</h1><p>Postulez dès maintenant.</p>';
  for (const other of [
    '<aside><a>Autre offre : ce poste est pourvu</a></aside>',
    '<div class="similar-jobs"><div><p>Ce poste est pourvu</p></div></div>',
    '<h2>Offres similaires</h2><ul><li>Cette offre n’est plus disponible</li></ul>',
    '<div class="bloc"><span>Assistant RH : poste pourvu</span></div>',
    '<p>Si ce poste est pourvu, nous conservons votre CV.</p>',
  ]) assert.equal(await check(`<main>${open}${other}</main>`), 'incertaine', other);
  for (const closed of ['<p>Cette offre n’est plus disponible.</p>', '<h2>Offre expirée</h2>', '<p>Les candidatures sont closes.</p>', '<p>This job is no longer available</p>', '<p>L&rsquo;offre a été pourvue.</p>']) {
    assert.equal(await check(`<main>${open}${closed}</main><aside>Autres offres</aside>`), 'fermee', closed);
  }
  assert.equal(await check(`<body class="page has-related"><main>${open}</main></body>`), 'en_ligne');
});

test('bug 2 : ni les ambiguës, ni les offres que vous rouvrez, ni les anciens verdicts ne sont écartés', async () => {
  const ctx = await seededCtx({});
  const mk = (n) => saveOffer(ctx.db, offerBase({ sourceId: `t${n}`, company: `T ${n}`, url: `https://off.example.test/t${n}` })).id;
  const [doubt, closed, old] = [mk(1), mk(2), mk(3)];
  ctx.db.prepare("INSERT INTO offer_checks (job_id, status, checked_at, detail) VALUES (?,'fermee',?,'ancienne détection')").run(old, new Date().toISOString());
  const fetchImpl = async (u) => (String(u).endsWith('robots.txt') ? new Response('', { status: 404 }) : new Response(String(u).endsWith('t1') ? '<main>Offre<aside>poste pourvu</aside></main>' : '<main><p>Cette offre est expirée.</p></main>'));
  const run = () => cleanClosedOffers(ctx, { fetchImpl, sleep: async () => {} });
  assert.equal((await run()).closed, 1);
  assert.deepEqual([doubt, closed, old].map((i) => status(ctx.db, i) === 'CLOSED'), [false, true, false]);
  A.reopen(ctx, closed);
  assert.equal((await run()).closed, 0);
  assert.notEqual(status(ctx.db, closed), 'CLOSED');
});

test('bug 3 : un envoi interrompu passe « à vérifier », n’est jamais renvoyé et bloque une nouvelle validation', async () => {
  const ctx = await seededCtx({});
  const id = ready(ctx);
  const q = interrupted(ctx, id);
  assert.equal((await processSendQueue(ctx, { send: never })).sent, 0);
  assert.equal(row(ctx, q).status, 'uncertain');
  assert.equal(status(ctx.db, id), 'APPROVED');
  await processSendQueue(ctx, { send: never });
  A.revoke(ctx, id); // même après retrait de l'approbation
  assert.ok(reviewChecks(ctx, id).blocks.some((b) => /incertain/.test(b)));
  assert.equal(row(ctx, q).status, 'uncertain');
  assert.equal(sendJournal(ctx.db, { limit: 0 }).length, 1, 'reste visible même ancien');
  assert.throws(() => resolveUncertain(ctx, q, { outcome: 'not_sent' }), /Cochez/);
  resolveUncertain(ctx, q, { outcome: 'not_sent', confirmed: true });
  assert.equal(row(ctx, q).status, 'cancelled');
  assert.ok(!reviewChecks(ctx, id).blocks.length);
  assert.throws(() => resolveUncertain(ctx, q, { outcome: 'sent' }), /déjà vérifié/);
});

test('bug 3 : « il est parti » depuis l’écran ; envoi déjà consigné ou simulation réglés sans question', async () => {
  const ctx = await seededCtx({});
  const [a, b, c] = [ready(ctx), ready(ctx), ready(ctx)];
  const qa = interrupted(ctx, a);
  const qb = interrupted(ctx, b);
  const qc = interrupted(ctx, c, { trial: 1 });
  ctx.db.prepare("INSERT INTO email_events (application_id, direction, subject, received_at, category, processed_at) VALUES (?,'out','x',?,'APPLICATION',?)").run(A.getApplicationByJob(ctx.db, b).id, new Date().toISOString(), new Date().toISOString());
  assert.equal(recoverInterrupted(ctx), 3);
  assert.deepEqual([qa, qb, qc].map((q) => row(ctx, q).status), ['uncertain', 'sent', 'cancelled']);
  assert.deepEqual([a, b, c].map((i) => status(ctx.db, i)), ['APPROVED', 'APPLIED', 'READY']);
  const w = await web(ctx);
  try {
    assert.match(await w.get('/a-valider'), /À vérifier/);
    await w.post(`/a-valider/envoi/${qa}/verifier`, { outcome: 'sent' });
    assert.equal(row(ctx, qa).status, 'sent');
    assert.equal(status(ctx.db, a), 'APPLIED');
  } finally { w.close(); }
});

test('bug 3 : un envoi réellement en cours n’est pas pris pour un envoi interrompu', async () => {
  const ctx = await seededCtx({});
  const id = ready(ctx);
  A.approve({ ...ctx, requireLetter: false }, id);
  const full = A.getFull(ctx.db, id);
  const { fingerprintOf } = await import('../src/sending/queue.js');
  ctx.db.prepare("INSERT INTO send_queue (application_id, job_id, idem_key, channel, fingerprint, recipient, status, due_at, created_at) VALUES (?,?,'live1234','email',?,'rh@acme-test.fr','pending',?,?)")
    .run(full.app.id, id, fingerprintOf(full.app, full.offer), new Date().toISOString(), new Date().toISOString());
  let release;
  let calls = 0;
  const send = () => { calls++; return new Promise((r) => { release = r; }); };
  const first = processSendQueue(ctx, { send });
  await processSendQueue(ctx, { send });
  assert.equal(recoverInterrupted(ctx), 0);
  release({ sent: true, message: 'ok' });
  assert.equal((await first).sent, 1);
  assert.equal(calls, 1);
});

test('bug 4 : une tâche automatique supprimée ou réécrite n’est jamais recréée', async () => {
  const ctx = await seededCtx({});
  const id = ready(ctx);
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(new Date().toISOString(), id);
  const task = () => ctx.db.prepare("SELECT * FROM tasks WHERE application_id IS NOT NULL ORDER BY id DESC").get();
  assert.equal(syncAutoTasks(ctx.db).created, 1);
  deleteTask(ctx.db, task().id);
  assert.equal(syncAutoTasks(ctx.db).created, 0);
  ctx.db.prepare("UPDATE applications SET status = 'INTERVIEW' WHERE job_id = ?").run(id);
  assert.equal(syncAutoTasks(ctx.db).created, 1);
  updateTask(ctx.db, task().id, { description: 'mes notes' });
  assert.equal(syncAutoTasks(ctx.db).created, 0);
  // tâche créée avant le correctif, puis supprimée
  ctx.db.prepare('DELETE FROM app_events').run();
  ctx.db.prepare('DELETE FROM tasks').run();
  assert.equal(syncAutoTasks(ctx.db).created, 1);
  ctx.db.prepare('DELETE FROM app_events').run();
  deleteTask(ctx.db, task().id);
  assert.equal(syncAutoTasks(ctx.db).created, 0);
});
