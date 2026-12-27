/** Pages de l'accès téléphone : réglage (ordinateur), saisie du code, installation (téléphone). */
import qrcode from 'qrcode-generator';
import { dateFr } from '../util/date.js';
import { html, raw } from './html.js';
import { layout, csrfField } from './views.js';

const H = '/reglages/telephone';
const form = (action, csrf, inner) => html`<form method="post" action="${action}">${csrfField(csrf)}${inner}</form>`;
const clock = (ms) => new Date(ms).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });

/** Code à scanner, dessiné ici : l'adresse et le code ne sortent pas de l'ordinateur. */
export function qrSvg(text) {
  const q = qrcode(0, 'M');
  q.addData(text);
  q.make();
  const n = q.getModuleCount();
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + 3} ${y + 3}h1v1h-1z`;
  return raw(`<svg class="qr" viewBox="0 0 ${n + 6} ${n + 6}" role="img" aria-label="Code à scanner avec le téléphone" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${d}" fill="#0c1754"/></svg>`);
}

const networks = (scope) => html`<div class="pick">
<label><input type="radio" name="reseau" value="maison" ${scope === 'maison' ? 'checked' : ''} required> <span><b>Chez moi, en Wi-Fi</b><br><span class="meta">Rien à installer. Le téléphone et l’ordinateur sont sur la même box. La liaison n’est pas chiffrée par l’application : à n’utiliser que sur un Wi-Fi personnel, jamais dans un café, un hôtel ou une école.</span></span></label>
<label><input type="radio" name="reseau" value="tailscale" ${scope === 'tailscale' ? 'checked' : ''}> <span><b>Partout, avec Tailscale</b><br><span class="meta">Installez <a href="https://tailscale.com/download" target="_blank" rel="noopener noreferrer">Tailscale</a> sur l’ordinateur et sur le téléphone, avec le même compte. La liaison est chiffrée, et le Wi-Fi de la maison reste fermé.</span></span></label></div>`;

const INSTALL = html`<div class="grid2 install"><div class="card"><h3>iPhone, iPad</h3><ol><li>Ouvrez cette page dans <b>Safari</b>.</li><li>Touchez <b>Partager</b>, puis <b>Sur l’écran d’accueil</b>.</li><li>Ouvrez l’application par son icône. Si elle redemande le code, c’est normal : saisissez le même.</li></ol></div>
<div class="card"><h3>Android</h3><ol><li>Ouvrez cette page dans <b>Chrome</b>.</li><li>Touchez le menu <b>⋮</b>, puis <b>Ajouter à l’écran d’accueil</b>.</li><li>Sans adresse en https, Chrome garde sa barre d’adresse ; tout le reste fonctionne.</li></ol></div></div>`;

