import { nb } from '../util/accord.js';
import { readOneFeed } from './feeds.js';
import { acceptOffer } from './index.js';
import { normalizeContract, detectRemote } from './offer.js';

/**
 * Gestion des flux RSS / Atom (terminal et tableau de bord web partagent ce module) : lecture de plusieurs adresses collées d'un coup,
 * test d'un flux (rien n'est enregistré), liste des flux déclarés.
 */
/** Flux proposés d'un clic : aucun pour l'instant (Choisir le service public et Emploi-Territorial sont des agrégateurs à part). */
export const FEED_PRESETS = [];

export const feedsOf = (config) => config.search.sources?.feeds ?? [];

/**
 * « adresse », « Nom | adresse » ou « Nom ; adresse », une par ligne (ou séparées par des espaces / virgules quand il n'y a pas de nom).
 * @returns {{ feeds: {name:string,url:string,enabled:true}[], errors: string[] }}
 */
export function parseFeedInput(text, existing = []) {
  const feeds = [];
  const errors = [];
  const seen = new Set(existing.map((f) => f.url));
  const entries = String(text ?? '')
    .split(/\r?\n/)
    .flatMap((line) => (/[|;]/.test(line) ? [line] : line.split(/[\s,]+/)))
    .map((x) => x.trim())
    .filter(Boolean);
  for (const raw of entries) {
    const [a, b] = raw.split(/[|;]/).map((part) => part.trim());
    const url = (b ?? a).trim();
    const name = b ? a.trim() : null;
    let u;
    try {
      u = new URL(url);
    } catch {
      errors.push(`« ${raw.slice(0, 60)} » : adresse invalide`);
      continue;
    }
    if (u.protocol !== 'https:') {
      errors.push(`« ${url.slice(0, 60)} » : une adresse https:// est exigée`);
      continue;
    }
    if (seen.has(url)) {
      errors.push(`« ${u.hostname} » : déjà déclaré`);
      continue;
    }
    seen.add(url);
    feeds.push({ name: name || u.hostname, url, enabled: true });
  }
  return { feeds, errors };
}

/** Lit un flux et dit combien d'offres correspondent à vos métiers / zone / contrats. @returns {Promise<{ok:boolean,total:number,relevant:number,sample:string[],message:string}>} */
export async function probeFeed(config, feed, { fetchImpl, now = () => new Date() } = {}) {
  try {
    const r = await readOneFeed({ ...feed, enabled: true }, { fetchImpl: fetchImpl ?? fetch });
    if (!r.ok) return { ok: false, total: 0, relevant: 0, sample: [], message: `Flux refusé ou vide : ${r.reason}` };
    const offers = r.items.filter((it) => it.link && it.title).map((it) => ({ source: `feed:${feed.name}`, url: it.link, title: it.title, company: it.company || 'Entreprise non communiquée', location: feed.location ?? null, contractType: normalizeContract(`${it.title} ${it.description.slice(0, 400)}`), description: it.description, skills: [], remote: detectRemote(it.description), publishedAt: it.date ? new Date(it.date).toISOString() : null, raw: { snippet: true } }));
    const ok = offers.filter((o) => acceptOffer(o, config.search, now()).ok);
    return { ok: true, total: offers.length, relevant: ok.length, sample: ok.slice(0, 5).map((o) => `${o.title}${o.location ? ` — ${o.location}` : ''}`), message: nb`${offers.length} offre(s) dans le flux · ${ok.length} correspondent à vos métiers, à votre zone et à vos contrats` };
  } catch (e) {
    return { ok: false, total: 0, relevant: 0, sample: [], message: e.message };
  }
}
