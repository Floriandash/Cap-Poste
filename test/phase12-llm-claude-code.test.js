import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { createLlm, scrubEnv, ignoredApiEnv, detectClaudeCode, pdfBlock, LlmUnavailableError } from '../src/llm/client.js';
import { buildConfig as loadConfig } from '../src/config.js';

const ready = { state: 'ready', version: '9.9.9 (Claude Code)', authMethod: 'claude.ai' };
const Schema = z.object({ employeurs: z.array(z.string()) });
const okRun = (calls = [], payload = { employeurs: ['Agence Exemple SA'] }) => async (req) => {
  calls.push(req);
  return { code: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.02, structured_output: payload, result: '{}' }) };
};
const mk = (over = {}, ai = {}) => createLlm({ ai }, { detect: () => ready, env: { PATH: '/x', ANTHROPIC_API_KEY: 'sk-ant-FAKE', ANTHROPIC_BASE_URL: 'http://x', CLAUDE_CODE_USE_BEDROCK: '1', HOME: '/h' }, ...over });

test('aucune dépendance ni clé Anthropic dans le projet', () => {
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  assert.ok(!Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).some((k) => /anthropic/i.test(k)));
  const cfg = loadConfig({ ANTHROPIC_API_KEY: 'sk-ant-FAKE' });
  assert.equal(cfg.anthropic, undefined);
  assert.ok(!JSON.stringify(cfg).includes('sk-ant-FAKE'), 'la clé n’est jamais lue');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk('src')) assert.ok(!/@anthropic-ai\/sdk|api\.anthropic\.com|ANTHROPIC_API_KEY=/.test(fs.readFileSync(f, 'utf8')) || f.endsWith('client.js') || f.endsWith('providers.js'), f); // providers.js : adresses des API à clé, option explicite
});

