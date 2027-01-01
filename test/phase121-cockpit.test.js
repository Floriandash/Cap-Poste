// Cockpit : décisions, pipeline, entretiens, relances, tâches et activité en requêtes ciblées ; aucune offre analysée, aucune IA, aucun second kanban.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { cockpitData } from '../src/cockpit.js';
import { homeCounters } from '../src/stats.js';
import { computeNotifications } from '../src/notifications.js';
import { boardData, moveCard } from '../src/kanban.js';
import { listApplications } from '../src/suivi-data.js';
import { relanceDue } from '../src/tracking.js';
import { addTask } from '../src/organisation.js';
import { syncAutoTasks } from '../src/org-auto.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

let n = 0;
const day = (d) => new Date(Date.now() + d * 86400_000).toISOString();
function mk(ctx, { score = 70, status = 'DISCOVERED', at = null, published = day(-2) } = {}) {
  const id = saveOffer(ctx.db, offerBase({ title: `Chargé de communication ${++n}`, company: `Société ${n}`, url: `https://t/ck${n}`, sourceId: `CK${n}` })).id;
  ctx.db.prepare('UPDATE applications SET match_score = ?, status = ?, applied_at = ? WHERE job_id = ?').run(score, status, at, id);
  ctx.db.prepare('UPDATE job_offers SET published_at = ? WHERE id = ?').run(published, id);
  return id;
}
const suggest = (ctx, id, to) => ctx.db.prepare("INSERT INTO status_suggestions (application_id, from_status, to_status, state, created_at) VALUES ((SELECT id FROM applications WHERE job_id = ?),'APPLIED',?,'pending',?)").run(id, to, day(0));

test('cockpit : décisions regroupées, pipeline, entretiens, relances et tâches', async () => {
  const ctx = await seededCtx(); ctx.config.scoreReview = 60;
  mk(ctx); mk(ctx, { score: 10 }); mk(ctx, { status: 'REVIEW' }); mk(ctx, { status: 'READY' });
  const ok = mk(ctx, { status: 'APPROVED' });
  const late = mk(ctx, { status: 'APPLIED', at: day(-10) }); knownContact(ctx, late);
  const noContact = mk(ctx, { status: 'APPLIED', at: day(-10) });
  const sug = mk(ctx, { status: 'APPLIED', at: day(-3) }); suggest(ctx, sug, 'REJECTED');
  const itw = mk(ctx, { status: 'APPLIED', at: day(-5) }); A.recordTracking(ctx, itw, { kind: 'entretien', at: day(3).slice(0, 16) });
  const passed = mk(ctx, { status: 'APPLIED', at: day(-9) }); A.recordTracking(ctx, passed, { kind: 'entretien', at: day(-2).slice(0, 16) });
  addTask(ctx.db, { title: 'En retard', dueOn: day(-1).slice(0, 10) }); addTask(ctx.db, { title: 'Lointaine', dueOn: day(40).slice(0, 10) });
  const c = cockpitData(ctx.db, ctx.config);
  const count = Object.fromEntries(c.pipeline.stages.map((s) => [s.code, s.count]));
  assert.deepEqual(count, { DISCOVERED: 1, REVIEW: 1, READY: 1, APPROVED: 1, APPLIED: 3, INTERVIEW: 2, OFFER: 0, REJECTED: 0, CLOSED: 0 }, 'offre sous le seuil non comptée');
  assert.deepEqual(c.interventions.map((x) => [x.key, x.count]), [['suggestion', 1], ['envoyer', 1], ['relire', 1]]);
  assert.equal(c.interventions.find((x) => x.key === 'envoyer').href, `/offer/${ok}/apply`);
  assert.deepEqual(c.interviews.map((x) => x.job_id), [itw], 'un entretien passé n’est plus « à venir »');
  assert.deepEqual(c.relances.items.map((x) => x.job_id), [late], 'sans contact ni décision : pas de relance proposée');
  assert.equal(c.relances.total, homeCounters(ctx.db, ctx.config).relancesRetard);
  assert.ok(noContact);
  assert.deepEqual(c.tasks.items.map((t) => [t.title, t.late]), [['En retard', true]]);
  assert.ok(c.activity.length && c.activity.every((a) => a.label));
});

