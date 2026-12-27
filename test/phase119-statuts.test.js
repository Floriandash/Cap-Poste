// Statuts : référentiel unique, suggestions jamais appliquées seules, rattachement gradué, corrections et annulation d'un refus, migration 5.
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, makeCtx } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import * as S from '../src/suggestions.js';
import { STATUTS, STATUT_LABELS, correctionTargets } from '../src/statuts.js';
import { STATUSES } from '../src/db/schema.js';
import { classifyByRules } from '../src/mail/classify.js';
import { rankMatches } from '../src/mail/match.js';
import { processMessages } from '../src/mail/inbox.js';
import { migrate, rollback, versionOf, LATEST } from '../src/db/migrations.js';
import { eraseAllPersonalData } from '../src/maintenance/erase.js';
import { exportBackup, importBackup } from '../src/maintenance/backup.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const C = (body, subject = 'Votre candidature') => classifyByRules({ subject, body, from: 'rh@acme.fr' });
let n = 0;
/** Candidature envoyée, avec son contact. */
export function sent(ctx, { company = 'Groupe Acme', mail = 'rh@acme.fr', title = 'Chargé de communication interne', at = '2026-10-01T10:00:00.000Z' } = {}) {
  const id = saveOffer(ctx.db, offerBase({ title: `${title} ${++n}`, company, url: `https://t/s${n}`, sourceId: `REF77${n}88` })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(at, id);
  if (mail) ctx.db.prepare('INSERT INTO contacts (application_id, company, email, source, created_at) VALUES ((SELECT id FROM applications WHERE job_id = ?),?,?,?,?)').run(id, company, mail, 'offre', at);
  return id;
}
const msg = (o) => ({ id: `<m${++n}@x>`, subject: 'Votre candidature', from: 'rh@acme.fr', fromName: 'RH', receivedAt: '2026-10-05T08:00:00.000Z', body: '', headers: {}, ...o });
const REFUS = 'Nous ne donnerons pas suite à votre candidature.';
const st = (ctx, id) => A.getApplicationByJob(ctx.db, id);

test('référentiel : tous les statuts de la base ont un libellé unique', () => {
  assert.deepEqual([...STATUTS.map((s) => s.code)].sort(), [...STATUSES].sort());
  assert.equal(new Set(Object.values(STATUT_LABELS)).size, STATUTS.length);
  assert.equal(STATUT_LABELS.OFFER, 'Offre reçue');
  assert.ok(!Object.values(STATUT_LABELS).some((l) => /relancer|sans réponse|à venir/i.test(l)), 'aucun état calculé parmi les statuts');
});

test('classement : les erreurs constatées sont corrigées', () => {
  const report = C('Malheureusement je dois décaler notre entretien de mardi. Quelles sont vos disponibilités ?');
  assert.equal(report.category, 'INTERVIEW');
  assert.ok(report.flags.includes('reschedule'));
  assert.equal(C('Nous étudions votre dossier ainsi que d’autres candidats.').category, 'AUTO_REPLY');
  assert.equal(C('Nous sommes heureux de vous proposer le poste de chargé de communication.').category, 'OFFER');
  assert.equal(C('We are pleased to offer you the position.').category, 'OFFER');
  assert.equal(C('Merci pour votre candidature. Si votre profil correspond, nous vous proposerons un entretien.').category, 'AUTO_REPLY');
  assert.equal(C('Nous avons retenu un autre candidat pour ce poste.').category, 'REFUSAL');
  assert.equal(C('Si vous êtes disponible jeudi, nous vous proposons un entretien.').category, 'INTERVIEW', 'une condition de disponibilité reste une invitation');
});

test('un message ne change jamais le statut : la suggestion s’accepte ou se refuse', async () => {
  const ctx = await seededCtx();
  const id = sent(ctx);
  const r = await processMessages(ctx, [msg({ body: REFUS })]);
  assert.equal(r.suggestions, 1);
  assert.equal(st(ctx, id).status, 'APPLIED');
  const [s] = S.pendingSuggestions(ctx.db);
  assert.deepEqual([s.to_status, s.match_level, s.match_reasons[0]], ['REJECTED', 'sur', 'adresse du contact']);
  S.refuseSuggestion(ctx, s.id);
  assert.equal(st(ctx, id).status, 'APPLIED');
  assert.equal(S.pendingSuggestions(ctx.db).length, 0);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM email_events WHERE category = 'REFUSAL'").get().c, 0, 'le refus démenti ne compte plus');
  assert.throws(() => S.acceptSuggestion(ctx, s.id), /déjà été traitée/);
  await processMessages(ctx, [msg({ body: 'Nous sommes ravis de vous proposer le poste.', receivedAt: '2026-10-09T08:00:00Z' })]);
  S.acceptSuggestion(ctx, S.pendingSuggestions(ctx.db)[0].id);
  assert.equal(st(ctx, id).status, 'OFFER');
  assert.match(ctx.db.prepare("SELECT detail FROM app_events WHERE to_status = 'OFFER'").get().detail, /suggestion acceptée/);
});

test('refus annulé : retour au statut précédent, statistiques et historique cohérents', async () => {
  const ctx = await seededCtx();
  const id = sent(ctx);
  A.recordTracking(ctx, id, { kind: 'entretien', at: '2026-10-08T10:00' });
  await processMessages(ctx, [msg({ body: 'Nous n’avons pas retenu votre candidature car nous cherchions une expérience en journalisme.', receivedAt: '2026-10-10T08:00:00Z' })]);
  S.acceptSuggestion(ctx, S.pendingSuggestions(ctx.db)[0].id);
  assert.equal(st(ctx, id).status, 'REJECTED');
  assert.ok(ctx.db.prepare('SELECT 1 FROM refusal_insights').get());
  A.undoRefusal(ctx, id);
  assert.equal(st(ctx, id).status, 'INTERVIEW');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM refusal_insights').get().c, 0);
  const last = ctx.db.prepare("SELECT * FROM app_events WHERE kind = 'correction'").get();
  assert.deepEqual([last.from_status, last.to_status], ['REJECTED', 'INTERVIEW']);
  assert.throws(() => A.undoRefusal(ctx, id), /pas refusée/);
});

test('correction manuelle : jamais vers « Validée », jamais « Envoyée » sans envoi ; une candidature envoyée rouverte garde son suivi', async () => {
  const ctx = await seededCtx();
  const id = sent(ctx);
  assert.ok(!correctionTargets(st(ctx, id)).includes('APPROVED'));
  assert.throws(() => A.correctStatus(ctx, id, 'APPROVED'), /ne peut pas être corrigée/);
  A.correctStatus(ctx, id, 'OFFER');
  A.correctStatus(ctx, id, 'APPLIED', { note: 'erreur de clic' });
  assert.equal(st(ctx, id).status, 'APPLIED');
  const other = saveOffer(ctx.db, offerBase()).id;
  assert.throws(() => A.correctStatus(ctx, other, 'APPLIED'), /ne peut pas être corrigée/);
  A.dismiss(ctx, id);
  A.reopen(ctx, id);
  assert.equal(st(ctx, id).status, 'APPLIED');
});

test('rattachement : fil de discussion, doute entre deux candidatures, choix de l’utilisateur', async () => {
  const ctx = await seededCtx();
  const a = sent(ctx);
  const b = sent(ctx);
  const doubt = msg({ body: 'Nous souhaitons vous rencontrer pour un entretien.' });
  assert.equal(rankMatches(ctx.db, doubt).level, 'doute');
  const r = await processMessages(ctx, [doubt]);
  assert.deepEqual([r.matched, r.toAttach], [0, 1]);
  assert.equal(st(ctx, a).response_at, null);
  const [m] = S.messagesToAttach(ctx.db);
  assert.deepEqual(m.candidates.map((c) => c.jobId).sort(), [a, b].sort());
  const res = S.attachMessage(ctx, m.id, b);
  assert.equal(res.suggestion.to, 'INTERVIEW');
  assert.equal(st(ctx, b).response_at, '2026-10-05T08:00:00.000Z');
  // une réponse dans le même fil est rattachée sans ambiguïté
  const follow = rankMatches(ctx.db, msg({ body: 'Bonjour', headers: { 'In-Reply-To': doubt.id } }));
  assert.deepEqual([follow.level, follow.best.job_id], ['sur', b]);
  // déplacement vers l'autre candidature : les dates de réponse suivent
  S.attachMessage(ctx, m.id, a);
  assert.equal(st(ctx, b).response_at, null);
  assert.ok(st(ctx, a).response_at);
  S.ignoreMessage(ctx, m.id);
  assert.equal(st(ctx, a).response_at, null);
  assert.equal(ctx.db.prepare('SELECT body FROM email_events WHERE id = ?').get(m.id).body, null);
});

test('indice faible : soumis seulement si le message ressemble à une réponse de recruteur', async () => {
  const ctx = await seededCtx();
  sent(ctx, { mail: null });
  const r = await processMessages(ctx, [
    msg({ from: 'news@blog.fr', subject: 'Groupe Acme recrute', body: 'Actualités du secteur.' }),
    msg({ from: 'news@blog.fr', subject: 'Groupe Acme', body: 'Participez à un entretien vidéo.', headers: { 'list-unsubscribe': '<x>' } }),
    msg({ from: 'recrutement@cabinet.fr', subject: 'Groupe Acme', body: 'Nous souhaitons vous rencontrer pour un entretien.' }),
  ]);
  assert.deepEqual([r.ignored, r.toAttach], [2, 1]);
});

test('type corrigé : un accusé de réception n’est plus une réponse, et la suggestion disparaît', async () => {
  const ctx = await seededCtx();
  const id = sent(ctx);
  await processMessages(ctx, [msg({ body: REFUS })]);
  const ev = ctx.db.prepare("SELECT id FROM email_events WHERE direction = 'in'").get().id;
  S.reclassifyMessage(ctx, ev, 'AUTO_REPLY');
  assert.equal(st(ctx, id).response_at, null);
  assert.equal(S.pendingSuggestions(ctx.db).length, 0);
  assert.equal(S.reclassifyMessage(ctx, ev, 'OFFER').to, 'OFFER');
});

test('migration 5 : réversible, sans perte des messages déjà enregistrés', () => {
  const { db } = makeCtx();
  assert.equal(versionOf(db), LATEST);
  db.prepare("INSERT INTO email_events (application_id, direction, message_id, processed_at) VALUES (NULL, 'in', '<old>', 'x')").run();
  rollback(db, { to: 4 });
  assert.ok(!db.prepare('PRAGMA table_info(email_events)').all().some((c) => c.name === 'match_level'));
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'status_suggestions'").get());
  assert.ok(db.prepare("SELECT 1 FROM email_events WHERE message_id = '<old>'").get());
  migrate(db);
  assert.equal(versionOf(db), LATEST);
});

test('sauvegarde, restauration et effacement couvrent les suggestions', async () => {
  const ctx = await seededCtx();
  sent(ctx);
  await processMessages(ctx, [msg({ body: REFUS })]);
  const zip = exportBackup(ctx.db, ctx.config);
  const fresh = makeCtx();
  importBackup(fresh.db, fresh.config, zip);
  assert.equal(S.pendingSuggestions(fresh.db)[0].category, 'REFUSAL', 'la suggestion retrouve son message');
  eraseAllPersonalData(ctx.db, ctx.config);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM status_suggestions').get().c, 0);
});

test('web : accepter, corriger, annuler ; contenu des e-mails échappé', async () => {
  const ctx = await seededCtx();
  const id = sent(ctx);
  await processMessages(ctx, [msg({ body: `${REFUS} <script>alert(1)</script>` })]);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const get = async (p) => (await fetch(srv.url + p)).text();
  const post = (p, form = {}) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await get('/reponses');
    assert.match(page, /ressemble à un refus\. Est-ce bien cela/);
    assert.ok(!page.includes('<script>alert'));
    const s = S.pendingSuggestions(ctx.db)[0];
    await post(`/suggestions/${s.id}/accepter`);
    assert.equal(st(ctx, id).status, 'REJECTED');
    assert.match(await get(`/candidature/${id}`), /Annuler ce refus/);
    await post(`/candidature/${id}/annuler-refus`);
    assert.equal(st(ctx, id).status, 'APPLIED');
    await post(`/candidature/${id}/statut`, { to: 'INTERVIEW' });
    assert.equal(st(ctx, id).status, 'INTERVIEW');
    assert.match(await get(`/candidature/${id}?onglet=echanges`), /Corriger ce message/);
    assert.match(await get(`/candidature/${id}?onglet=historique`), /Statut corrigé : Envoyée → Entretien/);
    assert.equal((await post(`/candidature/${id}/statut`, { to: 'INTERVIEW', back: 'https://evil.test' })).headers.get('location').startsWith(`/offer/${id}?onglet=suivi`), true);
  } finally { srv.server.close(); }
});
