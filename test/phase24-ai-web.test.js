import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { buildConfig } from '../src/config.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { createLlm } from '../src/llm/client.js';
import { makeCtx, tmpDir, locationOf } from './helpers.js';

const ready = { state: 'ready', version: '1', authMethod: 'x' };
const missing = (reason = 'absent') => ({ state: 'missing', reason });

async function aiWeb({ on = ['claude', 'codex', 'gemini'] } = {}) {
  const ctx = makeCtx();
  const dir = tmpDir();
  const env = { DATA_DIR: ctx.dir };
  ctx.config = buildConfig(env);
  const calls = [];
  const llmOptions = {
    runner: async () => (calls.push('claude'), { code: 0, stderr: '', stdout: JSON.stringify({ is_error: false, structured_output: { reponse: 'ok' }, total_cost_usd: 0 }) }),
    detect: () => (on.includes('claude') ? ready : missing()),
    codex: { detect: () => (on.includes('codex') ? ready : missing()) },
    gemini: { detect: () => (on.includes('gemini') ? ready : missing('Gemini CLI introuvable')), runner: async () => (calls.push('gemini'), { code: 0, stderr: '', stdout: JSON.stringify({ response: '{"reponse":"salut"}' }) }) },
    ollama: { detect: () => missing('Ollama ne répond pas') },
  };
  ctx.llm = createLlm(ctx.config, { env, ...llmOptions });
  fs.copyFileSync('.env.example', path.join(dir, '.env.example'));
  const envFile = path.join(dir, '.env');
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env }, ai: { llmOptions } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r));
  return { ctx, srv, post, loc, calls, envFile, get: (p) => fetch(`${srv.url}${p}`) };
}

test('web « IA » : quatre moteurs, Gemini et Ollama désactivés par défaut, activation avec confirmation, test, désactivation', async () => {
  const w = await aiWeb();
  try {
    const page = await (await w.get('/ia')).text();
    for (const n of ['Claude (Anthropic)', 'OpenAI / ChatGPT', 'Google Gemini (Antigravity - API Key)', 'Ollama (local)', 'Mistral', 'Grok (xAI)', 'DeepSeek', 'Kimi (Moonshot)', 'Perplexity', 'Autre fournisseur']) assert.ok(page.includes(n), n);
    // Gemini : clé d'API uniquement (AI Studio), plus de connexion par navigateur
    assert.ok(!/action="\/ia\/engine\/gemini\/login"/.test(page), 'plus de connexion navigateur pour Gemini');
    assert.ok(!page.includes('Votre abonnement Gemini (Plus)'));
    assert.match(page, /action="\/ia\/engine\/google\/key"/, 'Gemini se connecte par clé d’API');
    assert.match(page, /Claude \(Anthropic\)<\/h2>\s*<h3[^>]*>Connexion par abonnement <span class="pill have-ok"[^>]*>✓ activé et prêt/);
    assert.match(page, /qwen2\.5:7b/, 'aide d’installation d’Ollama');
    assert.match(page, /Quelle IA fait quoi/);
    const choices = (job) => [...page.matchAll(new RegExp(`name="job_${job}" value="([a-z]+)"( checked)?`, 'g'))].map((m) => m[1] + (m[2] ? '*' : ''));
    assert.deepEqual(choices('analyse').slice(0, 2), ['auto*', 'claude'], 'seules les IA connectées sont proposées');
    assert.ok(!choices('analyse').includes('mistral'), 'une IA non connectée n’est pas proposée');
    for (const id of ['vos-ia', 'niveau', 'taches', 'limites', 'plafonds']) assert.match(page, new RegExp(`id="${id}"`), 'les quatre étapes sont visibles');
    assert.deepEqual(w.ctx.llm.chainOf('letter'), ['claude', 'codex']);
    // Ollama : local, pas de confirmation, mais pas encore prêt → explication
    assert.match(w.loc(await w.post('/ia/engine/ollama/toggle')), /Ollama \(local\) activé\..*Ollama ne répond pas/);
    assert.ok(!w.ctx.config.ai.exclude.includes('ollama'));
    // désactivation
    assert.match(w.loc(await w.post('/ia/engine/codex/toggle')), /ChatGPT \(Codex\) désactivé/);
    assert.ok(!w.ctx.llm.chainOf('score').includes('codex'));
    assert.match(w.loc(await w.post('/ia/engine/ollama/test')), /Ollama \(local\) : Ollama ne répond pas/);
    assert.equal((await w.post('/ia/engine/inconnu/toggle')).status, 404);
    assert.equal((await fetch(`${w.srv.url}/ia/engine/ollama/toggle`, { method: 'POST', body: '' })).status, 403, 'CSRF');
  } finally {
    w.srv.server.close();
  }
});

