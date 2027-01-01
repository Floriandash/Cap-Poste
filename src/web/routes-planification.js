/** Réglages de la recherche quotidienne : heure, activation, tâche du système (installation seulement sur confirmation explicite). */
import { momentFr } from '../util/date.js';
import { html } from './html.js';
import { layout, csrfField } from './views.js';
import { settingsBack } from './ui.js';
import * as S from '../search-schedule.js';

const WAKE = { yes: 'oui, réveil programmé', setting: 'dépend d’un réglage de l’ordinateur', none: 'non' };

function page({ schedule, state, lastRun, csrf, msg, err }) {
  return layout({
    title: 'Recherche quotidienne', msg, err,
    body: html`${settingsBack}<h1>Recherche quotidienne</h1>
<section class="card"><h3 style="margin-top:0">Chaque jour, à heure fixe</h3>
<p class="meta">La recherche d’offres se lance seule, en arrière-plan. Elle ne fait que chercher et trier : <b>aucune candidature n’est envoyée</b>. Si l’application est ouverte et que l’heure est passée sans recherche, elle se lance dès que possible.</p>
<form method="post" action="/planification/enregistrer">${csrfField(csrf)}<label><input type="checkbox" name="enabled"${schedule.enabled ? ' checked' : ''}> Activer la recherche quotidienne</label><label>Heure<input type="time" name="time" value="${schedule.time}" required></label><button class="btn primary">Enregistrer</button></form>
<p class="meta">Dernière recherche : ${lastRun ? momentFr(lastRun.started_at) : 'aucune'}</p></section>
<section class="card"><h3 style="margin-top:0">Même quand l’application est fermée</h3>
<p>État : <b>${state.installed ? 'installée' : 'non installée'}</b>${state.installed ? html` · réveil de la veille : <b>${WAKE[state.wake]}</b>` : ''}</p>
${state.installed ? html`<p class="meta">${state.wakeNote}</p>` : html`<p class="meta">Sans tâche système, la recherche n’a lieu que lorsque l’application est ouverte. Avec elle, l’ordinateur lance la recherche à l’heure choisie, même si l’application est fermée, et la rattrape au réveil. Seul un ordinateur totalement éteint ne peut rien lancer.</p>`}
<form method="post" action="/planification/installer">${csrfField(csrf)}<label><input type="checkbox" name="confirme" value="on" required> Je confirme : ajouter une tâche planifiée à mon ordinateur, qui lance la recherche à ${schedule.time}</label><button class="btn primary">${state.installed ? 'Mettre à jour la tâche' : 'Installer la tâche'}</button></form>
${state.installed ? html`<form method="post" action="/planification/retirer">${csrfField(csrf)}<button class="btn" data-confirm="Retirer la tâche planifiée de cet ordinateur ?">Retirer la tâche</button></form>` : ''}</section>`,
  });
}

export function registerPlanificationRoutes(app, { ctx, db, csrf, send, back, wrap, flash }) {
  const sys = () => ({ ...(ctx.scheduleSystem ?? {}) });
  const state = (time) => S.taskState({ ...sys(), time });
  app.get('/planification', (req, res) => {
    const schedule = S.loadSchedule(ctx.config.dataDir);
    send(res, page({ schedule, state: state(schedule.time), lastRun: db.prepare('SELECT started_at FROM search_runs ORDER BY id DESC LIMIT 1').get(), csrf, ...flash(req) }));
  });
  app.post('/planification/enregistrer', wrap((req, res) => {
    try {
      S.saveSchedule(ctx.config.dataDir, { enabled: req.body?.enabled === 'on', time: String(req.body?.time ?? '') });
    } catch (e) { return back(res, '/planification', e.message, true); }
    back(res, '/planification', 'Réglage enregistré. Si la tâche du système est installée, mettez-la à jour pour changer son heure.');
  }));
  app.post('/planification/installer', wrap((req, res) => {
    if (req.body?.confirme !== 'on') return back(res, '/planification', 'Cochez la confirmation pour installer la tâche.', true);
    const schedule = S.loadSchedule(ctx.config.dataDir);
    try {
      S.installTask({ ...sys(), repo: S.REPO_ROOT, dataDir: ctx.config.dataDir, time: schedule.time });
    } catch (e) { return back(res, '/planification', e.message, true); }
    ctx.logger?.log({ source: 'schedule', action: 'schedule.install', result: `tâche système installée (${schedule.time})` });
    back(res, '/planification', `Tâche installée : recherche chaque jour à ${schedule.time}.`);
  }));
  app.post('/planification/retirer', wrap((_req, res) => {
    S.removeTask(sys());
    ctx.logger?.log({ source: 'schedule', action: 'schedule.remove', result: 'tâche système retirée' });
    back(res, '/planification', 'Tâche retirée.');
  }));
}
