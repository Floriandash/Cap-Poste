/**
 * DONNÉES DU SUIVI DES CANDIDATURES (lecture seule) : événements du calendrier, liste filtrable, chronologie.
 * Les écrans (calendrier, kanban, tableau, chronologie, fiche) lisent tous ici : une seule source, aucune donnée dupliquée.
 */
import { STATUT_LABELS, statutLabel } from './statuts.js';
import { trackerState, relanceDue, isSilent, prepDay, CONTACT_COLUMNS } from './tracking.js';
import { originOf, originLabel } from './sources/labels.js';
import { safeJson } from './db/jobs.js';
import { momentFr } from './util/date.js';
import { CATEGORIES } from './mail/classify.js';

export const STATUS_LABELS = STATUT_LABELS;
export const EVENT_TYPES = { envoi: 'Envois', reponse: 'Réponses', appel: 'Appels', entretien: 'Entretiens', preparation: 'Préparations', relance: 'Relances faites', conseil: 'Relances à faire', tache: 'Tâches' };
const KIND_ORDER = ['entretien', 'preparation', 'appel', 'tache', 'conseil', 'relance', 'reponse', 'envoi'];

const ymd = (d) => d.toISOString().slice(0, 10);
const todayIso = () => ymd(new Date());

/** Bornes [from, to[ d'une période d'affichage : mois, semaine (lundi) ou jour autour de `date` (AAAA-MM-JJ). */
export function periodRange(mode, date) {
  const base = new Date(`${/^\d{4}-\d{2}-\d{2}$/.test(date ?? '') ? date : todayIso()}T00:00:00Z`);
  if (mode === 'jour') return { from: ymd(base), to: ymd(new Date(base.getTime() + 86400_000)), prev: ymd(new Date(base.getTime() - 86400_000)), next: ymd(new Date(base.getTime() + 86400_000)) };
  if (mode === 'semaine') {
    const monday = new Date(base.getTime() - ((base.getUTCDay() + 6) % 7) * 86400_000);
    return { from: ymd(monday), to: ymd(new Date(monday.getTime() + 7 * 86400_000)), prev: ymd(new Date(monday.getTime() - 7 * 86400_000)), next: ymd(new Date(monday.getTime() + 7 * 86400_000)) };
  }
  const first = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth(), 1));
  const next = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 1));
  return { from: ymd(first), to: ymd(next), prev: ymd(new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - 1, 1))), next: ymd(next) };
}

/** Événements datés entre `from` (inclus) et `to` (exclu), dans l'ordre : candidatures + tâches. */
export function calendarEvents(db, { from, to, types = null, now = new Date() }) {
  const rows = db.prepare(`SELECT a.id AS app_id, a.job_id, a.status, a.applied_at, a.response_at, a.call_at, a.interview_at, a.interview_place, a.relance_at, a.relance_decision, a.notes, j.company, j.title, ${CONTACT_COLUMNS}
    FROM applications a JOIN job_offers j ON j.id = a.job_id
    WHERE a.applied_at IS NOT NULL OR a.interview_at IS NOT NULL OR a.relance_at IS NOT NULL OR a.call_at IS NOT NULL`).all();
  const out = [];
  const inRange = (d) => d && d >= from && d < to;
  const add = (date, kind, r, extra = {}) => {
    if (!date || !inRange(date.slice(0, 10)) || (types && !types.includes(kind))) return;
    out.push({ date: date.slice(0, 10), time: date.length > 10 ? date.slice(11, 16) : null, kind, jobId: r.job_id, appId: r.app_id, company: r.company ?? '?', title: r.title, ...extra });
  };
  for (const r of rows) {
    add(r.applied_at, 'envoi', r);
    add(r.response_at, 'reponse', r);
    add(r.call_at, 'appel', r);
    add(r.interview_at, 'entretien', r, { place: r.interview_place ?? null });
    // rappel de préparation : la veille d'un entretien à venir, tant que la candidature est ouverte
    if (r.interview_at && r.interview_at.slice(0, 10) >= ymd(now) && !['REJECTED', 'CLOSED'].includes(r.status)) add(prepDay(r.interview_at), 'preparation', r);
    add(r.relance_at, 'relance', r);
    const planned = /relance prévue le (\d{4}-\d{2}-\d{2})/.exec(r.notes ?? '')?.[1];
    if (planned) add(planned, 'relance', r, { planned: true });
    add(relanceDue(r, now), 'conseil', r);
  }
  if (!types || types.includes('tache')) {
    const tasks = db.prepare(`SELECT t.id, t.title, t.due_on, t.done_at, t.priority, t.application_id, a.job_id, j.company
      FROM tasks t LEFT JOIN applications a ON a.id = t.application_id LEFT JOIN job_offers j ON j.id = a.job_id WHERE t.due_on >= ? AND t.due_on < ?`).all(from, to);
    for (const t of tasks) out.push({ date: t.due_on, time: null, kind: 'tache', jobId: t.job_id ?? null, appId: t.application_id, company: t.company ?? null, title: t.title, taskId: t.id, done: Boolean(t.done_at), priority: t.priority });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || String(a.time ?? '99').localeCompare(String(b.time ?? '99')) || KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || String(a.company).localeCompare(String(b.company)));
}

