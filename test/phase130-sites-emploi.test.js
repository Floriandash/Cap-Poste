// Sites d'emploi français (lecture directe, lecture dans le navigateur) et pages carrière d'entreprises.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seededCtx, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import * as B from '../src/sources/boards.js';
import { detectSystem, SYSTEMS, resolveCareerPage, createCareersSource, toOffer } from '../src/sources/career-pages.js';
import { readSiteInBrowser, BROWSER_SITES } from '../src/sources/site-browser.js';
import { contractOf } from '../src/sources/careersite.js';
import { ScrapeBlockedError } from '../src/sources/scrape.js';
import { sitesView, aggregatorsSummary } from '../src/sources/catalog.js';
import { defaultSources } from '../src/sources/index.js';
import { originOf } from '../src/sources/labels.js';

const NOW = Date.parse('2026-12-20T12:00:00Z');
const today = new Date().toISOString();
const LONG = 'Vous animez la communication interne, rédigez les newsletters et organisez les événements du groupe. '.repeat(3);
const res = (body, status = 200) => ({ ok: status < 400, status, headers: { get: () => null }, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)), json: async () => body });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sites-'));
const configFor = (sources, search = {}) => ({ dataDir: tmp(), mail: {}, search: { targets: [{ id: 'com', enabled: true, titles: ['Chargé de communication'], keywords: ['communication'] }], searchKeywords: ['chargé de communication'], contractTypes: ['CDI', 'CDD'], maxAgeDays: 30, location: { maxDistanceKm: null, departments: [], includeRemote: true, unknownLocation: 'keep' }, relevance: 'normal', sources, ...search } });
const REMOVED = ['cadremploi', 'apec', 'wttj'];
const noSleep = async () => {};
const ld = (title) => `<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title, description: `<p>${LONG}</p>`, datePosted: today, employmentType: 'FULL_TIME', hiringOrganization: { name: 'Groupe Démo' }, jobLocation: { address: { addressLocality: 'Paris' } } })}</script>`;

test('dates relatives des sites : jours, heures, hier, « il y a plus d’un mois », inconnu', () => {
  assert.equal(B.relativeDate('il y a 5 jours', NOW).slice(0, 10), '2026-12-15');
  assert.equal(B.relativeDate('Hier', NOW).slice(0, 10), '2026-12-19');
  assert.equal(B.relativeDate('aujourd&#39;hui', NOW).slice(0, 10), '2026-12-20');
  assert.equal(B.relativeDate('bientôt', NOW), null);
});

test('HelloWork : lecture des résultats', () => {
  const hw = B.parseHellowork(`<ul><li data-id-storage-item-id="77"><input name="title" value="Chargé de communication H/F"><input name="company" value="Groupe &amp; Co"><div data-cy="localisationCard" class="t"> Paris - 75 </div><div data-cy="contractCard"> CDI </div><div data-cy="contractTag"> Télétravail partiel </div><div>il y a 3 jours</div></li></ul>`, NOW)[0];
  assert.deepEqual([hw.url, hw.company, hw.location, hw.contractType, hw.remote], ['https://www.hellowork.com/fr-fr/emplois/77.html', 'Groupe & Co', 'Paris - 75', 'CDI', 'télétravail possible']);
});

test('contrat d’une fiche structurée : FULL_TIME seul reste inconnu, le texte tranche', () => {
  assert.equal(contractOf('FULL_TIME', 'Chargé de communication', 'Poste en CDI à Paris'), 'CDI');
  assert.equal(contractOf('FULL_TIME', 'Chargé de communication', 'Rien de précis'), null);
});

test('lecture directe : mots-clés, tri, fiche lue ; un refus arrête tout et le site est laissé tranquille 24 h', async () => {
  const config = configFor({ meteojob: { enabled: true, delayMs: 0 } });
  const urls = [];
  const card = (id, title) => `<article><h2><a href="/jobs/${id}">${title}</a></h2><p>Alpha</p><span>CDI</span><span>Paris (75)</span><span>il y a 1 jour</span></article>`;
  const list = card(1, 'Chargé de communication H/F') + card(2, 'Boucher H/F');
  const ok = async (u) => { urls.push(String(u)); return /robots/.test(u) ? res('User-agent: *\nAllow: /') : /jobs\/\d/.test(u) ? res(ld('Chargé de communication H/F')) : res(list); };
  const offers = await B.createBoardSource('meteojob', config, { fetchImpl: ok, sleep: noSleep }).fetch(config.search);
  assert.deepEqual(offers.map((o) => [o.source, o.title, o.company]), [['meteojob', 'Chargé de communication H/F', 'Alpha']]);
  assert.ok(offers[0].description.length > 150);
  assert.ok(!urls.some((u) => /jobs\/2/.test(u)), 'une offre hors métier n’est pas ouverte');

  const c2 = configFor({ hellowork: { enabled: true, delayMs: 0 } });
  let calls = 0;
  const no = async () => { calls++; return res('interdit', 403); };
  const src = B.createBoardSource('hellowork', c2, { fetchImpl: no, sleep: noSleep });
  await assert.rejects(src.fetch(c2.search), (e) => e instanceof ScrapeBlockedError && /navigateur/.test(e.message));
  assert.equal(calls, 1, 'aucun second essai');
  await assert.rejects(src.fetch(c2.search), /moins de 24 h/);
  assert.equal(calls, 1, 'site laissé tranquille');
  assert.ok(sitesView(c2).find((s) => s.id === 'hellowork').refused);
});

