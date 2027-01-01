import crypto from 'node:crypto';

export const stripAccents = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '');

/** Retire un motif jusqu'à ce qu'il n'en reste plus (une seule passe peut en reformer un). */
export function removeAll(s, pattern, by = '') {
  let out = String(s ?? '');
  let before;
  do { before = out; out = out.replace(pattern, by); } while (out !== before);
  return out;
}

/** Espaces et tabulations en fin de ligne, en temps proportionnel au texte (pas d'expression qui revient en arrière). */
export function trimLineEnds(s) {
  return String(s ?? '').split('\n').map((line) => {
    let end = line.length;
    while (end > 0 && (line[end - 1] === ' ' || line[end - 1] === '\t')) end -= 1;
    return line.slice(0, end);
  }).join('\n');
}

/** Adresse e-mail plausible (les points du domaine ne se chevauchent pas : temps de contrôle borné). */
export const looksLikeEmail = (s) => /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/.test(String(s ?? ''));

/** minuscules, sans accents, ponctuation → espaces, espaces compactés */
export function norm(s) {
  return stripAccents(s)
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9+#.\s]/g, ' ')
    .split(/\s+/)
    .map(trimDots)
    .filter(Boolean)
    .join(' ');
}

function trimDots(word) {
  let start = 0;
  let end = word.length;
  while (start < end && word[start] === '.') start += 1;
  while (end > start && word[end - 1] === '.') end -= 1;
  return word.slice(start, end);
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** URL http(s) uniquement (rejette javascript:, data:, file:…) ; sinon null. */
export function safeHttpUrl(u) {
  if (!u) return null;
  try {
    const url = new URL(String(u).trim());
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.toString() : null;
  } catch {
    return null;
  }
}

/** Normalise une URL pour le dédoublonnage (sans fragment ni paramètres de tracking). */
export function normalizeUrl(u) {
  if (!u) return null;
  try {
    const url = new URL(u);
    url.hash = '';
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    const drop = /^(utm_|fbclid|gclid|trk|tracking|origin|ref$|source$|lipi|refId|trackingId)/i;
    for (const k of [...url.searchParams.keys()]) if (drop.test(k)) url.searchParams.delete(k);
    url.searchParams.sort();
    if (url.pathname.length > 1) url.pathname = url.pathname.replace(/\/+$/, '');
    let out = url.toString();
    if (out.endsWith('/')) out = out.slice(0, -1);
    return out;
  } catch {
    return String(u).trim() || null;
  }
}

/** HTML → texte brut lisible (suffisant pour les descriptions d'offres). */
export function htmlToText(html) {
  return String(html ?? '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

export const truncate = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s || '');

/** Texte illisible (fichier binaire lu comme du texte, ex. un .docx) : octets nuls, caractères de remplacement ou de contrôle en nombre. */
export function isGarbled(text) {
  const t = String(text ?? '');
  if (!t.trim()) return false;
  if (/^PK\u0003\u0004/.test(t) || t.includes('[Content_Types].xml') || t.includes('\u0000')) return true;
  const bad = (t.match(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f�]/g) ?? []).length;
  return bad / t.length > 0.01;
}

const SMALL = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'et', 'en', 'sur', 'sous', 'aux', 'au', 'à', 'pour', 'par', 'd', 'l']);
const isUpperWord = (w) => w.length > 1 && w === w.toUpperCase() && w !== w.toLowerCase();

