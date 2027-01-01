import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

async function web() {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const post = (p, form = {}, csrf = true) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  return { ctx, srv, post, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), close: () => srv.server.close() };
}

test('candidature envoyée hors outil : saisie rapide, suivie comme une candidature, annonce copiée', async () => {
  const w = await web();
  try {
    assert.match(await w.get('/candidatures'), /Noter une candidature faite ailleurs/);
    assert.match(await w.get('/suivi/nouvelle'), /name="company"[^>]*required/);
    const bad = await w.post('/suivi/nouvelle', { company: '', title: 'Chargé', canal: 'email' });
    assert.equal(bad.status, 400);
    assert.equal((await w.post('/suivi/nouvelle', { company: 'Acme', title: 'Chargé', canal: 'email' }, false)).status, 403, 'jeton CSRF obligatoire');
    const r = await w.post('/suivi/nouvelle', { company: 'Acme SA', title: 'Chargé de communication', canal: 'site', sent: '2026-10-20', relance: '2026-11-03', url: 'https://acme.example/job/9', description: 'Vous animerez la communication interne de l’entreprise, les newsletters et les événements. '.repeat(3), notes: 'contact : Mme Dupont' });
    assert.equal(r.status, 302);
    const row = w.ctx.db.prepare("SELECT a.status, a.submitted_via, a.applied_at, a.notes, j.company, j.description, j.url, j.source FROM applications a JOIN job_offers j ON j.id = a.job_id").get();
    assert.equal(row.status, 'APPLIED');
    assert.equal(row.submitted_via, 'declared');
    assert.equal(row.applied_at.slice(0, 10), '2026-10-20');
    assert.match(row.notes, /relance prévue le 2026-11-03/);
    assert.match(row.notes, /envoyée hors de l'outil \(Site/);
    assert.equal(row.source, 'externe:site');
    assert.ok(row.description.length > 100, 'l’annonce est copiée');
    assert.match(await w.get(`/offer/${w.ctx.db.prepare('SELECT id FROM job_offers').get().id}?onglet=annonce`), /Vous animerez la communication/);
    // déjà suivie : pas de doublon de candidature
    const again = await w.post('/suivi/nouvelle', { company: 'Acme SA', title: 'Chargé de communication', canal: 'site', description: row.description });
    assert.equal(again.status, 302);
    assert.equal(w.ctx.db.prepare('SELECT COUNT(*) n FROM applications').get().n, 1);
  } finally {
    w.close();
  }
});
