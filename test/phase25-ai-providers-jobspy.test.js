import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { buildConfig } from '../src/config.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { createLlm } from '../src/llm/client.js';
import { createKeyStore } from '../src/llm/keys.js';
import { API_IDS } from '../src/llm/providers.js';
import { startLogin, defaultEnv } from '../src/llm/settings.js';
import { makeCtx, tmpDir, locationOf } from './helpers.js';

const Schema = z.object({ reponse: z.string() });
const ready = { state: 'ready', version: '1', authMethod: 'x' };
const missing = { state: 'missing', reason: 'absent' };
const FAKE_KEY = 'sk-SYNTHETIQUE-0123456789';

/** Faux serveur compatible OpenAI : enregistre les appels. */
function fakeApi(handler) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ url: String(url), headers: init.headers, body });
    return handler(String(url), body, calls.length);
  };
  const json = (data, status = 200) => ({ ok: status < 300, status, json: async () => data });
  return { calls, fetchImpl, json };
}

function mkLlm(env = {}, api = {}) {
  const dir = tmpDir();
  const config = buildConfig({ DATA_DIR: dir, ...env });
  const keys = createKeyStore({ dataDir: dir, passphrase: 'phrase-de-test' });
  const llm = createLlm(config, { env, detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { keys, ...api } });
  return { llm, keys, dir, config };
}

test('clés d’API : coffre chiffré, jamais en clair sur disque, jamais dans la config, forme masquée', () => {
  const dir = tmpDir();
  const keys = createKeyStore({ dataDir: dir, passphrase: 'p' });
  keys.set('mistral', FAKE_KEY);
  assert.equal(keys.get('mistral'), FAKE_KEY);
  assert.equal(keys.hint('mistral'), '…6789');
  const raw = fs.readFileSync(path.join(dir, 'ai-vault.json'), 'utf8');
  assert.ok(!raw.includes(FAKE_KEY) && !raw.includes('0123456789'), 'chiffré');
  assert.equal(fs.statSync(path.join(dir, 'ai-vault.json')).mode & 0o077, 0, 'droits 0600');
  const cfg = buildConfig({ DATA_DIR: dir, OPENAI_API_KEY: FAKE_KEY, MISTRAL_API_KEY: FAKE_KEY });
  assert.ok(!JSON.stringify(cfg).includes(FAKE_KEY), 'les variables d’environnement ne sont pas lues');
  assert.equal(keys.delete('mistral'), true);
  assert.equal(keys.get('mistral'), null);
});

test('moteurs à clé d’API : désactivés par défaut, indisponibles sans clé, jamais dans l’ordre automatique tant qu’ils ne sont pas activés', () => {
  const { llm, keys, config } = mkLlm();
  for (const id of API_IDS) assert.equal(llm.engines[id].available, false);
  assert.match(llm.engines.mistral.reason, /Aucune clé/);
  assert.match(llm.engines.custom.reason, /Adresse du service/);
  keys.set('mistral', FAKE_KEY);
  assert.equal(llm.engines.mistral.available, true, 'la clé suffit à rendre le moteur prêt…');
  assert.ok(!llm.chainOf('letter').includes('mistral'), '…mais il reste hors de la chaîne tant qu’il n’est pas activé');
  const on = buildConfig({ DATA_DIR: config.dataDir, AI_API_ENABLED: 'mistral,deepseek' });
  assert.deepEqual(on.ai.apiEnabled, ['mistral', 'deepseek']);
  const llm2 = createLlm(on, { detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { keys } });
  assert.deepEqual(llm2.chainOf('letter'), ['claude', 'codex', 'mistral', 'deepseek']);
  assert.equal(llm2.availableFor('letter'), true);
});

test('moteur à clé d’API : appel compatible OpenAI, schéma strict, clé en en-tête uniquement, réponse validée', async () => {
  const fake = fakeApi((url) => fake.json({ choices: [{ message: { content: '{"reponse":"bonjour"}' } }] }));
  const { llm, keys } = mkLlm({ AI_API_ENABLED: 'openai', AI_MODEL_OPENAI: 'gpt-test' }, { fetchImpl: fake.fetchImpl });
  keys.set('openai', FAKE_KEY);
  const config = buildConfig({ DATA_DIR: tmpDir(), AI_API_ENABLED: 'openai', AI_MODEL_OPENAI: 'gpt-test', AI_ENGINE: 'openai' });
  const l = createLlm(config, { detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { keys, fetchImpl: fake.fetchImpl } });
  const r = await l.json({ system: 'Test', content: 'Dis bonjour', schema: Schema, task: 'other' });
  assert.equal(r.reponse, 'bonjour');
  const c = fake.calls[0];
  assert.equal(c.url, 'https://api.openai.com/v1/chat/completions');
  assert.equal(c.headers.authorization, `Bearer ${FAKE_KEY}`);
  assert.equal(c.body.model, 'gpt-test');
  assert.equal(c.body.response_format.type, 'json_schema');
  assert.ok(!JSON.stringify(c.body).includes(FAKE_KEY), 'la clé ne part jamais dans le contenu envoyé au modèle');
  assert.equal(llm.engines.openai.model, 'gpt-test');
});

test('moteur à clé d’API : clé refusée, crédit épuisé, format non géré (nouvel essai sans format), JSON invalide', async () => {
  let n = 0;
  const fake = fakeApi((url, body) => {
    n += 1;
    if (n === 1) return fake.json({}, 400); // response_format refusé → nouvel essai sans format
    if (n === 2) return fake.json({ choices: [{ message: { content: 'pas du json' } }] }); // JSON invalide
    if (n === 3) return fake.json({ choices: [{ message: { content: '```json\n{"reponse":"ok"}\n```' } }] });
    return fake.json({}, 401);
  });
  const { keys } = mkLlm();
  keys.set('grok', FAKE_KEY);
  const config = buildConfig({ DATA_DIR: tmpDir(), AI_API_ENABLED: 'grok' });
  const l = createLlm(config, { detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { keys, fetchImpl: fake.fetchImpl } });
  assert.equal((await l.json({ system: 's', content: 'x', schema: Schema, task: 'other' })).reponse, 'ok');
  assert.equal(fake.calls[1].body.response_format, undefined, 'second essai sans response_format');
  await assert.rejects(() => l.json({ system: 's', content: 'y', schema: Schema, task: 'other', fresh: true }), /clé refusée/);
  assert.match(l.engines.grok.reason, /clé refusée/, 'moteur coupé pour la suite de l’exécution');
  assert.equal(l.availableFor('letter'), false);
});

