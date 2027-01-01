/**
 * Page « Offres » : la liste à gauche, l'annonce à droite (une page à part sur téléphone). Aucun bouton dans la liste : la ligne entière
 * ouvre l'offre. La barre d'actions est la même ici et sur la page de l'offre.
 */
import { html, raw } from './html.js';
import { adMain, layout, postForm, statusChips, ficheFt, STATUS_FR } from './views.js';
import { moreMenu, pager } from './ui.js';
import { icon } from './icons.js';
import { adText } from './ad-text.js';
import { ALL_DATES, TABS, SORTS, isNew, placeOf } from '../offers-list.js';
import { PERIODS } from '../period.js';
import { foundAfter } from '../saved-searches.js';
import { nb } from '../util/accord.js';
import { alertSiteOf, isSpontaneous, originLabel, originOf, siteNameOf } from '../sources/labels.js';

const sourceOf = (o) => siteNameOf(o.url) ?? alertSiteOf(o.source) ?? (originOf(o.source) === 'jobspy' ? null : originOf(o.source) === 'other' ? null : originLabel(originOf(o.source)));

/** Lien vers l'annonce d'origine : le même nom partout. */
export const openAd = (o, cls) => adMain(o, cls);

const DAY = 86400_000;
/** « aujourd'hui », « hier », « il y a 4 j ». */
export function sinceFr(iso, now = Date.now()) {
  const t = Date.parse(iso ?? '');
  if (!Number.isFinite(t)) return '';
  const start = (x) => { const d = new Date(x); d.setHours(0, 0, 0, 0); return d.getTime(); };
  const n = Math.round((start(now) - start(t)) / DAY);
  return n <= 0 ? 'aujourd’hui' : n === 1 ? 'hier' : n < 60 ? `il y a ${n} j` : `il y a ${Math.floor(n / 30)} mois`;
}

export const scoreSquare = (score, { scoreGood = 80, scoreReview = 60 } = {}) => (score === null || score === undefined
  ? html`<span class="ms none" title="Pas encore notée">–</span>`
  : html`<span class="ms ${score >= scoreGood ? 'good' : score >= scoreReview ? 'mid' : 'low'}" title="Correspondance avec votre profil, sur 100">${score}</span>`);

/** Une offre sur une ligne. `flag` : ce qui la distingue (« Nouveau », ou l'état de la candidature). */
export function offerRow(r, { cfg, on = false, back = '', flag = null } = {}) {
  const f = flag ?? (isNew(r) ? html`<em>Nouveau</em>` : '');
  return html`<a class="offer-row${on ? ' on' : ''}" href="/offer/${r.id}${back}" data-offer="${r.id}"${on ? raw(' aria-current="true"') : ''}>${scoreSquare(r.score ?? r.match_score, cfg)}<span class="ot"><b>${r.title}</b><span>${[r.company ?? 'Entreprise non précisée', r.place ?? placeOf(r.location), r.contract_type].filter(Boolean).join(' · ')}</span></span><span class="od">${f}<span>${sinceFr(r.published_at ?? r.discovered_at)}</span></span></a>`;
}
const flagOf = (r, tab) => (tab === 'regarder' ? null : tab === 'gardees' ? (['READY', 'APPROVED'].includes(r.status) ? html`<em>${r.status === 'READY' ? 'Lettre prête' : 'Validée'}</em>` : '') : tab === 'envoyees' && r.status !== 'APPLIED' ? html`<em>${STATUS_FR[r.status] ?? r.status}</em>` : '');

// ── La barre d'actions d'une offre ───────────────────────────────────────────────────────────────────────────────

/**
 * Un seul bouton principal, puis « Garder pour plus tard » et « Pas intéressé », puis le lien vers le site.
 * `link` : à droite de la liste, le lien vers le site est déjà à côté du titre.
 * `prepareHref` : une étape manque (modèle de lettre) ; le bouton mène alors à l'explication au lieu de lancer la rédaction.
 */
