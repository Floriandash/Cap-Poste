/**
 * ACCÈS DEPUIS LE TÉLÉPHONE (Réglages, Téléphone). Éteint par défaut.
 *  - l'interface de l'ordinateur reste sur 127.0.0.1 ; un second accès, séparé, n'est ouvert que si vous l'activez ;
 *  - réseaux privés seulement (Wi-Fi de la maison, Tailscale) : une adresse publique est toujours refusée ;
 *  - un téléphone entre avec un code affiché sur l'ordinateur : 15 minutes, 3 utilisations, annulé après 8 erreurs ;
 *  - chaque appareil a sa propre clé (seule son empreinte est enregistrée) et se retire en un clic ;
 *  - comptes, clés, sauvegardes, mises à jour et cet écran restent réservés à l'ordinateur.
 */
import crypto from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import { WorkflowError } from '../applications.js';
import { getSetting, setSetting } from '../sending/queue.js';

export const PHONE_PORT = 47823; // fixe : l'icône posée sur l'écran d'accueil garde la même adresse
export const COOKIE = 'appareil';
const KEY = 'phone_access';
const CODE_MS = 15 * 60_000;
const CODE_USES = 3; // sur iPhone, l'application installée ne partage pas la connexion de Safari : le même code doit resservir
const CODE_ERRORS = 8;
const IDLE_MS = 90 * 24 * 3600_000; // appareil jamais revu depuis 90 jours : à relier de nouveau
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sans I, L, O, 0, 1

const hash = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const v4 = (a) => String(a ?? '').replace(/^::ffff:/i, '');

export function phoneSettings(db) {
  let v = {};
  try { v = JSON.parse(getSetting(db, KEY) ?? '{}'); } catch { /* réglage illisible : accès éteint */ }
  return { enabled: v.enabled === true, scope: v.scope === 'maison' ? 'maison' : 'tailscale', devices: Array.isArray(v.devices) ? v.devices : [] };
}
const save = (db, patch) => setSetting(db, KEY, JSON.stringify({ ...phoneSettings(db), ...patch }));

/** Nature d'une adresse : « tailscale », « maison » (réseau privé), « local » ou null (publique : toujours refusée). */
export function networkOf(address) {
  const a = v4(address);
  if (!net.isIPv4(a)) return a === '::1' ? 'local' : null;
  const [x, y] = a.split('.').map(Number);
  if (x === 127) return 'local';
  if (x === 100 && y >= 64 && y <= 127) return 'tailscale';
  if (x === 10 || (x === 192 && y === 168) || (x === 172 && y >= 16 && y <= 31)) return 'maison';
  return null;
}

const VIRTUAL = /vethernet|wsl|docker|virtualbox|vmware|hyper-v|^br-|^veth|^virbr/i;
/** Adresses de cet ordinateur utilisables par un téléphone, la plus probable d'abord. */
export function phoneAddresses(scope, { interfaces = os.networkInterfaces() } = {}) {
  const rank = (i) => (i.kind === 'tailscale' ? 0 : i.address.startsWith('192.168.') ? 1 : i.address.startsWith('10.') ? 2 : 3);
  return Object.entries(interfaces).filter(([name]) => !VIRTUAL.test(name))
    .flatMap(([, list]) => list ?? []).filter((i) => !i.internal && (i.family === 'IPv4' || i.family === 4))
    .map((i) => ({ address: i.address, kind: networkOf(i.address) }))
    .filter((i) => i.kind === 'tailscale' || (i.kind === 'maison' && scope === 'maison'))
    .sort((a, b) => rank(a) - rank(b));
}

