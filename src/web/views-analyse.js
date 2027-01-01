/** ANALYSE : chiffres de la recherche (calculés depuis la base) et améliorations d'offre. Aucun appel à l'IA à l'affichage. */
import { nb } from '../util/accord.js';
import { html } from './html.js';
import { layout, csrfField, tabs as uTabs } from './views.js';

const fr = (n) => (n == null ? '—' : `${String(n).replace('.', ',')} %`);
const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const monthLabel = (m) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const SERIES = [['applied', 'Envoyées'], ['responses', 'Réponses'], ['interviews', 'Entretiens']];
const post = (action, csrf, label, cls = '') => html`<form method="post" action="${action}">${csrfField(csrf)}<button class="${cls}">${label}</button></form>`;
const dateFr = (iso) => String(iso).slice(0, 10).split('-').reverse().join('/');

/** Échelle « ronde » : 0, moitié, maximum. */
function niceMax(v) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 4, 5, 6, 8, 10].map((k) => k * p).find((x) => x >= v && x % 2 === 0) ?? 10 * p;
}

/** Colonnes groupées par mois : une seule échelle, légende, détail au survol ou au clavier ; le tableau est gardé pour les lecteurs d'écran. */
export function monthlyChart(monthly) {
  const max = niceMax(Math.max(0, ...monthly.flatMap((m) => SERIES.map(([k]) => m[k]))));
  return html`<div class="chart-legend">${SERIES.map(([k, l]) => html`<span><i class="s-${k}"></i>${l}</span>`)}</div>
<div class="mchart" role="group" aria-label="Évolution mensuelle"><div class="grid" aria-hidden="true">${[max, max / 2, 0].map((v) => html`<span>${v}</span>`)}</div>
<div class="months">${monthly.map((m) => html`<div class="mo" tabindex="0" aria-label="${monthLabel(m.month)} : ${SERIES.map(([k, l]) => `${m[k]} ${l.toLowerCase()}`).join(', ')}"><div class="cols">${SERIES.map(([k]) => html`<i class="s-${k}" style="height:${(100 * m[k]) / max}%"></i>`)}</div><span class="ml">${MONTHS[Number(m.month.slice(5)) - 1]}</span>
<div class="tip" aria-hidden="true"><b>${monthLabel(m.month)}</b>${SERIES.map(([k, l]) => html`<span><i class="s-${k}"></i>${l} <b>${m[k]}</b></span>`)}</div></div>`)}</div></div>
<div class="sr"><table><caption>Chiffres par mois</caption><thead><tr><th>Mois</th>${SERIES.map(([, l]) => html`<th>${l}</th>`)}</tr></thead><tbody>${monthly.map((m) => html`<tr><td>${monthLabel(m.month)}</td>${SERIES.map(([k]) => html`<td>${m[k]}</td>`)}</tr>`)}</tbody></table></div>`;
}

const legend = () => html`<div class="chart-legend">${SERIES.map(([k, l]) => html`<span><i class="s-${k}"></i>${l}</span>`)}</div>`;

/** Du premier envoi à l'entretien : trois barres à la même échelle. */
function funnel(t, rates) {
  const rows = [['applied', 'Envoyées', t.applications, ''], ['responses', 'Réponses', t.responses, fr(rates.response)], ['interviews', 'Entretiens', t.interviews, fr(rates.interview)]];
  return html`<ul class="an-bars">${rows.map(([k, l, n, rate]) => html`<li><div class="an-row"><b>${l}</b><span>${n}${rate ? html` <span class="meta">${rate}</span>` : ''}</span></div><div class="an-track"><i class="s-${k}" style="width:${t.applications ? Math.min(100, (100 * n) / t.applications) : 0}%"></i></div></li>`)}</ul>`;
}

/** Une répartition (par site, métier…) : une barre par groupe, dont la part qui a répondu et celle qui a mené à un entretien. */
function breakdown(title, list, best) {
  if (list.length < 2) return ''; // un seul groupe : rien à comparer
  const max = Math.max(1, ...list.map((g) => g.applications));
  const seg = (k, n) => (n > 0 ? html`<i class="s-${k}" style="width:${(100 * n) / max}%"></i>` : '');
  return html`<section class="card an-dim"><h3>${title}</h3>${best ? html`<p class="an-best">${best}</p>` : ''}<ul class="an-bars">${list.slice(0, 5).map((g) => {
    const resp = Math.min(g.responses, g.applications);
    const itw = Math.min(g.interviews, resp);
    return html`<li><div class="an-row"><b>${g.label ?? g.key}</b><span class="meta">${nb`${g.applications} envoyée(s) · ${g.responses} réponse(s) · ${g.interviews} entretien(s)`}</span></div><div class="an-track">${seg('interviews', itw)}${seg('responses', resp - itw)}${seg('applied', g.applications - resp)}</div></li>`;
  })}</ul></section>`;
}

