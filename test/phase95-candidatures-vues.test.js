import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

async function boot() {
  const ctx = await seededCtx({});
  const mk = (k, o = {}) => saveOffer(ctx.db, offerBase({ sourceId: k, title: `Poste ${k}`, company: `Société ${k}`, ...o })).id;
  const a = mk('a');
  const b = mk('b');
  const c = mk('c');
  A.recordExternalApplication(ctx, a, { at: '2026-10-05T10:00:00.000Z' });
  A.recordTracking(ctx, a, { kind: 'entretien', at: '2026-10-20T14:30', place: 'Visio' });
  A.recordExternalApplication(ctx, b, { at: new Date(Date.now() - 9 * 86400_000).toISOString() });
  ctx.db.prepare('UPDATE applications SET match_score = 88 WHERE job_id = ?').run(c);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = (p, init) => fetch(`${srv.url}${p}`, init);
  const post = (p, form = {}, { csrf = true, json = false } = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...(json ? { 'x-requested-with': 'app' } : {}) }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  return { ctx, srv, ids: { a, b, c }, get, post, text: async (p) => (await get(p)).text(), close: () => srv.server.close() };
}

test('Candidatures : mes candidatures par défaut, avec quatre onglets ; anciennes adresses redirigées', async () => {
  const w = await boot();
  try {
    const page = await w.text('/candidatures');
    assert.match(page, /id="kanban"/);
    for (const v of ['liste', 'traiter', 'calendrier', 'chronologie']) assert.match(page, new RegExp(`href="/candidatures\\?vue=${v}"`));
    assert.match(page, /<a href="\/candidatures\?vue=liste" class="on" aria-current="page">/);
    for (const p of ['/candidatures?vue=statuts', '/candidatures?vue=kanban', '/suivi']) assert.match((await w.get(p)).url, /\/candidatures\?vue=liste$/, p);
    assert.match((await w.get('/reponses')).url, /\/candidatures\?vue=traiter$/);
    assert.match(await w.text('/candidatures?vue=relances'), /<h1>Faire le point<\/h1>/);
  } finally { w.close(); }
});

