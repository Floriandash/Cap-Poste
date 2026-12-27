/** Entrée unique : un champ (lien ou texte de l'annonce), puis la progression étape par étape. */
import { html } from './html.js';
import { icon } from './icons.js';
import { layout, csrfField, bookmarkletHref } from './views.js';

const sec = (ms) => `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
const ICON = { running: icon('clock'), ok: icon('tick'), skip: icon('skip'), error: icon('alert') };

export function intakePage({ csrf, msg, err, url = '', reason = '', origin = '' }) {
  return layout({
    title: 'Ajouter une offre par lien', msg, err,
    body: html`<h1>Ajouter une offre par lien</h1>
<section class="card intake">${reason ? html`<p class="msg err">${reason}</p>` : ''}
<form method="post" action="/add/preparer">${csrfField(csrf)}
${url ? html`<input type="hidden" name="input" value="${url}"><p class="meta">Annonce : <a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a></p>
<label for="paste">Texte de l’annonce (copiez tout le contenu de la page, le nettoyage est automatique)</label><textarea id="paste" name="pasted" rows="6" class="grow" required></textarea>`
  : html`<label for="in">Lien de l’annonce, ou son texte</label><textarea id="in" name="input" rows="2" class="grow" required placeholder="https://… ou collez le texte de l’annonce"></textarea>`}
<div class="actions"><button class="primary">Préparer ma candidature</button></div></form>
<p class="meta">L’annonce est lue, puis votre CV et votre lettre sont préparés. <b>Rien n’est envoyé</b> : le dossier attend votre relecture.</p></section>
${origin ? html`<section class="card"><h2 style="margin-top:0;font-size:17px">Depuis un site qui refuse la lecture</h2><p class="meta">APEC, Welcome to the Jungle… : glissez ce bouton dans votre barre de favoris. Sur une annonce ouverte, un clic envoie son texte ici, et vous vérifiez avant d’enregistrer.</p><p><a class="btn" href="${bookmarkletHref(origin)}" title="Glissez-moi dans la barre de favoris">${icon('clip')} Envoyer à Recherche d’emploi</a></p></section>` : ''}`,
  });
}

export function intakeProgressPage({ job }) {
  const total = job.finishedAt ? job.finishedAt - job.startedAt : Date.now() - job.startedAt;
  return layout({
    title: 'Préparation en cours', refresh: job.state === 'running' ? 1 : 0,
    body: html`<h1>Préparation de votre candidature</h1>
<section class="card"><p><b>${job.state === 'running' ? 'En cours…' : 'Terminé'}</b> · ${sec(total)} écoulées</p>
<ol class="intake-steps">${job.steps.map((s) => html`<li class="st-${s.state}">${ICON[s.state] ?? ''} <b>${s.label}</b> <span class="meta">${s.state === 'running' ? 'en cours' : sec(s.ms)}${s.note ? ` · ${s.note}` : ''}</span></li>`)}</ol>
${job.state === 'running' ? html`<p class="meta">La page se met à jour toute seule.</p>` : ''}
${job.state !== 'running' && job.result?.reason ? html`<p class="msg ${job.result.ok ? '' : 'err'}">${job.result.reason}</p>` : ''}
${job.state !== 'running' && job.result?.jobId ? html`<p><a class="btn primary" href="/offer/${job.result.jobId}?onglet=candidature">Relire le dossier →</a></p>` : ''}
${job.state === 'error' ? html`<p class="msg err">${job.error}</p><p><a class="btn" href="/add">Recommencer</a></p>` : ''}</section>`,
  });
}
