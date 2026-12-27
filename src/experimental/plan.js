/**
 * PAGE « EXPÉRIMENTAL » : envois par e-mail à heures choisies.
 *  - lot relu : vous relisez plusieurs dossiers, puis ils partent espacés, dans la plage choisie ;
 *  - sans relecture (option séparée, éteinte par défaut) : seulement les dossiers sans aucun blocage NI alerte.
 * Rien ne contourne la file d'envoi : empreinte, plafond du jour, pause, mode essai et délai de 10 minutes s'appliquent (sending/queue.js).
 * Un envoi réel n'est programmé ici qu'après un essai vers votre propre adresse, dont VOUS confirmez la réception.
 */
import { nb } from '../util/accord.js';
import { WorkflowError, setStatus } from '../applications.js';
import { reviewQueue, reviewChecks, validateApplication, sendSettings, getSetting, setSetting, newIdemKey, PLANNED, SEND_DELAY_MIN } from '../sending/queue.js';
import { accountSender, webSender } from '../mail/sender.js';
import { now } from '../db/index.js';

const KEY = 'experimental';
export const DAYS = [[1, 'lundi'], [2, 'mardi'], [3, 'mercredi'], [4, 'jeudi'], [5, 'vendredi'], [6, 'samedi'], [0, 'dimanche']];
export const GAPS = [5, 10, 15, 30, 60];
export const MIN_SCORES = [70, 80, 90];
const DEFAULTS = { days: [1, 2, 3, 4, 5], from: '09:00', to: '12:00', gap: 15, auto: false, minScore: 80, adNotes: false, test: null };
const HOUR = /^([01]\d|2[0-3]):[0-5]\d$/;
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

export function expSettings(db) {
  try {
    return { ...DEFAULTS, ...JSON.parse(getSetting(db, KEY, '{}')) };
  } catch {
    return { ...DEFAULTS };
  }
}
const save = (db, patch) => setSetting(db, KEY, JSON.stringify({ ...expSettings(db), ...patch }));

export function saveSchedule(db, { days, from, to, gap }) {
  const d = [...new Set([].concat(days ?? []).map(Number))].filter((n) => DAYS.some(([k]) => k === n));
  if (!d.length) throw new WorkflowError('Choisissez au moins un jour.');
  if (!HOUR.test(from ?? '') || !HOUR.test(to ?? '') || from >= to) throw new WorkflowError('L’heure de fin doit être après l’heure de début.');
  if (!GAPS.includes(Number(gap))) throw new WorkflowError('Écart non prévu.');
  save(db, { days: d, from, to, gap: Number(gap) });
}

// — Créneaux -------------------------------------------------------------------------------------------------------------
const setTime = (d, hhmm) => { const x = new Date(d); const [h, m] = hhmm.split(':').map(Number); x.setHours(h, m, 0, 0); return x; };
export const inWindow = (s, d) => s.days.includes(d.getDay()) && d >= setTime(d, s.from) && d <= setTime(d, s.to);

/** Premier moment autorisé à partir de `d` (heure locale de l'ordinateur). */
export function nextOpening(s, d) {
  if (inWindow(s, d)) return new Date(d);
  for (let i = 0; i <= 7; i++) {
    const day = new Date(d.getFullYear(), d.getMonth(), d.getDate() + i);
    const open = setTime(day, s.from);
    if (s.days.includes(day.getDay()) && open >= d) return open;
  }
  throw new WorkflowError('Aucun jour d’envoi choisi.');
}

/** `count` créneaux espacés, après les envois déjà programmés (`taken`, dates ISO), jamais avant les 10 minutes d'annulation. */
export function nextSlots(s, count, { at = new Date(), taken = [] } = {}) {
  const out = [];
  const last = Math.max(0, ...taken.map((t) => new Date(t).getTime()));
  let t = new Date(Math.max(at.getTime() + SEND_DELAY_MIN * 60000, last ? last + s.gap * 60000 : 0));
  while (out.length < count) {
    t = nextOpening(s, t);
    out.push(t);
    t = new Date(t.getTime() + s.gap * 60000);
  }
  return out;
}

export const planned = (db) => db.prepare(`SELECT q.*, j.title, j.company FROM send_queue q JOIN job_offers j ON j.id = q.job_id
  WHERE q.status = 'pending' AND q.detail LIKE ? ORDER BY q.due_at`).all(`${PLANNED}%`);

/**
 * Ordinateur éteint à l'heure prévue : l'envoi est décalé au créneau suivant (un par un, espacés) au lieu de partir en retard.
 * Le contenu reste celui que vous avez relu (empreinte). Une annonce fermée ou dépassée entre-temps n'est pas envoyée.
 */
