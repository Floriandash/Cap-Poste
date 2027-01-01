/** Écran « À valider » : une candidature préparée, relue sur un seul écran, validée d'un clic. */
import { momentFr } from '../util/date.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, csrfField, postForm } from './views.js';

const fmtLeft = (s) => (s == null ? '' : s >= 60 ? `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s` : `${s} s`);
const STATUS = { pending: 'programmé', sending: 'en cours', sent: 'envoyé', simulated: 'simulé', cancelled: 'annulé', failed: 'échec', manual: 'à déposer', uncertain: 'à vérifier', done: 'déposé' };

function settingsBar(s, csrf) {
  return html`<section id="envois"><div class="sect2"><h2>Réglages des envois</h2></div><div class="card review-bar"><div class="review-stats">
<span class="pill ${s.paused ? 'have-missing' : 'have-ok'}">${s.paused ? 'Pause générale : rien ne part' : 'Envois actifs'}</span>
<span class="pill">Validations aujourd'hui : <b>${s.usedToday} / ${s.dailyMax}</b></span>
${s.trial ? html`<span class="pill have-partial">${icon('flask')} Mode essai : ${s.trialUsed} / 20 (simulation, rien ne part)</span>` : html`<span class="pill">Mode essai terminé</span>`}
<span class="pill">Délai avant envoi : ${s.delayMin} min (annulable)</span></div>
<div class="actions">${postForm('/a-valider/pause', csrf, html`<input type="hidden" name="on" value="${s.paused ? '0' : '1'}"><button class="${s.paused ? 'primary' : 'danger'}">${s.paused ? 'Reprendre les envois' : 'Tout mettre en pause'}</button>`)}
<details class="inline"><summary class="btn">Modifier</summary>${postForm('/a-valider/plafond', csrf, html`<label for="daily_max">Validations par jour au plus</label><select id="daily_max" name="daily_max">${[1, 2, 3, 5, 8, 10].map((v) => html`<option value="${v}" ${v === s.dailyMax ? raw('selected') : ''}>${v}</option>`)}</select> <button>Enregistrer</button>`)}
${s.trial ? postForm('/a-valider/essai', csrf, html`<label><input type="checkbox" name="confirm" required> J'ai vérifié plusieurs simulations dans data/outbox et je veux que les prochaines validations partent vraiment</label> <button class="danger">Quitter le mode essai</button>`) : ''}</details></div></div></section>`;
}

function pendingCard(rows, csrf) {
  const live = rows.filter((r) => ['pending', 'sending', 'manual'].includes(r.status));
  if (!live.length) return '';
  return html`<h2>En cours</h2><div class="card">${live.map((r) => html`<div class="row"><div class="t"><b>${r.title}</b> · ${r.company ?? ''}<div class="meta">${r.status === 'pending' ? html`${r.trial ? 'simulation' : 'e-mail'} à ${r.recipient} : ${r.leftSec >= 3600 ? html`part le <b>${momentFr(r.due_at)}</b>` : html`part dans <b class="countdown" data-left="${r.leftSec}">${fmtLeft(r.leftSec)}</b>`}` : r.status === 'manual' ? html`dossier prêt : <a href="${r.url}" target="_blank" rel="noopener noreferrer">ouvrir l'annonce</a>, <a href="/offer/${r.job_id}/letter.pdf">lettre (PDF)</a>, <a href="/offer/${r.job_id}#documents">CV</a>, puis déposez vous-même sur le site` : STATUS[r.status]}</div></div>
<div class="actions">${r.status === 'manual' ? postForm(`/a-valider/envoi/${r.id}/depose`, csrf, html`<button class="primary">${icon('tick')} J'ai déposé ma candidature</button>`) : ''}${['pending', 'manual'].includes(r.status) ? postForm(`/a-valider/envoi/${r.id}/annuler`, csrf, html`<button>${icon('undo')} Annuler</button>`) : ''}</div></div>`)}</div>`;
}

function uncertainCard(rows, csrf) {
  const list = rows.filter((r) => r.status === 'uncertain');
  if (!list.length) return '';
  return html`<h2>${icon('help')} À vérifier</h2><div class="card">${list.map((r) => html`<div class="row"><div class="t"><b>${r.title}</b> · ${r.company ?? ''}<div class="meta">L'application s'est arrêtée pendant l'envoi à ${r.recipient}. Cherchez cet e-mail dans vos messages envoyés. Rien ne sera renvoyé automatiquement.</div></div>
<div class="actions">${postForm(`/a-valider/envoi/${r.id}/verifier`, csrf, html`<input type="hidden" name="outcome" value="sent"><button class="primary">Il est parti</button>`)}${postForm(`/a-valider/envoi/${r.id}/verifier`, csrf, html`<input type="hidden" name="outcome" value="not_sent"><label><input type="checkbox" name="confirm" required> absent des messages envoyés</label> <button>Il n'est pas parti</button>`)}</div></div>`)}</div>`;
}

