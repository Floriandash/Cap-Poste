/**
 * « Mon profil » : quatre onglets sous le même titre (parcours, CV, lettres, réalisations) et la page d'un CV.
 * Aucune écriture ici : les formulaires envoient vers /profile, /documents et /profil-candidature.
 */
import { nb } from '../util/accord.js';
import { html } from './html.js';
import { icon } from './icons.js';
import { layout, postForm, csrfField, tabs } from './views.js';
import { fileButton } from './ui.js';
import { linkedinCard } from './views-documents.js';
import { keyOfExperience, keyOfEducation, keyOfSkill } from '../profile/reconcile.js';

/** Titre et onglets communs aux quatre pages du profil. `counts` : { cvs, reals } */
export const profileHead = ({ current, counts = {}, csrf }) => html`<div class="page-head"><h1>Mon profil</h1><div class="actions">${fileButton({ action: '/documents/cv/ajouter', csrf, accept: 'application/pdf,.pdf', label: 'Ajouter un CV', cls: 'primary' })}</div></div>
${tabs([['/profile', 'Mon parcours'], ['/documents', 'Mes CV', counts.cvs], ['/documents?onglet=lettres', 'Mes lettres'], ['/profil-candidature', 'Mes réalisations', counts.reals]], current, 'Mon profil')}`;

