/**
 * PLANNING ET BILANS de « Mon organisation » : semaine du lundi au vendredi, déplacement des tâches d'un jour à l'autre,
 * objectifs de la semaine, bilans hebdomadaires et mensuels préremplis depuis le journal. Services purs (aucune vue ici).
 */
import { INTERVIEWS_SQL } from './stats.js';
import { calendarEvents } from './suivi-data.js';
import { dateFr } from './util/date.js';
import { updateTask, getTask, OrganisationError } from './organisation.js';

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const stamp = () => new Date().toISOString();
const iso = (d) => d.toISOString().slice(0, 10);
const add = (date, n) => { const d = new Date(`${date}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return iso(d); };
const WEEKDAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi'];
const clean = (s, max) => String(s ?? '').trim().slice(0, max);

/** Lundi de la semaine qui contient `date` (AAAA-MM-JJ). */
export function mondayOf(date) {
  const d = new Date(`${date}T12:00:00Z`);
  return add(date, -((d.getUTCDay() + 6) % 7));
}

/** Semaine ISO « 2026-W44 » d'une date. */
export function isoWeek(date) {
  const d = new Date(`${mondayOf(date)}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 3); // le jeudi décide de l'année ISO
  const year = d.getUTCFullYear();
  const jan4 = new Date(`${year}-01-04T12:00:00Z`);
  const week = 1 + Math.round((Date.parse(`${mondayOf(iso(d))}T12:00:00Z`) - Date.parse(`${mondayOf(iso(jan4))}T12:00:00Z`)) / (7 * 86400_000));
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** Nom lisible d'une période : « Semaine du 21 décembre », « Décembre 2026 ». */
export function periodFr(kind, period) {
  const { from } = reviewBounds(kind, period);
  if (kind === 'week') return `Semaine du ${dateFr(from)}`;
  const m = new Date(`${from}T12:00:00Z`).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' });
  return m[0].toUpperCase() + m.slice(1);
}

/** Bornes d'une période de bilan : { from (inclus), to (exclu), label, prev, next }. */
export function reviewBounds(kind, period) {
  if (kind === 'month') {
    if (!/^\d{4}-\d{2}$/.test(period)) throw new OrganisationError('Mois invalide.');
    const from = `${period}-01`;
    const to = iso(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)), 1, 12)));
    const prev = iso(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5)) - 2, 1, 12))).slice(0, 7);
    return { from, to, label: period, prev, next: to.slice(0, 7) };
  }
  const m = /^(\d{4})-W(\d{2})$/.exec(period);
  if (!m) throw new OrganisationError('Semaine invalide.');
  const from = add(mondayOf(`${m[1]}-01-04`), (Number(m[2]) - 1) * 7);
  return { from, to: add(from, 7), label: period, prev: isoWeek(add(from, -7)), next: isoWeek(add(from, 7)) };
}

const reviewRow = (db, kind, period) => db.prepare('SELECT * FROM reviews WHERE kind = ? AND period = ?').get(kind, period) ?? null;

function upsertReview(db, kind, period, fields) {
  const cur = reviewRow(db, kind, period);
  if (!cur) db.prepare('INSERT INTO reviews (kind, period, updated_at) VALUES (?,?,?)').run(kind, period, stamp());
  const cols = Object.keys(fields);
  db.prepare(`UPDATE reviews SET ${cols.map((c) => `${c} = ?`).join(', ')}${cols.length ? ', ' : ''}updated_at = ? WHERE kind = ? AND period = ?`).run(...cols.map((c) => fields[c]), stamp(), kind, period);
}

/**
 * Semaine de planning : jours ouvrés avec leurs tâches et les rendez-vous (entretiens, appels, relances) venus des candidatures ;
 * les tâches posées un week-end sont regroupées à part.
 */
export function planningWeek(db, date) {
  if (!DAY.test(date)) throw new OrganisationError('Date invalide.');
  const monday = mondayOf(date);
  const sunday = add(monday, 6);
  const to = add(monday, 7);
  const all = db.prepare(`SELECT t.*, j.company, a.job_id FROM tasks t LEFT JOIN applications a ON a.id = t.application_id LEFT JOIN job_offers j ON j.id = a.job_id
    WHERE t.due_on >= ? AND t.due_on < ? ORDER BY t.done_at IS NOT NULL, t.priority = 'high' DESC, t.position, t.id`).all(monday, to);
  const events = calendarEvents(db, { from: monday, to, types: ['entretien', 'preparation', 'appel', 'relance', 'conseil'] });
  // les relances (tâches créées toutes seules et rappels du calendrier) se comptent par candidature : une seule ligne par jour, jamais une liste
  const autoRelance = (t) => String(t.description ?? '').startsWith('auto:relance');
  const isRelance = (e) => e.kind === 'relance' || e.kind === 'conseil';
  const part = (inside) => {
    const ts = all.filter((t) => inside(t.due_on));
    const es = events.filter((e) => inside(e.date));
    const relances = new Set([...ts.filter((t) => autoRelance(t) && !t.done_at).map((t) => t.job_id), ...es.filter(isRelance).map((e) => e.jobId)]).size;
    return { tasks: ts.filter((t) => !autoRelance(t)), events: es.filter((e) => !isRelance(e)), relances };
  };
  const tasks = all.filter((t) => !autoRelance(t));
  const days = WEEKDAYS.map((label, i) => { const d = add(monday, i); return { date: d, label, ...part((x) => x === d) }; });
  const weekend = part((x) => x > add(monday, 4));
  const week = isoWeek(monday);
  const r = reviewRow(db, 'week', week);
  const done = tasks.filter((t) => t.done_at).length;
  return {
    week, from: monday, to: sunday, prev: add(monday, -7), next: add(monday, 7), days, weekend,
    goals: r?.week_goals ?? '', priorities: r?.week_priorities ?? '',
    progress: { total: tasks.length, done, pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0 },
  };
}

