import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

test('accueil : objectif, à faire, agenda, dix offres au plus ; les anciennes adresses répondent', async () => {
  const ctx = await seededCtx({});
  ctx.config.scoreReview = 60;
  for (let i = 0; i < 8; i++) {
    const id = saveOffer(ctx.db, offerBase({ sourceId: `h${i}`, title: `Poste ${i}`, company: `Société ${i}`, url: `https://x.example/${i}` })).id;
    ctx.db.prepare('UPDATE applications SET match_score=? WHERE job_id=?').run(90 - i, id);
  }
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    const home = await get('/');
    assert.match(home, /Objectif du jour/);
    for (const l of ['À regarder en premier', 'À faire', 'À venir']) assert.match(home, new RegExp(l));
    assert.equal((home.match(/class="offer-row/g) ?? []).length, 8, 'une ligne par offre, dix au plus');
    assert.match(home, /Aucune recherche pour l’instant/);
    assert.ok(!home.includes('État du système'));
    assert.match(home, /href="\/all[^"]*">Toutes les offres \(8\)/);
    for (const p of ['jour', 'semaine', 'mois']) {
      assert.equal((await fetch(`${srv.url}/?stats=${p}`)).status, 200);
    }
    assert.match(await get('/?vue=traiter&liste=1'), /<h1>Offres<\/h1>/, 'ancienne liste : page Offres');
  } finally { srv.server.close(); }
});
