import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { buildConfig } from '../src/config.js';
import { createLlm } from '../src/llm/client.js';
import { resolveChain, AUTO_ORDER, groupOf, GROUPS } from '../src/llm/routing.js';
import { createAiCache, cacheKey } from '../src/llm/cache.js';
import { createUsage } from '../src/llm/usage.js';
import { createGeminiEngine, detectGemini, scrubGeminiEnv } from '../src/llm/gemini-engine.js';
import { createOllamaEngine, detectOllama } from '../src/llm/ollama-engine.js';
import { detectCodex } from '../src/llm/codex-engine.js';
import { parseJsonAnswer, classifyFailure } from '../src/llm/common.js';
import { tmpDir } from './helpers.js';

const Schema = z.object({ mot: z.string() });
const ready = { state: 'ready', version: '1', authMethod: 'x' };
const missing = { state: 'missing', reason: 'absent' };

// faux moteurs : chaque exécuteur répond « mot = <moteur> » et note ses appels
function fakeLlm({ ai = {}, ready: on = ['claude', 'codex', 'gemini', 'ollama'], fail = {}, dataDir } = {}) {
  const calls = [];
  const claude = async () => (calls.push('claude'), fail.claude ? { code: 1, stderr: fail.claude, stdout: '{"is_error":true}' } : { code: 0, stderr: '', stdout: JSON.stringify({ is_error: false, structured_output: { mot: 'claude' }, total_cost_usd: 0 }) });
  const codex = async (req) => {
    calls.push('codex');
    if (fail.codex) return { code: 1, stderr: fail.codex, stdout: '' };
    fs.writeFileSync(req.args[req.args.indexOf('-o') + 1], JSON.stringify({ mot: 'codex' }));
    return { code: 0, stdout: '', stderr: '' };
  };
  const gemini = async () => (calls.push('gemini'), fail.gemini ? { code: 1, stderr: fail.gemini, stdout: '' } : { code: 0, stderr: '', stdout: JSON.stringify({ response: '{"mot":"gemini"}' }) });
  const ollamaFetch = async () => (calls.push('ollama'), new Response(JSON.stringify({ message: { content: '{"mot":"ollama"}' } }), { status: 200 }));
  const cfg = buildConfig({ DATA_DIR: dataDir ?? tmpDir() });
  const config = { ...cfg, ai: { ...cfg.ai, exclude: [], ...ai } };
  const llm = createLlm(config, {
    runner: claude, detect: () => (on.includes('claude') ? ready : missing),
    codex: { runner: codex, detect: () => (on.includes('codex') ? ready : missing) },
    gemini: { runner: gemini, detect: () => (on.includes('gemini') ? ready : missing) },
    ollama: { fetchImpl: ollamaFetch, detect: () => (on.includes('ollama') ? { ...ready, model: 'm' } : missing) },
  });
  return { llm, calls, config };
}
const ask = (llm, task, content = 'x') => llm.json({ system: 's', content, schema: Schema, task });

