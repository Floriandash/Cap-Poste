import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { zip } from '../documents/docx.js';
import { zipEntry, zipNames } from '../util/docx.js';

/**
 * Sauvegarde (export) et restauration (import) de vos données.
 *
 * Classification (ce qui figure dans la sauvegarde) :
 *  - INDISPENSABLE, exporté : CV (fichiers + texte + analyse), offres, candidatures, lettres (versions), contacts, messages reçus
 *    (email_events), historique des candidatures (révisions, instantanés), préparations et entraînements d'entretien, analyses de refus,
 *    saisie et import LinkedIn, modèles et informations de lettre, profil construit (évite une nouvelle analyse IA).
 *  - RECALCULABLE, non exporté : vérifications d'annonces (offer_checks), historique des recherches (search_runs), notifications,
 *    journal (action_log), état technique (state).
 *  - RÉGLAGES, hors sauvegarde : .env, data/search.local.json, data/mail-settings.json. Ils restent dans l'installation.
 *  - SECRETS, jamais exportés : clés d'API (ai-vault.json), comptes e-mail et jetons (mail-accounts.json), sessions navigateur
 *    (outlook-web, linkedin-web), clés de chiffrement (.vault-key).
 *
 * Intégrité : chaque fichier joint est listé avec son SHA-256 dans le manifeste ; la restauration le vérifie avant toute écriture.
 * Atomicité : les fichiers sont écrits d'abord sous un nom temporaire ; la base est modifiée dans UNE transaction ; les fichiers
 * sont ensuite renommés. En cas d'échec, la transaction est annulée et les fichiers temporaires supprimés.
 */
export const FORMAT = 'candidature-sauvegarde';
export const VERSION = 2;
const MAX_TOTAL = 500 * 1024 * 1024;

// tables exportées, avec leur lien vers les autres tables (ce qui doit être remappé à la restauration)
const APP_CHILDREN = ['letter_versions', 'application_revisions', 'application_snapshots', 'contacts', 'email_events', 'interview_preps', 'interview_practice', 'refusal_insights', 'app_events', 'notes', 'interview_notes', 'status_suggestions', 'reply_drafts'];
const SINGLETONS = ['profile_manual', 'linkedin_import', 'candidate_profile'];

const cols = (db, t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
const allRows = (db, t) => db.prepare(`SELECT * FROM ${t}`).all();
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const safeName = (n) => path.basename(String(n ?? '')).replace(/[\u0000-\u001f]/g, '').slice(0, 200);

export function exportBackup(db, config) {
  const dataDir = config.dataDir;
  const apps = allRows(db, 'applications');
  const appIds = new Set(apps.map((a) => a.id));
  const jobIds = new Set(apps.map((a) => a.job_id));
  const files = [];
  const resumes = allRows(db, 'resumes').map((r) => {
    const { path: _p, ...rest } = r;
    const name = safeName(r.filename);
    const abs = path.join(config.cvDir, name);
    if (name && fs.existsSync(abs)) files.push({ name: `cv/${name}`, data: fs.readFileSync(abs) });
    return rest;
  });
  const modelsDir = path.join(dataDir, 'letter-models');
  const models = [];
  if (fs.existsSync(modelsDir)) for (const f of fs.readdirSync(modelsDir).filter((x) => x.endsWith('.json'))) {
    models.push(safeName(f));
    files.push({ name: `letter-models/${safeName(f)}`, data: fs.readFileSync(path.join(modelsDir, f)) });
  }
  const info = path.join(dataDir, 'letter-info.json');
  if (fs.existsSync(info)) files.push({ name: 'letter-info.json', data: fs.readFileSync(info) });
  const tables = {
    resumes,
    job_offers: allRows(db, 'job_offers').filter((j) => jobIds.has(j.id)),
    applications: apps,
  };
  for (const t of APP_CHILDREN) tables[t] = allRows(db, t).filter((r) => appIds.has(r.application_id));
  // organisation (v0.17) : listes et tâches (par candidature ou générales), modèles, bilans, notes libres
  tables.checklists = allRows(db, 'checklists').filter((r) => r.application_id === null || appIds.has(r.application_id));
  tables.tasks = allRows(db, 'tasks').filter((r) => r.application_id === null || appIds.has(r.application_id));
  tables.notes = allRows(db, 'notes').filter((r) => r.application_id === null || appIds.has(r.application_id));
  tables.checklist_templates = allRows(db, 'checklist_templates');
  tables.reviews = allRows(db, 'reviews');
  // banque de preuves : les saisies (les éléments importés se recalculent depuis les CV, les informations et le portfolio)
  tables.evidence = allRows(db, 'evidence').filter((r) => r.source === 'saisie');
  tables.profile_manual = allRows(db, 'profile_manual')[0] ?? null;
  tables.linkedin_import = allRows(db, 'linkedin_import')[0] ?? null;
  tables.candidate_profile = allRows(db, 'candidate_profile')[0] ?? null;
  const manifest = Object.fromEntries(files.map((f) => [f.name, sha(f.data)]));
  const data = { format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), tables, letter_models: models, manifest };
  return zip([{ name: 'data.json', data: Buffer.from(JSON.stringify(data, null, 1)) }, ...files]);
}

