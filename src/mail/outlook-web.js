import { lookbackDays } from './settings.js';
import { friendlyBrowserError, browserProfileDir, launchProfile } from '../util/browser-errors.js';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * LECTURE de la boîte Outlook Web (outlook.live.com) par un NAVIGATEUR PILOTÉ, pour qui n'a pas d'application Microsoft (Azure).
 *
 * Principes :
 *  - VOUS vous connectez vous-même dans la fenêtre du navigateur (mot de passe, double authentification) : le programme ne voit,
 *    ne demande et ne stocke JAMAIS votre mot de passe. Seule la session du navigateur est conservée dans data/outlook-web/ (hors Git).
 *  - LECTURE SEULE : l'agent ouvre la boîte de réception et lit les derniers messages. Il n'écrit, ne supprime, ne déplace et n'envoie rien.
 *    (Ouvrir un message peut le marquer « lu » selon vos réglages Outlook.)
 *  - Aucun contournement : si Microsoft redemande une connexion, une vérification ou affiche un CAPTCHA, la lecture s'ARRÊTE et
 *    vous devez vous reconnecter vous-même. Aucune option de dissimulation de l'automatisation n'est utilisée.
 *  - Les sélecteurs de la page Outlook viennent d'une connaissance générale de son interface (non vérifiée en direct) et peuvent
 *    cesser de fonctionner quand Microsoft change la page : `candidature outlook` → « Diagnostic de la page » aide à les corriger.
 *
 * Les messages sont renvoyés au format de Microsoft Graph, ce qui permet de réutiliser tel quel l'analyse des réponses (inbox.js)
 * .
 */

export const WEB_URL = 'https://outlook.live.com/mail/0/inbox';
export class WebSessionError extends Error {}

export const webDir = (config) => path.join(config.dataDir, 'outlook-web');
export const webProfileDir = (config) => path.join(webDir(config), 'profile');
const markerFile = (config) => path.join(webDir(config), 'session.json');

export function webConnected(config) {
  return fs.existsSync(markerFile(config)) && fs.existsSync(webProfileDir(config));
}
export function webSessionInfo(config) {
  try {
    return JSON.parse(fs.readFileSync(markerFile(config), 'utf8'));
  } catch {
    return null;
  }
}
function writeMarker(config, extra = {}) {
  fs.mkdirSync(webDir(config), { recursive: true, mode: 0o700 });
  fs.writeFileSync(markerFile(config), JSON.stringify({ connectedAt: new Date().toISOString(), url: config.mail.webUrl, ...extra }), { mode: 0o600 });
}
/** Supprime la session conservée (cookies du navigateur). */
export function forgetWebSession(config) {
  fs.rmSync(webDir(config), { recursive: true, force: true });
}

/** Déconnecté sans page de connexion : Outlook renvoie alors vers sa page de présentation, sur le site de Microsoft. */
export const looksLikeLanding = (url) => /^https?:\/\/(www\.)?(microsoft\.com|outlook\.com)\//i.test(String(url));
/** Adresse du bouton « Se connecter » de cette page. */
const SIGN_IN_URL = 'https://outlook.live.com/owa/?nlp=1';
const SIGNED_OUT = 'Vous n’êtes plus connecté à Outlook : reconnectez-vous (page Messagerie), la lecture reprendra à la recherche suivante.';
const signedOut = () => Object.assign(new WebSessionError(SIGNED_OUT), { signedOut: true });
const isSignedOut = (url) => looksLikeLogin(url) || looksLikeLanding(url);

export const looksLikeLogin = (url) => /(login\.live\.com|login\.microsoftonline\.com|login\.microsoft\.com|account\.live\.com|\/login|signin|oauth2\/authorize)/i.test(String(url));

