import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { createMailer } from '../src/mail/index.js';
import { PROVIDERS, providerForEmail, imapSettings, createImapReader, testImap, explainImapError } from '../src/mail/imap.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { makeCtx, tmpDir, locationOf } from './helpers.js';

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const SECRET = 'mdp-appli-synthetique-1234';
const raw = (subject, date, from = 'rh@entreprise.example') => Buffer.from(`From: RH <${from}>\r\nTo: jeanne@example.org\r\nSubject: ${subject}\r\nDate: ${date}\r\nMessage-ID: <${subject.length}-${date.length}@x>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBonjour, suite à votre candidature.\r\n`);

/** Faux serveur IMAP : enregistre ce qui est demandé (ouverture en lecture seule, aucune écriture). */
function fakeImap(messages = [], { failAuth = false } = {}) {
  const log = { opts: null, locks: [], ops: [] };
  const factory = (opts) => {
    log.opts = opts;
    return {
      on() {},
      mailbox: { exists: messages.length },
      async connect() {
        if (failAuth) throw Object.assign(new Error('Command failed'), { authenticationFailed: true });
        log.ops.push('connect');
      },
      async getMailboxLock(name, o) {
        log.locks.push([name, o]);
        return { release() {} };
      },
      async search() {
        log.ops.push('search');
        return messages.map((_, i) => i + 1);
      },
      async fetchOne(uid) {
        log.ops.push('fetch');
        return { source: messages[Number(uid) - 1] };
      },
      async logout() {
        log.ops.push('logout');
      },
    };
  };
  return { factory, log };
}

test('fournisseurs : reconnaissance par domaine, préréglages IMAP, Proton via Bridge', () => {
  assert.equal(providerForEmail('jeanne@gmail.com'), 'gmail');
  assert.equal(providerForEmail('jeanne@orange.fr'), 'orange');
  assert.equal(providerForEmail('jeanne@free.fr'), 'free');
  assert.equal(providerForEmail('jeanne@proton.me'), 'proton');
  assert.equal(providerForEmail('jeanne@hotmail.fr'), 'outlook');
  assert.equal(providerForEmail('jeanne@exemple-inconnu.fr'), null);
  const cfg = buildConfig({ DATA_DIR: tmpDir(), MAIL_TRANSPORT: 'imap', MAIL_IMAP_PROVIDER: 'proton', MAIL_IMAP_USER: 'u', MAIL_IMAP_PASSWORD: SECRET });
  const s = imapSettings(cfg);
  assert.deepEqual([s.host, s.port, s.secure, s.local], ['127.0.0.1', 1143, false, true]);
  assert.ok(Object.values(PROVIDERS).every((p) => p.help.length));
});

test('lecture IMAP : lecture seule (EXAMINE), messages convertis, filtrés par date, mot de passe jamais exposé', async () => {
  const f = fakeImap([raw('Votre candidature', 'Tue, 06 Oct 2026 10:00:00 +0000'), raw('Ancien message', 'Mon, 01 Jun 2026 10:00:00 +0000')]);
  const cfg = buildConfig({ DATA_DIR: tmpDir(), MAIL_TRANSPORT: 'imap', MAIL_IMAP_PROVIDER: 'gmail', MAIL_IMAP_USER: 'jeanne@gmail.com', MAIL_IMAP_PASSWORD: SECRET });
  const mailer = createMailer(cfg, { imapClientFactory: f.factory });
  assert.equal(mailer.kind, 'imap');
  assert.equal(mailer.real, false, 'envoi toujours simulé');
  const res = await mailer.graph.get(`/me/mailFolders/inbox/messages?$top=50&$filter=${encodeURIComponent('receivedDateTime ge 2026-09-01T00:00:00.000Z')}`);
  assert.deepEqual(res.value.map((m) => m.subject), ['Votre candidature']);
  assert.equal(res.value[0].from.emailAddress.address, 'rh@entreprise.example');
  assert.deepEqual(f.log.locks[0], ['INBOX', { readOnly: true }]);
  assert.equal(f.log.opts.host, 'imap.gmail.com');
  assert.equal(f.log.opts.secure, true);
  assert.equal(f.log.opts.tls, undefined, 'certificat vérifié hors Proton Bridge local');
  assert.ok(f.log.ops.every((o) => ['connect', 'search', 'fetch', 'logout'].includes(o)));
  await assert.rejects(() => mailer.graph.get('/me/messages/1'), /non prise en charge/);
  const src = fs.readFileSync('src/mail/imap.js', 'utf8');
  assert.ok(!/\.(messageDelete|messageMove|messageFlagsAdd|messageFlagsSet|append|mailboxCreate|mailboxDelete)\(/.test(src), 'aucune écriture');
});

test('IMAP : test de connexion et erreurs lisibles (identifiants refusés, Bridge éteint)', async () => {
  const cfg = buildConfig({ DATA_DIR: tmpDir(), MAIL_IMAP_PROVIDER: 'free', MAIL_IMAP_USER: 'u@free.fr', MAIL_IMAP_PASSWORD: SECRET });
  const ok = await testImap(cfg, { clientFactory: fakeImap([raw('a', 'Tue, 06 Oct 2026 10:00:00 +0000')]).factory });
  assert.equal(ok.messages, 1);
  await assert.rejects(() => testImap(cfg, { clientFactory: fakeImap([], { failAuth: true }).factory }), /mot de passe d’application/);
  assert.match(explainImapError(Object.assign(new Error('x'), { code: 'ECONNREFUSED' }), { local: true }), /Proton Bridge/);
  try {
    await testImap(cfg, { clientFactory: fakeImap([], { failAuth: true }).factory });
  } catch (e) {
    assert.ok(!e.message.includes(SECRET));
  }
  await assert.rejects(() => testImap(buildConfig({ DATA_DIR: tmpDir() })), /non configurée/);
});

test('page web « Mailing » : enregistrement, test, activation ; mot de passe écrit dans .env seulement, jamais dans une page', async () => {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir, MAIL_TRANSPORT: 'browser' });
  const root = tmpDir();
  fs.copyFileSync('.env.example', path.join(root, '.env.example'));
  const envFile = path.join(root, '.env');
  const f = fakeImap([raw('x', 'Tue, 06 Oct 2026 10:00:00 +0000')]);
  const env = { DATA_DIR: ctx.dir };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env, imapClientFactory: f.factory } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await (await fetch(`${srv.url}/comptes`)).text();
    assert.match(page, /Comptes e-mail/);
    assert.ok((await fetch(`${srv.url}/`)).ok);
    assert.equal((await fetch(`${srv.url}/mailing/imap/save`, { method: 'POST', body: '' })).status, 403, 'CSRF');
    let r = await post('/mailing/imap/save', { user: 'jeanne@gmail.com', password: SECRET });
    assert.match(decodeURIComponent(locationOf(r)), /Messagerie connectée et activée : 1 message/);
    const dotenv = fs.readFileSync(envFile, 'utf8');
    assert.match(dotenv, /MAIL_IMAP_PROVIDER=gmail/);
    assert.match(dotenv, /MAIL_TRANSPORT=imap/);
    assert.match(dotenv, new RegExp(`MAIL_IMAP_PASSWORD=.*${SECRET}`));
    assert.equal(ctx.mailer.kind, 'imap');
    const after = await (await fetch(`${srv.url}/comptes`)).text();
    assert.ok(!after.includes(SECRET));
    assert.match(after, /jeanne@gmail\.com/);
    assert.match(after, /Comptes e-mail/);
    r = await post('/mailing/imap/toggle');
    assert.equal(ctx.mailer.kind, 'file');
    r = await post('/mailing/imap/disconnect');
    assert.ok(!/^MAIL_IMAP_PASSWORD=.+/m.test(fs.readFileSync(envFile, 'utf8')));
    r = await post('/mailing/imap/save', { user: 'jeanne@gmail.com', password: '' });
    assert.match(decodeURIComponent(locationOf(r)), /obligatoire/);
  } finally {
    srv.server.close();
  }
});

