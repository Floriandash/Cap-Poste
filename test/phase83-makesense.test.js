import path from 'node:path';
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig } from '../src/config.js';
import { parseSitemap, parseJobPage, createMakesenseSource, SITEMAP_URL } from '../src/sources/makesense.js';
import { defaultSources } from '../src/sources/index.js';
import { SCRAPERS } from '../src/sources/catalog.js';

const today = new Date().toISOString().slice(0, 10);
const old = new Date(Date.now() - 60 * 86_400_000).toISOString().slice(0, 10);
const SITEMAP = `<?xml version="1.0"?><urlset>
<url><loc>https://jobs.makesense.org/fr/jobs/asso-exemple-charge-de-communication-hf-AAA111</loc><lastmod>${today}</lastmod></url>
<url><loc>https://jobs.makesense.org/en/jobs/asso-exemple-charge-de-communication-hf-AAA111</loc><lastmod>${today}</lastmod></url>
<url><loc>https://jobs.makesense.org/fr/jobs/ferme-bio-maraicher-BBB222</loc><lastmod>${today}</lastmod></url>
<url><loc>https://jobs.makesense.org/fr/jobs/vieille-asso-chargee-de-communication-CCC333</loc><lastmod>${old}</lastmod></url>
</urlset>`;
const page = (title, city, date) => `<html><script type="application/ld+json">{"@context":"https://schema.org","@type":"JobPosting","title":"${title}","datePosted":"${date}","description":"Vous animez la communication interne et les réseaux sociaux.","hiringOrganization":{"name":"Asso Exemple"},"employmentType":"FULL_TIME","jobLocation":{"address":{"addressLocality":"${city}","postalCode":"75011"}}}</script></html>`;

test('Jobs That Make Sense : plan du site (fiches en français seulement), fiche lue par ses données structurées', () => {
  const e = parseSitemap(SITEMAP);
  assert.equal(e.length, 3, 'la version anglaise est ignorée');
  assert.equal(e[0].id, 'AAA111');
  assert.match(e[0].words, /charge de communication/);
  const o = parseJobPage(page('Chargé de communication H/F', 'Paris', today), e[0].url);
  assert.equal(o.source, 'makesense');
  assert.equal(o.company, 'Asso Exemple');
  assert.match(o.location, /Paris/);
  assert.equal(parseJobPage('<html>rien</html>', e[0].url), null);
});

test('Jobs That Make Sense : seules les fiches récentes et de vos métiers sont lues ; active par défaut ; déclarée dans Agrégateurs', async () => {
  const c = buildConfig({}, { searchConfigPath: path.resolve('config/search.json') }); // réglages livrés : nouvelle installation
  assert.equal(createMakesenseSource(c).enabled, true, 'activée par défaut (nouvelle installation)');
  assert.ok(defaultSources(c).some((s) => s.name === 'makesense'));
  assert.ok(SCRAPERS.some((s) => s.id === 'makesense'));
  // les réglages livrés ne choisissent aucun métier : la personne a coché le sien
  const titles = ['chargé de communication'];
  c.search = { ...c.search, targets: [{ id: 'com', label: 'Chargé de communication', titles }], targetTitles: titles, searchKeywords: titles, sources: { ...c.search.sources, makesense: { enabled: true } }, location: { ...c.search.location, maxDistanceKm: null, departments: [] } };
  const hits = [];
  const fetchImpl = async (u) => {
    const url = String(u);
    hits.push(url);
    if (url.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /my/*\n', { status: 200 });
    if (url === SITEMAP_URL) return new Response(SITEMAP, { status: 200 });
    return new Response(page('Chargé de communication H/F', 'Paris', today), { status: 200 });
  };
  const offers = await createMakesenseSource(c, { fetchImpl, sleep: async () => {} }).fetch(c.search, {});
  assert.equal(offers.length, 1);
  assert.equal(offers[0].title, 'Chargé de communication H/F');
  assert.ok(!hits.some((h) => /BBB222/.test(h)), 'offre hors métier : fiche jamais demandée');
  assert.ok(!hits.some((h) => /CCC333/.test(h)), 'offre trop ancienne : fiche jamais demandée');
});
