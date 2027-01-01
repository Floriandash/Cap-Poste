import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { checkOfferOnline, withinWindow } from '../src/triage.js';

const page = (html, status = 200) => () => new Response(html, { status, headers: { 'content-type': 'text/html' } });
const robotsOk = (url) => (String(url).endsWith('/robots.txt') ? new Response('', { status: 404 }) : null);

test('vérification en ligne : expirée (404), fermée (texte), non vérifiable (403, CAPTCHA, robots.txt), en ligne ; aucun contournement', async () => {
  const fetchFor = (map) => async (url) => (String(url).endsWith('/robots.txt') ? new Response('', { status: 404 }) : map(String(url)));
  assert.equal((await checkOfferOnline('https://a.example/o/1', { fetchImpl: fetchFor(() => new Response('', { status: 404 })) })).status, 'expiree');
  assert.equal((await checkOfferOnline('https://a.example/o/2', { fetchImpl: fetchFor(() => page('<h1>Chargé de communication</h1><p>Cette offre n’est plus disponible.</p>')()) })).status, 'fermee');
  assert.equal((await checkOfferOnline('https://a.example/o/3', { fetchImpl: fetchFor(() => new Response('x', { status: 403 })) })).status, 'non_verifiable');
  assert.equal((await checkOfferOnline('https://a.example/o/4', { fetchImpl: fetchFor(() => page('<div>Please complete the captcha</div>')()) })).status, 'non_verifiable');
  assert.equal((await checkOfferOnline('https://a.example/o/5', { fetchImpl: fetchFor(() => page('<h1>Chargé de communication</h1><p>Postulez en ligne.</p>')()) })).status, 'en_ligne');
  // robots.txt interdit le chemin : la page n'est jamais demandée
  const asked = [];
  const r = await checkOfferOnline('https://b.example/offres/9', { fetchImpl: async (url) => { asked.push(String(url)); return String(url).endsWith('/robots.txt') ? new Response('User-agent: *\nDisallow: /offres', { status: 200 }) : new Response('ok'); } });
  assert.equal(r.status, 'non_verifiable');
  assert.ok(!new Set(asked).has('https://b.example/offres/9'), 'page non demandée');
});

test('délai choisi : une annonce trop ancienne est reconnue, rien n’est supprimé', async () => {
  const ctx = await seededCtx({});
  const now = new Date('2026-10-10T12:00:00Z');
  const mk = (n, score, daysOld) => {
    const id = saveOffer(ctx.db, offerBase({ title: `Poste ${n} communication`, sourceId: `t${n}`, url: `https://t.example/t${n}`, publishedAt: new Date(now - daysOld * 86400_000).toISOString() })).id;
    ctx.db.prepare('UPDATE job_offers SET match_score = ?, published_at = ? WHERE id = ?').run(score, new Date(now - daysOld * 86400_000).toISOString(), id);
    return id;
  };
  const best = mk(1, 90, 2), old = mk(3, 95, 40);
  const rows = ctx.db.prepare('SELECT * FROM job_offers WHERE id IN (?,?)').all(best, old);
  assert.equal(withinWindow(rows.find((x) => x.id === best), { maxAgeDays: 15 }, now), true);
  assert.equal(withinWindow(rows.find((x) => x.id === old), { maxAgeDays: 15 }, now), false);
  assert.ok(ctx.db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(old), 'rien n’est supprimé');
});

test('web : tri, vérification en ligne et annonce expirée retirée de la liste ; « Ajouter une offre » hors de la navigation', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication web', sourceId: 'w1', url: 'https://t.example/w1' })).id;
  ctx.db.prepare('UPDATE job_offers SET match_score = 85 WHERE id = ?').run(id);
  const fetchImpl = async (url) => (String(url).endsWith('/robots.txt') ? new Response('', { status: 404 }) : new Response('', { status: 410 }));
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { fetchImpl } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    const before = await get('/all?periode=30j');
    assert.match(before, /Chargé de communication web/);
    assert.match(before, /Écarter celles qui ne sont plus en ligne/);
    const home = await get('/');
    assert.match(home, /href="\/add"[^>]*>Ajouter une offre par lien/, 'ajout par lien accessible depuis l’accueil');
        assert.doesNotMatch(home, /title="Ajouter une offre"/, 'plus dans la navigation');
    const r = await post('/offres/nettoyer');
    assert.match(decodeURIComponent(locationOf(r)), /1 annonce vérifiée, 1 écartée/);
    const after = await get('/all?periode=30j');
    assert.doesNotMatch(after, /Chargé de communication web/, 'expirée : masquée de la liste à examiner');
    assert.ok(ctx.db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(id), 'toujours enregistrée');
    assert.match(await get('/all'), /Ajouter une offre par lien/, 'l’entrée reste accessible depuis les offres');
  } finally {
    srv.server.close();
  }
});

test('profil : seules les « Remarques du profil » sont affichées', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const profile = await (await fetch(`${srv.url}/profile`)).text();
    assert.doesNotMatch(profile, /name="key"/, 'plus de checklist par CV');
    assert.doesNotMatch(profile, /CV par CV/);
  } finally {
    srv.server.close();
  }
});
