/**
 * RÉPONSES REÇUES : suggestions de statut à confirmer, messages à rattacher, messages auxquels répondre.
 * Aucune écriture ici ; le contenu des e-mails est toujours affiché comme du texte (échappé), jamais interprété.
 */
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, csrfField } from './views.js';
import { CATEGORIES } from '../mail/classify.js';
import { MATCH_LABELS } from '../mail/match.js';
import { dateFr } from '../util/date.js';
import { statutOf, statutLabel, correctionTargets } from '../statuts.js';

export const post = (action, csrf, back, inner, cls = '') => html`<form method="post" action="${action}" class="${cls}">${csrfField(csrf)}<input type="hidden" name="back" value="${back}">${inner}</form>`;

/** Étiquette d'un statut, avec sa tonalité. */
export const statutTag = (code) => html`<span class="tag ${statutOf(code)?.tone ?? ''}">${statutLabel(code)}</span>`;
/** Confiance du rattachement, avec ses indices. */
export function matchTag(level, reasons = []) {
  if (!MATCH_LABELS[level]) return '';
  const tone = level === 'sur' || level === 'manuel' ? 'good' : 'warn';
  return html`<span class="tag ${tone}" title="${reasons.length ? `Indices : ${reasons.join(', ')}` : ''}">${MATCH_LABELS[level]}</span>${reasons.length && level !== 'manuel' ? html` <span class="meta">(${reasons.join(', ')})</span>` : ''}`;
}
const categoryOptions = (cur) => Object.entries(CATEGORIES).map(([k, l]) => html`<option value="${k}"${k === cur ? raw(' selected') : ''}>${l}</option>`);

/** Une suggestion de changement de statut : accepter ou refuser, rien n'est appliqué avant. */
export function suggestionCard(s, { csrf, back, withLink = true }) {
  return html`<article class="card sugg"><h3>${withLink ? html`<a href="/candidature/${s.job_id}?onglet=echanges">${s.company ?? '?'}</a>` : 'Changement de statut proposé'}</h3>${withLink ? html`<div class="meta">${s.title}</div>` : ''}
<div class="move">${statutTag(s.current_status)} <span aria-hidden="true">→</span><span class="sr">vers</span> ${statutTag(s.to_status)} <span class="meta">${CATEGORIES[s.category] ?? 'Réponse'}${s.received_at ? ` reçu(e) le ${dateFr(s.received_at)}` : ''}${s.confidence ? ` · confiance ${Math.round(s.confidence * 100)} %` : ''}</span></div>
${s.subject ? html`<div class="quote"><b>${s.subject}</b>\n${s.snippet ?? ''}</div>` : ''}<p style="margin:4px 0">${matchTag(s.match_level, s.match_reasons)}</p>
<div class="actions">${post(`/suggestions/${s.id}/accepter`, csrf, back, html`<button class="primary">Passer en « ${s.label} »</button>`)}${post(`/suggestions/${s.id}/refuser`, csrf, back, html`<button>Non, garder « ${s.fromLabel} »</button>`)}</div></article>`;
}

/** Message dont la candidature est incertaine : l'utilisateur choisit. */
export function attachCard(m, { csrf, back, sent }) {
  const known = new Set(m.candidates.map((c) => c.jobId));
  return html`<article class="card"><h3>${m.subject || '(sans objet)'}</h3><div class="meta">${m.from_name ? `${m.from_name} · ` : ''}${m.from_addr} · ${dateFr(m.received_at)} · ${CATEGORIES[m.category] ?? ''}</div><div class="quote">${m.snippet}</div>
${post(`/messages/${m.id}/rattacher`, csrf, back, html`<fieldset style="border:0;padding:0;margin:0"><legend><b>À quelle candidature correspond ce message ?</b></legend><div class="pick">${m.candidates.map((c) => html`<label><input type="radio" name="job" value="${c.jobId}" required><span><b>${c.company ?? '?'}</b> · ${c.title}<br><span class="meta">Indices : ${c.reasons.join(', ')}</span></span></label>`)}</div></fieldset><div class="actions"><button class="primary">Rattacher</button></div>`)}
<details class="fold"><summary>Une autre candidature, ou aucune</summary>${post(`/messages/${m.id}/rattacher`, csrf, back, html`${sentSelect(sent.filter((a) => !known.has(a.job_id)))}<button>Rattacher</button>`, 'inline-form')}${post(`/messages/${m.id}/ignorer`, csrf, back, html`<button>Ce message ne concerne aucune candidature</button>`)}</details></article>`;
}
export const sentSelect = (sent, name = 'job') => html`<select name="${name}" required aria-label="Candidature"><option value="">Choisir une candidature envoyée</option>${sent.map((a) => html`<option value="${a.job_id}">${a.company ?? '?'} · ${a.job_title}</option>`)}</select>`;

