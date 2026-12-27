import { nb } from '../util/accord.js';
import { html, esc } from '../web/html.js';

/** Les sujets contiennent des données d'annonces : on neutralise tout saut de ligne (injection d'en-têtes). */
export const oneLine = (s) => String(s ?? '').replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();

const wrap = (title, inner) => html`<!doctype html><html lang="fr"><body style="font:15px/1.5 -apple-system,Segoe UI,Roboto,Arial,sans-serif;color:#1c2430;max-width:680px;margin:0 auto;padding:16px"><h2 style="margin:0 0 12px">${title}</h2>${inner}<hr style="border:0;border-top:1px solid #e1e5eb;margin:24px 0 8px"><p style="color:#5d6b7e;font-size:12px">Message automatique de votre agent de recherche d'emploi (local). Rien n'est envoyé à un recruteur sans votre validation.</p></body></html>`;
const ul = (items, color) => (items.length ? html`<ul style="margin:6px 0 14px;padding-left:20px">${items.map((i) => html`<li style="margin:3px 0;color:${color}">${i}</li>`)}</ul>` : html`<p style="color:#5d6b7e">—</p>`);
const row = (k, v) => html`<tr><td style="padding:3px 12px 3px 0;color:#5d6b7e;vertical-align:top">${k}</td><td style="padding:3px 0"><b>${v}</b></td></tr>`;
const list = (items) => items.map((i) => `  - ${i}`).join('\n');

/** 1. Nouvelle offre très intéressante. */
export function offerRecommendedEmail({ offer, app, why, vigilance, resumeLabel, baseUrl }) {
  const subject = oneLine(`[Candidature] Offre recommandée – ${offer.company} – ${offer.title}`);
  const local = baseUrl ? `${baseUrl}/offer/${offer.id}` : null;
  const text = `Offre recommandée — score ${app.match_score}/100

Entreprise : ${offer.company}
Poste : ${offer.title}
Localisation : ${offer.location ?? 'non précisée'}
Contrat : ${offer.contract_type ?? 'non précisé'}
Salaire : ${offer.salary ?? 'non communiqué'}
Score : ${app.match_score}/100

Pourquoi cette offre correspond :
${list(why)}

Points de vigilance :
${vigilance.length ? list(vigilance) : '  - aucun'}

Lien vers l'offre : ${offer.url ?? '—'}
CV recommandé : ${resumeLabel ?? '—'}
${local ? `Fiche dans votre interface locale : ${local}\n` : ''}
Lettre générée :
----------------------------------------
${app.cover_letter ?? '(pas encore générée)'}
----------------------------------------`;
  const body = wrap(`Offre recommandée — ${app.match_score}/100`, html`<table>${row('Entreprise', offer.company)}${row('Poste', offer.title)}${row('Localisation', offer.location ?? 'non précisée')}${row('Contrat', offer.contract_type ?? 'non précisé')}${row('Salaire', offer.salary ?? 'non communiqué')}${row('Score', `${app.match_score}/100`)}${row('CV recommandé', resumeLabel ?? '—')}</table>
<h3>Pourquoi cette offre correspond</h3>${ul(why, '#177a43')}<h3>Points de vigilance</h3>${ul(vigilance, '#a85d00')}
<p><a href="${offer.url ?? '#'}">Voir l'offre</a>${local ? html` · <span style="color:#5d6b7e">interface locale : ${local}</span>` : ''}</p>
<h3>Lettre générée</h3><pre style="white-space:pre-wrap;font:inherit;background:#f6f7f9;border-radius:8px;padding:12px">${app.cover_letter ?? '(pas encore générée)'}</pre>`);
  return { subject, text, html: body.toString() };
}

/** 2. Candidature envoyée. */
export function applicationSentEmail({ offer, app, to, sentAt, attachments, simulated }) {
  const subject = oneLine(`[Candidature envoyée] ${offer.company} – ${offer.title}`);
  const text = `Candidature ${simulated ? 'SIMULÉE (aucun envoi réel)' : 'envoyée'} le ${sentAt}

Entreprise : ${offer.company}
Poste : ${offer.title}
Destinataire : ${to}
Pièces jointes : ${attachments.join(', ')}
Offre : ${offer.url ?? '—'}

Message envoyé :
Objet : ${app.email_subject}

${app.email_body}`;
  const body = wrap(simulated ? 'Candidature simulée' : 'Candidature envoyée', html`<table>${row('Entreprise', offer.company)}${row('Poste', offer.title)}${row('Destinataire', to)}${row('Envoyée le', sentAt)}${row('Pièces jointes', attachments.join(', '))}</table><p><a href="${offer.url ?? '#'}">Voir l'offre</a></p><h3>Message envoyé</h3><p><b>Objet :</b> ${app.email_subject}</p><pre style="white-space:pre-wrap;font:inherit;background:#f6f7f9;border-radius:8px;padding:12px">${app.email_body}</pre>`);
  return { subject, text, html: body.toString() };
}

