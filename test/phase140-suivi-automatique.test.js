/** Sortie du suivi sans nouvelles, relances seulement avec un contact, coordonnées publiques, logo et favicon. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import * as N from '../src/nouvelles.js';
import { extractContacts, readSiteContacts, ContactError } from '../src/contacts.js';
import { relancesUntil } from '../src/tracking.js';
import { suggestedStatus } from '../src/suggestions.js';

const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString();
let n = 0;
function sent(ctx, days, extra = {}) {
  n += 1;
  const { id } = saveOffer(ctx.db, offerBase({ sourceId: `p140-${n}`, url: `https://x.example/p140/${n}`, company: `Société ${n}`, title: `Poste ${n}`, contactEmail: null, description: 'Une annonce assez longue pour être lue, sans aucune coordonnée dedans.', ...extra }));
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(ago(days), id);
  return id;
}
const status = (ctx, id) => A.getApplicationByJob(ctx.db, id).status;

test('une candidature muette depuis deux mois sort du suivi toute seule, revient en un clic et n’en ressort pas aussitôt', async () => {
  const ctx = await seededCtx({});
  const [old, recent] = [sent(ctx, 70), sent(ctx, 30)];
  assert.equal(N.tendTracking(ctx).closed, 1);
  assert.deepEqual([status(ctx, old), status(ctx, recent)], ['CLOSED', 'APPLIED']);
  assert.ok(A.getApplicationByJob(ctx.db, old).applied_at, 'l’envoi reste enregistré');
  assert.deepEqual(N.quietlyClosed(ctx.db).map((r) => [r.job_id, r.auto]), [[old, 1]]);
  N.backToTracking(ctx, old);
  assert.equal(status(ctx, old), 'APPLIED');
  assert.equal(N.tendTracking(ctx).closed, 0);
});

test('le délai se règle, « jamais » ne retire rien, une valeur inconnue est refusée', async () => {
  const ctx = await seededCtx({});
  const id = sent(ctx, 400);
  N.saveQuietDays(ctx.db, '0');
  assert.equal(N.tendTracking(ctx).closed, 0);
  assert.throws(() => N.saveQuietDays(ctx.db, '12'), /Choisissez un délai/);
  N.saveQuietDays(ctx.db, '90');
  assert.equal(N.quietDays(ctx.db), 90);
  assert.equal(N.tendTracking(ctx).closed, 1);
  assert.equal(status(ctx, id), 'CLOSED');
});

test('une réponse enregistrée, un entretien ou une candidature ancienne saisie aujourd’hui ne sortent pas du suivi', async () => {
  const ctx = await seededCtx({});
  const [answered, meeting, typed] = [sent(ctx, 100), sent(ctx, 100), sent(ctx, 100)];
  ctx.db.prepare('UPDATE applications SET response_at = ? WHERE job_id = ?').run(ago(90), answered);
  ctx.db.prepare("UPDATE applications SET status = 'INTERVIEW' WHERE job_id = ?").run(meeting);
  ctx.db.prepare("INSERT INTO app_events (application_id, at, kind, to_status) SELECT id, ?, 'status', 'APPLIED' FROM applications WHERE job_id = ?").run(ago(0), typed);
  assert.equal(N.tendTracking(ctx).closed, 0);
});

test('« Pas de nouvelle » retire tout de suite, « J’attends encore » repousse la question', async () => {
  const ctx = await seededCtx({});
  const [a, b] = [sent(ctx, 25), sent(ctx, 26)];
  assert.equal(N.newsToAsk(ctx.db).total, 2);
  N.answerNews(ctx, a, 'rien');
  N.answerNews(ctx, b, 'attendre');
  assert.deepEqual([status(ctx, a), status(ctx, b), N.newsToAsk(ctx.db).total], ['CLOSED', 'APPLIED', 0]);
});

test('une réponse reçue après la sortie du suivi est quand même proposée', () => {
  const app = { status: 'CLOSED', applied_at: ago(90) };
  assert.equal(suggestedStatus('INTERVIEW', app), 'INTERVIEW');
  assert.equal(suggestedStatus('REFUSAL', app), null);
});

test('aucune relance sans téléphone ni e-mail utilisable ; elle apparaît avec un vrai contact', async () => {
  const ctx = await seededCtx({});
  const id = sent(ctx, 10);
  const app = A.getApplicationByJob(ctx.db, id);
  const due = () => relancesUntil(ctx.db, new Date().toISOString().slice(0, 10)).map((r) => r.job_id);
  const add = (name, email, phone) => ctx.db.prepare('INSERT INTO contacts (application_id, name, email, phone, created_at) VALUES (?,?,?,?,?)').run(app.id, name, email, phone, ago(0));
  A.setRelanceDecision(ctx.db, id, 'relancer');
  assert.deepEqual(due(), []);
  add('Camille Durand', null, null);
  add(null, 'no-reply@societe.fr', null);
  assert.deepEqual(due(), []);
  add(null, null, '01 23 45 67 89');
  assert.deepEqual(due(), [id]);
});

test('les coordonnées écrites dans l’annonce sont ajoutées une seule fois', async () => {
  const ctx = await seededCtx({});
  const id = sent(ctx, 10, { description: 'Merci d’appeler Mme Durand au 01.23.45.67.89 ou d’écrire à rh@societe.fr. SIRET 123 456 789 00012.' });
  assert.equal(N.tendTracking(ctx).contacts, 1);
  const app = A.getApplicationByJob(ctx.db, id);
  const all = () => ctx.db.prepare('SELECT email, phone, source FROM contacts WHERE application_id = ?').all(app.id);
  assert.deepEqual(all(), [{ email: 'rh@societe.fr', phone: '01 23 45 67 89', source: 'lu dans l’annonce' }]);
  ctx.db.prepare('DELETE FROM contacts WHERE application_id = ?').run(app.id);
  N.tendTracking(ctx);
  assert.deepEqual(all(), [], 'un contact supprimé ne revient pas');
});

test('lecture des coordonnées : formats français, jamais un SIRET, une référence ou une adresse automatique', () => {
  assert.deepEqual(extractContacts('Tél. +33 (0)1 23 45 67 89, 0623456789, 06-23-45-67-89').phones, ['01 23 45 67 89', '06 23 45 67 89']);
  assert.deepEqual(extractContacts('SIRET 12345678900012, réf. 0123456789012, 0899 12 34 56, 123 456 789 00012').phones, []);
  assert.deepEqual(extractContacts('no-reply@a.fr, offre@francetravail.fr, logo@2x.png, RH@Societe.fr.').emails, ['rh@societe.fr']);
});

test('site de l’entreprise : accueil, contact et mentions légales du même site, robots.txt respecté, adresses locales refusées', async () => {
  const seen = [];
  const pages = { '/robots.txt': 'User-agent: *\nDisallow: /prive', '/': '<a href="/contact">Contact</a><a href="/mentions-legales">Mentions légales</a><a href="https://ailleurs.example/contact">Autre</a>', '/contact': '<p>Écrivez à <a href="mailto:recrutement@societe.fr">nous</a></p>', '/mentions-legales': '<p>Téléphone : 01 23 45 67 89</p>' };
  const fetchImpl = async (url) => { const u = new URL(url); seen.push(u.host + u.pathname); const t = pages[u.pathname]; return { ok: t !== undefined, status: t === undefined ? 404 : 200, text: async () => t ?? '', headers: new Headers() }; };
  const r = await readSiteContacts('www.societe.fr', { fetchImpl, sleep: async () => {} });
  assert.deepEqual(r.items.map((i) => i.value), ['recrutement@societe.fr', '01 23 45 67 89']);
  assert.ok(seen.every((s) => s.startsWith('www.societe.fr')));
  for (const bad of ['localhost', '127.0.0.1', 'http://192.168.1.1/', 'http://routeur.local', 'https://a.fr:8080', 'pas une adresse']) await assert.rejects(readSiteContacts(bad, { fetchImpl }), ContactError);
  await assert.rejects(readSiteContacts('www.refus.fr', { sleep: async () => {}, fetchImpl: async () => ({ ok: false, status: 403, text: async () => '' }) }), /refuse la lecture/);
});

test('pages : plus d’entrée « Accueil », le logo y mène, favicon, « Faire le point », fiche et réglage', async (t) => {
  const ctx = await seededCtx({});
  const [old, asked, fresh] = [sent(ctx, 80), sent(ctx, 25), sent(ctx, 5, { description: 'Contactez-nous au 01 23 45 67 89 pour ce poste ouvert à toutes et tous.' })];
  const { server, url, csrfToken } = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  t.after(() => server.close());
  const get = async (p) => (await fetch(url + p)).text();
  const post = (p, body) => fetch(url + p, { method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Origin: url }, body: new URLSearchParams({ _csrf: csrfToken, ...body }) });
  const home = await get('/');
  assert.doesNotMatch(home.match(/<nav class="tiles"[\s\S]*?<\/nav>/)[0], /Accueil/);
  assert.match(home, /<a class="brand" href="\/" title="Accueil" aria-current="page">/);
  assert.match(home, /rel="icon" href="\/favicon\.ico"/);
  const ico = Buffer.from(await (await fetch(`${url}/favicon.ico`)).arrayBuffer());
  assert.equal(ico.readUInt16LE(2), 1);
  assert.equal(status(ctx, old), 'CLOSED');
  const point = await get('/candidatures?vue=relances');
  assert.match(point, /sort du suivi toute seule/);
  assert.match(point, /Pas de nouvelle/);
  assert.match(point, /id="retirees"/);
  assert.doesNotMatch(point, /Je relance quand même/);
  assert.match(await get('/notifications'), /1 candidature retirée du suivi/);
  assert.match(await get(`/offer/${asked}?onglet=suivi`), /Aucun contact connu/);
  const withPhone = await get(`/offer/${fresh}?onglet=suivi`);
  assert.match(withPhone, /href="tel:0123456789"/);
  assert.match(await get(`/offer/${fresh}?onglet=annonce`), /Contact direct\./);
  assert.match(await get(`/offer/${old}?onglet=suivi`), /Remettre dans le suivi/);
  assert.equal((await post(`/candidature/${old}/remettre`, {})).status, 302);
  assert.equal(status(ctx, old), 'APPLIED');
  await post('/reglages/suivi', { days: '30' });
  assert.match(await get('/reglages'), /Suivi sans nouvelles[\s\S]{0,300}après 1 mois/);
  await post('/candidatures/nouvelles/classer', {});
  assert.equal(status(ctx, asked), 'CLOSED');
});
