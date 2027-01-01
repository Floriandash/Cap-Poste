/**
 * Écrans de « Candidatures » : mes candidatures (cinq étapes, cartes à glisser), à traiter, calendrier, historique, et « Faire le point ».
 * Aucune écriture ici : les formulaires envoient vers les routes de routes-suivi.js. Chaque fonction a un repli sans JavaScript.
 */
import { quickActions } from './views-recherche.js';
import { html, raw } from './html.js';
import { layout, csrfField, tabs } from './views.js';
import { moreMenu } from './ui.js';
import { icon } from './icons.js';
import { dateFr, momentFr } from '../util/date.js';
import { EVENT_TYPES, STATUS_LABELS } from '../suivi-data.js';
import { COLUMNS } from '../kanban.js';
import { silentBody } from './views-nouvelles.js';
import { sinceFr } from './views-offres.js';
import { attachCard, post, replyRow, suggestionAsk, recentMessages } from './views-reponses.js';

const today = () => new Date().toISOString().slice(0, 10);

/** Lien vers la fiche d'une candidature (dossier à onglets ; l'éditeur de lettre reste sur la page offre). */
export const ficheHref = (jobId) => `/candidature/${jobId}`;

const qs = (o) => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) for (const x of [].concat(v ?? [])) if (x !== '' && x !== false && x !== null && x !== undefined) p.append(k, x === true ? '1' : x);
  const s = p.toString();
  return s ? `?${s}` : '';
};
const TABS = [['liste', 'Mes candidatures'], ['traiter', 'À traiter'], ['calendrier', 'Calendrier'], ['chronologie', 'Historique']];

/** Cadre commun : titre, onglets avec leurs nombres. `counts` : { liste, traiter }. */
export function shell({ vue, body, counts = {}, refresh = 0, msg, err }) {
  const at = (v) => `/candidatures?vue=${v}`;
  return layout({
    title: 'Candidatures', msg, err, refresh,
    body: html`<div class="page-head"><h1>Candidatures</h1><div class="actions"><a class="btn" href="/suivi/nouvelle">Noter une candidature faite ailleurs</a></div></div>
${tabs(TABS.map(([v, l]) => [at(v), l, counts[v] || undefined]), at(vue), 'Mes candidatures')}${body}`,
  });
}

