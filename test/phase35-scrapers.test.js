import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseListPage as parseCsp, refOf } from '../src/sources/service-public.js';
import { parseListPage as parseEt } from '../src/sources/emploi-territorial.js';
import { createServicePublicSource } from '../src/sources/service-public.js';
import { createEmploiTerritorialSource } from '../src/sources/emploi-territorial.js';
import { createPoliteReader, ScrapeBlockedError, frenchDateToIso, slashDateToIso } from '../src/sources/scrape.js';
import { defaultSources, acceptOffer } from '../src/sources/index.js';
import { searchForSource, normalizeSearch } from '../src/search-config.js';
import { aggregatorsSummary, scraperState, probeScraper } from '../src/sources/catalog.js';
import { originOf, originLabel, ORIGINS, jobspySiteOf } from '../src/sources/labels.js';
import { FEED_PRESETS } from '../src/sources/feed-admin.js';
import { makeCtx } from './helpers.js';

const CSP = fs.readFileSync(new URL('./fixtures/scrape/csp-list.html', import.meta.url), 'utf8');
const ET = fs.readFileSync(new URL('./fixtures/scrape/et-list.html', import.meta.url), 'utf8');
/** Même page, mais publiée aujourd'hui (les dates figées vieillissent et sortent de la fenêtre de recherche). */
const freshen = (page) => {
  const d = (n) => { const x = new Date(Date.now() + n * 86400_000); return `${String(x.getUTCDate()).padStart(2, '0')}/${String(x.getUTCMonth() + 1).padStart(2, '0')}/${x.getUTCFullYear()}`; };
  return page.replaceAll('10/10/2026', d(0)).replaceAll('09/11/2026', d(30)).replaceAll('10/11/2026', d(31)).replaceAll('31/12/2026', d(60));
};

const sleep = async () => {};

/** Faux réseau : robots.txt libre, pages fournies par `pages(url)`. */
function fakeNet(pages) {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith('/robots.txt')) return { ok: true, status: 200, text: async () => 'User-agent: *\nDisallow: /wp-admin/\n' };
    const r = pages(String(url));
    return { ok: r.status === undefined || r.status < 300, status: r.status ?? 200, text: async () => r.body ?? '' };
  };
  return { calls, fetchImpl };
}
const cfgOf = (sources) => ({ search: { sources } });
const iso = (daysAgo) => new Date(Date.now() - daysAgo * 86400_000).toISOString().slice(0, 10);

test('Choisir le service public : la liste est lue (identifiant, lieu, employeur, date, domaine)', () => {
  const { total, offers } = parseCsp(CSP);
  assert.equal(offers.length, 3);
  assert.ok(total > 0);
  for (const o of offers) {
    assert.equal(o.source, 'service-public');
    assert.ok(o.sourceId && o.url.startsWith('https://choisirleservicepublic.gouv.fr/offre-emploi/') && o.title && /^\d{4}-\d{2}-\d{2}$/.test(o.publishedAt));
    assert.equal(o.sourceId, refOf(o.url));
  }
  assert.match(offers[0].location, /\(\d{2,3}\)$/);
});

test('Emploi-Territorial : la liste est lue (numéro, titre, collectivité, département, dates, contrat)', () => {
  const { offers } = parseEt(ET);
  assert.equal(offers.length, 3);
  const o = offers[0];
  assert.equal(o.source, 'emploi-territorial');
  assert.equal(o.sourceId, 'O022261009001411');
  assert.equal(o.url, 'https://www.emploi-territorial.fr/offre/o022261009001411-charge-mission-sport');
  assert.equal(o.title, 'Chargé de mission sport');
  assert.equal(o.company, 'GUINGAMP-PAIMPOL AGGLO');
  assert.equal(o.location, "Côtes d'Armor");
  assert.equal(o.publishedAt, '2026-10-10');
  assert.equal(o.raw.deadline, '2026-11-10');
  assert.match(o.description, /Filière : Administrative/);
  assert.equal(parseEt(ET + ET).offers.length, 3, 'dédoublonné par numéro d’offre');
});

test('dates françaises', () => {
  assert.equal(frenchDateToIso('09 octobre 2026'), '2026-10-09');
  assert.equal(frenchDateToIso('1 février 2026'), '2026-02-01');
  assert.equal(slashDateToIso('publié le 10/10/2026'), '2026-10-10');
  assert.equal(slashDateToIso('rien'), null);
});

