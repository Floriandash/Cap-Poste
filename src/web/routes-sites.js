/** Routes : sites d'emploi lus dans votre navigateur (sur votre clic) et pages carrière d'entreprises suivies. Aucun envoi ici. */
import { saveLocalSettings } from '../search-config.js';
import { boardOf, markBrowserRead } from '../sources/boards.js';
import { readSiteInBrowser, BROWSER_SITES } from '../sources/site-browser.js';
import { resolveCareerPage, careerPagesOf, countForYou, CareerPageError, SYSTEMS, MAX_PAGES } from '../sources/career-pages.js';
import { ingestOffers } from '../sources/index.js';
import { knownWithDetail } from '../sources/scraper-common.js';
import { scorePending } from '../matching/index.js';

export function registerSitesRoutes(app, { ctx, db, back, wrap, aggregators, reloadSearch }) {
  const HERE = '/agregateurs#sites';
  const CAREERS = '/agregateurs#carrieres';
  let reading = { state: 'idle', message: '' };

  /** Lit un ou plusieurs sites, l'un après l'autre, dans la même fenêtre visible. Un site en échec n'empêche pas les suivants. */
  async function readSites(ids, job) {
    const done = [];
    let failed = 0;
    for (const id of ids) {
      const { label } = boardOf(id);
      const log = (e) => ctx.logger?.log({ source: id, ...e });
      job.message = `${label} : ouverture de la fenêtre…`;
      try {
        const { read, offers, stopped } = await readSiteInBrowser(ctx.config, id, { ...aggregators.siteBrowser, known: knownWithDetail(db), log, onStep: (message) => { job.message = message; } });
        const stats = ingestOffers(ctx, offers, { found: offers.length, inserted: [], duplicates: 0, rejected: 0, alreadyTreated: 0 });
        if (stats.inserted.length) await scorePending(ctx, { only: stats.inserted });
        const n = stats.inserted.length;
        markBrowserRead(ctx.config, id);
        done.push(`${label} : ${read} offre${read > 1 ? 's' : ''} lue${read > 1 ? 's' : ''}, ${n} nouvelle${n > 1 ? 's' : ''} pour vous${stats.duplicates ? `, ${stats.duplicates} déjà dans votre liste` : ''}.${stopped ? ` Lecture arrêtée avant la fin : ${stopped}.` : ''}`);
      } catch (e) {
        failed += 1;
        done.push(e.message);
        log({ action: 'browser.read', result: 'échec', error: e });
      }
    }
    job.message = done.join(' ');
    job.state = failed === ids.length ? 'error' : 'done';
  }
  const start = (req, res, asked, to) => {
    const ids = [...new Set(asked.map(String))].filter((id) => BROWSER_SITES.includes(id));
    if (!ids.length) return res.status(404).send('Site inconnu');
    if (reading.state === 'running') return back(res, to, 'Une lecture est déjà en cours dans la fenêtre du navigateur.', true);
    reading = { state: 'running', ids, message: 'Ouverture de la fenêtre…', seen: false };
    readSites(ids, reading);
    const names = ids.map((id) => boardOf(id).label).join(', ');
    back(res, to, `${names} : une fenêtre s’ouvre sur votre ordinateur. Laissez-la travailler ; si une vérification s’affiche, passez-la vous-même.`);
  };
  app.post('/agregateurs/sites/:id/navigateur', wrap((req, res) => start(req, res, [req.params.id], HERE)));
  // depuis le résultat d'une recherche : tous les sites qui ont refusé, en un clic
  app.post('/agregateurs/navigateur', wrap((req, res) => start(req, res, [].concat(req.body?.site ?? []), '/')));

  const save = (pages) => {
    saveLocalSettings(ctx.config.searchPaths, { sources: { careers: { enabled: true, pages } } });
    reloadSearch();
  };
  app.post('/agregateurs/carrieres/ajouter', wrap(async (req, res) => {
    const pages = careerPagesOf(ctx.config);
    try {
      if (!String(req.body?.url ?? '').trim()) throw new CareerPageError('Collez l’adresse d’une page carrière.');
      if (pages.length >= MAX_PAGES) throw new CareerPageError(`${MAX_PAGES} entreprises suivies au maximum.`);
      const { page, offers } = await resolveCareerPage(String(req.body.url), { name: String(req.body?.name ?? ''), fetchImpl: aggregators.fetchImpl, sleep: aggregators.sleep });
      if (pages.some((p) => p.system === page.system && p.key === page.key)) throw new CareerPageError(`${page.name} est déjà suivie.`);
      save([...pages, { ...page, enabled: true }]);
      const n = countForYou(offers, ctx.config.search);
      ctx.logger?.log({ source: 'careers', action: 'careers.add', result: `${page.name} (${SYSTEMS[page.system].label})` });
      back(res, CAREERS, `${page.name} est suivie : ${offers.length} offre${offers.length > 1 ? 's' : ''} en ligne, ${n} pour vos métiers. Elles arrivent à la prochaine recherche.`);
    } catch (e) {
      if (!(e instanceof CareerPageError)) throw e;
      back(res, CAREERS, e.message, true);
    }
  }));
  app.post('/agregateurs/carrieres/:i/supprimer', wrap((req, res) => {
    const pages = careerPagesOf(ctx.config);
    const p = pages[Number(req.params.i)];
    if (!p) return back(res, CAREERS, 'Page introuvable.', true);
    save(pages.filter((x) => x !== p));
    back(res, CAREERS, `${p.name} n’est plus suivie. Ses offres déjà trouvées restent dans votre liste.`);
  }));
  return () => reading;
}
