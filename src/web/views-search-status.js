/**
 * État d'une recherche : carte compacte (accueil, page Recherche), résultat en deux lignes, et pastille affichée sur les autres pages.
 * La recherche tourne sur le serveur : ces éléments se mettent à jour sur place (client/search.js), sans recharger la page.
 */
import { html, raw } from './html.js';
import { postForm, progressBar, durationFr, etaOf } from './views.js';
import { sourceLabel } from '../sources/labels.js';
import { estimateSearch, humanRemaining } from '../search-eta.js';
import { BROWSER_SITES } from '../sources/site-browser.js';

const n = (count, one, many) => `${count} ${count > 1 ? many : one}`;
const nf = (x) => Number(x ?? 0).toLocaleString('fr-FR');
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
/** « Meteojob, Talent.com et HelloWork » */
export const listFr = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} et ${xs.at(-1)}` : xs[0] ?? '');

/** Avancement en données simples : sert à la carte, à la pastille et au script. */
export function searchState(job, timing = {}, nowMs = Date.now()) {
  if (job.state !== 'running') return { state: job.state };
  const e = estimateSearch(job, timing, nowMs);
  const read = sum((job.sources ?? []).filter((x) => x.state === 'ok').map((x) => x.found ?? 0));
  const sc = job.scoring;
  const line = job.stage === 'collect'
    ? (e.total ? `${e.done} site${e.done > 1 ? 's' : ''} sur ${e.total}${read ? ` · ${nf(read)} offre${read > 1 ? 's' : ''} lue${read > 1 ? 's' : ''}` : ''}` : 'Connexion aux sites…')
    : job.stage === 'score' ? `Tri des offres${sc?.total ? ` (${sc.done} sur ${sc.total})` : ''}` : 'Dernières vérifications';
  const eta = humanRemaining(e.remainingMs);
  return { state: 'running', percent: Math.round(e.fraction * 100), line, eta: eta ? `reste ${eta}` : '' };
}

/** Détail par site : un mot par site, les plus utiles d'abord. */
export function sourcesDetail(job, nowMs = Date.now()) {
  const all = job.sources ?? [];
  if (!all.length) return html`<p class="meta">Connexion aux sites…</p>`;
  const cell = (x) => {
    const p = x.progress ?? {};
    const eta = x.state === 'run' ? etaOf(p.detailsDone, p.detailsTotal, x.startedAt, nowMs) : null;
    if (x.state === 'run') return ['run', p.detailsTotal ? `annonce ${p.detailsDone} sur ${p.detailsTotal}${eta ? `, reste ${durationFr(eta)}` : ''}` : p.listed ? `${p.listed} vues` : 'en cours'];
    if (x.state === 'ok') return [x.partial ? 'part' : 'ok', `${nf(x.found)}${x.partial ? ' (incomplet)' : ''}`];
    return ['no', x.refused ? 'refusé' : 'non lu'];
  };
  const rank = (x) => (x.state === 'run' ? 0 : x.state === 'ok' ? 1 : 2);
  const notes = all.filter((x) => (x.state === 'error' && !x.refused) || x.partial);
  return html`<ul class="srcs">${[...all].sort((a, b) => rank(a) - rank(b) || (b.found ?? 0) - (a.found ?? 0)).map((x) => { const [cls, text] = cell(x); return html`<li class="${cls}"><span>${sourceLabel(x.name)}</span><b>${text}</b></li>`; })}</ul>
${notes.length ? html`<ul class="src-notes meta">${notes.map((x) => html`<li>${sourceLabel(x.name)} : ${x.partial || x.reason || 'erreur'}</li>`)}</ul>` : ''}`;
}

/** Carte pendant la recherche : une ligne, une barre, le détail replié. Les éléments « data-bg » sont mis à jour sur place. */
export function searchCard(job, { timing = {}, csrf, now = Date.now() } = {}) {
  const s = searchState(job, timing, now);
  return html`<section class="card gprog" data-bg-card aria-label="Recherche en cours"><div class="gprog-top"><b><span data-bg="percent">${s.percent}</span> %</b><div class="gprog-t"><span>Recherche en cours</span><span class="meta"><span data-bg="line">${s.line}</span> · <span data-bg="eta">${s.eta}</span></span></div>${postForm('/recherche/annuler', csrf, html`<button>Annuler</button>`)}</div>
