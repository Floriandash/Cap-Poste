/**
 * « Mon organisation » : ajout rapide (comme un événement de calendrier) et suivi automatique.
 * - quickAdd : une phrase suffit (« Relancer Acme vendredi ») ; la date est reconnue dans le texte ; les détails (note, lien, priorité,
 *   candidature) sont facultatifs.
 * - syncAutoTasks : pour chaque candidature envoyée ou suivie (y compris détectée dans vos mails), une tâche utile apparaît toute seule
 *   (relance à J+7, préparation d'entretien) ; elle se coche seule quand la candidature est close. Aucune écriture hors de la base locale.
 */
import { CONTACT_COLUMNS, isSilent, relanceDue, visibleContactSql } from './tracking.js';
import { addTask, getTask, rememberAutoTask, OrganisationError } from './organisation.js';

const DAYS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
const iso = (d) => d.toISOString().slice(0, 10);
const plus = (base, n) => { const d = new Date(`${base}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };

/** Reconnaît une date dans une phrase libre. @returns {{ title: string, dueOn: string|null }} */
export function parseQuick(text, today = iso(new Date())) {
  let title = String(text ?? '').trim().replace(/\s+/g, ' ');
  let dueOn = null;
  const take = (re, fn) => {
    const m = title.match(re);
    if (!m || dueOn) return;
    const d = fn(m);
    if (d) { dueOn = d; title = title.replace(m[0], ' ').replace(/\s+/g, ' ').trim(); }
  };
  take(/\b(\d{4}-\d{2}-\d{2})\b/, (m) => m[1]);
  take(/\bapr[èe]s-demain\b/i, () => plus(today, 2));
  take(/\bdemain\b/i, () => plus(today, 1));
  take(/\baujourd['’]?hui\b/i, () => today);
  take(/\bdans (\d{1,3}) jours?\b/i, (m) => plus(today, Number(m[1])));
  take(/\bdans (\d{1,2}) semaines?\b/i, (m) => plus(today, 7 * Number(m[1])));
  take(/\b(?:(?:ce|à|a) )?(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\b/i, (m) => {
    const target = DAYS.indexOf(m[1].toLowerCase());
    const cur = new Date(`${today}T12:00:00Z`).getUTCDay();
    return plus(today, ((target - cur + 7) % 7) || 7);
  });
  take(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, (m) => {
    const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : today.slice(0, 4);
    let d = `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    if (Number.isNaN(new Date(d).getTime()) || Number(m[2]) > 12 || Number(m[1]) > 31) return null;
    if (!m[3] && d < today) d = `${Number(y) + 1}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    return d;
  });
  return { title: title.replace(/^[,;:\-–\s]+|[,;:\-–\s]+$/g, ''), dueOn };
}

/** Ajoute une tâche à partir d'une phrase ; date explicite (champ) prioritaire sur celle du texte. Détails facultatifs. */
export function quickAdd(db, { text, due = '', note = '', link = '', priority = 'normal', applicationId = null }, today = iso(new Date())) {
  const p = parseQuick(text, today);
  if (!p.title) throw new OrganisationError('Écrivez ce qu’il y a à faire.');
  const url = String(link ?? '').trim();
  if (url && !/^https?:\/\/\S+$/i.test(url)) throw new OrganisationError('Le lien doit commencer par http:// ou https://.');
  const description = [String(note ?? '').trim(), url].filter(Boolean).join('\n');
  const id = addTask(db, { title: p.title, description, dueOn: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : p.dueOn, priority: priority === 'high' ? 'high' : 'normal', applicationId: applicationId ? Number(applicationId) : null });
  return { id, title: p.title, dueOn: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : p.dueOn };
}

/** Tâches automatiques (idempotentes) pour les candidatures suivies. @returns {{ created: number, closed: number }} */
export function syncAutoTasks(db, today = iso(new Date())) {
  let created = 0;
  let closed = 0;
  const existing = db.prepare("SELECT * FROM tasks WHERE application_id = ? AND description LIKE ?");
  const known = db.prepare("SELECT 1 FROM app_events WHERE application_id = ? AND kind = 'tache_auto' AND detail = ?");
  const has = (appId, kind) => {
    const task = existing.get(appId, `auto:${kind}%`);
    if (task) rememberAutoTask(db, task); // tâches créées avant cette mémoire
    return Boolean(task) || Boolean(known.get(appId, kind));
  };
  const rows = db.prepare(`SELECT a.id, a.status, a.company, a.job_title, a.applied_at, a.response_at, a.relance_at, a.relance_decision, ${CONTACT_COLUMNS} FROM applications a WHERE a.status IN ('APPLIED','INTERVIEW')`).all();
  const at = new Date(`${today}T12:00:00Z`);
  const close = db.prepare(`UPDATE tasks SET done_at = ?, description = 'auto:relance (fermée toute seule : sans signe depuis trois semaines)' WHERE done_at IS NULL AND description LIKE 'auto:relance%' AND application_id = ?`);
  for (const a of rows) {
    if (isSilent(a, at)) { closed += close.run(at.toISOString(), a.id).changes; }
    const who = a.company && !/non communiqu/i.test(a.company) ? a.company : a.job_title;
    const due = relanceDue(a, at); // null sans coordonnées visibles : on ne demande pas de relancer quelqu'un qu'on ne peut pas joindre
    if (due && !has(a.id, 'relance')) {
      const id = addTask(db, { title: `Relancer ${who}`, description: 'auto:relance (candidature envoyée sans réponse)', dueOn: due < today ? today : due, applicationId: a.id });
      rememberAutoTask(db, getTask(db, id));
      created++;
    }
    if (a.status === 'INTERVIEW' && !has(a.id, 'entretien')) {
      const id = addTask(db, { title: `Préparer l’entretien ${who}`, description: 'auto:entretien (entretien détecté)', dueOn: today, priority: 'high', applicationId: a.id });
      rememberAutoTask(db, getTask(db, id));
      created++;
    }
  }
  // candidature terminée (refus, clôture, offre…) ou entretien passé : les tâches automatiques ouvertes se ferment
  closed += db.prepare(`UPDATE tasks SET done_at = ? WHERE done_at IS NULL AND description LIKE 'auto:%' AND application_id IN (SELECT id FROM applications WHERE status NOT IN ('APPLIED','INTERVIEW'))`).run(new Date().toISOString()).changes;
  closed += db.prepare(`UPDATE tasks SET done_at = ? WHERE done_at IS NULL AND description LIKE 'auto:relance%' AND application_id IN (SELECT id FROM applications WHERE status = 'INTERVIEW')`).run(new Date().toISOString()).changes;
  // sans coordonnées visibles (ou « ne pas relancer ») : les relances déjà créées ne s'imposent plus
  closed += db.prepare(`UPDATE tasks SET done_at = ? WHERE done_at IS NULL AND description LIKE 'auto:relance%' AND application_id IN (SELECT a.id FROM applications a WHERE a.relance_decision = 'pas_de_relance' OR (a.relance_decision IS NULL AND NOT ${visibleContactSql('a')}))`).run(new Date().toISOString()).changes;
  return { created, closed };
}
