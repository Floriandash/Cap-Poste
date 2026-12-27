/** Routes de la recherche globale et des notifications. Lecture seule, sauf « marquer comme vu » (POST + CSRF). */
import { nb } from '../util/accord.js';
import { globalSearch } from '../global-search.js';
import { notificationsView, actOnNotifications } from '../notifications.js';
import * as V from './views-recherche.js';

export function registerRechercheRoutes(app, { db, cfg, csrf, send, back, wrap, flash }) {
  app.get('/recherche-globale', (req, res) => send(res, V.searchPage({ cfg, r: globalSearch(db, req.query.q), ...flash(req) })));
  app.get('/notifications', (req, res) => send(res, V.notificationsPage({ view: notificationsView(db), csrf, ...flash(req) })));
  app.post('/notifications/action', wrap((req, res) => {
    const action = ['read', 'unread', 'ignore', 'restore'].includes(req.body?.action) ? req.body.action : null;
    if (!action) return back(res, '/notifications', 'Action inconnue.', true);
    const n = actOnNotifications(db, { keys: [].concat(req.body?.key ?? []), all: req.body?.all === '1', action });
    back(res, '/notifications', { read: nb`${n} marquée(s) comme lue(s).`, unread: 'Remise en non lu.', ignore: nb`${n} masquée(s).`, restore: 'Notifications réaffichées.' }[action]);
  }));
}
