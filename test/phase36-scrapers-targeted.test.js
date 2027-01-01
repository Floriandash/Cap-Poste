import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { DEPARTMENTS, departmentsWithin, findPrefecture, departmentCodeByName } from '../src/util/departments.js';
import { passesLocation, departmentOf, resolveHome } from '../src/util/geo.js';
import { parseDetailPage as parseCsp, parseListPage as parseCspList } from '../src/sources/service-public.js';
import { parseDetailPage as parseEt, parseListPage as parseEtList } from '../src/sources/emploi-territorial.js';
import { createServicePublicSource } from '../src/sources/service-public.js';
import { createEmploiTerritorialSource } from '../src/sources/emploi-territorial.js';
import { ageDaysFor, cspDomainsFor, normalizeSearch, searchForSource } from '../src/search-config.js';
import { acceptOffer } from '../src/sources/index.js';
import { jobPostingOf, htmlToText, deadlineOf } from '../src/sources/scrape.js';
import { locationOf } from './helpers.js';

const CSP_DETAIL = fs.readFileSync(new URL('./fixtures/scrape/csp-detail.html', import.meta.url), 'utf8');
const ET_DETAIL = fs.readFileSync(new URL('./fixtures/scrape/et-detail.html', import.meta.url), 'utf8');
const ET_LIST = fs.readFileSync(new URL('./fixtures/scrape/et-list.html', import.meta.url), 'utf8');
/** Même page, mais publiée aujourd'hui (les dates figées vieillissent et sortent de la fenêtre de recherche). */
const freshen = (page) => {
  const d = (n) => { const x = new Date(Date.now() + n * 86400_000); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`; };
  return page.replaceAll('10/10/2026', d(0)).replaceAll('09/11/2026', d(30)).replaceAll('10/11/2026', d(31)).replaceAll('31/12/2026', d(60));
};

const sleep = async () => {};
const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const frDate = (daysAgo) => { const d = new Date(Date.now() - daysAgo * 86400_000); return `${String(d.getUTCDate()).padStart(2, '0')} ${MOIS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
const isoDaysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString().slice(0, 10);

/** Liste synthétique au format du site : une carte par offre. */
function cspList(items) {
  return `<span class="number">${items.length}</span> offres<ul>${items.map(([ref, title, ago, dept, domain = 'Communication']) => `<li class="fr-col-12 item"><a href="https://choisirleservicepublic.gouv.fr/offre-emploi/${title}-reference-2026-${ref}/"><h3 class="fr-card__title">${title}</h3></a><p class="fr-tag fr-tag--sm">${domain}</p><ul><li><span class="sr-only">Localisation : </span>${dept}</li><li><span class="sr-only">Employeur : </span>Mairie Exemple</li></ul><p>En ligne depuis le ${frDate(ago)}</p></li>`).join('')}</ul>`;
}
function etList(rows) {
  const row = ET_LIST.split(`<label title="Sélectionner l'offre n°`)[1];
  return rows.map(([id, ago, dept = 'Courbevoie (92)']) => `<label title="Sélectionner l'offre n°${row.replace(/O022261009001411/g, id).replace(/o022261009001411/g, id.toLowerCase()).replace(/publié le \d{2}\/\d{2}\/\d{4}/, `publié le ${isoDaysAgo(ago).split('-').reverse().join('/')}`).replace(/Côtes d&#039;Armor/g, dept)}`).join('');
}
/** Réseau simulé : robots libre, pages selon `pages(url)` ; journalise chaque requête. */
function net(pages) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/robots.txt')) return { ok: true, status: 200, text: async () => '' };
    const r = pages(String(url));
    return { ok: (r.status ?? 200) < 300, status: r.status ?? 200, text: async () => r.body ?? '' };
  };
  return { calls, fetchImpl, details: () => calls.filter((u) => /\/offre-emploi\/|\/offre\//.test(u)) };
}
const cfg = (sources) => ({ search: { sources } });
const base = { relevance: 'normal', targets: [], location: {} };

test('zone générique : Suresnes + 10 km → 92 et 75 ; Montpellier + 10 km → 34 ; villes inconnues sans repli', () => {
  const depart = resolveHome({ home: 'Suresnes' });
  const pd = departmentsWithin(depart, 10);
  assert.ok(pd.includes('92') && pd.includes('75'));
  assert.deepEqual(departmentsWithin(findPrefecture('Montpellier'), 10), ['34']);
  assert.equal(resolveHome({ home: 'Montpellier' }).name, 'Montpellier');
  assert.equal(resolveHome({ home: 'Villeneuve-les-Quelquepart' }), null, 'ville inconnue : aucun point de départ inventé');
  assert.ok(DEPARTMENTS.length >= 96);
});

test('zone : libellés de département en toutes lettres et filtre par rayon', () => {
  assert.equal(departmentOf('Hauts-de-Seine'), '92');
  assert.equal(departmentCodeByName('Hérault'), '34');
  const mtp = { home: 'Montpellier', maxDistanceKm: 10 };
  assert.equal(passesLocation({ location: 'Hérault' }, mtp).ok, true, 'département de la ville : gardé (approximatif)');
  assert.equal(passesLocation({ location: 'Paris (75)' }, mtp).ok, false, 'Paris : hors rayon de Montpellier');
  assert.equal(passesLocation({ location: 'Hauts-de-Seine' }, { home: 'Suresnes', maxDistanceKm: 10 }).ok, true, 'département seul : gardé (approximatif)');
  assert.equal(passesLocation({ location: 'Courbevoie (92)' }, { home: 'Suresnes', maxDistanceKm: 10 }).ok, true, 'commune connue : gardée');
  assert.equal(passesLocation({ location: 'Essonne (91)' }, { home: 'Suresnes', maxDistanceKm: 10 }).ok, false);
});

test('fenêtre par défaut : 30 jours (global) ; Choisir le service public et Emploi-Territorial : 30 jours ; réglage avancé si renseigné', () => {
  const s = normalizeSearch({});
  assert.equal(s.maxAgeDays, 30);
  assert.equal(ageDaysFor(s, 'servicepublic'), 30, 'agrégateurs publics : 30 jours par défaut');
  assert.equal(ageDaysFor(s, 'emploiterritorial'), 30);
  assert.equal(ageDaysFor(s, 'francetravail'), 30);
  assert.equal(ageDaysFor(s, 'jobspy'), 30);
  assert.equal(ageDaysFor(normalizeSearch({ sources: { servicepublic: { maxAgeDays: 7 } } }), 'servicepublic'), 7);
  assert.equal(ageDaysFor(normalizeSearch({ sources: { servicepublic: { maxAgeDays: 7 } } }), 'emploiterritorial'), 30, 'un réglage propre ne touche pas les autres');
  const offer = { title: 'Chargé de communication', company: 'X', location: 'Courbevoie (92)', source: 'service-public', publishedAt: isoDaysAgo(25), description: '' };
  const search = normalizeSearch({ maxAgeDays: 15, relevance: 'broad' });
  assert.equal(acceptOffer({ ...offer, publishedAt: isoDaysAgo(10) }, searchForSource(search, 'servicepublic')).ok, true, '10 jours acceptés (fenêtre 15 j)');
  assert.equal(acceptOffer({ ...offer, source: 'francetravail' }, search).ok, false, '25 jours refusés pour France Travail (réglage global 15 j)');
});

test('métiers → domaines : communication = domaine 3509 ; réglable (liste vide = liste générale)', () => {
  const s = normalizeSearch({ targets: [{ id: 'communication', enabled: true, label: 'Chargé de communication' }] });
  assert.deepEqual(cspDomainsFor(s), [3509]);
  assert.deepEqual(cspDomainsFor(normalizeSearch({ sources: { servicepublic: { domains: [] } }, targets: [{ id: 'communication' }] })), []);
  assert.deepEqual(cspDomainsFor(normalizeSearch({ targets: [{ id: 'business-developer' }] })), []);
});

test('fiche Choisir le service public : description complète, date de publication, date limite', () => {
  assert.ok(jobPostingOf(CSP_DETAIL).title.includes('Chargé'));
  const d = parseCsp(CSP_DETAIL);
  assert.match(d.description, /supports de communication/);
  assert.match(d.description, /\n/, 'retours à la ligne conservés');
  assert.equal(d.publishedAt, '2026-10-09');
  assert.equal(d.raw.industry, 'Communication');
  assert.equal(d.raw.deadline, '2026-11-08');
  assert.equal(parseCsp('<html>offre dépubliée</html>'), null);
});

test('fiche Emploi-Territorial : missions, profil, date limite, lien de candidature', () => {
  const d = parseEt(ET_DETAIL);
  assert.match(d.description, /Missions :\n.*publications/);
  assert.match(d.description, /Profil recherché :\n[\s\S]*communication publique/);
  assert.equal(d.raw.deadline, '2026-11-08');
  assert.equal(d.raw.applyUrl, 'https://candidature.exemple.org/offre/42');
  assert.equal(parseEt('<html></html>'), null);
  assert.match(htmlToText(ET_DETAIL), /Lieu de travail/);
  assert.equal(deadlineOf('Date limite de candidature : 01/12/2026'), '2026-12-01');
});

test('Choisir le service public : lecture par domaine, fenêtre, fiche pour chaque offre retenue', async () => {
  const pages = (url) => {
    if (/\/offre-emploi\//.test(url)) return { body: CSP_DETAIL.replace(/Chargé de communication \(F\/H\)/g, 'Chargé de communication') };
    if (url.includes('/filtres/domaine/3509/page/2/')) return { body: cspList([['R8', 'chargee-de-communication-interne', 40, 'Courbevoie (92)']]) };
    if (url.includes('/filtres/domaine/3509/')) return { body: cspList([
      ['R1', 'charge-de-communication-a', 1, 'Courbevoie (92)'],
      ['R2', 'charge-de-communication-b', 3, 'Paris (75)'],
      ['R3', 'charge-de-communication-c', 5, 'Essonne (91)'], // hors rayon de Suresnes : écartée avant la fiche
      ['R4', 'charge-de-communication-d', 9, 'Courbevoie (92)'],
      ['R5', 'chef-de-service-petite-enfance', 12, 'Courbevoie (92)', 'Petite enfance'], // métier différent : écartée
      ['R6', 'charge-de-communication-e', 20, 'Paris (75)'],
    ]) };
    return { body: '' };
  };
  const n = net(pages);
  const config = cfg({ servicepublic: { enabled: true } });
  const search = normalizeSearch({ relevance: 'normal', location: { home: 'Suresnes', maxDistanceKm: 10 }, targets: [{ id: 'communication', enabled: true, label: 'Chargé de communication', titles: ['chargé de communication'], keywords: ['communication'] }], sources: config.search.sources });
  config.search = search;
  const src = createServicePublicSource(config, { fetchImpl: n.fetchImpl, sleep });
  const out = await src.fetch(search, {});
  assert.ok(n.calls.some((u) => u.includes('/nos-offres/filtres/domaine/3509/')), 'lit le domaine Communication');
  assert.ok(!n.calls.some((u) => u.includes('/nos-offres/?') || u === 'https://choisirleservicepublic.gouv.fr/nos-offres/'), 'pas de liste générale');
  assert.deepEqual(out.map((o) => o.sourceId.replace('2026-', '')), ['R1', 'R2', 'R4', 'R6'], 'du plus récent au plus ancien');
  assert.equal(out.length, 4, 'R1, R2 (Paris), R4, R6 : fenêtre 30 j, rayon 10 km autour de Suresnes ; R3 hors rayon, R5 hors métier');
  assert.ok(out.every((o) => o.description.length > 0), 'fiches lues pour les offres retenues');
  assert.equal(n.details().length, out.length, 'aucune limite de fiches : chaque offre retenue est lue');
  assert.ok(!n.calls.some((u) => u.includes('reference-2026-R3')), 'offre hors rayon : fiche jamais demandée');
});

test('Choisir le service public : offre déjà enregistrée avec sa description : pas de nouvelle lecture de fiche', async () => {
  const pages = (url) => (/\/offre-emploi\//.test(url) ? { body: CSP_DETAIL } : url.includes('/page/') ? { body: '' } : { body: cspList([['K1', 'charge-de-communication-f', 2, 'Courbevoie (92)']]) });
  const n = net(pages);
  const config = cfg({ servicepublic: { enabled: true, maxDetails: 5, domains: [] } });
  config.search = normalizeSearch({ location: { home: 'Suresnes', maxDistanceKm: 10 }, relevance: 'broad', sources: config.search.sources });
  const src = createServicePublicSource(config, { fetchImpl: n.fetchImpl, sleep, known: (u) => u.includes('K1') });
  const out = await src.fetch(config.search, {});
  assert.equal(out.length, 1, 'offre déjà enregistrée : comptée, mais sa fiche n’est pas relue');
  assert.equal(n.details().length, 0);
});

test('Emploi-Territorial : fenêtre, filtre de zone, fiche pour chaque offre retenue (aucun plafond)', async () => {
  const pages = (url) => {
    if (/\/offre\//.test(url)) return { body: ET_DETAIL };
    const p = Number(new URL(url).searchParams.get('page') ?? 1);
    const all = [['E1', 1], ['E2', 4, 'Paris 8e (75)'], ['E3', 12, 'Essonne'], ['E4', 26], ['E5', 45]];
    return { body: etList(all) };
  };
  const n = net(pages);
  const config = cfg({ emploiterritorial: { enabled: true } });
  config.search = normalizeSearch({ location: { home: 'Suresnes', maxDistanceKm: 10 }, relevance: 'broad', sources: config.search.sources });
  const out = await createEmploiTerritorialSource(config, { fetchImpl: n.fetchImpl, sleep }).fetch(config.search, {});
  assert.deepEqual(out.map((o) => o.sourceId), ['E1', 'E2', 'E4'], 'E3 (Essonne, hors rayon) et E5 (45 j) écartées : fenêtre 30 j');
  assert.equal(n.details().length, 3, 'E1, E2, E4 : une fiche chacune, sans plafond');
});

test('Emploi-Territorial : une recherche sans métier ni zone ne plante pas et garde la liste de référence', async () => {
  const n = net(() => ({ body: freshen(ET_LIST) }));
  const config = cfg({ emploiterritorial: { enabled: true, maxDetails: 0 } });
  config.search = normalizeSearch({ relevance: 'broad', sources: config.search.sources, maxAgeDays: 14 });
  const out = await createEmploiTerritorialSource(config, { fetchImpl: n.fetchImpl, sleep }).fetch(config.search, {});
  assert.equal(out.length, 3);
  assert.equal(n.details().length, 0);
});

test('vitesse : une page déjà lue aujourd’hui n’est pas redemandée (cache disque des résultats analysés)', async () => {
  const { tmpDir } = await import('./helpers.js');
  const dataDir = tmpDir();
  const pages = (url) => (url.includes('/page/') ? { body: '' } : { body: cspList([['C1', 'charge-de-communication-g', 1, 'Courbevoie (92)']]) });
  const search = normalizeSearch({ location: { home: 'Suresnes', maxDistanceKm: 10 }, relevance: 'broad', sources: { servicepublic: { enabled: true, domains: [], maxDetails: 0 } } });
  const run = async () => {
    const n = net(pages);
    const config = { dataDir, search };
    const out = await createServicePublicSource(config, { fetchImpl: n.fetchImpl, sleep }).fetch(search, {});
    return { out, calls: n.calls.filter((u) => !u.endsWith('robots.txt')).length };
  };
  const first = await run();
  const second = await run();
  assert.equal(first.out.length, 1);
  assert.equal(second.out.length, 1, 'même résultat');
  assert.equal(second.calls, 0, 'deuxième recherche : aucune requête vers le site');
});

test('offres déjà enregistrées : comptées dans le résultat (jamais affichées comme « 0 »), période lue en entier', async () => {
  const items = Array.from({ length: 12 }, (_, i) => [`K${i}`, `charge-de-communication-k${i}`, 1, 'Courbevoie (92)']);
  const pages = (url) => (url.includes('/page/2/') ? { body: cspList([['Z1', 'charge-de-communication-z', 1, 'Courbevoie (92)']]) } : { body: cspList(items) });
  const search = normalizeSearch({ location: { home: 'Suresnes', maxDistanceKm: 10 }, relevance: 'broad', sources: { servicepublic: { enabled: true, domains: [], maxDetails: 0 } } });
  const n = net(pages);
  const config = { search };
  const out = await createServicePublicSource(config, { fetchImpl: n.fetchImpl, sleep, known: (u) => /charge-de-communication-k/.test(u) }).fetch(search, {});
  assert.ok(n.calls.filter((u) => u.includes('/page/')).length >= 1, 'la lecture continue au-delà de la première page : la période n’est jamais tronquée');
  assert.equal(out.length, 13, 'les 12 déjà connues et la nouvelle sont comptées');
});

test('lecture : aucun délai imposé entre deux requêtes (le site ne bloque pas) ; le réglage peut en demander un', async () => {
  const waits = [];
  const n = net(() => ({ body: ET_LIST }));
  const config = { search: normalizeSearch({ relevance: 'broad', sources: { emploiterritorial: { enabled: true, maxDetails: 0 } } }) };
  await createEmploiTerritorialSource(config, { fetchImpl: n.fetchImpl, sleep: async (ms) => waits.push(ms) }).fetch(config.search, {});
  assert.ok(waits.every((w) => w === 0), `aucune attente imposée : ${[...new Set(waits)].join(', ')}`);
  const slow = [];
  const config2 = { search: normalizeSearch({ relevance: 'broad', sources: { emploiterritorial: { enabled: true, maxDetails: 0, delayMs: 300 } } }) };
  await createEmploiTerritorialSource(config2, { fetchImpl: net(() => ({ body: ET_LIST })).fetchImpl, sleep: async (ms) => slow.push(ms) }).fetch(config2.search, {});
  assert.ok(slow.some((w) => w >= 250), 'un délai demandé dans la configuration est respecté');
});

test('parallélisme : au plus 2 requêtes en cours, 2 par seconde, et l’ordre du site est conservé', async () => {
  let inflight = 0;
  let peak = 0;
  const starts = [];
  let t = 0;
  const fetchImpl = async (u) => {
    if (String(u).endsWith('robots.txt')) return { ok: true, status: 200, text: async () => '' };
    inflight++;
    peak = Math.max(peak, inflight);
    starts.push(t);
    await new Promise((r) => setTimeout(r, 0)); // réponse « lente » : la requête reste en cours
    inflight--;
    const page = Number(new URL(u).searchParams.get('page') ?? 1);
    return { ok: true, status: 200, text: async () => etList(page === 1 ? [['P1', 1], ['P1b', 2]] : [['P2', 3]]) };
  };
  const { createPoliteReader } = await import('../src/sources/scrape.js');
  const reader = createPoliteReader({ fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t, delayMs: 500, concurrency: 2 }); // réglage explicite : le lecteur sait toujours espacer
  await Promise.all([reader.get('https://www.emploi-territorial.fr/rechercher'), reader.get('https://www.emploi-territorial.fr/rechercher?page=2'), reader.get('https://www.emploi-territorial.fr/rechercher?page=4')]);
  assert.ok(peak <= 2, `pas plus de 2 en cours (pic ${peak})`);
  const gaps = starts.slice(1).map((x, i) => x - starts[i]);
  assert.ok(gaps.every((g) => g >= 500 || g === 0), `espacement ≥ 500 ms (${gaps.join(', ')})`);
  const config = { search: normalizeSearch({ relevance: 'broad', sources: { emploiterritorial: { enabled: true, maxDetails: 0 } } }) };
  const out = await createEmploiTerritorialSource(config, { fetchImpl, sleep: async (ms) => { t += ms; }, now: () => t }).fetch(config.search, {});
  assert.ok(out.length >= 1, 'les offres sont lues');
  assert.deepEqual(out.map((o) => o.sourceId), [...new Set(out.map((o) => o.sourceId))], 'pas de doublon');
});

test('web : âge global dans « Métiers et zone », âge site par site dans « Sites d’emploi » (enregistré dans search.local.json)', async () => {
  const { startServer } = await import('../src/web/server.js');
  const { defaultHooks } = await import('../src/hooks.js');
  const { seededCtx, tmpDir } = await import('./helpers.js');
  const ctx = await seededCtx({});
  const root = tmpDir();
  ctx.config.searchPaths = { basePath: ctx.config.searchPaths.basePath, localPath: `${root}/search.local.json` };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { fetchImpl: async () => new Response('', { status: 200 }) } });
  try {
    const page = await (await fetch(`${srv.url}/settings`)).text();
    assert.match(page, /name="maxAgeDays"[^>]*placeholder="30"/);
    const sites = await (await fetch(`${srv.url}/agregateurs`)).text();
    for (const k of ['francetravail', 'jobspy', 'servicepublic', 'emploiterritorial']) assert.match(sites, new RegExp(`name="age_${k}"`));
    assert.doesNotMatch(sites, /name="maxAgeDays"|name="maxDetails"|name="domains"/);
    const form = new URLSearchParams({ _csrf: srv.csrfToken, maxAgeDays: '15', c_CDI: 'on', home: 'Suresnes', maxDistanceKm: '10' });
    await fetch(`${srv.url}/settings`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form });
    const ages = (f) => fetch(`${srv.url}/agregateurs/ages`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...f }) });
    await ages({ age_servicepublic: '7', age_emploiterritorial: '' });
    const local = JSON.parse(fs.readFileSync(ctx.config.searchPaths.localPath, 'utf8'));
    assert.equal(local.maxAgeDays, 15);
    assert.equal(local.sources.servicepublic.maxAgeDays, 7, 'réglage avancé enregistré');
    assert.ok(!local.sources.emploiterritorial || local.sources.emploiterritorial.maxAgeDays == null, 'vide = suit le global');
    const bad = await ages({ age_jobspy: '500' });
    assert.match(decodeURIComponent(locationOf(bad) ?? ''), /entier de 1 à 90/);
  } finally {
    srv.server.close();
  }
});
