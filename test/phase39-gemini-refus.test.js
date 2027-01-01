import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createGeminiEngine, GEMINI_INELIGIBLE } from '../src/llm/gemini-engine.js';
import { z } from 'zod';
import { tmpDir } from './helpers.js';

const SCHEMA = z.object({ ok: z.boolean() });

const ready = () => ({ state: 'ready', version: '0.63', authMethod: 'google' });
const refusedByGoogle = async () => ({ timedOut: false, code: 1, stdout: JSON.stringify({ error: { message: 'IneligibleTierError: Gemini Code Assist for individuals is no longer supported' } }), stderr: '' });

test('Gemini : un compte refusé par Google est signalé « refusé » (pas « connecté »), mémorisé après redémarrage', async () => {
  const dir = tmpDir();
  const markerFile = `${dir}/gemini-ineligible.flag`;
  const ai = { geminiBin: 'gemini', timeoutMs: 1000 };
  const e1 = createGeminiEngine(ai, { runner: refusedByGoogle, detect: ready, env: {}, markerFile });
  assert.equal(e1.detection.state, 'ready', 'la connexion locale existe');
  await assert.rejects(e1.call({ system: 's', text: 't', schema: SCHEMA }), /IneligibleTierError|Google|Gemini/);
  assert.equal(e1.detection.state, 'refused', 'après le refus, l’état n’est plus « prêt »');
  assert.equal(e1.available, false);
  assert.ok(fs.existsSync(markerFile), 'refus mémorisé');
  // nouvelle instance (redémarrage) : toujours refusé, sans nouvel appel
  const e2 = createGeminiEngine(ai, { runner: async () => { throw new Error('ne doit pas être appelé'); }, detect: ready, env: {}, markerFile });
  assert.equal(e2.detection.state, 'refused');
  assert.equal(e2.reason, GEMINI_INELIGIBLE);
});

test('Gemini : une réponse valide lève le refus mémorisé (compte à nouveau accepté)', async () => {
  const dir = tmpDir();
  const markerFile = `${dir}/gemini-ineligible.flag`;
  fs.writeFileSync(markerFile, 'x');
  const ok = async () => ({ timedOut: false, code: 0, stdout: JSON.stringify({ response: '{"ok":true}' }), stderr: '' });
  const e = createGeminiEngine({ geminiBin: 'gemini', timeoutMs: 1000 }, { runner: ok, detect: ready, env: {}, markerFile });
  assert.equal(e.detection.state, 'refused', 'au départ : refusé');
  e.reset?.();
  const r = await createGeminiEngine({ geminiBin: 'gemini', timeoutMs: 1000 }, { runner: ok, detect: ready, env: {}, markerFile }).call({ system: 's', text: 't', schema: SCHEMA });
  assert.deepEqual(r, { ok: true });
  assert.equal(fs.existsSync(markerFile), false, 'marqueur levé après une réponse valide');
});
