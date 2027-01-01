/**
 * LISTE D'OFFRES de la page « Offres » : quatre onglets qui ne se recoupent pas, tri et filtres. Lecture seule, sans IA ni réseau.
 * On lit d'abord des lignes légères (sans le texte des annonces) ; seule l'annonce affichée à droite est lue en entier.
 */
import { filterByPrimaryTarget, hiddenByTargetChoice } from './matching/offer-targets.js';
import { inPeriod, periodOf } from './period.js';
import { adContacts, usableEmail } from './contacts.js';
import { ORIGINS, originOf } from './sources/labels.js';

export const TABS = [
  { id: 'regarder', label: 'À regarder', empty: 'Aucune offre à regarder' },
  { id: 'gardees', label: 'Gardées', empty: 'Aucune offre gardée' },
  { id: 'envoyees', label: 'Déjà envoyées', empty: 'Aucune candidature envoyée' },
  { id: 'ecartees', label: 'Écartées', empty: 'Aucune offre écartée' },
];
export const SORTS = [
  { id: 'recentes', label: 'date' },
  { id: 'score', label: 'note' },
  { id: 'entreprise', label: 'entreprise' },
  { id: 'lieu', label: 'lieu' },
];
export const CONTRACTS = ['CDI', 'CDD', 'Intérim', 'Freelance', 'Alternance', 'Stage', 'Autre'];
export const NEW_HOURS = 24;
/** Période « Toutes les dates », propre à la page Offres. */
export const ALL_DATES = 'tout';
const hoursOf = (key) => (key === ALL_DATES ? Infinity : periodOf(key).hours);
const periodKey = (key) => (key === ALL_DATES ? ALL_DATES : periodOf(key || undefined).key);
/** Télétravail : seulement quand l'annonce ou le site le dit. */
export const hasRemote = (remote) => Boolean(remote) && !/^\s*(non|aucun|pas de|sur site|présentiel)/i.test(String(remote));
/** Texte comparable : sans accents ni majuscules. */
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

