import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import { setSetting } from '../src/sending/queue.js';
import { makeCtx, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { computerOnly, networkOf, phoneAddresses, phoneSettings } from '../src/phone/access.js';

const TS = () => ({ tailscale0: [{ family: 'IPv4', internal: false, address: '100.101.1.2' }] });
const HOST = 'mon-pc.exemple.ts.net'; // relais local de Tailscale : seule façon d'entrer par 127.0.0.1

async function boot({ enable = true, now } = {}) {
  const ctx = makeCtx();
  const srv = await startServer(ctx, { port: 0, phone: { port: 0, bind: '127.0.0.1', interfaces: TS, now } });
  if (enable) await ctx.phone.enable();
  const call = (path, { method = 'GET', body = null, cookie = '', host = HOST, headers = {} } = {}) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: ctx.phone.state().port, path, method, headers: { host, cookie, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0)', ...(body ? { 'content-type': 'application/x-www-form-urlencoded', 'content-length': Buffer.byteLength(body) } : {}), ...headers } }, (res) => {
      let t = ''; res.setEncoding('utf8'); res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, text: t, headers: res.headers }));
    });
    req.on('error', reject); req.end(body ?? undefined);
  });
  const pair = async () => { const { value } = ctx.phone.newCode(); const r = await call('/telephone/relier', { method: 'POST', body: `code=${value}` }); return { r, cookie: r.headers['set-cookie']?.[0].split(';')[0], code: value }; };
  const local = (p, init) => fetch(`${srv.url}${p}`, { redirect: 'manual', ...init });
  return { ctx, srv, call, pair, local, close: async () => { await ctx.phone.stop(); srv.server.close(); } };
}

test('réseaux : Tailscale et cet ordinateur seulement, le Wi-Fi de la maison et les adresses publiques sont refusés', () => {
  for (const [a, k] of [['127.0.0.1', 'local'], ['::1', 'local'], ['100.100.1.1', 'tailscale'], ['::ffff:100.64.0.1', 'tailscale'], ['::ffff:192.168.1.4', null], ['10.0.0.2', null], ['172.20.1.1', null], ['100.10.1.1', null], ['8.8.8.8', null], ['2001:db8::1', null], ['', null]]) assert.equal(networkOf(a), k, a);
  const ip = (address) => [{ family: 'IPv4', internal: false, address }];
  assert.deepEqual(phoneAddresses({ interfaces: { 'Wi-Fi': ip('192.168.1.20'), Tailscale: ip('100.101.1.2'), VPN: ip('81.2.3.4') } }).map((x) => x.address), ['100.101.1.2']);
});

const wifi = Object.values(os.networkInterfaces()).flat().find((i) => i && !i.internal && i.family === 'IPv4' && !networkOf(i.address))?.address;
test('une connexion directe par le réseau local est coupée avant toute lecture', { skip: !wifi }, async () => {
  const ctx = makeCtx();
  const srv = await startServer(ctx, { port: 0, phone: { port: 0, bind: '0.0.0.0', interfaces: TS } });
  try {
    await ctx.phone.enable();
    const get = (host) => new Promise((res, rej) => http.get({ host, port: ctx.phone.state().port, headers: { host: HOST }, agent: false }, (r) => { r.resume(); res(r.statusCode); }).on('error', rej));
    assert.equal(await get('127.0.0.1'), 401);
    await assert.rejects(get(wifi));
  } finally { await ctx.phone.stop(); srv.server.close(); }
});

test('ancien accès Wi-Fi : les appareils reliés sans chiffrement ne valent plus, et la page l’explique', async () => {
  const w = await boot({ enable: false });
  try {
    setSetting(w.ctx.db, 'phone_access', JSON.stringify({ enabled: true, scope: 'maison', devices: [{ id: 'a', name: 'iPhone', hash: 'x', createdAt: '2027-01-01', seenAt: '2027-01-01' }] }));
    assert.deepEqual(phoneSettings(w.ctx.db).devices, []);
    assert.match(await (await w.local('/reglages/telephone')).text(), /n’était pas chiffré/);
    await w.ctx.phone.enable();
    assert.equal(phoneSettings(w.ctx.db).wifiRetired, false);
  } finally { await w.close(); }
});

