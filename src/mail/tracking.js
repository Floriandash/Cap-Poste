import { nb } from '../util/accord.js';
import { lookbackDays } from './settings.js';
import { accountsOf } from './accounts/hub.js';
import { fromGraphMessage } from './accounts/normalize.js';
import { processMessages } from './inbox.js';
import { now } from '../db/index.js';

/**
 * COUCHE UNIQUE DE SUIVI DES MESSAGES. Tous les fournisseurs (comptes Gmail / IMAP, et connecteurs optionnels Microsoft Graph,
 * Outlook Web, IMAP de .env) fournissent des messages à la MÊME forme (voir accounts/normalize.js) ; ici on les lit une seule fois par passage
 * et on alimente la même couche métier :
 *   1. dédoublonnage entre comptes (Message-ID, puis empreinte de contenu) ;
 *   2. réponses des recruteurs : association aux candidatures, classement, prochaine action, notifications (inbox.js).
 * Les points de reprise des comptes n'avancent qu'APRÈS le traitement (aucun message perdu si une étape échoue).
 */
const getState = (db, k) => db.prepare('SELECT value FROM state WHERE key = ?').get(k)?.value ?? null;
const setState = (db, k, v) => db.prepare('INSERT INTO state (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, v);
const SELECT = 'id,internetMessageId,subject,from,receivedDateTime,bodyPreview,body,conversationId,internetMessageHeaders';

/** Y a-t-il au moins une façon de lire une boîte ? */
export function mailSources(ctx) {
  let accounts = 0;
  try {
    accounts = accountsOf(ctx).enabled().length;
  } catch {
    /* coffre illisible : signalé ailleurs */
  }
  const legacy = Boolean(ctx.mailer?.graph);
  return { accounts, legacy, any: accounts > 0 || legacy, legacyKind: ctx.mailer?.kind ?? null };
}

/** Connecteurs hérités (Graph, Outlook Web, IMAP de .env) : lecture de la boîte de réception au format Graph, converti en forme unique. */
async function pullLegacy(ctx, { sinceDays, maxPages }) {
  const { db, mailer } = ctx;
  const last = getState(db, 'inbox_since');
  const floor = new Date(Date.now() - sinceDays * 86400_000);
  const since = new Date(Math.max(new Date(last ?? floor).getTime() - 86400_000, floor.getTime()));
  const startedAt = now();
  let url = `/me/mailFolders/inbox/messages?$top=50&$orderby=${encodeURIComponent('receivedDateTime desc')}&$filter=${encodeURIComponent(`receivedDateTime ge ${since.toISOString()}`)}&$select=${SELECT}`;
  const messages = [];
  for (let page = 0; url && page < maxPages; page++) {
    const res = await mailer.graph.get(url);
    messages.push(...(res.value ?? []).map((m) => fromGraphMessage(m, { accountId: `legacy:${mailer.kind}`, provider: mailer.kind })));
    url = res['@odata.nextLink'] ?? null;
  }
  return { messages, commit: () => setState(db, 'inbox_since', startedAt) };
}

/**
 * Retire les doublons entre comptes. Deux messages sont le même si leur Message-ID est identique ; l'empreinte de contenu ne sert que lorsque
 * l'un des deux n'a pas de Message-ID (Outlook Web…) — deux vrais messages distincts au contenu proche ne sont jamais confondus.
 * Le premier compte rencontré garde le message.
 */
export function dedupe(messages) {
  const seenId = new Set();
  const fpAny = new Set();
  const fpNoId = new Set();
  const out = [];
  let duplicates = 0;
  for (const m of messages) {
    const dup = (m.messageId && seenId.has(m.messageId)) || fpNoId.has(m.fingerprint) || (!m.messageId && fpAny.has(m.fingerprint));
    if (dup) {
      duplicates += 1;
      continue;
    }
    if (m.messageId) seenId.add(m.messageId);
    else fpNoId.add(m.fingerprint);
    fpAny.add(m.fingerprint);
    out.push(m);
  }
  return { messages: out, duplicates };
}

/**
 * Lit les nouveaux messages de toutes les sources, traite les réponses puis enregistre les points de reprise.
 * @param {object} opts  { sinceDays, maxPages }
 */
export async function processNewMail(ctx, { sinceDays = lookbackDays(ctx.config.dataDir), maxPages = 5 } = {}) {
  const { logger } = ctx;
  const src = mailSources(ctx);
  const result = { accounts: [], seen: 0, duplicates: 0, replies: null, errors: [] };
  if (!src.any) return result;
  const commits = [];
  const batches = [];
  if (src.accounts) {
    for (const r of await accountsOf(ctx).fetchAll({ sinceDays, deferCommit: true })) {
      result.accounts.push({ id: r.account.id, address: r.account.address, provider: r.account.provider, count: r.messages.length, mode: r.mode ?? null, error: r.error });
      if (r.error) {
        result.errors.push(`${r.account.address} : ${r.error}`);
        logger?.log({ source: 'mail', action: 'compte.lecture', result: `${r.account.address} : échec`, error: new Error(r.error) });
      } else {
        batches.push(...r.messages);
        commits.push(r.commit);
      }
    }
  }
  if (src.legacy) {
    try {
      const l = await pullLegacy(ctx, { sinceDays, maxPages });
      result.accounts.push({ id: `legacy:${src.legacyKind}`, address: `connecteur optionnel (${src.legacyKind})`, provider: src.legacyKind, count: l.messages.length, mode: 'window', error: null });
      batches.push(...l.messages);
      commits.push(l.commit);
    } catch (e) {
      result.errors.push(`connecteur optionnel (${src.legacyKind}) : ${e.message}`);
      logger?.log({ source: 'mail', action: 'connecteur.lecture', result: 'échec', error: e });
      if (!result.accounts.length) throw e; // un seul connecteur et il échoue : l'erreur remonte comme avant
    }
  }
  const { messages, duplicates } = dedupe(batches);
  result.seen = messages.length;
  result.duplicates = duplicates;
  result.replies = await processMessages(ctx, messages);
  for (const c of commits) c();
  logger?.log({ source: 'mail', action: 'mail.sync', result: nb`${result.seen} message(s) · ${duplicates} doublon(s) entre comptes · ${result.replies?.matched ?? 0} réponse(s) rattachée(s)` });
  return result;
}
