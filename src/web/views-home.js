/**
 * ACCUEIL : ce qu'il y a de nouveau, les offres à regarder en premier, l'objectif, ce qu'il y a à faire et ce qui arrive.
 * Chaque information n'apparaît qu'une fois ; les chiffres et l'historique sont dans Analyse et Candidatures.
 */
import { html, raw } from './html.js';
import { layout, postForm, csrfField } from './views.js';
import { moreMenu, settingsBack } from './ui.js';
import { icon } from './icons.js';
import { offerRow } from './views-offres.js';
import { GOAL_MAX, GOAL_PERIODS } from '../goal.js';

const s = (n) => (n > 1 ? 's' : '');
const dayFr = (iso) => { const d = new Date(`${String(iso).slice(0, 10)}T12:00:00`); return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }); };
const hourFr = (d) => `${d.getHours()} h ${String(d.getMinutes()).padStart(2, '0')}`;

/** « Dernière recherche aujourd'hui à 12 h 25 ». */
function lastSearch(lastRun, now = new Date()) {
  const at = lastRun?.finished_at ? new Date(lastRun.finished_at) : null;
  if (!at || Number.isNaN(at.getTime())) return 'Aucune recherche pour l’instant';
  const days = Math.round((new Date(now).setHours(0, 0, 0, 0) - new Date(at).setHours(0, 0, 0, 0)) / 86400_000);
  return `Dernière recherche ${days <= 0 ? 'aujourd’hui' : days === 1 ? 'hier' : `le ${at.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`} à ${hourFr(at)}`;
}

/** En tête : la nouvelle du jour en une ligne, et le lancement de la recherche. */
export function homeTop({ running, csrf, targets, lastRun, jobDone, offers }) {
  const started = lastRun || jobDone;
  const title = offers.fresh ? `${offers.fresh} nouvelle${s(offers.fresh)} offre${s(offers.fresh)}` : offers.total ? `${offers.total} offre${s(offers.total)} à regarder` : started ? 'Aucune nouvelle offre' : 'Trouvez vos premières offres';
  const pick = !running && targets.length > 1 ? postForm('/recherche/lancer', csrf, html`<b>Chercher seulement</b>${targets.map((t) => html`<label class="chipcheck"><input type="checkbox" name="metier" value="${t.id}"> ${t.label}</label>`)}<button>Lancer pour ces métiers</button>`, { cls: 'pop-form' }) : '';
  return html`<div class="page-head home-head"><div><h1>${title}</h1><p>${lastSearch(lastRun)}</p></div><div class="actions">${running ? '' : postForm('/recherche/lancer', csrf, html`<button class="primary">${icon('search')} ${started ? 'Chercher de nouvelles offres' : 'Lancer ma première recherche'}</button>`)}${moreMenu([html`<a class="btn" href="/add">Ajouter une offre par lien</a>`, pick, html`<a class="btn" href="/recherche/historique">Recherches précédentes</a>`])}</div></div>`;
}

const sect = (title, href, link, inner) => html`<section><div class="sect2"><h2>${title}</h2>${href ? html`<a href="${href}">${link}</a>` : ''}</div>${inner}</section>`;

/** Les offres à regarder en premier : une ligne chacune, la ligne entière ouvre l'offre. */
export function firstOffers({ offers, cfg }) {
  return sect('À regarder en premier', offers.href, `Toutes les offres${offers.total ? ` (${offers.total})` : ''}`, offers.rows.length
    ? html`<div class="offer-list">${offers.rows.map((r) => offerRow(r, { cfg }))}</div>`
    : html`<div class="todo-list"><p class="none">Les offres trouvées par vos recherches apparaissent ici. Vous pouvez aussi <a href="/add">en ajouter une par son lien</a>.</p></div>`);
}

/** Objectif de candidatures : la carte bleue de l'accueil. Le nombre, la période et l'affichage se règlent dans Réglages. */
export function goalCard(goal, { edit = true } = {}) {
  if (!goal) return '';
  const { count, done, left } = goal;
  const name = goal.per === 'semaine' ? 'Objectif de la semaine' : 'Objectif du jour';
  return html`<div class="card goal"><div class="gauge" style="--p:${Math.min(100, Math.round((done / Math.max(1, count)) * 100))}" aria-hidden="true"><span>${done}<small>/${count}</small></span></div><b>${name}</b><p class="meta">${done} candidature${s(done)} envoyée${s(done)} sur ${count}.${left === 0 ? ' Objectif atteint, bravo !' : ''}${edit ? html` <a class="goal-edit" href="/reglages/objectif">Modifier</a>` : ''}</p></div>`;
}

/** Suite de la phrase après le verbe : « Relire 3 candidatures prêtes ». */
const WHAT = {
  incertain: (n) => `${n} envoi${s(n)} au résultat incertain`,
  repondre: (n) => `à ${n} message${s(n)} de recruteurs`,
  suggestion: (n) => `${n} changement${s(n)} de statut`,
  rattacher: (n) => `${n} message${s(n)} à une candidature`,
  envoyer: (n) => `${n} candidature${s(n)} validée${s(n)}`,
  relire: (n) => `${n} candidature${s(n)} prête${s(n)}`,
  nouvelles: (n) => `${n} candidature${s(n)} sans nouvelles`,
  relance: (n) => `${n} candidature${s(n)}`,
};
/** Ce qui attend un geste de votre part : les décisions, les candidatures sans nouvelles, puis les relances. */
export function todoLines(c) {
  const names = (rows) => [...new Set(rows.map((r) => r.company).filter(Boolean))].slice(0, 3);
  const out = [...c.interventions];
  if (c.news?.total) out.push({ key: 'nouvelles', count: c.news.total, names: names(c.news.items), action: 'Mettre à jour', href: '/candidatures?vue=relances' });
  if (c.relances.total) out.push({ key: 'relance', count: c.relances.total, names: names(c.relances.items), action: 'Relancer', href: c.relances.total === 1 ? `/offer/${c.relances.items[0].job_id}?onglet=suivi` : '/candidatures?vue=traiter#relancer' });
  return out;
}

export function todoBlock(c) {
  const lines = todoLines(c);
  return sect('À faire', null, null, html`<ul class="todo-list">${lines.length ? lines.map((x) => html`<li><a class="go-line" href="${x.href}"><b>${x.action}</b> ${WHAT[x.key](x.count)}${x.names.length ? html`<span>${x.names.join(', ')}${x.count > x.names.length ? '…' : ''}</span>` : ''}</a></li>`) : html`<li class="none">Rien ne vous attend.</li>`}</ul>`);
}

const MAX_AGENDA = 5;
/** Ce qui arrive : entretiens et tâches dans une seule liste, par date. Un entretien sans date compte comme « aujourd'hui » : il y a une date à noter. */
export function agendaBlock(c, csrf) {
  const itw = c.interviews.map((r) => ({ at: r.interview_at ?? c.today, line: html`<li><a class="go-line" href="${r.interview_at ? `/offer/${r.job_id}/interview` : `/offer/${r.job_id}?onglet=entretien`}">Entretien · ${r.company ?? 'entreprise non précisée'}<span>${r.interview_at ? `${dayFr(r.interview_at)}${r.interview_at.length > 10 ? ` à ${r.interview_at.slice(11, 16).replace(':', ' h ')}` : ''}${r.interview_place ? `, ${r.interview_place}` : ''}` : 'date à noter'}</span></a></li>` }));
  const tasks = c.tasks.items.map((t) => ({ at: t.due_on ?? '9999', line: html`<li><a class="go-line" href="${t.job_id ? `/offer/${t.job_id}?onglet=notes` : '/organisation'}">${t.title}<span>${t.due_on ? (t.late ? html`<span class="late">en retard, prévue ${dayFr(t.due_on)}</span>` : t.today ? 'aujourd’hui' : dayFr(t.due_on)) : 'sans date'}</span></a><form method="post" action="/taches/${t.id}/cocher">${csrfField(csrf)}<input type="hidden" name="back" value="/"><input type="hidden" name="done" value="1"><button aria-label="Terminer : ${t.title}">Fait</button></form></li>` }));
  const all = [...itw, ...tasks].sort((a, b) => a.at.localeCompare(b.at));
  const more = all.length - MAX_AGENDA + Math.max(0, c.tasks.total - c.tasks.items.length);
  return sect('À venir', '/candidatures?vue=calendrier', more > 0 ? `Calendrier (${more} de plus)` : 'Calendrier', html`<ul class="todo-list">${all.length ? all.slice(0, MAX_AGENDA).map((x) => x.line) : html`<li class="none">Rien de prévu dans les 7 prochains jours.</li>`}</ul>`);
}

export const homeBody = ({ home, cfg, csrf }) => html`<div class="home-grid"><div>${firstOffers({ offers: home.offers, cfg })}</div><div>${home.goal.show ? goalCard(home.goal) : ''}${todoBlock(home.cockpit)}${agendaBlock(home.cockpit, csrf)}</div></div>`;

/** Réglages › Objectif : le nombre, la période, l'affichage sur l'accueil ; l'aperçu est la carte réelle. */
export function goalPage({ goal, csrf, msg, err }) {
  return layout({
    title: 'Objectif', msg, err,
    body: html`${settingsBack}<div class="page-head"><h1>Objectif de candidatures</h1></div>
<div class="grid2"><section class="card">${postForm('/reglages/objectif', csrf, html`<label for="goal-count">Candidatures à envoyer</label><input type="number" id="goal-count" name="count" min="1" max="${GOAL_MAX}" value="${goal.count}" required>
<fieldset class="choice seg"><legend>Compter</legend>${Object.entries(GOAL_PERIODS).map(([k, l]) => html`<label><input type="radio" name="per" value="${k}"${goal.per === k ? raw(' checked') : ''}> ${l}</label>`)}</fieldset>
<label class="check switch-line"><input type="checkbox" class="toggle" name="show"${goal.show ? raw(' checked') : ''}> Afficher l’objectif sur l’accueil</label>
<div class="actions"><button class="primary">Enregistrer</button></div>`)}</section>
<div>${goalCard(goal, { edit: false })}<p class="meta">Seules les candidatures vraiment envoyées comptent.${goal.show ? '' : ' La carte est masquée sur l’accueil.'}</p></div></div>`,
  });
}