/** Déplace une tâche vers un autre jour (jamais d'autre champ modifié). */
export function moveTask(db, id, dueOn) {
  if (!getTask(db, id)) throw new OrganisationError('Tâche introuvable.');
  if (!DAY.test(String(dueOn ?? ''))) throw new OrganisationError('Date invalide (format AAAA-MM-JJ).');
  updateTask(db, id, { dueOn });
}

/** Enregistre les objectifs et priorités de la semaine (clé : semaine ISO). */
export function saveWeekPlan(db, week, { goals, priorities }) {
  reviewBounds('week', week);
  upsertReview(db, 'week', week, { week_goals: clean(goals, 3000), week_priorities: clean(priorities, 3000) });
}

/** Indicateurs d'une période, calculés depuis le journal : rien à ressaisir. */
export function reviewIndicators(db, kind, period) {
  const { from, to } = reviewBounds(kind, period);
  const n = (sql, ...a) => db.prepare(sql).get(...a).n;
  const range = [`${from}T00:00:00`, `${to}T00:00:00`];
  return {
    sent: n('SELECT COUNT(*) n FROM applications WHERE applied_at >= ? AND applied_at < ?', ...range),
    interviews: n(`SELECT COUNT(*) n FROM (${INTERVIEWS_SQL}) WHERE at >= ? AND at < ?`, ...range),
    relances: n("SELECT COUNT(*) n FROM app_events WHERE kind = 'relance' AND at >= ? AND at < ?", ...range),
    responses: n('SELECT COUNT(*) n FROM applications WHERE response_at >= ? AND response_at < ?', ...range),
    contacts: n('SELECT COUNT(*) n FROM contacts WHERE created_at >= ? AND created_at < ?', ...range),
    tasksDone: n("SELECT COUNT(*) n FROM tasks WHERE done_at >= ? AND done_at < ? AND COALESCE(description, '') NOT LIKE 'auto:%fermée toute seule%'", ...range),
  };
}

/** Bilan : indicateurs calculés + champs libres enregistrés (le nombre de contacts réseau saisi l'emporte sur le calcul). */
export function getReview(db, kind, period) {
  const bounds = reviewBounds(kind, period);
  const saved = reviewRow(db, kind, period);
  const ind = reviewIndicators(db, kind, period);
  return {
    kind, period, ...bounds, indicators: ind, saved: Boolean(saved),
    went_well: saved?.went_well ?? '', to_improve: saved?.to_improve ?? '', goals_next: saved?.goals_next ?? '', notes: saved?.notes ?? '',
    mood: saved?.mood ?? null, network_contacts: saved?.network_contacts ?? ind.contacts, updated_at: saved?.updated_at ?? null,
  };
}

export function saveReview(db, kind, period, f) {
  reviewBounds(kind, period);
  const mood = f.mood === '' || f.mood == null ? null : Number(f.mood);
  if (mood !== null && !(Number.isInteger(mood) && mood >= 1 && mood <= 10)) throw new OrganisationError('Le ressenti est une note de 1 à 10.');
  const net = f.network_contacts === '' || f.network_contacts == null ? null : Number(f.network_contacts);
  if (net !== null && !(Number.isInteger(net) && net >= 0 && net <= 1000)) throw new OrganisationError('Nombre de contacts invalide.');
  upsertReview(db, 'month' === kind ? 'month' : 'week', period, {
    went_well: clean(f.went_well, 4000), to_improve: clean(f.to_improve, 4000), goals_next: clean(f.goals_next, 4000), notes: clean(f.notes, 4000), mood, network_contacts: net,
  });
}

export const recentReviews = (db, kind, limit = 12) => db.prepare('SELECT period, updated_at FROM reviews WHERE kind = ? AND went_well IS NOT NULL ORDER BY period DESC LIMIT ?').all(kind, limit);
