import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createLlm } from '../src/llm/client.js';
import { buildConfig } from '../src/config.js';
import { createUsageLog } from '../src/llm/usage-log.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { prepareApplication } from '../src/applications.js';
import { limitsFor, reviewWorth, tierOf, levelOf } from '../src/llm/modes.js';
import { makeCtx, tmpDir } from './helpers.js';

const ready = { state: 'ready', version: '1', authMethod: 'claude.ai' };
const missing = { state: 'missing', reason: 'absent' };
const Schema = z.object({ reponse: z.string() });

/** Client avec Claude (et Codex en option) simulés ; `seen` garde les modèles réellement demandés. */
function make(env = {}, { codex = false, fail = [], apiFetch = null, keys = null } = {}) {
  const dir = tmpDir();
  const cfg = buildConfig({ DATA_DIR: dir, ...env });
  const seen = [];
  const runner = async ({ bin, args }) => {
    const m = args[args.indexOf(bin === 'codex' ? '-m' : '--model') + 1];
    seen.push(`${bin}:${bin === 'codex' && !args.includes('-m') ? 'défaut' : m}`);
    if (fail.includes(bin)) return { code: 1, stderr: 'usage limit reached', stdout: '' };
    if (bin === 'codex') { fs.writeFileSync(args[args.indexOf('-o') + 1], '{"reponse":"ok"}'); return { code: 0, stdout: '', stderr: '' }; }
    return { code: 0, stderr: '', stdout: JSON.stringify({ is_error: false, structured_output: { reponse: 'ok' }, total_cost_usd: 0.01, usage: { input_tokens: 100, cache_read_input_tokens: 50, output_tokens: 20 } }) };
  };
  const llm = createLlm(cfg, { env: {}, runner, detect: () => ready, codex: { detect: () => (codex ? ready : missing) }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { fetchImpl: apiFetch ?? undefined, keys: keys ?? undefined } });
  const ask = (task, extra = {}) => llm.json({ system: 's', content: `question ${task}`, schema: Schema, task, ...extra });
  return { llm, seen, ask, cfg, dir };
}

test('modes : modèle léger pour trier, habituel pour rédiger, performant en Extra ; un seul appel par demande', async () => {
  assert.equal(buildConfig({}).ai.level, 'equilibre', 'Équilibré par défaut');
  assert.equal(levelOf('Équilibré'), 'equilibre');
  assert.equal(levelOf('n’importe'), 'equilibre');
  const run = async (level) => {
    const x = make({ AI_LEVEL: level });
    for (const t of ['score', 'letter', 'interview', 'answer']) await x.ask(t);
    return x.seen;
  };
  assert.deepEqual(await run('equilibre'), ['claude:haiku', 'claude:sonnet', 'claude:sonnet', 'claude:sonnet']);
  assert.deepEqual(await run('extra'), ['claude:sonnet', 'claude:opus', 'claude:opus', 'claude:opus'], 'Extra change le modèle, pas le nombre d’appels');
  assert.deepEqual(await run('faible'), ['claude:haiku', 'claude:sonnet', 'claude:sonnet', 'claude:sonnet']);
  assert.equal(tierOf(null, 'letter'), null, 'sans mode : comportement d’origine');
});

test('mode Faible : règles locales pour le tri, plafonds réduits sans toucher aux réglages enregistrés', async () => {
  const { llm, cfg, seen } = make({ AI_LEVEL: 'faible', AI_SCORE_MAX: '50', AI_DRAFT_MAX: '10', AI_LETTER_REVIEW: 'true' });
  assert.equal(llm.availableFor('classify'), false);
  assert.equal(llm.availableFor('letter'), true);
  assert.deepEqual([cfg.ai.scoreMax, cfg.ai.draftMax, cfg.ai.letterReview], [10, 3, false]);
  assert.deepEqual([cfg.ai.asked.scoreMax, cfg.ai.asked.draftMax, cfg.ai.asked.letterReview], [50, 10, true]);
  assert.equal(limitsFor('faible', { scoreMax: 5, draftMax: 0 }).scoreMax, 5, 'jamais augmenté');
  assert.equal(seen.length, 0);
  // choix manuel : prioritaire sur le mode
  assert.equal(make({ AI_LEVEL: 'faible', AI_ROUTE_REPLY: 'claude' }).llm.availableFor('classify'), true);
});

