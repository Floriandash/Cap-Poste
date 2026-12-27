import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { originOf, alertSiteOf } from '../src/sources/labels.js';
import { offerBase } from './helpers.js';

test('origine : une alerte e-mail a sa propre origine, avec le site d’origine', () => {
  assert.equal(originOf('alert:linkedin'), 'alertes');
  assert.equal(alertSiteOf('alert:wttj'), 'Welcome to the Jungle');
  assert.equal(originOf('jobspy'), 'jobspy');
  assert.equal(originOf('manual:texte'), 'other');
  assert.equal(alertSiteOf('jobspy'), null);
});

async function boot() {
  const ctx = await seededCtx({});
  const mk = (o) => { const r = saveOffer(ctx.db, offerBase(o)); ctx.db.prepare("UPDATE applications SET status='REVIEW', match_score=? WHERE job_id=?").run(o.score, r.id); ctx.db.prepare('UPDATE job_offers SET match_score=? WHERE id=?').run(o.score, r.id); return r.id; };
  const a = mk({ title: 'Chargé de communication A', score: 90, source: 'alert:linkedin' });
  const b = mk({ title: 'Chargé de communication B', score: 70, source: 'jobspy', raw: { via: 'indeed' } });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const post = (p, form = {}, csrf = true, headers = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) });
  return { ctx, a, b, srv, post, get: async (p) => fetch(`${srv.url}${p}`), close: () => srv.server.close() };
}

test('/swipe : pile triée par score, badge d’origine, lien vers l’annonce, script avec nonce', async () => {
  const w = await boot();
  try {
    const r = await w.get('/swipe');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-security-policy'), /script-src 'nonce-/);
    const t = await r.text();
    assert.ok(t.indexOf('Chargé de communication A') < t.indexOf('Chargé de communication B'), 'meilleur score d’abord');
    assert.match(t, /Publiée|trouvée/i);
    assert.match(t, /Ouvrir sur|Ouvrir l’annonce/);
    // filtre d'origine
    const only = await (await w.get('/swipe?origine=alertes')).text();
    assert.match(only, /communication A/);
    assert.doesNotMatch(only, /communication B/);
    // la page des offres propose de trier une par une
    assert.match(await (await w.get('/all')).text(), /href="\/swipe"[^>]*>Trier une par une/);
  } finally {
    w.close();
  }
});

test('/swipe : écarter, annuler et retenir (CSRF obligatoire)', async () => {
  const w = await boot();
  try {
    assert.equal((await w.post(`/swipe/${w.a}/ecarter`, {}, false)).status, 403);
    const j = await (await w.post(`/swipe/${w.a}/ecarter`, {}, true, { 'x-requested-with': 'swipe' })).json();
    assert.equal(j.ok, true);
    const st = () => w.ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(w.a).status;
    assert.equal(st(), 'CLOSED');
    assert.doesNotMatch(await (await w.get('/swipe')).text(), /communication A/, 'écartée : plus dans la pile');
    await w.post(`/swipe/${w.a}/annuler`, {}, true, { 'x-requested-with': 'swipe' });
    assert.notEqual(st(), 'CLOSED');
    const k = await (await w.post(`/swipe/${w.b}/retenir`, {}, true, { 'x-requested-with': 'swipe' })).json();
    assert.equal(k.ok, true);
    // sans JavaScript : redirection vers la pile
    const r = await w.post(`/swipe/${w.b}/ecarter`, { back: '/swipe?origine=jobspy' });
    assert.equal(r.status, 302);
    assert.match(decodeURIComponent(r.headers.get('location')), /^\/swipe\?origine=jobspy/);
  } finally {
    w.close();
  }
});
