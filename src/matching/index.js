import { SPONTANEOUS } from '../sources/labels.js';
import { heuristicParts, combine, WEIGHTS, LABELS, scoreMetier } from './heuristics.js';
import { targetProfilesOf } from './target-profile.js';
import { explain } from './explain.js';
import { aiScore, aiScoreBatch } from './ai.js';
import { cachedAnalysis } from '../analysis/offer-analysis.js';

const safeAnalysis = (db, id) => { try { return cachedAnalysis(db, id); } catch { return null; } };
import { selectResume } from '../documents/cv-select.js';
import { loadProfile } from '../profile/build.js';
import { hydrate, safeJson, ACTIVE_RESUME_SQL } from '../db/jobs.js';
import { now } from '../db/index.js';
import { canUse } from '../llm/util.js';

export const AI_MIN_HEURISTIC = 40;
// version de la méthode de notation : à chaque changement, les offres déjà notées sont notées à nouveau (une seule fois)
export const SCORING_METHOD = 'metier-1';

/** Profil à utiliser pour une offre : celui de son métier quand un CV lui est associé, sinon le profil global. */
const profileFor = (offer, profile, tps, search) => {
  const target = tps ? scoreMetier(offer, search).target : null;
  return (target && tps[target]) || profile;
};

/** Calcule le score d'une offre (sans toucher à la base). */
/** `ai` : undefined = appel IA individuel si pertinent (historique) ; null = pas d'IA ; objet = avis déjà obtenu (analyse par lots). */
export async function scoreOffer({ offer, profile: globalProfile, llm, config, log, ai: precomputed, targetProfiles = null }) {
  const profile = profileFor(offer, globalProfile, targetProfiles, config?.search ?? null);
  const parts = heuristicParts(offer, profile, config?.search ?? null);
  let { total } = combine(parts);
  let by = 'heuristic';
  let explanation = null;
  // L'IA n'est sollicitée que si l'offre a une chance d'intéresser (économie d'appels)
  const eligible = parts.metier.score >= 30 && total >= AI_MIN_HEURISTIC;
  if (precomputed || (precomputed === undefined && canUse(llm, 'score') && eligible)) {
    try {
      const ai = precomputed ?? (await aiScore({ llm, offer, profile, config }));
      parts.metier = { score: ai.job_fit, note: 'évalué par l’IA' };
      parts.competences = { ...parts.competences, score: ai.skills_fit, note: `évalué par l’IA · ${parts.competences.note}` };
      parts.experience = { ...parts.experience, score: ai.experience_fit };
      parts.autres = { score: ai.other_fit, note: 'évalué par l’IA' };
      by = 'ai';
      if (ai.why_match.length) explanation = { why: ai.why_match, vigilance: ai.vigilance };
    } catch (e) {
      log?.({ source: offer.source, offer: offer.title, action: 'score.ai', result: 'repli sur les heuristiques', error: e });
    }
  }
  const c = combine(parts);
  parts.capped = c.capped;
  const base = explain({ offer, profile, parts });
  const ex = explanation ?? base;
  if (explanation && base.vigilance.length) {
    // complète l'avis IA par les écarts objectifs que seul le code sait vérifier (compétences non confirmées, salaire…)
    const have = new Set(ex.vigilance.map((v) => v.slice(0, 30)));
    for (const v of base.vigilance) if (!have.has(v.slice(0, 30))) ex.vigilance.push(v);
  }
  return { total: c.total, parts, why: ex.why, vigilance: ex.vigilance, by, capped: c.capped };
}

export function breakdownOf(parts) {
  return Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, { label: LABELS[k], weight: WEIGHTS[k], score: parts[k].score, note: parts[k].note ?? '' }]));
}

