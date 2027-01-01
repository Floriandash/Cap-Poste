/**
 * Filtre « publiées depuis » : ne garde que les offres publiées (à défaut : trouvées) depuis moins de N heures.
 * Par défaut : la dernière semaine. Une offre sans date lisible reste visible (on ne cache jamais une offre sur une date inconnue).
 */
export const PERIODS = [
  { key: '24h', label: '24 h', hours: 24 },
  { key: '48h', label: '48 h', hours: 48 },
  { key: '7j', label: '1 semaine', hours: 168 },
  { key: '14j', label: '2 semaines', hours: 336 },
  { key: '30j', label: '1 mois', hours: 720 },
];
export const DEFAULT_PERIOD = '7j';

/** Période choisie d'après le paramètre d'URL ; inconnue ou absente → la période par défaut. */
export const periodOf = (key) => PERIODS.find((p) => p.key === key) ?? PERIODS.find((p) => p.key === DEFAULT_PERIOD);

export function inPeriod(row, hours, now = Date.now()) {
  const d = Date.parse(row.published_at ?? row.discovered_at ?? '');
  if (Number.isNaN(d)) return true;
  return now - d <= hours * 3600_000;
}
