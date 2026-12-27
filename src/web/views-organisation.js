/**
 * « Organisation » : un pense-bête sur une seule page (à faire, listes, notes). La semaine et les bilans sont dans le menu « … ».
 * Aucune écriture ici : les formulaires envoient vers routes-organisation.js, le glisser-déposer vers /organisation/deplacer.
 */
import { icon } from './icons.js';
import { nb } from '../util/accord.js';
import { dateFr, momentFr } from '../util/date.js';
import { html, raw } from './html.js';
import { layout, csrfField } from './views.js';
import { moreMenu } from './ui.js';
import { NOTE_KINDS } from '../organisation.js';
import { periodFr } from '../planning.js';

/** Anciens onglets : « tableau », « listes » et « notes » ouvrent le pense-bête, « planning » et « bilans » leur page. */
export const ORG_TABS = [['tableau', 'Pense-bête'], ['listes', 'Listes'], ['notes', 'Notes'], ['planning', 'La semaine'], ['bilans', 'Mon bilan']];
const post = (action, csrf, back, inner, cls = '') => html`<form method="post" action="${action}" class="${cls}">${csrfField(csrf)}<input type="hidden" name="back" value="${back}">${inner}</form>`;
const EV = { entretien: 'Entretien', preparation: 'Préparer l’entretien', appel: 'Appel' };
const RELANCES = '/candidatures?vue=traiter#relancer';

const noon = (d) => Date.parse(`${d}T12:00:00Z`);
const daysTo = (d, today) => Math.round((noon(d) - noon(today)) / 86400_000);
/** Échéance en mots : « en retard d’un jour », « aujourd’hui », « vendredi », « 12 janvier ». */
export function dueFr(d, today) {
  const n = daysTo(d, today);
  if (n < 0) return n === -1 ? 'en retard d’un jour' : `en retard de ${-n} jours`;
  if (n === 0) return 'aujourd’hui';
  if (n === 1) return 'demain';
  return n < 7 ? new Date(noon(d)).toLocaleDateString('fr-FR', { weekday: 'long', timeZone: 'UTC' }) : dateFr(d);
}
/** Trois groupes : aujourd'hui (et en retard), avant dimanche, plus tard (et sans date). */
export function groupByDue(tasks, today) {
  const sunday = 7 - (new Date(noon(today)).getUTCDay() || 7);
  const g = { now: [], week: [], later: [] };
  for (const t of tasks) { const n = t.due_on ? daysTo(t.due_on, today) : Infinity; g[n <= 0 ? 'now' : n <= sunday ? 'week' : 'later'].push(t); }
  return g;
}