/** Une suggestion en question simple : rien ne change sans la réponse. Le message reste lisible sur place. */
const ASK = { REJECTED: ['un refus', 'Oui, refus'], INTERVIEW: ['une invitation à un entretien', 'Oui, entretien'], OFFER: ['une proposition d’embauche', 'Oui, offre reçue'] };
export function suggestionAsk(s, { csrf, back }) {
  const [what, yes] = ASK[s.to_status] ?? [`« ${s.label} »`, 'Oui'];
  return html`<li class="ask"><div class="t"><a href="/candidature/${s.job_id}?onglet=echanges">${s.company ?? 'Entreprise non précisée'}</a><span>Le message reçu${s.received_at ? ` le ${dateFr(s.received_at)}` : ''} ressemble à ${what}. Est-ce bien cela ?</span>${['sur', 'manuel'].includes(s.match_level) ? '' : html`<p>${matchTag(s.match_level, s.match_reasons)}</p>`}
${s.subject || s.snippet ? html`<details><summary>Lire le message</summary><div class="quote"><b>${s.subject}</b>\n${s.snippet ?? ''}</div></details>` : ''}</div>
<div class="go">${post(`/suggestions/${s.id}/accepter`, csrf, back, html`<button>${yes}</button>`)}${post(`/suggestions/${s.id}/refuser`, csrf, back, html`<button>Non</button>`)}</div></li>`;
}

const REPLY_WHAT = { INTERVIEW: 'propose un entretien', AVAILABILITY: 'demande vos disponibilités', INFO_REQUEST: 'demande un document ou une information', OFFER: 'vous propose le poste', POSITIVE: 'a répondu positivement' };
/** Un message en attente de réponse. */
export const replyRow = (m) => html`<li><div class="t"><a href="/reponses/${m.id}">${m.company ?? m.from_name ?? 'Recruteur'}</a><span>${REPLY_WHAT[m.category] ?? 'vous a posé une question'}, reçu le ${dateFr(m.received_at)}</span></div><div class="go"><a class="btn primary" href="/reponses/${m.id}">${m.draft_state === 'draft' ? 'Reprendre ma réponse' : 'Préparer ma réponse'}</a></div></li>`;

/** Les derniers messages détectés, repliés : pour vérifier que la lecture fonctionne. */
export const recentMessages = (recent) => (recent.length ? html`<details class="card fold"><summary>Derniers messages reçus (${recent.length})</summary><ul class="lines tight">${recent.map((m) => html`<li><div class="t"><a href="/candidature/${m.job_id}?onglet=echanges">${m.company ?? 'Entreprise non précisée'}</a><div class="meta">${CATEGORIES[m.category] ?? 'Message'}, ${dateFr(m.received_at)} : ${m.subject}</div></div></li>`)}</ul></details>` : '');

/** Onglet « Échanges » de la fiche : messages reçus, avec correction du type et du rattachement. */
export function echangesTab({ app, messages, sent, csrf, back }) {
  if (!messages.length) return html`<div class="card"><p class="empty">Aucun message rattaché à cette candidature. Les réponses détectées dans votre messagerie apparaissent ici ; une réponse reçue par téléphone se note dans « Enregistrer une réponse ».</p></div>`;
  return messages.map((m) => html`<article class="card"><div class="sect-h"><h3>${m.subject || '(sans objet)'}</h3><span class="tag">${m.direction === 'out' ? 'Envoyé' : m.direction === 'manual' ? 'Saisi par vous' : CATEGORIES[m.category] ?? 'Message'}</span></div>
<div class="meta">${m.from_name ? `${m.from_name} · ` : ''}${m.from_addr ?? ''}${m.from_addr ? ' · ' : ''}${dateFr(m.received_at ?? m.processed_at)}</div>${m.direction === 'in' ? html`<p style="margin:6px 0">${matchTag(m.match_level, m.match_reasons)}</p>` : ''}
${m.body || m.snippet ? html`<div class="quote">${m.body ?? m.snippet}</div>` : ''}
${m.direction === 'in' ? html`<div class="actions">${m.canReply ? html`<a class="btn primary" href="/reponses/${m.id}">Préparer une réponse</a>` : ''}</div>
<details class="fold"><summary>Corriger ce message</summary>
${post(`/messages/${m.id}/type`, csrf, back, html`<label class="sr" for="cat-${m.id}">Type du message</label><select id="cat-${m.id}" name="category">${categoryOptions(m.category)}</select><button>Changer le type</button>`, 'inline-form')}
${post(`/messages/${m.id}/rattacher`, csrf, back, html`${sentSelect(sent.filter((a) => a.job_id !== app.job_id))}<button>Déplacer vers cette candidature</button>`, 'inline-form')}
${post(`/messages/${m.id}/ignorer`, csrf, back, html`<button>Ne concerne aucune candidature</button>`)}</details>` : ''}</article>`);
}