const insertRow = (db, t, row) => {
  const c = cols(db, t).filter((k) => k in row && k !== 'id');
  return db.prepare(`INSERT INTO ${t} (${c.join(',')}) VALUES (${c.map(() => '?').join(',')})`).run(...c.map((k) => row[k])).lastInsertRowid;
};

function readArchive(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 22) throw new Error('Ce fichier n’est pas une archive ZIP.');
  let raw;
  try {
    raw = zipEntry(buf, 'data.json');
  } catch (e) {
    throw new Error(`Archive illisible : ${e.message}`);
  }
  if (!raw) throw new Error('Ce fichier n’est pas une sauvegarde Candidature (data.json absent).');
  let data;
  try {
    data = JSON.parse(raw.toString('utf8'));
  } catch {
    throw new Error('Sauvegarde corrompue : data.json illisible.');
  }
  if (data.format !== FORMAT || ![1, VERSION].includes(data.version)) throw new Error('Sauvegarde non reconnue (format ou version différents).');
  return data;
}

/** Restaure une sauvegarde. Tout-ou-rien : en cas d'erreur, ni la base ni les fichiers ne sont modifiés. Rien d'existant n'est écrasé. */
export function importBackup(db, config, buf, { _failAfterResumes = false } = {}) {
  const data = readArchive(buf);
  const names = new Set(zipNames(buf));
  const tables = data.tables ?? data; // format 1 : tables à la racine
  const manifest = data.manifest ?? null;
  // 1. vérifier les fichiers joints avant toute écriture
  const staged = [];
  let total = 0;
  const fileEntries = [...names].filter((n) => n.startsWith('cv/') || n.startsWith('letter-models/') || n === 'letter-info.json');
  for (const entry of fileEntries) {
    const content = zipEntry(buf, entry, { maxBytes: MAX_TOTAL });
    total += content.length;
    if (total > MAX_TOTAL) throw new Error('Sauvegarde trop volumineuse.');
    if (manifest && manifest[entry] !== sha(content)) throw new Error(`Fichier « ${entry} » altéré (empreinte différente) : restauration annulée.`);
    staged.push({ entry, content });
  }
  // 2. chemins : noms sûrs ; jamais d'écrasement (un nom déjà pris devient « …-restaure-N ») ; fichier identique déjà présent : non réécrit
  const taken = new Set();
  const uniqueTarget = (dir, name) => {
    const ext = path.extname(name);
    const base = path.basename(name, ext);
    let candidate = path.join(dir, name);
    for (let i = 2; fs.existsSync(candidate) || taken.has(candidate); i++) candidate = path.join(dir, `${base}-restaure-${i}${ext}`);
    taken.add(candidate);
    return candidate;
  };
  const plan = [];
  const finalName = new Map(); // entrée d'archive -> chemin final
  for (const f of staged) {
    const dupCv = f.entry.startsWith('cv/') && db.prepare('SELECT id FROM resumes WHERE sha256 = ?').get(sha(f.content));
    let target;
    if (f.entry.startsWith('cv/')) target = dupCv ? null : uniqueTarget(config.cvDir, safeName(f.entry.slice(3)));
    else if (f.entry.startsWith('letter-models/')) {
      const dir = path.join(config.dataDir, 'letter-models');
      target = fs.existsSync(path.join(dir, safeName(f.entry.slice(14)))) ? null : uniqueTarget(dir, safeName(f.entry.slice(14)));
    } else target = fs.existsSync(path.join(config.dataDir, 'letter-info.json')) ? null : path.join(config.dataDir, 'letter-info.json');
    if (!target) continue;
    finalName.set(f.entry, target);
    plan.push({ target, content: f.content, tmp: `${target}.restauration-tmp` });
  }
  const counts = { cv: 0, applications: 0, offers: 0, letters: 0, models: 0, contacts: 0, messages: 0, history: 0, interviews: 0, organisation: 0 };
  const created = [];
  try {
    // 3. écrire sous nom temporaire
    for (const p of plan) {
      fs.mkdirSync(path.dirname(p.target), { recursive: true });
      fs.writeFileSync(p.tmp, p.content, { mode: 0o600 });
      created.push(p.tmp);
    }
    // 4. base : une seule transaction
    db.transaction(() => {
      const resumeMap = new Map();
      const jobMap = new Map();
      const appMap = new Map();
      const newApps = new Set();
      for (const r of tables.resumes ?? []) {
        const sum = r.sha256 || sha(Buffer.from(String(r.text ?? '')));
        const same = db.prepare('SELECT id FROM resumes WHERE sha256 = ?').get(sum);
        if (same) { resumeMap.set(r.id, same.id); continue; }
        const target = finalName.get(`cv/${safeName(r.filename ?? `cv-${r.id}.pdf`)}`) ?? path.join(config.cvDir, safeName(r.filename ?? ''));
        const id = insertRow(db, 'resumes', { ...r, filename: path.basename(target), path: target, sha256: sum });
        resumeMap.set(r.id, id);
        counts.cv += 1;
      }
      if (_failAfterResumes) throw new Error('échec simulé pendant la restauration');
      for (const j of tables.job_offers ?? []) {
        const existing = j.url_key ? db.prepare('SELECT id FROM job_offers WHERE url_key = ?').get(j.url_key) : null;
        if (existing) { jobMap.set(j.id, existing.id); continue; }
        jobMap.set(j.id, insertRow(db, 'job_offers', { ...j, recommended_resume_id: resumeMap.get(j.recommended_resume_id) ?? null }));
        counts.offers += 1;
      }
      for (const a of tables.applications ?? []) {
        const job = jobMap.get(a.job_id);
        if (!job) continue;
        const existing = db.prepare('SELECT id FROM applications WHERE job_id = ?').get(job);
        if (existing) { appMap.set(a.id, existing.id); continue; } // déjà présente : son historique n'est pas dupliqué
        const id = insertRow(db, 'applications', { ...a, job_id: job, cv_resume_id: resumeMap.get(a.cv_resume_id) ?? null });
        appMap.set(a.id, id);
        newApps.add(a.id);
        counts.applications += 1;
      }
      const childCount = { letter_versions: 'letters', contacts: 'contacts', email_events: 'messages', application_revisions: 'history', application_snapshots: 'history', interview_preps: 'interviews', interview_practice: 'interviews', refusal_insights: 'history', app_events: 'history', notes: 'organisation', interview_notes: 'interviews', status_suggestions: 'history', reply_drafts: 'messages' };
      const eventMap = new Map(); // messages restaurés : les suggestions qui s'y rapportent suivent
      for (const t of APP_CHILDREN) {
        for (const row of tables[t] ?? []) {
          if (!newApps.has(row.application_id)) continue; // uniquement pour les candidatures restaurées
          const linked = 'email_event_id' in row ? { email_event_id: eventMap.get(row.email_event_id) ?? null } : {};
          const id = insertRow(db, t, { ...row, ...linked, application_id: appMap.get(row.application_id) });
          if (t === 'email_events') eventMap.set(row.id, id);
          counts[childCount[t]] += 1;
        }
      }
      // organisation : les éléments rattachés à une candidature restaurée suivent leur candidature ; les éléments généraux sont restaurés
      // seulement si l'installation n'en a pas déjà (jamais de doublons en restaurant deux fois)
      const listMap = new Map();
      const emptyGeneral = (t, where) => !db.prepare(`SELECT 1 FROM ${t} WHERE ${where}`).get();
      for (const l of tables.checklists ?? []) {
        if (l.application_id === null ? !emptyGeneral('checklists', 'application_id IS NULL') : !newApps.has(l.application_id)) continue;
        listMap.set(l.id, insertRow(db, 'checklists', { ...l, application_id: l.application_id === null ? null : appMap.get(l.application_id), template_id: null }));
        counts.organisation += 1;
      }
      for (const t of tables.tasks ?? []) {
        const mapped = t.checklist_id === null ? undefined : listMap.get(t.checklist_id);
        if (t.checklist_id !== null && mapped === undefined) continue;
        if (t.checklist_id === null && (t.application_id === null ? !emptyGeneral('tasks', 'application_id IS NULL AND checklist_id IS NULL') : !newApps.has(t.application_id))) continue;
        insertRow(db, 'tasks', { ...t, checklist_id: mapped ?? null, application_id: t.application_id === null ? null : appMap.get(t.application_id) });
        counts.organisation += 1;
      }
      for (const n of tables.notes ?? []) {
        if (n.application_id !== null) continue; // celles des candidatures sont déjà rétablies avec APP_CHILDREN
        if (!emptyGeneral('notes', 'application_id IS NULL')) break;
        insertRow(db, 'notes', n);
        counts.organisation += 1;
      }
      if (emptyGeneral('checklist_templates', '1 = 1')) for (const m of tables.checklist_templates ?? []) insertRow(db, 'checklist_templates', m);
      for (const r of tables.evidence ?? []) {
        if (!db.prepare('SELECT 1 FROM evidence WHERE source = ? AND text = ?').get('saisie', r.text)) { insertRow(db, 'evidence', { ...r, id: undefined }); counts.organisation += 1; }
      }
      for (const r of tables.reviews ?? []) {
        if (!db.prepare('SELECT 1 FROM reviews WHERE kind = ? AND period = ?').get(r.kind, r.period)) { insertRow(db, 'reviews', r); counts.organisation += 1; }
      }
      if (tables.profile_manual && !db.prepare('SELECT id FROM profile_manual WHERE id = 1').get()) insertRow(db, 'profile_manual', { ...tables.profile_manual, id: 1 });
      if (tables.linkedin_import && !db.prepare('SELECT id FROM linkedin_import WHERE id = 1').get()) insertRow(db, 'linkedin_import', { ...tables.linkedin_import, id: 1 });
      if (tables.candidate_profile && !db.prepare('SELECT id FROM candidate_profile WHERE id = 1').get()) insertRow(db, 'candidate_profile', { ...tables.candidate_profile, id: 1 });
    })();
    // 5. fichiers : renommage (après succès de la base)
    for (const p of plan) {
      fs.renameSync(p.tmp, p.target);
      created.splice(created.indexOf(p.tmp), 1, p.target);
      if (p.target.includes('letter-models')) counts.models += 1;
    }
    return counts;
  } catch (e) {
    // rien n'a été écrit en base (transaction annulée) : on retire les fichiers créés ou temporaires
    for (const f of created) fs.rmSync(f, { force: true });
    throw e;
  }
}
