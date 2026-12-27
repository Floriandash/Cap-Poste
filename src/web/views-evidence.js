/** Page « Mes réalisations » : ce qui appuie une candidature, rangé par employeur et par projet. Aucune écriture ici. */
import { html } from './html.js';
import { layout, csrfField } from './views.js';
import { profileHead } from './views-profil.js';
import { KINDS } from '../evidence/bank.js';

const SOURCE_FR = (s) => (s === 'saisie' ? 'ajoutée par vous' : s === 'portfolio' ? 'portfolio' : s === 'informations-lettres' ? 'informations pour les lettres' : s.startsWith('cv:') ? `CV ${s.slice(3)}` : s);
const NOT_A_UNIT = new Set(['par', 'pour', 'dans', 'avec', 'sur', 'des', 'les', 'puis', 'ainsi', 'dont', 'chez', 'lors', 'soit']);

/**
 * Chiffre à mettre en avant, repris tel quel du texte (« +35 % », « 800 utilisateurs ») ; rien si aucun n'est parlant.
 * Une année seule n'est pas un résultat.
 */
export function keyFigure(e) {
  if (e.detail?.figure) return e.detail.figure;
  const t = String(e.text ?? '');
  const amount = t.match(/[+−-]?\d+(?:[ \u00a0\u202f.,]\d+)*\s?(?:%|k€|M€|€)/);
  if (amount) return amount[0].trim();
  for (const m of t.matchAll(/(?<![\d/.-])(\d{1,3}(?:[ \u00a0\u202f.]\d{3})+|\d+)\s([a-zà-ÿ]{3,})/gi)) {
    if (/^(19|20)\d\d$/.test(m[1]) || NOT_A_UNIT.has(m[2].toLowerCase())) continue;
    return m[0];
  }
  return null;
}

/** Réalisations et projets rangés par employeur (le plus récent d'abord) ; sans employeur : à la fin. */
export function groupByPlace(items) {
  const groups = new Map();
  for (const e of items) {
    const name = e.detail?.employer || '';
    if (!groups.has(name)) groups.set(name, { name, title: e.detail?.title ?? null, period: e.detail?.period ?? null, last: '', items: [] });
    const g = groups.get(name);
    g.items.push(e);
    if (String(e.date ?? '') > g.last) g.last = String(e.date);
  }
  return [...groups.values()].sort((a, b) => (a.name ? 0 : 1) - (b.name ? 0 : 1) || b.last.localeCompare(a.last));
}

export function evidencePage({ items, hidden, counts, csrf, msg, err }) {
  const post = (action, inner, cls = 'inline') => html`<form method="post" action="${action}" class="${cls}">${csrfField(csrf)}${inner}</form>`;
  const remove = (e) => { const own = e.source === 'saisie'; return post(`/profil-candidature/${e.id}/retirer`, html`<button class="real-x" title="${own ? 'Supprimer' : 'Ne plus utiliser'}" aria-label="${own ? 'Supprimer' : 'Ne plus utiliser'} : ${e.text}">×</button>`); };
  const card = (e) => {
    const figure = keyFigure(e);
    return html`<li class="real" title="Source : ${SOURCE_FR(e.source)}">${figure ? html`<strong class="real-fig">${figure}</strong>` : ''}<p>${e.text}</p>${e.detail?.url || (!e.detail?.period && e.date) ? html`<div class="meta">${!e.detail?.period && e.date ? e.date : ''}${e.detail?.url && !e.detail?.period && e.date ? ' · ' : ''}${e.detail?.url ? html`<a href="${e.detail.url}" target="_blank" rel="noopener noreferrer">Voir le projet</a>` : ''}</div>` : ''}${remove(e)}</li>`;
  };
  const work = groupByPlace(items.filter((e) => ['realisation', 'projet', 'anecdote'].includes(e.kind)));
  const about = [['motivation', 'Ce qui me motive'], ['preference', 'Mes préférences'], ['disponibilite', 'Ma disponibilité']].map(([k, l]) => [l, items.filter((e) => e.kind === k)]).filter(([, l]) => l.length);
  return layout({
    title: 'Mes réalisations', msg, err,
    body: html`${profileHead({ current: '/profil-candidature', counts, csrf })}
<p class="lead">Pour chaque offre, l’outil choisit ici 3 à 5 exemples à citer dans votre lettre.</p>
<details class="card fold real-add"><summary>Ajouter une réalisation</summary>
${post('/profil-candidature/ajouter', html`<label>Décrivez-la en une phrase<input type="text" name="text" required maxlength="600" placeholder="Ex. : refonte de l’intranet, 800 utilisateurs, +35 % de visites en 6 mois"></label>
<div class="grid2"><label>C’est plutôt<select name="kind">${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}">${l}</option>`)}</select></label><label>Année<input type="text" name="date" maxlength="10" placeholder="2024"></label>
<label>Lien (facultatif)<input type="url" name="url" maxlength="500" placeholder="https://…"></label><label>Chiffre à mettre en avant (facultatif)<input type="text" name="figure" maxlength="120" placeholder="+35 %"></label></div>
<button class="primary">Ajouter</button>`, '')}</details>
${work.length ? work.map((g) => html`<section class="real-group"><h2>${g.name || (work.length > 1 ? 'Autres réalisations' : 'Vos réalisations')}</h2>${g.name && (g.title || g.period) ? html`<p class="meta">${[g.title, g.period].filter(Boolean).join(' · ')}</p>` : ''}<ul class="reals">${g.items.map(card)}</ul></section>`)
    : html`<div class="card"><p>Aucune réalisation pour l’instant. Importez un CV qui contient des résultats chiffrés, ou ajoutez-en une ci-dessus.</p></div>`}
${about.length ? html`<section class="real-group"><h2>À propos de moi</h2><div class="card"><dl class="real-about">${about.map(([l, list]) => html`<dt>${l}</dt><dd>${list.map((e) => html`<div class="real-line"><span>${e.text}</span>${remove(e)}</div>`)}</dd>`)}</dl></div></section>` : ''}
${hidden.length ? html`<details class="card fold"><summary>Réalisations mises de côté (${hidden.length})</summary><ul class="lines">${hidden.map((e) => html`<li><div class="t">${e.text}</div><div class="go">${post(`/profil-candidature/${e.id}/remettre`, html`<button>Remettre</button>`)}</div></li>`)}</ul></details>` : ''}
<div class="upkeep"><span class="meta">Reprises de vos CV, de vos informations pour les lettres et de votre portfolio.</span>${post('/profil-candidature/synchroniser', html`<button>Mettre à jour</button>`)}</div>`,
  });
}
