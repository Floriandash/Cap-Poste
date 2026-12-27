import { nb } from '../util/accord.js';
import { lookbackDays } from './settings.js';
import { classifyEmail, classifyByRules, CATEGORIES } from './classify.js';
import { getFull } from '../applications.js';
import { rankMatches, referencedIds } from './match.js';
import { applyReply } from '../suggestions.js';
import { statutLabel } from '../statuts.js';
import { sendNotification } from '../notify.js';
import { replyDetectedEmail } from './templates.js';
import { htmlToText } from '../util/text.js';
import { now } from '../db/index.js';
import { fingerprintOf } from './accounts/normalize.js';
import { nextActionFor } from './next-action.js';
import { processNewMail, mailSources } from './tracking.js';

/** Message Graph → forme interne. */
export function normalizeGraphMessage(m) {
  const headers = Object.fromEntries((m.internetMessageHeaders ?? []).map((h) => [h.name, h.value]));
  const body = m.body?.contentType === 'html' ? htmlToText(m.body.content) : (m.body?.content ?? m.bodyPreview ?? '');
  return { id: m.internetMessageId || m.id, subject: m.subject ?? '', from: m.from?.emailAddress?.address ?? '', fromName: m.from?.emailAddress?.name ?? '', receivedAt: m.receivedDateTime, body: body || m.bodyPreview || '', headers, conversationId: m.conversationId };
}

export { matchApplication } from './match.js';

/** Texte conservé pour préparer une réponse (borné, dans la base locale uniquement). */
const BODY_MAX = 8000;

/** Message de la couche unifiée (ou, pour les anciens appelants, au format { id, body… }) → forme interne du suivi des réponses. */
function asMessage(msg) {
  if (!msg.uid) {
    const m = { ...msg };
    m.fingerprint ??= fingerprintOf({ from: m.from, subject: m.subject, receivedAt: m.receivedAt, text: m.body });
    return m;
  }
  return { id: msg.messageId ?? msg.uid, subject: msg.subject, from: msg.from, fromName: msg.fromName, receivedAt: msg.receivedAt, body: msg.text, headers: msg.headers ?? {}, conversationId: msg.threadId, fingerprint: msg.fingerprint, accountId: msg.accountId };
}

/** Envois automatiques des sites d'emploi : jamais pris pour la réponse d'un recruteur. */
const JOB_SITE = /@([a-z0-9-]+\.)*(indeed|indeedemail|linkedin|welcometothejungle|wttj|hellowork|regionsjob|apec|adzuna|jooble|jobijoba|meteojob|talent|monster|jobteaser)\.[a-z.]+>?$/i;

