import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, withLetterModel } from './helpers.js';
import * as A from '../src/applications.js';
import { intakeAd, readPage, cleanAdText, extractFields, findJobPosting } from '../src/intake/ad-intake.js';
import { scorePending } from '../src/matching/index.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { countingLlm } from '../src/metrics.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const DESC = 'Vos missions : animer l’intranet et les newsletters internes, organiser les événements internes, rédiger les supports de communication. Profil : maîtrise de WordPress indispensable, Canva apprécié. Poste basé à Suresnes.';
const JSONLD = `<!doctype html><html><head><title>Offre | Exemple Jobs</title>
<script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage","name":"x"},{"@type": "JobPosting","title":"Chargé de communication interne H/F","description":"<p>${DESC}</p>","hiringOrganization":{"@type":"Organization","name":"Acme Conseil"},"jobLocation":{"@type":"Place","address":{"addressLocality":"Suresnes","postalCode":"92800"}},"employmentType":"FULL_TIME CDI","baseSalary":{"currency":"EUR","value":{"minValue":32000,"maxValue":36000,"unitText":"YEAR"}},"validThrough":"2027-02-15T00:00:00Z","datePosted":"2026-12-01"}]}</script>
</head><body><nav>Accueil Connexion</nav><main><h1>Chargé de communication interne</h1></main><footer>Mentions légales</footer></body></html>`;
const PLAIN = `<!doctype html><html><head><title>Chargé de communication interne – Exemple</title><meta property="og:title" content="Chargé de communication interne"></head><body>
<header><a>Accueil</a><a>Se connecter</a></header><nav>Rechercher un emploi</nav>
<main><h1>Chargé de communication interne H/F</h1><p>Entreprise : Mairie de Test</p><p>Lieu : Suresnes</p><p>CDD 12 mois</p>
<h2>Vos missions</h2><ul><li>Animer l’intranet et les newsletters internes</li><li>Organiser les événements internes</li></ul>
<h2>Votre profil</h2><ul><li>Maîtrise de WordPress indispensable</li></ul><p>Salaire : 2 400 € brut par mois</p>
<p>Date limite de candidature : 20/01/2027</p><p>Contact : recrutement@mairie-test.fr</p>
<h3>Offres similaires</h3><ul><li>Assistant communication – Ville voisine</li><li>Chef de projet digital</li></ul></main>
<footer>Mentions légales · Cookies</footer></body></html>`;
const NEXT = `<html><head><title>Offre</title><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { job: { title: 'Chargé de communication interne', description: `<p>${DESC}</p>`.repeat(2), company: { name: 'Acme Conseil' }, city: 'Suresnes' } } } })}</script></head><body><div id="root"></div></body></html>`;

