import { ACTIVE_RESUME_SQL } from './db/jobs.js';
import { safeJson } from './db/jobs.js';
import { cleanTitle, cityKey } from './matching/dedupe.js';
import { findCommune } from './util/geo.js';
import { sectorOf } from './util/sector.js';
import { roleOf } from './documents/letter.js';
import { interviewDates, sentIn } from './stats.js';
import { originOf, originLabel, alertSiteOf } from './sources/labels.js';

const DAY = 86400_000;
const pct = (num, den) => (den ? Math.round((1000 * num) / den) / 10 : null);
const weekStart = (d) => {
  const x = new Date(d);
  const day = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - day);
  return x.toISOString().slice(0, 10);
};

function group(rows, keyFn, minSample, labelFn = null) {
  const m = new Map();
  for (const r of rows) {
    const k = keyFn(r) || 'Non renseigné';
    const g = m.get(k) ?? { key: k, label: (labelFn && labelFn(r)) || k, applications: 0, responses: 0, interviews: 0, rejections: 0 };
    g.applications++;
    if (r.responded) g.responses++;
    if (r.interviewed) g.interviews++;
    if (r.rejected) g.rejections++;
    m.set(k, g);
  }
  return [...m.values()]
    .map((g) => ({ ...g, responseRate: pct(g.responses, g.applications), interviewRate: pct(g.interviews, g.applications), lowSample: g.applications < minSample }))
    .sort((a, b) => b.applications - a.applications || a.key.localeCompare(b.key));
}

/** Source d'une candidature, au niveau utile pour comparer : le site réel d'une alerte ou d'une recherche groupée, sinon la source. */
function sourceName(source, raw) {
  const site = alertSiteOf(source);
  if (site) return site; // ancienne alerte : le site d'origine
  const key = originOf(source, raw);
  if (key === 'jobspy' && raw?.via) return `${String(raw.via).replace(/^./, (c) => c.toUpperCase())} (recherche groupée)`;
  return key === 'other' ? 'Saisie manuelle ou autre' : originLabel(key);
}