/** Un rattachement incertain ne vous est soumis que si le message ressemble vraiment à la réponse d'un recruteur (ni alerte, ni lettre d'information). */
function worthAsking(msg, match) {
  const h = Object.fromEntries(Object.entries(msg.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  if (h['list-unsubscribe'] || JOB_SITE.test(String(msg.from ?? ''))) return false;
  const { category } = classifyByRules(msg);
  return category !== 'AUTO_REPLY' && (category !== 'OTHER' || match.score >= 5);
}

/**
 * Traite des messages déjà récupérés (idempotent : un message n'est enregistré qu'une fois, même lu dans deux comptes — identifiant de message
 * puis empreinte de contenu). Chaque réponse reçoit une PROCHAINE ACTION proposée et, si besoin, une SUGGESTION de statut à accepter ou refuser :
 * le statut n'est jamais changé ici, et rien n'est envoyé.
 */
export async function processMessages(ctx, input) {
  const { db, logger, llm } = ctx;
  const messages = input.map(asMessage);
  const out = { seen: messages.length, matched: 0, suggestions: 0, toAttach: 0, ignored: 0, duplicates: 0, byCategory: {}, nextActions: [], unmatched: [] };
  // du plus ancien au plus récent : l'état de la candidature évolue dans l'ordre réel des échanges
  for (const msg of [...messages].sort((x, y) => String(x.receivedAt).localeCompare(String(y.receivedAt)))) {
    // même identifiant de message ; ou même empreinte de contenu quand l'un des deux n'a pas de vrai Message-ID (contient « @ »)
    const realId = /@/.test(String(msg.id));
    if (db.prepare('SELECT 1 FROM email_events WHERE message_id = ?').get(msg.id) || db.prepare(`SELECT 1 FROM email_events WHERE fingerprint = ? ${realId ? "AND message_id NOT LIKE '%@%'" : ''}`).get(msg.fingerprint)) {
      out.duplicates++;
      continue;
    }
    const match = rankMatches(db, msg);
    if (match.level === 'doute' && !worthAsking(msg, match)) match.level = null;
    if (!match.level) {
      out.ignored++;
      out.unmatched.push(String(msg.subject ?? '').slice(0, 80)); // sujet seulement, pour diagnostiquer un refus non rattaché
      continue; // sans lien avec une candidature : jamais enregistré ni lu plus avant
    }
    const doubt = match.level === 'doute';
    const a = doubt ? null : match.best;
    const cls = doubt ? classifyByRules(msg) : await classifyEmail(msg, llm); // aucune IA tant que la candidature n'est pas certaine
    const action = nextActionFor(cls.category, cls.flags);
    const snippet = msg.body.replace(/\s+/g, ' ').trim().slice(0, 300);
    const row = {
      application_id: a?.id ?? null, direction: 'in', message_id: msg.id, from_addr: msg.from, from_name: msg.fromName ?? null, subject: msg.subject, received_at: msg.receivedAt, category: cls.category, snippet,
      processed_at: now(), fingerprint: msg.fingerprint, next_action: action.code === 'none' ? null : action.label, account_id: msg.accountId ?? null, confidence: cls.confidence, match_level: match.level,
      match_reasons: JSON.stringify(match.reasons), candidates: doubt ? JSON.stringify(match.candidates) : null, body: msg.body.trim().slice(0, BODY_MAX), in_reply_to: referencedIds(msg)[0] ?? null,
    };
    const cols = Object.keys(row);
    const id = Number(db.prepare(`INSERT INTO email_events (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(',')})`).run(...cols.map((k) => row[k] ?? null)).lastInsertRowid);
    out.byCategory[cls.category] = (out.byCategory[cls.category] ?? 0) + 1;
    const label = CATEGORIES[cls.category];
    if (doubt) {
      out.toAttach++;
      logger.log({ source: 'inbox', action: 'reply.doute', result: nb`${label} : ${match.candidates.length} candidature(s) possible(s), à choisir dans « Réponses reçues »` });
      continue;
    }
    out.matched++;
    if (action.code !== 'none') out.nextActions.push({ application: a.id, company: a.company, title: a.job_title, category: cls.category, action: action.label, urgency: action.urgency });
    logger.log({ source: 'inbox', offer: a.job_title, action: `reply.${cls.category.toLowerCase()}`, result: `${a.company} : ${label} — « ${msg.subject.slice(0, 80)} » (${cls.by}, confiance ${cls.confidence}, rattachement ${match.level})` });
    if (cls.category === 'AUTO_REPLY') continue; // ne compte pas comme une réponse
    const suggestion = applyReply(ctx, { ...row, id }, db.prepare('SELECT * FROM applications WHERE id = ?').get(a.id));
    if (suggestion) out.suggestions++;
    const full = getFull(db, a.job_id);
    await sendNotification(ctx, { kind: 'reply', refId: id, label: a.job_title, email: replyDetectedEmail({ offer: full.offer, category: cls.category, label, from: msg.fromName ? `${msg.fromName} <${msg.from}>` : msg.from, subject: msg.subject, snippet: snippet || '(message vide)', received: String(msg.receivedAt ?? '').slice(0, 16).replace('T', ' '), nextAction: action.code === 'none' ? null : action, suggestion: suggestion ? statutLabel(suggestion.to) : null }) });
  }
  return out;
}

/**
 * Lit les boîtes connectées (comptes Gmail / IMAP, connecteurs optionnels) en LECTURE SEULE, seulement pour les réponses des recruteurs.
 * Sans candidature envoyée, la boîte n'est pas lue. Ne supprime, ne déplace et ne marque rien.
 */
export async function checkInbox(ctx, { sinceDays = lookbackDays(ctx.config.dataDir), maxPages = 5 } = {}) {
  const { db, logger } = ctx;
  const skipped = (why) => {
    logger.log({ source: 'inbox', action: 'inbox.skip', result: why });
    return { skipped: true, seen: 0, matched: 0, ignored: 0, duplicates: 0, byCategory: {} };
  };
  if (!mailSources(ctx).any) return skipped('aucun compte e-mail connecté (menu Comptes e-mail)');
  if (!db.prepare('SELECT 1 FROM applications WHERE applied_at IS NOT NULL LIMIT 1').get()) return skipped('aucune candidature envoyée : rien à suivre');
  const r = await processNewMail(ctx, { sinceDays, maxPages });
  const rep = r.replies ?? { seen: 0, matched: 0, ignored: 0, duplicates: 0, toAttach: 0, suggestions: 0, byCategory: {}, nextActions: [], unmatched: [] };
  if (rep.unmatched?.length) logger.log({ source: 'inbox', action: 'inbox.unmatched', result: nb`${rep.unmatched.length} message(s) sans candidature rattachée (ignorés) : ${rep.unmatched.slice(0, 10).map((x) => `« ${x} »`).join(' ; ')}` });
  logger.log({ source: 'inbox', action: 'inbox.check', result: nb`${r.seen} message(s) lus · ${rep.matched} rattaché(s) à une candidature · ${rep.suggestions} changement(s) de statut proposé(s) · ${rep.toAttach} à rattacher par vous · ${rep.duplicates} déjà traités · ${r.duplicates} doublon(s) entre comptes` });
  return { ...rep, seen: r.seen, crossDuplicates: r.duplicates, accounts: r.accounts, errors: r.errors };
}
