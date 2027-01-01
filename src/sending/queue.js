import { postingNotes } from '../intake/posting-guard.js';
import crypto from 'node:crypto';
import { now } from '../db/index.js';
import { getFull, approve, setStatus, markApplied, recordExternalApplication, WorkflowError } from '../applications.js';
import { buildApplicationMessage, sendApplication, QUEUE_SEND } from '../apply.js';
import { createMailer } from '../mail/index.js';
import { effectiveLetterMode } from '../documents/letter-mode.js';
import { leftoverPlaceholders } from '../documents/placeholders.js';
import { findUnsupportedClaims } from '../matching/guard.js';
import { loadProfile } from '../profile/build.js';
import { loadLetterStyle, declaredText } from '../documents/letter-style.js';
import { isGarbled, norm } from '../util/text.js';
import { cachedAnalysis } from '../analysis/offer-analysis.js';
import { safeJson } from '../db/jobs.js';
import { qualityIssues, similarToPrevious, similarityNote } from '../documents/quality.js';
import { logEvent } from '../events.js';
import { mentionsAd, hidesSpontaneous } from '../documents/letter.js';
import { isSpontaneous } from '../sources/labels.js';

/**
 * FILE « À VALIDER » ET ENVOI SÉCURISÉ.
 * - Une candidature préparée attend votre relecture ; rien ne part sans votre clic, candidature par candidature.
 * - Blocages durs (non validable) et alertes (à lire) calculés à l'affichage ET revérifiés à la validation.
 * - Validation = instantané figé + empreinte de ce que vous avez relu ; l'e-mail part 10 minutes plus tard (annulable).
 * - Idempotence : une validation = une ligne (clé unique) ; un double clic ne crée pas un second envoi.
 * - Toute modification après validation retire l'approbation et annule l'envoi en attente.
 * - Plafond quotidien de validations, pause générale, mode essai (simulation) pour les 20 premières candidatures.
 * - Portails (LinkedIn, Indeed, APEC, WTTJ, sites d'entreprise) : AUCUNE soumission automatique ; on prépare le dossier.
 */

export const SEND_DELAY_MIN = 10;
export const TRIAL_COUNT = 20;
export const DEFAULT_DAILY_MAX = 5;
/** Marque des envois à heure choisie (colonne `detail` d'une ligne en attente) : voir src/experimental/plan.js. */
export const PLANNED = 'programmé :';
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

// — Réglages d'envoi (base de données, modifiables depuis l'écran)
export function getSetting(db, key, def = null) {
  const r = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
  return r ? r.value : def;
}
export function setSetting(db, key, value) {
  db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(key, String(value), now());
}

const dayStart = (d = new Date()) => {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x.toISOString();
};

export function sendSettings(ctx, { at = new Date() } = {}) {
  const { db } = ctx;
  const dailyMax = Math.max(1, Number(getSetting(db, 'daily_max', ctx.config?.send?.dailyMax ?? DEFAULT_DAILY_MAX)) || DEFAULT_DAILY_MAX);
  const usedToday = db.prepare("SELECT COUNT(*) n FROM send_queue WHERE created_at >= ? AND status NOT IN ('cancelled','failed')").get(dayStart(at)).n;
  const trialUsed = db.prepare("SELECT COUNT(*) n FROM send_queue WHERE trial = 1 AND status NOT IN ('cancelled','failed')").get().n;
  const trialOff = getSetting(db, 'trial_off', '0') === '1';
  return {
    paused: getSetting(db, 'paused', '0') === '1',
    dailyMax,
    usedToday,
    leftToday: Math.max(0, dailyMax - usedToday),
    trial: !trialOff && trialUsed < TRIAL_COUNT,
    trialUsed,
    trialLeft: Math.max(0, TRIAL_COUNT - trialUsed),
    trialOff,
    trustMode: false,
    delayMin: SEND_DELAY_MIN,
  };
}

