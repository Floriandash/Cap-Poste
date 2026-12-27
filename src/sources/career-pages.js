import { createPoliteReader, decodeEntities, htmlToText, ScrapeBlockedError } from './scrape.js';
import { contractOf } from './careersite.js';
import { detectRemote, EMAIL_RE } from './offer.js';
import { parseFeed } from './feeds.js';
import { ageDaysFor } from '../search-config.js';
import { keepMatching } from './boards.js';
import { passesRelevance } from '../matching/relevance.js';

/**
 * PAGES CARRIÈRE D'ENTREPRISES que VOUS ajoutez (`sources.careers.pages`). Beaucoup d'entreprises confient leur page à un logiciel de
 * recrutement qui publie aussi ses offres dans un flux public, sans clé : c'est ce flux qui est lu, une requête par entreprise.
 * Logiciels reconnus : Greenhouse, Lever, Ashby, Teamtailor, Recruitee, Workable.
 */
export const MAX_PAGES = 60;
const iso = (v) => {
  const d = v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toISOString() : null;
};
const html = (s) => htmlToText(/&lt;\/?[a-z]/i.test(s ?? '') ? decodeKeepingTags(s) : s ?? '');
const decodeKeepingTags = (s) => String(s).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
const place = (...xs) => [...new Set(xs.flat().map((x) => decodeEntities(x ?? '')).filter(Boolean))].slice(0, 3).join(', ') || null;
const tagOf = (xml, n) => decodeEntities(xml.match(new RegExp(`<${n}>([\\s\\S]*?)</${n}>`))?.[1] ?? '') || null;

