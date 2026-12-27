import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import * as O from '../src/organisation.js';
import { relanceDue, withContact } from '../src/tracking.js';
import { generateIdeas } from '../src/ideas.js';
import { parseDetailPage } from '../src/sources/service-public.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-10T10:00:00Z') }); // dates fixes : la règle des trois semaines dépend du jour

const offer = (ctx, id, o = {}) => saveOffer(ctx.db, offerBase({ sourceId: id, title: `Poste ${id}`, company: `Société ${id}`, ...o })).id;

test('listes de départ : cinq listes vides ; migration unique qui retire seulement les tâches pré-remplies', async () => {
  const ctx = await seededCtx({});
  O.ensureOrganisationSeed(ctx.db);
  const general = O.listChecklists(ctx.db, { applicationId: null });
  assert.deepEqual(general.map((l) => l.title), ['CV et profil', 'Réseautage', 'Candidatures', 'Relances et suivi', 'Préparation aux entretiens']);
  assert.ok(general.every((l) => l.tasks.length === 0));
  // ancienne installation : listes pré-remplies, plus une tâche personnelle
  ctx.db.prepare("DELETE FROM state WHERE key = 'organisation_seed_v2'").run();
  const cv = general[0].id;
  ctx.db.prepare('INSERT INTO tasks (checklist_id, title, position, created_at) VALUES (?,?,1,?)').run(cv, 'Mettre à jour le CV (expériences, compétences, mots-clés)', new Date().toISOString());
  ctx.db.prepare('INSERT INTO tasks (checklist_id, title, position, created_at) VALUES (?,?,2,?)').run(cv, 'Ma propre tâche', new Date().toISOString());
  ctx.db.prepare("UPDATE checklists SET title = 'LinkedIn et réseau', category = 'linkedin' WHERE id = ?").run(general[1].id);
  ctx.db.prepare("INSERT INTO checklists (application_id, title, category, position, created_at) VALUES (NULL,'Tâches personnalisées','perso',9,?)").run(new Date().toISOString());
  assert.equal(O.migrateOrganisationV2(ctx.db), true);
  const after = O.listChecklists(ctx.db, { applicationId: null });
  assert.deepEqual(after[0].tasks.map((t) => t.title), ['Ma propre tâche'], 'tâche personnelle conservée');
  assert.equal(after[1].title, 'Réseautage');
  assert.equal(after.some((l) => l.title === 'Tâches personnalisées'), false, 'liste perso vide retirée');
  assert.equal(O.migrateOrganisationV2(ctx.db), false, 'une seule fois');
});

test('listes : monter / descendre, ordre conservé', async () => {
  const ctx = await seededCtx({});
  O.ensureOrganisationSeed(ctx.db);
  const order = () => O.listChecklists(ctx.db, { applicationId: null }).map((l) => l.id);
  const before = order();
  O.moveChecklist(ctx.db, before[0], 'up');
  assert.deepEqual(order(), before, 'la première ne peut pas monter');
  O.moveChecklist(ctx.db, before[0], 'down');
  assert.equal(order()[1], before[0]);
});

test('idées IA : rien n’est créé sans IA ; suggestions sans doublons, à cocher ensuite', async () => {
  const ctx = await seededCtx({});
  ctx.llm = { available: false };
  await assert.rejects(generateIdeas(ctx, { listTitle: 'CV et profil' }), (e) => e instanceof O.OrganisationError && /Aucune IA/.test(e.message));
  ctx.llm = { available: true, json: async () => ({ ideas: ['Relire mon CV', 'Mettre à jour mon portfolio', 'relire mon cv'] }) };
  const ideas = await generateIdeas(ctx, { listTitle: 'CV et profil', existing: ['Relire mon CV'] });
  assert.deepEqual(ideas, ['Mettre à jour mon portfolio'], 'déjà présente (même sans casse) : écartée');
  O.ensureOrganisationSeed(ctx.db);
  const general = O.listChecklists(ctx.db, { applicationId: null });
  assert.equal(general[0].tasks.length, 0, 'aucune tâche enregistrée avant validation');
});

