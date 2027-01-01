import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { safeJson, ACTIVE_RESUME_SQL, hydrate } from '../db/jobs.js';
import { selectResume } from './cv-select.js';
import { dropUnsentApplications } from '../maintenance/scope.js';
import { now } from '../db/index.js';
import { resumeTargets } from '../matching/cv-affinity.js';
import { importResumes, loadProfile } from '../profile/build.js';
import { isGarbled } from '../util/text.js';
import { docxText } from '../util/docx.js';
import { repairContactSymbols } from '../util/symbols.js';
import { extractPdfText } from '../profile/extract-text.js';

/**
 * Bibliothèque de documents du candidat, partagée par le terminal et le tableau de bord web :
 *  - CV (PDF dans data/cv/, table resumes), association CV ↔ métier recherché ;
 *  - MODÈLES DE LETTRE (data/letter-models/*.json), chacun associé à un ou plusieurs métiers recherchés.
 * Tout ce qui est écrit ici vient du candidat (ou d'une génération qu'il relit) : rien n'est envoyé sans sa validation.
 */

export const cvFilesOf = (config) => (fs.existsSync(config.cvDir) ? fs.readdirSync(config.cvDir).filter((f) => /\.pdf$/i.test(f)).sort() : []);

export function resumeRows({ db }) {
  return db.prepare(`SELECT id, label, filename, path, analysis FROM resumes WHERE ${ACTIVE_RESUME_SQL} ORDER BY id`).all().map((r) => ({ ...r, a: safeJson(r.analysis, {}) }));
}

/** Nom de fichier sûr (jamais de chemin) : lettres, chiffres, point, tiret, tiret bas. */
export const safeFileName = (name) => path.basename(String(name ?? '').replace(/\\/g, '/')).replace(/[^\w.\- À-ÿ]/g, '_').replace(/\s+/g, '_').slice(0, 120);

/** Enregistre un CV (PDF) dans data/cv/ puis reconstruit le profil. @returns {Promise<{label:string, warnings:string[]}>} */
export async function addResumeFile(ctx, { filename, data }) {
  const name = safeFileName(filename);
  if (!/\.pdf$/i.test(name)) throw new Error('Seuls les fichiers PDF sont acceptés pour un CV.');
  if (!Buffer.isBuffer(data) || data.subarray(0, 5).toString('latin1') !== '%PDF-') throw new Error('Ce fichier n’est pas un PDF valide.');
  fs.mkdirSync(ctx.config.cvDir, { recursive: true });
  fs.writeFileSync(path.join(ctx.config.cvDir, name), data, { mode: 0o600 });
  const r = await rebuildFromFiles(ctx);
  return { label: path.basename(name, '.pdf'), warnings: r?.warnings ?? [], partial: Boolean(r?.partial) };
}

export async function rebuildFromFiles(ctx) {
  const files = cvFilesOf(ctx.config).map((f) => path.join(ctx.config.cvDir, f));
  if (!files.length) return null;
  return importResumes(ctx, files);
}

/** Des CV sont là mais aucun profil (une lecture précédente a échoué) : il est construit maintenant. */
export async function ensureProfile(ctx) {
  const existing = loadProfile(ctx.db);
  if (existing) return existing;
  return (await rebuildFromFiles(ctx)) ? loadProfile(ctx.db) : null;
}

/**
 * Retire un CV, DÉFINITIVEMENT : le fichier est supprimé du disque et la ligne effacée de la base (plus d'archive, plus de corbeille).
 *  - les candidatures NON envoyées liées à ce CV sont supprimées avec leurs offres (elles ne correspondent plus à votre profil) ;
 *  - les candidatures ENVOYÉES gardent leur historique (intitulé du CV, date, réponses) mais ne pointent plus vers le fichier ;
 *  - les offres qui recommandaient ce CV perdent cette recommandation.
 * Le profil n'est PAS reconstruit ici (c'est long avec l'IA) : utilisez « Reconstruire le profil ».
 */
