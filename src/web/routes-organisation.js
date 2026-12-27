/** Routes de « Mon organisation » : planning, listes générales, notes et idées, bilans. Écritures par organisation.js et planning.js. */
import { nb } from '../util/accord.js';
import { OrganisationError, listChecklists, listTemplates, listNotes, addNote, addTask, getChecklist, moveChecklist, ensureOrganisationSeed, NOTE_KINDS } from '../organisation.js';
import { generateIdeas } from '../ideas.js';
import * as P from '../planning.js';
import { quickAdd, syncAutoTasks } from '../org-auto.js';
import { relancesUntil } from '../tracking.js';
import { safeBack } from './routes-suivi.js';
import * as V from './views-organisation.js';

const wantsJson = (req) => req.get('x-requested-with') === 'app';
const listesProps = (db) => ({ lists: listChecklists(db, { applicationId: null }), templates: listTemplates(db) });
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const idOf = (req) => Number(req.params.id);

export function registerOrganisationRoutes(app, { ctx, db, csrf, send, back, wrap, flash, allowAppJs }) {
  const todayStr = () => new Date().toISOString().slice(0, 10);
  const action = (fallback, fn) => wrap((req, res) => {
    const to = safeBack(req.body?.back, fallback);
    try {
      const out = fn(req);
      if (wantsJson(req)) return res.json({ ok: true, message: out ?? 'Enregistré.' });
      return back(res, to, out ?? 'Enregistré.');
    } catch (e) {
      if (!(e instanceof OrganisationError)) throw e;
      if (wantsJson(req)) return res.status(400).json({ ok: false, message: e.message });
      return back(res, to, e.message, true);
    }
  });

  /** Tout ce que montre le pense-bête : à faire, listes, modèles, notes. */
  const boardData = (req, today) => {
    const noteQuery = String(req.query.q ?? '').slice(0, 100);
    const noteKind = NOTE_KINDS[req.query.type] ? req.query.type : '';
    return {
      open: db.prepare("SELECT t.id, t.title, t.due_on, t.priority, t.description, t.application_id, a.job_id, a.company FROM tasks t LEFT JOIN applications a ON a.id = t.application_id WHERE t.checklist_id IS NULL AND t.done_at IS NULL AND COALESCE(t.description, '') NOT LIKE 'auto:relance%' ORDER BY (t.due_on IS NULL), t.due_on, t.priority = 'high' DESC, t.id LIMIT 200").all(),
      apps: db.prepare("SELECT id, company, job_title FROM applications WHERE status NOT IN ('CLOSED','REJECTED') ORDER BY updated_at DESC LIMIT 60").all(),
      relances: relancesUntil(db, today), // les mêmes que dans Candidatures, « À traiter »
      ...listesProps(db), noteQuery, noteKind, notes: listNotes(db, { q: noteQuery || undefined, kind: noteKind || undefined }),
    };
  };

  app.get('/organisation', (req, res) => {
    ensureOrganisationSeed(db);
    const onglet = V.ORG_TABS.some(([k]) => k === req.query.onglet) ? req.query.onglet : 'tableau';
    try { syncAutoTasks(db, todayStr()); } catch { /* le suivi automatique ne doit jamais bloquer la page */ }
    const today = todayStr();
    const props = { onglet, csrf, today, ...flash(req) };
    try {
      if (onglet === 'planning') props.plan = P.planningWeek(db, DAY.test(String(req.query.date ?? '')) ? req.query.date : today);
      else if (onglet === 'bilans') {
        const kind = req.query.type === 'month' ? 'month' : 'week';
        const current = kind === 'month' ? today.slice(0, 7) : P.isoWeek(today);
        const period = String(req.query.periode ?? '');
        let valid = current;
        try { P.reviewBounds(kind, period); valid = period; } catch { /* période inconnue : la période en cours */ }
        props.review = P.getReview(db, kind, valid);
        props.saved = P.recentReviews(db, kind);
      } else Object.assign(props, boardData(req, today));
    } catch (e) {
      if (!(e instanceof OrganisationError)) throw e;
      return back(res, '/organisation', e.message, true);
    }
    allowAppJs(res);
    send(res, V.organisationPage(props).toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  });

  app.post('/listes/:id/deplacer', action('/organisation?onglet=listes', (req) => { moveChecklist(db, idOf(req), req.body?.dir === 'up' ? 'up' : 'down'); return 'Liste déplacée.'; }));

  // idées de tâches proposées par l'IA : affichées à cocher, rien n'est enregistré avant « Ajouter les cochées »
  app.post('/listes/:id/idees', wrap(async (req, res) => {
    const back0 = '/organisation?onglet=listes';
    const list = getChecklist(db, idOf(req));
    try {
      if (!list) throw new OrganisationError('Liste introuvable.');
      const existing = listChecklists(db, { applicationId: null }).find((l) => l.id === list.id)?.tasks.map((t) => t.title) ?? [];
      const items = await generateIdeas(ctx, { listTitle: list.title, existing });
      allowAppJs(res);
      return send(res, V.organisationPage({ ...boardData(req, todayStr()), onglet: 'listes', csrf, ideas: { list, items }, today: todayStr() }).toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
    } catch (e) {
      if (!(e instanceof OrganisationError)) throw e;
      return back(res, back0, e.message, true);
    }
  }));
  app.post('/listes/:id/idees/ajouter', action('/organisation?onglet=listes', (req) => {
    const titles = [].concat(req.body?.idee ?? []).map((t) => String(t).trim()).filter(Boolean).slice(0, 8);
    if (!titles.length) throw new OrganisationError('Cochez au moins une idée.');
    for (const title of titles) addTask(db, { title, checklistId: idOf(req) });
    return nb`${titles.length} tâche(s) ajoutée(s).`;
  }));
  app.post('/organisation/ajout-rapide', action('/organisation', (req) => { if (req.body?.type === 'note') { addNote(db, { body: req.body?.text, kind: 'note' }); return 'Note ajoutée.'; } const r = quickAdd(db, { text: req.body?.text, due: req.body?.due, note: req.body?.note, link: req.body?.link, priority: req.body?.priority, applicationId: req.body?.application }, todayStr()); return `Ajouté : ${r.title}${r.dueOn ? `, ${V.dueFr(r.dueOn, todayStr())}` : ''}.`; }));
  app.post('/organisation/deplacer', action('/organisation?onglet=planning', (req) => { P.moveTask(db, Number(req.body?.task), req.body?.to); return 'Tâche déplacée.'; }));
  app.post('/organisation/semaine', action('/organisation?onglet=planning', (req) => { P.saveWeekPlan(db, String(req.body?.week ?? ''), { goals: req.body?.goals, priorities: req.body?.priorities }); return 'Objectifs de la semaine enregistrés.'; }));
  app.post('/organisation/bilan', action('/organisation?onglet=bilans', (req) => { P.saveReview(db, req.body?.kind === 'month' ? 'month' : 'week', String(req.body?.period ?? ''), req.body ?? {}); return 'Bilan enregistré.'; }));
  app.post('/organisation/notes/ajouter', action('/organisation?onglet=notes', (req) => { addNote(db, { title: req.body?.title, body: req.body?.body, kind: req.body?.kind || 'note', company: req.body?.company }); return 'Note ajoutée.'; }));
}
