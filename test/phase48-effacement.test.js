import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, tmpDir, offerBase } from './helpers.js';
import { eraseAllPersonalData } from '../src/maintenance/erase.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { normalizeSearch } from '../src/search-config.js';
import { saveOffer } from '../src/db/jobs.js';

test('effacement : CV, modèles, clés, comptes, offres et candidatures supprimés ; réglages et journal conservés', async () => {
  const ctx = await seededCtx({});
  const dataDir = ctx.config.dataDir;
  const job = saveOffer(ctx.db, offerBase({ title: 'Poste test effacement', sourceId: 'er1', url: 'https://t.example/er1' })).id;
  ctx.db.prepare("INSERT OR IGNORE INTO applications (job_id, status, created_at, updated_at) VALUES (?, 'READY', '2026-10-01', '2026-10-01')").run(job);
  fs.mkdirSync(path.join(dataDir, 'letter-models'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'letter-models', 'm.json'), '{}');
  fs.writeFileSync(path.join(dataDir, 'ai-vault.json'), '{"secret":"x"}');
  fs.writeFileSync(path.join(dataDir, 'mail-accounts.json'), '{}');
  fs.writeFileSync(path.join(dataDir, 'search.local.json'), '{"mode":"expert"}');
  fs.writeFileSync(path.join(dataDir, 'journal.txt'), 'trace');
  const r = eraseAllPersonalData(ctx.db, ctx.config);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM job_offers').get().c, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM applications').get().c, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM candidate_profile').get().c, 0);
  assert.equal(fs.existsSync(path.join(dataDir, 'letter-models')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'ai-vault.json')), false);
  assert.equal(fs.existsSync(path.join(dataDir, 'mail-accounts.json')), false);
  assert.equal(fs.existsSync(ctx.config.cvDir), false);
  assert.ok(r.files.length >= 3);
  assert.equal(fs.existsSync(path.join(dataDir, 'search.local.json')), true, 'réglages conservés');
  assert.equal(fs.existsSync(path.join(dataDir, 'journal.txt')), true, 'journal conservé');
});

test('effacement : refusé sans confirmation ; route protégée par jeton CSRF', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const post = (form) => fetch(`${srv.url}/profil/effacer`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
    const refused = await post({});
    assert.match(decodeURIComponent(refused.headers.get('location')), /Cochez la case/);
    assert.ok(ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c > 0, 'rien n’est effacé sans confirmation');
    assert.equal((await fetch(`${srv.url}/profil/effacer`, { method: 'POST', body: 'confirm=on' })).status, 403, 'CSRF');
    assert.match(refused.headers.get('location'), /^\/reglages\/effacer/, 'retour sur la page d’effacement');
    for (const p of ['/profile', '/settings', '/reglages']) assert.doesNotMatch(await (await fetch(`${srv.url}${p}`)).text(), /action="\/(profil\/effacer|recherche\/reinitialiser)"/, `rien de dangereux dans ${p}`);
    const page = await (await fetch(`${srv.url}/reglages/effacer`)).text();
    assert.match(page, /Effacer toutes mes données/);
    assert.match(page, /action="\/profil\/effacer"/);
  } finally {
    srv.server.close();
  }
});

test('recherche : mode toujours « expert » (illimité), aucun choix de mode', () => {
  assert.equal(normalizeSearch({ mode: 'fast', targets: [] }).mode, 'expert');
  assert.equal(normalizeSearch({ targets: [] }).mode, 'expert');
});
