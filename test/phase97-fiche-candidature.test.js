import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import * as O from '../src/organisation.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

async function boot() {
  const ctx = await seededCtx({});
  const jobId = saveOffer(ctx.db, offerBase({ sourceId: 'f1', title: 'Chargé de communication', company: 'Acme', url: 'https://acme.example/job/1' })).id;
  A.recordExternalApplication(ctx, jobId, { at: '2026-10-05T10:00:00.000Z' });
  const app = A.getApplicationByJob(ctx.db, jobId);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = (p) => fetch(`${srv.url}${p}`);
  const post = (p, form = {}, csrf = true) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  const loc = (r) => decodeURIComponent(r.headers.get('location') ?? '');
  return { ctx, db: ctx.db, jobId, app, srv, get, post, loc, text: async (p) => (await get(p)).text(), close: () => srv.server.close() };
}

test('page unique : trois onglets, anciennes adresses redirigées, liens depuis le suivi, 404 propre', async () => {
  const w = await boot();
  try {
    const page = await w.text(`/candidature/${w.jobId}`);
    assert.match(page, /Acme/);
    for (const o of ['annonce', 'candidature', 'suivi']) assert.match(page, new RegExp(`href="/offer/${w.jobId}\\?onglet=${o}"`));
    for (const [old, now] of [['apercu', '?onglet=suivi'], ['echanges', '?onglet=suivi#echanges'], ['historique', '?onglet=suivi#historique'], ['documents', '?onglet=candidature#versions'], ['entreprise', '?onglet=contacts'], ['listes', '?onglet=notes'], ['entretien', '?onglet=entretien']]) assert.equal((await fetch(`${w.srv.url}/candidature/${w.jobId}?onglet=${old}`, { redirect: 'manual' })).headers.get('location'), `/offer/${w.jobId}${now}`, old);
    assert.equal((await fetch(`${w.srv.url}/candidature/${w.jobId}?onglet=notes&msg=Note+ajout%C3%A9e.`, { redirect: 'manual' })).headers.get('location'), `/offer/${w.jobId}?onglet=notes&msg=Note+ajout%C3%A9e.`, 'le message suit');
    assert.match(page, /Noter une étape/);
    assert.match(page, /<script src="\/static\/app\.js">/);
    assert.equal((await w.get('/candidature/9999')).status, 404);
    // la liste et le calendrier mènent à la fiche
    assert.match(await w.text('/candidatures?vue=liste'), new RegExp(`href="/candidature/${w.jobId}"`));
    assert.match((await w.text('/candidatures?vue=kanban')), new RegExp(`href="/candidature/${w.jobId}"`));
    // l'entrée « Candidatures » du menu reste en évidence sur la fiche
    assert.match((await w.text(`/candidature/${w.jobId}`)).match(/<nav class="tiles"[\s\S]*?<\/nav>/)[0], /<a href="\/candidatures" class="on" aria-current="page"/);
  } finally { w.close(); }
});

