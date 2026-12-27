import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { makeCtx, seededCtx, tmpDir } from './helpers.js';
import { createVault } from '../src/mail/accounts/vault.js';
import { createLlm } from '../src/llm/client.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { asyncDetector, settleDetections, resetAsyncDetection, configureDetectCache } from '../src/llm/detect-async.js';
import { startHealthWatch, healthMode, saveHealthMode } from '../src/health.js';
import { startUpdateWatch, cachedUpdateInfo } from '../src/launcher/web-update.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const ms = async (f) => { const t = process.hrtime.bigint(); await f(); return Number(process.hrtime.bigint() - t) / 1e6; };

test('coffre : le déchiffrement (scrypt) n’est refait que si le fichier change ; invalidation immédiate', async () => {
  const dir = tmpDir('vault-');
  const file = path.join(dir, 'v.json');
  const v = createVault({ file, passphrase: 'phrase-synthetique' });
  v.set('google', { key: 'CLE-SYNTHETIQUE-1234' });
  v.get('google'); // premier déchiffrement
  const t = await ms(() => { for (let i = 0; i < 40; i++) { assert.equal(v.get('google').key, 'CLE-SYNTHETIQUE-1234'); v.has('google'); } });
  assert.ok(t < 150, `80 lectures en ${Math.round(t)} ms (jusqu'ici ≈ 58 ms chacune)`);
  // un autre processus modifie le fichier : la lecture suivante voit la nouvelle valeur
  const other = createVault({ file, passphrase: 'phrase-synthetique' });
  other.set('google', { key: 'CLE-SYNTHETIQUE-9999' });
  assert.equal(v.get('google').key, 'CLE-SYNTHETIQUE-9999');
  v.delete('google');
  assert.equal(v.has('google'), false);
  // la valeur renvoyée est une copie : la modifier ne change pas le coffre
  v.set('x', { key: 'abc' });
  v.get('x').key = 'MODIFIE';
  assert.equal(v.get('x').key, 'abc');
  // une autre phrase ne lit pas le contenu mis en mémoire
  assert.throws(() => createVault({ file, passphrase: 'autre' }).get('x'));
});

test('web : l’accueil et la page IA restent rapides avec une clé d’API enregistrée dans le coffre', async () => {
  const ctx = await seededCtx();
  ctx.config.ai = { ...ctx.config.ai, apiEnabled: ['google', 'openai'] };
  ctx.llm = createLlm(ctx.config, { detect: () => ({ state: 'missing', reason: 'x' }) });
  ctx.llm.keys.set('google', 'CLE-SYNTHETIQUE-ABCDEFGH');
  ctx.llm.keys.set('openai', 'CLE-SYNTHETIQUE-IJKLMNOP');
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const get = async (p) => { const t = Date.now(); const r = await fetch(`${srv.url}${p}`); await r.text(); return Date.now() - t; };
  try {
    await get('/'); // chauffe
    for (const p of ['/', '/ia', '/candidatures', '/agregateurs']) {
      const t = await get(p);
      assert.ok(t < 1000, `${p} en ${t} ms avec des clés enregistrées (seuil large : le runner CI est plus lent que le poste)`);
    }
  } finally {
    srv.server.close();
  }
});

test('détection des moteurs : cache sur disque de 24 h, plus de détection au lancement suivant ; « Actualiser » le vide', async () => {
  const file = path.join(tmpDir('detect-'), '.detect-cache.json');
  resetAsyncDetection({ disk: false });
  configureDetectCache(file);
  const detect = asyncDetector('codex');
  assert.equal(detect({ bin: '/chemin/inexistant/codex' }).state, 'checking');
  await settleDetections();
  assert.ok(fs.existsSync(file), 'résultat écrit sur disque');
  // « nouveau lancement » : mémoire vide, cache rechargé depuis le disque
  resetAsyncDetection({ disk: false });
  configureDetectCache(file);
  const t0 = Date.now();
  assert.equal(asyncDetector('codex')({ bin: '/chemin/inexistant/codex' }).state, 'missing', 'aucune vérification refaite');
  assert.ok(Date.now() - t0 < 30);
  // périmé (> 24 h) : revérifié en arrière-plan, l'ancienne valeur est resservie en attendant
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const k of Object.keys(saved)) saved[k].at = Date.now() - 25 * 3600_000;
  fs.writeFileSync(file, JSON.stringify(saved));
  resetAsyncDetection({ disk: false });
  configureDetectCache(file);
  assert.equal(asyncDetector('codex')({ bin: '/chemin/inexistant/codex' }).state, 'missing');
  await settleDetections();
  resetAsyncDetection();
  assert.ok(!fs.existsSync(file), '« Actualiser » supprime le cache');
});

