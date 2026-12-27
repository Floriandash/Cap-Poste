import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, offerBase } from './helpers.js';
import { departmentOf, passesLocation } from '../src/util/geo.js';
import { saveOffer } from '../src/db/jobs.js';
import { buildDashboard } from '../src/dashboard.js';
import { dropOutOfZone, dropUnsentApplications } from '../src/maintenance/scope.js';
import { removeResume, resumeRows } from '../src/documents/library.js';

const ZONE = { home: 'Suresnes', maxDistanceKm: null, departments: ['75', '92'], includeRemote: true, unknownLocation: 'keep' };

test('département : « Val-de-Marne » est bien 94 (et non 51 « Marne ») ; « Seine-et-Marne » = 77', () => {
  assert.equal(departmentOf('Val-de-Marne', null), '94');
  assert.equal(departmentOf('Val de Marne (94)', null), '94');
  assert.equal(departmentOf('Seine-et-Marne', null), '77');
  assert.equal(departmentOf('Marne', null), '51');
  assert.equal(departmentOf('Yvelines (78)', null), '78');
});

test('zone 75 + 92 : Yvelines et Val-de-Marne refusées ; Paris et Hauts-de-Seine acceptées', () => {
  for (const l of ['Yvelines (78)', 'Val de Marne (94)', 'Val-de-Marne']) assert.equal(passesLocation({ location: l }, ZONE).ok, false, l);
  for (const l of ['Paris (75)', 'Hauts-de-Seine (92)', '92 - SURESNES']) assert.equal(passesLocation({ location: l }, ZONE).ok, true, l);
});

test('tableau de bord : une offre enregistrée AVANT le changement de zone n’est plus affichée ni recommandée', async () => {
  const ctx = await seededCtx({});
  ctx.config.search.location = ZONE;
  const hors = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication Yvelines', company: 'Hors Zone', url: 'https://t.example/hz1', sourceId: 'hz1', location: 'Yvelines (78)' })).id;
  const dedans = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication Suresnes', company: 'Dans Zone', url: 'https://t.example/dz1', sourceId: 'dz1', location: '92 - SURESNES' })).id;
  for (const id of [hors, dedans]) ctx.db.prepare("UPDATE applications SET status = 'REVIEW', match_score = 90 WHERE job_id = ?").run(id);
  const d = buildDashboard(ctx);
  const ids = d.today.map((x) => x.offer.id);
  assert.ok(ids.includes(dedans));
  assert.ok(!ids.includes(hors), 'hors zone : pas recommandée');
});

test('actualisation : les offres NON traitées hors zone sont retirées ; une candidature envoyée ne l’est jamais', async () => {
  const ctx = await seededCtx({});
  ctx.config.search.location = ZONE;
  const hors = saveOffer(ctx.db, offerBase({ title: 'Poste Yvelines', company: 'A', url: 'https://t.example/y1', sourceId: 'y1', location: 'Yvelines (78)' })).id;
  const envoyee = saveOffer(ctx.db, offerBase({ title: 'Poste Val', company: 'B', url: 'https://t.example/v1', sourceId: 'v1', location: 'Val de Marne (94)' })).id;
  const manuelle = saveOffer(ctx.db, offerBase({ title: 'Poste manuel', company: 'C', url: 'https://t.example/m1', sourceId: 'm1', location: 'Yvelines (78)', source: 'manual:texte' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW' WHERE job_id = ?").run(hors);
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(new Date().toISOString(), envoyee);
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW' WHERE job_id = ?").run(manuelle);
  const out = dropOutOfZone(ctx);
  assert.equal(out.applications, 1);
  assert.equal(ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(hors), undefined, 'retirée');
  assert.equal(ctx.db.prepare('SELECT id FROM job_offers WHERE id = ?').get(hors), undefined, 'offre orpheline effacée');
  assert.ok(ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(envoyee), 'envoyée : jamais supprimée');
  assert.ok(ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(manuelle), 'saisie manuelle : conservée');
});

test('suppression d’un CV : fichier et ligne effacés, offres non traitées retirées, rien dans la corbeille ni en archive', async () => {
  const ctx = await seededCtx({});
  const [a, b] = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
  const offre = saveOffer(ctx.db, offerBase({ title: 'Poste lié au CV retiré', company: 'D', url: 'https://t.example/cv1', sourceId: 'cv1' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW', cv_resume_id = ?, cv_used = ? WHERE job_id = ?").run(a.id, a.label, offre);
  const file = ctx.db.prepare('SELECT filename FROM resumes WHERE id = ?').get(a.id).filename;
  const abs = path.join(ctx.config.cvDir, file);
  assert.ok(fs.existsSync(abs), 'le fichier existe avant');
  const r = await removeResume(ctx, a.id);
  assert.equal(fs.existsSync(abs), false, 'fichier effacé');
  assert.equal(fs.existsSync(path.join(ctx.config.cvDir, '_corbeille')), false, 'pas de corbeille');
  assert.equal(ctx.db.prepare('SELECT id FROM resumes WHERE id = ?').get(a.id), undefined, 'ligne effacée');
  assert.equal(ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(offre), undefined, 'offre liée au CV retiré : retirée');
  assert.equal(ctx.db.prepare('SELECT id FROM job_offers WHERE id = ?').get(offre), undefined);
  assert.equal(r.deleted, 1);
  assert.deepEqual(resumeRows(ctx).map((x) => x.id), [b.id]);
});

test('suppression : une candidature ENVOYÉE n’est jamais effacée (dates et statut gardés, lien au CV retiré effacé)', async () => {
  const ctx = await seededCtx({});
  const [a] = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
  const sent = saveOffer(ctx.db, offerBase({ title: 'Poste envoyé', company: 'E', url: 'https://t.example/s1', sourceId: 's1' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ?, cv_resume_id = ?, cv_used = ? WHERE job_id = ?").run(new Date().toISOString(), a.id, a.label, sent);
  await removeResume(ctx, a.id);
  const row = ctx.db.prepare('SELECT status, cv_resume_id, cv_used FROM applications WHERE job_id = ?').get(sent);
  assert.equal(row.status, 'APPLIED');
  assert.equal(row.cv_resume_id, null);
  assert.equal(row.cv_used, null, 'intitulé du CV effacé : analyse « Par CV » sans CV retiré');
  // suppression directe refusée pour une candidature envoyée
  assert.equal(dropUnsentApplications(ctx.db, [ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(sent).id]).applications, 0);
});
