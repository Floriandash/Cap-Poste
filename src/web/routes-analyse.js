/** Routes de la page Analyse. L'affichage n'appelle jamais l'IA : commentaire et pistes sont demandés d'un clic, puis conservés. */
import { computeAnalytics } from '../analytics.js';
import { readings, savedComment, commentStats } from '../analytics-lecture.js';
import { buildOpportunities, improvementIdeas } from '../insights.js';
import { targetStats } from '../matching/offer-targets.js';
import { getUi, setUi } from '../ui-state.js';
import { canUse } from '../llm/util.js';
import * as V from './views-analyse.js';

const IDEAS = 'improvement-ideas';

export function registerAnalyseRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash }) {
  app.get('/analytics', (req, res) => {
    if (req.query.vue === 'detail') return res.redirect(302, '/analytics#competences');
    if (req.query.vue === 'ameliorations') {
      return send(res, V.improvementsPage({ opp: buildOpportunities(ctx), byTarget: targetStats(db, config.search), ideas: getUi(db, IDEAS, null), canIdeas: canUse(ctx.llm, 'insights'), csrf, ...flash(req) }));
    }
    const a = computeAnalytics(db);
    return send(res, V.analyticsPage({ a, opp: buildOpportunities(ctx), notes: readings(a), comment: savedComment(db, a), canComment: canUse(ctx.llm, 'stats'), csrf, ...flash(req) }));
  });
  // ancienne page « Améliorations d'offre »
  app.get('/improvements', (_req, res) => res.redirect(301, '/analytics?vue=ameliorations'));

  app.post('/analytics/commentaire', wrap(async (_req, res) => {
    try {
      await commentStats(ctx, computeAnalytics(db));
      back(res, '/analytics', 'Commentaire ajouté.');
    } catch (e) {
      back(res, '/analytics', e.message, true);
    }
  }));
  app.post('/analytics/pistes', wrap(async (_req, res) => {
    const ideas = await improvementIdeas(ctx, buildOpportunities(ctx));
    if (!ideas.length) return back(res, '/analytics?vue=ameliorations', 'Aucune piste exploitable n’a été proposée.', true);
    setUi(db, IDEAS, { at: new Date().toISOString(), lines: ideas.map((i) => i.idea) });
    back(res, '/analytics?vue=ameliorations', 'Pistes ajoutées.');
  }));
}