export function offerActions({ o, app, csrf, back = '', prepareHref = null, extra = [], link = true }) {
  const base = `/offer/${o.id}`;
  const hidden = back ? html`<input type="hidden" name="back" value="${back}">` : '';
  const act = (path, inner) => postForm(`${base}/${path}`, csrf, html`${hidden}${inner}`, { cls: `act-${path}` });
  const no = act('dismiss', html`<button>Pas intéressé</button>`);
  const main = {
    DISCOVERED: prepareHref ? html`<a class="btn primary" href="${prepareHref}">Préparer ma candidature</a>` : postForm(`${base}/prepare`, csrf, html`<button class="primary">Préparer ma candidature</button>`),
    READY: html`<a class="btn primary" href="/a-valider?id=${o.id}">Relire ma candidature</a>`,
    APPROVED: html`<a class="btn primary" href="${base}?onglet=candidature">Terminer l’envoi</a>`,
    CLOSED: act('reopen', html`<button class="primary">Remettre dans mes offres</button>`),
  };
  main.REVIEW = main.DISCOVERED;
  const open = ['DISCOVERED', 'REVIEW'].includes(app.status);
  const keep = open ? act('garder', html`<input type="hidden" name="on" value="${app.kept_at ? '0' : '1'}"><button>${app.kept_at ? 'Ne plus garder' : 'Garder pour plus tard'}</button>`) : '';
  return html`<div class="offer-actions">${main[app.status] ?? html`<a class="btn primary" href="${base}?onglet=suivi">Voir le suivi</a>`}${keep}${open || app.status === 'READY' ? no : ''}${link ? openAd(o, 'open-ad') : ''}${moreMenu([ficheFt(o), ...extra])}</div>`;
}

/** Pourquoi cette note : ce que l'annonce demande et que votre profil contient, ou non. Rien d'autre que ces deux listes. */
export function whyLine({ score, wants = [] }) {
  const pick = (s) => wants.filter((w) => w.status === s && !/^Contrat /.test(w.text)).map((w) => w.text);
  const [ok, partial, missing] = ['ok', 'partial', 'missing'].map(pick);
  if (score === null || score === undefined) return '';
  return html`<div class="why-line"><b>${score} sur 100.</b>${ok.length ? html` Dans votre profil : ${ok.join(', ')}.` : ''}${partial.length ? html` À confirmer : ${partial.join(', ')}.` : ''}${missing.length ? html` Pas trouvé dans votre profil : ${missing.join(', ')}.` : ''}</div>`;
}

export const offerMeta = (o, app) => [app?.company ?? o.company ?? 'Entreprise non précisée', placeOf(o.location), isSpontaneous(o) ? null : o.contract_type, o.salary, o.remote].filter(Boolean).join(' · ');
export function publishedLine(o) {
  const when = sinceFr(o.published_at);
  const site = sourceOf(o);
  return isSpontaneous(o) ? '' : [when ? `Publiée ${when}` : `Trouvée ${sinceFr(o.discovered_at)}`, site ? `sur ${site}` : ''].join(' ').trim();
}

/** L'annonce à droite de la liste. */
export function offerPane({ o, app, cfg, csrf, back, wants, prepareHref }) {
  const short = o.rawMeta?.incomplete || o.rawMeta?.snippet || !String(o.description ?? '').trim();
  return html`<article class="offer-pane" data-offer="${o.id}"><div class="pane-head"><h2><a href="/offer/${o.id}">${o.title}</a></h2>${openAd(o)}</div>
<p class="meta">${offerMeta(o, app)}</p><p class="meta">${publishedLine(o)}${statusChips(o)}</p>
${offerActions({ o, app, csrf, back, prepareHref, link: false })}
${whyLine({ score: o.match_score ?? app.match_score, wants })}
${short ? html`<p class="msg">Cette annonce est incomplète. <a href="/offer/${o.id}#completer">La récupérer ou la compléter</a></p>` : ''}
${adText(o.description)}
<p class="meta"><a href="/offer/${o.id}">Ouvrir la page complète</a></p></article>`;
}

// ── La page ──────────────────────────────────────────────────────────────────────────────────────────────────────

const select = (name, label, options, current, all) => html`<label class="pick-one"><span class="sr">${label}</span><select name="${name}" data-autosubmit${current ? raw(' class="set"') : ''}><option value="">${all}</option>${options.map(([v, l]) => html`<option value="${v}"${v === current ? raw(' selected') : ''}>${l}</option>`)}</select></label>`;