test('calendrier : mois, semaine, jour, filtres par type et ajout d’une tâche depuis une date', async () => {
  const w = await boot();
  try {
    const month = await w.text('/candidatures?vue=calendrier&mode=mois&date=2026-10-15');
    assert.match(month, /k-envoi"[^>]*><svg[^>]*>.*?<\/svg> Société a/);
    assert.match(month, /k-entretien"[^>]*><svg[^>]*>.*?<\/svg> Société a/, 'entretien du 20');
    assert.match(month, /octobre 2026/);
    assert.match(month, /mode=jour&amp;date=2026-10-20/, 'le jour mène à la vue Jour');
    const week = await w.text('/candidatures?vue=calendrier&mode=semaine&date=2026-10-20');
    assert.match(week, /Semaine du lundi 19 octobre/);
    assert.match(week, /14:30/);
    const filtered = await w.text('/candidatures?vue=calendrier&mode=mois&date=2026-10-15&types=entretien');
    assert.match(filtered, /k-entretien"[^>]*><svg[^>]*>.*?<\/svg> Société a/);
    assert.doesNotMatch(filtered, /k-envoi"[^>]*><svg[^>]*>.*?<\/svg> Société a/);
    // + tâche depuis une date
    const r = await w.post('/candidatures/taches', { title: 'Relire la lettre', due_on: '2026-10-21', back: '/candidatures?vue=calendrier&mode=jour&date=2026-10-21' });
    assert.equal(r.status, 302);
    const day = await w.text('/candidatures?vue=calendrier&mode=jour&date=2026-10-21');
    assert.match(day, /Relire la lettre/);
    const id = w.ctx.db.prepare('SELECT id FROM tasks').get().id;
    await w.post(`/taches/${id}/cocher`, { done: '1', back: '/candidatures?vue=calendrier&mode=jour&date=2026-10-21' });
    assert.ok(w.ctx.db.prepare('SELECT done_at FROM tasks WHERE id = ?').get(id).done_at);
    assert.match(await w.text('/candidatures?vue=calendrier&mode=jour&date=2026-10-21'), /k-tache done/);
    // validation et sécurité
    assert.equal((await w.post('/candidatures/taches', { title: 'x', due_on: '21/10' }, { csrf: false })).status, 403);
    const bad = await w.post('/candidatures/taches', { title: 'x', due_on: '21/10', back: 'https://exemple.test/' });
    assert.match(decodeURIComponent(bad.headers.get('location')), /^\/candidatures\?vue=calendrier&err=Date invalide/, 'jamais de redirection hors du site');
    // l'ancienne adresse redirige
    assert.match((await w.get('/calendrier?mois=2026-10')).url, /vue=calendrier/);
  } finally { w.close(); }
});

test('Liste : colonnes, cartes, déplacement JSON et refus des transitions interdites', async () => {
  const w = await boot();
  try {
    const page = await w.text('/candidatures?vue=liste');
    for (const c of ['À préparer', 'À relire', 'Envoyées', 'Entretien', 'Terminées']) assert.match(page, new RegExp(c));
    assert.match(page, /data-job="\d+" data-col="entretien"/);
    assert.match(page, /<script src="\/static\/app\.js">/);
    const csp = (await w.get('/candidatures?vue=liste')).headers.get('content-security-policy');
    assert.match(csp, /script-src 'self'/);
    assert.doesNotMatch(csp, /script-src[^;]*unsafe/, 'aucun script en ligne autorisé');
    // offre → préparer : gardée
    const ok = await (await w.post('/kanban/deplacer', { job: w.ids.c, to: 'preparer' }, { json: true })).json();
    assert.equal(ok.ok, true);
    assert.ok(A.getApplicationByJob(w.ctx.db, w.ids.c).kept_at);
    // interdits
    const forbidden = await (await w.post('/kanban/deplacer', { job: w.ids.c, to: 'envoyees' }, { json: true })).json();
    assert.equal(forbidden.ok, false);
    assert.match(forbidden.message, /approuvé/);
    assert.equal(A.getApplicationByJob(w.ctx.db, w.ids.c).applied_at, null);
    // confirmation puis date
    const needConfirm = await (await w.post('/kanban/deplacer', { job: w.ids.b, to: 'terminees' }, { json: true })).json();
    assert.equal(needConfirm.needs, 'confirm');
    assert.equal(A.getApplicationByJob(w.ctx.db, w.ids.b).status, 'APPLIED');
    const needDate = await (await w.post('/kanban/deplacer', { job: w.ids.b, to: 'entretien' }, { json: true })).json();
    assert.equal(needDate.needs, 'date');
    const done = await (await w.post('/kanban/deplacer', { job: w.ids.b, to: 'entretien', at: '2026-11-03T10:00' }, { json: true })).json();
    assert.equal(done.ok, true);
    assert.equal(A.getApplicationByJob(w.ctx.db, w.ids.b).status, 'INTERVIEW');
    // sans JavaScript : redirection avec message ; jeton obligatoire
    const noJs = await w.post('/kanban/deplacer', { job: w.ids.b, to: 'preparer' });
    assert.match(decodeURIComponent(noJs.headers.get('location')), /^\/candidatures\?vue=liste&err=/);
    assert.equal((await w.post('/kanban/deplacer', { job: w.ids.b, to: 'terminees' }, { csrf: false, json: true })).status, 403);
  } finally { w.close(); }
});

test('Liste : recherche et liens filtrés ; l’ancienne adresse « kanban » garde ses filtres', async () => {
  const w = await boot();
  try {
    const all = await w.text('/candidatures?vue=liste');
    assert.match(all, /id="kanban"/, 'un seul affichage : les candidatures par étape');
    assert.doesNotMatch(all, /<table class="liste">|Vues enregistrées|>\s*Kanban/);
    assert.match(all, /Société a/);
    const itw = await w.text('/candidatures?vue=liste&statut=INTERVIEW');
    assert.match(itw, /Société a/);
    assert.doesNotMatch(itw, /Société b/);
    assert.match(itw, /Entretien <a class="btn" href="\/candidatures\?vue=liste">Tout afficher/);
    assert.doesNotMatch(itw, /id="col-preparer"/, 'filtre actif : colonnes vides masquées');
    const q = await w.text('/candidatures?vue=liste&q=société%20b');
    assert.match(q, /Société b/);
    assert.doesNotMatch(q, /Société a|Société c/);
    assert.match(await w.text('/candidatures?vue=liste&q=introuvable'), /<b>0<\/b> candidature : « introuvable »/);
    assert.match((await w.get('/candidatures?vue=kanban&statut=APPLIED')).url, /vue=liste&statut=APPLIED$/);
  } finally { w.close(); }
});

test('Chronologie : toutes les candidatures, ou une seule', async () => {
  const w = await boot();
  try {
    const page = await w.text('/candidatures?vue=chronologie');
    assert.match(page, /Statut : Envoyée/);
    assert.match(page, /Entretien planifié/);
    assert.match(page, /Société a/);
    const one = await w.text(`/candidatures?vue=chronologie&job=${w.ids.b}`);
    assert.match(one, /Étapes de <b>Société b<\/b>/);
    assert.doesNotMatch(one, /Entretien planifié/);
  } finally { w.close(); }
});
