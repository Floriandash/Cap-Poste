import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { createVault, reencryptVault } from '../src/mail/accounts/vault.js';
import { createAccountRegistry } from '../src/mail/accounts/registry.js';
import { PROVIDERS, detectProvider, providerForEmail, providerIds } from '../src/mail/accounts/providers.js';
import { createAccountHub } from '../src/mail/accounts/hub.js';
import { fingerprintOf, makeMessage, fromGraphMessage } from '../src/mail/accounts/normalize.js';
import { tmpDir, locationOf } from './helpers.js';

const SECRET = 'mot-de-passe-appli-synthetique';
const b64u = (s) => Buffer.from(s).toString('base64url');
const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'content-type': 'application/json' } });

test('coffre : secrets chiffrés (rien de lisible dans le fichier), droits 0600, clé locale ou phrase, mauvaise phrase refusée, rechiffrement', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'mail-vault.json');
  const v = createVault({ file, passphrase: '' });
  v.set('pwd:1', { password: SECRET });
  assert.equal(v.protection, 'keyfile');
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes(SECRET) && !raw.includes('pwd:1'), 'rien de lisible');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(fs.statSync(path.join(dir, '.vault-key')).mode & 0o777, 0o600);
  assert.equal(createVault({ file, passphrase: '' }).get('pwd:1').password, SECRET, 'relu avec la clé locale');
  // phrase de chiffrement : le coffre créé avec la clé locale n'est plus lisible sans migration
  assert.throws(() => createVault({ file, passphrase: 'autre' }).get('pwd:1'));
  assert.equal(reencryptVault({ file, keyFile: path.join(dir, '.vault-key'), from: '', to: 'ma-phrase' }), 1);
  assert.equal(createVault({ file, passphrase: 'ma-phrase' }).get('pwd:1').password, SECRET);
  assert.ok(!fs.existsSync(path.join(dir, '.vault-key')), 'clé locale supprimée une fois la phrase en place');
  assert.throws(() => createVault({ file, passphrase: 'fausse' }).get('pwd:1'));
  const p = createVault({ file, passphrase: 'ma-phrase' });
  p.update('pwd:1', { user: 'u' });
  assert.deepEqual(p.get('pwd:1'), { password: SECRET, user: 'u' });
  assert.equal(p.delete('pwd:1'), true);
  assert.deepEqual(p.ids(), []);
  p.set('a', { x: 1 });
  p.destroy();
  assert.ok(!fs.existsSync(file));
});

test('registre des comptes : aucun secret, droits 0600, ajout / mise à jour / suppression', () => {
  const file = path.join(tmpDir(), 'mail-accounts.json');
  const r = createAccountRegistry({ file });
  const a = r.add({ address: 'Jeanne@Gmail.com', provider: 'gmail', method: 'oauth', password: SECRET, refresh_token: 'RT-SECRET' });
  assert.match(a.id, /^acc_/);
  const raw = fs.readFileSync(file, 'utf8');
  assert.ok(!raw.includes(SECRET) && !raw.includes('RT-SECRET'), 'champs inconnus (secrets) jamais écrits');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.equal(r.find('jeanne@gmail.com').id, a.id);
  r.update(a.id, { enabled: false, id: 'autre' });
  assert.equal(r.get(a.id).enabled, false);
  assert.equal(r.remove(a.id), true);
  assert.equal(r.list().length, 0);
});

