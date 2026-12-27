import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { execFileSync } from 'node:child_process';
import { makeCtx, tmpDir } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { createUpdateManager } from '../src/launcher/web-update.js';

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@example.org', '-c', 'user.name=Test', ...a], { encoding: 'utf8' }).trim();

/** Faux processus enfant : émet quelques lignes puis un RESULT, sans toucher à Git ni au réseau. */
function fakeSpawn(result, { lines = ['Mise à jour : 2 nouveauté(s)'] } = {}) {
  const calls = [];
  const impl = (cmd, args) => {
    calls.push(args);
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    setImmediate(() => {
      child.stdout.emit('data', `${lines.join('\n')}\n`);
      child.stdout.emit('data', `RESULT ${JSON.stringify(result)}\n`);
      child.emit('close', 0);
    });
    return child;
  };
  return { impl, calls };
}
const okStatus = (over = {}) => () => ({ state: 'ok', branch: 'main', upstream: 'origin/main', ahead: 0, behind: 2, dirty: false, dirtyFiles: [], head: 'abc1234', ...over });
const until = async (f) => { for (let i = 0; i < 100; i++) { if (f()) return; await new Promise((r) => setTimeout(r, 10)); } throw new Error('délai dépassé'); };

test('mise à jour web : en un clic, sauvegarde avant, refus pendant une recherche, jamais sans état Git sain', async () => {
  const ctx = makeCtx();
  const sp = fakeSpawn({ status: 'updated', message: 'Mis à jour (2 nouveautés).', head: 'def5678' });
  let busy = true;
  const m = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus(), busy: () => busy });
  assert.match(m.start('update').error, /recherche est en cours/);
  busy = false;
  assert.match(m.start('inconnue').error, /inconnue/);
  assert.equal(sp.calls.length, 0, 'rien n’est lancé tant que les garde-fous ne passent pas');
  const noGit = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: () => ({ state: 'offline' }) });
  assert.match(noGit.start('update').error, /injoignable/);
  const uptodate = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus({ behind: 0 }) });
  assert.match(uptodate.start('update').error, /Déjà à jour/);
  assert.equal(sp.calls.length, 0);
  // succès : sauvegarde ZIP faite, version précédente notée, déroulé conservé
  assert.deepEqual(m.start('update'), { ok: true });
  assert.match(m.start('update').error, /déjà en cours/);
  await until(() => m.status().job.state === 'done');
  const s = m.status();
  assert.equal(s.job.result.status, 'updated');
  assert.ok(s.job.log.some((l) => /Mise à jour : 2/.test(l)));
  const backups = fs.readdirSync(path.join(ctx.config.dataDir, 'backups'));
  assert.equal(backups.length, 1);
  assert.match(backups[0], /^avant-maj-\d{12}\.zip$/);
  assert.equal(s.last.before, 'abc1234');
  assert.equal(sp.calls[0][1], 'update');
});

test('mise à jour web : page /maj, installation en un clic, redémarrage automatique, aucun retour arrière', async () => {
  const ctx = makeCtx();
  const sp = fakeSpawn({ status: 'updated', message: 'Mis à jour (2 nouveautés).' });
  let restarted = 0;
  const updater = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus({ dirty: true, dirtyFiles: ['src/x.js'] }), restart: () => { restarted++; }, selfcheck: async () => ({ ok: true, ms: 12 }), restartDelayMs: 20 });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), updater, restart: () => {} });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await (await fetch(`${srv.url}/maj`)).text();
    assert.match(page, /2 nouveautés disponibles/, "carte des nouveautés en tête");
    assert.match(page, /src\/x\.js/, 'les fichiers modifiés localement sont annoncés avant');
    assert.match(page, /ne sont jamais touchés/);
    assert.equal((await fetch(`${srv.url}/maj/lancer`, { method: 'POST', redirect: 'manual', body: 'action=update' })).status, 403, 'sans jeton CSRF : refusé');
    await post('/maj/lancer', { action: 'update' });
    await until(() => updater.status().job.state === 'done');
    const after = await (await fetch(`${srv.url}/maj`)).text();
    assert.doesNotMatch(after, /Revenir à la version précédente|rollback/, 'pas de retour arrière');
    assert.doesNotMatch(after, /name="confirme"/, 'plus de case à cocher');
    // redémarrage AUTOMATIQUE après la vérification du démarrage de la nouvelle version
    await until(() => restarted === 1);
    assert.equal(updater.status().job.result.selfcheck.ok, true);
    assert.match(await (await fetch(`${srv.url}/maj`)).text(), /Redémarrage automatique en cours/);
    assert.deepEqual(Object.keys(await (await fetch(`${srv.url}/maj/etat`)).json()).sort(), ['ok', 'phase', 'state', 'version']);
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(restarted, 1, 'un seul redémarrage');
    await post('/maj/redemarrer');
    assert.equal(restarted, 2, 'le bouton manuel reste possible');
    // « rollback » n'existe plus : action refusée
    assert.match(decodeURIComponent((await post('/maj/lancer', { action: 'rollback' })).headers.get('location')), /Action inconnue/);
  } finally {
    srv.server.close();
  }
});

