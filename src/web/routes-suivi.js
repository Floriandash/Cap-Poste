/**
 * Routes de « Candidatures » : mes candidatures (par défaut), à traiter, calendrier, historique, « Faire le point » ; déplacement des cartes, préparation groupée,
 * tâches datées et nouvelles des candidatures sans réponse. Les écritures passent par les services (kanban.js, organisation.js, applications.js).
 */
import * as A from '../applications.js';
import { moveCard, boardData, boardCount, toPrepare } from '../kanban.js';
import { todoData } from '../a-traiter.js';
import { addTask, setTaskDone, deleteTask, OrganisationError } from '../organisation.js';
import { agendaEvents, agendaFile, AGENDA_TYPES } from '../agenda.js';
import { calendarEvents, countByKind, EVENT_TYPES, periodRange, listApplications, timeline } from '../suivi-data.js';
import { newsToAsk, closeAsked, quietDays, quietlyClosed, saveQuietDays } from '../nouvelles.js';
import { suiviSettingsPage } from './views-nouvelles.js';
import { nb } from '../util/accord.js';
import * as V from './views-suivi.js';
import { redirectLocal } from './redirect.js';

const VUES = ['liste', 'traiter', 'calendrier', 'chronologie', 'relances'];
/** Lettres rédigées en un clic, au plus : au-delà, on recommence après avoir relu (et l'IA gratuite a ses limites). */
const MAX_BATCH = 10;
const FILTER_KEYS = ['q', 'statut', 'origine', 'relance', 'priorite', 'envoiDe', 'envoiA', 'entretien', 'sansReponse'];
const wantsJson = (req) => req.get('x-requested-with') === 'app';
/** Retour après une action : seulement vers une page de ce site (jamais d'adresse extérieure). */
export const safeBack = (b, fallback) => (/^\/(candidatures|organisation|candidature|offer|suivi|reponses)(\/[\w.-]+)*(\?[^\s]*)?$/.test(String(b ?? '')) || b === '/' ? String(b) : fallback);
const one = (v) => (Array.isArray(v) ? v[0] : v);