export function replan(ctx, { at = new Date() } = {}) {
  const { db, logger } = ctx;
  const s = expSettings(db);
  const rows = planned(db);
  const late = rows.filter((r) => at.getTime() - new Date(r.due_at).getTime() > 5 * 60000);
  if (!late.length || sendSettings(ctx, { at }).paused) return 0;
  const taken = rows.filter((r) => !late.includes(r)).map((r) => r.due_at);
  let moved = 0;
  for (const r of late) {
    const stop = reviewChecks(ctx, r.job_id, { at }).blocks.find((b) => /^date limite|expirée ou fermée/.test(b));
    if (stop) {
      const done = db.prepare("UPDATE send_queue SET status = 'cancelled', done_at = ?, detail = ? WHERE id = ? AND status = 'pending'").run(now(), `non parti : ${stop}`, r.id).changes;
      if (done) setStatus(ctx, r.job_id, 'READY', { note: `envoi programmé annulé : ${stop}` });
      continue;
    }
    const [slot] = nextSlots(s, 1, { at, taken });
    if (!db.prepare("UPDATE send_queue SET due_at = ? WHERE id = ? AND status = 'pending'").run(slot.toISOString(), r.id).changes) continue;
    taken.push(slot.toISOString());
    moved++;
  }
  if (moved) logger?.log({ source: 'send', action: 'send.replan', result: nb`${moved} envoi(s) manqué(s) (application fermée) : décalé(s) au prochain créneau` });
  return moved;
}

// — Essai vers soi-même --------------------------------------------------------------------------------------------------
/** Chemin d'envoi disponible : compte connecté par mot de passe d'application (prioritaire), sinon session Outlook Web. */
export function sendRoute(ctx) {
  const smtp = accountSender(ctx, { web: false });
  if (smtp) return { kind: 'smtp', address: smtp.account.address, label: `${smtp.account.address} (mot de passe d’application)`, sender: smtp };
  const web = webSender(ctx, { address: expSettings(ctx.db).test?.address });
  return web ? { kind: 'web', address: null, label: 'Outlook Web (votre session dans le navigateur)', sender: web } : null;
}

/** L'essai confirmé vaut pour ce chemin d'envoi et cette adresse seulement : changer de compte oblige à refaire l'essai. */
export function testPassed(ctx, route = sendRoute(ctx)) {
  const t = expSettings(ctx.db).test;
  return Boolean(route && t?.status === 'ok' && t.kind === route.kind && (route.kind === 'web' || t.address === route.address));
}

export async function sendSelfTest(ctx, { address, at = new Date() } = {}) {
  const { db, logger } = ctx;
  const route = sendRoute(ctx);
  if (!route) throw new WorkflowError('Aucune messagerie ne peut envoyer : connectez-en une dans « Comptes e-mail », puis revenez ici.');
  const to = route.address ?? String(address ?? '').trim().toLowerCase();
  if (!EMAIL.test(to)) throw new WorkflowError('Indiquez votre propre adresse e-mail.');
  const code = newIdemKey().slice(0, 6).toUpperCase();
  const test = { kind: route.kind, address: to, code, at: at.toISOString() };
  const pdf = Buffer.from(await essaiPdf(code));
  try {
    await route.sender.send({ to, subject: `Essai de Candidature ${code}`, text: `Ceci est un essai envoyé par votre application Candidature.\n\nSi vous lisez ce message avec sa pièce jointe, l’envoi fonctionne.\nCode : ${code}`, attachments: [{ name: `Essai ${code}.pdf`, contentType: 'application/pdf', content: pdf }] });
    save(db, { test: { ...test, status: 'sent' } });
    logger?.log({ source: 'send', action: 'experimental.test', result: `essai ${code} remis à la messagerie (${route.kind}) : réception à confirmer` });
    return { code, to };
  } catch (e) {
    save(db, { test: { ...test, status: e.uncertain ? 'sent' : 'failed', message: e.message }, auto: false });
    logger?.log({ source: 'send', action: 'experimental.test', result: 'essai non abouti', error: e });
    throw new WorkflowError(e.message);
  }
}

async function essaiPdf(code) {
  const { PDFDocument } = await import('pdf-lib');
  const doc = await PDFDocument.create();
  doc.addPage([400, 200]).drawText(`Essai de Candidature : ${code}`, { x: 40, y: 100, size: 16 });
  return doc.save();
}

/** Vous dites si l'essai est arrivé : « accepté par le serveur » ne suffit pas (Microsoft peut rejeter ensuite). */
export function confirmTest(ctx, received) {
  const t = expSettings(ctx.db).test;
  if (!t || t.status !== 'sent') throw new WorkflowError('Aucun essai en attente de confirmation.');
  save(ctx.db, { test: { ...t, status: received ? 'ok' : 'failed', message: received ? null : 'Message jamais arrivé : votre messagerie l’a refusé ou bloqué.' }, ...(received ? {} : { auto: false }) });
}