/** 3. Résumé quotidien. */
export function digestEmail({ date, stats, top, pendingApproval, awaiting, baseUrl }) {
  const subject = oneLine(nb`[Résumé] Recherche d'emploi – ${stats.newToday} nouvelle(s) offre(s) – ${date}`);
  const line = (j) => `${String(j.match_score).padStart(3)}${j.priority != null ? ` · priorité ${j.priority}` : ''}  ${j.title} — ${j.company} (${j.location ?? '?'}, ${j.contract_type ?? '?'})${j.minutes ? ` · ~${j.minutes} min · ${j.next}` : ''}${j.url ? '\n       ' + j.url : ''}`;
  const text = `Résumé du ${date}

Nouvelles offres : ${stats.newToday} · très bonnes (≥ ${stats.good}) : ${stats.goodCount} · à examiner : ${stats.reviewCount}
Candidatures envoyées : ${stats.applied} · réponses reçues : ${stats.responses} · entretiens : ${stats.interviews}

À traiter aujourd'hui (par priorité) :
${top.length ? top.map(line).join('\n') : '  (aucune)'}

En attente de votre approbation (CV + lettre prêts) :
${pendingApproval.length ? pendingApproval.map(line).join('\n') : '  (aucune)'}

Candidatures sans réponse depuis plus de 7 jours :
${awaiting.length ? awaiting.map((j) => `  - ${j.company} — ${j.job_title} (envoyée le ${String(j.applied_at).slice(0, 10)})`).join('\n') : '  (aucune)'}
${baseUrl ? `\nInterface : ${baseUrl}` : ''}`;
  const li = (j) => html`<li style="margin:5px 0"><b>${j.match_score}</b> · <a href="${j.url ?? '#'}">${j.title}</a> — ${j.company} <span style="color:#5d6b7e">(${j.location ?? '?'}, ${j.contract_type ?? '?'})</span></li>`;
  const body = wrap(`Résumé du ${date}`, html`<p>${stats.newToday} nouvelle(s) offre(s) · <b>${stats.goodCount}</b> très bonnes · <b>${stats.reviewCount}</b> à examiner · ${stats.applied} candidature(s) envoyée(s) · ${stats.responses} réponse(s) · ${stats.interviews} entretien(s)</p>
<h3>À traiter aujourd'hui</h3><ul>${top.map(li)}</ul><h3>En attente de votre approbation</h3><ul>${pendingApproval.map(li)}</ul>
<h3>Sans réponse depuis plus de 7 jours</h3><ul>${awaiting.map((j) => html`<li>${j.company} — ${j.job_title} <span style="color:#5d6b7e">(envoyée le ${String(j.applied_at).slice(0, 10)})</span></li>`)}</ul>`);
  return { subject, text, html: body.toString() };
}

/** 4. Réponse détectée (phase 7). */
export function replyDetectedEmail({ offer, category, label, from, subject: mailSubject, snippet, received, nextAction = null, suggestion = null }) {
  const subject = oneLine(`[Réponse] ${label} – ${offer.company} – ${offer.title}`);
  const text = `Réponse détectée : ${label}\n\nEntreprise : ${offer.company}\nPoste : ${offer.title}\nDe : ${from}\nReçue le : ${received}\nObjet : ${mailSubject}\n\nExtrait :\n${snippet}\n${nextAction ? `\nProchaine action proposée : ${nextAction.label}\n${nextAction.detail}\n` : ''}${suggestion ? `\nStatut proposé : « ${suggestion} » (à accepter ou refuser dans l'application, rien n'a changé).\n` : ''}\n(Votre e-mail n'a pas été déplacé ni supprimé.)`;
  const body = wrap(`Réponse détectée : ${label}`, html`<table>${row('Entreprise', offer.company)}${row('Poste', offer.title)}${row('De', from)}${row('Reçue le', received)}${row('Objet', mailSubject)}</table><h3>Extrait</h3><pre style="white-space:pre-wrap;font:inherit;background:#f6f7f9;border-radius:8px;padding:12px">${snippet}</pre>${nextAction ? html`<h3>Prochaine action proposée</h3><p><b>${nextAction.label}</b><br>${nextAction.detail}</p>` : ''}${suggestion ? html`<p><b>Statut proposé : « ${suggestion} »</b><br>À accepter ou refuser dans l'application : rien n'a changé.</p>` : ''}<p style="color:#5d6b7e">Votre e-mail n'a pas été déplacé ni supprimé.</p>`);
  return { subject, text, html: body.toString() };
}

export { esc };