test('lecteur poli : robots.txt respecté, 403/429 = arrêt sans contournement, délai entre requêtes', async () => {
  const net = fakeNet((u) => (u.includes('/wp-admin/') ? { body: 'x' } : u.includes('/bloque') ? { status: 403 } : u.includes('/trop') ? { status: 429 } : { body: '<html>ok</html>' }));
  const waits = [];
  let t = 0;
  const r = createPoliteReader({ fetchImpl: net.fetchImpl, sleep: async (ms) => { waits.push(ms); t += ms; }, now: () => t, delayMs: 500 });
  assert.equal(await r.get('https://exemple.test/page'), '<html>ok</html>');
  await assert.rejects(r.get('https://exemple.test/wp-admin/x'), ScrapeBlockedError);
  await assert.rejects(r.get('https://exemple.test/bloque'), ScrapeBlockedError);
  await assert.rejects(r.get('https://exemple.test/trop'), ScrapeBlockedError);
  assert.ok(waits.length >= 3 && waits.every((w) => w === 500), 'espacement explicitement demandé (500 ms) respecté');
  assert.equal(net.calls.filter((u) => u.endsWith('/robots.txt')).length, 1, 'robots.txt lu une seule fois par hôte');
  const cap = fakeNet((u) => ({ body: '<html><body>Please complete the CAPTCHA</body></html>' }));
  await assert.rejects(createPoliteReader({ fetchImpl: cap.fetchImpl, sleep }).get('https://exemple.test/a'), ScrapeBlockedError);
});

test('Choisir le service public : respecte l’âge maximal et s’arrête dès que la liste devient trop ancienne', async () => {
  const card = (n, d) => CSP.split('<li class="fr-col-12 item">')[1].replace(/reference-[A-Za-z0-9-]+\//, `reference-REF${n}/`).replace(/En ligne depuis le [^<]+/, `En ligne depuis le ${d}`);
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const fr = (daysAgo) => { const d = new Date(Date.now() - daysAgo * 86400_000); return `${d.getUTCDate()} ${MOIS[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const page = (ages) => `<span class="number">99</span> offres<ul>${ages.map((a, i) => `<li class="fr-col-12 item">${card(`${a}x${i}`, fr(a))}`).join('')}</ul>`;
  const net = fakeNet((u) => (u.endsWith('/nos-offres/') ? { body: page([0, 1, 3]) } : u.endsWith('/page/2/') ? { body: page([5, 14, 30]) } : { body: page([60, 90, 120]) }));
  const src = createServicePublicSource(cfgOf({ servicepublic: { enabled: true, maxAgeDays: 15, domains: [] } }), { fetchImpl: net.fetchImpl, sleep });
  const out = await src.fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] }); // 15 jours propres à l'agrégateur
  assert.equal(out.length, 5, 'les offres de plus de 15 jours sont écartées');
  assert.ok(out.every((o) => (Date.now() - new Date(o.publishedAt)) / 86400_000 <= 17));
  assert.ok(!net.calls.some((u) => u.endsWith('/page/3/')), 'arrêt dès la page contenant une offre trop ancienne');
  // âge propre à l’agrégateur : 4 jours au lieu des 15 globaux
  const net2 = fakeNet((u) => ({ body: page([0, 1, 3]) }));
  const own = await createServicePublicSource(cfgOf({ servicepublic: { enabled: true, maxAgeDays: 1, domains: [] } }), { fetchImpl: net2.fetchImpl, sleep }).fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] });
  assert.ok(own.length < 3 || own.every((o) => (Date.now() - new Date(o.publishedAt)) / 86400_000 <= 3));
  assert.equal(createServicePublicSource(cfgOf({}), {}).enabled, false, 'désactivée par défaut');
});

test('Emploi-Territorial : pages cumulatives (1, 2, 4…), dédoublonnage, âge maximal, blocage conservant l’acquis', async () => {
  const row = (id, daysAgo) => ET.split(`<label title="Sélectionner l'offre n°`)[1].replace(/O022261009001411/g, id).replace(/publié le \d{2}\/\d{2}\/\d{4}/, `publié le ${iso(daysAgo).split('-').reverse().join('/')}`);
  const mk = (list) => list.map(([id, a]) => `<label title="Sélectionner l'offre n°${row(id, a)}`).join('');
  const all = [['A1', 0], ['A2', 1], ['A3', 2], ['A4', 6], ['A5', 20], ['A6', 40]];
  const net = fakeNet((u) => {
    const n = Number(new URL(u).searchParams.get('page') ?? 1);
    return { body: mk(all.slice(0, Math.min(all.length, n * 2))) };
  });
  const src = createEmploiTerritorialSource(cfgOf({ emploiterritorial: { enabled: true, maxAgeDays: 15, maxDetails: 0 } }), { fetchImpl: net.fetchImpl, sleep });
  const out = await src.fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] });
  assert.deepEqual(out.map((o) => o.sourceId), ['A1', 'A2', 'A3', 'A4']);
  assert.ok(net.calls.filter((u) => u.includes('/rechercher')).length <= 4);
  // blocage à la deuxième page : on garde la première
  let n = 0;
  const net2 = fakeNet(() => (++n === 1 ? { body: mk([['B1', 0], ['B2', 0]]) } : { status: 429 }));
  const kept = await createEmploiTerritorialSource(cfgOf({ emploiterritorial: { enabled: true, maxDetails: 0 } }), { fetchImpl: net2.fetchImpl, sleep }).fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] });
  assert.equal(kept.length, 2);
  // blocage dès la première page : erreur explicite
  const net3 = fakeNet(() => ({ status: 403 }));
  await assert.rejects(createEmploiTerritorialSource(cfgOf({ emploiterritorial: { enabled: true } }), { fetchImpl: net3.fetchImpl, sleep }).fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] }), /403|aucun contournement/);
  // page illisible = message clair
  await assert.rejects(createEmploiTerritorialSource(cfgOf({ emploiterritorial: { enabled: true } }), { fetchImpl: fakeNet(() => ({ body: '<html></html>' })).fetchImpl, sleep }).fetch({ maxAgeDays: 15, relevance: 'broad', targets: [] }), /illisible/);
});

