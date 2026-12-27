import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { PDFDocument as PdfLib } from 'pdf-lib';
import { buildConfig } from '../src/config.js';
import { deepMerge, normalizeSearch, saveLocalSettings, loadSearchConfig } from '../src/search-config.js';
import { haversineKm, resolveHome, offerDistanceKm, passesLocation, locationScore } from '../src/util/geo.js';
import { planQueries, createFranceTravailSource } from '../src/sources/francetravail.js';
import { createFeedsSource, parseFeed } from '../src/sources/feeds.js';
import { collectOffers, defaultSources, acceptOffer } from '../src/sources/index.js';
import { saveOffer, completeOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { scoreMetier, scoreExperience, heuristicParts } from '../src/matching/heuristics.js';
import { domainOf, relevantYears } from '../src/matching/domain.js';
import { selectResume } from '../src/documents/cv-select.js';
import { importResumes, orientationOf } from '../src/profile/build.js';
import { splitVariants, looksLikeVariants } from '../src/profile/split.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { seededCtx, offerBase, makeCtx, tmpDir, FAKE_CV_LINES, makeCvPdf } from './helpers.js';

const jres = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });
const baseSearch = () => buildConfig({}).search;

// ── configuration en couches ──────────────────────────────────────────────────────────────────────────────────
test('configuration : défauts versionnés ← réglages locaux ← variables d’environnement', () => {
  assert.deepEqual(deepMerge({ a: { b: 1, c: [1, 2] }, d: 1 }, { a: { c: [9] } }), { a: { b: 1, c: [9] }, d: 1 });
  const def = buildConfig({}).search;
  assert.deepEqual(def.targets.map((t) => t.id), ['communication', 'business-developer']);
  assert.equal(def.location.maxDistanceKm, 25);
  assert.ok(def.targetTitles.includes('business developer') && def.targetTitles.includes('chargé de communication'));
  assert.ok(def.searchKeywords.length >= 10 && def.departments.includes('92') && def.departments.includes('75'), 'champs historiques conservés');
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'search.local.json'), JSON.stringify({ location: { maxDistanceKm: 10, home: 'Nanterre' }, maxAgeDays: 7 }));
  const local = buildConfig({ DATA_DIR: dir }).search;
  assert.deepEqual([local.location.maxDistanceKm, local.location.home, local.maxAgeDays, local.location.includeRemote], [10, 'Nanterre', 7, true], 'fusion en profondeur');
  const env = buildConfig({ DATA_DIR: dir, MAX_DISTANCE_KM: '8', SEARCH_TARGETS: 'business-developer', INCLUDE_REMOTE: 'false' }).search;
  assert.equal(env.location.maxDistanceKm, 8, 'l’environnement l’emporte sur le fichier local');
  assert.deepEqual(env.targets.map((t) => t.id), ['business-developer']);
  assert.equal(env.location.includeRemote, false);
  assert.equal(env.targetTitles.includes('chargé de communication'), false, 'cible désactivée : ses intitulés disparaissent');
  assert.equal(buildConfig({ MAX_DISTANCE_KM: 'none' }).search.location.maxDistanceKm, null);
  // ancien format à plat toujours accepté
  const legacy = normalizeSearch({ targetTitles: ['x'], searchKeywords: ['y'], locations: [{ name: 'Paris', insee: '75056', tier: 1 }] });
  assert.deepEqual([legacy.targetTitles, legacy.searchKeywords, legacy.departments], [['x'], ['y'], ['75']]);
});

test('réglages : validation, fusion des cibles par identifiant, fichier privé 0600', () => {
  const dir = tmpDir();
  const paths = { basePath: buildConfig({}).searchPaths.basePath, localPath: path.join(dir, 'search.local.json') };
  saveLocalSettings(paths, { location: { maxDistanceKm: 12 }, targets: [{ id: 'business-developer', enabled: false }] });
  saveLocalSettings(paths, { location: { home: 'Nanterre' }, targets: [{ id: 'communication', titles: ['chargé de communication'] }] });
  const s = loadSearchConfig({ ...paths, env: {} });
  assert.deepEqual([s.location.maxDistanceKm, s.location.home], [12, 'Nanterre']);
  assert.deepEqual(s.targets.map((t) => t.id), ['communication'], 'business désactivé, communication conservé');
  assert.deepEqual(s.targets[0].titles, ['chargé de communication']);
  assert.equal((fs.statSync(paths.localPath).mode & 0o777).toString(8), '600');
  assert.throws(() => saveLocalSettings(paths, { location: { maxDistanceKm: -3 } }));
  assert.throws(() => saveLocalSettings(paths, { contractTypes: ['CDI', 'HACK'] }));
  assert.throws(() => saveLocalSettings(paths, { targets: [{ id: 'inconnu', enabled: true }] }), /Cible inconnue/);
});

