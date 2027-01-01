import test from 'node:test';
import assert from 'node:assert/strict';
import { saveOffer } from '../src/db/jobs.js';
import { findDuplicate, cleanTitle } from '../src/matching/dedupe.js';
import { createFranceTravailSource, mapFtOffer, planQueries } from '../src/sources/francetravail.js';
import { createCareerSiteSource, robotsAllows, extractJobPostings } from '../src/sources/careersite.js';
import { buildManualOffer, parsePastedOffer, siteFromUrl } from '../src/sources/manual.js';
import { collectOffers, acceptOffer } from '../src/sources/index.js';
import { makeCtx } from './helpers.js';

const base = (o = {}) => ({ source: 'francetravail', sourceId: 'A1', url: 'https://example.org/o/1', title: 'Chargé de communication H/F', company: 'Acme', location: '92 - SURESNES', contractType: 'CDI', description: 'Poste de chargé de communication interne chez Acme.', ...o });

// — faux « fetch » sans réseau ———————————————————————————————
const json = (body, { status = 200, headers = {} } = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
function fakeFt({ pages, failTokenScope = false, status400OnContrat = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.includes('oauth2/access_token')) {
      const scope = init.body.get('scope');
      if (failTokenScope && scope.includes('o2dsoffre')) return json({ error: 'invalid_scope' }, { status: 400 });
      return json({ access_token: 'tok', expires_in: 1499 });
    }
    const q = new URL(u).searchParams;
    if (status400OnContrat && q.get('typeContrat')) return json({ message: 'bad' }, { status: 400 });
    const [from] = q.get('range').split('-').map(Number);
    const set = pages[q.get('departement')] ?? [];
    const slice = set.slice(from, from + 150);
    if (!slice.length) return new Response(null, { status: 204 });
    return json({ resultats: slice }, { status: set.length > from + 150 ? 206 : 200, headers: { 'content-range': `offres ${from}-${from + slice.length - 1}/${set.length}` } });
  };
  return { fetchImpl, calls };
}
const ftRaw = (i, extra = {}) => ({
  id: `FT${i}`,
  intitule: `Chargé de communication ${i}`,
  description: '<p>Vous animez la <b>communication interne</b>.</p>',
  dateCreation: new Date().toISOString(),
  lieuTravail: { libelle: '92 - SURESNES', latitude: 48.88, longitude: 2.23, commune: '92073' },
  entreprise: { nom: `Société ${i}`, logo: 'https://logo/x.png' },
  typeContrat: 'CDI',
  salaire: { libelle: 'Annuel de 35000.0 Euros à 40000.0 Euros sur 12.0 mois' },
  experienceLibelle: '3 An(s)',
  experienceExige: 'E',
  competences: [{ libelle: 'Rédaction' }],
  contact: { courriel: 'rh@societe.fr', urlPostulation: 'https://societe.fr/postuler' },
  origineOffre: { origine: '1', urlOrigine: `https://candidat.francetravail.fr/offres/recherche/detail/FT${i}` },
  ...extra,
});
const cfg = { ft: { clientId: 'id', clientSecret: 'secret' } };
const search = { searchKeywords: ['chargé de communication'], departments: ['92'], locations: [{ name: 'Paris', insee: '75056' }, { name: 'Suresnes', insee: '92073' }], contractTypes: ['CDI', 'CDD'], maxAgeDays: 14 };

