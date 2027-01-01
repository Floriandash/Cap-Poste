import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeCtx, seededCtx, offerBase } from './helpers.js';
import { collectOffers } from '../src/sources/index.js';
import { scanList } from '../src/sources/scraper-common.js';
import { createServicePublicSource } from '../src/sources/service-public.js';
import { ageDaysFor, normalizeSearch } from '../src/search-config.js';
import { etaOf, progressBar, durationFr } from '../src/web/views.js';
import { sourcesDetail, searchState } from '../src/web/views-search-status.js';
import { runHealthCheck, lastHealth, startHealthWatch, checkAi } from '../src/health.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';

const CSP = fs.readFileSync(new URL('./fixtures/scrape/csp-list.html', import.meta.url), 'utf8');
const ET = fs.readFileSync(new URL('./fixtures/scrape/et-list.html', import.meta.url), 'utf8');
const txt = (h) => String(h);

test('progression : les compteurs de pages et de fiches remontent par source, une lecture incomplète est signalée', async () => {
  const ctx = makeCtx();
  const events = [];
  const fake = (name, fn) => ({ name, enabled: true, fetch: fn });
  const sources = [
    fake('servicepublic', async (_s, { log }) => {
      log({ source: 'servicepublic', action: 'scrape.progress', phase: 'list', pages: 2, listed: 12 });
      log({ source: 'servicepublic', action: 'scrape.progress', phase: 'details', done: 3, total: 10 });
      log({ source: 'servicepublic', action: 'scrape.partial', result: 'lecture interrompue à la page 3 (HTTP 500) : la liste est incomplète' });
      return [];
    }),
    fake('emploiterritorial', async () => { throw new Error('HTTP 503'); }),
    fake('francetravail', async () => [offerBase({ source: 'francetravail', sourceId: 'ft1', url: 'https://ft.example/1' })]),
  ];
  const stats = await collectOffers(ctx, { sources, onSource: (e) => events.push(e) });
  const last = (n) => events.filter((e) => e.name === n).at(-1);
  assert.deepEqual(last('servicepublic').progress, { listPages: 2, listed: 12, detailsDone: 3, detailsTotal: 10 });
  assert.match(last('servicepublic').partial, /incomplète/);
  assert.equal(last('emploiterritorial').state, 'error');
  assert.equal(last('francetravail').state, 'ok', 'la panne d’une source ne retire pas les offres des autres');
  assert.equal(stats.inserted.length, 1);
  assert.equal(stats.errors, 1);
});

test('progression : le lecteur de liste signale une page manquante au lieu de terminer en silence', async () => {
  const logs = [];
  let n = 0;
  const reader = { get: async (u) => { if (++n === 3) throw new Error('HTTP 500'); return u; } };
  const out = await scanList({
    reader, source: 'servicepublic', log: (e) => logs.push(e), cutoffMs: 0, deadline: Infinity,
    pageUrl: (p) => `https://x.test/${p}`, pages: [1, 2, 3, 4],
    parse: (html) => ({ total: 9, offers: [{ sourceId: html, publishedAt: '2099-01-01' }] }),
  });
  assert.equal(out.length, 2, 'les deux premières pages sont conservées');
  assert.ok(logs.some((l) => l.action === 'scrape.partial' && /incomplète/.test(l.result)));
  assert.ok(logs.some((l) => l.action === 'scrape.progress' && l.phase === 'list'));
});

test('barre de progression : déterminée si le total est connu, animée sinon ; estimation du temps restant', () => {
  assert.match(txt(progressBar(5, 10)), /aria-valuenow="50"/);
  assert.match(txt(progressBar(0, 0)), /indet/);
  assert.equal(etaOf(0, 10, 1000, 2000), null, 'aucune estimation sans rythme mesuré');
  assert.equal(etaOf(10, 10, 1000, 2000), null);
  assert.equal(etaOf(5, 10, 1000, 11_000), 10_000);
  assert.equal(durationFr(80_000), '1 min 20 s');
  const job = {
    stage: 'collect', stageStartedAt: 1000,
    sources: [
      { name: 'servicepublic', state: 'run', startedAt: 1000, progress: { listPages: 3, listed: 40, detailsDone: 5, detailsTotal: 10 } },
      { name: 'emploiterritorial', state: 'error', reason: 'HTTP 503' },
      { name: 'francetravail', state: 'ok', found: 7, ms: 4000, partial: 'lecture interrompue à la page 2' },
    ],
    scoring: { done: 4, total: 8 },
  };
  const html = txt(sourcesDetail(job, 11_000));
  assert.match(html, /annonce 5 sur 10, reste 10 s/);
  assert.match(html, /HTTP 503/);
  assert.match(html, /7 \(incomplet\)/);
  assert.match(html, /lecture interrompue à la page 2/);
  assert.equal(searchState({ ...job, state: 'running', stage: 'score', startedAt: 1000 }, {}, 11_000).line, 'Tri des offres (4 sur 8)');
  assert.match(txt(sourcesDetail({ sources: [] })), /Connexion aux sites/, 'avant les premières sources');
});