export async function removeResume(ctx, id) {
  const row = resumeRows(ctx).find((r) => r.id === Number(id));
  if (!row) throw new Error('CV introuvable');
  const file = row.a.variant_of ?? row.filename;
  const base = path.basename(file, path.extname(file));
  // toutes les lignes du même CV (original + variantes), y compris celles déjà archivées par une ancienne version
  const group = ctx.db.prepare('SELECT id, filename, label, analysis FROM resumes').all()
    .map((r) => ({ ...r, a: safeJson(r.analysis, {}) }))
    .filter((r) => r.filename === file || r.a.variant_of === file || r.label === base);
  const gone = group.map((r) => r.id);
  const marks = gone.map(() => '?').join(',');
  // tout ou rien : si la base refuse, rien n'est effacé, ni en base ni sur le disque
  const { dropped, offers } = ctx.db.transaction(() => {
    const unsent = ctx.db.prepare(`SELECT id FROM applications WHERE cv_resume_id IN (${marks}) AND status IN ('DISCOVERED','REVIEW','READY','APPROVED')`).all(...gone).map((r) => r.id);
    const removed = { ...dropUnsentApplications(ctx.db, unsent), dropped: unsent.length };
    // candidatures envoyées : historique conservé, lien vers le fichier retiré
    // l'intitulé est aussi effacé : l'analyse « Par CV » ne doit plus jamais montrer un CV retiré (les dates, statuts et réponses restent)
    ctx.db.prepare(`UPDATE applications SET cv_resume_id = NULL, cv_used = NULL WHERE cv_resume_id IN (${marks}) AND status NOT IN ('DISCOVERED','REVIEW','READY','APPROVED')`).run(...gone);
    ctx.db.prepare("UPDATE applications SET cv_resume_id = NULL, cv_used = NULL WHERE cv_resume_id IS NULL AND cv_used = ? AND status NOT IN ('DISCOVERED','REVIEW','READY','APPROVED')").run(base);
    // candidatures fermées (jamais envoyées) : on ne garde même pas l'intitulé
    ctx.db.prepare("UPDATE applications SET cv_used = NULL, cv_reason = 'CV retiré : choisissez-en un nouveau' WHERE status = 'CLOSED' AND cv_resume_id IS NULL AND cv_used IN (?)").run(base);
    ctx.db.prepare(`UPDATE job_offers SET recommended_resume_id = NULL WHERE recommended_resume_id IN (${marks})`).run(...gone);
    ctx.db.prepare(`DELETE FROM resumes WHERE id IN (${marks})`).run(...gone);
    if (removed.dropped) ctx.db.prepare("INSERT INTO state (key, value) VALUES ('search_stale', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
    return removed;
  })();
  // fichiers : supprimés une fois la base à jour, à l'intérieur du dossier des CV uniquement
  for (const r of group) {
    for (const name of [r.filename, r.a.variant_of].filter(Boolean)) {
      const abs = path.resolve(ctx.config.cvDir, path.basename(name));
      if (abs.startsWith(path.resolve(ctx.config.cvDir) + path.sep)) fs.rmSync(abs, { force: true });
    }
  }
  const { reassigned, orphaned } = await reassignPending(ctx);
  return { archived: 0, deleted: gone.length, reassigned, orphaned, dropped, offers };
}

/**
 * Réattribue le CV des candidatures NON ENVOYÉES dont le CV n'existe plus (ou est archivé) au meilleur CV restant, par règle locale
 * (sans IA). Une candidature approuvée repasse à relire. Sans aucun CV restant, elle reste sans CV : il faut en choisir un (« Modifier »).
 */
export async function reassignPending(ctx) {
  const active = resumeRows(ctx).filter((r) => !r.a.archived).map((r) => ({ ...r, analysis: r.a, text: ctx.db.prepare('SELECT text FROM resumes WHERE id = ?').get(r.id)?.text ?? '' }));
  const todo = ctx.db.prepare(`SELECT a.job_id, a.cv_resume_id FROM applications a WHERE a.status IN ('DISCOVERED','REVIEW','READY','APPROVED')
    AND (a.cv_resume_id IS NULL OR a.cv_resume_id NOT IN (SELECT id FROM resumes WHERE COALESCE(json_extract(analysis, '$.archived'), 0) = 0))`).all();
  let reassigned = 0;
  let orphaned = 0;
  for (const t of todo) {
    const row = ctx.db.prepare('SELECT * FROM job_offers WHERE id = ?').get(t.job_id);
    if (!row) continue;
    const offer = hydrate(row);
    const pick = active.length ? await selectResume({ resumes: active, offer, llm: null, search: ctx.config.search, useAi: false }) : null;
    if (!pick) {
      ctx.db.prepare("UPDATE applications SET cv_resume_id = NULL, cv_used = NULL, cv_reason = 'CV retiré : choisissez-en un nouveau' WHERE job_id = ?").run(t.job_id);
      orphaned++;
      continue;
    }
    ctx.db.prepare("UPDATE applications SET cv_resume_id = ?, cv_used = ?, cv_reason = ?, status = CASE WHEN status = 'APPROVED' THEN 'READY' ELSE status END, updated_at = ? WHERE job_id = ?")
      .run(pick.resume.id, pick.resume.label, `CV retiré : remplacé par « ${pick.resume.label} » (${pick.reason})`, now(), t.job_id);
    ctx.db.prepare('UPDATE job_offers SET recommended_resume_id = ? WHERE id = ?').run(pick.resume.id, t.job_id);
    reassigned++;
  }
  return { reassigned, orphaned };
}

/** Association CV ↔ métier(s) choisie par le candidat (base + data/cv/resumes.json, conservée à la réimportation). `ids` vide = automatique. */
export function setResumeTargets(ctx, label, ids) {
  const file = path.join(ctx.config.cvDir, 'resumes.json');
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    meta = {};
  }
  meta[label] = { ...(meta[label] ?? {}) };
  if (ids?.length) meta[label].targets = ids;
  else delete meta[label].targets;
  fs.mkdirSync(ctx.config.cvDir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(meta, null, 2), { mode: 0o600 });
  for (const r of resumeRows(ctx).filter((x) => x.label === label)) ctx.db.prepare('UPDATE resumes SET analysis = ? WHERE id = ?').run(JSON.stringify({ ...r.a, targets: ids?.length ? ids : null }), r.id);
}

