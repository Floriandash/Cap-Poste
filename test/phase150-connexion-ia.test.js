import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, tmpDir, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { buildConfig } from '../src/config.js';
import { createLlm } from '../src/llm/client.js';
import { createKeyStore } from '../src/llm/keys.js';

/** Faux programme officiel : affiche l'adresse de connexion et reste ouvert, comme pendant une connexion réelle. */
const fakeSpawn = (url, seen) => (bin, args) => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  seen.push([bin, ...args].join(' '));
  setTimeout(() => child.stdout.emit('data', `Ouvrez ${url}\n`), 5);
  return child;
};

const missing = { state: 'missing', reason: 'absent' };

async function web(aiOpts = {}) {
  const ctx = makeCtx();
  const dir = tmpDir();
  const env = { DATA_DIR: ctx.dir, TOKEN_ENCRYPTION_KEY: 'phrase-de-test' };
  ctx.config = buildConfig(env);
  const keys = createKeyStore({ dataDir: ctx.dir, passphrase: 'phrase-de-test' });
  const llmOptions = { detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { keys } };
  ctx.llm = createLlm(ctx.config, { env, ...llmOptions });
  fs.copyFileSync('.env.example', path.join(dir, '.env.example'));
  const srv = await startServer(ctx, { port: 0, hooks: {}, mailing: { envFile: path.join(dir, '.env'), env }, ai: { llmOptions, loginWaitMs: 500, ...aiOpts } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { srv, post, page: async () => (await fetch(`${srv.url}/ia`)).text(), loc: (r) => decodeURIComponent(locationOf(r) ?? `statut ${r.status}`), close: () => { srv.server.closeAllConnections(); srv.server.close(); } };
}

test('page IA : liens des fournisseurs dans un nouvel onglet, une clé se colle et se connecte sans case à cocher', async () => {
  const w = await web({});
  try {
    const page = await w.page();
    const external = page.match(/<a [^>]*href="https?:\/\/[^"]*"[^>]*>/g) ?? [];
    assert.ok(external.length >= 7, 'liens « Obtenir ma clé »');
    for (const a of external) assert.match(a, /target="_blank"[^>]*rel="noopener noreferrer"|target="_blank" rel="noopener noreferrer"/, a);
    assert.match(page, /1\. Obtenir ma clé ↗/);
    assert.doesNotMatch(page, /type="checkbox" name="confirm"/);
    assert.match(page, /sont envoyés à Mistral/, 'on dit où partent les données avant de connecter');
  } finally { w.close(); }
});

test('« Se connecter » : un seul clic installe le programme s’il manque, ouvre la connexion et active l’IA', async () => {
  const installed = [];
  const seen = [];
  const w = await web({ installImpl: async (id) => (installed.push(id), { ok: true, message: '@openai/codex installé.' }), spawnImpl: fakeSpawn('https://auth.openai.com/authorize?x=1', seen), loginWaitMs: 500 });
  try {
    assert.match(w.loc(await w.post('/ia/engine/codex/connect')), /Confirmez/, 'sans accord, rien');
    assert.equal(seen.length, 0);
    const msg = w.loc(await w.post('/ia/engine/codex/connect', { confirm: 'on' }));
    assert.match(msg, /Terminez la connexion dans le nouvel onglet/);
    assert.equal(seen.length, 1);
    const page = await w.page();
    assert.match(page, /href="https:\/\/auth\.openai\.com\/authorize\?x=1" target="_blank"/);
    assert.match(w.loc(await w.post('/ia/engine/mistral/connect', { confirm: 'on' })), /ne se connecte pas en un clic/);
  } finally { w.close(); }
});