test('robots.txt : respecté partout, sauf HelloWork (choix explicite)', () => {
  assert.deepEqual(B.BOARDS.filter((b) => b.ignoreRobots).map((b) => b.id), ['hellowork']);
});

test('Cadremploi, APEC et Welcome to the Jungle : plus jamais lus, même activés dans un ancien réglage ; leurs offres gardent leur nom', () => {
  const old = Object.fromEntries(REMOVED.map((id) => [id, { enabled: true, maxAgeDays: 7 }]));
  const config = { ...configFor({ ...old, francetravail: { enabled: false } }), ft: {} };
  assert.deepEqual(BROWSER_SITES, ['hellowork']);
  const names = defaultSources(config).map((s) => s.name);
  for (const id of REMOVED) {
    assert.ok(!names.includes(id), id);
    assert.ok(!sitesView(config).some((s) => s.id === id), id);
    assert.ok(!aggregatorsSummary(config).items.some((s) => s.id === id), id);
    assert.equal(originOf(id), id, 'une offre déjà trouvée reste filtrable par son site');
  }
  assert.equal(aggregatorsSummary(config).connected, 0, 'un ancien réglage ne compte pas comme une source en service');
});

// ── Lecture dans le navigateur ───────────────────────────────────────────────────────────────
function fakeBrowser({ pages, blockedFor = 0 }) {
  const visited = [];
  let polls = 0;
  let html = '';
  const page = {
    url: () => visited.at(-1) ?? 'about:blank',
    goto: async (u) => {
      visited.push(u);
      const p = pages(u);
      html = p.html ?? '';
    },
    content: async () => (polls <= blockedFor ? '' : html),
    evaluate: async () => (polls++ < blockedFor ? 'Vérification : êtes-vous un robot ? Captcha à résoudre' : `Résultats de recherche ${'x'.repeat(80)}`),
  };
  const state = { closed: false, visited, opts: null };
  return { state, playwright: { chromium: { launchPersistentContext: async (_d, o) => { state.opts = o; return { pages: () => [page], close: async () => { state.closed = true; } }; } } } };
}
let clock = 0;
const timing = () => ({ sleep: async (ms) => { clock += ms; }, now: () => Date.now() + clock });

const hwCard = (id, title, company) => `<li data-id-storage-item-id="${id}"><input name="title" value="${title}"><input name="company" value="${company}"><div data-cy="contractCard">CDI</div><div data-cy="localisationCard">Paris</div></li>`;

test('navigateur : lecture de la page, fenêtre visible, rien de masqué, fenêtre refermée', async () => {
  const config = configFor({});
  const f = fakeBrowser({ pages: (u) => ({ html: /emplois\/9/.test(u) ? ld('Chargé de communication F/H') : '<ul>' + hwCard(9, 'Chargé de communication F/H', 'Acme') + hwCard(10, 'Chef de chantier', 'Acme') }) });
  const r = await readSiteInBrowser(config, 'hellowork', { playwright: f.playwright, ...timing() });
  assert.deepEqual([r.read, r.offers.map((o) => [o.source, o.sourceId]), r.stopped], [2, [['hellowork', '9']], null]);
  assert.equal(f.state.opts.headless, false);
  assert.ok(!JSON.stringify(f.state.opts).match(/AutomationControlled|userAgent|stealth/i));
  assert.ok(f.state.closed);
});