test('routage : ordre recommandé par tâche, préfiltrage jamais routé, choix personnalisé avec secours', () => {
  assert.deepEqual(GROUPS, ['analysis', 'letter', 'reply', 'interview', 'profile']);
  assert.equal(groupOf('score'), 'analysis');
  assert.equal(groupOf('classify'), 'reply');
  assert.equal(groupOf('inconnue'), 'interview');
  assert.deepEqual(resolveChain({ task: 'score' }), ['gemini', 'antigravity', 'codex', 'claude', 'ollama'], 'analyse : Gemini d’abord');
  assert.ok(AUTO_ORDER.analysis.includes('google'), 'Gemini (API) prévu dans l’ordre recommandé');
  assert.deepEqual(resolveChain({ task: 'letter' }), ['claude', 'codex', 'gemini', 'antigravity', 'ollama'], 'sans clé API Gemini activée : pas de « google » dans l’ordre');
  assert.deepEqual(resolveChain({ task: 'score', extra: ['google'] }), ['google', 'gemini', 'antigravity', 'codex', 'claude', 'ollama'], 'Gemini (API) dans l’ordre auto quand il est activé');
  assert.deepEqual(resolveChain({ task: 'letter', extra: ['google'] }), ['claude', 'codex', 'google', 'gemini', 'antigravity', 'ollama'], 'lettres : Claude d’abord, Gemini en repli');
  assert.deepEqual(resolveChain({ task: 'letter', routes: { letter: 'gemini' } }), ['gemini', 'claude', 'codex', 'antigravity', 'ollama']);
  assert.deepEqual(resolveChain({ task: 'letter', routes: { letter: 'gemini' }, fallback: false }), ['gemini']);
  assert.equal(resolveChain({ task: 'score', routes: { analysis: 'local' } }), null);
  assert.deepEqual(resolveChain({ task: 'score', excluded: new Set(['codex']) }), ['gemini', 'antigravity', 'claude', 'ollama']);
  assert.deepEqual(resolveChain({ task: 'score', master: 'gemini' }), ['gemini']);
  assert.deepEqual(resolveChain({ task: 'score', master: 'both', fast: 'codex', main: 'claude' }), ['codex', 'claude']);
  assert.deepEqual(resolveChain({ task: 'letter', master: 'both', fast: 'codex', main: 'claude' }), ['claude', 'codex']);
});

test('mode Automatique : analyse → Gemini, rédaction à Claude d’abord, secours quand un moteur est indisponible', async () => {
  const a = fakeLlm({ ai: { engine: 'auto', cache: false } });
  assert.equal((await ask(a.llm, 'score')).mot, 'gemini');
  assert.equal((await ask(a.llm, 'letter')).mot, 'claude');
  assert.equal((await ask(a.llm, 'classify')).mot, 'gemini');
  assert.equal((await ask(a.llm, 'interview')).mot, 'claude');
  assert.deepEqual(a.llm.chainOf('letter'), ['claude', 'codex', 'gemini', 'antigravity', 'ollama']);
  // Codex absent : l'analyse passe à Claude ; Claude absent aussi : Gemini
  const b = fakeLlm({ ai: { engine: 'auto', cache: false }, ready: ['claude', 'ollama'] });
  assert.equal((await ask(b.llm, 'score')).mot, 'claude');
  const c = fakeLlm({ ai: { engine: 'auto', cache: false }, ready: ['ollama'] });
  assert.equal((await ask(c.llm, 'score')).mot, 'ollama');
  // Gemini en limite d'usage : repli sur le suivant pour la suite de l'exécution
  const d = fakeLlm({ ai: { engine: 'auto', cache: false, exclude: ['antigravity'] }, fail: { gemini: 'usage limit reached' } });
  assert.equal((await ask(d.llm, 'score', 'a')).mot, 'codex');
  assert.equal((await ask(d.llm, 'score', 'b')).mot, 'codex');
  assert.equal(d.calls.filter((x) => x === 'gemini').length, 1, 'Gemini n’est plus sollicité après sa limite');
  assert.match(d.llm.engines.gemini.reason, /quota de Gemini atteint/);
  // aucun moteur : erreur « indisponible » (les appelants retombent sur les règles)
  const e = fakeLlm({ ai: { engine: 'auto' }, ready: [] });
  assert.equal(e.llm.available, false);
  await assert.rejects(() => ask(e.llm, 'score'), (err) => err.unavailable === true);
});