/** Onglet d'une offre : l'état de la candidature d'abord, puis le choix « garder pour plus tard ». */
export function tabOf(status, keptAt = null) {
  if (status === 'CLOSED') return 'ecartees';
  if (['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(status)) return 'envoyees';
  return ['READY', 'APPROVED'].includes(status) || keptAt ? 'gardees' : 'regarder';
}

/** Trouvée depuis moins de 24 heures. */
export const isNew = (row, now = Date.now()) => { const t = Date.parse(row.discovered_at ?? ''); return Number.isFinite(t) && now - t < NEW_HOURS * 3600_000; };

const small = new Set(['de', 'du', 'des', 'la', 'le', 'les', 'sur', 'sous', 'en', 'et', 'lès', 'lez', 'aux', 'au', 'l', 'd']);
const titleCase = (s) => s.toLowerCase().replace(/[^\s'’-]+/g, (w, i) => (i && small.has(w) ? w : w[0].toUpperCase() + w.slice(1)));
/** Ville lisible à partir du lieu brut : « 92 - NANTERRE », « Paris (75009) » et « Paris 9e » deviennent « Nanterre » et « Paris ». */
export function placeOf(location) {
  let s = String(location ?? '').trim();
  if (!s) return null;
  s = s.replace(/^\d{2,5}[AB]?\s*[-–:]\s*/i, '').replace(/\([^)]*\)/g, ' ').split(/[,;|/]| - /)[0].replace(/\b\d{5}\b/g, ' ').replace(/\s+/g, ' ').trim();
  s = s.replace(/^(paris|lyon|marseille)\b.*$/i, '$1');
  if (!s) return null;
  return s === s.toUpperCase() || s === s.toLowerCase() ? titleCase(s) : s;
}

export function contractOf(type) {
  const s = String(type ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (!s) return null;
  if (/apprenti|alternan|professionnalisation/.test(s)) return 'Alternance';
  if (/\bstage|\bintern(ship)?\b/.test(s)) return 'Stage';
  if (/\bcdi\b|indetermine|permanent/.test(s)) return 'CDI';
  if (/\bcdd\b|determine/.test(s)) return 'CDD';
  if (/interim|temporaire|\bmis\b/.test(s)) return 'Intérim';
  if (/freelance|independant|liberal|portage/.test(s)) return 'Freelance';
  return 'Autre';
}

const dateOf = (r) => String(r.published_at ?? r.discovered_at ?? '');
const az = new Intl.Collator('fr', { sensitivity: 'base', numeric: true }).compare;
const lastEmpty = (a, b) => (!a && !b ? 0 : !a ? 1 : !b ? -1 : az(a, b));
const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1) || b.id - a.id;
const ORDER = {
  recentes: (a, b) => dateOf(b).slice(0, 10).localeCompare(dateOf(a).slice(0, 10)) || byScore(a, b),
  score: byScore,
  entreprise: (a, b) => lastEmpty(a.company, b.company) || byScore(a, b),
  lieu: (a, b) => lastEmpty(a.place, b.place) || byScore(a, b),
};
const tally = (rows, of) => { const m = new Map(); for (const r of rows) { const k = of(r); if (k) m.set(k, (m.get(k) ?? 0) + 1); } return m; };

/**
 * Filtres venus de l'adresse. Une valeur inconnue est ignorée. `status` : ancien filtre par statut, encore accepté dans les liens enregistrés.
 * La période ne s'applique qu'aux offres à regarder : une offre gardée ou une candidature ne disparaît pas avec le temps.
 */
export function readFilters(query, search, { defaultSort = 'recentes', defaultPeriod } = {}) {
  const list = (v) => [].concat(v ?? []).map(String).filter(Boolean);
  const one = (v) => list(v)[0] ?? '';
  const status = one(query.status);
  const tab = TABS.some((t) => t.id === one(query.onglet)) ? one(query.onglet) : status ? tabOf(status) : 'regarder';
  return {
    tab,
    status,
    tri: SORTS.some((s) => s.id === one(query.tri)) ? one(query.tri) : defaultSort,
    periode: tab === 'regarder' || query.periode ? periodKey(one(query.periode) || defaultPeriod) : null,
    q: one(query.q).trim().slice(0, 100),
    note: /^\d{1,3}$/.test(one(query.note)) && Number(one(query.note)) <= 100 ? Number(one(query.note)) : 0,
    teletravail: one(query.teletravail) === '1',
    contact: one(query.contact) === '1',
    metier: list(query.metier).filter((id) => (search?.targets ?? []).some((t) => t.id === id)),
    lieu: one(query.lieu),
    contrat: CONTRACTS.includes(one(query.contrat)) ? one(query.contrat) : '',
    origine: list(query.origine).filter((k) => ORIGINS.some((o) => o.key === k)),
  };
}

/** @returns {{rows: object[], counts: Record<string, number>, places: [string, number][], contracts: [string, number][], origins: [string, number][], fresh: number}} */
/** L'annonce donne une adresse ou un téléphone : on peut écrire ou appeler sans passer par le site d'emploi. */
const hasDirect = (row) => { const c = adContacts(row); return c.emails.some(usableEmail) || c.phones.length > 0; };

export function listOffers(db, search, f, { now = Date.now() } = {}) {
  // le texte des annonces n'est lu que pour une recherche par mots
  const words = plain(f.q).split(/\s+/).filter(Boolean);
  const raw = db.prepare(`SELECT j.id, j.title, j.company, j.location, j.contract_type, j.remote, j.description, j.contact_email, j.source, j.published_at, j.discovered_at, COALESCE(j.match_score, a.match_score) AS score, a.status, a.kept_at
    FROM job_offers j JOIN applications a ON a.job_id = j.id`).all().filter((r) => !hiddenByTargetChoice(r, r.status, search));
  const hours = hoursOf(f.tab === 'regarder' ? f.periode : undefined);
  const counts = Object.fromEntries(TABS.map((t) => [t.id, 0]));
  const mine = [];
  for (const r of raw) {
    const tab = tabOf(r.status, r.kept_at);
    if (tab === 'regarder' && !inPeriod(r, hours, now)) continue;
    counts[tab] += 1;
    if (tab === f.tab) mine.push(r);
  }
  let rows = f.periode && f.tab !== 'regarder' ? mine.filter((r) => inPeriod(r, hoursOf(f.periode), now)) : mine;
  if (f.status) rows = rows.filter((r) => r.status === f.status);
  for (const r of rows) { r.place = placeOf(r.location); r.contract = contractOf(r.contract_type); r.origin = originOf(r.source); }
  const top = (m) => [...m].sort((a, b) => b[1] - a[1] || az(a[0], b[0]));
  const places = top(tally(rows, (r) => r.place)).slice(0, 40);
  const contracts = top(tally(rows, (r) => r.contract));
  const origins = top(tally(rows, (r) => r.origin));
  if (f.metier.length) rows = filterByPrimaryTarget(rows, f.metier, search);
  if (f.lieu) rows = rows.filter((r) => r.place === f.lieu);
  if (f.contrat) rows = rows.filter((r) => r.contract === f.contrat);
  if (f.origine.length) rows = rows.filter((r) => f.origine.includes(r.origin));
  const remotes = rows.filter((r) => hasRemote(r.remote)).length;
  if (f.teletravail) rows = rows.filter((r) => hasRemote(r.remote));
  const reachable = rows.filter(hasDirect).length;
  if (f.contact) rows = rows.filter(hasDirect);
  if (f.note) rows = rows.filter((r) => (r.score ?? -1) >= f.note);
  if (words.length) rows = rows.filter((r) => { const text = plain([r.title, r.company, r.location, r.contract_type, r.description].join(' ')); return words.every((w) => text.includes(w)); });
  return { rows: rows.sort(ORDER[f.tri] ?? ORDER.recentes), counts, places, contracts, origins, remotes, reachable, fresh: rows.filter((r) => isNew(r, now)).length };
}

/** Garder une offre pour plus tard, ou la remettre avec les autres. Rien d'autre ne change : ni statut, ni texte, ni approbation. */
export function setKept(db, jobId, on, at = new Date().toISOString()) {
  return db.prepare("UPDATE applications SET kept_at = ? WHERE job_id = ? AND status IN ('DISCOVERED','REVIEW')").run(on ? at : null, jobId).changes > 0;
}

/** Accueil : les offres à regarder en premier (récentes d'abord, puis la meilleure note), leur nombre et celles du jour. */
export function homeOffers(db, search, { limit = 10, now = Date.now() } = {}) {
  let href = '/all?periode=7j';
  let list = listOffers(db, search, readFilters({ tri: 'score' }, search), { now });
  if (!list.rows.length) {
    list = listOffers(db, search, readFilters({ tri: 'score', periode: '30j' }, search), { now });
    if (list.rows.length) href = '/all?periode=30j';
  }
  return { rows: list.rows.slice(0, limit), total: list.rows.length, fresh: list.fresh, href };
}