test('agrégateurs : les deux scrapers sont des sources à part, activables, et plus des flux RSS', () => {
  const ctx = makeCtx();
  const names = defaultSources(ctx.config).map((s) => s.name);
  assert.ok(names.includes('servicepublic') && names.includes('emploiterritorial'));
  const off = defaultSources(ctx.config).find((s) => s.name === 'servicepublic');
  assert.equal(off.enabled, false);
  assert.ok(!FEED_PRESETS.some((x) => /service public|territorial/i.test(x.name)));
  assert.ok(!(ctx.config.search.sources.feeds ?? []).some((f) => /talent-soft|emploi-territorial/.test(f.url)));
  const sum = aggregatorsSummary(ctx.config);
  assert.ok(sum.items.some((i) => i.id === 'servicepublic') && sum.items.some((i) => i.id === 'emploiterritorial'));
  // d’anciens flux RSS enregistrés sont retirés à la lecture
  const norm = normalizeSearch({ sources: { feeds: [{ name: 'x', url: 'https://www.emploi-territorial.fr/rss' }, { name: 'ok', url: 'https://exemple.fr/f.xml' }] } });
  assert.deepEqual(norm.sources.feeds.map((f) => f.name), ['ok']);
});

test('âge maximal propre à chaque agrégateur : appliqué à la source et au filtre des offres', () => {
  const search = normalizeSearch({ maxAgeDays: 15, sources: { servicepublic: { enabled: true, maxAgeDays: 3 }, jobspy: { enabled: true } } });
  assert.equal(searchForSource(search, 'servicepublic').maxAgeHours, 72);
  assert.equal(searchForSource(search, 'jobspy').maxAgeHours, 15 * 24);
  const base = { title: 'Chargé de communication', company: 'X', location: null };
  const old = iso(10);
  assert.equal(acceptOffer({ ...base, source: 'service-public', publishedAt: old }, { ...search, targets: [], targetTitles: [], searchKeywords: [], relevance: 'broad' }).ok, false, 'trop ancienne pour cet agrégateur (3 j)');
  assert.equal(acceptOffer({ ...base, source: 'jobspy', publishedAt: old }, { ...search, targets: [], targetTitles: [], searchKeywords: [], relevance: 'broad' }).ok, true, 'même âge accepté ailleurs (15 j)');
  assert.equal(scraperState({ search: { ...search, sources: { servicepublic: { enabled: true, maxAgeDays: 3 } } } }, 'servicepublic').effectiveDays, 3);
});

test('test d’un scraper : une page, rien n’est enregistré, message clair', async () => {
  const ctx = makeCtx();
  const net = fakeNet((u) => ({ body: freshen(ET) }));
  const ok = await probeScraper(ctx.config, 'emploiterritorial', { fetchImpl: net.fetchImpl, sleep });
  assert.equal(ok.ok, true);
  assert.match(ok.message, /\d+ offre/);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM job_offers').get().n, 0);
  const ko = await probeScraper(ctx.config, 'emploiterritorial', { fetchImpl: fakeNet(() => ({ status: 429 })).fetchImpl, sleep });
  assert.equal(ko.ok, false);
});

test('origine des offres : France Travail, Indeed, HelloWork, LinkedIn, Glassdoor, deux sites publics', () => {
  assert.equal(originOf('francetravail'), 'francetravail');
  assert.equal(originOf('jobspy', { via: 'indeed' }), 'jobspy', 'JobSpy regroupe ses sites');
  assert.equal(jobspySiteOf({ via: 'indeed' }), 'indeed', 'le site reste indiqué sur la carte');
  assert.equal(jobspySiteOf('{"via":"LinkedIn"}'), 'LinkedIn');
  assert.equal(originOf('service-public'), 'service-public');
  assert.equal(originOf('emploi-territorial'), 'emploi-territorial');
  assert.equal(originOf('feed:Mon flux'), 'feed', 'flux RSS');
  assert.equal(originOf('jobspy', null), 'jobspy');
  assert.equal(originOf('alert:indeed'), 'alertes', 'alertes e-mail : origine propre');
  assert.equal(originLabel('service-public'), 'Choisir le service public');
  assert.deepEqual(ORIGINS.map((o) => o.key), ['francetravail', 'service-public', 'emploi-territorial', 'makesense', 'apec', 'hellowork', 'wttj', 'cadremploi', 'meteojob', 'talent', 'profilculture', 'careers', 'jobspy', 'feed', 'alertes', 'other'], 'alertes e-mail avant « autres », autres en dernier');
});