test('moteur par tâche : choix personnalisé, secours désactivable, tâche confiée aux règles locales, moteur exclu', async () => {
  const a = fakeLlm({ ai: { engine: 'auto', cache: false, routes: { letter: 'gemini', analysis: 'local', reply: 'auto', interview: 'auto', profile: 'auto' } } });
  assert.equal((await ask(a.llm, 'letter')).mot, 'gemini');
  assert.equal(a.llm.availableFor('score'), false, 'analyse confiée aux règles locales');
  assert.equal(a.llm.availableFor('letter'), true);
  await assert.rejects(() => ask(a.llm, 'score'), /traitement local/);
  const noFallback = fakeLlm({ ai: { engine: 'auto', cache: false, fallback: false, routes: { letter: 'gemini' } }, ready: ['claude'] });
  await assert.rejects(() => ask(noFallback.llm, 'letter'), (e) => e.unavailable);
  const ex = fakeLlm({ ai: { engine: 'auto', cache: false, exclude: ['gemini', 'antigravity'] } });
  assert.equal((await ask(ex.llm, 'score')).mot, 'codex');
  // moteur unique imposé (comportement historique) : pas de secours
  const only = fakeLlm({ ai: { engine: 'gemini', cache: false } });
  assert.equal((await ask(only.llm, 'letter')).mot, 'gemini');
  assert.equal(only.llm.mode, 'gemini');
  // couplage historique Claude + ChatGPT conservé
  const both = fakeLlm({ ai: { engine: 'both', cache: false, fastEngine: 'codex', mainEngine: 'claude' } });
  assert.equal((await ask(both.llm, 'score')).mot, 'codex');
  assert.equal((await ask(both.llm, 'letter')).mot, 'claude');
});

test('cache et regroupement : une même demande n’appelle jamais deux fois un moteur ; les lettres ne sont pas resservies', async () => {
  const dir = tmpDir();
  const a = fakeLlm({ ai: { engine: 'auto', cache: true, persist: true }, dataDir: dir });
  const [r1, r2] = await Promise.all([ask(a.llm, 'score', 'annonce 1'), ask(a.llm, 'score', 'annonce 1')]);
  assert.deepEqual([r1.mot, r2.mot], ['gemini', 'gemini']);
  assert.equal(a.calls.length, 1, 'deux demandes identiques simultanées = un seul appel');
  await ask(a.llm, 'score', 'annonce 1');
  assert.equal(a.calls.length, 1, 'cache');
  await ask(a.llm, 'score', 'annonce 2');
  assert.equal(a.calls.length, 2);
  assert.equal(a.llm.stats.cacheHits, 1);
  assert.equal(a.llm.stats.deduped, 1);
  // le cache survit à un redémarrage (fichiers dans data/ai-cache) et ne dépend pas du moteur
  const b = fakeLlm({ ai: { engine: 'auto', cache: true, persist: true }, dataDir: dir, ready: ['codex'] });
  assert.equal((await ask(b.llm, 'score', 'annonce 1')).mot, 'gemini');
  assert.equal(b.calls.length, 0);
  assert.ok(fs.readdirSync(path.join(dir, 'ai-cache')).length >= 2);
  // lettres : jamais depuis le cache ; fresh contourne le cache
  await ask(a.llm, 'letter', 'x');
  await ask(a.llm, 'letter', 'x');
  assert.deepEqual(a.calls.slice(2), ['claude', 'claude'], 'chaque lettre est redemandée à Claude');
  await a.llm.json({ system: 's', content: 'annonce 1', schema: Schema, task: 'score', fresh: true });
  assert.equal(a.calls.length, 5);
  assert.equal(a.llm.cache.clear() >= 2, true);
  const off = fakeLlm({ ai: { engine: 'auto', cache: false } });
  await ask(off.llm, 'score', 'z');
  await ask(off.llm, 'score', 'z');
  assert.equal(off.calls.length, 2, 'cache désactivé');
  // clé de cache : change si la consigne, le contenu ou le schéma change
  const k = (o) => cacheKey({ task: 'score', system: 's', parts: [{ type: 'text', text: 'a' }], schemaJson: '{}', ...o });
  assert.notEqual(k({}), k({ system: 't' }));
  assert.notEqual(k({}), k({ parts: [{ type: 'text', text: 'b' }] }));
  assert.equal(k({}), k({}));
  const c = createAiCache({ ttlDays: 1, now: () => 0 });
  c.set('x', { a: 1 }, 'claude');
  assert.deepEqual(c.get('x').data, { a: 1 });
  assert.equal(createAiCache({ ttlDays: 1, now: (() => { let t = 0; return () => (t += 2 * 86400_000); })() }).get('inconnu'), null);
});

