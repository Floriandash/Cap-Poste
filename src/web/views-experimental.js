/** Page « Expérimental » : essai, envoi d'un lot relu à heures choisies, option sans relecture, extension pour les formulaires. */
import { momentFr } from '../util/date.js';
import { html } from './html.js';
import { layout, csrfField } from './views.js';
import { DAYS, GAPS, MIN_SCORES } from '../experimental/plan.js';

const H = '/reglages/experimental';
const form = (path, csrf, inner) => html`<form method="post" action="${H}${path}">${csrfField(csrf)}${inner}</form>`;
const chip = (ok, text) => html`<span class="pill ${ok ? 'have-ok' : 'have-partial'}" style="margin-left:0">${text}</span>`;
const plural = (n, one, many) => `${n} ${n > 1 ? many : one}`;

function testCard({ route, exp, tested, myAddress, csrf }) {
  const t = exp.test;
  const waiting = t?.status === 'sent';
  return html`<h2 id="essai">1. Essai vers vous-même</h2><div class="card">
${!route ? html`<p style="margin-top:0">Aucune messagerie connectée ne peut envoyer.</p>
<ul><li><b>Gmail</b> : connectez-la avec un mot de passe d’application, puis activez l’envoi sur ce compte.</li><li><b>Outlook, Hotmail, Live</b> : connectez Outlook Web par le navigateur. Microsoft refuse souvent l’envoi par mot de passe d’application.</li></ul><a class="btn primary" href="/comptes">Connecter ma messagerie</a>`
    : html`<p style="margin-top:0">Messagerie : <b>${route.label}</b> ${tested ? chip(true, '✓ essai reçu') : chip(false, 'essai à faire')}</p>
${waiting ? html`<div class="msg warn">Essai <b>${t.code}</b> vers ${t.address}, le ${momentFr(t.at)}. ${t.message ?? ''} L’avez-vous reçu, avec sa pièce jointe ?</div><div class="actions">${form('/essai/recu', csrf, html`<input type="hidden" name="recu" value="1"><button class="primary">Oui, reçu</button>`)}${form('/essai/recu', csrf, html`<button>Non, rien reçu</button>`)}</div>` : ''}
${t?.status === 'failed' ? html`<div class="msg err">Dernier essai non abouti : ${t.message}</div>` : ''}
${form('/essai', csrf, html`<div class="actions">${route.kind === 'web' ? html`<input type="email" name="address" value="${t?.address ?? myAddress}" aria-label="Votre propre adresse e-mail" required style="flex:1 1 240px">` : ''}<button class="${tested || waiting ? '' : 'primary'}">${t ? 'Refaire l’essai' : 'M’envoyer un essai'}</button></div>`)}
<p class="meta" style="margin-bottom:0">Un seul e-mail avec une petite pièce jointe, vers votre adresse. Aucune candidature réelle n’est programmée ici tant que vous n’avez pas confirmé sa réception.${route.kind === 'web' ? ' Avec Outlook Web, l’envoi peut prendre une minute ; la fenêtre du navigateur reste invisible.' : ''}</p>`}</div>`;
}

function dossier(r) {
  const { offer: o, app: a, checks: c } = r;
  const letter = a.cover_letter && c.full && a.cover_letter.trim();
  return html`<details class="card"><summary><b>${o.title}</b> · ${o.company ?? ''} <span class="meta">${a.match_score != null ? `${a.match_score}/100 · ` : ''}à ${c.recipient}</span>${c.alerts.length ? html` <span class="chip warn">${plural(c.alerts.length, 'point à lire', 'points à lire')}</span>` : ''}</summary>
${c.alerts.length ? html`<div class="msg warn"><ul style="margin:0">${c.alerts.map((x) => html`<li>${x}</li>`)}</ul></div>` : ''}
<p class="meta">CV : ${a.cv_resume_id ? html`<a href="${a.cv_variant === 'adapted' ? `/offer/${o.id}/cv-adapted.pdf` : `/resume/${a.cv_resume_id}.pdf`}">${a.cv_used ?? 'ouvrir'}</a>` : ''} · <a href="/a-valider?id=${o.id}">écran complet</a> · <a href="/offer/${o.id}#documents">modifier</a></p>
<h3>E-mail</h3><p class="meta">Objet : <b>${a.email_subject ?? ''}</b></p><pre class="review-text">${a.email_body ?? ''}</pre>
${letter ? html`<h3>Lettre de motivation</h3><pre class="review-text">${a.cover_letter}</pre>` : ''}
<input type="hidden" name="fp_${o.id}" value="${c.fingerprint}"><input type="hidden" name="idem_${o.id}" value="${r.idem}">
<label class="relu"><input type="checkbox" name="relu" value="${o.id}"> J’ai relu ce dossier, il peut partir</label></details>`;
}

