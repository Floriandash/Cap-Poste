import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { createLlm } from '../src/llm/client.js';
import { createMailer } from '../src/mail/index.js';
import { tmpDir } from './helpers.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');

test('bascule : la page IA montre l’ordre d’essai réel (abonnement puis API) et le réglage se change depuis le web', async () => {
  const { startServer } = await import('../src/web/server.js');
  const { defaultHooks } = await import('../src/hooks.js');
  const { makeCtx } = await import('./helpers.js');
  const ctx = makeCtx();
  ctx.llm = createLlm(ctx.config, { detect: () => ({ state: 'ready', version: 'x', authMethod: 'claude.ai' }) });
  const dir = tmpDir();
  fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(dir, '.env.example'));
  const envFile = path.join(dir, '.env');
  const env = {};
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env }, ai: { llmOptions: { detect: () => ({ state: 'ready', version: 'x', authMethod: 'claude.ai' }) } } });
  try {
    const page = await (await fetch(`${srv.url}/ia`)).text();
    assert.match(page, /passer automatiquement à la suivante/);
    assert.match(page, /checked/);
    const r = await fetch(`${srv.url}/ia/fallback`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.match(decodeURIComponent(r.headers.get('location')), /désactivée/);
    assert.equal(ctx.config.ai.fallback, false);
    assert.match(fs.readFileSync(envFile, 'utf8'), /AI_FALLBACK=false/);
    const r2 = await fetch(`${srv.url}/ia/fallback`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, fallback: 'on' }) });
    assert.match(decodeURIComponent(r2.headers.get('location')), /activée/);
    assert.equal(ctx.config.ai.fallback, true);
  } finally {
    srv.server.close();
  }
});

async function webWith(extra = {}) {
  const { startServer } = await import('../src/web/server.js');
  const { defaultHooks } = await import('../src/hooks.js');
  const { makeCtx } = await import('./helpers.js');
  const ctx = makeCtx();
  const dir = tmpDir();
  fs.copyFileSync(path.join(ROOT, '.env.example'), path.join(dir, '.env.example'));
  const envFile = path.join(dir, '.env');
  const env = {};
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env }, ...extra });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { ctx, srv, envFile, env, post, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), loc: (r) => decodeURIComponent(r.headers.get('location') ?? '') };
}

test('configuration web : variables du .env modifiables, secrets et chemins de programmes absents, validation, envoi automatique confirmé', async () => {
  const w = await webWith();
  try {
    const page = await w.get('/configuration');
    assert.match(page, /Configuration avancée/);
    assert.match(page, /Appels IA maximum par exécution/);
    for (const hidden of ['TOKEN_ENCRYPTION_KEY', 'FT_CLIENT_SECRET', 'MAIL_IMAP_PASSWORD', 'CLAUDE_BIN', 'CODEX_BIN', 'DATA_DIR', 'JOBSPY_PYTHON']) assert.ok(!page.includes(`name="v_${hidden}"`), `${hidden} n'est pas modifiable depuis le web`);
    const r = await w.post('/configuration', { v_AI_MAX_CALLS: '25', v_NOTIFY_EMAIL: 'moi@example.org', v_AI_CACHE: 'on', v_MAX_OFFER_EMAILS: '7' });
    assert.match(w.loc(r), /réglages? enregistré/);
    assert.equal(w.ctx.config.ai.maxCalls, 25, 'pris en compte sans redémarrage');
    assert.equal(w.ctx.config.maxOfferEmails, 7);
    const env = fs.readFileSync(w.envFile, 'utf8');
    assert.match(env, /AI_MAX_CALLS=25/);
    assert.match(env, /NOTIFY_EMAIL=moi@example\.org/);
    assert.match(w.loc(await w.post('/configuration', { v_AI_MAX_CALLS: 'beaucoup' })), /entier est attendu/);
    assert.match(w.loc(await w.post('/configuration', { v_AI_MAX_CALLS: '25\nX=1' })), /invalide|entier/);
    // plus d'option d'envoi automatique : une variable inconnue est ignorée
    await w.post('/configuration', { v_AI_MAX_CALLS: '25', v_AUTO_APPLY: 'on', v_AI_CACHE: 'on' });
    assert.ok(!('autoApply' in w.ctx.config));
    assert.ok(!/AUTO_APPLY/.test(fs.readFileSync(w.envFile, 'utf8')));
    assert.match(w.loc(await w.post('/configuration', { v_AI_MAX_CALLS: '25', v_AI_CACHE: 'on' })), /Aucun changement/);
  } finally {
    w.srv.server.close();
  }
});

test('diagnostic web : mêmes contrôles que le terminal, sans appel réel à l’IA par défaut', async () => {
  let calls = 0;
  const w = await webWith();
  w.ctx.llm = { available: true, detection: { state: 'ready', version: 'x', authMethod: 'claude.ai' }, engines: {}, chainOf: () => ['claude'], model: 'm', json: async () => { calls++; return { reponse: 'ok' }; } };
  try {
    assert.match(await w.get('/diagnostic'), /Lancer le diagnostic/);
    await w.post('/diagnostic/lancer');
    let page = '';
    for (let i = 0; i < 100; i++) {
      page = await w.get('/diagnostic');
      if (!page.includes('En cours')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.match(page, /Base SQLite/);
    assert.match(page, /Appel réel au moteur IA non effectué/);
    assert.equal(calls, 0, 'aucun quota consommé sans demande explicite');
  } finally {
    w.srv.server.close();
  }
});