/** Correction manuelle du statut, et annulation d'un refus. */
export function statusBox({ app, csrf, back, before = null }) {
  const targets = correctionTargets(app);
  return html`<div class="card"><h3>Statut</h3><p>${statutTag(app.status)} <span class="meta">${statutOf(app.status)?.hint ?? ''}</span></p>
${app.status === 'REJECTED' && before ? post(`/candidature/${app.job_id}/annuler-refus`, csrf, back, html`<button>Annuler ce refus (revenir à « ${statutLabel(before)} »)</button>`) : ''}
<details class="fold"><summary>Corriger le statut</summary>${post(`/candidature/${app.job_id}/statut`, csrf, back, html`<select name="to" required aria-label="Nouveau statut">${targets.map((t) => html`<option value="${t}">${statutLabel(t)}</option>`)}</select><input type="text" name="note" maxlength="200" placeholder="Raison (facultatif)" aria-label="Raison"><button>Corriger</button>`, 'inline-form')}<p class="meta">La correction est notée dans l’historique. « Validée » n’est pas proposé : une validation passe toujours par la relecture.</p></details></div>`;
}

/**
 * Répondre à un message : le message reçu, vos indications, puis le texte à relire. Le seul bouton final dépose un brouillon.
 * `todo` : emplacements à compléter (ils bloquent le dépôt) ; `draft.issues` : points à vérifier (une case à cocher).
 */
