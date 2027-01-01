/**
 * Onglets « Mes CV » et « Mes lettres » de Mon profil : les CV, leur choix par métier, les modèles et les informations pour les lettres.
 * La carte LinkedIn est affichée sur l'onglet « Mon parcours ».
 */
import { nb } from '../util/accord.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, postForm, csrfField } from './views.js';
import { moreMenu, fileButton } from './ui.js';
import { profileHead } from './views-profil.js';
import { dateFr } from '../util/date.js';

/** Profil LinkedIn : archive officielle, ou lecture dans une fenêtre où vous vous connectez vous-même. */
export function linkedinCard({ linkedin = null, liWeb = null, csrf }) {
  const job = liWeb?.job?.message ? liWeb.job : null;
  const c = linkedin?.counts;
  const added = linkedin?.added && (linkedin.added.experiences || linkedin.added.education);
  return html`<section id="linkedin"><div class="sect2"><h2>LinkedIn</h2></div>
${job ? html`<div class="msg ${job.state === 'error' ? 'err' : ''}" role="status">${job.state === 'running' ? html`${icon('clock')} ` : job.state === 'done' ? '✓ ' : html`${icon('alert')} `}${job.message}</div>` : ''}
<ul class="act-list">${linkedin ? html`<li><div class="t"><b>Profil importé le ${dateFr(linkedin.at)}</b><span>${nb`${c.experiences} poste(s), ${c.education} formation(s), ${c.skills} compétence(s), ${c.languages} langue(s)`}${added ? nb`. Ajoutés à votre profil : ${linkedin.added.experiences} expérience(s) et ${linkedin.added.education} formation(s)` : ''}</span></div><div class="go">${postForm('/documents/linkedin/supprimer', csrf, html`<button data-confirm="Retirer ce qui vient de LinkedIn de votre profil ?">Retirer</button>`)}</div></li>` : ''}
<li><div class="t"><b>${linkedin ? 'Importer à nouveau' : 'Compléter avec LinkedIn'}</b><span>Ce qui manque à vos CV est ajouté, rien n’est remplacé.</span>
<h3>Avec votre archive</h3><ol class="tight-ul"><li>Dans LinkedIn : <b>Préférences et confidentialité, Confidentialité des données, Obtenir une copie de vos données</b>.</li><li>Cochez au moins <b>Profil, Postes, Formations, Compétences</b>.</li><li>LinkedIn vous envoie un lien par e-mail, en 24 h au plus. Téléchargez le fichier .zip et choisissez-le ici.</li></ol>${fileButton({ action: '/documents/linkedin/importer', csrf, accept: '.zip,application/zip', label: 'Choisir mon archive' })}
<h3>Ou dans une fenêtre du navigateur</h3><p class="meta">Une fenêtre s’ouvre sur cet ordinateur et <b>vous vous connectez vous-même</b> : l’outil ne voit jamais votre mot de passe. Il lit <b>votre propre profil uniquement</b>, n’envoie rien et ne modifie rien. Si LinkedIn demande une vérification, la lecture s’arrête.</p>
${liWeb?.connected ? html`<p class="meta">Connecté${liWeb.info?.lastSyncAt ? `, lu le ${dateFr(liWeb.info.lastSyncAt)}` : ''}.</p><div class="actions">${postForm('/documents/linkedin/synchroniser', csrf, html`<button>Lire mon profil</button>`)}${postForm('/documents/linkedin/deconnecter', csrf, html`<button>Déconnecter</button>`)}</div>` : postForm('/documents/linkedin/connecter', csrf, html`<label class="chipcheck"><input type="checkbox" name="confirm"> Je comprends que LinkedIn restreint les outils automatisés (mon choix, ma responsabilité)</label> <button>Ouvrir la fenêtre</button>`)}</div></li></ul></section>`;
}

