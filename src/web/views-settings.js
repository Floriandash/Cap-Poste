/**
 * Pages de réglages : l'accueil « Réglages » (état de chaque réglage, ce qui reste à faire), « Métiers et zone »,
 * « Sites d'emploi » et « Effacer des données ». Un réglage n'existe qu'à un seul endroit.
 */
import { html, raw } from './html.js';
import { layout, csrfField, postForm, healthBody } from './views.js';
import { icon } from './icons.js';
import { settingsBack, openRow, switchForm, moreMenu } from './ui.js';
import { siteRow, readingHelp, careersRow } from './views-sites.js';
import { readingCard } from './views-search-status.js';
import { DEPARTMENTS } from '../util/departments.js';
import { SCRAPERS } from '../sources/catalog.js';
import { SCRAPER_KEYS } from '../search-config.js';

/** Barre d'enregistrement : toujours visible en bas de l'écran, un seul bouton pour toute la page. */
const saveBar = (label = 'Enregistrer', note = '') => html`<div class="savebar"><button class="primary">${label}</button>${note ? html`<span class="meta">${note}</span>` : ''}</div>`;

// ── Accueil « Réglages » ─────────────────────────────────────────────────────────────────────────────────────────

const hubCard = (c) => html`<a class="card hubcard" href="${c.href}"><span class="pic">${icon(c.icon)}</span><b>${c.title}</b><span class="meta">${c.text}</span>${c.status ? html`<span class="pill ${c.ok === false ? 'have-missing' : c.ok === undefined ? '' : 'have-ok'}">${c.status}</span>` : ''}</a>`;
const hubLine = (c) => html`<a class="hubline" href="${c.href}"><span class="pic">${icon(c.icon)}</span><span class="t"><b>${c.title}</b><span class="meta">${c.text}</span></span>${c.status ? html`<span class="pill ${c.ok === false ? 'have-missing' : ''}">${c.status}</span>` : ''}</a>`;

/** Ce qui manque pour que l'outil serve : une carte bleue, un bouton par manque. Le facultatif tient sur une ligne. */
function todoCard(steps) {
  const left = (steps ?? []).filter((s) => !s.done);
  const must = left.filter((s) => s.required);
  if (must.length) return html`<section class="card deep" id="a-faire"><h2>${must.length > 1 ? `Il reste ${must.length} choses à régler` : 'Il reste une chose à régler'}</h2>${must.map((s) => html`<div class="deep-row"><div class="t"><b>${s.title}</b><p class="meta">${s.why ?? s.detail}</p></div><a class="btn" href="${s.href}">${s.action ?? 'Régler'}</a></div>`)}</section>`;
  if (left.length) return html`<p class="meta" id="a-faire">L’essentiel est prêt. Facultatif : ${left.map((s, i) => html`${i ? ', ' : ''}<a href="${s.href}">${s.short ?? s.title}</a>`)}.</p>`;
  return '';
}

/** Réglages : ce qui manque en haut, les rubriques en cartes avec leur picto et leur état, le système en liste, l’effacement tout en bas. */
export function reglagesPage({ groups = [], advanced = [], steps = null, danger = null, only = null, msg, err }) {
  if (only) { groups = groups.map((g) => ({ ...g, cards: g.cards.filter(only) })).filter((g) => g.cards.length); advanced = advanced.filter(only); steps = steps?.filter(only); if (danger && !only(danger)) danger = null; }
  return layout({
    title: 'Réglages', msg, err,
    body: html`<h1>Réglages</h1>
${todoCard(steps)}
${groups.map((g) => html`<section class="setgroup" id="${g.id}"><h2>${g.title}</h2>${g.text ? html`<p class="meta">${g.text}</p>` : ''}<div class="hub">${g.cards.map(hubCard)}</div></section>`)}
${advanced.length ? html`<section class="setgroup" id="avance"><h2>Système et maintenance</h2><p class="meta">Rien à régler ici au quotidien.</p><div class="card hublist">${advanced.map(hubLine)}</div></section>` : ''}
${danger ? html`<section class="setgroup" id="effacer"><h2>Effacer</h2><div class="card hublist danger">${hubLine(danger)}</div></section>` : ''}
${only ? html`<p class="meta">Comptes e-mail, clés d’IA, sauvegardes et mises à jour : sur l’ordinateur.</p>` : ''}`,
  });
}

