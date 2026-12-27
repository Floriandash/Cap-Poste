/** Comptes e-mail : une question à la fois (l'adresse d'abord). La lecture ne sert qu'à suivre les réponses ; rien n'est modifié dans la boîte. */
import { html } from './html.js';
import { layout, csrfField, postForm } from './views.js';
import { icon } from './icons.js';
import { settingsBack, openRow, switchForm, moreMenu } from './ui.js';
import { dateTimeFr } from '../util/date.js';

/** En-tête commun de « Comptes e-mail ». */
const mailHead = () => html`${settingsBack}<h1>Comptes e-mail</h1>`;
const READ_ONLY = html`<b>Lecture seule</b> : rien n'est supprimé, déplacé, marqué « lu » ni envoyé.`;
const askAddress = (csrf, address = '', label = 'Continuer') => html`<form method="post" action="/messagerie/detect">${csrfField(csrf)}<label for="addr">Quelle est votre adresse e-mail ?</label><input type="email" id="addr" name="address" value="${address}" placeholder="prenom.nom@gmail.com" autocomplete="off" required><div class="actions"><button class="primary">${label}</button></div></form>`;

// ── Comptes ──────────────────────────────────────────────────────────────────────────────────────────────────────

const stateOf = (a) => (a.needsReauth ? html`<span class="val bad">${icon('alert')} à reconnecter</span>` : !a.enabled ? html`<span class="val">${icon('pause')} désactivé</span>` : a.lastError ? html`<span class="val bad">${icon('alert')} erreur</span>` : html`<span class="val ok">✓ actif</span>`);
const lastRead = (a) => (a.lastSyncAt ? `dernière lecture ${dateTimeFr(a.lastSyncAt)}` : 'pas encore lu');

/** Compte lu par une ancienne connexion (session du navigateur) : réglé sur la page de connexion. */
const legacyRow = (a, csrf) => html`<li><div class="t"><b>${a.address}</b><span>${a.label}, ${lastRead(a)}</span></div><div class="go">${a.legacy === 'web' ? html`${moreMenu([postForm('/messagerie/navigateur/tester', csrf, html`<button>Tester la session</button>`), html`<a class="btn" href="/messagerie">Gérer la connexion</a>`])}${switchForm({ action: '/messagerie/navigateur/lecture', csrf, on: a.enabled, label: `Lire ${a.address}` })}` : html`<span class="val">${a.enabled ? 'lecture active' : 'lecture désactivée'}</span><a class="btn" href="/messagerie">Gérer</a>`}</div></li>`;

function sendingFold(a, csrf) {
  return html`<details class="fold"><summary>Envoyer mes candidatures depuis cette adresse : ${a.sendEnabled ? 'activé' : 'désactivé (par défaut)'}</summary>
<p class="meta">Avec le même mot de passe d'application. Jamais automatique : chaque envoi demande votre confirmation sur la page de la candidature. Testez la connexion d'envoi avant (aucun message n'est envoyé).</p>
<form method="post" action="/comptes/${a.id}/envoi">${csrfField(csrf)}<input type="hidden" name="action" value="${a.sendEnabled ? 'desactiver' : 'activer'}">
${a.sendEnabled ? '' : html`<details><summary>Paramètres d'envoi</summary><label for="sh_${a.id}">Serveur SMTP</label><input type="text" id="sh_${a.id}" name="smtp_host" value="${a.smtp.host}"><label for="sp_${a.id}">Port</label><input type="text" id="sp_${a.id}" name="smtp_port" value="${a.smtp.port}" inputmode="numeric"><label for="ss_${a.id}">Sécurité</label><select id="ss_${a.id}" name="smtp_security"><option value="ssl" ${a.smtp.security === 'ssl' ? 'selected' : ''}>SSL/TLS</option><option value="starttls" ${a.smtp.security === 'starttls' ? 'selected' : ''}>STARTTLS</option></select></details><label><input type="checkbox" name="confirm"> J'autorise Candidature à envoyer des e-mails depuis ${a.address}, uniquement quand je clique sur « Envoyer » et que je confirme.</label>`}
<div class="actions"><button class="${a.sendEnabled ? '' : 'primary'}">${a.sendEnabled ? 'Désactiver l\'envoi' : 'Activer l\'envoi'}</button></div></form>
${postForm(`/comptes/${a.id}/envoi/test`, csrf, html`<button>Tester la connexion d'envoi (sans envoyer)</button>`)}</details>`;
}