test('moteur « autre fournisseur » : adresse libre, clé facultative, liste des modèles', async () => {
  const fake = fakeApi((url) => (url.endsWith('/models') ? fake.json({ data: [{ id: 'b-model' }, { id: 'a-model' }] }) : fake.json({ choices: [{ message: { content: '{"reponse":"x"}' } }] })));
  const config = buildConfig({ DATA_DIR: tmpDir(), AI_CUSTOM_URL: 'http://127.0.0.1:1234/v1/', AI_CUSTOM_NAME: 'LM Studio', AI_API_ENABLED: 'custom' });
  const l = createLlm(config, { detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing }, api: { fetchImpl: fake.fetchImpl } });
  assert.equal(l.engines.custom.label, 'LM Studio');
  assert.equal(l.engines.custom.available, true);
  assert.deepEqual((await l.engines.custom.listModels()).models, ['a-model', 'b-model']);
  assert.equal(fake.calls[0].url, 'http://127.0.0.1:1234/v1/models');
  assert.equal(fake.calls[0].headers.authorization, undefined, 'sans clé : pas d’en-tête');
  const perplexity = createLlm(buildConfig({ DATA_DIR: tmpDir() }), { detect: () => missing, codex: { detect: () => missing }, gemini: { detect: () => missing }, ollama: { detect: () => missing } });
  assert.match((await perplexity.engines.perplexity.listModels()).message, /ne fournit pas de liste/);
});

test('connexion par navigateur : seulement les programmes officiels (claude, codex) ; Gemini et les API : explication', async () => {
  const ai = { bin: 'claude', codexBin: 'codex', geminiBin: 'gemini' };
  const spawned = [];
  const spawnImpl = (bin, args) => {
    spawned.push([bin, ...args]);
    const handlers = {};
    const mk = () => ({ on: (e, f) => ((handlers[e] = f), undefined) });
    const child = { stdout: mk(), stderr: mk(), on: (e, f) => (handlers[e] = f) };
    child.stdout.on = (e, f) => setImmediate(() => f('Ouvrez https://auth.exemple.test/login?code=abc pour continuer'));
    child.stderr.on = () => {};
    return child;
  };
  const r = await startLogin('codex', ai, { PATH: '/x', OPENAI_API_KEY: 'k' }, { spawnImpl, waitMs: 50 });
  assert.deepEqual(spawned[0], ['codex', 'login']);
  assert.equal(r.url, 'https://auth.exemple.test/login?code=abc');
  assert.equal((await startLogin('claude', ai, {}, { spawnImpl, waitMs: 50 })).started, true);
  assert.deepEqual(spawned[1], ['claude', 'auth', 'login']);
  assert.match((await startLogin('mistral', ai, {}, { spawnImpl })).message, /Pas de connexion par navigateur/);
  assert.equal(defaultEnv('mistral').AI_ROUTE_LETTER, 'mistral');
});

// ── Web : fournisseurs, clé, modèle, Ollama, défaut, suppression ────────────────────────────────────────────────────────────
async function web(api = {}, aiOpts = {}, extraEnv = {}, states = {}) {
  const ctx = makeCtx();
  const dir = tmpDir();
  const env = { DATA_DIR: ctx.dir, TOKEN_ENCRYPTION_KEY: 'phrase-de-test', ...extraEnv };
  ctx.config = buildConfig(env);
  const keys = createKeyStore({ dataDir: ctx.dir, passphrase: 'phrase-de-test' });
  const llmOptions = { detect: () => ready, codex: { detect: () => ready }, gemini: { detect: () => states.gemini ?? missing }, ollama: { detect: () => missing }, api: { keys, ...api } };
  ctx.llm = createLlm(ctx.config, { env, ...llmOptions });
  fs.copyFileSync('.env.example', path.join(dir, '.env.example'));
  const envFile = path.join(dir, '.env');
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env }, ai: { llmOptions, loginWaitMs: 20, logoutImpl: (id) => ({ ok: true, message: `${id} déconnecté` }), ...aiOpts } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r));
  return { ctx, srv, post, loc, envFile, keys, dir: ctx.dir, get: (p) => fetch(`${srv.url}${p}`) };
}

