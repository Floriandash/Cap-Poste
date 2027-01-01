/**
 * Page unique d'une offre et de sa candidature, en trois onglets : l'annonce, ma candidature (CV, lettre, e-mail), le suivi (statut,
 * échanges, entretien, contacts, notes et tâches). L'onglet ouvert suit l'avancement. Aucune écriture ici.
 */
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, postForm, STATUS_FR, statusChips, progressBar, durationFr, ficheFt } from './views.js';
import { moreMenu } from './ui.js';
import { adText } from './ad-text.js';
import { offerActions, offerMeta, openAd, publishedLine, scoreSquare, whyLine } from './views-offres.js';
import { isSpontaneous, originLabel, originOf } from '../sources/labels.js';
import { dateFr, momentFr } from '../util/date.js';
import { isGarbled } from '../util/text.js';
import { suggestionCard } from './views-reponses.js';
import { adContacts, usableEmail } from '../contacts.js';
import { suiviTab, entretienTab, contactsTab, notesTab, versionsFold } from './views-fiche.js';

export const ONGLETS = [['annonce', 'L’annonce'], ['candidature', 'Ma candidature'], ['suivi', 'Suivi']];
/** Rubriques de l'onglet Suivi qui avaient leur propre onglet : l'ancienne adresse les ouvre en premier. */
const RUBRIQUES = ['entretien', 'contacts', 'notes'];
const ANCIENS = { dossier: 'candidature', documents: 'candidature', apercu: 'suivi', echanges: 'suivi', historique: 'suivi', entreprise: 'contacts', listes: 'notes' };
/** @returns {{tab: string, section: string|null}} l'onglet demandé, sinon celui qui sert à ce moment de la candidature. */
export function ongletOf(q, status, { writing = false, written = false } = {}) {
  const k = ANCIENS[q] ?? q;
  if (RUBRIQUES.includes(k)) return { tab: 'suivi', section: k };
  if (ONGLETS.some(([x]) => x === k)) return { tab: k, section: null };
  if (writing || ['READY', 'APPROVED'].includes(status) || (written && ['DISCOVERED', 'REVIEW'].includes(status))) return { tab: 'candidature', section: null };
  return { tab: ['APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'].includes(status) ? 'suivi' : 'annonce', section: null };
}

const EDITABLE = ['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'];
const day = (iso) => (iso ? dateFr(iso) : '');
const list = (xs, none) => (xs?.length ? html`<ul class="plain">${xs.map((x) => html`<li>${x}</li>`)}</ul>` : html`<p class="meta">${none}</p>`);
/** Bloc de l'offre : ouvert ou replié selon l'avancement, toujours présent. */
const block = (id, title, inner, open = false) => html`<details class="card fold part" id="${id}"${open ? raw(' open') : ''}><summary><h2>${title}</h2></summary>${inner}</details>`;

// ── Prochaine étape ──────────────────────────────────────────────────────────────────────────────────────────────

const modelSelect = (models) => html`<select name="model" aria-label="Modèle de lettre"><option value="">Modèle automatique</option><option value="defaut">Modèle par défaut / rédaction automatique</option>${models.map((m) => html`<option value="${m.id}">${m.label}</option>`)}</select>`;