/** Un logiciel : reconnaissance de l'adresse, adresse du flux, lecture du flux (fonctions pures). */
export const SYSTEMS = {
  greenhouse: {
    label: 'Greenhouse', find: /(?:job-boards|boards|boards-api)\.greenhouse\.io\/(?:v1\/boards\/|embed\/job_board(?:\/js)?\?for=)?([\w-]+)/i,
    feed: (k) => `https://boards-api.greenhouse.io/v1/boards/${k}/jobs?content=true`,
    parse: (d) => (d.jobs ?? []).map((j) => ({ id: j.id, title: j.title, url: j.absolute_url, location: place(j.location?.name), description: html(j.content), publishedAt: iso(j.first_published ?? j.updated_at) })),
  },
  lever: {
    label: 'Lever', find: /jobs\.(?:(eu)\.)?lever\.co\/([\w.-]+)/i, key: (m) => (m[1] ? `eu:${m[2]}` : m[2]),
    feed: (k) => `https://api.${k.startsWith('eu:') ? 'eu.' : ''}lever.co/v0/postings/${k.replace(/^eu:/, '')}?mode=json`,
    parse: (d) => (Array.isArray(d) ? d : []).map((j) => ({
      id: j.id, title: j.text, url: j.hostedUrl, country: j.country, location: place(j.categories?.allLocations ?? j.categories?.location), kind: j.categories?.commitment, publishedAt: iso(j.createdAt), remote: j.workplaceType === 'remote',
      description: [j.openingPlain ?? j.descriptionPlain, ...(j.lists ?? []).map((l) => `${l.text}\n${html(l.content)}`), j.additionalPlain].filter(Boolean).join('\n\n').trim(),
    })),
  },
  ashby: {
    label: 'Ashby', find: /(?:jobs\.ashbyhq\.com|api\.ashbyhq\.com\/posting-api\/job-board)\/([\w.%-]+)/i,
    feed: (k) => `https://api.ashbyhq.com/posting-api/job-board/${k}`,
    parse: (d) => (d.jobs ?? []).filter((j) => j.isListed !== false).map((j) => ({ id: j.id, title: j.title, url: j.jobUrl, country: j.address?.postalAddress?.addressCountry, location: place(j.location, (j.secondaryLocations ?? []).map((x) => x.location)), kind: j.employmentType === 'FullTime' ? '' : j.employmentType, description: j.descriptionPlain ?? html(j.descriptionHtml), publishedAt: iso(j.publishedAt), remote: j.workplaceType === 'Remote' })),
  },
  teamtailor: {
    label: 'Teamtailor', find: /https?:\/\/([\w-]+\.teamtailor\.com)/i, xml: true, feed: (k) => `https://${k}/jobs.rss`,
    parse: (xml) => {
      const blocks = [...String(xml).matchAll(/<item>[\s\S]*?<\/item>/g)].map((m) => m[0]);
      return parseFeed(xml).map((it, i) => ({ id: it.id, title: it.title, url: it.link, country: tagOf(blocks[i] ?? '', 'tt:country'), location: place([...(blocks[i] ?? '').matchAll(/<tt:city>([^<]+)<\/tt:city>/g)].map((m) => m[1]), tagOf(blocks[i] ?? '', 'tt:city') ? [] : tagOf(blocks[i] ?? '', 'tt:name')), description: html(it.description), publishedAt: iso(it.date), remote: /<remoteStatus>fully<\/remoteStatus>/.test(blocks[i] ?? '') }));
    },
  },
  recruitee: {
    label: 'Recruitee', find: /https?:\/\/([\w-]+)\.recruitee\.com/i, feed: (k) => `https://${k}.recruitee.com/api/offers/`,
    parse: (d) => (d.offers ?? []).map((j) => ({ id: j.id, title: j.title, url: j.careers_url, country: j.country_code ?? j.country, location: place(j.city ?? j.location), kind: j.employment_type_code === 'fulltime_permanent' ? 'CDI' : /fixed_term/.test(j.employment_type_code ?? '') ? 'CDD' : j.employment_type_code, description: html(`${j.description ?? ''}<br>${j.requirements ?? ''}`), publishedAt: iso(String(j.published_at ?? '').replace(' UTC', 'Z').replace(' ', 'T')), remote: j.remote === true })),
  },
  workable: {
    label: 'Workable', find: /apply\.workable\.com\/(?!api\/|j\/)([\w-]+)/i, feed: (k) => `https://apply.workable.com/api/v1/widget/accounts/${k}?details=true`,
    parse: (d) => (d.jobs ?? []).map((j) => ({ id: j.shortcode, title: j.title, url: j.url, country: j.country, location: place(j.city), kind: j.employment_type === 'Full-time' ? '' : j.employment_type, description: html(j.description), publishedAt: iso(j.published_on), remote: j.telecommuting === true })),
  },
};
/** Pays indiqué et autre que la France : l'offre n'est pas pour vous (pays absent → gardée, la zone tranche). */
const abroad = (o) => Boolean(o.country) && !/^(fr|fra|france)$/i.test(String(o.country).trim()) && !/france|paris/i.test(o.location ?? '');
const NOT_A_COMPANY = new Set(['embed', 'www', 'api', 'app', 'support', 'help', 'assets', 'cdn', 'images']);

/** Logiciel et identifiant de l'entreprise trouvés dans une adresse ou dans le code d'une page ; null sinon. */
export function detectSystem(text) {
  for (const [system, s] of Object.entries(SYSTEMS)) {
    for (const m of String(text ?? '').matchAll(new RegExp(s.find.source, 'gi'))) {
      const key = s.key ? s.key(m) : m[1];
      if (key && !NOT_A_COMPANY.has(key.toLowerCase().split('.')[0])) return { system, key };
    }
  }
  return null;
}

const readFeed = async (reader, { system, key }) => {
  const s = SYSTEMS[system];
  return s.parse(s.xml ? await reader.get(s.feed(key)) : await reader.getJson(s.feed(key))).filter((o) => o.title && /^https?:/.test(o.url ?? ''));
};
const nice = (k) => decodeURIComponent(k).replace(/^eu:/, '').split('.')[0].replace(/[-_]+/g, ' ').replace(/^\p{L}/u, (c) => c.toUpperCase());

export class CareerPageError extends Error {}

/**
 * Adresse collée → page suivie. Lit la page une fois si l'adresse ne dit pas quel logiciel est utilisé.
 * @returns {Promise<{page:{name:string,url:string,system:string,key:string}, offers:object[]}>}
 */
