/**
 * Routes de la page d'une candidature (onglets, contacts, listes de tâches, entretien, notes) et de l'éditeur des modèles de listes.
 * Les écritures passent par src/organisation.js ; l'étape d'entretien et les étapes de suivi par src/applications.js.
 */
import { answerNews, backToTracking } from '../nouvelles.js';
import { canReplyTo } from '../mail/reply.js';
import * as A from '../applications.js';
import * as O from '../organisation.js';
import { pendingSuggestions } from '../suggestions.js';
import { safeJson } from '../db/jobs.js';
import { sentApplications } from './routes-reponses.js';
import { trackerState, withContact } from '../tracking.js';
import { timeline } from '../suivi-data.js';
import { originOf, originLabel } from '../sources/labels.js';
import { ongletOf } from './views-dossier.js';
import { buildInterviewPrep } from '../interview.js';
import { loadProfile } from '../profile/build.js';
import { humanPunctuation } from '../util/text.js';
import { safeBack } from './routes-suivi.js';
import * as V from './views-fiche.js';
import { redirectLocal } from './redirect.js';

/** Suivi d'une candidature, pour la page unique : contacts, tâches, notes, échanges, historique, copies gardées. */
export function dossierData(db, full) {
  const a = withContact(db, full.app);
  return {
    app: a, state: trackerState(a), origin: originLabel(originOf(full.offer.source, { via: full.offer.rawMeta?.via })),
    contacts: O.listContacts(db, a.id), lists: O.listChecklists(db, { applicationId: a.id }), templates: O.listTemplates(db),
    interview: O.getInterviewNotes(db, a.id), prep: Boolean(loadProfile(db)), notes: O.listNotes(db, { applicationId: a.id }),
    events: timeline(db, { applicationId: a.id }),
    suggestions: pendingSuggestions(db, { applicationId: a.id }), beforeRefusal: a.status === 'REJECTED' && a.applied_at ? A.statusBeforeRefusal(db, a) : null,
    messages: db.prepare('SELECT * FROM email_events WHERE application_id = ? ORDER BY COALESCE(received_at, processed_at) DESC, id DESC LIMIT 60').all(a.id).map((m) => ({ ...m, match_reasons: safeJson(m.match_reasons, []), canReply: canReplyTo(m) })),
    sent: sentApplications(db),
    snapshots: db.prepare('SELECT kind, at, cv_label, cover_letter, email_subject, recipient FROM application_snapshots WHERE application_id = ? ORDER BY at DESC, id DESC').all(a.id),
    versions: db.prepare('SELECT created_at, engine, mode, text FROM letter_versions WHERE application_id = ? ORDER BY id DESC LIMIT 20').all(a.id),
    revisions: db.prepare('SELECT * FROM application_revisions WHERE application_id = ? ORDER BY id DESC LIMIT 30').all(a.id),
    insight: db.prepare('SELECT * FROM refusal_insights WHERE application_id = ?').get(a.id),
  };
}

