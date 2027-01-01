/** Page Offres : toutes les dates par défaut, cent offres par page, recherche par mots, note minimale et télétravail ; contrôles redessinés. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { hasRemote, homeOffers, listOffers, readFilters } from '../src/offers-list.js';

const DAY = 86400_000;
const add = (ctx, id, o = {}, score = 70, days = 1) => {
  const at = new Date(Date.now() - days * DAY).toISOString();
  const { id: job } = saveOffer(ctx.db, offerBase({ sourceId: id, url: `https://x.example/${id}`, company: `Société ${id}`, publishedAt: at, ...o }));
  ctx.db.prepare("UPDATE applications SET status='REVIEW', match_score=? WHERE job_id=?").run(score, job);
  ctx.db.prepare('UPDATE job_offers SET match_score=?, published_at=?, discovered_at=? WHERE id=?').run(score, at, at, job);
  return job;
};
const search = { targets: [] };

test('mots-clés sans accents (tous exigés, texte de l’annonce compris), note minimale, télétravail', async () => {
  const ctx = await seededCtx({});
  const a = add(ctx, 'a', { title: 'Chargé de communication', description: 'Vidéo avec Premiere Pro et InDesign.', remote: 'télétravail partiel' }, 90);
  const b = add(ctx, 'b', { title: 'Community manager', description: 'Réseaux sociaux.' }, 55);
  const ids = (query) => listOffers(ctx.db, search, readFilters({ periode: 'tout', ...query }, search)).rows.map((r) => r.id).filter((id) => [a, b].includes(id));
  assert.deepEqual(ids({ q: 'video indesign' }), [a]);
  assert.deepEqual(ids({ q: 'video reseaux' }), [], 'chaque mot doit être présent');
  assert.deepEqual(ids({ q: 'société b' }), [b], 'nom de l’entreprise');
  assert.deepEqual(ids({ note: '75' }), [a]);
  assert.deepEqual(ids({ teletravail: '1' }), [a]);
  assert.deepEqual(ids({ note: 'abc' }).sort(), [a, b].sort(), 'valeur inconnue ignorée');
  assert.equal(hasRemote('Non précisé'), false);
  assert.equal(hasRemote(null), false);
  assert.equal(hasRemote('télétravail possible'), true);
});

test('page Offres : les anciennes offres sont là par défaut, la période reste au choix ; l’accueil garde la semaine', async () => {
  const ctx = await seededCtx({});
  add(ctx, 'vieille', { title: 'Poste publié il y a trois mois' }, 80, 90);
  add(ctx, 'neuve', { title: 'Poste publié hier' }, 60, 1);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(srv.url + p)).text();
  try {
    const all = await get('/all');
    assert.match(all, /Poste publié il y a trois mois/);
    assert.match(all, /<option value="tout" selected>Toutes les dates<\/option>/);
    for (const name of ['q', 'note', 'periode']) assert.match(all, new RegExp(`name="${name}"`), name);
    assert.doesNotMatch(await get('/all?periode=7j'), /Poste publié il y a trois mois/);
    const found = await get('/all?periode=tout&q=hier');
    assert.match(found, /Poste publié hier/);
    assert.doesNotMatch(found, /Poste publié il y a trois mois/);
    assert.match(found, /Effacer les filtres/);
    assert.match(await get('/all?q=introuvable'), /Aucune offre avec ces filtres/);
    assert.equal(homeOffers(ctx.db, ctx.config.search).href, '/all?periode=7j', 'le lien de l’accueil montre les mêmes offres que lui');
  } finally { srv.server.close(); }
});

test('page Offres : cent offres par page, et la page suivante garde la recherche', async () => {
  const ctx = await seededCtx({});
  for (let i = 0; i < 120; i++) add(ctx, `n${i}`, { title: `Rédacteur numéro ${i}` });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    const page = await (await fetch(`${srv.url}/all?q=numero`)).text();
    assert.equal((page.match(/class="offer-row/g) ?? []).length, 100);
    assert.match(page, /120 offres, page 1 sur 2/);
    assert.match(page.replace(/&amp;/g, '&'), /\/all\?[^"]*q=numero[^"]*page=2/);
  } finally { srv.server.close(); }
});

test('objectif : « par jour / par semaine » en deux boutons, affichage en interrupteur', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/reglages/objectif`)).text();
    assert.match(page, /<fieldset class="choice seg">/);
    assert.match(page, /<input type="checkbox" class="toggle" name="show"/);
    const css = await (await fetch(`${srv.url}/static/style.css`)).text();
    assert.match(css, /select:not\(\[multiple\]\):not\(\[size\]\)\{-webkit-appearance:none/, 'sélecteurs dessinés par l’application');
  } finally { srv.server.close(); }
});
