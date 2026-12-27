/**
 * Fraîcheur d'une annonce : plus elle est récente, plus il faut postuler vite.
 *  - 0 à 7 jours : priorité maximale, à privilégier ;
 *  - 8 à 14 jours : toujours très intéressant, à candidater ;
 *  - 15 à 30 jours : à examiner (annonce encore ouverte ? recrutement en cours ?) ;
 *  - au-delà : ancienne annonce, à vérifier avant de postuler.
 * Date de publication connue uniquement : sans elle, pas de palier (la date de découverte n'est pas la date de publication).
 */
export const FRESHNESS_TIERS = [
  { rank: 0, key: 'maximale', max: 7, label: 'Priorité maximale', action: 'À privilégier', advice: 'Les annonces sont récentes : postulez rapidement si le poste vous correspond. C’est la meilleure habitude à prendre pour éviter que le recrutement avance sans vous.' },
  { rank: 1, key: 'tres-interessant', max: 14, label: 'Toujours très intéressant', action: 'À candidater', advice: 'Une offre publiée il y a deux semaines mérite encore largement une candidature, surtout si la date limite n’est pas dépassée.' },
  { rank: 2, key: 'a-examiner', max: 30, label: 'À examiner', action: 'À examiner', advice: 'Une candidature reste pertinente si l’annonce est toujours active, si le recrutement est en cours et si votre profil correspond bien. Vérifiez la date limite et, si possible, la page carrière de l’employeur.' },
  { rank: 3, key: 'ancienne', max: Infinity, label: 'Ancienne annonce', action: 'À vérifier', advice: 'Vérifiez que l’annonce est encore ouverte avant de postuler.' },
];

/** Palier d'une annonce publiée à `publishedAt` (date ISO ou AAAA-MM-JJ). @returns {{rank,key,label,action,advice,days}|null} */
export function freshnessOf(publishedAt, now = new Date()) {
  if (!publishedAt) return null;
  const t = new Date(publishedAt).getTime();
  if (Number.isNaN(t)) return null;
  const days = Math.max(0, Math.floor((now.getTime() - t) / 86_400_000));
  const tier = FRESHNESS_TIERS.find((x) => days <= x.max);
  return { ...tier, days };
}

/** Ordre de tri : palier d'abord (plus récent en premier), date inconnue en dernier. */
export const freshnessRank = (publishedAt, now = new Date()) => freshnessOf(publishedAt, now)?.rank ?? FRESHNESS_TIERS.length;
