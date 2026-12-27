/**
 * Onglets d'une candidature (suivi, entretien, contacts, notes et tâches), affichés par la page unique de views-dossier.js,
 * et l'éditeur des modèles de listes. Aucune écriture ici : les formulaires envoient vers routes-fiche.js.
 */
import { newsCard, contactButtons } from './views-nouvelles.js';
import { isSilent } from '../tracking.js';
import { detailFr } from '../suivi-data.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, csrfField, outcomeCard } from './views.js';
import { statusBox, echangesTab } from './views-reponses.js';
import { dateFr, momentFr } from '../util/date.js';
import { PRIORITIES, INTERVIEW_FIELDS } from '../organisation.js';

const day = (iso) => (iso ? dateFr(iso) : '');
const when = (iso) => (iso ? momentFr(iso) : '');
const post = (action, csrf, back, inner, cls = '') => html`<form method="post" action="${action}" class="${cls}">${csrfField(csrf)}<input type="hidden" name="back" value="${back}">${inner}</form>`;
const prioSelect = (cur) => html`<select name="priority" aria-label="Priorité">${Object.entries(PRIORITIES).map(([k, l]) => html`<option value="${k}"${k === cur ? raw(' selected') : ''}>${l}</option>`)}</select>`;
const bar = (p) => html`<div class="bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${p.pct}"><i style="width:${p.pct}%"></i></div>`;

function taskRow(t, { csrf, back }) {
  return html`<li class="task${t.done_at ? ' done' : ''}">
${post(`/taches/${t.id}/cocher`, csrf, back, html`<input type="hidden" name="done" value="${t.done_at ? '0' : '1'}"><button class="chk" aria-label="${t.done_at ? 'Décocher' : 'Cocher'} : ${t.title}">${t.done_at ? icon('check') : icon('box')}</button>`, 'inl')}
<span class="task-title">${t.title}</span>${t.priority === 'high' ? html` <span class="chip warn">Haute</span>` : ''}${t.due_on ? html` <span class="meta">· ${dateFr(t.due_on)}</span>` : ''}${t.description ? html`<div class="meta">${t.description}</div>` : ''}
<details class="task-edit"><summary aria-label="Modifier la tâche">${icon('note')}</summary>${post(`/taches/${t.id}/modifier`, csrf, back, html`<input type="text" name="title" value="${t.title}" required maxlength="200" aria-label="Titre"><input type="text" name="description" value="${t.description ?? ''}" placeholder="Description" aria-label="Description"><input type="date" name="due_on" value="${t.due_on ?? ''}" aria-label="Échéance">${prioSelect(t.priority)}<button class="btn">Enregistrer</button>`)}${post(`/taches/${t.id}/supprimer`, csrf, back, html`<button class="btn" data-confirm="Supprimer cette tâche ?">Supprimer</button>`)}</details></li>`;
}

/** Une liste de tâches : avancement, tâches, ajout, duplication, modèle. */
export function checklistCard(l, { csrf, back, templatesLink = false }) {
  return html`<section class="card checklist"><div class="cl-head"><h3 style="margin:0">${l.title}</h3><span class="pill">${l.progress.done}/${l.progress.total} · ${l.progress.pct} %</span></div>${bar(l.progress)}
<ul class="tasks">${l.tasks.map((t) => taskRow(t, { csrf, back }))}</ul>
${post('/candidatures/taches', csrf, back, html`<input type="hidden" name="liste" value="${l.id}"><input type="text" name="title" placeholder="Ajouter une tâche" required maxlength="200" aria-label="Nouvelle tâche"><input type="date" name="due_on" aria-label="Échéance"><button class="btn">Ajouter</button>`, 'add-task')}
<details class="cl-more"><summary>Options de la liste</summary><div class="cl-actions">
${post(`/listes/${l.id}/renommer`, csrf, back, html`<input type="text" name="title" value="${l.title}" required maxlength="120" aria-label="Nom de la liste"><button class="btn">Renommer</button>`)}
${post(`/listes/${l.id}/dupliquer`, csrf, back, html`<button class="btn">Dupliquer</button>`)}
${post(`/listes/${l.id}/modele`, csrf, back, html`<input type="text" name="name" value="${l.title}" maxlength="80" aria-label="Nom du modèle"><button class="btn">Enregistrer comme modèle</button>`)}
${post(`/listes/${l.id}/supprimer`, csrf, back, html`<button class="btn" data-confirm="Supprimer la liste « ${l.title} » et ses tâches ?">Supprimer la liste</button>`)}</div></details></section>`;
}