/** Choisit LE CV d'un métier : met ce métier sur ce CV et le retire des autres. `label` null = automatique. */
export function setTargetResume(ctx, targetId, label) {
  const rows = resumeRows(ctx);
  for (const l of [...new Set(rows.map((r) => r.label))]) {
    const cur = new Set(rows.find((r) => r.label === l)?.a.targets ?? []);
    if (l === label) cur.add(targetId);
    else cur.delete(targetId);
    setResumeTargets(ctx, l, [...cur]);
  }
}

/** CV actuellement favorisé pour un métier : « votre choix » ou le plus proche d'après le contenu. */
export function topResumeFor(ctx, targetId) {
  const rows = resumeRows(ctx).map((r) => ({ ...r, analysis: r.a, text: ctx.db.prepare('SELECT text FROM resumes WHERE id = ?').get(r.id)?.text }));
  const ranked = rows.map((r) => ({ ...(resumeTargets(r, ctx.config.search).find((x) => x.id === targetId) ?? { affinity: 0, manual: false }), label: r.label, id: r.id })).sort((a, b) => b.affinity - a.affinity);
  const top = ranked[0];
  return top && top.affinity > 0 ? { id: top.id, label: top.label, manual: Boolean(top.manual), affinity: top.affinity } : null;
}

// ── Modèles de lettre ────────────────────────────────────────────────────────────────────────────────────────────

const modelsDir = (dataDir) => path.join(dataDir, 'letter-models');
const modelFile = (dataDir, id) => path.join(modelsDir(dataDir), `${path.basename(String(id))}.json`);
const validId = (id) => /^[a-z0-9-]{3,40}$/.test(String(id));

/** @returns {{id:string,label:string,targets:string[],text:string,source:'écrit'|'importé'|'IA',createdAt:string}[]} */
export function listLetterModels(dataDir) {
  const dir = modelsDir(dataDir);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => {
    try {
      const m = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      return validId(m.id) && typeof m.text === 'string' && !isGarbled(m.text) ? { id: m.id, label: String(m.label ?? m.id).slice(0, 80), targets: Array.isArray(m.targets) ? m.targets.map(String) : [], text: repairContactSymbols(m.text), source: m.source ?? 'écrit', length: ['short', 'full', 'long'].includes(m.length) ? m.length : '', createdAt: m.createdAt ?? '' } : null;
    } catch {
      return null;
    }
  }).filter(Boolean).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

export function saveLetterModel(dataDir, { id, label, targets = [], text, source = 'écrit', length }) {
  const clean = String(text ?? '').replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  if (!clean) throw new Error('Le modèle est vide.');
  if (isGarbled(clean)) throw new Error('Texte illisible : le modèle n’a pas été enregistré (utilisez un fichier .docx, .pdf ou .txt, ou collez le texte).');
  if (clean.length > 8000) throw new Error('Modèle trop long (8 000 caractères au plus).');
  const prev = id ? listLetterModels(dataDir).find((m) => m.id === id) : null;
  const newId = id && validId(id) ? id : `m-${crypto.randomBytes(4).toString('hex')}`;
  fs.mkdirSync(modelsDir(dataDir), { recursive: true });
  const model = { id: newId, label: String(label || prev?.label || 'Modèle de lettre').trim().slice(0, 80), targets: [...new Set(targets.map(String))], text: clean, source: prev?.source ?? source, length: ['short', 'full', 'long', ''].includes(length) ? length : prev?.length ?? '', createdAt: prev?.createdAt ?? new Date().toISOString() };
  fs.writeFileSync(modelFile(dataDir, newId), JSON.stringify(model, null, 2), { mode: 0o600 });
  return model;
}