// ── Métiers et zone ──────────────────────────────────────────────────────────────────────────────────────────────

function metierRow(t, k, all, { status, base }) {
  const link = status.targetLinks?.[t.id];
  const related = status.relatedTitles?.[t.id] ?? [];
  const titles = t.titles ?? [];
  const order = (dir, label, off) => html`<button formaction="/settings/metiers/${t.id}/ordre" name="dir" value="${dir}" formnovalidate title="${label}" aria-label="${label} : ${t.label}"${off ? raw(' disabled') : ''}>${dir === 'up' ? '↑' : '↓'}</button>`;
  return openRow({
    id: `metier-${t.id}`, title: t.label, open: related.length > 0, value: t.enabled !== false ? '' : 'en pause',
    text: titles.length ? `${titles.length} intitulé${titles.length > 1 ? 's' : ''} : ${titles.slice(0, 3).join(', ')}${titles.length > 3 ? '…' : ''}` : 'aucun intitulé de poste',
    body: html`<div class="metier-head"><label class="chipcheck"><input type="checkbox" name="t_${t.id}_enabled" ${t.enabled !== false ? raw('checked') : ''}> Chercher ce métier</label>
<div class="actions">${order('up', 'Monter', k === 0)}${order('down', 'Descendre', k === all.length - 1)}${base.includes(t.id) ? '' : html`<button class="danger" formaction="/settings/metiers/${t.id}/supprimer" formnovalidate>Supprimer</button>`}</div></div>
<label for="tl_${t.id}">Nom du métier</label><input type="text" id="tl_${t.id}" name="t_${t.id}_label" value="${t.label}">
<label for="ti_${t.id}">Intitulés de poste à chercher, un par ligne</label><textarea id="ti_${t.id}" name="t_${t.id}_titles" class="grow">${titles.join('\n')}</textarea>
${related.length ? html`<div class="msg"><p>Cochez les intitulés à ajouter :</p>${related.map((x) => html`<label class="chipcheck"><input type="checkbox" name="rel_${t.id}" value="${x}"> ${x}</label>`)}<div class="actions"><button formaction="/settings/metiers/${t.id}/intitules" formnovalidate>Ajouter les intitulés cochés</button></div></div>` : ''}
<div class="metier-foot"><button formaction="/settings/metiers/${t.id}/intitules-proposes" formnovalidate>Proposer d'autres intitulés</button>
<span class="meta">CV : ${link?.cv ? `${link.cv.label}${link.cv.manual ? '' : ' (choisi automatiquement)'}` : 'automatique'}, lettre : ${link?.model ? link.model.label : 'par défaut'}. <a href="/documents#metiers">Changer</a></span></div>`,
  });
}

