import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { normalizeSearch, applyEnvOverrides } from '../src/search-config.js';
import { acceptOffer } from '../src/sources/index.js';
import { createFranceTravailSource } from '../src/sources/francetravail.js';
import { createMailer } from '../src/mail/index.js';
import { parseWebDate, parseRowText, senderOf, toGraphMessage, createWebReader, checkWebSession, connectWebSession, webConnected, forgetWebSession, looksLikeLogin, WebSessionError, diagnoseWeb } from '../src/mail/outlook-web.js';
import { openDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { createLlm } from '../src/llm/client.js';
import { saveOffer } from '../src/db/jobs.js';
import { seededCtx, offerBase, tmpDir, withLetterModel } from './helpers.js';

const CHROME = '/opt/pw-browsers/chromium';
const hasChrome = fs.existsSync(CHROME) || Boolean(process.env.OUTLOOK_WEB_BROWSER_PATH);
const chromePath = process.env.OUTLOOK_WEB_BROWSER_PATH || CHROME;
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const H = 3600_000;

// ── périodes ────────────────────────────────────────────────────────────────────────────────────────────────────

test('sources : la période en heures est transmise à France Travail', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(String(url));
    if (/access_token/.test(url)) return new Response(JSON.stringify({ access_token: 'T', expires_in: 1500 }), { status: 200 });
    return new Response(null, { status: 204 });
  };
  const now = () => new Date('2026-10-08T12:00:00Z');
  const search = normalizeSearch({ maxAgeHours: 48, targets: [{ id: 'c', enabled: true, titles: ['x'], keywords: ['communication'] }], location: { home: 'Suresnes', maxDistanceKm: 25 } });
  await createFranceTravailSource({ ft: { clientId: 'i', clientSecret: 's' }, search }, { fetchImpl, now, sleep: async () => {} }).fetch(search, {});
  const q = urls.find((u) => /offres\/search/.test(u));
  assert.match(decodeURIComponent(q), /minCreationDate=2026-10-06T12:00:00Z/);
});

// ── postuler aux offres récentes ───────────────────────────────────────────────────────────────────────────────
function addOffer(app, { id, hoursAgo, score, email = null, company }) {
  const published = new Date(app.fixedNow.getTime() - hoursAgo * H).toISOString();
  const r = saveOffer(app.db, offerBase({ sourceId: id, url: `https://example.org/o/${id}`, title: `Chargé de communication ${id}`, company, location: '92 - SURESNES', contactEmail: email, publishedAt: published, description: 'Poste de chargé de communication interne et externe : newsletter, intranet, réseaux sociaux. CDI.' }));
  app.db.prepare('UPDATE job_offers SET match_score = ? WHERE id = ?').run(score, r.id);
  app.db.prepare("UPDATE applications SET match_score = ?, status = 'REVIEW' WHERE job_id = ?").run(score, r.id);
  return r.id;
}

// ── lecture d'Outlook Web par navigateur piloté ────────────────────────────────────────────────────────────────
test('Outlook Web : dates, lignes, expéditeurs et format Graph', () => {
  assert.equal(parseWebDate('mer. 08/10/2026 10:32'), '2026-10-08T10:32:00.000Z');
  assert.equal(parseWebDate('10/08/2026 10:32 PM', { order: 'mdy' }), '2026-10-08T22:32:00.000Z');
  assert.equal(parseWebDate('2026-10-08T09:05:00'), '2026-10-08T09:05:00.000Z');
  assert.equal(parseWebDate('10:32', { now: new Date('2026-10-08T00:00:00Z') }), '2026-10-08T10:32:00.000Z');
  assert.equal(parseWebDate('bonjour'), null);
  assert.deepEqual(parseRowText('Indeed\nNouvelles offres\nBonjour, voici\n10:32'), { sender: 'Indeed', subject: 'Nouvelles offres', preview: 'Bonjour, voici', when: '10:32' });
  assert.deepEqual(senderOf(['rien', 'Indeed <NoReply@Indeed.com>']), { address: 'noreply@indeed.com', name: 'Indeed' });
  assert.equal(senderOf(['rien']).address, null);
  const m = toGraphMessage({ convid: 'c1', subject: 'S', senderName: 'N', address: 'a@b.example', receivedAt: '2026-10-08T10:00:00.000Z', html: '<p>x</p>' });
  assert.deepEqual([m.subject, m.from.emailAddress.address, m.body.contentType], ['S', 'a@b.example', 'html']);
  assert.match(m.id, /^web:c1:[0-9a-f]{12}$/);
  assert.equal(toGraphMessage({ convid: 'c1', subject: 'S', address: 'a@b.example', receivedAt: 'x' }).id, toGraphMessage({ convid: 'c1', subject: 'S', address: 'a@b.example', receivedAt: 'x' }).id, 'identifiant stable (dédoublonnage)');
  assert.equal(looksLikeLogin('https://login.live.com/ppsecure/post.srf'), true);
  assert.equal(looksLikeLogin('https://outlook.live.com/mail/0/inbox'), false);
});