test('fenêtres : 30 jours par défaut, 30 jours pour Choisir le service public et Emploi-Territorial, réglables à la hausse comme à la baisse', async () => {
  const s = normalizeSearch({ targets: [] });
  assert.equal(s.maxAgeDays, 30);
  assert.equal(ageDaysFor(s, 'francetravail'), 30);
  assert.equal(ageDaysFor(s, 'servicepublic'), 30);
  assert.equal(ageDaysFor(s, 'emploiterritorial'), 30);
  assert.equal(ageDaysFor({ ...s, sources: { servicepublic: { maxAgeDays: 60 } } }, 'servicepublic'), 60);
  assert.equal(ageDaysFor({ ...s, sources: { emploiterritorial: { maxAgeDays: 7 } } }, 'emploiterritorial'), 7);
  // fenêtre de 60 jours sur Choisir le service public : les offres de 45 jours sont conservées, celles de 70 jours écartées ; plusieurs pages, sans doublon
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const fr = (d) => { const x = new Date(Date.now() - d * 86400_000); return `${x.getUTCDate()} ${MOIS[x.getUTCMonth()]} ${x.getUTCFullYear()}`; };
  const card = (ref, d) => CSP.split('<li class="fr-col-12 item">')[1].replace(/reference-[A-Za-z0-9-]+\//, `reference-${ref}/`).replace(/En ligne depuis le [^<]+/, `En ligne depuis le ${fr(d)}`);
  const page = (items) => `<span class="number">99</span> offres<ul>${items.map(([r, d]) => `<li class="fr-col-12 item">${card(r, d)}`).join('')}</ul>`;
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    const u = String(url);
    if (u.endsWith('/robots.txt')) return { ok: true, status: 200, text: async () => '' };
    const body = u.endsWith('/nos-offres/') ? page([['A1', 2], ['A2', 20]]) : u.endsWith('/page/2/') ? page([['A2', 20], ['A3', 45]]) : page([['A4', 70], ['A5', 90]]);
    return { ok: true, status: 200, text: async () => body };
  };
  const cfg = { search: { sources: { servicepublic: { enabled: true, maxAgeDays: 60, domains: [], maxDetails: 0 } } } };
  const out = await createServicePublicSource(cfg, { fetchImpl, sleep: async () => {} }).fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] });
  assert.deepEqual(out.map((o) => o.sourceId).sort(), ['A1', 'A2', 'A3'], 'doublon A2 écarté, offre de 70 jours exclue, pages lues jusqu’à la fenêtre');
  assert.ok(calls.some((u) => u.endsWith('/page/3/')), 'la période est lue page après page jusqu’à la première offre hors fenêtre');
});

test('santé : connexion et résultats sont deux constats distincts ; une panne est signalée', async () => {
  const ctx = makeCtx({ env: {} });
  ctx.config.search.sources = { ...ctx.config.search.sources, francetravail: { enabled: false }, servicepublic: { enabled: true }, emploiterritorial: { enabled: true } };
  const net = (map) => async (url) => {
    const u = String(url);
    const r = Object.entries(map).find(([k]) => u.includes(k))?.[1] ?? { status: 200, body: '' };
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, text: async () => r.body ?? '', json: async () => ({}) };
  };
  const calls = [];
  const fetchImpl = net({ 'choisirleservicepublic.gouv.fr/nos-offres': { body: CSP }, 'emploi-territorial.fr/rechercher': { body: '<html><body>aucun résultat</body></html>' } });
  const wrapped = async (u, o) => { calls.push(String(u)); return fetchImpl(u, o); };
  const h = await runHealthCheck(ctx, { fetchImpl: wrapped });
  const by = Object.fromEntries(h.items.map((i) => [i.id, i]));
  assert.equal(by.servicepublic.connection, 'ok');
  assert.equal(by.servicepublic.results, 'ok');
  assert.equal(by.emploiterritorial.connection, 'ok');
  assert.equal(by.emploiterritorial.results, 'empty', 'le site répond mais ne renvoie aucune offre : ce n’est pas « tout va bien »');
  assert.equal(by.emploiterritorial.level, 'warn');
  assert.equal(by.ai.connection, 'error');
  assert.equal(h.worst, 'warn');
  assert.ok(calls.length <= 6, `contrôle léger : ${calls.length} requêtes (listes + robots.txt)`);
  assert.deepEqual(lastHealth(ctx).items.map((i) => i.id), h.items.map((i) => i.id), 'résultat conservé pour l’affichage');
  // site bloqué : connexion en échec, sans contournement
  const blocked = await runHealthCheck(ctx, { fetchImpl: net({ 'choisirleservicepublic.gouv.fr/nos-offres': { status: 403 }, 'emploi-territorial.fr/rechercher': { body: ET } }) });
  assert.equal(blocked.items.find((i) => i.id === 'servicepublic').connection, 'error');
  assert.equal(blocked.worst, 'error');
});

