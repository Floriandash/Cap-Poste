import { norm } from './text.js';
import { DEPARTMENTS, departmentCodeByName, findPrefecture } from './departments.js';

/** Coordonnées approximatives (centre-ville) des communes reconnues sans géocodage. */
export const COMMUNES = {
  puteaux: { name: 'Puteaux', insee: '92062', lat: 48.8847, lon: 2.2386 },
  'la defense': { name: 'La Défense', insee: '92062', lat: 48.8919, lon: 2.2362 },
  courbevoie: { name: 'Courbevoie', insee: '92026', lat: 48.8967, lon: 2.2564 },
  nanterre: { name: 'Nanterre', insee: '92050', lat: 48.8924, lon: 2.2071 },
  suresnes: { name: 'Suresnes', insee: '92073', lat: 48.8715, lon: 2.2292 },
  'neuilly-sur-seine': { name: 'Neuilly-sur-Seine', insee: '92051', lat: 48.8848, lon: 2.2686 },
  'levallois-perret': { name: 'Levallois-Perret', insee: '92044', lat: 48.8938, lon: 2.2877 },
  'rueil-malmaison': { name: 'Rueil-Malmaison', insee: '92063', lat: 48.8765, lon: 2.1897 },
  colombes: { name: 'Colombes', insee: '92025', lat: 48.9226, lon: 2.254 },
  'la garenne-colombes': { name: 'La Garenne-Colombes', insee: '92035', lat: 48.9068, lon: 2.2459 },
  bois_colombes: { name: 'Bois-Colombes', insee: '92009', lat: 48.9195, lon: 2.2689 },
  paris: { name: 'Paris', insee: '75056', lat: 48.8566, lon: 2.3522 },
  'boulogne-billancourt': { name: 'Boulogne-Billancourt', insee: '92012', lat: 48.8352, lon: 2.241 },
  'issy-les-moulineaux': { name: 'Issy-les-Moulineaux', insee: '92040', lat: 48.8245, lon: 2.273 },
  'saint-cloud': { name: 'Saint-Cloud', insee: '92064', lat: 48.845, lon: 2.203 },
  clichy: { name: 'Clichy', insee: '92024', lat: 48.904, lon: 2.3057 },
  asnieres: { name: 'Asnières-sur-Seine', insee: '92004', lat: 48.915, lon: 2.288 },
  gennevilliers: { name: 'Gennevilliers', insee: '92036', lat: 48.933, lon: 2.294 },
  'saint-denis': { name: 'Saint-Denis', insee: '93066', lat: 48.9362, lon: 2.3574 },
  montrouge: { name: 'Montrouge', insee: '92049', lat: 48.8161, lon: 2.3199 },
  malakoff: { name: 'Malakoff', insee: '92046', lat: 48.8199, lon: 2.2989 },
  vanves: { name: 'Vanves', insee: '92075', lat: 48.8203, lon: 2.2903 },
  meudon: { name: 'Meudon', insee: '92048', lat: 48.8138, lon: 2.2354 },
  sevres: { name: 'Sèvres', insee: '92072', lat: 48.8236, lon: 2.2105 },
  'saint-ouen': { name: 'Saint-Ouen-sur-Seine', insee: '93070', lat: 48.9117, lon: 2.3334 },
  aubervilliers: { name: 'Aubervilliers', insee: '93001', lat: 48.9146, lon: 2.3825 },
  pantin: { name: 'Pantin', insee: '93055', lat: 48.8944, lon: 2.4097 },
  montreuil: { name: 'Montreuil', insee: '93048', lat: 48.8638, lon: 2.4485 },
  vincennes: { name: 'Vincennes', insee: '94080', lat: 48.8476, lon: 2.4394 },
  'ivry-sur-seine': { name: 'Ivry-sur-Seine', insee: '94041', lat: 48.8131, lon: 2.3847 },
  'creteil': { name: 'Créteil', insee: '94028', lat: 48.7904, lon: 2.4556 },
  antony: { name: 'Antony', insee: '92002', lat: 48.7538, lon: 2.2988 },
  clamart: { name: 'Clamart', insee: '92023', lat: 48.8009, lon: 2.2627 },
  nanterre_prefecture: { name: 'Nanterre', insee: '92050', lat: 48.8924, lon: 2.2071 },
  'le plessis-robinson': { name: 'Le Plessis-Robinson', insee: '92060', lat: 48.7803, lon: 2.2644 },
  'chatillon': { name: 'Châtillon', insee: '92020', lat: 48.8044, lon: 2.2905 },
  // communes des Hauts-de-Seine absentes jusqu'ici (sans elles, la distance était estimée au centre du département : trop imprécis)
  chatenay_malabry: { name: 'Châtenay-Malabry', insee: '92019', lat: 48.7650, lon: 2.2650 },
  bagneux: { name: 'Bagneux', insee: '92007', lat: 48.7934, lon: 2.3085 },
  fontenay_aux_roses: { name: 'Fontenay-aux-Roses', insee: '92032', lat: 48.7929, lon: 2.2913 },
  sceaux: { name: 'Sceaux', insee: '92071', lat: 48.7770, lon: 2.2930 },
  bourg_la_reine: { name: 'Bourg-la-Reine', insee: '92014', lat: 48.7800, lon: 2.3170 },
  chaville: { name: 'Chaville', insee: '92022', lat: 48.8175, lon: 2.2030 },
  ville_d_avray: { name: "Ville-d'Avray", insee: '92077', lat: 48.8245, lon: 2.1850 },
  marnes_la_coquette: { name: 'Marnes-la-Coquette', insee: '92046', lat: 48.8330, lon: 2.1730 },
  villeneuve_la_garenne: { name: 'Villeneuve-la-Garenne', insee: '92078', lat: 48.9390, lon: 2.3290 },
  'garches': { name: 'Garches', insee: '92033', lat: 48.8426, lon: 2.1888 },
  'vaucresson': { name: 'Vaucresson', insee: '92076', lat: 48.8399, lon: 2.1597 },
  'saint-germain-en-laye': { name: 'Saint-Germain-en-Laye', insee: '78551', lat: 48.8987, lon: 2.0937 },
  'cergy': { name: 'Cergy', insee: '95127', lat: 49.0364, lon: 2.0763 },
  'roissy': { name: 'Roissy-en-France', insee: '95527', lat: 49.0097, lon: 2.5479 },
  'marne-la-vallee': { name: 'Marne-la-Vallée', insee: '77083', lat: 48.8412, lon: 2.7826 },
  lyon: { name: 'Lyon', insee: '69123', lat: 45.764, lon: 4.8357 },
  marseille: { name: 'Marseille', insee: '13055', lat: 43.2965, lon: 5.3698 },
  lille: { name: 'Lille', insee: '59350', lat: 50.6292, lon: 3.0573 },
  nantes: { name: 'Nantes', insee: '44109', lat: 47.2184, lon: -1.5536 },
  bordeaux: { name: 'Bordeaux', insee: '33063', lat: 44.8378, lon: -0.5792 },
  toulouse: { name: 'Toulouse', insee: '31555', lat: 43.6047, lon: 1.4442 },
  nice: { name: 'Nice', insee: '06088', lat: 43.7102, lon: 7.262 },
  strasbourg: { name: 'Strasbourg', insee: '67482', lat: 48.5734, lon: 7.7521 },
  rennes: { name: 'Rennes', insee: '35238', lat: 48.1173, lon: -1.6778 },
  versailles: { name: 'Versailles', insee: '78646', lat: 48.8049, lon: 2.1204 },
};