function batchCard({ exp, items, more, held, planned, settings, tested, csrf }) {
  const canGo = settings.trial || tested;
  return html`<h2 id="lot">2. Envoyer un lot relu</h2><div class="card">
${form('/horaires', csrf, html`<fieldset class="checks"><legend>Jours d’envoi</legend>${DAYS.map(([k, l]) => html`<label class="chipcheck"><input type="checkbox" name="jour" value="${k}" ${exp.days.includes(k) ? 'checked' : ''}> ${l}</label>`)}</fieldset>
<div class="filters" style="margin:14px 0 0"><label for="de">De</label><input type="time" id="de" name="de" value="${exp.from}" required><label for="a">à</label><input type="time" id="a" name="a" value="${exp.to}" required><label for="ecart">un envoi toutes les</label><select id="ecart" name="ecart">${GAPS.map((g) => html`<option value="${g}" ${g === exp.gap ? 'selected' : ''}>${g} minutes</option>`)}</select><button>Enregistrer</button></div>`)}
<p class="meta" style="margin-bottom:0">L’ordinateur et l’application doivent être ouverts à ces heures. Sinon, l’envoi est décalé au créneau suivant. ${settings.usedToday} validation(s) sur ${settings.dailyMax} aujourd’hui, <a href="/a-valider">changer le plafond</a>.</p></div>
${settings.paused ? html`<div class="msg warn">Pause générale : rien ne part. <a href="/a-valider">Reprendre les envois</a></div>` : ''}
${settings.trial ? html`<div class="msg warn">Mode essai : ces envois seront simulés, rien ne partira. <a href="/a-valider">Quitter le mode essai</a></div>` : ''}
${planned.length ? html`<h3>Programmés</h3><div class="card">${planned.map((r) => html`<div class="row"><div class="t"><b>${r.title}</b> · ${r.company ?? ''}<div class="meta">${r.trial ? 'simulation' : `à ${r.recipient}`}, le ${momentFr(r.due_at)}${/sans relecture/.test(r.detail) ? ' · sans relecture' : ''}</div></div>${form(`/annuler/${r.id}`, csrf, html`<button>Annuler</button>`)}</div>`)}</div>` : ''}
<h3>À relire</h3>
${items.length ? form('/programmer', csrf, html`${items.map(dossier)}<div class="actions"><button class="primary big" ${canGo ? '' : 'disabled'}>Programmer les dossiers relus</button></div>${canGo ? '' : html`<p class="meta">Faites d’abord l’essai ci-dessus.</p>`}`)
    : html`<div class="card"><p style="margin:0">${more ? 'Plafond du jour atteint : la suite demain.' : 'Aucun dossier prêt à partir par e-mail.'}</p></div>`}
${items.length && more ? html`<p class="meta">${plural(more, 'autre dossier attend', 'autres dossiers attendent')} : le plafond du jour s’applique.</p>` : ''}
${held.length ? html`<p class="meta">${plural(held.length, 'dossier bloqué', 'dossiers bloqués')} (texte à corriger, date dépassée…) : <a href="/a-valider">voir dans « À valider »</a>.</p>` : ''}`;
}