test('environnement du sous-processus : variables API / cloud retirées, le reste conservé', () => {
  const env = { PATH: '/x', HOME: '/h', ANTHROPIC_API_KEY: 'k', ANTHROPIC_AUTH_TOKEN: 't', ANTHROPIC_BASE_URL: 'u', CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_OAUTH_TOKEN: 'laisse-tel-quel' };
  const clean = scrubEnv(env);
  assert.deepEqual(Object.keys(clean).sort(), ['CLAUDE_CODE_OAUTH_TOKEN', 'HOME', 'PATH']);
  assert.deepEqual(ignoredApiEnv(env).sort(), ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_VERTEX']);
});

test('détection : absent / non connecté / clé API refusée / abonnement accepté', () => {
  const sp = (map) => (bin, args) => map[args.join(' ')] ?? { status: 1, stdout: '' };
  assert.equal(detectClaudeCode({ spawnSyncImpl: () => ({ error: new Error('ENOENT'), status: null }) }).state, 'missing');
  assert.equal(detectClaudeCode({ spawnSyncImpl: sp({ '--version': { status: 0, stdout: '2.1 (Claude Code)\n' }, 'auth status': { status: 1, stdout: '{"loggedIn":false}' } }) }).state, 'not-logged-in');
  const api = detectClaudeCode({ spawnSyncImpl: sp({ '--version': { status: 0, stdout: '2.1\n' }, 'auth status': { status: 0, stdout: '{"loggedIn":true,"authMethod":"api_key"}' } }) });
  assert.equal(api.state, 'refused');
  assert.match(api.reason, /facturation API/);
  const sub = detectClaudeCode({ spawnSyncImpl: sp({ '--version': { status: 0, stdout: '2.1\n' }, 'auth status': { status: 0, stdout: '{"loggedIn":true,"authMethod":"claude.ai"}' } }) });
  assert.deepEqual([sub.state, sub.authMethod], ['ready', 'claude.ai']);
  // la détection elle-même n'utilise jamais les variables API
  let seen;
  detectClaudeCode({ env: { ANTHROPIC_API_KEY: 'k', PATH: '/x' }, spawnSyncImpl: (b, a, o) => ((seen = o.env), { status: 1 }) });
  assert.ok(!('ANTHROPIC_API_KEY' in seen));
});

test('mode : claude-code si prêt, local sinon ; AI_MODE=local force le local', () => {
  assert.equal(mk().mode, 'claude-code');
  assert.equal(mk().available, true);
  const off = createLlm({ ai: {} }, { detect: () => ({ state: 'missing', reason: 'Claude Code introuvable' }) });
  assert.deepEqual([off.mode, off.available, off.reason], ['local', false, 'Claude Code introuvable']);
  let probed = false;
  const forced = createLlm({ ai: { mode: 'local' } }, { detect: () => ((probed = true), ready) });
  assert.deepEqual([forced.mode, forced.available, probed], ['local', false, false]);
});

test('appel texte : arguments, aucun outil, environnement nettoyé, sortie validée', async () => {
  const calls = [];
  const llm = mk({ runner: okRun(calls) });
  const out = await llm.json({ system: 'Tu extrais.', content: 'Texte de l’offre', schema: Schema });
  assert.deepEqual(out, { employeurs: ['Agence Exemple SA'] });
  const c = calls[0];
  const a = c.args;
  const val = (flag) => a[a.indexOf(flag) + 1];
  assert.equal(a[0], '-p');
  assert.equal(val('--output-format'), 'json');
  assert.equal(val('--model'), 'sonnet');
  assert.equal(val('--tools'), '', 'aucun outil pour un appel texte');
  assert.equal(val('--setting-sources'), '');
  assert.ok(a.includes('--strict-mcp-config') && a.includes('--disable-slash-commands') && a.includes('--no-session-persistence'));
  assert.ok(!a.includes('--bare'), '--bare ignorerait la connexion par abonnement');
  assert.deepEqual(JSON.parse(val('--json-schema')).required, ['employeurs']);
  assert.match(val('--system-prompt'), /Tu extrais\./);
  assert.match(val('--system-prompt'), /N’invente rien/);
  assert.ok(!a.some((x) => x.includes('Texte de l’offre')), 'les données passent par stdin, pas par la ligne de commande');
  assert.match(c.input, /Texte de l’offre/);
  assert.ok(!Object.keys(c.env).some((k) => /^ANTHROPIC_|USE_BEDROCK/.test(k)));
  assert.equal(c.env.HOME, '/h');
  assert.ok(!fs.existsSync(c.cwd), 'dossier temporaire supprimé');
  assert.ok(llm.stats.costUsdEstimate > 0 && llm.stats.calls === 1);
});

test('appel PDF : le PDF est copié seul dans un dossier vide, outil Read uniquement', async () => {
  const src = path.join(fs.mkdtempSync(path.join(fs.realpathSync(process.env.TMPDIR || '/tmp'), 'cvsrc-')), 'cv deux colonnes.pdf');
  fs.writeFileSync(src, '%PDF-1.4 synthétique');
  let listing;
  const runner = async (req) => {
    listing = fs.readdirSync(req.cwd);
    return okRun()(req);
  };
  const llm = mk({ runner });
  await llm.json({ system: 's', content: [pdfBlock(src, 'CV_communication'), { type: 'text', text: 'Extrais le profil.' }], schema: Schema });
  assert.deepEqual(listing, ['doc-1.pdf']);
  const calls = [];
  await mk({ runner: okRun(calls) }).json({ system: 's', content: [pdfBlock(src, 'CV'), { type: 'text', text: 'x' }], schema: Schema });
  const a = calls[0].args;
  assert.equal(a[a.indexOf('--tools') + 1], 'Read');
  assert.equal(a[a.indexOf('--allowedTools') + 1], 'Read(./**)');
  assert.match(calls[0].input, /doc-1\.pdf \(CV\)/);
  assert.ok(!calls[0].input.includes(src), 'le chemin d’origine n’est pas exposé');
});

test('erreurs : limite d’usage et déconnexion coupent l’IA pour la suite ; sortie non conforme rejetée', async () => {
  const fail = (stdout, code = 1, stderr = '') => async () => ({ code, stdout: JSON.stringify(stdout), stderr });
  const limited = mk({ runner: fail({ is_error: true, subtype: 'error', result: 'Claude usage limit reached' }) });
  await assert.rejects(() => limited.json({ system: 's', content: 'x', schema: Schema }), LlmUnavailableError);
  assert.equal(limited.available, false);
  assert.match(limited.reason, /limite d’usage/);
  assert.equal(limited.mode, 'local');
  const loggedOut = mk({ runner: fail({ is_error: true, result: 'Not logged in · Please run /login' }) });
  await assert.rejects(() => loggedOut.json({ system: 's', content: 'x', schema: Schema }), LlmUnavailableError);
  assert.match(loggedOut.reason, /reconnectez-le dans Réglages, Intelligence artificielle/);
  const bad = mk({ runner: okRun([], { employeurs: 'pas une liste' }) });
  await assert.rejects(() => bad.json({ system: 's', content: 'x', schema: Schema }), /non conforme/);
  assert.equal(bad.available, true, 'une réponse invalide ne coupe pas l’IA');
  const timeout = mk({ runner: async () => ({ code: null, stdout: '', stderr: '', timedOut: true }) });
  await assert.rejects(() => timeout.json({ system: 's', content: 'x', schema: Schema }), /n’a pas répondu/);
  const missing = mk({ runner: async () => { throw Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' }); } });
  await assert.rejects(() => missing.json({ system: 's', content: 'x', schema: Schema }), LlmUnavailableError);
});

test('plafond d’appels par exécution : au-delà, mode local (quota protégé)', async () => {
  const llm = mk({ runner: okRun() }, { maxCalls: 2 });
  await llm.json({ system: 's', content: 'a', schema: Schema });
  await llm.json({ system: 's', content: 'b', schema: Schema });
  assert.equal(llm.available, false);
  assert.match(llm.reason, /plafond de 2 appels/);
  await assert.rejects(() => llm.json({ system: 's', content: 'c', schema: Schema }), LlmUnavailableError);
});

test('configuration : modèle sonnet par défaut, aucune clé lue', () => {
  const c = loadConfig({});
  assert.deepEqual([c.ai.mode, c.ai.model, c.ai.bin, c.ai.maxCalls], ['auto', 'sonnet', 'claude', 40]);
  assert.equal(loadConfig({ AI_MODE: 'local' }).ai.mode, 'local');
  assert.equal(loadConfig({ CLAUDE_CODE_MODEL: 'claude-sonnet-5-5' }).ai.model, 'claude-sonnet-5-5');
});

test('schémas du projet : conversion JSON Schema acceptée par `claude --json-schema` (sans $schema)', async () => {
  const { toJsonSchema } = await import('../src/llm/client.js');
  const { AiProfileSchema } = await import('../src/profile/schema.js');
  const { AiScoreSchema } = await import('../src/matching/ai.js');
  const { LetterSchema } = await import('../src/documents/letter.js');
  for (const s of [AiProfileSchema, AiScoreSchema, LetterSchema, Schema]) {
    const j = toJsonSchema(s);
    assert.equal(j.$schema, undefined);
    assert.equal(j.type, 'object');
  }
});
