/** Sites d'emploi et pages carrière : les lignes de la page « Sites d'emploi ». Un interrupteur par site, le reste au clic. */
import { html } from './html.js';
import { csrfField } from './views.js';
import { icon } from './icons.js';
import { moreMenu, openRow, switchForm } from './ui.js';
import { SYSTEMS } from '../sources/career-pages.js';

const form = (action, csrf, inner) => html`<form method="post" action="${action}">${csrfField(csrf)}${inner}</form>`;

/** Une ligne par site : nom, ce qu'il contient, interrupteur. Le bouton « Lire dans mon navigateur » ne sort du menu que si le site refuse. */
export function siteRow(s, { csrf, busy }) {
  const browser = s.browser && !busy ? form(`/agregateurs/sites/${s.id}/navigateur`, csrf, html`<button>Lire dans mon navigateur</button>`) : '';
  return html`<div class="act-line site"><div class="t"><b>${s.label}</b><span>${s.kind}${s.enabled && s.refused ? ' · a refusé la lecture, en pause 24 h' : ''}</span></div>${s.refused ? browser : ''}
${moreMenu([s.refused ? '' : browser, form(`/agregateurs/source/${s.id}/test`, csrf, html`<button>Tester</button>`), html`<a class="btn" href="${s.url}" target="_blank" rel="noopener noreferrer">Ouvrir le site ↗</a>`], `Autres actions : ${s.label}`)}
${switchForm({ action: `/agregateurs/source/${s.id}/toggle`, csrf, on: s.enabled, label: s.label })}</div>`;
}

/** Comment les sites sont lus : une explication, repliée sous la liste. */
export const readingHelp = html`<details class="fold"><summary>Comment ces sites sont-ils lus ?</summary><p class="meta">Les sites activés sont lus à chaque recherche, avec vos métiers et votre zone. Un site qui refuse n'est jamais forcé : il est laissé tranquille 24 h.</p>
<p class="meta">« Lire dans mon navigateur » ouvre une fenêtre sur votre ordinateur, qui fait la recherche à petite vitesse : cinq recherches et quinze annonces au plus. Si le site affiche une vérification, vous la passez vous-même ; sinon la lecture s'arrête au bout de trois minutes.</p>
<p class="meta">HelloWork interdit les programmes dans ses conditions d'utilisation. Vous choisissez de le lire ainsi, pour votre usage personnel ; le risque est un blocage temporaire. Ajouter une annonce par son lien reste la voie la plus sûre.</p>
<p class="meta">Cadremploi, APEC et Welcome to the Jungle refusent la lecture automatique : ils ne sont pas dans cette liste. Pour une annonce de ces sites, <a href="/add">collez son lien</a> ou utilisez le marque-page de la même page.</p></details>`;

export function careersRow({ careers, csrf }) {
  return openRow({
    id: 'carrieres', title: 'Pages carrière d’entreprises', text: 'suivre les offres d’une entreprise précise', value: careers.length ? `${careers.length} suivie${careers.length > 1 ? 's' : ''}` : 'aucune', edit: careers.length ? 'Modifier' : 'Ajouter',
    body: html`<p class="meta">Collez l'adresse de la page « Nous rejoindre » d'une entreprise : ses nouvelles offres arrivent dans votre liste.</p>
<form method="post" action="/agregateurs/carrieres/ajouter" class="inline-form">${csrfField(csrf)}<label class="sr" for="cp_url">Adresse de la page carrière</label><input type="text" id="cp_url" name="url" inputmode="url" autocomplete="off" placeholder="https://jobs.lever.co/entreprise"><label class="sr" for="cp_name">Nom de l'entreprise (facultatif)</label><input type="text" id="cp_name" name="name" maxlength="60" placeholder="Nom (facultatif)"><button>${icon('plus')} Suivre</button></form>
${careers.length ? html`<ul class="act-list" style="margin-top:12px">${careers.map((p) => html`<li><div class="t"><b>${p.name}</b><span><a href="${p.url}" target="_blank" rel="noopener noreferrer">${p.url}</a></span></div><div class="go">${form(`/agregateurs/carrieres/${p.i}/supprimer`, csrf, html`<button>Ne plus suivre</button>`)}</div></li>`)}</ul>` : ''}
<p class="meta">Pages lisibles : celles faites avec ${Object.values(SYSTEMS).map((s) => s.label).join(', ')}. L'outil le reconnaît tout seul et vous le dit sinon.</p>`,
  });
}
