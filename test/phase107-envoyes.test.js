import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { matchSentToOffers, suggestionKey } from '../src/sent-matching.js';
import { readSentEnvelopes, sentFolderName } from '../src/mail/sent.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const ACCOUNT = { id: 'acc1', address: 'candidat@example.test', method: 'imap', imap: { host: 'imap.example.test', port: 993, security: 'ssl' } };
const msgs = [
  { uid: 11, date: '2026-11-03T09:00:00.000Z', to: ['rh@mairie-test.fr'], subject: 'Candidature' },
  { uid: 12, date: '2026-11-04T09:00:00.000Z', to: ['contact@acme.example.test'], subject: 'Candidature chef de projet - Acme' },
  { uid: 13, date: '2026-11-05T09:00:00.000Z', to: ['famille@example.test'], subject: 'Nouvelles de la semaine' },
];
const offersRows = [
  { job_id: 1, company: 'Mairie de Test', job_title: 'Chargé de communication', contact_email: 'rh@mairie-test.fr', status: 'REVIEW' },
  { job_id: 2, company: 'Acme', job_title: 'Chef de projet', contact_email: null, status: 'DISCOVERED' },
  { job_id: 3, company: 'Déjà Suivi', job_title: 'Poste', contact_email: 'rh@deja.test', status: 'APPLIED' },
];

test('rapprochement : adresse de candidature (forte) ou entreprise dans l’objet (possible) ; envoyé ou ignoré : rien', () => {
  const r = matchSentToOffers([{ accountId: 'acc1', messages: [...msgs, { uid: 14, date: '2026-11-06T09:00:00.000Z', to: ['rh@deja.test'], subject: 'Déjà Suivi' }] }], offersRows);
  assert.deepEqual(r.map((s) => [s.jobId, s.confidence]), [[2, 'possible'], [1, 'forte']], 'la plus récente d’abord');
  const dismissed = new Set([suggestionKey('acc1', 11, 1)]);
  assert.deepEqual(matchSentToOffers([{ accountId: 'acc1', messages: msgs }], offersRows, dismissed).map((s) => s.jobId), [2], 'un message ignoré ne revient pas');
});

test('rapprochement : une seule proposition par annonce, la plus fiable', () => {
  const r = matchSentToOffers([{ accountId: 'acc1', messages: [
    { uid: 1, date: '2026-11-01T09:00:00.000Z', to: ['x@y.test'], subject: 'Chef de projet chez Acme' },
    { uid: 2, date: '2026-11-02T09:00:00.000Z', to: ['contact@acme.example.test'], subject: 'Candidature' },
  ] }], [offersRows[1]]);
  assert.equal(r.length, 1);
  assert.equal(r[0].confidence, 'possible');
});

/** Faux client IMAP : lecture seule attendue. Toute écriture est enregistrée et fait échouer le test. */
function fakeImap(messages) {
  const calls = [];
  const client = {
    on() {},
    async connect() { calls.push(['connect']); },
    async list() { calls.push(['list']); return [{ path: 'INBOX' }, { path: 'Éléments envoyés', specialUse: '\\Sent' }]; },
    async getMailboxLock(folder, opts) { calls.push(['lock', folder, opts?.readOnly === true]); return { release() { calls.push(['release']); } }; },
    async *fetch(range, query) { calls.push(['fetch', Object.keys(query).join(',')]); for (const m of messages) yield { uid: m.uid, internalDate: m.date, envelope: { to: m.to.map((address) => ({ address })), subject: m.subject } }; },
    async logout() { calls.push(['logout']); },
  };
  return { calls, factory: () => client };
}

test('lecture du dossier Envoyés : boîte ouverte en lecture seule, enveloppes seulement, aucune écriture', async () => {
  const fake = fakeImap(msgs);
  const r = await readSentEnvelopes({ account: ACCOUNT, getSecret: async () => ({ password: 'x' }), clientFactory: fake.factory, sinceDays: 60, now: new Date('2026-11-09T10:00:00Z') });
  assert.equal(r.folder, 'Éléments envoyés');
  assert.equal(r.messages.length, 3);
  assert.deepEqual(r.messages[0].to, ['rh@mairie-test.fr']);
  assert.ok(fake.calls.some((c) => c[0] === 'lock' && c[2] === true), 'ouverture en lecture seule');
  assert.equal(fake.calls.find((c) => c[0] === 'fetch')[1], 'envelope,internalDate,uid', 'aucun corps de message demandé');
  assert.ok(!fake.calls.some((c) => /append|flag|move|delete|store|copy/i.test(c.join(' '))));
  assert.equal(sentFolderName([{ path: 'INBOX' }, { path: 'Sent' }]), 'Sent');
});

test('page Candidatures : bandeau, « Oui » enregistre la candidature à la date du message, « Non » la fait disparaître', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ sourceId: 's1', company: 'Mairie de Test', title: 'Chargé de communication', contactEmail: 'rh@mairie-test.fr' })).id;
  const jobId = A.getApplicationByJob(ctx.db, id)?.job_id ?? id;
  ctx.sentProvider = async () => ({ sources: [{ accountId: 'acc1', messages: [{ uid: 21, date: '2026-11-03T09:00:00.000Z', to: ['rh@mairie-test.fr'], subject: 'Candidature' }] }], errors: [] });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await get('/candidatures?vue=liste');
    assert.match(page, /Ces candidatures, vous les avez envoyées/);
    assert.match(page, /Mairie de Test/);
    assert.match(page, /à l’adresse de candidature/);
    const key = suggestionKey('acc1', 21, jobId);
    const bad = await fetch(`${srv.url}/suivi/sent/confirm`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ job: String(jobId), at: '2026-11-03T09:00:00.000Z', key }) });
    assert.equal(bad.status, 403, 'sans jeton CSRF : refusé');
    const ok = await post('/suivi/sent/confirm', { job: String(jobId), at: '2026-11-03T09:00:00.000Z', key });
    assert.equal(ok.status, 302);
    const row = ctx.db.prepare('SELECT status, applied_at, notes FROM applications WHERE job_id = ?').get(jobId);
    assert.equal(row.status, 'APPLIED');
    assert.equal(row.applied_at, '2026-11-03T09:00:00.000Z', 'date du message');
    assert.match(row.notes, /dossier Envoyés/);
    assert.ok(!(await get('/candidatures?vue=liste')).includes('Ces candidatures, vous les avez envoyées'), 'plus proposée une fois confirmée');
  } finally { srv.server.close(); }
});

test('refus (« Non ») : la proposition disparaît sans rien enregistrer', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ sourceId: 's2', company: 'Acme', title: 'Chef de projet', contactEmail: 'rh@acme.example.test' })).id;
  const jobId = A.getApplicationByJob(ctx.db, id)?.job_id ?? id;
  ctx.sentProvider = async () => ({ sources: [{ accountId: 'acc1', messages: [{ uid: 31, date: '2026-11-03T09:00:00.000Z', to: ['rh@acme.example.test'], subject: 'Candidature' }] }], errors: [] });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    assert.match(await (await fetch(`${srv.url}/candidatures?vue=liste`)).text(), /Ces candidatures/);
    const r = await fetch(`${srv.url}/suivi/sent/ignore`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, key: suggestionKey('acc1', 31, jobId) }) });
    assert.equal(r.status, 302);
    assert.ok(!(await (await fetch(`${srv.url}/candidatures?vue=liste`)).text()).includes('Ces candidatures, vous les avez envoyées'));
    assert.equal(ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(jobId).status, 'DISCOVERED', 'rien d’enregistré');
  } finally { srv.server.close(); }
});
