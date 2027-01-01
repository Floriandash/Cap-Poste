/** Routes de l'écran « À valider » : relecture, validation d'un clic, envoi différé annulable, pause, plafond, mode essai. */
import { nb } from '../util/accord.js';
import { WorkflowError, getFull, dismiss } from '../applications.js';
import { cachedAnalysis } from '../analysis/offer-analysis.js';
import { safeJson } from '../db/jobs.js';
import { reviewQueue, reviewChecks, validateApplication, cancelSend, confirmPortalDeposit, processSendQueue, sendJournal, sendSettings, correctDeadline, setSetting, newIdemKey, recoverInterrupted, resolveUncertain, approvedWithoutQueue } from '../sending/queue.js';
import { expSettings } from '../experimental/plan.js';
import { loadProfile } from '../profile/build.js';
import { reviewPage } from './views-review.js';

export function registerReviewRoutes(app, { ctx, db, csrf, send, back, wrap, flash, allowAppJs, hooks = {}, before = null }) {
  const action = (to, fn) => wrap(async (req, res) => {
    try {
      back(res, typeof to === 'function' ? to(req) : to, (await fn(req)) ?? 'Enregistré.');
    } catch (e) {
      if (!(e instanceof WorkflowError)) throw e;
      back(res, typeof to === 'function' ? to(req) : to, e.message, true);
    }
  });

  app.get('/a-valider', wrap((req, res) => {
    recoverInterrupted(ctx);
    const queue = reviewQueue(db);
    const wanted = Number(req.query?.id);
    const pick = queue.find((q) => q.job_id === wanted) ?? queue[0] ?? null;
    let current = null;
    let checks = null;
    if (pick) {
      checks = reviewChecks(ctx, pick.job_id);
      const full = checks.full ?? getFull(db, pick.job_id);
      current = { offer: full.offer, app: full.app, analysis: cachedAnalysis(db, pick.job_id), evidence: safeJson(full.app.evidence_used, []) ?? [] };
    }
    allowAppJs(res);
    const page = reviewPage({ auto: expSettings(db).auto, queue, orphans: approvedWithoutQueue(db), current, checks, facts: Boolean(pick && loadProfile(db)), journal: sendJournal(db), settings: sendSettings(ctx), idemKey: newIdemKey(), shownAt: Date.now(), csrf, ...flash(req) });
    send(res, page.toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  }));

  app.post('/a-valider/:id/valider', action('/a-valider', async (req) => {
    const jobId = Number(req.params.id);
    const shown = Number(req.body?.shown);
    const { row, repeated } = validateApplication(ctx, jobId, { idemKey: String(req.body?.idem ?? ''), fingerprint: String(req.body?.fp ?? ''), reviewMs: shown > 0 ? Date.now() - shown : null });
    if (repeated) return 'Déjà validée : rien de plus n’est envoyé.';
    if (row.channel === 'portail') return 'Validée : ouvrez l’annonce, copiez la lettre et déposez votre candidature sur le site, puis cliquez « J’ai déposé ».';
    return row.trial ? `Validée en mode essai : simulation dans ${Math.round((new Date(row.due_at) - Date.now()) / 60000)} min, rien ne partira.` : `Validée : l’e-mail part à ${row.recipient} dans 10 minutes. Vous pouvez encore annuler.`;
  }));
  app.post('/a-valider/:id/date-limite', action('/a-valider', (req) => { const r = correctDeadline(ctx, Number(req.params.id), req.body?.deadline); return r.deadline ? `Date limite corrigée : ${r.deadline}.` : 'Date limite effacée (aucune).'; }));
  app.post('/a-valider/:id/ecarter', action('/a-valider', (req) => { dismiss(ctx, Number(req.params.id)); return 'Offre écartée.'; }));
  app.post('/a-valider/envoi/:q/annuler', action('/a-valider', (req) => { cancelSend(ctx, Number(req.params.q)); return 'Envoi annulé : la candidature est de nouveau à valider.'; }));
  app.post('/a-valider/envoi/:q/depose', action('/a-valider', (req) => { confirmPortalDeposit(ctx, Number(req.params.q)); return 'Candidature marquée comme déposée. Le suivi démarre.'; }));
  app.post('/a-valider/envoi/:q/verifier', action('/a-valider', (req) => {
    const { outcome } = resolveUncertain(ctx, Number(req.params.q), { outcome: String(req.body?.outcome ?? ''), confirmed: req.body?.confirm === 'on' });
    return outcome === 'sent' ? 'Noté comme envoyée. Le suivi démarre.' : 'Noté comme non parti : la candidature est de nouveau à valider.';
  }));
  app.post('/a-valider/pause', action('/a-valider', (req) => {
    const on = req.body?.on === '1';
    setSetting(db, 'paused', on ? '1' : '0');
    ctx.logger?.log({ source: 'send', action: on ? 'send.pause' : 'send.resume', result: on ? 'pause générale : aucune validation ni aucun envoi' : 'envois repris' });
    return on ? 'Pause générale : plus rien ne part, les envois programmés attendent.' : 'Envois repris.';
  }));
  app.post('/a-valider/plafond', action('/a-valider', (req) => {
    const n = Number(req.body?.daily_max);
    if (![1, 2, 3, 5, 8, 10].includes(n)) throw new WorkflowError('Valeur non prévue.');
    setSetting(db, 'daily_max', n);
    return nb`Plafond : ${n} validation(s) par jour.`;
  }));
  app.post('/a-valider/essai', action('/a-valider', (req) => {
    if (req.body?.confirm !== 'on') throw new WorkflowError('Cochez la case pour quitter le mode essai.');
    setSetting(db, 'trial_off', '1');
    ctx.logger?.log({ source: 'send', action: 'send.trial-off', result: 'mode essai quitté par le candidat' });
    return 'Mode essai terminé : les prochaines validations partiront vraiment (toujours après 10 minutes, annulables).';
  }));

  // envois arrivés à échéance : vérifiés toutes les 30 secondes (et à l'ouverture de la page en test)
  const tick = () => Promise.resolve().then(() => before?.()).catch((e) => ctx.logger?.log({ source: 'send', action: 'send.before', result: 'échec', error: e })).then(() => processSendQueue(ctx, { send: hooks.sendApplication })).catch((e) => ctx.logger?.log({ source: 'send', action: 'send.tick', result: 'échec', error: e }));
  if (!ctx.noSendTimer) {
    const t = setInterval(tick, 30000);
    t.unref?.();
  }
  return { tick };
}
