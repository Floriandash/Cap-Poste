/** Page unique d'une offre et de sa candidature : l'étape utile en haut, la lettre avant l'offre, plus de « Postuler » après l'envoi. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

async function boot() {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'u1', title: 'Chargé de communication', company: 'Acme', url: 'https://acme.example/job/1' })).id;
  const set = (status, extra = {}) => ctx.db.prepare('UPDATE applications SET status = ?, cover_letter = ?, short_message = ?, applied_at = ?, interview_at = ? WHERE job_id = ?').run(status, extra.letter ?? 'Ma lettre relue.', 'Mon message.', extra.applied ?? null, extra.interview ?? null, id);
  return { ctx, id, set, get: async (p) => (await fetch(srv.url + p)).text(), close: () => srv.server.close() };
}
const step = (page) => page.match(/<section class="card next[\s\S]*?<\/section>/)?.[0] ?? '';
const primaries = (s) => (s.match(/class="(?:btn )?primary"/g) ?? []).length;

test('chaque état montre une seule action principale, la bonne', async () => {
  const w = await boot();
  try {
    for (const [status, extra, expected] of [
      ['READY', {}, /class="btn primary" href="\/a-valider\?id=\d+">Relire et valider/],
      ['APPROVED', {}, /<button class="primary">Reprendre la validation/],
      ['APPLIED', { applied: '2026-10-05T10:00:00.000Z' }, /class="btn primary" href="\/offer\/\d+\?onglet=suivi#reponse">Noter une réponse/],
      ['INTERVIEW', { applied: '2026-10-05T10:00:00.000Z', interview: '2026-10-20T09:30' }, /class="btn primary" href="\/offer\/\d+\/interview">Préparer mon entretien/],
    ]) {
      w.set(status, extra);
      const s = step(await w.get(`/offer/${w.id}`));
      assert.match(s, expected, status);
      assert.equal(primaries(s), 1, `${status} : un seul bouton principal`);
    }
    w.set('REJECTED', { applied: '2026-10-05T10:00:00.000Z' });
    assert.equal(primaries(step(await w.get(`/offer/${w.id}`))), 0, 'refusée : rien à faire');
  } finally { w.close(); }
});

test('candidature envoyée : plus aucun « Postuler », ni bouton pour modifier ce qui est parti', async () => {
  const w = await boot();
  try {
    w.set('APPLIED', { applied: '2026-10-05T10:00:00.000Z' });
    const page = (await Promise.all(['annonce', 'candidature', 'suivi'].map((o) => w.get(`/offer/${w.id}?onglet=${o}`)))).join('');
    assert.doesNotMatch(page, /Postuler →|Postuler sur le site/);
    assert.doesNotMatch(page, new RegExp(`href="/offer/${w.id}/edit`));
    assert.doesNotMatch(page, /Régénérer/);
    assert.match(page, /Ma lettre relue\./, 'le texte reste lisible');
    assert.doesNotMatch(await w.get(`/offer/${w.id}/apply`), /Relire et valider dans/);
  } finally { w.close(); }
});

test('sans lettre, la page s’ouvre sur l’annonce ; dès que la lettre existe, sur la candidature', async () => {
  const w = await boot();
  try {
    w.set('READY');
    const page = await w.get(`/offer/${w.id}`);
    assert.ok(page.indexOf('id="etape"') > 0 && page.indexOf('id="etape"') < page.indexOf('id="lettre"'));
    assert.match(page, /class="on"[^>]*>Ma candidature/);
    const annonce = await w.get(`/offer/${w.id}?onglet=annonce`);
    assert.match(annonce, /id="annonce"/);
    for (const id of ['analyse', 'pourquoi', 'preuves']) assert.match(annonce, new RegExp(`<details class="card fold part[^"]*" id="${id}"><summary>`), `${id} replié`);
    w.ctx.db.prepare('UPDATE applications SET status = ?, cover_letter = NULL, short_message = NULL, email_body = NULL WHERE job_id = ?').run('REVIEW', w.id);
    const before = await w.get(`/offer/${w.id}`);
    assert.match(before, /class="on"[^>]*>L’annonce/, 'sans lettre : l’annonce d’abord');
    assert.ok(before.indexOf('Préparer ma candidature') < before.indexOf('id="annonce"'), 'l’action avant le texte');
    assert.doesNotMatch(before, /id="lettre"/);
  } finally { w.close(); }
});

test('les trois onglets et les anciennes rubriques s’ouvrent ; un onglet inconnu affiche celui du moment', async () => {
  const w = await boot();
  try {
    w.set('APPLIED', { applied: '2026-10-05T10:00:00.000Z' });
    for (const [k, attendu] of [['suivi', /id="echanges"[\s\S]*id="historique"/], ['entretien', /Ma préparation/], ['contacts', /Recruteur et interlocuteurs/], ['notes', /Nouvelle tâche/], ['candidature', /id="lettre"/], ['annonce', /id="annonce"/], ['nimporte', /id="echanges"/]]) assert.match(await w.get(`/offer/${w.id}?onglet=${k}`), attendu, k);
  } finally { w.close(); }
});

test('réponse détectée : le choix proposé remplace « vous attendez une réponse »', async () => {
  const w = await boot();
  try {
    w.set('APPLIED', { applied: '2026-10-05T10:00:00.000Z' });
    const app = w.ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(w.id);
    const now = new Date().toISOString();
    const mail = w.ctx.db.prepare("INSERT INTO email_events (message_id, application_id, direction, subject, category, received_at, processed_at) VALUES ('m1', ?, 'in', 'Entretien', 'INTERVIEW', ?, ?)").run(app.id, now, now).lastInsertRowid;
    w.ctx.db.prepare("INSERT INTO status_suggestions (application_id, email_event_id, from_status, to_status, confidence, state, created_at) VALUES (?, ?, 'APPLIED', 'INTERVIEW', 0.9, 'pending', ?)").run(app.id, mail, now);
    const page = await w.get(`/offer/${w.id}`);
    assert.match(page, /Changement de statut proposé/);
    assert.equal(step(page), '');
  } finally { w.close(); }
});