test('mise à jour web : si la nouvelle version ne démarre pas, l’application actuelle n’est PAS remplacée (réinstallation proposée)', async () => {
  const ctx = makeCtx();
  const sp = fakeSpawn({ status: 'updated', message: 'Mis à jour (2 nouveautés).' });
  let restarted = 0;
  const updater = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus(), restart: () => { restarted++; }, selfcheck: async () => ({ ok: false, error: 'SyntaxError: Unexpected token' }), restartDelayMs: 10 });
  assert.deepEqual(updater.start('update'), { ok: true });
  await until(() => updater.status().job.phase === 'selfcheck-failed');
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(restarted, 0, 'aucun redémarrage vers une version cassée');
  const st = updater.status();
  assert.match(st.job.result.message, /ne démarre pas correctement.*SyntaxError/);
  assert.match(st.job.result.message, /Réinstaller proprement/);
});

test('mise à jour web : pas de redémarrage automatique pendant une recherche ; sans possibilité de redémarrer, consigne manuelle', async () => {
  const ctx = makeCtx();
  const sp = fakeSpawn({ status: 'updated', message: 'ok' });
  let restarted = 0;
  let busy = false;
  const u1 = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus(), busy: () => busy, restart: () => { restarted++; }, selfcheck: async () => ({ ok: true }), restartDelayMs: 10 });
  u1.start('update');
  busy = true; // une recherche démarre juste après
  await until(() => u1.status().job.phase === 'restarting');
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(restarted, 0, 'attend la fin de la recherche');
  busy = false;
  await until(() => restarted === 1);
  const u2 = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus(), selfcheck: async () => ({ ok: true }) });
  u2.start('update');
  await until(() => u2.status().job.phase === 'restart-manual');
});

test('vérification du démarrage : la vraie commande « web.js --selfcheck » réussit en quelques secondes', async () => {
  const { defaultSelfcheck } = await import('../src/launcher/web-update.js');
  const dir = tmpDir('selfcheck-');
  const old = process.env.DATA_DIR;
  process.env.DATA_DIR = dir; // jamais le dossier de données réel
  try {
    const r = await defaultSelfcheck(path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'));
    assert.equal(r.ok, true, r.error);
    assert.ok(r.ms < 15000, `${r.ms} ms`);
  } finally {
    if (old === undefined) delete process.env.DATA_DIR; else process.env.DATA_DIR = old;
  }
});

test('fenêtre « nouvelle version » : sur toutes les pages sauf /maj, en un clic, « Plus tard » la masque', async () => {
  const ctx = makeCtx();
  const sp = fakeSpawn({ status: 'updated', message: 'ok' });
  const updater = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus(), selfcheck: async () => ({ ok: true }), restartDelayMs: 20 });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), updater, root: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..') });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', referer: `${srv.url}/candidatures` }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const cache = path.join(ctx.config.dataDir, '.update-check.json');
  try {
    fs.writeFileSync(cache, JSON.stringify({ checkedAt: Date.now(), behind: 2, incoming: '9.9.9', ok: true }));
    for (const p of ['/', '/candidatures', '/all']) {
      const page = await get(p);
      assert.match(page, /class="uppop"/, p);
      assert.match(page, /Passer à la nouvelle version/);
      assert.match(page, /Version 9\.9\.9/);
    }
    assert.doesNotMatch(await get('/maj'), /class="uppop"/, 'pas de fenêtre sur la page de mise à jour elle-même');
    // « Plus tard » : masquée, sur la page d'origine
    const later = await post('/maj/plus-tard');
    assert.equal(new URL(later.headers.get('location'), srv.url).pathname, '/candidatures');
    assert.doesNotMatch(await get('/'), /class="uppop"/);
    // à jour : jamais de fenêtre
    fs.writeFileSync(cache, JSON.stringify({ checkedAt: Date.now(), behind: 0, ok: true }));
    assert.doesNotMatch(await get('/'), /class="uppop"/);
  } finally {
    srv.server.close();
  }
});

test('fenêtre « nouvelle version » : le bouton lance la mise à jour sans case à cocher', async () => {
  const ctx = makeCtx();
  const sp = fakeSpawn({ status: 'updated', message: 'ok' });
  const updater = createUpdateManager(ctx, { root: ctx.dir, spawnImpl: sp.impl, statusImpl: okStatus(), selfcheck: async () => ({ ok: true }), restartDelayMs: 20, restart: () => {} });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), updater, root: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..') });
  try {
    fs.writeFileSync(path.join(ctx.config.dataDir, '.update-check.json'), JSON.stringify({ checkedAt: Date.now(), behind: 1, ok: true }));
    const r = await fetch(`${srv.url}/maj/lancer`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, action: 'update' }) });
    assert.match(decodeURIComponent(r.headers.get('location')), /Opération lancée/);
    await until(() => updater.status().job.state === 'done');
    assert.equal(sp.calls[0][1], 'update');
  } finally {
    srv.server.close();
  }
});
