import { accountsOf } from './accounts/hub.js';
import { webConnected } from './outlook-web.js';
import { sendWithWeb } from './outlook-web-send.js';

/**
 * ENVOI RÉEL d'une candidature par e-mail (SMTP) — seulement si l'utilisateur a activé l'envoi sur un compte connecté.
 *  - sans compte autorisé : null (le transport par défaut reste la simulation dans data/outbox) ;
 *  - seule la file « À valider » s'en sert (voir QUEUE_SEND dans apply.js).
 * À défaut de compte SMTP : la session Outlook Web, uniquement si l'essai de la page « Expérimental » a été reçu et confirmé.
 */
export function accountSender(ctx, { web = true } = {}) {
  let acc = null;
  let hub;
  try {
    hub = accountsOf(ctx);
    acc = hub.sender();
  } catch { /* coffre illisible : aucun envoi réel par ce chemin */ }
  if (acc) return { kind: 'smtp', real: true, account: { id: acc.id, address: acc.address, provider: acc.provider }, send: (msg) => hub.sendMail(acc.id, msg) };
  if (!web) return null;
  const t = webTest(ctx);
  return t?.kind === 'web' && t.status === 'ok' ? webSender(ctx, { address: t.address }) : null;
}

function webTest(ctx) {
  try {
    return JSON.parse(ctx.db.prepare("SELECT value FROM app_settings WHERE key = 'experimental'").get()?.value ?? '{}').test ?? null;
  } catch {
    return null;
  }
}

/** Envoi par la session Outlook Web déjà ouverte par l'utilisateur (null si aucune session). Expérimental. */
export function webSender(ctx, { address = null } = {}) {
  if (!webConnected(ctx.config)) return null;
  return { kind: 'web', real: true, account: { id: 'web', address: address ?? '', provider: 'outlook-web' }, send: (msg) => sendWithWeb(ctx.config, msg, ctx.webDeps ?? {}) };
}