export function registerFicheRoutes(app, { db, ctx, config, csrf, send, back, wrap, flash, idOf, allowAppJs }) {
  const withAppJs = (res, view) => {
    allowAppJs(res);
    send(res, view.toString().replace('</body>', '<script src="/static/app.js"></script></body>'));
  };
  /** Action d'écriture : erreurs métier affichées, retour vers la page d'origine (jamais hors du site). */
  const action = (fallback, fn) => wrap((req, res) => {
    const to = safeBack(req.body?.back, typeof fallback === 'function' ? fallback(req) : fallback);
    try {
      const message = fn(req);
      return back(res, to, message ?? 'Enregistré.');
    } catch (e) {
      if (!(e instanceof O.OrganisationError || e instanceof A.WorkflowError)) throw e;
      return back(res, to, e.message, true);
    }
  });
  const appOf = (req) => { const a = A.getApplicationByJob(db, idOf(req)); if (!a) throw new O.OrganisationError('Candidature introuvable.'); return a; };
  const ficheUrl = (req, onglet = 'suivi') => `/offer/${idOf(req)}?onglet=${onglet}`;

  // ancienne adresse de la fiche : une offre et sa candidature n'ont plus qu'une page (le message affiché suit la redirection)
  app.get('/candidature/:id', (req, res) => {
    const a = A.getApplicationByJob(db, idOf(req));
    if (!a) return res.status(404).send('Candidature introuvable');
    const { tab, section } = ongletOf(req.query.onglet, a.status, { written: Boolean(a.cover_letter) });
    const hash = { echanges: 'echanges', historique: 'historique', documents: 'versions' }[req.query.onglet];
    const q = new URLSearchParams({ onglet: section ?? tab });
    for (const k of ['msg', 'err']) if (req.query[k]) q.set(k, String(req.query[k]));
    redirectLocal(res, `/offer/${a.job_id}?${q}${hash ? `#${hash}` : ''}`);
  });

  app.get('/candidature/:id/annonce.txt', (req, res) => {
    const full = A.getFull(db, idOf(req));
    if (!full) return res.status(404).send('Candidature introuvable');
    const o = full.offer;
    const text = [`${o.title}`, `${full.app.company ?? o.company ?? ''}${o.location ? ` · ${o.location}` : ''}`, o.url ? `Annonce : ${o.url}` : '', '', o.description ?? ''].join('\n');
    res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="annonce-${full.app.job_id}.txt"`, 'Cache-Control': 'no-store' });
    res.send(text);
  });

  app.post('/candidature/:id/infos', action((req) => ficheUrl(req, 'contacts'), (req) => {
    O.setApplicationInfo(db, appOf(req).id, { priority: req.body?.priority, companySite: req.body?.company_site, companyAddress: req.body?.company_address });
    return 'Informations enregistrées.';
  }));
  app.post('/candidature/:id/contacts', action((req) => ficheUrl(req, 'contacts'), (req) => { O.addContact(db, appOf(req).id, req.body ?? {}); return 'Contact ajouté.'; }));
  app.post('/candidature/:id/contacts/:cid/supprimer', action((req) => ficheUrl(req, 'contacts'), (req) => { O.deleteContact(db, appOf(req).id, Number(req.params.cid)); return 'Contact supprimé.'; }));
  // relance : décision annonce par annonce (relancer hors outil, ne pas relancer, ou revenir sur le choix)
  app.post('/candidature/:id/relance-decision', action('/candidatures?vue=relances', (req) => {
    A.setRelanceDecision(db, idOf(req), String(req.body?.value ?? ''));
    return req.body?.value === 'pas_de_relance' ? 'Pas de relance pour cette candidature.' : req.body?.value === 'relancer' ? 'Relance prévue.' : 'Décision retirée.';
  }));
  app.post('/candidature/:id/remettre', action('/candidatures?vue=relances', (req) => { backToTracking(ctx, idOf(req)); return 'De retour dans le suivi.'; }));
  app.post('/candidature/:id/nouvelles', action('/candidatures?vue=relances', (req) => answerNews(ctx, idOf(req), String(req.body?.value ?? ''))));
  app.post('/candidature/:id/notes', action((req) => ficheUrl(req, 'notes'), (req) => { O.addNote(db, { title: req.body?.title, body: req.body?.body, applicationId: appOf(req).id }); return 'Note ajoutée.'; }));
  app.post('/candidature/:id/entretien', action((req) => ficheUrl(req, 'entretien'), (req) => { O.saveInterviewNotes(db, appOf(req).id, req.body ?? {}); return 'Préparation enregistrée.'; }));
  app.post('/candidature/:id/entretien/preremplir', action((req) => ficheUrl(req, 'entretien'), (req) => {
    const prep = buildInterviewPrep(ctx, idOf(req));
    if (!prep) throw new O.OrganisationError('Importez d’abord votre CV : le préremplissage s’appuie sur votre profil.');
    const lines = (x) => [].concat(x ?? []).map((v) => (typeof v === 'string' ? v : v?.text ?? v?.point ?? '')).filter(Boolean);
    O.saveInterviewNotes(db, appOf(req).id, {
      company_knowledge: humanPunctuation(lines(prep.whyCompany).join('\n')),
      pitch: humanPunctuation(prep.pitch30s ?? ''),
      achievements: humanPunctuation((prep.topExperiences ?? []).map((e) => `${e.title} (${e.employer}, ${e.period}) : ${e.bullet}`).join('\n')),
      questions: humanPunctuation(lines(prep.askRecruiter).join('\n')),
    }, { onlyEmpty: true });
    return 'Champs vides préremplis ; vos saisies sont conservées.';
  }));

  // notes (communes à la fiche et à « Mon organisation »)
  app.post('/notes/:id/modifier', action('/organisation', (req) => { O.updateNote(db, idOf(req), { title: req.body?.title, body: req.body?.body, kind: req.body?.kind || undefined, company: req.body?.company }); return 'Note enregistrée.'; }));
  app.post('/notes/:id/supprimer', action('/organisation', (req) => { O.deleteNote(db, idOf(req)); return 'Note supprimée.'; }));

  // listes de tâches
  app.post('/listes/ajouter', action('/candidatures', (req) => {
    const applicationId = Number(req.body?.application) || null;
    if (req.body?.modele) O.applyTemplate(db, Number(req.body.modele), { applicationId, baseDate: new Date().toISOString().slice(0, 10) });
    else O.createChecklist(db, { applicationId, title: req.body?.title });
    return 'Liste ajoutée.';
  }));
  app.post('/listes/:id/renommer', action('/candidatures', (req) => { O.renameChecklist(db, idOf(req), req.body?.title); return 'Liste renommée.'; }));
  app.post('/listes/:id/dupliquer', action('/candidatures', (req) => { O.duplicateChecklist(db, idOf(req)); return 'Liste dupliquée.'; }));
  app.post('/listes/:id/supprimer', action('/candidatures', (req) => { O.deleteChecklist(db, idOf(req)); return 'Liste supprimée.'; }));
  app.post('/listes/:id/modele', action('/candidatures', (req) => { O.checklistToTemplate(db, idOf(req), req.body?.name); return 'Modèle enregistré : retrouvez-le dans « Modèles de listes ».'; }));
  app.post('/taches/:id/modifier', action('/candidatures', (req) => { O.updateTask(db, idOf(req), { title: req.body?.title, description: req.body?.description, dueOn: req.body?.due_on, priority: [].concat(req.body?.priority).at(-1) }); return 'Tâche modifiée.'; }));

  // éditeur des modèles de listes
  app.get('/organisation/modeles', (req, res) => withAppJs(res, V.templatesPage({ templates: O.listTemplates(db), csrf, ...flash(req) })));
  app.post('/organisation/modeles/enregistrer', action('/organisation/modeles', (req) => {
    O.saveTemplate(db, { id: Number(req.body?.id) || null, name: req.body?.name, items: req.body?.items !== undefined ? O.parseTemplateText(req.body.items) : O.templateFromForm(req.body) });
    return 'Modèle enregistré.';
  }));
  app.post('/organisation/modeles/dupliquer', action('/organisation/modeles', (req) => { O.duplicateTemplate(db, Number(req.body?.id)); return 'Modèle dupliqué.'; }));
  app.post('/organisation/modeles/supprimer', action('/organisation/modeles', (req) => { O.deleteTemplate(db, Number(req.body?.id)); return 'Modèle supprimé.'; }));
}