function orphanCard(rows, csrf) {
  if (!rows.length) return '';
  return html`<h2>Approuvées sans envoi programmé</h2><div class="card"><p class="meta">Rien ne partira pour ces candidatures. Reprenez la validation, ou déclarez votre dépôt depuis « Postuler ».</p>${rows.map((r) => html`<div class="row"><div class="t"><b>${r.title}</b> · ${r.company ?? ''}</div>
<div class="actions">${postForm(`/offer/${r.job_id}/revoke`, csrf, html`<input type="hidden" name="vers" value="a-valider"><button>Reprendre la validation</button>`)}<a class="btn" href="/offer/${r.job_id}/apply">Postuler</a></div></div>`)}</div>`;
}

/** Ce qui a vraiment été contrôlé, puis ce qui demande votre attention. Une ligne verte n'apparaît que si le contrôle a eu lieu et n'a rien trouvé. */
function checkList({ checks, app, facts }) {
  const none = (re) => !checks.blocks.some((b) => re.test(b));
  const ok = [
    facts && none(/absent de votre profil/) && 'Chaque fait vient de votre profil, de l’annonce ou de vous',
    app.cover_letter && none(/emplacement non rempli|illisible/) && 'Aucun passage resté à compléter',
    app.cv_resume_id && 'CV choisi',
    none(/déjà candidaté|déjà parti/) && 'Pas de candidature en double',
  ].filter(Boolean);
  return html`<section><div class="sect2"><h2>Vérifications</h2></div><div class="card"><ul class="ok-list">${checks.blocks.map((b) => html`<li class="no">${b}</li>`)}${checks.alerts.map((b) => html`<li class="warn">${b}</li>`)}${ok.map((b) => html`<li>${b}</li>`)}</ul></div></section>`;
}

const cut = (t, n) => { const x = String(t ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, x.lastIndexOf(' ', n))}…` : x; };

/** Une candidature à relire : la lettre et le CV à gauche, la validation, les contrôles et l'annonce à droite. */
function reviewGrid({ c, checks, facts, settings, idemKey, shownAt, csrf }) {
  const { offer: o, app: a } = c;
  const blocked = checks.blocks.length > 0;
  const mail = checks.channel === 'email';
  const missions = (c.analysis?.missions ?? []).slice(0, 4);
  return html`<div class="duo"><div class="card review">
