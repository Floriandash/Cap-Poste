import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { makeCtx, seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { estimateSearch, humanRemaining, recordTiming, loadTiming } from '../src/search-eta.js';
import { startUpdateWatch } from '../src/launcher/web-update.js';
import { searchCard } from '../src/web/views-search-status.js';

const T0 = 1_000_000;
const run = (over = {}) => ({ state: 'running', stage: 'collect', startedAt: T0, stageStartedAt: T0, sources: [], ...over });

test('estimation globale : temps restant d’après les recherches précédentes ; moins de sources = plus court ; jamais 0 tant que ça tourne', () => {
  const timing = { sources: { francetravail: [4000, 5000, 4500], servicepublic: [28_000, 30_000, 26_000], emploiterritorial: [9000, 10_000] } };
  const two = run({ sources: [{ name: 'francetravail', state: 'run', startedAt: T0 }, { name: 'emploiterritorial', state: 'run', startedAt: T0 }] });
  const three = run({ sources: [{ name: 'francetravail', state: 'run', startedAt: T0 }, { name: 'emploiterritorial', state: 'run', startedAt: T0 }, { name: 'servicepublic', state: 'run', startedAt: T0 }] });
  const a = estimateSearch(two, timing, T0 + 2000);
  const b = estimateSearch(three, timing, T0 + 2000);
  assert.ok(b.remainingMs > a.remainingMs + 10_000, 'la source la plus lente fixe le temps restant (sources en parallèle)');
  assert.ok(a.known && b.known);
  assert.ok(a.fraction > 0 && a.fraction < 0.97);
  // la progression avance avec le temps
  const later = estimateSearch(three, timing, T0 + 20_000);
  assert.ok(later.fraction > b.fraction);
  assert.ok(later.remainingMs < b.remainingMs);
  // une source terminée ne compte plus
  const doneFt = run({ sources: [{ name: 'francetravail', state: 'ok', ms: 4000 }, { name: 'servicepublic', state: 'run', startedAt: T0 }] });
  assert.equal(estimateSearch(doneFt, timing, T0 + 5000).done, 1);
  // première recherche (aucun historique) : estimation indicative, signalée
  const first = estimateSearch(two, {}, T0 + 1000);
  assert.equal(first.known, false);
  assert.ok(first.remainingMs > 0);
  // rythme réel des fiches quand il est connu
  const details = run({ sources: [{ name: 'servicepublic', state: 'run', startedAt: T0, progress: { detailsDone: 5, detailsTotal: 25 } }] });
  const d = estimateSearch(details, timing, T0 + 10_000);
  assert.ok(Math.abs(d.remainingMs - 41_800) < 100, `reste ${d.remainingMs} ms (2 s par fiche × 20 + enregistrement et tri)`);
  // tri local : rythme réel
  const score = run({ stage: 'score', stageStartedAt: T0, scoring: { done: 10, total: 50 }, sources: [{ name: 'francetravail', state: 'ok', ms: 1 }] });
  assert.ok(Math.abs(estimateSearch(score, timing, T0 + 1000).remainingMs - 4000) < 50);
  // terminée : 100 %
  assert.equal(estimateSearch({ ...run(), state: 'done' }, timing, T0 + 99).fraction, 1);
  assert.equal(humanRemaining(2000), 'quelques secondes');
  assert.equal(humanRemaining(42_000), 'environ 40 s');
  assert.equal(humanRemaining(80_000), 'environ 1 min 20 s');
});

test('estimation : les durées des recherches sont mémorisées (médiane des 5 dernières) sans compter les lectures incomplètes', () => {
  const ctx = makeCtx();
  for (const ms of [4000, 5000, 6000, 7000, 8000, 9000]) recordTiming(ctx.db, { sources: [{ name: 'francetravail', state: 'ok', ms }, { name: 'jobspy', state: 'ok', ms: 1, partial: 'interrompue' }], scoreMs: 600, collected: { inserted: new Array(30).fill(1) } });
  const t = loadTiming(ctx.db);
  assert.deepEqual(t.sources.francetravail, [5000, 6000, 7000, 8000, 9000], '5 dernières seulement');
  assert.equal(t.sources.jobspy, undefined, 'lecture incomplète non mémorisée');
  assert.equal(t.scorePerOffer.length, 5);
  assert.ok(Math.abs(t.scorePerOffer[0] - 20) < 1e-9);
});

test('tableau de bord unique : une seule barre globale avec temps restant, détail replié, lancement masqué pendant la recherche', async () => {
  const ctx = await seededCtx({});
  ctx.db.prepare("INSERT INTO state (key, value) VALUES ('search_timing', ?)").run(JSON.stringify({ sources: { francetravail: [4000, 5000], servicepublic: [30_000] } }));
  let release;
  const gate = new Promise((r) => { release = r; });
  const runPipeline = async (_ctx, { progress }) => {
    progress.stage('collect');
    progress.source({ name: 'francetravail', state: 'run', startedAt: Date.now() });
    progress.source({ name: 'servicepublic', state: 'run', startedAt: Date.now(), progress: { listPages: 2, listed: 10, detailsDone: 2, detailsTotal: 12 } });
    await gate;
    progress.source({ name: 'francetravail', state: 'ok', found: 3, ms: 4200 });
    return { collected: { inserted: [], rejected: 0, errors: 0, duplicates: 0, found: 3 }, scored: 0, prepared: 0, notified: { sent: 0, candidates: 0 } };
  };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline } });
  const post = (p) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    const idle = await get('/');
    assert.match(idle, /Lancer ma première recherche/);
    assert.equal((await post('/recherche/lancer')).headers.get('location').startsWith('/?'), true, 'retour sur le tableau de bord');
    await new Promise((r) => setTimeout(r, 60));
    const page = await get('/');
    assert.match(page, /Recherche en cours/);
    assert.match(page, /class="card gprog"/);
    assert.match(page, /<b><span data-bg="percent">\d+<\/span> %<\/b>/);
    assert.match(page, /reste (environ \d+ s|quelques secondes|environ \d+ min)/);
    assert.match(page, /0 site sur 2/);
    assert.equal((page.match(/role="progressbar"/g) ?? []).length >= 1, true);
    assert.match(page, /<summary>Détail par site<\/summary>/, 'détail replié : la carte reste courte');
    assert.match(page, /http-equiv="refresh"/);
    assert.doesNotMatch(page, /Lancer ma première recherche|Chercher de nouvelles offres/, 'pas de relance pendant la recherche');
    assert.match(page, /action="\/recherche\/annuler"/);
    release();
    await new Promise((r) => setTimeout(r, 80));
    const done = await get('/');
    assert.match(done, /Recherche terminée/);
    assert.doesNotMatch(done, /class="card gprog"/);
    assert.match(done, /Chercher de nouvelles offres/);
    assert.ok(Object.keys(JSON.parse(ctx.db.prepare("SELECT value FROM state WHERE key = 'search_timing'").get().value).sources).includes('francetravail'));
  } finally {
    srv.server.close();
  }
});