test('dédoublonnage : URL, identifiant, empreinte, contenu, bruit H/F, annonceur anonyme', () => {
  const ctx = makeCtx();
  const a = saveOffer(ctx.db, base());
  assert.equal(a.status, 'inserted');
  assert.equal(saveOffer(ctx.db, base({ sourceId: 'ZZ', url: 'https://www.example.org/o/1/?utm_source=x' })).reason, 'même URL');
  assert.equal(saveOffer(ctx.db, base({ url: 'https://other.org/x' })).reason, "même identifiant d'offre");
  const cross = saveOffer(ctx.db, base({ source: 'manual:apec', sourceId: null, url: 'https://apec.fr/o/9', title: 'chargé(e) de communication (h/f) - CDI', location: 'Suresnes (92)' }));
  assert.equal(cross.status, 'duplicate');
  assert.equal(cross.reason, 'même entreprise + titre + lieu');
  const hash = saveOffer(ctx.db, base({ source: 'x', sourceId: null, url: 'https://x.org/2', location: 'La Défense' }));
  assert.equal(hash.reason, "même contenu d'annonce");
  // deux annonceurs anonymes distincts avec le même intitulé ne sont pas fusionnés
  const n1 = saveOffer(ctx.db, base({ sourceId: 'N1', url: 'https://n.org/1', company: 'Entreprise non communiquée', description: 'Première annonce très différente', location: 'Courbevoie' }));
  const n2 = saveOffer(ctx.db, base({ sourceId: 'N2', url: 'https://n.org/2', company: 'Entreprise non communiquée', description: 'Une tout autre annonce, autre société', location: 'Courbevoie' }));
  assert.equal(n1.status, 'inserted');
  assert.equal(n2.status, 'inserted');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM applications').get().c, ctx.db.prepare('SELECT COUNT(*) c FROM job_offers').get().c);
  assert.equal(cleanTitle('Chargé(e) de communication H/F - CDI'), 'charge de communication');
  assert.equal(findDuplicate(ctx.db, base({ sourceId: 'new', url: 'https://new.org', company: 'Autre', description: 'autre' })), null);
});

test('France Travail : jeton, pagination (Content-Range), 204, mapping, doublons entre requêtes', async () => {
  const pages = { 92: Array.from({ length: 320 }, (_, i) => ftRaw(i)), 75: [ftRaw(5), ftRaw(1000, { lieuTravail: { libelle: '75 - PARIS 8E ARRONDISSEMENT' } })] };
  const { fetchImpl, calls } = fakeFt({ pages });
  const src = createFranceTravailSource(cfg, { fetchImpl, sleep: async () => {} });
  const offers = await src.fetch(search, {});
  assert.equal(planQueries(search).length, 2);
  assert.equal(offers.length, 321); // 320 + 1 offre parisienne distincte (FT5 est commune aux deux zones)
  assert.equal(calls.filter((c) => c.url.includes('oauth2')).length, 1, 'un seul jeton réutilisé');
  assert.ok(calls.some((c) => /range=300-449/.test(c.url)), 'troisième page demandée');
  assert.ok(calls.every((c) => !c.url.includes('search') || c.init.headers.Authorization === 'Bearer tok'));
  const o = offers[0];
  assert.deepEqual([o.source, o.sourceId, o.contractType, o.company, o.contactEmail, o.applyUrl], ['francetravail', 'FT0', 'CDI', 'Société 0', 'rh@societe.fr', 'https://societe.fr/postuler']);
  assert.match(o.description, /communication interne/);
  assert.doesNotMatch(o.description, /<b>/);
  assert.match(o.salary, /35000/);
  assert.equal(o.url, 'https://candidat.francetravail.fr/offres/recherche/detail/FT0');
  assert.equal(o.raw.logo, 'https://logo/x.png');
});

test('France Travail : repli de scope, repli sans filtres sur 400, source désactivée sans identifiants', async () => {
  const { fetchImpl, calls } = fakeFt({ pages: { 92: [ftRaw(1)], 75: [] }, failTokenScope: true, status400OnContrat: true });
  const logs = [];
  const src = createFranceTravailSource(cfg, { fetchImpl, sleep: async () => {} });
  const offers = await src.fetch(search, { log: (l) => logs.push(l) });
  assert.equal(offers.length, 1);
  assert.equal(calls.filter((c) => c.url.includes('oauth2')).length, 2);
  assert.ok(calls.every((c) => !c.url.includes('typeContrat')), 'le type de contrat n’est plus envoyé à France Travail (filtrage local)');
  assert.ok(!logs.some((l) => l.action === 'search.retry'), 'plus de 400 à contourner');
  const off = createFranceTravailSource({ ft: { clientId: '', clientSecret: '' } }, { fetchImpl });
  assert.equal(off.enabled, false);
  assert.deepEqual(await off.fetch(search, { log: (l) => logs.push(l) }), []);
});

