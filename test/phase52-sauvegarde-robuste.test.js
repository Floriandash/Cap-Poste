import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import zlibMod from 'node:zlib';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { exportBackup, importBackup } from '../src/maintenance/backup.js';
import { eraseAllPersonalData } from '../src/maintenance/erase.js';
import { zip } from '../src/documents/docx.js';
import { zipEntry, zipNames } from '../src/util/docx.js';

/** Installation avec toutes les catégories de données renseignées (données fictives). */
async function richCtx() {
  const ctx = await seededCtx({});
  const job = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication riche', company: 'Entreprise Riche', sourceId: 'rich1', url: 'https://t.example/rich1' })).id;
  const resumeId = ctx.db.prepare('SELECT id FROM resumes ORDER BY id LIMIT 1').get().id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = '2026-10-02', cover_letter = 'Lettre envoyée', cv_resume_id = ? WHERE job_id = ?").run(resumeId, job);
  ctx.db.prepare("UPDATE job_offers SET recommended_resume_id = ? WHERE id = ?").run(resumeId, job);
  const app = ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(job).id;
  ctx.db.prepare('INSERT INTO letter_versions (application_id, created_at, text, engine, mode, by) VALUES (?, ?, ?, ?, ?, ?)').run(app, '2026-10-02', 'Version de lettre fictive', 'test', 'full', 'test');
  ctx.db.prepare('INSERT INTO contacts (application_id, created_at, email, name) VALUES (?, ?, ?, ?)').run(app, '2026-10-02', 'recruteur@example.test', 'Recruteur Fictif');
  ctx.db.prepare('INSERT INTO email_events (application_id, direction, processed_at, subject) VALUES (?, ?, ?, ?)').run(app, 'in', '2026-10-03', 'Réponse fictive');
  ctx.db.prepare('INSERT INTO application_snapshots (application_id, kind, at, cover_letter) VALUES (?, ?, ?, ?)').run(app, 'sent', '2026-10-02', 'Instantané fictif');
  ctx.db.prepare('INSERT INTO application_revisions (application_id, at, field, old_value, new_value) VALUES (?, ?, ?, ?, ?)').run(app, '2026-10-02', 'status', 'READY', 'APPLIED');
  ctx.db.prepare('INSERT INTO interview_preps (application_id, data, by, created_at) VALUES (?, ?, ?, ?)').run(app, '{"q":"fictive"}', 'test', '2026-10-04');
  ctx.db.prepare('INSERT INTO refusal_insights (application_id, source, created_at, reason) VALUES (?, ?, ?, ?)').run(app, 'test', '2026-10-05', 'raison fictive');
  return { ctx, app, job, resumeId };
}
const count = (db, t) => db.prepare(`SELECT COUNT(*) c FROM ${t}`).get().c;
const CHILD = ['letter_versions', 'contacts', 'email_events', 'application_snapshots', 'application_revisions', 'interview_preps', 'refusal_insights'];

test('sauvegarde complète : toutes les catégories indispensables sont exportées et restaurées dans une installation vide', async () => {
  const { ctx, app, job, resumeId } = await richCtx();
  const backup = exportBackup(ctx.db, ctx.config);
  const before = Object.fromEntries(['resumes', 'job_offers', 'applications', ...CHILD].map((t) => [t, count(ctx.db, t)]));
  eraseAllPersonalData(ctx.db, ctx.config);
  const counts = importBackup(ctx.db, ctx.config, backup);
  for (const t of ['resumes', 'job_offers', 'applications', ...CHILD]) assert.equal(count(ctx.db, t), before[t], `${t} restauré`);
  assert.equal(counts.applications, 1);
  const newApp = ctx.db.prepare('SELECT id, job_id, cv_resume_id FROM applications').get();
  const newJob = ctx.db.prepare('SELECT id, recommended_resume_id FROM job_offers').get();
  const newResume = ctx.db.prepare('SELECT id FROM resumes ORDER BY id LIMIT 1').get().id;
  assert.equal(newApp.cv_resume_id, newResume, 'lien candidature → CV remappé');
  assert.equal(newJob.recommended_resume_id, newResume, 'lien offre → CV recommandé remappé');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM contacts WHERE application_id = ?').get(newApp.id).c, 1, 'contacts rattachés à la nouvelle candidature');
  assert.ok(app && job && resumeId, 'fixtures utilisées');
});

test('restauration dans une installation déjà remplie : rien dupliqué, rien écrasé, historique non doublé', async () => {
  const { ctx } = await richCtx();
  const backup = exportBackup(ctx.db, ctx.config);
  const before = Object.fromEntries(['resumes', 'job_offers', 'applications', ...CHILD].map((t) => [t, count(ctx.db, t)]));
  const counts = importBackup(ctx.db, ctx.config, backup);
  assert.deepEqual([counts.cv, counts.applications, counts.offers, counts.letters, counts.contacts], [0, 0, 0, 0, 0]);
  for (const t of Object.keys(before)) assert.equal(count(ctx.db, t), before[t], `${t} inchangé`);
  // une seconde restauration ne change toujours rien
  importBackup(ctx.db, ctx.config, backup);
  for (const t of Object.keys(before)) assert.equal(count(ctx.db, t), before[t], `${t} inchangé après 2e restauration`);
});