/** Ajout d'une liste : vide, ou depuis un modèle. */
export const newListForm = ({ csrf, back, templates, applicationId = null }) => html`<div class="card"><h3 style="margin-top:0">Ajouter une liste</h3>
${post('/listes/ajouter', csrf, back, html`${applicationId ? html`<input type="hidden" name="application" value="${applicationId}">` : ''}<label>Modèle<select name="modele"><option value="">Liste vide</option>${templates.map((t) => html`<option value="${t.id}">${t.name} (${t.items.length} tâches)</option>`)}</select></label><label>Nom (facultatif avec un modèle)<input type="text" name="title" maxlength="120"></label><button class="btn">Ajouter</button>`, 'grid-form')}
<p class="meta"><a href="/organisation/modeles">Gérer mes modèles de listes</a></p></div>`;

/** Sans réponse : la question après 3 semaines ; la relance seulement si l'on sait qui joindre, sinon l'ajout d'un contact. */
function relanceBox({ app, csrf, back, base }) {
  if (app.status !== 'APPLIED' || app.response_at) return '';
  const decide = (value, label) => post(`${base}/relance-decision`, csrf, back, html`<input type="hidden" name="value" value="${value}"><button class="btn">${label}</button>`);
  const days = Math.floor((Date.now() - new Date(app.applied_at)) / 86400_000);
  const ask = isSilent(app) ? newsCard({ jobId: app.job_id, days, csrf, back }) : '';
  if (!app.has_contact) return html`${ask}<div class="card" id="contact"><h3 style="margin-top:0">Aucun contact connu</h3><p class="meta">Sans téléphone ni e-mail, aucune relance ne vous est proposée.</p>
${post(`${base}/contacts`, csrf, back, html`<input type="email" name="email" placeholder="E-mail" aria-label="E-mail"><input type="tel" name="phone" placeholder="Téléphone" aria-label="Téléphone"><button class="btn">Ajouter</button>`, 'grid-form')}<p><a href="/offer/${app.job_id}/interlocuteur">Chercher un contact</a></p></div>`;
  const off = app.relance_decision === 'pas_de_relance';
  return html`${ask}<div class="card" id="contact"><h3 style="margin-top:0">Relancer</h3><p class="meta">${off ? 'Vous avez choisi de ne pas relancer.' : app.relance_at ? `Dernière relance le ${dateFr(app.relance_at)}.` : 'Conseillé une semaine après l’envoi.'}</p><div class="actions">${contactButtons(app)}${off ? decide('', 'Reprendre les rappels') : html`${post(`/suivi/${app.job_id}/etape`, csrf, back, html`<input type="hidden" name="kind" value="relance"><button class="btn">Relance faite</button>`)}${decide('pas_de_relance', 'Ne pas relancer')}`}</div></div>`;
}

/** Copies gardées : ce qui a été approuvé et envoyé, et les versions successives de la lettre. */
export function versionsFold({ snapshots, versions }) {
  if (!snapshots.length && !versions.length) return '';
  return html`<details class="card fold part" id="versions"><summary><h2>Versions gardées</h2></summary><h3>Ce qui a été approuvé et envoyé</h3>${snapshots.length ? snapshots.map((s) => html`<details><summary><b>${s.kind === 'sent' ? 'Envoyé' : 'Approuvé'}</b> le ${when(s.at)}${s.cv_label ? html` · CV : ${s.cv_label}` : ''}${s.recipient ? html` · ${s.recipient}` : ''}</summary>${s.email_subject ? html`<p class="meta">Objet : ${s.email_subject}</p>` : ''}<pre class="desc-full">${s.cover_letter ?? 'Pas de lettre.'}</pre></details>`) : html`<p class="meta">Rien pour l’instant : une copie est gardée à l’approbation et à l’envoi.</p>`}
<h3>Versions de la lettre</h3>${versions.length ? versions.map((v) => html`<details><summary>${when(v.created_at)} · ${v.mode === 'short' ? 'message court' : 'lettre'}${v.engine ? html` · ${v.engine}` : ''}</summary><pre class="desc-full">${v.text}</pre></details>`) : html`<p class="meta">Aucune version enregistrée.</p>`}</details>`;
}

