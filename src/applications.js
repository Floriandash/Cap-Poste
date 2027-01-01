import { postingNotes } from './intake/posting-guard.js';
import { now } from './db/index.js';
import { hydrate, safeJson, ACTIVE_RESUME_SQL } from './db/jobs.js';
import { selectResume } from './documents/cv-select.js';
import { effectiveLetterMode, LETTER_MODES, normalizeLetterMode } from './documents/letter-mode.js';
import { loadProfile } from './profile/build.js';
import { arrangeCv } from './documents/render.js';
import { saveRefusalInsight, normalizeSkillIds } from './insights.js';
import { logEvent } from './events.js';
import { withMeasure } from './metrics.js';
import { correctionTargets, statutLabel, SENT_STATUTS } from './statuts.js';

export const TRANSITIONS = {
  DISCOVERED: ['REVIEW', 'CLOSED'],
  REVIEW: ['READY', 'DISCOVERED', 'CLOSED'],
  READY: ['APPROVED', 'REVIEW', 'CLOSED'],
  APPROVED: ['READY', 'APPLIED', 'CLOSED'],
  APPLIED: ['REJECTED', 'INTERVIEW', 'OFFER', 'CLOSED'],
  INTERVIEW: ['OFFER', 'REJECTED', 'CLOSED'],
  OFFER: ['REJECTED', 'CLOSED'],
  REJECTED: ['CLOSED'],
  CLOSED: ['REVIEW'],
};

export class WorkflowError extends Error {}

export function getApplicationByJob(db, jobId) {
  return db.prepare('SELECT * FROM applications WHERE job_id = ?').get(jobId);
}

export function getFull(db, jobId) {
  const row = db.prepare('SELECT * FROM job_offers WHERE id = ?').get(jobId);
  if (!row) return null;
  const app = getApplicationByJob(db, jobId);
  const offer = hydrate(row);
  const raw = safeJson(row.raw, {});
  return { offer: { ...offer, rawMeta: raw }, app, why: safeJson(row.why_match, []), alerts: postingNotes(row.description), vigilance: safeJson(row.vigilance, []), breakdown: safeJson(row.score_breakdown, null) };
}

/** La file d'envoi suit la candidature : plus aucune ligne en attente dès qu'elle n'est plus « approuvée ». */
function closeQueue(db, appId, applied, note) {
  const at = now();
  if (applied) db.prepare("UPDATE send_queue SET status = 'done', done_at = ?, detail = 'déposée par vous' WHERE application_id = ? AND status = 'manual'").run(at, appId);
  db.prepare("UPDATE send_queue SET status = 'cancelled', done_at = ?, detail = ? WHERE application_id = ? AND status IN ('pending','manual')").run(at, applied ? 'déclarée envoyée par vous' : (note ?? 'approbation retirée'), appId);
}