// ── lieu et distance ──────────────────────────────────────────────────────────────────────────────────────────
test('distance à vol d’oiseau et filtre de lieu', () => {
  const home = resolveHome({ home: 'Suresnes' });
  const km = (location, extra = {}) => offerDistanceKm({ location, ...extra }, home)?.km;
  assert.ok(Math.abs(km('92 - COURBEVOIE') - 3.4) < 1);
  assert.ok(km('75 - PARIS 8E ARRONDISSEMENT') > 4 && km('75 - PARIS 8E ARRONDISSEMENT') < 7, 'Paris 8e : ~6 km de Suresnes');
  assert.ok(km('69 - LYON 3E') > 350);
  assert.ok(Math.abs(offerDistanceKm({ latitude: 48.8566, longitude: 2.3522 }, home).km - haversineKm(home, { lat: 48.8566, lon: 2.3522 })) < 1e-9, 'coordonnées de la source prioritaires');
  assert.equal(offerDistanceKm({ location: '93 - ENDROIT INCONNU' }, home).approx, true, 'département seul : approximatif');
  assert.equal(offerDistanceKm({ location: 'quelque part' }, home), null);
  const pol = { home: 'Suresnes', maxDistanceKm: 15, includeRemote: true, unknownLocation: 'keep' };
  const ok = (o, p = pol) => passesLocation(o, p).ok;
  assert.equal(ok({ location: '92 - COURBEVOIE' }), true);
  assert.equal(ok({ location: '75 - PARIS 8E ARRONDISSEMENT' }), true);
  assert.equal(ok({ location: '69 - LYON 3E' }), false);
  assert.match(passesLocation({ location: '69 - LYON 3E' }, pol).reason, /au-delà de 15 km/);
  assert.equal(ok({ location: '69 - LYON 3E', remote: 'télétravail complet' }), true, 'télétravail complet gardé');
  assert.equal(ok({ location: '69 - LYON 3E', remote: 'télétravail complet' }, { ...pol, includeRemote: false }), false);
  assert.equal(ok({ location: '69 - LYON 3E', remote: 'télétravail possible' }), false, 'télétravail partiel ≠ complet');
  assert.equal(ok({ location: 'quelque part' }), true);
  assert.equal(ok({ location: 'quelque part' }, { ...pol, unknownLocation: 'drop' }), false);
  assert.equal(ok({ location: '95 - CERGY' }, { ...pol, maxDistanceKm: 20 }), false);
  assert.equal(ok({ location: '95 - CERGY' }, { ...pol, maxDistanceKm: 40 }), true);
  assert.equal(ok({ location: '69 - LYON 3E' }, { ...pol, maxDistanceKm: null }), true, 'sans limite');
  assert.equal(ok({ location: '69 - LYON 3E' }, { home: 'CommuneInconnueXYZ', maxDistanceKm: 5 }), true, 'point de départ inconnu : pas de filtre');
});

test('score de lieu : table « Suresnes » par défaut, distance relative si le point de départ change', () => {
  const lyon = { home: 'Lyon', maxDistanceKm: 30, includeRemote: true };
  assert.equal(locationScore({ location: '69 - LYON 3E' }, lyon).score, 100);
  assert.equal(locationScore({ location: '75 - PARIS 8E ARRONDISSEMENT' }, lyon).score, 20);
  assert.equal(locationScore({ location: '75 - PARIS 8E ARRONDISSEMENT', remote: 'télétravail complet' }, lyon).score, 85);
  assert.equal(locationScore({ location: '92 - SURESNES' }, { home: 'Suresnes', maxDistanceKm: 25 }).score, 100, 'dans votre ville : note maximale');
});

