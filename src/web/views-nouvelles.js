/** « Avez-vous des nouvelles ? » et relances possibles : bloc de l'accueil, encart de la fiche, page « Sans réponse ». */
import { html, raw } from './html.js';
import { csrfField, layout } from './views.js';
import { settingsBack } from './ui.js';
import { QUIET_CHOICES, quietLabel } from '../nouvelles.js';
import { icon } from './icons.js';
import { dateFr } from '../util/date.js';

const form = (action, csrf, back, inner) => html`<form method="post" action="${action}" class="inline">${csrfField(csrf)}<input type="hidden" name="back" value="${back}">${inner}</form>`;
const s = (n) => (n > 1 ? 's' : '');
/** « 3 semaines », « 2 mois » : plus parlant qu'un nombre de jours. */
export const agoFr = (days) => (days < 14 ? `${days} jour${s(days)}` : days < 60 ? `${Math.floor(days / 7)} semaines` : `${Math.floor(days / 30)} mois`);

/** Réponses possibles, en un clic. « Pas de nouvelle » retire la candidature du suivi. */
export function newsButtons(jobId, csrf, back, { extra = '' } = {}) {
  const b = (value, label, title) => form(`/candidature/${jobId}/nouvelles`, csrf, back, html`<input type="hidden" name="value" value="${value}"><button title="${title}">${label}</button>`);
  return html`<div class="news-go">${b('rien', 'Pas de nouvelle', 'La retirer du suivi')}${b('refus', 'Refus', 'La réponse est négative')}${b('entretien', 'Entretien', 'Vous avez un entretien')}<details class="more-menu"><summary class="btn" title="Autres choix" aria-label="Autres choix">${icon('more')}</summary><div class="more-pop">${b('attendre', 'J’attends encore', 'La question reviendra dans 3 semaines')}${extra}</div></details></div>`;
}

/** Écrire ou appeler : seulement avec une adresse ou un numéro connu. */
export const contactButtons = (r) => html`${r.contact_mail ? html`<a class="btn" href="mailto:${r.contact_mail}?subject=${encodeURIComponent(`Suite à ma candidature : ${r.title ?? r.job_title ?? ''}`)}" title="${r.contact_mail}">${icon('mail')} Écrire</a>` : ''}${r.contact_phone ? html`<a class="btn" href="tel:${String(r.contact_phone).replace(/[^\d+]/g, '')}">${icon('phone')} ${r.contact_phone}</a>` : ''}`;
const who = (r, meta) => html`<div class="t"><a href="/candidature/${r.job_id}">${r.company ?? 'Entreprise non précisée'}</a><div class="meta">${r.title ?? r.job_title ?? ''}${meta ? html` · ${meta}` : ''}</div></div>`;

/** Fiche : la question, quand elle se pose. */
export const newsCard = ({ jobId, days, csrf, back }) => html`<div class="card"><h3>Avez-vous des nouvelles ?</h3><p class="meta">Candidature envoyée il y a ${agoFr(days)}, sans réponse enregistrée.</p>${newsButtons(jobId, csrf, back)}</div>`;