/** Suivi : le statut, la relance, les étapes, les réponses reçues, puis tout ce qui s'est passé. */
export function suiviTab({ o: offer, app, state, contacts, lists, events, messages, sent, revisions, snapshots, versions, insight, origin, beforeRefusal, csrf, back, base: offerBase }) {
  const base = `/candidature/${app.job_id}`;
  const main = contacts[0];
  const open = app.applied_at && !['REJECTED', 'OFFER', 'CLOSED'].includes(app.status);
  return html`<div class="grid2">${statusBox({ app, csrf, back, before: beforeRefusal })}<div class="card"><h3 style="margin-top:0">En bref</h3><dl class="facts"><div><dt>État du suivi</dt><dd>${state.label}</dd></div><div><dt>Envoi</dt><dd>${app.applied_at ? dateFr(app.applied_at) : 'pas encore envoyée'}</dd></div><div><dt>Origine</dt><dd>${origin}</dd></div>
<div><dt>Prochaine action</dt><dd>${state.next ? html`${state.next.text} <span class="meta">${String(state.next.date).includes('T') ? momentFr(state.next.date) : dateFr(state.next.date)}</span>` : 'aucune'}</dd></div><div><dt>Contact</dt><dd>${main ? html`${[main.name, main.email && html`<a href="mailto:${main.email}">${main.email}</a>`, main.phone].filter(Boolean).map((x, i) => html`${i ? ' · ' : ''}${x}`)}` : html`<a href="${offerBase}?onglet=contacts">ajouter</a>`}</dd></div></dl></div>
${relanceBox({ app, csrf, back, base })}
<div class="card"><h3 style="margin-top:0">Noter une étape</h3>${open ? post(`/suivi/${app.job_id}/etape`, csrf, back, html`<select name="kind" aria-label="Étape"><option value="appel">Appel</option><option value="entretien">Entretien</option><option value="relance">Relance faite</option><option value="refus">Refus</option></select><input type="datetime-local" name="at" aria-label="Date"><input type="text" name="place" placeholder="Lieu (entretien)" aria-label="Lieu"><button class="btn">Enregistrer l’étape</button>`, 'grid-form') : html`<p class="meta">${app.applied_at ? 'Cette candidature est close.' : 'Les étapes de suivi s’ouvrent une fois la candidature envoyée.'}</p>`}</div></div>
${outcomeCard({ o: offer, app, csrf })}
${insight ? html`<h2 class="sec">Enseignements du refus</h2><div class="card"><p>${insight.reason ?? 'Aucune raison explicite.'}</p><p class="meta">${insight.experience_level ?? ''} ${insight.profile_type ?? ''}</p></div>` : ''}
<h2 class="sec" id="echanges">Échanges</h2>${echangesTab({ app, messages, sent, csrf, back })}
${lists.length ? html`<h2 class="sec">Tâches</h2><div class="card">${lists.map((l) => html`<div class="cl-mini"><b>${l.title}</b> <span class="meta">${l.progress.done}/${l.progress.total}</span>${bar(l.progress)}</div>`)}<p class="meta"><a href="${offerBase}?onglet=notes">Ouvrir mes listes</a></p></div>` : ''}
<h2 class="sec" id="historique">Historique</h2><div class="card">${events.length ? html`<ul class="tl">${events.map((e) => html`<li><span class="tl-time">${when(e.at)}</span><div><b>${e.label}</b>${e.detail ? html`<div class="meta">${e.detail}</div>` : ''}</div></li>`)}</ul>` : html`<p class="meta">Aucune étape enregistrée.</p>`}<p class="meta"><a href="/candidatures?vue=chronologie&job=${app.job_id}">Voir dans la chronologie</a></p>
${revisions.length ? html`<details><summary>Modifications des textes (${revisions.length})</summary><table><tbody>${revisions.map((r) => html`<tr><td>${when(r.at)}</td><td>${r.actor}</td><td>${r.field}</td></tr>`)}</tbody></table></details>` : ''}</div>`;
}