const fake = (pages) => async (url) => {
  const u = String(url);
  if (u.endsWith('/robots.txt')) return new Response(pages.robots ?? '', { status: pages.robots ? 200 : 404 });
  const p = pages[u];
  if (p === undefined) return new Response('not found', { status: 404 });
  if (typeof p === 'number') return new Response('', { status: p });
  return new Response(p, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
};
const sleep = async () => {};
const deps = (ctx, pages, extra = {}) => ({
  fetchImpl: fake(pages), sleep, browser: null,
  score: (c, id) => scorePending(c, { only: [id], useAi: false }),
  prepare: (c, id) => A.prepareApplication(c, id, { prepareDocuments }),
  ...extra,
});

test('lecture : JSON-LD (même dans un @graph, avec espaces), puis contenu principal, puis JSON embarqué', () => {
  const a = readPage(JSONLD, 'https://jobs.example.test/o/1');
  assert.equal(a.via, 'données structurées');
  assert.equal(a.base.title, 'Chargé de communication interne H/F');
  assert.equal(a.base.company, 'Acme Conseil');
  assert.match(a.base.location, /Suresnes/);
  assert.equal(a.base.deadline, '2027-02-15');
  assert.ok(findJobPosting(JSONLD));
  const b = readPage(PLAIN, 'https://jobs.example.test/o/2');
  assert.equal(b.via, 'contenu principal de la page');
  assert.equal(b.base.title, 'Chargé de communication interne H/F');
  const c = readPage(NEXT, 'https://jobs.example.test/o/3');
  assert.equal(c.via, 'données de la page');
  assert.equal(c.base.company, 'Acme Conseil');
});

test('nettoyage : menus, pied de page, boutons et « offres similaires » retirés ; le texte de l’annonce est gardé', () => {
  const t = cleanAdText(`Accueil\nSe connecter\nChargé de communication H/F\nVos missions : animer l’intranet.\nPostuler\nPartager\nOffres similaires\nAssistant communication\nChef de projet digital\nMentions légales`);
  assert.equal(t, 'Chargé de communication H/F\nVos missions : animer l’intranet.');
});

test('extraction par règles : intitulé, entreprise, lieu, contrat, salaire, contact, date limite ; aucun champ inventé', () => {
  const text = cleanAdText(readPage(PLAIN, 'https://jobs.example.test/o/2').text);
  const f = extractFields(text, { title: 'Chargé de communication interne H/F' });
  assert.equal(f.company, 'Mairie de Test');
  assert.equal(f.location, 'Suresnes');
  assert.equal(f.contractType, 'CDD');
  assert.match(f.salary, /2 400 € brut par mois/);
  assert.equal(f.contactEmail, 'recrutement@mairie-test.fr');
  assert.equal(f.deadline, '2027-01-20');
  assert.ok(!/similaires|Chef de projet digital/.test(text), 'offres similaires retirées avant enregistrement');
  const none = extractFields('Poste à pourvoir rapidement, équipe sympathique, belle ambiance de travail.', {});
  assert.equal(none.salary, null);
  assert.equal(none.contactEmail, null);
  assert.equal(none.deadline, null);
});

test('chaîne complète depuis un lien : dossier prêt, étapes chronométrées, mesure « lien » rattachée à l’offre, ≤ 2 appels IA', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  ctx.llm = countingLlm({ available: false });
  const url = 'https://jobs.example.test/offre/123';
  const seen = [];
  const r = await intakeAd(ctx, { input: url, ...deps(ctx, { [url]: JSONLD }), onStep: (s) => seen.push(s.length) });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.steps.map((s) => s.key), ['lecture', 'extraction', 'doublon', 'analyse', 'notation', 'preparation']);
  assert.ok(r.steps.every((s) => s.state === 'ok' && typeof s.ms === 'number'));
  const app = A.getApplicationByJob(ctx.db, r.jobId);
  assert.equal(app.status, 'READY');
  assert.ok(app.cover_letter && app.short_message && app.email_body, 'lettre, message court et e-mail prêts');
  const full = A.getFull(ctx.db, r.jobId);
  assert.equal(full.offer.company, 'Acme Conseil');
  assert.equal(full.offer.contract_type, 'CDI');
  const m = ctx.db.prepare("SELECT ms, ai_calls, top FROM metrics WHERE kind = 'link' AND job_id = ?").get(r.jobId);
  assert.ok(m && m.top === 1, 'mesure lien → dossier prêt');
  assert.ok(m.ms < 60_000);
  assert.ok(m.ai_calls <= 2, `appels IA : ${m.ai_calls}`);
  assert.ok(seen.length > 3, 'progression signalée étape par étape');
});

test('page sans JSON-LD et JSON embarqué : la chaîne aboutit aussi', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const a = 'https://jobs.example.test/offre/plain';
  const b = 'https://jobs.example.test/offre/next';
  const r1 = await intakeAd(ctx, { input: a, ...deps(ctx, { [a]: PLAIN }) });
  assert.equal(r1.ok, true, r1.reason);
  assert.equal(A.getFull(ctx.db, r1.jobId).offer.company, 'Mairie de Test');
  const r2 = await intakeAd(ctx, { input: b, ...deps(ctx, { [b]: NEXT.replace('Acme Conseil', 'Société Exemple') }) });
  assert.equal(r2.ok, true, r2.reason);
});

