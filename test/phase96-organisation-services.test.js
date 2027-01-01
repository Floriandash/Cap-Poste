import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import * as O from '../src/organisation.js';

async function withApp() {
  const ctx = await seededCtx({});
  const jobId = saveOffer(ctx.db, offerBase({ sourceId: 'o1' })).id;
  return { ctx, db: ctx.db, appId: A.getApplicationByJob(ctx.db, jobId).id, jobId };
}

test('modèles intégrés du carnet et listes générales : semés une seule fois', async () => {
  const { db } = await withApp();
  const tpl = O.listTemplates(db);
  assert.deepEqual(tpl.map((t) => t.name), ['Nouvelle candidature', 'Préparation d’entretien', 'Relance']);
  assert.equal(tpl[0].items.length, 10);
  assert.equal(tpl[1].items.length, 9);
  assert.equal(tpl[2].items.length, 6);
  assert.equal(tpl[0].items.at(-1).offsetDays, 7, 'relance à J+7');
  const general = O.listChecklists(db, { applicationId: null });
  assert.deepEqual(general.map((l) => l.category), ['cv', 'reseau', 'candidatures', 'relances', 'entretiens']);
  assert.deepEqual(general.map((l) => l.tasks.length), [0, 0, 0, 0, 0], 'listes de départ vides');
  O.deleteTemplate(db, tpl[2].id);
  assert.equal(O.listTemplates(db).length, 2, 'un modèle supprimé ne revient pas');
});

test('appliquer un modèle à une candidature : liste, tâches, échéances relatives, avancement', async () => {
  const { db, appId } = await withApp();
  const tpl = O.listTemplates(db)[0];
  const id = O.applyTemplate(db, tpl.id, { applicationId: appId, baseDate: '2026-10-05' });
  const [list] = O.listChecklists(db, { applicationId: appId });
  assert.equal(list.id, id);
  assert.equal(list.title, 'Nouvelle candidature');
  assert.equal(list.tasks.length, 10);
  assert.ok(list.tasks.every((t) => t.application_id === appId), 'les tâches suivent la candidature');
  assert.equal(list.tasks.at(-1).due_on, '2026-10-12');
  assert.equal(list.progress.pct, 0);
  O.setTaskDone(db, list.tasks[0].id);
  O.setTaskDone(db, list.tasks[1].id);
  assert.deepEqual(O.listChecklists(db, { applicationId: appId })[0].progress, { total: 10, done: 2, pct: 20 });
  assert.throws(() => O.applyTemplate(db, tpl.id, { applicationId: appId, baseDate: 'hier' }), /invalide/);
  assert.throws(() => O.applyTemplate(db, 999, { applicationId: appId }), /introuvable/);
});

test('plusieurs listes par candidature, duplication (tâches décochées), suppression, renommage', async () => {
  const { db, appId } = await withApp();
  const tpl = O.listTemplates(db);
  const a = O.applyTemplate(db, tpl[1].id, { applicationId: appId });
  O.applyTemplate(db, tpl[2].id, { applicationId: appId });
  const first = O.listChecklists(db, { applicationId: appId })[0];
  O.setTaskDone(db, first.tasks[0].id);
  const copy = O.duplicateChecklist(db, a);
  const lists = O.listChecklists(db, { applicationId: appId });
  assert.equal(lists.length, 3);
  const dup = lists.find((l) => l.id === copy);
  assert.equal(dup.title, 'Préparation d’entretien (copie)');
  assert.equal(dup.progress.done, 0);
  assert.equal(dup.tasks.length, first.tasks.length);
  O.renameChecklist(db, copy, 'Entretien final');
  assert.equal(O.getChecklist(db, copy).title, 'Entretien final');
  O.deleteChecklist(db, copy);
  assert.equal(O.listChecklists(db, { applicationId: appId }).length, 2);
  assert.equal(db.prepare('SELECT COUNT(*) c FROM tasks WHERE checklist_id = ?').get(copy).c, 0);
  assert.throws(() => O.createChecklist(db, { applicationId: appId, title: ' ' }), /nom/);
});

