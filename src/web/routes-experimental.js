/** Routes : page « Expérimental » (Réglages) — essai d'envoi, lot relu à heure choisie, option sans relecture, extension de remplissage. */
import { nb } from '../util/accord.js';
import { WorkflowError, getFull } from '../applications.js';
import { loadProfile } from '../profile/build.js';
import { cancelSend, sendSettings, newIdemKey } from '../sending/queue.js';
import { momentFr } from '../util/date.js';
import * as P from '../experimental/plan.js';
import * as X from '../experimental/extension.js';
import { experimentalPage } from './views-experimental.js';

export function registerExperimentalRoutes(app, { ctx, db, csrf, send, back, wrap, flash }) {
  const HOME = '/reglages/experimental';
  const action = (hash, fn) => wrap(async (req, res) => {
    try {
      back(res, `${HOME}#${hash}`, await fn(req));
    } catch (e) {
      if (!(e instanceof WorkflowError)) throw e;
      back(res, `${HOME}#${hash}`, e.message, true);
    }
  });

  app.get(HOME, wrap((req, res) => {
    const settings = sendSettings(ctx);
    const { ready, held } = P.batchView(ctx);
    const items = ready.slice(0, settings.leftToday).map((r) => {
      const { offer, app: a } = getFull(db, r.job_id);
      return { ...r, offer, app: a, idem: newIdemKey() };
    });
    if (X.extensionReady(ctx.config)) X.prepareExtension(ctx, req.socket.localPort); // remise à jour après une nouvelle version
    const profile = loadProfile(db);
    const route = P.sendRoute(ctx);
    const exp = P.expSettings(db);
    send(res, experimentalPage({
      csrf, settings, exp, route: route && { kind: route.kind, address: route.address, label: route.label }, tested: P.testPassed(ctx, route),
      items, more: ready.length - items.length, held, planned: P.planned(db), auto: exp.auto ? P.autoEligible(ctx).length : null,
      myAddress: ctx.config.candidate.email || profile?.identity?.email || '',
      ext: { dir: X.extensionReady(ctx.config) ? X.extensionDir(ctx.config) : null, names: X.formNames(db, profile) }, ...flash(req),
    }));
  }));

  app.post(`${HOME}/essai`, action('essai', async (req) => {
    const { code, to } = await P.sendSelfTest(ctx, { address: req.body?.address });
    return `Essai ${code} envoyé à ${to}. Regardez votre boîte (et les indésirables), puis répondez ci-dessous.`;
  }));
  app.post(`${HOME}/essai/recu`, action('essai', (req) => {
    const ok = req.body?.recu === '1';
    P.confirmTest(ctx, ok);
    return ok ? 'Essai réussi : votre messagerie peut envoyer.' : 'Noté : cette messagerie ne convient pas. Aucun envoi réel ne sera programmé depuis cette page.';
  }));
  app.post(`${HOME}/horaires`, action('lot', (req) => {
    P.saveSchedule(db, { days: req.body?.jour, from: req.body?.de, to: req.body?.a, gap: req.body?.ecart });
    return 'Heures d’envoi enregistrées.';
  }));
  app.post(`${HOME}/programmer`, action('lot', (req) => {
    const ids = [].concat(req.body?.relu ?? []).map(Number).filter(Boolean);
    const { done, refused } = P.scheduleBatch(ctx, ids.map((id) => ({ jobId: id, fingerprint: String(req.body[`fp_${id}`] ?? ''), idemKey: String(req.body[`idem_${id}`] ?? '') })));
    const no = refused.map((r) => `${getFull(db, r.jobId)?.offer.title ?? 'Dossier'} : ${r.reason}`).join(' ; ');
    if (!done.length) throw new WorkflowError(no || 'Déjà programmé.');
    return nb`${done.length} candidature(s) ${done[0].trial ? 'en simulation (mode essai)' : 'programmée(s)'}, la première le ${momentFr(done[0].due_at)}.${no ? ` Non programmé : ${no}` : ''}`;
  }));
  app.post(`${HOME}/annuler/:q`, action('lot', (req) => {
    cancelSend(ctx, Number(req.params.q));
    return 'Envoi annulé : la candidature est de nouveau à relire.';
  }));
  app.post(`${HOME}/sans-relecture`, action('sans-relecture', (req) => {
    const on = req.body?.on === '1';
    P.setAuto(ctx, { on, confirmed: req.body?.confirm === 'on', minScore: req.body?.note, adNotes: req.body?.annonce === 'on' });
    return on ? 'Envoi sans relecture activé.' : 'Envoi sans relecture éteint. Les envois déjà programmés restent annulables ci-dessus.';
  }));
  app.post(`${HOME}/extension`, action('formulaires', (req) => {
    X.prepareExtension(ctx, req.socket.localPort);
    return 'Extension prête : suivez les trois étapes.';
  }));
  app.post(`${HOME}/noms`, action('formulaires', (req) => {
    X.saveFormNames(db, { first: req.body?.prenom, last: req.body?.nom });
    return 'Prénom et nom enregistrés pour les formulaires.';
  }));

  // — Ce que demande l'extension (clé obligatoire, jamais depuis une page web)
  const api = (fn) => wrap(async (req, res) => {
    if (!X.allowedCaller(ctx, req.headers)) return res.status(403).json({ app: 'candidature', message: 'Clé refusée : préparez de nouveau l’extension (Réglages, Expérimental) et rechargez-la.' });
    res.json(await fn(req));
  });
  app.get('/extension/preuve', wrap(async (req, res) => {
    const preuve = X.proofFor(ctx, req.headers, String(req.query.n ?? ''), req.socket.localPort);
    res.status(preuve ? 200 : 403).json({ app: 'candidature', preuve });
  }));
  app.get('/extension/dossiers', api((req) => X.extensionList(ctx, String(req.query.url ?? ''))));
  app.get('/extension/dossier', api((req) => X.extensionData(ctx, { id: req.query.id, url: String(req.query.url ?? '') })));

  let lastAuto = 0;
  /** À chaque battement de la file : envois manqués décalés, puis (option) dossiers sans alerte, au plus toutes les 10 minutes. */
  const tick = (at = new Date()) => {
    P.replan(ctx, { at });
    if (at.getTime() - lastAuto < 600000) return;
    lastAuto = at.getTime();
    P.runAuto(ctx, { at });
  };
  return { tick };
}