const INBOX_HTML = `<!doctype html><html><body>
<div role="listbox" aria-label="Liste des messages">
  <div role="option" data-convid="c1" tabindex="0" onclick="show(1)"><div>Indeed</div><div>3 nouvelles offres : Chargé de communication</div><div>Aperçu offres</div><div>10:32</div></div>
  <div role="option" data-convid="c2" tabindex="0" onclick="show(2)"><div>Acme RH</div><div>Votre candidature</div><div>Nous avons bien reçu</div><div>08:10</div></div>
</div>
<div id="ReadingPaneContainerId">
  <div role="heading" aria-level="2" id="subj"></div>
  <span id="from" title=""></span><span id="date" title=""></span>
  <div role="document" aria-label="Corps du message" id="body"><p>Sélectionnez un message</p></div>
</div>
<script>
const M = {
  1: { s: '3 nouvelles offres : Chargé de communication', f: 'Indeed <noreply@indeed.com>', d: 'mer. 08/10/2026 10:32', b: '<p>Offres pour vous</p><a href="https://fr.indeed.com/viewjob?jk=abc123def456">Chargé de communication H/F</a><p>Acme · Suresnes (92)</p>' },
  2: { s: 'Votre candidature', f: 'Acme RH <rh@acme.example>', d: 'mer. 08/10/2026 08:10', b: '<p>Nous avons bien reçu votre candidature.</p>' },
};
function show(i) { const m = M[i]; subj.innerText = m.s; from.title = m.f; from.textContent = m.f; date.title = m.d; date.textContent = m.d; body.innerHTML = m.b; }
</script></body></html>`;

async function mockServer() {
  const hits = { inbox: 0 };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/inbox')) { hits.inbox++; res.setHeader('content-type', 'text/html; charset=utf-8'); return res.end(INBOX_HTML); }
    if (req.url.startsWith('/expired')) { res.statusCode = 302; res.setHeader('location', '/login?next=1'); return res.end(); }
    if (req.url.startsWith('/login')) { res.setHeader('content-type', 'text/html'); return res.end('<html><body><h1>Connexion</h1></body></html>'); }
    res.statusCode = 404; res.end();
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { hits, base: `http://127.0.0.1:${server.address().port}`, close: () => server.close() };
}
const webConfig = (extra = {}) => buildConfig({ DATA_DIR: tmpDir(), OUTLOOK_WEB_BROWSER_PATH: chromePath, OUTLOOK_WEB_MAX_MESSAGES: '10', ...extra });
const slow = { delayMs: 10 };