<div data-bg="bar">${progressBar(s.percent, 100)}</div>
<details><summary>Détail par site</summary><div data-bg="detail">${sourcesDetail(job, now)}</div></details>
<p class="meta">Continuez à naviguer : la recherche avance en arrière-plan et vous serez prévenu à la fin.</p></section>`;
}

const readForm = (ids, csrf, back, label) => postForm('/agregateurs/navigateur', csrf, html`${ids.map((id) => html`<input type="hidden" name="site" value="${id}">`)}<input type="hidden" name="back" value="${back}"><button>${label}</button>`);

/** Résultat : une phrase, puis seulement ce qui demande un geste. `already` : sites déjà lus dans le navigateur depuis moins d'un jour. */
export function searchResult(job, { csrf, back = '/', already = [], reading = null } = {}) {
  if (job.state === 'cancelled') return html`<div class="msg"><b>Recherche annulée</b> : aucune offre n’a été enregistrée.</div>`;
  if (job.state === 'error') return html`<div class="msg err">La recherche a échoué : ${job.error}</div>`;
  if (job.state !== 'done' || !job.summary) return '';
  const s = job.summary;
  const failed = (job.sources ?? []).filter((x) => x.state === 'error');
  const toRead = failed.filter((x) => x.refused && BROWSER_SITES.includes(x.name) && !already.includes(x.name));
  const others = failed.filter((x) => !x.refused);
  const names = listFr(toRead.map((x) => sourceLabel(x.name)));
  return html`<section class="msg sresult" role="status"><p><b>Recherche terminée</b> : ${s.fresh ? html`${n(s.fresh, 'nouvelle offre', 'nouvelles offres')}${s.excellent || s.good ? html`, dont ${[s.excellent ? n(s.excellent, 'excellente', 'excellentes') : '', s.good ? n(s.good, 'bonne', 'bonnes') : ''].filter(Boolean).join(' et ')}` : ''}` : 'aucune nouvelle offre'}. ${s.fresh ? html`<a href="/all">Voir les offres</a>` : ''}</p>
${job.followUp ? html`<p class="meta">${job.followUp}${s.prepared ? html` · <a href="/a-valider">Relire</a>` : ''}</p>` : ''}
${toRead.length ? html`<div class="srow2"><span>${names} ${toRead.length > 1 ? 'refusent' : 'refuse'} la lecture automatique.</span>${reading?.state === 'running' ? html`<span class="meta">Lecture en cours…</span>` : readForm(toRead.map((x) => x.name), csrf, back, toRead.length > 1 ? 'Les lire dans mon navigateur' : 'Le lire dans mon navigateur')}</div>` : ''}
${others.length ? html`<p class="meta">Pas de réponse de ${listFr(others.map((x) => sourceLabel(x.name)))} cette fois : nouvel essai à la prochaine recherche.</p>` : ''}
<details><summary>Détail de la recherche</summary><p class="meta">${n(s.discarded, 'offre écartée', 'offres écartées')}${s.alreadyTreated ? ` · ${s.alreadyTreated} déjà traitée${s.alreadyTreated > 1 ? 's' : ''}` : ''}${job.durationMs ? ` · durée ${durationFr(job.durationMs)}` : ''} · <a href="/logs">journal</a></p>${sourcesDetail(job)}</details></section>`;
}

/** Suivi d'une lecture dans le navigateur (lancée depuis une autre page). */
export function readingCard(reading) {
  if (!reading?.message) return '';
  const busy = reading.state === 'running';
  return html`<div class="msg${reading.state === 'error' ? ' err' : ''}" role="status"${busy ? raw(' data-bg-reading') : ''}><span data-bg="reading">${reading.message}</span>${reading.state === 'done' ? html` <a href="/all">Voir les offres</a>` : ''}</div>`;
}

/** Texte de fin, pour la pastille. */
export function doneText(job) {
  if (job.state === 'error') return 'La recherche a échoué';
  const k = job.summary?.fresh ?? 0;
  return k ? `Recherche terminée : ${n(k, 'nouvelle offre', 'nouvelles offres')}` : 'Recherche terminée : rien de nouveau';
}

/** Pastille : visible sur toutes les pages pendant la recherche, puis une fois à la fin. */
export function backgroundPill({ percent = null, text, href = '/', done = false, bad = false }) {
  return html`<a class="bgjob${done ? ' done' : ''}${bad ? ' bad' : ''}" id="bgjob" href="${href}" role="status" style="--p:${percent ?? 0}"><i aria-hidden="true">${done ? (bad ? '!' : '✓') : ''}</i><span data-bg="pill">${text}</span></a>`;
}