test('modèle choisi à la main : prioritaire, seulement pour l’IA à laquelle il appartient', async () => {
  const x = make({ AI_LEVEL: 'extra', AI_TASK_MODEL_LETTER: 'claude:sonnet', AI_TASK_MODEL_ANALYSIS: 'mistral:mistral-x' });
  await x.ask('letter');
  await x.ask('score');
  assert.deepEqual(x.seen, ['claude:sonnet', 'claude:sonnet'], 'le modèle Mistral n’est pas envoyé à Claude');
  const plan = x.llm.plan().find((p) => p.task === 'letter');
  assert.equal(plan.manual, true);
  assert.match(plan.why, /choisi par vous/);
});

test('repli : une IA à court de quota laisse la main à la suivante, avec son propre modèle, et l’explication suit', async () => {
  const x = make({ AI_LEVEL: 'extra' }, { codex: true, fail: ['claude'] });
  assert.deepEqual(await x.ask('letter'), { reponse: 'ok' });
  assert.deepEqual(x.seen, ['claude:opus', 'codex:défaut'], 'le modèle « opus » n’est jamais demandé à Codex');
  assert.equal(x.llm.stats.fallbacks, 1);
  assert.equal(x.llm.plan().find((p) => p.task === 'letter').engine, 'codex');
});

test('mémoire des réponses : jamais resservie d’un modèle à un autre', async () => {
  const x = make({ AI_LEVEL: 'equilibre' });
  await x.ask('score');
  await x.ask('score');
  assert.equal(x.seen.length, 1, 'même demande, même modèle : un seul appel');
  const y = createLlm({ ...x.cfg, ai: { ...x.cfg.ai, level: 'extra' } }, { env: {}, detect: () => ready, runner: async ({ args }) => (x.seen.push(args[args.indexOf('--model') + 1]), { code: 0, stderr: '', stdout: JSON.stringify({ structured_output: { reponse: 'mieux' } }) }), codex: { detect: () => missing } });
  assert.deepEqual(await y.json({ system: 's', content: 'question score', schema: Schema, task: 'score' }), { reponse: 'mieux' });
});

test('usages : modèle, jetons et coût estimé enregistrés ; les nouveaux essais comptent dans les plafonds', async () => {
  const x = make({});
  await x.ask('letter');
  const u = x.llm.usageSummary({ days: 30 });
  assert.deepEqual([u.requests, u.tokensIn, u.tokensOut, u.costUsd], [1, 150, 20, 0.01]);
  assert.equal(u.byModel['claude/sonnet'].calls, 1);
  let n = 0;
  const keys = { get: () => 'cle-secrete-123', has: () => true, hint: () => '…123' };
  const bodies = [];
  const api = make({ AI_API_ENABLED: 'mistral', AI_ENGINE: 'mistral' }, { keys, apiFetch: async (_u, o) => { bodies.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => ({ usage: { prompt_tokens: 10, completion_tokens: 5 }, choices: [{ message: { content: n++ ? '{"reponse":"ok"}' : 'pas du json' } }] }) }; } });
  await api.ask('letter');
  assert.equal(api.llm.usage.perDay('mistral'), 2, 'réponse invalide puis nouvel essai : deux appels');
  const s = api.llm.usageSummary({ days: 30 });
  assert.deepEqual([s.requests, s.tokensIn], [2, 20]);
  assert.ok(!fs.readFileSync(path.join(api.dir, 'ai-usage-log.jsonl'), 'utf8').includes('question'), 'aucun contenu dans le journal');
  // un journal d'avant cette version reste lisible
  const f = path.join(tmpDir(), 'old.jsonl');
  fs.writeFileSync(f, `${JSON.stringify({ at: new Date().toISOString(), engine: 'claude', task: 'score', ok: true })}\n`);
  assert.equal(createUsageLog(f).summary().requests, 1);
});

