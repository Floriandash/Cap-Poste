import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, offerBase, tmpDir, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { targetIdsOf, filterByTargets, targetStats } from '../src/matching/offer-targets.js';
import { importResumes } from '../src/profile/build.js';
import { applyReview } from '../src/documents/cv-review.js';

async function web(opts = {}) {
  const ctx = await seededCtx(opts);
  const calls = [];
  const runPipeline = async (c, o) => { calls.push(o.targetIds ?? null); return { collected: { inserted: [], rejected: 0, errors: 0, duplicates: 0, found: 0 }, scored: 0, prepared: 0, notified: { sent: 0, candidates: 0 } }; };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline } });
  const loc = (r) => decodeURIComponent(locationOf(r) ?? '');
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  return { ctx, srv, loc, post, get, calls, close: () => srv.server.close() };
}

test('un métier = plusieurs offres ; une offre peut relever de plusieurs métiers sans être dupliquée ; filtre et stats', async () => {
  const ctx = await seededCtx({});
  const search = ctx.config.search;
  const both = offerBase({ title: 'Chargé de communication et développement commercial H/F', description: 'communication et business development', sourceId: 'm1', url: 'https://t/m1' });
  const com = targetIdsOf(both, search);
  assert.ok(com.includes('communication'));
  assert.ok(com.includes('business-developer'));
  const items = [{ offer: both }, { offer: offerBase({ title: 'Business developer junior H/F', description: 'prospection', sourceId: 'm2', url: 'https://t/m2' }) }];
  assert.equal(filterByTargets(items, ['communication'], search, (x) => x.offer).length, 1);
  assert.equal(filterByTargets(items, ['business-developer'], search, (x) => x.offer).length, 2);
  assert.equal(filterByTargets(items, [], search, (x) => x.offer).length, 2, 'aucun choix = tous');
  saveOffer(ctx.db, both);
  const st = targetStats(ctx.db, search);
  assert.ok(st.find((x) => x.id === 'communication').offers >= 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM job_offers WHERE url = ?').get('https://t/m1').c, 1, 'pas de doublon');
});

test('accueil et recherche : classer par métier ; lancer une recherche pour les métiers cochés seulement', async () => {
  const w = await web();
  try {
    const both = saveOffer(w.ctx.db, offerBase({ title: 'Chargé de communication et business development H/F', description: 'communication et business development', sourceId: 'h1', url: 'https://t/h1' }));
    saveOffer(w.ctx.db, offerBase({ title: 'Business developer junior H/F', description: 'prospection', sourceId: 'h2', url: 'https://t/h2' }));
    const rech = await w.get('/recherche?vue=dernieres&metier=business-developer');
    assert.match(rech, /Business developer junior/);
    // une offre à deux métiers n'apparaît que dans l'onglet de son métier PRINCIPAL (séparation des métiers)
    assert.ok(!rech.includes('Chargé de communication et business development'), 'pas dans l’onglet business developer');
    const comOnly = await w.get('/recherche?vue=dernieres&metier=communication');
    assert.match(comOnly, /Chargé de communication et business development/, 'dans l’onglet de son métier principal');
    assert.ok(!comOnly.includes('Business developer junior H/F'));
    assert.match(w.loc(await w.post('/recherche/lancer', { metier: ['communication'] })), /Recherche lancée pour Chargé de communication/);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(w.calls[0], ['communication']);
    await new Promise((r) => setTimeout(r, 50));
    assert.match(w.loc(await w.post('/recherche/lancer', {})), /Recherche lancée/);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(w.calls[1], null, 'aucun coché = tous les métiers');
    assert.ok(both);
  } finally {
    w.close();
  }
});

test('Réglages : métier ajouté, renommé, réordonné, supprimé (créé seulement) ; suggestions validées avant ajout', async () => {
  const w = await web();
  try {
    assert.match(w.loc(await w.post('/settings/metiers/ajouter', { new_label: 'Community manager', new_titles: 'community manager\nresponsable réseaux sociaux', new_keywords: 'social media' })), /Métier « Community manager » ajouté/);
    const cfg = JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8'));
    const added = cfg.targets.find((t) => t.label === 'Community manager');
    assert.ok(added, 'enregistré dans data/search.local.json');
    assert.deepEqual(added.titles, ['community manager', 'responsable réseaux sociaux']);
    // renommage depuis le formulaire
    const settingsPage = await w.get('/settings');
    assert.match(settingsPage, /name="t_community-manager_label"/);
    // ordre : monter
    const before = w.ctx.config.search.targets.map((t) => t.id);
    await w.post('/settings/metiers/community-manager/ordre', { dir: 'up' });
    const after = JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8')).targets.map((t) => t.id);
    assert.equal(after.indexOf('community-manager'), before.indexOf('community-manager') - 1 >= 0 ? before.indexOf('community-manager') - 1 : after.indexOf('community-manager'));
    // métier de base : non supprimable (désactivable)
    assert.match(w.loc(await w.post('/settings/metiers/communication/supprimer')), /fait partie des métiers de base/);
    // métier créé : supprimable
    assert.match(w.loc(await w.post('/settings/metiers/community-manager/supprimer')), /supprimé/);
    assert.ok(!JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8')).targets.some((t) => t.id === 'community-manager'));
    // suggestions : rien n'est ajouté tant que l'utilisateur ne valide pas
    const { importResumes } = await import('../src/profile/build.js');
    const n0 = w.ctx.config.search.targets.length;
    await w.post('/settings/metiers/suggerer', {});
    assert.equal(JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8')).targets.length, cfg.targets.length - 1, 'pas d’ajout automatique');
    assert.ok(w.ctx.config.search.targets.length >= n0 - 1);
    assert.ok(importResumes);
  } finally {
    w.close();
  }
});

test('fiche CV : données lues dans CE CV, suggestions à valider, original intact, décisions gardées après réimport', async () => {
  const w = await web();
  try {
    const r = w.ctx.db.prepare('SELECT * FROM resumes ORDER BY id LIMIT 1').get();
    const before = fs.readFileSync(r.path);
    const page = await w.get(`/documents/cv/${r.id}`);
    assert.match(page, /Ce que l’outil a compris/);
    assert.match(page, /Ouvrir en grand/);
    assert.ok(!page.includes('CV_visuel') || page.includes(r.label), 'pas de données d’un autre CV');
    // validation de l'intitulé puis modification
    assert.match(w.loc(await w.post(`/documents/cv/${r.id}/revision`, { action: 'headline:modify', value: 'Chargée de communication interne' })), /Décision enregistrée/);
    const a1 = JSON.parse(w.ctx.db.prepare('SELECT analysis FROM resumes WHERE id = ?').get(r.id).analysis);
    assert.equal(a1.review.headline.value, 'Chargée de communication interne');
    assert.match(await w.get(`/documents/cv/${r.id}`), /corrigé par vous/);
    // refuser une compétence pour ce CV seulement
    const skill = a1.skills?.[0];
    if (skill) await w.post(`/documents/cv/${r.id}/revision`, { action: 'skill:refuse', value: skill });
    // réimport du même fichier : la validation et la décision sont conservées, le PDF inchangé
    await importResumes(w.ctx, [r.path]);
    const a2 = JSON.parse(w.ctx.db.prepare('SELECT analysis FROM resumes WHERE id = ?').get(r.id).analysis);
    assert.equal(a2.review.headline.value, 'Chargée de communication interne', 'validation non écrasée');
    if (skill) assert.ok(a2.review.skills_refused.includes(skill));
    assert.ok(fs.readFileSync(r.path).equals(before), 'PDF original intact');
    // action inconnue : refusée
    assert.match(w.loc(await w.post(`/documents/cv/${r.id}/revision`, { action: 'pirate', value: '' })), /Action inconnue/);
    assert.throws(() => applyReview(w.ctx, 999999, { action: 'headline:accept' }), /CV introuvable/);
  } finally {
    w.close();
  }
});

test('métier associé : le CV de référence est proposé en priorité pour une offre de ce métier', async () => {
  const w = await web();
  try {
    const rows = w.ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
    const [a, b] = rows;
    await w.post('/documents/metiers', { cv_communication: a.label });
    const { selectResume } = await import('../src/documents/cv-select.js');
    const offer = offerBase({ title: 'Chargé de communication H/F', description: 'communication interne', sourceId: 'ref1', url: 'https://t/ref1' });
    const pick = await selectResume({ resumes: w.ctx.db.prepare('SELECT * FROM resumes').all(), offer, llm: null, search: w.ctx.config.search });
    assert.equal(pick.resume.id, a.id, 'CV de référence du métier choisi');
    assert.ok(b);
  } finally {
    w.close();
  }
});

test('modèle de lettre obligatoire : guidé sans modèle ; l’IA propose les informations lues dans le modèle, sans rien enregistrer sans accord', async () => {
  const w = await web();
  try {
    const r = saveOffer(w.ctx.db, offerBase({ sourceId: 'mm1', url: 'https://t/mm1', title: 'Chargé de communication H/F' }));
    const dir = w.ctx.config.dataDir;
    if (fs.existsSync(path.join(dir, 'letter-template.txt'))) fs.rmSync(path.join(dir, 'letter-template.txt'));
    const page = await w.get(`/offer/${r.id}?onglet=candidature`);
    assert.match(page, /Pas encore de modèle de lettre personnel/);
    assert.match(w.loc(await w.post(`/offer/${r.id}/prepare`, {})), /Préparation lancée/, 'sans modèle : la lettre est rédigée à partir du CV');
    // le modèle est proposé par l'IA à l'import : suggestions à valider
    w.ctx.llm = { available: true, availableFor: () => true, json: async ({ schema }) => {
      const out = { gender: 'féminin', city: 'Suresnes', availability: 'immédiate', mobility: '', highlights: '', motivation: '' };
      return schema.parse ? schema.parse(out) : out;
    } };
    const { ingestModel } = await import('../src/documents/model-import.js');
    const res = await ingestModel(w.ctx, { text: 'Madame, Monsieur,\n\nJe suis une chargée de communication disponible immédiatement, basée à Suresnes. Je vous écris au sujet du poste de chargé de communication chez Acme.\n\nCordialement,\nJeanne Exemple', label: 'Communication' });
    assert.ok(res.suggested >= 2, 'genre, ville, disponibilité proposés');
    const docs = await w.get('/documents?onglet=lettres');
    assert.match(docs, /Lu dans vos modèles/);
    assert.match(docs, /Genre : « féminin »/);
    // rien n'est enregistré avant accord
    assert.ok(!fs.existsSync(path.join(dir, 'letter-info.json')) || !JSON.parse(fs.readFileSync(path.join(dir, 'letter-info.json'), 'utf8')).gender);
    assert.match(w.loc(await w.post('/documents/infos/suggestion/0/accepter')), /Information enregistrée/);
    const { loadLetterInfo } = await import('../src/documents/letter-info.js');
    assert.equal(loadLetterInfo(dir).gender, 'féminin');
    assert.match(w.loc(await w.post('/documents/infos/suggestion/0/refuser')), /Suggestion refusée/);
  } finally {
    w.close();
  }
});

test('LinkedIn facultatif : ses expériences entrent dans le profil utilisé pour la lettre (sans LinkedIn, rien ne change)', async () => {
  const { loadProfile } = await import('../src/profile/build.js');
  const { saveLinkedin } = await import('../src/profile/linkedin.js');
  const { generateLetter } = await import('../src/documents/letter.js');
  const ctx = await seededCtx({});
  const offer = offerBase({ title: 'Chargé de communication H/F', description: 'Animation des réseaux sociaux et création de contenus vidéo.', sourceId: 'li1', url: 'https://t/li1' });
  const base = JSON.stringify(compactOf(loadProfile(ctx.db)));
  let seen = '';
  const llm = { available: true, availableFor: () => true, json: async ({ content }) => { seen = content; return { paragraphs: ['Madame, Monsieur,', 'Je vous écris pour le poste de chargé de communication.', 'Cordialement,'] }; } };
  await generateLetter({ offer, profile: loadProfile(ctx.db), llm, mode: 'short' });
  assert.ok(!seen.includes('Agence Neuve'), 'sans LinkedIn : rien d’ajouté');
  saveLinkedin(ctx.db, { source: 'web', profile: {}, experiences: [{ title: 'Community manager', employer: 'Agence Neuve', start: 2021, end: 2022, location: 'Paris', bullets: ['Animation des réseaux sociaux et création de contenus vidéo pour la marque.'] }], education: [], skills: [], languages: [], counts: {} });
  assert.notEqual(JSON.stringify(compactOf(loadProfile(ctx.db))), base);
  await generateLetter({ offer, profile: loadProfile(ctx.db), llm, mode: 'short' });
  assert.ok(seen.includes('Agence Neuve'), 'avec LinkedIn : l’expérience est transmise à l’IA pour la lettre');
  assert.ok(seen.includes('vidéo'));
});
function compactOf(p) { return { e: p.experiences.map((x) => x.employer), d: p.education.length }; }
