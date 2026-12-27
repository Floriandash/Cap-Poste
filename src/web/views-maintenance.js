import { fileURLToPath } from 'node:url';
/** Pages du mode avancé : diagnostic (avec mesures), configuration avancée, mise à jour. */
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { dateTimeFr } from '../util/date.js';
import { settingsBack, openRow } from './ui.js';
import { nb } from '../util/accord.js';
import { layout, csrfField, postForm, healthBody, progressBar } from './views.js';

const APP_DIR = fileURLToPath(new URL('../../', import.meta.url));

/** Temps constatés, dits simplement : « en général » est la valeur du milieu, pas une promesse. */
function measuresList(m) {
  if (!m) return '';
  const sec = (ms) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min ${String(Math.round((ms % 60_000) / 1000)).padStart(2, '0')}`);
  const lines = [
    ['Du lien collé au dossier prêt', m.link], ['Préparer une offre', m.prepare], ['Relire une candidature', m.review],
  ].filter(([, x]) => x?.count).map(([label, x]) => html`<li>${label} : <b>${sec(x.medianMs)}</b> en général</li>`);
  if (m.aiPerApplication?.count) lines.push(html`<li>Demandes à l’IA par candidature : <b>${m.aiPerApplication.median}</b> en général, ${m.aiPerApplication.max} au plus</li>`);
  return lines.length ? html`<ul class="tight-ul">${lines}</ul><p class="meta">Sur les ${m.days} derniers jours.</p>` : html`<p class="meta">Pas encore de mesure : elles viennent avec vos premières candidatures.</p>`;
}

/** Résultat du diagnostic : une phrase, puis seulement ce qui ne va pas ; le relevé complet au clic. */
function diagnosticResult(diag) {
  const bad = diag.lines.filter((l) => l.kind === 'ko');
  const n = diag.lines.filter((l) => l.kind === 'ok').length;
  return html`<section class="card"><h2 style="margin-top:0">${bad.length ? nb`${bad.length} point(s) à regarder` : 'Tout va bien'}</h2>
${bad.length ? html`<ul class="ok-list">${bad.map((l) => html`<li class="no">${l.text}${l.hint ? html`<div class="meta">${l.hint}</div>` : ''}</li>`)}</ul>` : ''}<p class="meta">${nb`${n} point(s) vérifié(s)`} le ${dateTimeFr(diag.at)}${diag.aiCall ? '' : ', sans appel réel à l’IA'}.</p>
<details><summary>Relevé complet</summary>${diag.lines.map((l) => (l.kind === 'section' ? html`<h3>${l.text}</h3>` : html`<div class="meta">${{ ok: '✓', ko: '✗', na: '·' }[l.kind]} ${l.text}${l.hint ? html` (${l.hint})` : ''}</div>`))}</details></section>`;
}

/** Diagnostic du système . */
export function diagnosticPage({ diag, health = null, healthMode = 'never', healthModes = [], measures = null, csrf, msg, err }) {
  const running = diag.state === 'running';
  const bad = (health?.items ?? []).filter((i) => i.level === 'error' || i.level === 'warn').length;
  return layout({
    title: 'Diagnostic', msg, err, refresh: running ? 3 : 0,
    body: html`${settingsBack}<h1>Diagnostic</h1>
<div class="card"><p>Vérifie que le programme, vos données, les sites d'emploi, l'IA et vos comptes e-mail marchent. Rien n'est modifié ni envoyé.</p>
<form method="post" action="/diagnostic/lancer">${csrfField(csrf)}<label><input type="checkbox" name="ia"> Tester aussi l'IA avec une vraie demande (compte dans votre quota)</label>
<div class="actions"><button class="primary" ${running ? raw('disabled') : ''}>${icon('pulse')} Lancer le diagnostic</button></div></form>
${running ? html`<p class="meta">En cours… cette page se met à jour toute seule.</p>${progressBar(0, 0)}` : ''}</div>
${!running && diag.lines.length ? diagnosticResult(diag) : ''}
<div class="open-list">${openRow({ id: 'sante', title: 'Connexions', text: 'les sites et l’IA répondent-ils ?', value: health ? (bad ? `${bad} à regarder` : 'tout répond') : 'pas encore vérifié', edit: 'Voir', body: healthBody(health, csrf, 'diagnostic') })}
${openRow({ title: 'Vérification au démarrage', text: 'contrôle automatique des connexions', value: String(healthModes.find(([k]) => k === healthMode)?.[1] ?? '').replace(/ [(—].*/, ''), body: html`<h3>Contrôle automatique au démarrage</h3><p class="meta">Par défaut, jamais : l'outil s'ouvre tout de suite et vous vérifiez quand vous voulez.</p>
${postForm('/diagnostic/automatique', csrf, html`<select name="mode" aria-label="Contrôle automatique">${healthModes.map(([k, n]) => html`<option value="${k}" ${k === healthMode ? raw('selected') : ''}>${n}</option>`)}</select><div class="actions"><button>Enregistrer</button></div>`)}` })}
${openRow({ title: 'Temps constatés', text: 'pour préparer et relire vos candidatures', edit: 'Voir', body: measuresList(measures) })}</div>`,
  });
}

/** Configuration avancée : variables du fichier .env (hors secrets et chemins de programmes). */
export function configurationPage({ basic = [], groups, values, csrf, msg, err }) {
  const field = (v) => {
    const cur = values[v.key] ?? '';
    const eff = cur === '' ? (v.def ?? '') : cur;
    if (v.type === 'bool') return html`<label><input type="checkbox" name="v_${v.key}" ${eff === 'true' ? raw('checked') : ''}> ${v.label}</label>${v.help ? html`<span class="meta"> : ${v.help}</span>` : ''}`;
    if (v.type === 'choice') return html`<label for="v_${v.key}">${v.label}</label><select id="v_${v.key}" name="v_${v.key}">${v.choices.map(([k, n]) => html`<option value="${k}" ${k === eff ? raw('selected') : ''}>${n}</option>`)}</select>`;
    return html`<label for="v_${v.key}">${v.label}${v.help ? html` <span class="meta">— ${v.help}</span>` : ''}</label><input type="text" id="v_${v.key}" name="v_${v.key}" value="${cur}" placeholder="${v.def ?? ''}" ${v.type === 'number' ? raw('inputmode="numeric"') : ''}>`;
  };
  return layout({
    title: 'Configuration', msg, err,
    body: html`${settingsBack}<h1>Configuration avancée</h1>
<p class="meta">Pour les cas particuliers. Un champ vide garde la valeur affichée en gris. Ce qui a sa propre page n'est pas répété ici : <a href="/settings">métiers et zone</a>, <a href="/planification">heure de la recherche</a>, <a href="/agregateurs">sites d'emploi</a>, <a href="/comptes">e-mail</a>, <a href="/ia">IA</a>. Les mots de passe et les clés n'apparaissent jamais.</p>
<form method="post" action="/configuration">${csrfField(csrf)}
<h2>Réglages courants</h2>
<div class="card">${basic.map((v) => html`<div style="margin-bottom:10px">${field(v)}</div>`)}</div>
<h2>Tous les autres réglages <span class="meta">— repliés : ouvrez une rubrique seulement si vous savez ce que vous changez</span></h2>
${groups.map((g) => (g.vars.length ? html`<details class="fold"><summary><b>${g.label}</b></summary><div class="card">${g.vars.map((v) => html`<div style="margin-bottom:10px">${field(v)}</div>`)}${g.id === 'security' ? html`<label><input type="checkbox" name="confirm_auto"> J'ai compris : avec l'envoi automatique, l'agent peut envoyer seul des candidatures par e-mail (non recommandé).</label>` : ''}</div></details>` : ''))}
<div class="actions"><button class="primary">Enregistrer</button></div></form>`,
  });
}

/** Mise à jour du programme depuis le tableau de bord. */
export function updatePage({ u, restarting = false, recent = false, csrf, msg, err }) {
  const g = u.git;
  const j = u.job;
  const running = j.state === 'running';
  const stateMsg = { 'not-git': 'Ce dossier n’est pas un dépôt Git : installez Git (git-scm.com), puis fermez et rouvrez l’application.', 'no-upstream': 'La branche ne suit aucune branche GitHub.', offline: 'GitHub est injoignable (hors ligne ?) : réessayez avec une connexion.' }[g.state];
  const done = j.state === 'done' ? j.result : null;
  const needsRestart = done && ['updated', 'repaired'].includes(done.status);
  const actionForm = (action, label, primary = true) => postForm('/maj/lancer', csrf, html`<input type="hidden" name="action" value="${action}"><button class="${primary ? 'primary' : ''}" ${running ? raw('disabled') : ''}>${label}</button>`);
  const technical = html`<details class="fold"><summary>Détail technique</summary><p class="meta">Version ${u.version ?? '?'}${g.state === 'ok' ? html`, branche <code>${g.branch}</code> @ <code>${g.head}</code>` : ''}.</p>${j.state !== 'idle' && !running ? html`<pre class="meta" style="white-space:pre-wrap">${j.log.join('\n')}</pre>` : ''}${g.state === 'ok' && g.ahead > 0 ? html`<p class="meta">${nb`${g.ahead} modification(s) locale(s) (commits) seront conservées`} dans une branche de sauvegarde.</p>` : ''}</details>`;
  return layout({
    title: 'Mise à jour', msg, err, refresh: running || restarting || ['selfcheck'].includes(j.phase) ? 2 : 0,
    body: html`${settingsBack}<h1>Mise à jour</h1>
${restarting || recent ? html`<div class="msg">${restarting ? 'Redémarrage en cours… cette page se recharge toute seule.' : html`✓ <b>Mise à jour installée et application redémarrée</b> (version ${u.version}).`}</div>` : ''}
${j.state !== 'idle' ? html`<div class="card"><h2 style="margin-top:0">${running ? 'Installation en cours…' : 'Résultat'}</h2>${running ? html`${progressBar(0, 0)}<pre class="meta" style="white-space:pre-wrap">${j.log.join('\n')}</pre>` : ''}${done ? html`<div class="msg ${['updated', 'repaired', 'up-to-date'].includes(done.status) ? '' : 'err'}">${done.message}</div>` : j.state === 'error' ? html`<div class="msg err">${j.log.at(-1) ?? 'L’installation a échoué.'}</div>` : ''}
${j.phase === 'selfcheck' ? html`<div class="msg">Vérification de la nouvelle version…${progressBar(0, 0)}</div>` : ''}${j.phase === 'restarting' ? html`<div class="msg">✓ Nouvelle version vérifiée. <b>Redémarrage automatique en cours…</b> Cette page se rechargera toute seule.${progressBar(0, 0)}</div>` : ''}${j.phase === 'selfcheck-failed' ? html`<div class="msg err"><b>La nouvelle version ne démarre pas correctement : l'application actuelle reste active.</b> Utilisez « Réinstaller proprement ».</div>` : ''}${needsRestart && j.phase === 'restart-manual' ? html`<div class="msg"><b>Redémarrage nécessaire</b> : fermez cette fenêtre, puis relancez « candidature ».</div>` : ''}</div>` : ''}
${g.state === 'ok' && g.behind > 0 ? html`<div class="card upd-news"><h2 style="margin-top:0">${nb`${g.behind} nouveauté(s) disponible(s)`}${u.incomingVersion && u.incomingVersion !== u.version ? ` (version ${u.incomingVersion})` : ''}</h2>${actionForm('update', 'Installer maintenant')}<p class="meta">Vos CV, vos offres et vos réglages ne sont jamais touchés, et sont sauvegardés avant. L'application redémarre toute seule.</p>${u.changes.length ? html`<details><summary>Ce qui change</summary><ul class="tight-ul">${u.changes.map((c) => html`<li>${c}</li>`)}</ul></details>` : ''}</div>` : ''}
<div class="card">${stateMsg ? html`<div class="msg err">${stateMsg}</div>` : g.behind > 0 ? '' : html`<p><b class="have-ok">✓ Vous avez la dernière version</b> <span class="meta">(${u.version ?? '?'})</span></p>`}
${postForm('/maj/verifier', csrf, html`<button>${icon('update')} Vérifier maintenant</button>`)}
${g.state === 'ok' && g.dirty ? html`<div class="msg err">Vous avez modifié des fichiers du programme (${g.dirtyFiles.join(', ')}). Ils seront mis de côté avant le remplacement ; rien n'est perdu.</div>` : ''}</div>
${g.state === 'ok' && !running ? html`<div class="open-list">${openRow({ title: 'Réinstaller proprement', text: 'si quelque chose ne marche plus', edit: 'Voir', body: html`<p>Remplace le programme par la version publiée et réinstalle ce dont il a besoin. Vos données ne sont pas touchées.</p>${actionForm('repair', 'Réinstaller proprement', false)}` })}</div>` : ''}
<p class="meta">Pour ouvrir l’application : double-cliquez sur le fichier <b>Candidature</b> du dossier <code>${APP_DIR}</code>.</p>
${technical}`,
  });
}