test('plafonds par moteur : par exécution et par jour (persistant), l’appel suivant passe au moteur de secours', async () => {
  const a = fakeLlm({ ai: { engine: 'auto', cache: false, exclude: ['antigravity'], limits: { claude: {}, gemini: { perRun: 2 }, ollama: {} } } });
  const out = [];
  for (let i = 0; i < 4; i++) out.push((await ask(a.llm, 'score', `o${i}`)).mot);
  assert.deepEqual(out, ['gemini', 'gemini', 'codex', 'codex'], 'plafond de 2 appels Gemini atteint');
  assert.match(a.llm.usage.blocked('gemini'), /AI_MAX_CALLS_GEMINI/);
  // plafond journalier conservé d'une exécution à l'autre
  const file = path.join(tmpDir(), 'usage.json');
  const caps = { gemini: { perDay: 2, perDayVar: 'AI_DAILY_GEMINI' } };
  const u1 = createUsage({ file, caps });
  u1.record('gemini');
  u1.record('gemini');
  const u2 = createUsage({ file, caps });
  assert.match(u2.blocked('gemini'), /par jour/);
  assert.equal(u2.perDay('gemini'), 2);
  let day = '2026-10-08';
  const u3 = createUsage({ file: null, caps, today: () => day });
  u3.record('gemini');
  u3.record('gemini');
  assert.ok(u3.blocked('gemini'));
  day = '2026-10-09';
  assert.equal(u3.blocked('gemini'), null, 'le compteur repart chaque jour');
  // quota par minute : espacement minimal
  const waits = [];
  const paced = createUsage({ caps: { gemini: { minGapMs: 1000 } } });
  await paced.pace('gemini', async (ms) => waits.push(ms));
  await paced.pace('gemini', async (ms) => waits.push(ms));
  assert.equal(waits.length, 1);
  assert.ok(waits[0] > 0 && waits[0] <= 1000);
});

test('Gemini CLI : arguments, environnement sans clé d’API, réponse JSON, une relance, quota et déconnexion', async () => {
  const seen = [];
  const mk = (replies) => {
    let i = 0;
    return createGeminiEngine({ geminiBin: 'gemini', geminiModel: 'gemini-x', timeoutMs: 1000 }, {
      runner: async (req) => (seen.push(req), replies[Math.min(i++, replies.length - 1)]),
      detect: () => ready,
      env: { PATH: '/x', GEMINI_API_KEY: 'AIza-FAKE', GOOGLE_API_KEY: 'k', GOOGLE_GENAI_USE_VERTEXAI: 'true', HOME: '/h' },
    });
  };
  const ok = (response) => ({ code: 0, stderr: '', stdout: JSON.stringify({ session_id: 's', response, stats: {} }) });
  const e = mk([ok('```json\n{"mot":"salut"}\n```')]);
  assert.equal((await e.call({ system: 'sys', text: 'contenu', schema: Schema })).mot, 'salut');
  const r = seen[0];
  assert.deepEqual(r.args.slice(0, 1), ['-p']);
  assert.ok(r.args.includes('--output-format') && r.args[r.args.indexOf('--output-format') + 1] === 'json');
  assert.equal(r.args[r.args.indexOf('-m') + 1], 'gemini-x');
  assert.ok(!r.args.includes('--yolo') && !r.args.includes('-y'), 'aucun outil automatique');
  assert.match(r.args[1], /RÈGLES ABSOLUES/);
  assert.match(r.args[1], /schéma JSON/);
  assert.equal(r.env.GEMINI_API_KEY, undefined);
  assert.equal(r.env.GOOGLE_API_KEY, undefined);
  assert.equal(r.env.GOOGLE_GENAI_USE_VERTEXAI, undefined);
  assert.equal(r.env.GOOGLE_GENAI_USE_GCA, 'true', 'Login with Google imposé');
  assert.equal(r.env.NO_BROWSER, 'true');
  assert.ok(!fs.existsSync(r.cwd), 'dossier temporaire supprimé');
  assert.equal(scrubGeminiEnv({ GEMINI_API_KEY: 'x' }).GEMINI_API_KEY, undefined);
  // réponse invalide puis valide : une seule relance
  seen.length = 0;
  const e2 = mk([ok('pas du json'), ok('{"mot":"ok"}')]);
  assert.equal((await e2.call({ system: 's', text: 't', schema: Schema })).mot, 'ok');
  assert.equal(seen.length, 2);
  assert.match(seen[1].args[1], /PRÉCÉDENTE ÉTAIT INVALIDE/);
  // deux réponses invalides : erreur, pas de troisième appel
  seen.length = 0;
  await assert.rejects(() => mk([ok('x'), ok('y'), ok('{"mot":"z"}')]).call({ system: 's', text: 't', schema: Schema }), /Gemini/);
  assert.equal(seen.length, 2);
  // quota atteint : moteur désactivé pour la suite ; non connecté (sortie 41) aussi
  const lim = mk([{ code: 1, stderr: 'RESOURCE_EXHAUSTED: quota exceeded 429', stdout: '' }]);
  await assert.rejects(() => lim.call({ system: 's', text: 't', schema: Schema }), (err) => err.unavailable);
  assert.equal(lim.available, false);
  assert.match(lim.reason, /quota de Gemini/);
  const out = mk([{ code: 41, stderr: 'Manual authorization is required', stdout: '' }]);
  await assert.rejects(() => out.call({ system: 's', text: 't', schema: Schema }), (err) => err.unavailable);
  assert.match(out.reason, /Login with Google/);
});

