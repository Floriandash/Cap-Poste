import { dropHiddenOrders } from '../intake/posting-guard.js';
import { robotsAllows, USER_AGENT } from './careersite.js';
import { publicFetch, limitedText } from '../util/safe-fetch.js';

/**
 * Lecture POLIE de pages web publiques (sites d'emploi public) : robots.txt respecté, une requête par seconde (configurable),
 * arrêt immédiat sur 403 / 429 / page anti-robots. Aucun contournement : un blocage est signalé tel quel, jamais forcé.
 * Pas de navigateur piloté : ces sites répondent en HTML serveur.
 */

export class ScrapeBlockedError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ScrapeBlockedError';
  }
}

const BLOCKED = /captcha|cf-challenge|are you a robot|vérification de sécurité|verify you are human|access denied/i;
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

/** Décode les entités HTML courantes (&#039; &amp; &nbsp; …) et normalise les espaces. */
export function decodeEntities(s) {
  return String(s ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&rsquo;|&lsquo;/g, "'")
    .replace(/&eacute;/g, 'é')
    .replace(/&egrave;/g, 'è')
    .replace(/&agrave;/g, 'à')
    .replace(/&ccedil;/g, 'ç')
    .replace(/&ocirc;/g, 'ô')
    .replace(/&ecirc;/g, 'ê')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&') // en dernier : « &amp;lt; » reste « &lt; »
    .replace(/\s+/g, ' ')
    .trim();
}
export const stripTags = (s) => decodeEntities(String(s ?? '').replace(/<[^>]+>/g, ' '));

/**
 * Crée un lecteur : `get(url)` renvoie le HTML (texte) ou lève ScrapeBlockedError / Error.
 * Politesse : au plus `concurrency` requêtes EN COURS (2 par défaut, 1 au minimum) et une NOUVELLE requête au plus toutes
 * les `delayMs` (0 par défaut : aucun temps d'attente imposé) ; robots.txt et les arrêts sur 403 / 429 / protection restent appliqués.
 * robots.txt est lu une fois par hôte. `respectRobots: false` (choix explicite, par source) ne lève que cette règle : un refus arrête toujours la lecture.
 */