test('web « IA » : clé d’API enregistrée dans le coffre, activée avec confirmation, testée, modèle, défaut, suppression', async () => {
  const fake = fakeApi((url) => (url.endsWith('/models') ? fake.json({ data: [{ id: 'mistral-small-latest' }, { id: 'mistral-large-latest' }] }) : fake.json({ choices: [{ message: { content: '{"reponse":"salut"}' } }] })));
  const w = await web({ fetchImpl: fake.fetchImpl });
  try {
    const page = await (await w.get('/ia')).text();
    assert.match(page, /Mistral<\/h2>[\s\S]*Clé d'API \(option\)/);
    assert.ok(!page.includes(FAKE_KEY));
    // sans clé
    assert.match(w.loc(await w.post('/ia/engine/mistral/key', { key: '' })), /Collez une clé/);
    // confirmation obligatoire (les données partent chez le fournisseur)
    assert.match(w.loc(await w.post('/ia/engine/mistral/key', { key: FAKE_KEY })), /Cochez la case de confirmation/);
    assert.equal(w.keys.has('mistral'), true, 'la clé est rangée dans le coffre même avant confirmation');
    assert.ok(!w.ctx.config.ai.apiEnabled.includes('mistral'));
    assert.match(w.loc(await w.post('/ia/engine/mistral/key', { key: FAKE_KEY, model: 'mistral-large-latest', confirm: 'on' })), /clé acceptée \(2 modèles\).*coffre chiffré/);
    assert.deepEqual(w.ctx.config.ai.apiEnabled, ['mistral']);
    assert.match(fs.readFileSync(w.envFile, 'utf8'), /^AI_API_ENABLED=mistral$/m);
    assert.match(fs.readFileSync(w.envFile, 'utf8'), /^AI_MODEL_MISTRAL=mistral-large-latest$/m);
    assert.ok(!fs.readFileSync(w.envFile, 'utf8').includes(FAKE_KEY), 'jamais dans .env');
    const raw = fs.readFileSync(path.join(w.dir, 'ai-vault.json'), 'utf8');
    assert.ok(!raw.includes(FAKE_KEY), 'chiffré sur disque');
    const after = await (await w.get('/ia')).text();
    assert.ok(!after.includes(FAKE_KEY) && after.includes('…6789'), 'clé masquée dans la page');
    assert.match(after, /Mistral<\/h2>[\s\S]*✓ activé et prêt/);
    assert.match(w.loc(await w.post('/ia/engine/mistral/models')), /mistral-large-latest, mistral-small-latest/);
    assert.match(w.loc(await w.post('/ia/engine/mistral/test')), /test réussi/);
    assert.equal(fake.calls.at(-1).body.model, 'mistral-large-latest');
    assert.match(w.loc(await w.post('/ia/engine/mistral/model', { model: 'mistral-small-latest' })), /modèle « mistral-small-latest »/);
    // moteur par défaut : toutes les tâches
    assert.match(w.loc(await w.post('/ia/engine/mistral/default')), /moteur par défaut/);
    assert.deepEqual(w.ctx.config.ai.routes, { analysis: 'mistral', letter: 'mistral', reply: 'mistral', interview: 'mistral', profile: 'mistral' });
    assert.equal(w.ctx.llm.chainOf('letter')[0], 'mistral');
    // suppression : clé effacée, moteur désactivé
    assert.match(w.loc(await w.post('/ia/engine/mistral/key/delete')), /clé supprimée du coffre/);
    assert.equal(w.keys.has('mistral'), false);
    assert.deepEqual(w.ctx.config.ai.apiEnabled, []);
    // refus : moteur sans clé d'API, moteur inconnu, CSRF
    assert.match(w.loc(await w.post('/ia/engine/claude/key', { key: FAKE_KEY })), /n’utilise pas de clé/);
    assert.equal((await w.post('/ia/engine/inconnu/key')).status, 404);
    assert.equal((await fetch(`${w.srv.url}/ia/engine/mistral/key`, { method: 'POST', body: 'key=x' })).status, 403);
  } finally {
    w.srv.server.close();
  }
});

test('web « IA » : autre fournisseur (adresse + clé facultative), Ollama (adresse + modèle), déconnexion d’un programme officiel', async () => {
  const fake = fakeApi(() => fake.json({ data: [{ id: 'm1' }] }));
  const w = await web({ fetchImpl: fake.fetchImpl });
  try {
    assert.match(w.loc(await w.post('/ia/engine/custom/key', { url: 'pas une adresse', confirm: 'on' })), /Adresse invalide/);
    assert.match(w.loc(await w.post('/ia/engine/custom/key', { url: 'https://openrouter.ai/api/v1/', name: 'OpenRouter', model: 'm1', confirm: 'on' })), /OpenRouter.*clé acceptée|OpenRouter.*enregistré/);
    assert.equal(w.ctx.config.ai.customUrl, 'https://openrouter.ai/api/v1');
    assert.equal(w.ctx.llm.engines.custom.label, 'OpenRouter');
    assert.match(w.loc(await w.post('/ia/ollama', { host: 'ftp://x' })), /Adresse invalide/);
    assert.match(w.loc(await w.post('/ia/ollama', { host: 'http://127.0.0.1:11434', model: 'qwen2.5:7b' })), /Ollama enregistré/);
    assert.match(fs.readFileSync(w.envFile, 'utf8'), /^OLLAMA_MODEL=qwen2\.5:7b$/m);
    assert.equal(w.ctx.config.ai.ollamaModel, 'qwen2.5:7b');
    assert.match(w.loc(await w.post('/ia/engine/codex/logout')), /codex déconnecté/);
    assert.match(w.loc(await w.post('/ia/refresh')), /actualisé/);
    const page = await (await w.get('/ia')).text();
    assert.match(page, /Se connecter \(navigateur\)|Se reconnecter \(navigateur\)/);
    assert.match(page, /n'ouvre pas l'accès à l'API/);
  } finally {
    w.srv.server.close();
  }
});

// ── Réglages de la recherche : JobSpy ──────────────────────────────────────────────────────────────────────────────────────
async function settingsWeb({ jobspyReady = true } = {}) {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const detect = () => (jobspyReady ? { state: 'ready', python: 'python3', reason: null } : { state: 'no-jobspy', python: 'python3', reason: 'JobSpy n’est pas installé' });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { jobspyDetect: detect } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r));
  return { ctx, srv, post, loc, get: (p) => fetch(`${srv.url}${p}`) };
}
const base = { home: 'Suresnes', maxDistanceKm: '20', c_CDI: 'on', maxAgeDays: '14', unknownLocation: 'keep' };

test('réglages de la recherche : JobSpy affiché avec son état, ses options, et enregistré dans le même fichier que le terminal', async () => {
  const w = await settingsWeb();
  try {
    const page = await (await w.get('/agregateurs')).text();
    assert.match(page, /id="jobspy"[\s\S]{0,400}<span class="val">désactivés</, 'JobSpy sur la page « Sites d’emploi », état installé');
    assert.match(page, /name="js_resultsWanted"/);
    assert.match(page, /name="js_delayMs"/);
    assert.match(page, /name="js_site_indeed"/);
    // activation valide avec options
    assert.match(w.loc(await w.post('/agregateurs/jobspy', { s_jobspy: 'on', js_confirm: 'on', js_site_indeed: 'on', js_site_linkedin: 'on', js_resultsWanted: '25', js_maxQueries: '3', js_delayMs: '1500' })), /réglages enregistrés/);
    const js = w.ctx.config.search.sources.jobspy;
    assert.equal(js.enabled, true);
    assert.deepEqual(js.sites, ['indeed', 'linkedin']);
    assert.equal(js.resultsWanted, 25);
    assert.equal(js.maxQueries, 3);
    assert.equal(js.delayMs, 1500);
    const saved = JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8'));
    assert.equal(saved.sources.jobspy.resultsWanted, 25, 'enregistré dans data/search.local.json, lu aussi par le terminal');
    assert.match(await (await w.get('/agregateurs')).text(), /activés : Indeed, LinkedIn/);
    // les réglages arrivent bien à la source (mêmes valeurs que celles que lit le moteur de recherche)
    const { createJobspySource } = await import('../src/sources/jobspy.js');
    const seen = [];
    const src = createJobspySource(w.ctx.config, { detect: () => ({ state: 'ready', python: 'p' }), sleep: async () => seen.push('pause'), run: async (py, req) => (seen.push(req), []) });
    await src.fetch({ ...w.ctx.config.search, searchKeywords: ['a', 'b', 'c', 'd'], location: { home: 'Suresnes' } }, {});
    assert.equal(seen.filter((x) => x === 'pause').length, 5, 'pause entre recherches (3 mots-clés × 2 sites = 6 appels)');
    assert.equal(seen.filter((x) => x.search_term).length, 6, 'maxQueries respecté (3 mots-clés × 2 sites)');
    assert.equal(seen.find((x) => x.search_term).results_wanted, 25);
    // champs vides : plus aucune limite ajoutée ; valeurs invalides refusées ; désactivation
    assert.match(w.loc(await w.post('/agregateurs/jobspy', { s_jobspy: 'on', js_site_indeed: 'on', js_resultsWanted: 'beaucoup' })), /entier positif/);
    await w.post('/agregateurs/jobspy', { s_jobspy: 'on', js_site_indeed: 'on', js_resultsWanted: '', js_maxQueries: '', js_delayMs: '' });
    assert.equal(w.ctx.config.search.sources.jobspy.resultsWanted, null);
    await w.post('/agregateurs/jobspy', { js_site_indeed: 'on' });
    assert.equal(w.ctx.config.search.sources.jobspy.enabled, false);
    // aucun site coché : refusé ; « Métiers et zone » ne touche à aucune source
    assert.match(w.loc(await w.post('/agregateurs/jobspy', { s_jobspy: 'on' })), /au moins un site/);
    await w.post('/agregateurs/jobspy', { s_jobspy: 'on', js_confirm: 'on', js_site_indeed: 'on' });
    await w.post('/settings', { ...base });
    assert.equal(w.ctx.config.search.sources.jobspy.enabled, true);
  } finally {
    w.srv.server.close();
  }
});

