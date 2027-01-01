import { collectOffers } from './sources/index.js';
import { cleanClosedOffers } from './triage.js';
import { scorePending } from './matching/index.js';
import { prepareApplication } from './applications.js';
import { prepareDocuments } from './documents/prepare.js';
import { notifyRecommended } from './notify.js';
import { canUse } from './llm/util.js';
import { withMode } from './search-modes.js';

export const NO_TARGET = 'Choisissez d’abord au moins un métier : Réglages, Métiers et zone.';

/**
 * Recherche → dédoublonnage → tri local rapide (mots-clés, profil, CV) → analyse IA des seules offres prometteuses →
 * brouillons des offres confirmées → notifications. Ne candidate jamais.
 */
export async function runSearchPipeline(baseCtx, { sources, prepare, notify = true, baseUrl, progress = {}, mode, targetIds = null, verifyLinks = false } = {}) {
  // le mode (faible / équilibré / expert) ajuste mots-clés et volumes JobSpy pour CETTE recherche
  const eff = withMode(baseCtx, mode);
  let ctx = eff.ctx;
  // métiers choisis pour CETTE recherche seulement (vide/absent = tous les métiers activés)
  if (targetIds?.length) {
    const targets = (ctx.config.search.targets ?? []).filter((t) => targetIds.includes(t.id));
    if (targets.length) ctx = { ...ctx, config: { ...ctx.config, search: { ...ctx.config.search, targets } } };
  }
  const { db, config, logger } = ctx;
  if (!config.search.searchKeywords?.length) throw new Error(NO_TARGET);
  const cancelled = () => Boolean(progress.cancelled?.());
  baseCtx.llm?.newRun?.(); // le plafond d'appels « par exécution » compte par recherche, pas depuis le lancement de l'application
  progress.stage?.('collect');
  const collected = await collectOffers(ctx, { ...(sources ? { sources } : {}), onSource: progress.source, isCancelled: cancelled });
  progress.collected?.(collected); // résultats connus dès maintenant : la recherche peut se terminer avant l'analyse IA
  if (cancelled()) return { collected, scored: 0, refined: 0, prepared: 0, notified: { candidates: 0, sent: 0 }, cancelled: true };
  // annonces expirées ou fermées repérées sur leur site : vérification en arrière-plan, sans retarder la recherche (appli seulement)
  if (verifyLinks) cleanClosedOffers(ctx, { max: 30 }).catch((e) => logger.log({ source: 'triage', action: 'offers.verify', result: 'échec (ignoré)', error: e }));
  progress.stage?.('score');
  const scored = await scorePending(ctx, { onProgress: progress.scored, useAi: false });
  // 2e temps : l'IA n'analyse que les offres déjà prometteuses (les mieux classées localement), puis les brouillons ne
  // sont préparés que pour celles qu'elle confirme (score ≥ « très bon ») — le tout plafonné (AI_AUTO_ANALYSES, AI_AUTO_DRAFTS)
  const aiCfg = baseCtx.config.ai;
  const refine = aiCfg.refine && aiCfg.scoreMax > 0 && canUse(baseCtx.llm, 'score') && scored.length > 0;
  let refined = 0;
  if (refine) {
    progress.stage?.('refine');
    try {
      const r = await scorePending({ ...ctx, config: { ...config, ai: aiCfg } }, { only: scored.map((x) => x.id), useAi: true, onProgress: progress.scored });
      refined = r.filter((x) => x.by === 'ai').length;
    } catch (e) {
      logger.log({ source: 'pipeline', action: 'refine', result: 'échec (tri local conservé)', error: e });
    }
  }
  if (cancelled()) return { collected, scored: scored.length, refined, prepared: 0, notified: { candidates: 0, sent: 0 }, cancelled: true };
  progress.stage?.('prepare');
  let prepared = 0;
  const explicit = prepare === true; // demandé explicitement : toutes les bonnes offres ; sinon seulement celles confirmées par l'IA
  prepare = prepare ?? (aiCfg.draftMax > 0 && scored.length > 0 && (refine || aiCfg.scoreMax === 0)); // sans analyse IA, la note locale désigne les meilleures
  if (prepare) {
    const good = db.prepare(`SELECT a.job_id FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.match_score >= ? AND a.status = 'REVIEW' ORDER BY a.match_score DESC LIMIT ?`).all(config.scoreGood, explicit ? 1000 : aiCfg.draftMax || 5);
    // 2 ou 3 dossiers en parallèle (AI_DRAFT_PARALLEL) : chaque dossier = 1 appel IA
    const queue = good.map((g) => g.job_id);
    const worker = async () => {
      while (queue.length && !cancelled()) {
        const job_id = queue.shift();
        try {
          await prepareApplication(ctx, job_id, { prepareDocuments });
          prepared++;
        } catch (e) {
          logger.log({ source: 'pipeline', action: 'prepare', result: 'échec', error: e });
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(aiCfg.draftParallel ?? 3, queue.length) }, worker));
  }
  if (cancelled()) return { collected, scored: scored.length, refined, prepared, notified: { candidates: 0, sent: 0 }, cancelled: true };
  progress.stage?.('notify');
  const notified = notify ? await notifyRecommended(ctx, { baseUrl, max: config.maxOfferEmails }) : { candidates: 0, sent: 0 };
  return { collected, scored: scored.length, refined, prepared, notified };
}