export function repondrePage({ message: m, full, history, draft, canReply, injected, todo, advice, tones, aiReady, mailbox, sent, csrf, msg, err }) {
  const here = `/reponses/${m.id}`;
  const d = draft?.body ? draft : null;
  const received = html`<article class="card"><h3>${m.subject || '(sans objet)'}</h3><div class="meta">${m.from_name ? `${m.from_name} · ` : ''}${m.from_addr} · ${dateFr(m.received_at)} · <span class="tag">${CATEGORIES[m.category] ?? 'Message'}</span></div>
<div class="quote">${m.body ?? m.snippet ?? ''}</div>
${injected ? html`<p class="warn">${icon('alert')} Ce message contient des consignes adressées à une IA. Elles sont ignorées ; méfiez-vous de cet expéditeur.</p>` : ''}
${history.length ? html`<details class="fold"><summary>Échanges précédents (${history.length})</summary><ul class="lines tight">${history.map((h) => html`<li><div class="t"><b>${h.direction === 'out' ? 'Vous' : 'Recruteur'}</b> · ${dateFr(h.at)}<div class="meta">${h.subject}</div></div></li>`)}</ul></details>` : ''}</article>`;
  const which = full ? html`<div class="card"><div class="meta">Candidature concernée</div><p style="margin:4px 0"><a href="/candidature/${full.offer.id}"><b>${full.offer.company ?? '?'}</b></a> · ${full.offer.title}</p><p style="margin:4px 0">${matchTag(m.match_level, m.match_reasons)}</p>
<details class="fold"${m.match_level === 'probable' ? raw(' open') : ''}><summary>Ce n’est pas la bonne candidature ?</summary><p class="meta">Corrigez le rattachement depuis <a href="/candidature/${full.offer.id}?onglet=echanges">la candidature, onglet Suivi</a>.</p></details></div>` : '';
  const ask = html`${d ? '' : raw('<section class="card">')}<h2${d ? raw(' class="sr"') : ''}>Vos indications</h2>
<p class="meta">${advice.detail}</p>
<form method="post" action="${here}/preparer">${csrfField(csrf)}
<fieldset class="tones"><legend>Ton</legend>${Object.entries(tones).map(([k, l]) => html`<label><input type="radio" name="tone" value="${k}"${k === (draft?.tone ?? 'pro') ? raw(' checked') : ''}><span>${l}</span></label>`)}</fieldset>
<label for="dispo">Vos disponibilités</label><textarea id="dispo" name="availability" rows="2" maxlength="1000" placeholder="Exemple : mardi 14 ou jeudi matin ; ou « oui, le créneau proposé me convient »">${draft?.availability ?? ''}</textarea>
<label for="notes">Ce que vous voulez dire <span class="meta">(facultatif)</span></label><textarea id="notes" name="notes" rows="2" maxlength="2000" placeholder="Exemple : je joins mon portfolio ; préavis d’un mois">${draft?.notes ?? ''}</textarea>
<p class="meta">Ce que vous ne précisez pas n’est jamais inventé : le texte affichera « [à compléter] ».</p>
<div class="actions">${aiReady ? html`<button class="${d ? '' : 'primary'}">${d ? 'Proposer une autre version' : 'Proposer une réponse'}</button><button name="sans_ia" value="1">Modèle simple, sans IA</button>` : html`<button class="${d ? '' : 'primary'}" name="sans_ia" value="1">Proposer un modèle à compléter</button> <a class="meta" href="/ia">Connecter une IA pour une réponse rédigée</a>`}</div>
${d ? html`<p class="meta">Une nouvelle version remplace le texte actuel.</p>` : ''}</form>${d ? '' : raw('</section>')}`;
  const edit = d ? html`<section class="card" id="texte"><h2>Relire, puis déposer</h2>
${d.state === 'deposited' ? html`<div class="msg ok">Brouillon ${d.folder ? `déposé dans « ${d.folder} »` : 'téléchargé'} le ${dateFr(d.deposited_at)}. Il reste à l’envoyer depuis votre messagerie. Un nouveau dépôt ajoute un second brouillon.</div>` : ''}
<p class="meta">${d.origin === 'ai' ? 'Proposition d’une IA, contrôlée automatiquement.' : 'Modèle simple, sans IA.'} À : <b>${d.to_addr}</b></p>
<form method="post" action="${here}/enregistrer">${csrfField(csrf)}<button class="sr" tabindex="-1" aria-hidden="true">Enregistrer</button>
<label for="objet">Objet</label><input type="text" id="objet" name="subject" maxlength="250" value="${d.subject}">
<label for="corps">Message</label><textarea id="corps" name="body" rows="16" required>${d.body}</textarea>
${todo.length ? html`<div class="msg err"><b>À compléter avant le dépôt :</b> ${todo.join(', ')}</div>` : ''}
${d.issues.length ? html`<div class="notice card"><b>Points à vérifier</b><ul>${d.issues.map((i) => html`<li>${i}</li>`)}</ul><label><input type="checkbox" name="verifie"> J’ai vérifié ces points</label></div>` : ''}
<div class="actions">${mailbox ? html`<button class="primary" formaction="${here}/deposer">Déposer dans mes brouillons</button>` : ''}<button class="${mailbox ? '' : 'primary'}" formaction="${here}/brouillon.eml">Télécharger le brouillon</button><button>Enregistrer</button></div>
<p class="meta">${mailbox ? html`Le brouillon arrive dans la boîte ${mailbox}.` : html`Aucune messagerie connectée ne permet le dépôt : ouvrez le fichier téléchargé dans votre messagerie, ou <a href="/comptes">connectez votre adresse</a>.`} <b>Rien n’est envoyé : l’envoi se fait depuis votre messagerie.</b></p></form></section>` : '';
  return layout({
    title: 'Répondre', msg, err,
    body: html`<p class="crumb"><a href="/candidatures?vue=traiter">← À traiter</a></p><div class="page-head"><h1>Répondre à ${m.from_name || m.from_addr}</h1></div>
${!full ? html`${received}<section class="card"><h2>Quelle candidature est concernée ?</h2><p>${matchTag('doute')} <span class="meta">Le rattachement est incertain : choisissez la candidature avant de préparer une réponse.</span></p>
${m.candidates.length ? post(`/messages/${m.id}/rattacher`, csrf, here, html`<div class="pick">${m.candidates.map((c) => html`<label><input type="radio" name="job" value="${c.jobId}" required><span><b>${c.company ?? '?'}</b> · ${c.title}<br><span class="meta">Indices : ${c.reasons.join(', ')}</span></span></label>`)}</div><div class="actions"><button class="primary">Choisir cette candidature</button></div>`) : ''}
<details class="fold"${m.candidates.length ? '' : raw(' open')}><summary>Une autre candidature</summary>${post(`/messages/${m.id}/rattacher`, csrf, here, html`${sentSelect(sent)}<button>Choisir</button>`, 'inline-form')}</details></section>`
    : !canReply ? html`${received}${which}<div class="card"><p>Ce message est automatique ou vient d’une adresse qui n’accepte pas de réponse.</p></div>`
      : html`<div class="reply"><div class="reply-msg">${received}${which}</div><div>${d ? html`<details class="card fold"><summary>Proposer une autre version</summary>${ask}</details>` : ask}${edit}
${draft?.state === 'dismissed' ? post(`${here}/reprendre`, csrf, here, html`<button>Remettre dans les réponses à faire</button>`) : draft?.state === 'deposited' ? '' : post(`${here}/ecarter`, csrf, '/candidatures?vue=traiter', html`<button class="link">J’ai déjà répondu, ou aucune réponse n’est nécessaire</button>`)}</div></div>`}`,
  });
}