const linkOf = (d) => (String(d ?? '').match(/https?:\/\/\S+/) ?? [])[0] ?? null;
const noteOf = (d) => String(d ?? '').split('\n').filter((l) => l && !/^auto:|^https?:\/\//.test(l)).join(' ');
const check = (t, { csrf, back }) => post(`/taches/${t.id}/cocher`, csrf, back, html`<input type="hidden" name="done" value="${t.done_at ? '0' : '1'}"><button class="tick${t.done_at ? ' on' : ''}" aria-label="${t.done_at ? 'Décocher' : 'Cocher'} : ${t.title}">${t.done_at ? icon('tick') : ''}</button>`);
const remove = (t, { csrf, back }) => post(`/taches/${t.id}/supprimer`, csrf, back, html`<button aria-label="Supprimer : ${t.title}">Supprimer</button>`);
const taskName = (t) => (t.job_id ? html`<a href="/candidature/${t.job_id}">${t.title}</a>` : html`<b>${t.title}</b>`);

function taskLine(t, { today, csrf, back }) {
  const link = linkOf(t.description);
  const late = t.due_on && t.due_on < today;
  return html`<li>${check(t, { csrf, back })}<div class="t">${taskName(t)}${noteOf(t.description) || link ? html`<span>${noteOf(t.description)}${link ? html` <a href="${link}" target="_blank" rel="noopener noreferrer">Ouvrir le lien</a>` : ''}</span>` : ''}</div>
<div class="dues">${t.priority === 'high' ? html`<span class="due imp">important</span>` : ''}${t.due_on ? html`<span class="due${late ? ' late' : ''}">${dueFr(t.due_on, today)}</span>` : ''}</div><div class="go">${moreMenu([post(`/taches/${t.id}/modifier`, csrf, back, html`<input type="hidden" name="description" value="${t.description ?? ''}"><label>Tâche<input type="text" name="title" value="${t.title}" required maxlength="200"></label><label>Pour le<input type="date" name="due_on" value="${t.due_on ?? ''}"></label><input type="hidden" name="priority" value="normal"><label class="check"><input type="checkbox" name="priority" value="high"${t.priority === 'high' ? raw(' checked') : ''}> Important</label><button>Enregistrer</button>`, 'pop-form'), remove(t, { csrf, back })], `Modifier : ${t.title}`)}</div></li>`;
}

/** Relances : une seule ligne, le détail reste dans Candidatures. */
function relanceCard(relances) {
  if (!relances.length) return '';
  const names = [...new Set(relances.map((r) => r.company ?? r.title))];
  return html`<ul class="act-list"><li><div class="t"><b>${nb`${relances.length} relance(s) à écrire`}</b><span>${names.slice(0, 3).join(', ')}${names.length > 3 ? ` et ${names.length - 3} autre${names.length > 4 ? 's' : ''}` : ''}</span></div><div class="go"><a class="btn" href="${RELANCES}">Voir</a></div></li></ul>`;
}

/** Saisie rapide : une phrase, puis « À faire » (à cocher, la date est reconnue) ou « Note » (à garder sous les yeux). */
function capture({ apps = [], csrf, back }) {
  return post('/organisation/ajout-rapide', csrf, back, html`<div class="quick-line"><textarea name="text" class="grow" rows="1" required maxlength="1000" placeholder="Noter quelque chose : appeler le RH demain, une entreprise à approcher…" aria-label="Que voulez-vous noter ?"></textarea><button class="primary" name="type" value="tache">${icon('check')} À faire</button><button name="type" value="note">${icon('note')} Note</button></div>
<div class="quick-more"><label>Date<input type="date" name="due"></label><label>Candidature<select name="application"><option value="">Aucune</option>${apps.map((a) => html`<option value="${a.id}">${[a.company, a.job_title].filter(Boolean).join(', ')}</option>`)}</select></label><label>Lien<input type="url" name="link" placeholder="https://…"></label><label>Détail<input type="text" name="note" maxlength="1000"></label><label class="check"><input type="checkbox" name="priority" value="high"> Important</label></div>`, 'quick');
}

/** En-tête d'une carte : picto coloré, titre, avancement, menu. */
const head = (pic, title, count, menu = '') => html`<div class="memo-head"><span class="memo-pic">${icon(pic)}</span><h2>${title}</h2>${count ? html`<span class="meta">${count}</span>` : ''}${menu}</div>`;
const PICS = { 'CV et profil': 'file', 'Réseautage': 'user', 'Candidatures': 'send', 'Relances et suivi': 'phone', 'Préparation aux entretiens': 'spark' };

/** « À faire » : les tâches par échéance. */
function todoList({ open = [], today, csrf }) {
  const back = '/organisation';
  const g = groupByDue(open, today);
  const group = (title, list) => (list.length ? html`<div><h3>${title}</h3><ul class="act-list flat tasks2">${list.map((t) => taskLine(t, { today, csrf, back }))}</ul></div>` : '');
  return html`<section class="card memo todo" id="a-faire-liste">${head('check', 'À faire', open.length || '')}
${open.length ? html`<div class="todo-groups">${group('Aujourd’hui', g.now)}${group('Cette semaine', g.week)}${group('Plus tard', g.later)}</div>` : html`<p class="meta">Rien à faire pour l’instant : écrivez ci-dessus, la date est reconnue dans la phrase.</p>`}</section>`;
}

/** Une liste : ses éléments à cocher, un ajout en une ligne ; le reste dans le menu « … ». */
function listCard(l, { csrf, first, last, tint }) {
  const back = `/organisation?onglet=listes#liste-${l.id}`;
  const move = (dir, label) => post(`/listes/${l.id}/deplacer`, csrf, back, html`<input type="hidden" name="dir" value="${dir}"><button>${label}</button>`);
  const menu = moreMenu([
    post(`/listes/${l.id}/idees`, csrf, back, html`<button>${icon('spark')} Idées de l’IA</button>`),
    post(`/listes/${l.id}/renommer`, csrf, back, html`<label>Nom<input type="text" name="title" value="${l.title}" required maxlength="120"></label><button>Renommer</button>`, 'pop-form'),
    first ? '' : move('up', 'Monter'), last ? '' : move('down', 'Descendre'), post(`/listes/${l.id}/dupliquer`, csrf, back, html`<button>Copier</button>`),
    post(`/listes/${l.id}/modele`, csrf, back, html`<input type="hidden" name="name" value="${l.title}"><button>Enregistrer comme modèle</button>`),
    post(`/listes/${l.id}/supprimer`, csrf, back, html`<button data-confirm="Supprimer la liste « ${l.title} » et ses tâches ?">Supprimer la liste</button>`)], `Autres actions pour la liste ${l.title}`);
  return html`<section class="card memo t${tint}" id="liste-${l.id}">${head(PICS[l.title] ?? 'list', l.title, l.progress.total ? `${l.progress.done} sur ${l.progress.total}` : '', menu)}
${l.tasks.length ? html`<ul class="list-items">${l.tasks.map((t) => html`<li class="${t.done_at ? 'done' : ''}">${check(t, { csrf, back })}<span>${t.title}</span>${post(`/taches/${t.id}/supprimer`, csrf, back, html`<button class="x-btn" title="Supprimer" aria-label="Supprimer : ${t.title}">×</button>`)}</li>`)}</ul>` : ''}
${post('/candidatures/taches', csrf, back, html`<input type="hidden" name="liste" value="${l.id}"><input type="text" name="title" placeholder="Ajouter…" required maxlength="200" aria-label="Ajouter à la liste ${l.title}"><button aria-label="Ajouter" title="Ajouter">+</button>`, 'memo-add')}</section>`;
}

const newListCard = ({ templates = [], csrf }) => { const back = '/organisation'; return html`<section class="card memo new">${head('plus', 'Nouvelle liste', '')}${post('/listes/ajouter', csrf, back, html`<input type="text" name="title" required maxlength="120" placeholder="Nom de la liste" aria-label="Nom de la nouvelle liste"><button>Créer</button>`, 'memo-add')}
${templates.length ? post('/listes/ajouter', csrf, back, html`<select name="modele" aria-label="Modèle de liste" required><option value="">Ou partir d’un modèle…</option>${templates.map((t) => html`<option value="${t.id}">${t.name}</option>`)}</select><button>Créer</button>`, 'memo-add') : ''}</section>`; };

/** Idées proposées par l'IA : rien n'est enregistré avant de cocher et d'ajouter. */
function ideasCard({ list, items, csrf }) {
  const back = '/organisation';
  return html`<section class="card idees"><h2>Idées pour « ${list.title} »</h2>
${items.length ? post(`/listes/${list.id}/idees/ajouter`, csrf, back, html`${items.map((t) => html`<label class="idee"><input type="checkbox" name="idee" value="${t}" checked> ${t}</label>`)}<div class="actions"><button class="primary">Ajouter les idées cochées</button></div>`) : html`<p class="meta">Rien de nouveau.</p>`}</section>`;
}

const kinds = (cur) => Object.entries(NOTE_KINDS).map(([k, l]) => html`<option value="${k}"${k === cur ? raw(' selected') : ''}>${l}</option>`);

/** Les notes, façon post-it ; la recherche n'apparaît que quand il y en a beaucoup. */
function notesBoard({ notes = [], csrf, q, kind }) {
  const back = '/organisation?onglet=notes#notes';
  if (!notes.length && !q && !kind) return '';
  return html`<div class="sect2" id="notes"><h2>Mes notes</h2></div>
${notes.length > 6 || q || kind ? html`<form method="get" action="/organisation" class="filters"><input type="hidden" name="onglet" value="notes"><input type="search" name="q" value="${q ?? ''}" placeholder="Rechercher dans les notes" aria-label="Rechercher"><select name="type" aria-label="Type" data-autosubmit><option value="">Tous les types</option>${kinds(kind)}</select><button class="btn">Chercher</button></form>` : ''}
${notes.length ? html`<div class="postits">${notes.map((n) => html`<article class="postit k-${n.kind}"><div class="memo-head"><h3>${n.title || NOTE_KINDS[n.kind]}</h3>${moreMenu([post(`/notes/${n.id}/modifier`, csrf, back, html`<label>Titre<input type="text" name="title" value="${n.title ?? ''}" maxlength="120"></label><label>Entreprise<input type="text" name="company" value="${n.company ?? ''}" maxlength="120"></label><label>Type<select name="kind">${kinds(n.kind)}</select></label><label>Texte<textarea name="body" class="grow">${n.body}</textarea></label><button>Enregistrer</button>`, 'pop-form'), post(`/notes/${n.id}/supprimer`, csrf, back, html`<button data-confirm="Supprimer cette note ?">Supprimer</button>`)], `Modifier la note ${n.title || ''}`)}</div>
<p class="note-body">${n.body}</p>${n.company ? html`<p class="meta">${n.company}</p>` : ''}</article>`)}</div>` : html`<p class="meta">Aucune note ne correspond.</p>`}`;
}

/** La page : saisie en haut, puis les listes et les notes, tout visible d'un coup d'œil. */
function board(d) {
  const { lists = [], relances = [], ideas, csrf } = d;
  return html`${capture({ ...d, back: '/organisation' })}${relanceCard(relances)}${ideas ? ideasCard({ ...ideas, csrf }) : ''}
<div class="memo-board">${todoList(d)}${lists.map((l, i) => listCard(l, { csrf, first: i === 0, last: i === lists.length - 1, tint: i % 5 }))}${newListCard(d)}</div>
${notesBoard({ notes: d.notes, csrf, q: d.noteQuery, kind: d.noteKind })}`;
}

function dayTask(t, { csrf, back, days }) {
  const move = (d) => post('/organisation/deplacer', csrf, back, html`<input type="hidden" name="task" value="${t.id}"><input type="hidden" name="to" value="${d.date}"><button>${d.label} ${dateFr(d.date)}</button>`);
  return html`<li class="pl-task${t.done_at ? ' done' : ''}" draggable="true" data-task="${t.id}">${check(t, { csrf, back })}<span class="task-title">${t.job_id ? html`<a href="/candidature/${t.job_id}">${t.title}</a>` : t.title}${t.priority === 'high' && !t.done_at ? html` <span class="due imp">important</span>` : ''}</span>${moreMenu([html`<span class="meta">Déplacer à</span>`, ...days.filter((d) => d.date !== t.due_on).map(move), remove(t, { csrf, back })], `Déplacer : ${t.title}`)}</li>`;
}

function planning({ plan, today, csrf }) {
  const base = '/organisation?onglet=planning&date=';
  const back = `${base}${plan.from}`;
  const days = plan.days;
  const events = (d) => d.events.map((e) => html`<a class="pl-event" href="/candidature/${e.jobId}">${EV[e.kind] ?? e.kind}${e.time ? ` ${e.time.replace(':', ' h ')}` : ''}<span>${e.company}</span></a>`);
  const relances = (d) => (d.relances ? html`<a class="pl-rel" href="${RELANCES}">${nb`${d.relances} relance(s)`}</a>` : '');
  return html`<div class="week-bar"><div class="arrows"><a class="btn" href="${base}${plan.prev}" aria-label="Semaine précédente">←</a><a class="btn" href="${base}${plan.next}" aria-label="Semaine suivante">→</a></div><h2>Semaine du ${dateFr(plan.from)}</h2>${today < plan.from || today > plan.to ? html`<a href="${base}${today}">Cette semaine</a>` : ''}<span class="meta">${plan.progress.total ? nb`${plan.progress.done} tâche(s) faite(s) sur ${plan.progress.total}` : ''}</span></div>
${post('/organisation/semaine', csrf, back, html`<input type="hidden" name="week" value="${plan.week}"><div class="grid2"><label>Objectif de la semaine<textarea name="goals" class="grow" placeholder="10 candidatures par jour">${plan.goals}</textarea></label><label>Priorité<textarea name="priorities" class="grow" placeholder="Préparer l’entretien de jeudi">${plan.priorities}</textarea></label></div><div class="actions"><button class="primary">Enregistrer</button></div>`, 'card week-goal')}
<div class="pl-week" id="planning">${days.map((d) => html`<section class="pl-day${d.date === today ? ' today' : ''}" data-day="${d.date}"><h3>${d.label} <span class="meta">${Number(d.date.slice(8))}</span></h3>${events(d)}
<ul>${d.tasks.map((t) => dayTask(t, { csrf, back, days }))}</ul>${relances(d)}
${post('/candidatures/taches', csrf, back, html`<input type="hidden" name="due_on" value="${d.date}"><input type="text" name="title" placeholder="Ajouter…" required maxlength="200" aria-label="Nouvelle tâche du ${d.label}">`, 'pl-add')}</section>`)}</div>
${plan.weekend.tasks.length || plan.weekend.events.length ? html`<section><div class="sect2"><h2>Ce week-end</h2></div><div class="pl-day">${events(plan.weekend)}<ul>${plan.weekend.tasks.map((t) => dayTask(t, { csrf, back, days }))}</ul></div></section>` : ''}
<p class="meta" id="pl-toast" role="status" hidden></p>
<p class="meta">Glissez une tâche d’un jour à l’autre, ou passez par son menu « … ».</p>`;
}

function bilans({ review: r, saved, csrf }) {
  const base = `/organisation?onglet=bilans&type=${r.kind}`;
  const i = r.indicators;
  const back = `${base}&periode=${r.period}`;
  const next = r.kind === 'week' ? 'la semaine prochaine' : 'le mois prochain';
  const stat = (n, l) => html`<div class="stat"><b>${n}</b><span>${l}</span></div>`;
  return html`<div class="week-bar"><div class="arrows"><a class="btn" href="${base}&periode=${r.prev}" aria-label="Période précédente">←</a><a class="btn" href="${base}&periode=${r.next}" aria-label="Période suivante">→</a></div><h2>${periodFr(r.kind, r.period)}</h2><span class="seg"><a class="btn${r.kind === 'week' ? ' primary' : ''}" href="/organisation?onglet=bilans&type=week">Semaine</a><a class="btn${r.kind === 'month' ? ' primary' : ''}" href="/organisation?onglet=bilans&type=month">Mois</a></span></div>
<div class="stats">${stat(i.sent, 'candidatures')}${stat(i.responses, 'réponses')}${stat(i.interviews, 'entretiens')}${stat(i.relances, 'relances')}${stat(i.tasksDone, 'tâches faites')}</div>
<section class="card">${post('/organisation/bilan', csrf, back, html`<input type="hidden" name="kind" value="${r.kind}"><input type="hidden" name="period" value="${r.period}">
<label>Qu’est-ce qui a bien marché ?<textarea name="went_well" class="grow">${r.went_well}</textarea></label><label>Qu’est-ce que je change ${next} ?<textarea name="to_improve" class="grow">${r.to_improve}</textarea></label>
<label>Objectif suivant<textarea name="goals_next" class="grow">${r.goals_next}</textarea></label>
<div class="grid2"><label>Contacts pris dans mon réseau<input type="number" name="network_contacts" min="0" max="1000" value="${r.network_contacts ?? ''}"></label><label>Mon moral, de 1 à 10<input type="number" name="mood" min="1" max="10" value="${r.mood ?? ''}"></label></div>
<label>Notes<textarea name="notes" class="grow">${r.notes}</textarea></label><div class="actions"><button class="primary">Enregistrer</button>${r.updated_at ? html`<span class="meta">Enregistré le ${momentFr(r.updated_at)}</span>` : ''}</div>`)}</section>
${saved.length ? html`<p class="meta">Bilans gardés : ${saved.map((k, n) => html`${n ? ', ' : ''}<a href="${base}&periode=${k.period}">${periodFr(r.kind, k.period)}</a>`)}</p>` : ''}`;
}

export function organisationPage(d) {
  const { onglet, msg, err } = d;
  const sub = onglet === 'planning' || onglet === 'bilans';
  const inner = sub ? (onglet === 'planning' ? planning(d) : bilans(d)) : board(d);
  const title = sub ? ORG_TABS.find(([k]) => k === onglet)[1] : 'Organisation';
  const links = html`<a class="btn" href="/organisation?onglet=planning">${icon('calendar')} La semaine</a><a class="btn" href="/organisation?onglet=bilans">${icon('chart')} Mon bilan</a><a class="btn" href="/organisation/modeles">${icon('list')} Modèles de listes</a>`;
  return layout({
    title, msg, err,
    body: html`${sub ? html`<p class="crumb"><a href="/organisation">← Organisation</a></p>` : ''}<div class="page-head"><h1>${title}</h1>${sub ? '' : html`<div class="actions org-links">${links}</div>`}</div>${inner}`,
  });
}