test('entreprise et contacts : informations du dossier, contacts ajoutés et supprimés, annonce téléchargeable', async () => {
  const w = await boot();
  try {
    let r = await w.post(`/candidature/${w.jobId}/infos`, { priority: 'high', company_site: 'acme.example', company_address: '1 rue de Paris', back: `/candidature/${w.jobId}?onglet=entreprise` });
    assert.match(w.loc(r), /onglet=entreprise&msg=Informations enregistrées/);
    const tab = await w.text(`/candidature/${w.jobId}?onglet=entreprise`);
    assert.match(tab, /https:\/\/acme\.example/);
    assert.match(tab, /1 rue de Paris/);
    assert.match(tab, /Priorité haute/);
    r = await w.post(`/candidature/${w.jobId}/contacts`, { name: 'Mme Dupont', role: 'RH', email: 'dupont@acme.example', phone: '0102030405', back: `/candidature/${w.jobId}?onglet=entreprise` });
    assert.match(w.loc(r), /Contact ajouté/);
    assert.match(await w.text(`/candidature/${w.jobId}?onglet=entreprise`), /mailto:dupont@acme\.example/);
    r = await w.post(`/candidature/${w.jobId}/contacts`, { email: 'pas-un-mail' });
    assert.match(w.loc(r), /err=Adresse e-mail invalide/);
    r = await w.post(`/candidature/${w.jobId}/infos`, { company_site: 'javascript:alert(1)' });
    assert.match(w.loc(r), /err=Adresse du site invalide/);
    const cid = w.db.prepare('SELECT id FROM contacts').get().id;
    await w.post(`/candidature/${w.jobId}/contacts/${cid}/supprimer`);
    assert.equal(w.db.prepare('SELECT COUNT(*) c FROM contacts').get().c, 0);
    const txt = await w.get(`/candidature/${w.jobId}/annonce.txt`);
    assert.match(txt.headers.get('content-disposition'), /attachment/);
    assert.match(await txt.text(), /Chargé de communication/);
    assert.equal((await w.post(`/candidature/${w.jobId}/contacts`, { name: 'x' }, false)).status, 403);
  } finally { w.close(); }
});

test('listes de tâches : modèle appliqué, case cochée et conservée, tâche ajoutée, duplication, suppression', async () => {
  const w = await boot();
  try {
    const back = `/candidature/${w.jobId}?onglet=listes`;
    const tpl = O.listTemplates(w.db)[0];
    await w.post('/listes/ajouter', { application: String(w.app.id), modele: String(tpl.id), back });
    let page = await w.text(back);
    assert.match(page, /Nouvelle candidature/);
    assert.match(page, /0\/10 · 0 %/);
    const [list] = O.listChecklists(w.db, { applicationId: w.app.id });
    await w.post(`/taches/${list.tasks[0].id}/cocher`, { done: '1', back });
    await w.post('/candidatures/taches', { liste: String(list.id), title: 'Appeler le RH', due_on: '2026-10-09', back });
    page = await w.text(back);
    assert.match(page, /1\/11 · 9 %/);
    assert.match(page, /Appeler le RH/);
    assert.match(page, /task done/);
    // état persistant : relecture depuis la base
    assert.ok(O.getTask(w.db, list.tasks[0].id).done_at);
    await w.post(`/taches/${list.tasks[1].id}/modifier`, { title: 'Vérifier mon profil', description: 'avec le CV', due_on: '2026-10-08', priority: 'high', back });
    assert.equal(O.getTask(w.db, list.tasks[1].id).priority, 'high');
    await w.post(`/listes/${list.id}/dupliquer`, { back });
    assert.equal(O.listChecklists(w.db, { applicationId: w.app.id }).length, 2);
    await w.post(`/listes/${list.id}/modele`, { name: 'Mon modèle perso', back });
    assert.ok(O.listTemplates(w.db).some((t) => t.name === 'Mon modèle perso'));
    await w.post(`/listes/${list.id}/supprimer`, { back });
    assert.equal(O.listChecklists(w.db, { applicationId: w.app.id }).length, 1);
    // liste vide
    await w.post('/listes/ajouter', { application: String(w.app.id), title: 'Ma liste', back });
    assert.match(await w.text(back), /Ma liste/);
    assert.match(w.loc(await w.post('/listes/ajouter', { application: String(w.app.id), title: ' ', back })), /err=Donnez un nom/);
  } finally { w.close(); }
});

