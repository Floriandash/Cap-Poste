import { cspDomainsForTargets } from './sources/site-filters.js';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Configuration de recherche en COUCHES (la dernière gagne) :
 *   1. config/search.json            — défauts versionnés, sans donnée personnelle ;
 *   2. data/search.local.json        — vos réglages (écrits par la page « Réglages »), jamais commités ;
 *   3. variables d'environnement     — MAX_DISTANCE_KM, HOME_CITY, INCLUDE_REMOTE, UNKNOWN_LOCATION, SEARCH_TARGETS, MAX_AGE_DAYS.
 * Les objets sont fusionnés en profondeur, les tableaux sont remplacés.
 */
/** Âge maximal des offres en heures : la période exacte si elle est définie, sinon les jours (30 par défaut). Source unique pour toutes les sources. */
export const maxAgeHoursOf = (search) => search?.maxAgeHours ?? (search?.maxAgeDays ?? 30) * 24;

/** Nombre maximal de métiers recherchés à la fois. */
export const MAX_TARGETS = 5;

/** Anciennes adresses RSS remplacées par les agrégateurs « Choisir le service public » et « Emploi-Territorial ». */
const RETIRED_FEED = /place-ep-recrute\.talent-soft\.com|emploi-territorial\.fr\/rss/i;

/**
 * Âge maximal (jours) d'UNE source : son réglage avancé (`sources.<clé>.maxAgeDays`) s'il existe, sinon le réglage global
 * « Contrats et ancienneté » (15 jours par défaut). Un seul endroit de vérité pour toutes les sources.
 */
export function ageDaysFor(search, key) {
  const own = Number(search?.sources?.[key]?.maxAgeDays);
  if (own > 0) return own;
  return SCRAPER_KEYS.includes(key) ? SCRAPER_DEFAULT_AGE_DAYS : Math.round(maxAgeHoursOf(search) / 24);
}