test('France Travail : erreur d’authentification claire', async () => {
  const fetchImpl = async () => json({ error: 'invalid_client', error_description: 'Client authentication failed' }, { status: 400 });
  const src = createFranceTravailSource(cfg, { fetchImpl, sleep: async () => {} });
  await assert.rejects(() => src.fetch(search, {}), /Authentification France Travail refusée/);
});

test('mapFtOffer : pas de courriel inventé, entreprise anonyme', () => {
  const o = mapFtOffer({ id: 'X', intitule: 'T', typeContrat: 'MIS', contact: {}, lieuTravail: {} });
  assert.equal(o.contactEmail, null);
  assert.equal(o.company, 'Entreprise non communiquée');
  assert.equal(o.contractType, 'INTERIM');
});

test('robots.txt : règle la plus spécifique, groupe de notre agent', () => {
  const robots = 'User-agent: *\nDisallow: /private\nAllow: /private/ok\n\nUser-agent: candidature-agent\nDisallow: /offres/interdit';
  assert.equal(robotsAllows(robots, '/offres/interdit/1'), false);
  assert.equal(robotsAllows(robots, '/private/x'), true, 'notre groupe prime sur *');
  assert.equal(robotsAllows('User-agent: *\nDisallow: /private\nAllow: /private/ok', '/private/ok/1'), true);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /private', '/private/1'), false);
  assert.equal(robotsAllows('User-agent: *\nDisallow: /', '/x'), false);
  assert.equal(robotsAllows('', '/x'), true);
});

const jobHtml = (t) => `<html><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: t, description: '<p>CDI — communication corporate. Contact : recrutement@groupe.fr</p>', datePosted: '2026-10-01', hiringOrganization: { name: 'Groupe Test' }, jobLocation: { address: { addressLocality: 'Courbevoie', postalCode: '92400' } }, identifier: { value: 'R-1' } })}</script></html>`;

test('sites carrière : JSON-LD, robots.txt, blocage sans contournement', async () => {
  const visited = [];
  const fetchImpl = async (url) => {
    const u = String(url);
    visited.push(u);
    if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /prive');
    if (u.endsWith('/prive/1')) return new Response('secret', { status: 200 });
    if (u.endsWith('/bloque')) return new Response('<html>Please solve this captcha</html>', { status: 403 });
    if (u.endsWith('/sitemap.xml')) return new Response('<urlset><url><loc>https://groupe.test/offres/2</loc></url><url><loc>https://groupe.test/autre/3</loc></url></urlset>');
    return new Response(jobHtml(u.endsWith('/2') ? 'Chargé de communication corporate' : 'Responsable communication'));
  };
  const config = { search: { careerSites: [{ name: 'groupe', urls: ['https://groupe.test/offres/1', 'https://groupe.test/prive/1', 'https://groupe.test/bloque'], sitemap: 'https://groupe.test/sitemap.xml', urlPattern: '/offres/' }] } };
  const logs = [];
  const src = createCareerSiteSource(config, { fetchImpl, sleep: async () => {}, delayMs: 0 });
  const offers = await src.fetch({}, { log: (l) => logs.push(l) });
  assert.deepEqual(offers.map((o) => o.title).sort(), ['Chargé de communication corporate', 'Responsable communication']);
  assert.ok(!new Set(visited).has('https://groupe.test/prive/1'), 'page interdite par robots.txt jamais téléchargée');
  assert.ok(!new Set(visited).has('https://groupe.test/autre/3'));
  assert.ok(logs.some((l) => l.action === 'page.blocked'));
  assert.ok(logs.some((l) => l.action === 'page.skip' && /robots/.test(l.result)));
  assert.equal(offers[0].contractType, 'CDI');
  assert.equal(offers[0].contactEmail, 'recrutement@groupe.fr');
  assert.equal(extractJobPostings('<script type="application/ld+json">{oops</script>').length, 0);
});