test('searchCard : une ligne, une barre déterminée, détail par site replié', () => {
  const html = String(searchCard(run({ sources: [{ name: 'francetravail', state: 'ok', found: 3, ms: 1000 }, { name: 'jobspy', state: 'run', startedAt: T0 }] }), { csrf: 'x', now: T0 + 3000 }));
  assert.match(html, /1 site sur 2 · 3 offres lues/);
  assert.match(html, /role="progressbar"/);
  assert.match(html, /Continuez à naviguer/);
});

test('anciennes adresses de la liste : page Offres avec les mêmes filtres et le même tri (rien n’est modifié)', async () => {
  const ctx = await seededCtx({});
  const mk = (source, id, title, score) => {
    const r = saveOffer(ctx.db, offerBase({ source, sourceId: id, url: `https://t.example/${id}`, title, company: `Soc ${id}` }));
    ctx.db.prepare("UPDATE applications SET status = 'REVIEW', match_score = ? WHERE job_id = ?").run(score, r.id);
    ctx.db.prepare('UPDATE job_offers SET match_score = ? WHERE id = ?').run(score, r.id);
    return r.id;
  };
  mk('francetravail', 'ft1', 'Chargé de communication Alpha', 70);
  mk('service-public', 'sp1', 'Chargé de communication Bravo', 95);
  mk('emploi-territorial', 'et1', 'Chargé de communication Charlie', 82);
  const before = ctx.db.prepare('SELECT COUNT(*) n, SUM(match_score) s FROM job_offers').get();
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const order = (page) => ['Alpha', 'Bravo', 'Charlie'].map((n) => [n, page.indexOf(`communication ${n}`)]).filter(([, i]) => i >= 0).sort((a, b) => a[1] - b[1]).map(([n]) => n);
  try {
    assert.deepEqual(order(await get('/?liste=1')).sort(), ['Alpha', 'Bravo', 'Charlie']);
    assert.deepEqual(order(await get('/?origine=service-public')), ['Bravo']);
    assert.deepEqual(order(await get('/?origine=service-public&origine=emploi-territorial&tri=score')), ['Bravo', 'Charlie']);
    assert.deepEqual(order(await get('/?vue=meilleures&origine=francetravail&origine=emploi-territorial')), ['Charlie', 'Alpha'], 'meilleures : par note');
    assert.deepEqual(order(await get('/?vue=dernieres&tri=score')), ['Bravo', 'Charlie', 'Alpha']);
    const to = async (p) => (await fetch(`${srv.url}${p}`, { redirect: 'manual' })).headers.get('location');
    assert.equal(await to('/?vue=meilleures&origine=service-public&metier=communication&periode=30j'), '/all?metier=communication&origine=service-public&periode=30j&tri=score');
    assert.equal(await to('/recherche'), '/all');
    assert.equal(await to('/recherche?vue=reglages'), '/settings');
    assert.equal(await to('/?vue=historique'), '/recherche/historique');
    assert.equal(await to('/?stats=mois'), '/analytics');
    assert.match(await get('/recherche/historique'), /<h1>Recherches précédentes<\/h1>/);
    assert.match(await get('/?vue=bidon'), /<h2>À faire<\/h2>/, 'vue inconnue : accueil');
  } finally {
    srv.server.close();
  }
  assert.deepEqual(ctx.db.prepare('SELECT COUNT(*) n, SUM(match_score) s FROM job_offers').get(), before, 'affichage seulement');
});

