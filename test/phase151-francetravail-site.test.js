import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFtList, parseFtDetail, franceTravail } from '../src/sources/francetravail-site.js';
import { probeJobApi } from '../src/sources/catalog.js';
import { tmpDir } from './helpers.js';

// pages synthétiques, au format du site public
const item = (id, title, ago = 'aujourd\'hui') => `<li data-id-offre="${id}" class="result"><a href="/offres/recherche/detail/${id}"><h2 data-intitule-offre="${id}" class="t4 media-heading"><span class="media-heading-title">${title}</span></h2><p translate="no" class="subtext">
SOCIETE TEST
 - <span>92 - Nanterre</span></p><p class="description">Vous pilotez la communication&#8230;</p><p class="contrat visible-xs">CDI
 - Temps plein</p><p class="date">
Publié ${ago}
<span class="label">Employeur handi-engagé</span></p></a></li>`;
const DETAIL = { intituleOffre: 'Chargé de communication (H/F)', descriptif: 'Vous pilotez la communication interne.\nPoste à Nanterre.', lieuTravail: { syntheseLieuTravail: '92 - Nanterre' }, syntheseContrat: 'CDI - Contrat travail', salaire: 'Mensuel de 2500.0 Euros', etablissement: { libelleEnseigne: 'SOCIETE TEST' }, dateDerniereModification: '27 décembre 2026' };

function fakeSite(seen, { refuse = false } = {}) {
  return async (url) => {
    seen.push(String(url));
    if (String(url).includes('oauth2')) return new Response('{"error":"invalid_client"}', { status: 400 });
    if (refuse) return new Response('', { status: 403 });
    if (String(url).includes('/api-descriptifoffre/')) return new Response(JSON.stringify(DETAIL), { status: 200 });
    return new Response(`<html>${item('200ABC', 'Chargé de communication (H/F)')}</html>`, { status: 200 });
  };
}
const config = (ft = {}) => ({ dataDir: tmpDir(), ft, search: { sources: { francetravail: { enabled: true, delayMs: 0 } } } });
const search = { searchKeywords: ['chargé de communication'], contractTypes: ['CDI'], maxAgeDays: 14, targets: [], departments: [], locations: [], location: { home: 'Nanterre', maxDistanceKm: 15 }, sources: {} };

test('site public : liste et annonce lues', () => {
  const [o] = parseFtList(item('200ABC', 'Assistant &amp; chargé de com', 'il y a 3 jours'), Date.parse('2026-12-27T12:00:00Z'));
  assert.deepEqual([o.sourceId, o.title, o.company, o.location, o.contractType, o.publishedAt.slice(0, 10)], ['200ABC', 'Assistant & chargé de com', 'SOCIETE TEST', '92 - Nanterre', 'CDI', '2026-12-24']);
  assert.equal(o.url, 'https://candidat.francetravail.fr/offres/recherche/detail/200ABC');
  const d = parseFtDetail(DETAIL);
  assert.deepEqual([d.contractType, d.salary, d.raw.dateActualisation], ['CDI', 'Mensuel de 2500.0 Euros', '2026-12-27']);
  assert.equal(parseFtDetail({ ...DETAIL, syntheseContrat: 'CDD - 18 Mois - Contrat apprentissage' }).contractType, 'ALTERNANCE');
  assert.equal(parseFtDetail({}), null);
});

test('sans identifiants : la recherche lit le site public, avec la commune et le rayon choisis', async () => {
  const seen = [];
  const out = await franceTravail(config(), { site: { fetchImpl: fakeSite(seen), sleep: async () => {} } }).fetch(search, {});
  assert.equal(out.length, 1);
  assert.match(out[0].description, /communication interne/);
  assert.equal(out[0].raw.incomplete, false);
  assert.equal(out[0].raw.via, 'site public', 'lecture partielle : ne sert pas à repérer les offres retirées');
  assert.match(seen[0], /offres\/recherche\?motsCles=.*lieux=\d{5}&rayon=15&tri=1&emission=14/);
  assert.ok(seen.every((u) => !u.includes('oauth2')), 'aucun appel à l’API');
});

test('identifiants refusés : repli sur le site public ; un refus du site arrête la lecture', async () => {
  const seen = [];
  const logs = [];
  const fetchImpl = fakeSite(seen);
  const out = await franceTravail(config({ clientId: 'a', clientSecret: 'b' }), { api: { fetchImpl, sleep: async () => {} }, site: { fetchImpl, sleep: async () => {} } }).fetch(search, { log: (e) => logs.push(e) });
  assert.equal(out.length, 1);
  assert.ok(logs.some((e) => e.action === 'source.fallback'));
  const blocked = [];
  const source = franceTravail(config(), { site: { fetchImpl: fakeSite(blocked, { refuse: true }), sleep: async () => {} } });
  await assert.rejects(source.fetch(search, {}), /403/);
  await assert.rejects(source.fetch(search, {}), /moins de 24 h/);
  assert.equal(blocked.length, 1, 'aucun nouvel essai');
});

test('API en 404 après un jeton accepté : offres lues sur le site, message sans charabia', async () => {
  const site = fakeSite([]);
  const fetchImpl = async (url) => {
    if (String(url).includes('oauth2')) return new Response('{"access_token":"t","expires_in":1400}', { status: 200 });
    if (new URL(String(url)).hostname === 'api.francetravail.io') return new Response("404 Not Found: Requested route ('gateway.intra') does not exist.", { status: 404 });
    return site(url);
  };
  const cfg = config({ clientId: 'a', clientSecret: 'b' });
  const out = await franceTravail(cfg, { api: { fetchImpl, sleep: async () => {} }, site: { fetchImpl, sleep: async () => {} } }).fetch(search, {});
  assert.equal(out.length, 1);
  const r = await probeJobApi({ ...cfg, search: { ...search, sources: cfg.search.sources } }, 'francetravail', { fetchImpl });
  assert.deepEqual([r.ok, r.fallback], [true, true]);
  assert.match(r.message, /identifiants ne sont pas en cause.*site public : 1 offre/);
  assert.doesNotMatch(r.message, /Requested route|gateway/);
});