export function setLetterModelTargets(dataDir, id, targets) {
  const m = listLetterModels(dataDir).find((x) => x.id === id);
  if (!m) throw new Error('Modèle introuvable');
  return saveLetterModel(dataDir, { ...m, targets });
}

export function deleteLetterModel(dataDir, id) {
  if (!validId(id)) return false;
  fs.rmSync(modelFile(dataDir, id), { force: true });
  return true;
}

/** Texte d'un fichier de modèle importé : .docx / .odt (texte extrait), .pdf (couche texte) ou .txt / .md. */
export async function readModelUpload({ filename, data }) {
  const name = safeFileName(filename).toLowerCase();
  const tmp = path.join(fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'lm-')), name || 'modele');
  fs.writeFileSync(tmp, data, { mode: 0o600 });
  try {
    if (data.subarray(0, 2).toString('latin1') === 'PK' || /\.(docx|odt)$/.test(name)) return docxText(tmp);
    if (data.subarray(0, 5).toString('latin1') === '%PDF-' || name.endsWith('.pdf')) return (await extractPdfText(tmp)).text;
    if (/\.(doc|rtf|pages)$/.test(name)) throw new Error('Format non lu : enregistrez votre lettre en .docx, .pdf ou .txt.');
    const text = data.toString('utf8');
    if (isGarbled(text)) throw new Error('Ce fichier n’est pas du texte lisible : enregistrez votre lettre en .docx, .pdf ou .txt.');
    return text;
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

/** Longueur d'un modèle : celle choisie, sinon déduite de son nombre de mots (court < 170, complet < 260, sinon long). */
export function lengthOf(model) {
  if (model.length) return model.length;
  const n = model.text.split(/\s+/).length;
  return n < 170 ? 'short' : n < 260 ? 'full' : 'long';
}
const LEN_ORDER = ['short', 'full', 'long'];

/**
 * Choisit le modèle de lettre d'une offre : celui que vous avez imposé pour cette offre ; sinon, parmi les modèles associés à son métier
 * (puis les modèles généraux, sans métier), celui dont la longueur correspond le mieux à la longueur recommandée (court pour un job board,
 * long pour la fonction publique…). null = modèle par défaut ou rédaction automatique. `preferred` : 'defaut' force le modèle par défaut.
 */
export function pickModel(dataDir, { targetId, mode, preferred = '' }) {
  const models = listLetterModels(dataDir);
  if (preferred === 'defaut') return null;
  if (preferred) { const m = models.find((x) => x.id === preferred); if (m) return m; }
  const pool = models.filter((m) => targetId && m.targets.includes(targetId));
  const candidates = pool.length ? pool : models.filter((m) => !m.targets.length);
  if (!candidates.length) return null;
  const want = LEN_ORDER.indexOf(mode === 'none' ? 'short' : mode);
  return [...candidates].sort((a, b) => Math.abs(LEN_ORDER.indexOf(lengthOf(a)) - want) - Math.abs(LEN_ORDER.indexOf(lengthOf(b)) - want))[0];
}

/** Modèle à utiliser pour un métier : celui qui lui est associé, sinon null (le modèle par défaut ou le gabarit automatique prennent le relais). */
export function modelForTarget(dataDir, targetId) {
  if (!targetId) return null;
  return listLetterModels(dataDir).find((m) => m.targets.includes(targetId)) ?? null;
}

/** Choisit LE modèle d'un métier : ce métier est ajouté à ce modèle et retiré des autres. `modelId` vide = aucun (modèle par défaut ou gabarit automatique). */
export function setTargetModel(dataDir, targetId, modelId) {
  for (const m of listLetterModels(dataDir)) {
    const has = m.targets.includes(targetId);
    if (m.id === modelId && !has) saveLetterModel(dataDir, { ...m, targets: [...m.targets, targetId] });
    else if (m.id !== modelId && has) saveLetterModel(dataDir, { ...m, targets: m.targets.filter((t) => t !== targetId) });
  }
}

/** Modèle par défaut (data/letter-template.txt) : texte sans les lignes de commentaire, ou le modèle de départ s'il n'existe pas encore. */
export function defaultModelText(dataDir, starter) {
  const f = path.join(dataDir, 'letter-template.txt');
  const raw = fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : starter;
  return isGarbled(raw) ? '' : String(raw).split('\n').filter((l) => !/^\s*#(\s|$)/.test(l)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