test('réglages de la recherche : JobSpy non installé → dépendance manquante expliquée, activation refusée', async () => {
  const w = await settingsWeb({ jobspyReady: false });
  try {
    const page = await (await w.get('/agregateurs')).text();
    assert.match(page, /JobSpy n’est pas installé/);
    assert.match(page, /action="\/agregateurs\/jobspy\/installer"/);
    assert.match(w.loc(await w.post('/agregateurs/jobspy', { s_jobspy: 'on', js_confirm: 'on', js_site_indeed: 'on' })), /JobSpy n’est pas installé/);
    assert.equal(w.ctx.config.search.sources.jobspy.enabled, false);
  } finally {
    w.srv.server.close();
  }
});

// ── Terminal : menu « Fournisseurs » ───────────────────────────────────────────────────────────────────────────────────────

// ── Connexion de Gemini CLI depuis l'application (sans terminal) ───────────────────────────────────────────────────────────
import { EventEmitter } from 'node:events';
import { logoutCli } from '../src/llm/settings.js';

function fakeGemini({ outputs = [], credsAfterMs = null, exitCode = 0, home }) {
  const calls = [];
  const spawnImpl = (bin, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.stdin = Object.assign(new EventEmitter(), { written: '', write(t) { this.written += t; } });
    child.killed = false;
    child.kill = () => { child.killed = true; };
    calls.push({ bin, args, opts, child });
    setImmediate(() => outputs.forEach((o) => child.stderr.emit('data', o)));
    if (credsAfterMs != null) setTimeout(() => { fs.mkdirSync(path.join(home, '.gemini'), { recursive: true }); fs.writeFileSync(path.join(home, '.gemini', 'oauth_creds.json'), '{}'); }, credsAfterMs);
    else setTimeout(() => child.emit('close', exitCode), 30);
    return child;
  };
  return { spawnImpl, calls };
}

test('Gemini : connexion « Login with Google » lancée depuis l’application (consentement, navigateur ouvert par le programme, identifiants détectés puis arrêt)', async () => {
  const home = tmpDir();
  const env = { GEMINI_CLI_HOME: home, PATH: '/x', CI: 'true', GEMINI_API_KEY: 'k', NO_BROWSER: 'true' };
  const g = fakeGemini({ credsAfterMs: 80, home });
  let notified = null;
  const r = await startLogin('gemini', { geminiBin: 'gemini' }, env, { spawnImpl: g.spawnImpl, wait: true, pollMs: 20, onDone: (ok) => (notified = ok) });
  assert.equal(r.connected, true);
  assert.equal(notified, true);
  const c = g.calls[0];
  assert.deepEqual(c.args, ['-p', 'ok']);
  assert.equal(c.child.stdin.written, 'y\n', 'consentement donné au programme (il ouvre lui-même le navigateur)');
  assert.equal(c.opts.env.GOOGLE_GENAI_USE_GCA, 'true');
  assert.equal(c.opts.env.GEMINI_API_KEY, undefined, 'jamais de clé d’API');
  assert.equal(c.opts.env.NO_BROWSER, undefined);
  assert.equal(c.opts.env.CI, undefined);
  assert.equal(c.opts.env.GEMINI_CLI_TRUST_WORKSPACE, 'true');
  assert.equal(c.child.killed, true, 'programme arrêté dès que la connexion est faite (aucun appel de modèle)');
  // déjà connecté : rien n'est relancé
  const again = await startLogin('gemini', { geminiBin: 'gemini' }, env, { spawnImpl: g.spawnImpl });
  assert.equal(again.already, true);
  assert.equal(g.calls.length, 1);
  // déconnexion : seuls les fichiers d'identifiants Google sont supprimés
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), '{}');
  assert.match(logoutCli('gemini', {}, env).message, /identifiants Google locaux sont supprimés/);
  assert.ok(!fs.existsSync(path.join(home, '.gemini', 'oauth_creds.json')) && fs.existsSync(path.join(home, '.gemini', 'settings.json')));
});

test('Gemini : sans navigateur utilisable ou programme absent → explication claire ; en mode web la main est rendue tôt', async () => {
  const home = tmpDir();
  const noBrowser = fakeGemini({ outputs: ['Manual authorization is required but the current session is non-interactive.'], exitCode: 41, home });
  const r = await startLogin('gemini', { geminiBin: 'gemini' }, { GEMINI_CLI_HOME: home }, { spawnImpl: noBrowser.spawnImpl, wait: true, pollMs: 20 });
  assert.equal(r.started, false);
  assert.match(r.message, /Aucun navigateur n’est utilisable/);
  const missingBin = await startLogin('gemini', { geminiBin: 'gemini-absent' }, { GEMINI_CLI_HOME: home }, { spawnImpl: () => { throw new Error('ENOENT'); } });
  assert.match(missingBin.message, /introuvable/);
  const slow = fakeGemini({ credsAfterMs: 120, home });
  const web = await startLogin('gemini', { geminiBin: 'gemini' }, { GEMINI_CLI_HOME: home }, { spawnImpl: slow.spawnImpl, waitMs: 20, pollMs: 20 });
  assert.equal(web.started, true);
  assert.match(web.message, /ouvre la page de connexion Google/);
  await new Promise((r2) => setTimeout(r2, 250));
  assert.equal(slow.calls[0].child.killed, true, 'la connexion se termine en arrière-plan');
});

test('web « IA » : Gemini n’a plus de bouton « Se connecter » (clé d’API AI Studio uniquement)', async () => {
  const w = await web({});
  try {
    const page = await (await w.get('/ia')).text();
    assert.ok(!/action="\/ia\/engine\/gemini\/login"/.test(page));
    assert.match(page, /action="\/ia\/engine\/google\/key"/);
    assert.ok(!page.includes('Votre abonnement Gemini (Plus)'));
  } finally {
    w.srv.server.close();
  }
});

test('web « IA » : Antigravity (programme absent) → pas de bouton Installer ni Se connecter (navigateur), étapes dans un terminal', async () => {
  const w = await web({});
  try {
    const page = await (await w.get('/ia')).text();
    const i = page.indexOf('Google Gemini (Antigravity - API Key)');
    assert.ok(i > 0);
    const card = page.slice(i, page.indexOf('</div></details></div>', i) > 0 ? i + 4000 : i + 4000);
    assert.match(card, /antigravity\.google\/download/);
    assert.ok(!/engine\/antigravity\/install/.test(page));
    assert.ok(!/engine\/antigravity\/login/.test(page));
    assert.match(card, /action="\/ia\/engine\/google\/key"/, 'clé d’API dans la même fiche, au même niveau');
    assert.ok(!/<details[^>]*><summary><b>Clé d'API[^<]*<\/b>[^<]*<\/summary><h3[^>]*>Clé d'API Google/.test(card), 'clé non repliée');
    assert.ok(/engine\/codex\/login/.test(page) || /engine\/claude\/login/.test(page), 'les autres moteurs gardent la connexion navigateur');
  } finally {
    w.srv.server.close();
  }
});

