/** Connexion IMAP commune (lecture comme dépôt de brouillon). Le mot de passe reste dans le coffre chiffré. */
import { ImapFlow } from 'imapflow';

export async function connectImap({ account, getSecret, clientFactory }) {
  const i = account.imap ?? {};
  const security = i.security ?? 'ssl';
  const local = /^(127\.|localhost|::1)/.test(i.host ?? '');
  const secret = await getSecret();
  const opts = {
    host: i.host, port: i.port || 993, secure: security === 'ssl', doSTARTTLS: security === 'starttls' ? true : undefined,
    auth: { user: secret.user || account.address, pass: secret.password }, logger: false,
    ...(local ? { tls: { rejectUnauthorized: false } } : {}),
  };
  const client = clientFactory ? clientFactory(opts) : new ImapFlow(opts);
  client.on?.('error', () => {});
  await client.connect();
  return client;
}