export const countByKind = (events) => Object.fromEntries(Object.keys(EVENT_TYPES).map((k) => [k, events.filter((e) => e.kind === k).length]));

/** Ce qui est une candidature, et non une simple offre trouvée (même règle que `columnOf`, en SQL). */
export const ON_BOARD = "((a.status IN ('DISCOVERED','REVIEW') AND (a.kept_at IS NOT NULL OR COALESCE(a.cover_letter, '') <> '')) OR a.status IN ('READY','APPROVED','APPLIED','INTERVIEW','OFFER','REJECTED') OR (a.status = 'CLOSED' AND a.applied_at IS NOT NULL))";

/** Toutes les candidatures (au-delà de l'offre simplement découverte) avec leur état de suivi. */
export function listApplications(db, now = new Date(), { jobId = null, minDiscovered = 0, boardOnly = false } = {}) {
  // `minDiscovered` : score minimal des offres simplement trouvées (Infinity = aucune) ; elles sont des milliers et ne sont pas toujours utiles
  const where = jobId ? 'WHERE a.job_id = ?' : boardOnly ? `WHERE ${ON_BOARD}` : minDiscovered > 0 ? "WHERE (a.status <> 'DISCOVERED' OR COALESCE(a.match_score, 0) >= ?)" : '';
  const args = jobId ? [jobId] : boardOnly ? [] : minDiscovered > 0 ? [Number.isFinite(minDiscovered) ? minDiscovered : 1e9] : [];
  const rows = db.prepare(`SELECT a.id AS app_id, a.job_id, a.status, a.company, a.job_title, a.applied_at, a.response_at, a.call_at, a.interview_at, a.interview_place, a.relance_at,
      a.match_score, a.priority, a.kept_at, a.relance_decision, a.notes, a.cv_used, ${CONTACT_COLUMNS}, a.cover_letter, a.updated_at, a.created_at, j.source, j.url, j.raw, j.location, j.contract_type, j.published_at
    FROM applications a JOIN job_offers j ON j.id = a.job_id ${where} ORDER BY COALESCE(a.applied_at, a.updated_at) DESC`).all(...args);
  return rows.map((r) => {
    const state = trackerState(r, now);
    const raw = safeJson(r.raw, {});
    const origin = originOf(r.source, { via: raw.via });
    return { ...r, raw: undefined, state, origin: originLabel(origin), originKey: origin, due: relanceDue(r, now), silent: isSilent(r, now), score: r.match_score ?? null };
  });
}

/** Jours écoulés depuis une date (entiers). */
export const daysSince = (iso, now = new Date()) => Math.floor((now - new Date(iso)) / 86400_000);

/** Filtres de la vue Liste. Toutes les clés sont facultatives. */
export function filterApplications(rows, f = {}, now = new Date()) {
  const today = ymd(now);
  const q = String(f.q ?? '').trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !`${r.company ?? ''} ${r.job_title ?? ''}`.toLowerCase().includes(q)) return false;
    if (f.entreprise && !String(r.company ?? '').toLowerCase().includes(String(f.entreprise).toLowerCase())) return false;
    if (f.poste && !String(r.job_title ?? '').toLowerCase().includes(String(f.poste).toLowerCase())) return false;
    if (f.statut && r.status !== f.statut) return false;
    if (f.origine && r.originKey !== f.origine) return false;
    if (f.envoiDe && (!r.applied_at || r.applied_at.slice(0, 10) < f.envoiDe)) return false;
    if (f.envoiA && (!r.applied_at || r.applied_at.slice(0, 10) > f.envoiA)) return false;
    if (f.priorite && r.priority !== f.priorite) return false;
    if (f.entretien === 'prevu' && !(r.interview_at && r.interview_at.slice(0, 10) >= today)) return false;
    if (f.sansReponse && !(r.applied_at && !r.response_at && r.status === 'APPLIED')) return false;
    if (Number(f.sansReponse) > 1 && daysSince(r.applied_at, now) < Number(f.sansReponse)) return false; // « 7 », « 14 », « 30 » : au moins ce nombre de jours
    if (f.relance === 'retard' && !(r.due && r.due <= today)) return false;
    if (f.relance === 'avenir' && !(r.due && r.due > today)) return false;
    if (f.relance === 'aucune' && r.due) return false;
    return true;
  });
}