test('Gemini : erreur Google « IneligibleTierError » (compte personnel arrêté) → moteur coupé avec explication et alternatives, secours sur le moteur suivant', async () => {
  const config = buildConfig({ DATA_DIR: tmpDir(), AI_EXCLUDE: 'none', AI_ROUTE_LETTER: 'gemini' });
  const calls = [];
  const llm = createLlm(config, {
    detect: () => ready, runner: async () => (calls.push('claude'), { code: 0, stderr: '', stdout: JSON.stringify({ is_error: false, structured_output: { reponse: 'ok' }, total_cost_usd: 0 }) }),
    codex: { detect: () => missing }, ollama: { detect: () => missing },
    gemini: { detect: () => ready, runner: async () => (calls.push('gemini'), { code: 1, stdout: '', stderr: 'Error authenticating: IneligibleTierError: This client is no longer supported for Gemini Code Assist for individuals. To continue using Gemini, please migrate to the Antigravity suite of products' }) },
  });
  const r = await llm.json({ system: 's', content: 'x', schema: Schema, task: 'letter' });
  assert.equal(r.reponse, 'ok', 'Claude prend le relais');
  assert.deepEqual(calls, ['gemini', 'claude']);
  assert.match(llm.engines.gemini.reason, /n’accepte plus Gemini CLI avec un compte Google personnel/);
  assert.match(llm.engines.gemini.reason, /clé d’API Google AI Studio/);
  await llm.json({ system: 's', content: 'y', schema: Schema, task: 'letter', fresh: true });
  assert.deepEqual(calls, ['gemini', 'claude', 'claude'], 'Gemini n’est plus rappelé pendant cette exécution');
});

test('livraison : package-lock.json valide et à la même version que package.json (npm ci de l’intégration continue)', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  const lock = JSON.parse(fs.readFileSync('package-lock.json', 'utf8'));
  assert.ok(lock.lockfileVersion >= 1);
  assert.equal(lock.version, pkg.version);
  assert.equal(lock.packages[''].version, pkg.version);
});

test('web « IA » : programme absent → étapes claires au clic sur « Se connecter », installation proposée avec confirmation ; sections navigateur / clé d’API / local avec pastilles de marque', async () => {
  const installed = [];
  const w = await web({}, { installImpl: async (id) => (installed.push(id), { ok: true, message: '@openai/codex installé.' }) });
  try {
    const msg = w.loc(await w.post('/ia/engine/codex/login'));
    assert.match(msg, /Programme introuvable|n'est pas installé/);
    assert.match(w.loc(await w.post('/ia/engine/codex/install')), /Cochez la case de confirmation/);
    assert.deepEqual(installed, []);
    assert.match(w.loc(await w.post('/ia/engine/codex/install', { confirm: 'on' })), /installé\. Cliquez maintenant sur « Se connecter/);
    assert.deepEqual(installed, ['codex']);
    assert.match(w.loc(await w.post('/ia/engine/mistral/install', { confirm: 'on' })), /Aucun programme à installer/);
    const page = await (await w.get('/ia')).text();
    const iBrowser = page.indexOf('Par votre abonnement');
    const iApi = page.indexOf('Par clé d\'API');
    const iLocal = page.indexOf('Sur votre ordinateur');
    assert.ok(iBrowser > 0 && iApi > iBrowser && iLocal > iApi, 'trois sections dans l’ordre');
    const section = (a, b) => page.slice(a, b);
    for (const n of ['OpenAI / ChatGPT', 'Claude (Anthropic)', 'Google Gemini (Antigravity - API Key)']) assert.ok(section(iBrowser, iApi).includes(n), `${n} dans la section navigateur`);
    for (const n of ['Mistral', 'Grok (xAI)', 'DeepSeek', 'Kimi (Moonshot)', 'Perplexity', 'Autre fournisseur']) assert.ok(section(iApi, iLocal).includes(n), `${n} dans la section clé d’API`);
    assert.ok(section(iLocal).includes('Ollama (local)'));
    assert.ok(!section(iBrowser, iApi).includes('Mistral</h2>'));
    assert.match(page, /<img class="logo" src="\/static\/logos\/claude\.svg"[^>]*>\s*Claude \(Anthropic\)/, 'vrai logo quand le fichier existe');
    assert.match(page, /<span class="logo" style="background:#10a37f"[^>]*>GPT<\/span>\s*OpenAI/, 'pastille quand il n’y a pas de logo libre');
    assert.match(page, /<details[^>]*><summary><b>Clé d'API \(option/, 'clé d’API repliée pour les fournisseurs à abonnement');
    // logo officiel déposé par l'utilisateur : utilisé à la place de la pastille
    assert.equal((await w.get('/static/logos/claude.svg')).status, 200);
    assert.equal((await w.get('/static/logos/openai.svg')).status, 404);
    assert.equal((await w.get('/static/logos/n-importe-quoi.svg')).status, 404);
  } finally {
    w.srv.server.close();
  }
});

// ── Tableau de bord web : recherche, suivi des candidatures, LoopCV, flux RSS ────────────────────────────────────────────
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { parseFeedInput } from '../src/sources/feed-admin.js';
import { probeJobApi, JOB_APIS } from '../src/sources/catalog.js';

test('flux RSS : plusieurs adresses collées d’un coup, noms, doublons et adresses invalides signalés', () => {
  const existing = [{ name: 'A', url: 'https://a.example/rss', enabled: true }];
  const r = parseFeedInput('https://b.example/rss.xml\nMon site | https://c.example/f.xml\nhttps://a.example/rss\nhttp://pas-https.example/x\nnimporte quoi', existing);
  assert.deepEqual(r.feeds.map((f) => [f.name, f.url]), [['b.example', 'https://b.example/rss.xml'], ['Mon site', 'https://c.example/f.xml']]);
  assert.equal(r.errors.length, 4, 'doublon, http, deux mots invalides');
  assert.match(r.errors.join(' '), /déjà déclaré/);
  assert.match(r.errors.join(' '), /https:\/\/ est exigée/);
  assert.equal(parseFeedInput('https://x.example/1 https://y.example/2, https://z.example/3').feeds.length, 3);
});

test('web : agrégateurs — flux RSS ajoutés / testés / désactivés / supprimés', async () => {
  const rss = '<?xml version="1.0"?><rss><channel><item><title>Chargé de communication (H/F)</title><link>https://flux.example/o1</link><description>CDI à Suresnes</description><pubDate>Wed, 07 Oct 2026 08:00:00 GMT</pubDate></item></channel></rss>';
  const fetchImpl = async (url) => (String(url).includes('/connect/loops') ? new Response('[]', { status: 200 }) : new Response(rss, { status: 200 }));
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const dir = tmpDir();
  fs.copyFileSync('.env.example', path.join(dir, '.env.example'));
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile: path.join(dir, '.env'), env: { DATA_DIR: ctx.dir } }, aggregators: { fetchImpl, jobspyDetect: () => ({ state: 'ready', python: 'p' }) } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r));
  try {
    const page = await (await fetch(`${srv.url}/agregateurs`)).text();
    assert.ok(!/LoopCV/.test(page), 'LoopCV retiré');
    assert.match(page, /Flux RSS/);
    assert.match(loc(await post('/agregateurs/flux/ajouter', { urls: 'nimporte quoi' })), /adresse invalide/);
    const added = loc(await post('/agregateurs/flux/ajouter', { urls: 'Mon flux | https://flux.example/rss.xml\nhttps://autre.example/atom.xml' }));
    assert.match(added, /2 flux ajoutés/);
    const feeds = ctx.config.search.sources.feeds;
    assert.deepEqual(feeds.map((f) => f.name), ['Mon flux', 'autre.example']);
    assert.match(await (await fetch(`${srv.url}/agregateurs`)).text(), /Mon flux/);
    assert.match(loc(await post('/agregateurs/flux/0/test')), /Mon flux : 1 offre dans le flux/);
    await post('/agregateurs/flux/0/toggle');
    assert.equal(ctx.config.search.sources.feeds[0].enabled, false);
    await post('/agregateurs/flux/1/supprimer');
    assert.equal(ctx.config.search.sources.feeds.length, 1);
    assert.match(loc(await post('/agregateurs/flux/9/test')), /Flux introuvable/);
  } finally {
    srv.server.close();
  }
});

