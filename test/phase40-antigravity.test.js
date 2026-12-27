import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createAntigravityEngine, scrubAntigravityEnv, detectAntigravity, AntigravityUnavailableError } from '../src/llm/antigravity-engine.js';
import { buildConfig } from '../src/config.js';
import { BASE_ENGINE_IDS } from '../src/llm/routing.js';
import { FAMILIES } from '../src/llm/providers.js';

const SCHEMA = z.object({ ok: z.boolean() });
const ready = () => ({ state: 'ready', version: '1.0' });
const ai = { antigravityBin: 'agy', timeoutMs: 1000 };

test('Antigravity : réponse JSON lue, environnement sans clé d’API, aucun drapeau de contournement', async () => {
  const seen = [];
  const e = createAntigravityEngine(ai, {
    detect: ready,
    env: { PATH: '/bin', GEMINI_API_KEY: 'secret', GOOGLE_API_KEY: 'secret', OPENAI_API_KEY: 'secret' },
    runner: async (o) => (seen.push(o), { code: 0, timedOut: false, stderr: '', stdout: 'Voici : {"ok": true}' }),
  });
  assert.deepEqual(await e.call({ system: 's', text: 't', schema: SCHEMA }), { ok: true });
  assert.equal(seen[0].args[0], '-p');
  assert.equal(seen[0].args.length, 2, 'un seul drapeau');
  assert.equal(seen[0].env.GEMINI_API_KEY, undefined);
  assert.equal(seen[0].env.GOOGLE_API_KEY, undefined);
  assert.equal(seen[0].env.OPENAI_API_KEY, undefined);
  assert.equal(seen[0].env.PATH, '/bin');
});

test('Antigravity : non connecté → indisponible avec explication, pas de nouvel appel', async () => {
  let n = 0;
  const e = createAntigravityEngine(ai, { detect: ready, env: {}, runner: async () => (n++, { code: 1, timedOut: false, stdout: '', stderr: 'Please sign in to continue' }) });
  await assert.rejects(e.call({ system: 's', text: 't', schema: SCHEMA }), AntigravityUnavailableError);
  assert.match(e.reason, /n’est pas connecté/);
  await assert.rejects(e.call({ system: 's', text: 't', schema: SCHEMA }), AntigravityUnavailableError);
  assert.equal(n, 1);
});

test('Antigravity : programme absent → manquant ; une relance puis échec si la réponse reste invalide', async () => {
  assert.equal(detectAntigravity({ spawnSyncImpl: () => ({ error: new Error('ENOENT') }) }).state, 'missing');
  assert.equal(scrubAntigravityEnv({ GOOGLE_CLOUD_PROJECT: 'p', A: '1' }).GOOGLE_CLOUD_PROJECT, undefined);
  let n = 0;
  const e = createAntigravityEngine(ai, { detect: ready, env: {}, runner: async () => (n++, { code: 0, timedOut: false, stderr: '', stdout: 'pas du json' }) });
  await assert.rejects(e.call({ system: 's', text: 't', schema: SCHEMA }));
  assert.equal(n, 2);
});

test('Antigravity : désactivé par défaut, déclaré comme moteur et dans les fournisseurs', () => {
  assert.ok(BASE_ENGINE_IDS.includes('antigravity'));
  assert.ok(buildConfig({}).ai.exclude.includes('antigravity'));
    assert.ok(!FAMILIES.some((f) => f.id === 'antigravity'), 'une seule fiche Google');
  const g = FAMILIES.find((f) => f.id === 'gemini');
  assert.equal(g.sub, 'antigravity');
  assert.equal(g.api, 'google', 'Google Gemini : Antigravity et clé d’API dans la même fiche');
});