export async function resolveCareerPage(input, { name, fetchImpl, sleep } = {}) {
  let u;
  try {
    u = new URL(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  } catch {
    throw new CareerPageError('Adresse invalide : collez l’adresse de la page carrière (https://…).');
  }
  if (u.protocol !== 'https:' || !/\.[a-z]{2,}$/i.test(u.hostname)) throw new CareerPageError('Collez une adresse de site public qui commence par https://.');
  const reader = createPoliteReader({ fetchImpl, sleep });
  let found = detectSystem(u.href);
  let title = null;
  if (!found) {
    let page;
    try {
      page = await reader.get(u.href);
    } catch (e) {
      throw new CareerPageError(e instanceof ScrapeBlockedError ? 'Ce site refuse la lecture automatique. Ajoutez ses annonces par leur lien.' : `Page illisible (${e.message}).`);
    }
    title = decodeEntities(page.match(/property="og:site_name" content="([^"]+)"/)?.[1] ?? '') || null;
    found = detectSystem(page);
    // Teamtailor sert souvent la page sous le domaine de l'entreprise : le flux est alors à la même adresse
    if ((!found || found.system === 'teamtailor') && /teamtailor/i.test(page)) found = { system: 'teamtailor', key: u.host };
  }
  if (!found) throw new CareerPageError(`Cette page n’utilise pas un logiciel que l’outil sait lire (${Object.values(SYSTEMS).map((s) => s.label).join(', ')}).`);
  let offers;
  try {
    offers = await readFeed(reader, found);
  } catch (e) {
    throw new CareerPageError(`Logiciel ${SYSTEMS[found.system].label} reconnu, mais ses offres ne se lisent pas (${e.message}).`);
  }
  const own = found.system === 'teamtailor' && !/\.teamtailor\.com$/i.test(found.key) ? u.hostname.replace(/^(www|careers?|jobs?|emploi|recrutement|carrieres?)\./i, '') : found.key;
  return { page: { name: (name?.trim() || title || nice(own)).slice(0, 60), url: u.href, ...found }, offers };
}

export const careerPagesOf = (config) => config.search.sources?.careers?.pages ?? [];
export const countForYou = (offers, search) => offers.filter((o) => passesRelevance(o, search).ok).length;

/** Source d'offres : toutes les pages suivies, une requête chacune ; une page en panne n'empêche pas les autres. */
export function createCareersSource(config, { fetchImpl = fetch, sleep } = {}) {
  const pages = careerPagesOf(config).filter((p) => p.enabled !== false && SYSTEMS[p.system]);
  return {
    name: 'careers',
    enabled: pages.length > 0,
    disabledReason: 'aucune page carrière ajoutée (page « Sites d’emploi »)',
    async fetch(search, { log } = {}) {
      const reader = createPoliteReader({ fetchImpl, sleep, log: (e) => log?.({ source: 'careers', ...e }) });
      const cutoff = Date.now() - (ageDaysFor(search, 'careers') * 24 + 24) * 3600_000;
      const out = [];
      const failed = [];
      for (const [i, p] of pages.entries()) {
        try {
          out.push(...(await readFeed(reader, p)).filter((o) => !abroad(o)).map((o) => toOffer(o, p)));
        } catch (e) {
          failed.push(p.name);
          log?.({ source: 'careers', offer: p.name, action: 'scrape.partial', result: `${p.name} : ${e.message}` });
        }
        log?.({ source: 'careers', action: 'scrape.progress', phase: 'list', pages: i + 1, listed: out.length });
      }
      if (failed.length === pages.length) throw new Error(`aucune page carrière lisible (${failed.slice(0, 5).join(', ')})`);
      return keepMatching(out, search, cutoff, (e) => log?.({ source: 'careers', ...e }));
    },
  };
}

export function toOffer(o, p) {
  return {
    source: 'careers', sourceId: `${p.system}:${p.key}:${o.id}`, url: o.url, title: decodeEntities(o.title), company: p.name, location: o.location, contractType: contractOf(o.kind, o.title, o.description), salary: null,
    description: o.description, skills: [], experience: null, remote: o.remote ? 'télétravail complet' : detectRemote(o.description), publishedAt: o.publishedAt, contactEmail: o.description?.match(EMAIL_RE)?.[0] ?? null, applyUrl: o.url,
    raw: { attribution: `Page carrière ${p.name} (${SYSTEMS[p.system].label})`, incomplete: !o.description },
  };
}
