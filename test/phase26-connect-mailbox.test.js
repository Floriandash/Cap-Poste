import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { APP_PASSWORD, APP_PASSWORD_NOTE, BROWSER_READERS, METHODS } from '../src/mail/accounts/connect.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { makeCtx, tmpDir, locationOf } from './helpers.js';

const eml = (subject) => `From: rh@entreprise.example\r\nTo: moi@example.org\r\nSubject: ${subject}\r\nMessage-ID: <${subject}@entreprise.example>\r\nDate: ${new Date().toUTCString()}\r\n\r\nBonjour`;
function fakeImap({ messages = 1 } = {}) {
  const log = { opts: [] };
  const factory = (opts) => {
    log.opts.push(opts);
    return { on() {}, get mailbox() { return { exists: messages, uidValidity: 1n }; }, async connect() {}, async getMailboxLock() { return { release() {} }; }, async logout() {} };
  };
  return { factory, log };
}

test('méthodes : navigateur puis IMAP avec mot de passe d’application, sans OAuth ni proxy ; lecture par navigateur seulement pour Outlook', () => {
  assert.deepEqual(METHODS.map((m) => m.id), ['browser', 'app-password']);
  assert.deepEqual(BROWSER_READERS, ['outlook']);
  assert.match(APP_PASSWORD_NOTE, /différent du code de la validation en 2 étapes/);
  assert.match(APP_PASSWORD_NOTE, /jamais le demande|ne demande jamais/);
  for (const id of ['gmail', 'outlook', 'yahoo']) {
    assert.equal(APP_PASSWORD[id].available, true);
    assert.ok(APP_PASSWORD[id].url.startsWith('https://') && APP_PASSWORD[id].steps.length >= 2, id);
  }
  assert.match(APP_PASSWORD.gmail.url, /apppasswords/);
  assert.equal(APP_PASSWORD.proton.available, false, 'Proton : alternative claire (Bridge)');
  assert.match(APP_PASSWORD.proton.alternative, /Bridge/);
  assert.match(APP_PASSWORD.outlook.alternative, /navigateur/);
  assert.ok(!JSON.stringify(APP_PASSWORD).match(/OAuth|oauth2-proxy/), 'plus de renvoi vers OAuth ni vers le proxy');
});

async function webApp({ imapClientFactory, mailingExtra = {} } = {}) {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { imapClientFactory, resolveMx: async () => [], passphrase: 'phrase-test', env: { DATA_DIR: ctx.dir }, envFile: path.join(ctx.dir, '.env'), ...mailingExtra } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r));
  return { ctx, srv, post, loc, get: (p) => fetch(`${srv.url}${p}`, { redirect: 'manual' }) };
}

test('web « Connecter ma messagerie » : deux méthodes dans l’ordre, aide adaptée au fournisseur (Gmail, Outlook, Yahoo), webmail officiel', async () => {
  const w = await webApp();
  try {
    const page = await (await w.get('/messagerie')).text();
    const i1 = page.indexOf('<h2>Avec votre navigateur');
    const i2 = page.indexOf('<b>Avec un mot de passe d’application');
    assert.ok(i1 > 0 && i2 > i1, 'ordre des méthodes');
    assert.ok(!/oauth/i.test(page.replace(/sans OAuth/g, '')), 'aucune trace d’OAuth ni du proxy dans la page');
    assert.ok(!page.includes('3. '), 'pas de 3e méthode');
    assert.match(page, /lecture seule/i);
    assert.match(page, /Ouvrir le webmail et me connecter/);
    for (const [prov, url] of [['gmail', 'myaccount.google.com/apppasswords'], ['outlook', 'account.microsoft.com/security'], ['yahoo', 'login.yahoo.com/account/security']]) {
      const p = await (await w.get(`/messagerie?address=a@${prov}.com&provider=${prov}`)).text();
      assert.ok(p.includes(url), prov);
      assert.match(p, /différent du code de la validation en 2 étapes/);
      assert.match(p, /action="\/comptes\/imap\/save"/);
      assert.match(p, /jamais votre mot de passe principal/);
    }
    // webmail sans lecture automatique vérifiée : dit clairement ce qui n'existe pas
    const y = await (await w.get('/messagerie?address=a@yahoo.com&provider=yahoo')).text();
    assert.match(y, /n'est disponible que pour <b>Outlook \/ Hotmail<\/b>/);
    assert.match(y, /href="https:\/\/mail\.yahoo\.com"/);
    assert.ok(!y.includes('Ouvrir le webmail et me connecter'), 'pas de bouton fictif pour Yahoo');
    // Proton : pas de mot de passe d'application → alternative
    assert.match(await (await w.get('/messagerie?provider=proton')).text(), /Proton Bridge/);
    // détection
    assert.match(w.loc(await w.post('/messagerie/detect', { address: 'jeanne@free.fr' })), /\/messagerie\?address=jeanne@free\.fr&provider=free/);
    assert.match(w.loc(await w.post('/messagerie/detect', { address: 'nope' })), /Adresse e-mail invalide/);
    assert.equal((await fetch(`${w.srv.url}/messagerie/navigateur/connecter`, { method: 'POST', body: '' })).status, 403, 'CSRF');
  } finally {
    w.srv.server.close();
  }
});

test('web : méthode 1 — le navigateur s’ouvre en arrière-plan, la page suit l’état, la lecture est activée à la fin', async () => {
  let release;
  const gate = new Promise((r) => (release = r));
  const calls = [];
  const w = await webApp({ mailingExtra: { webConnect: async (cfg, o) => { calls.push(o.playwright); await gate; fs.mkdirSync(path.join(cfg.dataDir, 'outlook-web', 'profile'), { recursive: true }); fs.writeFileSync(path.join(cfg.dataDir, 'outlook-web', 'session.json'), '{}'); }, playwright: 'pw-test' } });
  try {
    assert.match(w.loc(await w.post('/messagerie/navigateur/connecter')), /Fenêtre de connexion ouverte/);
    assert.match(w.loc(await w.post('/messagerie/navigateur/connecter')), /déjà en cours/);
    assert.match(await (await w.get('/messagerie')).text(), /Fenêtre de connexion ouverte/);
    release();
    await new Promise((r) => setTimeout(r, 60));
    assert.deepEqual(calls, ['pw-test']);
    assert.equal(w.ctx.config.mail.transport === 'browser' || /MAIL_TRANSPORT=browser/.test(fs.readFileSync(path.join(w.ctx.dir, '.env'), 'utf8')), true, 'lecture activée');
    assert.match(w.loc(await w.post('/messagerie/navigateur/oublier')), /Session du navigateur oubliée/);
    assert.ok(!fs.existsSync(path.join(w.ctx.dir, 'outlook-web')));
  } finally {
    release();
    w.srv.server.close();
  }
});