test('éteint par défaut : aucune écoute, aucun code ; l’ordinateur garde son contrôle d’adresse', async () => {
  const w = await boot({ enable: false });
  try {
    assert.equal(w.ctx.phone.state().listening, false);
    assert.throws(() => w.ctx.phone.newCode(), /Activez d’abord/);
    const page = await (await w.local('/reglages/telephone')).text();
    assert.match(page, /Activer l’accès téléphone/);
    assert.ok(!page.includes('class="qr"'));
    assert.match(await (await w.local('/reglages')).text(), /href="\/reglages\/telephone"/);
    const bad = await new Promise((res) => http.get({ host: '127.0.0.1', port: w.srv.port, path: '/', headers: { host: HOST } }, (r) => { r.resume(); res(r.statusCode); }));
    assert.equal(bad, 403, 'un nom extérieur reste refusé sur l’accès de l’ordinateur');
  } finally { await w.close(); }
});

test('appareil inconnu : ne voit que la saisie du code ; rien ne fuit, aucun formulaire accepté', async () => {
  const w = await boot();
  try {
    for (const p of ['/', '/all', '/profile', '/suivi.csv', '/static/app.js', '/telephone', '/resume/1.pdf']) {
      const r = await w.call(p);
      assert.equal(r.status, 401, p);
      assert.match(r.text, /Relier/); assert.ok(!r.text.includes('_csrf'), p);
    }
    assert.equal((await w.call('/static/style.css')).status, 200);
    assert.equal((await w.call('/swipe/1/ecarter', { method: 'POST', body: 'a=1' })).status, 401);
    assert.equal((await w.call('/', { cookie: 'appareil=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' })).status, 401);
    assert.equal((await w.call('/', { host: 'pirate.example' })).status, 403);
    assert.equal((await w.call('/', { host: '127.0.0.1' })).status, 403);
  } finally { await w.close(); }
});

test('appairage : bon code accepté, clé protégée, seule son empreinte est enregistrée, retrait immédiat', async () => {
  const w = await boot();
  try {
    const { r, cookie, code } = await w.pair();
    assert.equal(r.status, 303);
    assert.match(r.headers['set-cookie'][0], /HttpOnly/); assert.match(r.headers['set-cookie'][0], /SameSite=Lax/);
    const token = cookie.split('=')[1];
    const st = phoneSettings(w.ctx.db);
    assert.equal(st.devices[0].name, 'iPhone');
    assert.ok(!JSON.stringify(st).includes(token), 'la clé elle-même n’est pas enregistrée');
    const home = await w.call('/', { cookie });
    assert.equal(home.status, 200); assert.match(home.text, /<title>Accueil/); assert.match(home.text, /sur votre ordinateur/);
    assert.match(home.headers['content-security-policy'], /default-src 'none'/);
    assert.match((await w.call('/telephone', { cookie })).text, /écran d’accueil/);
    // l'application installée sur iPhone redemande le code : il ressert, puis s'épuise
    for (const s of [303, 303, 403]) assert.equal((await w.call('/telephone/relier', { method: 'POST', body: `code=${code.toLowerCase().replace('-', ' ')}` })).status, s);
    w.ctx.phone.remove(st.devices[0].id);
    assert.equal((await w.call('/', { cookie })).status, 401);
  } finally { await w.close(); }
});

test('code : expiré après 15 minutes, annulé après 8 erreurs ; appareil oublié après 90 jours', async () => {
  let t = Date.now();
  const w = await boot({ now: () => t });
  try {
    const { value } = w.ctx.phone.newCode();
    const send = (code) => w.call('/telephone/relier', { method: 'POST', body: `code=${code}` });
    for (let i = 0; i < 7; i++) assert.match((await send('ZZZZ-ZZZZ')).text, /Code incorrect/);
    assert.match((await send('ZZZZ-ZZZZ')).text, /annulé/);
    assert.match((await send(value)).text, /Aucun code en cours/);
    const { cookie } = await w.pair();
    const later = w.ctx.phone.newCode().value;
    t += 16 * 60_000;
    assert.equal((await send(later)).status, 403);
    assert.equal((await w.call('/', { cookie })).status, 200);
    t += 91 * 24 * 3600_000;
    assert.equal((await w.call('/', { cookie })).status, 401);
  } finally { await w.close(); }
});