/** Règles proposées depuis vos corrections de lettres (rien n'est appliqué sans votre accord) et vos formules à éviter. */
function editRulesCard(rules = [], avoid = [], csrf) {
  if (!rules.length && !avoid.length) return '';
  const decide = (r, d, label) => postForm('/documents/regles/decider', csrf, html`<input type="hidden" name="key" value="${r.key}"><input type="hidden" name="decision" value="${d}"><button>${label}</button>`);
  return html`<section id="regles"><div class="sect2"><h2>D’après vos corrections</h2></div><ul class="act-list">
${rules.map((r) => html`<li><div class="t"><b>${r.type === 'avoid' ? html`Ne plus écrire « ${r.phrase} » ?` : html`Toujours mentionner « ${r.phrase} » ?`}</b><span>${r.type === 'avoid' ? 'retiré' : 'ajouté'} par vous dans ${r.apps} candidatures</span></div><div class="go">${decide(r, 'accepter', 'Oui')}${decide(r, 'ignorer', 'Non')}</div></li>`)}
${avoid.map((a) => html`<li><div class="t">« ${a} »<span>formule que l’outil n’écrit plus</span></div><div class="go">${postForm('/documents/regles/retirer', csrf, html`<input type="hidden" name="phrase" value="${a}"><button aria-label="Autoriser de nouveau : ${a}">Autoriser</button>`)}</div></li>`)}</ul></section>`;
}

const select = (cur, opts) => opts.map(([v, l]) => html`<option value="${v}"${String(v) === String(cur ?? '') ? raw(' selected') : ''}>${l}</option>`);

/** Onglet « Mes CV » : les fichiers, puis le CV et la lettre choisis pour chaque métier. */
function cvTab({ resumes, targets, models, defaultText, defaultExists, csrf, tLabel }) {
  const labels = [...new Set(resumes.map((r) => r.label))];
  const letter = (t) => (t.model ? { name: t.model.label, file: `/documents/modeles/${t.model.id}`, edit: `/documents?onglet=lettres&edit=${t.model.id}#m-${t.model.id}` } : defaultExists || defaultText ? { name: 'lettre par défaut', file: '/documents/modeles/defaut', edit: '/documents?onglet=lettres#defaut' } : null);
  return html`<section id="cv"><div class="sect2"><h2>Mes CV</h2></div>
${resumes.length ? html`<ul class="act-list">${resumes.map((r) => html`<li><div class="t"><a href="/documents/cv/${r.id}">${r.label}</a><span>${nb`${r.skills} compétence(s) repérée(s)`}${r.used ? nb`, utilisé par ${r.used} candidature(s)` : ''}</span><span>${r.targets.length ? `Pour : ${r.targets.map(tLabel).join(', ')}` : 'Choisi automatiquement selon le métier'}</span></div>
<div class="go"><a class="btn" href="/documents/cv/${r.id}">Ouvrir</a>${moreMenu([html`<a class="btn" href="/resume/${r.id}.pdf?telecharger=1" download>Télécharger</a>`, html`<form class="pop-form" method="post" action="/documents/cv/${r.id}/supprimer">${csrfField(csrf)}<label class="meta"><input type="checkbox" name="confirme" value="on" required> effacer définitivement</label><button class="danger">Supprimer le CV</button></form>`], `Autres actions pour ${r.label}`)}</div></li>`)}</ul>` : html`<div class="card"><p>Aucun CV pour l’instant. Ajoutez un fichier PDF avec le bouton « Ajouter un CV », en haut de la page.</p></div>`}
<p class="meta">Le profil est refait à partir de tous vos CV à chaque ajout ou suppression. S’il ne leur correspond plus :</p>${postForm('/documents/profil/reconstruire', csrf, html`<button>Refaire le profil</button>`)}</section>

<section id="metiers"><div class="sect2"><h2>Un CV et une lettre par métier</h2></div>
${targets.length ? html`<form method="post" action="/documents/metiers">${csrfField(csrf)}<ul class="act-list">${targets.map((t) => { const l = letter(t); return html`<li><div class="t"><b>${t.label}</b><span>${t.cv ? html`CV : <a href="/resume/${t.cv.id}.pdf" target="_blank" rel="noopener">${t.cv.label}</a>${t.cv.manual ? '' : ' (automatique)'}` : 'CV : automatique'}${l ? html`. Lettre : <a href="${l.edit}">${l.name}</a>` : ''}</span></div>
<div class="go assoc-pick"><select name="cv_${t.id}" aria-label="CV pour ${t.label}">${select(t.cv?.manual ? t.cv.label : '', [['', 'CV automatique'], ...labels.map((x) => [x, x])])}</select><select name="model_${t.id}" aria-label="Lettre pour ${t.label}">${select(t.model?.id ?? '', [['', 'Lettre par défaut'], ...models.map((m) => [m.id, m.label])])}</select>${moreMenu([t.cv ? html`<a class="btn" href="/resume/${t.cv.id}.pdf?telecharger=1" download>Télécharger le CV</a>` : '', l ? html`<a class="btn" href="${l.file}.docx" download>Lettre en Word</a>` : '', l ? html`<a class="btn" href="${l.file}.txt" download>Lettre en texte</a>` : ''], `Télécharger pour ${t.label}`)}</div></li>`; })}</ul><p class="meta">« Automatique » : le CV le plus proche de l’annonce, d’après son contenu.</p><div class="actions"><button class="primary">Enregistrer</button></div></form>` : html`<div class="card"><p class="meta">Aucun métier recherché : ajoutez-en dans <a href="/settings">Métiers et zone</a>.</p></div>`}</section>`;
}