export function createPoliteReader({ fetchImpl = fetch, sleep = sleepDefault, delayMs = 0, concurrency = 2, now = () => Date.now(), log, respectRobots = true } = {}) {
  const web = publicFetch(fetchImpl);
  const robots = new Map();
  const limit = Math.max(1, Math.min(2, Number(concurrency) || 2));
  let nextSlot = 0;
  let inflight = 0;
  const queue = [];
  /** Réserve une place (au plus `limit` en cours) et un créneau de départ (espacé de `delayMs`). */
  const acquire = async () => {
    while (inflight >= limit) await new Promise((r) => queue.push(r));
    inflight++;
    const at = Math.max(now(), nextSlot);
    nextSlot = at + delayMs;
    const gap = at - now();
    if (gap > 0) await sleep(gap);
  };
  const release = () => {
    inflight--;
    queue.shift()?.();
  };
  const slot = async (fn) => {
    await acquire();
    try {
      return await fn();
    } finally {
      release();
    }
  };
  const allowed = async (u) => {
    if (!robots.has(u.origin)) {
      let txt = '';
      await slot(async () => {
        try {
          const r = await web(`${u.origin}/robots.txt`, { headers: { 'User-Agent': USER_AGENT } });
          if (r.ok) txt = await limitedText(r, 500_000);
        } catch {
          /* robots.txt injoignable : on ne lit que les pages demandées, au rythme poli */
        }
      });
      robots.set(u.origin, txt);
    }
    return robotsAllows(robots.get(u.origin), u.pathname + u.search);
  };
  const request = async (url, { accept = 'text/html,application/xhtml+xml' } = {}) => {
    const u = new URL(url);
    if (respectRobots && !(await allowed(u))) throw new ScrapeBlockedError(`interdit par robots.txt (${u.pathname})`);
    return slot(async () => {
      let res;
      try {
        res = await web(url, { headers: { 'User-Agent': USER_AGENT, Accept: accept, 'Accept-Encoding': 'gzip, deflate, br' } });
      } catch (e) {
        throw new Error(`réseau injoignable (${e.cause?.code ?? e.message})`);
      }
      if (res.status === 403 || res.status === 429) throw new ScrapeBlockedError(`HTTP ${res.status} : accès refusé par le site (aucun contournement)`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await limitedText(res);
      if (BLOCKED.test(text.slice(0, 4000)) && text.length < 20000) throw new ScrapeBlockedError('protection anti-robots détectée (aucun contournement)');
      log?.({ action: 'scrape.page', result: `${u.hostname}${u.pathname}${u.search} (${Math.round(text.length / 1024)} Ko)` });
      return text;
    });
  };
  const json = (text) => {
    try {
      return JSON.parse(text);
    } catch {
      throw new Error('réponse illisible : le site a peut-être changé');
    }
  };
  return {
    get: (url) => request(url),
    getJson: async (url) => json(await request(url, { accept: 'application/json' })),
  };
}

const MONTHS = { janvier: 1, fevrier: 2, février: 2, mars: 3, avril: 4, mai: 5, juin: 6, juillet: 7, aout: 8, août: 8, septembre: 9, octobre: 10, novembre: 11, decembre: 12, décembre: 12 };

/** « 09 octobre 2026 » → « 2026-10-09 » (date sans heure : acceptOffer laisse un jour de marge). */
export function frenchDateToIso(text) {
  const m = String(text ?? '').match(/(\d{1,2})\s+([A-Za-zéûÉ]+)\s+(\d{4})/);
  const mo = m && MONTHS[m[2].toLowerCase()];
  return m && mo ? `${m[3]}-${String(mo).padStart(2, '0')}-${String(m[1]).padStart(2, '0')}` : null;
}

/** « 10/10/2026 » → « 2026-10-10 ». */
export function slashDateToIso(text) {
  const m = String(text ?? '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

/** Texte d'une fiche HTML : balises retirées, sauts de ligne conservés entre blocs. */
export function htmlToText(html) {
  // les sauts de ligne sont posés avant le décodage (qui réduit tous les blancs) : un paragraphe reste un paragraphe
  return dropHiddenOrders(html).replace(/\s+/g, ' ').replace(/<br\s*\/?>|<\/(p|li|div|h[1-6]|tr)>/gi, '\n').replace(/<[^>]+>/g, ' ')
    .split('\n').map((l) => decodeEntities(l).replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

/** Bloc JSON-LD « JobPosting » (schema.org) de la fiche, s'il existe. */
export function jobPostingOf(html) {
  const at = String(html ?? '').indexOf('"@type":"JobPosting"');
  if (at < 0) return null;
  const start = String(html).lastIndexOf('{', at);
  let depth = 0;
  let inStr = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inStr) {
      if (c === '\\') i++;
      else if (c === '"') inStr = false;
    } else if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) {
      try {
        return JSON.parse(html.slice(start, i + 1).replace(/\\\//g, '/'));
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Date limite « 08/11/2026 » dans un texte → « 2026-11-08 ». */
export const deadlineOf = (text) => slashDateToIso(String(text ?? '').match(/date limite[^0-9]{0,40}(\d{2}\/\d{2}\/\d{4})/i)?.[1]);

/** Section d'une fiche : texte entre un intitulé et le prochain intitulé connu (ordre du site). */
export function sectionText(text, heading, stops) {
  const i = text.search(new RegExp(heading, 'i'));
  if (i < 0) return '';
  const rest = text.slice(i + text.match(new RegExp(heading, 'i'))[0].length);
  const j = stops.map((s) => rest.search(new RegExp(s, 'i'))).filter((x) => x > 0).sort((a, b) => a - b)[0];
  return (j === undefined ? rest : rest.slice(0, j)).trim();
}