export function setStatus({ db, logger }, jobId, to, { note, extra = {} } = {}) {
  const app = getApplicationByJob(db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (app.status === to) return app;
  if (!TRANSITIONS[app.status]?.includes(to)) throw new WorkflowError(`Transition interdite : « ${statutLabel(app.status)} » → « ${statutLabel(to)} ». Utilisez « Corriger le statut » si le statut actuel est faux.`);
  return writeStatus({ db, logger }, app, to, { note, extra });
}

/** Écriture unique du statut : note, file d'envoi, journal et suggestions en attente restent cohérents. */
function writeStatus({ db, logger }, app, to, { note, extra = {}, kind = 'status' }) {
  const sets = ['status = ?', 'updated_at = ?'];
  const vals = [to, now()];
  for (const [k, v] of Object.entries(extra)) (sets.push(`${k} = ?`), vals.push(v));
  if (note) (sets.push(`notes = ?`), vals.push([app.notes, `[${now().slice(0, 10)}] ${note}`].filter(Boolean).join('\n')));
  db.prepare(`UPDATE applications SET ${sets.join(', ')} WHERE id = ?`).run(...vals, app.id);
  if (app.status === 'APPROVED') closeQueue(db, app.id, to === 'APPLIED', note);
  logEvent(db, app.id, kind, { from: app.status, to, detail: note ?? null });
  // une suggestion faite pour l'ancien statut n'a plus de sens
  db.prepare("UPDATE status_suggestions SET state = 'obsolete', decided_at = ? WHERE application_id = ? AND state = 'pending'").run(now(), app.id);
  logger?.log({ source: 'applications', offer: app.job_title, action: `status.${to}`, result: `${app.status} → ${to}${note ? ' — ' + note : ''}` });
  return getApplicationByJob(db, app.job_id);
}

/**
 * CORRECTION MANUELLE d'un statut faux (réponse mal interprétée, erreur de clic). Contrairement à `setStatus`, le retour en arrière est permis,
 * mais jamais vers « Validée » (une validation passe par la relecture) ni vers « Envoyée » sans envoi enregistré. Journalisée à part :
 * une étape corrigée ne compte plus dans les statistiques.
 */
export function correctStatus(ctx, jobId, to, { note = '' } = {}) {
  const app = getApplicationByJob(ctx.db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (app.status === to) return app;
  if (!correctionTargets(app).includes(to)) throw new WorkflowError(`Cette candidature ne peut pas être corrigée vers « ${statutLabel(to)} ».`);
  return ctx.db.transaction(() => {
    if (app.status === 'REJECTED') ctx.db.prepare("DELETE FROM refusal_insights WHERE application_id = ? AND source = 'email'").run(app.id); // motif lu dans un message mal interprété
    return writeStatus(ctx, app, to, { note: ['correction manuelle', String(note).trim().slice(0, 200)].filter(Boolean).join(' : '), kind: 'correction' });
  })();
}

/** Statut à retrouver si le refus est annulé : celui d'avant le refus. */
export function statusBeforeRefusal(db, app) {
  const ev = db.prepare("SELECT from_status FROM app_events WHERE application_id = ? AND to_status = 'REJECTED' AND from_status IS NOT NULL ORDER BY at DESC, id DESC").get(app.id);
  if (ev && ['APPLIED', 'INTERVIEW', 'OFFER'].includes(ev.from_status)) return ev.from_status;
  return app.interview_at ? 'INTERVIEW' : 'APPLIED';
}

/** Annule un refus détecté ou noté à tort ; le message à l'origine du refus est reclassé « autre » pour ne plus compter comme un refus. */
export function undoRefusal(ctx, jobId) {
  const { db } = ctx;
  const app = getApplicationByJob(db, jobId);
  if (!app || app.status !== 'REJECTED') throw new WorkflowError('Cette candidature n’est pas refusée.');
  return db.transaction(() => {
    const to = statusBeforeRefusal(db, app);
    db.prepare("UPDATE email_events SET category = 'OTHER', next_action = NULL WHERE application_id = ? AND category = 'REFUSAL'").run(app.id);
    return correctStatus(ctx, jobId, app.applied_at ? to : 'CLOSED', { note: 'refus annulé' });
  })();
}

/** « Préparer candidature » : choisit le CV (et, depuis la phase 5, génère la lettre) puis passe en READY. */
export async function prepareApplication(ctx, jobId, opts = {}) {
  // durée de préparation et appels IA mesurés pour chaque offre (preuve de l'objectif « ≤ 2 appels IA par candidature »)
  return withMeasure(ctx, { jobId, kind: 'prepare' }, () => prepareApplicationNow(ctx, jobId, opts));
}

async function prepareApplicationNow(ctx, jobId, { prepareDocuments } = {}) {
  const { db } = ctx;
  const full = getFull(db, jobId);
  if (!full) throw new WorkflowError('Offre introuvable');
  let app = full.app;
  if (['DISCOVERED', 'CLOSED'].includes(app.status)) app = setStatus(ctx, jobId, 'REVIEW');
  if (app.status === 'APPROVED' || app.status === 'APPLIED') throw new WorkflowError(`Candidature déjà ${app.status === 'APPLIED' ? 'envoyée' : 'approuvée'}`);
  if (!app.cv_resume_id) {
    const resumes = db.prepare(`SELECT * FROM resumes WHERE ${ACTIVE_RESUME_SQL} ORDER BY id`).all();
    const pick = await selectResume({ resumes, offer: full.offer, llm: ctx.llm, search: ctx.config?.search, useAi: ctx.config?.ai?.cvSelectAi });
    if (pick) db.prepare('UPDATE applications SET cv_resume_id=?, cv_used=?, cv_reason=?, updated_at=? WHERE id=?').run(pick.resume.id, pick.resume.label, pick.reason, now(), app.id);
  }
  // la lettre s'inspire de VOTRE modèle s'il existe, sinon elle est rédigée à partir du CV et de l'annonce
  if (prepareDocuments) {
    const r = await prepareDocuments(ctx, jobId);
    if (r?.incomplete) throw new WorkflowError(r.message); // annonce illisible : pas de lettre inventée
  }
  return app.status === 'READY' ? getApplicationByJob(db, jobId) : setStatus(ctx, jobId, 'READY');
}

export function approve(ctx, jobId) {
  const app = getApplicationByJob(ctx.db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (app.status !== 'READY') throw new WorkflowError('Préparez la candidature avant de l’approuver');
  if (!app.cv_resume_id) throw new WorkflowError('Aucun CV sélectionné');
  const offer = ctx.db.prepare('SELECT * FROM job_offers WHERE id = ?').get(jobId);
  const mode = effectiveLetterMode(app, offer).mode;
  if (ctx.requireLetter !== false && mode !== 'none' && !(app.cover_letter ?? '').trim()) throw new WorkflowError('Aucune lettre de motivation : générez ou rédigez-la avant d’approuver (ou choisissez « aucune lettre »)');
  const res = setStatus(ctx, jobId, 'APPROVED');
  takeSnapshot(ctx, jobId, 'approved');
  return res;
}

export const revoke = (ctx, jobId) => setStatus(ctx, jobId, 'READY');
export const dismiss = (ctx, jobId, note = 'écartée par le candidat') => setStatus(ctx, jobId, 'CLOSED', { note });
/** Rouvre une candidature clôturée. Déjà envoyée : elle retrouve son suivi (jamais « à préparer », qui permettrait un second envoi). */
export function reopen(ctx, jobId) {
  const app = getApplicationByJob(ctx.db, jobId);
  if (app?.status !== 'CLOSED' || !app.applied_at) return setStatus(ctx, jobId, 'REVIEW');
  const before = ctx.db.prepare("SELECT from_status FROM app_events WHERE application_id = ? AND to_status = 'CLOSED' ORDER BY at DESC, id DESC").get(app.id)?.from_status;
  return correctStatus(ctx, jobId, SENT_STATUTS.includes(before) ? before : 'APPLIED', { note: 'réouverte' });
}

/** Marque comme envoyée (candidature déposée par vos soins ou envoyée par l'agent). Exige l'approbation préalable. */
export function markApplied(ctx, jobId, { note = 'déposée manuellement par le candidat', at = now(), recipient = null, via = 'declared' } = {}) {
  // tout ou rien : si une étape échoue (journal, instantané), le statut n'avance pas
  return ctx.db.transaction(() => {
    const res = setStatus(ctx, jobId, 'APPLIED', { note, extra: { applied_at: at, submitted_via: via } });
    const app = getApplicationByJob(ctx.db, jobId);
    if (!ctx.db.prepare("SELECT 1 FROM application_snapshots WHERE application_id = ? AND kind = 'sent'").get(app.id)) takeSnapshot(ctx, jobId, 'sent', { recipient: recipient ?? 'déposée par le candidat (portail / autre)' });
    return res;
  })();
}

/**
 * Candidature envoyée HORS de l'outil (site, e-mail, réseau) : enregistrée directement comme envoyée, sans passer par l'approbation
 * (elle n'a pas été préparée ici). Refusée si la candidature est déjà envoyée ou plus avancée.
 */
export function recordExternalApplication(ctx, jobId, { at = new Date().toISOString(), note = 'envoyée hors de l’outil' } = {}) {
  const { db, logger } = ctx;
  const app = getApplicationByJob(db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (!['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'].includes(app.status)) throw new WorkflowError(`Déjà suivie (${app.status})`);
  return db.transaction(() => {
    db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ?, submitted_via = 'declared', updated_at = ?, notes = ? WHERE id = ?")
      .run(at, now(), [app.notes, `[${now().slice(0, 10)}] ${note}`].filter(Boolean).join('\n'), app.id);
    closeQueue(db, app.id, true, note);
    if (!db.prepare("SELECT 1 FROM application_snapshots WHERE application_id = ? AND kind = 'sent'").get(app.id)) takeSnapshot(ctx, jobId, 'sent', { recipient: 'envoyée hors de l’outil' });
    logEvent(db, app.id, 'status', { from: app.status, to: 'APPLIED', detail: note, at });
    logger?.log({ source: 'applications', offer: app.job_title, action: 'status.APPLIED', result: `${app.status} → APPLIED (hors outil) — ${note}` });
    return getApplicationByJob(db, jobId);
  })();
}

/**
 * Action du tableau de suivi : appel, entretien planifié, relance faite, ou refus (même effet qu'une réponse « refus »).
 * kind : appel | entretien | relance | refus. `at` : date-heure (entretien/appel) ou date (relance).
 */
export function recordTracking(ctx, jobId, { kind, at = '', place = '', note = '' }) {
  const { db, logger } = ctx;
  const app = getApplicationByJob(db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (kind === 'refus') return recordOutcome(ctx, jobId, { type: 'REFUSAL', note, at: at || now() });
  if (!app.applied_at) throw new WorkflowError('Renseignez d’abord l’envoi de la candidature');
  if (['REJECTED', 'OFFER', 'CLOSED'].includes(app.status)) throw new WorkflowError(`Candidature close (${app.status})`);
  const cols = { appel: 'call_at', entretien: 'interview_at', relance: 'relance_at' };
  if (!cols[kind]) throw new WorkflowError('Étape inconnue');
  const when = at || (kind === 'relance' ? now().slice(0, 10) : now().slice(0, 16));
  if (Number.isNaN(new Date(when).getTime())) throw new WorkflowError('Date invalide');
  return db.transaction(() => {
    db.prepare(`UPDATE applications SET ${cols[kind]} = ?, ${kind === 'entretien' ? 'interview_place = ?, ' : ''}updated_at = ?, notes = TRIM(COALESCE(notes,'') || char(10) || ?) WHERE id = ?`)
      .run(...[when, ...(kind === 'entretien' ? [place || null] : []), now(), `[${now().slice(0, 10)}] ${kind}${kind === 'relance' ? ' (relance faite)' : ` prévu le ${when.replace('T', ' ')}`}${note ? ` · ${note}` : ''}`], app.id);
    logEvent(db, app.id, kind, { detail: [when.replace('T', ' '), place, note].filter(Boolean).join(' · ') });
    if (kind === 'entretien' && app.status === 'APPLIED') setStatus(ctx, jobId, 'INTERVIEW');
    logger?.log({ source: 'applications', offer: app.job_title, action: `tracking.${kind}`, result: when });
    return getApplicationByJob(db, jobId);
  })();
}

/**
 * Décision de relance, candidature par candidature : relancer ou ne pas relancer.
 * '' remet la décision à zéro (la règle par défaut s'applique : relance proposée seulement si un contact est connu).
 */
export function setRelanceDecision(db, jobId, value) {
  if (!['relancer', 'pas_de_relance', ''].includes(String(value ?? ''))) throw new WorkflowError('Décision de relance inconnue.');
  const app = getApplicationByJob(db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (app.status !== 'APPLIED' || app.response_at) throw new WorkflowError('Une relance ne se décide que pour une candidature envoyée, sans réponse.');
  db.prepare('UPDATE applications SET relance_decision = ?, updated_at = ? WHERE id = ?').run(value || null, now(), app.id);
  return getApplicationByJob(db, jobId);
}

/** Historique : une ligne par champ réellement modifié. */
export function recordRevision(db, appId, field, oldValue, newValue, actor = 'candidat') {
  if ((oldValue ?? '') === (newValue ?? '')) return false;
  db.prepare('INSERT INTO application_revisions (application_id, at, field, old_value, new_value, actor) VALUES (?,?,?,?,?,?)').run(appId, now(), field, oldValue ?? null, newValue ?? null, actor);
  return true;
}

/**
 * Fige ce qui a été validé (approved) puis envoyé (sent) : CV exact (empreinte du PDF ou arrangement du CV adapté),
 * lettre, objet et texte de l'e-mail. C'est la source de l'Application Pack.
 */
export function takeSnapshot(ctx, jobId, kind, { recipient = null } = {}) {
  const { db } = ctx;
  const app = getApplicationByJob(db, jobId);
  const offer = hydrate(db.prepare('SELECT * FROM job_offers WHERE id = ?').get(jobId));
  const resume = app.cv_resume_id ? db.prepare('SELECT id, label, sha256 FROM resumes WHERE id = ?').get(app.cv_resume_id) : null;
  let arrangement = null;
  if (app.cv_variant === 'adapted') {
    const profile = loadProfile(db);
    if (profile) arrangement = JSON.stringify(arrangeCv(profile, offer));
  }
  db.prepare(`INSERT INTO application_snapshots (application_id, kind, at, cv_resume_id, cv_label, cv_sha256, cv_variant, cv_arrangement, letter_mode, cover_letter, email_subject, email_body, recipient)
              VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(app.id, kind, now(), resume?.id ?? null, resume?.label ?? null, resume?.sha256 ?? null, app.cv_variant, arrangement, effectiveLetterMode(app, offer).mode, app.cover_letter, app.email_subject, app.email_body, recipient);
}

export function updateDraft({ db, logger }, jobId, { cv_resume_id, cv_variant, letter_mode, cover_letter, short_message, email_subject, email_body, notes }) {
  const app = getApplicationByJob(db, jobId);
  if (!app) throw new WorkflowError('Candidature introuvable');
  if (['APPLIED', 'REJECTED', 'INTERVIEW', 'OFFER'].includes(app.status)) throw new WorkflowError('Candidature déjà envoyée : modification impossible');
  const sets = [];
  const vals = [];
  const add = (k, v) => (sets.push(`${k} = ?`), vals.push(v));
  if (cv_resume_id !== undefined) {
    const r = db.prepare('SELECT * FROM resumes WHERE id = ?').get(Number(cv_resume_id));
    if (!r || safeJson(r.analysis, {}).archived) throw new WorkflowError('CV inconnu ou supprimé');
    add('cv_resume_id', r.id);
    add('cv_used', r.label);
    add('cv_reason', 'choisi par vous');
    recordRevision(db, app.id, 'cv_resume_id', String(app.cv_resume_id ?? ''), String(r.id));
  }
  if (letter_mode !== undefined) {
    const lm = letter_mode === '' ? null : normalizeLetterMode(letter_mode);
    if (lm !== null && !LETTER_MODES[lm]) throw new WorkflowError('Mode de lettre inconnu');
    add('letter_mode', lm);
    recordRevision(db, app.id, 'letter_mode', app.letter_mode, lm);
  }
  if (cv_variant !== undefined) {
    if (!['original', 'adapted'].includes(cv_variant)) throw new WorkflowError('Version de CV inconnue');
    add('cv_variant', cv_variant);
    recordRevision(db, app.id, 'cv_variant', app.cv_variant, cv_variant);
  }
  if (cover_letter !== undefined) (add('cover_letter', cover_letter), recordRevision(db, app.id, 'cover_letter', app.cover_letter, cover_letter));
  if (short_message !== undefined) (add('short_message', short_message), recordRevision(db, app.id, 'short_message', app.short_message, short_message));
  if (email_subject !== undefined) (add('email_subject', email_subject), recordRevision(db, app.id, 'email_subject', app.email_subject, email_subject));
  if (email_body !== undefined) (add('email_body', email_body), recordRevision(db, app.id, 'email_body', app.email_body, email_body));
  if (notes !== undefined) add('notes', notes);
  const contentChanged = [cv_resume_id, cv_variant, letter_mode, cover_letter, short_message, email_subject, email_body].some((v) => v !== undefined);
  add('updated_at', now());
  db.prepare(`UPDATE applications SET ${sets.join(', ')} WHERE id = ?`).run(...vals, app.id);
  let revoked = false;
  if (app.status === 'APPROVED' && contentChanged) {
    // toute modification retire l'approbation : ce qui sera envoyé doit être ce que vous avez validé
    setStatus({ db, logger }, jobId, 'READY', { note: 'modifiée après approbation — à réapprouver' });
    // l'envoi programmé (file « À valider ») est annulé : ce qui part doit être exactement ce que vous avez relu
    db.prepare("UPDATE send_queue SET status = 'cancelled', done_at = ?, detail = 'modifiée après validation' WHERE application_id = ? AND status IN ('pending','manual')").run(now(), app.id);
    revoked = true;
  }
  logger?.log({ source: 'web', offer: app.job_title, action: 'draft.update', result: `champs : ${sets.map((s) => s.split(' ')[0]).filter((x) => x !== 'updated_at').join(', ')}${revoked ? ' (approbation retirée)' : ''}` });
  return { revoked };
}

export const OUTCOMES = { REFUSAL: 'Refus', INTERVIEW: 'Invitation à un entretien', AVAILABILITY: 'Demande de disponibilités', INFO_REQUEST: "Demande d'informations", POSITIVE: 'Réponse positive', OFFER: 'Proposition (offre)' };

/**
 * Enregistrement MANUEL d'une réponse (téléphone, LinkedIn, courrier…) : mêmes effets qu'une réponse détectée par la boîte
 * de réception (response_at, statut) — les statistiques restent donc cohérentes. Pour un refus, la raison / compétences /
 * niveau / profil retenu peuvent être saisis (jamais déduits).
 */
export function recordOutcome(ctx, jobId, { type, note = '', reason = null, skills = [], experienceLevel = null, profileType = null, at = now() }) {
  const { db, logger } = ctx;
  if (!OUTCOMES[type]) throw new WorkflowError('Type de réponse inconnu');
  const app = getApplicationByJob(db, jobId);
  if (!app || !app.applied_at) throw new WorkflowError('Enregistrez une réponse seulement pour une candidature envoyée');
  db.prepare("INSERT INTO email_events (application_id, direction, message_id, from_addr, subject, received_at, category, snippet, processed_at) VALUES (?,?,?,?,?,?,?,?,?)").run(app.id, 'manual', null, null, `Réponse saisie manuellement : ${OUTCOMES[type]}`, at, type, String(note).slice(0, 300), now());
  logEvent(db, app.id, 'reponse', { detail: type, at });
  db.prepare("UPDATE applications SET response_at = COALESCE(response_at, ?), updated_at = ?, notes = TRIM(COALESCE(notes,'') || char(10) || ?) WHERE id = ?").run(at, now(), `[${at.slice(0, 10)}] ${OUTCOMES[type]} (saisi)${note ? ' — ' + String(note).slice(0, 120) : ''}`, app.id);
  try {
    if (type === 'REFUSAL') setStatus(ctx, jobId, 'REJECTED');
    if (type === 'INTERVIEW' && app.status === 'APPLIED') setStatus(ctx, jobId, 'INTERVIEW');
    if (type === 'OFFER' && ['APPLIED', 'INTERVIEW'].includes(app.status)) setStatus(ctx, jobId, 'OFFER');
  } catch (e) {
    if (!(e instanceof WorkflowError)) throw e;
  }
  if (type === 'REFUSAL' && (reason || skills.length || experienceLevel || profileType)) {
    saveRefusalInsight(db, app.id, { reason: reason || null, skills: normalizeSkillIds(skills), experience_level: experienceLevel || null, profile_type: profileType || null }, 'manual');
  }
  logger?.log({ source: 'applications', offer: app.job_title, action: `outcome.${type.toLowerCase()}`, result: 'réponse enregistrée manuellement' });
  return getApplicationByJob(db, jobId);
}