${mail ? html`<div class="sect2"><h2>E-mail</h2><a href="/offer/${o.id}/edit">Modifier</a></div><p class="meta">Objet : <b>${a.email_subject ?? ''}</b></p><pre class="review-text">${a.email_body ?? ''}</pre>` : ''}
${a.cover_letter ? html`<div class="sect2"><h2>Ma lettre de motivation</h2><a href="/offer/${o.id}/edit" data-key="m">Modifier</a></div><pre class="review-text" id="rv-letter">${a.cover_letter}</pre>` : ''}
${a.short_message ? html`<details class="fold"${mail ? '' : raw(' open')}><summary>Message court, pour un formulaire</summary><pre class="review-text" id="rv-short">${a.short_message}</pre></details>` : ''}
${!mail && a.cover_letter ? html`<div class="actions"><button type="button" data-copy="rv-letter">Copier la lettre</button>${a.short_message ? html`<button type="button" data-copy="rv-short">Copier le message court</button>` : ''}</div>` : ''}
<div class="sect2"><h2>CV joint</h2><a href="/offer/${o.id}/edit">Changer</a></div><p>${a.cv_resume_id ? html`<a href="${a.cv_variant === 'adapted' ? `/offer/${o.id}/cv-adapted.pdf` : `/resume/${a.cv_resume_id}.pdf`}">${a.cv_used ?? 'Ouvrir le CV'}</a>, version ${a.cv_variant === 'adapted' ? 'réordonnée pour ce poste' : 'd’origine'}` : 'Aucun CV choisi'}${a.cv_reason ? html`<br><span class="meta">${a.cv_reason}</span>` : ''}</p>
${c.evidence?.length ? html`<details class="fold"><summary>Réalisations citées (${c.evidence.length})</summary><ul>${c.evidence.map((e) => html`<li>${e.text}${e.reason ? html` <span class="meta">(${e.reason})</span>` : ''}</li>`)}</ul></details>` : ''}
</div>
<aside><div class="card deep"><b>${blocked ? 'À corriger avant de valider' : 'Prête à valider'}</b>
<p class="meta">${mail ? html`Par e-mail à <b>${checks.recipient}</b>. ${checks.settings.trial ? 'Mode essai : l’envoi est simulé, rien ne part.' : `Part ${settings.delayMin} minutes après, annulable jusque-là.`}` : 'Dépôt sur le site de l’annonce, par vous. Rien n’est soumis à votre place.'}</p>
<form method="post" action="/a-valider/${o.id}/valider" class="review-go">${csrfField(csrf)}<input type="hidden" name="idem" value="${idemKey}"><input type="hidden" name="fp" value="${checks.fingerprint}"><input type="hidden" name="shown" value="${shownAt}"><button${blocked ? raw(' disabled') : ''}>${mail && !checks.settings.trial ? 'Valider et envoyer' : mail ? 'Valider (simulation)' : 'Valider ma candidature'}</button></form></div>
${checkList({ checks, app: a, facts })}
${checks.blocks.some((b) => /^date limite/.test(b)) ? postForm(`/a-valider/${o.id}/date-limite`, csrf, html`<div class="card"><label for="deadline">Date limite mal lue ? Corrigez-la</label><input type="date" id="deadline" name="deadline"><p class="meta">Laissez vide s’il n’y en a pas.</p><button>Corriger la date</button></div>`) : ''}
<section><div class="sect2"><h2>L’annonce</h2><a href="/offer/${o.id}?onglet=annonce">Lire en entier</a></div><div class="card">${missions.length ? html`<ul class="tight-ul">${missions.map((m) => html`<li>${m}</li>`)}</ul>${c.analysis.mustHave?.length ? html`<p class="meta">Demandé : ${c.analysis.mustHave.join(', ')}</p>` : ''}` : html`<p>${cut(o.description, 380) || 'Texte de l’annonce non enregistré.'}</p>`}${o.url ? html`<p><a href="${o.url}" target="_blank" rel="noopener noreferrer">Voir sur le site</a></p>` : ''}</div></section>
${postForm(`/a-valider/${o.id}/ecarter`, csrf, html`<button>Pas intéressé</button>`)}</aside></div>`;
}

export function reviewPage({ auto = false, queue = [], orphans = [], current = null, checks = null, facts = false, journal = [], settings, idemKey = '', shownAt = 0, csrf, msg, err }) {
  const pending = journal.some((r) => r.status === 'pending' && r.leftSec < 3600);
  const c = current;
  const idx = queue.findIndex((q) => q.job_id === c?.offer.id);
  const next = queue.length > 1 ? queue[(idx + 1) % queue.length] : null;
  return layout({
    title: 'À valider', msg, err, refresh: pending ? 20 : 0,
    body: html`<p class="crumb"><a href="/candidatures?vue=traiter">← À traiter</a></p>
<div class="page-head"><div><h1>${c ? c.offer.company ?? c.offer.title : 'Relire et valider'}</h1>${c ? html`<p>${[c.offer.company ? c.offer.title : null, c.offer.location].filter(Boolean).join(' · ')}</p>` : ''}</div>${next ? html`<div class="actions"><span class="meta">${idx + 1} sur ${queue.length}</span><a class="btn" href="/a-valider?id=${next.job_id}" data-key="p">Passer à la suivante</a></div>` : ''}</div>
${auto ? html`<div class="msg warn">Envoi sans relecture activé : les dossiers sans alerte partent seuls. <a href="/reglages/experimental#sans-relecture">Régler ou éteindre</a></div>` : ''}
${settings.paused ? html`<div class="msg warn"><b>Pause générale : rien ne part.</b> ${postForm('/a-valider/pause', csrf, html`<input type="hidden" name="on" value="0"><button>Reprendre les envois</button>`)}</div>` : ''}
${uncertainCard(journal, csrf)}
${pendingCard(journal, csrf)}
${c ? reviewGrid({ c, checks, facts, settings, idemKey, shownAt, csrf }) : html`<div class="card"><b>Aucune candidature à relire.</b><p class="meta">Une candidature préparée arrive ici, avec sa lettre et son CV.</p><div class="actions"><a class="btn primary" href="/candidatures">Mes candidatures</a></div></div>`}
${orphanCard(orphans, csrf)}
${settingsBar(settings, csrf)}
<details class="card fold"><summary>Journal des validations et des envois</summary>${journal.length ? journal.map((r) => html`<div class="row"><div class="t">${STATUS[r.status] ?? r.status} · <b>${r.title}</b> · ${r.company ?? ''}<div class="meta">${momentFr(r.created_at)} · ${r.channel}${r.trial ? ' · essai' : ''}${r.detail ? ` · ${r.detail}` : ''}</div></div></div>`) : html`<p class="meta">Aucune validation pour l’instant.</p>`}</details>
<p class="meta">Relire plusieurs dossiers d’affilée et choisir l’heure de départ : <a href="/reglages/experimental">page Expérimental</a>.${next ? ' Raccourcis : P passe à la suivante, M ouvre la modification.' : ''}</p>`,
  });
}