export function contactsTab({ o: offer, app, contacts, csrf, back }) {
  const base = `/candidature/${app.job_id}`;
  return html`<div class="grid2"><div class="card"><h3 style="margin-top:0">L’entreprise et le poste</h3>
${post(`${base}/infos`, csrf, back, html`<label>Site Internet<input type="text" name="company_site" value="${app.company_site ?? ''}" placeholder="https://…"></label><label>Adresse<input type="text" name="company_address" value="${app.company_address ?? ''}"></label><label>Priorité du dossier${prioSelect(app.priority)}</label><button class="btn">Enregistrer</button>`, 'grid-form')}
<dl class="facts"><div><dt>Annonce</dt><dd>${offer.url ? html`<a href="${offer.url}" target="_blank" rel="noopener noreferrer">Ouvrir l’annonce ↗</a>` : '—'}</dd></div>${app.company_site ? html`<div><dt>Site</dt><dd><a href="${app.company_site}" target="_blank" rel="noopener noreferrer">${app.company_site}</a></dd></div>` : ''}</dl></div>
<div class="card"><h3 style="margin-top:0">Recruteur et interlocuteurs</h3><p><a class="btn" href="/offer/${app.job_id}/interlocuteur">Trouver le bon interlocuteur</a></p>
${contacts.length ? html`<ul class="contacts">${contacts.map((c) => html`<li><b>${c.name ?? c.email ?? c.phone}</b>${c.role ? html` <span class="meta">· ${c.role}</span>` : ''}<div class="meta">${[c.email && html`<a href="mailto:${c.email}">${c.email}</a>`, c.phone].filter(Boolean).map((x, i) => html`${i ? ' · ' : ''}${x}`)}</div>${post(`${base}/contacts/${c.id}/supprimer`, csrf, back, html`<button class="btn" data-confirm="Supprimer ce contact ?">Supprimer</button>`)}</li>`)}</ul>` : html`<p class="meta">Aucun contact enregistré.</p>`}
${post(`${base}/contacts`, csrf, back, html`<input type="text" name="name" placeholder="Nom" aria-label="Nom"><input type="text" name="role" placeholder="Fonction" aria-label="Fonction"><input type="email" name="email" placeholder="E-mail" aria-label="E-mail"><input type="tel" name="phone" placeholder="Téléphone" aria-label="Téléphone"><button class="btn">Ajouter le contact</button>`, 'grid-form')}</div></div>`;
}

export function entretienTab({ app, interview, prep, csrf, back }) {
  const base = `/candidature/${app.job_id}`;
  return html`<div class="card"><h3 style="margin-top:0">Date, heure et lieu</h3><p>${app.interview_at ? html`<b>${momentFr(app.interview_at)}</b>${app.interview_place ? html` · ${app.interview_place}` : ''}` : 'Aucun entretien planifié.'}</p>
${app.applied_at && !['REJECTED', 'OFFER', 'CLOSED'].includes(app.status) ? post('/suivi/' + app.job_id + '/etape', csrf, back, html`<input type="hidden" name="kind" value="entretien"><input type="datetime-local" name="at" value="${app.interview_at ?? ''}" required aria-label="Date et heure"><input type="text" name="place" value="${app.interview_place ?? ''}" placeholder="Lieu ou lien de visioconférence" aria-label="Lieu"><button class="btn">${app.interview_at ? 'Modifier' : 'Planifier'}</button>`, 'grid-form') : ''}
${app.interview_at ? html`<p><a class="btn" href="/suivi/${app.job_id}/agenda.ics?type=tout">Ajouter à mon agenda (.ics)</a>${['INTERVIEW', 'OFFER'].includes(app.status) ? html` <a class="btn" href="/offer/${app.job_id}/interview">Préparation complète</a>` : ''}</p>` : ''}</div>
<div class="card"><h3 style="margin-top:0">Ma préparation</h3><p class="meta">Chaque champ est enregistré tel que vous l’écrivez. Le préremplissage ne touche jamais un champ déjà rempli.</p>
${post(`${base}/entretien`, csrf, back, html`${Object.entries(INTERVIEW_FIELDS).map(([k, l]) => html`<label>${l}<textarea name="${k}" rows="${k === 'format' ? 2 : 4}">${interview[k] ?? ''}</textarea></label>`)}<div class="actions"><button class="btn">Enregistrer</button></div>`, 'grid-form')}
${post(`${base}/entretien/preremplir`, csrf, back, html`<button class="btn" ${prep ? '' : raw('disabled')}>Préremplir à partir de mon profil et de l’annonce</button>`)}</div>`;
}