test('navigateur : l’utilisateur passe la vérification, la lecture reprend ; sinon arrêt avec une explication', async () => {
  const config = configFor({});
  const li = '<ul><li data-id-storage-item-id="5"><input name="title" value="Chargé de communication"><div data-cy="contractCard">CDI</div></li>';
  const steps = [];
  const pages = (u) => ({ html: /emplois\/5/.test(u) ? ld('Chargé de communication') : li });
  const ok = await readSiteInBrowser(config, 'hellowork', { playwright: fakeBrowser({ pages, blockedFor: 6 }).playwright, onStep: (s) => steps.push(s), ...timing() });
  assert.equal(ok.offers.length, 1);
  assert.ok(ok.offers[0].description.length > 150, 'fiche lue');
  assert.ok(steps.some((s) => /passez-la dans la fenêtre/.test(s)));
  const f = fakeBrowser({ pages, blockedFor: 1e6 });
  await assert.rejects(readSiteInBrowser(config, 'hellowork', { playwright: f.playwright, ...timing() }), /pas été passée à temps/);
  assert.equal(f.state.visited.length, 1, 'aucune autre page demandée');
  assert.ok(f.state.closed);
});

// ── Pages carrière ───────────────────────────────────────────────────────────────────────────
test('pages carrière : logiciel reconnu depuis l’adresse ou le code de la page', () => {
  const cases = { 'https://job-boards.greenhouse.io/acme/jobs/12': 'greenhouse:acme', 'https://jobs.lever.co/acme': 'lever:acme', 'https://jobs.eu.lever.co/acme/x': 'lever:eu:acme', 'https://jobs.ashbyhq.com/Acme': 'ashby:Acme', 'https://acme.teamtailor.com/jobs': 'teamtailor:acme.teamtailor.com', 'https://acme.recruitee.com/': 'recruitee:acme', 'https://apply.workable.com/acme/': 'workable:acme' };
  for (const [u, k] of Object.entries(cases)) { const d = detectSystem(u); assert.equal(`${d?.system}:${d?.key}`, k, u); }
  assert.equal(detectSystem('<script src="https://boards.greenhouse.io/embed/job_board/js?for=acme"></script>').key, 'acme');
  assert.equal(detectSystem('<img src="https://www.recruitee.com/x.png">'), null);
  assert.equal(SYSTEMS.lever.feed('eu:acme'), 'https://api.eu.lever.co/v0/postings/acme?mode=json');
});

test('pages carrière : lecture des six flux', () => {
  const p = (s, d) => toOffer(SYSTEMS[s].parse(d)[0], { name: 'Acme', system: s, key: 'acme' });
  const g = p('greenhouse', { jobs: [{ id: 1, title: 'Chargé de com', absolute_url: 'https://x/1', location: { name: 'Paris' }, content: '&lt;p&gt;Poste en CDI &amp;amp; télétravail&lt;/p&gt;', first_published: today }] });
  assert.deepEqual([g.description, g.contractType, g.company, g.location], ['Poste en CDI & télétravail', 'CDI', 'Acme', 'Paris']);
  assert.match(p('lever', [{ id: 'a', text: 'T', hostedUrl: 'https://x/a', categories: { location: 'Lyon' }, createdAt: NOW, descriptionPlain: 'Intro', lists: [{ text: 'Missions', content: '<li>Écrire</li>' }] }]).description, /Intro\n\nMissions\nÉcrire/);
  assert.equal(SYSTEMS.ashby.parse({ jobs: [{ id: 'z', title: 'caché', isListed: false }, { id: 'y', title: 'T', jobUrl: 'https://x/y', location: 'Paris', descriptionPlain: 'd', isListed: true }] }).length, 1);
  const t = p('teamtailor', '<rss><channel><item><title>Rédacteur</title><description>&lt;p&gt;Texte&lt;/p&gt;</description><link>https://x/t</link><guid>g</guid><remoteStatus>fully</remoteStatus><tt:locations><tt:location><tt:city>Nantes</tt:city></tt:location></tt:locations></item></channel></rss>');
  assert.deepEqual([t.title, t.location, t.remote, t.description], ['Rédacteur', 'Nantes', 'télétravail complet', 'Texte']);
  assert.equal(p('recruitee', { offers: [{ id: 3, title: 'T', careers_url: 'https://x/3', city: 'Lille', employment_type_code: 'fulltime_permanent', description: '<p>a</p>', published_at: '2026-12-10 08:00:00 UTC' }] }).contractType, 'CDI');
  assert.equal(p('workable', { jobs: [{ shortcode: 'S', title: 'T', url: 'https://x/s', city: 'Paris', description: '<p>a</p>', published_on: '2026-12-10', telecommuting: true }] }).remote, 'télétravail complet');
});