test('clé d’API : modèle performant inconnu du fournisseur, retour au modèle habituel sans désactiver l’IA', async () => {
  const keys = { get: () => 'cle-secrete-123', has: () => true, hint: () => '…123' };
  const models = [];
  const x = make({ AI_API_ENABLED: 'mistral', AI_ENGINE: 'mistral', AI_LEVEL: 'extra', AI_STRONG_MODEL_MISTRAL: 'inconnu' }, { keys, apiFetch: async (_u, o) => { const b = JSON.parse(o.body); models.push(b.model); return b.model === 'inconnu' ? { ok: false, status: 404 } : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"reponse":"ok"}' } }] }) }; } });
  await x.ask('letter');
  assert.deepEqual(models, ['inconnu', 'mistral-small-latest']);
  assert.equal(x.llm.engines.mistral.available, true);
  // Claude par API : pas de réglage « temperature » (refusé par ses modèles récents)
  let body;
  const c = make({ AI_API_ENABLED: 'anthropic', AI_ENGINE: 'anthropic' }, { keys, apiFetch: async (_u, o) => { body = JSON.parse(o.body); return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: '{"reponse":"ok"}' } }] }) }; } });
  await c.ask('score');
  assert.equal(body.temperature, undefined);
  assert.equal(body.model, 'claude-haiku-5-5');
});

test('Extra : relecture seulement quand elle est utile, jamais dans les autres modes', () => {
  assert.equal(reviewWorth({ level: 'extra', score: 60 }), false);
  assert.equal(reviewWorth({ level: 'extra', score: 85, scoreGood: 80 }), true);
  assert.equal(reviewWorth({ level: 'extra', score: 60, corrected: true }), true);
  for (const level of ['faible', 'equilibre', null]) assert.equal(reviewWorth({ level, score: 99, corrected: true }), false);
});

test('page IA : modes, modèle par travail, explications et usages, sans aucun appel au chargement', async () => {
  const ctx = makeCtx();
  const dir = tmpDir();
  const env = { DATA_DIR: ctx.dir };
  ctx.config = buildConfig(env);
  let calls = 0;
  const llmOptions = { runner: async () => { calls += 1; return { code: 1, stdout: '', stderr: '' }; }, detect: () => ready, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing } };
  ctx.llm = createLlm(ctx.config, { env, ...llmOptions });
  const envFile = path.join(dir, '.env');
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env }, ai: { llmOptions } });
  const post = async (p, form = {}) => decodeURIComponent((await fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) })).headers.get('location') ?? '');
  const page = async () => (await fetch(`${srv.url}/ia`)).text();
  try {
    let h = await page();
    for (const re of [/Économie ou qualité/, /Vos IA/, /Pourquoi ces choix/, /Utilisation de l'IA/, /tâche simple : modèle léger/]) assert.match(h, re);
    assert.match(await post('/ia/niveau', { level: 'max' }), /inconnu/);
    assert.match(await post('/ia/niveau', { level: 'extra' }), /Mode Extra/);
    assert.equal(ctx.config.ai.level, 'extra');
    assert.match(fs.readFileSync(envFile, 'utf8'), /AI_LEVEL=extra/);
    const jobs = { job_analyse: 'auto', job_redaction: 'claude', job_cv: 'auto', fallback: 'on' };
    await post('/ia/jobs', { ...jobs, model_redaction: 'sonnet' });
    assert.deepEqual(ctx.config.ai.taskModels.letter, { engine: 'claude', model: 'sonnet' });
    assert.match(await post('/ia/jobs', { ...jobs, model_redaction: 'a b; rm' }), /invalide/);
    await post('/ia/jobs', { ...jobs, job_redaction: 'codex', model_redaction: 'sonnet' });
    assert.equal(ctx.config.ai.taskModels.letter, undefined, 'IA changée : l’ancien modèle ne la suit pas');
    await post('/ia/engine/claude/tiers', { light: '', strong: 'fable' });
    assert.equal(ctx.config.ai.strongModels.claude, 'fable');
    assert.equal(ctx.config.ai.lightModels.claude, 'haiku', 'vide : proposition du mode');
    h = await page();
    assert.match(h, /aria-pressed="true"[^>]*><b>Extra/);
    assert.equal(calls, 0, 'aucun appel IA au chargement');
  } finally { srv.server.close(); }
});
