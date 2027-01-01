import path from 'node:path';
import { createVault } from './vault.js';
import { createAccountRegistry } from './registry.js';
import { PROVIDERS, detectProvider } from './providers.js';
import { createImapSource } from './imap-source.js';
import { appendDraftImap } from '../draft.js';
import { readSentEnvelopes } from '../sent.js';
import nodemailer from 'nodemailer';

/**
 * CONCENTRATEUR des comptes e-mail, indépendant du fournisseur : liste, ajout (IMAP avec mot de passe d'application), test, activation,
 * synchronisation incrémentale et suppression des données de connexion. (La connexion OAuth a été retirée en 0.12.0.)
 * Les connecteurs hérités (Microsoft Graph, Outlook Web, IMAP configuré dans .env) restent gérés par `ctx.mailer` et sont lus par
 * la couche de suivi comme des « comptes hérités » (voir tracking.js).
 */
export class AccountError extends Error {}
/** Message clair pour une erreur d'envoi SMTP (jamais d'identifiant ni de mot de passe dans le texte). */
function explainSmtp(e, a) {
  const code = e.code ?? '';
  const resp = Number(e.responseCode) || 0;
  if (code === 'EAUTH' || resp === 535 || resp === 534) return `Authentification refusée par le serveur d’envoi de ${a.address} : vérifiez le mot de passe d’application (il doit aussi autoriser l’envoi) ou reconnectez le compte.`;
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'ENOTFOUND', 'EDNS'].includes(code)) return `Serveur d’envoi injoignable (${code}) : vérifiez l’adresse, le port et la sécurité SMTP.`;
  return `Envoi impossible : ${String(e.message ?? e).split('\n')[0].replace(/pass[^ ]*/gi, '…')}`;
}
const OAUTH_REMOVED = 'Ce compte utilisait une connexion OAuth, retirée du projet : supprimez-le puis reconnectez la messagerie par le navigateur ou par IMAP avec un mot de passe d’application.';