test('relance : décision annonce par annonce ; règle appliquée au contact connu', async () => {
  const ctx = await seededCtx({});
  const j = offer(ctx, 'r1');
  A.recordExternalApplication(ctx, j, { at: '2026-10-01T10:00:00.000Z' });
  const row = () => withContact(ctx.db, { ...A.getApplicationByJob(ctx.db, j) });
  assert.equal(relanceDue(row()), null, 'sans contact : rien à proposer');
  A.setRelanceDecision(ctx.db, j, 'relancer');
  assert.equal(relanceDue(row()), null, 'toujours personne à joindre');
  A.setRelanceDecision(ctx.db, j, 'pas_de_relance');
  knownContact(ctx, j);
  assert.equal(relanceDue(row()), null, 'pas de relance choisie : jamais proposée, même avec contact');
  A.setRelanceDecision(ctx.db, j, '');
  assert.ok(relanceDue(row()), 'décision retirée : contact connu → proposée');
  assert.throws(() => A.setRelanceDecision(ctx.db, j, 'n’importe quoi'), A.WorkflowError);
});

test('relance : une candidature en entretien ou refusée ne se décide pas', async () => {
  const ctx = await seededCtx({});
  const j = offer(ctx, 'r2');
  A.recordExternalApplication(ctx, j, { at: '2026-10-01T10:00:00.000Z' });
  A.recordTracking(ctx, j, { kind: 'entretien', at: '2099-01-10T10:00' });
  assert.throws(() => A.setRelanceDecision(ctx.db, j, 'relancer'), /envoyée, sans réponse/);
});

test('service public : adresse de candidature lue sur la fiche (mailto), jamais une adresse automatique', () => {
  const page = (mail) => `<html><script type="application/ld+json">{"@type":"JobPosting","description":"Chargé de communication","datePosted":"01/10/2026"}</script><p>Candidature : <a href="mailto:${mail}">${mail}</a></p></html>`;
  assert.equal(parseDetailPage(page('rh@mairie-test.fr')).contactEmail, 'rh@mairie-test.fr');
  assert.equal(parseDetailPage(page('no-reply@mairie-test.fr')).contactEmail, null);
  assert.equal(parseDetailPage('<html><script type="application/ld+json">{"@type":"JobPosting","description":"x"}</script></html>').contactEmail, null, 'aucune adresse inventée');
});

test('pages : vue Relances, décision POST avec CSRF, liste « Mon organisation » avec ajout et idées', async () => {
  const ctx = await seededCtx({});
  const j = offer(ctx, 'p1', { company: 'Mairie Test' });
  A.recordExternalApplication(ctx, j, { at: new Date(Date.now() - 10 * 86400_000).toISOString() });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}, csrf = true) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  try {
    const page = await get('/candidatures?vue=relances');
    assert.match(page, /Avez-vous des nouvelles/);
    assert.match(page, /Aucun contact connu \(1\)/);
    assert.doesNotMatch(page, /Relances possibles/, 'aucune adresse ni téléphone : rien à relancer');
    assert.match(page, /Mairie Test/);
    assert.equal((await post(`/candidature/${j}/relance-decision`, { value: 'relancer' }, false)).status, 403);
    assert.equal((await post(`/candidature/${j}/relance-decision`, { value: 'relancer' })).status, 302);
    assert.equal(A.getApplicationByJob(ctx.db, j).relance_decision, 'relancer');
    assert.match(await get('/candidatures?vue=relances'), /Mairie Test/);
    assert.equal((await post(`/candidature/${j}/relance-decision`, { value: 'bidon' })).status, 302, 'refusé proprement');
    assert.equal(A.getApplicationByJob(ctx.db, j).relance_decision, 'relancer');
    const fiche = await get(`/candidature/${j}`);
    assert.match(fiche, /Aucun contact connu[\s\S]*Chercher un contact/);
    const org = await get('/organisation?onglet=listes');
    assert.match(org, /Nouvelle liste/);
    assert.match(org, /Idées de l’IA/);
    assert.match(org, /Réseautage/);
  } finally { srv.server.close(); }
});
