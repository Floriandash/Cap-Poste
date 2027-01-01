import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { openDb } from '../src/db/index.js';
import { migrate, rollback, versionOf, LATEST } from '../src/db/migrations.js';
import { withMeasure, countingLlm, metricsSummary, noteAiCall } from '../src/metrics.js';
import { tmpDir, seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';

test('migrations : une nouvelle base arrive à la dernière version ; retour arrière puis aller, sans erreur', () => {
  const db = openDb(':memory:');
  assert.equal(versionOf(db), LATEST);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'metrics'").get());
  rollback(db, { to: 0 });
  assert.equal(versionOf(db), 0);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'metrics'").get(), undefined, 'retour : table retirée');
  migrate(db);
  assert.equal(versionOf(db), LATEST);
});

test('migrations : une base existante avec des données est sauvegardée avant migration, la copie est lisible', () => {
  const dir = tmpDir();
  const file = path.join(dir, 'candidature.db');
  const db = openDb(file);
  saveOffer(db, offerBase({ sourceId: 'm1' }));
  rollback(db, { to: 0, dbPath: file });
  db.close();
  const before = fs.existsSync(path.join(dir, 'backups')) ? fs.readdirSync(path.join(dir, 'backups')).length : 0;
  const db2 = openDb(file);
  assert.equal(versionOf(db2), LATEST);
  const backups = fs.readdirSync(path.join(dir, 'backups')).filter((f) => f.includes('-v0-vers-v'));
  assert.equal(backups.length, 1, 'une copie avant la migration');
  assert.ok(fs.readdirSync(path.join(dir, 'backups')).length > before);
  db2.close();
  const copy = openDb(path.join(dir, 'backups', backups[0]));
  assert.equal(copy.prepare('SELECT COUNT(*) n FROM job_offers').get().n, 1, 'la copie contient les données');
  copy.close();
});

test('mesures : durée et appels IA comptés une seule fois quand une mesure en contient une autre', async () => {
  const db = openDb(':memory:');
  const ctx = { db };
  await withMeasure(ctx, { jobId: 7, kind: 'link' }, async () => {
    noteAiCall();
    await withMeasure(ctx, { jobId: 7, kind: 'prepare' }, async () => { noteAiCall(); noteAiCall({ cached: true }); });
  });
  const rows = db.prepare('SELECT kind, ai_calls, ai_cached, top FROM metrics ORDER BY id').all();
  assert.deepEqual(rows.map((r) => [r.kind, r.ai_calls, r.top]), [['prepare', 1, 0], ['link', 2, 1]]);
  const s = metricsSummary(db);
  assert.equal(s.aiPerApplication.median, 2, 'deux appels pour cette candidature, pas trois');
  assert.equal(s.link.count, 1);
});

test('mesures : une erreur est enregistrée comme échec et remonte', async () => {
  const db = openDb(':memory:');
  await assert.rejects(withMeasure({ db }, { jobId: 1, kind: 'prepare' }, async () => { throw new Error('boom'); }), /boom/);
  assert.equal(db.prepare('SELECT ok FROM metrics').get().ok, 0);
});

test('mesures : la préparation d’une offre est mesurée avec ses appels IA', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  ctx.llm = countingLlm({ available: true, availableFor: () => true, json: async () => { throw new Error('pas de réponse (test)'); } });
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'me1' })).id;
  await A.prepareApplication(ctx, id, { prepareDocuments });
  const m = ctx.db.prepare("SELECT kind, ai_calls, top FROM metrics WHERE job_id = ? ORDER BY id").all(id);
  assert.ok(m.some((r) => r.kind === 'prepare' && r.top === 1), 'préparation mesurée');
  assert.ok(m.some((r) => r.kind === 'generate' && r.top === 0), 'génération imbriquée');
  const prep = m.find((r) => r.kind === 'prepare');
  assert.ok(prep.ai_calls >= 1, `appels IA comptés (${prep.ai_calls})`);
});