/** Réglage de recherche vu par UNE source (âge propre si défini, sinon le global). */
export function searchForSource(search, key) {
  const days = ageDaysFor(search, key);
  return { ...search, maxAgeDays: days, maxAgeHours: days * 24 };
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
export function deepMerge(a, b) {
  if (!isObj(a) || !isObj(b)) return b === undefined ? a : b;
  const out = { ...a };
  for (const [k, v] of Object.entries(b)) out[k] = k in a ? deepMerge(a[k], v) : v;
  return out;
}

const readJson = (file) => (file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {});

export function applyEnvOverrides(raw, env = process.env) {
  const out = structuredClone(raw);
  out.location ??= {};
  if (env.MAX_DISTANCE_KM !== undefined && env.MAX_DISTANCE_KM !== '') out.location.maxDistanceKm = /^(none|aucune|illimit)/i.test(env.MAX_DISTANCE_KM) ? null : Number(env.MAX_DISTANCE_KM);
  if (env.HOME_CITY) out.location.home = env.HOME_CITY;
  if (env.INCLUDE_REMOTE !== undefined && env.INCLUDE_REMOTE !== '') out.location.includeRemote = /^(1|true|yes|oui)$/i.test(env.INCLUDE_REMOTE);
  if (env.UNKNOWN_LOCATION) out.location.unknownLocation = env.UNKNOWN_LOCATION;
  if (env.MAX_AGE_DAYS) {
    out.maxAgeDays = Number(env.MAX_AGE_DAYS);
    delete out.maxAgeHours; // le .env l'emporte, y compris sur une période en heures
  }
  if (env.SEARCH_TARGETS) {
    const ids = new Set(env.SEARCH_TARGETS.split(',').map((x) => x.trim()).filter(Boolean));
    out.targets = (out.targets ?? []).map((t) => ({ ...t, enabled: ids.has(t.id) }));
  }
  return out;
}

/**
 * Vue normalisée : conserve les champs historiques lus par le reste du code
 * (targetTitles, searchKeywords, excludeTitleKeywords, contractTypes, locations, departments, maxAgeDays, careerSites)
 * et ajoute `targets` (actives), `location` (politique de lieu) et `sources`.
 */
/**
 * Intitulés d'un métier : un seul champ. Les anciens « mots-clés » (qui doublaient les intitulés) sont fusionnés dedans.
 * Le titre de l'offre est ce qui compte ; l'intitulé suffit à reconnaître le métier.
 */
export const targetTitlesOf = (t) => {
  const seen = new Set();
  return [...(t?.titles ?? []), ...(t?.keywords ?? [])].map((x) => String(x).trim()).filter((x) => {
    const key = x.toLowerCase();
    if (!x || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

export function normalizeSearch(raw) {
  const targets = (raw.targets ?? []).filter((t) => t.enabled !== false).map(({ keywords, ...t }) => ({ ...t, titles: targetTitlesOf({ titles: t.titles, keywords }) }));
  // rétro-compatibilité : ancien format à plat (targetTitles / searchKeywords)
  const legacyTitles = raw.targetTitles ?? [];
  const legacyKeywords = raw.searchKeywords ?? [];
  const location = { home: 'Paris', maxDistanceKm: null, departments: [], includeRemote: true, unknownLocation: 'keep', places: raw.locations ?? [], ...(raw.location ?? {}) };
  location.departments = [...new Set((location.departments ?? []).map((d) => String(d).toUpperCase()))];
  const places = location.places ?? [];
  const departments = [...new Set([...(raw.departments ?? []), ...places.filter((p) => /^\d{5}$/.test(p.insee) && p.insee !== '75056').map((p) => p.insee.slice(0, 2)), ...(places.some((p) => p.insee === '75056') ? ['75'] : [])])];
  // « Choisir le service public » et « Emploi-Territorial » ne sont plus des flux RSS : ce sont des agrégateurs à part (scrapers)
  const sources = { ...(raw.sources ?? {}) };
  if (Array.isArray(sources.feeds)) sources.feeds = sources.feeds.filter((f) => !RETIRED_FEED.test(String(f?.url ?? '')));
  return {
    ...raw,
    targets,
    targetTitles: [...new Set([...legacyTitles, ...targets.flatMap((t) => t.titles ?? [])])],
    searchKeywords: [...new Set([...legacyKeywords, ...targets.flatMap((t) => t.titles)])],
    excludeTitleKeywords: raw.excludeTitleKeywords ?? [],
    // ciblage : strict (intitulé), normal (intitulé ou début de description), large (aucun filtre)
    relevance: ['strict', 'normal', 'broad'].includes(raw.relevance) ? raw.relevance : 'normal',
    // mode de recherche : fast (faible), balanced (équilibré), expert (illimité, défaut) — voir search-modes.js
    mode: 'expert', // toujours illimitée : pas de choix de mode (les recherches ciblent les métiers cochés)
    contractTypes: raw.contractTypes ?? ['CDI', 'CDD'],
    maxAgeDays: raw.maxAgeDays ?? 30,
    // période exacte en heures (24 h, 48 h…) ; sinon dérivée des jours
    maxAgeHours: raw.maxAgeHours ?? (raw.maxAgeDays ?? 30) * 24,
    location,
    locations: places, // compat : paliers de priorité des lieux
    departments,
    sources,
    careerSites: sources.careerSites ?? raw.careerSites ?? [],
  };
}

export function loadSearchConfig({ basePath, localPath, env = process.env }) {
  const merged = deepMerge(readJson(basePath), readJson(localPath));
  return normalizeSearch(applyEnvOverrides(merged, env));
}

// ── Réglages modifiables depuis l'interface ───────────────────────────────────────────────────────────────────
const lines = z.array(z.string().trim().min(1).max(80)).max(40);
export const SettingsSchema = z.object({
  location: z
    .object({
      home: z.string().trim().min(2).max(80).optional(),
      maxDistanceKm: z.number().int().min(1).max(1000).nullable().optional(),
      departments: z.array(z.string().regex(/^(\d{2}|2[AB])$/)).max(101).optional(),
      includeRemote: z.boolean().optional(),
      unknownLocation: z.enum(['keep', 'drop']).optional(),
      homeLat: z.number().min(-90).max(90).optional(),
      homeLon: z.number().min(-180).max(180).optional(),
    })
    .optional(),
  contractTypes: z.array(z.enum(['CDI', 'CDD', 'INTERIM', 'FREELANCE'])).min(1).optional(),
  maxAgeDays: z.number().int().min(1).max(90).optional(),
  dailyGoal: z.number().int().min(1).max(100).optional(), // objectif de candidatures par jour (tableau de bord)
  maxAgeHours: z.number().int().min(1).max(2160).optional(),
  relevance: z.enum(['strict', 'normal', 'broad']).optional(),
  mode: z.enum(['fast', 'balanced', 'expert']).optional(),
  feeds: z.array(z.object({ name: z.string().trim().min(1).max(60), url: z.string().url().max(500), enabled: z.boolean().optional(), company: z.string().max(80).optional(), location: z.string().max(80).optional() })).max(30).optional(),
  removeTargets: z.array(z.string()).optional(),
  excludeTitleKeywords: lines.optional(),
  targets: z.array(z.object({ id: z.string().min(1).max(40), label: z.string().trim().min(1).max(60).optional(), enabled: z.boolean().optional(), titles: lines.optional(), keywords: lines.optional() })).optional(), // keywords : ancien champ, fusionné dans titles
  sources: z.record(z.string(), z.object({ enabled: z.boolean().optional() }).passthrough()).optional(),
});

/** Valide puis fusionne un patch de réglages dans data/search.local.json (les cibles sont fusionnées par id). */
export function saveLocalSettings({ localPath, basePath }, patch) {
  const p = SettingsSchema.parse(patch);
  const current = readJson(localPath);
  const base = readJson(basePath);
  const next = deepMerge(current, { ...p, targets: undefined, feeds: undefined, removeTargets: undefined });
  if (p.feeds) {
    next.sources = { ...(next.sources ?? {}), feeds: p.feeds };
  }
  if (p.targets || p.removeTargets?.length) {
    const baseTargets = base.targets ?? [];
    const cur = new Map((current.targets ?? baseTargets).map((t) => [t.id, t]));
    for (const t of baseTargets) if (!cur.has(t.id)) cur.set(t.id, t);
    for (const t of p.targets ?? []) {
      // un métier peut être CRÉÉ (avec un libellé) ; sinon l'identifiant doit exister
      if (!cur.has(t.id) && !baseTargets.some((b) => b.id === t.id) && !t.label) throw new Error(`Cible inconnue : ${t.id}`);
      cur.set(t.id, { ...(cur.get(t.id) ?? {}), ...Object.fromEntries(Object.entries(t).filter(([, v]) => v !== undefined)) });
    }
    for (const id of p.removeTargets ?? []) if (!baseTargets.some((b) => b.id === id)) cur.delete(id); // seuls vos métiers créés sont supprimables
    next.targets = [...cur.values()];
  }
  // limite : 5 métiers recherchés à la fois (pour en activer un, il faut en désactiver ou supprimer un)
  const effective = new Map((base.targets ?? []).map((t) => [t.id, t]));
  for (const t of next.targets ?? current.targets ?? []) effective.set(t.id, { ...(effective.get(t.id) ?? {}), ...t });
  const enabledCount = [...effective.values()].filter((t) => t.enabled !== false).length;
  if (enabledCount > MAX_TARGETS) throw new Error(`Cinq métiers recherchés au maximum (${enabledCount} activés) : désactivez-en un avant d'en activer un autre.`);
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next;
}

/** Ordre d'affichage des métiers (vos réglages). `ids` : tous les identifiants dans le nouvel ordre. */
export function reorderTargets({ localPath, basePath }, ids) {
  const current = readJson(localPath);
  const base = readJson(basePath);
  const all = new Map([...(base.targets ?? []), ...(current.targets ?? [])].map((t) => [t.id, t]));
  const ordered = ids.filter((id) => all.has(id)).map((id) => ({ ...all.get(id), ...(current.targets ?? []).find((t) => t.id === id) }));
  const rest = [...all.values()].filter((t) => !ids.includes(t.id));
  const next = { ...current, targets: [...ordered, ...rest] };
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  fs.writeFileSync(localPath, JSON.stringify(next, null, 2), { mode: 0o600 });
  return next.targets;
}

/** Agrégateurs lus sur pages publiques : 30 jours par défaut, indépendamment du réglage global. */
export const SCRAPER_KEYS = ['servicepublic', 'emploiterritorial', 'makesense', 'meteojob', 'talent', 'profilculture', 'hellowork', 'careers'];
export const SCRAPER_DEFAULT_AGE_DAYS = 30;

/** Domaines Choisir le service public à lire : ceux des métiers actifs (sinon liste générale). `sources.servicepublic.domains` les remplace si renseigné. */
export function cspDomainsFor(search) {
  const own = search?.sources?.servicepublic?.domains;
  if (Array.isArray(own)) return [...new Set(own.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  return cspDomainsForTargets(search?.targets ?? []);
}
