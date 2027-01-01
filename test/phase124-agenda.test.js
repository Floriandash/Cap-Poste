// Calendrier : export global .ics, identifiants stables, aucun doublon, rappels de préparation et de relance, format conforme.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { seededCtx } from './helpers.js';
import { sent } from './fixtures-suivi.js';
import * as A from '../src/applications.js';
import { addTask, setTaskDone } from '../src/organisation.js';
import { agendaEvents, agendaFile } from '../src/agenda.js';
import { calendarEvents } from '../src/suivi-data.js';
import { icsEvent, calendarLinks, prepDay } from '../src/tracking.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-10T10:00:00Z') }); // dates fixes : la règle des trois semaines dépend du jour

const NOW = new Date('2026-10-10T09:00:00Z');
const uids = (ics) => [...ics.matchAll(/^UID:(.+)\r$/gm)].map((m) => m[1]);
const set = (ctx, id, o) => ctx.db.prepare(`UPDATE applications SET ${Object.keys(o).map((k) => `${k} = @${k}`).join(', ')} WHERE job_id = @id`).run({ ...o, id });
async function world() {
  const ctx = await seededCtx();
  const a = sent(ctx, { at: '2026-10-06T10:00:00Z' });
  const b = sent(ctx, { company: 'Béta ; Fils, SA', at: '2026-10-01T10:00:00Z' });
  set(ctx, b, { status: 'INTERVIEW', interview_at: '2026-10-20T23:30', interview_place: 'Visio; lien, code' });
  addTask(ctx.db, { title: 'Imprimer le CV', dueOn: '2026-10-19' });
  return { ctx, a, b, events: (o = {}) => agendaEvents(ctx.db, { now: NOW, ...o }) };
}

test('export global : entretien, préparation, relance et tâche, chacun une fois avec un identifiant stable', async () => {
  const { ctx, a, b, events } = await world();
  const first = agendaFile(events(), '20261010T090000Z');
  const ids = uids(first);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.includes(`app-${b}-entretien@candidature`));
  assert.ok(ids.includes(`app-${b}-preparation@candidature`));
  assert.ok(ids.includes(`app-${a}-relance@candidature`));
  assert.ok(ids.some((i) => /^tache-\d+@candidature$/.test(i)));
  // dates modifiées : les mêmes identifiants, donc une mise à jour et non un doublon
  set(ctx, b, { interview_at: '2026-10-22T10:00' });
  set(ctx, a, { relance_at: '2026-10-09' });
  const second = agendaFile(events(), '20261011T090000Z');
  assert.deepEqual(uids(second).sort(), ids.sort());
  assert.match(second, /DTSTART:20261022T100000/);
  assert.match(second, /DTSTART;VALUE=DATE:20261021/, 'la préparation suit l’entretien');
});

test('tâche terminée, réponse reçue : plus exportées ; candidature refusée : entretien à venir annulé', async () => {
  const { ctx, a, b, events } = await world();
  const task = ctx.db.prepare("SELECT id FROM tasks WHERE title = 'Imprimer le CV'").get().id;
  setTaskDone(ctx.db, task, true);
  set(ctx, a, { response_at: '2026-10-09T10:00:00Z' });
  set(ctx, b, { status: 'REJECTED' });
  const ev = events();
  assert.ok(!ev.some((e) => e.uid === `tache-${task}` || e.uid === `app-${a}-relance`));
  const doc = agendaFile(ev);
  assert.match(doc, /STATUS:CANCELLED/);
  assert.match(doc, /SUMMARY:Annulé : Entretien/);
  assert.ok(!/BEGIN:VALARM/.test(doc), 'aucun rappel pour un événement annulé');
});

test('tâches automatiques : pas de doublon avec la relance ou la préparation de la même candidature', async () => {
  const { ctx, a, b, events } = await world();
  const app = (id) => A.getApplicationByJob(ctx.db, id).id;
  addTask(ctx.db, { title: 'Relancer Groupe Acme', description: 'auto:relance (sans réponse)', dueOn: '2026-10-13', applicationId: app(a) });
  addTask(ctx.db, { title: 'Préparer l’entretien Béta', description: 'auto:entretien (entretien détecté)', dueOn: '2026-10-10', applicationId: app(b) });
  addTask(ctx.db, { title: 'Relancer aussi par téléphone', dueOn: '2026-10-14', applicationId: app(a) });
  assert.deepEqual(events({ types: ['tache'] }).map((e) => e.title.split(' · ')[0]), ['Relancer aussi par téléphone', 'Imprimer le CV'], 'vos propres tâches restent');
  assert.equal(events().filter((e) => e.jobId === a && e.type === 'relance').length, 1);
});

