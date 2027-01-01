/**
 * COORDONNÉES DIRECTES (téléphone, e-mail) : lues telles quelles dans l'annonce ou, sur votre clic, sur les pages publiques du site de
 * l'entreprise (contact, mentions légales). Rien n'est deviné : une adresse ou un numéro absent de la page n'existe pas.
 */
import { createPoliteReader, htmlToText, ScrapeBlockedError } from './sources/scrape.js';
import { EMAIL_RE } from './sources/offer.js';

export class ContactError extends Error {}

/** Adresses qui ne lisent pas les réponses, ou qui appartiennent à un site d'annonces. */
const ROBOT = /^(no-?reply|ne-?pas-?repondre|donotreply|do-not-reply|mailer-daemon|postmaster|notifications?|alertes?)\b/i;
const NOT_COMPANY = /@(.*\.)?(francetravail|pole-emploi|indeed|linkedin|apec|hellowork|cadremploi|welcometothejungle|meteojob|monster|jooble|jobijoba|adzuna|sentry|example|wixpress)\.|\.(png|jpe?g|gif|svg|webp|css|js)$/i;
export const usableEmail = (e) => Boolean(e) && !ROBOT.test(e) && !NOT_COMPANY.test(e);

// numéro français écrit d'un bloc ou par paires ; jamais au milieu d'une suite de chiffres (SIRET, référence d'offre)
const PHONE = /(?<![\d+][\s.-]?)(?:(?:\+33|0033)[\s.-]?(?:\(0\)[\s.-]?)?|0)([1-9])((?:[\s.-]?\d{2}){4})(?![\s.-]?\d)/g;
/** « 01 23 45 67 89 », ou null : les numéros surtaxés (089…) sont ignorés. */
function phoneFr(lead, rest) {
  const digits = `0${lead}${rest.replace(/\D/g, '')}`;
  return digits.length === 10 && !digits.startsWith('089') ? digits.match(/\d{2}/g).join(' ') : null;
}

/** @returns {{ emails: string[], phones: string[] }} dans l'ordre du texte, sans doublon */
export function extractContacts(text) {
  const t = String(text ?? '').replace(/\u00a0|\u202f/g, ' ');
  const emails = [...t.matchAll(new RegExp(EMAIL_RE.source, 'g'))].map((m) => m[0].toLowerCase().replace(/\.+$/, '')).filter(usableEmail);
  const phones = [...t.matchAll(PHONE)].map((m) => phoneFr(m[1], m[2])).filter(Boolean);
  return { emails: [...new Set(emails)], phones: [...new Set(phones)] };
}

/** Coordonnées écrites dans l'annonce : l'adresse de candidature d'abord, puis le texte. */
export function adContacts(offer) {
  const found = extractContacts(offer?.description);
  const mail = usableEmail(offer?.contact_email) ? String(offer.contact_email).toLowerCase() : null;
  return { emails: [...new Set([mail, ...found.emails].filter(Boolean))], phones: found.phones };
}

/** Candidatures envoyées sans coordonnées : celles que l'annonce donne sont ajoutées aux contacts du dossier. @returns {number} */
export function fillFromAds(db, now = new Date()) {
  const rows = db.prepare(`SELECT a.id, j.company, j.contact_email, j.description FROM applications a JOIN job_offers j ON j.id = a.job_id
    WHERE a.status = 'APPLIED' AND a.response_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM contacts c WHERE c.application_id = a.id AND (COALESCE(c.email, '') <> '' OR COALESCE(c.phone, '') <> ''))
      AND NOT EXISTS (SELECT 1 FROM app_events e WHERE e.application_id = a.id AND e.kind = 'contact_lu')`).all();
  let n = 0;
  for (const r of rows) {
    const { emails, phones } = adContacts(r);
    if (!emails.length && !phones.length) continue;
    db.transaction(() => {
      db.prepare('INSERT INTO contacts (application_id, company, email, phone, source, created_at) VALUES (?,?,?,?,?,?)').run(r.id, r.company ?? null, emails[0] ?? null, phones[0] ?? null, 'lu dans l’annonce', now.toISOString());
      // trace unique : un contact supprimé par l'utilisateur n'est jamais remis tout seul
      db.prepare("INSERT INTO app_events (application_id, kind, detail, at) VALUES (?, 'contact_lu', 'coordonnées lues dans l’annonce', ?)").run(r.id, now.toISOString());
    })();
    n += 1;
  }
  return n;
}

/** Adresse publique tapée par l'utilisateur : ni machine locale, ni adresse IP. */
function publicSite(value) {
  let u;
  try { u = new URL(/^https?:\/\//i.test(String(value ?? '').trim()) ? String(value).trim() : `https://${String(value ?? '').trim()}`); } catch { u = null; }
  const h = u?.hostname ?? '';
  if (!u || !/^https?:$/.test(u.protocol) || !/\.[a-z]{2,}$/i.test(h) || /(^|\.)(localhost|local|internal|lan|home|arpa)$/i.test(h) || u.port || u.username) throw new ContactError('Indiquez l’adresse du site, par exemple www.entreprise.fr.');
  return u;
}

const PAGE_LINK = /<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi;
const WANTED = [/recrut|carri[eè]re|nous.?rejoindre|emploi/i, /contact/i, /mentions?.?l[eé]gales|legal/i];
const MAX_PAGES = 4;

/** Pages utiles du même site, à partir de l'accueil : recrutement, contact, mentions légales. */
function usefulPages(html, home) {
  const links = [...html.matchAll(PAGE_LINK)].map(([, href, label]) => { try { return { u: new URL(href, home), text: `${href} ${label.replace(/<[^>]+>/g, ' ')}` }; } catch { return null; } })
    .filter((l) => l && l.u.origin === home.origin && l.u.href !== home.href);
  return [...new Set(WANTED.map((re) => links.find((l) => re.test(l.text))?.u.href).filter(Boolean))].slice(0, MAX_PAGES - 1);
}

/**
 * Lit, sur clic, l'accueil du site et au plus trois pages publiques. robots.txt respecté, arrêt au premier refus.
 * @returns {Promise<{ site: string, items: { kind: 'email'|'phone', value: string, page: string }[] }>}
 */
export async function readSiteContacts(value, { fetchImpl, sleep } = {}) {
  const home = publicSite(value);
  const reader = createPoliteReader({ fetchImpl, sleep, delayMs: 800, concurrency: 1 });
  const items = [];
  const take = (html, page) => {
    const mailto = [...html.matchAll(/href=["'](?:mailto|tel):([^"'?]+)/gi)].map((m) => decodeURIComponent(m[1].replace(/%(?![0-9a-f]{2})/gi, ''))).join('\n');
    const { emails, phones } = extractContacts(`${mailto}\n${htmlToText(html)}`);
    for (const [kind, list] of [['email', emails], ['phone', phones]]) for (const v of list) if (!items.some((i) => i.value === v)) items.push({ kind, value: v, page });
  };
  try {
    const first = await reader.get(home.href);
    take(first, home.href);
    for (const page of usefulPages(first, home)) {
      try { take(await reader.get(page), page); } catch (e) { if (e instanceof ScrapeBlockedError) break; }
    }
  } catch (e) {
    throw new ContactError(e instanceof ScrapeBlockedError ? 'Ce site refuse la lecture automatique : ouvrez-le et copiez le numéro ou l’adresse.' : 'Site injoignable : vérifiez l’adresse.');
  }
  return { site: home.origin, items: items.slice(0, 12) };
}