// ── tableaux de bord : connexion mail et agrégateurs (terminal et web) ───────────────────────────────────────
import { aggregatorsSummary } from '../src/sources/catalog.js';

test('web : tableau de bord avec « Connexions », page Agrégateurs (clés, test, JobSpy avec confirmation), clés jamais affichées', async () => {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const root = tmpDir();
  fs.copyFileSync('.env.example', path.join(root, '.env.example'));
  const envFile = path.join(root, '.env');
  const searchPaths = { basePath: ctx.config.searchPaths.basePath, localPath: path.join(root, 'search.local.json') };
  ctx.config.searchPaths = searchPaths;
  const fetchImpl = async () => new Response(JSON.stringify({ results: [] }), { status: 200 });
  let jsState = { state: 'no-jobspy', python: 'python3', reason: 'JobSpy n’est pas installé' };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env: { DATA_DIR: ctx.dir } }, aggregators: { fetchImpl, jobspyDetect: () => jsState } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const msg = (r) => decodeURIComponent(locationOf(r));
  try {
    const home = await (await fetch(`${srv.url}/reglages`)).text();
    assert.match(home, /Connexions/);
    assert.match(home, /Comptes e-mail/);
    assert.match(home, /Sites d.emploi/);
    assert.match(home, /href="\/agregateurs"/);
    const page = await (await fetch(`${srv.url}/agregateurs`)).text();
    for (const n of ['France Travail', 'JobSpy', 'Flux RSS']) assert.match(page, new RegExp(n));
    assert.doesNotMatch(page, /Jooble/);
    assert.equal((await post('/agregateurs/jooble/save', { JOOBLE_API_KEY: 'x' })).status, 404, 'Jooble n’existe plus');
    assert.equal((await post('/agregateurs/inconnu/save')).status, 404);
    // JobSpy : non installé -> refus ; installé -> activé directement (la mise en garde LinkedIn reste affichée)
    assert.match(msg(await post('/agregateurs/jobspy', { s_jobspy: 'on', js_site_indeed: 'on' })), /pas installé/);
    jsState = { state: 'ready', python: 'python3', reason: null };
    assert.match(msg(await post('/agregateurs/jobspy', { s_jobspy: 'on', js_site_indeed: 'on' })), /JobSpy activé/);
    assert.equal(ctx.config.search.sources.jobspy.enabled, true);
    assert.match(msg(await post('/agregateurs/jobspy', { s_jobspy: 'on', js_site_indeed: 'on', js_site_linkedin: 'on' })), /enregistrés/);
    assert.deepEqual(ctx.config.search.sources.jobspy.sites, ['indeed', 'linkedin']);
    assert.match(msg(await post('/agregateurs/jobspy', { s_jobspy: 'on' })), /au moins un site/);
    assert.match(await (await fetch(`${srv.url}/reglages`)).text(), /2 en service/); // France Travail (site public) + JobSpy
    assert.match(msg(await post('/agregateurs/jobspy', {})), /JobSpy désactivé/);
    assert.equal((await fetch(`${srv.url}/agregateurs/francetravail/save`, { method: 'POST', body: '' })).status, 403, 'CSRF');
    assert.match(await (await fetch(`${srv.url}/comptes`)).text(), /Comptes e-mail/);
  } finally {
    srv.server.close();
  }
});