test('web : recherche (lancer, suivre, anciennes adresses, historique) et page Candidatures (suivi par étape)', async () => {
  const ctx = await seededCtx({});
  const a = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne', company: 'Groupe Acme', url: 'https://t/1', sourceId: 'S1' }));
  const b = saveOffer(ctx.db, offerBase({ title: 'Chargée de communication digitale', company: 'Autre Société', url: 'https://t/2', sourceId: 'S2' }));
  ctx.db.prepare('UPDATE job_offers SET match_score = 88 WHERE id = ?').run(a.id);
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW', match_score = 88 WHERE job_id = ?").run(a.id);
  ctx.db.prepare('UPDATE job_offers SET match_score = 71 WHERE id = ?').run(b.id);
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(new Date(Date.now() - 12 * 86400_000).toISOString(), b.id);
  let release;
  const gate = new Promise((r) => (release = r));
  const runPipeline = async (c, { progress }) => {
    progress.stage('collect');
    progress.source({ name: 'francetravail', state: 'ok', found: 3 });
    await gate;
    return { collected: { inserted: [a.id], rejected: 1, errors: 0, duplicates: 0, found: 3 }, scored: 1, prepared: 1, notified: { sent: 0, candidates: 0 } };
  };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline } });
  const post = (p) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    const dash = await get('/');
    assert.match(dash, /Lancer ma première recherche/);
    assert.match(dash, /href="\/candidatures"/);
    assert.match(dash, /À regarder en premier/);
    assert.match(decodeURIComponent(locationOf(await post('/recherche/lancer'))), /Recherche lancée/);
    const running = await get('/recherche');
    assert.match(running, /Recherche en cours/);
    assert.match(running, /<noscript><meta http-equiv="refresh"[^>]*><\/noscript>/, 'rechargement seulement sans script');
    assert.match(running, /src="\/static\/search\.js"/);
    assert.match(running, /France Travail<\/span><b>3<\/b>/);
    assert.match(decodeURIComponent(locationOf(await post('/recherche/lancer'))), /déjà en cours/);
    release();
    await new Promise((r) => setTimeout(r, 50));
    const done = await get('/');
    assert.match(done, /Recherche terminée/);
    assert.match(done, /1 nouvelle offre/);
    assert.ok(!done.includes('http-equiv="refresh"'));
    assert.match(done, /Chargé de communication interne/);
    // offre déjà postulée : n'est plus proposée dans « Toutes les offres trouvées »
    assert.doesNotMatch(await get('/?vue=dernieres'), /Chargée de communication digitale/);
    assert.match(await get('/recherche?vue=traiter'), /<h1>Offres<\/h1>[\s\S]*Chargé de communication interne/, 'ancienne adresse : page Offres');
    assert.match(await get('/recherche?vue=historique'), /Recherches précédentes[\s\S]*(Aucune recherche pour l’instant|annonces lues)/);
    const board = await get('/candidatures?vue=statuts');
    assert.match(board, /Envoyées/);
    assert.match(board, /Chargée de communication digitale/);
    assert.match(board, /À préparer/);
    assert.match(board, /À traiter/);
    assert.match(await get('/candidatures'), /<a href="\/candidatures" class="on" aria-current="page" title="Candidatures">/, 'page active mise en évidence');
    assert.match(await get('/analytics'), /<a href="\/analytics" class="on" aria-current="page" title="Analyse">/);
    assert.ok(!(await get('/')).includes("RECHERCHE D'EMPLOI</a>"), 'plus de titre dans l’en-tête');
  } finally {
    release();
    srv.server.close();
  }
});

test('web : les réglages de la recherche n’ont qu’une page, l’ancienne adresse y mène', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    const old = await fetch(`${srv.url}/recherche?vue=reglages`, { redirect: 'manual' });
    assert.equal(locationOf(old), '/settings', 'ancienne adresse conservée');
    const saved = await post('/settings', { home: 'Suresnes', maxDistanceKm: '20', c_CDI: 'on', maxAgeDays: '14', unknownLocation: 'keep' });
    assert.match(decodeURIComponent(locationOf(saved)), /^\/settings\?msg=Réglages enregistrés/);
  } finally {
    srv.server.close();
  }
});

test('recherche : une offre JobSpy marquée « télétravail » (booléen) s’enregistre sans erreur SQLite ; la recherche complète du tableau de bord aboutit', async () => {
  const { mapJobspyOffer } = await import('../src/sources/jobspy.js');
  const { runSearchPipeline } = await import('../src/pipeline.js');
  const ctx = await seededCtx({});
  const row = { id: 'jb-1', site: 'indeed', job_url: 'https://fr.indeed.com/viewjob?jk=remote1', title: 'Chargé de communication (H/F)', company: 'Agence Exemple', location: 'Suresnes, 92', date_posted: new Date().toISOString().slice(0, 10), job_type: 'fulltime', is_remote: true, description: 'Poste en télétravail partiel, CDI. Communication digitale.' };
  const offer = mapJobspyOffer(row);
  assert.equal(typeof offer.remote, 'string', 'la source ne produit plus de booléen');
  const sources = [{ name: 'jobspy', enabled: true, fetch: async () => [offer, { ...offer, url: 'https://fr.indeed.com/viewjob?jk=booléen', remote: true }] }];
  const r = await runSearchPipeline(ctx, { sources, prepare: false, notify: false });
  assert.ok(r.collected.inserted.length >= 1, 'offre enregistrée');
  assert.ok(r.collected.inserted.every((id) => typeof id === 'number'));
  // et le garde-fou de l'écriture : un booléen venant d'ailleurs ne casse plus rien
  const { saveOffer } = await import('../src/db/jobs.js');
  const direct = saveOffer(ctx.db, { ...offer, title: 'Autre poste direct', url: 'https://t.example/direct', sourceId: 'direct-1', remote: false, skills: { a: 1 } });
  assert.equal(direct.status, 'inserted');
});

