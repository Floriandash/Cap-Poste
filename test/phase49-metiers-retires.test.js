import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { purgeUnsentForRemovedTargets, enabledTargetIds } from '../src/maintenance/targets.js';

const T = (id, enabled = true) => ({ id, label: id, enabled, titles: [id === 'communication' ? 'communication' : 'business developer'], keywords: [] });

test('métier retiré : ses candidatures non envoyées disparaissent ; une offre encore liée à un autre métier actif est gardée ; les envoyées restent', async () => {
  const ctx = await seededCtx({});
  const before = { targets: [T('communication'), T('business')] };
  const after = { targets: [T('communication'), T('business', false)] };
  const mk = (title, n) => saveOffer(ctx.db, offerBase({ title, company: `Entreprise ${n}`, description: "", sourceId: `mt${n}`, url: `https://t.example/mt${n}` })).id;
  const onlyBiz = mk('Business developer B2B', 1);
  const comm = mk('Chargée de communication', 2);
  const sent = mk('Business developer envoyé', 3);
  const ins = (job, status) => ctx.db.prepare('UPDATE applications SET status = ? WHERE job_id = ?').run(status, job);
  ins(onlyBiz, 'REVIEW');
  ins(comm, 'READY');
  ins(sent, 'APPLIED');
  const n = purgeUnsentForRemovedTargets(ctx.db, before, after);
  assert.equal(n, 1);
  const left = ctx.db.prepare('SELECT job_id FROM applications ORDER BY job_id').all().map((r) => r.job_id);
  assert.ok(!left.includes(onlyBiz), 'offre seulement « business » non envoyée : supprimée');
  assert.ok(left.includes(comm), 'offre « communication » (métier actif) : gardée');
  assert.ok(left.includes(sent), 'envoyée : historique gardé');
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM state WHERE key = 'search_stale'").get().c, 1, 'nouvelle recherche demandée');
});

test('aucun métier retiré : rien ne change ; enabledTargetIds ignore les désactivés', () => {
  const ctx = { db: null };
  assert.deepEqual(enabledTargetIds({ targets: [T('a'), T('b', false)] }), ['a']);
  assert.equal(purgeUnsentForRemovedTargets(null, { targets: [T('a')] }, { targets: [T('a')] }), 0);
});