test('contrôle de santé automatique : jamais (défaut), une fois par jour, à chaque démarrage ; réglable depuis le Diagnostic', async () => {
  const ctx = makeCtx();
  assert.equal(healthMode(ctx.config.dataDir), 'never', 'défaut : jamais');
  let runs = 0;
  const check = async () => { runs++; return {}; };
  const wait = (n) => new Promise((r) => setTimeout(r, n));
  const never = startHealthWatch(ctx, { check, firstDelayMs: 5, mode: 'never' });
  await wait(40);
  assert.equal(runs, 0, 'aucun contrôle au lancement');
  never.stop();
  const startup = startHealthWatch(ctx, { check, firstDelayMs: 5, mode: 'startup' });
  await wait(40);
  assert.equal(runs, 1);
  startup.stop();
  // quotidien : pas de contrôle si le dernier a moins de 24 h
  ctx.db.prepare("INSERT INTO state (key, value) VALUES ('health', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify({ checkedAt: new Date().toISOString(), items: [], worst: 'ok' }));
  const fresh = startHealthWatch(ctx, { check, firstDelayMs: 5, mode: 'daily' });
  await wait(40);
  assert.equal(runs, 1, 'dernier contrôle récent : rien');
  fresh.stop();
  ctx.db.prepare("UPDATE state SET value = ? WHERE key = 'health'").run(JSON.stringify({ checkedAt: new Date(Date.now() - 26 * 3600_000).toISOString(), items: [], worst: 'ok' }));
  const stale = startHealthWatch(ctx, { check, firstDelayMs: 5, mode: 'daily' });
  await wait(40);
  assert.equal(runs, 2, 'dernier contrôle de plus de 24 h : un contrôle');
  stale.stop();
  // réglage persistant + page Diagnostic
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await (await fetch(`${srv.url}/diagnostic`)).text();
    assert.match(page, /Contrôle automatique au démarrage/);
    assert.match(page, /<option value="never" selected>/);
    assert.match(decodeURIComponent((await post('/diagnostic/automatique', { mode: 'daily' })).headers.get('location')), /une fois par jour/);
    assert.equal(healthMode(ctx.config.dataDir), 'daily');
    assert.match(decodeURIComponent((await post('/diagnostic/automatique', { mode: 'bidon' })).headers.get('location')), /inconnu/);
    assert.equal(saveHealthMode(ctx.config.dataDir, 'never'), 'never');
  } finally {
    srv.server.close();
  }
});