export function settingsForm({ search, status, csrf }) {
  const loc = search.location;
  const base = status.baseTargets ?? [];
  const chk = (v) => (v ? raw('checked') : '');
  const deps = loc.departments ?? [];
  const addBody = html`<div class="grid2"><div><label for="nml">Nom du métier</label><input type="text" id="nml" name="new_label" placeholder="Ex. Chargé de communication"></div>
<div><label for="nmt">Intitulés de poste, un par ligne (facultatif)</label><textarea id="nmt" name="new_titles" style="min-height:44px"></textarea></div></div>
<div class="actions"><button formaction="/settings/metiers/ajouter" formnovalidate>Ajouter ce métier</button><button formaction="/settings/metiers/suggerer" formnovalidate>Proposer des métiers d'après mes CV</button></div>
${status.metierSuggestions?.length ? html`<h4>Propositions</h4><p class="meta">Rien n'est ajouté sans votre clic.</p>${status.metierSuggestions.map((s, i) => html`<div class="row"><div class="t"><b>${s.label}</b><div class="meta">Intitulés : ${s.titles.join(' · ')}</div><div class="meta">Pourquoi : ${s.why}</div></div><div class="actions"><button formaction="/settings/metiers/suggestion/${i}/ajouter" formnovalidate>Ajouter « ${s.label} »</button></div></div>`)}` : ''}`;
  return postForm('/settings', csrf, html`<button class="sr" tabindex="-1" aria-hidden="true">Enregistrer</button>
<div class="sect2"><h2>Métiers</h2></div>
<div class="open-list">${search.allTargets.map((t, k, all) => metierRow(t, k, all, { status, base }))}
${openRow({ id: 'ajouter', title: 'Ajouter un métier', text: 'à la main, ou proposé d’après vos CV', edit: 'Ajouter', open: Boolean(status.metierSuggestions?.length), body: addBody })}</div>
<div class="sect2"><h2>Zone</h2></div><div class="card">
<div class="grid2"><div><label for="home">Point de départ (commune)</label><input type="text" id="home" name="home" value="${loc.home}" list="communes"></div>
<div><label for="max">Distance maximale en km (vide = sans limite)</label><input type="text" id="max" name="maxDistanceKm" value="${loc.maxDistanceKm ?? ''}" inputmode="numeric"></div></div>
<datalist id="communes">${status.communes.map((c) => html`<option value="${c}">`)}</datalist>
${status.homeKnown ? '' : html`<p class="have-missing">Cette commune n'est pas reconnue : la distance ne peut pas être calculée. Choisissez-en une dans la liste, ou une ville voisine plus grande.</p>`}
<div class="deps">Départements : ${deps.length ? html`<span class="pill have-ok">${deps.map((c) => `${c} ${DEPARTMENTS.find((d) => d.code === c)?.name ?? ''}`.trim()).join(' · ')}</span>` : html`<span class="meta">toute la France</span>`}
<details class="fold"><summary>Choisir les départements (${deps.length} coché${deps.length > 1 ? 's' : ''})</summary>
<div class="depgrid">${DEPARTMENTS.map((d) => html`<label class="chipcheck"><input type="checkbox" name="departments" value="${d.code}" ${chk(deps.includes(d.code))}> <b>${d.code}</b> ${d.name}</label>`)}</div>
<p class="meta">Les offres hors des départements cochés sont écartées. Rien de coché = toute la France.</p></details></div>
<label><input type="checkbox" name="includeRemote" ${chk(loc.includeRemote)}> Garder les offres en télétravail complet, quelle que soit la distance</label>
<label for="unk">Si le lieu n'est pas indiqué</label><select id="unk" name="unknownLocation"><option value="keep" ${loc.unknownLocation !== 'drop' ? raw('selected') : ''}>Garder l'offre et le signaler</option><option value="drop" ${loc.unknownLocation === 'drop' ? raw('selected') : ''}>Écarter l'offre</option></select>
</div>
<div class="sect2"><h2>Contrats et ancienneté</h2></div><div class="card">
<div class="chips">${[['CDI', 'CDI'], ['CDD', 'CDD'], ['INTERIM', 'Intérim'], ['FREELANCE', 'Freelance']].map(([c, n]) => html`<label class="chipcheck"><input type="checkbox" name="c_${c}" ${chk(search.contractTypes.includes(c))}> ${n}</label>`)}</div>
<div class="grid2"><div><label for="age">Ne garder que les offres publiées depuis moins de (jours)</label><input type="text" id="age" name="maxAgeDays" value="${search.maxAgeDays}" inputmode="numeric" placeholder="30"></div></div></div>
${saveBar('Enregistrer', 'S’applique à la prochaine recherche.')}`);
}

export function settingsPage({ search, status, csrf, msg, err }) {
  const forced = status.forced ?? [];
  return layout({
    title: 'Métiers et zone', msg, err,
    body: html`${settingsBack}<h1>Métiers et zone</h1>
<p class="meta">Quels postes, où, et depuis quand. Les sites à lire se choisissent dans <a href="/agregateurs">Sites d'emploi</a>.</p>
${forced.length ? html`<div class="msg err">Le fichier de configuration impose déjà ${forced.length > 1 ? 'ces réglages' : 'ce réglage'} : ${forced.join(', ')}. Vos changements sur ${forced.length > 1 ? 'ces points' : 'ce point'} n'auront pas d'effet tant qu'il n'y est pas retiré.</div>` : ''}
${settingsForm({ search, status, csrf })}`,
  });
}

// ── Sites d'emploi ───────────────────────────────────────────────────────────────────────────────────────────────

function apiRow(a, csrf) {
  const keys = html`<form method="post" action="/agregateurs/${a.id}/save">${csrfField(csrf)}${a.fields.map(([k, label]) => html`<label for="${a.id}_${k}">${label}</label><input type="password" id="${a.id}_${k}" name="${k}" autocomplete="new-password" placeholder="${a.ready ? '•••••••• (laisser vide pour conserver)' : ''}">`)}<div class="actions"><button class="${a.ready ? '' : 'primary'}">${a.ready ? 'Remplacer les clés' : 'Connecter'}</button></div></form>`;
  return openRow({
    id: a.id, title: a.label, text: a.kind, value: !a.enabled ? 'désactivé' : a.ready ? 'activé (API)' : 'activé (site public)', edit: 'Modifier',
    body: html`<div class="actions">${postForm(`/agregateurs/${a.id}/toggle`, csrf, html`<button class="${a.enabled ? '' : 'primary'}">${a.enabled ? 'Désactiver' : 'Activer'}</button>`)}${postForm(`/agregateurs/${a.id}/test`, csrf, html`<button>Tester</button>`)}${a.ready ? postForm(`/agregateurs/${a.id}/disconnect`, csrf, html`<button class="danger">Retirer les clés</button>`) : ''}</div>
<p class="meta">${a.steps[0]}</p>
<details><summary>${a.ready ? 'Remplacer les clés' : 'J’ai déjà des identifiants API'}</summary><p class="meta">${a.steps[1]}</p>${keys}<p class="meta">Les clés restent sur cet ordinateur. Elles ne sont jamais affichées ni envoyées à une IA.</p></details>`,
  });
}

/** Indeed, LinkedIn et Glassdoor, lus par JobSpy : un formulaire (activation, sites) ; les volumes sont repliés. */
function jobspyRow(j, csrf) {
  const ready = j.detection.state === 'ready';
  const names = j.allSites.filter(([k]) => j.sites.includes(k)).map(([, n]) => n);
  return openRow({
    id: 'jobspy', title: 'Indeed, LinkedIn, Glassdoor', text: 'par JobSpy, un outil libre à installer en plus',
    value: j.enabled ? (ready ? `activés : ${names.join(', ')}` : 'activés, mais JobSpy manque') : ready ? 'désactivés' : 'à installer', edit: ready ? 'Modifier' : 'Installer',
    body: html`${ready ? '' : html`<p class="have-missing">${j.detection.reason}.</p>
<form method="post" action="/agregateurs/jobspy/installer">${csrfField(csrf)}<p class="meta">Il faut Python 3.10 ou plus, à installer depuis <a href="https://www.python.org/downloads/" target="_blank" rel="noopener noreferrer">python.org</a>. JobSpy est ensuite téléchargé dans un espace à part, sous data/.</p><label><input type="checkbox" name="confirm" value="on" required> Je confirme l’installation de JobSpy sur cet ordinateur</label><div class="actions"><button class="primary">Installer JobSpy</button></div></form>`}
<form method="post" action="/agregateurs/jobspy">${csrfField(csrf)}<label><input type="checkbox" name="s_jobspy" ${j.enabled ? raw('checked') : ''}> Lire ces sites à chaque recherche</label>
<div class="chips">${j.allSites.map(([k, n]) => html`<label class="chipcheck"><input type="checkbox" name="js_site_${k}" ${j.sites.includes(k) ? raw('checked') : ''}> ${n}</label>`)}</div>
<details><summary>Volume et vitesse</summary><div class="grid3"><div><label for="js_rw">Offres par site</label><input type="text" id="js_rw" name="js_resultsWanted" value="${j.resultsWanted ?? ''}" inputmode="numeric" placeholder="500"></div>
<div><label for="js_mq">Nombre de recherches</label><input type="text" id="js_mq" name="js_maxQueries" value="${j.maxQueries ?? ''}" inputmode="numeric" placeholder="toutes"></div>
<div><label for="js_dl">Pause entre deux (millisecondes)</label><input type="text" id="js_dl" name="js_delayMs" value="${j.delayMs ?? ''}" inputmode="numeric" placeholder="aucune"></div></div></details>
<p class="meta">Ces sites interdisent en général la lecture automatique, LinkedIn en particulier : un blocage est possible. C'est votre choix.</p>
<div class="actions"><button class="primary">Enregistrer</button></div></form>`,
  });
}

function feedsRow({ feeds, suggested, csrf }) {
  const on = feeds.filter((f) => f.enabled).length;
  return openRow({
    id: 'flux', title: 'Flux RSS', text: 'pour un site qui publie ses offres sous forme de flux', value: on ? `${on} activé${on > 1 ? 's' : ''}` : 'aucun', edit: feeds.length ? 'Modifier' : 'Ajouter',
    body: html`<p class="meta">Seules les offres qui correspondent à vos métiers et à votre zone sont gardées.</p>
${feeds.length || suggested.length ? html`<ul class="act-list">${feeds.map((f) => html`<li><div class="t"><b>${f.name}</b><span>${f.url}</span></div><div class="go">${moreMenu([postForm(`/agregateurs/flux/${f.i}/test`, csrf, html`<button>Tester</button>`), postForm(`/agregateurs/flux/${f.i}/supprimer`, csrf, html`<button class="danger">Supprimer</button>`)], `Autres actions : ${f.name}`)}${switchForm({ action: `/agregateurs/flux/${f.i}/toggle`, csrf, on: f.enabled, label: f.name })}</div></li>`)}
${suggested.map((x) => html`<li><div class="t"><b>${x.name}</b><span>Suggestion : ${x.about}</span></div><div class="go">${postForm('/agregateurs/flux/ajouter', csrf, html`<input type="hidden" name="urls" value="${x.name} | ${x.url}"><button>Ajouter</button>`)}</div></li>`)}</ul>` : ''}
<form method="post" action="/agregateurs/flux/ajouter">${csrfField(csrf)}<label for="urls">Adresse du flux (une par ligne ; vous pouvez écrire « Nom | adresse »)</label><textarea id="urls" name="urls" class="grow" placeholder="https://exemple.fr/offres.rss"></textarea><div class="actions"><button>Ajouter et tester</button></div></form>`,
  });
}

const AGE_KEYS = [['francetravail', 'France Travail'], ['jobspy', 'JobSpy'], ...SCRAPERS.map((x) => [x.key, x.label])];
function agesRow({ ages, globalDays, csrf }) {
  const own = Object.values(ages).filter((v) => v !== null && v !== undefined).length;
  return openRow({
    id: 'ages', title: 'Âge des offres, site par site', text: 'facultatif', value: own ? `${own} site${own > 1 ? 's' : ''} à part` : `${globalDays} jours partout`,
    body: html`<p class="meta">En jours. Vide = valeur affichée en gris. Le réglage général est dans <a href="/settings">Métiers et zone</a> (${globalDays} jours).</p>
<form method="post" action="/agregateurs/ages">${csrfField(csrf)}<div class="agegrid">${AGE_KEYS.map(([k, label]) => html`<label for="age_${k}"><span>${label}</span><input type="text" id="age_${k}" name="age_${k}" value="${ages[k] ?? ''}" inputmode="numeric" placeholder="${SCRAPER_KEYS.includes(k) ? '30' : globalDays}"></label>`)}</div><div class="actions"><button class="primary">Enregistrer</button></div></form>`,
  });
}

/** Sites d'emploi : un interrupteur par site ; ce qui demande une clé, une installation ou une adresse s'ouvre au clic. */
export function aggregatorsPage({ health = null, summary, apis, jobspy, feeds = [], suggested = [], sites = [], careers = [], reading = null, ages = {}, globalDays = 30, csrf, msg, err }) {
  const busy = reading?.state === 'running';
  const bad = (health?.items ?? []).filter((i) => i.level === 'error' || i.level === 'warn').length;
  return layout({
    title: 'Sites d’emploi', msg, err,
    body: html`${settingsBack}<div class="page-head"><h1>Sites d'emploi</h1><p>${summary.connected} en service</p></div>
<p class="meta">Toutes les offres arrivent dans une seule liste, sans doublon. Aucun site ne postule à votre place.</p>
${readingCard(reading)}
<div class="open-list" id="sites">${sites.map((s) => siteRow(s, { csrf, busy }))}</div>${readingHelp}
<div class="sect2"><h2>Autres façons de recevoir des offres</h2></div>
<div class="open-list">${apis.map((a) => apiRow(a, csrf))}
${careersRow({ careers, csrf })}
${jobspyRow(jobspy, csrf)}
${feedsRow({ feeds, suggested, csrf })}</div>
<div class="sect2"><h2>Précisions</h2></div>
<div class="open-list">${agesRow({ ages, globalDays, csrf })}
${openRow({ id: 'sante', title: 'Vérifier les connexions', text: 'les sites et l’IA répondent-ils ?', value: health ? (bad ? `${bad} à regarder` : 'tout répond') : 'pas encore vérifié', edit: 'Voir', body: healthBody(health, csrf, 'agregateurs') })}</div>`,
  });
}

// ── Effacer des données ──────────────────────────────────────────────────────────────────────────────────────────

/** Les deux seules actions irréversibles des réglages, à part, avec leur confirmation. `full` : effacement complet, sur l'ordinateur seulement. */
export function effacerPage({ resetCount = 0, full = true, csrf, msg, err }) {
  return layout({
    title: 'Effacer des données', msg, err,
    body: html`${settingsBack}<h1>Effacer des données</h1>
<p class="meta">Rien n'est effacé sans la case cochée et le clic. Il n'y a pas de retour en arrière.</p>
<div class="card" id="recherche"><h2>Vider la liste d'offres</h2><p>Retire les <b>${resetCount}</b> offre${resetCount > 1 ? 's' : ''} trouvée${resetCount > 1 ? 's' : ''} pour lesquelles vous n'avez pas candidaté. La prochaine recherche repart d'une liste propre.</p><p class="meta">Gardés : vos candidatures en cours et envoyées, vos CV, votre profil et vos réglages.</p>
<form method="post" action="/recherche/reinitialiser">${csrfField(csrf)}<label><input type="checkbox" name="confirm"> Je veux retirer les offres sans candidature</label><div class="actions"><button class="danger">Vider la liste d'offres</button></div></form></div>
${full ? html`<div class="card" id="tout"><h2>Effacer toutes mes données</h2><p>Efface vos CV, votre profil, vos lettres et modèles, vos offres et candidatures, vos clés d'IA, vos comptes e-mail, vos sessions Outlook et LinkedIn et tous les fichiers créés.</p><p class="meta">Gardés : les réglages de recherche, la configuration et le journal.</p>
<p><a class="btn" href="/profile/sauvegarde.zip" download>Exporter mes données d'abord</a> <span class="meta">Vous pourrez les restaurer depuis <a href="/profile#sauvegarde">Profil</a>.</span></p>
<form method="post" action="/profil/effacer">${csrfField(csrf)}<label><input type="checkbox" name="confirm"> Je comprends et je veux effacer toutes ces données</label><div class="actions"><button class="danger">Effacer toutes mes données</button></div></form></div>` : ''}`,
  });
}
