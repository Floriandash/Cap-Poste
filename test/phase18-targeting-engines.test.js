import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { z } from 'zod';
import { createLlm } from '../src/llm/client.js';
import { scrubCodexEnv, toStrictJsonSchema } from '../src/llm/codex-engine.js';
import { cleanTitle, passesRelevance } from '../src/matching/relevance.js';
import { resumeTargets } from '../src/matching/cv-affinity.js';
import { localSuggestions } from '../src/profile/suggest.js';
import { parseFeed } from '../src/sources/feeds.js';
import { normalizeSearch } from '../src/search-config.js';
import { acceptOffer } from '../src/sources/index.js';

const Schema = z.object({ mot: z.string() });
const claudeOk = { state: 'ready', version: '9', authMethod: 'claude.ai' };
const codexOk = { state: 'ready', version: '0.1', reason: null };
const claudeRun = (calls) => async (req) => {
  calls.push('claude');
  return { code: 0, stderr: '', stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0, structured_output: { mot: 'claude' }, result: '{}' }) };
};
const codexRun = (calls, answer = { mot: 'codex' }, code = 0, stderr = '') => async (req) => {
  calls.push({ codex: req });
  const out = req.args[req.args.indexOf('-o') + 1];
  if (code === 0) fs.writeFileSync(out, JSON.stringify(answer));
  return { code, stdout: '', stderr };
};

const search = normalizeSearch({
  relevance: 'normal',
  targets: [
    { id: 'communication', label: 'Communication', titles: ['chargé de communication'], keywords: ['communication digitale'] },
    { id: 'business', label: 'Business developer', titles: ['business developer'], keywords: ['développement commercial'] },
  ],
});

test('ciblage : féminin, pluriel, (H/F) et code de référence ignorés ; hors métier refusé', () => {
  assert.equal(cleanTitle('MAE_123456 - Chargée de communication (H/F)'), 'Chargée de communication');
  assert.equal(passesRelevance({ title: 'Chargée de communication (H/F)' }, search).ok, true);
  assert.equal(passesRelevance({ title: 'Business developers junior' }, search).target.id, 'business');
  assert.equal(passesRelevance({ title: 'Plombier chauffagiste' }, search).ok, false);
  assert.equal(passesRelevance({ title: 'Plombier' }, { ...search, relevance: 'broad' }).ok, true);
  assert.equal(passesRelevance({ title: 'Poste', description: 'Mission de communication digitale' }, search).ok, true);
  assert.equal(passesRelevance({ title: 'Poste', description: 'Mission de communication digitale' }, { ...search, relevance: 'strict' }).ok, false);
  const r = acceptOffer({ title: 'Plombier', publishedAt: new Date().toISOString() }, search, new Date());
  assert.equal(r.ok, false);
});

test('association CV ↔ métier : automatique, puis choix manuel prioritaire', () => {
  const com = { label: 'CV_com', text: 'Chargé de communication. Communication digitale, réseaux sociaux.' };
  const biz = { label: 'CV_biz', text: 'Business developer. Développement commercial B2B.' };
  assert.equal(resumeTargets(com, search)[0].id, 'communication');
  assert.equal(resumeTargets(biz, search)[0].id, 'business');
  const forced = { ...com, analysis: { targets: ['business'] } };
  const t = resumeTargets(forced, search);
  assert.equal(t[0].id, 'business');
  assert.equal(t[0].manual, true);
});

test('flux RSS : titre nettoyé, lieu depuis les catégories ; aucun flux par défaut', () => {
  const xml = `<?xml version="1.0"?><rss><channel><item><title>MAE_000123 - Chargé de communication (H/F)</title><link>https://exemple.test/o/1</link><description>Mission</description><pubDate>Wed, 07 Oct 2026 08:00:00 GMT</pubDate><category>Communication</category><category>Paris</category></item></channel></rss>`;
  const items = parseFeed(xml);
  assert.equal(items.length, 1);
  assert.equal(items[0].link ?? items[0].url, 'https://exemple.test/o/1');
  const def = JSON.parse(fs.readFileSync('config/search.json', 'utf8'));
  // « Choisir le service public » et « Emploi-Territorial » sont des agrégateurs à part (scrapers), plus des flux RSS
  assert.ok(!def.sources.feeds.some((f) => /talent-soft|emploi-territorial/.test(f.url)));
  assert.equal(def.sources.servicepublic.enabled, true, 'activés par défaut (nouvelle installation)');
  assert.equal(def.sources.emploiterritorial.enabled, true);
});

test('suggestions sans IA : intitulés du profil, hors métiers déjà recherchés', () => {
  const profile = { headline: 'Chargé de communication', headlines: {}, experiences: [{ title: 'Assistant marketing' }] };
  const s = localSuggestions(profile, search);
  assert.deepEqual(s.map((x) => x.label), ['Assistant marketing']);
});