test('santé : l’IA est vérifiée localement (aucun appel de modèle) et le contrôle de fond est espacé et suspendu pendant une recherche', async () => {
  let modelCalls = 0;
  const ctx = makeCtx({ llm: { available: true, mode: 'claude-code', json: async () => { modelCalls++; return {}; } } });
  assert.equal(checkAi(ctx).connection, 'ok');
  assert.equal(modelCalls, 0);
  let runs = 0;
  let busy = true;
  const w = startHealthWatch(ctx, { check: async () => { runs++; return {}; }, busy: () => busy, firstDelayMs: 5, everyMs: 10_000, minGapMs: 60_000 });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(runs, 0, 'recherche en cours : pas de contrôle');
  busy = false;
  await w.runNow();
  assert.equal(runs, 1);
  await w.runNow();
  assert.equal(runs, 2, 'la demande explicite passe toujours');
  w.stop();
});

test('filtre multi-agrégateurs : combinable avec les vues et les métiers, sans modifier les données', async () => {
  const ctx = await seededCtx();
  const mk = (source, id, title) => saveOffer(ctx.db, offerBase({ source, sourceId: id, url: `https://t.example/${id}`, title, company: `Soc ${id}` }));
  const a = mk('service-public', 'sp1', 'Chargé de communication territoriale');
  const b = mk('francetravail', 'ft1', 'Chargé de communication digitale');
  const c = mk('emploi-territorial', 'et1', 'Chargé de communication publique');
  for (const r of [a, b, c]) ctx.db.prepare('UPDATE job_offers SET match_score = 80 WHERE id = ?').run(r.id);
  const before = ctx.db.prepare('SELECT COUNT(*) n FROM job_offers').get().n;
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
    const all = await get('/recherche?vue=meilleures');
    assert.match(all, /territoriale/);
    assert.match(all, /digitale/);
    const some = await get('/recherche?vue=meilleures&origine=service-public&origine=emploi-territorial');
    assert.match(some, /territoriale/);
    assert.match(some, /publique/);
    assert.doesNotMatch(some, /digitale/, 'France Travail filtré');
    const cand = await get('/all?origine=francetravail&periode=30j');
    assert.match(cand, /digitale/);
    assert.doesNotMatch(cand, /territoriale/);
    assert.match(await get('/all?origine=emploi-territorial'), /publique/);
  } finally {
    srv.server.close();
  }
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM job_offers').get().n, before, 'le filtre n’altère aucune donnée');
});

test('santé : page web — bouton de contrôle manuel et affichage connexion / résultats', async () => {
  const ctx = makeCtx();
  ctx.config.search.sources = { ...ctx.config.search.sources, francetravail: { enabled: false }, servicepublic: { enabled: true } };
  ctx.healthDeps = { fetchImpl: async (u) => (String(u).endsWith('robots.txt') ? { ok: true, status: 200, text: async () => '' } : { ok: true, status: 200, text: async () => CSP, json: async () => ({}) }) };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const r = await fetch(`${srv.url}/sante/verifier`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.ok([302, 303].includes(r.status));
    const page = await (await fetch(`${srv.url}/agregateurs`)).text();
    assert.match(page, /<b>Vérifier les connexions<\/b>/);
    assert.match(page, /<b>Choisir le service public<\/b> : répond</);
    assert.match(page, /Connexion IA/);
  } finally {
    srv.server.close();
  }
});