/** Les recherches enregistrées, au-dessus des filtres : un clic les rejoue. La croix d'à côté n'apparaît que sur celle qui est ouverte. */
function savedBar({ saved, current, csrf, backQs, suggested }) {
  const active = saved.find((s) => s.qs === current);
  if (!saved.length && !suggested) return '';
  const action = active
    ? postForm(`/offres/recherches/${active.id}/supprimer`, csrf, html`<input type="hidden" name="back" value="${backQs}"><button class="linkish" data-confirm="Supprimer la recherche « ${active.name} » ? Les offres restent.">Supprimer</button>`)
    : suggested ? html`<details class="save-search"><summary>${icon('star')} Enregistrer cette recherche</summary>${postForm('/offres/recherches', csrf, html`<input type="hidden" name="qs" value="${current}"><input type="hidden" name="back" value="${backQs}"><input type="text" name="name" value="${suggested}" maxlength="40" required aria-label="Nom de la recherche"><button>Enregistrer</button>`)}</details>` : '';
  return html`<div class="saved">${saved.length ? html`<span class="saved-label">Mes recherches</span>` : ''}${saved.map((s) => html`<a class="saved-chip${s === active ? ' on' : ''}" href="/all?${s.qs}&recherche=${s.id}"${s === active ? raw(' aria-current="true"') : ''}>${s.name}${s.fresh ? html` <b>${nb`${s.fresh} nouvelle(s)`}</b>` : ''}</a>`)}${action}</div>`;
}