test('Gemini CLI : détection (absent, non connecté, clé d’API refusée, compte Google accepté)', () => {
  const sp = (status = 0) => () => ({ status, stdout: '0.63.0\n' });
  const home = tmpDir();
  const env = { GEMINI_CLI_HOME: home };
  assert.equal(detectGemini({ env, spawnSyncImpl: () => ({ error: new Error('ENOENT'), status: null }) }).state, 'missing');
  assert.equal(detectGemini({ env, spawnSyncImpl: sp() }).state, 'not-logged-in');
  fs.mkdirSync(path.join(home, '.gemini'));
  fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), '{"access_token":"SECRET-NE-PAS-LIRE"}');
  const okr = detectGemini({ env, spawnSyncImpl: sp() });
  assert.deepEqual([okr.state, okr.authMethod], ['ready', 'google']);
  assert.ok(!JSON.stringify(okr).includes('SECRET'), 'aucun jeton lu');
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'gemini-api-key' } } }));
  const api = detectGemini({ env, spawnSyncImpl: sp() });
  assert.equal(api.state, 'refused');
  assert.match(api.reason, /clé d’API/);
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), JSON.stringify({ security: { auth: { selectedType: 'oauth-personal' } } }));
  assert.equal(detectGemini({ env, spawnSyncImpl: sp() }).state, 'ready');
});

