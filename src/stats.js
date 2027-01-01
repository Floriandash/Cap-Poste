/**
 * Compteurs partagés (tableau de bord, résumé e-mail, analytics) : une seule définition de chaque indicateur.
 */
import { relancesUntil } from './tracking.js';
const one = (db, sql, ...p) => db.prepare(sql).get(...p).c;

/** Objectif du jour : seuls les envois réels du jour comptent. */
export const dailyGoal = (db, config) => ({
  appliedToday: one(db, "SELECT COUNT(*) c FROM applications WHERE applied_at IS NOT NULL AND date(applied_at,'localtime') = date('now','localtime')"),
  dailyGoal: config.search?.dailyGoal ?? config.dailyGoal ?? 10, // Réglages (web) d'abord, sinon DAILY_APPLICATION_GOAL
});

export function headlineStats(db, config) {
  return {
    newToday: one(db, "SELECT COUNT(*) c FROM job_offers WHERE date(discovered_at,'localtime') = date('now','localtime')"),
    new24h: one(db, "SELECT COUNT(*) c FROM job_offers WHERE discovered_at >= datetime('now','-1 day')"),
    good: config.scoreGood,
    goodCount: one(db, "SELECT COUNT(*) c FROM applications WHERE match_score >= ? AND status IN ('DISCOVERED','REVIEW','READY','APPROVED')", config.scoreGood),
    reviewCount: one(db, "SELECT COUNT(*) c FROM applications WHERE status = 'REVIEW' AND match_score < ?", config.scoreGood),
    applied: one(db, 'SELECT COUNT(*) c FROM applications WHERE applied_at IS NOT NULL'),
    ...dailyGoal(db, config),
    responses: one(db, 'SELECT COUNT(*) c FROM applications WHERE response_at IS NOT NULL'),
    interviews: one(db, "SELECT COUNT(*) c FROM applications WHERE status = 'INTERVIEW'"),
  };
}

/**
 * ENTRETIENS : une seule définition pour toute l'application (accueil, Analyse, bilans). Une ligne par candidature ayant obtenu un entretien,
 * avec la date à laquelle il a été obtenu (pas la date du rendez-vous). Preuves retenues, la plus ancienne l'emporte :
 *  - une étape « entretien » du journal (date de rendez-vous saisie, ou passage au statut « Entretien ») ;
 *  - un message classé « invitation à entretien » (reçu ou saisi), sauf si vous n'avez pas encore confirmé le statut proposé ;
 *  - à défaut de trace (anciennes candidatures), le statut Entretien / Offre reçue ou une date de rendez-vous enregistrée.
 * Une correction manuelle « Entretien → Envoyée » annule tout ce qui la précède : la candidature ne compte plus.
 */
export const INTERVIEWS_SQL = `WITH fix AS (SELECT application_id, MAX(datetime(at)) AS at FROM app_events WHERE kind = 'correction' AND from_status = 'INTERVIEW' AND to_status = 'APPLIED' GROUP BY application_id),
proof AS (
  SELECT application_id, at, at AS seen FROM app_events WHERE kind = 'entretien' OR to_status = 'INTERVIEW'
  UNION ALL SELECT e.application_id, COALESCE(e.received_at, e.processed_at), e.processed_at FROM email_events e
    WHERE e.category = 'INTERVIEW' AND e.direction IN ('in', 'manual') AND e.application_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM status_suggestions s WHERE s.email_event_id = e.id AND s.state = 'pending')
), kept AS (SELECT p.application_id, MIN(p.at) AS at FROM proof p LEFT JOIN fix f ON f.application_id = p.application_id WHERE f.at IS NULL OR datetime(p.seen) > f.at GROUP BY p.application_id)
SELECT a.id AS application_id, COALESCE(k.at, a.response_at) AS at FROM applications a LEFT JOIN kept k ON k.application_id = a.id LEFT JOIN fix f ON f.application_id = a.id
  WHERE k.application_id IS NOT NULL OR a.status IN ('INTERVIEW', 'OFFER') OR (a.interview_at IS NOT NULL AND f.at IS NULL)`;

/** Candidatures ayant obtenu un entretien : Map(identifiant de candidature → date d'obtention, ou null si inconnue). */
export const interviewDates = (db) => new Map(db.prepare(INTERVIEWS_SQL).all().map((r) => [r.application_id, r.at]));

const ymd = (d) => d.toISOString().slice(0, 10);
const addDay = (s, n) => ymd(new Date(new Date(`${s}T00:00:00Z`).getTime() + n * 86400_000));

/** Bornes [from, to[ (AAAA-MM-JJ) de la période : jour, semaine (depuis lundi) ou mois (depuis le 1er). */
export function statsRange(period, now = new Date()) {
  const today = ymd(now);
  if (period === 'semaine') { const from = addDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7)); return { from, to: addDay(from, 7) }; }
  if (period === 'mois') { const from = `${today.slice(0, 8)}01`; return { from, to: ymd(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)), 1))) }; }
  return { from: today, to: addDay(today, 1) };
}

/** Indicateurs essentiels sur une période (accueil) ; l'historique détaillé reste dans Analyse. Dates locales (jour calendaire). */
export function periodStats(db, config, period = 'jour', now = new Date()) {
  const { from, to } = statsRange(period, now);
  const between = (col) => `date(${col},'localtime') >= '${from}' AND date(${col},'localtime') < '${to}'`;
  return {
    period, from, to,
    found: one(db, `SELECT COUNT(*) c FROM job_offers WHERE ${between('discovered_at')}`),
    good: one(db, `SELECT COUNT(*) c FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE ${between('j.discovered_at')} AND a.match_score >= ?`, config.scoreGood),
    sent: one(db, `SELECT COUNT(*) c FROM applications WHERE applied_at IS NOT NULL AND ${between('applied_at')}`),
    responses: one(db, `SELECT COUNT(*) c FROM applications WHERE response_at IS NOT NULL AND ${between('response_at')}`),
    interviews: one(db, `SELECT COUNT(*) c FROM (${INTERVIEWS_SQL}) WHERE ${between('at')}`),
  };
}

/** Candidatures envoyées sur la semaine (depuis lundi) ou le mois en cours. */
export function sentIn(db, period, now = new Date()) {
  const { from, to } = statsRange(period, now);
  return one(db, "SELECT COUNT(*) c FROM applications WHERE applied_at IS NOT NULL AND date(applied_at,'localtime') >= ? AND date(applied_at,'localtime') < ?", from, to);
}

/**
 * Les six indicateurs « À faire maintenant » de l'accueil. Relances : mêmes règles que le suivi (7 jours après l'envoi ou la dernière relance,
 * sans réponse). « À venir » = dans les 7 prochains jours.
 */
export function homeCounters(db, config, now = new Date()) {
  const today = ymd(now);
  const relances = relancesUntil(db, addDay(today, 7), now);
  return {
    examiner: one(db, "SELECT COUNT(*) c FROM applications WHERE status = 'DISCOVERED' AND COALESCE(match_score, 0) >= ?", config.scoreReview),
    preparer: one(db, "SELECT COUNT(*) c FROM applications WHERE status = 'REVIEW'"),
    pretes: one(db, "SELECT COUNT(*) c FROM applications WHERE status IN ('READY', 'APPROVED')"),
    relancesRetard: relances.filter((r) => r.due <= today).length,
    relancesAvenir: relances.filter((r) => r.due > today).length,
    entretiens: one(db, "SELECT COUNT(*) c FROM applications WHERE status = 'INTERVIEW' AND (interview_at IS NULL OR substr(interview_at, 1, 10) >= ?)", today),
  };
}
