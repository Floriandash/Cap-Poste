import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, offerBase, tmpDir } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { exportBackup, importBackup } from '../src/maintenance/backup.js';
import { eraseAllPersonalData } from '../src/maintenance/erase.js';
import { zipEntry } from '../src/util/docx.js';

test('sauvegarde : export puis réinitialisation puis restauration retrouve CV, offres et candidatures, sans secrets', async () => {
  const ctx = await seededCtx({});
  const job = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication sauvegarde', company: 'Entreprise S', sourceId: 'sv1', url: 'https://t.example/sv1' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = '2026-10-02', cover_letter = 'Lettre envoyée' WHERE job_id = ?").run(job);
  fs.writeFileSync(path.join(ctx.config.dataDir, 'ai-vault.json'), '{"secret":"clé"}');
  const backup = exportBackup(ctx.db, ctx.config);
  assert.equal(zipEntry(backup, 'ai-vault.json'), null, 'aucune clé d’API dans la sauvegarde');
  assert.ok(zipEntry(backup, 'data.json'));
  const nbResumes = ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c;
  eraseAllPersonalData(ctx.db, ctx.config);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM applications').get().c, 0);
  const counts = importBackup(ctx.db, ctx.config, backup);
  assert.equal(counts.cv, nbResumes);
  assert.equal(counts.applications, 1);
  const restored = ctx.db.prepare("SELECT a.status, a.cover_letter, j.title FROM applications a JOIN job_offers j ON j.id = a.job_id").get();
  assert.deepEqual([restored.status, restored.cover_letter, restored.title], ['APPLIED', 'Lettre envoyée', 'Chargé de communication sauvegarde']);
  // une seconde restauration n'écrase ni ne duplique rien
  const again = importBackup(ctx.db, ctx.config, backup);
  assert.equal(again.applications, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM applications').get().c, 1);
});

test('sauvegarde : fichier non reconnu refusé', () => {
  const ctx = { db: null, config: { cvDir: tmpDir(), dataDir: tmpDir() } };
  assert.throws(() => importBackup({ prepare: () => ({ all: () => [] }) }, ctx.config, Buffer.from('pas un zip')), /ZIP|sauvegarde|illisible|absent/);
});