test('Ollama : schéma de sortie envoyé, relance unique, modèle absent, hôte distant refusé, détection', async () => {
  const bodies = [];
  const mk = (replies, ai = {}) => {
    let i = 0;
    return createOllamaEngine({ ollamaHost: 'http://127.0.0.1:11434', ollamaModel: 'qwen2.5:7b', timeoutMs: 1000, ...ai }, {
      detect: () => ({ ...ready, model: 'qwen2.5:7b' }),
      fetchImpl: async (url, init) => {
        bodies.push({ url, body: JSON.parse(init.body) });
        const r = replies[Math.min(i++, replies.length - 1)];
        return r instanceof Error ? Promise.reject(r) : new Response(r.body ?? JSON.stringify({ message: { content: r.content } }), { status: r.status ?? 200 });
      },
    });
  };
  const e = mk([{ content: '{"mot":"local"}' }]);
  assert.equal((await e.call({ system: 's', text: 't', schema: Schema })).mot, 'local');
  assert.equal(bodies[0].url, 'http://127.0.0.1:11434/api/chat');
  assert.equal(bodies[0].body.model, 'qwen2.5:7b');
  assert.equal(bodies[0].body.stream, false);
  assert.equal(bodies[0].body.format.additionalProperties, false);
  assert.equal(bodies[0].body.options.temperature, 0);
  bodies.length = 0;
  assert.equal((await mk([{ content: 'blabla' }, { content: '{"mot":"ok"}' }]).call({ system: 's', text: 't', schema: Schema })).mot, 'ok');
  assert.equal(bodies.length, 2);
  bodies.length = 0;
  await assert.rejects(() => mk([{ content: 'a' }, { content: 'b' }, { content: '{"mot":"c"}' }]).call({ system: 's', text: 't', schema: Schema }), /Ollama/);
  assert.equal(bodies.length, 2);
  const nf = mk([{ status: 404, body: '{}' }]);
  await assert.rejects(() => nf.call({ system: 's', text: 't', schema: Schema }), (err) => err.unavailable);
  assert.match(nf.reason, /ollama pull/);
  const down = mk([Object.assign(new Error('fetch failed'), { cause: { code: 'ECONNREFUSED' } })]);
  await assert.rejects(() => down.call({ system: 's', text: 't', schema: Schema }), (err) => err.unavailable);
  assert.equal(down.available, false);
  // détection : sous-processus simulé
  const sp = (status, stdout = '') => () => ({ status, stdout });
  assert.equal(detectOllama({ spawnSyncImpl: sp(2) }).state, 'missing');
  assert.equal(detectOllama({ spawnSyncImpl: sp(0, '[]') }).state, 'no-model');
  const rdy = detectOllama({ spawnSyncImpl: sp(0, '["llama3.2:3b","qwen2.5:7b"]') });
  assert.deepEqual([rdy.state, rdy.model, rdy.authMethod], ['ready', 'llama3.2:3b', 'local']);
  assert.equal(detectOllama({ model: 'qwen2.5', spawnSyncImpl: sp(0, '["llama3.2:3b","qwen2.5:7b"]') }).model, 'qwen2.5:7b');
  assert.equal(detectOllama({ model: 'absent', spawnSyncImpl: sp(0, '["llama3.2:3b"]') }).state, 'no-model');
  const remote = detectOllama({ host: 'http://192.168.1.20:11434', spawnSyncImpl: sp(0, '["m"]') });
  assert.equal(remote.state, 'refused');
  assert.equal(detectOllama({ host: 'http://192.168.1.20:11434', allowRemote: true, spawnSyncImpl: sp(0, '["m"]') }).state, 'ready');
});

test('Codex CLI / ChatGPT : détection par compte ChatGPT, clé d’API refusée ; erreurs 401 → déconnecté', () => {
  const r = (status, out) => () => ({ status, stdout: out, stderr: '' });
  const seq = (...rs) => { let i = 0; return (...a) => rs[Math.min(i++, rs.length - 1)](...a); };
  assert.equal(detectCodex({ spawnSyncImpl: () => ({ error: new Error('x'), status: null }) }).state, 'missing');
  assert.equal(detectCodex({ spawnSyncImpl: seq(r(0, 'codex-cli 0.162.0'), r(1, 'Not logged in')) }).state, 'not-logged-in');
  assert.equal(detectCodex({ spawnSyncImpl: seq(r(0, 'codex-cli 0.162.0'), r(0, 'Logged in using an API key - sk-***')) }).state, 'refused');
  const ok = detectCodex({ spawnSyncImpl: seq(r(0, 'codex-cli 0.162.0'), r(0, 'Logged in using ChatGPT')) });
  assert.deepEqual([ok.state, ok.authMethod], ['ready', 'chatgpt']);
  assert.equal(classifyFailure('ERROR: unexpected status 401 Unauthorized: Missing bearer or basic authentication'), 'auth');
  assert.equal(classifyFailure('You have hit your usage limit. Try again in 3 days'), 'limit');
  assert.equal(classifyFailure('erreur quelconque'), 'other');
});

