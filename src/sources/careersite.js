import { nb } from '../util/accord.js';
import { knownContract, detectRemote, EMAIL_RE } from './offer.js';
import { htmlToText } from '../util/text.js';

// ASCII uniquement : un en-tête HTTP ne peut pas contenir d'accents typographiques (sinon toute lecture échoue)
export const USER_AGENT = 'candidature-agent/0.1 (personal job-search agent; contact: instance owner)';
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));

/** Analyse minimale de robots.txt : le groupe de notre agent, sinon « * ». Règle la plus spécifique gagne. */
export function robotsAllows(robotsTxt, path, ua = 'candidature-agent') {
  const groups = [];
  let cur = null;
  for (const raw of String(robotsTxt ?? '').split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const [k, v] = [m[1].toLowerCase(), m[2].trim()];
    if (k === 'user-agent') {
      if (!cur || cur.rules.length) groups.push((cur = { agents: [], rules: [] }));
      cur.agents.push(v.toLowerCase());
    } else if ((k === 'allow' || k === 'disallow') && cur) cur.rules.push({ allow: k === 'allow', path: v });
  }
  const mine = groups.find((g) => g.agents.some((a) => a !== '*' && ua.toLowerCase().includes(a))) ?? groups.find((g) => g.agents.includes('*'));
  if (!mine) return true;
  let best = null;
  for (const r of mine.rules) {
    if (!r.path) continue;
    const re = new RegExp('^' + r.path.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && (!best || r.path.length > best.path.length || (r.path.length === best.path.length && r.allow))) best = r;
  }
  return best ? best.allow : true;
}

/**
 * Contrat d'une annonce structurée. « FULL_TIME » ne dit ni CDI ni CDD : inconnu → null, ce qui ne fait pas écarter l'offre.
 * Dans la description, « une première expérience (stage) » ne fait pas un stage : il faut une formule qui décrit le poste.
 */
export function contractOf(employmentType, title, description) {
  const head = String(description ?? '').slice(0, 600);
  const direct = knownContract(String(employmentType ?? '').replace(/INTERN\b/i, 'STAGE'), title);
  if (direct) return direct;
  if (/(contrat (d.|en |de )|poste en |offre d.|recrut\w+ en |en )(alternance|apprentissage|professionnalisation)/i.test(head)) return 'ALTERNANCE';
  if (/(offre|convention|contrat) de stage|stage de \d/i.test(head)) return 'STAGE';
  const said = knownContract(head);
  return ['STAGE', 'ALTERNANCE'].includes(said) ? (knownContract(head.replace(/stage|alternance|apprentissage|professionnalisation/gi, '')) ?? null) : said;
}

const BLOCK_MARKERS = /(captcha|cf-chl|cf-browser-verification|access denied|are you a robot|unusual traffic|datadome|perimeterx|akamai.*bot)/i;

/** Extrait les JobPosting des blocs JSON-LD d'une page. */
export function extractJobPostings(html) {
  const out = [];
  const re = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  const visit = (n) => {
    if (!n || typeof n !== 'object') return;
    if (Array.isArray(n)) return n.forEach(visit);
    const t = [].concat(n['@type'] ?? []);
    if (t.includes('JobPosting')) out.push(n);
    if (n['@graph']) visit(n['@graph']);
    if (n.itemListElement) visit(n.itemListElement);
    if (n.item) visit(n.item);
  };
  while ((m = re.exec(html))) {
    try {
      visit(JSON.parse(m[1].trim()));
    } catch {
      /* JSON-LD invalide : ignoré */
    }
  }
  return out;
}

export function mapJobPosting(jp, { siteName, pageUrl }) {
  const loc = [].concat(jp.jobLocation ?? [])[0]?.address ?? {};
  const salaryVal = jp.baseSalary?.value;
  const salary = salaryVal ? [salaryVal.minValue, salaryVal.maxValue ?? salaryVal.value].filter(Boolean).join(' – ') + ` ${jp.baseSalary.currency ?? ''}${salaryVal.unitText ? ' / ' + salaryVal.unitText : ''}`.trimEnd() : null;
  const description = htmlToText(jp.description ?? '');
  const emp = [].concat(jp.employmentType ?? []).join(' ');
  return {
    source: `careersite:${siteName}`,
    sourceId: jp.identifier?.value ?? jp.identifier ?? null,
    url: jp.url || pageUrl,
    title: htmlToText(jp.title ?? ''),
    company: jp.hiringOrganization?.name ?? siteName,
    location: [loc.addressLocality, loc.postalCode].filter(Boolean).join(' ') || null,
    contractType: contractOf(emp, jp.title, description),
    salary,
    description,
    skills: [].concat(jp.skills ?? []).flatMap((s) => (typeof s === 'string' ? s.split(',') : [])).map((s) => s.trim()).filter(Boolean),
    experience: jp.experienceRequirements?.monthsOfExperience ? nb`${Math.round(jp.experienceRequirements.monthsOfExperience / 12)} an(s)` : typeof jp.experienceRequirements === 'string' ? jp.experienceRequirements : null,
    remote: jp.jobLocationType === 'TELECOMMUTE' ? 'télétravail complet' : detectRemote(description),
    publishedAt: jp.datePosted ? new Date(jp.datePosted).toISOString() : null,
    contactEmail: (description.match(EMAIL_RE) || [])[0] ?? null,
    applyUrl: jp.directApply ? jp.url || pageUrl : null,
    _validThrough: jp.validThrough ?? null,
  };
}

