import { PROVIDERS, imapSettings, imapConfigured } from './imap.js';
import { webConnected } from './outlook-web.js';

/** État de chaque façon de lire sa boîte e-mail (écran terminal et page web « Mailing »). */
export function mailingState(config) {
  const s = imapSettings(config);
  return {
    transport: config.mail.transport,
    imap: { configured: imapConfigured(config), provider: s.provider, label: PROVIDERS[s.provider]?.label ?? 'Messagerie', user: s.user, active: config.mail.transport === 'imap' },
    web: { connected: webConnected(config), active: config.mail.transport === 'browser' },
  };
}