test('réponses JSON : blocs de code, texte autour, schéma non respecté', () => {
  assert.equal(parseJsonAnswer('```json\n{"mot":"a"}\n```', Schema).data.mot, 'a');
  assert.equal(parseJsonAnswer('Voici : {"mot":"b"} voilà', Schema).data.mot, 'b');
  assert.equal(parseJsonAnswer('{"autre":1}', Schema).ok, false);
  assert.equal(parseJsonAnswer('rien', Schema).ok, false);
});

test('configuration : AI_ENGINE=auto par défaut, choix par tâche, exclusions, plafonds par défaut, pas de clé d’API lue', () => {
  const c = buildConfig({ DATA_DIR: tmpDir(), AI_ROUTE_LETTER: 'Gemini', AI_ROUTE_ANALYSIS: 'local', AI_ROUTE_REPLY: 'nimporte', AI_EXCLUDE: 'ollama, codex', GEMINI_API_KEY: 'AIza-FAKE', OPENAI_API_KEY: 'sk-FAKE' });
  assert.equal(c.ai.engine, 'auto');
  assert.deepEqual(c.ai.routes, { analysis: 'local', letter: 'gemini', reply: 'auto', interview: 'auto', profile: 'auto' });
  assert.deepEqual(c.ai.exclude, ['ollama', 'codex']);
  assert.equal(c.ai.limits.gemini.perDay, 900);
  assert.equal(c.ai.cache, true);
  assert.ok(!JSON.stringify(c).includes('AIza-FAKE') && !JSON.stringify(c).includes('sk-FAKE'));
  assert.equal(buildConfig({ AI_ENGINE: 'gemini' }).ai.engine, 'gemini');
  assert.equal(buildConfig({ AI_ENGINE: 'n’importe' }).ai.engine, 'auto');
});

// ── vérification contre les VRAIS programmes, quand ils sont installés (sinon ignoré) ────────────────────────────
import { spawnSync } from 'node:child_process';
const help = (bin, args) => {
  const r = spawnSync(bin, args, { encoding: 'utf8', timeout: 30000 });
  return r.error || r.status !== 0 ? null : `${r.stdout}\n${r.stderr}`;
};
const codexHelp = help('codex', ['exec', '--help']);
const geminiHelp = help('gemini', ['--help']);

test('contrat avec le vrai Codex CLI : tous les arguments utilisés existent', { skip: !codexHelp && 'codex non installé' }, () => {
  for (const flag of ['--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '--output-schema', '--output-last-message', '--sandbox', '--cd', '--model']) assert.ok(codexHelp.includes(flag), flag);
  assert.match(codexHelp, /read-only/);
});

test('contrat avec le vrai Gemini CLI : -p, --output-format json, --skip-trust existent', { skip: !geminiHelp && 'gemini non installé' }, () => {
  for (const flag of ['--prompt', '--output-format', '--skip-trust', '--model']) assert.ok(geminiHelp.includes(flag), flag);
  assert.match(geminiHelp, /json/);
});

// ── menu terminal ───────────────────────────────────────────────────────────────────────────────────────────────
import { makeCtx } from './helpers.js';

test('lettres : Claude par défaut ; « alterner » fait se relayer Claude et ChatGPT seulement', async () => {
  const run = async (routes) => {
    const a = fakeLlm({ ai: { engine: 'auto', cache: false, exclude: ['antigravity', 'ollama'], routes } });
    const used = [];
    for (let i = 0; i < 4; i++) used.push((await ask(a.llm, 'letter', `l${i}`)).mot);
    return used;
  };
  assert.deepEqual(await run({}), ['claude', 'claude', 'claude', 'claude']);
  assert.deepEqual(await run({ letter: 'alterne' }), ['claude', 'codex', 'claude', 'codex']);
});