const accountRow = (a, csrf) => html`<li><div class="t"><b>${a.address}</b><span>${a.label}, ${lastRead(a)}</span>${a.lastError ? html`<span class="have-missing">${a.lastError}</span>` : ''}${a.canSend ? sendingFold(a, csrf) : ''}</div>
<div class="go">${stateOf(a)}${a.needsReauth ? html`<a class="btn primary" href="/messagerie?address=${encodeURIComponent(a.address)}&provider=${a.provider}">Reconnecter</a>` : ''}${moreMenu([postForm(`/comptes/${a.id}/test`, csrf, html`<button>Tester</button>`), postForm(`/comptes/${a.id}/resync`, csrf, html`<button>Relire depuis le début</button>`), postForm(`/comptes/${a.id}/delete`, csrf, html`<button class="danger">Déconnecter et supprimer les données</button>`)], `Autres actions : ${a.address}`)}${switchForm({ action: `/comptes/${a.id}/toggle`, csrf, on: a.enabled, label: `Lire ${a.address}` })}</div></li>`;

export function accountsPage({ accounts, protection, csrf, msg, err, lookback = 30 }) {
  return layout({
    title: 'Comptes e-mail', msg, err,
    body: html`${mailHead()}
<p class="meta">Pour repérer les réponses des recruteurs, et envoyer vos candidatures depuis votre adresse. ${READ_ONLY}</p>
${accounts.length ? html`<ul class="act-list">${accounts.map((a) => (a.legacy ? legacyRow(a, csrf) : accountRow(a, csrf)))}</ul><div class="sect2"><h2>Connecter un autre compte</h2></div>` : html`<div class="sect2"><h2>Aucun compte connecté</h2></div>`}
<div class="card">${askAddress(csrf)}
<p class="meta">Gmail, Outlook, Yahoo, Orange, Free, SFR, Proton, iCloud et autres. L'outil reconnaît votre fournisseur et vous guide. <a href="/comptes/ajouter">Saisir les paramètres moi-même</a></p></div>
<div class="open-list">${openRow({ title: 'Jusqu’où lire', text: 'pour repérer les réponses des recruteurs', value: `${lookback} derniers jours`, body: postForm('/comptes/fenetre', csrf, html`<label for="lookback">Nombre de jours (1 à 90)</label><input type="text" id="lookback" name="days" value="${lookback}" inputmode="numeric"><div class="actions"><button class="primary">Enregistrer</button></div>`) })}
${openRow({ title: 'Mes mots de passe', text: 'où ils sont gardés', value: 'sur cet ordinateur', edit: 'Voir', body: html`<p>Vos mots de passe d'application restent sur cet ordinateur, dans un coffre chiffré ${protection === 'passphrase' ? 'protégé par votre phrase secrète' : 'dont la clé est sur cet ordinateur'}. « Déconnecter » les efface d'ici ; retirez aussi le mot de passe d'application chez votre fournisseur si vous ne vous en servez plus.</p>` })}</div>`,
  });
}

// ── Connecter une boîte ──────────────────────────────────────────────────────────────────────────────────────────

