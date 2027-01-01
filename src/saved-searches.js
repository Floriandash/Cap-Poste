/**
 * RECHERCHES ENREGISTRÉES de la page Offres : des filtres nommés, avec le nombre d'offres arrivées depuis la dernière visite.
 * Rangées dans les préférences (table `state`), sans migration. Aucune recherche n'est lancée : on relit les offres déjà trouvées.
 */
import { ALL_DATES, listOffers, readFilters } from './offers-list.js';
import { getUi, setUi } from './ui-state.js';

const KEY = 'saved-searches';
export const MAX_SAVED = 12;
export class SavedSearchError extends Error {}

/** Les filtres d'une recherche, toujours écrits dans le même ordre (le tri et la page n'en font pas partie). */
export function filterParams(f) {
  const many = (name, list) => [...list].sort().map((x) => [name, x]);
  return new URLSearchParams([
    ...(f.q ? [['q', f.q]] : []), ...(f.note ? [['note', String(f.note)]] : []), ...(f.teletravail ? [['teletravail', '1']] : []), ...(f.contact ? [['contact', '1']] : []),
    ...many('metier', f.metier), ...(f.lieu ? [['lieu', f.lieu]] : []), ...(f.contrat ? [['contrat', f.contrat]] : []), ...many('origine', f.origine),
    ...(f.periode && f.periode !== ALL_DATES ? [['periode', f.periode]] : []),
  ]);
}

/** Y a-t-il de quoi enregistrer ? La période seule ne fait pas une recherche. */
export const hasCriteria = (f) => Boolean(f.q || f.note || f.teletravail || f.contact || f.metier.length || f.lieu || f.contrat || f.origine.length);

const parse = (qs, search) => {
  const p = new URLSearchParams(qs);
  return readFilters(Object.fromEntries([...new Set(p.keys())].map((k) => [k, p.getAll(k)])), search, { defaultPeriod: ALL_DATES });
};

export function listSaved(db) {
  const v = getUi(db, KEY, []);
  return Array.isArray(v) ? v.filter((s) => s && s.id && s.name && typeof s.qs === 'string') : [];
}

/** Enregistre les filtres sous un nom ; les mêmes filtres enregistrés deux fois changent seulement de nom. */
export function saveSearch(db, search, name, qs, now = new Date().toISOString()) {
  const f = parse(qs, search);
  if (!hasCriteria(f)) throw new SavedSearchError('Choisissez d’abord un mot-clé ou un filtre.');
  const title = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!title) throw new SavedSearchError('Donnez un nom à cette recherche.');
  const canon = filterParams(f).toString();
  const all = listSaved(db);
  const same = all.find((s) => s.qs === canon);
  if (!same && all.length >= MAX_SAVED) throw new SavedSearchError(`${MAX_SAVED} recherches au plus : supprimez-en une.`);
  const saved = same ?? { id: Math.max(0, ...all.map((s) => s.id)) + 1, qs: canon, seenAt: now };
  saved.name = title;
  setUi(db, KEY, same ? all : [...all, saved]);
  return saved;
}

export function removeSearch(db, id) {
  setUi(db, KEY, listSaved(db).filter((s) => s.id !== Number(id)));
}

/** La recherche est ouverte : on repart de maintenant. @returns la date de la visite précédente, ou null. */
export function markSeen(db, id, now = new Date().toISOString()) {
  const all = listSaved(db);
  const s = all.find((x) => x.id === Number(id));
  if (!s) return null;
  const before = s.seenAt ?? null;
  s.seenAt = now;
  setUi(db, KEY, all);
  return before;
}

/** Arrivée après cette date ? */
export const foundAfter = (row, since) => Boolean(since) && Date.parse(row.discovered_at ?? '') > Date.parse(since);

/** Chaque recherche avec ses offres à regarder arrivées depuis la dernière visite. */
export const savedWithCounts = (db, search) => listSaved(db).map((s) => ({ ...s, fresh: listOffers(db, search, parse(s.qs, search)).rows.filter((r) => foundAfter(r, s.seenAt)).length }));
