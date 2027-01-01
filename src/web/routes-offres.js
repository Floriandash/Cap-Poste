/** Page « Offres » : liste filtrée et triée, annonce à côté, garder pour plus tard, écarter. */
import * as A from '../applications.js';
import { buildBrief } from '../brief.js';
import { ALL_DATES, SORTS, listOffers, readFilters, setKept } from '../offers-list.js';
import { SavedSearchError, filterParams, markSeen, removeSearch, saveSearch, savedWithCounts } from '../saved-searches.js';
import { offerPane, offersPage } from './views-offres.js';

const PAGE = 100;
/** Retour après une action : seulement vers la page Offres ou la page de l'offre. */
const safeBack = (b, fallback) => (/^\/(?:all|offer\/\d+)(?:\?[\w=&%.+*~'()-]*)?$/.test(String(b ?? '')) ? String(b) : fallback);

export function registerOffresRoutes(app, { ctx, db, csrf, cfg, send, back, wrap, flash, idOf, needOffer, noModel }) {
  const listQs = (f, page = 1) => {
    const q = new URLSearchParams([...(f.tab === 'regarder' ? [] : [['onglet', f.tab]]), ...(f.status ? [['status', f.status]] : []), ['tri', f.tri], ...(f.periode ? [['periode', f.periode]] : []), ...f.metier.map((x) => ['metier', x]), ...(f.lieu ? [['lieu', f.lieu]] : []), ...(f.contrat ? [['contrat', f.contrat]] : []), ...f.origine.map((x) => ['origine', x]), ...(f.q ? [['q', f.q]] : []), ...(f.note ? [['note', String(f.note)]] : []), ...(f.teletravail ? [['teletravail', '1']] : []), ...(f.contact ? [['contact', '1']] : []), ...(page > 1 ? [['page', String(page)]] : [])]);
    return `/all?${q}`;
  };
  const paneOf = (full, backTo) => offerPane({ o: full.offer, app: full.app, cfg, csrf, back: backTo, wants: buildBrief(ctx, full.offer.id)?.recruiterWants ?? [], prepareHref: noModel(full.offer) ? `/offer/${full.offer.id}?onglet=candidature` : null });

  app.get('/all', (req, res) => {
    // le dernier tri choisi est gardé par ce navigateur
    const saved = /(?:^|;\s*)tri=(\w+)/.exec(String(req.headers.cookie ?? ''))?.[1];
    const f = readFilters(req.query, ctx.config.search, { defaultSort: SORTS.some((s) => s.id === saved) ? saved : 'recentes', defaultPeriod: ALL_DATES });
    if (req.query.tri === f.tri && f.tri !== saved) res.cookie('tri', f.tri, { path: '/', maxAge: 365 * 86400_000, sameSite: 'lax', httpOnly: true });
    // ouvrir une recherche enregistrée remet son compteur à zéro ; les offres arrivées entre-temps restent marquées « Nouveau »
    const since = req.query.recherche ? markSeen(db, req.query.recherche) : null;
    const list = listOffers(db, ctx.config.search, f);
    const searches = f.tab === 'regarder' ? savedWithCounts(db, ctx.config.search) : [];
    const total = list.rows.length;
    const pages = Math.max(1, Math.ceil(total / PAGE));
    const page = Math.min(pages, Math.max(1, Number.parseInt(req.query.page, 10) || 1));
    const rows = list.rows.slice((page - 1) * PAGE, page * PAGE);
    const selected = rows.find((r) => r.id === Number(req.query.offre)) ?? rows[0];
    const backQs = listQs(f, page);
    const full = selected ? A.getFull(db, selected.id) : null;
    const targets = (ctx.config.search.targets ?? []).filter((t) => t.enabled !== false).map((t) => ({ id: t.id, label: t.label ?? t.id }));
    res.locals.appJs = true;
    send(res, offersPage({ saved: searches, current: filterParams(f).toString(), since, list, rows, f, cfg, csrf, targets, total, page, pages, href: (n) => listQs(f, n), backQs, selectedId: selected?.id ?? null, pane: full ? paneOf(full, backQs) : null, ...flash(req) }));
  });

  app.post('/offres/recherches', wrap((req, res) => {
    try {
      const s = saveSearch(db, ctx.config.search, req.body?.name, String(req.body?.qs ?? ''));
      back(res, `/all?${s.qs}`, `Recherche « ${s.name} » enregistrée.`);
    } catch (e) {
      if (!(e instanceof SavedSearchError)) throw e;
      back(res, safeBack(req.body?.back, '/all'), e.message, true);
    }
  }));
  app.post('/offres/recherches/:id/supprimer', wrap((req, res) => {
    removeSearch(db, req.params.id);
    back(res, safeBack(req.body?.back, '/all'), 'Recherche supprimée. Les offres restent.');
  }));

  // l'annonce seule, chargée à droite de la liste quand on clique sur une ligne
  app.get('/offer/:id/apercu', (req, res) => {
    const full = needOffer(req, res);
    if (full) res.set('Cache-Control', 'no-store').type('html').send(paneOf(full, safeBack(req.query.back, '/all')).toString());
  });

  const done = (req, res, id, message) => (req.get('x-requested-with') === 'app' ? res.json({ ok: true, message }) : back(res, safeBack(req.body?.back, `/offer/${id}`), message));
  app.post('/offer/:id/garder', wrap((req, res) => {
    const on = req.body?.on !== '0';
    if (!setKept(db, idOf(req), on)) throw new A.WorkflowError('Cette offre n’est plus à trier : elle est déjà préparée, envoyée ou écartée.');
    done(req, res, idOf(req), on ? 'Offre gardée : elle est dans l’onglet « Gardées ».' : 'Offre remise dans « À regarder ».');
  }));
  app.post('/offer/:id/dismiss', wrap((req, res) => {
    A.dismiss(ctx, idOf(req));
    if (req.get('x-requested-with') === 'app') return res.json({ ok: true, message: 'Offre écartée.' });
    back(res, safeBack(req.body?.back, '/all'), 'Offre écartée. Elle reste dans l’onglet « Écartées ».');
  }));
  app.post('/offer/:id/reopen', wrap((req, res) => {
    A.reopen(ctx, idOf(req));
    done(req, res, idOf(req), 'Offre remise dans votre liste.');
  }));
}