test('mise à jour : actualiser une page lance une vérification en arrière-plan, au plus toutes les 10 minutes', async () => {
  const ctx = makeCtx();
  const calls = [];
  const spawnImpl = (cmd, args) => {
    calls.push(args[1]);
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    setImmediate(() => { c.stdout.emit('data', 'RESULT {"status":"checked"}\n'); c.emit('close', 0); });
    return c;
  };
  let clock = 1_000_000_000;
  const w = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 100_000, env: {}, now: () => clock });
  w.touch();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 1, 'première actualisation : vérification');
  w.touch();
  w.touch();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.length, 1, 'actualisations rapprochées : rien de plus');
  clock += 11 * 60_000;
  w.touch();
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(calls.length, 2, 'plus de 10 minutes : nouvelle vérification');
  w.stop();
  // le serveur déclenche touch() à chaque page (pas pour les ressources ni le suivi de mise à jour)
  let touches = 0;
  const ctx2 = await seededCtx({});
  ctx2.updateWatch = { touch: () => { touches++; } };
  const srv = await startServer(ctx2, { port: 0, hooks: defaultHooks() });
  try {
    const t0 = Date.now();
    await (await fetch(`${srv.url}/`)).text();
    const ms = Date.now() - t0;
    await (await fetch(`${srv.url}/static/style.css`)).text();
    await (await fetch(`${srv.url}/maj/etat`)).text();
    await (await fetch(`${srv.url}/candidatures`)).text();
    assert.equal(touches, 2, 'une par page affichée');
    assert.ok(ms < 800, `page servie en ${ms} ms`);
  } finally {
    srv.server.close();
  }
});
