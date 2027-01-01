/** Recherche globale, notifications et actions rapides (formulaires qui réutilisent les routes existantes). */
import { dateFr, momentFr } from '../util/date.js';
import { html } from './html.js';
import { icon } from './icons.js';
import { moreMenu } from './ui.js';
import { nb } from '../util/accord.js';
import { groupNotifications } from '../notifications.js';
import { layout, csrfField, STATUS_FR } from './views.js';
import { offerRow } from './views-offres.js';
import { NOTE_KINDS } from '../organisation.js';

const ficheOrNone = (jobId, extra = '') => (jobId ? `/candidature/${jobId}${extra}` : '/organisation');

export function searchPage({ r, cfg, msg, err }) {
  const head = (title, rows) => html`<div class="sect2"><h2>${title}</h2><span class="meta">${rows.length}</span></div>`;
  const group = (title, rows, line) => (rows.length ? html`<section>${head(title, rows)}<ul class="todo-list">${rows.map((x) => html`<li>${line(x)}</li>`)}</ul></section>` : '');
  const go = (href, title, sub) => html`<a class="go-line" href="${href}">${title}${sub ? html`<span>${sub}</span>` : ''}</a>`;
  const offers = r.offers.filter((o) => !['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(o.status));
  return layout({
    title: 'Recherche', msg, err,
    body: html`<h1>Recherche</h1>
<form method="get" action="/recherche-globale" class="big-search"><input type="search" name="q" value="${r.q}" placeholder="Entreprise, poste, note, contact, tâche…" aria-label="Rechercher" autofocus><button class="btn primary">Rechercher</button></form>
${r.q.length < 2 ? html`<p class="meta">Tapez au moins deux lettres.</p>` : r.total === 0 ? html`<div class="card"><p>Aucun résultat pour « ${r.q} ».</p></div>` : ''}
${r.applications.length ? html`<section>${head('Candidatures', r.applications)}<div class="offer-list">${r.applications.map((a) => offerRow({ ...a, id: a.job_id, title: a.job_title }, { cfg, flag: html`<em>${STATUS_FR[a.status] ?? 'Envoyée'}</em>` }))}</div></section>` : ''}
${offers.length ? html`<section>${head('Offres', offers)}<div class="offer-list">${offers.map((o) => offerRow(o, { cfg, flag: ['READY', 'APPROVED', 'CLOSED'].includes(o.status) ? html`<em>${STATUS_FR[o.status]}</em>` : html`` }))}</div></section>` : ''}
${group('Notes', r.notes, (n) => go(ficheOrNone(n.job_id, '?onglet=notes'), n.title || NOTE_KINDS[n.kind], [n.company, String(n.body).slice(0, 80)].filter(Boolean).join(' · ')))}
${group('Contacts', r.contacts, (c) => go(ficheOrNone(c.job_id, '?onglet=contacts'), c.name || c.email, [c.role, c.company, c.email].filter(Boolean).join(' · ')))}
${group('Tâches', r.tasks, (t) => go(ficheOrNone(t.job_id, '?onglet=listes'), t.title, [t.done_at ? 'Faite' : null, t.due_on ? dateFr(t.due_on) : null].filter(Boolean).join(' · ')))}`,
  });
}

export function notificationsPage({ view, csrf, msg, err }) {
  const act = (action, keys, label) => html`<form method="post" action="/notifications/action">${csrfField(csrf)}<input type="hidden" name="action" value="${action}">${keys === 'all' ? html`<input type="hidden" name="all" value="1">` : keys.map((k) => html`<input type="hidden" name="key" value="${k}">`)}<button>${label}</button></form>`;
  const { items, count, ignoredCount } = view;
  const groups = groupNotifications(items);
  const line = (l) => html`<li class="${l.read ? 'read' : ''}"><div class="t"><a href="${l.href}">${l.title}</a><span>${l.sub || momentFr(l.at)}</span></div><div class="go"><a class="btn${l.main && !l.read ? ' primary' : ''}" href="${l.href}">${l.go}</a>${moreMenu([act(l.read ? 'unread' : 'read', l.keys, l.read ? 'Marquer comme non lu' : 'Marquer comme lu'), act('ignore', l.keys, 'Masquer')], `Autres actions : ${l.title}`)}</div></li>`;
  const group = (title, lines) => (lines.length ? html`<section><div class="sect2"><h2>${title}</h2></div><ul class="act-list flat">${lines.map(line)}</ul></section>` : '');
  return layout({
    title: 'Notifications', msg, err,
    body: html`<div class="narrow-page"><div class="page-head"><h1>Notifications</h1>${items.length || ignoredCount ? html`<div class="actions">${count ? act('read', 'all', 'Tout marquer comme lu') : ''}${moreMenu([items.length ? act('ignore', 'all', 'Tout masquer') : '', ignoredCount ? act('restore', 'all', nb`Réafficher ${ignoredCount} notification(s) masquée(s)`) : ''], 'Autres actions')}</div>` : ''}</div>
${items.length ? html`${group('À faire maintenant', groups.now)}${group('Quand vous aurez le temps', groups.later)}<p class="meta">Une notification masquée revient si sa date change.</p>` : html`<div class="card"><p>Rien à signaler pour l’instant.</p></div>`}</div>`,
  });
}

/** Actions rapides d'une candidature (relance faite, appel, note, tâche) : mêmes routes que la fiche, sans ouvrir la fiche. */
export function quickActions(jobId, csrf, back, { relance = true } = {}) {
  const f = (action, inner) => html`<form method="post" action="${action}" class="qa-form">${csrfField(csrf)}<input type="hidden" name="back" value="${back}">${inner}</form>`;
  return html`<details class="kb-move qa"><summary>${icon('spark')} Actions rapides</summary>
${relance ? f(`/suivi/${jobId}/etape`, html`<input type="hidden" name="kind" value="relance"><button class="btn">Relance faite</button>`) : ''}
${f(`/suivi/${jobId}/etape`, html`<input type="hidden" name="kind" value="appel"><input type="datetime-local" name="at" aria-label="Date de l’appel" required><button class="btn">Appel noté</button>`)}
${f(`/candidature/${jobId}/notes`, html`<input type="text" name="body" placeholder="Note" aria-label="Note" required maxlength="500"><button class="btn">Noter</button>`)}
${f('/candidatures/taches', html`<input type="hidden" name="job" value="${jobId}"><input type="text" name="title" placeholder="Tâche" aria-label="Tâche" required maxlength="200"><input type="date" name="due_on" aria-label="Échéance"><button class="btn">Ajouter</button>`)}</details>`;
}
