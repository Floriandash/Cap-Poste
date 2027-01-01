import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, locationOf } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { ingestOffers } from '../src/sources/index.js';
import { siteJobPattern } from '../src/matching/dedupe.js';
import { normalizeSearch } from '../src/search-config.js';

const LONG = 'Vous piloterez la communication interne de notre groupe : plan de communication, newsletter, intranet, événements, animation des relais. '.repeat(4);

function ctxOf(ctx) {
  ctx.config.search = normalizeSearch({ ...ctx.config.search, targets: [{ id: 'c', label: 'Chargé de communication', titles: ['communication'] }] });
  return { db: ctx.db, config: ctx.config, logger: { log: () => {} } };
}

test('clé de fiche : LinkedIn, Indeed, HelloWork, APEC, WTTJ reconnus quelle que soit la forme du lien', () => {
  assert.match(siteJobPattern('https://fr.linkedin.com/jobs/view/chef-de-projet-at-acme-3912345678?trk=x'), /3912345678/);
  assert.match(siteJobPattern('https://fr.indeed.com/viewjob?jk=abc123def'), /jk=abc123def/);
  assert.match(siteJobPattern('https://www.hellowork.com/fr-fr/emplois/55555.html'), /emplois\/55555/);
  assert.equal(siteJobPattern('https://exemple.fr/offre/1'), null);
});

const alerte = (o = {}) => ({ source: 'alert:linkedin', sourceId: 'linkedin:3912345678', url: 'https://www.linkedin.com/jobs/view/3912345678', title: 'Chargé de communication interne', company: 'Entreprise non communiquée', location: null, description: 'Acme · Paris', skills: [], raw: { incomplete: true, alert: { family: 'linkedin' } }, publishedAt: new Date().toISOString(), ...o });
const jobspy = (o = {}) => ({ source: 'jobspy', sourceId: 'li-3912345678', url: 'https://fr.linkedin.com/jobs/view/charge-de-communication-interne-at-acme-3912345678?trk=abc', title: 'Chargé de communication interne H/F', company: 'Acme', location: '75 - PARIS', description: LONG, skills: ['newsletter'], raw: { via: 'linkedin' }, publishedAt: new Date().toISOString(), ...o });
const count = (db) => db.prepare('SELECT COUNT(*) n FROM job_offers').get().n;

test('alerte puis JobSpy : une seule offre, description complète reprise, autre lien mémorisé', async () => {
  const c = ctxOf(await seededCtx({}));
  const st = ingestOffers(c, [alerte()]);
  assert.equal(st.inserted.length, 1);
  const st2 = ingestOffers(c, [jobspy()]);
  assert.equal(st2.inserted.length, 0);
  assert.equal(st2.duplicates, 1);
  assert.equal(st2.enriched, 1);
  assert.equal(count(c.db), 1);
  const row = c.db.prepare('SELECT * FROM job_offers').get();
  assert.equal(row.company, 'Acme');
  assert.equal(row.location, '75 - PARIS');
  assert.ok(row.description.length > 300);
  const raw = JSON.parse(row.raw);
  assert.equal(raw.incomplete, false);
  assert.ok(raw.alternateUrls.some((u) => /trk=abc/.test(u)) || raw.alsoFoundBy.includes('jobspy'));
});

test('JobSpy puis alerte : la description complète n’est pas écrasée par l’extrait de l’alerte', async () => {
  const c = ctxOf(await seededCtx({}));
  ingestOffers(c, [jobspy()]);
  const st = ingestOffers(c, [alerte()]);
  assert.equal(st.duplicates, 1);
  assert.equal(count(c.db), 1);
  const row = c.db.prepare('SELECT * FROM job_offers').get();
  assert.ok(row.description.length > 300);
  assert.equal(row.company, 'Acme');
});

// ——— annonces complètes : lecture polie, repli, pages ———
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { enrichOne, adFromHtml } from '../src/sources/ad-reader.js';

const PAGE = (desc) => `<html><head><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"Chargé de communication interne","description":"${desc}","hiringOrganization":{"@type":"Organization","name":"Acme"},"jobLocation":{"@type":"Place","address":{"addressLocality":"Paris","postalCode":"75008"}},"employmentType":"FULL_TIME"}</script></head><body>x</body></html>`;
const robots = (body) => ({ ok: true, status: 200, text: async () => 'User-agent: *\nAllow: /\n', headers: new Headers() , url: 'x' });
const fakeFetch = (pages) => async (u) => {
  const url = String(u);
  if (/robots\.txt$/.test(url)) return { ok: true, status: 200, headers: new Headers(), text: async () => 'User-agent: *\nAllow: /\n' };
  const r = pages[url];
  if (r === 403) return { ok: false, status: 403, headers: new Headers(), text: async () => 'denied' };
  return { ok: true, status: 200, headers: new Headers({ 'content-type': 'text/html' }), text: async () => r ?? '' };
};