const listFr = (xs) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} et ${xs.at(-1)}`);
const years = (x) => [x.start, x.end].filter(Boolean).join(' à ');

/**
 * Ce qui est renseigné et ce qui manque pour écrire de bonnes lettres : huit éléments simples, rien d'autre.
 * @returns {{ pct: number, title: string, missing: string[], href: string }}
 */
export function profileReadiness(profile, info = {}, cvs = 0) {
  const i = profile?.identity ?? {};
  const items = [
    [cvs > 0, 'un CV', '/documents#cv'],
    [profile?.experiences?.length, 'vos expériences', '#profil'],
    [profile?.education?.length, 'vos formations', '#formations'],
    [profile?.skills?.detected?.length, 'vos compétences', '#competences'],
    [i.email && i.phone, i.email ? 'votre téléphone' : i.phone ? 'votre e-mail' : 'vos coordonnées', '#coordonnees'],
    [info.city || i.city, 'votre ville', '#coordonnees'],
    [info.availability, 'votre disponibilité', '/documents?onglet=lettres#infos'],
    [info.mobility, 'votre mobilité', '/documents?onglet=lettres#infos'],
  ];
  const missing = items.filter(([ok]) => !ok);
  const pct = Math.round(((items.length - missing.length) / items.length) * 100);
  const title = { 100: 'Votre profil est complet', 75: 'Profil prêt aux trois quarts', 50: 'Profil à moitié prêt', 25: 'Profil prêt au quart' }[pct] ?? `Profil prêt à ${pct} %`;
  return { pct, title, missing: missing.map((m) => m[1]), href: missing[0]?.[2] ?? '' };
}

/** Remarque technique de la lecture des CV → phrase simple. Une remarque inconnue est montrée telle quelle. */
export function plainWarning(w) {
  const s = String(w ?? '');
  let m;
  if ((m = /^Élément non retrouvé dans les CV, retiré : .*? — « ([\s\S]*) »$/.exec(s))) return `« ${m[1]} » n’est écrit dans aucun de vos CV : l’outil ne s’en sert pas.`;
  if ((m = /^Écart entre vos CV .*? : « ([\s\S]*?) » ≠ « ([\s\S]*?) »/.exec(s))) return `Vos CV ne disent pas la même chose : « ${m[1]} » dans l’un, « ${m[2]} » dans l’autre. Corrigez celui qui se trompe.`;
  if ((m = /^« ([\s\S]*?) » est cité dans votre demande/.exec(s))) return `« ${m[1]} » n’est écrit dans aucun de vos CV : l’outil ne le mentionne jamais dans vos lettres.`;
  if ((m = /^portfolio « ([\s\S]*?) » : compétences? inconnues? ignorées? : ([\s\S]*)$/.exec(s))) return `Projet « ${m[1]} » : compétences non reconnues, donc ignorées : ${m[2]}.`;
  if (/^portfolio\[\d+\] ignoré/.test(s)) return 'Un projet de votre portfolio est mal rempli : il n’est pas utilisé.';
  return s;
}

const IDENTITY = [['full_name', 'Nom complet'], ['email', 'E-mail'], ['phone', 'Téléphone'], ['city', 'Ville']];
const ORIGIN = { linkedin: 'LinkedIn', manual: 'ajouté par vous' };
const originOfItem = (item) => ORIGIN[item?.evidence?.source] ?? '';
const manualIndex = (id, prefix) => { const m = /^man-(exp|edu)(\d+)$/.exec(id ?? ''); return m && m[1] === prefix ? Number(m[2]) - 1 : -1; };

/** Une ligne du parcours : ajoutée par vous → supprimer ; lue dans un CV → masquer ; LinkedIn → à retirer dans LinkedIn. */
function itemAction(item, csrf, { kind, key, label, index }) {
  const src = item?.evidence?.source ?? 'cv';
  if (src === 'linkedin') return html`<span class="meta" title="Pour le retirer, supprimez-le dans LinkedIn, puis réimportez votre archive">LinkedIn</span>`;
  if (src === 'manual') return index >= 0 ? postForm(`/profile/supprimer/${kind}/${index}`, csrf, html`<button class="linkish" aria-label="Supprimer : ${label}">Supprimer</button>`) : '';
  return postForm(`/profile/masquer/${kind}`, csrf, html`<input type="hidden" name="item" value="${key}"><input type="hidden" name="label" value="${label}"><button class="linkish" aria-label="Masquer : ${label}">Masquer</button>`);
}

/** Compétence : une croix discrète (ajoutée par vous : suppression ; lue dans un CV : masquage). */
function skillAction(s, csrf, manual) {
  const from = (name) => s.evidence?.some?.((x) => x.cv === name);
  if (from('LinkedIn') && !from('Saisie manuelle')) return html`<span class="meta" title="Importée de LinkedIn : supprimez-la dans LinkedIn, puis réimportez" aria-label="Importée de LinkedIn">LinkedIn</span>`;
  if (from('Saisie manuelle')) {
    const i = (manual?.skills ?? []).findIndex((x) => String(x).trim().toLowerCase() === String(s.label).trim().toLowerCase());
    return i >= 0 ? postForm(`/profile/supprimer/skill/${i}`, csrf, html`<button class="x-btn" title="Supprimer" aria-label="Supprimer ${s.label}">×</button>`) : '';
  }
  return postForm('/profile/masquer/skill', csrf, html`<input type="hidden" name="item" value="${keyOfSkill(s)}"><input type="hidden" name="label" value="${s.label}"><button class="x-btn" title="Masquer" aria-label="Masquer ${s.label}">×</button>`);
}

const bullets = (list = []) => (list.length ? html`<ul class="tight-ul">${list.map((b) => html`<li>${b.text}</li>`)}</ul>` : '');
const field = (id, name, label, attrs = '') => html`<label for="${id}">${label}</label><input type="text" id="${id}" name="${name}"${attrs}>`;

/** Formulaires d'ajout, toujours affichés sous chaque partie du parcours. */
function addForms(csrf) {
  const add = (kind, title, inner) => html`<form method="post" action="/profile/ajouter/${kind}" class="pf-add">${csrfField(csrf)}<h3>${title}</h3>${inner}<div class="actions"><button>${icon('plus')} Ajouter</button></div></form>`;
  const req = html` required`;
  return {
    experience: add('experience', 'Ajouter une expérience', html`<div class="pf-fields"><div>${field('x_title', 'title', 'Poste', req)}</div><div>${field('x_employer', 'employer', 'Employeur', req)}</div><div>${field('x_start', 'start', 'Début', html` placeholder="2021"`)}</div><div>${field('x_end', 'end', 'Fin', html` placeholder="aujourd’hui"`)}</div></div><label for="x_bullets">Missions, une par ligne</label><textarea id="x_bullets" name="bullets" class="grow" rows="2"></textarea>`),
    education: add('education', 'Ajouter une formation', html`<div class="pf-fields"><div>${field('d_degree', 'degree', 'Diplôme', req)}</div><div>${field('d_school', 'school', 'Établissement')}</div><div>${field('d_start', 'start', 'Début')}</div><div>${field('d_end', 'end', 'Fin')}</div></div>`),
    skill: html`<form method="post" action="/profile/ajouter/skill" class="memo-add">${csrfField(csrf)}<input type="text" id="s_label" name="label" required placeholder="Ajouter : Canva, relations presse…" aria-label="Ajouter une compétence"><button aria-label="Ajouter" title="Ajouter">+</button></form>`,
  };
}

/** Ce que vous avez ajouté ou masqué : tout se retrouve et se défait ici. */
function keptApart({ manual, csrf }) {
  const hidden = manual?.hidden ?? {};
  const labels = manual?.hiddenLabels ?? {};
  const added = [
    ...(manual?.experiences ?? []).map((e, i) => ['experience', i, [e.title, e.employer].filter(Boolean).join(', ')]),
    ...(manual?.education ?? []).map((d, i) => ['education', i, [d.degree, d.school].filter(Boolean).join(', ')]),
    ...(manual?.skills ?? []).map((s, i) => ['skill', i, s]),
  ];
  const masked = [['experiences', 'experience'], ['education', 'education'], ['skills', 'skill']].flatMap(([k, kind]) => (hidden[k] ?? []).map((key) => [kind, key, labels[`${k}:${key}`] ?? key]));
  if (!added.length && !masked.length) return '';
  return html`<section id="saisie"><div class="sect2"><h2>Ajoutés ou masqués par vous (${added.length + masked.length})</h2></div>