test('réservé à l’ordinateur : comptes, clés, sauvegardes, système et réglage du téléphone', async () => {
  const w = await boot();
  try {
    const { cookie } = await w.pair();
    for (const p of ['/reglages/telephone', '/ia', '/IA', '/comptes', '/configuration', '/maj', '/reglages/experimental', '/extension/dossiers', '/profile/sauvegarde.zip', '/logs', '/ia/']) {
      const r = await w.call(p, { cookie });
      assert.equal(r.status, 403, p); assert.match(r.text, /sur l’ordinateur/);
    }
    assert.equal((await w.call('/reglages/telephone/code', { method: 'POST', body: 'a=1', cookie })).status, 403);
    assert.ok(!computerOnly('/profil-candidature') && !computerOnly('/profile') && !computerOnly('/iaa'));
    const hub = (await w.call('/reglages', { cookie })).text;
    const main = hub.slice(hub.indexOf('<main'));
    assert.ok(!main.includes('href="/comptes"') && !main.includes('href="/maj"'));
    assert.match(main, /href="\/telephone"/);
    // un relié reste soumis au jeton des formulaires
    assert.equal((await w.call('/taches/1/cocher', { method: 'POST', body: 'a=1', cookie })).status, 403);
  } finally { await w.close(); }
});

test('réglage sur l’ordinateur : activer affiche le code à scanner, éteindre coupe et délie tout', async () => {
  const w = await boot({ enable: false });
  try {
    const post = (p, body = '') => w.local(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `_csrf=${w.srv.csrfToken}&${body}` });
    await post('/reglages/telephone/activer');
    const page = await (await w.local('/reglages/telephone')).text();
    assert.match(page, /class="qr"/); assert.match(page, /http:\/\/100\.101\.1\.2:\d+/); assert.ok(page.includes(w.ctx.phone.code().value));
    const { cookie } = await w.pair();
    const { port } = w.ctx.phone.state();
    await post('/reglages/telephone/eteindre');
    assert.deepEqual([w.ctx.phone.state().listening, phoneSettings(w.ctx.db).devices.length], [false, 0]);
    await assert.rejects(new Promise((res, rej) => http.get({ host: '127.0.0.1', port, headers: { cookie, host: HOST } }, res).on('error', rej)));
  } finally { await w.close(); }
});

test('contrôle d’entrée : par le réseau de la maison, refusé même avec le bon nom', async () => {
  const w = await boot();
  try {
    const gate = w.ctx.phone.gate({ headers() {}, pairPage: () => 'code', computerPage: () => '' });
    const visit = async (localAddress, remoteAddress, host) => { let status = null; const res = { status(s) { status = s; return this; }, type() { return this; }, send() { return this; } }; await gate({ phone: true, method: 'GET', path: '/', query: {}, headers: { host }, socket: { localAddress, remoteAddress } }, res, () => {}); return status; };
    assert.equal(await visit('192.168.1.20', '192.168.1.30', '192.168.1.20:47823'), 403);
    assert.equal(await visit('192.168.1.20', '192.168.1.30', HOST), 403);
    assert.equal(await visit('100.101.1.2', '100.101.1.9', '100.101.1.2:47823'), 401);
    assert.equal(await visit('100.101.1.2', '100.101.1.9', HOST), 401);
    assert.equal(await visit('100.101.1.2', '8.8.8.8', '100.101.1.2:47823'), 403);
    assert.equal(await visit('100.101.1.2', '100.101.1.9', 'pirate.example'), 403);
  } finally { await w.close(); }
});

test('installation : icônes et polices servies par l’application, politique de sécurité inchangée ailleurs', async () => {
  const w = await boot({ enable: false });
  try {
    const m = await (await w.local('/manifest.webmanifest')).json();
    assert.equal(m.display, 'standalone');
    for (const i of m.icons) assert.equal((await w.local(i.src)).status, 200, i.src);
    const css = await (await w.local('/static/style.css')).text();
    const fonts = [...css.matchAll(/url\((\/static\/fonts\/[^)]+)\)/g)].map((x) => x[1]);
    assert.ok(fonts.length >= 1);
    for (const f of fonts) { const r = await w.local(f); assert.equal(r.status, 200, f); assert.equal(r.headers.get('content-type'), 'font/woff2'); }
    assert.equal((await w.local('/static/fonts/..%2f..%2fpackage.json')).status, 404);
    assert.ok(!/url\(['"]?https?:/.test(css), 'aucun service extérieur');
  } finally { await w.close(); }
});
