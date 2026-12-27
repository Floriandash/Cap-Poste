import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seededCtx, withLetterModel } from './helpers.js';
import * as A from '../src/applications.js';
import { scorePending } from '../src/matching/index.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { buildConfig } from '../src/config.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { processSendQueue, setSetting } from '../src/sending/queue.js';

// Parcours complet en mode essai, données fictives, aucun réseau : coller un lien → dossier prêt → modification → validation →
// annulation → revalidation → simulation dans data/outbox → pause → lien portail sans soumission.
const DESC = 'Vos missions : animer l’intranet et les newsletters internes, organiser les événements internes, rédiger les supports de communication, suivre les indicateurs d’audience. Profil : maîtrise de WordPress et de la suite Office, rigueur rédactionnelle, sens du service. Poste basé à Suresnes, CDI, démarrage rapide. ';
const page = (mail) => `<!doctype html><html><head><title>Offre</title><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: 'Chargé de communication interne H/F', description: `<p>${DESC}${mail ? 'Candidature : recrutement@acme-test.fr' : ''}</p>`, hiringOrganization: { '@type': 'Organization', name: mail ? 'Acme Conseil' : 'Portail Corp' }, jobLocation: { address: { addressLocality: 'Suresnes' } }, employmentType: 'FULL_TIME', validThrough: '2099-12-31' })}</script></head><body><main><h1>Offre</h1></main></body></html>`;
const U_MAIL = 'https://jobs.example.test/offre/mail';
const U_PORT = 'https://jobs.example.test/offre/portail';
const fake = (pages) => async (url) => {
  const u = String(url);
  if (u.endsWith('/robots.txt')) return new Response('', { status: 404 });
  return pages[u] === undefined ? new Response('', { status: 404 }) : new Response(pages[u], { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
};

test('parcours complet en mode essai : aucun envoi réel, tout passe par « À valider »', async () => {
  const ctx = withLetterModel(await seededCtx({}));
  const sentReal = [];
  ctx.mailer = { kind: 'test', real: true, async send(m) { if (/^Candidature/.test(m.subject)) sentReal.push(m); return { real: true, id: 'x' }; } };
  ctx.config = { ...ctx.config, ...buildConfig({ DATA_DIR: ctx.dir, CANDIDATE_EMAIL: 'moi@example.org' }) };
  ctx.intakeDeps = { fetchImpl: fake({ [U_MAIL]: page(true), [U_PORT]: page(false) }), sleep: async () => {}, browser: null, score: (c, id) => scorePending(c, { only: [id], useAi: false }), prepare: (c, id) => A.prepareApplication(c, id, { prepareDocuments }) };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(r.headers.get('location') ?? '');
  const status = (id) => A.getApplicationByJob(ctx.db, id).status;
  const intake = async (url) => {
    const start = await post('/add/preparer', { input: url });
    assert.equal(start.status, 303);
    let res;
    for (let i = 0; i < 200; i++) { res = await fetch(`${srv.url}${start.headers.get('location')}`, { redirect: 'manual' }); if (res.status === 302) break; await new Promise((r) => setTimeout(r, 50)); }
    assert.equal(res.status, 302, 'dossier prêt');
    return Number(res.headers.get('location').match(/id=(\d+)/)[1]);
  };
  const form = async (id) => { const h = await get(`/a-valider?id=${id}`); const f = (n) => h.match(new RegExp(`name="${n}" value="([^"]*)"`))[1]; return { idem: f('idem'), fp: f('fp'), shown: String(Date.now() - 30000) }; };
  try {
    // 1. coller un lien (fixture) → dossier prêt, à valider ; rien n'est parti
    const id = await intake(U_MAIL);
    assert.equal(status(id), 'READY');
    assert.equal(ctx.db.prepare('SELECT contact_email FROM job_offers WHERE id = ?').get(id).contact_email, 'recrutement@acme-test.fr', 'contact extrait, rien à ressaisir');
    assert.match(await get(`/a-valider?id=${id}`), /recrutement@acme-test\.fr/);
    // 2. validation, puis modification : l'approbation est retirée
    assert.match(loc(await post(`/a-valider/${id}/valider`, await form(id))), /mode essai/);
    assert.equal(status(id), 'APPROVED');
    A.updateDraft(ctx, id, { email_subject: 'Candidature : Chargé de communication interne (corrigé)' });
    assert.equal(status(id), 'READY', 'modification après validation : approbation retirée');
    assert.equal(ctx.db.prepare("SELECT status FROM send_queue WHERE job_id = ?").get(id).status, 'cancelled');
    // 3. revalidation, annulation pendant le délai
    assert.match(loc(await post(`/a-valider/${id}/valider`, await form(id))), /mode essai/);
    const q = ctx.db.prepare("SELECT id FROM send_queue WHERE job_id = ? AND status = 'pending'").get(id).id;
    assert.match(loc(await post(`/a-valider/envoi/${q}/annuler`)), /Envoi annulé/);
    assert.equal(status(id), 'READY');
    assert.equal((await processSendQueue(ctx, { at: new Date(Date.now() + 15 * 60000) })).simulated, 0, 'rien à envoyer après annulation');
    // 4. revalidation, délai écoulé : simulation dans data/outbox, rien de réel
    await post(`/a-valider/${id}/valider`, await form(id));
    const out = await processSendQueue(ctx, { at: new Date(Date.now() + 11 * 60000) });
    assert.equal(out.simulated, 1);
    assert.equal(sentReal.length, 0, 'aucun envoi réel');
    assert.ok(fs.readdirSync(ctx.config.outboxDir).some((f) => f.endsWith('.eml')), 'e-mail complet dans data/outbox');
    assert.equal(status(id), 'READY', 'après simulation : de nouveau à valider');
    // 5. pause : la validation est bloquée
    await post('/a-valider/pause', { on: '1' });
    const id2 = await intake(U_PORT);
    assert.match(loc(await post(`/a-valider/${id2}/valider`, await form(id2))), /Pause générale|impossible/);
    assert.equal(status(id2), 'READY');
    await post('/a-valider/pause', { on: '0' });
    // 6. lien portail : kit prêt, aucune soumission, aucun envoi
    assert.match(await get(`/a-valider?id=${id2}`), /Dépôt sur le site|déposer/i);
    assert.match(loc(await post(`/a-valider/${id2}/valider`, await form(id2))), /Validée : ouvrez l’annonce/);
    const row = ctx.db.prepare('SELECT channel, status FROM send_queue WHERE job_id = ?').get(id2);
    assert.deepEqual({ ...row }, { channel: 'portail', status: 'manual' });
    assert.equal((await processSendQueue(ctx, { at: new Date(Date.now() + 60 * 60000) })).sent, 0);
    assert.equal(sentReal.length, 0);
    assert.equal(status(id2), 'APPROVED', 'ni déposée ni envoyée tant que vous ne cliquez pas « J’ai déposé »');
  } finally { srv.server.close(); }
});