// ── sources ───────────────────────────────────────────────────────────────────────────────────────────────────
test('France Travail : recherche par rayon (commune + distance) quand une distance maximale est définie', async () => {
  const s = { ...baseSearch(), searchKeywords: ['a', 'b'] };
  assert.deepEqual(planQueries(s), [{ motsCles: 'a', commune: '92073', distance: 25 }, { motsCles: 'b', commune: '92073', distance: 25 }]);
  assert.equal(planQueries({ ...s, location: { ...s.location, maxDistanceKm: null } })[0].departement !== undefined, true, 'sans distance : par département');
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(String(u));
    if (String(u).includes('oauth2')) return jres({ access_token: 't', expires_in: 1500 });
    return new Response(null, { status: 204 });
  };
  const src = createFranceTravailSource({ ft: { clientId: 'i', clientSecret: 's' } }, { fetchImpl, sleep: async () => {} });
  await src.fetch({ ...s, searchKeywords: ['a'] }, {});
  const q = new URL(urls.find((u) => u.includes('offres/search'))).searchParams;
  assert.deepEqual([q.get('commune'), q.get('distance'), q.get('departement')], ['92073', '25', null]);
});

test('Jooble retiré : ni source ni réglage ; les autres sources restent', () => {
  assert.deepEqual(defaultSources(buildConfig({ JOOBLE_API_KEY: 'k123' }), {}).map((x) => x.name).includes('jooble'), false);
});

test('flux RSS / Atom déclarés : analyse, 403 sans contournement', async () => {
  const rss = `<?xml version="1.0"?><rss><channel><item><title><![CDATA[Chargé de communication H/F]]></title><link>https://exemple.org/o/1</link><description><![CDATA[<p>CDI à Courbevoie. Écrire à rh@exemple.org</p>]]></description><pubDate>Mon, 05 Oct 2026 08:00:00 GMT</pubDate><guid>g1</guid></item></channel></rss>`;
  const atom = `<feed><entry><title>Business developer</title><link href="https://exemple.org/o/2"/><summary>CDD 6 mois</summary><updated>2026-10-05T08:00:00Z</updated><id>a2</id></entry></feed>`;
  assert.equal(parseFeed(rss)[0].link, 'https://exemple.org/o/1');
  assert.equal(parseFeed(atom)[0].link, 'https://exemple.org/o/2');
  const cfg = { search: { sources: { feeds: [{ name: 'rss', url: 'https://f/rss', location: 'Courbevoie' }, { name: 'atom', url: 'https://f/atom' }, { name: 'bloque', url: 'https://f/403' }] } } };
  const logs = [];
  const src = createFeedsSource(cfg, { fetchImpl: async (u) => (u.endsWith('/403') ? new Response('', { status: 403 }) : new Response(u.endsWith('/rss') ? rss : atom)) });
  const offers = await src.fetch({}, { log: (l) => logs.push(l) });
  assert.equal(offers.length, 2);
  assert.deepEqual([offers[0].source, offers[0].contractType, offers[0].contactEmail, offers[0].location], ['feed:rss', 'CDI', 'rh@exemple.org', 'Courbevoie']);
  assert.ok(logs.some((l) => l.action === 'feed.blocked' && /aucun contournement/.test(l.result)));
  assert.equal(createFeedsSource({ search: { sources: {} } }).enabled, false);
});

// ── intégration : filtre de lieu, offres incomplètes, complétion ───────────────────────────────────────────────
test('collecte : filtre de distance appliqué aux sources automatiques (pas aux ajouts manuels) ; sources désactivées expliquées', async () => {
  const ctx = await seededCtx();
  ctx.config.search = { ...ctx.config.search, location: { ...ctx.config.search.location, maxDistanceKm: 15 } };
  const mk = (id, location, extra = {}) => ({ source: 'fake', sourceId: id, url: `https://x/${id}`, title: 'Chargé de communication', company: `S${id}`, location, contractType: 'CDI', description: 'Communication interne et newsletters.', publishedAt: new Date().toISOString(), ...extra });
  const offers = [mk('1', '92 - COURBEVOIE'), mk('2', '69 - LYON 3E'), mk('3', '69 - LYON 3E', { remote: 'télétravail complet' }), mk('4', 'quelque part')];
  const r = await collectOffers(ctx, { sources: [{ name: 'fake', enabled: true, fetch: async () => offers }] });
  assert.equal(r.inserted.length, 3, 'Lyon présentiel écarté');
  assert.equal(r.rejected, 1);
  assert.ok(ctx.db.prepare("SELECT 1 FROM action_log WHERE action = 'offer.filter' AND result LIKE '%au-delà de 15 km%'").get());
  assert.equal(saveOffer(ctx.db, { ...mk('5', '69 - LYON 3E'), source: 'manual:indeed' }).status, 'inserted', 'ajout manuel : jamais filtré');
  const reasons = defaultSources(ctx.config, { mailer: ctx.mailer }).map((s) => [s.name, s.enabled, s.disabledReason]);
  assert.deepEqual(reasons.map((x) => x[0]), ['francetravail', 'jobspy', 'careersite', 'feeds', 'servicepublic', 'emploiterritorial', 'makesense', 'meteojob', 'talent', 'profilculture', 'hellowork', 'careers']);
  assert.ok(reasons.every(([, on, why]) => on || why), 'chaque source inactive explique pourquoi');
});

