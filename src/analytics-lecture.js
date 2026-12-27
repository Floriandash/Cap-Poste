/**
 * LECTURE DES STATISTIQUES. Les constats sont écrits par des règles, à partir des chiffres calculés (analytics.js). Le commentaire de l'IA est
 * facultatif, demandé d'un clic et conservé : l'IA reçoit les chiffres déjà calculés, jamais la base, et toute phrase contenant un nombre
 * absent de ces chiffres est supprimée.
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { getUi, setUi } from './ui-state.js';
import { canUse } from './llm/util.js';

const fr = (n) => String(n).replace('.', ',');
const s = (n) => (n > 1 ? 's' : '');

/** Constats déterministes, du plus utile au moins utile (cinq au plus). */
export function readings(a) {
  const t = a.totals;
  const out = [];
  if (!t.applications) return out;
  if (a.noResponse[14]) out.push({ text: `${a.noResponse[14]} candidature${s(a.noResponse[14])} sans réponse depuis au moins 14 jours.`, href: '/candidatures?vue=liste&sansReponse=14', action: 'Voir lesquelles' });
  if (t.applications >= 10 && a.mature.applications >= 5 && a.mature.responseRate != null) out.push({ text: `Parmi les ${a.mature.applications} candidatures envoyées il y a au moins 14 jours, ${fr(a.mature.responseRate)} % ont reçu une réponse.` });
  const src = a.bySource.filter((g) => !g.lowSample);
  if (src.length >= 2) {
    const [top] = [...src].sort((x, y) => y.responseRate - x.responseRate || y.applications - x.applications);
    if (top.responses) out.push({ text: `Votre source la plus réactive : ${top.label} (${fr(top.responseRate)} % de réponses sur ${top.applications} candidatures).` });
  }
  if (t.responses >= 5 && a.delay.avgDays != null) out.push({ text: `Une réponse arrive en moyenne après ${fr(a.delay.avgDays)} jours.` });
  if (t.responses >= 5 && t.interviews) out.push({ text: `${t.interviews} entretien${s(t.interviews)} pour ${t.applications} candidatures envoyées.` });
  if (!a.sent.week && t.applications) out.push({ text: 'Aucune candidature envoyée cette semaine.' });
  return out.slice(0, 5);
}

/** Faits transmis à l'IA : uniquement des chiffres déjà calculés, aucun nom d'entreprise ni donnée personnelle. */
export function statFacts(a) {
  const g = (list) => list.slice(0, 5).map((x) => ({ nom: x.label ?? x.key, candidatures: x.applications, taux_reponse: x.responseRate, taux_entretien: x.interviewRate, echantillon_faible: x.lowSample }));
  return {
    totaux: { candidatures_envoyees: a.totals.applications, reponses: a.totals.responses, entretiens: a.totals.interviews, refus: a.totals.rejections, en_attente: a.totals.waiting },
    taux: { reponse_pourcent: a.rates.response, entretien_pourcent: a.rates.interview }, delai_moyen_jours: a.delay.avgDays,
    envoyees: { cette_semaine: a.sent.week, ce_mois: a.sent.month },
    sans_reponse_depuis_au_moins: { sept_jours: a.noResponse[7], quatorze_jours: a.noResponse[14], trente_jours: a.noResponse[30] },
    evolution_mensuelle: a.monthly.map((m) => ({ mois: m.month, envoyees: m.applied, reponses: m.responses, entretiens: m.interviews })),
    par_source: g(a.bySource), par_metier: g(a.byRole), par_secteur: g(a.bySector), prudence: a.cautions,
  };
}
export const factsKey = (facts) => createHash('sha1').update(JSON.stringify(facts)).digest('hex').slice(0, 16);

const NUMBER = /\d+(?:[.,]\d+)?/g;
const WORDS = /(?<![\p{L}])(deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|quinze|vingt|trente|quarante|cinquante|soixante|cent|mille|moitié|tiers|quarts?|doubles?|triples?|dizaines?|vingtaines?|doublé|triplé)(?![\p{L}])/iu;
/** Une phrase n'est gardée que si chacun de ses nombres figure dans les faits (« 7, 14, 30 jours » compris) ; les quantités en toutes lettres sont refusées. */
export function onlyKnownNumbers(line, facts) {
  if (WORDS.test(line)) return false;
  const known = new Set((`${JSON.stringify(facts)} 7 14 30`.match(NUMBER) ?? []).map((n) => Number(n.replace(',', '.'))));
  return (line.match(NUMBER) ?? []).every((n) => known.has(Number(n.replace(',', '.'))));
}

const Comment = z.object({ constats: z.array(z.string()).max(8) });
const KEY = 'analytics-comment';
export const savedComment = (db, a) => {
  const c = getUi(db, KEY, null);
  return c ? { ...c, stale: c.key !== factsKey(statFacts(a)) } : null;
};

/** Demande le commentaire (un seul appel, sur clic) et le conserve. */
export async function commentStats(ctx, a) {
  if (!canUse(ctx.llm, 'stats')) throw new Error('Aucune IA disponible pour cette tâche : les constats calculés restent affichés.');
  if (a.totals.applications < 5) throw new Error('Trop peu de candidatures envoyées pour un commentaire utile (5 au minimum).');
  const facts = statFacts(a);
  const out = await ctx.llm.json({
    system: "Tu commentes les statistiques d'une recherche d'emploi, en français, à la deuxième personne du pluriel. Règles : utilise UNIQUEMENT les chiffres fournis, recopiés tels quels en chiffres ; ne calcule rien (ni somme, ni écart, ni pourcentage) ; n'invente aucune cause ; signale la prudence quand un échantillon est faible ; 3 à 5 constats d'une phrase, concrets et utiles, sans flatterie.",
    content: JSON.stringify(facts), schema: Comment, task: 'stats', fresh: true,
  });
  const lines = out.constats.map((x) => x.replace(/\s+/g, ' ').trim()).filter((x) => x && x.length <= 320 && onlyKnownNumbers(x, facts)).slice(0, 5);
  if (!lines.length) throw new Error('Le commentaire proposé contenait des chiffres absents de vos statistiques : il a été écarté.');
  const saved = { at: new Date().toISOString(), lines, dropped: out.constats.length - lines.length, key: factsKey(facts) };
  setUi(ctx.db, KEY, saved);
  return saved;
}
