import { norm } from './text.js';

/**
 * Départements français : code, nom, préfecture et coordonnées APPROXIMATIVES de la préfecture (≈ 1-3 km).
 * Sert de centroïde départemental et de point de départ pour toute ville qui est une préfecture, sans valeur codée en dur.
 * Une ville qui n'est pas une préfecture se renseigne par latitude / longitude (homeLat / homeLon) dans la configuration.
 */
export const DEPARTMENTS = [
  ['01', 'Ain', 'Bourg-en-Bresse', 46.205, 5.225], ['02', 'Aisne', 'Laon', 49.563, 3.62], ['03', 'Allier', 'Moulins', 46.565, 3.333],
  ['04', 'Alpes-de-Haute-Provence', 'Digne-les-Bains', 44.093, 6.236], ['05', 'Hautes-Alpes', 'Gap', 44.56, 6.079], ['06', 'Alpes-Maritimes', 'Nice', 43.71, 7.262],
  ['07', 'Ardèche', 'Privas', 44.735, 4.598], ['08', 'Ardennes', 'Charleville-Mézières', 49.773, 4.72], ['09', 'Ariège', 'Foix', 42.965, 1.605],
  ['10', 'Aube', 'Troyes', 48.297, 4.074], ['11', 'Aude', 'Carcassonne', 43.213, 2.349], ['12', 'Aveyron', 'Rodez', 44.35, 2.575],
  ['13', 'Bouches-du-Rhône', 'Marseille', 43.296, 5.37], ['14', 'Calvados', 'Caen', 49.182, -0.371], ['15', 'Cantal', 'Aurillac', 44.929, 2.443],
  ['16', 'Charente', 'Angoulême', 45.648, 0.156], ['17', 'Charente-Maritime', 'La Rochelle', 46.16, -1.152], ['18', 'Cher', 'Bourges', 47.081, 2.399],
  ['19', 'Corrèze', 'Tulle', 45.267, 1.771], ['2A', 'Corse-du-Sud', 'Ajaccio', 41.919, 8.738], ['2B', 'Haute-Corse', 'Bastia', 42.703, 9.45],
  ['21', "Côte-d'Or", 'Dijon', 47.322, 5.041], ["22", "Côtes-d'Armor", 'Saint-Brieuc', 48.514, -2.765], ['23', 'Creuse', 'Guéret', 46.17, 1.866],
  ['24', 'Dordogne', 'Périgueux', 45.184, 0.719], ['25', 'Doubs', 'Besançon', 47.238, 6.024], ['26', 'Drôme', 'Valence', 44.933, 4.892],
  ['27', 'Eure', 'Évreux', 49.024, 1.151], ['28', 'Eure-et-Loir', 'Chartres', 48.446, 1.489], ['29', 'Finistère', 'Quimper', 47.996, -4.098],
  ['30', 'Gard', 'Nîmes', 43.837, 4.36], ['31', 'Haute-Garonne', 'Toulouse', 43.605, 1.444], ['32', 'Gers', 'Auch', 43.646, 0.586],
  ['33', 'Gironde', 'Bordeaux', 44.838, -0.579], ['34', 'Hérault', 'Montpellier', 43.611, 3.877], ['35', 'Ille-et-Vilaine', 'Rennes', 48.112, -1.68],
  ['36', 'Indre', 'Châteauroux', 46.811, 1.691], ['37', 'Indre-et-Loire', 'Tours', 47.39, 0.689], ['38', 'Isère', 'Grenoble', 45.188, 5.724],
  ['39', 'Jura', 'Lons-le-Saunier', 46.674, 5.555], ['40', 'Landes', 'Mont-de-Marsan', 43.894, -0.499], ['41', 'Loir-et-Cher', 'Blois', 47.586, 1.336],
  ['42', 'Loire', 'Saint-Étienne', 45.439, 4.387], ['43', 'Haute-Loire', 'Le Puy-en-Velay', 45.043, 3.885], ['44', 'Loire-Atlantique', 'Nantes', 47.218, -1.554],
  ['45', 'Loiret', 'Orléans', 47.902, 1.909], ['46', 'Lot', 'Cahors', 44.447, 1.442], ['47', 'Lot-et-Garonne', 'Agen', 44.203, 0.616],
  ['48', 'Lozère', 'Mende', 44.518, 3.5], ['49', 'Maine-et-Loire', 'Angers', 47.478, -0.563], ['50', 'Manche', 'Saint-Lô', 49.117, -1.083],
  ['51', 'Marne', 'Châlons-en-Champagne', 48.957, 4.363], ['52', 'Haute-Marne', 'Chaumont', 48.11, 5.139], ['53', 'Mayenne', 'Laval', 48.07, -0.77],
  ['54', 'Meurthe-et-Moselle', 'Nancy', 48.692, 6.184], ['55', 'Meuse', 'Bar-le-Duc', 48.773, 5.16], ['56', 'Morbihan', 'Vannes', 47.658, -2.76],
  ['57', 'Moselle', 'Metz', 49.12, 6.176], ['58', 'Nièvre', 'Nevers', 46.99, 3.16], ['59', 'Nord', 'Lille', 50.637, 3.063],
  ['60', 'Oise', 'Beauvais', 49.43, 2.082], ['61', 'Orne', 'Alençon', 48.429, 0.091], ['62', 'Pas-de-Calais', 'Arras', 50.291, 2.778],
  ['63', 'Puy-de-Dôme', 'Clermont-Ferrand', 45.777, 3.087], ['64', 'Pyrénées-Atlantiques', 'Pau', 43.296, -0.37], ['65', 'Hautes-Pyrénées', 'Tarbes', 43.233, 0.078],
  ['66', 'Pyrénées-Orientales', 'Perpignan', 42.698, 2.895], ['67', 'Bas-Rhin', 'Strasbourg', 48.574, 7.752], ['68', 'Haut-Rhin', 'Colmar', 48.079, 7.358],
  ['69', 'Rhône', 'Lyon', 45.764, 4.836], ['70', 'Haute-Saône', 'Vesoul', 47.623, 6.155], ['71', 'Saône-et-Loire', 'Mâcon', 46.307, 4.829],
  ['72', 'Sarthe', 'Le Mans', 48.0, 0.199], ['73', 'Savoie', 'Chambéry', 45.565, 5.918], ['74', 'Haute-Savoie', 'Annecy', 45.899, 6.129],
  ['75', 'Paris', 'Paris', 48.857, 2.352], ['76', 'Seine-Maritime', 'Rouen', 49.443, 1.1], ['77', 'Seine-et-Marne', 'Melun', 48.54, 2.659],
  ['78', 'Yvelines', 'Versailles', 48.804, 2.132], ['79', 'Deux-Sèvres', 'Niort', 46.323, -0.464], ['80', 'Somme', 'Amiens', 49.894, 2.296],
  ['81', 'Tarn', 'Albi', 43.928, 2.148], ['82', 'Tarn-et-Garonne', 'Montauban', 44.018, 1.355], ['83', 'Var', 'Toulon', 43.124, 5.928],
  ['84', 'Vaucluse', 'Avignon', 43.949, 4.806], ['85', 'Vendée', 'La Roche-sur-Yon', 46.67, -1.426], ['86', 'Vienne', 'Poitiers', 46.581, 0.34],
  ['87', 'Haute-Vienne', 'Limoges', 45.833, 1.262], ['88', 'Vosges', 'Épinal', 48.173, 6.45], ['89', 'Yonne', 'Auxerre', 47.798, 3.567],
  ['90', 'Territoire de Belfort', 'Belfort', 47.638, 6.863], ['91', 'Essonne', 'Évry-Courcouronnes', 48.629, 2.442], ['92', 'Hauts-de-Seine', 'Nanterre', 48.892, 2.207],
  ['93', 'Seine-Saint-Denis', 'Bobigny', 48.907, 2.44], ['94', 'Val-de-Marne', 'Créteil', 48.79, 2.455], ['95', "Val-d'Oise", 'Cergy', 49.036, 2.076],
  ['971', 'Guadeloupe', 'Basse-Terre', 16.0, -61.73], ['972', 'Martinique', 'Fort-de-France', 14.61, -61.07], ['973', 'Guyane', 'Cayenne', 4.93, -52.33],
  ['974', 'La Réunion', 'Saint-Denis', -20.88, 55.45], ['976', 'Mayotte', 'Mamoudzou', -12.78, 45.23],
].map(([code, name, prefecture, lat, lon]) => ({ code, name, prefecture, lat, lon }));