test('annonce incomplète : signalée, puis complétée par le texte collé et réévaluée', async () => {
  const ctx = await seededCtx();
  const o = { source: 'manual:indeed', sourceId: 'inc1', url: 'https://fr.indeed.com/viewjob?jk=inc1', title: 'Chargé de communication interne', company: 'Groupe Test', location: 'Suresnes (92)', description: '', skills: [], raw: { incomplete: true }, publishedAt: new Date().toISOString() };
  assert.equal(saveOffer(ctx.db, o).status, 'inserted');
  await scorePending(ctx, {});
  const row = () => ctx.db.prepare('SELECT * FROM job_offers WHERE id = 1').get();
  assert.match(JSON.parse(row().vigilance)[0], /Annonce incomplète/);
  const before = row().match_score;
  assert.throws(() => completeOffer(ctx.db, 1, { description: 'trop court' }), /40 caractères/);
  completeOffer(ctx.db, 1, { description: 'Vous animez la communication interne (intranet, newsletters), organisez des événements internes. Maîtrise de WordPress et Canva. 3 ans d’expérience. Salaire 40 k€.', contract: 'cdi' });
  assert.equal(row().match_score, null, 'score remis à zéro');
  await scorePending(ctx, {});
  assert.ok(row().match_score >= before);
  assert.ok(!JSON.parse(row().vigilance).some((v) => /Annonce incomplète/.test(v)));
  assert.equal(JSON.parse(row().raw).completedByCandidate, true);
  // une offre identique existe déjà : refus explicite
  saveOffer(ctx.db, { source: 'x', url: 'https://x/2', title: 'Chargé de communication interne', company: 'Autre', location: 'Suresnes', description: 'x'.repeat(60) });
  assert.throws(() => completeOffer(ctx.db, 2, { company: 'Groupe Test', description: 'y'.repeat(60) }), /identique existe déjà/);
});

// ── ciblage Business Developer ─────────────────────────────────────────────────────────────────────────────────
test('ciblage : domaine de l’offre, intitulés cibles et expérience pertinente', async () => {
  const search = baseSearch();
  assert.deepEqual(['Business Developer H/F', 'Chargé de développement commercial', 'Chargée de communication digitale', 'Comptable', 'SDR'].map((t) => domainOf({ title: t })), ['business', 'business', 'communication', 'other', 'business']);
  assert.equal(domainOf({ title: 'Chargé de projets', description: 'Prospection, négociation, portefeuille clients, objectifs commerciaux.' }), 'business');
  assert.equal(scoreMetier({ title: 'Business Developer H/F', description: '' }, search).score, 97);
  assert.match(scoreMetier({ title: 'Business Developer H/F' }, search).note, /ciblé/);
  assert.equal(scoreMetier({ title: 'Directeur du développement commercial' }, search).score <= 50, true, 'poste de direction jamais « ciblé »');
  const only = { ...search, targets: search.targets.filter((t) => t.id === 'communication') };
  assert.ok(scoreMetier({ title: 'Business Developer H/F' }, only).score < 97, 'cible désactivée : plus de bonus');
  const ctx = await seededCtx();
  const p = ctx.profile;
  const biz = relevantYears(p, { title: 'Business Developer', description: '' });
  const com = relevantYears(p, { title: 'Chargé de communication', description: '' });
  assert.equal(biz.years, 0, 'aucune expérience de vente attestée');
  assert.ok(com.years >= 2 && com.scope === 'en communication');
  const exp = (title) => scoreExperience({ title, description: 'Vous justifiez de 2 ans d’expérience.' }, p);
  assert.equal(exp('Chargé de communication').score, 100);
  assert.ok(exp('Business Developer').score <= 55);
  assert.match(exp('Business Developer').note, /en vente/);
  const parts = heuristicParts({ title: 'Business Developer junior', description: 'Prospection, négociation B2B, CRM HubSpot. Débutant accepté.', location: '92 - SURESNES', contractType: 'CDI' }, p, search);
  assert.ok(parts.metier.score >= 97);
  assert.ok(parts.competences.missing.length >= 2, 'compétences commerciales absentes signalées honnêtement');
});