test('pages carrière : une page en panne n’empêche pas les autres ; poste à l’étranger écarté', async () => {
  const config = configFor({ careers: { enabled: true, pages: [{ name: 'Acme', system: 'workable', key: 'acme', url: 'https://apply.workable.com/acme' }, { name: 'Panne', system: 'recruitee', key: 'panne', url: 'https://panne.recruitee.com' }] } });
  const job = (c, country, title = 'Chargé de communication') => ({ shortcode: c, title, url: `https://x/${c}`, city: 'Ville', country, description: LONG, published_on: today });
  const logs = [];
  const fetchImpl = async (u) => (/robots/.test(u) ? res('User-agent: *\nDisallow:') : /panne/.test(u) ? res('', 500) : res({ jobs: [job('A', 'France'), job('B', 'Sweden'), job('C', 'France', 'Boucher')] }));
  const offers = await createCareersSource(config, { fetchImpl, sleep: noSleep }).fetch(config.search, { log: (e) => logs.push(e) });
  assert.deepEqual(offers.map((o) => o.sourceId), ['workable:acme:A']);
  assert.ok(logs.some((l) => l.action === 'scrape.partial' && l.offer === 'Panne'));
  assert.equal(createCareersSource(configFor({}), {}).enabled, false);
});

test('page carrière inconnue ou refusée : message clair', async () => {
  const f = (body, status) => async (u) => (/robots/.test(u) ? res('') : res(body, status));
  await assert.rejects(resolveCareerPage('https://acme.example/jobs', { fetchImpl: f('<html>rien</html>'), sleep: noSleep }), /n’utilise pas un logiciel/);
  await assert.rejects(resolveCareerPage('https://acme.example/jobs', { fetchImpl: f('non', 403), sleep: noSleep }), /refuse la lecture automatique/);
  await assert.rejects(resolveCareerPage('n’importe quoi', {}), /Adresse invalide|site public/);
});

test('page Agrégateurs : suivre une entreprise, ne plus la suivre ; lecture dans le navigateur jusqu’à la liste des offres', async () => {
  const ctx = await seededCtx();
  const dir = tmp();
  ctx.config.searchPaths = { basePath: process.env.CANDIDATURE_SEARCH_BASE, localPath: path.join(dir, 'search.local.json') };
  const fetchImpl = async (u) => (/robots/.test(u) ? res('') : res({ jobs: [{ shortcode: 'A', title: 'Chargé de communication', url: 'https://x/A', city: 'Paris', description: LONG, published_on: today }] }));
  const browser = fakeBrowser({ pages: (u) => ({ html: /emplois\/9/.test(u) ? ld('Chargé de communication F/H') : '<ul>' + hwCard(9, 'Chargé de communication F/H', 'Acme Navigateur') }) });
  const srv = await startServer(ctx, { port: 0, aggregators: { fetchImpl, sleep: noSleep, siteBrowser: { playwright: browser.playwright, ...timing() } } });
  try {
    const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
    const page = await get('/agregateurs');
    for (const x of ['HelloWork', 'Meteojob', 'Talent.com', 'ProfilCulture', 'Pages carrière']) assert.ok(page.includes(x), x);
    for (const id of REMOVED) assert.doesNotMatch(page, new RegExp(`/agregateurs/(source|sites)/${id}/|name="age_${id}"`), id);
    const csrf = page.match(/name="_csrf" value="([^"]+)"/)[1];
    const post = async (p, body = {}) => decodeURIComponent(locationOf(await fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, ...body }) })) ?? '');
    assert.match(await post('/agregateurs/carrieres/ajouter', { url: 'https://apply.workable.com/acme/', name: 'Acme' }), /Acme est suivie : 1 offre en ligne, 1 pour vos métiers/);
    assert.match(await post('/agregateurs/carrieres/ajouter', { url: 'https://apply.workable.com/acme/' }), /déjà suivie/);
    assert.match(await get('/agregateurs'), /Ne plus suivre/);
    assert.match(await post('/agregateurs/carrieres/0/supprimer'), /n’est plus suivie/);
    assert.equal((await fetch(`${srv.url}/agregateurs/sites/hellowork/navigateur`, { method: 'POST' })).status, 403, 'CSRF');
    assert.match(await post('/agregateurs/sites/hellowork/navigateur'), /une fenêtre s’ouvre sur votre ordinateur/);
    let after = '';
    for (let i = 0; i < 100 && !/1 nouvelle pour vous/.test(after); i++) { await new Promise((r) => setTimeout(r, 20)); after = await get('/agregateurs'); }
    assert.match(after, /HelloWork : 1 offre lue, 1 nouvelle pour vous/);
    assert.equal(ctx.db.prepare("SELECT source FROM job_offers WHERE company = 'Acme Navigateur'").get().source, 'hellowork');
  } finally {
    srv.server.close();
  }
});