// ── navigateur ─────────────────────────────────────────────────────────────────────────────────────────────────
/** Ouvre le navigateur (Chrome ou Edge déjà installés) avec le profil conservé. `playwright` est injectable pour les tests. */
export async function launchWeb(config, { headless, playwright } = {}) {
  const pw = playwright ?? (await import('playwright-core'));
  const dir = browserProfileDir(webProfileDir(config)); // verrou périmé retiré
  const wanted = config.mail.webChannel ? [config.mail.webChannel] : ['chrome', 'msedge'];
  const opts = { headless: headless ?? config.mail.webHeadless, viewport: { width: 1280, height: 900 } };
  const attempts = config.mail.webExecutable ? [{ executablePath: config.mail.webExecutable }] : wanted.map((channel) => ({ channel }));
  const { context, errors } = await launchProfile(pw.chromium, dir, opts, attempts);
  if (context) return context;
  throw new WebSessionError(friendlyBrowserError(errors, { product: 'Outlook Web' }));
}

const ROW_SEL = '[role="option"][data-convid], div[data-convid]';
/** Repli si Outlook change ses repères : les lignes d'une liste de messages, reconnues par leur rôle d'accessibilité. */
const ROW_FALLBACK = '[role="listbox"][aria-label*="essage" i] [role="option"], [data-app-section="MessageList"] [role="option"], #MailList [role="option"]';
const EMPTY_INBOX = /(tout est à jour|vous avez tout lu|rien à afficher|dossier est vide|boîte de réception est vide|all done for the day|nothing in (?:focused|other|inbox)|folder is empty|inbox is empty)/i;
/** Sélecteur retenu pour la page ouverte (principal ou repli). */
const chosen = new WeakMap();
const rowSel = (page) => chosen.get(page) ?? ROW_SEL;

/**
 * Outlook Web redirige souvent la page pendant le chargement (connexion, jetons) : une lecture faite à ce moment échoue avec
 * « Execution context was destroyed, most likely because of a navigation ». Ce n'est pas une panne : on attend la fin de la
 * navigation puis on réessaie (quelques fois), sans masquer les autres erreurs.
 */
export const NAVIGATION_ERROR = /Execution context was destroyed|most likely because of a navigation|frame was detached|Cannot find context with specified id/i;
export async function retryNav(page, fn, { tries = 5 } = {}) {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (e) {
      if (!NAVIGATION_ERROR.test(String(e?.message)) || i >= tries - 1) throw e;
      await page.waitForLoadState?.('domcontentloaded', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout?.(300);
    }
  }
}

/** Repères de la page, sans aucun contenu d'e-mail : joints à l'erreur pour savoir quoi corriger. */
async function landmarks(page) {
  try {
    const f = await page.evaluate(() => { const q = (s) => document.querySelectorAll(s).length; return { path: location.host + location.pathname, lists: q('[role="listbox"]'), options: q('[role="option"]'), rows: q('[data-convid]'), dialogs: q('[role="dialog"]') }; });
    return ` Repères : ${f.path}, listes ${f.lists}, lignes ${f.options}, messages ${f.rows}, fenêtres ${f.dialogs}.`;
  } catch {
    return '';
  }
}

/** Ouvre la boîte de réception. @returns {Promise<boolean>} faux si elle est vide */
export async function openInbox(page, config, { timeout = 60000, fallbackAfter = 8000 } = {}) {
  await page.goto(config.mail.webUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
  chosen.set(page, ROW_SEL);
  const started = Date.now();
  const deadline = started + timeout;
  let reloaded = false;
  while (Date.now() < deadline) {
    if (isSignedOut(page.url())) throw signedOut();
    if (await retryNav(page, () => page.$(ROW_SEL))) return true;
    if (Date.now() - started > fallbackAfter) {
      if (await retryNav(page, () => page.$(ROW_FALLBACK))) { chosen.set(page, ROW_FALLBACK); return true; }
      const text = await retryNav(page, () => page.evaluate(() => (document.querySelector('[role="main"]') ?? document.body)?.innerText ?? ''));
      if (EMPTY_INBOX.test(text)) return false;
    }
    // page figée en chargement (spinner sans fin) : un seul rechargement à mi-délai, plutôt qu'un échec
    if (!reloaded && Date.now() > deadline - timeout / 2) {
      reloaded = true;
      await page.reload?.({ waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    }
    await page.waitForTimeout(400);
  }
  if (isSignedOut(page.url())) throw signedOut();
  throw new WebSessionError(`La liste des messages ne s’est pas affichée dans Outlook.${await landmarks(page)}`);
}

// ── analyse (fonctions pures, testées) ──────────────────────────────────────────────────────────────────────────
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** Date affichée dans Outlook (« 08/10/2026 10:32 », « 2026-10-08T10:32 »…) → ISO. dmy par défaut (interface française). */
export function parseWebDate(text, { order = 'dmy', now = new Date() } = {}) {
  const s = String(text ?? '');
  let m = s.match(/(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
  if (m) return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])).toISOString();
  m = s.match(/(\d{1,2})\/(\d{1,2})\/(\d{4})[^\d]{1,6}(\d{1,2})[:h](\d{2})(?:\s*(AM|PM))?/i);
  if (m) {
    const [a, b] = order === 'mdy' ? [+m[2], +m[1]] : [+m[1], +m[2]];
    let h = +m[4];
    if (/pm/i.test(m[6] ?? '') && h < 12) h += 12;
    if (/am/i.test(m[6] ?? '') && h === 12) h = 0;
    return new Date(Date.UTC(+m[3], b - 1, a, h, +m[5])).toISOString();
  }
  m = s.match(/^\s*(\d{1,2})[:h](\d{2})\s*$/); // « 10:32 » : aujourd'hui
  if (m) return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), +m[1], +m[2])).toISOString();
  return null;
}

