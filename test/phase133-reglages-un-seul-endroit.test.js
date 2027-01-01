// Réglages : un seul endroit par réglage, l'état visible, ce qui reste à faire en haut, l'effacement à part.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, makeCtx, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

async function web(ctx, o = {}) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), ...o });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { srv, get, post, loc: (r) => decodeURIComponent(locationOf(r) ?? ''), close: () => srv.server.close() };
}

test('hub : ce qui manque est en haut, l’indispensable d’abord ; chaque carte dit son état', async () => {
  const w = await web(makeCtx());
  try {
    const hub = await w.get('/reglages');
    assert.match(hub, /id="a-faire"[\s\S]{0,80}<h2>Il reste \d+ choses à régler<\/h2>/);
    const todo = hub.slice(hub.indexOf('id="a-faire"'), hub.indexOf('</section>', hub.indexOf('id="a-faire"')));
    assert.match(todo, /CV/);
    assert.doesNotMatch(todo, /facultatif/i, 'seulement l’indispensable tant qu’il en manque');
    assert.match(hub, /Ajouter votre CV/);
    assert.match(hub, /Construire votre profil/);
    assert.ok(hub.indexOf('id="a-faire"') < hub.indexOf('id="recherche"'));
  } finally { w.close(); }
  const ctx = await seededCtx({});
  const s = await web(ctx);
  try {
    // aucune source : rien ne peut être cherché, c'est à régler d'abord (même constat que l'état de la carte)
    ctx.config.search.sources = { ...ctx.config.search.sources, francetravail: { enabled: false } }; // active par défaut, sans identifiants
    const none = await s.get('/reglages');
    assert.match(none, /aucun en service/);
    assert.match(none, /Il reste une chose à régler[\s\S]*sites d’emploi[\s\S]*href="\/agregateurs">Choisir mes sites/);
    ctx.config.search.sources = { ...ctx.config.search.sources, meteojob: { enabled: true } };
    const hub = await s.get('/reglages');
    assert.match(hub, /1 en service/);
    assert.match(hub, /L’essentiel est prêt/);
    assert.match(hub, /2 métiers, Suresnes/);
    assert.match(hub, /chaque jour à 9 h</);
  } finally { s.close(); }
});

test('chaque page de réglages revient aux Réglages ; l’heure de recherche n’est plus dans la configuration avancée', async () => {
  const w = await web(await seededCtx({}));
  try {
    for (const p of ['/settings', '/agregateurs', '/planification', '/comptes', '/diagnostic', '/maj', '/logs', '/aide', '/configuration', '/reglages/affichage', '/reglages/effacer', '/reglages/experimental', '/reglages/telephone']) assert.match(await w.get(p), /<a href="\/reglages">← Réglages<\/a>/, p);
    const conf = await w.get('/configuration');
    assert.doesNotMatch(conf, /SCHEDULE_CRON|SCHEDULE_TZ/);
    assert.match(conf, /href="\/planification"/);
  } finally { w.close(); }
});

test('« Métiers et zone » et « Sites d’emploi » ne se marchent pas dessus : enregistrer l’un garde l’autre', async () => {
  const ctx = await seededCtx({});
  const w = await web(ctx, { aggregators: { jobspyDetect: () => ({ state: 'ready', python: 'python3', reason: null }) } });
  try {
    await w.post('/agregateurs/ages', { age_talent: '7' });
    await w.post('/agregateurs/francetravail/toggle');
    assert.equal(ctx.config.search.sources.francetravail.enabled, false);
    await w.post('/settings', { home: 'Suresnes', maxDistanceKm: '20', c_CDI: 'on', maxAgeDays: '14', unknownLocation: 'keep' });
    assert.equal(ctx.config.search.maxAgeDays, 14);
    assert.equal(ctx.config.search.sources.talent.maxAgeDays, 7, 'âge par site gardé');
    assert.equal(ctx.config.search.sources.francetravail.enabled, false, 'France Travail reste désactivé');
    await w.post('/agregateurs/francetravail/toggle');
    assert.equal(ctx.config.search.sources.francetravail.enabled, true);
    assert.equal((await w.post('/agregateurs/inconnu/toggle')).status, 404);
  } finally { w.close(); }
});
