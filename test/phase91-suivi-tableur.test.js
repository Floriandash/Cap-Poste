import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { recordExternalApplication } from '../src/applications.js';
import { trackerState, relanceDue, icsEvent, icsDocument, csvDocument } from '../src/tracking.js';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-12T10:00:00Z') }); // dates fixes : la règle des trois semaines dépend du jour

test('états : en attente, à relancer, entretien, refus (sans rappel)', () => {
  const now = new Date('2026-10-12T10:00:00Z');
  const base = { status: 'APPLIED', applied_at: '2026-10-05T10:00:00.000Z', response_at: null, has_contact: 1 };
  assert.equal(relanceDue(base), '2026-10-12');
  assert.equal(relanceDue({ ...base, has_contact: 0 }), null, 'sans contact connu : aucune relance proposée');
  assert.equal(relanceDue({ ...base, has_contact: 0, relance_decision: 'relancer' }), null, 'personne à joindre : jamais de relance');
  assert.equal(relanceDue({ ...base, relance_decision: 'pas_de_relance' }), null, 'pas de relance choisie');
  assert.equal(trackerState(base, new Date('2026-10-08T10:00:00Z')).key, 'attente');
  assert.equal(trackerState(base, now).label, 'À relancer');
  assert.equal(trackerState({ ...base, relance_at: '2026-10-12' }, now).key, 'relance');
  assert.equal(relanceDue({ ...base, relance_at: '2026-10-12' }), '2026-10-19', 'après une relance, rappel 7 jours plus tard');
  assert.equal(trackerState({ ...base, status: 'REJECTED', response_at: '2026-10-09T00:00:00Z' }, now).key, 'refus');
  assert.equal(relanceDue({ ...base, status: 'REJECTED' }), null, 'refus : plus aucun rappel');
  assert.equal(trackerState({ ...base, interview_at: '2026-10-20T14:30', interview_place: 'Visio' }, now).key, 'entretien');
  assert.equal(relanceDue({ ...base, response_at: '2026-10-09T00:00:00Z' }), null, 'réponse reçue : plus de relance');
});

test('agenda : entretien avec heure, alarmes ; relance sur la journée ; texte échappé ; lignes courtes', () => {
  const ev = icsEvent({ uid: 'app-1-entretien', kind: 'entretien', start: '2026-11-03T14:30', place: 'Visio, Teams', title: 'Entretien : Chargé; communication', description: 'Ligne 1\nLigne 2', url: 'https://acme.example/job/9' }, '20261029T100000Z');
  assert.match(ev, /DTSTART:20261103T143000/);
  assert.match(ev, /DTEND:20261103T153000/);
  assert.match(ev, /LOCATION:Visio\\, Teams/);
  assert.match(ev, /SUMMARY:Entretien : Chargé\\; communication/);
  assert.match(ev, /DESCRIPTION:Ligne 1\\nLigne 2\\nAnnonce : https:\/\/acme\.example\/job\/9/);
  assert.equal((ev.match(/BEGIN:VALARM/g) || []).length, 2);
  const rel = icsEvent({ uid: 'app-1-relance', kind: 'relance', start: '2026-10-19', title: 'Relancer' }, '20261029T100000Z');
  assert.match(rel, /DTSTART;VALUE=DATE:20261019/);
  assert.match(rel, /DTEND;VALUE=DATE:20261020/);
  const doc = icsDocument([ev]);
  assert.match(doc, /^BEGIN:VCALENDAR\r\nVERSION:2\.0/);
  assert.ok(doc.split('\r\n').every((l) => Buffer.byteLength(l, 'utf8') <= 75), 'lignes pliées à 75 octets');
});

test('CSV pour Excel : séparateur point-virgule, BOM, guillemets doublés', () => {
  const csv = csvDocument(['Entreprise', 'Notes'], [['Acme; SA', 'il dit "oui"']]);
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.match(csv, /Entreprise;Notes\r\n"Acme; SA";"il dit ""oui"""/);
});

test('tableau de suivi : entretien planifié, agenda, refus qui arrête les rappels, export', async () => {
  const ctx = await seededCtx({});
  const r = saveOffer(ctx.db, offerBase({ company: 'Acme', title: 'Chargé de communication', sourceId: 'x1', url: 'https://acme.example/job/9' }));
  recordExternalApplication(ctx, r.id, { at: '2026-10-05T10:00:00.000Z', note: 'envoyée hors de l’outil (Site)' });
  knownContact(ctx, r.id);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const post = (p, form) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => fetch(`${srv.url}${p}`);
  try {
    const page = await (await get('/suivi')).text();
    assert.match(page, /Chargé de communication/);
    assert.match(page, /Enregistrer une étape|name="kind"/);
    // entretien planifié : statut Entretien, agenda disponible
    assert.equal((await post(`/suivi/${r.id}/etape`, { kind: 'entretien', at: '2026-11-03T14:30', place: 'Visio' })).status, 302);
    assert.equal(ctx.db.prepare('SELECT status FROM applications').get().status, 'INTERVIEW');
    const ics = await get(`/suivi/${r.id}/agenda.ics?type=entretien`);
    assert.match(ics.headers.get('content-type'), /text\/calendar/);
    assert.match(await ics.text(), /DTSTART:20261103T143000/);
    assert.match(await (await get('/suivi')).text(), /3 novembre à 14 h 30/);
    // refus : état Refus, plus de rappel, plus d'action possible
    await post(`/suivi/${r.id}/etape`, { kind: 'refus', note: 'poste pourvu' });
    assert.equal(ctx.db.prepare('SELECT status FROM applications').get().status, 'REJECTED');
    const after = await (await get('/suivi')).text();
    assert.match(after, /data-col="terminees"[\s\S]*refus le /);
    const rel = await post(`/suivi/${r.id}/etape`, { kind: 'relance', at: '2026-10-12' });
    assert.match(decodeURIComponent(locationOf(rel)), /close|Candidature close/);
    // export Excel
    const csv = await get('/suivi.csv');
    assert.match(csv.headers.get('content-type'), /text\/csv/);
    const raw = Buffer.from(await csv.arrayBuffer());
    assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'BOM UTF-8 pour Excel');
    const text = raw.toString('utf8');
    assert.match(text, /Entreprise;Poste;Origine/);
    assert.match(text, /Acme/);
    // calendrier : l'entretien d'origine apparaît (le refus n'a plus de rappel)
    assert.match(await (await get('/calendrier?mois=2026-11')).text(), /k-entretien"[^>]*><svg[^>]*>.*?<\/svg> Acme/);
  } finally {
    srv.server.close();
  }
});