export function offersPage({ list, rows, f, cfg, csrf, targets = [], total, page, pages, href, pane = null, selectedId = null, backQs, saved = [], current = '', since = null, msg, err }) {
  const tab = TABS.find((t) => t.id === f.tab);
  const withCount = (xs, name = (k) => k) => xs.map(([k, n]) => [k, `${name(k)} (${n})`]);
  const keepSel = (xs, cur, name = (k) => k) => (cur && !xs.some(([k]) => k === cur) ? [[cur, name(cur)], ...xs] : xs);
  const filtered = Boolean(f.status || f.metier.length || f.lieu || f.contrat || f.origine.length || f.q || f.note || f.teletravail || f.contact);
  const site = f.origine[0] ?? '';
  const short = (k) => originLabel(k).replace(/ \(.*/, '').replace('JobSpy', 'Indeed, LinkedIn, Glassdoor').replace(/ d’entreprises$/, '');
  // nom proposé pour enregistrer : les critères choisis, en clair
  const suggested = [f.q, ...f.metier.map((id) => targets.find((t) => t.id === id)?.label), f.lieu, f.contrat, f.teletravail ? 'Télétravail' : '', f.contact ? 'Contact direct' : '', f.note ? `Note ${f.note}+` : '', ...f.origine.map(short)].filter(Boolean).join(' · ').slice(0, 40);
  return layout({
    title: 'Offres', msg, err,
    body: html`<div class="page-head"><h1>Offres</h1><div class="actions"><a class="btn" href="/add">${icon('link')} Ajouter une offre par lien</a>${moreMenu([
      html`<a class="btn" href="/swipe">Trier une par une</a>`, html`<a class="btn" href="/marche-cache">Entreprises sans annonce</a>`,
      postForm('/offres/nettoyer', csrf, html`<button title="Vérifie les annonces une par seconde. Réversible.">Écarter celles qui ne sont plus en ligne</button>`),
    ])}</div></div>
<nav class="utabs" aria-label="Mes offres">${TABS.map((t) => html`<a href="/all${t.id === 'regarder' ? '' : `?onglet=${t.id}`}" data-tab="${t.id}"${t.id === f.tab ? raw(' class="on" aria-current="page"') : ''}>${t.label} <small>${list.counts[t.id]}</small></a>`)}</nav>
${f.tab === 'regarder' ? savedBar({ saved, current, csrf, backQs, suggested }) : ''}
<form method="get" action="/all" class="offer-filters">${f.tab === 'regarder' ? '' : html`<input type="hidden" name="onglet" value="${f.tab}">`}${f.status ? html`<input type="hidden" name="status" value="${f.status}">` : ''}
<span class="find">${icon('search')}<input type="search" name="q" value="${f.q}" placeholder="Mot-clé : poste, entreprise, logiciel…" aria-label="Chercher dans les offres" maxlength="100"><button class="btn">Chercher</button></span><div class="chips">
<label class="pick-one"><span class="sr">Trier par</span><select name="tri" data-autosubmit>${SORTS.map((s) => html`<option value="${s.id}"${s.id === f.tri ? raw(' selected') : ''}>Tri : ${s.label}</option>`)}</select></label>
${f.tab === 'regarder' ? html`<label class="sr" for="periode">Publiées depuis</label><select id="periode" name="periode" data-autosubmit><option value="${ALL_DATES}"${f.periode === ALL_DATES ? raw(' selected') : ''}>Toutes les dates</option>${PERIODS.map((p) => html`<option value="${p.key}"${p.key === f.periode ? raw(' selected') : ''}>Depuis ${p.label.replace(/^la /, '')}</option>`)}</select>` : ''}
${select('note', 'Note minimale', [[cfg.scoreReview, `Note ${cfg.scoreReview} et plus`], [cfg.scoreGood, `Note ${cfg.scoreGood} et plus`]].map(([v, l]) => [String(v), l]), f.note ? String(f.note) : '', 'Toutes les notes')}
${targets.length > 1 ? select('metier', 'Métier', targets.map((t) => [t.id, t.label]), f.metier[0] ?? '', 'Tous les métiers') : ''}
${list.places.length > 1 || f.lieu ? select('lieu', 'Lieu', withCount(keepSel(list.places, f.lieu)), f.lieu, 'Tous les lieux') : ''}
${list.contracts.length > 1 || f.contrat ? select('contrat', 'Contrat', withCount(keepSel(list.contracts, f.contrat)), f.contrat, 'Tous les contrats') : ''}
${list.origins.length > 1 || site ? select('origine', 'Site', keepSel(list.origins, site).map(([k, n]) => [k, typeof n === 'number' ? `${short(k)} (${n})` : short(k)]), site, 'Tous les sites') : ''}
${list.remotes || f.teletravail ? html`<label class="chip-check"><input type="checkbox" name="teletravail" value="1"${f.teletravail ? raw(' checked') : ''} data-autosubmit> Télétravail</label>` : ''}
${list.reachable || f.contact ? html`<label class="chip-check" title="L’annonce donne un e-mail ou un téléphone"><input type="checkbox" name="contact" value="1"${f.contact ? raw(' checked') : ''} data-autosubmit> Contact direct</label>` : ''}
<noscript><button class="btn">Appliquer</button></noscript>${filtered ? html`<a class="clear" href="/all${f.tab === 'regarder' ? '' : `?onglet=${f.tab}`}">Effacer les filtres</a>` : ''}</div></form>
${rows.length ? html`<div class="offers-split" data-offers data-list="${backQs}"><div class="offer-col"><p class="found">${total} offre${total > 1 ? 's' : ''}${pages > 1 ? `, page ${page} sur ${pages}` : ''}</p><div class="offer-list">${rows.map((r) => offerRow(r, { cfg, on: r.id === selectedId, flag: flagOf(r, f.tab) ?? (foundAfter(r, since) ? html`<em>Nouveau</em>` : null) }))}</div>${pager({ page, pages, href })}</div>
<div class="offer-side" aria-live="polite">${pane ?? ''}</div></div>`
      : html`<div class="card"><p>${filtered ? 'Aucune offre avec ces filtres.' : `${tab.empty}${f.tab === 'regarder' && f.periode !== ALL_DATES ? ' sur cette période.' : ' pour l’instant.'}`} ${filtered ? html`<a href="/all?onglet=${f.tab}">Effacer les filtres</a>` : f.tab === 'regarder' && f.periode !== ALL_DATES ? html`<a href="/all">Voir toutes les dates</a>` : ''}</p></div>`}
<div class="kb-toast" id="kb-toast" role="status" hidden></div>`,
  });
}