/** Réservé à l'ordinateur : clés, comptes, sauvegardes, système, et tout ce qui ouvre une fenêtre sur l'ordinateur. */
const COMPUTER_ONLY = ['/reglages/telephone', '/reglages/experimental', '/extension', '/maj', '/ia', '/comptes', '/messagerie', '/mailing', '/agregateurs', '/configuration', '/planification', '/diagnostic', '/sante', '/logs', '/demarrage', '/importer-annonce', '/profil', '/profile/sauvegarde.zip', '/profile/export-candidatures.zip', '/documents/linkedin'];
export const computerOnly = (path) => { const p = String(path).toLowerCase().replace(/\/{2,}/g, '/'); return COMPUTER_ONLY.some((x) => p === x || p.startsWith(`${x}/`)); };
const PUBLIC = /^\/(static\/(style\.css|fonts\/[\w-]+\.woff2)|icon\.svg|favicon\.ico|icones\/[\w-]+\.png|manifest\.webmanifest)$/;

const deviceName = (ua) => (/iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? (/Mobile/.test(ua) ? 'Téléphone Android' : 'Tablette Android') : 'Autre appareil');
const cookieOf = (req) => new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]{20,100})(?:;|$)`).exec(String(req.headers.cookie ?? ''))?.[1] ?? null;
const readForm = (req) => new Promise((resolve, reject) => {
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 2000) { reject(new Error('trop long')); req.destroy(); } });
  req.on('end', () => resolve(new URLSearchParams(body)));
  req.on('error', reject);
});

export function createPhoneAccess(ctx, { port = PHONE_PORT, bind = '0.0.0.0', interfaces, now = () => Date.now(), retryMs = 8000 } = {}) {
  const { db } = ctx;
  let handler = null;
  let server = null;
  let error = null;
  let code = null; // en mémoire seulement : { value, until, uses, errors }
  const log = (action, result) => ctx.logger?.log({ source: 'web', action: `phone.${action}`, result });

  const api = {
    /** Application web à servir (donnée une fois au démarrage). */
    attach(app) { handler = app; return api; },
    settings: () => phoneSettings(db),
    addresses: () => phoneAddresses(phoneSettings(db).scope, interfaces ? { interfaces: interfaces() } : {}),
    state: () => ({ ...phoneSettings(db), listening: Boolean(server?.listening), port: server?.address?.()?.port ?? port, error, code: api.code(), addresses: api.addresses() }),
    code: () => (code && code.until > now() && code.uses > 0 ? { value: code.value, until: code.until } : null),
    newCode() {
      if (!phoneSettings(db).enabled) throw new WorkflowError('Activez d’abord l’accès téléphone.');
      const pick = () => Array.from({ length: 4 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
      code = { value: `${pick()}-${pick()}`, until: now() + CODE_MS, uses: CODE_USES, errors: 0 };
      return api.code();
    },
    /** Échange le code contre la clé de cet appareil. */
    pair(input, ua = '') {
      if (!api.code()) throw new WorkflowError('Aucun code en cours. Sur l’ordinateur : Réglages, Téléphone, « Afficher un code ».');
      const clean = String(input ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!crypto.timingSafeEqual(Buffer.from(hash(clean)), Buffer.from(hash(code.value.replace('-', ''))))) {
        if (++code.errors >= CODE_ERRORS) { code = null; log('code', 'annulé après trop d’erreurs'); throw new WorkflowError('Trop d’erreurs : ce code est annulé. Affichez-en un nouveau sur l’ordinateur.'); }
        throw new WorkflowError('Code incorrect.');
      }
      code.uses -= 1;
      const token = crypto.randomBytes(32).toString('base64url');
      const at = new Date(now()).toISOString();
      const device = { id: crypto.randomBytes(6).toString('hex'), name: deviceName(ua), hash: hash(token), createdAt: at, seenAt: at };
      save(db, { devices: [...phoneSettings(db).devices, device] });
      log('relié', device.name);
      return { token, device };
    },
    deviceFor(token) {
      if (!token) return null;
      const { devices } = phoneSettings(db);
      const d = devices.find((x) => x.hash === hash(token));
      if (!d || now() - Date.parse(d.seenAt) > IDLE_MS) return null;
      if (now() - Date.parse(d.seenAt) > 3600_000) save(db, { devices: devices.map((x) => (x.id === d.id ? { ...x, seenAt: new Date(now()).toISOString() } : x)) });
      return d;
    },
    remove(id) { save(db, { devices: phoneSettings(db).devices.filter((d) => d.id !== id) }); log('retiré', 'appareil retiré'); },
    async enable(scope) {
      if (!['maison', 'tailscale'].includes(scope)) throw new WorkflowError('Choisissez un réseau.');
      save(db, { enabled: true, scope });
      await api.start();
      if (error) { const e = error; save(db, { enabled: false }); throw new WorkflowError(e); }
      log('activé', scope);
    },
    /** Éteint l'accès et délie tous les appareils. */
    async disable() { save(db, { enabled: false, devices: [] }); code = null; await api.stop(); log('éteint', 'tous les appareils sont déliés'); },
    start() {
      if (!handler || server?.listening || !phoneSettings(db).enabled) return Promise.resolve();
      const t0 = Date.now();
      return new Promise((resolve) => {
        const attempt = () => {
          const s = http.createServer((req, res) => { req.phone = true; handler(req, res); });
          s.maxConnections = 60;
          s.once('error', (e) => {
            // redémarrage : l'ancien programme libère l'accès dans un instant
            if (e.code === 'EADDRINUSE' && Date.now() - t0 < retryMs) return setTimeout(attempt, 200);
            error = e.code === 'EADDRINUSE' ? 'L’accès téléphone est déjà utilisé par une autre fenêtre de « candidature ». Fermez-la, puis réessayez.' : `Accès téléphone impossible : ${e.message}`;
            resolve();
          });
          s.listen(port, bind, () => { server = s; error = null; resolve(); });
        };
        attempt();
      });
    },
    stop: () => new Promise((resolve) => { const s = server; server = null; if (!s) return resolve(); s.close(() => resolve()); s.closeAllConnections?.(); }),

    /** Contrôle d'entrée : placé avant tout le reste de l'application. Sans effet pour l'ordinateur lui-même. */
    gate: (pages) => async (req, res, next) => {
      if (!req.phone) return next();
      const st = phoneSettings(db);
      if (!st.enabled) return req.socket.destroy();
      const here = networkOf(req.socket.localAddress);
      const from = networkOf(req.socket.remoteAddress);
      const host = String(req.headers.host ?? '').toLowerCase().replace(/:\d+$/, '');
      const allowed = (n) => n === 'tailscale' || n === 'local' || (n === 'maison' && st.scope === 'maison');
      // « local » : relais HTTPS de Tailscale (tailscale serve), reconnu à son nom en .ts.net
      const hostOk = here === 'local' ? /^[a-z0-9.-]+\.ts\.net$/.test(host) : host === v4(req.socket.localAddress) || /^[a-z0-9.-]+\.ts\.net$/.test(host) || host === `${os.hostname().toLowerCase()}.local`;
      if (!allowed(here) || !allowed(from) || !hostOk) return res.status(403).type('text').send('Accès refusé depuis ce réseau.');
      if (req.method === 'GET' && PUBLIC.test(req.path)) return next();
      const secure = here === 'local' && req.headers['x-forwarded-proto'] === 'https';
      const cookie = (value, maxAge) => res.cookie(COOKIE, value, { httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge });
      const show = (status, view) => { pages.headers(res); res.status(status).type('html').send(view.toString()); };

      if (req.path === '/telephone/relier') {
        if (req.method === 'GET') return show(200, pages.pairPage({ code: String(req.query?.code ?? '').slice(0, 12) }));
        if (req.method !== 'POST') return res.status(405).end();
        try {
          const { token } = api.pair((await readForm(req)).get('code'), String(req.headers['user-agent'] ?? ''));
          cookie(token, 180 * 24 * 3600_000);
          return res.redirect(303, '/telephone');
        } catch (e) {
          if (!(e instanceof WorkflowError)) return res.status(400).end();
          return show(403, pages.pairPage({ err: e.message }));
        }
      }
      const device = api.deviceFor(cookieOf(req));
      if (!device) return req.method === 'GET' ? show(401, pages.pairPage({})) : res.status(401).type('text').send('Appareil non relié.');
      req.phoneDevice = device;
      if (computerOnly(req.path)) return show(403, pages.computerPage());
      next();
    },
  };
  return api;
}
