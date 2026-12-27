/** Recherches enregistrées de la page Offres : un nom, des filtres, et le nombre d'offres arrivées depuis la dernière visite. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { MAX_SAVED, listSaved, saveSearch } from '../src/saved-searches.js';

const add = (ctx, id, title, at = new Date(Date.now() - 3 * 86400_000).toISOString()) => {
  const { id: job } = saveOffer(ctx.db, offerBase({ sourceId: id, url: `https://x.example/${id}`, company: `Société ${id}`, title, publishedAt: at }));
  ctx.db.prepare("UPDATE applications SET status='REVIEW' WHERE job_id=?").run(job);
  ctx.db.prepare('UPDATE job_offers SET published_at=?, discovered_at=? WHERE id=?').run(at, at, job);
  return job;
};
const boot = async (ctx) => {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  return {
    get: async (p) => (await fetch(srv.url + p)).text(),
    post: (p, form = {}, csrf = true) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) }),
    close: () => srv.server.close(),
  };
};
const loc = (r) => decodeURIComponent(r.headers.get('location') ?? '');
const chip = (page, name) => new RegExp(`<a class="saved-chip[^"]*" href="([^"]+)"[^>]*>${name}(?: <b>([^<]+)</b>)?</a>`).exec(page);

test('enregistrer, compter les nouvelles, ouvrir remet à zéro, supprimer', async () => {
  const ctx = await seededCtx({});
  add(ctx, 'a', 'Monteur vidéo');
  const w = await boot(ctx);
  try {
    assert.doesNotMatch(await w.get('/all'), /class="saved"/, 'rien à proposer sans filtre');
    assert.match(await w.get('/all?q=monteur'), /Enregistrer cette recherche[\s\S]*name="qs" value="q=monteur"[\s\S]*name="name" value="monteur"/);
    assert.equal((await w.post('/offres/recherches', { name: 'Vidéo', qs: 'q=monteur' }, false)).status, 403, 'jeton obligatoire');
    assert.match(loc(await w.post('/offres/recherches', { name: 'Vidéo', qs: 'q=monteur&tri=score&page=2' })), /^\/all\?q=monteur&msg=Recherche « Vidéo » enregistrée/);
    assert.equal(chip(await w.get('/all'), 'Vidéo')[2], undefined, 'rien de neuf tout de suite');

    await new Promise((r) => setTimeout(r, 5));
    add(ctx, 'b', 'Monteur truquiste', new Date().toISOString());
    add(ctx, 'c', 'Comptable', new Date().toISOString());
    const found = chip(await w.get('/all'), 'Vidéo');
    assert.equal(found[2], '1 nouvelle', 'seulement ce que la recherche trouve');

    const opened = await w.get(found[1].replace(/&amp;/g, '&'));
    assert.match(opened, /class="saved-chip on"/);
    assert.doesNotMatch(opened, /Comptable/);
    assert.match(opened, /Monteur truquiste[\s\S]{0,300}<em>Nouveau<\/em>/);
    assert.equal(chip(opened, 'Vidéo')[2], undefined, 'ouverte : le compteur repart de zéro');
    assert.match(opened, /action="\/offres\/recherches\/1\/supprimer"/);
    assert.doesNotMatch(opened, /Enregistrer cette recherche/);

    assert.match(loc(await w.post('/offres/recherches/1/supprimer', { back: '/all?q=monteur' })), /^\/all\?q=monteur&msg=Recherche supprimée/);
    assert.deepEqual(listSaved(ctx.db), []);
    assert.match(await w.get('/all?q=monteur'), /Monteur vidéo/, 'les offres restent');
  } finally { w.close(); }
});

test('refus clairs : sans filtre, sans nom, au-delà de douze ; mêmes filtres = même recherche renommée', async () => {
  const ctx = await seededCtx({});
  const search = ctx.config.search;
  assert.throws(() => saveSearch(ctx.db, search, 'Tout', 'periode=7j'), /mot-clé ou un filtre/);
  assert.throws(() => saveSearch(ctx.db, search, '  ', 'q=com'), /Donnez un nom/);
  saveSearch(ctx.db, search, 'Une', 'contrat=CDI&q=com');
  saveSearch(ctx.db, search, 'Deux', 'q=com&contrat=CDI');
  assert.deepEqual(listSaved(ctx.db).map((s) => s.name), ['Deux']);
  for (let i = 1; i < MAX_SAVED; i++) saveSearch(ctx.db, search, `R${i}`, `q=mot${i}`);
  assert.throws(() => saveSearch(ctx.db, search, 'De trop', 'q=autre'), /supprimez-en une/);
  const w = await boot(ctx);
  try {
    assert.match(loc(await w.post('/offres/recherches', { name: 'x', qs: 'q=autre', back: 'https://ailleurs.example/' })), /^\/all\?err=/, 'retour seulement dans l’application');
    assert.equal((await w.post('/offres/recherches/999/supprimer')).status, 302);
    assert.match(await w.get('/all?recherche=999'), /<h1>Offres<\/h1>/, 'recherche inconnue : la page s’ouvre quand même');
  } finally { w.close(); }
});
