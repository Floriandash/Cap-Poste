import { nb } from '../util/accord.js';
import { STATUT_LABELS } from '../statuts.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exportPack } from './pack.js';
import { zip } from './docx.js';
import { now } from '../db/index.js';

/**
 * EXPORT DE TOUTES LES CANDIDATURES (web : Profil → Mes données et mes exports). Réutilise l'Application Pack de chaque candidature
 * (exportPack : offre, analyse, CV et lettre exacts validés/envoyés, e-mail, entretien, notes, historique) puis regroupe le tout
 * dans une archive ZIP avec un index qui signale clairement ce qui manque ou n'a pas été envoyé.
 * Les données et instantanés existants ne sont ni modifiés ni supprimés (lecture seule).
 */

/** Candidatures à exporter : toutes celles dont on a fait quelque chose (préparées, approuvées, envoyées, suivies). Les offres seulement vues sont exclues. */
export function exportableJobIds(db) {
  return db.prepare(`SELECT a.job_id FROM applications a
    WHERE a.status NOT IN ('DISCOVERED','REVIEW')
       OR a.cover_letter IS NOT NULL
       OR EXISTS (SELECT 1 FROM application_snapshots s WHERE s.application_id = a.id)
    ORDER BY a.job_id`).all().map((r) => r.job_id);
}

const STATUS_LABEL = STATUT_LABELS;
const SENT = new Set(['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED']);

/** Lit le manifeste d'un pack exporté et en déduit ce qui est présent, manquant ou non envoyé. */
export function describePack(dir, job) {
  const m = fs.existsSync(path.join(dir, 'manifeste.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'manifeste.json'), 'utf8')) : null;
  const has = (f) => fs.existsSync(path.join(dir, f));
  const missing = [];
  const sent = SENT.has(job.status) || /envoy/.test(m?.version ?? '');
  if (!has('CV.pdf')) missing.push('CV introuvable (fichier retiré ou non choisi)');
  const letterEmpty = fs.existsSync(path.join(dir, 'lettre.txt')) && /^Aucune lettre/.test(fs.readFileSync(path.join(dir, 'lettre.txt'), 'utf8'));
  if (letterEmpty) missing.push('pas de lettre (mode « aucune lettre » ou non rédigée)');
  else if (!has('lettre.pdf')) missing.push('lettre manquante');
  if (!job.contact_email && job.status !== 'APPLIED') missing.push('pas d’adresse e-mail publiée (candidature à déposer sur le site)');
  if (!sent) missing.push('non envoyée');
  if (m?.version && /brouillon/.test(m.version)) missing.push('version de l’export = brouillon non validé');
  for (const w of m?.warnings ?? []) missing.push(w);
  return { version: m?.version ?? '—', sent, missing, files: m?.files ?? [] };
}

function walk(dir, base = dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, out);
    else out.push({ name: path.relative(base, p).split(path.sep).join('/'), data: fs.readFileSync(p) });
  }
  return out;
}

const csvCell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;

/**
 * @returns {Promise<{ buffer: Buffer, count: number, rows: object[], filename: string }>}
 */
export async function exportAllApplications(ctx, { today = new Date() } = {}) {
  const { db, logger } = ctx;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'candidature-export-'));
  const rows = [];
  try {
    for (const jobId of exportableJobIds(db)) {
      const job = db.prepare(`SELECT j.id, j.title, j.company, j.url, j.source, j.location, j.contract_type, j.contact_email, j.published_at, a.status, a.applied_at, a.cv_used, a.match_score
        FROM job_offers j JOIN applications a ON a.job_id = j.id WHERE j.id = ?`).get(jobId);
      if (!job) continue;
      const row = { id: job.id, title: job.title, company: job.company, status: STATUS_LABEL[job.status] ?? job.status, applied_at: job.applied_at ?? '', url: job.url ?? '', cv: job.cv_used ?? '', version: '', missing: '', folder: '' };
      try {
        const r = await exportPack(ctx, jobId, { baseDir: tmp, today });
        const d = describePack(r.dir, job);
        Object.assign(row, { version: d.version, missing: d.missing.join(' ; '), folder: path.relative(tmp, r.dir).split(path.sep).join('/') });
      } catch (e) {
        Object.assign(row, { version: 'erreur', missing: `export impossible : ${e.message}` });
        logger?.log({ source: 'export', offer: job.title, action: 'export.all', result: 'échec', error: e });
      }
      rows.push(row);
    }
    const header = ['Entreprise', 'Poste', 'Statut', 'Date de candidature', 'CV utilisé', 'Version exportée', 'Éléments manquants ou à vérifier', 'Lien de l’offre', 'Dossier'];
    const csv = [header.join(','), ...rows.map((r) => [r.company, r.title, r.status, r.applied_at, r.cv, r.version, r.missing, r.url, r.folder].map(csvCell).join(','))].join('\n');
    const readme = `Export de vos candidatures — ${now()}\n
Ce dossier contient, pour chaque candidature, son Application Pack : l'offre (offre.md), l'analyse (analyse.md), le CV et la lettre
exacts qui ont été validés ou envoyés (CV.pdf, lettre.pdf / lettre.txt), l'e-mail (email.txt), l'entretien, les notes et l'historique
des modifications et des instantanés.

Lisez index.csv (ouvrable dans un tableur) : la colonne « Éléments manquants ou à vérifier » indique ce qui manque ou n'a pas été envoyé.
Version exportée :
- « envoyé » : la version exacte envoyée ;
- « validé (non envoyé) » : la version approuvée, pas encore envoyée ;
- « brouillon (NON validé) » : version en cours, à ne pas considérer comme envoyée.

Rien n'est envoyé ni modifié par cet export. Les candidatures seulement vues (jamais préparées) ne sont pas incluses.
`;
    const files = [{ name: 'LISEZMOI.txt', data: Buffer.from(readme) }, { name: 'index.csv', data: Buffer.from('﻿' + csv) }, ...walk(tmp)];
    const buffer = zip(files);
    const filename = `candidatures-${today.toISOString().slice(0, 10)}.zip`;
    logger?.log({ source: 'export', action: 'export.all', result: nb`${rows.length} candidature(s) exportée(s)` });
    return { buffer, count: rows.length, rows, filename };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
