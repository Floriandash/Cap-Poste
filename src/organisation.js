/**
 * ORGANISATION PERSONNELLE : tâches (planning, calendrier), listes de tâches, modèles, notes, bilans.
 * Services purs : validation ici, jamais dans les vues. Erreurs métier = OrganisationError (message en français).
 */
import { logEvent } from './events.js';

const stamp = () => new Date().toISOString();
const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const PRIORITIES = { low: 'Basse', normal: 'Normale', high: 'Haute' };

export class OrganisationError extends Error {}

const clean = (s, max) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

/** Crée une tâche (libre et datée, ou dans une liste, ou liée à une candidature). @returns {number} id */
export function addTask(db, { title, description = '', dueOn = null, priority = 'normal', applicationId = null, checklistId = null }) {
  const t = clean(title, 200);
  if (!t) throw new OrganisationError('Donnez un titre à la tâche.');
  if (dueOn && !DAY.test(dueOn)) throw new OrganisationError('Date invalide (format AAAA-MM-JJ).');
  if (!PRIORITIES[priority]) throw new OrganisationError('Priorité inconnue.');
  if (applicationId && !db.prepare('SELECT 1 FROM applications WHERE id = ?').get(applicationId)) throw new OrganisationError('Candidature introuvable.');
  if (checklistId) {
    const list = db.prepare('SELECT application_id FROM checklists WHERE id = ?').get(checklistId);
    if (!list) throw new OrganisationError('Liste introuvable.');
    applicationId = list.application_id ?? applicationId; // une tâche d'une liste suit la candidature de sa liste
  }
  const position = (db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM tasks WHERE checklist_id IS ?').get(checklistId ?? null)).p;
  return Number(db.prepare('INSERT INTO tasks (checklist_id, application_id, title, description, due_on, priority, position, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(checklistId ?? null, applicationId ?? null, t, clean(description, 2000) || null, dueOn || null, priority, position, stamp()).lastInsertRowid);
}

export const getTask = (db, id) => db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) ?? null;

/** Coche ou décoche une tâche (l'état est conservé en base). */
export function setTaskDone(db, id, done = true) {
  if (!getTask(db, id)) throw new OrganisationError('Tâche introuvable.');
  db.prepare('UPDATE tasks SET done_at = ? WHERE id = ?').run(done ? stamp() : null, id);
}

export function updateTask(db, id, fields) {
  const cur = getTask(db, id);
  if (!cur) throw new OrganisationError('Tâche introuvable.');
  const next = {
    title: fields.title !== undefined ? clean(fields.title, 200) : cur.title,
    description: fields.description !== undefined ? clean(fields.description, 2000) || null : cur.description,
    due_on: fields.dueOn !== undefined ? fields.dueOn || null : cur.due_on,
    priority: fields.priority ?? cur.priority,
  };
  if (!next.title) throw new OrganisationError('Donnez un titre à la tâche.');
  if (next.due_on && !DAY.test(next.due_on)) throw new OrganisationError('Date invalide (format AAAA-MM-JJ).');
  if (!PRIORITIES[next.priority]) throw new OrganisationError('Priorité inconnue.');
  db.prepare('UPDATE tasks SET title = ?, description = ?, due_on = ?, priority = ? WHERE id = ?').run(next.title, next.description, next.due_on, next.priority, id);
}

/** Mémoire des tâches automatiques : une fois créée (ou supprimée), elle n'est plus jamais recréée. */
export function rememberAutoTask(db, task) {
  const kind = /^auto:(relance|entretien)/.exec(task.description ?? '')?.[1];
  if (!kind || !task.application_id) return;
  if (!db.prepare("SELECT 1 FROM app_events WHERE application_id = ? AND kind = 'tache_auto' AND detail = ?").get(task.application_id, kind)) logEvent(db, task.application_id, 'tache_auto', { detail: kind });
}

export function deleteTask(db, id) {
  const task = getTask(db, id);
  if (!task) throw new OrganisationError('Tâche introuvable.');
  rememberAutoTask(db, task);
  db.prepare('DELETE FROM tasks WHERE id = ?').run(id);
}

// ─────────────────────────── listes de tâches ───────────────────────────

const slug = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const addDays = (ymd, n) => new Date(new Date(`${ymd}T00:00:00Z`).getTime() + n * 86400_000).toISOString().slice(0, 10);

/** Les modèles du carnet de recherche d'emploi (modifiables ensuite). `offsetDays` : échéance relative à la date de référence. */
export const BUILTIN_TEMPLATES = [
  { name: 'Nouvelle candidature', items: [
    { title: 'Lire l’annonce intégralement' }, { title: 'Vérifier la cohérence avec mon profil' }, { title: 'Faire des recherches sur l’entreprise' },
    { title: 'Identifier les interlocuteurs' }, { title: 'Adapter le CV' }, { title: 'Personnaliser la lettre de motivation' },
    { title: 'Vérifier les coordonnées de candidature' }, { title: 'Envoyer la candidature', priority: 'high' }, { title: 'Enregistrer la date d’envoi' },
    { title: 'Programmer une relance à J+7', offsetDays: 7 },
  ] },
  { name: 'Préparation d’entretien', items: [
    { title: 'Consulter le site de l’entreprise' }, { title: 'Consulter les actualités récentes' }, { title: 'Identifier les personnes rencontrées' },
    { title: 'Préparer mon pitch de deux minutes' }, { title: 'Identifier mes réalisations chiffrées' }, { title: 'Préparer trois questions' },
    { title: 'Vérifier le lieu ou le lien de visioconférence' }, { title: 'Préparer mon compte rendu' }, { title: 'Envoyer un mail de remerciement sous 24 heures', offsetDays: 1, priority: 'high' },
  ] },
  { name: 'Relance', items: [
    { title: 'Vérifier la date de candidature' }, { title: 'Identifier le contact' }, { title: 'Préparer le message' }, { title: 'Envoyer la relance', priority: 'high' },
    { title: 'Enregistrer la date et le résultat' }, { title: 'Programmer un nouveau rappel si nécessaire', offsetDays: 7 },
  ] },
];

/** Les listes générales du carnet (CV et profil, LinkedIn et réseau…), semées une seule fois à la première ouverture. */
/** Listes générales proposées au départ : vides, l'utilisateur ajoute ce qu'il veut. */
export const GENERAL_CATEGORIES = [
  { category: 'cv', title: 'CV et profil' },
  { category: 'reseau', title: 'Réseautage' },
  { category: 'candidatures', title: 'Candidatures' },
  { category: 'relances', title: 'Relances et suivi' },
  { category: 'entretiens', title: 'Préparation aux entretiens' },
];

/** Tâches pré-remplies de la version précédente : retirées une seule fois (les tâches ajoutées par l'utilisateur restent). */
export const LEGACY_SEED_TASKS = [
  'Mettre à jour le CV (expériences, compétences, mots-clés)', 'Optimiser le CV pour les ATS (format, mots-clés sectoriels)', 'Préparer une version ATS (une colonne)', 'Mettre à jour la photo professionnelle', 'Relire et corriger les fautes d’orthographe',
  'Optimiser mon profil LinkedIn (titre, résumé, expériences)', 'Ajouter des mots-clés stratégiques au profil', 'Identifier des professionnels à contacter', 'Envoyer des messages de prise de contact', 'Publier ou partager du contenu pertinent', 'Rejoindre des groupes sectoriels',
  'Préparer un modèle de lettre de motivation', 'Personnaliser les lettres de motivation', 'Préparer les candidatures ciblées', 'Préparer un mail d’accompagnement concis', 'Sauvegarder les annonces',
  'Relancer les candidatures sans réponse (J+7 à J+10)', 'Mettre à jour le tableau de suivi', 'Archiver les refus et noter les retours',
  'Préparer mon pitch de présentation (2 minutes)', 'Identifier mes réalisations clés avec des chiffres', 'Préparer les réponses aux questions fréquentes', 'Me renseigner sur l’entreprise avant chaque entretien', 'Préparer les questions à poser au recruteur',
];

/** Migration unique (version 0.17.1) : tâches pré-remplies retirées, « LinkedIn et réseau » devient « Réseautage », liste « Tâches personnalisées » vide retirée. */
export function migrateOrganisationV2(db) {
  if (db.prepare("SELECT 1 FROM state WHERE key = 'organisation_seed_v2'").get()) return false;
  db.transaction(() => {
    const marks = LEGACY_SEED_TASKS.map(() => '?').join(',');
    db.prepare(`DELETE FROM tasks WHERE checklist_id IN (SELECT id FROM checklists WHERE application_id IS NULL) AND title IN (${marks})`).run(...LEGACY_SEED_TASKS);
    db.prepare("UPDATE checklists SET title = 'Réseautage', category = 'reseau' WHERE application_id IS NULL AND category = 'linkedin'").run();
    db.prepare("DELETE FROM checklists WHERE application_id IS NULL AND category = 'perso' AND id NOT IN (SELECT checklist_id FROM tasks WHERE checklist_id IS NOT NULL)").run();
    db.prepare("INSERT INTO state (key, value) VALUES ('organisation_seed_v2', ?)").run(stamp());
  })();
  return true;
}

const parseItems = (json) => { try { return JSON.parse(json); } catch { return []; } };
const cleanItems = (items) => (Array.isArray(items) ? items : []).map((i) => ({
  title: clean(i?.title, 200),
  ...(Number.isInteger(i?.offsetDays) && i.offsetDays >= 0 && i.offsetDays <= 365 ? { offsetDays: i.offsetDays } : {}),
  ...(PRIORITIES[i?.priority] && i.priority !== 'normal' ? { priority: i.priority } : {}),
})).filter((i) => i.title).slice(0, 60);

/** Modèles intégrés et listes générales de départ (une seule fois : une suppression est définitive), puis migrations uniques. Sans risque, répété. */
export function ensureOrganisationSeed(db) {
  if (db.prepare("SELECT 1 FROM state WHERE key = 'organisation_seeded'").get()) return migrateOrganisationV2(db);
  db.transaction(() => {
    BUILTIN_TEMPLATES.forEach((t, i) => db.prepare('INSERT INTO checklist_templates (name, items, builtin, position) VALUES (?,?,1,?)').run(t.name, JSON.stringify(cleanItems(t.items)), i));
    GENERAL_CATEGORIES.forEach((c, i) => db.prepare('INSERT INTO checklists (application_id, title, category, position, created_at) VALUES (NULL,?,?,?,?)').run(c.title, c.category, i, stamp()));
    db.prepare("INSERT INTO state (key, value) VALUES ('organisation_seeded', ?)").run(stamp());
    db.prepare("INSERT INTO state (key, value) VALUES ('organisation_seed_v2', ?)").run(stamp());
  })();
  return true;
}

export const checklistProgress = (tasks) => { const total = tasks.length; const done = tasks.filter((t) => t.done_at).length; return { total, done, pct: total ? Math.round((done / total) * 100) : 0 }; };

/** Listes avec leurs tâches et leur avancement : d'une candidature (applicationId) ou générales (applicationId: null). */
export function listChecklists(db, { applicationId = null } = {}) {
  const lists = applicationId === null
    ? db.prepare('SELECT * FROM checklists WHERE application_id IS NULL ORDER BY position, id').all()
    : db.prepare('SELECT * FROM checklists WHERE application_id = ? ORDER BY position, id').all(applicationId);
  return lists.map((l) => {
    const tasks = db.prepare('SELECT * FROM tasks WHERE checklist_id = ? ORDER BY position, id').all(l.id);
    return { ...l, tasks, progress: checklistProgress(tasks) };
  });
}

export const getChecklist = (db, id) => db.prepare('SELECT * FROM checklists WHERE id = ?').get(id) ?? null;

export function createChecklist(db, { applicationId = null, title, category = null }) {
  const t = clean(title, 120);
  if (!t) throw new OrganisationError('Donnez un nom à la liste.');
  if (applicationId && !db.prepare('SELECT 1 FROM applications WHERE id = ?').get(applicationId)) throw new OrganisationError('Candidature introuvable.');
  const position = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM checklists WHERE application_id IS ?').get(applicationId ?? null).p;
  return Number(db.prepare('INSERT INTO checklists (application_id, title, category, position, created_at) VALUES (?,?,?,?,?)').run(applicationId ?? null, t, category, position, stamp()).lastInsertRowid);
}

/** Monte (up) ou descend (down) une liste dans sa catégorie : échange de position avec sa voisine. */
export function moveChecklist(db, id, dir) {
  const cur = getChecklist(db, id);
  if (!cur) throw new OrganisationError('Liste introuvable.');
  const up = dir === 'up';
  const other = db.prepare(`SELECT id, position FROM checklists WHERE application_id IS ? AND position ${up ? '<' : '>'} ? ORDER BY position ${up ? 'DESC' : 'ASC'}, id ${up ? 'DESC' : 'ASC'} LIMIT 1`).get(cur.application_id ?? null, cur.position);
  if (!other) return;
  db.transaction(() => {
    db.prepare('UPDATE checklists SET position = ? WHERE id = ?').run(other.position, id);
    db.prepare('UPDATE checklists SET position = ? WHERE id = ?').run(cur.position, other.id);
  })();
}

export function renameChecklist(db, id, title) {
  const t = clean(title, 120);
  if (!t) throw new OrganisationError('Donnez un nom à la liste.');
  if (!getChecklist(db, id)) throw new OrganisationError('Liste introuvable.');
  db.prepare('UPDATE checklists SET title = ? WHERE id = ?').run(t, id);
}

export function deleteChecklist(db, id) {
  if (!getChecklist(db, id)) throw new OrganisationError('Liste introuvable.');
  db.transaction(() => { db.prepare('DELETE FROM tasks WHERE checklist_id = ?').run(id); db.prepare('DELETE FROM checklists WHERE id = ?').run(id); })();
}

/** Copie une liste (tâches décochées) ; `applicationId` : la copie peut être attachée à une autre candidature. */
export function duplicateChecklist(db, id, { applicationId } = {}) {
  const src = getChecklist(db, id);
  if (!src) throw new OrganisationError('Liste introuvable.');
  const target = applicationId === undefined ? src.application_id : applicationId;
  return db.transaction(() => {
    const copy = createChecklist(db, { applicationId: target, title: `${src.title} (copie)`, category: src.category });
    for (const t of db.prepare('SELECT * FROM tasks WHERE checklist_id = ? ORDER BY position, id').all(id)) {
      addTask(db, { title: t.title, description: t.description ?? '', dueOn: t.due_on, priority: t.priority, checklistId: copy });
    }
    return copy;
  })();
}

// ─────────────────────────── modèles de listes ───────────────────────────

export function listTemplates(db) {
  ensureOrganisationSeed(db);
  return db.prepare('SELECT * FROM checklist_templates ORDER BY position, id').all().map((t) => ({ ...t, items: parseItems(t.items) }));
}
export const getTemplate = (db, id) => { const t = db.prepare('SELECT * FROM checklist_templates WHERE id = ?').get(id); return t ? { ...t, items: parseItems(t.items) } : null; };

/** Crée ou modifie un modèle. `items` : [{ title, offsetDays?, priority? }]. */
export function saveTemplate(db, { id = null, name, items }) {
  const n = clean(name, 80);
  const list = cleanItems(items);
  if (!n) throw new OrganisationError('Donnez un nom au modèle.');
  if (!list.length) throw new OrganisationError('Un modèle contient au moins une tâche.');
  if (id) {
    if (!getTemplate(db, id)) throw new OrganisationError('Modèle introuvable.');
    db.prepare('UPDATE checklist_templates SET name = ?, items = ? WHERE id = ?').run(n, JSON.stringify(list), id);
    return id;
  }
  const position = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM checklist_templates').get().p;
  return Number(db.prepare('INSERT INTO checklist_templates (name, items, builtin, position) VALUES (?,?,0,?)').run(n, JSON.stringify(list), position).lastInsertRowid);
}
export const duplicateTemplate = (db, id) => { const t = getTemplate(db, id); if (!t) throw new OrganisationError('Modèle introuvable.'); return saveTemplate(db, { name: `${t.name} (copie)`, items: t.items }); };
export function deleteTemplate(db, id) { if (!getTemplate(db, id)) throw new OrganisationError('Modèle introuvable.'); db.prepare('DELETE FROM checklist_templates WHERE id = ?').run(id); }

/** Modèle ← texte : une tâche par ligne, « | J+7 » pour une échéance relative, « ! » en tête pour une priorité haute. */
export function parseTemplateText(text) {
  return String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((line) => {
    const m = /^(!)?\s*(.*?)\s*(?:\|\s*J\+(\d{1,3}))?$/.exec(line);
    return { title: m[2], ...(m[3] !== undefined ? { offsetDays: Number(m[3]) } : {}), ...(m[1] ? { priority: 'high' } : {}) };
  });
}
/** Modèle ← formulaire : une ligne par tâche (t_0 : nom, i_0 : importante, j_0 : jours après). Une ligne au nom vide est ignorée. */
export function templateFromForm(body = {}) {
  const items = [];
  for (let n = 0; body[`t_${n}`] !== undefined && n < 100; n++) {
    const title = String(body[`t_${n}`]).trim();
    const days = String(body[`j_${n}`] ?? '').trim();
    if (title) items.push({ title, ...(/^\d{1,3}$/.test(days) ? { offsetDays: Number(days) } : {}), ...(body[`i_${n}`] ? { priority: 'high' } : {}) });
  }
  return items;
}
export const templateText = (items) => items.map((i) => `${i.priority === 'high' ? '! ' : ''}${i.title}${i.offsetDays !== undefined ? ` | J+${i.offsetDays}` : ''}`).join('\n');

/** Applique un modèle : crée une liste et ses tâches ; les échéances relatives partent de `baseDate` (aujourd'hui par défaut). */
export function applyTemplate(db, templateId, { applicationId = null, baseDate = stamp().slice(0, 10) } = {}) {
  const tpl = getTemplate(db, templateId);
  if (!tpl) throw new OrganisationError('Modèle introuvable.');
  if (!DAY.test(baseDate)) throw new OrganisationError('Date de référence invalide.');
  return db.transaction(() => {
    const listId = createChecklist(db, { applicationId, title: tpl.name });
    db.prepare('UPDATE checklists SET template_id = ? WHERE id = ?').run(templateId, listId);
    for (const it of tpl.items) addTask(db, { title: it.title, priority: it.priority ?? 'normal', dueOn: it.offsetDays !== undefined ? addDays(baseDate, it.offsetDays) : null, checklistId: listId });
    return listId;
  })();
}

/** Enregistre une liste existante comme modèle réutilisable. */
export function checklistToTemplate(db, checklistId, name) {
  const list = getChecklist(db, checklistId);
  if (!list) throw new OrganisationError('Liste introuvable.');
  const items = db.prepare('SELECT title, priority FROM tasks WHERE checklist_id = ? ORDER BY position, id').all(checklistId).map((t) => ({ title: t.title, ...(t.priority !== 'normal' ? { priority: t.priority } : {}) }));
  return saveTemplate(db, { name: name || list.title, items });
}

// ─────────────────────────── contacts, notes, préparation d'entretien, dossier ───────────────────────────

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const listContacts = (db, applicationId) => db.prepare('SELECT * FROM contacts WHERE application_id = ? ORDER BY id').all(applicationId);

export function addContact(db, applicationId, { name = '', role = '', email = '', phone = '' }) {
  const app = db.prepare('SELECT company FROM applications WHERE id = ?').get(applicationId);
  if (!app) throw new OrganisationError('Candidature introuvable.');
  const c = { name: clean(name, 100), role: clean(role, 100), email: clean(email, 200).toLowerCase(), phone: clean(phone, 40) };
  if (!c.name && !c.email && !c.phone) throw new OrganisationError('Indiquez au moins un nom, un e-mail ou un téléphone.');
  if (c.email && !EMAIL.test(c.email)) throw new OrganisationError('Adresse e-mail invalide.');
  return Number(db.prepare('INSERT INTO contacts (application_id, company, name, email, phone, role, source, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(applicationId, app.company, c.name || null, c.email || null, c.phone || null, c.role || null, 'saisi à la main', stamp()).lastInsertRowid);
}
export function deleteContact(db, applicationId, contactId) {
  const r = db.prepare('DELETE FROM contacts WHERE id = ? AND application_id = ?').run(contactId, applicationId);
  if (!r.changes) throw new OrganisationError('Contact introuvable.');
}

export const NOTE_KINDS = { note: 'Note', piste: 'Piste d’entreprise', contact: 'Contact à approcher', idee: 'Idée de candidature spontanée' };
export function addNote(db, { title = '', body = '', kind = 'note', company = '', applicationId = null }) {
  const b = String(body ?? '').trim().slice(0, 20000);
  const t = clean(title, 120);
  if (!b && !t) throw new OrganisationError('Écrivez quelque chose dans la note.');
  if (!NOTE_KINDS[kind]) throw new OrganisationError('Type de note inconnu.');
  if (applicationId && !db.prepare('SELECT 1 FROM applications WHERE id = ?').get(applicationId)) throw new OrganisationError('Candidature introuvable.');
  return Number(db.prepare('INSERT INTO notes (title, body, kind, company, application_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?)').run(t || null, b, kind, clean(company, 120) || null, applicationId ?? null, stamp(), stamp()).lastInsertRowid);
}
export function updateNote(db, id, { title, body, kind, company }) {
  const cur = db.prepare('SELECT * FROM notes WHERE id = ?').get(id);
  if (!cur) throw new OrganisationError('Note introuvable.');
  const next = { title: title !== undefined ? clean(title, 120) || null : cur.title, body: body !== undefined ? String(body).trim().slice(0, 20000) : cur.body, kind: kind ?? cur.kind, company: company !== undefined ? clean(company, 120) || null : cur.company };
  if (!NOTE_KINDS[next.kind]) throw new OrganisationError('Type de note inconnu.');
  db.prepare('UPDATE notes SET title = ?, body = ?, kind = ?, company = ?, updated_at = ? WHERE id = ?').run(next.title, next.body, next.kind, next.company, stamp(), id);
}
export function deleteNote(db, id) { if (!db.prepare('DELETE FROM notes WHERE id = ?').run(id).changes) throw new OrganisationError('Note introuvable.'); }
export const getNote = (db, id) => db.prepare('SELECT * FROM notes WHERE id = ?').get(id) ?? null;
export function listNotes(db, { applicationId, kind, q } = {}) {
  const where = []; const args = [];
  if (applicationId !== undefined) { where.push(applicationId === null ? 'application_id IS NULL' : 'application_id = ?'); if (applicationId !== null) args.push(applicationId); }
  if (kind) { where.push('kind = ?'); args.push(kind); }
  if (q) { where.push("(LOWER(COALESCE(title,'') || ' ' || body || ' ' || COALESCE(company,'')) LIKE ?)"); args.push(`%${String(q).toLowerCase()}%`); }
  return db.prepare(`SELECT * FROM notes ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY updated_at DESC, id DESC`).all(...args);
}

export const INTERVIEW_FIELDS = { company_knowledge: 'Ce que je sais de l’entreprise', pitch: 'Mon pitch de présentation (2 minutes)', achievements: 'Mes réalisations clés', questions: 'Les questions à poser', interviewers: 'Les interlocuteurs', format: 'Lieu, visioconférence', debrief: 'Retour et impressions après l’entretien' };
export const getInterviewNotes = (db, applicationId) => db.prepare('SELECT * FROM interview_notes WHERE application_id = ?').get(applicationId) ?? { application_id: applicationId, ...Object.fromEntries(Object.keys(INTERVIEW_FIELDS).map((k) => [k, ''])) };
/** Enregistre (ou complète) la préparation d'entretien. `onlyEmpty` : ne remplit que les champs encore vides (préremplissage). */
export function saveInterviewNotes(db, applicationId, fields, { onlyEmpty = false } = {}) {
  if (!db.prepare('SELECT 1 FROM applications WHERE id = ?').get(applicationId)) throw new OrganisationError('Candidature introuvable.');
  const cur = getInterviewNotes(db, applicationId);
  const next = {};
  for (const k of Object.keys(INTERVIEW_FIELDS)) {
    const given = fields[k] === undefined ? undefined : String(fields[k]).slice(0, 8000);
    next[k] = given === undefined ? cur[k] ?? '' : onlyEmpty && String(cur[k] ?? '').trim() ? cur[k] : given;
  }
  db.prepare(`INSERT INTO interview_notes (application_id, ${Object.keys(next).join(', ')}, updated_at) VALUES (?, ${Object.keys(next).map(() => '?').join(', ')}, ?)
    ON CONFLICT(application_id) DO UPDATE SET ${Object.keys(next).map((k) => `${k} = excluded.${k}`).join(', ')}, updated_at = excluded.updated_at`).run(applicationId, ...Object.values(next), stamp());
}

/** Informations du dossier : priorité, site et adresse de l'entreprise. */
export function setApplicationInfo(db, applicationId, { priority, companySite, companyAddress }) {
  const cur = db.prepare('SELECT priority, company_site, company_address FROM applications WHERE id = ?').get(applicationId);
  if (!cur) throw new OrganisationError('Candidature introuvable.');
  const p = priority ?? cur.priority;
  if (!PRIORITIES[p]) throw new OrganisationError('Priorité inconnue.');
  let site = companySite !== undefined ? clean(companySite, 300) : cur.company_site;
  if (site && !/^https?:\/\//i.test(site)) site = `https://${site}`;
  if (site) { try { if (!/^https?:$/.test(new URL(site).protocol)) throw new Error(); } catch { throw new OrganisationError('Adresse du site invalide.'); } }
  db.prepare('UPDATE applications SET priority = ?, company_site = ?, company_address = ?, updated_at = ? WHERE id = ?')
    .run(p, site || null, companyAddress !== undefined ? clean(companyAddress, 300) || null : cur.company_address, stamp(), applicationId);
}