/** Connexion par le navigateur : lecture automatique pour Outlook seulement ; ailleurs, on le dit et on n'affiche aucun faux bouton. */
function browserMethod({ provider, st, webJob, browser, csrf }) {
  const webmail = provider && browser.webmail[provider];
  const ok = !provider || browser.readers.includes(provider);
  if (!ok) return html`<p>La lecture par le navigateur n'est disponible que pour <b>Outlook / Hotmail</b>.${webmail ? html` Le site de votre messagerie : <a href="${webmail[1]}" target="_blank" rel="noopener noreferrer">${webmail[0]}</a>.` : ''}</p>`;
  return html`<p><b>Outlook, Hotmail, Live</b> : ${st.web.connected ? (st.web.active ? 'connecté, lecture active' : 'connecté, lecture désactivée') : 'pas encore connecté'}.</p>
<p class="meta">Une fenêtre s'ouvre ; vous vous connectez vous-même, avec votre double authentification. Candidature ne voit, ne demande et ne stocke jamais votre mot de passe. Si Microsoft redemande une vérification, la lecture s'arrête et vous vous reconnectez : rien n'est contourné.</p>
${webJob.state === 'running' ? html`<p class="msg">${webJob.message} <a href="/messagerie">Actualiser</a></p>` : webJob.state === 'error' ? html`<p class="have-missing">${webJob.message}</p>` : ''}
<div class="actions">${postForm('/messagerie/navigateur/connecter', csrf, html`<button class="primary">${st.web.connected ? 'Me reconnecter (ouvrir le webmail)' : 'Ouvrir le webmail et me connecter'}</button>`)}
${st.web.connected ? html`${postForm('/messagerie/navigateur/tester', csrf, html`<button>Tester la session</button>`)}${postForm('/messagerie/navigateur/lecture', csrf, html`<button>${st.web.active ? 'Désactiver la lecture' : 'Activer la lecture'}</button>`)}${postForm('/messagerie/navigateur/oublier', csrf, html`<button class="danger">Oublier la session</button>`)}` : ''}</div>`;
}

const customServer = (securityModes) => html`<label for="h1">Serveur de lecture (IMAP)</label><input type="text" id="h1" name="host" placeholder="imap.exemple.fr"><label for="po">Port</label><input type="text" id="po" name="port" value="993" inputmode="numeric"><label for="se">Sécurité</label><select id="se" name="security">${Object.entries(securityModes).map(([k, n]) => html`<option value="${k}">${n}</option>`)}</select>`;

/** Le formulaire « mot de passe d'application », commun aux deux pages. */
const passwordForm = ({ p, address, securityModes, csrf }) => html`<form method="post" action="/comptes/imap/save">${csrfField(csrf)}<input type="hidden" name="provider" value="${p.id}">
<label for="ia">Adresse e-mail</label><input type="text" id="ia" name="address" value="${address}" autocomplete="off">
${p.id === 'custom' ? customServer(securityModes) : ''}
${p.id === 'proton' ? html`<label for="us">Nom d'utilisateur affiché par Proton Bridge</label><input type="text" id="us" name="user" value="${address}" autocomplete="off">` : ''}
<label for="pw">${p.id === 'proton' ? 'Mot de passe généré par Proton Bridge' : "Mot de passe d'application (jamais votre mot de passe principal)"}</label><input type="password" id="pw" name="password" autocomplete="new-password">
<div class="actions"><button class="primary">Connecter et tester</button></div>${p.id === 'custom' ? '' : html`<details><summary>Détail technique</summary><p class="meta">Serveur : <code>${p.imap.host}:${p.imap.port}</code> (${securityModes?.[p.imap.security] ?? 'SSL/TLS'})</p></details>`}</form>`;

function passwordMethod({ provider, address, appPassword, csrf }) {
  const info = provider ? appPassword.info[provider] : null;
  const pv = appPassword.providers.find((x) => x.id === provider);
  return html`${info ? (info.available ? html`<p><b>1.</b> Créez un mot de passe d'application chez ${pv?.label ?? provider} : <a href="${info.url}" target="_blank" rel="noopener noreferrer">${info.url}</a></p><ol>${info.steps.map((x) => html`<li>${x}</li>`)}</ol>${info.alternative ? html`<p class="meta">Si cela ne fonctionne pas : ${info.alternative}</p>` : ''}<p><b>2.</b> Collez-le ici.</p>` : html`<p class="have-missing">${info.alternative}</p>`) : html`<ul>${Object.entries(appPassword.info).filter(([, i]) => i.available).map(([id, i]) => html`<li><b>${appPassword.providers.find((x) => x.id === id)?.label ?? id}</b> : <a href="${i.url}" target="_blank" rel="noopener noreferrer">${i.url}</a></li>`)}</ul>`}