const ICON = { envoi: icon('send'), reponse: icon('inbox'), appel: icon('call'), entretien: icon('calendar'), preparation: icon('spark'), relance: icon('bell'), conseil: icon('clock'), tache: icon('check') };
const KIND_LABEL = { envoi: 'envoyée', reponse: 'réponse', appel: 'appel', entretien: 'entretien', preparation: 'entretien à préparer', relance: 'relance faite', conseil: 'à relancer', tache: 'tâche' };
const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const DAYS = ['lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi', 'dimanche'];
const dayLabel = (iso) => { const d = new Date(`${iso}T00:00:00Z`); return `${DAYS[(d.getUTCDay() + 6) % 7]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };

function periodTitle(mode, range) {
  const d = new Date(`${range.from}T00:00:00Z`);
  if (mode === 'jour') return dayLabel(range.from);
  if (mode === 'semaine') return `Semaine du ${dayLabel(range.from)}`;
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;
}

/** Un événement : une tâche a sa case à cocher, une candidature renvoie vers son dossier. */
function eventItem(e, { csrf, back, long = false }) {
  if (e.kind === 'tache') {
    return html`<div class="cal-item k-tache${e.done ? ' done' : ''}"><form method="post" action="/taches/${e.taskId}/cocher" class="inl">${csrfField(csrf)}<input type="hidden" name="back" value="${back}"><input type="hidden" name="done" value="${e.done ? '0' : '1'}"><button class="chk" title="${e.done ? 'Décocher' : 'Terminer'}" aria-label="${e.done ? 'Décocher' : 'Terminer'}">${e.done ? icon('check') : icon('box')}</button></form>${e.jobId ? html`<a href="${ficheHref(e.jobId)}">${e.title}</a>` : html`<span>${e.title}</span>`}${long && e.company ? html` <span class="meta">· ${e.company}</span>` : ''}</div>`;
  }
  const label = `${KIND_LABEL[e.kind]} : ${e.company} · ${e.title}${e.time ? ` à ${e.time}` : ''}${e.place ? ` (${e.place})` : ''}`;
  return html`<a class="cal-item k-${e.kind}" href="${ficheHref(e.jobId)}" title="${label}">${ICON[e.kind]} ${e.company}${long ? html` <span class="meta">${e.time ? `${e.time} · ` : ''}${e.title}${e.place ? ` · ${e.place}` : ''}</span>` : ''}</a>`;
}

/** Calendrier : mois / semaine / jour, filtres par type, ajout d'une tâche depuis une date. */
export function calendarView({ tabCounts, agenda = [], mode, date, range, events, counts, types, today, csrf, msg, err }) {
  const allTypes = Object.keys(EVENT_TYPES);
  const typed = types && types.length && types.length < allTypes.length ? types : null;
  const here = `/candidatures${qs({ vue: 'calendrier', mode, date, types: typed })}`;
  const link = (m, d) => `/candidatures${qs({ vue: 'calendrier', mode: m, date: d, types: typed })}`;
  const byDay = {};
  // « Relancer X » (tâche créée toute seule) et « à relancer » disent la même chose le même jour : une seule ligne
  const relanceTasks = new Set(events.filter((e) => e.kind === 'tache' && e.jobId && /^relancer\b/i.test(e.title ?? '')).map((e) => `${e.date}:${e.jobId}`));
  for (const e of events) if (e.kind !== 'conseil' || !relanceTasks.has(`${e.date}:${e.jobId}`)) (byDay[e.date] ??= []).push(e);
  const addForm = (iso) => html`<form method="post" action="/candidatures/taches" class="add-task">${csrfField(csrf)}<input type="hidden" name="back" value="${here}"><input type="hidden" name="due_on" value="${iso}"><label class="sr" for="t-${iso}">Nouvelle tâche pour le ${iso}</label><input type="text" id="t-${iso}" name="title" placeholder="Tâche pour ce jour" required maxlength="200"><button class="btn">Ajouter</button></form>`;
  let grid;
  if (mode === 'mois') {
    const first = new Date(`${range.from}T00:00:00Z`);
    const lead = (first.getUTCDay() + 6) % 7;
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
    const cells = Array(lead).fill(null);
    for (let d = 1; d <= last; d++) cells.push(`${range.from.slice(0, 8)}${String(d).padStart(2, '0')}`);
    while (cells.length % 7) cells.push(null);
    grid = html`<div class="cal" role="grid" aria-label="Calendrier du suivi, ${periodTitle(mode, range)}">${['Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam', 'Dim'].map((d) => html`<div class="cal-head">${d}</div>`)}
${cells.map((iso) => {
  if (!iso) return html`<div class="cal-day empty"></div>`;
  const list = byDay[iso] ?? [];
  return html`<div class="cal-day${iso === today ? ' today' : ''}"><a class="cal-num" href="${link('jour', iso)}" title="Voir le jour et ajouter une tâche">${Number(iso.slice(8))}</a>${list.slice(0, 3).map((e) => eventItem(e, { csrf, back: here }))}${list.length > 3 ? html`<a class="cal-more" href="${link('jour', iso)}">+${list.length - 3} autre(s)</a>` : ''}</div>`;
})}</div>`;
    // téléphone : la grille du mois devient une liste de jours (les jours passés sont repliés)
    const dayCard = (iso) => html`<section class="cal-wday${iso === today ? ' today' : ''}"><h3><a href="${link('jour', iso)}">${dayLabel(iso)}</a></h3>${byDay[iso].slice(0, 6).map((e) => eventItem(e, { csrf, back: here, long: true }))}${byDay[iso].length > 6 ? html`<a class="cal-more" href="${link('jour', iso)}">+${byDay[iso].length - 6} autre(s)</a>` : ''}</section>`;
    const busy = Object.keys(byDay).sort();
    const current = today >= range.from && today < range.to;
    const past = current ? busy.filter((d) => d < today) : [];
    const coming = busy.filter((d) => !past.includes(d));
    grid = html`${grid}<div class="cal-agenda">${coming.length ? coming.map(dayCard) : html`<p class="meta">Rien de prévu ${current ? 'd’ici la fin du mois' : 'ce mois-ci'}.</p>`}${past.length ? html`<details class="fold"><summary>Jours passés (${past.length})</summary>${past.reverse().map(dayCard)}</details>` : ''}</div>`;
  } else if (mode === 'semaine') {
    const days = Array.from({ length: 7 }, (_, i) => new Date(new Date(`${range.from}T00:00:00Z`).getTime() + i * 86400_000).toISOString().slice(0, 10));
    grid = html`<div class="cal-week">${days.map((iso) => html`<section class="cal-wday${iso === today ? ' today' : ''}"><h3><a href="${link('jour', iso)}">${dayLabel(iso)}</a></h3>${(byDay[iso] ?? []).length ? (byDay[iso]).map((e) => eventItem(e, { csrf, back: here, long: true })) : html`<p class="meta">Rien de prévu.</p>`}${addForm(iso)}</section>`)}</div>`;
  } else {
    const list = byDay[range.from] ?? [];
    grid = html`<section class="cal-wday single${range.from === today ? ' today' : ''}"><h2 style="margin-top:0">${dayLabel(range.from)}</h2>${list.length ? list.map((e) => eventItem(e, { csrf, back: here, long: true })) : html`<p class="meta">Rien de prévu ce jour-là.</p>`}${addForm(range.from)}</section>`;
  }
  return shell({
    vue: 'calendrier', counts: tabCounts, msg, err,
    body: html`<h2 class="sr">Calendrier du suivi</h2>
<div class="cal-nav"><a class="btn" href="${link(mode, range.prev)}" aria-label="Période précédente">←</a><b class="cal-title">${periodTitle(mode, range)}</b><a class="btn" href="${link(mode, range.next)}" aria-label="Période suivante">→</a><a class="btn" href="${link(mode, today)}">Aujourd’hui</a>
<div class="cal-tools"><div class="seg">${[['mois', 'Mois'], ['semaine', 'Semaine'], ['jour', 'Jour']].map(([m, l]) => html`<a class="btn${mode === m ? ' primary' : ''}" href="${link(m, date)}">${l}</a>`)}</div>
<details class="more-menu"><summary class="btn">Afficher${typed ? html` <small>(${typed.length} sur ${allTypes.length})</small>` : ''}</summary><div class="more-pop cal-pop"><form method="get" action="/candidatures"><input type="hidden" name="vue" value="calendrier"><input type="hidden" name="mode" value="${mode}"><input type="hidden" name="date" value="${date}"><b>Ce que montre le calendrier</b>
${allTypes.map((k) => html`<label class="check"><input type="checkbox" name="types" value="${k}"${!typed || typed.includes(k) ? raw(' checked') : ''}> ${EVENT_TYPES[k]}${counts[k] ? html` <small class="meta">${counts[k]}</small>` : ''}</label>`)}<button>Appliquer</button></form>
<form method="get" action="/agenda.ics"><b>Copier dans mon agenda</b><p class="meta">Un fichier à ouvrir avec Apple Agenda, Outlook ou Google Agenda. L’ouvrir de nouveau met à jour les mêmes dates, sans doublon.</p>
${agenda.map((t) => html`<label class="check"><input type="checkbox" name="types" value="${t.key}"${t.count ? raw(' checked') : ''}> ${t.label} <small class="meta">${t.count}</small></label>`)}<button>Télécharger</button></form></div></details></div></div>
<p class="meta">Sur la période : ${[['envoi', 'envoyée'], ['reponse', 'réponse'], ['entretien', 'entretien'], ['relance', 'relance'], ['conseil', 'à relancer'], ['tache', 'tâche']].filter(([k]) => counts[k]).map(([k, l], i) => html`${i ? ' · ' : ''}<b>${counts[k]}</b> ${l}${counts[k] > 1 && k !== 'conseil' ? 's' : ''}`)}${Object.values(counts).some(Boolean) ? '' : 'rien pour l’instant'}</p>
${grid}`,
  });
}

/** Bandeau : candidatures repérées dans le dossier Envoyés. Rien n'est enregistré sans un clic « Oui ». */
export function sentBanner({ list, errors = [], csrf }) {
  const post = (action, inner) => html`<form method="post" action="${action}" class="inline">${csrfField(csrf)}${inner}</form>`;
  return html`<section class="card sent-banner" aria-label="Candidatures envoyées hors de l’outil"><h2 style="margin-top:0">${icon('inbox')} Ces candidatures, vous les avez envoyées ?</h2>
${list.length ? html`<p class="meta">Repérées dans votre dossier Envoyés (seuls le destinataire, l’objet et la date sont lus). Rien n’est enregistré sans votre clic.</p>` : ''}
${list.map((s) => html`<div class="sent-row"><div><b>${s.company}</b> · ${s.title} <span class="meta">envoyée le ${dateFr(s.sentAt)}${s.confidence === 'forte' ? ' · à l’adresse de candidature' : ''}</span></div>
<div class="actions">${post('/suivi/sent/confirm', html`<input type="hidden" name="job" value="${s.jobId}"><input type="hidden" name="at" value="${s.sentAt}"><input type="hidden" name="key" value="${s.key}"><button class="primary" title="Oui, je l’ai envoyée">${icon('tick')} Oui</button>`)}${post('/suivi/sent/ignore', html`<input type="hidden" name="key" value="${s.key}"><button title="Non, pas celle-ci">${icon('close')} Non</button>`)}</div></div>`)}
${errors.length ? html`<p class="meta">${icon('alert')} Dossier Envoyés non lu : ${errors.join(' ; ')}</p>` : ''}</section>`;
}

/** « Faire le point » : les candidatures sans nouvelles, une par une, puis les relances possibles. */
export const relancesView = ({ msg, err, ...data }) => layout({
  title: 'Faire le point', msg, err,
  body: html`<p class="crumb"><a href="/candidatures?vue=traiter">← À traiter</a></p><div class="page-head"><h1>Faire le point</h1></div>${silentBody({ ...data, today: today() })}`,
});

// ── Mes candidatures ─────────────────────────────────────────────────────────────────────────────────────────────

const QUEUED = { pending: 'Envoi programmé', sending: 'Envoi en cours', manual: 'Déposer sur le site', uncertain: 'Vérifier l’envoi' };
const agoLabel = (iso) => { const t = sinceFr(iso); return t.startsWith('il y a') || !t ? `le ${dateFr(iso)}` : t; };

/** La prochaine chose à faire pour une carte, en deux ou trois mots : un lien quand il y a un geste, un simple rappel sinon. */
function cardStep(r, { queued, writing }) {
  const go = (href, text, warn = false) => html`<a class="kb-do${warn ? ' warn' : ''}" href="${href}">${text}</a>`;
  const note = (text) => html`<span class="kb-do off">${text}</span>`;
  if (writing) return note('Rédaction en cours…');
  switch (r.status) {
    case 'DISCOVERED': case 'REVIEW': return go(`/offer/${r.job_id}?onglet=candidature`, 'Préparer');
    case 'READY': return go(`/a-valider?id=${r.job_id}`, 'Relire et valider');
    case 'APPROVED': return go(queued ? '/a-valider' : `/offer/${r.job_id}/apply`, QUEUED[queued] ?? 'Terminer l’envoi', queued === 'uncertain');
    case 'APPLIED': return r.response_at ? note(`réponse reçue le ${dateFr(r.response_at)}`) : r.relance ? go('/candidatures?vue=traiter#relancer', 'Relancer', true) : note(`envoyée ${agoLabel(r.applied_at)}`);
    case 'INTERVIEW': return !r.interview_at ? go(`/offer/${r.job_id}?onglet=suivi`, 'Noter la date', true)
      : String(r.interview_at).slice(0, 10) < today() ? go(`/offer/${r.job_id}?onglet=suivi`, `Passé le ${dateFr(r.interview_at)} : noter la suite`, true) : go(`/offer/${r.job_id}/interview`, whenFr(r.interview_at));
    case 'OFFER': return go(`/offer/${r.job_id}?onglet=suivi`, 'Offre reçue');
    case 'REJECTED': return note(`refus${r.response_at ? ` le ${dateFr(r.response_at)}` : ''}`);
    default: return note('sans suite');
  }
}
/** « samedi 26 décembre à 10 h 30 ». */
const whenFr = (at) => `${dayLabel(String(at).slice(0, 10))}${momentFr(at).replace(dateFr(at), '').replace(/ h 00$/, ' h')}`;

const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

/** Préparer toutes les lettres d'un coup : l'une après l'autre, chacune reste à relire. */
function prepareAll({ total, max, csrf }) {
  const n = Math.min(total, max);
  return html`<details class="kb-all"><summary class="btn">${n > 1 ? `Préparer les ${n}` : 'Préparer la lettre'}</summary><form method="post" action="/candidatures/preparer">${csrfField(csrf)}<p class="meta">${n > 1 ? `Les ${n} lettres sont rédigées l’une après l’autre par votre IA.` : 'La lettre est rédigée par votre IA.'}${total > max ? ` Les ${total - max} autres au prochain clic.` : ''} Rien n’est envoyé : vous relisez chaque candidature.</p><button class="primary">Lancer la rédaction</button></form></details>`;
}

/** Avancement ou résultat de la préparation groupée. */
function batchNote(b) {
  if (!b) return '';
  const missed = b.missed.map((m) => html`<li><a href="/offer/${m.id}?onglet=candidature">${m.company}</a> : ${m.message}</li>`);
  return html`<div class="msg" role="status">${b.running ? html`<b>Rédaction en cours : ${b.done} sur ${b.total}.</b> Vous pouvez continuer à naviguer, la page se met à jour toute seule.`
    : html`<b>${b.ready ? `${plural(b.ready, 'candidature prête', 'candidatures prêtes')} à relire.` : 'Aucune lettre n’a pu être écrite.'}</b>${b.ready ? html` <a href="/a-valider">Relire maintenant</a>` : ''}`}${missed.length ? html`<ul>${missed}</ul>` : ''}</div>`;
}

/** Les cinq étapes, cartes à glisser. Chaque carte dit ce qu'il reste à faire. */
function kanbanBoard({ columns, csrf, query, queued, writing, batch, maxBatch }) {
  const targets = [...COLUMNS, { id: 'offres', label: 'Retirer de la liste' }];
  const card = (r, col) => html`<article class="kb-card${r.priority === 'high' ? ' high' : ''}" draggable="true" data-job="${r.job_id}" data-col="${col.id}">
<a class="kb-who" href="${ficheHref(r.job_id)}"><b>${r.company ?? 'Entreprise non précisée'}</b><span>${r.job_title}</span></a>${cardStep(r, { queued: queued[r.job_id], writing: writing(r.job_id) })}
<details class="kb-actions"><summary title="Déplacer, relancer, noter" aria-label="Actions pour ${r.company ?? 'cette candidature'}">${icon('more')}</summary><form method="post" action="/kanban/deplacer" class="kb-go">${csrfField(csrf)}<input type="hidden" name="job" value="${r.job_id}"><select name="to" aria-label="Étape">${targets.filter((c) => c.id !== 'offres' || col.id === 'preparer').map((c) => html`<option value="${c.id}"${c.id === col.id ? raw(' selected') : ''}>${c.label}</option>`)}</select><input type="datetime-local" name="at" aria-label="Date de l’entretien (si Entretien)"><label class="meta"><input type="checkbox" name="confirm" value="1"> Je confirme</label><button>Déplacer</button></form>
${quickActions(r.job_id, csrf, '/candidatures?vue=liste', { relance: r.status === 'APPLIED' && Boolean(r.has_contact) })}</details></article>`;
  const more = (c) => (c.total > c.cards.length ? html`<a class="kb-plus" href="/candidatures${qs({ ...query, vue: 'liste', col: c.id })}&amp;n=${c.total}#col-${c.id}">Voir ${c.total - c.cards.length > 1 ? `les ${c.total - c.cards.length} autres` : 'la dernière'}</a>` : '');
  return html`<div class="kb" id="kanban">${columns.map((c) => html`<section class="kb-col" id="col-${c.id}" data-col="${c.id}" aria-label="${c.label}"><h2>${c.label} <span>${c.total}</span></h2>${c.cards.map((r) => card(r, c))}${more(c)}${c.id === 'preparer' && c.total && !batch?.running ? prepareAll({ total: c.total, max: maxBatch, csrf }) : ''}${c.total ? '' : html`<p class="kb-empty">${c.empty}</p>`}</section>`)}</div>
<div id="kb-toast" class="kb-toast" role="status" aria-live="polite" hidden></div>`;
}

/** Ce que montre un lien filtré (accueil, analyse), en clair. */
export function filterLabel(f) {
  const since = Number(f.sansReponse) > 1 ? ` depuis ${f.sansReponse} jours ou plus` : '';
  return [
    f.q && `« ${f.q} »`, f.entreprise, f.poste, f.statut && (STATUS_LABELS[f.statut] ?? f.statut),
    f.relance && { retard: 'à relancer', avenir: 'relance à venir', aucune: 'sans relance prévue' }[f.relance], f.sansReponse && `sans réponse${since}`,
    f.entretien && 'entretien prévu', f.priorite && { high: 'priorité haute', normal: 'priorité normale', low: 'priorité basse' }[f.priorite],
    f.envoiDe && `envoyées depuis le ${dateFr(f.envoiDe)}`, f.envoiA && `envoyées jusqu’au ${dateFr(f.envoiA)}`,
  ].filter(Boolean).join(', ');
}

/** « Mes candidatures » : les cinq étapes, avec une recherche. */
export function boardView({ columns, filters = {}, tabCounts, queued = {}, writing = () => false, batch = null, maxBatch = 10, csrf, msg, err }) {
  const label = filterLabel(filters);
  const shown = columns.reduce((n, c) => n + c.total, 0);
  return shell({
    vue: 'liste', counts: tabCounts, refresh: batch?.running ? 6 : 0, msg, err,
    body: html`${batchNote(batch)}<div class="board-bar"><form method="get" action="/candidatures" role="search"><input type="hidden" name="vue" value="liste"><input type="search" name="q" value="${filters.q ?? ''}" placeholder="Entreprise ou poste" aria-label="Chercher dans vos candidatures"><button>Chercher</button></form>
${moreMenu([html`<a class="btn" href="/suivi.csv">Exporter vers Excel</a>`])}</div>
${label ? html`<p class="board-filter"><b>${shown}</b> candidature${shown > 1 ? 's' : ''} : ${label} <a class="btn" href="/candidatures?vue=liste">Tout afficher</a></p>` : ''}
${label && !shown ? '' : kanbanBoard({ columns, csrf, query: filters, queued, writing, batch, maxBatch })}`,
  });
}

// ── À traiter ────────────────────────────────────────────────────────────────────────────────────────────────────

const block = (id, title, list, render) => (list.length ? html`<section id="${id}"><div class="sect2"><h2>${title}</h2><span class="meta">${list.length}</span></div><ul class="act-list">${list.map(render)}</ul></section>` : '');
const actRow = (r, sub, actions) => html`<li><div class="t"><a href="${ficheHref(r.job_id)}">${r.company ?? 'Entreprise non précisée'}</a><span>${sub}</span></div><div class="go">${actions}</div></li>`;
const FINISH = {
  uncertain: ['envoi interrompu : regardez dans vos messages envoyés', '/a-valider', 'Vérifier'],
  manual: ['validée, à déposer sur le site de l’annonce', '/a-valider', 'Déposer'],
};

/** « À traiter » : une ligne par geste. À gauche ce qui fait avancer, à droite ce qui demande juste une réponse. */
export function todoView({ todo, tabCounts, tracking, recent, sent, csrf, msg, err }) {
  const back = '/candidatures?vue=traiter';
  const relance = (r) => html`${r.contact_mail ? html`<a class="btn" href="mailto:${r.contact_mail}?subject=${encodeURIComponent(`Suite à ma candidature : ${r.title ?? ''}`)}" title="${r.contact_mail}">Écrire la relance</a>` : r.contact_phone ? html`<a class="btn" href="tel:${String(r.contact_phone).replace(/[^\d+]/g, '')}">Appeler le ${r.contact_phone}</a>` : ''}${post(`/suivi/${r.job_id}/etape`, csrf, back, html`<input type="hidden" name="kind" value="relance"><button>C’est fait</button>`)}${moreMenu([post(`/candidature/${r.job_id}/relance-decision`, csrf, back, html`<input type="hidden" name="value" value="pas_de_relance"><button>Ne pas relancer</button>`), html`<a class="btn" href="/offer/${r.job_id}?onglet=suivi">Ouvrir le suivi</a>`])}`;
  const left = html`${block('repondre', 'Répondre à un recruteur', todo.reply, replyRow)}
${block('terminer', 'Terminer l’envoi', todo.finish, (r) => { const [sub, href, label] = FINISH[r.queued] ?? ['validée, pas encore envoyée', `/offer/${r.job_id}/apply`, 'Envoyer']; return actRow(r, `${r.title} : ${sub}`, html`<a class="btn" href="${href}">${label}</a>`); })}
${block('relire', 'Relire et valider', todo.review, (r) => actRow(r, `${r.title}, lettre prête`, html`<a class="btn" href="/a-valider?id=${r.job_id}">Relire</a>`))}
${block('relancer', 'Relancer', todo.relances, (r) => actRow(r, `${r.title}, envoyée ${agoLabel(r.applied_at)}`, relance(r)))}`;
  const nothing = !String(left).trim();
  const link = tracking.level === 'ok' ? '' : html`<div class="card"><b>${tracking.level === 'none' ? 'Aucune messagerie connectée' : 'Messagerie à vérifier'}</b><p class="meta">${tracking.level === 'none' ? 'Connectée en lecture seule, elle repère les réponses, les entretiens et les refus.' : tracking.message}</p><a class="btn" href="/comptes">${tracking.level === 'none' ? 'Connecter mon e-mail' : 'Voir mes comptes'}</a></div>`;
  return shell({
    vue: 'traiter', counts: tabCounts, msg, err,
    body: html`<div class="duo"><div>${nothing ? html`<div class="card"><b>Rien ne vous attend ici.</b><p class="meta">Les messages de recruteurs, les lettres à relire et les relances apparaissent sur cette page.</p></div>` : left}</div>
<aside>${todo.news ? html`<div class="card deep"><b>${plural(todo.news, 'candidature sans nouvelles', 'candidatures sans nouvelles')}</b><p class="meta">Envoyée${todo.news > 1 ? 's' : ''} il y a plus de 3 semaines. Un clic par candidature : pas de nouvelle, refus ou entretien.</p><a href="/candidatures?vue=relances">Faire le point</a></div>` : ''}
${block('confirmer', 'Confirmer', todo.suggestions, (x) => suggestionAsk(x, { csrf, back }))}
${todo.attach.length ? html`<section id="rattacher"><div class="sect2"><h2>De quelle candidature s’agit-il ?</h2><span class="meta">${todo.attach.length}</span></div>${todo.attach.map((m) => attachCard(m, { csrf, back, sent }))}</section>` : ''}
${link}${recentMessages(recent)}</aside></div>`,
  });
}

/** Historique : toutes les étapes, plus récentes d'abord, regroupées par jour. */
export function timelineView({ tabCounts, items, only, msg, err }) {
  const days = [];
  for (const it of items) {
    const d = String(it.at).slice(0, 10);
    if (!days.length || days[days.length - 1].d !== d) days.push({ d, list: [] });
    days[days.length - 1].list.push(it);
  }
  const ICONS = { creation: icon('plus'), statut: icon('update'), preparation: icon('note'), modification: icon('note'), message: icon('mail'), appel: icon('call'), entretien: icon('calendar'), relance: icon('bell'), reponse: icon('inbox') };
  return shell({
    vue: 'chronologie', counts: tabCounts, msg, err,
    body: html`<p class="meta">${only ? html`Étapes de <b>${only.company}</b> · ${only.title}. <a href="/candidatures?vue=chronologie">Voir toutes les candidatures</a>` : 'Toutes les étapes de toutes vos candidatures, des plus récentes aux plus anciennes.'}</p>
${days.length ? days.map(({ d, list }) => html`<section class="tl-day"><h3>${dayLabel(d)}</h3><ul class="tl">${list.map((it) => html`<li><span class="tl-ic" aria-hidden="true">${ICONS[it.kind] ?? '•'}</span><span class="tl-time">${String(it.at).slice(11, 16)}</span><div><b>${it.label}</b>${only ? '' : html` · <a href="${ficheHref(it.jobId)}">${it.company}</a> <span class="meta">${it.title}</span>`}${it.detail ? html`<div class="meta">${it.detail}</div>` : ''}</div></li>`)}</ul></section>`) : html`<div class="card"><p>Aucune étape enregistrée pour l’instant.</p></div>`}`,
  });
}