test('nom de fichier déjà pris : le CV restauré ne remplace pas un autre PDF (suffixe -restaure-N)', async () => {
  const { ctx } = await richCtx();
  const cvName = ctx.db.prepare('SELECT filename FROM resumes ORDER BY id LIMIT 1').get().filename;
  const backup = exportBackup(ctx.db, ctx.config);
  eraseAllPersonalData(ctx.db, ctx.config);
  fs.mkdirSync(ctx.config.cvDir, { recursive: true });
  fs.writeFileSync(path.join(ctx.config.cvDir, cvName), 'AUTRE CONTENU');
  importBackup(ctx.db, ctx.config, backup);
  assert.equal(fs.readFileSync(path.join(ctx.config.cvDir, cvName), 'utf8'), 'AUTRE CONTENU', 'fichier existant intact');
  assert.ok(fs.readdirSync(ctx.config.cvDir).some((f) => /-restaure-2\.pdf$/.test(f)), 'copie restaurée sous un nouveau nom');
});

test('archive invalide : refusée sans rien modifier', async () => {
  const { ctx } = await richCtx();
  const snap = Object.fromEntries(['resumes', 'applications', 'job_offers'].map((t) => [t, count(ctx.db, t)]));
  assert.throws(() => importBackup(ctx.db, ctx.config, Buffer.from('pas un zip du tout')), /ZIP|illisible/);
  assert.throws(() => importBackup(ctx.db, ctx.config, zip([{ name: 'autre.txt', data: Buffer.from('x') }])), /data\.json absent/);
  assert.throws(() => importBackup(ctx.db, ctx.config, zip([{ name: 'data.json', data: Buffer.from('{pas du json') }])), /corrompue/);
  assert.throws(() => importBackup(ctx.db, ctx.config, zip([{ name: 'data.json', data: Buffer.from('{"format":"autre","version":2}') }])), /non reconnue/);
  for (const t of Object.keys(snap)) assert.equal(count(ctx.db, t), snap[t]);
});

test('fichier altéré (empreinte différente) : restauration annulée, base et dossier intacts', async () => {
  const { ctx } = await richCtx();
  const backup = exportBackup(ctx.db, ctx.config);
  eraseAllPersonalData(ctx.db, ctx.config);
  const data = JSON.parse(zipEntry(backup, 'data.json').toString('utf8'));
  const cvEntry = zipNames(backup).find((n) => n.startsWith('cv/'));
  const tampered = zip([{ name: 'data.json', data: Buffer.from(JSON.stringify(data)) }, { name: cvEntry, data: Buffer.from('ALTÉRÉ') }]);
  assert.throws(() => importBackup(ctx.db, ctx.config, tampered), /altéré/);
  assert.equal(count(ctx.db, 'resumes'), 0);
  assert.equal(count(ctx.db, 'applications'), 0);
  assert.equal(fs.existsSync(path.join(ctx.config.cvDir, path.basename(cvEntry))), false, 'aucun fichier écrit');
});

test('échec en cours de restauration : transaction annulée, aucun fichier orphelin, message explicite', async () => {
  const { ctx } = await richCtx();
  const backup = exportBackup(ctx.db, ctx.config);
  eraseAllPersonalData(ctx.db, ctx.config);
  assert.throws(() => importBackup(ctx.db, ctx.config, backup, { _failAfterResumes: true }), /échec simulé/);
  assert.equal(count(ctx.db, 'resumes'), 0, 'CV annulés');
  assert.equal(count(ctx.db, 'applications'), 0, 'candidatures annulées');
  assert.equal(count(ctx.db, 'contacts'), 0);
  const leftovers = fs.existsSync(ctx.config.cvDir) ? fs.readdirSync(ctx.config.cvDir) : [];
  assert.deepEqual(leftovers.filter((f) => f.includes('restauration-tmp') || f.endsWith('.pdf')), [], 'aucun fichier temporaire ni CV orphelin');
  // la restauration peut être refaite proprement après l'échec
  importBackup(ctx.db, ctx.config, backup);
  assert.equal(count(ctx.db, 'applications'), 1);
});

test('nom de fichier malveillant (traversée de dossier) : confiné au dossier des CV', async () => {
  const { ctx } = await richCtx();
  const backup = exportBackup(ctx.db, ctx.config);
  const data = JSON.parse(zipEntry(backup, 'data.json').toString('utf8'));
  data.tables.resumes = data.tables.resumes.map((r) => ({ ...r, filename: '../../evil.pdf' }));
  const hacked = zip([{ name: 'data.json', data: Buffer.from(JSON.stringify({ ...data, manifest: {} })) }]);
  eraseAllPersonalData(ctx.db, ctx.config);
  importBackup(ctx.db, ctx.config, hacked);
  const names = ctx.db.prepare('SELECT filename, path FROM resumes').all();
  for (const r of names) assert.equal(path.dirname(r.path), ctx.config.cvDir, 'chemin confiné au dossier des CV');
  assert.ok(!fs.existsSync(path.join(path.dirname(ctx.config.cvDir), 'evil.pdf')));
});

test('archive « bombe » : décompression limitée', () => {
  const big = Buffer.alloc(5 * 1024 * 1024, 65);
  const archive = zip([{ name: 'data.json', data: big }]);
  assert.throws(() => zipEntry(archive, 'data.json', { maxBytes: 1024 * 1024 }), /trop volumineuse/);
  assert.equal(zipEntry(archive, 'data.json', { maxBytes: 10 * 1024 * 1024 }).length, big.length);
  void zlibMod;
});