export function registerSuiviRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash, idOf, startLetterJob, letterRunning, ensureReady, hooks, allowAppJs, trackingStatus, recentReplies, sentApplications, banner = null }) {
  const withAppJs = (res, view) => {
    allowAppJs(res);
    send(res, view.toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  };
  const today = () => new Date().toISOString().slice(0, 10);

  // anciennes adresses : le calendrier vit maintenant dans « Candidatures »
  app.get('/calendrier', (req, res) => {
    const m = /^(\d{4}-\d{2})$/.exec(String(req.query.mois ?? ''));
    redirectLocal(res, `/candidatures?vue=calendrier&mode=mois${m ? `&date=${m[1]}-01` : ''}`, 302);
  });

  // Export global : un fichier à importer soi-même, aucune synchronisation
  const agendaCounts = () => { const all = agendaEvents(db); return Object.entries(AGENDA_TYPES).map(([key, label]) => ({ key, label, count: all.filter((e) => e.type === key).length })); };
  app.get('/agenda.ics', (req, res) => {
    const types = [].concat(req.query.types ?? []).filter((t) => AGENDA_TYPES[t]);
    const events = agendaEvents(db, { types: types.length ? types : null });
    if (!events.length) return back(res, '/candidatures?vue=calendrier', 'Aucune date à exporter pour l’instant.', true);
    res.set({ 'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': `attachment; filename="candidatures-${today()}.ics"`, 'Cache-Control': 'no-store' });
    res.send(agendaFile(events));
  });

  const tabCounts = (todo = todoData(db)) => ({ liste: boardCount(db), traiter: todo.count });
  let batch = null; // préparation groupée : { running, total, done, ready, missed }

  // anciennes adresses : une seule liste des candidatures
  app.get('/suivi', (_req, res) => res.redirect(302, '/candidatures?vue=liste'));
  app.get('/candidatures', async (req, res) => {
    if (req.query.vue === 'statuts') return res.redirect(302, '/candidatures?vue=liste');
    // bandeau facultatif : une erreur de lecture ne doit jamais empêcher d'afficher la page
    if (banner) res.locals.banner = await banner().catch((e) => { ctx.logger?.log({ source: 'web', action: 'sent.banner', result: 'bandeau non affiché', error: e }); return ''; });
    // l'ancien « Kanban » s'appelle maintenant « Liste » : favoris et liens enregistrés continuent de fonctionner
    if (req.query.vue === 'kanban') return redirectLocal(res, `/candidatures?${new URLSearchParams({ ...req.query, vue: 'liste' })}`, 302);
    const vue = VUES.includes(req.query.vue) ? req.query.vue : 'liste';
    const flashed = flash(req);
    if (vue === 'calendrier') {
      const mode = ['mois', 'semaine', 'jour'].includes(req.query.mode) ? req.query.mode : 'mois';
      const date = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.date ?? '')) ? String(req.query.date) : today();
      const range = periodRange(mode, date);
      const asked = [].concat(req.query.types ?? []).filter((t) => EVENT_TYPES[t]);
      const all = calendarEvents(db, { from: range.from, to: range.to });
      const events = asked.length ? all.filter((e) => asked.includes(e.kind)) : all;
      return send(res, V.calendarView({ tabCounts: tabCounts(), agenda: agendaCounts(), mode, date, range, events, counts: countByKind(all), types: asked, today: today(), csrf, ...flashed }));
    }
    if (vue === 'liste') {
      const filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, one(req.query[k]) ?? '']).filter(([, v]) => v !== ''));
      const n = Math.min(500, Math.max(5, Number.parseInt(req.query.n, 10) || 5));
      const perColumn = Object.keys(filters).length ? 40 : 5;
      const queued = Object.fromEntries(db.prepare("SELECT job_id, status FROM send_queue WHERE status IN ('pending','sending','manual','uncertain') ORDER BY id").all().map((q) => [q.job_id, q.status]));
      return withAppJs(res, V.boardView({ columns: boardData(db, config, new Date(), { perColumn, more: { [String(req.query.col ?? '')]: n }, filters }).columns, filters, tabCounts: tabCounts(), queued, writing: letterRunning, batch, maxBatch: MAX_BATCH, csrf, ...flashed }));
    }
    if (vue === 'traiter') {
      const todo = todoData(db);
      return send(res, V.todoView({ todo, tabCounts: tabCounts(todo), tracking: trackingStatus(), recent: recentReplies(db), sent: todo.attach.length ? sentApplications(db) : [], csrf, ...flashed }));
    }
    if (vue === 'relances') {
      const news = newsToAsk(db);
      const asked = new Set(news.items.map((r) => r.job_id)); // posée une fois : pas deux lignes pour la même candidature
      const open = listApplications(db, new Date(), { minDiscovered: Infinity }).filter((r) => r.status === 'APPLIED' && !r.response_at);
      const proposed = open.filter((r) => r.due && !asked.has(r.job_id)).sort((a, b) => String(a.due).localeCompare(String(b.due)));
      const noContact = open.filter((r) => !r.has_contact && r.relance_decision !== 'pas_de_relance' && !asked.has(r.job_id));
      const skipped = open.filter((r) => r.relance_decision === 'pas_de_relance');
      return send(res, V.relancesView({ news, proposed, noContact, skipped, gone: quietlyClosed(db), quiet: quietDays(db), csrf, ...flashed }));
    }
    const jobId = Number(req.query.job) || null;
    const appRow = jobId ? db.prepare('SELECT a.id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.job_id = ?').get(jobId) : null;
    return send(res, V.timelineView({ tabCounts: tabCounts(), items: timeline(db, { applicationId: appRow?.id ?? null }), only: appRow, ...flashed }));
  });

  /** Rédige UNE candidature en arrière-plan. `after(erreur?)` : appelé à la fin. @returns {boolean} faux si une rédaction est déjà en cours */
  const prepareOne = (job, after = () => {}) => startLetterJob(job, {
    label: 'Préparation de la candidature (CV et lettre)',
    work: async () => {
      try {
        const ready = await ensureReady(job);
        if (!ready.ready) throw new A.WorkflowError(ready.message);
        await A.prepareApplication(ctx, job, { prepareDocuments: hooks.prepareDocuments && ((c, j) => hooks.prepareDocuments(c, j, { force: false })) });
        after();
        return 'Candidature préparée : relisez la lettre, puis validez.';
      } catch (e) { after(e); throw e; }
    },
  });

  // « Préparer les N » : l'une après l'autre, jamais en parallèle ; chaque lettre reste à relire et à valider
  app.post('/candidatures/preparer', wrap((_req, res) => {
    const to = '/candidatures?vue=liste';
    if (batch?.running) return back(res, to, 'Une rédaction est déjà en cours.', true);
    const list = toPrepare(db).filter((r) => !letterRunning(r.job_id)).slice(0, MAX_BATCH);
    if (!list.length) return back(res, to, 'Rien à préparer : gardez d’abord des offres.', true);
    const b = { running: true, total: list.length, done: 0, ready: 0, missed: [] };
    batch = b;
    const next = () => {
      const r = list.shift();
      if (!r) { b.running = false; return; }
      const end = (e) => { b.done += 1; if (e) b.missed.push({ id: r.job_id, company: r.company ?? r.job_title, message: e.message }); else b.ready += 1; next(); };
      if (!prepareOne(r.job_id, end)) end(new Error('une rédaction est déjà en cours'));
    };
    next();
    redirectLocal(res, to, 302);
  }));

  // déplacement d'une carte (JSON pour le glisser-déposer, redirection sans JavaScript)
  app.post('/kanban/deplacer', wrap(async (req, res) => {
    const job = Number(req.body?.job);
    const confirm = ['1', 'true', 'on'].includes(String(req.body?.confirm ?? ''));
    const r = await moveCard(ctx, job, String(req.body?.to ?? ''), { at: String(req.body?.at ?? '').trim(), place: String(req.body?.place ?? '').slice(0, 200), confirm });
    if (r.prepare) prepareOne(job);
    if (wantsJson(req)) return res.json(r);
    const hint = r.needs === 'date' ? `${r.message} Indiquez la date puis recommencez.` : r.needs === 'confirm' ? `${r.message} Cochez « Je confirme » puis recommencez.` : r.message;
    back(res, '/candidatures?vue=liste', hint, !r.ok);
  }));

  // tâches datées (calendrier, planning) : ajout, case à cocher, suppression
  const taskAction = (fn) => wrap((req, res) => {
    const to = safeBack(req.body?.back, '/candidatures?vue=calendrier');
    try {
      const out = fn(req);
      if (wantsJson(req)) return res.json({ ok: true, ...out });
      return back(res, to, out?.message ?? 'Enregistré.');
    } catch (e) {
      if (!(e instanceof OrganisationError)) throw e;
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: e.message });
      return back(res, to, e.message, true);
    }
  });
  app.post('/candidatures/taches', taskAction((req) => {
    const jobId = Number(req.body?.job) || null;
    const appId = jobId ? A.getApplicationByJob(db, jobId)?.id ?? null : null;
    addTask(db, { title: req.body?.title, dueOn: req.body?.due_on || null, priority: req.body?.priority || 'normal', applicationId: appId, checklistId: Number(req.body?.liste) || null });
    return { message: 'Tâche ajoutée.' };
  }));
  app.post('/taches/:id/cocher', taskAction((req) => { setTaskDone(db, idOf(req), req.body?.done !== '0'); return { message: 'Tâche mise à jour.' }; }));
  app.post('/taches/:id/supprimer', taskAction((req) => { deleteTask(db, idOf(req)); return { message: 'Tâche supprimée.' }; }));

  app.post('/candidatures/nouvelles/classer', wrap((_req, res) => {
    const n = closeAsked(ctx);
    back(res, '/candidatures?vue=relances', nb`${n} candidature(s) retirée(s) du suivi.`);
  }));

  app.get('/reglages/suivi', (req, res) => send(res, suiviSettingsPage({ days: quietDays(db), csrf, ...flash(req) })));
  app.post('/reglages/suivi', wrap((req, res) => {
    try { saveQuietDays(db, req.body?.days); } catch (e) {
      if (!(e instanceof A.WorkflowError)) throw e;
      return back(res, '/reglages/suivi', e.message, true);
    }
    back(res, '/reglages/suivi', 'Délai enregistré.');
  }));
}