// — Lot relu -------------------------------------------------------------------------------------------------------------
/** Dossiers à envoyer par e-mail, prêts et validables ; les autres sont comptés avec leur raison. */
export function batchView(ctx, { at = new Date() } = {}) {
  const ready = [];
  const held = [];
  for (const q of reviewQueue(ctx.db)) {
    if (!q.contact_email) continue;
    const c = reviewChecks(ctx, q.job_id, { at });
    if (c.channel !== 'email') continue;
    (c.blocks.length ? held : ready).push({ ...q, checks: c });
  }
  return { ready, held };
}

/**
 * Programme les dossiers relus. `items` : [{ jobId, fingerprint, idemKey }]. Un dossier modifié depuis l'affichage est refusé,
 * les autres sont programmés ; chaque refus est expliqué.
 */
export function scheduleBatch(ctx, items, { at = new Date(), note = 'lot relu par vous' } = {}) {
  const { db } = ctx;
  if (!items.length) throw new WorkflowError('Cochez « J’ai relu » sur au moins un dossier.');
  const settings = sendSettings(ctx, { at });
  if (!settings.trial && !testPassed(ctx)) throw new WorkflowError('Faites d’abord l’essai d’envoi vers votre adresse et confirmez sa réception.');
  const s = expSettings(db);
  const done = [];
  const refused = [];
  // jamais deux candidatures programmées pour la même entreprise ou la même adresse
  const twin = db.prepare(`SELECT 1 FROM send_queue q JOIN job_offers j ON j.id = q.job_id JOIN job_offers me ON me.id = ?
    WHERE q.status IN ('pending','sending') AND q.job_id != ? AND (lower(j.contact_email) = lower(me.contact_email) OR (j.company IS NOT NULL AND lower(j.company) = lower(me.company)))`);
  for (const it of items) {
    try {
      if (twin.get(it.jobId, it.jobId)) throw new WorkflowError('un envoi est déjà programmé pour cette entreprise ou cette adresse');
      const [slot] = nextSlots(s, 1, { at, taken: planned(db).map((r) => r.due_at) });
      const { row, repeated } = validateApplication(ctx, it.jobId, { idemKey: it.idemKey, fingerprint: it.fingerprint, at, dueAt: slot, note });
      if (!repeated) done.push(row);
    } catch (e) {
      if (!(e instanceof WorkflowError)) throw e;
      refused.push({ jobId: it.jobId, reason: e.message });
    }
  }
  return { done, refused };
}

// — Sans relecture (option) ----------------------------------------------------------------------------------------------
/**
 * Dossiers qui partiraient sans vous : e-mail, aucun blocage, AUCUNE alerte, note suffisante, jamais passés par la file d'envoi.
 * `adNotes` (case décochée par défaut) : tolère les seules remarques sur l'annonce (« salaire non indiqué »), jamais celles sur vos textes.
 */
export function autoEligible(ctx, { at = new Date() } = {}) {
  const { minScore, adNotes } = expSettings(ctx.db);
  const serious = (alerts) => alerts.filter((a) => !(adNotes && a.startsWith('annonce : ')));
  const seen = ctx.db.prepare('SELECT 1 FROM send_queue WHERE job_id = ?');
  return batchView(ctx, { at }).ready.filter((r) => (r.match_score ?? 0) >= minScore && !serious(r.checks.alerts).length && !seen.get(r.job_id));
}

export function setAuto(ctx, { on, confirmed = false, minScore, adNotes = false } = {}) {
  const { db, logger } = ctx;
  if (!on) {
    save(db, { auto: false });
    logger?.log({ source: 'send', action: 'experimental.auto-off', result: 'envoi sans relecture éteint' });
    return;
  }
  if (!MIN_SCORES.includes(Number(minScore))) throw new WorkflowError('Note minimale non prévue.');
  if (!confirmed) throw new WorkflowError('Cochez la case : vous acceptez que des candidatures partent sans votre relecture.');
  if (sendSettings(ctx).trial) throw new WorkflowError('Terminez d’abord le mode essai (page « À valider »).');
  if (!testPassed(ctx)) throw new WorkflowError('Faites d’abord l’essai d’envoi vers votre adresse et confirmez sa réception.');
  save(db, { auto: true, minScore: Number(minScore), adNotes: Boolean(adNotes) });
  logger?.log({ source: 'send', action: 'experimental.auto-on', result: `envoi sans relecture activé par le candidat (note ${minScore} ou plus, aucun blocage ni alerte${adNotes ? ', remarques sur l’annonce tolérées' : ''})` });
}

export function runAuto(ctx, { at = new Date() } = {}) {
  if (!expSettings(ctx.db).auto) return { done: [], refused: [] };
  const s = sendSettings(ctx, { at });
  if (s.paused || s.trial || s.leftToday <= 0 || !testPassed(ctx)) return { done: [], refused: [] };
  const items = autoEligible(ctx, { at }).slice(0, s.leftToday).map((r) => ({ jobId: r.job_id, fingerprint: r.checks.fingerprint, idemKey: newIdemKey() }));
  return items.length ? scheduleBatch(ctx, items, { at, note: 'sans relecture (option expérimentale)' }) : { done: [], refused: [] };
}