test('fournisseurs : détection par domaine et par MX, catalogue complet (guide, réglages, état de validation)', async () => {
  assert.equal(providerForEmail('a@gmail.com'), 'gmail');
  assert.equal(providerForEmail('a@free.fr'), 'free');
  assert.equal(providerForEmail('a@orange.fr'), 'orange');
  assert.equal(providerForEmail('a@proton.me'), 'proton');
  assert.equal(providerForEmail('a@yahoo.fr'), 'yahoo');
  assert.equal(providerForEmail('a@inconnu.example'), null);
  assert.deepEqual(await detectProvider('a@gmail.com'), { provider: 'gmail', via: 'domain' });
  const mx = (...hosts) => async () => hosts.map((exchange, i) => ({ exchange, priority: i }));
  assert.equal((await detectProvider('a@mon-entreprise.fr', { resolveMx: mx('aspmx.l.google.com') })).provider, 'gmail');
  assert.equal((await detectProvider('a@mon-domaine.fr', { resolveMx: mx('mail.protonmail.ch') })).provider, 'proton');
  assert.equal((await detectProvider('a@pro.fr', { resolveMx: mx('pro-fr.mail.protection.outlook.com') })).hint, 'microsoft365');
  assert.equal((await detectProvider('a@zzz.fr', { resolveMx: mx('mx.exemple.net') })).provider, null);
  assert.equal((await detectProvider('a@zzz.fr', { resolveMx: async () => { throw new Error('ENOTFOUND'); } })).provider, null);
  for (const id of providerIds()) {
    const p = PROVIDERS[id];
    assert.ok(p.label && p.guide.length && p.validated && p.methods.length, id);
    assert.ok(p.imap, `${id} : réglages IMAP`);
    assert.ok(['ssl', 'starttls'].includes(p.imap.security), `${id} : jamais en clair`);
  }
  assert.deepEqual(PROVIDERS.proton.imap, { host: '127.0.0.1', port: 1143, security: 'starttls' });
  assert.deepEqual(PROVIDERS.gmail.methods, ['imap']);
  assert.ok(Object.values(PROVIDERS).every((p) => p.oauth === undefined), 'plus aucune connexion OAuth');
});

// ── Gmail ───────────────────────────────────────────────────────────────────────────────────────────────────────

// ── IMAP ────────────────────────────────────────────────────────────────────────────────────────────────────────
const eml = (subject, date, from = 'rh@entreprise.example', id = subject) => Buffer.from(`From: RH <${from}>\r\nTo: jeanne@example.org\r\nSubject: ${subject}\r\nDate: ${date}\r\nMessage-ID: <${id.replace(/\W/g, '')}@x>\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nBonjour, suite à votre candidature.\r\n`);

function fakeImapServer({ validity = 7, messages = [], failAuth = false } = {}) {
  const log = { opts: null, locks: [], searches: [], fetched: [], ops: [] };
  const state = { validity, messages };
  const factory = (opts) => {
    log.opts = opts;
    return {
      on() {},
      get mailbox() {
        return { exists: state.messages.length, uidValidity: BigInt(state.validity) };
      },
      async connect() {
        if (failAuth) throw Object.assign(new Error('Command failed'), { authenticationFailed: true });
        log.ops.push('connect');
      },
      async getMailboxLock(name, o) { log.locks.push([name, o]); return { release() {} }; },
      async search(q) {
        log.searches.push(q);
        if (q.uid) { const lo = Number(String(q.uid).split(':')[0]); return state.messages.filter((m) => m.uid >= lo).map((m) => m.uid); }
        return state.messages.filter((m) => !q.since || m.date >= q.since).map((m) => m.uid);
      },
      async fetchOne(uid) { log.fetched.push(Number(uid)); return { source: state.messages.find((m) => m.uid === Number(uid))?.source }; },
      async logout() { log.ops.push('logout'); },
    };
  };
  return { factory, log, state };
}
const msg = (uid, subject, date = new Date()) => ({ uid, date, source: eml(subject, date.toUTCString(), 'rh@entreprise.example', `${subject}${uid}`) });