const tabs = (cur) => uTabs([['/analytics', 'Chiffres'], ['/analytics?vue=ameliorations', 'Compétences demandées']], cur ? `/analytics?vue=${cur}` : '/analytics', 'Sections de l’analyse');
const kpi = (value, label, sub = '') => html`<div class="stat"><b>${value}</b><span>${label}</span>${sub ? html`<small class="meta">${sub}</small>` : ''}</div>`;

/** Compétences demandées souvent dans vos offres et absentes de votre profil : les cinq premières, avec le geste utile. */
function missingSkills(opp, csrf) {
  const items = (opp?.items ?? []).filter((i) => i.offers && i.status !== 'peu représenté').sort((x, y) => y.offers - x.offers);
  if (!items.length) return '';
  return html`<section class="sect" id="competences"><div class="sect-h"><h2>Compétences qui vous manquent souvent</h2><span class="meta">Sur ${opp.targeted} offres de vos métiers</span></div><div class="card"><ul class="lines">${items.slice(0, 5).map((i) => html`<li><div class="t"><b>${i.label}</b><div class="meta">Demandée dans ${i.offers} offre${i.offers > 1 ? 's' : ''} (${i.share} %) · ${i.status}</div></div><div class="go"><form method="post" action="/profile/ajouter/skill">${csrfField(csrf)}<input type="hidden" name="label" value="${i.label}"><input type="hidden" name="retour" value="analyse"><button>Je l’ai déjà fait</button></form></div></li>`)}</ul><p class="meta">« Je l’ai déjà fait » seulement si c’est vrai : la compétence rejoint votre profil et peut être citée dans vos lettres. L’outil ne l’ajoute jamais de lui-même.</p><div class="actions"><a class="btn" href="/profile">Voir mon profil</a><a class="btn" href="/analytics?vue=ameliorations">Toutes les compétences</a></div></div></section>`;
}

