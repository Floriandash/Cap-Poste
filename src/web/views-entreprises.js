/** Pages « Entreprises sans annonce », « Bon interlocuteur » et « Ce que lit le robot de tri ». */
import { html, raw } from './html.js';
import { layout, csrfField } from './views.js';
import { icon } from './icons.js';
import { moreMenu, pager } from './ui.js';
import { SECTORS, SIZES, companyLinks } from '../companies.js';
import { norm } from '../util/text.js';

const ext = (href, label, cls = 'btn') => (href ? html`<a class="${cls}" href="${href}" target="_blank" rel="noopener noreferrer">${label}</a>` : '');
const facts = (c) => [c.activity, c.size, [c.postcode, c.city].filter(Boolean).join(' '), c.km != null ? `${Math.max(1, Math.round(c.km))} km` : ''].filter(Boolean).join(' · ');

function companyCard(c, { csrf, role, known }) {
  const l = companyLinks(c, role);
  const k = known[norm(c.name)];
  return html`<div class="card"><h3 style="margin:0">${c.name}</h3><div class="meta">${facts(c)}</div>
${k ? html`<div class="meta">${k.applied ? html`<span class="chip warn">vous avez déjà candidaté ici</span>` : k.offers ? html`<span class="chip">${k.offers} offre${k.offers > 1 ? 's' : ''} de cette entreprise dans votre liste</span>` : html`<span class="chip">dossier déjà créé</span>`}</div>` : ''}
${c.leaders.length ? html`<p style="margin:8px 0 0">${c.leaders.map((d, i) => html`${i ? ', ' : ''}${d.name} <span class="meta">(${d.role})</span>`)}</p>` : ''}
<div class="actions">${k ? html`<a class="btn primary" href="/offer/${k.jobId}">Ouvrir le dossier</a>` : html`<form method="post" action="/marche-cache/preparer">${csrfField(csrf)}<input type="hidden" name="siren" value="${c.siren}"><input type="hidden" name="poste" value="${role}"><button class="primary">Créer le dossier</button></form>`}
${ext(l.site, '↗ Chercher son site')}${moreMenu([ext(l.linkedinHr, 'Équipe RH sur LinkedIn ↗'), ext(l.linkedinJob, 'Collègues du même métier sur LinkedIn ↗'), ext(l.registry, 'Fiche officielle ↗')])}</div></div>`;
}

/** Recherche d'entreprises. `result` est null tant que vous n'avez rien lancé (aucun appel réseau avant). */
export function marketPage({ sectors, size, role, targets, zone, result = null, known = {}, pageHref, csrf, msg, err }) {
  return layout({
    title: 'Entreprises sans annonce', msg, err,
    body: html`<p class="crumb"><a href="/all">← Toutes les offres</a></p><h1>Entreprises sans annonce</h1>
<p class="meta">Beaucoup de postes ne sont jamais publiés. Choisissez un secteur : l’annuaire officiel des entreprises donne celles de votre zone, et vous préparez une candidature spontanée. Rien ne part sans votre relecture.</p>
<form method="get" action="/marche-cache" class="card"><input type="hidden" name="go" value="1">
<fieldset class="checks"><legend>Secteurs</legend>${SECTORS.map((s) => html`<label class="chipcheck"><input type="checkbox" name="secteur" value="${s.id}" ${sectors.includes(s.id) ? 'checked' : ''}> ${s.label}</label>`)}</fieldset>
<div class="filters" style="margin:14px 0 0"><label class="sr" for="poste">Poste visé</label><input type="text" id="poste" name="poste" value="${role}" list="dl_postes" placeholder="Poste visé" style="flex:1 1 240px"><datalist id="dl_postes">${targets.map((t) => html`<option value="${t}">`)}</datalist>
<select name="taille" aria-label="Taille de l’entreprise">${SIZES.map((s) => html`<option value="${s.id}" ${s.id === size ? 'selected' : ''}>${s.label}</option>`)}</select><button class="primary">${icon('search')} Chercher</button></div>
<p class="meta" style="margin-bottom:0">${zone} <a href="/settings">Changer ma zone</a></p></form>
${result ? html`<div class="offers-head"><h2 style="margin:0">Entreprises trouvées</h2><span class="meta">${result.total >= 10000 ? 'plus de 10 000' : result.total} dans ces départements${result.outside ? ` · ${result.outside} masquée${result.outside > 1 ? 's' : ''} sur cette page (hors de votre rayon)` : ''}</span></div>
${result.items.length ? result.items.map((c) => companyCard(c, { csrf, role, known })) : html`<div class="card"><p>${result.outside ? 'Aucune entreprise dans votre rayon sur cette page. Passez à la suivante.' : 'Aucune entreprise avec ces critères. Ajoutez un secteur ou changez la taille.'}</p></div>`}
${pager({ page: result.page, pages: result.pages, href: pageHref })}
<p class="meta">Source : <a href="https://recherche-entreprises.api.gouv.fr" target="_blank" rel="noopener noreferrer">API Recherche d’entreprises</a> (données publiques INSEE et registre national). Une entreprise listée ne recrute pas forcément. Seuls le secteur, la taille et les départements sont transmis.</p>` : ''}`,
  });
}