/** Onglet « Mes lettres » : les modèles à gauche, les informations qui servent à toutes les lettres à droite. */
function lettersTab({ targets, models, defaultTemplate, defaultText, defaultExists, editId, info, infoFields, genders, suggestions, editRules, avoidPhrases, aiReady, aiNames, csrf, tLabel }) {
  const checks = (cur) => targets.map((t) => html`<label class="chipcheck"><input type="checkbox" name="t" value="${t.id}"${cur.includes(t.id) ? raw(' checked') : ''}> ${t.label}</label>`);
  const files = (base) => html`<a class="btn" href="${base}.docx" download>${icon('download')} Word</a><a class="btn" href="${base}.txt" download>${icon('download')} Texte</a>`;
  const words = (t) => nb`${t.split(/\s+/).filter(Boolean).length} mot(s)`;
  const fieldName = (k) => (k === 'gender' ? 'Genre' : infoFields.find(([x]) => x === k)?.[1] ?? k);
  const firstTime = !Object.values(info).some(Boolean);
  return html`<div class="duo"><div>
${suggestions.length ? html`<section><div class="sect2"><h2>Lu dans vos modèles</h2></div><ul class="act-list">${suggestions.map((s, i) => html`<li><div class="t"><b>${fieldName(s.field)} : « ${s.value} »</b><span>${s.source}${info[s.field] && info[s.field] !== s.value ? html`, remplacerait « ${info[s.field]} »` : ''}</span></div><div class="go">${postForm(`/documents/infos/suggestion/${i}/accepter`, csrf, html`<button>Garder</button>`)}${postForm(`/documents/infos/suggestion/${i}/refuser`, csrf, html`<button>Non</button>`)}</div></li>`)}</ul></section>` : ''}
<section id="lettres"><div class="sect2"><h2>Mes modèles de lettre</h2></div>
<p class="meta">L’outil garde votre structure et vos phrases, et les adapte à chaque offre sans jamais ajouter un fait.</p>
<div class="card" id="deposer"><h3>Importer votre lettre (Word)</h3><p class="meta">Déposez votre fichier .docx : son texte devient un modèle réutilisable, adapté à chaque offre.</p>
<form method="post" action="/documents/modeles/ajouter" enctype="multipart/form-data">${csrfField(csrf)}<label for="nl">Nom du modèle</label><input type="text" id="nl" name="label" placeholder="Communication">${targets.length ? html`<div class="modes"><span class="meta">Utiliser pour :</span> ${checks([])}</div>` : ''}
<label for="nf">Votre lettre : fichier Word (.docx), PDF ou texte</label><input type="file" id="nf" name="file" accept=".docx,.odt,.pdf,.txt,.md">
<label for="nt">Ou collez votre lettre</label><textarea id="nt" name="text" class="grow" placeholder="Madame, Monsieur,&#10;&#10;Je vous écris au sujet du poste de {{poste}} chez {{entreprise}}…"></textarea><div class="actions"><button class="primary">Ajouter le modèle</button></div></form></div>
${models.map((m) => html`<details class="card fold" id="m-${m.id}"${m.id === editId ? raw(' open') : ''}><summary>${m.label} <span class="meta">${m.targets.length ? m.targets.map(tLabel).join(', ') : 'aucun métier'}, ${words(m.text)}</span></summary>
<form method="post" action="/documents/modeles/${m.id}/enregistrer">${csrfField(csrf)}<label for="l_${m.id}">Nom</label><input type="text" id="l_${m.id}" name="label" value="${m.label}"><label for="x_${m.id}">Texte</label><textarea id="x_${m.id}" name="text" class="tall">${m.text}</textarea>${targets.length ? html`<div class="modes"><span class="meta">Utiliser pour :</span> ${checks(m.targets)}</div>` : ''}<div class="actions"><button class="primary">Enregistrer</button>${files(`/documents/modeles/${m.id}`)}</div></form>
<p>${postForm(`/documents/modeles/${m.id}/supprimer`, csrf, html`<button class="linkish" data-confirm="Supprimer le modèle « ${m.label} » ?">Supprimer ce modèle</button>`)}</p></details>`)}
<details class="card fold" id="defaut"${!models.length && !defaultExists ? raw(' open') : ''}><summary>Modèle par défaut <span class="meta">${defaultTemplate?.invalid ? 'illisible, donc ignoré' : defaultExists ? words(defaultText) : 'pas encore écrit'}, pour les métiers sans modèle</span></summary>
<form method="post" action="/documents/defaut/enregistrer">${csrfField(csrf)}<label for="x_defaut">Texte</label><textarea id="x_defaut" name="text" class="tall">${defaultText}</textarea><div class="actions"><button class="primary">Enregistrer</button>${files('/documents/modeles/defaut')}</div></form>
${defaultExists ? html`<p>${postForm('/documents/defaut/supprimer', csrf, html`<button class="linkish" data-confirm="Supprimer le modèle par défaut ?">Supprimer le modèle par défaut</button>`)}</p>` : ''}</details>
${targets.length ? html`<details class="card fold" id="nouveau-modele"><summary>Ajouter un modèle <span class="meta">rédigé par l’IA ou à partir d’un modèle de départ</span></summary>
<h3>Partir d’un texte proposé</h3><p class="meta">${aiReady ? `${aiNames} rédige un modèle à partir de vos CV. Il est contrôlé, puis ajouté ici : relisez-le.` : html`Sans IA, un modèle de départ est proposé. <a href="/ia">Connecter une IA</a> pour un texte à partir de vos CV.`}</p>${postForm('/documents/modeles/generer', csrf, html`<div class="actions"><select name="target" aria-label="Métier">${select('', targets.map((t) => [t.id, t.label]))}</select><button>${aiReady ? 'Rédiger avec l’IA' : 'Créer un modèle de départ'}</button></div>`)}
</details>` : ''}
<details class="add-fold"><summary>Mots remplacés automatiquement</summary><p class="meta">Dans un modèle : <code>{{poste}}</code> <code>{{entreprise}}</code> <code>{{lieu}}</code> <code>{{contrat}}</code> <code>{{nom_complet}}</code>. Phrases entières : <code>{{accroche_offre}}</code> <code>{{experience_pertinente}}</code> <code>{{outils}}</code>.</p></details></section>
${editRulesCard(editRules, avoidPhrases, csrf)}
</div><aside><section id="infos"><div class="sect2"><h2>Pour toutes mes lettres</h2></div><div class="card"><p class="meta">${firstTime ? 'À remplir une seule fois : votre ville pour la date, votre genre pour les accords, votre disponibilité.' : 'Ces réponses servent à toutes vos lettres.'} Rien d’autre n’est inventé.</p>
<form method="post" action="/documents/infos">${csrfField(csrf)}${infoFields.map(([k, label, ph]) => (k === 'gender' ? html`<label for="i_gender">${label}</label><select id="i_gender" name="gender">${select(info.gender ?? '', genders)}</select>` : html`<label for="i_${k}">${label}</label><input type="text" id="i_${k}" name="${k}" value="${info[k] ?? ''}" placeholder="${ph}">`))}<div class="actions"><button class="primary">Enregistrer</button></div></form></div></section></aside></div>`;
}

/** Deux onglets de « Mon profil » : `onglet` vaut « cv » ou « lettres ». */
export function documentsPage({ onglet = 'cv', counts = {}, msg, err, ...p }) {
  const tLabel = (id) => p.targets.find((t) => t.id === id)?.label ?? id;
  const letters = onglet === 'lettres';
  return layout({
    title: letters ? 'Mes lettres' : 'Mes CV', msg, err,
    body: html`${profileHead({ current: letters ? '/documents?onglet=lettres' : '/documents', counts, csrf: p.csrf })}${letters ? lettersTab({ ...p, tLabel }) : cvTab({ ...p, tLabel })}`,
  });
}
