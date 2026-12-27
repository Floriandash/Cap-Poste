import { nb } from './util/accord.js';
import fs from 'node:fs';
import { dateTimeFr } from './util/date.js';
import { getFull, markApplied, WorkflowError } from './applications.js';
import { loadProfile } from './profile/build.js';
import { arrangeCv, renderCvPdf, renderLetterPdf } from './documents/render.js';
import { senderCity, genderOf } from './documents/letter-info.js';
import { findUnsupportedClaims } from './matching/guard.js';
import { sendNotification } from './notify.js';
import { applicationSentEmail } from './mail/templates.js';
import { now } from './db/index.js';
import { effectiveLetterMode } from './documents/letter-mode.js';
import { accountSender } from './mail/sender.js';
import { buildDraftRaw } from './mail/draft.js';
import { accountsOf } from './mail/accounts/hub.js';

const inFlight = new Set();
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const safeName = (s) => String(s).replace(/[^\p{L}\p{N} _.-]+/gu, '').trim();

/** CV et lettre en PDF, tels qu'ils partent (e-mail, brouillon, extension de remplissage) : le CV d'abord, puis la lettre s'il y en a une. */
export async function attachmentsOf(ctx, { offer, app, profile, resume }) {
  const name = safeName(profile.identity.full_name);
  const cvBytes = app.cv_variant === 'adapted' ? await renderCvPdf(arrangeCv(profile, offer)) : fs.readFileSync(resume.path);
  const letterBytes = effectiveLetterMode(app, offer).mode !== 'none' && app.cover_letter ? await renderLetterPdf({ text: app.cover_letter, profile, offer, city: senderCity(ctx, profile), gender: genderOf(ctx) }) : null;
  return [
    { name: `CV - ${name}.pdf`, contentType: 'application/pdf', content: cvBytes },
    ...(letterBytes ? [{ name: `Lettre de motivation - ${name}.pdf`, contentType: 'application/pdf', content: letterBytes }] : []),
  ];
}

/** Compose le message de candidature (destinataire = adresse publiée dans l'offre, jamais devinée). */
export async function buildApplicationMessage(ctx, jobId) {
  const { db } = ctx;
  const full = getFull(db, jobId);
  const profile = loadProfile(db);
  if (!full || !profile) throw new WorkflowError('Offre ou profil introuvable');
  const { offer, app } = full;
  if (!offer.contact_email || !EMAIL.test(offer.contact_email)) throw new WorkflowError("Aucune adresse e-mail de candidature publiée dans l'offre : candidature à déposer via le lien de l'annonce");
  const mode = effectiveLetterMode(app, offer).mode;
  if (mode !== 'none' && !app.cover_letter?.trim()) throw new WorkflowError('Lettre de motivation manquante');
  const resume = app.cv_resume_id ? db.prepare('SELECT * FROM resumes WHERE id = ?').get(app.cv_resume_id) : null;
  if (!resume) throw new WorkflowError('Aucun CV sélectionné');
  return {
    full,
    profile,
    to: offer.contact_email,
    subject: app.email_subject,
    text: app.email_body,
    attachments: await attachmentsOf(ctx, { offer, app, profile, resume }),
  };
}

/**
 * Message de brouillon : même contenu que l'envoi, mais disponible dès que la candidature n'est pas encore envoyée,
 * et sans destinataire obligatoire (l'adresse publiée est proposée si elle existe).
 */
export async function buildDraftMessage(ctx, jobId) {
  const { db } = ctx;
  const full = getFull(db, jobId);
  const profile = loadProfile(db);
  if (!full || !profile) throw new WorkflowError('Offre ou profil introuvable');
  const { offer, app } = full;
  if (app.status === 'APPLIED' || app.status === 'INTERVIEW' || app.status === 'OFFER' || app.status === 'REJECTED') throw new WorkflowError('Candidature déjà envoyée : pas de brouillon.');
  const resume = app.cv_resume_id ? db.prepare('SELECT * FROM resumes WHERE id = ?').get(app.cv_resume_id) : null;
  if (!resume) throw new WorkflowError('Aucun CV sélectionné : choisissez-en un avant de créer le brouillon.');
  if (!app.email_body?.trim()) throw new WorkflowError('Le texte de l’e-mail est vide : rédigez-le ou régénérez-le avant.');
  const to = offer.contact_email && EMAIL.test(offer.contact_email) ? offer.contact_email : '';
  const attachments = await attachmentsOf(ctx, { offer, app, profile, resume });
  return { to, subject: app.email_subject ?? '', text: app.email_body, attachments, from: profile.identity.email ?? '', offer, app };
}

/** Dépose le brouillon dans la boîte connectée (dossier Brouillons). Ne l'envoie jamais. */
export async function createDraftInMailbox(ctx, jobId, { hub = accountsOf(ctx) } = {}) {
  const msg = await buildDraftMessage(ctx, jobId);
  const acc = hub.draftAccount();
  if (!acc) throw new WorkflowError('Aucune boîte e-mail connectée : téléchargez le brouillon (.eml) et ouvrez-le dans votre messagerie.');
  const raw = await buildDraftRaw({ from: acc.address, to: msg.to, subject: msg.subject, text: msg.text, attachments: msg.attachments });
  const r = await hub.createDraft(acc.id, raw);
  ctx.logger?.log({ source: 'apply', offer: msg.offer.title, action: 'draft.create', result: `brouillon déposé dans « ${r.folder} » (${acc.address}) — rien n'est envoyé` });
  return { ...r, account: acc.address, to: msg.to };
}