test('import manuel : aucune requête réseau, champs prudents', () => {
  assert.equal(siteFromUrl('https://www.welcometothejungle.com/fr/companies/x/jobs/y'), 'wttj');
  assert.equal(siteFromUrl('https://fr.indeed.com/viewjob?jk=1'), 'indeed');
  const p = parsePastedOffer('Chargé de communication H/F\nEntreprise : Acme\nLieu : Courbevoie\nContrat CDD de 12 mois\nSalaire : 38 k€\nécrire à rh@acme.fr');
  assert.deepEqual([p.title, p.company, p.location, p.contract, p.salary, p.contactEmail], ['Chargé de communication H/F', 'Acme', 'Courbevoie', 'CDD', '38 k€', 'rh@acme.fr']);
  const o = buildManualOffer({ url: 'https://www.apec.fr/offre/1?utm_source=a', description: 'Intitulé : Responsable communication\nCDI à Suresnes' });
  assert.equal(o.source, 'manual:apec');
  assert.equal(o.url, 'https://apec.fr/offre/1');
  assert.equal(o.company, 'Entreprise non communiquée');
  assert.throws(() => buildManualOffer({ description: '' }), /Titre/);
});

test('collectOffers : filtres, dédoublonnage entre exécutions, journal, statistiques', async () => {
  const ctx = makeCtx();
  const mk = (o) => ({ source: 'francetravail', skills: [], ...base(), ...o });
  const offers = [
    mk({ sourceId: '1', url: 'https://a/1', title: 'Chargé de communication', company: 'A' }),
    mk({ sourceId: '2', url: 'https://a/2', title: 'Chargé de communication digitale', company: 'B', contractType: 'CDD' }),
    mk({ sourceId: '3', url: 'https://a/3', title: 'Chargé de communication', company: 'C', contractType: 'INTERIM' }),
    mk({ sourceId: '4', url: 'https://a/4', title: 'Stagiaire communication', company: 'D' }),
    mk({ sourceId: '5', url: 'https://a/5', title: 'Chargé de communication', company: 'E', publishedAt: '2020-01-01T00:00:00Z' }),
    mk({ sourceId: '1', url: 'https://a/1', title: 'Chargé de communication', company: 'A' }),
  ];
  const sources = [{ name: 'fake', enabled: true, fetch: async () => offers }, { name: 'off', enabled: false, fetch: async () => { throw new Error('ne doit pas être appelée'); } }, { name: 'boom', enabled: true, fetch: async () => { throw new Error('panne'); } }];
  const s1 = await collectOffers(ctx, { sources });
  assert.equal(s1.inserted.length, 2);
  assert.equal(s1.duplicates, 1);
  assert.equal(s1.rejected, 3);
  assert.equal(s1.errors, 1);
  const s2 = await collectOffers(ctx, { sources });
  assert.equal(s2.inserted.length, 0, 'jamais proposée deux fois');
  assert.equal(s2.duplicates, 3);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM applications WHERE status='DISCOVERED'").get().c, 2);
  const actions = ctx.db.prepare('SELECT action, COUNT(*) c FROM action_log GROUP BY action').all();
  assert.ok(actions.find((a) => a.action === 'offer.new'));
  assert.ok(actions.find((a) => a.action === 'source.fetch' && a.c >= 1));
  assert.equal(acceptOffer(mk({ publishedAt: new Date().toISOString() }), { contractTypes: ['CDI'], maxAgeDays: 14 }).ok, true);
});

test('URL non http(s) refusées à l’enregistrement (javascript:, data:, file:) ; logo idem', () => {
  const ctx = makeCtx();
  const r = saveOffer(ctx.db, base({ url: 'javascript:alert(1)', sourceId: 'J1', applyUrl: 'data:text/html,x', company: 'Z1', title: 'Offre piégée', raw: { logo: 'javascript:alert(2)' } }));
  const row = ctx.db.prepare('SELECT url, apply_url, raw FROM job_offers WHERE id = ?').get(r.id);
  assert.equal(row.url, null);
  assert.equal(row.apply_url, null);
  assert.equal(JSON.parse(row.raw).logo, null);
  const ok = saveOffer(ctx.db, base({ url: 'https://exemple.org/offre/1', sourceId: 'J2', company: 'Z2', title: 'Offre saine' }));
  assert.equal(ctx.db.prepare('SELECT url FROM job_offers WHERE id = ?').get(ok.id).url, 'https://exemple.org/offre/1');
});