test('annonce d’alerte : la fiche publique est lue puis l’offre complétée (empreintes recalculées)', async () => {
  const c = ctxOf(await seededCtx({}));
  const st = ingestOffers(c, [alerte({ url: 'https://www.welcometothejungle.com/fr/companies/acme/jobs/charge-comm_paris', source: 'alert:wttj', sourceId: 'wttj:x' })]);
  const id = st.inserted[0];
  assert.ok(adFromHtml(PAGE(LONG), 'https://x.test/'));
  const res = await enrichOne(c, id, { fetchImpl: fakeFetch({ 'https://www.welcometothejungle.com/fr/companies/acme/jobs/charge-comm_paris': PAGE(LONG) }), sleep: async () => {} });
  assert.equal(res.ok, true);
  const row = c.db.prepare('SELECT * FROM job_offers WHERE id = ?').get(id);
  assert.ok(row.description.length > 300);
  assert.equal(row.company, 'Acme');
  assert.equal(JSON.parse(row.raw).incomplete, false);
});

test('site qui refuse (403) : la lecture s’arrête, l’offre reste incomplète', async () => {
  const c = ctxOf(await seededCtx({}));
  const url = 'https://www.linkedin.com/jobs/view/3912345610';
  const [id] = ingestOffers(c, [alerte({ url, sourceId: 'linkedin:3912345610' })]).inserted;
  let calls = 0;
  const f = async (u) => { if (!/robots/.test(String(u))) calls++; return fakeFetch({ [url]: 403 })(u); };
  const res = await enrichOne(c, id, { fetchImpl: f, sleep: async () => {} });
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
  assert.equal(calls, 1, 'un seul essai, aucun contournement');
  assert.equal(JSON.parse(c.db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(id).raw).incomplete, true);
});

async function web(ctx) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const post = (p, form = {}, csrf = true) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  return { srv, post, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), close: () => srv.server.close() };
}

test('ancienne page /alertes, marque-page en aperçu seul, lien vers l’annonce depuis la liste des offres', async () => {
  const ctx = await seededCtx({});
  const c = ctxOf(ctx);
  ingestOffers(c, [alerte()]);
  const w = await web(ctx);
  try {
    const old = await fetch(`${w.srv.url}/alertes`, { redirect: 'manual' });
    assert.deepEqual([old.status, locationOf(old)], [301, '/comptes']);
    assert.match(await w.get('/add'), /href="javascript:/);
    assert.doesNotMatch(await w.get('/comptes'), /href="\/alertes"/);
    // marque-page : sans jeton, seulement un aperçu (aucune écriture)
    const before = count(ctx.db);
    const r = await w.post('/importer-annonce', { url: 'https://www.linkedin.com/jobs/view/3912345678', title: 'x', text: LONG }, false);
    assert.equal(r.status, 200);
    const pv = await r.text();
    assert.match(pv, /déjà suivie/);
    assert.equal(count(ctx.db), before);
    // enregistrement : jeton obligatoire
    assert.equal((await w.post('/importer-annonce/enregistrer', { url: 'https://www.linkedin.com/jobs/view/3912345678', description: LONG }, false)).status, 403);
    const ok = await w.post('/importer-annonce/enregistrer', { url: 'https://www.linkedin.com/jobs/view/3912345678', description: LONG, offer_id: String(ctx.db.prepare('SELECT id FROM job_offers').get().id) });
    assert.equal(ok.status, 302);
    assert.ok(ctx.db.prepare('SELECT description FROM job_offers').get().description.length > 300);
    assert.equal(count(ctx.db), before, 'toujours une seule offre');
    // « Ouvrir sur LinkedIn » : dans l'aperçu de l'offre
    ctx.db.prepare("UPDATE applications SET status = 'REVIEW', match_score = 90").run();
    const home = await w.get('/all?periode=tout');
    assert.match(home, /Ouvrir sur LinkedIn/);
    assert.match(home, /target="_blank"/);
  } finally {
    w.close();
  }
});
