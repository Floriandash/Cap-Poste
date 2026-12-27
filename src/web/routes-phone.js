/** Routes : accès depuis le téléphone. Réglage sur l'ordinateur ; accueil et déliaison sur le téléphone. */
import { WorkflowError } from '../applications.js';
import { phonePage, phoneHome } from './views-phone.js';

export function registerPhoneRoutes(app, { ctx, csrf, send, back, wrap, flash }) {
  const HOME = '/reglages/telephone';
  const need = () => { if (!ctx.phone) throw new WorkflowError('Accès téléphone indisponible : relancez l’application (fichier Candidature).'); return ctx.phone; };
  const action = (fn) => wrap(async (req, res) => {
    try { back(res, HOME, await fn(req)); } catch (e) { if (!(e instanceof WorkflowError)) throw e; back(res, HOME, e.message, true); }
  });
  app.get(HOME, wrap((req, res) => send(res, phonePage({ st: ctx.phone?.state() ?? null, csrf, ...flash(req) }))));
  app.post(`${HOME}/activer`, action(async (req) => { await need().enable(String(req.body.reseau ?? '')); need().newCode(); return 'Accès téléphone activé. Scannez le code avec votre téléphone.'; }));
  app.post(`${HOME}/code`, action(() => { need().newCode(); return 'Nouveau code affiché : il est valable 15 minutes.'; }));
  app.post(`${HOME}/retirer/:appareil`, action((req) => { need().remove(req.params.appareil); return 'Appareil retiré : il devra être relié de nouveau.'; }));
  app.post(`${HOME}/eteindre`, action(async () => { await need().disable(); return 'Accès téléphone éteint. Tous les appareils sont déliés.'; }));

  // pages vues sur le téléphone (déjà relié : le contrôle d'entrée est passé)
  app.get('/telephone', wrap((req, res) => (req.phone ? send(res, phoneHome({ device: req.phoneDevice, csrf, ua: String(req.headers['user-agent'] ?? '') })) : res.redirect(HOME))));
  app.post('/telephone/delier', wrap((req, res) => { if (req.phone) need().remove(req.phoneDevice.id); res.redirect(303, '/'); }));
}