test('relance : la règle SQL et la règle du suivi donnent le même résultat', async () => {
  const ctx = await seededCtx();
  const today = new Date().toISOString().slice(0, 10);
  for (const d of [-20, -8, -7, -6, -1]) for (const decision of [null, 'relancer', 'pas_de_relance']) for (const contact of [true, false]) {
    const id = mk(ctx, { status: 'APPLIED', at: day(d) }); if (contact) knownContact(ctx, id);
    ctx.db.prepare('UPDATE applications SET relance_decision = ? WHERE job_id = ?').run(decision, id);
  }
  const expected = listApplications(ctx.db).filter((r) => relanceDue(r) && relanceDue(r) <= today).length;
  assert.ok(expected > 0);
  assert.equal(cockpitData(ctx.db, ctx.config).relances.total, expected);
});

test('notifications : statut à confirmer signalé une fois, relance non répétée par sa tâche automatique', async () => {
  const ctx = await seededCtx();
  const late = mk(ctx, { status: 'APPLIED', at: day(-10) }); knownContact(ctx, late); syncAutoTasks(ctx.db);
  const s = mk(ctx, { status: 'APPLIED', at: day(-3) }); ctx.db.prepare('UPDATE applications SET response_at = ? WHERE job_id = ?').run(day(-1), s); suggest(ctx, s, 'INTERVIEW');
  const list = computeNotifications(ctx.db);
  assert.equal(list.filter((x) => /Société/.test(x.text)).length, 2, list.map((x) => x.text).join(' | '));
  assert.ok(list.some((x) => x.href === '/candidatures?vue=traiter#confirmer' && /Entretien/.test(x.text)));
});

test('kanban : une seule carte lue pour la déplacer, seules les offres gardées y sont', async () => {
  const ctx = await seededCtx(); ctx.config.scoreReview = 60;
  const id = mk(ctx); mk(ctx, { score: 5 });
  assert.equal(boardData(ctx.db, ctx.config).columns.find((c) => c.id === 'preparer').total, 0, 'une offre non gardée n’est pas une candidature');
  assert.equal((await moveCard(ctx, id, 'preparer')).ok, true);
  assert.equal(boardData(ctx.db, ctx.config).columns.find((c) => c.id === 'preparer').total, 1);
  assert.equal((await moveCard(ctx, 999999, 'preparer')).ok, false);
});

test('accueil : aucune IA appelée, actions sûres, rapide avec 3 000 offres', async () => {
  const ctx = await seededCtx();
  let ai = 0; ctx.llm = new Proxy({ available: true, availableFor: () => true, engines: {} }, { get: (t, k) => (k === 'json' ? async () => { ai++; return {}; } : t[k]) });
  const id = mk(ctx, { status: 'APPLIED', at: day(-10) }); knownContact(ctx, id);
  const cols = ctx.db.prepare('PRAGMA table_info(job_offers)').all().map((c) => c.name).filter((c) => c !== 'id');
  const copy = ctx.db.prepare(`INSERT INTO job_offers (${cols}) SELECT ${cols.map((c) => (['url', 'url_key', 'source_id', 'content_hash', 'fingerprint'].includes(c) ? `${c} || @i` : c === 'description' ? "replace(hex(zeroblob(1500)), '0', 'x ')" : c))} FROM job_offers WHERE id = @id`);
  const appRow = ctx.db.prepare("INSERT INTO applications (job_id, status, company, job_title, match_score, created_at, updated_at) VALUES (?, 'DISCOVERED', 'S', 'T', ?, ?, ?)");
  ctx.db.transaction(() => { for (let i = 0; i < 3000; i++) appRow.run(copy.run({ i: String(i), id }).lastInsertRowid, i % 100, day(0), day(0)); })();
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    await (await fetch(srv.url)).text();
    const t = performance.now();
    const page = await (await fetch(srv.url)).text();
    const ms = performance.now() - t;
    assert.ok(ms < 1000, `accueil en ${Math.round(ms)} ms`);
    assert.equal(ai, 0);
    assert.doesNotMatch(page, /id="kanban"/);
    assert.match(page, new RegExp(`href="/offer/${id}\\?onglet=suivi"><b>Relancer</b> 1 candidature`), 'une seule ligne « à relancer »');
    assert.match(await (await fetch(`${srv.url}/offer/${id}?onglet=suivi`)).text(), new RegExp(`action="/suivi/${id}/etape"`), 'le bouton mène là où la relance se note');
    await fetch(`${srv.url}/suivi/${id}/etape`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, kind: 'relance', back: '/' }) });
    assert.equal(cockpitData(ctx.db, ctx.config).relances.total, 0, 'relance notée');
  } finally { srv.server.close(); }
});