/** Bon interlocuteur : entreprise reconnue par vous, personnes publiées, liens à ouvrir, adresse que vous avez trouvée. */
export function contactPage({ offer, app, company = null, candidates = null, role, contacts = [], ad = { emails: [], phones: [] }, site = '', found = null, csrf, msg, err }) {
  const base = `/offer/${offer.id}/interlocuteur`;
  const form = (action, inner) => html`<form method="post" action="${action}">${csrfField(csrf)}${inner}</form>`;
  const known = new Set(contacts.map((c) => norm(c.name)));
  const l = companyLinks(company ?? { name: offer.company ?? '', city: '' }, role);
  const have = new Set(contacts.flatMap((c) => [c.email, c.phone]).filter(Boolean));
  const direct = (items) => html`<ul class="act-list flat">${items.map((i) => html`<li><div class="t"><b>${i.value}</b>${i.page ? html`<span>lu sur <a href="${i.page}" target="_blank" rel="noopener noreferrer">${i.page.replace(/^https?:\/\//, '').replace(/\/$/, '')}</a></span>` : ''}</div><div class="go">${have.has(i.value) ? html`<span class="chip">✓ dans vos contacts</span>` : form(`${base}/contact`, html`<input type="hidden" name="${i.kind === 'email' ? 'email' : 'phone'}" value="${i.value}"><button class="btn">Ajouter</button>`)}</div></li>`)}</ul>`;
  const editable = ['DISCOVERED', 'REVIEW', 'READY'].includes(app.status);
  return layout({
    title: 'Bon interlocuteur', msg, err,
    body: html`<p class="crumb"><a href="/offer/${offer.id}">← ${offer.title}</a></p><h1>Trouver le bon interlocuteur</h1>
<p class="lead">${[offer.company ?? 'Entreprise non communiquée', offer.location].filter(Boolean).join(' · ')}</p>
<div class="card parts">
${company ? html`<section><h2>${company.name}</h2><p class="meta">${facts(company)}${company.address ? html`<br>${company.address}` : ''}</p>
${company.leaders.length ? html`<h3>Personnes publiées au registre</h3>${company.leaders.map((d) => html`<div class="actions" style="margin:6px 0"><span><b>${d.name}</b> <span class="meta">${d.role}</span></span>${known.has(norm(d.name)) ? html`<span class="chip">✓ dans vos contacts</span>` : form(`${base}/contact`, html`<input type="hidden" name="name" value="${d.name}"><input type="hidden" name="role" value="${d.role}"><button class="btn">Ajouter à mes contacts</button>`)}</div>`)}` : html`<p>Aucun dirigeant publié pour cette entreprise.</p>`}
<p class="meta">${company.small ? 'Petite structure : la direction est souvent un bon interlocuteur.' : 'Structure de cette taille : visez plutôt les ressources humaines ou l’équipe du métier, la direction lit rarement les candidatures.'}</p></section>`
      : candidates ? html`<section><h2>Laquelle est la bonne ?</h2>${candidates.length ? candidates.map((c) => html`<div class="actions" style="margin:8px 0;justify-content:space-between"><span><b>${c.name}</b><br><span class="meta">${[c.size, [c.postcode, c.city].filter(Boolean).join(' '), c.leaders.map((d) => d.name).join(', ')].filter(Boolean).join(' · ')}</span></span>${form(`${base}/entreprise`, html`<input type="hidden" name="siren" value="${c.siren}"><button class="btn">C’est elle</button>`)}</div>`) : html`<p>Aucune entreprise de ce nom dans l’annuaire. Utilisez les liens ci-dessous.</p>`}<p class="meta">Des entreprises portent parfois le même nom : vérifiez la ville.</p></section>`
        : html`<section><h2>L’entreprise</h2><p>L’annuaire officiel donne les dirigeants publiés et l’adresse de l’entreprise. Seul son nom est transmis.</p><a class="btn primary" href="${base}?chercher=1">${icon('search')} Chercher dans l’annuaire officiel</a></section>`}
${ad.emails.length || ad.phones.length ? html`<section><h2>Dans l’annonce</h2>${direct([...ad.phones.map((value) => ({ kind: 'phone', value })), ...ad.emails.map((value) => ({ kind: 'email', value }))])}</section>` : ''}
<section id="site"><h2>Sur le site de l’entreprise</h2><p class="meta">L’outil lit l’accueil, la page contact et les mentions légales, et relève le téléphone et l’e-mail qui y sont écrits.</p>
<form method="get" action="${base}#site"><div class="actions"><input type="text" name="site" value="${site}" placeholder="www.entreprise.fr" aria-label="Site de l’entreprise" style="flex:1 1 260px" required><button>Lire le site</button>${ext(l.site, 'Trouver son site ↗')}</div></form>
${found ? (found.items.length ? direct(found.items) : html`<p>Aucun téléphone ni e-mail écrit sur ces pages.</p>`) : ''}</section>
<section><h2>Chercher la bonne personne</h2><p class="meta">Ces liens s’ouvrent dans votre navigateur : l’outil ne lit rien à votre place.</p>
<div class="actions">${ext(l.linkedinHr, 'Équipe RH sur LinkedIn ↗')}${ext(l.linkedinJob, 'Équipe du métier sur LinkedIn ↗')}${ext(l.registry, 'Fiche officielle ↗')}</div></section>
<section id="adresse"><h2>Adresse où écrire</h2>
${editable ? form(`${base}/adresse`, html`<div class="actions"><input type="email" name="email" value="${offer.contact_email ?? ''}" placeholder="recrutement@entreprise.fr" aria-label="Adresse e-mail du destinataire" style="flex:1 1 260px"><button${company ? raw(' class="primary"') : ''}>Enregistrer</button></div>`) : html`<p>${offer.contact_email ?? 'Aucune adresse.'}</p><p class="meta">Candidature déjà validée ou envoyée : l’adresse d’envoi ne change plus. Pour une relance, <a href="/candidature/${offer.id}#contact">ajoutez un contact dans le suivi</a>.</p>`}
${editable ? html`<p class="meta">Indiquez une adresse que vous avez vue sur le site ou reçue. L’outil n’en devine jamais. Avec une adresse, la candidature partira par e-mail après votre validation.</p>` : ''}</section></div>
${contacts.length ? html`<p class="meta">Contacts de ce dossier : ${contacts.map((c, i) => html`${i ? ' ; ' : ''}${[c.name, c.email, c.phone].filter(Boolean).join(', ')}`)}.${editable ? html` Le premier est cité en tête de l’e-mail : <a href="/offer/${offer.id}#email">régénérez l’e-mail</a> pour l’y ajouter.` : ''}</p>` : ''}`,
  });
}