test('format : textes échappés, entretien après 23 h, rappels, lignes courtes, lien douteux ignoré', async () => {
  const { events } = await world();
  const doc = agendaFile(events());
  const flat = doc.replace(/\r\n /g, '');
  assert.ok(flat.includes('LOCATION:Visio\\; lien\\, code'));
  assert.ok(flat.includes('DTSTART:20261020T233000\r\nDTEND:20261021T003000'));
  assert.ok(doc.split('\r\n').every((l) => Buffer.byteLength(l) <= 75));
  assert.ok(flat.includes('TRIGGER:PT9H'));
  assert.ok(!/TRIGGER;VALUE=DATE-TIME:\d{8}T\d{6}\r/.test(flat), 'un rappel daté doit être en temps universel : non utilisé');
  assert.equal((flat.match(/BEGIN:VEVENT/g)).length, (flat.match(/END:VEVENT/g)).length);
  assert.ok(!icsEvent({ uid: 'x', kind: 'relance', start: '2026-10-19', title: 't', url: 'javascript:alert(1)' }).includes('URL:'));
  assert.ok(!icsEvent({ uid: 'x', kind: 'tache', start: '2026-10-19', title: 'a\nBEGIN:VEVENT' }).includes('\nBEGIN:VEVENT\r\nBEGIN'), 'aucune ligne injectée');
  assert.equal(prepDay('2026-11-01T09:00'), '2026-10-31');
});

test('heure de fin correcte quel que soit le fuseau de la machine', () => {
  const code = "import('./src/tracking.js').then((t)=>{const e=t.icsEvent({uid:'x',kind:'entretien',start:'2026-10-25T14:30',title:'t'});const g=t.calendarLinks({title:'t',start:'2026-10-25T14:30'});process.stdout.write(/DTEND:(\\S+)/.exec(e)[1]+' '+/dates=([^&]+)/.exec(g.google)[1])})";
  for (const TZ of ['UTC', 'Europe/Paris', 'America/Martinique', 'Indian/Reunion']) {
    assert.equal(execFileSync(process.execPath, ['-e', code], { env: { ...process.env, TZ } }).toString(), '20261025T153000 20261025T143000/20261025T153000', TZ);
  }
  assert.match(calendarLinks({ title: 't', start: '2026-10-19' }).google, /20261019\/20261020/);
});

test('calendrier affiché : préparation la veille, seulement pour un entretien à venir et une candidature ouverte', async () => {
  const { ctx, b } = await world();
  const prep = (now) => calendarEvents(ctx.db, { from: '2026-10-01', to: '2026-11-01', types: ['preparation'], now });
  assert.deepEqual(prep(NOW).map((e) => [e.date, e.jobId]), [['2026-10-19', b]]);
  assert.equal(prep(new Date('2026-10-25T00:00:00Z')).length, 0);
  A.setStatus(ctx, b, 'REJECTED');
  assert.equal(prep(NOW).length, 0);
});

test('téléchargement : global, par type et par candidature ; aucune connexion extérieure', async () => {
  const ctx = await seededCtx();
  const id = sent(ctx, { at: new Date(Date.now() - 3 * 86400_000).toISOString() });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const base = `http://127.0.0.1:${srv.port ?? srv.server.address().port}`;
  try {
    set(ctx, id, { interview_at: `${new Date(Date.now() + 5 * 86400_000).toISOString().slice(0, 10)}T10:00`, status: 'INTERVIEW' });
    const all = await fetch(`${base}/agenda.ics`);
    assert.match(all.headers.get('content-type'), /text\/calendar/);
    assert.match(all.headers.get('content-disposition'), /candidatures-\d{4}-\d{2}-\d{2}\.ics/);
    const doc = await all.text();
    assert.match(doc, /-preparation@candidature/);
    assert.ok(!/-preparation@/.test(await (await fetch(`${base}/agenda.ics?types=entretien`)).text()));
    const one = await (await fetch(`${base}/suivi/${id}/agenda.ics?type=entretien`)).text();
    assert.deepEqual(uids(one), [`app-${id}-entretien@candidature`]);
    assert.ok(uids(doc).includes(uids(one)[0]), 'même identifiant dans les deux exports');
    assert.equal((await fetch(`${base}/suivi/${id}/agenda.ics?type=relance`)).status, 400);
    assert.equal((await fetch(`${base}/suivi/9999/agenda.ics`)).status, 404);
    assert.match(await (await fetch(`${base}/candidatures?vue=calendrier`)).text(), /Copier dans mon agenda/);
  } finally { srv.server.close(); }
});
