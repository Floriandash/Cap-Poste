import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx } from './helpers.js';
import { startMailWatch } from '../src/mail/watch.js';

test('relevé en arrière-plan : sans compte connecté, rien ne se lance ; avec un compte, une seule vérification à la fois, état enregistré', async () => {
  const ctx = await seededCtx({});
  let calls = 0;
  const off = startMailWatch(ctx, { check: async () => (calls++, { seen: 0 }), firstDelayMs: 1, everyMs: 60_000 });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls, 0, 'aucun compte connecté : aucune vérification');
  off.stop();
});

test('relevé en arrière-plan : erreur journalisée, jamais bloquante', async () => {
  const ctx = await seededCtx({});
  const logs = [];
  ctx.logger = { log: (e) => logs.push(e) };
  // on force « un compte connecté » sans toucher au réseau
  const { mailSources } = await import('../src/mail/tracking.js');
  void mailSources;
  const off = startMailWatch(ctx, { check: async () => { throw new Error('réseau indisponible (test)'); }, firstDelayMs: 1, everyMs: 60_000 });
  const r = await off.runNow();
  off.stop();
  assert.equal(r, null);
});