/** Canal de la candidature : e-mail seulement si l'annonce publie une adresse ; sinon portail (dépôt par vous). */
export function channelOf(offer) {
  return offer.contact_email && EMAIL.test(offer.contact_email) ? 'email' : 'portail';
}

/** Empreinte de ce qui est relu : CV, version, lettre, message court, objet, texte, destinataire. */
export function fingerprintOf(app, offer) {
  const payload = [app.cv_resume_id ?? null, app.cv_variant ?? null, effectiveLetterMode(app, offer).mode, app.cover_letter ?? '', app.short_message ?? '', app.email_subject ?? '', app.email_body ?? '', channelOf(offer) === 'email' ? offer.contact_email : ''];
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 32);
}

/**
 * Contrôles de relecture. `blocks` : impossible de valider. `alerts` : à lire avant de valider.
 * @returns {{ blocks:string[], alerts:string[], channel:string, recipient:string|null, fingerprint:string, settings:object }}
 */
export function reviewChecks(ctx, jobId, { at = new Date() } = {}) {
  const { db } = ctx;
  const full = getFull(db, jobId);
  if (!full) throw new WorkflowError('Offre introuvable');
  const { offer, app } = full;
  const blocks = [];
  const alerts = [];
  const settings = sendSettings(ctx, { at });
  const channel = channelOf(offer);
  const mode = effectiveLetterMode(app, offer).mode;
  if (app.status === 'APPROVED') blocks.push('déjà validée');
  else if (['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(app.status)) blocks.push('candidature déjà envoyée');
  else if (app.status !== 'READY') blocks.push('dossier pas encore préparé');
  if (settings.paused) blocks.push('pause générale activée : aucune validation ni aucun envoi');
  if (settings.leftToday <= 0) blocks.push(`plafond du jour atteint (${settings.dailyMax} validations)`);
  if (!app.cv_resume_id) blocks.push('aucun CV choisi');
  if (mode !== 'none' && !(app.cover_letter ?? '').trim()) blocks.push('lettre de motivation manquante');
  if (channel === 'email') {
    if (!(app.email_subject ?? '').trim()) blocks.push("objet de l'e-mail vide");
    if (!(app.email_body ?? '').trim()) blocks.push("texte de l'e-mail vide");
  }
  if (db.prepare("SELECT 1 FROM send_queue WHERE job_id = ? AND status IN ('sending','uncertain')").get(jobId)) blocks.push('un envoi précédent est en cours ou au résultat incertain : vérifiez-le d’abord');
  if (db.prepare("SELECT 1 FROM email_events WHERE application_id = ? AND direction = 'out' AND category = 'APPLICATION'").get(app.id)) blocks.push('un e-mail de candidature est déjà parti pour cette offre');
  if (/expir|ferm|closed/i.test(String(offer.rawMeta?.availability ?? offer.rawMeta?.closed ?? ''))) blocks.push("l'annonce est signalée comme expirée ou fermée");
  const profile = loadProfile(db);
  const style = ctx.config?.dataDir ? loadLetterStyle(ctx.config.dataDir) : null;
  const evidenceUsed = safeJson(app.evidence_used, []) ?? [];
  // vos coordonnées (signature) et vos preuves sont des sources reconnues
  const id = profile?.identity ?? {};
  // les contacts de CE dossier sont enregistrés par vous (ou lus dans l'annonce) : leur nom n'est pas une invention
  const people = db.prepare('SELECT name, role FROM contacts WHERE application_id = ?').all(app.id).flatMap((c) => [c.name, c.role]);
  const declared = [declaredText(style), ...evidenceUsed.map((e) => e.text), ...people, id.full_name, id.phone, id.email, id.city].filter(Boolean).join('\n');
  const texts = [['lettre', mode !== 'none' ? app.cover_letter : null], ['message court', app.short_message], ["e-mail", channel === 'email' ? `${app.email_subject ?? ''}\n${app.email_body ?? ''}` : null]];
  for (const [label, t] of texts) {
    if (!t) continue;
    if (isGarbled(t)) blocks.push(`${label} : texte illisible`);
    const left = leftoverPlaceholders(t);
    if (left.length) blocks.push(`${label} : emplacement non rempli (${left.join(', ')})`);
    // paragraphe par paragraphe : un ajout APRÈS la signature (P.-S.) est contrôlé lui aussi
    if (profile) for (const para of String(t).split(/\n\s*\n/)) for (const f of findUnsupportedClaims(para, { profile, offer, declared })) blocks.push(`${label} : ${f} (absent de votre profil, de l'annonce et de vos déclarations)`);
  }
  for (const [label, t] of texts) if (mentionsAd(t, offer)) blocks.push(`${label} : le texte parle d’une annonce, alors que c’est une candidature spontanée`);
  // alertes (non bloquantes)
  if (mode !== 'none' && app.cover_letter && hidesSpontaneous(app.cover_letter, offer)) alerts.push('la lettre ne dit pas que c’est une candidature spontanée : précisez-le');
  const analysis = cachedAnalysis(db, jobId);
  if (mode !== 'none' && app.cover_letter && profile) for (const q of qualityIssues(app.cover_letter, { offer: { ...offer, analysis }, profile, evidence: evidenceUsed, copyCheck: false })) alerts.push(`lettre : ${q}`);
  const sim = app.cover_letter ? similarityNote(similarToPrevious(db, app.cover_letter, { appId: app.id })) : null;
  if (sim) alerts.push(`lettre ${sim}`);
  const corrected = offer.rawMeta?.deadlineCorrected;
  const deadline = corrected !== undefined ? (corrected || null) : (analysis?.deadline ?? offer.rawMeta?.deadline ?? null);
  if (deadline && deadline < at.toISOString().slice(0, 10)) blocks.push(`date limite dépassée (${deadline}) : si elle est mal lue, corrigez-la ci-dessous`);
  const company = offer.company && !/non communiqu/i.test(offer.company) ? offer.company : null;
  if (company && db.prepare("SELECT 1 FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.job_id != ? AND a.applied_at IS NOT NULL AND a.applied_at > datetime('now','-30 days') AND lower(j.company) = lower(?)").get(jobId, company)) blocks.push(`vous avez déjà candidaté chez ${company} ces 30 derniers jours`);
  const lastQ = db.prepare('SELECT status, detail, done_at FROM send_queue WHERE job_id = ? ORDER BY id DESC LIMIT 1').get(jobId);
  if (lastQ?.status === 'cancelled' && /^RECONFIRMER/.test(lastQ.detail ?? '')) alerts.push('l’envoi programmé n’est pas parti à temps (application fermée) : relisez et reconfirmez');
  if (lastQ?.status === 'simulated') alerts.push(`déjà simulée en mode essai (${String(lastQ.done_at ?? '').slice(0, 16).replace('T', ' ')}) : l’e-mail est dans data/outbox ; revalidez pour une nouvelle simulation`);
  if (channel === 'portail' && isSpontaneous(offer)) alerts.push('aucune adresse e-mail : indiquez celle que vous avez trouvée (« Trouver le bon interlocuteur »), ou déposez votre candidature sur le site de l’entreprise');
  else if (channel === 'portail') alerts.push("pas d'adresse e-mail dans l'annonce : dépôt sur le site, par vous (rien n'est soumis automatiquement)");
  for (const n of postingNotes(offer.description)) alerts.push(n); // jamais tolérées par l'envoi sans relecture
  for (const u of analysis?.unclear ?? []) alerts.push(`annonce : ${u}`);
  if (settings.trial && channel === 'email') alerts.push(`mode essai : cette candidature sera simulée (${settings.trialLeft} sur ${TRIAL_COUNT} restantes), rien ne partira`);
  return { blocks: [...new Set(blocks)], alerts: [...new Set(alerts)], channel, recipient: channel === 'email' ? offer.contact_email : null, fingerprint: fingerprintOf(app, offer), settings, full };
}

export const newIdemKey = () => crypto.randomBytes(12).toString('hex');

/**
 * Valide UNE candidature : contrôles revérifiés, approbation, instantané figé, puis
 * e-mail → envoi programmé dans 10 minutes (annulable) ; portail → dossier prêt à déposer par vous.
 * Idempotent : la même clé renvoie la même validation, sans rien recréer.
 * `dueAt` (page « Expérimental ») : départ plus tard qu'au bout de 10 minutes, jamais plus tôt. `note` : origine, inscrite au journal.
 */
export function validateApplication(ctx, jobId, { idemKey, fingerprint, at = new Date(), reviewMs = null, dueAt = null, note = null } = {}) {
  const { db, logger } = ctx;
  if (!idemKey || !/^[a-f0-9]{8,64}$/.test(idemKey)) throw new WorkflowError('Validation invalide : rechargez la page.');
  const again = db.prepare('SELECT * FROM send_queue WHERE idem_key = ?').get(idemKey);
  if (again) return { row: again, repeated: true };
  const chk = reviewChecks(ctx, jobId, { at });
  if (fingerprint !== chk.fingerprint) throw new WorkflowError('Le dossier a changé depuis son affichage : relisez-le avant de valider.');
  if (chk.blocks.length) throw new WorkflowError(`Validation impossible : ${chk.blocks.join(' ; ')}`);
  const { app, offer } = chk.full;
  const row = db.transaction(() => {
    cancelPendingFor(db, app.id, 'remplacée par une nouvelle validation'); // jamais deux lignes en attente pour une candidature
    approve({ ...ctx, requireLetter: true }, jobId); // instantané « approved » figé
    const snap = db.prepare("SELECT id FROM application_snapshots WHERE application_id = ? AND kind = 'approved' ORDER BY id DESC").get(app.id);
    const email = chk.channel === 'email';
    const soonest = at.getTime() + SEND_DELAY_MIN * 60000;
    const due = email ? new Date(Math.max(soonest, dueAt ? new Date(dueAt).getTime() : 0)).toISOString() : null;
    const r = db.prepare(`INSERT INTO send_queue (application_id, job_id, idem_key, channel, snapshot_id, fingerprint, recipient, trial, status, due_at, created_at, detail)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(app.id, jobId, idemKey, chk.channel, snap?.id ?? null, chk.fingerprint, chk.recipient, email && chk.settings.trial ? 1 : 0, email ? 'pending' : 'manual', due, at.toISOString(), email ? (note ? `${PLANNED} ${note}` : `envoi prévu à ${due}`) : 'dossier prêt : à déposer par vous sur le site');
    return db.prepare('SELECT * FROM send_queue WHERE id = ?').get(r.lastInsertRowid);
  })();
  if (reviewMs != null && reviewMs >= 0) db.prepare('INSERT INTO metrics (job_id, kind, started_at, ms, ai_calls, ai_cached, ok, top, detail) VALUES (?,?,?,?,0,0,1,0,?)').run(jobId, 'review', at.toISOString(), Math.min(reviewMs, 3600000), chk.channel);
  const by = note ? ` (${note})` : '';
  logEvent(db, app.id, 'validation', { detail: row.channel === 'email' ? `validée : ${row.trial ? 'simulation (mode essai)' : 'e-mail'} prévu ${row.due_at}${by}` : 'validée : dépôt sur le site par vous' });
  logger?.log({ source: 'send', offer: offer.title, action: 'send.validate', result: row.channel === 'email' ? `validée : ${row.trial ? 'SIMULATION (mode essai)' : 'envoi'} à ${row.recipient} ${dueAt ? `prévu le ${row.due_at}${by}` : `prévu dans ${SEND_DELAY_MIN} min`} (annulable)` : 'validée : dossier prêt à déposer sur le site (aucune soumission automatique)' });
  return { row, repeated: false };
}

/** Annule un envoi programmé (pendant le délai) : la candidature redevient « à valider ». */
export function cancelSend(ctx, queueId, { reason = 'annulé par vous' } = {}) {
  const { db, logger } = ctx;
  const row = db.prepare('SELECT * FROM send_queue WHERE id = ?').get(queueId);
  if (!row) throw new WorkflowError('Envoi introuvable');
  if (!['pending', 'manual'].includes(row.status)) throw new WorkflowError(row.status === 'sending' ? 'Envoi déjà en cours : trop tard pour annuler.' : row.status === 'uncertain' ? 'Résultat incertain : indiquez d’abord si l’e-mail est parti.' : 'Cet envoi n’est plus annulable.');
  const r = db.prepare("UPDATE send_queue SET status = 'cancelled', done_at = ?, detail = ? WHERE id = ? AND status IN ('pending','manual')").run(now(), reason, queueId);
  if (!r.changes) throw new WorkflowError('Envoi déjà en cours : trop tard pour annuler.');
  const app = db.prepare('SELECT status FROM applications WHERE id = ?').get(row.application_id);
  if (app?.status === 'APPROVED') setStatus(ctx, row.job_id, 'READY', { note: `validation annulée (${reason})` });
  logger?.log({ source: 'send', action: 'send.cancel', result: `envoi #${queueId} annulé : ${reason}` });
  return { cancelled: true };
}

/** Appelé quand une candidature validée est modifiée : l'envoi en attente est annulé (ce qui part = ce que vous avez relu). */
export function cancelPendingFor(db, applicationId, reason = 'modifiée après validation') {
  return db.prepare("UPDATE send_queue SET status = 'cancelled', done_at = ?, detail = ? WHERE application_id = ? AND status IN ('pending','manual')").run(now(), reason, applicationId).changes;
}

/** « J'ai déposé ma candidature » (portail) : seulement après validation. */
export function confirmPortalDeposit(ctx, queueId) {
  const { db } = ctx;
  const row = db.prepare('SELECT * FROM send_queue WHERE id = ?').get(queueId);
  if (!row || row.channel !== 'portail' || row.status !== 'manual') throw new WorkflowError('Dossier introuvable ou déjà traité');
  markApplied(ctx, row.job_id, { note: 'déposée par vous sur le site (dossier préparé par l’outil)', via: 'portal' });
  db.prepare("UPDATE send_queue SET status = 'done', done_at = ?, detail = ? WHERE id = ?").run(now(), 'déposée par vous', queueId);
  return { done: true };
}

/**
 * Traite les envois arrivés à échéance. Pause générale : rien ne part (les envois restent en attente).
 * Chaque ligne est « réservée » atomiquement (pending → sending) : jamais deux envois pour une validation.
 */
const STALE_MS = 3600000;
const running = new WeakMap(); // base → envois en cours DANS ce processus
const runningIn = (db) => running.get(db) ?? running.set(db, new Set()).get(db);
const emailRecorded = (db, appId) => Boolean(db.prepare("SELECT 1 FROM email_events WHERE application_id = ? AND direction = 'out' AND category = 'APPLICATION'").get(appId));
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
};

/**
 * Envois restés « en cours » après un arrêt brutal. Rien n'est JAMAIS renvoyé :
 * envoi déjà consigné → « envoyé » ; simulation → annulée ; sinon « à vérifier », et c'est vous qui tranchez.
 */
export function recoverInterrupted(ctx, { at = new Date() } = {}) {
  const { db, logger } = ctx;
  let n = 0;
  for (const row of db.prepare("SELECT * FROM send_queue WHERE status = 'sending'").all()) {
    if (runningIn(db).has(row.id)) continue;
    const pid = Number(/^claim:(\d+)$/.exec(row.detail ?? '')?.[1]);
    // réservé par une autre instance encore active depuis moins d'une heure : on n'y touche pas
    if (pid && pid !== process.pid && alive(pid) && at.getTime() - new Date(row.done_at).getTime() < STALE_MS) continue;
    const finish = (status, detail) => db.prepare("UPDATE send_queue SET status = ?, done_at = ?, detail = ? WHERE id = ? AND status = 'sending'").run(status, now(), detail, row.id);
    const app = db.prepare('SELECT status FROM applications WHERE id = ?').get(row.application_id);
    db.transaction(() => {
      if (emailRecorded(db, row.application_id)) {
        finish('sent', 'envoi interrompu après le départ : l’e-mail est consigné comme envoyé');
        if (app?.status === 'APPROVED') markApplied(ctx, row.job_id, { note: `envoyée par e-mail à ${row.recipient}`, recipient: row.recipient, via: 'email' });
      } else if (row.trial) {
        finish('cancelled', 'simulation (mode essai) interrompue : rien n’est parti');
        if (app?.status === 'APPROVED') setStatus(ctx, row.job_id, 'READY', { note: 'simulation interrompue : à revalider' });
      } else finish('uncertain', 'application arrêtée pendant l’envoi : vérifiez dans vos messages envoyés');
    })();
    logger?.log({ source: 'send', action: 'send.interrupted', result: `envoi #${row.id} interrompu : rien n’est renvoyé automatiquement` });
    n++;
  }
  return n;
}

/** Vous tranchez un envoi « à vérifier » : parti, ou pas parti (la candidature revient alors « à valider »). */
export function resolveUncertain(ctx, queueId, { outcome, confirmed = false } = {}) {
  const { db, logger } = ctx;
  if (!['sent', 'not_sent'].includes(outcome)) throw new WorkflowError('Choix inconnu.');
  const row = db.prepare('SELECT * FROM send_queue WHERE id = ?').get(queueId);
  if (!row || row.status !== 'uncertain') throw new WorkflowError('Envoi introuvable ou déjà vérifié.');
  if (outcome === 'not_sent' && !confirmed) throw new WorkflowError('Cochez la case après avoir vérifié vos messages envoyés.');
  db.transaction(() => {
    const app = db.prepare('SELECT status FROM applications WHERE id = ?').get(row.application_id);
    const sent = outcome === 'sent';
    db.prepare('UPDATE send_queue SET status = ?, done_at = ?, detail = ? WHERE id = ?').run(sent ? 'sent' : 'cancelled', now(), sent ? 'vérifié par vous : e-mail parti' : 'vérifié par vous : e-mail non parti', row.id);
    if (sent && app?.status === 'APPROVED') markApplied(ctx, row.job_id, { note: `envoyée par e-mail à ${row.recipient} (vérifié par vous)`, recipient: row.recipient, via: 'email' });
    else if (sent && ['DISCOVERED', 'REVIEW', 'READY'].includes(app?.status)) recordExternalApplication(ctx, row.job_id, { note: `envoyée par e-mail à ${row.recipient} (vérifié par vous)` });
    else if (!sent && app?.status === 'APPROVED') setStatus(ctx, row.job_id, 'READY', { note: 'envoi interrompu, non parti : à revalider' });
  })();
  logger?.log({ source: 'send', action: 'send.resolve', result: `envoi #${queueId} : ${outcome === 'sent' ? 'parti' : 'non parti'} (vérifié par vous)` });
  return { outcome };
}

/** Candidatures « approuvées » sans envoi programmé ni dossier à déposer : rien ne partira tant que la validation n'est pas reprise. */
export function approvedWithoutQueue(db) {
  return db.prepare(`SELECT a.job_id, j.title, j.company FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.status = 'APPROVED'
    AND NOT EXISTS (SELECT 1 FROM send_queue q WHERE q.application_id = a.id AND q.status IN ('pending','sending','manual','uncertain')) ORDER BY a.updated_at DESC`).all();
}

export async function processSendQueue(ctx, { at = new Date(), send = sendApplication } = {}) {
  const { db, logger } = ctx;
  const out = { sent: 0, simulated: 0, cancelled: 0, failed: 0, paused: false };
  recoverInterrupted(ctx, { at });
  if (sendSettings(ctx, { at }).paused) return { ...out, paused: true };
  const due = db.prepare("SELECT * FROM send_queue WHERE status = 'pending' AND channel = 'email' AND due_at <= ? ORDER BY due_at").all(at.toISOString());
  for (const row of due) {
    if (!db.prepare("UPDATE send_queue SET status = 'sending', done_at = ?, detail = ? WHERE id = ? AND status = 'pending'").run(now(), `claim:${process.pid}`, row.id).changes) continue;
    runningIn(db).add(row.id);
    const finish = (status, detail) => db.prepare('UPDATE send_queue SET status = ?, done_at = ?, detail = ? WHERE id = ?').run(status, now(), detail, row.id);
    const full = getFull(db, row.job_id);
    // envoi dépassé de plus d'une heure (application fermée) : il ne part pas, la candidature revient à valider
    if (row.due_at && at.getTime() - new Date(row.due_at).getTime() > STALE_MS) {
      finish('cancelled', 'RECONFIRMER : envoi dépassé de plus d’une heure, rien n’est parti ; relisez et reconfirmez');
      if (full?.app.status === 'APPROVED') setStatus(ctx, row.job_id, 'READY', { note: 'envoi dépassé de plus d’une heure : à reconfirmer' });
      logger?.log({ source: 'send', offer: full?.offer.title, action: 'send.stale', result: 'envoi non parti (retard > 1 h) : la candidature revient « à valider »' });
      out.cancelled++;
      runningIn(db).delete(row.id);
      continue;
    }
    // ce qui part doit être EXACTEMENT ce qui a été relu
    if (!full || full.app.status !== 'APPROVED' || fingerprintOf(full.app, full.offer) !== row.fingerprint) {
      finish('cancelled', 'modifiée après validation : approbation retirée, rien n’est parti');
      if (full?.app.status === 'APPROVED') setStatus(ctx, row.job_id, 'READY', { note: 'modifiée après validation — à revalider' });
      out.cancelled++;
      runningIn(db).delete(row.id);
      continue;
    }
    try {
      if (row.trial) {
        // mode essai : l'e-mail complet est écrit dans data/outbox (simulation), JAMAIS envoyé, quel que soit le compte configuré
        const msg = await buildApplicationMessage(ctx, row.job_id);
        const sim = createMailer({ ...ctx.config, mail: { ...ctx.config.mail, transport: 'file' } });
        const r = await sim.send({ to: msg.to, subject: msg.subject, text: msg.text, attachments: msg.attachments });
        finish('simulated', `mode essai : e-mail écrit dans ${r.id}.eml, rien n'est parti`);
        logger?.log({ source: 'send', offer: full.offer.title, action: 'send.trial', result: `SIMULATION (mode essai) : rien n'est parti ; e-mail prêt dans data/outbox` });
        // après une simulation, la candidature repasse par « À valider » (jamais « validée » sans rien d'envoyé)
        setStatus(ctx, row.job_id, 'READY', { note: 'simulation (mode essai) terminée : à revalider' });
        out.simulated++;
        continue;
      }
      const r = await send(ctx, row.job_id, { confirmedTo: row.recipient, via: QUEUE_SEND });
      if (r?.sent) (finish('sent', r.message), out.sent++);
      else (finish('simulated', r?.message ?? 'simulation : aucun envoi réel'), out.simulated++);
    } catch (e) {
      // le bouton « Envoyer » a été actionné mais rien ne le confirme : on ne renvoie jamais, c'est vous qui tranchez
      if (e.uncertain) {
        finish('uncertain', String(e.message));
        logger?.log({ source: 'send', offer: full.offer.title, action: 'send.uncertain', result: 'départ non confirmé : à vérifier par vous, rien ne sera renvoyé', error: e });
        out.uncertain = (out.uncertain ?? 0) + 1;
        continue;
      }
      finish('failed', String(e.message));
      if (getFull(db, row.job_id)?.app.status === 'APPROVED') setStatus(ctx, row.job_id, 'READY', { note: `envoi échoué : ${e.message}` });
      logger?.log({ source: 'send', offer: full.offer.title, action: 'send.fail', result: 'échec : la candidature revient « à valider »', error: e });
      out.failed++;
    } finally {
      runningIn(db).delete(row.id);
    }
  }
  return out;
}

/** File « À valider » : candidatures préparées, des mieux notées aux moins bien notées. */
export function reviewQueue(db) {
  return db.prepare(`SELECT a.job_id, a.match_score, a.updated_at, j.title, j.company, j.location, j.contact_email FROM applications a JOIN job_offers j ON j.id = a.job_id
    WHERE a.status = 'READY' ORDER BY COALESCE(a.match_score, 0) DESC, a.updated_at DESC`).all();
}

/** Envois programmés et journal des validations (le plus récent d'abord). */
export function sendJournal(db, { limit = 30, at = new Date() } = {}) {
  const rows = db.prepare(`SELECT q.*, j.title, j.company, j.url FROM send_queue q JOIN job_offers j ON j.id = q.job_id ORDER BY q.id DESC LIMIT ?`).all(limit);
  // un envoi à vérifier reste visible même ancien
  for (const r of db.prepare("SELECT q.*, j.title, j.company, j.url FROM send_queue q JOIN job_offers j ON j.id = q.job_id WHERE q.status = 'uncertain'").all()) if (!rows.some((x) => x.id === r.id)) rows.push(r);
  return rows.map((r) => ({ ...r, leftSec: r.status === 'pending' && r.due_at ? Math.max(0, Math.round((new Date(r.due_at) - at) / 1000)) : null }));
}

/**
 * Résumé nominatif des dossiers bien notés et validables. Ne valide rien, n'envoie rien.
 * L'option « sans relecture » vit dans src/experimental/plan.js, avec des conditions plus strictes.
 */
export function trustSummary(ctx, { threshold = 90 } = {}) {
  return reviewQueue(ctx.db).filter((r) => (r.match_score ?? 0) >= threshold).map((r) => {
    const c = reviewChecks(ctx, r.job_id);
    return { job_id: r.job_id, title: r.title, company: r.company, score: r.match_score, channel: c.channel, ok: c.blocks.length === 0, blocks: c.blocks };
  }).filter((x) => x.ok && x.channel === 'email');
}

export const sameText = (a, b) => norm(a ?? '') === norm(b ?? '');

/** Corrige (ou efface) la date limite mal extraite d'une annonce ; la correction est journalisée. */
export function correctDeadline(ctx, jobId, value) {
  const v = String(value ?? '').trim();
  if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw new WorkflowError('Date limite : format AAAA-MM-JJ attendu (ou vide pour « aucune »).');
  const row = ctx.db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(jobId);
  if (!row) throw new WorkflowError('Offre introuvable');
  const raw = (() => { try { return JSON.parse(row.raw ?? '{}') ?? {}; } catch { return {}; } })();
  const before = raw.deadlineCorrected !== undefined ? raw.deadlineCorrected : (raw.deadline ?? null);
  raw.deadlineCorrected = v;
  ctx.db.prepare('UPDATE job_offers SET raw = ? WHERE id = ?').run(JSON.stringify(raw), jobId);
  const app = ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(jobId);
  if (app) logEvent(ctx.db, app.id, 'deadline', { detail: `date limite corrigée : ${before || 'aucune'} → ${v || 'aucune'}` });
  ctx.logger?.log({ source: 'send', action: 'deadline.correct', result: `offre #${jobId} : date limite ${before || 'aucune'} → ${v || 'aucune'} (corrigée par vous)` });
  return { deadline: v || null };
}
