/**
 * RÉPONSES REÇUES ET SUGGESTIONS DE STATUT. Un message d'un recruteur ne change JAMAIS le statut d'une candidature : il propose un changement
 * que l'utilisateur accepte ou refuse. Un message dont la candidature est incertaine attend qu'il la choisisse.
 */
import { getApplicationByJob, setStatus, correctStatus, WorkflowError, TRANSITIONS } from './applications.js';
import { logEvent } from './events.js';
import { SUGGESTED_BY_CATEGORY, statutLabel } from './statuts.js';
import { CATEGORIES, classifyByRules } from './mail/classify.js';
import { nextActionFor } from './mail/next-action.js';
import { extractRefusalInsight, saveRefusalInsight } from './insights.js';
import { safeJson } from './db/jobs.js';
import { now } from './db/index.js';

const eventOf = (db, id) => {
  const ev = db.prepare("SELECT * FROM email_events WHERE id = ? AND direction = 'in'").get(Number(id));
  if (!ev) throw new WorkflowError('Message introuvable.');
  return ev;
};

/** Statut proposé pour ce type de réponse, ou null s'il n'y a rien à proposer. */
export function suggestedStatus(category, app) {
  const to = SUGGESTED_BY_CATEGORY[category];
  if (!to || !app?.applied_at || app.status === to) return null;
  if (app.status === 'CLOSED' && to === 'REJECTED') return null; // déjà classée : un refus n'y change rien ; un entretien ou une offre, si
  if (to === 'INTERVIEW' && app.status === 'OFFER') return null; // déjà plus avancée
  return to;
}

/** Conséquences d'une réponse rattachée : date de réponse, note, suggestion. Le statut n'est pas touché. */
export function applyReply(ctx, event, app) {
  const { db } = ctx;
  if (event.category === 'AUTO_REPLY') return null; // un accusé de réception n'est pas une réponse
  const at = event.received_at ?? now();
  const flags = event.body ? classifyByRules({ subject: event.subject, body: event.body, from: event.from_addr }).flags : [];
  const action = nextActionFor(event.category, flags);
  const note = `${CATEGORIES[event.category] ?? 'Réponse'}${flags.includes('availability') ? ' (+ demande de disponibilités)' : ''} — « ${String(event.subject ?? '').slice(0, 80)} »`;
  db.prepare("UPDATE applications SET response_at = CASE WHEN response_at IS NULL OR response_at > ? THEN ? ELSE response_at END, updated_at = ?, notes = TRIM(COALESCE(notes,'') || char(10) || ?) WHERE id = ?")
    .run(at, at, now(), `[${at.slice(0, 10)}] ${note}${action.code === 'none' ? '' : ` → à faire : ${action.label}`}`, app.id);
  const to = suggestedStatus(event.category, app);
  if (!to) return null;
  // une seule suggestion en attente par candidature : la plus récente
  db.prepare("UPDATE status_suggestions SET state = 'obsolete', decided_at = ? WHERE application_id = ? AND state = 'pending'").run(now(), app.id);
  const id = Number(db.prepare("INSERT INTO status_suggestions (application_id, email_event_id, from_status, to_status, confidence, state, created_at) VALUES (?,?,?,?,?,'pending',?)")
    .run(app.id, event.id, app.status, to, event.confidence ?? null, now()).lastInsertRowid);
  return { id, to };
}

const SELECT = `SELECT s.*, a.job_id, a.status AS current_status, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title,
    e.subject, e.snippet, e.from_addr, e.from_name, e.received_at, e.category, e.match_level, e.match_reasons
  FROM status_suggestions s JOIN applications a ON a.id = s.application_id JOIN job_offers j ON j.id = a.job_id LEFT JOIN email_events e ON e.id = s.email_event_id`;
const view = (r) => ({ ...r, match_reasons: safeJson(r.match_reasons, []), label: statutLabel(r.to_status), fromLabel: statutLabel(r.current_status) });
export const pendingSuggestions = (db, { applicationId = null, limit = 50 } = {}) => db.prepare(`${SELECT} WHERE s.state = 'pending' ${applicationId ? 'AND s.application_id = ?' : ''} ORDER BY s.id DESC LIMIT ?`).all(...(applicationId ? [applicationId] : []), limit).map(view);

const pendingById = (db, id) => {
  const s = db.prepare(`${SELECT} WHERE s.id = ?`).get(Number(id));
  if (!s) throw new WorkflowError('Suggestion introuvable.');
  if (s.state !== 'pending') throw new WorkflowError('Cette suggestion a déjà été traitée.');
  return s;
};

/** Accepte la suggestion : le statut change, avec une trace dans l'historique. */
export function acceptSuggestion(ctx, id) {
  const { db } = ctx;
  const s = pendingById(db, id);
  const app = getApplicationByJob(db, s.job_id);
  return db.transaction(() => {
    const note = `suggestion acceptée${s.subject ? ` : « ${String(s.subject).slice(0, 80)} »` : ''}`;
    const res = TRANSITIONS[app.status]?.includes(s.to_status) ? setStatus(ctx, s.job_id, s.to_status, { note }) : correctStatus(ctx, s.job_id, s.to_status, { note });
    db.prepare("UPDATE status_suggestions SET state = 'accepted', decided_at = ? WHERE id = ?").run(now(), s.id);
    if (s.to_status === 'REJECTED' && s.email_event_id) {
      const ins = extractRefusalInsight(db.prepare('SELECT body FROM email_events WHERE id = ?').get(s.email_event_id)?.body ?? '');
      if (ins.found) saveRefusalInsight(db, app.id, ins, 'email'); // seuls les éléments EXPLICITES du message sont conservés
    }
    return res;
  })();
}

