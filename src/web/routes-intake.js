/** Routes de l'entrée unique « colle un lien » : préparation en arrière-plan, progression par étape, puis relecture. */
import crypto from 'node:crypto';
import { intakeAd, isUrl } from '../intake/ad-intake.js';
import { readInBrowser } from '../sources/ad-reader.js';
import { scorePending } from '../matching/index.js';
import { prepareApplication } from '../applications.js';
import { prepareDocuments } from '../documents/prepare.js';
import { intakePage, intakeProgressPage } from './views-intake.js';
import { redirectLocal } from './redirect.js';

export function registerIntakeRoutes(app, { ctx, csrf, send, back, wrap, flash, hooks = {} }) {
  const jobs = new Map(); // jeton → { state, steps, result, startedAt, finishedAt }
  const deps = (req) => ({
    fetchImpl: ctx.intakeDeps?.fetchImpl,
    sleep: ctx.intakeDeps?.sleep,
    // repli n° 2 : votre navigateur (fenêtre visible), jamais à la demande du téléphone ; désactivé dans les tests sauf injection
    browser: ctx.intakeDeps ? ctx.intakeDeps.browser ?? null : req.phone ? null : (url) => readInBrowser(ctx.config, url, {}),
    score: (c, id) => scorePending(c, { only: [id], useAi: false }),
    prepare: (c, id) => prepareApplication(c, id, { prepareDocuments: hooks.prepareDocuments ?? prepareDocuments }),
  });
  const prune = () => { for (const [k, j] of jobs) if (j.finishedAt && Date.now() - j.finishedAt > 30 * 60_000) jobs.delete(k); };

  app.get('/add', (req, res) => send(res, intakePage({ csrf, origin: `http://${req.headers.host}`, ...flash(req) })));
  app.post('/add/preparer', wrap((req, res) => {
    const input = String(req.body?.input ?? '').trim();
    const pasted = String(req.body?.pasted ?? '').trim();
    if (!input && !pasted) return back(res, '/add', 'Collez un lien ou le texte d’une annonce.', true);
    if (input && !isUrl(input) && input.length < 40 && !pasted) return back(res, '/add', 'Ce n’est ni un lien ni le texte d’une annonce.', true);
    prune();
    const token = crypto.randomBytes(9).toString('hex');
    const job = { state: 'running', steps: [], result: null, startedAt: Date.now(), finishedAt: null };
    jobs.set(token, job);
    intakeAd(ctx, { input: input || pasted, pastedText: pasted, ...deps(req), onStep: (steps) => { job.steps = steps.map((s) => ({ ...s })); } })
      .then((r) => { job.result = r; job.steps = r.steps.map((s) => ({ ...s })); job.state = 'done'; })
      .catch((e) => { job.state = 'error'; job.error = `Préparation interrompue : ${e.message}`; ctx.logger?.log({ source: 'intake', action: 'intake', result: 'échec', error: e }); })
      .finally(() => { job.finishedAt = Date.now(); });
    redirectLocal(res, `/add/suivi/${token}`, 303);
  }));
  app.get('/add/suivi/:token', (req, res) => {
    const job = jobs.get(String(req.params.token));
    if (!job) return back(res, '/add', 'Cette préparation n’existe plus : recommencez.', true);
    // le site refuse la lecture : on demande le texte, l'URL est gardée
    if (job.state === 'done' && job.result?.needsPaste) return send(res, intakePage({ csrf, url: job.result.url ?? '', reason: job.result.reason }));
    if (job.state === 'done' && job.result?.ok && job.result.jobId) {
      // dossier prêt → directement sur l'écran de relecture « À valider » ; sinon (doublon, préparation incomplète) sur la fiche
      const ready = ctx.db.prepare("SELECT 1 FROM applications WHERE job_id = ? AND status = 'READY'").get(job.result.jobId);
      return back(res, ready && !job.result.duplicate ? `/a-valider?id=${job.result.jobId}` : `/offer/${job.result.jobId}?onglet=candidature`, job.result.reason ?? `Dossier prêt en ${((job.finishedAt - job.startedAt) / 1000).toFixed(1)} s : relisez-le avant toute validation. Rien n’a été envoyé.`);
    }
    send(res, intakeProgressPage({ job }));
  });
}