/** La seule chose à faire maintenant, avec un seul bouton principal. */
function nextStep({ o, app, onglet, section, suggestions, state, queued, letterJob, readiness, noModel, letterModels, nextAction, csrf }) {
  const dismiss = postForm(`/offer/${o.id}/dismiss`, csrf, html`<button>Pas intéressé</button>`);
  const revoke = postForm(`/offer/${o.id}/revoke`, csrf, html`<button>Retirer l'approbation</button>`);
  const step = (title, text, actions, cls = '') => html`<section class="card next ${cls}" id="etape"><h2>${title}</h2>${text ? html`<p>${text}</p>` : ''}<div class="actions">${actions}</div></section>`;
  if (letterJob?.state === 'running') return html`<section class="card next" id="etape" role="status" aria-live="polite"><h2>Rédaction en cours…</h2><p>${letterJob.message ?? ''}</p>${progressBar(letterJob.fraction * 100, 100)}<p class="meta">${Math.round(letterJob.fraction * 100)} % · ${letterJob.etaMs > 0 ? `reste ≈ ${durationFr(letterJob.etaMs)}` : 'encore quelques secondes…'} (estimation, la fin est signalée dès que la lettre est prête)</p></section>`;
  if (['DISCOVERED', 'REVIEW'].includes(app.status)) {
    if (noModel) return step('Il vous faut d’abord un modèle de lettre', 'Pas encore de modèle de lettre personnel : la lettre ne peut pas être rédigée à votre place. L’IA peut l’écrire à partir de votre CV et du métier ; vous le relisez ensuite.', html`${postForm(`/offer/${o.id}/model-generate`, csrf, html`<button class="primary">Rédiger un modèle avec l'IA</button>`)}<a class="btn" href="/documents?onglet=lettres#deposer">Importer ma lettre (Word)</a>${dismiss}`);
    if (!readiness.ready) return html`${missingCard({ o, readiness, csrf })}<div class="actions">${dismiss}</div>`;
    return step('Préparer ma candidature', 'L’outil choisit votre CV et écrit la lettre. Vous relisez tout avant l’envoi.', html`${postForm(`/offer/${o.id}/prepare`, csrf, html`${modelSelect(letterModels)} <button class="primary">Préparer ma candidature</button>`)}${dismiss}`);
  }
  if (app.status === 'READY') return step('Relire et valider', 'Relisez et corrigez la lettre et l’e-mail ci-dessous. Rien ne part sans votre validation.', html`<a class="btn primary" href="/a-valider?id=${o.id}">Relire et valider</a><a class="btn" href="/offer/${o.id}/edit">Modifier les textes</a>${dismiss}`);
  if (app.status === 'APPROVED') {
    if (queued === 'uncertain') return step('Vérifier l’envoi', html`Envoi au résultat incertain : <a href="/a-valider">vérifiez-le</a> avant toute autre action.`, revoke, 'warn-card');
    if (!queued) return step('Reprendre la validation', 'Approuvée, mais aucun envoi n’est programmé : rien ne partira.', html`${postForm(`/offer/${o.id}/revoke`, csrf, html`<input type="hidden" name="vers" value="a-valider"><button class="primary">Reprendre la validation</button>`)}<a class="btn" href="/offer/${o.id}/apply">Postuler →</a>${revoke}`, 'warn-card');
    return step(queued === 'manual' ? 'Déposer votre candidature' : 'Envoi programmé', queued === 'manual' ? 'Votre dossier est prêt : déposez-le sur le site de l’annonce, puis confirmez.' : 'Votre candidature est validée. L’envoi reste annulable jusqu’à son départ.', html`<a class="btn primary" href="/offer/${o.id}/apply">Postuler →</a>${revoke}`);
  }
  if (app.status === 'APPLIED' && suggestions.length) return nextAction ? html`<p class="meta"><b>À faire : ${nextAction}</b></p>` : ''; // une réponse détectée attend votre choix, juste au-dessus : c'est elle, l'étape
  if (app.status === 'APPLIED') return step('Candidature envoyée', html`${app.applied_at ? `Envoyée le ${day(app.applied_at)}. ` : ''}${nextAction ? html`<b>À faire : ${nextAction}</b>` : state.next ? `${state.next.text} : ${day(state.next.date)}.` : 'Vous attendez une réponse.'}`, html`<a class="btn primary" href="/offer/${o.id}?onglet=suivi#reponse">Noter une réponse</a>${onglet === 'suivi' ? '' : html`<a class="btn" href="/offer/${o.id}?onglet=suivi">Voir le suivi</a>`}`);
  if (app.status === 'INTERVIEW') return step('Entretien', html`${state.next ? html`<b>${state.next.text}</b> · ${momentFr(state.next.date)}` : nextAction ? html`<b>À faire : ${nextAction}</b>` : app.interview_at ? `Entretien le ${momentFr(app.interview_at)}. Après l’échange, notez ce qui a été dit.` : 'Notez la date, puis préparez vos réponses.'}`, html`<a class="btn primary" href="/offer/${o.id}/interview">Préparer mon entretien</a>${section === 'entretien' ? '' : html`<a class="btn" href="/offer/${o.id}?onglet=entretien">Date et notes</a>`}`);
  if (app.status === 'OFFER') return step('Vous avez une proposition', nextAction ? html`<b>À faire : ${nextAction}</b>` : 'Félicitations. Les échanges et vos notes restent ici.', html`<a class="btn" href="/offer/${o.id}?onglet=suivi">Voir les échanges</a><a class="btn" href="/offer/${o.id}/interview">Préparer mon entretien</a>`);
  if (app.status === 'REJECTED') return step('Candidature refusée', 'Rien à faire. Le dossier reste consultable.', onglet === 'suivi' ? '' : html`<a class="btn" href="/offer/${o.id}?onglet=suivi">Voir le suivi</a>`);
  if (app.status === 'CLOSED' && app.applied_at) return step('Sortie du suivi', 'Pas de nouvelle de l’employeur. Une réponse reçue plus tard sera quand même signalée.', postForm(`/candidature/${o.id}/remettre`, csrf, html`<input type="hidden" name="back" value="/offer/${o.id}?onglet=suivi"><button>Remettre dans le suivi</button>`));
  return step(STATUS_FR[app.status] ?? 'Dossier clos', 'Cette offre est écartée.', postForm(`/offer/${o.id}/reopen`, csrf, html`<button>Remettre dans mes offres</button>`));
}

// ── L'offre ──────────────────────────────────────────────────────────────────────────────────────────────────────

const CHANNEL_FR = { public: 'fonction publique : dossier complet attendu (lettre développée, CV)', jobboard: 'sur le site de l’annonce', direct: 'par e-mail', autre: 'sur le site de l’annonce' };
const LETTER_FR = { none: 'aucune lettre demandée', short: 'message court', full: 'lettre et message court' };

/** Ce que l'annonce demande (analyse unique de l'offre). */
function analysisBlock(a, open) {
  if (!a) return '';
  const none = 'Non précisé dans l’annonce.';
  const channel = `${CHANNEL_FR[a.channel?.kind] ?? CHANNEL_FR.autre}${a.channel?.email ? ` (${a.channel.email})` : ''}`;
  return block('analyse', 'Ce que l’annonce demande', html`<div class="grid2"><div><h3>Missions clés</h3>${list(a.missions, none)}</div><div><h3>Indispensable</h3>${list(a.mustHave, none)}<h3>Souhaité</h3>${list(a.niceToHave, none)}</div></div>
${a.context?.length ? html`<p><b>Contexte :</b> ${a.context.join(' ')}</p>` : ''}
<p class="meta">Comment postuler : ${channel} · ${LETTER_FR[a.letter?.mode] ?? 'lettre et message court'}${a.contact?.name ? ` · contact : ${a.contact.name}${a.contact.role ? ` (${a.contact.role})` : ''}` : ''}${a.deadline ? ` · date limite : ${a.deadline}` : ''}${a.experience ? ` · expérience : ${a.experience}` : ''}</p>
${a.unclear?.length ? html`<p class="meta">Points flous : ${a.unclear.join(' · ')}</p>` : ''}
<p class="meta">Analyse ${a.by === 'regles+ia' ? 'par règles, complétée par l’IA' : 'par règles (sans IA)'} ; recalculée automatiquement si l’annonce change.</p>`, open);
}

/** Preuves pour cette candidature : celles utilisées par la rédaction, sinon celles qui seraient choisies, avec leur raison. */
function evidenceBlock({ evidence = [], evidenceUsed = null }) {
  const used = Array.isArray(evidenceUsed) && evidenceUsed.length ? evidenceUsed : null;
  const items = used ?? evidence.map((x) => ({ text: x.evidence.text, source: x.evidence.source, date: x.evidence.date, reason: x.reason }));
  return block('preuves', used ? 'Réalisations citées dans la lettre' : 'Réalisations à citer pour cette offre', html`${items.length ? html`<ul class="plain">${items.map((e) => html`<li><b>${e.text}</b><div class="meta">${e.reason} · source : ${e.source}${e.date ? ` · ${e.date}` : ''}</div></li>`)}</ul>` : html`<p class="meta">Aucune réalisation enregistrée : ajoutez vos résultats chiffrés et vos projets.</p>`}
<p class="meta"><a href="/profil-candidature">Gérer mes réalisations</a></p>`);
}

/** Candidature spontanée : ce que l'on sait de l'entreprise (données publiques), et ce qu'il reste à trouver. */
function spontaneousCard(o) {
  return html`<div class="card" id="entreprise"><h2 style="margin-top:0">L’entreprise</h2><pre class="text">${o.description ?? ''}</pre>
<div class="actions"><a class="btn${o.contact_email ? '' : ' primary'}" href="/offer/${o.id}/interlocuteur">${o.contact_email ? 'Changer d’interlocuteur' : 'Trouver le bon interlocuteur'}</a>${o.contact_email ? html`<span class="meta">Vous écrirez à : <b>${o.contact_email}</b></span>` : ''}</div></div>`;
}

const notes = (rows, col) => html`<table><thead><tr><th>${col}</th><th>Poids</th><th>Note</th><th></th><th>Détail</th></tr></thead><tbody>${rows.map((r) => html`<tr><td>${r.label}</td><td>${r.known === false ? 'inconnu' : `${Math.round(r.weight * 100)} %`}</td><td>${r.known === false ? '' : r.score}</td><td><div class="bar"><i style="width:${r.known === false ? 0 : r.score}%"></i></div></td><td class="meta">${r.note}</td></tr>`)}</tbody></table>`;

/** Pourquoi elle correspond : les raisons, puis le détail des deux notes. */
function whyBlock({ why, breakdown, brief, firstName }, open) {
  return block('pourquoi', `Pourquoi cette offre correspond à ${firstName ?? 'vous'}`, html`${why.length ? html`<ul class="plain">${why.map((w) => html`<li class="ok">${w}</li>`)}</ul>` : html`<p class="meta">Aucun point fort relevé.</p>`}
<details><summary>Détail de la note</summary>${breakdown ? notes(Object.values(breakdown), 'Critère') : html`<p class="meta">Pas encore évaluée.</p>`}</details>
${brief ? html`<details><summary>Détail de la priorité (${brief.priority.score}/100)</summary><p>${brief.priority.explanation}</p>${notes(Object.values(brief.priority.factors), 'Facteur')}<p class="meta">Temps restant estimé : ${brief.priority.minutesParts.map((p) => `${p.label} (${p.minutes} min)`).join(' · ') || 'inconnu'}</p></details>` : ''}`, open);
}

/** L'annonce elle-même, affichée directement, puis ce que l'on sait de sa source. */
function adBlock({ o, rawMeta }) {
  const isFT = o.source === 'francetravail';
  return html`<section class="card" id="annonce">${o.description ? adText(o.description) : html`<p class="meta">Le texte de l’annonce n’est pas encore enregistré.</p>`}
<p class="meta">Source : ${originLabel(originOf(o.source, { via: rawMeta.via }))}${o.published_at ? ` · publiée le ${dateFr(o.published_at)}` : ''}${o.scored_by ? ` · notée ${o.scored_by === 'ai' ? 'par l’IA' : 'par règles'}` : ''} · Expérience : ${o.experience ?? 'non précisée'} · Contact : ${rawMeta.contactName ? `${rawMeta.contactCivility ? `${rawMeta.contactCivility} ` : ''}${rawMeta.contactName}${rawMeta.contactRole ? ` (${rawMeta.contactRole})` : ''} · ` : ''}${o.contact_email ?? 'adresse non publiée'} ${o.apply_url ? html`· <a href="${o.apply_url}" target="_blank" rel="noopener noreferrer">lien de candidature</a>` : ''}</p>
<p><a class="btn" href="/candidature/${o.id}/annonce.txt">Télécharger le texte</a></p>
${o.source === 'adzuna' ? html`<div class="attrib"><span>Offre issue de ${rawMeta.attribution ?? o.source} : <a href="${o.url}" target="_blank" rel="noopener noreferrer">voir l'annonce d'origine</a>. <a href="https://www.adzuna.fr" target="_blank" rel="noopener noreferrer">Jobs by Adzuna</a></span></div>` : ''}
${isFT ? html`<div class="attrib">${rawMeta.logo ? html`<img src="${rawMeta.logo}" alt="Logo ${o.company}" referrerpolicy="no-referrer">` : ''}<span>Source : France Travail${rawMeta.dateActualisation ? html`, offre mise à jour le ${dateFr(rawMeta.dateActualisation)}` : ''} · <a href="${o.url}" target="_blank" rel="noopener noreferrer">offre d'origine</a> · réutilisation soumise à la licence France Travail.</span></div>` : ''}</section>`;
}

const HAVE = { ok: ['have-ok', '✓'], partial: ['have-partial', '≈'], missing: ['have-missing', '✗'] };
function briefBlock({ brief, o, app, csrf, letterModels = [] }) {
  const b = brief;
  return html`<details class="card fold part brief" id="brief"><summary><h2>Résumé pour postuler</h2></summary>
<p><span class="pill">Note ${app.match_score ?? '–'}/100</span><span class="pill">Priorité ${b.priority.score}/100</span><span class="pill">Où postuler : ${b.priority.channel.label}</span><span class="pill">environ ${b.priority.minutes} min</span></p>
<h3>Pourquoi cette offre est intéressante</h3>${b.reasons.length ? html`<ul>${b.reasons.map((r) => html`<li>${r}</li>`)}</ul>` : html`<p class="meta">Pas de point saillant.</p>`}
<h3>Ce que je dois mettre en avant</h3>${b.highlights.length ? html`<ul>${b.highlights.map((h) => html`<li>${h.text}<div class="proof">${h.kind} · source : ${h.proof.length ? h.proof.join(', ') : 'non précisée'}</div></li>`)}</ul>` : html`<p class="meta">Aucun élément de votre profil ne recoupe nettement l'annonce.</p>`}
<h3>Ce que le recruteur recherche</h3><ul>${b.recruiterWants.map((w) => html`<li class="${HAVE[w.status][0]}">${HAVE[w.status][1]} ${w.text}</li>`)}</ul><p class="proof">✓ dans vos CV · ≈ partiel / non confirmé · ✗ absent de vos CV</p>
<h3>Points de vigilance</h3>${b.vigilance.length ? html`<ul>${b.vigilance.map((v) => html`<li class="warn">${v}</li>`)}</ul>` : html`<p class="meta">Rien de particulier.</p>`}
<h3>CV recommandé</h3><p><b>${b.cv.label ?? 'Aucun'}</b>${b.cv.reason ? html` <span class="meta">${b.cv.reason}</span>` : ''}</p>
<h3>Lettre</h3><p><b>${b.letter.label}</b> <span class="meta">${b.letter.reason}</span></p>
${['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'].includes(app.status) ? postForm(`/offer/${o.id}/letter-model`, csrf, html`<select name="model" aria-label="Modèle de lettre"><option value="">Modèle automatique (selon le métier et la longueur)</option><option value="defaut"${app.letter_model === 'defaut' ? raw(' selected') : ''}>Modèle par défaut / rédaction automatique</option>${letterModels.map((m) => html`<option value="${m.id}"${app.letter_model === m.id ? raw(' selected') : ''}>${m.label} (${{ short: 'court', full: 'complet', long: 'long' }[m.length]})</option>`)}</select> <button>Changer de modèle</button>`) : ''}
<h3>Message recruteur</h3><details><summary>Version e-mail et version LinkedIn</summary><pre class="text">${b.message.email}</pre><p class="meta">LinkedIn (≤ 300 caractères) :</p><pre class="text">${b.message.linkedin}</pre>${b.message.issues.length ? html`<p class="have-missing">À relire : ${b.message.issues.join(' ; ')}</p>` : ''}</details></details>`;
}

/** Annonce illisible : aucune rédaction tant qu'elle n'est pas récupérée ou complétée. */
function missingCard({ o, readiness, csrf }) {
  return html`<div class="card warn-card" id="annonce-incomplete"><h3 style="margin-top:0">${icon('alert')} Annonce à compléter avant de générer</h3>
<p>${readiness.message}</p><p class="meta">Sans le texte de l'annonce, l'IA ne peut pas personnaliser la lettre : elle risquerait de recopier votre modèle tel quel. Aucune génération n'est lancée tant que l'annonce manque.</p>
<div class="actions">${o.url ? postForm(`/offer/${o.id}/enrichir`, csrf, html`<input type="hidden" name="via" value="auto"><button class="primary">Récupérer l'annonce</button>`) : ''}<a class="btn" href="#completer">La saisir à la main</a></div></div>`;
}

function completeCard({ o, rawMeta, csrf, needed = false }) {
  if (!(rawMeta?.incomplete || rawMeta?.snippet || needed)) return html``;
  return html`<div class="card" id="completer"><h2 style="margin-top:0">Compléter l'annonce</h2><p>${rawMeta.incomplete ? "Seuls le titre, l'entreprise et le lieu sont connus." : `La description est un extrait fourni par ${rawMeta.attribution ?? 'la source'}.`} Récupérez-la automatiquement, ou copiez son texte ici : le score est recalculé sur le contenu réel.</p>
${o.url ? html`<div class="actions">${postForm(`/offer/${o.id}/enrichir`, csrf, html`<input type="hidden" name="via" value="auto"><button title="Lecture polie de la fiche publique">Récupérer l'annonce</button>`)}${postForm(`/offer/${o.id}/enrichir`, csrf, html`<input type="hidden" name="via" value="navigateur"><button title="Ouvre l'annonce dans votre navigateur (vous passez vous-même une éventuelle vérification)">Ouvrir dans mon navigateur</button>`)}<a class="btn" href="/add">Marque-page</a></div>` : ''}
${postForm(`/offer/${o.id}/complete`, csrf, html`<label for="cd">Texte de l'annonce</label><textarea id="cd" name="description"></textarea><label for="cc">Entreprise (si inconnue)</label><input type="text" id="cc" name="company"><label for="cl">Lieu</label><input type="text" id="cl" name="location"><label for="ck">Contrat (CDI / CDD)</label><input type="text" id="ck" name="contract"><div class="actions"><button class="primary">Enregistrer et réévaluer</button></div>`)}</div>`;
}

// ── Documents ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Un document de candidature : texte, modifier, régénérer avec un autre modèle ou une autre IA. `folded` : replié. */
function docBlock({ id, title, o, csrf, text, subject = '', meta = '', kind, engines, models, current = '', editable, canGenerate, links = '', editAnchor, folded = false }) {
  const label = text ? 'Régénérer' : 'Générer';
  const choose = html`<label>Modèle de lettre<select name="model" aria-label="Modèle de lettre"><option value="">Modèle automatique</option><option value="defaut" ${current === 'defaut' ? raw('selected') : ''}>Sans modèle (à partir du CV)</option>${models.map((m) => html`<option value="${m.id}" ${current === m.id ? raw('selected') : ''}>${m.label}</option>`)}</select></label>
${engines.length ? html`<label>IA<select name="engine" aria-label="IA pour générer"><option value="">IA recommandée</option>${engines.map((e) => html`<option value="${e.id}">${e.name}</option>`)}<option value="sans-ia">Sans IA (votre modèle, rien de consommé)</option></select></label>` : html`<p class="meta">Aucune IA connectée : le texte est complété à partir de votre modèle. <a href="/ia">Connecter une IA</a></p>`}`;
  const regen = !editable ? '' : kind === 'email'
    ? html`<details class="regen"><summary>Régénérer l'e-mail</summary>${postForm(`/offer/${o.id}/generate`, csrf, html`<input type="hidden" name="kind" value="email"><p class="meta">L'objet et le texte sont reconstruits à partir de l'offre et de la personne à contacter (nom et fonction si l'annonce les donne).</p><button class="primary">Régénérer l'e-mail</button>`)}</details>`
    : canGenerate
      ? html`<details class="regen"><summary>${label} avec un autre modèle ou une autre IA</summary>${postForm(`/offer/${o.id}/generate`, csrf, html`<input type="hidden" name="kind" value="${kind}">${choose}<button class="primary">${label}</button>`)}<p class="meta">Le nouveau texte remplace l'actuel. Vos modèles : <a href="/documents?onglet=lettres#lettres">Documents › Mes lettres</a> · Moteurs IA : <a href="/ia">Réglages › Intelligence artificielle</a>.</p></details>`
      : html`<p class="meta">Génération suspendue : l'annonce est à compléter (voir plus haut).</p>`;
  const inner = html`${subject ? html`<div class="meta">Objet : ${subject}</div>` : ''}
${text ? html`<pre class="text">${text}</pre>` : html`<p class="meta">Pas encore généré.</p>`}
<div class="actions">${editable ? html`<a class="btn" href="/offer/${o.id}/edit${editAnchor}">${text ? 'Modifier' : 'Écrire à la main'}</a>` : ''}${links}</div>${regen}`;
  const head = html`<h3>${title}</h3>${meta ? html`<span class="meta">${meta}</span>` : ''}`;
  return folded ? html`<details class="card doc fold part" id="${id}"><summary>${head}</summary>${inner}</details>` : html`<section class="card doc" id="${id}"><div class="doc-head">${head}</div>
${inner}</section>`;
}

const cvCard = ({ o, app, resume, resumeAnalysis }) => html`<div class="card cvline" id="cv"><h3 style="margin:0">CV choisi</h3>${resume ? html`<p><b>${resume.label}</b>${app.cv_reason ? html` <span class="meta">${app.cv_reason}</span>` : ''} <span class="meta">${resumeAnalysis?.layout ?? ''}</span> · <a href="/resume/${resume.id}">voir</a>${EDITABLE.includes(app.status) ? html` · <a href="/offer/${o.id}/edit">changer</a>` : ''}</p>
<p class="meta">Version jointe : <b>${app.cv_variant === 'adapted' ? 'adaptée (mêmes informations, réordonnées pour ce poste)' : 'originale (PDF tel quel)'}</b> · <a href="/offer/${o.id}/cv-adapted.pdf" target="_blank">aperçu de la version adaptée</a></p>` : html`<p class="meta">Aucun CV sélectionné. ${EDITABLE.includes(app.status) ? html`<a href="/offer/${o.id}/edit">Choisir un CV</a>` : ''}</p>`}</div>`;

/** Lettre d'abord, puis message court et e-mail (repliés quand la lettre est écrite), puis le CV joint. */
function documentsBlocks({ o, app, csrf, engines, models, readiness, resume, resumeAnalysis }) {
  const editable = EDITABLE.includes(app.status);
  const common = { o, csrf, engines, models, editable, canGenerate: readiness.ready };
  const letter = docBlock({ ...common, id: 'lettre', title: 'Lettre de motivation', text: app.cover_letter, kind: 'full', current: app.letter_model ?? '', editAnchor: '#letter', links: app.cover_letter ? html`<a class="btn" href="/offer/${o.id}/letter.pdf" target="_blank">PDF</a><a class="btn" href="/offer/${o.id}/letter.docx">Télécharger en Word (modifiable)</a>` : '' });
  const short = docBlock({ ...common, id: 'message', title: 'Message court', text: app.short_message, meta: app.short_message ? `${app.short_message.length} caractères sur 1 500 au maximum` : '', kind: 'short', current: app.letter_model ?? '', editAnchor: '#short', folded: Boolean(app.cover_letter) });
  const mail = docBlock({ ...common, id: 'email', title: 'E-mail de candidature', text: app.email_body, subject: app.email_subject, kind: 'email', editAnchor: '#subj', folded: true });
  const bad = app.cover_letter && isGarbled(app.cover_letter) ? html`<p class="warn">${icon('alert')} Cette lettre contient du texte illisible (ancien fichier de modèle mal lu). Régénérez-la.</p>` : '';
  const cv = cvCard({ o, app, resume, resumeAnalysis });
  const any = app.cover_letter || app.short_message || app.email_body;
  if (!any && !editable) return html`<div class="card"><p class="meta" style="margin:0">Aucun texte n’a été gardé pour cette candidature.</p></div>${cv}`;
  if (!app.cover_letter && !app.short_message) return html`${cv}<details class="card fold part" id="textes"><summary><h2>Écrire ou générer un seul texte</h2></summary>${letter}${short}${mail}</details>`;
  return html`${bad}${!app.cover_letter && app.short_message ? html`${short}${letter}` : html`${letter}${short}`}${mail}${cv}`;
}

/** Téléphone et e-mail que l'on a vraiment : ceux du dossier, puis ceux écrits dans l'annonce. Sinon, rien. */
function directLine({ o, contacts = [] }) {
  const ad = adContacts(o);
  const mails = [...new Set([...contacts.map((c) => c.email), ...ad.emails].filter(usableEmail))].slice(0, 2);
  const phones = [...new Set([...contacts.map((c) => c.phone).filter(Boolean), ...ad.phones])].slice(0, 2);
  if (!mails.length && !phones.length) return '';
  const all = [...phones.map((p) => html`<a href="tel:${p.replace(/[^\d+]/g, '')}">${p}</a>`), ...mails.map((m) => html`<a href="mailto:${m}">${m}</a>`)];
  return html`<div class="why-line direct"><b>Contact direct.</b> ${all.map((x, i) => html`${i ? ' · ' : ''}${x}`)}</div>`;
}

/** L'annonce : les mêmes actions qu'à droite de la liste, le texte, puis les analyses repliées. */
function annonceTab(d) {
  const { o, app, csrf, readiness, brief, rawMeta, editable, base, extra } = d;
  const spont = isSpontaneous(o);
  const complete = editable ? completeCard({ o, rawMeta, csrf, needed: !readiness.ready }) : '';
  return html`${offerActions({ o, app, csrf, prepareHref: d.noModel || !readiness.ready ? `${base}?onglet=candidature` : null, extra })}
${spont ? '' : whyLine({ score: o.match_score ?? app.match_score, wants: brief?.recruiterWants })}
${directLine(d)}
${complete}${spont ? spontaneousCard(o) : adBlock(d)}
<h2 class="sec" id="offre">Pour aller plus loin</h2>
${spont ? '' : html`${analysisBlock(d.analysis)}${whyBlock(d)}${editable && d.engines?.length ? postForm(`/offer/${o.id}/avis-ia`, csrf, html`<button>Demander l’avis de l’IA sur cette offre</button> <span class="meta">Facultatif, 1 appel : sans cela le score est calculé sans IA.</span>`) : ''}`}${evidenceBlock(d)}${brief && !spont ? briefBlock({ brief, o, app, csrf, letterModels: d.models }) : ''}`;
}

/** Ma candidature : l'étape en cours, puis la lettre, le message, l'e-mail et le CV. */
function candidatureTab(d) {
  const { o, app, csrf, readiness, rawMeta, editable } = d;
  const undecided = ['DISCOVERED', 'REVIEW'].includes(app.status);
  const missing = editable && !readiness.ready && !(undecided && !d.noModel) ? missingCard({ o, readiness, csrf }) : '';
  return html`${nextStep(d)}${missing}${editable && !readiness.ready ? completeCard({ o, rawMeta, csrf, needed: true }) : ''}<div id="documents">${documentsBlocks(d)}${editable ? '' : versionsFold(d)}</div>`;
}

/** Suivi : l'étape en cours, puis tout ce qui concerne la candidature envoyée. La rubrique demandée passe en premier, ouverte. */
function suiviPage(d) {
  const { app, section, base } = d;
  const at = (k) => ({ ...d, back: `${base}?onglet=${k}` });
  const first = section ?? (app.status === 'INTERVIEW' ? 'entretien' : null);
  const parts = {
    entretien: () => block('entretien', html`Entretien${app.interview_at ? html` <span class="meta">${momentFr(app.interview_at)}</span>` : ''}`, entretienTab(at('entretien')), first === 'entretien'),
    contacts: () => block('contacts', html`Contacts et entreprise${d.contacts.length ? html` <span class="meta">${d.contacts.length}</span>` : ''}`, contactsTab(at('contacts')), first === 'contacts'),
    notes: () => block('notes', html`Notes et tâches${d.notes.length + d.lists.length ? html` <span class="meta">${d.notes.length + d.lists.length}</span>` : ''}`, notesTab(at('notes')), first === 'notes'),
  };
  return html`${nextStep(d)}${first ? parts[first]() : ''}${suiviTab(d)}${d.editable ? versionsFold(d) : ''}<h2 class="sec">Entretien, contacts et notes</h2>${RUBRIQUES.filter((k) => k !== first).map((k) => parts[k]())}`;
}

export function dossierPage(d) {
  const { full, app, onglet, section = null, csrf, msg, err, letterJob, resume, cfg } = d;
  const o = full.offer;
  const rawMeta = o.rawMeta ?? {};
  const base = `/offer/${o.id}`;
  const back = `${base}?onglet=${section ?? onglet}`;
  const editable = EDITABLE.includes(app.status);
  const siteUrl = [rawMeta.applyUrl, o.apply_url].find((u) => /^https?:\/\//.test(u ?? '') && u !== o.url);
  const extra = [
    siteUrl && editable ? html`<a class="btn" href="${siteUrl}" target="_blank" rel="noopener noreferrer">Postuler sur le site ↗</a>` : '',
    editable ? html`<a class="btn" href="${base}/edit">Modifier les textes</a>` : '',
    html`<a class="btn" href="${base}/interlocuteur">Trouver le bon interlocuteur</a>`,
    html`<a class="btn" href="${base}/ats">Voir ce que lit le robot de tri</a>`,
    resume ? html`<a class="btn" href="/resume/${resume.id}">Voir le CV choisi</a>` : '',
  ];
  const nextAction = d.messages.find((m) => m.next_action && m.direction !== 'out')?.next_action ?? null;
  const view = { ...d, o, rawMeta, back, base, section, extra, nextAction, why: full.why, breakdown: full.breakdown, engines: d.rewriteEngines, models: d.letterModels, editable };
  const sent = Boolean(app.applied_at) || app.status === 'APPROVED';
  return layout({
    title: o.title, msg, err, refresh: letterJob?.state === 'running' && onglet === 'candidature' ? 2 : 0,
    body: html`<p class="crumb">${sent ? html`<a href="/candidatures">← Candidatures</a>` : html`<a href="/all">← Offres</a>`}</p>
<div class="dossier-head">${scoreSquare(o.match_score ?? app.match_score, cfg)}<div class="t"><h1>${o.title}</h1><p class="meta">${offerMeta(o, app)}</p>
<p class="meta"><span class="chip">${isSpontaneous(o) && !sent ? 'candidature spontanée' : STATUS_FR[app.status] ?? app.status}</span>${app.status === 'APPLIED' ? (app.submitted_via === 'email' ? 'Envoi confirmé par e-mail. ' : 'Marquée envoyée par vous. ') : ''}${publishedLine(o)} ${statusChips(o)}${app.priority === 'high' ? html` <span class="chip warn">Priorité haute</span>` : ''}</p></div>
${onglet === 'annonce' ? '' : html`<div class="actions">${openAd(o)}${moreMenu([ficheFt(o), ...extra])}</div>`}</div>
<nav class="utabs" aria-label="Cette offre">${ONGLETS.map(([k, l]) => html`<a href="${base}?onglet=${k}"${onglet === k ? raw(' class="on" aria-current="page"') : ''}>${l}</a>`)}</nav>
${d.suggestions.map((s) => suggestionCard(s, { csrf, back, withLink: false }))}
${full.alerts?.length && editable ? html`<div class="card warn-card" id="alerte-annonce"><b>À savoir sur cette annonce</b><ul class="plain">${full.alerts.map((a) => html`<li>${a}</li>`)}</ul></div>` : ''}
${letterJob?.message && letterJob.state !== 'running' ? html`<div class="msg ${letterJob.state === 'error' ? 'err' : ''}" role="status">${letterJob.message}</div>` : ''}
${(onglet === 'candidature' ? candidatureTab : onglet === 'suivi' ? suiviPage : annonceTab)(view)}`,
  });
}
