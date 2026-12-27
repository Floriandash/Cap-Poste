import { inPeriod } from './period.js';
import { hiddenByTargetChoice } from './matching/offer-targets.js';
import { hydrate, safeJson } from './db/jobs.js';
import { computePriority } from './priority.js';
import { headlineStats } from './stats.js';
import { CONTACT_COLUMNS, relanceDue } from './tracking.js';
import { passesLocation } from './util/geo.js';

const ACTIONABLE = ['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'];

/** Charge offre + candidature (une ligne) avec la priorité calculée. */
const LOAD = `SELECT j.*, a.id AS app_id, a.status, a.cv_used, a.cv_reason, a.cv_resume_id, a.cv_variant, a.cover_letter, a.letter_mode, a.applied_at, a.response_at, a.relance_at, a.relance_decision, a.kept_at, a.match_score AS app_match, ${CONTACT_COLUMNS} FROM job_offers j JOIN applications a ON a.job_id = j.id`;
function load(ctx, now, periodHours = null, minScore = 0) {
  // seules les candidatures UTILES au tableau de bord sont chargées et notées : envois approuvés, entretiens, envoyées (relances, attente)
  // et les offres à traiter au-dessus du seuil « à examiner » ; les autres (très nombreuses : offres en dessous du seuil) n'apparaissent
  // dans aucune liste et ne coûtaient que du temps (lecture du JSON, calcul de priorité) à chaque affichage
  const rows = ctx.db.prepare(`${LOAD} WHERE a.status IN ('APPROVED','INTERVIEW','APPLIED') OR (a.status IN ('DISCOVERED','REVIEW','READY') AND COALESCE(a.match_score, 0) >= ?)`).all(minScore);
  // hors zone (départements / distance choisis) : jamais affichée ni recommandée, même si elle a été enregistrée avant le changement de réglage
  return rows.filter((r) => passesLocation({ location: r.location, insee: r.insee, remote: r.remote }, ctx.config.search.location).ok && (!periodHours || inPeriod(r, periodHours, now.getTime())) && !hiddenByTargetChoice(r, r.status, ctx.config.search)).map((r) => {
    const offer = { ...hydrate(r), rawMeta: safeJson(r.raw, {}) };
    const app = { job_id: r.id, status: r.status, match_score: r.app_match, cv_used: r.cv_used, cv_reason: r.cv_reason, cv_resume_id: r.cv_resume_id, cv_variant: r.cv_variant, cover_letter: r.cover_letter, letter_mode: r.letter_mode, applied_at: r.applied_at, response_at: r.response_at, relance_at: r.relance_at, relance_decision: r.relance_decision, kept_at: r.kept_at, has_contact: r.has_contact, news_at: r.news_at };
    return { offer, app, priority: computePriority({ offer, app, config: ctx.config, now }) };
  });
}

const byPriority = (a, b) => b.priority.score - a.priority.score || (b.app.match_score ?? 0) - (a.app.match_score ?? 0) || b.offer.id - a.offer.id;

/**
 * « Quelles candidatures traiter aujourd'hui ? » — au plus `limit` recommandations, triées par PRIORITÉ (pas par match seul),
 * puis les actions en attente (envois approuvés, entretiens à préparer, relances) qui ne doivent jamais se perdre.
 */
export function buildDashboard(ctx, { now = new Date(), limit = 30, nextLimit = 60, periodHours = null, minScore = 0 } = {}) {
  // accueil : toutes les offres de la période au-dessus du seuil choisi (0 = toutes), triées par priorité ; la liste est élargie
  const all = load(ctx, now, periodHours, minScore);
  const minMatch = minScore;
  // offres trouvées sur la période (quel que soit leur statut) : le compteur du haut de l'accueil
  const cutoff = new Date(now.getTime() - (periodHours ?? 24 * 14) * 3600_000).toISOString().slice(0, 10);
  const foundPeriod = ctx.db.prepare('SELECT COUNT(*) c FROM job_offers WHERE COALESCE(published_at, discovered_at) >= ?').get(cutoff).c;
  const actionable = all.filter((x) => ACTIONABLE.includes(x.app.status) && (x.app.match_score ?? 0) >= minMatch).sort(byPriority);
  const today = actionable.slice(0, limit);
  const shown = new Set(today.map((x) => x.offer.id));
  const rest = actionable.filter((x) => !shown.has(x.offer.id));
  const toSend = all.filter((x) => x.app.status === 'APPROVED' && !shown.has(x.offer.id)).sort(byPriority);
  const interviews = all.filter((x) => x.app.status === 'INTERVIEW').sort(byPriority);
  const followUps = all.filter((x) => relanceDue(x.app, now) !== null && relanceDue(x.app, now) <= now.toISOString().slice(0, 10)).sort((a, b) => new Date(a.app.applied_at) - new Date(b.app.applied_at));
  return {
    today,
    pending: { toSend, interviews, followUps },
    next: rest.slice(0, nextLimit),
    moreCount: Math.max(0, rest.length - nextLimit),
    waiting: all.filter((x) => x.app.status === 'APPLIED' && !x.app.response_at).length,
    foundPeriod,
    stats: headlineStats(ctx.db, ctx.config),
  };
}

/**
 * « Résumé du jour » : les chiffres qui disent quoi faire, sans liste. Lit la même vue que le tableau de bord (aucune requête).
 */
export function dailySummary(view) {
  const p = view.pending ?? {};
  return {
    found: view.foundPeriod ?? view.stats?.newToday ?? 0,
    toHandle: view.today?.length ?? 0,
    toSend: p.toSend?.length ?? 0,
    interviews: p.interviews?.length ?? 0,
    followUps: p.followUps?.length ?? 0,
    waiting: view.waiting ?? 0,
  };
}