/** Le même brouillon en fichier .eml, à ouvrir dans n'importe quelle messagerie. */
export async function draftEmlFile(ctx, jobId) {
  const msg = await buildDraftMessage(ctx, jobId);
  return buildDraftRaw({ from: msg.from, to: msg.to, subject: msg.subject, text: msg.text, attachments: msg.attachments });
}

/**
 * Envoie UNE candidature approuvée par e-mail. Garde-fous : statut APPROVED exigé, un seul envoi par candidature,
 * destinataire publié par l'offre, simulation (transport « file ») jamais comptée comme envoyée.
 */
/** Jeton réservé à la file « À valider » : sans lui, aucun envoi réel n'est possible (fiche, terminal, recherche quotidienne, relances). */
export const QUEUE_SEND = Symbol('send_queue');

export async function sendApplication(ctx, jobId, { dryRun = false, confirmedTo = null, via = null } = {}) {
  if (!dryRun && via !== QUEUE_SEND) throw new WorkflowError('Aucun envoi hors de l’écran « À valider » : validez la candidature, elle partira après le délai.');
  const { db, logger } = ctx;
  // envoi réel par un compte e-mail activé pour l'envoi (SMTP) ; sinon le transport du contexte (simulation dans data/outbox)
  const account = ctx.mailer?.real ? null : accountSender(ctx);
  const mailer = account ?? ctx.mailer;
  const full0 = getFull(db, jobId);
  if (!full0) throw new WorkflowError('Offre introuvable');
  if (full0.app.status !== 'APPROVED') throw new WorkflowError(`Seules les candidatures approuvées peuvent être envoyées (statut actuel : ${full0.app.status})`);
  if (db.prepare("SELECT 1 FROM email_events WHERE application_id = ? AND direction = 'out' AND category = 'APPLICATION'").get(full0.app.id)) throw new WorkflowError('Un e-mail de candidature a déjà été envoyé pour cette offre');
  if (inFlight.has(jobId)) throw new WorkflowError('Envoi déjà en cours');
  // pause générale (écran « À valider ») : vaut pour TOUS les chemins d'envoi (fiche, terminal, file programmée)
  if (!dryRun && db.prepare("SELECT value FROM app_settings WHERE key = 'paused'").get()?.value === '1') throw new WorkflowError('Pause générale activée (écran « À valider ») : aucun envoi.');
  inFlight.add(jobId);
  try {
    const msg = await buildApplicationMessage(ctx, jobId);
    const flags = findUnsupportedClaims(msg.text + '\n' + (full0.app.cover_letter ?? ''), { profile: msg.profile, offer: msg.full.offer });
    if (flags.length) logger.log({ source: 'apply', offer: full0.offer.title, action: 'apply.check', result: nb`${flags.length} affirmation(s) non vérifiable(s) dans la lettre (validée manuellement) : ${flags.join(' ; ')}` });
    const attNames = msg.attachments.map((a) => a.name);
    if (dryRun) return { dryRun: true, to: msg.to, subject: msg.subject, attachments: attNames, real: mailer.real, from: account?.account.address ?? null };
    // envoi réel par compte : validation humaine OBLIGATOIRE, liée au destinataire affiché (jamais d'envoi sans cette confirmation)
    if (account && String(confirmedTo ?? '').toLowerCase() !== String(msg.to).toLowerCase()) throw new WorkflowError('Confirmation requise : relisez le destinataire, l’objet et les pièces jointes, puis confirmez l’envoi.');
    const res = await mailer.send({ to: msg.to, subject: msg.subject, text: msg.text, attachments: msg.attachments });
    const when = now();
    if (!res.real) {
      logger.log({ source: 'apply', offer: full0.offer.title, action: 'apply.simulate', result: `SIMULATION : e-mail écrit dans data/outbox, rien n'est parti (MAIL_TRANSPORT=file) — statut inchangé` });
      return { simulated: true, to: msg.to, message: `Simulation : e-mail écrit dans data/outbox (aucun envoi réel, statut inchangé).` };
    }
    // 1) l'envoi est consigné EN PREMIER (même si la suite échoue, un second envoi reste bloqué)
    db.prepare("INSERT INTO email_events (application_id, direction, message_id, from_addr, subject, received_at, category, snippet, processed_at) VALUES (?,?,?,?,?,?,?,?,?)").run(full0.app.id, 'out', res.id ?? null, account?.account.address ?? ctx.config.candidate.email, msg.subject, when, 'APPLICATION', msg.text.slice(0, 300), when);
    // 2) puis le statut, dans sa propre transaction
    markApplied(ctx, jobId, { note: `envoyée par e-mail à ${msg.to}`, at: when, recipient: msg.to, via: 'email' });
    db.prepare('INSERT INTO contacts (application_id, company, email, source, created_at) VALUES (?,?,?,?,?)').run(full0.app.id, full0.offer.company, msg.to, 'offre (adresse publiée)', when);
    logger.log({ source: 'apply', offer: full0.offer.title, action: 'apply.sent', result: `envoyée à ${msg.to} (${attNames.join(', ')})` });
    const fresh = getFull(db, jobId);
    await sendNotification(ctx, { kind: 'applied', refId: full0.app.id, label: full0.offer.title, email: applicationSentEmail({ offer: fresh.offer, app: fresh.app, to: msg.to, sentAt: dateTimeFr(when), attachments: attNames, simulated: false }) });
    return { sent: true, to: msg.to, message: `Candidature envoyée à ${msg.to}.` };
  } catch (e) {
    if (!(e instanceof WorkflowError)) logger.log({ source: 'apply', offer: full0.offer.title, action: 'apply.send', result: 'échec', error: e });
    throw e;
  } finally {
    inFlight.delete(jobId);
  }
}