<p class="meta">Vos CV ne sont jamais modifiés. En cas de doublon, la version la plus complète est affichée.</p>
<ul class="act-list">${added.map(([kind, i, label]) => html`<li><div class="t">${label}<span>ajouté par vous</span></div><div class="go">${postForm(`/profile/supprimer/${kind}/${i}`, csrf, html`<button aria-label="Supprimer : ${label}">Supprimer</button>`)}</div></li>`)}${masked.map(([kind, key, label]) => html`<li><div class="t">${label}<span>masqué</span></div><div class="go">${postForm(`/profile/retablir/${kind}`, csrf, html`<input type="hidden" name="item" value="${key}"><button aria-label="Rétablir : ${label}">Rétablir</button>`)}</div></li>`)}</ul></section>`;
}

const initials = (name) => String(name ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join('');

/** La carte d'identité : qui vous êtes, ce qui est prêt et ce qui manque (chaque manque mène au bon endroit). */
function identityCard({ profile, info, counts }) {
  const i = profile.identity;
  const r = profileReadiness(profile, info, counts.cvs ?? 0);
  const items = [
    ['Langues', (profile.languages ?? []).map((l) => [l.name, l.level].filter(Boolean).join(' ')).join(', ')],
    ['Disponibilité', info.availability],
    ['Mobilité', info.mobility],
  ].filter(([, v]) => v);
  return html`<section class="card pf-head"><span class="pf-avatar" aria-hidden="true">${initials(i.full_name)}</span>
<div class="pf-who"><h2>${i.full_name}</h2>${profile.headline ? html`<p>${profile.headline}</p>` : ''}<p class="meta">${[i.email, i.phone, info.city || i.city].filter(Boolean).join(' · ')}</p></div>
<div class="pf-ready"><b>${r.title}</b><i class="deep-bar" style="--p:${r.pct}%"></i>${r.missing.length ? html`<p class="meta">Il manque ${listFr(r.missing)}. Vos lettres s’appuient dessus.</p><a class="btn" href="${r.href}">Compléter</a>` : html`<p class="meta">Tout ce qui sert à vos lettres est renseigné.</p>`}</div>
${items.length ? html`<dl class="pf-facts">${items.map(([k, v]) => html`<div><dt>${k}</dt><dd>${v}</dd></div>`)}</dl>` : ''}</section>`;
}

export function profilePage({ linkedin = null, liWeb = null, profile, counts = {}, info = {}, exportCount = 0, msg, err, manual = null, csrf = '' }) {
  const refresh = liWeb?.job?.state === 'running' ? 4 : 0;
  const head = profileHead({ current: '/profile', counts, csrf });
  if (!profile) return layout({ title: 'Mon profil', refresh, msg, err, body: html`${head}<div class="duo"><section class="card"><h2 style="margin-top:0">Commencez par un CV</h2><p>Aucun profil pour l’instant : <a href="/documents#cv">ajoutez votre CV</a>. L’outil y lit vos expériences, vos formations et vos compétences.</p></section><aside>${linkedinCard({ linkedin, liWeb, csrf })}</aside></div>` });
  const i = profile.identity;
  const notes = profile.meta?.warnings ?? [];
  const add = addForms(csrf);
  const sect = (id, title, list, form, empty) => html`<section id="${id}"><div class="sect2"><h2>${title}</h2><span class="meta">${list.length || ''}</span></div>${list.length ? html`<ul class="pf-line">${list}</ul>` : html`<p class="meta">${empty}</p>`}${form}</section>`;
  const line = (item, title, sub, extra, action) => html`<li><div class="pf-when">${years(item)}</div><div class="t"><b>${title}</b><span>${[sub, originOfItem(item) === 'ajouté par vous' ? 'ajouté par vous' : ''].filter(Boolean).join(', ')}</span>${extra}</div><div class="go">${itemAction(item, csrf, action)}</div></li>`;
  return layout({
    title: 'Mon profil', refresh, msg, err,
    body: html`${head}${identityCard({ profile, info, counts })}<div class="duo"><div>
