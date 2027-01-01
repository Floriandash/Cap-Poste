/** Petits composants d'affichage partagés par toutes les pages. Aucun script : tout fonctionne en HTML et CSS. */
import { html } from './html.js';
import { icon } from './icons.js';

/** Pastille de score : anneau rempli selon la note. Une offre pas encore notée reste neutre (jamais en rouge). */
export function scoreBadge(score, { scoreGood = 80, scoreReview = 60 } = {}, title = 'Score de compatibilité') {
  if (score === null || score === undefined) return html`<div class="score none" title="Pas encore notée">–</div>`;
  const cls = score >= scoreGood ? 'good' : score >= scoreReview ? 'mid' : 'low';
  return html`<div class="score ${cls}" style="--p:${Math.max(0, Math.min(100, Math.round(Number(score) || 0)))}" title="${title}">${score}</div>`;
}

/** Menu « … » : actions secondaires d'une carte. `items` : morceaux de HTML ; les vides sont ignorés. */
export function moreMenu(items, label = 'Autres actions') {
  const kept = items.filter((x) => x && String(x).trim());
  return kept.length ? html`<details class="more-menu" name="more-menu"><summary class="btn" title="${label}" aria-label="${label}">${icon('more')}</summary><div class="more-pop">${kept}</div></details>` : '';
}

/** Pages « Précédente / Suivante » d'une longue liste. `href(n)` donne l'adresse de la page n. */
export function pager({ page, pages, href }) {
  if (pages <= 1) return '';
  return html`<nav class="pager" aria-label="Pages">${page > 1 ? html`<a class="btn" rel="prev" href="${href(page - 1)}">← Précédente</a>` : html`<span></span>`}<span class="meta">Page ${page} sur ${pages}</span>${page < pages ? html`<a class="btn" rel="next" href="${href(page + 1)}">Suivante →</a>` : html`<span></span>`}</nav>`;
}

/** Lien de retour en haut de chaque page de réglages. */
export const settingsBack = html`<p class="crumb"><a href="/reglages">← Réglages</a></p>`;

/** Choix d'un fichier en un bouton : le fichier part dès qu'il est choisi (sans script : un bouton « Envoyer » apparaît). */
export const fileButton = ({ action, csrf, accept, label, cls = '' }) => html`<form class="file-btn" method="post" action="${action}" enctype="multipart/form-data"><input type="hidden" name="_csrf" value="${csrf}"><label class="btn ${cls}">${label}<input type="file" name="file" accept="${accept}" aria-label="${label}" data-autosubmit required></label><noscript><button>Envoyer</button></noscript></form>`;

/** Ligne qui s'ouvre : le nom, l'explication et la valeur actuelle restent visibles ; les champs apparaissent au clic. À placer dans `.open-list`. */
export const openRow = ({ id = '', title, text = '', value = '', edit = 'Modifier', open = false, badge = '', body }) => html`<details class="open-row"${id ? html` id="${id}"` : ''}${open ? html` open` : ''}><summary>${badge}<span class="t"><b>${title}</b>${text ? html`<span>${text}</span>` : ''}</span>${value ? html`<span class="val">${value}</span>` : ''}<span class="edit">${edit}</span></summary><div class="open-body">${body}</div></details>`;

/** Interrupteur : un seul bouton, qui dit son état aux lecteurs d'écran. Fonctionne sans script. */
export const switchForm = ({ action, csrf, on, label }) => html`<form method="post" action="${action}" class="switch-form"><input type="hidden" name="_csrf" value="${csrf}"><button class="switch" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${label}" title="${on ? 'Désactiver' : 'Activer'}"></button></form>`;