function autoCard({ exp, auto, tested, settings, csrf }) {
  const ready = tested && !settings.trial;
  return html`<h2 id="sans-relecture">3. Envoi sans relecture ${chip(!exp.auto, exp.auto ? 'activé' : 'éteint')}</h2><div class="card">
<p style="margin-top:0">L’application valide seule les dossiers prêts à partir par e-mail qui n’ont <b>aucun blocage ni aucune alerte</b>, avec une note suffisante, dans la limite du plafond du jour et aux heures choisies. Chacun reste annulable jusqu’à son départ.</p>
${exp.auto ? html`<p>Note minimale : ${exp.minScore}/100${exp.adNotes ? ', remarques sur l’annonce tolérées' : ''}. ${plural(auto, 'dossier répond', 'dossiers répondent')} aux conditions en ce moment.</p>${form('/sans-relecture', csrf, html`<button class="danger">Éteindre</button>`)}`
    : ready ? form('/sans-relecture', csrf, html`<input type="hidden" name="on" value="1"><div class="filters"><label for="note">Note minimale</label><select id="note" name="note">${MIN_SCORES.map((n) => html`<option value="${n}" ${n === exp.minScore ? 'selected' : ''}>${n}/100</option>`)}</select></div>
<label class="relu"><input type="checkbox" name="annonce" ${exp.adNotes ? 'checked' : ''}> Tolérer les remarques sur l’annonce (« salaire non indiqué », « télétravail non évoqué »). Sans cette case, très peu de dossiers partiront.</label>
<label class="relu"><input type="checkbox" name="confirm" required> J’accepte que des candidatures partent sans que je les relise</label><div class="actions"><button class="danger">Activer</button></div>`)
      : html`<p class="meta" style="margin-bottom:0">Disponible après ${[!tested && 'un essai reçu', settings.trial && 'la fin du mode essai'].filter(Boolean).join(' et ')}.</p>`}
<p class="meta" style="margin-bottom:0">Les contrôles repèrent un fait absent de votre profil, pas une phrase maladroite : la relecture reste plus sûre.</p></div>`;
}

function formsCard({ ext, csrf }) {
  return html`<h2 id="formulaires">4. Remplir les formulaires</h2><div class="card">
<p style="margin-top:0">Une petite extension pour Chrome ou Edge, sur cet ordinateur. Sur la page d’un formulaire, vous cliquez sur « Remplir les champs » : elle met vos coordonnées, et le CV, la lettre et le message du dossier validé.</p>
<ul><li>Elle laisse vides les questions qu’elle ne reconnaît pas (salaire, disponibilité, cases à cocher…) et vous en donne la liste.</li><li>Elle ne clique jamais « Envoyer » et ne touche pas aux CAPTCHA.</li><li>Elle ne fonctionne pas sur LinkedIn et Indeed, qui l’interdisent.</li></ul>
${ext.dir ? html`<ol class="steps"><li>Ouvrez <code>chrome://extensions</code> (ou <code>edge://extensions</code>) et activez le « Mode développeur ».</li><li>Cliquez « Charger l’extension non empaquetée » et choisissez ce dossier :<br><code style="word-break:break-all">${ext.dir}</code></li><li>Validez votre dossier dans <a href="/a-valider">À valider</a>, ouvrez le formulaire, puis cliquez sur l’icône de l’extension.</li></ol><p class="meta">Ce dossier contient une clé personnelle : ne le partagez pas.</p>`
    : form('/extension', csrf, html`<button class="primary">Préparer l’extension</button>`)}
<h3 style="margin-top:22px">Prénom et nom dans les formulaires</h3>${ext.names.first ? '' : html`<p class="meta">Votre nom compte plus de deux mots : indiquez le découpage, l’extension ne le devine pas.</p>`}
${form('/noms', csrf, html`<div class="filters" style="margin:0"><input type="text" name="prenom" value="${ext.names.first ?? ''}" placeholder="Prénom" aria-label="Prénom" required style="flex:1 1 140px;width:auto"><input type="text" name="nom" value="${ext.names.last ?? ''}" placeholder="Nom" aria-label="Nom" required style="flex:1 1 140px;width:auto"><button>Enregistrer</button></div>`)}</div>`;
}

export function experimentalPage(p) {
  return layout({
    title: 'Expérimental', msg: p.msg, err: p.err,
    body: html`<p class="crumb"><a href="/reglages">← Réglages</a></p><h1>Expérimental</h1>
<p class="meta">Pour envoyer plus vite. Ces fonctions sont récentes : commencez par l’essai. Les règles de fond ne changent pas : aucun fait inventé, et un dossier modifié après validation ne part pas.</p>
${testCard(p)}${batchCard(p)}${autoCard(p)}${formsCard(p)}`,
  });
}