export function analyticsPage({ opp = null, a, notes, comment, canComment, csrf, msg, err }) {
  const t = a.totals;
  const DIMS = [['source', 'bySource', 'Par source'], ['role', 'byRole', 'Par métier'], ['location', 'byLocation', 'Par lieu'], ['cv', 'byCv', 'Par CV'], ['sector', 'bySector', 'Par secteur']];
  // un « meilleur » n'a de sens que s'il y a au moins deux groupes comparables aux résultats différents
  const differs = (dim) => new Set(a[dim].filter((g) => g.applications >= 3).map((g) => g.interviewRate)).size > 1;
  const best = (k, dim) => (a.best[k]?.interviews && differs(dim) ? html`Le mieux : <b>${a.best[k].label ?? a.best[k].key}</b>, ${fr(a.best[k].interviewRate)} d’entretiens` : '');
  const silent = [[7, '7 jours'], [14, '14 jours'], [30, '30 jours']];
  const days = a.delay.avgDays == null ? '—' : `${String(a.delay.avgDays).replace('.', ',')} j`;
  return layout({
    title: 'Analyse', msg, err,
    body: html`<h1>Analyse</h1>${tabs('')}
<div class="stats an-kpis">${kpi(t.applications, 'Candidatures envoyées', `${a.sent.week} cette semaine · ${a.sent.month} ce mois-ci`)}${kpi(fr(a.rates.response), 'Taux de réponse', nb`${t.responses} réponse(s)`)}${kpi(t.interviews, 'Entretiens', html`Taux d'entretien : ${fr(a.rates.interview)}`)}${kpi(days, 'Délai moyen de réponse', `sur ${nb`${a.delay.n} réponse(s)`}`)}</div>
${a.cautions.length ? html`<p class="an-note"><b>À lire avec prudence :</b> ${a.cautions.join(' ')}</p>` : ''}
<div class="an-two"><section class="card"><h2>Où en sont vos candidatures</h2>${t.applications ? html`${funnel(t, a.rates)}<p class="meta">${nb`${t.waiting} en attente · ${t.rejections} refus`}${t.offers ? nb` · ${t.offers} offre(s) reçue(s)` : ''}</p>` : html`<p class="empty">Les chiffres apparaîtront après votre première candidature envoyée.</p>`}
<h3>Sans réponse depuis</h3><div class="an-silent">${silent.map(([d, l]) => (a.noResponse[d] ? html`<a href="/candidatures?vue=liste&amp;sansReponse=${d}&amp;tri=sent&amp;sens=asc"><b>${a.noResponse[d]}</b><span>${l}</span></a>` : html`<div><b>0</b><span>${l}</span></div>`))}</div>${a.quiet ? html`<p class="meta">${nb`${a.quiet} candidature(s) sortie(s) du suivi, sans nouvelles.`} <a href="/candidatures?vue=relances#retirees">Voir</a></p>` : ''}</section>
<section class="card"><h2>Ce qu’il faut retenir</h2>${notes.length ? html`<ul class="lines">${notes.map((n) => html`<li><div class="t">${n.text}</div>${n.href ? html`<div class="go"><a class="btn" href="${n.href}">${n.action}</a></div>` : ''}</li>`)}</ul>` : html`<p class="empty">Les constats apparaîtront avec vos premiers résultats.</p>`}
${comment ? html`<div class="ai-note"><b>Commentaire de l’IA</b> <span class="meta">du ${dateFr(comment.at)}${comment.stale ? ' · vos chiffres ont changé depuis' : ''}</span><ul class="plain">${comment.lines.map((l) => html`<li>${l}</li>`)}</ul></div>` : ''}
${t.applications >= 5 && canComment ? html`<div class="actions">${post('/analytics/commentaire', csrf, comment ? 'Actualiser le commentaire de l’IA' : 'Demander un commentaire à l’IA')}</div><p class="meta">L’IA commente les chiffres ci-dessus ; elle ne les calcule pas.</p>` : ''}</section></div>
${t.applications ? html`<section class="card"><h2>Évolution mensuelle</h2>${monthlyChart(a.monthly)}</section>
<section class="sect"><div class="sect-h"><h2>Ce qui fonctionne le mieux</h2>${legend()}</div>${DIMS.some(([, dim]) => a[dim].length > 1) ? html`<div class="an-grid">${DIMS.map(([k, dim, title]) => breakdown(title, a[dim], best(k, dim)))}</div>` : html`<p class="meta">Les comparaisons s’affichent quand vos candidatures viennent de plusieurs sites, métiers ou lieux.</p>`}</section>` : ''}
${missingSkills(opp, csrf)}
<p class="meta an-how">Comment c’est calculé, sur votre ordinateur : une candidature compte dès qu’elle est envoyée ; une réponse est la première réponse humaine (les accusés automatiques ne comptent pas) ; un entretien est une invitation confirmée, un rendez-vous saisi ou le statut « Entretien ».</p>`,
  });
}

/** Améliorations d'offre : compétences demandées, refus et pistes. */
export function improvementsPage({ opp, byTarget, ideas, canIdeas, csrf, msg, err }) {
  const r = opp.refusals;
  return layout({
    title: 'Améliorations d’offre', msg, err,
    body: html`<h1 id="ameliorations">Analyse</h1>${tabs('ameliorations')}
<p class="meta">Compétences qui reviennent dans vos offres ciblées (${opp.targeted} offres analysées) ou dans des refus, mais absentes, non confirmées ou peu représentées dans votre profil. <b>Ce sont des constats, pas des acquis</b> : rien n'est ajouté à votre profil sans preuve.</p>
<div class="card">${opp.items.length ? html`<div class="table-wrap"><table><thead><tr><th>Compétence</th><th>Dans vos offres</th><th>Refus</th><th>Statut dans le profil</th></tr></thead><tbody>${opp.items.map((i) => html`<tr><td><b>${i.label}</b><div class="meta">${i.examples.join(' · ')}</div></td><td>${i.offers ? html`${i.offers} offre(s) · ${i.share} %` : '—'}</td><td>${i.refusals || '—'}</td><td>${i.status}<div class="meta">${i.note}</div></td></tr>`)}</tbody></table></div>` : html`<p class="meta">Aucun écart récurrent détecté pour l'instant.</p>`}</div>
${ideas?.lines?.length ? html`<h2>Pistes de l’IA (non acquises)</h2><div class="card"><p class="meta">Proposées le ${dateFr(ideas.at)}</p><ul class="plain">${ideas.lines.map((i) => html`<li>${i}</li>`)}</ul><p class="meta">Si vous menez réellement l'une de ces actions, ajoutez la preuve à votre CV puis relancez l'import.</p></div>` : ''}
${opp.items.length && canIdeas ? html`<div class="actions">${post('/analytics/pistes', csrf, ideas ? 'Actualiser les pistes' : 'Demander des pistes à l’IA')}</div>` : ''}
<h2>Ce que disent les refus</h2><div class="card"><p>${r.total} refus enregistré(s), dont ${r.withReason} avec une raison explicite.</p>${r.levels.length ? html`<ul class="plain">${r.levels.map((l) => html`<li>${l}</li>`)}</ul>` : ''}${r.profileTypes?.length ? html`<p class="meta">Profils retenus évoqués :</p><ul class="plain">${r.profileTypes.map((l) => html`<li>${l}</li>`)}</ul>` : ''}</div>
${byTarget.length ? html`<h2>Par métier recherché</h2><div class="card"><p class="meta">Une offre peut relever de plusieurs métiers (elle est comptée dans chacun).</p><div class="table-wrap"><table><thead><tr><th>Métier</th><th>Offres</th><th>Candidatures</th><th>Envoyées</th><th>Entretiens / offres</th></tr></thead><tbody>${byTarget.map((x) => html`<tr><td>${x.label}</td><td>${x.offers}</td><td>${x.applications}</td><td>${x.sent}</td><td>${x.interviews}</td></tr>`)}</tbody></table></div></div>` : ''}`,
  });
}