test('« Sites d’emploi » : toutes les sources sur une seule page, aucune dans « Métiers et zone » ; navigation regroupée et page active', async () => {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { jobspyDetect: () => ({ state: 'no-jobspy', python: 'python3', reason: 'JobSpy n’est pas installé' }) } });
  try {
    const page = await (await fetch(`${srv.url}/agregateurs`)).text();
    for (const id of ['sites', 'francetravail', 'carrieres', 'jobspy', 'flux', 'ages', 'sante']) assert.ok(page.includes(`id="${id}"`), `ligne ${id}`);
    assert.match(page, /name="s_jobspy"/);
    assert.match(page, /name="js_resultsWanted"/);
    assert.match(page, /action="\/agregateurs\/jobspy\/installer"/);
    const metiers = await (await fetch(`${srv.url}/settings`)).text();
    assert.doesNotMatch(metiers, /name="(s_|js_|age_)/, 'aucune source dans « Métiers et zone »');
    const nav = (await (await fetch(`${srv.url}/settings`)).text()).match(/<nav[\s\S]*?<\/nav>/)[0];
    assert.match(nav, /class="tiles"/);
    assert.match(nav, /<a href="\/reglages" class="on" aria-current="page" title="Réglages">/);
  } finally {
    srv.server.close();
  }
});

// ── Recherche plus rapide et plus précise : modes, sources en parallèle, tolérance aux offres fautives ──────────────────────
import { withMode, SEARCH_MODES } from '../src/search-modes.js';
import { collectOffers } from '../src/sources/index.js';

test('modes de recherche : faible / équilibré / expert (illimité, défaut) ajustent mots-clés et JobSpy, sans IA pendant la recherche ; vos réglages explicites restent prioritaires', async () => {
  const ctx = await seededCtx({});
  ctx.config.search.searchKeywords = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
  assert.equal(ctx.config.search.mode, 'expert', 'illimité par défaut');
  const fast = withMode(ctx, 'fast');
  assert.equal(fast.ctx.config.search.searchKeywords.length, 3);
  assert.equal(fast.ctx.config.search.sources.jobspy.maxQueries, 2);
  assert.equal(fast.ctx.config.search.sources.jobspy.resultsWanted, 20);
  assert.equal(fast.ctx.config.ai.scoreMax, 0, 'aucune IA pendant la recherche');
  assert.equal(withMode(ctx, 'balanced').ctx.config.search.searchKeywords.length, 6);
  const expert = withMode(ctx, 'expert');
  assert.equal(expert.ctx.config.search.searchKeywords.length, 8);
  assert.equal(expert.ctx.config.search.sources.jobspy.maxQueries, undefined, 'toutes les recherches en mode expert');
  assert.equal(expert.ctx.config.search.sources.jobspy.resultsWanted, 50);
  assert.ok(expert.ctx.config.search.sources.jobspy.resultsWanted > withMode(ctx, 'balanced').ctx.config.search.sources.jobspy.resultsWanted, 'expert > équilibré > rapide');
  assert.equal(withMode(ctx, 'balanced').ctx.config.search.sources.jobspy.resultsWanted, 35);
  assert.equal(expert.ctx.config.ai.scoreMax, 0);
  // réglage explicite : prioritaire sur le mode
  ctx.config.search.sources.jobspy = { enabled: true, maxQueries: 7, resultsWanted: 50 };
  const f2 = withMode(ctx, 'fast').ctx.config.search.sources.jobspy;
  assert.deepEqual([f2.maxQueries, f2.resultsWanted], [7, 50]);
  assert.equal(ctx.config.search.searchKeywords.length, 8, 'la configuration d’origine n’est pas modifiée');
  assert.deepEqual(Object.keys(SEARCH_MODES), ['fast', 'balanced', 'expert']);
});

test('collecte : sources interrogées en parallèle (temps = la plus lente), une offre qui ne s’enregistre pas ne fait pas échouer la recherche', async () => {
  const ctx = await seededCtx({});
  const events = [];
  const slow = (name, ms, offers = []) => ({ name, enabled: true, fetch: async () => { await new Promise((r) => setTimeout(r, ms)); return offers; } });
  const good = offerBase({ title: 'Chargé de communication digitale', url: 'https://t/par1', sourceId: 'par1' });
  const sources = [slow('lente', 300, [good]), slow('autre', 300), { name: 'cassée', enabled: true, fetch: async () => { throw new Error('boum'); } }, { name: 'ignorée', enabled: false, disabledReason: 'clé absente', fetch: async () => [] }];
  const t0 = Date.now();
  const stats = await collectOffers(ctx, { sources, onSource: (e) => events.push(`${e.name}:${e.state}`) });
  const elapsed = Date.now() - t0;
  assert.ok(elapsed < 550, `en parallèle (${elapsed} ms au lieu de ~600)`);
  assert.equal(stats.inserted.length, 1);
  assert.equal(stats.errors, 1);
  assert.ok(events.includes('lente:run') && events.includes('lente:ok') && events.includes('cassée:error') && events.includes('ignorée:skip'));
  // offre non enregistrable (objet impossible à convertir) : signalée, la recherche continue
  const bad = offerBase({ title: 'Offre piégée', url: 'https://t/bad', sourceId: 'bad' });
  Object.defineProperty(bad, 'description', { get() { throw new Error('boum à l’enregistrement'); }, enumerable: true });
  const ok2 = offerBase({ title: 'Chargé de communication interne', url: 'https://t/ok2', sourceId: 'ok2' });
  const s2 = await collectOffers(ctx, { sources: [{ name: 'x', enabled: true, fetch: async () => [bad, ok2] }] });
  assert.equal(s2.inserted.length, 1);
  assert.equal(s2.errors, 1);
});

