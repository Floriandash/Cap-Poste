import test from 'node:test';
import assert from 'node:assert/strict';
import { approve } from '../src/applications.js';
import http from 'node:http';
import { startServer } from '../src/web/server.js';
import { saveOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';

async function boot(opts = {}) {
  const ctx = withLetterModel(await seededCtx());
  saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne', company: 'Acme', url: 'https://t/1', sourceId: 'a' }));
  saveOffer(ctx.db, offerBase({ title: '<script>alert(1)</script>Chargé de communication digitale', company: '"><img src=x onerror=alert(2)>', url: 'https://t/2', sourceId: 'b', contactEmail: 'rh@acme.fr', description: '<b>gras</b> & <script>x</script>' }));
  await scorePending(ctx, {});
  const srv = await startServer(ctx, { port: 0, ...opts });
  const call = async (method, path, form, headers = {}) => {
    const body = form ? new URLSearchParams({ _csrf: srv.csrfToken, ...form }).toString() : undefined;
    const res = await fetch(srv.url + path, { method, redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body });
    return { status: res.status, location: res.headers.get('location'), text: await res.text(), headers: res.headers, res };
  };
  return { ctx, srv, call, close: () => srv.server.close() };
}

test('accueil : en-têtes de sécurité et feuille de style', async () => {
  const { call, close } = await boot();
  try {
    const r = await call('GET', '/');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.match(r.headers.get('content-security-policy'), /default-src 'none'/);
    assert.doesNotMatch(r.headers.get('content-security-policy'), /script-src[^;]*unsafe/, 'aucun script en ligne autorisé');
    assert.equal((await call('GET', '/static/style.css')).status, 200);
  } finally { close(); }
});

test('contenu hostile des offres toujours échappé (XSS)', async () => {
  const { call, close, ctx } = await boot();
  try {
    const id = ctx.db.prepare("SELECT id FROM job_offers WHERE url = 'https://t/2'").get().id;
    for (const path of ['/', `/offer/${id}`, `/offer/${id}/edit`, `/offer/${id}/apply`, '/all']) {
      const { text } = await call('GET', path);
      assert.ok(!/<script>alert/.test(text), `script non échappé sur ${path}`);
      assert.ok(!/<img src=x/.test(text), `balise injectée sur ${path}`);
    }
    const page = (await call('GET', `/offer/${id}`)).text;
    assert.ok(page.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    assert.ok(page.includes('&lt;b&gt;gras&lt;/b&gt;'));
  } finally { close(); }
});

test('sécurité : CSRF obligatoire, hôte vérifié, écoute locale uniquement', async () => {
  const { srv, close, ctx } = await boot();
  try {
    const noToken = await fetch(`${srv.url}/offer/1/dismiss`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '' });
    assert.equal(noToken.status, 403);
    assert.equal(ctx.db.prepare("SELECT status FROM applications WHERE job_id = 1").get().status !== 'CLOSED', true);
    const status = await new Promise((resolve) => {
      const u = new URL(srv.url);
      http.get({ host: u.hostname, port: u.port, path: '/', headers: { Host: 'evil.example.com' } }, (res) => resolve(res.statusCode));
    });
    assert.equal(status, 403, 'DNS rebinding bloqué');
    assert.equal(srv.server.address().address, '127.0.0.1');
  } finally { close(); }
});

test('workflow : préparer → approuver → modifier retire l’approbation → écarter → rouvrir', async () => {
  const { call, close, ctx } = await boot();
  const st = (id = 1) => ctx.db.prepare('SELECT status, cv_used, cv_resume_id FROM applications WHERE job_id = ?').get(id);
  try {
    assert.equal(st().status, 'REVIEW');
    let r = await call('POST', '/offer/1/approve', {});
    assert.match(decodeURIComponent(r.location), /err=Préparez la candidature/);
    r = await call('POST', '/offer/1/prepare', {});
    assert.equal(st().status, 'READY');
    assert.ok(st().cv_used, 'un CV est choisi');
    r = await call('POST', '/offer/1/approve', {});
    assert.equal(st().status, 'READY', 'la fiche renvoie vers « À valider », elle n’approuve plus elle-même');
    assert.match(r.location, /^\/a-valider\?id=1/);
    approve({ ...ctx, requireLetter: false }, 1);
    assert.equal(st().status, 'APPROVED');
    // modification après approbation → approbation retirée
    r = await call('POST', '/offer/1/edit', { cover_letter: 'Bonjour, ma lettre.', email_subject: 'Objet', email_body: 'Corps', notes: 'n', cv_resume_id: String(st().cv_resume_id) });
    assert.equal(st().status, 'READY');
    assert.match(decodeURIComponent(r.location), /approbation a été retirée/);
    const page = (await call('GET', '/offer/1')).text;
    assert.ok(page.includes('Bonjour, ma lettre.'));
    // « marquer envoyée » exige l'approbation
    r = await call('POST', '/offer/1/applied', {});
    assert.match(decodeURIComponent(r.location), /err=Transition interdite : « Prête » → « Envoyée »/);
    approve({ ...ctx, requireLetter: false }, 1);
    r = await call('POST', '/offer/1/applied', {});
    assert.equal(st().status, 'APPLIED');
    assert.ok(ctx.db.prepare('SELECT applied_at FROM applications WHERE job_id = 1').get().applied_at);
    r = await call('POST', '/offer/1/edit', { cover_letter: 'x' });
    assert.match(decodeURIComponent(r.location), /déjà envoyée/);
    // écarter / rouvrir sur l'autre offre
    await call('POST', '/offer/2/dismiss', {});
    assert.equal(st(2).status, 'CLOSED');
    await call('POST', '/offer/2/reopen', {});
    assert.equal(st(2).status, 'REVIEW');
    const dash = (await call('GET', '/')).text;
    assert.match(dash, /1 candidature envoyée sur \d+/);
  } finally { close(); }
});

test('lettre : affirmations non vérifiables signalées à l’édition', async () => {
  const { call, close } = await boot();
  try {
    await call('POST', '/offer/1/prepare', {});
    const r = await call('POST', '/offer/1/edit', { cover_letter: 'J’ai triplé les ventes chez Google en 2012.' });
    assert.match(decodeURIComponent(r.location), /err=.*Google/);
    const edit = await call('GET', '/offer/1/edit');
    assert.match(edit.text, /À vérifier dans la lettre/);
  } finally { close(); }
});

test('CV : PDF servi en ligne, page de consultation, 404 propre', async () => {
  const { call, close } = await boot();
  try {
    const pdf = await call('GET', '/resume/1.pdf');
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.ok(pdf.text.startsWith('%PDF'));
    const old = await call('GET', '/resume/1');
    assert.deepEqual([old.status, old.headers.get('location')], [302, '/documents/cv/1'], 'une seule page par CV');
    assert.equal((await call('GET', '/documents/cv/1')).status, 200);
    assert.equal((await call('GET', '/resume/999.pdf')).status, 404);
    assert.equal((await call('GET', '/offer/999')).status, 404);
  } finally { close(); }
});

test('postuler : jamais de soumission automatique de formulaire ; e-mail seulement si adresse publiée et envoi configuré', async () => {
  const { call, close } = await boot();
  try {
    let page = (await call('GET', '/offer/1/apply')).text;
    assert.match(page, /jamais de formulaire/);
    assert.doesNotMatch(page, /Envoyer la candidature par e-mail/);
    page = (await call('GET', '/offer/2/apply')).text;
    assert.match(page, /rh@acme\.fr/);
    assert.doesNotMatch(page, /Envoyer la candidature par e-mail/, 'pas de bouton sans transport configuré / sans approbation');
  } finally { close(); }
});