test('IMAP : compte créé avec mot de passe dans le coffre seulement ; lecture seule, SSL/TLS ou STARTTLS jamais en clair', async () => {
  const dir = tmpDir();
  const srv = fakeImapServer({ messages: [msg(1, 'Bonjour')] });
  const hub = createAccountHub(buildConfig({ DATA_DIR: dir }), { imapClientFactory: srv.factory, passphrase: '' });
  assert.throws(() => hub.addImap({ address: 'a@orange.fr', provider: 'orange', password: '' }), /requis/);
  assert.throws(() => hub.addImap({ address: 'a@x.fr', provider: 'custom', host: 'imap.x.fr', security: 'none', password: 'p' }), /jamais en clair/);
  const a = hub.addImap({ address: 'jeanne@orange.fr', provider: 'orange', password: SECRET });
  assert.deepEqual(a.imap, { host: 'imap.orange.fr', port: 993, security: 'ssl' });
  const files = fs.readdirSync(dir).filter((f) => !f.startsWith('.')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
  assert.ok(!files.includes(SECRET), 'mot de passe jamais en clair');
  assert.equal(hub.protection, 'keyfile');
  const t = await hub.test(a.id);
  assert.equal(t.messages, 1);
  assert.deepEqual(srv.log.locks.at(-1), ['INBOX', { readOnly: true }]);
  assert.deepEqual([srv.log.opts.host, srv.log.opts.port, srv.log.opts.secure, srv.log.opts.auth.pass], ['imap.orange.fr', 993, true, SECRET]);
  assert.equal(srv.log.opts.tls, undefined, 'certificat vérifié hors Proton Bridge');
  const px = hub.addImap({ address: 'jeanne@proton.me', provider: 'proton', password: 'pw-bridge', user: 'jeanne@proton.me' });
  assert.deepEqual(px.imap, { host: '127.0.0.1', port: 1143, security: 'starttls' });
  await hub.test(px.id);
  assert.deepEqual([srv.log.opts.secure, srv.log.opts.doSTARTTLS], [false, true]);
  assert.deepEqual(srv.log.opts.tls, { rejectUnauthorized: false }, 'Proton Bridge : certificat local auto-signé');
  const bad = fakeImapServer({ failAuth: true });
  const hub2 = createAccountHub(buildConfig({ DATA_DIR: tmpDir() }), { imapClientFactory: bad.factory, passphrase: '' });
  const b = hub2.addImap({ address: 'jeanne@free.fr', provider: 'free', password: 'x' });
  await assert.rejects(() => hub2.test(b.id), /mot de passe d’application/);
  assert.match(hub2.get(b.id).lastError, /mot de passe/);
});

test('IMAP : synchronisation incrémentale par UID (UIDVALIDITY), anciens d’abord, aucun message sauté, reprise après changement de validité', async () => {
  const srv = fakeImapServer({ messages: [msg(1, 'A'), msg(2, 'B'), msg(3, 'C')] });
  const hub = createAccountHub(buildConfig({ DATA_DIR: tmpDir() }), { imapClientFactory: srv.factory, passphrase: '' });
  const a = hub.addImap({ address: 'jeanne@free.fr', provider: 'free', password: 'x' });
  const first = (await hub.fetchAll({ sinceDays: 30 }))[0];
  assert.equal(first.mode, 'full');
  assert.deepEqual(first.messages.map((m) => m.subject), ['A', 'B', 'C']);
  assert.match(first.messages[0].uid, new RegExp(`^imap:${a.id}:7:1$`));
  assert.deepEqual(hub.get(a.id).sync, { ...hub.get(a.id).sync, uidValidity: '7', lastUid: 3 });
  // aucun nouveau message : rien relu
  srv.log.fetched.length = 0;
  const none = (await hub.fetchAll({}))[0];
  assert.equal(none.mode, 'incremental');
  assert.equal(none.messages.length, 0);
  assert.deepEqual(srv.log.fetched, []);
  assert.deepEqual(srv.log.searches.at(-1), { uid: '4:*' });
  // 3 nouveaux messages avec un plafond de 2 : les plus anciens d'abord, le dernier au passage suivant
  srv.state.messages.push(msg(4, 'D'), msg(5, 'E'), msg(6, 'F'));
  const p1 = (await hub.fetchAll({ max: 2 }))[0];
  assert.deepEqual(p1.messages.map((m) => m.subject), ['D', 'E']);
  const p2 = (await hub.fetchAll({ max: 2 }))[0];
  assert.deepEqual(p2.messages.map((m) => m.subject), ['F']);
  // UIDVALIDITY a changé : nouvelle lecture par date
  srv.state.validity = 8;
  const re = (await hub.fetchAll({}))[0];
  assert.equal(re.mode, 'full');
  assert.equal(re.messages.length, 6);
  assert.equal(hub.get(a.id).sync.uidValidity, '8');
  // le point de reprise n'avance pas si la lecture échoue
  const before = JSON.stringify(hub.get(a.id).sync);
  srv.state.validity = 8;
  const broken = createAccountHub(buildConfig({ DATA_DIR: path.dirname(hub.vault.file) }), { imapClientFactory: fakeImapServer({ failAuth: true }).factory, passphrase: '' });
  const err = (await broken.fetchAll({}))[0];
  assert.ok(err.error);
  assert.equal(JSON.stringify(broken.get(a.id).sync), before);
  // réinitialisation de la synchronisation
  hub.resetSync(a.id);
  assert.deepEqual(hub.get(a.id).sync, {});
});

test('comptes désactivés ignorés, un compte en erreur n’empêche pas les autres, suppression des données de connexion', async () => {
  const good = fakeImapServer({ messages: [msg(1, 'Bonjour')] });
  const hub = createAccountHub(buildConfig({ DATA_DIR: tmpDir() }), { imapClientFactory: good.factory, passphrase: '' });
  const a = hub.addImap({ address: 'a@free.fr', provider: 'free', password: 'x' });
  const b = hub.addImap({ address: 'b@orange.fr', provider: 'orange', password: 'y' });
  hub.setEnabled(b.id, false);
  assert.equal((await hub.fetchAll({})).length, 1);
  hub.setEnabled(b.id, true);
  // b en échec (autre fabrique), a en succès
  let n = 0;
  const mixed = createAccountHub(buildConfig({ DATA_DIR: path.dirname(hub.vault.file) }), { imapClientFactory: (o) => (n++ === 0 ? fakeImapServer({ messages: [msg(2, 'Salut')] }).factory(o) : fakeImapServer({ failAuth: true }).factory(o)), passphrase: '' });
  const res = await mixed.fetchAll({});
  assert.equal(res.filter((r) => r.error).length, 1);
  assert.equal(res.filter((r) => !r.error && r.messages.length).length, 1);
  assert.deepEqual(await hub.remove(a.id), { removed: true, revoked: null });
  assert.equal(hub.vault.get(`pwd:${a.id}`), null);
  assert.equal(hub.vault.get(`pwd:${b.id}`).password, 'y');
});

test('message unique : empreinte stable (réponse / transfert / casse), conversion depuis Microsoft Graph, corps HTML sans balises', () => {
  const base = { from: 'RH@Entreprise.example', subject: 'Votre candidature', receivedAt: '2026-10-06T10:00:30Z', text: 'Bonjour  Jeanne,\nmerci' };
  assert.equal(fingerprintOf(base), fingerprintOf({ ...base, from: 'rh@entreprise.example', subject: 'RE: Votre candidature', receivedAt: '2026-10-06T10:00:59Z' }));
  assert.notEqual(fingerprintOf(base), fingerprintOf({ ...base, text: 'autre contenu' }));
  const g = fromGraphMessage({ id: 'X1', internetMessageId: '<abc@x>', subject: 'S', from: { emailAddress: { address: 'A@B.fr', name: 'A' } }, receivedDateTime: '2026-10-06T10:00:00Z', body: { contentType: 'html', content: '<p>Bonjour <b>vous</b></p>' } });
  assert.deepEqual([g.uid, g.messageId, g.from, g.text.trim()], ['graph:X1', 'abc@x', 'a@b.fr', 'Bonjour vous']);
  const m = makeMessage({ uid: 'u', accountId: 'a', provider: 'x', from: 'F@x.fr', html: '<p>Salut</p>', receivedAt: '2026-10-06T10:00:00Z' });
  assert.equal(m.text.trim(), 'Salut');
});

// ── interface web et terminal ──────────────────────────────────────────────────────────────────────────────────
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { makeCtx } from './helpers.js';

/** Contenu de tous les fichiers du dossier de données (hors sous-dossiers) : pour vérifier qu'un secret n'y figure jamais en clair. */
const dataText = (dir, { hidden = true } = {}) => fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && (hidden || !e.name.startsWith('.'))).map((e) => fs.readFileSync(path.join(dir, e.name), 'utf8')).join('\n');

