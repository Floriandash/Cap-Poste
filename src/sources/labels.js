/** Noms affichés des sources (terminal et tableau de bord). Les clés sont les identifiants techniques. */
export const SOURCE_LABELS = { francetravail: 'France Travail', jobspy: 'JobSpy', feeds: 'Flux RSS', careersite: 'Sites carrière', servicepublic: 'Choisir le service public', emploiterritorial: 'Emploi-Territorial', makesense: 'Jobs That Make Sense', cadremploi: 'Cadremploi', meteojob: 'Meteojob', talent: 'Talent.com', profilculture: 'ProfilCulture', apec: 'APEC', hellowork: 'HelloWork', wttj: 'Welcome to the Jungle', careers: 'Pages carrière' };
export const sourceLabel = (n) => SOURCE_LABELS[n] ?? n;

/**
 * ORIGINE d'une offre (filtre et tri des résultats) : clé stable + libellé, déduites de `job_offers.source` et, pour JobSpy, du site réel
 * (`raw.via`). Une offre venue d'une alerte, d'un flux ou d'un site carrière garde son propre libellé.
 */
/** Candidature spontanée créée par vous : aucune annonce n'existe. Le préfixe « manual: » la protège des nettoyages d'annonces. */
export const SPONTANEOUS = 'manual:spontanee';
export const isSpontaneous = (offer) => offer?.source === SPONTANEOUS;

/** Cadremploi, APEC et Welcome to the Jungle ne sont plus lus : leurs clés restent pour les offres déjà dans votre liste. */
export const ORIGINS = [
  { key: 'francetravail', label: 'France Travail' },
  { key: 'service-public', label: 'Choisir le service public' },
  { key: 'emploi-territorial', label: 'Emploi-Territorial' },
  { key: 'makesense', label: 'Jobs That Make Sense' },
  { key: 'apec', label: 'APEC' },
  { key: 'hellowork', label: 'HelloWork' },
  { key: 'wttj', label: 'Welcome to the Jungle' },
  { key: 'cadremploi', label: 'Cadremploi' },
  { key: 'meteojob', label: 'Meteojob' },
  { key: 'talent', label: 'Talent.com' },
  { key: 'profilculture', label: 'ProfilCulture' },
  { key: 'careers', label: 'Pages carrière d’entreprises' },
  { key: 'jobspy', label: 'JobSpy (Indeed, HelloWork, LinkedIn, Glassdoor)' },
  { key: 'feed', label: 'Flux RSS' },
  { key: 'alertes', label: 'Anciennes alertes e-mail' },
  { key: 'other', label: 'Autres (saisie manuelle…)' },
];
/** Origine affichée et filtrée : chaque agrégateur a sa clé ; JobSpy regroupe ses sites (le site réel reste sur la carte) ; tout flux RSS → « Flux RSS ». */
export function originOf(source, raw) {
  const s = String(source ?? '');
  if (s === 'jobspy') return 'jobspy';
  if (s.startsWith('feed:')) return 'feed';
  if (s.startsWith('alert:')) return 'alertes';
  return ORIGINS.some((o) => o.key === s) ? s : 'other';
}
const ALERT_SITES = { linkedin: 'LinkedIn', wttj: 'Welcome to the Jungle', hellowork: 'HelloWork', apec: 'APEC', indeed: 'Indeed', jobboard: 'site d’emploi' };
/** Site d'origine d'une alerte e-mail (`alert:linkedin` → « LinkedIn »), null pour une autre source. */
export const alertSiteOf = (source) => (String(source ?? '').startsWith('alert:') ? ALERT_SITES[String(source).slice(6)] ?? String(source).slice(6) : null);
/** Site réel d'une offre JobSpy (Indeed, LinkedIn…), pour l'étiquette de la carte. */
export function jobspySiteOf(raw) {
  const via = typeof raw === 'string' ? safeParse(raw)?.via : raw?.via;
  return via ? String(via) : null;
}
const SITES = [['linkedin.', 'LinkedIn'], ['indeed.', 'Indeed'], ['hellowork.', 'HelloWork'], ['francetravail.', 'France Travail'], ['pole-emploi.', 'France Travail'], ['welcometothejungle.', 'Welcome to the Jungle'], ['apec.', 'APEC'], ['meteojob.', 'Meteojob'], ['talent.com', 'Talent.com'], ['profilculture.', 'ProfilCulture'], ['glassdoor.', 'Glassdoor'], ['choisirleservicepublic.', 'Choisir le service public'], ['emploi-territorial.', 'Emploi-Territorial'], ['jobs.makesense.', 'Jobs That Make Sense'], ['cadremploi.', 'Cadremploi']];
/** Nom du site où s'ouvre un lien, d'après son adresse ; null si le site n'est pas connu. */
export function siteNameOf(url) {
  let host = '';
  try { host = `${new URL(url).hostname}`.replace(/^www\./, ''); } catch { return null; }
  return SITES.find(([k]) => host.startsWith(k) || host.includes(`.${k}`))?.[1] ?? null;
}
export const originLabel = (key) => ORIGINS.find((o) => o.key === key)?.label ?? key;
function safeParse(t) {
  try {
    return JSON.parse(t);
  } catch {
    return null;
  }
}
