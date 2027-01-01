import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig } from '../src/config.js';
import { tierOf, chooseModel } from '../src/llm/modes.js';
import { resolveChain } from '../src/llm/routing.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { seededCtx, locationOf } from './helpers.js';

test('par défaut : score sans IA, lettres à Claude Sonnet, alternance seulement au choix', () => {
  const cfg = buildConfig({});
  assert.deepEqual([cfg.ai.scoreMax, cfg.ai.draftMax], [0, 0]);
  assert.equal(resolveChain({ task: 'letter' })[0], 'claude');
  assert.equal(cfg.ai.model, 'sonnet');
  for (const level of [null, 'equilibre']) assert.equal(chooseModel({ ...cfg.ai, level }, 'claude', 'letter').model, null, 'modèle habituel : Sonnet');
  assert.equal(tierOf('equilibre', 'score'), 'light');
  assert.equal(buildConfig({ AI_ROUTE_LETTER: 'alterne' }).ai.routes.letter, 'alterne');
});

test('« Sans IA » : la lettre est écrite sans aucun appel', async () => {
  const ctx = await seededCtx({});
  const calls = [];
  ctx.llm = { available: true, availableFor: () => true, engines: { claude: { detection: { state: 'ready' } } }, chainOf: () => ['claude'], plan: () => [], json: async (r) => (calls.push(r), {}) };
  const id = saveOffer(ctx.db, { source: 'test', sourceId: 'z1', url: 'https://t.example/z1', title: 'Chargé de communication interne H/F', company: 'Groupe Test', location: '92 - SURESNES', contractType: 'CDI', description: 'Animer l’intranet, rédiger les newsletters et organiser des événements internes pour 800 collaborateurs. Poste en CDI.' }).id;
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/offer/${id}`)).text();
    const csrf = /name="_csrf" value="([^"]+)"/.exec(page)[1];
    const r = await fetch(`${srv.url}/offer/${id}/generate`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, kind: 'full', engine: 'sans-ia' }) });
    assert.match(decodeURIComponent(locationOf(r)), /rédaction lancée/);
    for (let i = 0; i < 100 && !A.getApplicationByJob(ctx.db, id)?.cover_letter; i++) await new Promise((ok) => setTimeout(ok, 50));
    assert.match(A.getApplicationByJob(ctx.db, id).cover_letter, /Cordialement/);
    assert.equal(calls.length, 0);
    // les trois textes sont là ; réécrire la lettre seule laisse l'e-mail (et vos retouches) intact
    const app = () => A.getApplicationByJob(ctx.db, id);
    await prepareDocuments(ctx, id, { force: true, kind: 'both', engine: 'claude' });
    assert.ok(app().short_message && app().cover_letter && app().email_body, 'lettre, message court et e-mail');
    A.updateDraft(ctx, id, { email_body: 'Mon e-mail retouché.' });
    ctx.llm = { available: false, availableFor: () => false };
    await prepareDocuments(ctx, id, { force: true, kind: 'full' });
    assert.equal(app().email_body, 'Mon e-mail retouché.');
  } finally { await new Promise((ok) => srv.server.close(ok)); }
});

test('« Contact direct » : ne garde que les annonces avec un e-mail ou un téléphone', async () => {
  const ctx = await seededCtx({});
  const base = { source: 'test', company: 'Groupe Test', location: '92 - SURESNES', contractType: 'CDI' };
  saveOffer(ctx.db, { ...base, sourceId: 'c1', url: 'https://t.example/c1', title: 'Poste avec adresse', description: 'Écrivez à recrutement@groupe-test.fr pour postuler à ce poste en CDI.' });
  saveOffer(ctx.db, { ...base, sourceId: 'c2', url: 'https://t.example/c2', title: 'Poste sans adresse', description: 'Postulez sur le site de l’annonce pour ce poste en CDI.' });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/all?contact=1&periode=tout`)).text();
    assert.match(page, /Poste avec adresse/);
    assert.doesNotMatch(page, /Poste sans adresse/);
  } finally { await new Promise((ok) => srv.server.close(ok)); }
});

test('limites par jour : réglées à l’écran, l’IA au plafond laisse la suivante répondre', () => {
  const ai = buildConfig({ AI_DAILY_CLAUDE: '3', AI_DAILY_CODEX: '0' }).ai;
  assert.deepEqual([ai.limits.claude.perDay, ai.limits.codex.perDay], [3, 0]);
});

test('analyse et réponses : Mistral passe avec Gemini, avant ChatGPT et Claude ; les lettres ne changent pas', () => {
  for (const task of ['score', 'classify']) assert.deepEqual(resolveChain({ task, extra: ['google', 'mistral'] }).slice(0, 4), ['google', 'gemini', 'mistral', 'antigravity']);
  assert.deepEqual(resolveChain({ task: 'letter', extra: ['mistral'] }).slice(0, 2), ['claude', 'codex']);
});