/** « ASSOCIATION FRANCE HORIZON » → « Association France Horizon » ; un nom déjà écrit normalement n'est pas touché (sigles de 3 lettres ou moins conservés). */
export function naturalCompany(name) {
  const s = String(name ?? '').replace(/\s+/g, ' ').trim();
  if (!s || /[a-zàâäçéèêëîïôöùûüÿœ]/.test(s)) return s; // contient déjà des minuscules : écrit par un humain
  const words = s.split(' ');
  if (words.length === 1 && s.length <= 5) return s; // SNCF, EDF…
  return words.map((w, i) => {
    const low = w.toLowerCase();
    if (i > 0 && SMALL.has(low)) return low;
    if (w.length <= 3 && /^[A-Z]{2,3}$/.test(w) && !SMALL.has(low)) return w; // sigles courts : RH, IBM…
    return low.replace(/(^|[-'’])(\p{L})/gu, (m, p, c) => p + c.toUpperCase());
  }).join(' ');
}

/** « Chargé de communication digitale » → « chargé de communication digitale », « Business Developer » → « business developer » (pas de majuscule dans la phrase) ; sigles (« SEO manager », « CDI ») conservés. */
export function naturalRole(role, gender = '') {
  let s = applyGender(String(role ?? ''), gender).replace(/\s+/g, ' ').trim();
  if (!s) return s;
  const letters = s.replace(/[^\p{L}]/gu, '');
  if (letters.length > 6 && letters === letters.toUpperCase()) s = s.toLowerCase(); // INTITULÉ EN CAPITALES
  // Intitulé en « Title Case » : chaque mot commence par une majuscule → on repasse en minuscules (sauf sigles tout en capitales)
  const words = s.split(' ');
  const caps = words.filter((w) => /^\p{Lu}\p{Ll}/u.test(w)).length;
  if (words.length > 1 && caps >= 2) s = words.map((w) => (isUpperWord(w.replace(/[^\p{L}]/gu, '')) ? w : /^\p{Lu}\p{Ll}/u.test(w) ? w.charAt(0).toLowerCase() + w.slice(1) : w)).join(' ');
  const first = s.split(/[\s/]/)[0];
  if (isUpperWord(first.replace(/[^\p{L}]/gu, ''))) return s; // CDI, SEO… : sigle conservé
  return s.charAt(0).toLowerCase() + s.slice(1);
}

/**
 * Accorde un intitulé de poste au genre du candidat : « chargé(e) de communication » → « chargé » ou « chargée » ;
 * « conseiller(ère) » → « conseiller » / « conseillère » ; « directeur·trice » → « directeur » / « directrice ». Genre inconnu : forme masculine.
 * @param {string} role @param {'masculin'|'féminin'|''} gender
 */
export function applyGender(role, gender = '') {
  const fem = gender === 'féminin';
  const FEM_SUFFIX = { ère: (b) => b.replace(/er$/, '') + 'ère', trice: (b) => b.replace(/teur$/, '') + 'trice', rice: (b) => b.replace(/teur$/, 't') + 'rice', euse: (b) => b.replace(/eur$/, '') + 'euse', ienne: (b) => b + 'ienne', ne: (b) => b + 'ne', le: (b) => b + 'le', e: (b) => b + 'e' };
  return String(role ?? '')
    // formes « base(suffixe) », « base·suffixe », « base.suffixe », « base-suffixe » (écriture inclusive)
    .replace(/([\p{L}]+?)(?:\(([\p{L}]{1,6})\)|[·.•-]([\p{L}]{1,6})(?=\W|$))/gu, (m, base, a, b) => {
      const suf = (a ?? b).toLowerCase();
      if (!(suf in FEM_SUFFIX)) return m;
      return fem ? FEM_SUFFIX[suf](base) : base;
    })
    // « chargé/chargée » ou « directeur/directrice » : on garde la forme du genre
    .replace(/([\p{L}]+)\/([\p{L}]+)/gu, (m, a, b) => (/^(h|f)$/i.test(a) || a.length < 3 ? m : fem ? (b.length >= a.length - 1 ? b : m) : a));
}

/**
 * Ponctuation « humaine » pour les textes générés (lettres, messages, e-mails) : pas de tiret cadratin ni demi-cadratin,
 * qui font immédiatement « texte IA ». Entre deux nombres : un tiret court (2019-2021). Ailleurs : une virgule.
 */
export const humanPunctuation = (s) => String(s ?? '').replace(/(\d)\s*[—–]\s*(\d)/g, '$1-$2').replace(/\s*[—–]\s*/g, ', ').replace(/,\s*,/g, ',');