${sect('profil', 'Expériences', profile.experiences.map((e) => line(e, e.title, e.employer, bullets(e.bullets), { kind: 'experience', key: keyOfExperience(e), label: `${e.title} · ${e.employer}`, index: manualIndex(e.id, 'exp') })), add.experience, 'Aucune expérience lue dans vos CV.')}
${sect('formations', 'Formations', profile.education.map((d) => line(d, d.degree, d.details, '', { kind: 'education', key: keyOfEducation(d), label: d.degree, index: manualIndex(d.id, 'edu') })), add.education, 'Aucune formation lue dans vos CV.')}
${keptApart({ manual, csrf })}
</div><aside>
<section id="competences"><div class="sect2"><h2>Compétences</h2><span class="meta">${profile.skills.detected.length || ''}</span></div><div class="card"><div class="skills">${profile.skills.detected.length ? profile.skills.detected.map((s) => html`<span class="skill">${s.label}${skillAction(s, csrf, manual)}</span>`) : html`<p class="meta">Aucune compétence lue dans vos CV.</p>`}</div>${add.skill}</div></section>
<section id="coordonnees"><div class="sect2"><h2>Coordonnées</h2></div><form method="post" action="/profile/identite" class="card pf-coords">${csrfField(csrf)}${IDENTITY.map(([k, label]) => field(`p_${k}`, k, label, html` value="${manual?.identity?.[k] ?? ''}" placeholder="${i[k] ?? ''}"`))}
${field('p_headline', 'headline', 'Intitulé', html` value="${manual?.headline ?? ''}" placeholder="${profile.headline ?? 'Chargé de communication'}"`)}<p class="meta">En gris : ce qui est lu dans vos CV. Écrivez pour corriger.</p><div class="actions"><button>Enregistrer</button></div></form></section>
</aside></div>
<div class="pf-more">${notes.length ? html`<section><div class="sect2"><h2>À savoir sur vos CV</h2></div><div class="card"><ul class="tight-ul">${notes.map((w) => html`<li>${plainWarning(w)}</li>`)}</ul></div></section>` : ''}
${linkedinCard({ linkedin, liWeb, csrf })}
<section id="donnees"><div class="sect2"><h2>Mes données</h2></div><ul class="act-list">
<li><div class="t"><b>Mes candidatures</b><span>${nb`${exportCount} candidature(s) préparée(s) ou envoyée(s)`}, avec leur CV, leur lettre et leur historique</span></div><div class="go"><a class="btn" href="/profile/export-candidatures.zip" download>${icon('download')} Exporter</a></div></li>
<li id="sauvegarde"><div class="t"><b>Sauvegarde complète</b><span>CV, lettres, offres et candidatures. Jamais vos mots de passe ni vos clés.</span></div><div class="go"><a class="btn" href="/profile/sauvegarde.zip" download>${icon('save')} Sauvegarder</a></div></li>
<li><div class="t"><b>Restaurer une sauvegarde</b><form class="pf-restore" method="post" action="/profil/restaurer" enctype="multipart/form-data">${csrfField(csrf)}<input type="file" name="file" accept=".zip,application/zip" aria-label="Fichier de sauvegarde (.zip)" required><button>Restaurer</button></form></div></li></ul>
<p class="meta">Pour tout effacer : <a href="/reglages/effacer">Effacer des données</a>.</p></section></div>`,
  });
}

/** Page d'un CV : le document, ce que l'outil y a lu, ce qu'il propose, ce que lit un robot de tri. Le document n'est jamais modifié. */
export function cvFichePage({ r, a, headline, facts, sugg, targets, assoc, skills, refusedSkills, robot = '', csrf, msg, err }) {
  const act = (action, value, label, cls = '') => postForm(`/documents/cv/${r.id}/revision`, csrf, html`<input type="hidden" name="action" value="${action}"><input type="hidden" name="value" value="${value}"><button class="${cls}">${label}</button>`);
  const nameOf = (id) => targets.find((t) => t.id === id)?.label ?? id;
  const status = { accepted: 'validé par vous', modified: 'corrigé par vous', refused: 'refusé' }[a.review?.headline?.status];
  const asks = [
    sugg.headline ? html`<li><div class="t"><b>Est-ce le bon intitulé ?</b><span>« ${sugg.headline.value} »</span><form method="post" action="/documents/cv/${r.id}/revision" class="inline-form">${csrfField(csrf)}<input type="hidden" name="action" value="headline:modify"><input type="text" name="value" value="${sugg.headline.value}" aria-label="Intitulé corrigé"><button>Corriger</button></form></div><div class="go">${act('headline:accept', '', 'Oui')}${act('headline:refuse', '', 'Non')}</div></li>` : '',
    ...sugg.metiers.map((m) => html`<li><div class="t"><b>L’utiliser aussi pour « ${m.label} » ?</b><span>Son contenu ressemble à ce métier.</span></div><div class="go">${act('metier:accept', m.id, 'Oui')}${act('metier:refuse', m.id, 'Non')}</div></li>`),
    ...sugg.warnings.map((w) => html`<li><div class="t"><b>À vérifier</b><span>${plainWarning(w)}</span></div><div class="go">${act('warning:verify', w, 'C’est vérifié')}</div></li>`),
  ].filter(Boolean);
  return layout({
    title: `CV : ${r.label}`, msg, err,
    body: html`<p class="crumb"><a href="/documents#cv">← Mes CV</a></p><div class="page-head"><h1>${r.label}</h1><div class="actions"><a class="btn" href="/resume/${r.id}.pdf" target="_blank">Ouvrir en grand</a><a class="btn" href="/resume/${r.id}.pdf?telecharger=1" download>${icon('download')} Télécharger</a></div></div>