test('entretien : planification, préparation saisie, préremplissage sans écraser, notes', async () => {
  const w = await boot();
  try {
    const back = `/candidature/${w.jobId}?onglet=entretien`;
    await w.post(`/suivi/${w.jobId}/etape`, { kind: 'entretien', at: '2026-11-03T14:30', place: 'Visio', back });
    assert.equal(A.getApplicationByJob(w.db, w.jobId).status, 'INTERVIEW');
    const page = await w.text(back);
    assert.match(page, /3 novembre( 2026)? à 14 h 30/);
    assert.match(page, /agenda\.ics/);
    assert.match(page, /Préparation complète/);
    await w.post(`/candidature/${w.jobId}/entretien`, { pitch: 'Mon pitch à moi', questions: '', back });
    assert.equal(O.getInterviewNotes(w.db, w.app.id).pitch, 'Mon pitch à moi');
    await w.post(`/candidature/${w.jobId}/entretien/preremplir`, { back });
    const notes = O.getInterviewNotes(w.db, w.app.id);
    assert.equal(notes.pitch, 'Mon pitch à moi', 'préremplissage : la saisie est conservée');
    assert.ok(notes.achievements.length > 10 || notes.questions.length > 10, 'les champs vides sont complétés');
    assert.doesNotMatch(Object.values(notes).join(' '), /[—–]/, 'ton humain : pas de tiret cadratin');
    // notes
    await w.post(`/candidature/${w.jobId}/notes`, { title: 'Appel RH', body: 'Rappeler jeudi', back: `/candidature/${w.jobId}?onglet=notes` });
    assert.match(await w.text(`/candidature/${w.jobId}?onglet=notes`), /Rappeler jeudi/);
    const nid = w.db.prepare('SELECT id FROM notes').get().id;
    await w.post(`/notes/${nid}/modifier`, { title: 'Appel RH', body: 'Rappeler vendredi', back: `/candidature/${w.jobId}?onglet=notes` });
    assert.match(await w.text(`/candidature/${w.jobId}?onglet=notes`), /Rappeler vendredi/);
    await w.post(`/notes/${nid}/supprimer`, { back: `/candidature/${w.jobId}?onglet=notes` });
    assert.equal(w.db.prepare('SELECT COUNT(*) c FROM notes').get().c, 0);
  } finally { w.close(); }
});

test('documents et historique : instantanés, chronologie du dossier ; retours limités au site', async () => {
  const w = await boot();
  try {
    assert.match(await w.text(`/candidature/${w.jobId}?onglet=documents`), /Envoyé<\/b> le \d{1,2} \p{L}+/u);
    assert.match(await w.text(`/candidature/${w.jobId}?onglet=historique`), /Statut : Envoyée/);
    const r = await w.post(`/candidature/${w.jobId}/contacts`, { name: 'x', back: 'https://exemple.test/piege' });
    assert.match(w.loc(r), /^\/offer\/\d+\?onglet=contacts&msg=Contact ajouté/, 'jamais de redirection hors du site');
  } finally { w.close(); }
});

test('éditeur des modèles : créer, modifier, dupliquer, supprimer', async () => {
  const w = await boot();
  try {
    const page = await w.text('/organisation/modeles');
    assert.match(page, /Nouvelle candidature/);
    assert.match(page, /value="Programmer une relance à J\+7"[\s\S]*?name="j_\d+" value="7"/);
    await w.post('/organisation/modeles/enregistrer', { name: 'Mon rituel', items: 'Lire\n! Appeler | J+2' });
    const mine = O.listTemplates(w.db).find((t) => t.name === 'Mon rituel');
    assert.deepEqual(mine.items, [{ title: 'Lire' }, { title: 'Appeler', offsetDays: 2, priority: 'high' }]);
    await w.post('/organisation/modeles/enregistrer', { id: String(mine.id), name: 'Mon rituel v2', items: 'Lire' });
    assert.equal(O.getTemplate(w.db, mine.id).name, 'Mon rituel v2');
    await w.post('/organisation/modeles/dupliquer', { id: String(mine.id) });
    assert.ok(O.listTemplates(w.db).some((t) => /v2 \(copie\)/.test(t.name)));
    await w.post('/organisation/modeles/supprimer', { id: String(mine.id) });
    assert.equal(O.getTemplate(w.db, mine.id), null);
    assert.match(w.loc(await w.post('/organisation/modeles/enregistrer', { name: 'Vide', items: '' })), /err=Un modèle contient au moins une tâche/);
  } finally { w.close(); }
});