export function createAccountHub(config, { imapClientFactory, smtpFactory = (o) => nodemailer.createTransport(o), resolveMx, now = () => Date.now(), vault, registry, passphrase } = {}) {
  const dir = config.dataDir;
  const v = vault ?? createVault({ file: path.join(dir, 'mail-vault.json'), ...(passphrase !== undefined ? { passphrase } : {}) });
  const reg = registry ?? createAccountRegistry({ file: path.join(dir, 'mail-accounts.json') });
  const legacy = (a) => (a && a.method === 'oauth' ? { ...a, needsReauth: true, lastError: OAUTH_REMOVED } : a);
  function sourceOf(a) {
    if (a.method !== 'imap') throw new AccountError(OAUTH_REMOVED);
    return createImapSource({ account: a, clientFactory: imapClientFactory, getSecret: async () => v.get(`pwd:${a.id}`) ?? {} });
  }

  /** Réglages d'envoi d'un compte : les siens, sinon ceux du fournisseur. */
  const smtpSettings = (a) => {
    const preset = PROVIDERS[a.provider]?.smtp ?? PROVIDERS.custom.smtp;
    const own = a.smtp ?? {};
    return { host: (own.host || preset.host || '').trim(), port: Number(own.port || preset.port), security: own.security || preset.security };
  };
  const transportOf = async (a) => {
    const st = smtpSettings(a);
    if (!st.host) throw new AccountError('Serveur d’envoi (SMTP) non renseigné.');
    if (!['ssl', 'starttls'].includes(st.security)) throw new AccountError('Sécurité SMTP : SSL/TLS ou STARTTLS uniquement (jamais en clair).');
    const secret = v.get(`pwd:${a.id}`) ?? {};
    if (!secret.password) throw new AccountError('Mot de passe d’application absent du coffre : reconnectez le compte.');
    const local = /^(127\.|localhost|::1)/.test(st.host);
    return smtpFactory({
      host: st.host, port: st.port, secure: st.security === 'ssl', requireTLS: st.security === 'starttls', auth: { user: secret.user || a.address, pass: secret.password },
      connectionTimeout: 15000, greetingTimeout: 15000, socketTimeout: 30000, ...(local ? { tls: { rejectUnauthorized: false } } : {}), // Proton Bridge : certificat local auto-signé
    });
  };

  const hub = {
    vault: v,
    registry: reg,
    /** Protection du coffre : 'passphrase' (TOKEN_ENCRYPTION_KEY) ou 'keyfile' (clé locale). */
    get protection() {
      return v.protection;
    },
    // un compte créé par une ancienne version (OAuth, retiré) reste visible, à reconnecter par navigateur ou IMAP, et peut être supprimé
    list: () => reg.list().map(legacy),
    get: (id) => legacy(reg.get(id)),
    enabled: () => reg.list().map(legacy).filter((a) => a.enabled && !a.needsReauth),
    detect: (email) => detectProvider(email, resolveMx ? { resolveMx } : undefined),

    /** Compte IMAP (mot de passe d'application). Le mot de passe va dans le coffre, jamais dans .env ni dans le registre. */
    addImap({ address, provider = 'custom', host, port, security, password, user }) {
      const preset = PROVIDERS[provider]?.imap ?? PROVIDERS.custom.imap;
      if (!address || !password) throw new AccountError('Adresse et mot de passe d’application requis.');
      const imap = { host: (host || preset.host).trim(), port: Number(port || preset.port), security: security || preset.security };
      if (!imap.host) throw new AccountError('Serveur IMAP requis.');
      if (!['ssl', 'starttls'].includes(imap.security)) throw new AccountError('Sécurité IMAP : SSL/TLS ou STARTTLS uniquement (jamais en clair).');
      const existing = reg.find(address, 'imap');
      const acc = existing ?? reg.add({ address, provider, method: 'imap', label: PROVIDERS[provider]?.label ?? provider, imap, scopes: ['lecture seule (INBOX)'] });
      reg.update(acc.id, { imap, needsReauth: false, lastError: null, enabled: true });
      v.set(`pwd:${acc.id}`, { password, user: user || null });
      return reg.get(acc.id);
    },

    /** Test de connexion : renvoie l'adresse, le nombre de messages et les permissions accordées. */
    async test(id) {
      const a = reg.get(id);
      if (!a) throw new AccountError('Compte introuvable.');
      try {
        const r = await sourceOf(a).test();
        reg.update(id, { lastError: null, needsReauth: false });
        return { ...r, permissions: a.scopes ?? [], method: a.method, protection: v.protection };
      } catch (e) {
        reg.update(id, { lastError: e.message });
        throw e;
      }
    },

    setEnabled: (id, on) => reg.update(id, { enabled: Boolean(on) }),

    // — ENVOI (SMTP) : désactivé par défaut, activé compte par compte par l'utilisateur ; ne sert qu'au bouton « Envoyer » d'une candidature approuvée
    smtpSettings,
    /** Active / désactive l'envoi d'un compte ; `smtp` (facultatif) remplace les réglages du fournisseur. */
    setSending(id, on, smtp = null) {
      const a = reg.get(id);
      if (!a) throw new AccountError('Compte introuvable.');
      if (a.method !== 'imap') throw new AccountError('L’envoi n’est disponible que pour les comptes IMAP avec mot de passe d’application.');
      if (smtp?.security && !['ssl', 'starttls'].includes(smtp.security)) throw new AccountError('Sécurité SMTP : SSL/TLS ou STARTTLS uniquement (jamais en clair).');
      if (smtp?.port !== undefined && !(Number(smtp.port) > 0 && Number(smtp.port) < 65536)) throw new AccountError('Port SMTP invalide.');
      if (on && !smtpSettings({ ...a, ...(smtp ? { smtp } : {}) }).host) throw new AccountError('Renseignez le serveur d’envoi (SMTP).');
      return reg.update(id, { sendEnabled: Boolean(on), ...(smtp ? { smtp } : {}) });
    },
    /** Test de la connexion d'envoi : connexion + authentification SEULEMENT, aucun message n'est envoyé. */
    async smtpTest(id) {
      const a = reg.get(id);
      if (!a) throw new AccountError('Compte introuvable.');
      const t = await transportOf(a);
      try {
        await t.verify();
      } catch (e) {
        throw new AccountError(explainSmtp(e, a));
      } finally {
        t.close?.();
      }
      return { host: smtpSettings(a).host, user: a.address };
    },
    /** Compte autorisé à envoyer (le premier, parmi les comptes actifs et activés pour l'envoi), ou null. */
    sender: () => hub.enabled().find((a) => a.sendEnabled === true && a.method === 'imap') ?? null,
    /** Compte sur lequel déposer un brouillon : n'importe quel compte IMAP connecté (aucun envoi). */
    draftAccount: () => hub.enabled().find((a) => a.method === 'imap') ?? null,
    /** Enveloppes du dossier Envoyés (lecture seule, 60 jours par défaut) : aucun corps de message. */
    readSent(id, opts = {}) {
      const a = reg.get(id);
      if (!a || a.method !== 'imap') throw new AccountError('Ce compte ne permet pas de lire le dossier Envoyés.');
      return readSentEnvelopes({ account: a, getSecret: async () => v.get(`pwd:${a.id}`) ?? {}, clientFactory: imapClientFactory, ...opts }).catch((e) => {
        throw new AccountError(`Dossier Envoyés non lu : ${e.message}`);
      });
    },
    /** Dépose un brouillon (message brut) dans le dossier des brouillons du compte `id`. Ne l'envoie jamais. */
    async createDraft(id, raw) {
      const a = reg.get(id);
      if (!a || a.method !== 'imap') throw new AccountError('Ce compte ne permet pas de déposer un brouillon.');
      try {
        return await appendDraftImap({ account: a, getSecret: async () => v.get(`pwd:${a.id}`) ?? {}, clientFactory: imapClientFactory, raw });
      } catch (e) {
        throw new AccountError(`Brouillon non déposé : ${e.message}`);
      }
    },
    /** Envoie UN message avec le compte `id`. Appelé uniquement par une action explicite de l'utilisateur. */
    async sendMail(id, { to, subject, text, attachments = [] }) {
      const a = reg.get(id);
      if (!a || a.sendEnabled !== true) throw new AccountError('L’envoi n’est pas activé pour ce compte.');
      const t = await transportOf(a);
      try {
        const info = await t.sendMail({ from: a.address, to, subject, text, attachments: attachments.map((x) => ({ filename: x.name, content: x.content, contentType: x.contentType })) });
        const rejected = [...(info.rejected ?? [])];
        if (rejected.length) throw new AccountError(`Le serveur a refusé le destinataire : ${rejected.join(', ')}`);
        return { real: true, id: info.messageId ?? null, response: info.response ?? null };
      } catch (e) {
        if (e instanceof AccountError) throw e;
        throw new AccountError(explainSmtp(e, a));
      } finally {
        t.close?.();
      }
    },
    resetSync: (id) => reg.setSync(id, {}),

    /**
     * Lit les nouveaux messages de tous les comptes activés (incrémental) et enregistre le point de reprise APRÈS lecture réussie
     * (ou, avec `deferCommit`, quand l'appelant appelle `commit()` après avoir traité les messages : aucune perte si le traitement échoue).
     * Un compte en erreur n'empêche pas les autres.
     * @returns {Promise<{account:object, messages:object[], error:string|null, mode?:string}[]>}
     */
    async fetchAll({ sinceDays = 30, max, deferCommit = false } = {}) {
      const out = [];
      for (const a of hub.enabled()) {
        try {
          const r = await sourceOf(a).fetchNew({ sinceDays, ...(max ? { max } : {}), state: a.sync ?? {} });
          const commit = () => reg.update(a.id, { sync: r.state, lastSyncAt: new Date(now()).toISOString(), lastError: null });
          if (!deferCommit) commit(); // différé : le point de reprise n'avance qu'une fois les messages réellement traités
          out.push({ account: a, messages: r.messages, mode: r.mode, error: null, commit });
        } catch (e) {
          reg.update(a.id, { lastError: e.message });
          out.push({ account: a, messages: [], error: e.message });
        }
      }
      return out;
    },

    /**
     * Déconnexion : suppression du compte, de ses secrets et de son état
     * de synchronisation. Les candidatures et réponses déjà enregistrées dans la base ne sont pas touchées.
     */
    async remove(id) {
      const a = reg.get(id);
      if (!a) return { removed: false };
      v.delete(`tok:${id}`); // jeton d'une ancienne connexion OAuth, s'il en reste un
      v.delete(`pwd:${id}`);
      reg.remove(id);
      return { removed: true, revoked: null };
    },

    /** Supprime TOUT : comptes, secrets, clé locale du coffre. */
    async removeAll() {
      for (const a of reg.list()) await hub.remove(a.id);
      v.destroy();
      reg.clear();
    },
  };
  return hub;
}

const hubs = new WeakMap();
/** Concentrateur du contexte courant (recréé si la configuration a été rechargée). */
export function accountsOf(ctx, deps = {}) {
  const cached = hubs.get(ctx);
  if (cached && cached.config === ctx.config && !deps.fresh) return cached.hub;
  const hub = createAccountHub(ctx.config, { ...(ctx.mailDeps ?? {}), ...deps });
  hubs.set(ctx, { config: ctx.config, hub });
  return hub;
}