const STATE = { exact: ['ok', '✓'], autre: ['mid', '≈'], profil: ['mid', '+'], absent: ['bad', '✗'] };
const checksList = (checks) => html`<ul class="plain ats-checks">${checks.map((c) => html`<li><span class="ats-${c.ok ? 'ok' : 'bad'}" aria-hidden="true">${c.ok ? '✓' : icon('alert')}</span> ${c.text}</li>`)}</ul>`;

/** Bloc réutilisé sur la fiche d'un CV : lisibilité et texte brut. */
export function robotCard({ resume, report, title = 'Ce que lit le robot de tri (ATS)' }) {
  return html`<h2 id="robot">${title}</h2><div class="card">${checksList(report.checks)}
<details><summary>Voir le texte brut du CV</summary><pre class="desc-full">${resume.text}</pre></details>
<p class="meta">Le logiciel ne voit que ce texte, dans cet ordre. Estimation locale : chaque logiciel a ses propres règles.</p></div>`;
}

export function atsPage({ offer, resume, resumes, report, spontaneous = false, csrf, msg, err }) {
  const w = report?.words;
  const group = (state, title, hint, show = (x) => x.word) => {
    const xs = w.words.filter((x) => x.state === state);
    return xs.length ? html`<h3>${title}</h3><p class="ats-words">${xs.map((x) => html`<span class="chip ats-${STATE[state][0]}">${STATE[state][1]} ${show(x)}</span> `)}</p>${hint ? html`<p class="meta">${hint}</p>` : ''}` : '';
  };
  return layout({
    title: 'Ce que lit le robot de tri', msg, err,
    body: html`<p class="crumb"><a href="/offer/${offer.id}">← ${offer.title}</a></p><h1>Ce que lit le robot de tri (ATS)</h1>
${resume ? html`${resumes.length > 1 ? html`<form method="get" action="/offer/${offer.id}/ats" class="filters"><label class="sr" for="cv">CV</label><select id="cv" name="cv">${resumes.map((r) => html`<option value="${r.id}" ${r.id === resume.id ? 'selected' : ''}>${r.label}</option>`)}</select><button class="btn">Voir ce CV</button></form>` : ''}
${spontaneous ? html`<div class="card"><p>Candidature spontanée : il n’y a pas d’annonce, donc pas de mots à comparer.</p></div>` : html`<div class="card"><h2 style="margin-top:0">${w.found} mot${w.found > 1 ? 's' : ''} de l’annonce sur ${w.total} dans « ${resume.label} »</h2>
${report.better ? html`<div class="msg">Votre CV « ${report.better.label} » en reprend ${report.better.found}. <a href="/offer/${offer.id}/ats?cv=${report.better.id}">Le comparer</a> · <a href="/offer/${offer.id}/edit">Changer de CV</a></div>` : ''}
${group('exact', 'Présents')}
${group('autre', 'Dits autrement', 'Si les deux mots désignent bien la même chose, reprenez celui de l’annonce dans votre CV.', (x) => html`${x.word} <span class="meta">(votre CV : ${x.cv})</span>`)}
${group('profil', 'Dans votre profil, mais pas dans ce CV', 'Un autre de vos CV le mentionne : vous pouvez l’ajouter à celui-ci.')}
${group('absent', 'Absents', 'À ajouter seulement si c’est vrai pour vous. L’outil ne modifie jamais votre CV.')}
${w.total ? '' : html`<p>L’annonce ne contient aucun mot reconnu.</p>`}</div>`}
${robotCard({ resume, report, title: `Lecture du fichier « ${resume.label} »` })}` : html`<div class="card"><p>Aucun CV importé. <a href="/documents">Ajouter un CV</a></p></div>`}`,
  });
}
