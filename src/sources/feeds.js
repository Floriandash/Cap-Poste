import { htmlToText } from '../util/text.js';
import { normalizeContract, detectRemote, EMAIL_RE } from './offer.js';
import { USER_AGENT } from './careersite.js';
import { cleanTitle } from '../matching/relevance.js';

const tag = (xml, name) => {
  const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`, 'i'));
  return m ? m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '').trim() : null;
};
const atomLink = (xml) => (xml.match(/<link[^>]*href=["']([^"']+)["']/i) || [])[1] ?? null;

/** Analyse minimale de flux RSS 2.0 / Atom → éléments { title, link, description, date, id }. */
export function parseFeed(xml) {
  const items = [...String(xml).matchAll(/<(item|entry)\b[\s\S]*?<\/\1>/gi)].map((m) => m[0]);
  return items.map((it) => ({
    title: htmlToText(tag(it, 'title') ?? ''),
    link: (tag(it, 'link') && !/^</.test(tag(it, 'link')) ? tag(it, 'link') : atomLink(it)) ?? null,
    description: htmlToText(tag(it, 'description') ?? tag(it, 'summary') ?? tag(it, 'content') ?? ''),
    date: tag(it, 'pubDate') ?? tag(it, 'updated') ?? tag(it, 'published'),
    id: tag(it, 'guid') ?? tag(it, 'id'),
    company: htmlToText(tag(it, 'author') ?? tag(it, 'dc:creator') ?? ''),
    categories: [...it.matchAll(/<category[^>]*>([\s\S]*?)<\/category>/gi)].map((m) => htmlToText(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, '')).trim()).filter(Boolean),
  }));
}

/** Un flux qui renvoie une page HTML (refus, pare-feu, anti-robots) au lieu d'un flux XML : signalé comme tel. */
const looksLikeHtml = (body) => /^\s*(<!doctype html|<html)/i.test(body) && !/<(rss|feed)\b/i.test(body);

/**
 * Lit UN flux. Ne contourne jamais un refus : une page de refus ou un code 403 / 429 est signalé tel quel.
 * @returns {Promise<{ok: boolean, items: object[], reason: string}>}  reason = pourquoi le flux n'a rien donné (« » si lu)
 */
export async function readOneFeed(f, { fetchImpl = fetch } = {}) {
  let res;
  try {
    res = await fetchImpl(f.url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/rss+xml, application/atom+xml, text/xml' } });
  } catch (e) {
    return { ok: false, items: [], reason: `échec réseau (${e.cause?.code ?? e.message})` };
  }
  if (!res.ok) return { ok: false, items: [], reason: `HTTP ${res.status} : accès refusé par le site (aucun contournement)` };
  const body = await res.text();
  if (looksLikeHtml(body)) return { ok: false, items: [], reason: 'le site renvoie une page web au lieu du flux : accès refusé (anti-robots ou pare-feu, aucun contournement)' };
  const items = parseFeed(body);
  if (!items.length) return { ok: false, items: [], reason: 'flux lu mais sans aucune offre' };
  return { ok: true, items, reason: '' };
}

/**
 * Flux RSS / Atom que VOUS déclarez (`sources.feeds` : [{ "name": "…", "url": "https://…" }]) : un flux est fait pour être lu par
 * une machine, mais vérifiez ses conditions d'utilisation avant de l'ajouter. 1 requête par flux et par exécution.
 * Si TOUS les flux échouent, la source échoue (affichée ✗ avec la raison) au lieu de paraître lue à vide.
 */
export function createFeedsSource(config, { fetchImpl = fetch } = {}) {
  const feeds = config.search.sources?.feeds ?? [];
  return {
    name: 'feeds',
    enabled: feeds.some((f) => f.enabled !== false),
    disabledReason: 'aucun flux déclaré (sources.feeds)',
    async fetch(_search, { log } = {}) {
      const out = [];
      const active = feeds.filter((x) => x.enabled !== false);
      const failures = [];
      for (const f of active) {
        const r = await readOneFeed(f, { fetchImpl });
        if (!r.ok) {
          failures.push(`${f.name} : ${r.reason}`);
          log?.({ source: `feed:${f.name}`, action: /aucun contournement/.test(r.reason) ? 'feed.blocked' : 'feed.fetch', result: r.reason });
          continue;
        }
        for (const it of r.items) {
          if (!it.link || !it.title) continue;
          out.push({
            source: `feed:${f.name}`,
            sourceId: it.id ?? null,
            url: it.link,
            title: cleanTitle(it.title), // sans « (F/H) » ni code de référence
            company: it.company || f.company || 'Entreprise non communiquée',
            // lieu : celui du flux, sinon la dernière catégorie (organisme / site) quand elle existe
            location: f.location ?? (it.categories.length > 2 ? it.categories[it.categories.length - 1] : null),
            contractType: normalizeContract(`${it.title} ${it.description.slice(0, 400)}`),
            description: it.description,
            skills: [],
            remote: detectRemote(it.description),
            publishedAt: it.date ? new Date(it.date).toISOString() : null,
            contactEmail: (it.description.match(EMAIL_RE) || [])[0] ?? null,
            raw: { snippet: true, categories: it.categories, attribution: f.name },
          });
        }
        log?.({ source: `feed:${f.name}`, action: 'feed.fetch', result: 'flux lu' });
      }
      if (active.length && failures.length === active.length) throw new Error(`flux refusés ou illisibles — ${failures.join(' ; ')}`);
      return out;
    },
  };
}