test('choix du CV selon l’orientation : CV « business » pour un poste commercial, « communication » sinon', async () => {
  const ctx = await seededCtx();
  ctx.db.prepare("UPDATE resumes SET analysis = json_set(analysis, '$.orientation', 'business') WHERE label = 'CV_visuel'").run();
  ctx.db.prepare("UPDATE resumes SET analysis = json_set(analysis, '$.orientation', 'communication') WHERE label = 'CV_ATS'").run();
  const resumes = ctx.db.prepare('SELECT * FROM resumes ORDER BY id').all();
  const biz = await selectResume({ resumes, offer: { title: 'Business Developer junior', description: 'B2B' } });
  const com = await selectResume({ resumes, offer: { title: 'Chargé de communication', description: 'newsletters' } });
  assert.equal(biz.resume.label, 'CV_visuel');
  assert.match(biz.reason, /développement commercial/);
  assert.equal(com.resume.label, 'CV_ATS');
  assert.match(com.reason, /orienté communication/);
});

// ── CV : variantes dans un même PDF, orientation, surcharges ───────────────────────────────────────────────────
const BIZ_LINES = `Jeanne Exemple
Business Developer junior
Développement commercial B2B · issue de la communication
jeanne.exemple@example.org
06 00 00 00 00
Suresnes
COMPÉTENCES CLÉS
• Business development
• Prospection et relation client
COMPÉTENCES INFORMATIQUES
Canva
LANGUES
Français
Langue maternelle
Anglais
B2
À PROPOS DE MOI
Issue de la communication, je recherche un premier poste de business developer pour monter en compétences sur la vente B2B.
EXPÉRIENCES PROFESSIONNELLES
Mairie de Testville 2024 - 2025
Chargée de communication
• Animation du compte LinkedIn de la mairie (+1 200 abonnés)
• Rédaction du magazine municipal et gestion des relations presse
FORMATIONS
Master en communication (Bac +5) 2020 - 2022
Master 1 (Université A) et Master 2 (École B)`.split('\n');

function multiPagePdf(file, pagesLines) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const out = fs.createWriteStream(file);
    doc.pipe(out);
    pagesLines.forEach((lines, i) => {
      if (i) doc.addPage();
      doc.fontSize(10);
      for (const l of lines) doc.text(l);
    });
    doc.end();
    out.on('finish', resolve);
  });
}
const pageCount = async (f) => (await PdfLib.load(fs.readFileSync(f))).getPageCount();

test('CV multi-variantes : un PDF de N pages contenant N CV est séparé ; un CV long normal ne l’est pas', async () => {
  const dir = tmpDir();
  const multi = path.join(dir, 'CV_variantes.pdf');
  await multiPagePdf(multi, [FAKE_CV_LINES, FAKE_CV_LINES.map((l) => l.toUpperCase() === l ? l : l), BIZ_LINES]);
  const split = await splitVariants(multi, path.join(dir, '_variants'));
  assert.equal(split.pages, 3);
  for (const v of split.variants) assert.equal(await pageCount(v.file), 1, 'chaque variante = 1 page');
  const again = await splitVariants(multi, path.join(dir, '_variants'));
  assert.deepEqual(again.variants.map((v) => v.file), split.variants.map((v) => v.file));
  assert.deepEqual(fs.readFileSync(again.variants[0].file), fs.readFileSync(split.variants[0].file), 'idempotent');
  const long = path.join(dir, 'CV_long.pdf');
  await multiPagePdf(long, [FAKE_CV_LINES, ['Suite du CV', 'Projets', 'Publications et références diverses']]);
  assert.equal(await splitVariants(long, path.join(dir, '_variants')), null, 'la suite d’un CV n’est pas une variante');
  assert.equal(looksLikeVariants(['experiences professionnelles x']), false, 'une seule page : jamais séparé');
});