test('web « IA » : mode, moteur par tâche, cache, tableau de bord', async () => {
  const w = await aiWeb();
  try {
    assert.match(w.loc(await w.post('/ia/mode', { mode: 'n’importe' })), /Mode inconnu/);
    assert.match(w.loc(await w.post('/ia/mode', { mode: 'gemini' })), /Cochez la case/, 'moteur seul désactivé : confirmation requise');
    assert.match(w.loc(await w.post('/ia/mode', { mode: 'gemini', confirm: 'on' })), /Mode : Gemini seul/);
    assert.equal(w.ctx.config.ai.engine, 'gemini');
    assert.ok(!w.ctx.config.ai.exclude.includes('gemini'), 'le mode « Gemini seul » active Gemini');
    assert.deepEqual(w.ctx.llm.chainOf('letter'), ['gemini']);
    assert.match(w.loc(await w.post('/ia/mode', { mode: 'auto' })), /Automatique/);
    assert.match(w.loc(await w.post('/ia/routes', { route_analysis: 'local', route_letter: 'gemini', route_reply: 'auto', route_interview: 'auto', route_profile: 'auto' })), /Moteur par tâche enregistré/);
    assert.deepEqual(w.ctx.config.ai.routes, { analysis: 'local', letter: 'gemini', reply: 'auto', interview: 'auto', profile: 'auto' });
    assert.equal(w.ctx.llm.chainOf('score'), null, 'analyse confiée aux règles locales');
    const page = await (await w.get('/ia')).text();
    assert.match(page, /name="job_analyse" value="local" checked/);
    assert.match(w.loc(await w.post('/ia/routes', { route_analysis: 'inconnu' })), /Choix de moteur invalide/);
    assert.match(w.loc(await w.post('/ia/cache/clear')), /réponses? mémorisées? supprimées?/);
  } finally {
    w.srv.server.close();
  }
});

test('web « IA » : « Quelle IA fait quoi ? » enregistre un choix par type de travail sur toutes ses tâches, défauts inchangés', async () => {
  const w = await aiWeb();
  try {
    assert.equal(w.ctx.config.ai.routes.letter, 'auto', 'ordre automatique par défaut');
    assert.match(w.loc(await w.post('/ia/jobs', { job_analyse: 'inconnu' })), /invalide/);
    assert.match(w.loc(await w.post('/ia/jobs', { job_analyse: 'local', job_redaction: 'claude', job_cv: 'auto', fallback: 'on' })), /Choix enregistrés/);
    const r = w.ctx.config.ai.routes;
    assert.deepEqual([r.analysis, r.reply, r.letter, r.interview, r.profile], ['local', 'local', 'claude', 'claude', 'auto']);
    assert.equal(w.ctx.config.ai.fallback, true);
  } finally { w.srv.server.close(); }
});

test('web « IA » : « Préserver mes limites » enregistre un maximum par jour et par IA, appliqué tout de suite', async () => {
  const w = await aiWeb();
  try {
    assert.match(await (await w.get('/ia')).text(), /Préserver mes limites[^]*name="max_claude"/);
    assert.match(w.loc(await w.post('/ia/limites', { max_claude: 'abc' })), /entre 0 et 9999/);
    assert.match(w.loc(await w.post('/ia/limites', { max_claude: '1', max_codex: '0' })), /Limites par jour enregistrées/);
    assert.equal(w.ctx.config.ai.limits.claude.perDay, 1);
    w.ctx.llm.usage.record('claude'); // limite atteinte : Claude laisse la place
    assert.match(w.ctx.llm.usage.blocked('claude'), /par jour atteint/);
  } finally { await new Promise((ok) => w.srv.server.close(ok)); }
});
