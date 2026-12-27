import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { makeCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { startUpdateWatch } from '../src/launcher/web-update.js';

const updaterWith = (behind) => ({
  status: () => ({
    git: { state: 'ok', behind, ahead: 0, dirty: false, dirtyFiles: [], branch: 'main', head: 'abc1234' },
    version: '0.16.0', incomingVersion: behind ? '0.17.0' : null, changes: behind ? ['Ajout des nouveautés', 'Correction de l’affichage'] : [],
    last: null, canRestart: false, job: { state: 'idle', phase: null, log: [], result: null },
  }),
  start: () => ({ ok: true }),
  restart: () => false,
});

test('page Mise à jour : nouveautés en tête, bouton « Vérifier maintenant » réel', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks(), updater: updaterWith(2) });
  try {
    const page = await (await fetch(`${srv.url}/maj`)).text();
    const news = page.indexOf('2 nouveautés disponibles');
    const version = page.indexOf('Détail technique');
    assert.ok(news > 0 && version > news, 'les nouveautés passent avant la version installée');
    assert.match(page, /Ajout des nouveautés/);
    assert.match(page, /<form method="post" action="\/maj\/verifier"[\s\S]*?Vérifier maintenant<\/button>/, 'bouton réel (POST)');
    assert.match(page, /<form method="post" action="\/maj\/lancer"/, 'installation : un bouton, en tête');
  } finally {
    srv.server.close();
  }
});

test('page Mise à jour à jour : pas de carte de nouveautés, bouton de vérification toujours là', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks(), updater: updaterWith(0) });
  try {
    const page = await (await fetch(`${srv.url}/maj`)).text();
    assert.ok(!page.includes('nouveautés disponibles'));
    assert.match(page, /Vous avez la dernière version/);
    assert.match(page, /action="\/maj\/verifier"/);
  } finally {
    srv.server.close();
  }
});

test('« Vérifier maintenant » : lance une vérification et revient à la page avec le résultat', async () => {
  const ctx = makeCtx();
  ctx.updateWatch = { checkNow: async () => ({ status: 'checked', state: 'available', behind: 3 }) };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), updater: updaterWith(0) });
  try {
    const r = await fetch(`${srv.url}/maj/verifier`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.equal(r.status, 302);
    assert.match(decodeURIComponent(r.headers.get('location')), /3 nouveautés disponibles/);
  } finally {
    srv.server.close();
  }
});

test('lancement : vérification en arrière-plan dès que le cache a plus de 2 h (et non plus 24 h)', async () => {
  const ctx = makeCtx();
  const calls = [];
  const spawnImpl = () => {
    calls.push(1);
    const c = new EventEmitter();
    c.stdout = new EventEmitter();
    setImmediate(() => { c.stdout.emit('data', 'RESULT {"status":"checked","state":"latest","behind":0}\n'); c.emit('close', 0); });
    return c;
  };
  const wait = (n) => new Promise((r) => setTimeout(r, n));
  const file = path.join(ctx.config.dataDir, '.update-check.json');
  fs.writeFileSync(file, JSON.stringify({ checkedAt: Date.now() - 1 * 3600_000, behind: 0, ok: true }));
  const recent = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 5, env: {} });
  await wait(40);
  assert.equal(calls.length, 0, 'cache d’il y a 1 h : pas de nouvelle vérification au lancement');
  recent.stop();
  fs.writeFileSync(file, JSON.stringify({ checkedAt: Date.now() - 3 * 3600_000, behind: 0, ok: true }));
  const old = startUpdateWatch(ctx, { spawnImpl, firstDelayMs: 5, env: {} });
  await wait(40);
  assert.equal(calls.length, 1, 'cache de 3 h : vérification au lancement');
  old.stop();
});