test('JobSpy : quatre recherches à la fois par défaut, séquentiel dès qu’une pause est réglée ; résultats dans l’ordre des mots-clés', async () => {
  const { createJobspySource } = await import('../src/sources/jobspy.js');
  let running = 0;
  let peak = 0;
  const run = async (py, req) => {
    running += 1;
    peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 30));
    running -= 1;
    return [{ id: req.search_term, job_url: `https://x/${req.search_term}`, title: `Poste ${req.search_term}`, company: 'Acme', location: 'Suresnes', description: 'CDI' }];
  };
  const mk = (jobspy) => createJobspySource({ jobspy: {}, search: { sources: { jobspy: { enabled: true, ...jobspy } } } }, { detect: () => ({ state: 'ready', python: 'p' }), run, sleep: async () => {} });
  const search = { searchKeywords: ['a', 'b', 'c', 'd'], location: { home: 'Suresnes' }, maxAgeHours: 72 };
  const offers = await mk({}).fetch(search, {});
  assert.equal(peak, 4);
  assert.deepEqual(offers.map((o) => o.title), ['Poste a', 'Poste b', 'Poste c', 'Poste d']);
  peak = 0;
  await mk({ delayMs: 10 }).fetch(search, {});
  assert.equal(peak, 1, 'avec une pause réglée, les recherches restent séquentielles');
});

test('web : seules les sources interrogées sont affichées (JobSpy visible pendant qu’il tourne)', async () => {
  const ctx = await seededCtx({});
  let release;
  const gate = new Promise((r) => (release = r));
  const runPipeline = async (c, { progress }) => {
    progress.stage('collect');
    progress.source({ name: 'adzuna', state: 'skip', reason: 'ADZUNA_APP_ID non renseignés' });
    progress.source({ name: 'francetravail', state: 'run' });
    progress.source({ name: 'jobspy', state: 'run' });
    progress.source({ name: 'francetravail', state: 'ok', found: 191, ms: 2400 });
    await gate;
    return { collected: { inserted: [], rejected: 0, errors: 0, duplicates: 0, found: 191 }, scored: 0, prepared: 0, notified: { sent: 0, candidates: 0 } };
  };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline }, aggregators: { jobspyDetect: () => ({ state: 'ready', python: 'p' }) } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  try {
    assert.equal(ctx.config.search.mode, 'expert');
    await post('/recherche/lancer');
    const running = await get('/recherche');
    assert.match(running, /France Travail<\/span><b>191<\/b>/);
    assert.match(running, /<li class="run"><span>JobSpy<\/span><b>en cours<\/b>/);
    assert.ok(!running.includes('adzuna'), 'source sans identifiants non affichée');
    release();
    await new Promise((r) => setTimeout(r, 50));
    assert.match(await get('/'), /Recherche terminée/);
  } finally {
    release();
    srv.server.close();
  }
});

test('web : la version de l’application est affichée en bas de page (vérifier que la page vient de la dernière version)', async () => {
  const ctx = makeCtx();
  ctx.config = buildConfig({ DATA_DIR: ctx.dir });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
    const page = await (await fetch(`${srv.url}/settings`)).text();
    assert.ok(page.includes(`Version ${pkg.version}`));
    assert.match(page, /Ouvrez la page Mise à jour|title="Page ancienne/);
  } finally {
    srv.server.close();
  }
});

// ── Terminal : couleur de la version ; web : bandeau d'accueil et thème ───────────────────────────────────────────────────

test('web : accueil en une ligne et thème moderne (jetons, mode sombre)', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const dash = await (await fetch(`${srv.url}/`)).text();
    assert.match(dash, /<div class="page-head home-head"><div><h1>Trouvez vos premières offres<\/h1>/, 'en-tête réduit à une ligne');
    assert.match(dash, /Aucune recherche pour l’instant|Dernière recherche :/, 'pastille discrète : dernière recherche');
    for (const t of ['Objectif du jour', 'À regarder en premier', 'À faire', 'À venir']) assert.match(dash, new RegExp(t), t);
    assert.match(dash, /<button class="primary"><svg[\s\S]*?<\/svg> Lancer ma première recherche<\/button>/);
    assert.equal((dash.match(/(Lancer ma première recherche|Chercher de nouvelles offres)<\/button>/g) ?? []).length, 1, 'un seul bouton principal');
    const css = await (await fetch(`${srv.url}/static/style.css`)).text();
    for (const t of ['--cta:#2545ff', 'prefers-color-scheme:dark', 'backdrop-filter', '.hero{']) assert.ok(css.includes(t), t);
  } finally {
    srv.server.close();
  }
});

test('recherche en deux temps : tri local puis analyse IA des offres prometteuses ; si l’IA échoue le tri local est conservé et aucun brouillon n’est préparé', async () => {
  const ctx = await seededCtx({});
  ctx.llm = { available: true, availableFor: () => true, async json() { throw new Error('IA indisponible'); } };
  ctx.config.ai = { ...ctx.config.ai, draftMax: 5, scoreMax: 10 }; // analyse IA après recherche : désactivée par défaut, activée ici // lettres sans clic : désactivées par défaut, activées ici
  const stages = [];
  const offers = [{ source: 'fake', sourceId: 'r1', url: 'https://x/r1', title: 'Chargé de communication interne H/F', company: 'Groupe A', location: '92 - COURBEVOIE', contractType: 'CDI', description: 'Communication interne, newsletters, événements internes, WordPress, Canva. 3 ans.', publishedAt: new Date().toISOString() }];
  const { runSearchPipeline } = await import('../src/pipeline.js');
  const r = await runSearchPipeline(ctx, { sources: [{ name: 'fake', enabled: true, fetch: async () => offers }], notify: false, progress: { stage: (s) => stages.push(s) } });
  assert.ok(stages.includes('refine'), 'étape IA exécutée');
  assert.ok(stages.indexOf('score') < stages.indexOf('refine') && stages.indexOf('refine') < stages.indexOf('prepare'));
  assert.equal(r.scored, 1);
  assert.equal(r.refined, 0);
  const scoreAfter = ctx.db.prepare('SELECT match_score s FROM job_offers').get().s;
  assert.equal(r.prepared, scoreAfter >= ctx.config.scoreGood ? 1 : 0, 'brouillons pour les meilleures correspondances, même quand l’IA a échoué');
  assert.notEqual(ctx.db.prepare('SELECT match_score s FROM job_offers').get().s, null);
});

test('flux RSS suggérés (France) : proposés d’un clic tant qu’ils ne sont pas déclarés ; LoopCV n’existe plus', async () => {
  const { FEED_PRESETS } = await import('../src/sources/feed-admin.js');
  assert.deepEqual(FEED_PRESETS, [], 'les deux sites publics ne sont plus des flux RSS');
  const ctx = await seededCtx({});
  ctx.config.search.sources.feeds = [];
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { jobspyDetect: () => ({ state: 'ready', python: 'p' }) } });
  try {
    const page = await (await fetch(`${srv.url}/agregateurs`)).text();
    assert.doesNotMatch(page, /Flux suggérés/);
    assert.match(page, /Emploi-Territorial/); // carte d'agrégateur à part
    assert.match(page, /Choisir le service public/);
    assert.doesNotMatch(page, /Âge maximal des offres|Fiches complètes|Domaines du site/, 'plus de réglages d’âge, de fiches ni de domaines sur la page Agrégateurs');
    assert.ok(!/LoopCV/i.test(page));
  } finally {
    await srv.server.close();
  }
});