export function notesTab({ app, notes, lists, templates, csrf, back }) {
  const base = `/candidature/${app.job_id}`;
  return html`<div class="grid2"><div><h2 class="sec">Notes</h2>${app.notes ? html`<div class="card"><pre class="text">${detailFr(app.notes)}</pre></div>` : ''}<div class="card">${post(`${base}/notes`, csrf, back, html`<input type="text" name="title" placeholder="Titre (facultatif)" aria-label="Titre"><textarea name="body" rows="3" placeholder="Votre note…" required aria-label="Note"></textarea><button class="btn">Ajouter la note</button>`, 'grid-form')}</div>
${notes.map((n) => html`<article class="card note"><h3 style="margin:0">${n.title ?? 'Note'}</h3><div class="meta">${day(n.updated_at)}</div><details><summary>Modifier</summary>${post(`/notes/${n.id}/modifier`, csrf, back, html`<input type="text" name="title" value="${n.title ?? ''}" aria-label="Titre"><textarea name="body" rows="4" aria-label="Note">${n.body}</textarea><button class="btn">Enregistrer</button>`, 'grid-form')}${post(`/notes/${n.id}/supprimer`, csrf, back, html`<button class="btn" data-confirm="Supprimer cette note ?">Supprimer</button>`)}</details><p class="note-body">${n.body}</p></article>`)}
${notes.length ? '' : html`<p class="meta">Aucune note pour cette candidature.</p>`}</div>
<div><h2 class="sec">Tâches</h2><div class="card">${post('/candidatures/taches', csrf, back, html`<input type="hidden" name="job" value="${app.job_id}"><input type="text" name="title" placeholder="Tâche pour ce dossier" required maxlength="200" aria-label="Nouvelle tâche"><input type="date" name="due_on" aria-label="Échéance"><button class="btn">Ajouter</button>`, 'add-task')}</div>
${lists.map((l) => checklistCard(l, { csrf, back }))}${newListForm({ csrf, back, templates, applicationId: app.id })}</div></div>`;
}

/** Éditeur des modèles de listes : une ligne par tâche, avec une case « importante » et un nombre de jours. */
export function templatesPage({ templates, csrf, msg, err }) {
  const back = '/organisation/modeles';
  const row = (t, n) => html`<li><input type="text" name="t_${n}" value="${t?.title ?? ''}" maxlength="200" placeholder="Tâche" aria-label="Tâche ${n + 1}"><label class="tpl-days"><input type="number" name="j_${n}" value="${t?.offsetDays ?? ''}" min="0" max="365" aria-label="Jours après, tâche ${n + 1}"> jours après</label><label class="check"><input type="checkbox" name="i_${n}" value="1"${t?.priority === 'high' ? raw(' checked') : ''}> importante</label></li>`;
  const form = (t) => html`<form method="post" action="/organisation/modeles/enregistrer">${csrfField(csrf)}${t ? html`<input type="hidden" name="id" value="${t.id}">` : ''}<label>Nom<input type="text" name="name" value="${t?.name ?? ''}" required maxlength="80" placeholder="Après un entretien"></label>
<ul class="tpl-rows">${[...(t?.items ?? []), null, null, null, ...(t ? [] : [null, null])].map(row)}</ul><div class="actions"><button class="primary">${t ? 'Enregistrer' : 'Créer le modèle'}</button></div></form>`;
  return layout({
    title: 'Modèles de listes', msg, err,
    body: html`<p class="crumb"><a href="/organisation?onglet=listes">← Listes</a></p><div class="page-head"><h1>Modèles de listes</h1></div>
<p class="meta">Un modèle crée une liste de tâches toute prête. « 7 jours après » : la tâche est datée sept jours après la création de la liste. Videz une ligne pour la retirer ; trois lignes vides reviennent après chaque enregistrement.</p>
${templates.map((t) => html`<details class="card fold"><summary>${t.name} <span class="meta">${t.items.length} tâche${t.items.length > 1 ? 's' : ''}</span></summary>${form(t)}
<div class="actions">${post('/organisation/modeles/dupliquer', csrf, back, html`<input type="hidden" name="id" value="${t.id}"><button>Copier</button>`)}${post('/organisation/modeles/supprimer', csrf, back, html`<input type="hidden" name="id" value="${t.id}"><button data-confirm="Supprimer le modèle « ${t.name} » ?">Supprimer</button>`)}</div></details>`)}
<details class="card fold"${templates.length ? '' : raw(' open')}><summary>Nouveau modèle</summary>${form(null)}</details>`,
  });
}