test('page bloquée (403, robots.txt) : arrêt propre, puis navigateur, puis demande du texte ; avec le texte collé, la chaîne aboutit', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const url = 'https://blocked.example.test/offre/9';
  const r = await intakeAd(ctx, { input: url, ...deps(ctx, { [url]: 403 }) });
  assert.equal(r.needsPaste, true);
  assert.equal(r.url, url);
  assert.equal(r.steps[0].state, 'skip');
  assert.match(r.steps[0].note, /refuse|impossible/);
  const robots = await intakeAd(ctx, { input: url, ...deps(ctx, { robots: 'User-agent: *\nDisallow: /', [url]: JSONLD }) });
  assert.equal(robots.needsPaste, true, 'robots.txt interdit : la page n’est pas lue');
  let opened = 0;
  const viaBrowser = await intakeAd(ctx, { input: url, ...deps(ctx, { [url]: 429 }, { browser: async () => { opened += 1; return { text: `Chargé de communication interne H/F\nEntreprise : Acme Conseil\nLieu : Suresnes\n${DESC}` }; } }) });
  assert.equal(opened, 1);
  assert.equal(viaBrowser.ok, true, viaBrowser.reason);
  assert.ok(viaBrowser.steps.some((s) => s.key === 'navigateur' && s.state === 'ok'));
  const ctx2 = await seededCtx({});
  withLetterModel(ctx2);
  const pasted = await intakeAd(ctx2, { input: url, pastedText: `Accueil\nChargé de communication interne H/F\nEntreprise : Acme Conseil\nLieu : Suresnes\n${DESC}\nOffres similaires\nAutre poste`, ...deps(ctx2, {}) });
  assert.equal(pasted.ok, true, pasted.reason);
  assert.equal(A.getFull(ctx2.db, pasted.jobId).offer.url, url, 'le lien d’origine est gardé');
  assert.ok(!/Autre poste/.test(A.getFull(ctx2.db, pasted.jobId).offer.description));
});

test('doublon : le même lien collé deux fois ne crée qu’une offre ; une offre déjà envoyée n’est pas refaite', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const url = 'https://jobs.example.test/offre/dup';
  const pages = { [url]: JSONLD };
  const r1 = await intakeAd(ctx, { input: url, ...deps(ctx, pages) });
  const r2 = await intakeAd(ctx, { input: url, ...deps(ctx, pages) });
  assert.equal(r2.jobId, r1.jobId);
  assert.equal(r2.duplicate, true);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM job_offers').get().n, 1);
  A.approve(ctx, r1.jobId);
  A.markApplied(ctx, r1.jobId);
  const r3 = await intakeAd(ctx, { input: url, ...deps(ctx, pages) });
  assert.equal(r3.treated, true);
  assert.match(r3.reason, /déjà postulé/);
});

test('page web : un seul champ, préparation en arrière-plan, puis ouverture du dossier à relire', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const url = 'https://jobs.example.test/offre/web';
  ctx.intakeDeps = { fetchImpl: fake({ [url]: JSONLD }), sleep, browser: null };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    const page = await (await fetch(`${srv.url}/add`)).text();
    assert.match(page, /Préparer ma candidature/);
    assert.match(page, /name="input"/);
    const start = await fetch(`${srv.url}/add/preparer`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, input: url }) });
    assert.equal(start.status, 303);
    const track = start.headers.get('location');
    let res;
    for (let i = 0; i < 100; i++) {
      res = await fetch(`${srv.url}${track}`, { redirect: 'manual' });
      if (res.status === 302) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(res.status, 302, 'redirection vers le dossier une fois prêt');
    assert.match(res.headers.get('location'), /^\/a-valider\?id=\d+&msg=/, 'dossier prêt : directement sur l’écran de relecture');
    assert.equal((await fetch(`${srv.url}/add/detail`)).status, 404, 'ancien formulaire détaillé retiré');
  } finally { srv.server.close(); }
});