${pv ? passwordForm({ p: pv, address, securityModes: appPassword.securityModes, csrf }) : html`<p class="meta">Donnez d'abord votre adresse ci-dessus, ou <a href="/comptes/ajouter">saisissez les paramètres vous-même</a>.</p>`}
<p class="meta">${appPassword.note}</p>`;
}

/** L'adresse d'abord, seule question visible. Une fois le fournisseur reconnu : la méthode qui marche chez lui, l'autre au clic. */
export function mailboxPage({ address, provider, st, webJob, browser, appPassword, csrf, msg, err }) {
  const pv = appPassword.providers.find((x) => x.id === provider);
  const web = browserMethod({ provider, st, webJob, browser, csrf });
  const pw = passwordMethod({ provider, address, appPassword, csrf });
  const webFirst = !provider || browser.readers.includes(provider);
  const active = provider || st.web.connected || webJob.state !== 'idle';
  const WEB = 'Avec votre navigateur';
  const PW = 'Avec un mot de passe d’application';
  const methods = webFirst
    ? html`<div class="sect2"><h2>${WEB}</h2></div><div class="card">${web}</div><div class="open-list">${openRow({ title: PW, text: 'l’autre façon de faire', edit: 'Voir', body: pw })}</div>`
    : html`<div class="sect2"><h2>${PW}</h2></div><div class="card">${pw}</div><div class="open-list">${openRow({ title: WEB, text: 'l’autre façon de faire', edit: 'Voir', body: web })}</div>`;
  return layout({
    title: 'Connecter ma messagerie', msg, err,
    body: html`<p class="crumb"><a href="/comptes">← Comptes e-mail</a></p><h1>${pv ? `Connecter ${pv.label}` : 'Connecter ma messagerie'}</h1>
<p class="meta">${READ_ONLY} Tout reste sur cet ordinateur.</p>
${provider ? html`<p>${address ? html`<b>${address}</b> ` : ''}<a href="/messagerie">Changer d'adresse</a></p>` : html`<div class="card">${askAddress(csrf, address)}</div>`}
${active ? methods : html`<details class="fold"><summary>Continuer sans donner mon adresse</summary>${methods}</details>`}`,
  });
}

export function addAccountPage({ address, provider, via, hint, providers, securityModes, csrf, msg, err }) {
  const p = providers.find((x) => x.id === provider);
  return layout({
    title: 'Ajouter un compte', msg, err,
    body: html`<p class="crumb"><a href="/comptes">← Comptes e-mail</a></p><h1>${p ? `Connecter ${p.label}` : 'Ajouter un compte'}</h1>
${p ? html`<p>${address ? html`<b>${address}</b>. ` : ''}${via === 'domain' || via === 'mx' ? 'Fournisseur reconnu d’après votre adresse. ' : ''}<a href="/comptes/ajouter">Changer</a></p>
${hint === 'microsoft365' ? html`<p class="msg">Compte professionnel ou scolaire Microsoft : le mot de passe d'application y est rarement accepté. Utilisez plutôt la <a href="/messagerie">connexion par le navigateur</a>.</p>` : ''}
<div class="card"><ul>${p.guide.map((g) => html`<li>${g}</li>`)}</ul>${passwordForm({ p, address, securityModes, csrf })}<p class="meta">${p.validated}</p></div>`
    : html`<div class="card"><form method="get" action="/comptes/ajouter"><label for="a1">Adresse e-mail</label><input type="text" id="a1" name="address" value="${address}" autocomplete="off"><label for="p1">Fournisseur</label><select id="p1" name="provider"><option value="">Choisir…</option>${providers.map((x) => html`<option value="${x.id}">${x.label}</option>`)}</select><div class="actions"><button class="primary">Continuer</button></div></form>
<p class="meta">Vous ne savez pas ? <a href="/comptes">Donnez seulement votre adresse</a> : l'outil reconnaît le fournisseur.</p></div>`}`,
  });
}