const FIRST = 8; // au-delà, la suite est repliée
/** « Faire le point » : la question d'abord, puis les relances réellement possibles ; le reste est replié. `quiet` : délai de sortie automatique, en jours. */
export function silentBody({ news, proposed, noContact, skipped, gone, quiet, csrf, today }) {
  const back = '/candidatures?vue=relances';
  const decide = (r, value, label) => form(`/candidature/${r.job_id}/relance-decision`, csrf, back, html`<input type="hidden" name="value" value="${value}"><button>${label}</button>`);
  const ask = (r) => html`<li>${who(r, `envoyée il y a ${agoFr(r.days)}`)}${newsButtons(r.job_id, csrf, back, { extra: contactButtons(r) })}</li>`;
  const fold = (id, title, hint, rows, render) => (rows.length ? html`<details class="card fold" id="${id}"><summary>${title} (${rows.length})</summary><p class="meta">${hint}</p><ul class="lines">${rows.map(render)}</ul></details>` : '');
  const rule = html`<p class="meta">${quiet ? `Sans nouvelle ${quietLabel(quiet)}, une candidature sort du suivi toute seule.` : 'Une candidature sans nouvelle reste dans le suivi tant que vous ne la retirez pas.'} <a href="/reglages/suivi">Changer</a></p>`;
  return html`<section class="card"><h2>Avez-vous des nouvelles ? ${news.total ? html`<span class="pill">${news.total}</span>` : ''}</h2>
${rule}
${news.total ? html`${news.total > 1 ? html`<details class="close-old"><summary class="btn">Pas de nouvelle pour les ${news.total}</summary>${form('/candidatures/nouvelles/classer', csrf, back, html`<span>Elles sortent toutes du suivi. Chacune peut y revenir.</span> <button class="primary">Confirmer</button>`)}</details>` : ''}
<ul class="lines news">${news.items.slice(0, FIRST).map(ask)}</ul>${news.items.length > FIRST ? html`<details class="news-rest"><summary>Voir les ${news.items.length - FIRST} suivantes</summary><ul class="lines news">${news.items.slice(FIRST).map(ask)}</ul></details>` : ''}` : html`<p class="empty">Rien à demander : aucune candidature n’attend depuis plus de 3 semaines.</p>`}</section>
${proposed.length ? html`<section class="card"><h2>Relances possibles <span class="pill">${proposed.length}</span></h2><p class="meta">Vous avez un téléphone ou une adresse pour celles-ci.</p>
<ul class="lines news">${proposed.map((r) => html`<li>${who(r, html`<span class="${r.due < today ? 'bad-text' : ''}">${r.due <= today ? 'à relancer maintenant' : `à relancer le ${dateFr(r.due)}`}</span>`)}<div class="news-go">${contactButtons(r)}${form(`/suivi/${r.job_id}/etape`, csrf, back, html`<input type="hidden" name="kind" value="relance"><button>Relance faite</button>`)}${decide(r, 'pas_de_relance', 'Ne pas relancer')}</div></li>`)}</ul></section>` : ''}
${fold('sans-contact', 'Aucun contact connu', 'Sans téléphone ni e-mail, aucune relance n’est proposée.', noContact, (r) => html`<li>${who(r, `envoyée le ${dateFr(r.applied_at)}`)}<div class="news-go"><a class="btn" href="/offer/${r.job_id}/interlocuteur">Trouver un contact</a></div></li>`)}
${fold('sans-relance', 'Sans relance, à votre demande', 'Vous avez choisi de ne pas relancer.', skipped, (r) => html`<li>${who(r, `envoyée le ${dateFr(r.applied_at)}`)}<div class="news-go">${decide(r, '', 'Revenir sur ce choix')}</div></li>`)}
${fold('retirees', 'Sorties du suivi', 'Sans nouvelles. Elles restent dans « Terminées », et une réponse reçue plus tard est quand même signalée.', gone, (r) => html`<li>${who(r, `envoyée le ${dateFr(r.applied_at)}, ${r.auto ? 'sortie toute seule' : 'retirée par vous'} le ${dateFr(r.closed_at)}`)}<div class="news-go">${form(`/candidature/${r.job_id}/remettre`, csrf, back, html`<button>Remettre dans le suivi</button>`)}</div></li>`)}`;
}

/** Réglages, « Suivi » : le délai de sortie automatique. */
export const suiviSettingsPage = ({ days, csrf, msg, err }) => layout({
  title: 'Suivi sans nouvelles', msg, err,
  body: html`${settingsBack}<div class="page-head"><h1>Suivi sans nouvelles</h1></div>
<section class="card"><form method="post" action="/reglages/suivi">${csrfField(csrf)}<fieldset class="choice"><legend>Retirer du suivi une candidature restée sans nouvelle</legend>${QUIET_CHOICES.map(([d, l]) => html`<label><input type="radio" name="days" value="${d}"${d === days ? raw(' checked') : ''}> ${l}</label>`)}</fieldset>
<div class="actions"><button class="primary">Enregistrer</button></div></form>
<p class="meta">Rien n’est effacé : la candidature passe dans « Terminées », compte toujours dans vos statistiques et peut revenir dans le suivi en un clic.</p></section>`,
});