<div class="duo wide"><section><iframe class="cv-frame" src="/resume/${r.id}.pdf" title="CV ${r.label}"></iframe></section><aside>
${asks.length ? html`<section id="valider"><div class="sect2"><h2>À confirmer</h2><span class="meta">${asks.length}</span></div><ul class="act-list">${asks}</ul></section>` : ''}
<section><div class="sect2"><h2>Ce que l’outil a compris</h2></div><div class="card parts">
<section><h2>Intitulé</h2><p>${headline ?? 'Aucun intitulé lu.'}${status ? html` <span class="meta">(${status})</span>` : ''}</p></section>
<section><h2>Métiers</h2><p>${assoc.length ? `Proposé en priorité pour : ${assoc.map(nameOf).join(', ')}.` : 'Choisi automatiquement, d’après son contenu.'} <a href="/documents#metiers">Changer</a></p></section>
<section><h2>Expériences</h2>${facts.experiences.length ? html`<ul class="tight-ul">${facts.experiences.map((e) => html`<li><b>${e.title}</b>, ${[e.employer, years(e)].filter(Boolean).join(', ')}</li>`)}</ul>` : html`<p class="meta">Aucune expérience lue dans ce CV.</p>`}</section>
${facts.education.length ? html`<section><h2>Formations</h2><ul class="tight-ul">${facts.education.map((d) => html`<li>${[d.degree, years(d)].filter(Boolean).join(', ')}</li>`)}</ul></section>` : ''}
<section><h2>Compétences</h2><div class="skills">${skills.map((s) => (refusedSkills.includes(s.id)
    ? html`<span class="skill off">${s.label}${postForm(`/documents/cv/${r.id}/revision`, csrf, html`<input type="hidden" name="action" value="skill:restore"><input type="hidden" name="value" value="${s.id}"><button class="linkish" aria-label="Reprendre ${s.label}">Reprendre</button>`)}</span>`
    : html`<span class="skill">${s.label}${postForm(`/documents/cv/${r.id}/revision`, csrf, html`<input type="hidden" name="action" value="skill:refuse"><input type="hidden" name="value" value="${s.id}"><button class="x-btn" title="Ne pas en tenir compte pour ce CV" aria-label="Ne pas tenir compte de ${s.label} pour ce CV">×</button>`)}</span>`))}</div></section></div></section>
<section>${robot}</section></aside></div>
<p class="meta">Le document d’origine n’est jamais modifié. Vos réponses ne valent que pour ce CV.</p>`,
  });
}