export function phonePage({ st, csrf, msg, err }) {
  if (!st) return layout({ title: 'Téléphone', msg, err, body: html`<p class="crumb"><a href="/reglages">← Réglages</a></p><h1>Sur votre téléphone</h1><div class="card"><p style="margin:0">Relancez l’application (fichier Candidature) pour utiliser cet accès.</p></div>` });
  const main = st.addresses[0];
  const url = main ? `http://${main.address}:${st.port}` : null;
  const off = html`<h2>1. Choisir le réseau</h2><div class="card">${form(`${H}/activer`, csrf, html`${networks(null)}<div class="actions"><button class="primary">Activer l’accès téléphone</button></div>`)}
<p class="meta" style="margin-bottom:0">Windows peut demander une autorisation : cochez « Réseaux privés » seulement, puis « Autoriser ».</p></div>`;
  const on = html`${st.error ? html`<div class="msg err">${st.error}</div>` : ''}
<h2>Relier un téléphone</h2><div class="card">${!url ? html`<p style="margin:0">${st.scope === 'tailscale' ? 'Tailscale n’est pas détecté sur cet ordinateur. Installez-le, connectez-le, puis actualisez cette page.' : 'Aucun réseau détecté. Connectez l’ordinateur à votre box, puis actualisez cette page.'}</p>`
    : st.code ? html`<div class="pairing">${qrSvg(`${url}/telephone/relier?code=${st.code.value}`)}<div><p style="margin-top:0">Scannez ce carré avec l’appareil photo du téléphone, ou ouvrez <b>${url}</b> et saisissez :</p><p class="paircode">${st.code.value}</p><p class="meta">Valable jusqu’à ${clock(st.code.until)}, pour trois utilisations au plus. Ne le montrez à personne d’autre.</p></div></div>`
      : html`<p style="margin-top:0">Adresse sur le téléphone : <b>${url}</b></p>${form(`${H}/code`, csrf, html`<button class="primary">Afficher un code</button>`)}`}
${st.addresses.length > 1 ? html`<p class="meta">Si la page ne s’ouvre pas, essayez : ${st.addresses.slice(1).map((a, i) => html`${i ? ', ' : ''}http://${a.address}:${st.port}`)}</p>` : ''}</div>
<h2>Installer l’icône</h2>${INSTALL}
<h2>Appareils reliés</h2><div class="card">${st.devices.length ? html`<ul class="lines">${st.devices.map((d) => html`<li><div class="t"><b>${d.name}</b><div class="meta">relié le ${dateFr(d.createdAt)}, vu le ${dateFr(d.seenAt)}</div></div>${form(`${H}/retirer/${d.id}`, csrf, html`<button>Retirer</button>`)}</li>`)}</ul>` : html`<p class="empty">Aucun appareil pour l’instant.</p>`}</div>
<h2>Réseau</h2><div class="card">${form(`${H}/activer`, csrf, html`${networks(st.scope)}<div class="actions"><button>Changer de réseau</button></div>`)}
${st.scope === 'tailscale' ? '' : html`<p class="meta" style="margin-bottom:0">Si votre box change l’adresse de l’ordinateur, l’icône ne s’ouvrira plus : revenez ici pour la nouvelle adresse. Avec Tailscale, l’adresse ne change pas.</p>`}</div>
${form(`${H}/eteindre`, csrf, html`<button class="danger">Éteindre l’accès et délier tous les appareils</button>`)}`;
  return layout({
    title: 'Téléphone', msg, err,
    body: html`<p class="crumb"><a href="/reglages">← Réglages</a></p><h1>Sur votre téléphone</h1>
<p class="lead">Consultez vos offres, relisez et validez vos candidatures depuis un iPhone ou un Android. Vos données restent sur cet ordinateur, qui doit être allumé avec l’application ouverte.</p>
${st.enabled ? on : off}
<p class="meta">Le téléphone a les mêmes droits que vous sur vos candidatures, envoi compris. Comptes e-mail, clés d’IA, sauvegardes, mises à jour et cette page restent réservés à l’ordinateur.</p>`,
  });
}

/** Pages hors menu : un appareil inconnu ne voit rien de l'application. */
const bare = (title, body) => html`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><meta name="color-scheme" content="light dark"><meta name="robots" content="noindex"><meta name="apple-mobile-web-app-title" content="Emploi"><title>${title}</title><link rel="stylesheet" href="/static/style.css"><link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icones/icone-180.png"><link rel="icon" href="/favicon.ico" sizes="32x32"><link rel="icon" href="/icon.svg" type="image/svg+xml"></head><body class="bare"><main class="wrap"><img src="/icon.svg" alt="" width="56" height="56">${body}</main></body></html>`;

export const pairPage = ({ code = '', err = null }) => bare('Relier ce téléphone', html`<h1>Relier ce téléphone</h1>${err ? html`<div class="msg err" role="alert">${err}</div>` : ''}
<form method="post" action="/telephone/relier" class="card"><label for="code" style="margin-top:0">Code affiché sur l’ordinateur</label><input type="text" id="code" name="code" value="${code}" autocomplete="one-time-code" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="ABCD-EFGH" required class="paircode"><button class="primary">Relier</button></form>
<p class="meta">Sur l’ordinateur : Réglages, Téléphone, « Afficher un code ».</p>`);

export const computerPage = () => bare('À faire sur l’ordinateur', html`<h1>À faire sur l’ordinateur</h1><p>Pour protéger vos comptes et vos données, cette page ne s’ouvre pas depuis le téléphone.</p><a class="btn primary" href="/">Revenir à l’accueil</a>`);

export function phoneHome({ device, csrf }) {
  return layout({
    title: 'Téléphone relié',
    body: html`<h1>Ce téléphone est relié</h1><p class="lead">Ajoutez l’icône à votre écran d’accueil pour ouvrir l’application en un geste.</p>${INSTALL}
<div class="actions"><a class="btn primary" href="/">Ouvrir l’application</a>${form('/telephone/delier', csrf, html`<button class="danger">Délier ce téléphone</button>`)}</div><p class="meta">${device.name}, relié le ${dateFr(device.createdAt)}.</p>`,
  });
}
