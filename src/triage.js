import { nb } from './util/accord.js';
import { dismiss } from './applications.js';
import { robotsAllows, USER_AGENT } from './sources/careersite.js';
import { maxAgeHoursOf } from './search-config.js';
import { publicFetch, limitedText } from './util/safe-fetch.js';

/**
 * TRI DES OFFRES « À EXAMINER / PRÉPARER » — sans IA, en local.
 *   1. délai : une offre plus ancienne que « Âge maximal des offres » (réglages de recherche) est masquée, pas supprimée ;
 *   2. vérification en ligne (sur demande, quelques offres à la fois) : l'annonce existe-t-elle encore, et ne se présente-t-elle
 *      pas comme fermée / pourvue ? robots.txt respecté, 1 requête par seconde, aucun contournement (403, 429, CAPTCHA → « non vérifiable ») ;
 *   3. priorité : la correspondance locale (score), du plus fort au plus faible.
 * Rien n'est envoyé ni supprimé : les offres expirées ou fermées sont seulement masquées de cette liste.
 */

// Indice de fermeture, n'importe où dans la page : ne suffit JAMAIS à écarter une offre (il peut concerner une autre annonce).
const HINT = /(offre|annonce|poste|candidature)s?\s+(est\s+)?(expir[ée]e?|pourvue?|cl[ôo]tur[ée]e?s?|ferm[ée]e?s?|archiv[ée]e?|termin[ée]e?)|n['’]est plus (disponible|en ligne|d['’]actualit[ée])|plus de candidatures|candidatures? (sont |est )?(closes?|ferm[ée]e?s?|termin[ée]e?s?)|poste (a été |est )?pourvu|this job (is )?no longer|no longer accepting|position (has been )?filled/i;
// Formulations qui parlent clairement de L'ANNONCE CONSULTÉE.
const END = "(expir[ée]e?|pourvue?|cl[ôo]tur[ée]e?|ferm[ée]e?|archiv[ée]e?|termin[ée]e?|plus (disponible|en ligne|d['’]actualit[ée]))";
const EXPLICIT = new RegExp([
  `(cette offre|cette annonce|ce poste|l['’](offre|annonce)( que vous (recherchez|consultez))?|le poste)( d['’]emploi)? (est |a été |n['’]est )${END}`,
  'nous ne (prenons|recevons|acceptons) plus de candidatures',
  '(les )?candidatures (sont )?(closes|clôturées|fermées)',
  'no longer accepting applications',
  '(this )?(job|position) (is no longer (available|open)|has been filled)',
].join('|'), 'i');
const HEADLINE = /<h[1-3]\b[^>]*>\s*(?:<[^>]+>\s*)*((offre|annonce|poste)\s+(est\s+)?(expir[ée]e|pourvue?|cl[ôo]tur[ée]e|ferm[ée]e))\s*[.!]?\s*(?:<[^>]+>\s*)*<\/h[1-3]>/i;
const CONDITIONAL = /\b(si|dès que|lorsque|quand|tant que|jusqu['’]à ce que|une fois que|avant que)\b[^.!?]{0,60}$/i;
const BLOCKED = /captcha|cf-challenge|are you a robot|access denied|vérification de sécurité|verify you are human/i;

const OTHER_ZONE = /similar|similaire|related|recommend|suggest|autres?[-_ ]?(offres|annonces|jobs)|more[-_]?jobs|other[-_]?jobs/i;
const OTHER_HEADING = /<h[1-6]\b[^>]*>(?:(?!<\/h[1-6]>)[\s\S])*?(offres similaires|annonces similaires|autres offres|autres annonces|offres qui pourraient|vous aimerez|ces offres|similar jobs|related jobs|recommended jobs)/i;
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const ENTITIES = { '&nbsp;': ' ', '&rsquo;': '’', '&apos;': "'", '&#39;': "'", '&#x27;': "'", '&eacute;': 'é', '&egrave;': 'è', '&ocirc;': 'ô', '&agrave;': 'à' };

const textOf = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&#?\w+;/g, (e) => ENTITIES[e.toLowerCase()] ?? ' ').replace(/\s+/g, ' ');

/** Corps de l'annonce seule : sans menus, encarts latéraux, pied de page ni blocs « offres similaires ». */
function ownZone(html) {
  let out = '';
  let skip = null;
  for (const [tok, name] of html.matchAll(/<\/?([a-zA-Z][\w-]*)\b[^>]*>|[^<]+|</g)) {
    const tag = name?.toLowerCase();
    if (skip) {
      if (tag === skip.tag) skip.depth += tok.startsWith('</') ? -1 : 1;
      if (!skip.depth) skip = null;
      continue;
    }
    if (tag && !tok.startsWith('</') && !tok.endsWith('/>') && !VOID.has(tag) && !['html', 'body', 'main'].includes(tag)) {
      const marks = (tok.match(/\b(class|id|aria-label|data-testid)\s*=\s*("[^"]*"|'[^']*')/gi) ?? []).join(' ');
      if (['aside', 'nav', 'footer'].includes(tag) || OTHER_ZONE.test(marks)) {
        skip = { tag, depth: 1 };
        continue;
      }
    }
    out += tok;
  }
  const cut = out.search(OTHER_HEADING);
  return cut < 0 ? out : out.slice(0, cut);
}

/**
 * Ce que dit la page de SA propre fermeture. « fermee » seulement sur une formulation explicite dans le corps de l'annonce ;
 * un indice ailleurs ou ambigu donne « incertaine » : l'offre est conservée et signalée.
 */
export function closureOf(html) {
  const clean = String(html).replace(/<!--[\s\S]*?-->/g, ' ').replace(/<(script|style|template|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ');
  const zone = ownZone(clean);
  const headline = zone.match(HEADLINE);
  if (headline) return { status: 'fermee', phrase: headline[1] };
  const text = textOf(zone);
  for (const m of text.matchAll(new RegExp(EXPLICIT, 'gi'))) {
    if (!CONDITIONAL.test(text.slice(Math.max(0, m.index - 80), m.index))) return { status: 'fermee', phrase: m[0] };
  }
  const hint = textOf(clean).match(HINT);
  return hint ? { status: 'incertaine', phrase: hint[0] } : { status: 'en_ligne', phrase: null };
}

export const CHECK_LABEL = {
  en_ligne: '✓ en ligne',
  expiree: '✗ expirée (lien mort)',
  fermee: '✗ candidatures fermées',
  non_verifiable: '? non vérifiable (site protégé ou injoignable)',
  incertaine: '? fermeture incertaine (à vérifier)',
};

const dateOf = (o) => o.publishedAt ?? o.published_at ?? o.discovered_at ?? null;

/** Dans le délai configuré ? (sans date : on garde, la date est inconnue) */
export function withinWindow(offer, search, now = new Date()) {
  const d = dateOf(offer);
  if (!d) return true;
  const t = new Date(d).getTime();
  if (Number.isNaN(t)) return true;
  return now.getTime() - t <= maxAgeHoursOf(search) * 3600_000;
}

/** Résultat de vérification stocké pour une offre (ou null). */
export function checkOf(db, jobId) {
  return db.prepare('SELECT status, checked_at, detail FROM offer_checks WHERE job_id = ?').get(jobId) ?? null;
}

const EXPLICIT_DETAIL = 'fermeture annoncée :';

/**
 * Lit une annonce et dit ce qu'elle indique. Ne contourne jamais une protection.
 * @returns {Promise<{status: string, detail: string}>}
 */
export async function checkOfferOnline(url, { fetchImpl = fetch, robotsCache = new Map() } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return { status: 'non_verifiable', detail: 'adresse de l’annonce invalide' };
  }
  const web = publicFetch(fetchImpl, { timeoutMs: 20_000 });
  // robots.txt toujours respecté (aucun réglage pour l'ignorer)
  if (!robotsCache.has(u.origin)) {
    let txt = '';
    try {
      const r = await web(`${u.origin}/robots.txt`, { headers: { 'User-Agent': USER_AGENT } });
      if (r.ok) txt = await limitedText(r, 500_000);
    } catch {
      /* pas de robots.txt joignable : on ne lit que la page demandée */
    }
    robotsCache.set(u.origin, txt);
  }
  if (!robotsAllows(robotsCache.get(u.origin), u.pathname)) return { status: 'non_verifiable', detail: 'interdit par robots.txt du site' };
  let res;
  try {
    res = await web(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html,application/xhtml+xml' } });
  } catch (e) {
    return { status: 'non_verifiable', detail: `injoignable (${e.cause?.code ?? e.message})` };
  }
  if (res.status === 404 || res.status === 410) return { status: 'expiree', detail: `HTTP ${res.status}` };
  if (!res.ok) return { status: 'non_verifiable', detail: `HTTP ${res.status} : accès refusé ou indisponible (aucun contournement)` };
  const body = await limitedText(res, 600_000);
  if (BLOCKED.test(body.slice(0, 60000))) return { status: 'non_verifiable', detail: 'protection anti-robots détectée (aucun contournement)' };
  const c = closureOf(body);
  if (c.status === 'fermee') return { status: 'fermee', detail: `${EXPLICIT_DETAIL} « ${c.phrase} »` };
  if (c.status === 'incertaine') return { status: 'incertaine', detail: `mention « ${c.phrase} » trouvée, sans certitude qu’elle concerne cette annonce : offre conservée` };
  return { status: 'en_ligne', detail: 'annonce accessible, sans mention de fermeture' };
}

/**
 * Vérifie un lot d'offres (1 requête par seconde) et enregistre le résultat. Une offre vérifiée depuis moins de 24 h n'est pas revérifiée.
 * @returns {Promise<{checked: number, counts: Record<string, number>}>}
 */
export async function verifyOffers(ctx, offers, { fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), max = 15, now = new Date() } = {}) {
  const robotsCache = new Map();
  const counts = {};
  let checked = 0;
  const fresh = (id) => {
    const c = checkOf(ctx.db, id);
    return c && now.getTime() - new Date(c.checked_at).getTime() < 24 * 3600_000;
  };
  for (const o of offers) {
    if (checked >= max) break;
    if (!o.url || fresh(o.id)) continue;
    if (checked > 0) await sleep(1000);
    const r = await checkOfferOnline(o.url, { fetchImpl, robotsCache });
    ctx.db.prepare('INSERT INTO offer_checks (job_id, status, checked_at, detail) VALUES (?,?,?,?) ON CONFLICT(job_id) DO UPDATE SET status = excluded.status, checked_at = excluded.checked_at, detail = excluded.detail')
      .run(o.id, r.status, now.toISOString(), r.detail);
    ctx.db.prepare("UPDATE job_offers SET raw = json_set(COALESCE(raw, '{}'), '$.linkCheck', json(?)) WHERE id = ?").run(JSON.stringify({ status: r.status, at: now.toISOString() }), o.id);
    counts[r.status] = (counts[r.status] ?? 0) + 1;
    checked++;
  }
  ctx.logger?.log({ source: 'triage', action: 'offers.verify', result: nb`${checked} annonce(s) vérifiée(s) : ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(', ') || 'aucune'}` });
  return { checked, counts };
}

/** Vérification des liens des offres « à traiter » les mieux classées, en arrière-plan après une recherche (15 au plus, 1 par seconde). */
export function verifyActiveLinks(ctx, opts = {}) {
  const rows = ctx.db.prepare(`SELECT j.id, j.url FROM job_offers j JOIN applications a ON a.job_id = j.id
    WHERE a.status IN ('DISCOVERED','REVIEW') AND j.url IS NOT NULL ORDER BY a.match_score DESC LIMIT 15`).all();
  return verifyOffers(ctx, rows, opts);
}

/**
 * Nettoyage : vérifie les offres encore « à traiter » (jamais celles déjà préparées, validées ou envoyées) et écarte celles dont
 * l'annonce n'est plus en ligne (expirée, fermée, lien mort). C'est réversible : une offre écartée se rouvre depuis sa fiche.
 * Lecture polie : 1 requête par seconde, robots.txt respecté, aucun contournement ; les sites injoignables sont laissés tels quels.
 */
export async function cleanClosedOffers(ctx, { max = 60, fetchImpl = fetch, sleep, now = new Date() } = {}) {
  const rows = ctx.db.prepare(`SELECT j.id, j.url, j.title FROM job_offers j JOIN applications a ON a.job_id = j.id
    WHERE a.status IN ('DISCOVERED','REVIEW') AND j.url IS NOT NULL ORDER BY COALESCE(j.match_score, 0) DESC`).all();
  const r = await verifyOffers(ctx, rows, { fetchImpl, max, now, ...(sleep ? { sleep } : {}) });
  let closed = 0;
  for (const o of rows) {
    const c = checkOf(ctx.db, o.id);
    // un ancien verdict « fermée » (détection trop large) n'écarte plus rien : il faut une nouvelle vérification
    if (c && (c.status === 'expiree' || (c.status === 'fermee' && c.detail?.startsWith(EXPLICIT_DETAIL)))) {
      // une offre que vous avez rouverte n'est plus jamais écartée automatiquement
      if (ctx.db.prepare("SELECT 1 FROM app_events e JOIN applications a ON a.id = e.application_id WHERE a.job_id = ? AND e.kind = 'status' AND e.from_status = 'CLOSED' AND e.to_status = 'REVIEW'").get(o.id)) continue;
      const st = ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(o.id)?.status;
      if (['DISCOVERED', 'REVIEW'].includes(st)) { dismiss(ctx, o.id, `annonce plus en ligne (${c.detail}) : écartée automatiquement, réouvrable`); closed++; }
    }
  }
  ctx.logger?.log({ source: 'triage', action: 'offers.clean', result: nb`${r.checked} annonce(s) vérifiée(s), ${closed} écartée(s) car plus en ligne (réouvrables)` });
  return { checked: r.checked, closed, remaining: Math.max(0, rows.length - r.checked) };
}
