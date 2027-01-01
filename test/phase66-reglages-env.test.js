import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { VARS } from '../src/envfile.js';

test('.env réduit : le couplage et le contrôle croisé ne sont plus proposés ni dans l’exemple', () => {
  const keys = VARS.map((v) => v.key);
  for (const k of ['AI_FAST_ENGINE', 'AI_MAIN_ENGINE', 'AI_CROSSCHECK']) assert.ok(!keys.includes(k), `${k} retiré de la configuration`);
  const example = fs.readFileSync(path.resolve('.env.example'), 'utf8');
  assert.ok(!/^AI_(FAST_ENGINE|MAIN_ENGINE|CROSSCHECK)=/m.test(example), 'absent de .env.example');
  assert.match(example, /AI_ROUTE_/, 'renvoi vers la page IA');
});

test('page Configuration avancée : aucune variable retirée, et la page répond', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/configuration`)).text();
    assert.match(page, /Configuration avancée/);
    assert.ok(!page.includes('AI_CROSSCHECK'));
  } finally {
    srv.server.close();
  }
});

test('configuration avancée : réglages courants ouverts, rubriques repliées, rien de dupliqué avec la page IA', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/configuration`)).text();
    const i = page.indexOf('<h2>Réglages courants</h2>');
    const j = page.indexOf('<h2>Tous les autres réglages');
    assert.ok(i > 0 && j > i, 'deux blocs : courants puis le reste');
    const basic = page.slice(i, j);
    assert.match(basic, /name="v_SCORE_GOOD"/);
    assert.match(basic, /name="v_NOTIFY_EMAIL"/);
    const rest = page.slice(j);
    assert.ok(!/<details class="fold" open>/.test(rest), 'aucune rubrique dépliée par défaut');
    assert.ok(!page.includes('name="v_AI_EXCLUDE"'), 'liste d’exclusion des moteurs : gérée par la page IA');
    for (const k of ['AI_ROUTE_ANALYSIS', 'AI_FALLBACK', 'AI_ENGINE']) assert.ok(!page.includes(`name="v_${k}"`), `${k} : sur la page IA`);
  } finally {
    srv.server.close();
  }
});