/** Centroïdes départementaux (préfectures, approximatifs) : dernier recours quand ni coordonnées ni commune connue. */
export const DEPT_CENTROIDS = Object.fromEntries(DEPARTMENTS.map((d) => [d.code, [d.lat, d.lon]]));

export function haversineKm(a, b) {
  const R = 6371;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Retrouve une commune connue dans un libellé du type « 92 - NANTERRE » ou « Paris 8e (75) ». */
const PARIS_ARR = {
  1: { lat: 48.8625, lon: 2.3365 }, 2: { lat: 48.8680, lon: 2.3434 }, 3: { lat: 48.8630, lon: 2.3600 }, 4: { lat: 48.8540, lon: 2.3576 },
  5: { lat: 48.8446, lon: 2.3499 }, 6: { lat: 48.8496, lon: 2.3327 }, 7: { lat: 48.8566, lon: 2.3125 }, 8: { lat: 48.8736, lon: 2.3117 },
  9: { lat: 48.8767, lon: 2.3394 }, 10: { lat: 48.8757, lon: 2.3600 }, 11: { lat: 48.8590, lon: 2.3796 }, 12: { lat: 48.8376, lon: 2.4256 },
  13: { lat: 48.8322, lon: 2.3561 }, 14: { lat: 48.8331, lon: 2.3264 }, 15: { lat: 48.8417, lon: 2.2998 }, 16: { lat: 48.8634, lon: 2.2764 },
  17: { lat: 48.8871, lon: 2.3097 }, 18: { lat: 48.8925, lon: 2.3444 }, 19: { lat: 48.8828, lon: 2.3822 }, 20: { lat: 48.8639, lon: 2.3988 },
};

export function findCommune(label) {
  // « Deux-Sèvres » n'est pas la commune de Sèvres (92)
  const n = norm(label).replace(/\./g, '').replace(/deux[- ]sevres/g, 'deux-sv');
  if (!n) return null;
  // arrondissements de Paris : centre approximatif de chaque arrondissement (± 0,5 km)
  const arr = n.match(/\bparis (\d{1,2})(?:er|e)?\b/); // « Paris 1er », « Paris 16e », « Paris 16 »
  if (arr && PARIS_ARR[arr[1]]) return { name: 'Paris', insee: `751${arr[1].padStart(2, '0')}`, ...PARIS_ARR[arr[1]], score: 80 };
  if (/\bla defense\b|\bdefense\b/.test(n)) return COMMUNES['la defense'];
  const keys = Object.keys(COMMUNES).filter((k) => k !== 'bois_colombes').sort((a, b) => b.length - a.length);
  for (const k of keys) {
    const kn = norm(k);
    if (new RegExp(`(^|\\s)${kn.replace(/[-]/g, '[- ]?')}(\\s|$)`).test(n.replace(/-/g, ' '))) {
      if (k === 'clichy' && /clichy sous bois/.test(n)) continue; // commune du 93, pas Clichy (92)
      return COMMUNES[k];
    }
  }
  if (/bois[- ]colombes/.test(n)) return COMMUNES.bois_colombes;
  return null;
}

export function departmentOf(label, insee) {
  if (insee && /^\d{5}$/.test(insee)) return insee.slice(0, 2);
  const dom = String(label ?? '').match(/\((97[1-6])\)/); // départements d'outre-mer : « (974) »
  if (dom) return dom[1];
  const m = String(label ?? '').match(/\b(\d{2})\s*[-–(]|\((\d{2})\)|\b(75|92|93|94|78|91|95|77)\d{3}\b/);
  if (m) return m[1] || m[2] || m[3];
  // libellé de département en toutes lettres (« Hauts-de-Seine », « Hérault »…)
  // abréviations des sites (« Alpes-de-Hte-Provence », « Hte-Garonne ») : on les développe avant comparaison
  const n = norm(String(label ?? '')).replace(/\bhte(s?)\b/g, 'haute$1');
  // le nom le PLUS LONG d'abord : « Val-de-Marne » doit l'emporter sur « Marne » (51), « Seine-et-Marne » sur « Marne »
  const hit = n && [...DEPARTMENTS].sort((a, b) => norm(b.name).length - norm(a.name).length).find((d) => new RegExp(`(^|\\s)${norm(d.name).replace(/[-']/g, '[-\' ]?')}(\\s|$)`).test(n));
  return hit ? hit.code : departmentCodeByName(label);
}

/**
 * Score de localisation 0-100 : selon la distance à votre ville de départ, rapportée à votre distance maximale.
 */
export function locationScore({ location, insee, latitude, longitude, remote }, policy = null) {
  const home = resolveHome(policy);
  const d = home ? offerDistanceKm({ location, insee, latitude, longitude }, home) : null;
  const commune = findCommune(location)?.name ?? null;
  const base = d
    ? { score: distanceScore(d.km, policy?.maxDistanceKm), detail: `~${Math.round(d.km)} km de ${home.name}${d.approx ? ' (approx.)' : ''}`, commune }
    : { score: 40, detail: location ? `${location} (distance inconnue)` : 'lieu inconnu', commune };
  if (policy?.includeRemote !== false && fullRemote(remote)) return { score: Math.max(base.score, 85), detail: `${base.detail} · télétravail complet`, commune };
  return base;
}

const toRad = (d) => (d * Math.PI) / 180;

/** Point de départ de la recherche : commune connue (ou latitude/longitude explicites dans la config). */
export function resolveHome(policy) {
  if (policy && typeof policy.homeLat === 'number' && typeof policy.homeLon === 'number') return { name: policy.home ?? 'Domicile', insee: policy.homeInsee ?? null, lat: policy.homeLat, lon: policy.homeLon };
  const c = findCommune(policy?.home ?? 'Paris');
  if (c) return { name: c.name, insee: c.insee, lat: c.lat, lon: c.lon };
  // ville non listée : préfecture reconnue (Montpellier, Lille…) ; sinon il faut homeLat / homeLon
  const p = findPrefecture(policy?.home);
  return p ? { name: p.prefecture, insee: null, lat: p.lat, lon: p.lon } : null;
}

/**
 * Distance à vol d'oiseau (km) entre le point de départ et l'offre.
 * Ordre : latitude/longitude fournies par la source → commune connue → centroïde du département (approximatif) → inconnue.
 * @returns {{km:number, approx:boolean, via:string}|null}
 */
export function offerDistanceKm(offer, home) {
  if (!home) return null;
  if (typeof offer.latitude === 'number' && typeof offer.longitude === 'number') return { km: haversineKm(home, { lat: offer.latitude, lon: offer.longitude }), approx: false, via: 'coordonnées' };
  const c = findCommune(offer.location) ?? Object.values(COMMUNES).find((x) => offer.insee && x.insee === offer.insee && !/defense/i.test(x.name));
  // « Paris » sans arrondissement : la partie de Paris la plus proche de vous (et non le centre), lieu approximatif
  if (c?.insee === '75056') return { km: Math.min(...Object.values(PARIS_ARR).map((p) => haversineKm(home, p))), approx: true, via: 'Paris (arrondissement le plus proche)' };
  if (c) return { km: haversineKm(home, c), approx: false, via: `commune ${c.name}` };
  const dep = departmentOf(offer.location, offer.insee);
  if (dep && DEPT_CENTROIDS[dep]) return { km: haversineKm(home, { lat: DEPT_CENTROIDS[dep][0], lon: DEPT_CENTROIDS[dep][1] }), approx: true, via: `département ${dep}` };
  return null;
}

const fullRemote = (remote) => /(total|100|full|complet)/.test(norm(remote ?? '')) && /(teletravail|remote|distance)/.test(norm(remote ?? ''));

/**
 * Filtre de lieu (config.location) : distance maximale, télétravail complet, lieu inconnu.
 * @returns {{ok:boolean, km:number|null, approx:boolean, reason:string|null}}
 */
export function passesLocation(offer, policy) {
  const max = policy?.maxDistanceKm;
  const depts = Array.isArray(policy?.departments) ? policy.departments : [];
  if (policy?.includeRemote !== false && fullRemote(offer.remote) && (depts.length || max != null)) return { ok: true, km: null, approx: false, reason: null };
  // départements choisis (ex. 75 et 92) : l'offre doit être dans l'un d'eux ; sinon elle est écartée (lieu inconnu : selon le réglage)
  if (depts.length) {
    const dep = departmentOf(offer.location, offer.insee);
    if (!dep) return policy.unknownLocation === 'drop' ? { ok: false, km: null, approx: false, reason: 'lieu inconnu (écarté par réglage)' } : { ok: true, km: null, approx: false, reason: null };
    if (!depts.includes(dep)) return { ok: false, km: null, approx: false, reason: `département ${dep} hors de vos départements (${depts.join(', ')})` };
  }
  if (max == null) return { ok: true, km: null, approx: false, reason: null };
  const home = resolveHome(policy);
  if (!home) return { ok: true, km: null, approx: false, reason: null }; // point de départ inconnu : pas de filtre
  const d = offerDistanceKm(offer, home);
  if (!d) return policy.unknownLocation === 'drop' ? { ok: false, km: null, approx: false, reason: 'lieu inconnu (UNKNOWN_LOCATION=drop)' } : { ok: true, km: null, approx: false, reason: null };
  // lieu au niveau du département seul (ex. Emploi-Territorial) : distance approximative, marge de 10 km, offre gardée mais signalée
  const limit = d.approx ? max + 10 : max;
  return d.km <= limit ? { ok: true, km: d.km, approx: d.approx, reason: d.approx ? `lieu approximatif (${d.via})` : null } : { ok: false, km: d.km, approx: d.approx, reason: `à ${Math.round(d.km)} km${d.approx ? ' (approx.)' : ''}, au-delà de ${max} km` };
}

/** Score de lieu relatif à la distance maximale choisie. */
export function distanceScore(km, max) {
  const r = km / (max ?? 30);
  return r <= 0.2 ? 100 : r <= 0.4 ? 90 : r <= 0.6 ? 78 : r <= 0.8 ? 65 : r <= 1 ? 50 : 20;
}