const monthOf = (d) => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}`; };
/** Évolution mensuelle : du premier mois d'envoi (12 mois au plus) au mois en cours, mois vides compris. Mois calendaires locaux. */
function monthly(rows, now) {
  const last = new Date(now);
  const first = rows.map((r) => r.applied_at).sort()[0];
  const out = [];
  for (let i = 11; i >= 0; i--) out.push({ month: monthOf(new Date(last.getFullYear(), last.getMonth() - i, 1)), applied: 0, responses: 0, interviews: 0 });
  const by = new Map(out.map((m) => [m.month, m]));
  const bump = (d, f) => { const m = d && by.get(monthOf(d)); if (m) m[f]++; };
  for (const r of rows) { bump(r.applied_at, 'applied'); bump(r.response_at, 'responses'); bump(r.interviewAt, 'interviews'); }
  const from = first ? monthOf(first) : monthOf(last);
  return out.filter((m, i) => m.month >= from || i >= 9); // au moins trois mois affichés
}

/** Avertissements de lecture : volumes trop faibles, envois trop récents. */
function cautions({ n, responses, recent }) {
  const out = [];
  if (n && n < 10) out.push(`Seulement ${n} candidature${n > 1 ? 's' : ''} envoyée${n > 1 ? 's' : ''} : les pourcentages varient fortement à chaque nouvelle réponse. Ils deviennent parlants à partir d’une dizaine d’envois.`);
  if (n && recent.count && recent.count / n >= 0.3) out.push(`${recent.count} candidature${recent.count > 1 ? 's ont' : ' a'} moins de 14 jours : la réponse peut encore arriver, le taux actuel est provisoire.`);
  if (responses && responses < 5) out.push(`Le délai moyen repose sur ${responses} réponse${responses > 1 ? 's' : ''} seulement.`);
  return out;
}

/** Candidatures dont un message de refus a été confirmé (ou saisi), sans correction depuis. */
const refusedIds = (db) => new Set(db.prepare("SELECT application_id FROM email_events e WHERE category = 'REFUSAL' AND direction IN ('in','manual') AND application_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM status_suggestions s WHERE s.email_event_id = e.id AND s.state = 'pending') AND NOT EXISTS (SELECT 1 FROM app_events c WHERE c.application_id = e.application_id AND c.kind = 'correction' AND c.from_status = 'REJECTED' AND datetime(c.at) >= datetime(e.processed_at))").all().map((e) => e.application_id));

/** Nombre de refus : la même définition dans les chiffres et dans « Compétences demandées ». */
export function refusalCount(db) {
  const refused = refusedIds(db);
  return db.prepare('SELECT id, status FROM applications WHERE applied_at IS NOT NULL').all().filter((a) => a.status === 'REJECTED' || refused.has(a.id)).length;
}

/**
 * Statistiques calculées UNIQUEMENT à partir de la base. Définitions :
 *  - candidature = applied_at renseigné ; réponse = response_at renseigné (les réponses automatiques n'en sont pas) ;
 *  - entretien = définition unique de stats.js (étape du journal, invitation confirmée, statut) ;
 *  - refus = statut REJECTED, ou réponse « refus » sauf suggestion encore à confirmer ou statut corrigé depuis ;
 *  - en attente = statut Envoyée, sans aucune réponse.
 * `lowSample` signale les groupes de moins de `minSample` candidatures : à lire avec prudence.
 */
export function computeAnalytics(db, { now = new Date(), minSample = 5, weeks = 12 } = {}) {
  const apps = db.prepare("SELECT a.id, a.status, a.applied_at, a.response_at, a.cv_used, a.cv_resume_id, a.cv_variant, a.job_title, j.company, j.location, j.title, j.description, j.raw, j.source FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.applied_at IS NOT NULL").all();
  // CV encore présents : un CV supprimé (archivé, ou absent) ne doit apparaître ni dans « Par CV » ni dans la recommandation du meilleur CV.
  // Ses candidatures envoyées restent comptées dans les totaux (elles ont eu lieu) mais pas rattachées à un CV qui n'existe plus.
  const activeIds = new Set(db.prepare(`SELECT id FROM resumes WHERE ${ACTIVE_RESUME_SQL}`).all().map((r) => r.id));
  const removedLabels = new Set(db.prepare(`SELECT label FROM resumes WHERE NOT (${ACTIVE_RESUME_SQL})`).all().map((r) => r.label));
  // exclus seulement ce qu'on SAIT supprimé : identifiant absent des CV actifs, ou (ancien enregistrement sans identifiant) libellé d'un CV archivé
  const cvStillExists = (a) => (a.cv_resume_id != null ? activeIds.has(a.cv_resume_id) : !removedLabels.has(a.cv_used));
  const refused = refusedIds(db);
  const interviewOf = interviewDates(db);
  const rows = apps.map(({ raw, description, ...a }) => {
    const meta = safeJson(raw, {});
    return {
      ...a,
      responded: Boolean(a.response_at),
      interviewed: interviewOf.has(a.id),
      rejected: a.status === 'REJECTED' || refused.has(a.id),
      interviewAt: interviewOf.get(a.id) ?? null,
      sourceName: sourceName(a.source, meta),
      sector: sectorOf({ company: a.company, title: a.title, description, rawMeta: meta }),
    };
  });
  const n = rows.length;
  const responses = rows.filter((r) => r.responded).length;
  const interviews = rows.filter((r) => r.interviewed).length;
  const delays = rows.filter((r) => r.responded && r.applied_at).map((r) => (new Date(r.response_at) - new Date(r.applied_at)) / DAY).filter((d) => d >= 0);

  const start = new Date(now);
  start.setUTCDate(start.getUTCDate() - 7 * (weeks - 1));
  const first = weekStart(start);
  const buckets = new Map();
  for (let i = 0; i < weeks; i++) {
    const d = new Date(first + 'T00:00:00Z');
    d.setUTCDate(d.getUTCDate() + 7 * i);
    buckets.set(d.toISOString().slice(0, 10), { week: d.toISOString().slice(0, 10), applied: 0, responses: 0, interviews: 0 });
  }
  const bump = (date, field) => {
    if (!date) return;
    const b = buckets.get(weekStart(date));
    if (b) b[field]++;
  };
  for (const r of rows) {
    bump(r.applied_at, 'applied');
    bump(r.response_at, 'responses');
    bump(r.interviewAt, 'interviews');
  }

  const dims = {
    byCv: group(rows, (r) => (r.cv_used && cvStillExists(r) ? `${r.cv_used}${r.cv_variant === 'adapted' ? ' (adapté)' : ''}` : null), minSample),
    byRole: group(rows, (r) => cleanTitle(r.job_title ?? r.title), minSample, (r) => roleOf(r.job_title ?? r.title)),
    byLocation: group(rows, (r) => findCommune(r.location)?.name ?? cityKey(r.location), minSample),
    bySector: group(rows, (r) => r.sector, minSample),
    bySource: group(rows, (r) => r.sourceName, minSample),
  };
  const age = (r) => (new Date(now) - new Date(r.applied_at)) / DAY;
  const silent = rows.filter((r) => r.status === 'APPLIED' && !r.responded);
  const mature = rows.filter((r) => age(r) >= 14);
  const recent = { days: 14, count: n - mature.length };
  const leader = (list) => {
    const ok = list.filter((g) => g.applications >= 3 && g.interviewRate != null);
    if (!ok.length) return null;
    return [...ok].sort((a, b) => b.interviewRate - a.interviewRate || b.applications - a.applications)[0];
  };
  return {
    totals: { applications: n, interviews, rejections: rows.filter((r) => r.rejected).length, waiting: rows.filter((r) => !r.responded && r.status === 'APPLIED').length, responses, offers: rows.filter((r) => r.status === 'OFFER').length },
    rates: { response: pct(responses, n), interview: pct(interviews, n) },
    delay: { avgDays: delays.length ? Math.round((10 * delays.reduce((a, b) => a + b, 0)) / delays.length) / 10 : null, n: delays.length },
    sent: { week: sentIn(db, 'semaine', new Date(now)), month: sentIn(db, 'mois', new Date(now)) },
    quiet: rows.filter((r) => r.status === 'CLOSED' && !r.responded).length, // sorties du suivi sans réponse
    noResponse: Object.fromEntries([7, 14, 30].map((d) => [d, silent.filter((r) => age(r) >= d).length])), // cumulatif : « depuis au moins »
    mature: { days: 14, applications: mature.length, responseRate: pct(mature.filter((r) => r.responded).length, mature.length) },
    monthly: monthly(rows, now),
    cautions: cautions({ n, responses, recent }),
    timeline: [...buckets.values()],
    ...dims,
    best: { cv: leader(dims.byCv), role: leader(dims.byRole), location: leader(dims.byLocation), sector: leader(dims.bySector), source: leader(dims.bySource) },
    minSample,
  };
}