test('moteurs : « both » = rapide→Codex, rédaction→Claude ; repli si Codex indisponible', async () => {
  const calls = [];
  const llm = createLlm({ ai: { engine: 'both', fastEngine: 'codex', mainEngine: 'claude' } }, { runner: claudeRun(calls), detect: () => claudeOk, env: { PATH: '/x' }, codex: { runner: codexRun(calls), detect: () => codexOk } });
  assert.equal(llm.mode, 'claude-code+codex');
  assert.equal((await llm.json({ system: 's', content: 'x', schema: Schema, task: 'score' })).mot, 'codex');
  assert.equal((await llm.json({ system: 's', content: 'x', schema: Schema, task: 'letter' })).mot, 'claude');

  const c2 = [];
  const down = createLlm({ ai: { engine: 'both' } }, { runner: claudeRun(c2), detect: () => claudeOk, env: { PATH: '/x' }, codex: { runner: codexRun(c2), detect: () => ({ state: 'missing', reason: 'Codex absent' }) } });
  assert.equal((await down.json({ system: 's', content: 'x', schema: Schema, task: 'score' })).mot, 'claude');
});

test('Codex : arguments sûrs, schéma strict, environnement purgé, clé API refusée, limite coupe le moteur', async () => {
  const calls = [];
  const llm = createLlm({ ai: { engine: 'codex', codexModel: 'm-test' } }, { runner: claudeRun([]), detect: () => claudeOk, env: { PATH: '/x', OPENAI_API_KEY: 'sk-FAKE', CODEX_API_KEY: 'k' }, codex: { runner: codexRun(calls), detect: () => codexOk } });
  assert.equal(llm.mode, 'codex');
  await llm.json({ system: 's', content: 'x', schema: Schema, task: 'score' });
  const req = calls[0].codex;
  for (const a of ['--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '-s', 'read-only']) assert.ok(req.args.includes(a), a);
  assert.equal(req.args[req.args.indexOf('-m') + 1], 'm-test');
  assert.equal(req.env.OPENAI_API_KEY, undefined);
  assert.equal(req.env.CODEX_API_KEY, undefined);
  assert.deepEqual(scrubCodexEnv({ OPENAI_API_KEY: 'a', PATH: 'p' }), { PATH: 'p' });
  assert.equal(toStrictJsonSchema(Schema).additionalProperties, false);

  const api = createLlm({ ai: { engine: 'codex' } }, { runner: claudeRun([]), detect: () => claudeOk, codex: { runner: codexRun([]), detect: () => ({ state: 'refused', reason: 'clé API refusée' }) } });
  assert.equal(api.available, false);
  await assert.rejects(() => api.json({ system: 's', content: 'x', schema: Schema, task: 'score' }), /API/);

  const lim = createLlm({ ai: { engine: 'codex' } }, { runner: claudeRun([]), detect: () => claudeOk, codex: { runner: codexRun([], null, 1, 'usage limit reached'), detect: () => codexOk } });
  await assert.rejects(() => lim.json({ system: 's', content: 'x', schema: Schema, task: 'score' }));
  assert.equal(lim.available, false);
});

// ── analyse par lots ──────────────────────────────────────────────────────────────────────────────────────────
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';

test('analyse IA par lots : 8 offres prometteuses = 2 appels (lots de 5) ; un lot en échec retombe sur les règles', async () => {
  let calls = 0;
  const ctx = await seededCtx();
  const mkLlm = (fail) => ({
    available: true, model: 'fake', crosscheck: false,
    async json({ content }) {
      calls += 1;
      if (fail && calls === 2) throw new Error('boom');
      const ids = [...String(content).matchAll(/### Offre (\d+)/g)].map((m) => Number(m[1]));
      return { results: ids.map((id) => ({ id, job_fit: 90, skills_fit: 80, experience_fit: 80, other_fit: 70, why_match: [], vigilance: [] })) };
    },
  });
  ctx.config.ai = { ...ctx.config.ai, batchSize: 5, concurrency: 1, scoreMax: 20 };
  for (let i = 0; i < 8; i++) saveOffer(ctx.db, offerBase({ company: `Société ${i}`, url: `https://x/${i}`, sourceId: `B${i}` }));
  ctx.llm = mkLlm(true);
  await scorePending(ctx, { useAi: true });
  assert.equal(calls, 2);
  const by = Object.fromEntries(ctx.db.prepare('SELECT scored_by s, COUNT(*) n FROM job_offers GROUP BY scored_by').all().map((r) => [r.s, r.n]));
  assert.equal(by.ai, 5);
  assert.equal(by.heuristic, 3);
});
