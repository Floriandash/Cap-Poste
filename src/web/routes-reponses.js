/** Routes des réponses reçues : suggestions de statut, rattachement des messages, corrections. Rien n'est appliqué sans un clic. */
import * as A from '../applications.js';
import * as S from '../suggestions.js';
import * as R from '../mail/reply.js';
import { accountsOf } from '../mail/accounts/hub.js';
import { canUse } from '../llm/util.js';
import { nextActionFor } from '../mail/next-action.js';
import { statutLabel } from '../statuts.js';
import { safeBack } from './routes-suivi.js';
import * as V from './views-reponses.js';
import { redirectLocal } from './redirect.js';

/** Candidatures envoyées, pour choisir à laquelle rattacher un message. */
export const sentApplications = (db, limit = 400) => db.prepare("SELECT a.job_id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS job_title FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.applied_at IS NOT NULL ORDER BY a.applied_at DESC LIMIT ?").all(limit);
export const recentReplies = (db, limit = 15) => db.prepare("SELECT e.id, e.subject, e.category, COALESCE(e.received_at, e.processed_at) AS received_at, a.job_id, COALESCE(a.company, j.company) AS company FROM email_events e JOIN applications a ON a.id = e.application_id JOIN job_offers j ON j.id = a.job_id WHERE e.direction = 'in' ORDER BY COALESCE(e.received_at, e.processed_at) DESC LIMIT ?").all(limit);

const TODO = '/candidatures?vue=traiter';

export function registerReponsesRoutes(app, { db, ctx, allowAppJs, csrf, send, back, wrap, flash, idOf }) {
  const action = (fallback, fn) => wrap(async (req, res) => {
    const to = safeBack(req.body?.back, typeof fallback === 'function' ? fallback(req) : fallback);
    try {
      return back(res, to, await fn(req));
    } catch (e) {
      if (!(e instanceof A.WorkflowError)) throw e;
      return back(res, to, e.message, true);
    }
  });
  const fiche = (req) => `/offer/${idOf(req)}?onglet=suivi`;

  // l'ancienne page « Réponses reçues » est maintenant dans « À traiter »
  app.get('/reponses', (req, res) => redirectLocal(res, `${TODO}${req.query.msg || req.query.err ? `&${new URLSearchParams(req.query)}` : ''}`, 302));

  // — Répondre : proposition sur demande, relecture, puis dépôt dans les brouillons. Aucun envoi n'existe ici.
  const page = (req) => `/reponses/${idOf(req)}`;
  const boxOf = () => { try { return accountsOf(ctx).draftAccount()?.address ?? null; } catch { return null; } };
  app.get('/reponses/:id', (req, res) => {
    let c;
    try { c = R.replyContext(db, idOf(req)); } catch { return res.status(404).send('Message introuvable'); }
    allowAppJs(res);
    const view = V.repondrePage({ ...c, canReply: R.canReplyTo(c.message), injected: R.looksInjected(c.message.body), todo: R.placeholdersIn(`${c.draft?.subject ?? ''}\n${c.draft?.body ?? ''}`), advice: nextActionFor(c.message.category),
      tones: R.REPLY_TONES, aiReady: canUse(ctx.llm, 'answer'), mailbox: boxOf(), sent: c.full ? [] : sentApplications(db), csrf, ...flash(req) });
    send(res, view.toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  });
  app.post('/reponses/:id/preparer', action(page, async (req) => {
    const r = await R.generateReply(ctx, idOf(req), { tone: String(req.body?.tone ?? 'pro'), availability: req.body?.availability, notes: req.body?.notes, useAi: req.body?.sans_ia !== '1' });
    return r.by === 'ai' ? 'Proposition prête : relisez-la et modifiez-la librement.' : `Modèle simple proposé, à compléter${r.why ? ` (IA indisponible : ${r.why})` : ''}.`;
  }));
  app.post('/reponses/:id/enregistrer', action(page, (req) => { R.saveReply(ctx, idOf(req), req.body ?? {}); return 'Texte enregistré.'; }));
  app.post('/reponses/:id/deposer', action(page, async (req) => {
    const r = await R.depositReply(ctx, idOf(req), { ...req.body, confirmed: req.body?.verifie === 'on' });
    return `Brouillon déposé dans « ${r.folder} » (${r.account}). Rien n’est envoyé : ouvrez votre messagerie pour l’envoyer.`;
  }));
  app.post('/reponses/:id/brouillon.eml', wrap(async (req, res) => {
    try {
      const raw = await R.replyEml(ctx, idOf(req), { ...req.body, confirmed: req.body?.verifie === 'on' });
      res.type('message/rfc822').set('Content-Disposition', `attachment; filename="reponse-${idOf(req)}.eml"`).send(raw);
    } catch (e) {
      if (!(e instanceof A.WorkflowError)) throw e;
      back(res, page(req), e.message, true);
    }
  }));
  app.post('/reponses/:id/ecarter', action(TODO, (req) => { R.dismissReply(ctx, idOf(req)); return 'Message retiré de la liste des réponses à faire.'; }));
  app.post('/reponses/:id/reprendre', action(page, (req) => { R.dismissReply(ctx, idOf(req), false); return 'Message remis dans la liste des réponses à faire.'; }));

  app.post('/suggestions/:id/accepter', action(TODO, (req) => { const a = S.acceptSuggestion(ctx, idOf(req)); return `${a.company ?? 'Candidature'} : statut « ${statutLabel(a.status)} ».`; }));
  app.post('/suggestions/:id/refuser', action(TODO, (req) => { const a = S.refuseSuggestion(ctx, idOf(req)); return `Suggestion refusée : ${a.company ?? 'la candidature'} reste « ${statutLabel(a.status)} ».`; }));
  app.post('/messages/:id/rattacher', action(TODO, (req) => {
    const r = S.attachMessage(ctx, idOf(req), req.body?.job);
    return `Message rattaché à ${r.app.company ?? 'la candidature'}.${r.suggestion ? ` Statut proposé : « ${statutLabel(r.suggestion.to)} ».` : ''}`;
  }));
  app.post('/messages/:id/ignorer', action(TODO, (req) => { S.ignoreMessage(ctx, idOf(req)); return 'Message mis de côté : son texte a été effacé de l’application.'; }));
  app.post('/messages/:id/type', action(TODO, (req) => { const s = S.reclassifyMessage(ctx, idOf(req), String(req.body?.category ?? '')); return `Type corrigé.${s ? ` Statut proposé : « ${statutLabel(s.to)} ».` : ''}`; }));

  app.post('/candidature/:id/statut', action(fiche, (req) => { const a = A.correctStatus(ctx, idOf(req), String(req.body?.to ?? ''), { note: req.body?.note }); return `Statut corrigé : « ${statutLabel(a.status)} ».`; }));
  app.post('/candidature/:id/annuler-refus', action(fiche, (req) => { const a = A.undoRefusal(ctx, idOf(req)); return `Refus annulé : la candidature est de nouveau « ${statutLabel(a.status)} ».`; }));
}
