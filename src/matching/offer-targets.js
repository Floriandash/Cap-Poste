import { matchingTargets } from './relevance.js';

/**
 * Métiers recherchés auxquels une offre correspond (un même poste peut relever de plusieurs métiers). Calcul LOCAL, sans IA.
 * Une offre n'est jamais dupliquée : on lui associe simplement la liste de ses métiers.
 * @returns {string[]} identifiants des métiers
 */
export function targetIdsOf(offer, search) {
  if (!search?.targets?.length) return [];
  return matchingTargets({ title: offer.title ?? '', description: offer.description ?? '' }, search).map((m) => m.id);
}

/** Libellés (dans l'ordre de vos réglages) des métiers d'une offre. */
export function targetLabelsOf(offer, search) {
  const ids = targetIdsOf(offer, search);
  return (search?.targets ?? []).filter((t) => ids.includes(t.id)).map((t) => t.label ?? t.id);
}

/** Garde les offres d'au moins un des métiers choisis (vide = toutes). */
export function filterByTargets(items, selected, search, pick = (x) => x) {
  if (!selected?.length) return items;
  return items.filter((x) => targetIdsOf(pick(x), search).some((id) => selected.includes(id)));
}

/**
 * Statistiques par métier (locales) : offres correspondantes, candidatures, envoyées, entretiens/offres.
 * Une offre compte dans chacun de ses métiers ; le total des offres reste celui de la base (pas de doublon).
 */
export function targetStats(db, search) {
  const targets = (search?.targets ?? []).filter((t) => t.enabled !== false);
  const rows = db.prepare('SELECT j.id, j.title, j.description, a.status FROM job_offers j LEFT JOIN applications a ON a.job_id = j.id').all().map((r) => ({ status: r.status, ids: new Set(targetIdsOf(r, search)) }));
  return targets.map((t) => {
    const mine = rows.filter((r) => r.ids.has(t.id));
    const cands = mine.filter((r) => r.status && !['DISCOVERED', 'REVIEW'].includes(r.status));
    return {
      id: t.id,
      label: t.label ?? t.id,
      offers: mine.length,
      applications: cands.length,
      sent: cands.filter((r) => ['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(r.status)).length,
      interviews: cands.filter((r) => ['INTERVIEW', 'OFFER'].includes(r.status)).length,
    };
  });
}

/**
 * Métier PRINCIPAL d'une offre : celui dont l'intitulé correspond, sinon celui placé le plus haut dans vos réglages.
 * Sert à séparer les métiers à l'écran (onglets) : une offre apparaît dans un seul onglet métier, l'onglet « Tous » les garde toutes.
 * @returns {string|null} identifiant du métier, ou null si aucun métier ne correspond
 */
export function primaryTargetIdOf(offer, search) {
  if (!search?.targets?.length) return null;
  const m = matchingTargets({ title: offer.title ?? '', description: offer.description ?? '' }, search);
  if (!m.length) return null;
  // intitulé qui correspond d'abord ; à égalité, le métier placé le plus haut dans VOS réglages (ordre explicable)
  const order = (id) => (search.targets ?? []).findIndex((t) => t.id === id);
  return [...m].sort((a, b) => (Number(b.title) - Number(a.title)) || (order(a.id) - order(b.id)))[0].id;
}

/** Garde les offres dont le métier PRINCIPAL est dans `selected` (vide = toutes). */
export function filterByPrimaryTarget(items, selected, search, pick = (x) => x) {
  if (!selected?.length) return items;
  return items.filter((x) => selected.includes(primaryTargetIdOf(pick(x), search)));
}

/** Nombre d'offres par métier principal (pour les onglets). */
export function countByPrimaryTarget(items, search, pick = (x) => x) {
  const out = {};
  for (const x of items) {
    const id = primaryTargetIdOf(pick(x), search);
    if (id) out[id] = (out[id] ?? 0) + 1;
  }
  return out;
}

/**
 * Métier décoché dans « Métiers & zone » : une offre qui ne correspond QU'À des métiers désactivés n'est plus proposée à candidater
 * (à traiter, recherche, toutes les offres). Ce n'est pas une suppression : une candidature déjà en cours ou envoyée reste suivie.
 */
export function hiddenByTargetChoice(offer, status, search) {
  if (!['DISCOVERED', 'REVIEW', 'READY'].includes(status)) return false;
  const ids = targetIdsOf(offer, search);
  if (!ids.length) return false;
  const enabled = new Set((search?.targets ?? []).filter((t) => t.enabled !== false).map((t) => t.id));
  return !ids.some((id) => enabled.has(id));
}