/** Score et enregistre toutes les offres pas encore évaluées. */
export async function scorePending({ db, config, llm, logger }, { limit = 500, only = null, onProgress = () => {}, useAi = false, force = false } = {}) {
  const log = logger?.log ?? (() => {});
  const profile = loadProfile(db);
  if (!profile) throw new Error("Aucun profil candidat : ajoutez d'abord un CV (page Mes CV)");
  const resumes = db.prepare(`SELECT * FROM resumes WHERE ${ACTIVE_RESUME_SQL} ORDER BY id`).all();
  // nouvelle méthode (un profil par métier) : une seule fois, toutes les offres sont notées à nouveau
  if (!only && db.prepare("SELECT value FROM state WHERE key = 'scoring_method'").get()?.value !== SCORING_METHOD) {
    db.prepare('UPDATE job_offers SET match_score = NULL').run();
    db.prepare("INSERT INTO state (key, value) VALUES ('scoring_method', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(SCORING_METHOD);
  }
  const tps = targetProfilesOf(profile, resumes.map((r) => ({ text: r.text, analysis: safeJson(r.analysis, {}) })), config.search?.targets ?? []);
  const rows = only
    ? db.prepare(`SELECT * FROM job_offers WHERE source <> ? AND id IN (${only.map(() => '?').join(',')})`).all(SPONTANEOUS, ...only)
    : db.prepare('SELECT * FROM job_offers WHERE match_score IS NULL AND source <> ? ORDER BY id LIMIT ?').all(SPONTANEOUS, limit); // candidature spontanée : pas d'annonce, donc pas de score
  const results = [];
  const items = rows.map((row) => ({ row, offer: { ...hydrate(row), rawMeta: safeJson(row.raw, {}) } }));

  // 1. ANALYSE IA PAR LOTS, en parallèle, des seules offres prometteuses (les mieux classées par les règles) ; les autres restent aux règles
  const aiById = new Map();
  if (useAi && canUse(llm, 'score') && items.length) {
    const search = config?.search ?? null;
    const cand = items
      .map((it) => {
        const p = profileFor(it.offer, profile, tps, search);
        const parts = heuristicParts(it.offer, p, search);
        return { it, parts, profile: p, total: combine(parts).total };
      })
      .filter((c) => force || (c.parts.metier.score >= 30 && c.total >= AI_MIN_HEURISTIC)) // force : avis demandé sur UNE offre
      .sort((a, b) => b.total - a.total)
      .slice(0, force ? items.length : (config.ai?.scoreMax ?? 0));
    const size = config.ai?.batchSize ?? 5;
    // un lot ne regroupe que des offres d'un même métier : l'IA les juge toutes contre le même CV
    const groups = new Map();
    for (const c of cand) groups.set(c.profile, [...(groups.get(c.profile) ?? []), c]);
    const chunks = [];
    for (const [p, list] of groups) for (let i = 0; i < list.length; i += size) chunks.push(Object.assign(list.slice(i, i + size), { profile: p }));
    let analysed = 0;
    let next = 0;
    const worker = async () => {
      while (next < chunks.length) {
        const chunk = chunks[next++];
        try {
          // l'IA lit l'analyse de chaque offre (missions, indispensable, mots-clés) plutôt qu'un long extrait tronqué
          const got = await aiScoreBatch({ llm, offers: chunk.map((c) => ({ ...c.it.offer, id: c.it.row.id, analysis: safeAnalysis(db, c.it.row.id) })), profile: chunk.profile, config });
          for (const [id, ai] of got) aiById.set(id, ai);
        } catch (e) {
          log({ source: 'ai', action: 'score.batch', result: `lot de ${chunk.length} offre(s) : repli sur les règles`, error: e });
        }
        analysed += chunk.length;
        onProgress(Math.round((Math.min(analysed, cand.length) / Math.max(cand.length, 1)) * items.length * 0.8), items.length); // 80 % du temps = analyse IA
      }
    };
    await Promise.all(Array.from({ length: Math.min(config.ai?.concurrency ?? 2, chunks.length) }, worker));
  }

  // 2. score final, choix du CV et enregistrement
  let done = 0;
  for (const { row, offer } of items) {
    onProgress(Math.round(items.length * (aiById.size || (useAi && canUse(llm, 'score') && items.length) ? 0.8 : 0) + (done++ / Math.max(items.length, 1)) * items.length * (aiById.size || (useAi && canUse(llm, 'score') && items.length) ? 0.2 : 1)), items.length);
    try {
      const s = await scoreOffer({ offer, profile, llm, config, log, ai: aiById.get(row.id) ?? null, targetProfiles: tps });
      const pick = await selectResume({ resumes, offer, llm, search: config.search, useAi: config.ai?.cvSelectAi });
      db.prepare('UPDATE job_offers SET match_score=?, score_breakdown=?, why_match=?, vigilance=?, recommended_resume_id=?, scored_by=? WHERE id=?').run(
        s.total, JSON.stringify(breakdownOf(s.parts)), JSON.stringify(s.why), JSON.stringify(s.vigilance), pick?.resume.id ?? null, s.by, row.id);
      const status = s.total >= config.scoreReview ? 'REVIEW' : 'DISCOVERED';
      db.prepare(`UPDATE applications SET match_score=?, cv_used=?, cv_resume_id=?, cv_reason=?, status = CASE WHEN status IN ('DISCOVERED','REVIEW') THEN ? ELSE status END, updated_at=? WHERE job_id=?`).run(
        s.total, pick?.resume.label ?? null, pick?.resume.id ?? null, pick?.reason ?? null, status, now(), row.id);
      log({ source: row.source, offer: row.title, action: 'offer.score', result: `${s.total}/100 (${s.by})${s.capped ? ' — ' + s.capped : ''}${pick ? ' · CV : ' + pick.resume.label : ''}` });
      results.push({ id: row.id, score: s.total, by: s.by });
    } catch (e) {
      log({ source: row.source, offer: row.title, action: 'offer.score', result: 'échec', error: e });
    }
  }
  onProgress(rows.length, rows.length);
  return results;
}