test('Outlook Web (navigateur réel, page simulée) : lecture, format Graph, cache, envoi simulé', { skip: !hasChrome && 'aucun navigateur disponible' }, async () => {
  const srv = await mockServer();
  try {
    const config = webConfig({ OUTLOOK_WEB_URL: `${srv.base}/inbox`, MAIL_TRANSPORT: 'browser' });
    const reader = createWebReader(config, { ...slow, now: () => new Date('2026-10-08T12:00:00Z') });
    const res = await reader.get('/me/mailFolders/inbox/messages?$top=50&$filter=' + encodeURIComponent('receivedDateTime ge 2026-10-01T00:00:00.000Z'));
    assert.equal(res.value.length, 2);
    const [m1, m2] = res.value;
    assert.deepEqual([m1.subject, m1.from.emailAddress.address, m1.receivedDateTime], ['3 nouvelles offres : Chargé de communication', 'noreply@indeed.com', '2026-10-08T10:32:00.000Z']);
    assert.match(m1.body.content, /viewjob\?jk=abc123def456/);
    assert.equal(m2.from.emailAddress.address, 'rh@acme.example');
    // cache : un seul passage du navigateur pour des lectures rapprochées
    await reader.get('/me/mailFolders/inbox/messages?$top=10');
    assert.equal(srv.hits.inbox, 1);
    // filtre de date
    assert.equal((await reader.get('/me/mailFolders/inbox/messages?$filter=' + encodeURIComponent('receivedDateTime ge 2026-10-08T09:00:00.000Z'))).value.length, 1);
    await assert.rejects(() => reader.get('/me/sendMail'), /non prise en charge/);
    const mailer = createMailer(config);
    assert.deepEqual([mailer.kind, mailer.real], ['browser', false]);
    // l'envoi reste une simulation
    const sent = await mailer.send({ to: 'rh@acme.example', subject: 'Candidature', text: 'x' });
    assert.equal(sent.real, false);
    assert.ok(fs.readdirSync(config.outboxDir).some((f) => f.endsWith('.eml')));
  } finally { srv.close(); }
});

test('Outlook Web : session expirée → arrêt net (aucun contournement) ; test de session ; oubli de session', { skip: !hasChrome && 'aucun navigateur disponible' }, async () => {
  const srv = await mockServer();
  try {
    const expired = webConfig({ OUTLOOK_WEB_URL: `${srv.base}/expired` });
    await assert.rejects(() => createWebReader(expired, slow).get('/me/mailFolders/inbox/messages'), (e) => e instanceof WebSessionError && /reconnectez-vous/.test(e.message));
    await assert.rejects(() => checkWebSession(expired), WebSessionError);
    assert.equal(webConnected(expired), false);
    const ok = webConfig({ OUTLOOK_WEB_URL: `${srv.base}/inbox` });
    const r = await checkWebSession(ok);
    assert.deepEqual([r.connected, r.visible], [true, 2]);
    assert.equal(webConnected(ok), true);
    const diag = await diagnoseWeb(ok);
    assert.equal(diag.rowCount, 2);
    assert.ok(!JSON.stringify(diag).includes('Indeed'), 'le diagnostic ne contient aucun contenu d’e-mail');
    forgetWebSession(ok);
    assert.equal(webConnected(ok), false);
    const c2 = webConfig({ OUTLOOK_WEB_URL: `${srv.base}/inbox` });
    assert.equal((await connectWebSession(c2, { headless: true, timeoutMs: 15000 })).connected, true);
    assert.equal(webConnected(c2), true);
    assert.equal((fs.statSync(path.join(c2.dataDir, 'outlook-web', 'session.json')).mode & 0o777).toString(8), '600');
  } finally { srv.close(); }
});

test('Outlook Web : aucun navigateur installé → message clair', async () => {
  const config = buildConfig({ DATA_DIR: tmpDir(), OUTLOOK_WEB_BROWSER_PATH: '/inexistant/chrome' });
  await assert.rejects(() => checkWebSession(config), /Aucun navigateur compatible/);
});

test('sécurité de la lecture Outlook Web : aucun envoi, aucun clic hors de la liste, aucune option de dissimulation', () => {
  const src = fs.readFileSync('src/mail/outlook-web.js', 'utf8');
  assert.ok(!/AutomationControlled|enable-automation|stealth|webdriver|setUserAgent|userAgent|fill\(|type\(|keyboard|\.press\(/.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')), 'pas de saisie, pas de dissimulation');
  assert.match(src, /LECTURE SEULE/);
});