/**
 * Sites carrière listés explicitement dans config/search.json (`careerSites`) :
 *   { "name": "mon-groupe", "urls": ["https://…/offre/123"], "sitemap": "https://…/sitemap.xml", "urlPattern": "/offres?/", "max": 30 }
 * Pour chaque URL : robots.txt consulté, 1 requête/seconde, aucun contournement (403 / 429 / CAPTCHA → on s'arrête
 * et on conserve l'URL pour un import manuel).
 */
export function createCareerSiteSource(config, { fetchImpl = fetch, sleep = sleepDefault, delayMs = 1000 } = {}) {
  const sites = config.search.careerSites ?? [];
  return {
    name: 'careersite',
    enabled: sites.length > 0,
    async fetch(_search, { log } = {}) {
      const offers = [];
      for (const site of sites) {
        const origin = new URL(site.urls?.[0] ?? site.sitemap).origin;
        let robots = '';
        try {
          const r = await fetchImpl(`${origin}/robots.txt`, { headers: { 'User-Agent': USER_AGENT } });
          if (r.ok) robots = await r.text();
        } catch {
          /* pas de robots.txt joignable : on reste prudent avec un délai conservateur */
        }
        // robots.txt est respecté par défaut ; `respectRobots: false` (choix explicite, par site) ne contourne ni 403, ni 429, ni CAPTCHA
        const respect = site.respectRobots !== false;
        if (!respect) log?.({ source: `careersite:${site.name}`, action: 'robots.ignore', result: 'robots.txt ignoré à votre demande (respectRobots=false) — les conditions d’utilisation du site peuvent rester applicables' });
        const urls = [...(site.urls ?? [])];
        if (site.sitemap && (!respect || robotsAllows(robots, new URL(site.sitemap).pathname))) {
          try {
            const xml = await (await fetchImpl(site.sitemap, { headers: { 'User-Agent': USER_AGENT } })).text();
            const pat = site.urlPattern ? new RegExp(site.urlPattern) : null;
            for (const m of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) if (!pat || pat.test(m[1])) urls.push(m[1]);
          } catch (e) {
            log?.({ source: `careersite:${site.name}`, action: 'sitemap', result: 'échec', error: e });
          }
        }
        for (const url of urls.slice(0, site.max ?? 30)) {
          const path = new URL(url).pathname;
          if (respect && !robotsAllows(robots, path)) {
            log?.({ source: `careersite:${site.name}`, offer: url, action: 'page.skip', result: 'interdit par robots.txt — ajoutez l’offre vous-même par son lien ou son texte' });
            continue;
          }
          await sleep(delayMs);
          let res;
          try {
            res = await fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' } });
          } catch (e) {
            log?.({ source: `careersite:${site.name}`, offer: url, action: 'page.fetch', result: 'échec réseau', error: e });
            continue;
          }
          const html = res.ok ? await res.text() : '';
          if ([401, 403, 429].includes(res.status) || BLOCK_MARKERS.test(html.slice(0, 5000))) {
            log?.({ source: `careersite:${site.name}`, offer: url, action: 'page.blocked', result: `protégé (HTTP ${res.status}) — aucun contournement ; URL à importer manuellement` });
            if (res.status === 429) break;
            continue;
          }
          const postings = extractJobPostings(html).map((jp) => mapJobPosting(jp, { siteName: site.name, pageUrl: url }));
          if (!postings.length) log?.({ source: `careersite:${site.name}`, offer: url, action: 'page.parse', result: 'aucun JobPosting JSON-LD trouvé' });
          for (const o of postings) {
            if (o._validThrough && new Date(o._validThrough) < new Date()) continue;
            delete o._validThrough;
            offers.push(o);
          }
        }
      }
      return offers;
    },
  };
}