export function senderOf(candidates = []) {
  for (const c of candidates) {
    const m = String(c ?? '').match(EMAIL_RE);
    if (m) {
      const name = String(c).replace(m[0], '').replace(/[<>()"';:,]+/g, ' ').replace(/\s+/g, ' ').trim();
      return { address: m[0].toLowerCase(), name: name && name.length < 80 ? name : null };
    }
  }
  return { address: null, name: null };
}

/** Texte d'une ligne de la liste → { sender, subject, preview, when }. Heuristique : expéditeur, objet, aperçu, date. */
export function parseRowText(text) {
  const lines = String(text ?? '').split(/\n+/).map((l) => l.trim()).filter(Boolean);
  const isWhen = (l) => /^(\d{1,2}[:h]\d{2}|\d{1,2}\/\d{1,2}(\/\d{2,4})?|(lun|mar|mer|jeu|ven|sam|dim|mon|tue|wed|thu|fri|sat|sun)\.?)/i.test(l) && l.length < 24;
  const when = lines.find(isWhen) ?? null;
  const rest = lines.filter((l) => l !== when);
  return { sender: rest[0] ?? null, subject: rest[1] ?? null, preview: rest.slice(2).join(' ') || null, when };
}

export function toGraphMessage({ convid, subject, senderName, address, receivedAt, html, text, preview }) {
  const id = `web:${convid ?? 'x'}:${crypto.createHash('sha1').update(`${subject}|${receivedAt}|${address}`).digest('hex').slice(0, 12)}`;
  return {
    id,
    internetMessageId: null,
    subject: subject ?? '',
    from: { emailAddress: { address: address ?? '', name: senderName ?? '' } },
    receivedDateTime: receivedAt,
    bodyPreview: (preview ?? text ?? '').slice(0, 255),
    body: { contentType: 'html', content: html ?? `<p>${text ?? ''}</p>` },
  };
}

// ── lecture ──────────────────────────────────────────────────────────────────────────────────────────────────────
/** Lit l'e-mail actuellement affiché dans le volet de lecture (exécuté dans la page). */
function readPaneInPage() {
  const body = document.querySelector('#ReadingPaneContainerId [role="document"], [data-app-section="ConversationContainer"] [role="document"], #UniqueMessageBody, [role="document"][aria-label]') || document.querySelector('[role="document"]');
  if (!body) return null;
  const root = body.closest('#ReadingPaneContainerId, [data-app-section="ConversationContainer"], [role="main"]') || document.body;
  const before = [];
  for (const el of root.querySelectorAll('*')) {
    if (body.contains(el) || el.contains(body)) continue;
    if (!(body.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_PRECEDING)) continue;
    for (const v of [el.getAttribute('title'), el.getAttribute('aria-label'), el.getAttribute('href') && el.getAttribute('href').replace(/^mailto:/, ''), el.children.length === 0 ? el.textContent : null]) if (v) before.push(String(v).trim());
  }
  const heading = root.querySelector('[role="heading"]');
  return { html: body.innerHTML, text: body.innerText, header: before.slice(0, 80), subject: heading ? heading.innerText : null };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Lit les `max` derniers messages de la boîte de réception. Ne fait que NAVIGUER et CLIQUER sur des lignes de la liste.
 * @returns {object[]} messages au format Graph
 */
/**
 * Outlook ne charge que les lignes visibles : on fait défiler la liste jusqu'à `max` messages ou jusqu'à la fin de la boîte.
 * Renvoie les lignes (dans l'ordre de la liste, du plus récent au plus ancien).
 */
async function loadRows(page, { max }) {
  let count = -1;
  let stalled = 0;
  for (;;) {
    const rows = await retryNav(page, () => page.$$eval(rowSel(page), (els) => els.map((e, i) => ({ i, convid: e.getAttribute('data-convid'), label: e.getAttribute('aria-label') || '', text: e.innerText || '' }))));
    if (rows.length >= max || stalled >= 3) return rows.slice(0, max);
    stalled = rows.length === count ? stalled + 1 : 0;
    count = rows.length;
    await retryNav(page, () => page.evaluate((sel) => {
      const all = document.querySelectorAll(sel);
      const last = all[all.length - 1];
      if (!last) return;
      last.scrollIntoView({ block: 'end' });
      let box = last.parentElement;
      while (box && box.scrollHeight <= box.clientHeight) box = box.parentElement;
      if (box) box.scrollTop = box.scrollHeight;
    }, rowSel(page)));
    await page.waitForTimeout?.(900);
  }
}

/**
 * Lit les messages de la fenêtre de lecture (réglage « fenêtre de lecture des e-mails », 30 jours par défaut) : la liste est
 * défilée, et la lecture s'arrête dès qu'un message est plus ancien que la fenêtre.
 */
export async function scanInbox(page, config, { max = config.mail.webMax, delayMs = 700, now = new Date() } = {}) {
  if (!(await openInbox(page, config))) return [];
  const since = new Date(now.getTime() - lookbackDays(config.dataDir) * 86_400_000);
  const rows = await loadRows(page, { max });
  const out = [];
  for (const r of rows.slice(0, max)) {
    if (isSignedOut(page.url())) throw signedOut();
    const list = parseRowText(r.text || r.label);
    const listWhen = parseWebDate(list.when, { order: config.mail.webDateOrder, now });
    if (listWhen && new Date(listWhen) < since) break; // plus ancien que la fenêtre : inutile de lire la suite
    let pane = null;
    try {
      const prev = await retryNav(page, () => page.evaluate(() => (document.querySelector('[role="document"]')?.innerText ?? '').slice(0, 200)));
      await page.locator(rowSel(page)).nth(r.i).click({ timeout: 5000 });
      for (let k = 0; k < 12; k++) {
        await page.waitForTimeout(250);
        pane = await retryNav(page, () => page.evaluate(readPaneInPage));
        if (pane && pane.text.slice(0, 200) !== prev) break;
      }
    } catch {
      pane = null;
    }
    const header = pane?.header ?? [];
    const { address, name } = senderOf(header);
    const when = header.map((h) => parseWebDate(h, { order: config.mail.webDateOrder, now })).find(Boolean) ?? parseWebDate(list.when, { order: config.mail.webDateOrder, now }) ?? now.toISOString();
    out.push(toGraphMessage({ convid: r.convid, subject: pane?.subject || list.subject, senderName: name || list.sender, address, receivedAt: when, html: pane?.html, text: pane?.text, preview: list.preview }));
    await sleep(delayMs);
  }
  return out;
}

/** Test : la session est-elle valide, combien de messages visibles ? (aucune lecture de contenu) */
export async function checkWebSession(config, { playwright, headless } = {}) {
  const ctx = await launchWeb(config, { headless, playwright });
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await openInbox(page, config);
    const n = (await retryNav(page, () => page.$$(rowSel(page)))).length;
    writeMarker(config);
    return { connected: true, visible: n };
  } finally {
    await ctx.close();
  }
}

/** Connexion : une fenêtre s'ouvre, VOUS vous connectez ; on attend que la boîte s'affiche (10 min max). */
export async function connectWebSession(config, { playwright, onStatus = () => {}, timeoutMs = 10 * 60 * 1000, headless = false } = {}) {
  // fenêtre VISIBLE par défaut : c'est vous qui vous connectez
  const ctx = await launchWeb(config, { headless, playwright });
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(config.mail.webUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    onStatus('Connectez-vous dans la fenêtre qui vient de s’ouvrir (mot de passe et vérification éventuelle). Elle se fermera toute seule.');
    const deadline = Date.now() + timeoutMs;
    let sent = false;
    while (Date.now() < deadline) {
      // page de présentation de Microsoft : on ouvre directement la connexion, une seule fois
      if (!sent && looksLikeLanding(page.url())) { sent = true; await page.goto(SIGN_IN_URL, { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {}); }
      if (!isSignedOut(page.url()) && (await retryNav(page, () => page.$(`${ROW_SEL}, ${ROW_FALLBACK}`)))) {
        writeMarker(config);
        return { connected: true };
      }
      await sleep(1000);
    }
    throw new WebSessionError('Délai dépassé (10 min) : la connexion n’a pas été terminée.');
  } finally {
    await ctx.close().catch(() => {});
  }
}

/** Structure de la page (sans aucun contenu d'e-mail) pour corriger les sélecteurs si Outlook change. */
export async function diagnoseWeb(config, { playwright, headless } = {}) {
  const ctx = await launchWeb(config, { headless, playwright });
  try {
    const page = ctx.pages()[0] ?? (await ctx.newPage());
    await page.goto(config.mail.webUrl, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(6000);
    const report = await page.evaluate(() => {
      const attrs = (el) => el.getAttributeNames().map((a) => (/^(aria-label|title|href|data-convid|alt)$/.test(a) ? `${a}=<${(el.getAttribute(a) || '').length} car.>` : a));
      const describe = (el) => ({ tag: el.tagName.toLowerCase(), id: el.id || null, role: el.getAttribute('role'), attrs: attrs(el), children: el.children.length, textLength: (el.innerText || '').length });
      const q = (s) => [...document.querySelectorAll(s)];
      return {
        url: location.origin + location.pathname,
        title: document.title.length + ' car.',
        rows: q('[role="option"][data-convid], div[data-convid]').slice(0, 3).map(describe),
        rowCount: q('[role="option"][data-convid], div[data-convid]').length,
        listboxes: q('[role="listbox"]').slice(0, 3).map(describe),
        documents: q('[role="document"]').slice(0, 3).map(describe),
        headings: q('[role="heading"]').slice(0, 3).map(describe),
        panes: q('#ReadingPaneContainerId, [data-app-section="ConversationContainer"]').map(describe),
      };
    });
    report.loginPage = isSignedOut(page.url());
    return report;
  } finally {
    await ctx.close();
  }
}

// ── lecteur compatible Graph ────────────────────────────────────────────────────────────────────────────────────
/**
 * Fait semblant d'être `mailer.graph` pour les requêtes GET de la boîte de réception. Un seul passage du navigateur par exécution
 * (résultat gardé 10 min) : les lectures rapprochées se partagent le même résultat.
 */
export function createWebReader(config, { playwright, now = () => new Date(), cacheMs = 10 * 60 * 1000, delayMs } = {}) {
  let cache = null;
  async function load() {
    if (cache && now().getTime() - cache.at < cacheMs) return cache.messages;
    const ctx = await launchWeb(config, { playwright });
    try {
      const page = ctx.pages()[0] ?? (await ctx.newPage());
      const messages = await scanInbox(page, config, { now: now(), delayMs });
      cache = { at: now().getTime(), messages };
      return messages;
    } finally {
      await ctx.close();
    }
  }
  return {
    kind: 'browser',
    async get(url) {
      if (!/\/me\/mailFolders\/inbox\/messages/.test(url)) throw new Error(`Requête non prise en charge par la lecture Outlook Web : ${url.split('?')[0]}`);
      const since = decodeURIComponent(url).match(/receivedDateTime ge ([0-9T:.\-Z]+)/)?.[1];
      const top = Number(url.match(/\$top=(\d+)/)?.[1] ?? 50);
      const all = await load();
      const value = all.filter((m) => !since || m.receivedDateTime >= since).slice(0, top);
      return { value };
    },
  };
}