test('import : variantes séparées, orientation détectée, surcharges resumes.json, profil bâti sur le CV communication', async () => {
  const ctx = makeCtx();
  const multi = path.join(ctx.config.cvDir, 'CV_Business.pdf');
  await multiPagePdf(multi, [BIZ_LINES, [...BIZ_LINES, 'Hubspot, Salesforce']]);
  const comm = path.join(ctx.config.cvDir, 'CV_Com.pdf');
  await makeCvPdf(comm);
  fs.writeFileSync(path.join(ctx.config.cvDir, 'resumes.json'), JSON.stringify({ 'CV_Business-p2': { ats: true }, 'CV_Com': { ignore: false } }));
  const res = await importResumes(ctx, [multi, comm]);
  const rows = ctx.db.prepare('SELECT label, analysis FROM resumes ORDER BY id').all().map((r) => ({ label: r.label, a: JSON.parse(r.analysis) }));
  assert.deepEqual(rows.map((r) => r.label), ['CV_Business-p1', 'CV_Business-p2', 'CV_Com']);
  assert.deepEqual(rows.map((r) => r.a.orientation), ['business', 'business', 'communication']);
  assert.equal(rows[1].a.ats_friendly, true, 'surcharge resumes.json');
  assert.equal(rows[0].a.variant_of, 'CV_Business.pdf');
  assert.ok(res.warnings.some((w) => /contient 2 variantes/.test(w)));
  assert.equal(res.profile.headline, 'Chargée de communication', 'profil bâti sur le CV communication, pas sur le CV business');
  assert.equal(res.profile.headlines.business, 'Business Developer junior');
  assert.equal(orientationOf('Prospection négociation vente B2B CRM closing business development', null).orientation, 'business');
  assert.equal(orientationOf('Relations presse, newsletters, réseaux sociaux', 'Chargé de communication').orientation, 'communication');
  fs.writeFileSync(path.join(ctx.config.cvDir, 'resumes.json'), JSON.stringify({ 'CV_Business-p1': { ignore: true } }));
  await importResumes(ctx, [multi, comm]);
  const res2 = await importResumes(ctx, [multi, comm]);
  assert.ok(res2.warnings.some((w) => /CV_Business-p1 ignoré/.test(w)));
});

// ── page Réglages ──────────────────────────────────────────────────────────────────────────────────────────────
test('page Réglages : lecture, enregistrement privé, application immédiate, validation', async () => {
  const ctx = await seededCtx();
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const post = (form, token = srv.csrfToken) => fetch(`${srv.url}/settings`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: token, ...form }) });
  const full = (o = {}) => ({ home: 'Nanterre', maxDistanceKm: '12', includeRemote: 'on', unknownLocation: 'drop', c_CDI: 'on', c_CDD: 'on', maxAgeDays: '10', t_communication_enabled: 'on', t_communication_titles: 'chargé de communication\nresponsable communication', t_communication_keywords: 'chargé de communication', 't_business-developer_enabled': undefined, 't_business-developer_titles': 'business developer', 't_business-developer_keywords': 'business developer', s_francetravail: 'on', ...o });
  const clean = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
  try {
    const page = await (await fetch(`${srv.url}/settings`)).text();
    for (const t of ['Métiers et zone', 'Distance maximale', 'Point de départ', 'Ajouter un métier', 'Business developer (junior)']) assert.ok(page.includes(t), t);
    assert.equal((await post(clean(full()), 'mauvais')).status, 403, 'CSRF obligatoire');
    const ok = await post(clean(full()));
    assert.equal(ok.status, 302);
    const file = path.join(ctx.dir, 'search.local.json');
    assert.ok(fs.existsSync(file));
    assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');
    const s = ctx.config.search;
    assert.deepEqual([s.location.home, s.location.maxDistanceKm, s.location.unknownLocation, s.maxAgeDays], ['Nanterre', 12, 'drop', 10]);
    assert.deepEqual(s.targets.map((t) => t.id), ['communication'], 'business désactivé, appliqué sans redémarrage');
    assert.deepEqual(s.targets[0].titles, ['chargé de communication', 'responsable communication']);
    assert.equal(s.sources.francetravail?.enabled !== false, true, 'enregistrer les métiers ne touche à aucune source');
    assert.equal(s.sources.jooble, undefined, 'Jooble n’est plus une source');
    const sr = await (await fetch(`${srv.url}/settings`)).text();
    assert.ok(sr.includes('value="Nanterre"') && sr.includes('value="12"'));
    const bad = await post(clean(full({ maxDistanceKm: '-5' })));
    assert.match(decodeURIComponent(bad.headers.get('location')), /err=/);
    const nocontract = await post(clean(full({ c_CDI: undefined, c_CDD: undefined })));
    assert.match(decodeURIComponent(nocontract.headers.get('location')), /au moins un type de contrat/);
    assert.equal(ctx.config.search.location.maxDistanceKm, 12, 'une saisie invalide ne modifie rien');
    const unlimited = await post(clean(full({ maxDistanceKm: '' })));
    assert.equal(unlimited.status, 302);
    assert.equal(ctx.config.search.location.maxDistanceKm, null);
  } finally { srv.server.close(); }
});