/** Le détail d'une étape garde la date telle qu'enregistrée (« 2026-11-25 14:30 ») : à l'écran, en français. */
export const detailFr = (d) => (d ? String(d).replace(/\b(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?(?::\d{2})?/g, (_, day, h) => momentFr(h ? `${day}T${h}` : day)) : null);

/** Libellé d'une étape du journal (chronologie, accueil). */
export function eventLabel(e) {
  if (e.kind === 'status') return `Statut : ${STATUS_LABELS[e.to_status] ?? e.to_status}`;
  if (e.kind === 'correction') return `Statut corrigé : ${statutLabel(e.from_status)} → ${statutLabel(e.to_status)}`;
  return { brouillon: 'Réponse préparée', appel: 'Appel', entretien: 'Entretien planifié', relance: 'Relance', nouvelles: 'Point sur les nouvelles', contact_lu: 'Contact trouvé', reponse: 'Réponse enregistrée', suggestion: 'Suggestion de statut' }[e.kind] ?? e.kind;
}

/**
 * Chronologie : réutilise les journaux existants (étapes, instantanés approuvés, révisions, messages, versions de lettre), sans doublon.
 * Un instantané « envoyé » coïncide toujours avec l'étape « Envoyée » : il n'est pas répété.
 */
export function timeline(db, { applicationId = null, limit = 300 } = {}) {
  const where = applicationId ? 'WHERE a.id = ?' : '';
  const args = applicationId ? [applicationId] : [];
  const base = `FROM applications a JOIN job_offers j ON j.id = a.job_id`;
  const id = `a.id AS appId, a.job_id AS jobId, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title`;
  const items = [];
  const push = (at, kind, label, detail, r) => at && items.push({ at, kind, label, detail: detailFr(detail), jobId: r.jobId, appId: r.appId, company: r.company, title: r.title });
  for (const e of db.prepare(`SELECT e.at, e.kind, e.from_status, e.to_status, e.detail, ${id} FROM app_events e JOIN applications a ON a.id = e.application_id JOIN job_offers j ON j.id = a.job_id ${where}`).all(...args)) {
    if (e.kind === 'tache_auto') continue; // mémoire interne des tâches créées toutes seules : rien à raconter
    if (e.kind === 'created') push(e.at, 'creation', 'Dossier créé', e.detail ? `Source : ${e.detail}` : null, e);
    else push(e.at, ['status', 'correction'].includes(e.kind) ? 'statut' : e.kind, eventLabel(e), e.detail, e);
  }
  for (const s of db.prepare(`SELECT s.at, s.kind, s.cv_label, ${id} ${base.replace('FROM applications a', 'FROM application_snapshots s JOIN applications a ON a.id = s.application_id')} ${where} ${where ? 'AND' : 'WHERE'} s.kind = 'approved'`).all(...args)) push(s.at, 'preparation', 'Dossier approuvé', s.cv_label ? `CV : ${s.cv_label}` : null, s);
  for (const v of db.prepare(`SELECT v.created_at AS at, v.engine, v.mode, ${id} FROM letter_versions v JOIN applications a ON a.id = v.application_id JOIN job_offers j ON j.id = a.job_id ${where}`).all(...args)) push(v.at, 'preparation', 'Lettre rédigée', `${v.mode === 'short' ? 'Message court' : 'Lettre'}${v.engine ? ` · ${v.engine}` : ''}`, v);
  for (const r of db.prepare(`SELECT r.at, r.field, r.actor, ${id} FROM application_revisions r JOIN applications a ON a.id = r.application_id JOIN job_offers j ON j.id = a.job_id ${where}`).all(...args)) push(r.at, 'modification', `Modification : ${r.field}`, r.actor === 'agent' ? 'par l’assistant' : null, r);
  for (const m of db.prepare(`SELECT COALESCE(m.received_at, m.processed_at) AS at, m.direction, m.category, m.subject, ${id} FROM email_events m JOIN applications a ON a.id = m.application_id JOIN job_offers j ON j.id = a.job_id ${where}`).all(...args)) {
    if (m.direction === 'manual') continue; // déjà journalisé comme « Réponse enregistrée »
    push(m.at, 'message', m.direction === 'out' ? 'E-mail envoyé' : 'E-mail reçu', [CATEGORIES[m.category] ?? (m.category === 'APPLICATION' ? 'Candidature' : m.category), m.subject].filter(Boolean).join(' · '), m);
  }
  return items.sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}