/** Refuse la suggestion : le statut ne bouge pas ; le type du message peut être corrigé en même temps. */
export function refuseSuggestion(ctx, id, { category = null } = {}) {
  const { db } = ctx;
  const s = pendingById(db, id);
  return db.transaction(() => {
    db.prepare("UPDATE status_suggestions SET state = 'refused', decided_at = ? WHERE id = ?").run(now(), s.id);
    logEvent(db, s.application_id, 'suggestion', { from: s.current_status, detail: `« ${statutLabel(s.to_status)} » refusée` });
    // un refus ou un entretien démenti ne doit plus compter comme tel dans les statistiques
    if (s.email_event_id) db.prepare('UPDATE email_events SET category = ?, next_action = NULL WHERE id = ?').run(CATEGORIES[category] ? category : 'OTHER', s.email_event_id);
    refreshResponseDate(db, s.application_id);
    return getApplicationByJob(db, s.job_id);
  })();
}

/** Date de première réponse, recalculée depuis les messages rattachés (après un détachement ou un reclassement). */
export function refreshResponseDate(db, applicationId) {
  const at = db.prepare("SELECT MIN(COALESCE(received_at, processed_at)) d FROM email_events WHERE application_id = ? AND direction IN ('in','manual') AND COALESCE(category,'') <> 'AUTO_REPLY'").get(applicationId).d;
  db.prepare('UPDATE applications SET response_at = ?, updated_at = ? WHERE id = ?').run(at ?? null, now(), applicationId);
}

const EVENT_VIEW = (r) => ({ ...r, candidates: safeJson(r.candidates, []), match_reasons: safeJson(r.match_reasons, []) });
/** Messages de recruteurs dont la candidature est incertaine. */
export const messagesToAttach = (db, { limit = 30 } = {}) => db.prepare("SELECT * FROM email_events WHERE application_id IS NULL AND direction = 'in' AND match_level = 'doute' ORDER BY COALESCE(received_at, processed_at) DESC LIMIT ?").all(limit).map(EVENT_VIEW);
export const messageById = (db, id) => EVENT_VIEW(eventOf(db, id));

/** Rattache (ou déplace) un message vers la candidature choisie par l'utilisateur. */
export function attachMessage(ctx, eventId, jobId) {
  const { db, logger } = ctx;
  const ev = eventOf(db, eventId);
  const app = getApplicationByJob(db, Number(jobId));
  if (!app?.applied_at) throw new WorkflowError('Choisissez une candidature envoyée.');
  if (ev.application_id === app.id) return { app, suggestion: null };
  return db.transaction(() => {
    detachFrom(db, ev);
    db.prepare("UPDATE email_events SET application_id = ?, match_level = 'manuel', candidates = NULL, match_reasons = ? WHERE id = ?").run(app.id, JSON.stringify(['choisi par vous']), ev.id);
    const suggestion = applyReply(ctx, { ...ev, application_id: app.id }, app);
    logger?.log({ source: 'inbox', offer: app.job_title, action: 'reply.attach', result: 'message rattaché par vous' });
    return { app: getApplicationByJob(db, app.job_id), suggestion };
  })();
}

function detachFrom(db, ev) {
  if (!ev.application_id) return;
  db.prepare("UPDATE status_suggestions SET state = 'obsolete', decided_at = ? WHERE email_event_id = ? AND state = 'pending'").run(now(), ev.id);
  db.prepare('UPDATE email_events SET application_id = NULL WHERE id = ?').run(ev.id);
  // une réponse préparée pour l'ancienne candidature ne vaut plus : ses références seraient fausses
  db.prepare('DELETE FROM reply_drafts WHERE email_event_id = ?').run(ev.id);
  refreshResponseDate(db, ev.application_id);
}

/** Le message ne concerne aucune candidature : il est mis de côté et son texte est effacé. */
export function ignoreMessage(ctx, eventId) {
  const { db } = ctx;
  const ev = eventOf(db, eventId);
  db.transaction(() => {
    detachFrom(db, ev);
    db.prepare("UPDATE email_events SET match_level = 'ignore', body = NULL, snippet = NULL, candidates = NULL, next_action = NULL WHERE id = ?").run(ev.id);
  })();
}

/** Corrige le type d'un message (refus, entretien, accusé de réception…) et propose le statut correspondant. */
export function reclassifyMessage(ctx, eventId, category) {
  const { db } = ctx;
  if (!CATEGORIES[category]) throw new WorkflowError('Type de message inconnu.');
  const ev = eventOf(db, eventId);
  return db.transaction(() => {
    const action = nextActionFor(category);
    db.prepare('UPDATE email_events SET category = ?, confidence = 1, next_action = ? WHERE id = ?').run(category, action.code === 'none' ? null : action.label, ev.id);
    db.prepare("UPDATE status_suggestions SET state = 'obsolete', decided_at = ? WHERE email_event_id = ? AND state = 'pending'").run(now(), ev.id);
    if (!ev.application_id) return null;
    refreshResponseDate(db, ev.application_id);
    const app = db.prepare('SELECT * FROM applications WHERE id = ?').get(ev.application_id);
    return applyReply(ctx, { ...ev, category, confidence: 1 }, app);
  })();
}
