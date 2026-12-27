import { now } from './db/index.js';
import { getFull } from './applications.js';
import { offerRecommendedEmail } from './mail/templates.js';

/** Envoie une notification à votre adresse (une seule fois par (kind, ref_id)). */
export async function sendNotification(ctx, { kind, refId = 0, email, label }) {
  const { db, config, mailer, logger } = ctx;
  const to = config.candidate.notifyEmail;
  if (!to) {
    logger.log({ action: 'notify', offer: label, result: 'ignorée : NOTIFY_EMAIL non configuré' });
    return { sent: false, reason: 'no-recipient' };
  }
  if (refId && db.prepare('SELECT 1 FROM notifications WHERE kind = ? AND ref_id = ?').get(kind, refId)) return { sent: false, reason: 'already-sent' };
  try {
    await mailer.send({ to, subject: email.subject, text: email.text, html: email.html });
  } catch (e) {
    logger.log({ source: 'mail', offer: label, action: `notify.${kind}`, result: 'échec', error: e });
    return { sent: false, reason: 'error', error: e };
  }
  db.prepare('INSERT OR IGNORE INTO notifications (kind, ref_id, sent_at, transport) VALUES (?,?,?,?)').run(kind, refId, now(), mailer.kind);
  logger.log({ source: 'mail', offer: label, action: `notify.${kind}`, result: `${mailer.real ? 'envoyée' : 'écrite dans data/outbox (simulation)'} → ${to} : ${email.subject}` });
  return { sent: true };
}

/** E-mail « Offre recommandée » pour chaque nouvelle offre très intéressante (plafonné ; le reste va au résumé). */
export async function notifyRecommended(ctx, { max = 10, baseUrl } = {}) {
  const { db, config } = ctx;
  const rows = db
    .prepare(
      `SELECT j.id FROM job_offers j JOIN applications a ON a.job_id = j.id
       WHERE a.match_score >= ? AND a.status IN ('REVIEW','READY') AND NOT EXISTS (SELECT 1 FROM notifications n WHERE n.kind = 'offer' AND n.ref_id = j.id)
       ORDER BY a.match_score DESC LIMIT ?`,
    )
    .all(config.scoreGood, max);
  let sent = 0;
  for (const { id } of rows) {
    const full = getFull(db, id);
    const resume = full.app.cv_resume_id ? db.prepare('SELECT label FROM resumes WHERE id = ?').get(full.app.cv_resume_id) : null;
    const email = offerRecommendedEmail({ offer: full.offer, app: full.app, why: full.why, vigilance: full.vigilance, resumeLabel: resume?.label ?? full.app.cv_used, baseUrl });
    if ((await sendNotification(ctx, { kind: 'offer', refId: id, email, label: full.offer.title })).sent) sent++;
  }
  return { candidates: rows.length, sent };
}
