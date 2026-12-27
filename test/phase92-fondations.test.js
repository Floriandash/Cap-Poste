import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, makeCtx } from './helpers.js';
import { openDb } from '../src/db/index.js';
import { backfillEvents, eventsOf } from '../src/events.js';
import { saveOffer } from '../src/db/jobs.js';
import { setStatus, recordExternalApplication, recordTracking, recordOutcome, getApplicationByJob } from '../src/applications.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const kinds = (db, appId) => db.prepare('SELECT * FROM app_events WHERE application_id = ? ORDER BY id').all(appId).map((e) => `${e.kind}${e.to_status ? `:${e.to_status}` : ''}`);

test('journal des étapes : création, statuts, appel, entretien, relance, réponse', async () => {
  const ctx = await seededCtx({});
  const r = saveOffer(ctx.db, offerBase({ sourceId: 'e1' }));
  const app = getApplicationByJob(ctx.db, r.id);
  assert.deepEqual(kinds(ctx.db, app.id), ['created:DISCOVERED']);
  setStatus(ctx, r.id, 'REVIEW');
  recordExternalApplication(ctx, r.id, { at: '2026-10-05T10:00:00.000Z', note: 'envoyée hors de l’outil' });
  recordTracking(ctx, r.id, { kind: 'appel', at: '2026-10-06T09:00' });
  recordTracking(ctx, r.id, { kind: 'relance', at: '2026-10-12' });
  recordTracking(ctx, r.id, { kind: 'entretien', at: '2026-10-20T14:30', place: 'Visio' });
  recordOutcome(ctx, r.id, { type: 'REFUSAL', note: 'poste pourvu' });
  assert.deepEqual(kinds(ctx.db, app.id), ['created:DISCOVERED', 'status:REVIEW', 'status:APPLIED', 'appel', 'relance', 'entretien', 'status:INTERVIEW', 'reponse', 'status:REJECTED']);
  const itw = eventsOf(ctx.db, app.id).find((e) => e.kind === 'entretien');
  assert.match(itw.detail, /2026-10-20 14:30/);
  assert.match(itw.detail, /Visio/);
});

test('rattrapage : les candidatures existantes reçoivent leur journal, une seule fois', () => {
  const db = openDb(':memory:');
  db.prepare("DELETE FROM state WHERE key = 'app_events_backfilled'").run();
  db.prepare("INSERT INTO job_offers (source, title, company, discovered_at, fingerprint, content_hash) VALUES ('t','Chargé','Acme','2026-10-01','f','h')").run();
  db.prepare("INSERT INTO applications (job_id, company, job_title, status, applied_at, relance_at, response_at, created_at, updated_at) VALUES (1,'Acme','Chargé','REJECTED','2026-10-05T10:00:00Z','2026-10-12','2026-10-14T08:00:00Z','2026-10-01T08:00:00Z','2026-10-14T08:00:00Z')").run();
  const n = backfillEvents(db);
  assert.ok(n >= 5);
  assert.deepEqual(db.prepare('SELECT kind, to_status FROM app_events ORDER BY at, id').all().map((e) => `${e.kind}${e.to_status ? `:${e.to_status}` : ''}`),
    ['created:DISCOVERED', 'status:APPLIED', 'relance', 'reponse', 'status:REJECTED']);
  assert.equal(backfillEvents(db), 0, 'jamais deux fois');
});

test('nouvelles tables et colonnes de la v0.17', () => {
  const db = openDb(':memory:');
  for (const t of ['app_events', 'checklists', 'tasks', 'checklist_templates', 'notes', 'reviews', 'interview_notes']) assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = ?").get(t), t);
  const cols = db.prepare('PRAGMA table_info(applications)').all().map((c) => c.name);
  for (const c of ['company_site', 'company_address', 'priority']) assert.ok(cols.includes(c), c);
});

test('script commun servi sans autoriser de script en ligne ; menu : surbrillance par préfixe', async () => {
  const ctx = await seededCtx({});
  const r = saveOffer(ctx.db, offerBase({ sourceId: 'n1' }));
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    const js = await fetch(`${srv.url}/static/app.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    assert.match(await js.text(), /window\.CAND/);
    assert.ok(!(((await fetch(`${srv.url}/aide`)).headers.get('content-security-policy')) ?? '').includes('script-src'), 'pas de script sur les pages qui n’en ont pas besoin');
    const nav = (path) => fetch(`${srv.url}${path}`).then((x) => x.text()).then((t) => t.match(/<nav class="tiles"[\s\S]*?<\/nav>/)[0]);
    assert.match(await nav('/suivi'), /<a href="\/candidatures" class="on" aria-current="page"/);
    assert.match(await nav('/calendrier'), /<a href="\/candidatures" class="on" aria-current="page"/);
    assert.match(await nav(`/offer/${r.id}`), /<a href="\/all" class="on" aria-current="page"/);
    assert.match(await nav('/all'), /<a href="\/all" class="on" aria-current="page"/);
  } finally {
    srv.server.close();
  }
});
