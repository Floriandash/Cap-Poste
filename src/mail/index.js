import fs from 'node:fs';
import path from 'node:path';
import { buildEml } from './eml.js';
import { createWebReader } from './outlook-web.js';
import { createImapReader } from './imap.js';

const slug = (s) => String(s).normalize('NFD').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '').slice(0, 60).toLowerCase();

/**
 * Transport e-mail par défaut : simulation (data/outbox/). L'envoi RÉEL d'une candidature passe par un compte e-mail dont l'utilisateur a activé l'envoi (SMTP, voir sender.js), jamais par ce transport.
 *  - file    : écrit .eml / .html / .txt dans data/outbox/ (mode par défaut) ;
 *  - browser : Outlook Web par navigateur piloté, LECTURE seule ; l'envoi reste une simulation ;
 *  - imap    : autre messagerie (Gmail, Proton Bridge…) par mot de passe d'application, LECTURE seule.
 * `real` est toujours false. La propriété `graph` désigne le lecteur de messages (Outlook Web ou IMAP), pas Microsoft Graph.
 */
export function createMailer(config, { playwright, imapClientFactory } = {}) {
  const fileTransport = {
    kind: 'file',
    real: false,
    async send({ to, subject, text, html, attachments = [] }) {
      fs.mkdirSync(config.outboxDir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const base = path.join(config.outboxDir, `${stamp}-${slug(subject)}`);
      fs.writeFileSync(`${base}.eml`, buildEml({ from: config.candidate.email, to, subject, text, html, attachments }));
      if (html) fs.writeFileSync(`${base}.html`, html);
      fs.writeFileSync(`${base}.txt`, `À : ${[].concat(to).join(', ')}\nObjet : ${subject}\nPièces jointes : ${attachments.map((a) => a.name).join(', ') || '—'}\n\n${text}`);
      for (const a of attachments) fs.writeFileSync(`${base}__${slug(a.name)}${path.extname(a.name)}`, a.content);
      return { real: false, id: base };
    },
  };
  // Outlook Web par navigateur piloté : LECTURE seule des réponses ; l'envoi reste une simulation (data/outbox)
  if (config.mail.transport === 'browser') {
    return { ...fileTransport, kind: 'browser', real: false, graph: createWebReader(config, { playwright }) };
  }
  // Autre messagerie (Gmail, Proton Bridge, Orange, Free…) par IMAP : LECTURE seule ; l'envoi reste une simulation
  if (config.mail.transport === 'imap') {
    return { ...fileTransport, kind: 'imap', real: false, graph: createImapReader(config, { clientFactory: imapClientFactory }) };
  }
  return fileTransport;
}