async function webApp({ fetchImpl, imapClientFactory, resolveMx } = {}) {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { fetchImpl, imapClientFactory, resolveMx, passphrase: 'phrase-test', env: { DATA_DIR: ctx.dir }, envFile: path.join(ctx.dir, '.env') } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r));
  return { ctx, srv, post, loc, get: (p) => fetch(`${srv.url}${p}`, { redirect: 'manual' }), port: new URL(srv.url).port };
}

test('web « Comptes e-mail » : détection du fournisseur, formulaire IMAP guidé (Free), aucun secret dans les pages, échec = compte non enregistré', async () => {
  const good = fakeImapServer({ messages: [msg(1, 'Bonjour')] });
  const w = await webApp({ imapClientFactory: good.factory, resolveMx: async () => [] });
  try {
    const home = await (await w.get('/comptes')).text();
    assert.match(home, /Comptes e-mail/);
    assert.match(home, /Aucun compte connecté/);
    const d = await w.post('/comptes/detect', { address: 'jeanne@free.fr' });
    assert.match(w.loc(d), /\/comptes\/ajouter\?address=jeanne@free\.fr&provider=free&via=domain/);
    assert.match(w.loc(await w.post('/comptes/detect', { address: 'pas-une-adresse' })), /Adresse e-mail invalide/);
    const form = await (await w.get('/comptes/ajouter?address=jeanne%40free.fr&provider=free')).text();
    assert.match(form, /imap\.free\.fr:993/);
    assert.match(form, /name="password"/);
    assert.ok(!/Se connecter avec/.test(form), 'Free : IMAP seulement');
    const save = await w.post('/comptes/imap/save', { address: 'jeanne@free.fr', provider: 'free', password: SECRET });
    assert.match(w.loc(save), /Compte jeanne@free\.fr connecté : 1 message/);
    const after = await (await w.get('/comptes')).text();
    assert.match(after, /jeanne@free\.fr/);
    assert.ok(!after.includes(SECRET));
    assert.ok(!dataText(w.ctx.dir, { hidden: false }).includes(SECRET));
    const acc = JSON.parse(fs.readFileSync(path.join(w.ctx.dir, 'mail-accounts.json'), 'utf8')).accounts[0];
    assert.match(w.loc(await w.post(`/comptes/${acc.id}/test`)), /connexion OK, 1 message/);
    assert.match(w.loc(await w.post(`/comptes/${acc.id}/toggle`)), /désactivé/);
    assert.match(await (await w.get('/comptes')).text(), /<\/svg> désactivé/);
    assert.match(w.loc(await w.post(`/comptes/${acc.id}/resync`)), /réinitialisée/);
    assert.match(w.loc(await w.post(`/comptes/${acc.id}/delete`)), /secrets et état de synchronisation supprimés/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(w.ctx.dir, 'mail-accounts.json'), 'utf8')).accounts.length, 0);
    assert.match(w.loc(await w.post('/comptes/acc_inconnu/test')), /introuvable/);
    assert.equal((await fetch(`${w.srv.url}/comptes/detect`, { method: 'POST', body: '' })).status, 403, 'CSRF');
  } finally {
    w.srv.server.close();
  }
  const bad = await webApp({ imapClientFactory: fakeImapServer({ failAuth: true }).factory });
  try {
    const r = await bad.post('/comptes/imap/save', { address: 'jeanne@orange.fr', provider: 'orange', password: 'faux' });
    assert.match(bad.loc(r), /Connexion impossible : Identifiants refusés.*compte non enregistré/);
    assert.equal(JSON.parse(fs.readFileSync(path.join(bad.ctx.dir, 'mail-accounts.json'), 'utf8')).accounts.length, 0);
    assert.match(bad.loc(await bad.post('/comptes/imap/save', { address: 'x@y.fr', provider: 'custom', host: 'imap.y.fr', security: 'none', password: 'p' })), /jamais en clair/);
  } finally {
    bad.srv.server.close();
  }
});

test('défense : aucun module de comptes n’emploie de commande d’écriture IMAP / Gmail (envoi, suppression, déplacement, marquage)', () => {
  const dir = 'src/mail/accounts';
  const src = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  assert.ok(!/\.(messageDelete|messageMove|messageCopy|messageFlagsAdd|messageFlagsSet|messageFlagsRemove|append|mailboxCreate|mailboxDelete|mailboxRename)\(/.test(src), 'IMAP : lecture seule');
  assert.ok(!/(messages\/send|messages\/import|\/modify|\/trash|\/delete|batchModify|gmail\.send|gmail\.modify|gmail\.compose|mail\.google\.com\/['"])/.test(src.replace(/gmail\.readonly/g, '')), 'Gmail : lecture seule');
  assert.ok(!/method:\s*['"](PUT|PATCH|DELETE)['"]/.test(src));
});

// ── Microsoft : OAuth 2.0 + IMAP XOAUTH2 (Outlook.com, Hotmail, Microsoft 365) ─────────────────────────────────

// ── application OAuth partagée par le projet : connexion en un clic pour tous les utilisateurs ───────────────────

