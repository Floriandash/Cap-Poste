/**
 * MODES DE RECHERCHE — un seul réglage (`search.mode`, terminal et web). Par défaut la recherche est ILLIMITÉE (« expert ») ;
 * « équilibré » et « faible » la réduisent pour aller plus vite :
 *  - faible    : 3 mots-clés, JobSpy 20 résultats par site et par mot-clé ;
 *  - équilibré : 6 mots-clés, JobSpy 35 résultats ;
 *  - expert    : (défaut) illimité — tous les mots-clés, JobSpy jusqu'à 50 résultats par site et par mot-clé.
 * Le tri est d'abord local (mots-clés, profil, CV analysé). L'IA n'analyse ensuite que les offres prometteuses (AI_AUTO_ANALYSES, AI_SEARCH_REFINE)
 * et les brouillons ne sont préparés que pour les offres qu'elle confirme (AI_AUTO_DRAFTS) ; sinon, au clic sur « Préparer ».
 * (Sans valeur envoyée, JobSpy n'en renverrait que 15 par site et par mot-clé : un nombre est donc toujours fixé.)
 * Les réglages que VOUS avez posés explicitement (JobSpy : résultats par site, recherches par exécution) restent prioritaires.
 * Toutes les sources actives sont interrogées en parallèle.
 */
export const SEARCH_MODES = {
  fast: { label: 'Faible', hint: 'Plus rapide : 3 mots-clés, 20 résultats par site et par mot-clé sur JobSpy.', keywords: 3, jobspy: { maxQueries: 2, resultsWanted: 20, budgetSec: 45 } },
  balanced: { label: 'Équilibré', hint: 'Compromis : 6 mots-clés, 35 résultats par site et par mot-clé sur JobSpy.', keywords: 6, jobspy: { maxQueries: 6, resultsWanted: 35, budgetSec: 90 } },
  expert: { label: 'Expert — illimité (par défaut)', hint: 'Illimité : tous les mots-clés, jusqu\'à 50 résultats par site et par mot-clé sur JobSpy, toutes les sources connectées (JobSpy s\'arrête au bout de 3 min et garde ce qu\'il a trouvé).', keywords: Infinity, jobspy: { resultsWanted: 50, budgetSec: 180 } },
};
export const MODE_IDS = Object.keys(SEARCH_MODES);

/**
 * Contexte effectif d'une recherche selon le mode (copie : la configuration d'origine n'est pas modifiée).
 * @returns {{ ctx: object, mode: string, def: object }}
 */
export function withMode(ctx, mode = ctx.config.search?.mode) {
  const id = SEARCH_MODES[mode] ? mode : 'expert';
  const def = SEARCH_MODES[id];
  const { config } = ctx;
  const js = config.search.sources?.jobspy ?? {};
  const search = {
    ...config.search,
    searchKeywords: Number.isFinite(def.keywords) ? config.search.searchKeywords.slice(0, def.keywords) : config.search.searchKeywords,
    sources: { ...config.search.sources, jobspy: { ...js, maxQueries: js.maxQueries ?? def.jobspy.maxQueries, resultsWanted: js.resultsWanted ?? def.jobspy.resultsWanted, budgetSec: js.budgetSec ?? def.jobspy.budgetSec } },
  };
  const ai = { ...config.ai, scoreMax: 0, cvSelectAi: false }; // pas d'IA pendant la recherche
  return { ctx: { ...ctx, config: { ...config, search, ai } }, mode: id, def };
}