const BY_CODE = new Map(DEPARTMENTS.map((d) => [d.code, d]));
const BY_NAME = new Map(DEPARTMENTS.map((d) => [norm(d.name), d]));
const BY_PREF = new Map(DEPARTMENTS.map((d) => [norm(d.prefecture), d]));

export const departmentByCode = (code) => BY_CODE.get(String(code ?? '').toUpperCase()) ?? null;

/** « Hauts-de-Seine » → 92 (libellés des sites qui n'affichent pas le numéro). */
export function departmentCodeByName(label) {
  const n = norm(String(label ?? '')).trim();
  if (!n) return null;
  return BY_NAME.get(n)?.code ?? null;
}

/** Préfecture reconnue dans un libellé de ville (« Montpellier », « Montpellier (34) »…). */
export function findPrefecture(label) {
  const n = norm(String(label ?? '')).replace(/\b\d{2,3}[ab]?\b/g, ' ').replace(/\s+/g, ' ').trim();
  return n ? BY_PREF.get(n) ?? null : null;
}

/** Distance à vol d'oiseau (km). */
export function kmBetween(a, b) {
  const rad = (d) => (d * Math.PI) / 180;
  const h = Math.sin(rad(b.lat - a.lat) / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon - a.lon) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

/**
 * Départements à consulter pour un rayon autour d'un point : ceux dont la préfecture est à moins de `km + margin`.
 * Sert à lire les listes par département et à signaler la zone ; le filtre fin reste la distance par commune.
 */
export function departmentsWithin(point, km, margin = 30) {
  if (!point || typeof point.lat !== 'number') return [];
  return DEPARTMENTS.filter((d) => kmBetween(point, d) <= km + margin).map((d) => d.code);
}
