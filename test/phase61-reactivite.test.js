import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, seededCtx, offerBase, tmpDir } from './helpers.js';
import { asyncDetector, settleDetections, resetAsyncDetection } from '../src/llm/detect-async.js';
import { createLlm } from '../src/llm/client.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { buildDashboard } from '../src/dashboard.js';
import { saveOffer } from '../src/db/jobs.js';
import { checkAi } from '../src/health.js';

/** Programme factice qui met `seconds` secondes à répondre (simule un `claude` / `codex` lent). */
function slowBin(seconds) {
  const f = path.join(tmpDir('bin-'), 'slow-cli');
  fs.writeFileSync(f, `#!/bin/sh\nsleep ${seconds}\necho 1.0.0\nexit 0\n`, { mode: 0o755 });
  return f;
}

test('détection asynchrone : « checking » immédiat, résultat mémorisé, jamais d’attente bloquante', async () => {
  resetAsyncDetection();
  const detect = asyncDetector('codex');
  const t0 = Date.now();
  const first = detect({ bin: '/chemin/inexistant/codex' });
  assert.equal(first.state, 'checking');
  assert.ok(Date.now() - t0 < 100, 'retour immédiat');
  await settleDetections();
  const t1 = Date.now();
  const second = detect({ bin: '/chemin/inexistant/codex' });
  assert.equal(second.state, 'missing');
  assert.ok(Date.now() - t1 < 50, 'valeur en mémoire');
  assert.equal(detect({ bin: '/chemin/inexistant/codex' }), second, 'même résultat tant qu’il est frais');
});

test('moteurs en mode asynchrone : état « checking » jamais mémorisé, puis état réel ; l’IA n’est pas disponible pendant la vérification', async () => {
  resetAsyncDetection();
  const ctx = makeCtx();
  ctx.config.ai = { ...ctx.config.ai, codexBin: '/chemin/inexistant/codex', bin: '/chemin/inexistant/claude' };
  const llm = createLlm(ctx.config, { asyncDetect: true });
  assert.equal(llm.engines.codex.detection.state, 'checking');
  assert.equal(llm.engines.codex.available, false);
  assert.equal(llm.available, false);
  await settleDetections();
  assert.equal(llm.engines.codex.detection.state, 'missing', 'l’état réel remplace « checking »');
  // détection synchrone d'origine inchangée par défaut (terminal, scripts, tests)
  const sync = createLlm(ctx.config, { detect: () => ({ state: 'missing', reason: 'x' }) });
  assert.equal(sync.engines.claude.detection.state, 'missing');
});

test('web : une détection lente ne fige plus le serveur (la page d’accueil et le journal répondent vite)', async () => {
  resetAsyncDetection();
  const ctx = await seededCtx();
  ctx.config.ai = { ...ctx.config.ai, codexBin: slowBin(2), exclude: [] };
  ctx.asyncDetect = true;
  ctx.llm = createLlm(ctx.config, { asyncDetect: true });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const timed = async (p) => { const t = Date.now(); const r = await fetch(`${srv.url}${p}`); const body = await r.text(); return { ms: Date.now() - t, body }; };
  try {
    const home = await timed('/');
    assert.ok(home.ms < 1000, `accueil en ${home.ms} ms malgré un moteur qui met 2 s à répondre`);
    const [a, b, ia] = await Promise.all([timed('/logs'), timed('/candidatures'), timed('/ia')]);
    for (const r of [a, b, ia]) assert.ok(r.ms < 1000, `page servie en ${r.ms} ms pendant la détection`);
    assert.match(ia.body, /vérification en cours/);
    assert.match(ia.body, /http-equiv="refresh"/, 'la page se rafraîchit toute seule');
    await settleDetections();
    assert.doesNotMatch((await timed('/ia')).body, /vérification en cours/);
  } finally {
    srv.server.close();
  }
}, { timeout: 30000 });

test('santé IA : pas de conclusion tant que les moteurs sont en vérification', async () => {
  resetAsyncDetection();
  const ctx = makeCtx();
  ctx.config.ai = { ...ctx.config.ai, codexBin: '/chemin/inexistant/codex', bin: '/chemin/inexistant/claude' };
  ctx.llm = createLlm(ctx.config, { asyncDetect: true });
  void ctx.llm.engines.claude.detection;
  const h = checkAi(ctx);
  assert.equal(h.connection, 'unknown');
  assert.equal(h.level, 'info');
  assert.match(h.detail, /en cours/);
  await settleDetections();
});

test('tableau de bord : les offres sous le seuil ne sont ni chargées ni notées ; les listes restent identiques', async () => {
  const ctx = await seededCtx();
  const mk = (i, score, status) => {
    const r = saveOffer(ctx.db, offerBase({ source: 't', sourceId: `s${i}`, url: `https://t.example/${i}`, title: `Chargé de communication ${i}`, company: `Soc ${i}` }));
    ctx.db.prepare('UPDATE applications SET match_score = ?, status = ? WHERE job_id = ?').run(score, status, r.id);
    return r.id;
  };
  for (let i = 0; i < 400; i++) mk(i, 20, 'REVIEW'); // en dessous du seuil « à examiner »
  const hi = mk(1000, 90, 'REVIEW');
  const ready = mk(1001, 70, 'READY');
  const approved = mk(1002, 10, 'APPROVED'); // approuvée : toujours listée, même avec un faible score
  const applied = mk(1003, 50, 'APPLIED');
  const interview = mk(1004, 40, 'INTERVIEW');
  const rejected = mk(1005, 95, 'REJECTED');
  const d = buildDashboard(ctx, { minScore: ctx.config.scoreReview }); // seuil « à examiner » : les offres en dessous ne sont pas chargées
  const ids = (l) => l.map((x) => x.offer.id);
  assert.deepEqual(ids(d.today).sort(), [hi, ready].sort());
  assert.deepEqual(ids(d.pending.toSend), [approved]);
  assert.deepEqual(ids(d.pending.interviews), [interview]);
  assert.equal(d.waiting, 1);
  assert.ok(![...ids(d.today), ...ids(d.next), ...ids(d.pending.toSend)].includes(rejected));
  void applied;
  const t0 = Date.now();
  for (let i = 0; i < 20; i++) buildDashboard(ctx, { minScore: ctx.config.scoreReview });
  assert.ok((Date.now() - t0) / 20 < 100, 'calcul rapide malgré 400 offres sous le seuil');
});