test('mise à jour : pastille rouge / verte dans l’en-tête de toutes les pages, lue dans le cache (aucun réseau)', async () => {
  const ctx = makeCtx();
  ctx.llm = createLlm(ctx.config, { detect: () => ({ state: 'missing', reason: 'x' }) });
  const cache = path.join(ctx.config.dataDir, '.update-check.json');
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), root: ROOT });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    fs.writeFileSync(cache, JSON.stringify({ checkedAt: Date.now(), behind: 3, incoming: '9.9.9', ok: true }));
    for (const p of ['/', '/recherche', '/ia', '/candidatures']) {
      const page = await get(p);
      assert.match(page, /class="upd-red"[^>]*><svg[^>]*>.*?<\/svg> Mise à jour disponible \(9\.9\.9\), 3 nouveautés/, p);
    }
    fs.writeFileSync(cache, JSON.stringify({ checkedAt: Date.now(), behind: 0, ok: true }));
    assert.match(await get('/'), /class="upd-green"[^>]*>✓ Version \d+\.\d+\.\d+, à jour/);
    // vérification faite sur un autre commit (mise à jour installée depuis) : aucune pastille trompeuse
    fs.writeFileSync(cache, JSON.stringify({ checkedAt: Date.now(), behind: 5, ok: true, head: 'deadbeefdeadbeefdeadbeef' }));
    const stale = await get('/');
    assert.doesNotMatch(stale, /upd-red/);
    assert.match(stale, /upd-none/);
    fs.writeFileSync(cache, JSON.stringify({ checkedAt: Date.now(), ok: false }));
    assert.equal(cachedUpdateInfo(ROOT, ctx.config.dataDir).state, 'unknown');
  } finally {
    srv.server.close();
  }
});

test('vérification des mises à jour : au plus une par jour, en arrière-plan ; désactivable', async () => {
  const ctx = makeCtx();
  const calls = [];
  const spawnImpl = (cmd, args) => {
    calls.push(args);
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    setImmediate(() => { c.stdout.emit('data', 'RESULT {"status":"checked","state":"latest","behind":0}\n'); c.emit('close', 0); });
    return c;
  };
  const wait = (n) => new Promise((r) => setTimeout(r, n));
  const w1 = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 5, env: {} });
  await wait(50);
  assert.equal(calls.length, 1, 'pas de cache : une vérification');
  assert.equal(calls[0][1], 'check');
  assert.equal(calls[0][2], ctx.config.dataDir);
  w1.stop();
  fs.writeFileSync(path.join(ctx.config.dataDir, '.update-check.json'), JSON.stringify({ checkedAt: Date.now(), behind: 0, ok: true }));
  const w2 = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 5, env: {} });
  await wait(50);
  assert.equal(calls.length, 1, 'vérification de moins de 24 h : rien');
  w2.stop();
  fs.writeFileSync(path.join(ctx.config.dataDir, '.update-check.json'), JSON.stringify({ checkedAt: Date.now() - 25 * 3600_000, behind: 0, ok: true }));
  const w3 = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 5, env: {} });
  await wait(50);
  assert.equal(calls.length, 2, 'plus de 24 h : nouvelle vérification');
  w3.stop();
  const off = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 5, env: { CANDIDATURE_NO_UPDATE_CHECK: '1' } });
  await wait(30);
  assert.equal(calls.length, 2, 'désactivée');
  off.stop();
});

test('Outlook Web : une navigation en cours (« Execution context was destroyed ») est réessayée, les autres erreurs ne sont pas masquées', async () => {
  const { openInbox, retryNav, NAVIGATION_ERROR } = await import('../src/mail/outlook-web.js');
  const navErr = () => new Error('page.$: Execution context was destroyed, most likely because of a navigation');
  let calls = 0;
  const page = {
    url: () => 'https://outlook.live.com/mail/0/inbox',
    goto: async () => {},
    waitForTimeout: async () => {},
    waitForLoadState: async () => {},
    $: async () => { calls++; if (calls <= 2) throw navErr(); return { ok: true }; },
  };
  await openInbox(page, { mail: { webUrl: 'https://outlook.live.com/mail/0/inbox' } }, { timeout: 2000 });
  assert.equal(calls, 3, 'deux navigations traversées, puis la boîte est lue');
  assert.ok(NAVIGATION_ERROR.test('page.$: Execution context was destroyed, most likely because of a navigation'));
  // une autre erreur remonte immédiatement
  let n = 0;
  await assert.rejects(retryNav(page, async () => { n++; throw new Error('Selecteur invalide'); }), /Selecteur invalide/);
  assert.equal(n, 1);
  // navigation sans fin : abandon après quelques essais (pas de boucle infinie)
  n = 0;
  await assert.rejects(retryNav(page, async () => { n++; throw navErr(); }, { tries: 3 }), /Execution context/);
  assert.equal(n, 3);
});