test('modèles personnalisés : édition en texte, copie, liste → modèle', async () => {
  const { db, appId } = await withApp();
  const items = O.parseTemplateText('Relire l’offre\n! Appeler le recruteur | J+2\nEnvoyer le merci | J+1');
  assert.deepEqual(items, [{ title: 'Relire l’offre' }, { title: 'Appeler le recruteur', offsetDays: 2, priority: 'high' }, { title: 'Envoyer le merci', offsetDays: 1 }]);
  const id = O.saveTemplate(db, { name: 'Mon modèle', items });
  assert.equal(O.templateText(O.getTemplate(db, id).items), '' + '' + 'Relire l’offre\n! Appeler le recruteur | J+2\nEnvoyer le merci | J+1');
  O.saveTemplate(db, { id, name: 'Mon modèle v2', items: items.slice(0, 2) });
  assert.equal(O.getTemplate(db, id).items.length, 2);
  assert.match(O.getTemplate(db, O.duplicateTemplate(db, id)).name, /copie/);
  assert.throws(() => O.saveTemplate(db, { name: 'Vide', items: [] }), /au moins une tâche/);
  const listId = O.applyTemplate(db, id, { applicationId: appId, baseDate: '2026-10-01' });
  const asTpl = O.checklistToTemplate(db, listId, 'Issu d’une liste');
  assert.equal(O.getTemplate(db, asTpl).items.length, 2);
  const task = O.getChecklist(db, listId) && db.prepare('SELECT * FROM tasks WHERE checklist_id = ?').get(listId);
  O.updateTask(db, task.id, { title: 'Relire l’offre deux fois', dueOn: '2026-10-09', priority: 'high' });
  assert.equal(O.getTask(db, task.id).due_on, '2026-10-09');
});

test('contacts : ajout validé, plusieurs par candidature, suppression', async () => {
  const { db, appId } = await withApp();
  O.addContact(db, appId, { name: 'Mme Dupont', role: 'RH', email: 'Dupont@Acme.example', phone: '01 23 45 67 89' });
  O.addContact(db, appId, { name: 'M. Martin', role: 'Manager' });
  const list = O.listContacts(db, appId);
  assert.equal(list.length, 2);
  assert.equal(list[0].email, 'dupont@acme.example');
  assert.throws(() => O.addContact(db, appId, {}), /au moins/);
  assert.throws(() => O.addContact(db, appId, { email: 'pas-un-mail' }), /invalide/);
  assert.throws(() => O.deleteContact(db, appId + 1, list[0].id), /introuvable/, 'un contact ne se supprime que dans sa candidature');
  O.deleteContact(db, appId, list[0].id);
  assert.equal(O.listContacts(db, appId).length, 1);
});

test('notes : par candidature ou libres, types, recherche, modification', async () => {
  const { db, appId } = await withApp();
  const n1 = O.addNote(db, { title: 'Appel RH', body: 'Rappeler jeudi', applicationId: appId });
  O.addNote(db, { title: 'Agence X', body: 'Piste communication santé', kind: 'piste', company: 'Agence X' });
  O.addNote(db, { body: 'Idée : écrire à la mairie', kind: 'idee' });
  assert.equal(O.listNotes(db, { applicationId: appId }).length, 1);
  assert.equal(O.listNotes(db, { applicationId: null }).length, 2);
  assert.equal(O.listNotes(db, { kind: 'piste' })[0].company, 'Agence X');
  assert.equal(O.listNotes(db, { q: 'MAIRIE' }).length, 1);
  O.updateNote(db, n1, { body: 'Rappeler vendredi' });
  assert.equal(O.getNote(db, n1).body, 'Rappeler vendredi');
  assert.throws(() => O.addNote(db, { body: ' ' }), /Écrivez/);
  assert.throws(() => O.addNote(db, { body: 'x', kind: 'zzz' }), /inconnu/);
  O.deleteNote(db, n1);
  assert.throws(() => O.deleteNote(db, n1), /introuvable/);
});

test('préparation d’entretien saisie : enregistrée, complétée sans écraser, dossier avec priorité et site', async () => {
  const { db, appId } = await withApp();
  assert.equal(O.getInterviewNotes(db, appId).pitch, '');
  O.saveInterviewNotes(db, appId, { pitch: 'Mon pitch', questions: 'Quelle équipe ?' });
  O.saveInterviewNotes(db, appId, { pitch: 'AUTRE', company_knowledge: 'Fondée en 1990' }, { onlyEmpty: true });
  const n = O.getInterviewNotes(db, appId);
  assert.equal(n.pitch, 'Mon pitch', 'la saisie n’est jamais écrasée par un préremplissage');
  assert.equal(n.company_knowledge, 'Fondée en 1990');
  assert.equal(n.questions, 'Quelle équipe ?');
  O.saveInterviewNotes(db, appId, { debrief: 'Bonne impression' });
  assert.equal(O.getInterviewNotes(db, appId).pitch, 'Mon pitch', 'les autres champs sont conservés');
  O.setApplicationInfo(db, appId, { priority: 'high', companySite: 'acme.example', companyAddress: '1 rue de Paris' });
  const a = db.prepare('SELECT priority, company_site, company_address FROM applications WHERE id = ?').get(appId);
  assert.deepEqual({ ...a }, { priority: 'high', company_site: 'https://acme.example', company_address: '1 rue de Paris' });
  assert.throws(() => O.setApplicationInfo(db, appId, { priority: 'urgente' }), /Priorité/);
  assert.throws(() => O.setApplicationInfo(db, appId, { companySite: 'javascript:alert(1)' }), /invalide/);
  assert.throws(() => O.setApplicationInfo(db, 9999, { priority: 'low' }), /introuvable/);
});
