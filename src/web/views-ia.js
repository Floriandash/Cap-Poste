/** Page « Intelligence artificielle » : familles de moteurs (abonnement, clé d'API, local), choix par tâche, plafonds d'appels. */
import { nb } from '../util/accord.js';
import { BRANDS } from '../llm/providers.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, csrfField, postForm } from './views.js';
import { settingsBack, openRow } from './ui.js';
import { TASKS } from '../llm/modes.js';

const enginePill = (e) => (e.state === 'checking' ? html`<span class="pill have-partial" style="margin-left:0">${icon('clock')} vérification en cours…</span>` : !e.enabled ? html`<span class="pill have-partial" style="margin-left:0">○ désactivé</span>` : e.ready ? html`<span class="pill have-ok" style="margin-left:0">✓ activé et prêt</span>` : html`<span class="pill have-missing" style="margin-left:0">${icon('alert')} activé mais à connecter</span>`);
const hiddenOk = raw('<input type="hidden" name="confirm" value="on">');
const toggleForm = (e, csrf, label = 'Activer') => (e.enabled ? postForm(`/ia/engine/${e.id}/toggle`, csrf, html`<button>Désactiver</button>`) : postForm(`/ia/engine/${e.id}/toggle`, csrf, html`${hiddenOk}<button class="primary">${label}</button>`));
const extLink = (href, label, cls = 'btn') => html`<a class="${cls}" href="${href}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`;
const fold = (title, body) => html`<details class="ai-more"><summary class="meta">${title}</summary>${body}</details>`;
const status = (e, what) => (e.ready ? html`<p class="meta">${what}${e.version ? ` (${e.version})` : ''}${e.model ? ` · modèle : ${e.model}` : ''}${e.today ? nb` · ${e.today} appel(s) aujourd'hui` : ''}</p>` : '');
const testAndDefault = (e, csrf, defaultEngine) => html`${e.enabled && e.ready ? postForm(`/ia/engine/${e.id}/test`, csrf, html`<button>Tester (un appel)</button>`) : ''}
${e.enabled && e.ready && defaultEngine !== e.id ? postForm(`/ia/engine/${e.id}/default`, csrf, html`<button>Moteur par défaut</button>`) : ''}`;
const modelForm = (e, csrf, suggestions = []) => html`<form method="post" action="/ia/engine/${e.id}/model">${csrfField(csrf)}<label for="m_${e.id}">Modèle (vide = défaut)</label><input type="text" id="m_${e.id}" name="model" value="${e.configuredModel ?? ''}" list="ml_${e.id}" placeholder="${e.model ?? ''}"><datalist id="ml_${e.id}">${suggestions.map((m) => html`<option value="${m}">`)}</datalist><div class="actions"><button>Enregistrer le modèle</button></div></form>`;
/** Modèle léger et modèle performant : utilisés selon le mode (tri / rédaction en Extra). */
const tiersForm = (e, csrf) => (e.tiers === false ? '' : html`<form method="post" action="/ia/engine/${e.id}/tiers">${csrfField(csrf)}<div class="two"><div><label for="tl_${e.id}">Modèle léger <span class="meta">(tri, classement)</span></label><input type="text" id="tl_${e.id}" name="light" value="${e.known?.light === e.light ? '' : e.light}" placeholder="${e.known?.light ?? 'vide = modèle habituel'}"></div><div><label for="ts_${e.id}">Modèle performant <span class="meta">(rédaction en mode Extra)</span></label><input type="text" id="ts_${e.id}" name="strong" value="${e.known?.strong === e.strong ? '' : e.strong}" placeholder="${e.known?.strong ?? 'vide = modèle habituel'}"></div></div><div class="actions"><button>Enregistrer ces deux modèles</button></div></form>`);
/** Antigravity n'est pas un paquet npm : la connexion se fait une fois dans un terminal. */
const antigravityBlock = (e, csrf, defaultEngine) => html`<h3 style="margin-bottom:4px">Antigravity (compte Google, expérimental) ${enginePill(e)}</h3>
${e.note ? html`<p class="meta">${e.note}</p>` : ''}${status(e, 'Connecté')}
${e.ready ? '' : html`<ol class="meta"><li>${extLink('https://antigravity.google/download', 'Télécharger Antigravity CLI', '')} (antigravity.google/download)</li><li>Lancez <code>agy</code> une fois dans un terminal et connectez votre compte Google.</li></ol>`}
${e.enabled ? '' : html`<p class="meta">${e.privacy}</p>`}
<div class="actions">${toggleForm(e, csrf)}${testAndDefault(e, csrf, defaultEngine)}${postForm('/ia/refresh', csrf, html`<button>Actualiser</button>`)}</div>`;

/** Abonnement (Claude, ChatGPT) : UN bouton qui installe le programme officiel s'il manque, ouvre la connexion et active l'IA. */
const subBlock = (f, csrf, defaultEngine, logins) => { const e = f.sub; if (!e.pkg) return antigravityBlock(e, csrf, defaultEngine);
  const pending = logins?.[e.id];
  return html`<h3 style="margin-bottom:4px">Connexion par abonnement ${enginePill(e)}</h3>
${e.note ? html`<div class="msg err">${e.note}</div>` : ''}${status(e, 'Connecté')}
${pending && !e.ready ? html`<div class="msg" role="status">Terminez la connexion dans le nouvel onglet, cette page se met à jour toute seule. ${pending.url ? extLink(pending.url, 'Ouvrir la page de connexion') : ''}</div>` : ''}
${e.ready ? '' : html`${postForm(`/ia/engine/${e.id}/connect`, csrf, html`${hiddenOk}<button class="primary">Se connecter (navigateur)</button>`)}
<p class="meta">${e.state === 'missing' ? `Installe ${e.programName} si besoin, puis ouvre la connexion. ` : ''}${e.privacy}</p>`}
${e.ready && !e.enabled ? html`<p class="meta">${e.privacy}</p>` : ''}
<div class="actions">${e.ready || e.enabled ? toggleForm(e, csrf) : ''}${testAndDefault(e, csrf, defaultEngine)}
${e.ready ? postForm(`/ia/engine/${e.id}/login`, csrf, html`<button>Se reconnecter (navigateur)</button>`) : ''}
${e.ready ? postForm(`/ia/engine/${e.id}/logout`, csrf, html`<button class="danger">Se déconnecter</button>`) : ''}
${e.ready ? '' : postForm('/ia/refresh', csrf, html`<button>Actualiser</button>`)}</div>
${fold('Choisir le modèle (facultatif)', html`${modelForm(e, csrf)}${tiersForm(e, csrf)}`)}`; };

/** Clé d'API : obtenir la clé (nouvel onglet), la coller, « Connecter ». */
const apiBlock = (f, csrf, defaultEngine, protection) => { const e = f.api; const set = e.hasKey;
  const keyForm = html`<form method="post" action="/ia/engine/${e.id}/key">${csrfField(csrf)}
${f.id === 'custom' ? html`<label for="cn">Nom affiché</label><input type="text" id="cn" name="name" value="${e.customName ?? ''}" placeholder="OpenRouter, Groq…"><label for="cu">Adresse de l'API (compatible OpenAI)</label><input type="text" id="cu" name="url" value="${e.customUrl ?? ''}" placeholder="https://openrouter.ai/api/v1">` : ''}
${!set && e.keyUrl ? html`<p>${extLink(e.keyUrl, '1. Obtenir ma clé')}</p>` : ''}
<label for="k_${e.id}">${set ? 'Remplacer la clé (vide = conserver)' : e.optionalKey ? 'Clé d’API (facultative)' : '2. Coller la clé ici'}</label>
<div class="ai-key"><input type="password" id="k_${e.id}" name="key" autocomplete="off" placeholder="${set ? e.keyHint : ''}"><button class="primary">${set ? 'Enregistrer' : 'Connecter'}</button></div>
${e.enabled ? '' : html`${hiddenOk}<p class="meta">${e.privacy}</p>`}
${fold('Choisir le modèle (facultatif)', html`<label for="mm_${e.id}">Modèle (vide = ${e.suggested || 'à saisir'})</label><input type="text" id="mm_${e.id}" name="model" value="${e.configuredModel ?? ''}" placeholder="${e.suggested}">`)}</form>`;
  return html`<h3 style="margin-bottom:4px">${f.id === 'gemini' ? html`Clé d'API Google AI Studio` : html`Clé d'API (option)`} ${enginePill(e)}</h3>
${e.ready ? status(e, `Clé enregistrée ${e.keyHint ?? ''}`) : set ? html`<p class="meta">${e.reason}</p>` : ''}
${set ? fold('Changer la clé ou le modèle', html`${keyForm}<p class="meta">La clé est chiffrée dans <code>data/ai-vault.json</code>${protection === 'passphrase' ? ' (phrase TOKEN_ENCRYPTION_KEY)' : ''}, jamais affichée.</p>${tiersForm(e, csrf)}`) : keyForm}
${set && !e.enabled ? html`<p class="meta">${e.privacy}</p>` : ''}
<div class="actions">${set || e.enabled ? toggleForm(e, csrf) : ''}${testAndDefault(e, csrf, defaultEngine)}
${set || e.optionalKey ? postForm(`/ia/engine/${e.id}/models`, csrf, html`<button>${e.canList ? 'Lister les modèles' : 'Tester la clé'}</button>`) : ''}
${set ? postForm(`/ia/engine/${e.id}/key/delete`, csrf, html`<button class="danger">Supprimer la clé</button>`) : ''}</div>`; };

const localBlock = (f, csrf, defaultEngine) => { const e = f.local; return html`<h3 style="margin-bottom:4px">Modèle local ${enginePill(e)}</h3>
${status(e, 'Prêt')}
${e.ready ? '' : html`<p>${extLink('https://ollama.com/download', '1. Télécharger Ollama')}</p>${postForm(`/ia/engine/${e.id}/connect`, csrf, html`<button class="primary">2. Connecter</button>`)}`}
<p class="meta">${e.privacy}</p>
<div class="actions">${e.ready || e.enabled ? toggleForm(e, csrf) : ''}${testAndDefault(e, csrf, defaultEngine)}
${e.ready ? postForm(`/ia/engine/${e.id}/models`, csrf, html`<button>Lister les modèles installés</button>`) : ''}</div>
${e.ready ? '' : fold('Comment l’installer ?', html`<ul class="meta">${e.help.map((l) => html`<li>${l}</li>`)}</ul>`)}
${fold('Réglages avancés', html`<form method="post" action="/ia/ollama">${csrfField(csrf)}<label for="oh">Adresse du serveur Ollama</label><input type="text" id="oh" name="host" value="${e.host}">
<label for="om">Modèle (vide = premier modèle installé)</label><input type="text" id="om" name="model" value="${e.configuredModel ?? ''}" list="oml" placeholder="${e.model ?? ''}"><datalist id="oml">${(e.models ?? []).map((m) => html`<option value="${m}">`)}</datalist>
<div class="actions"><button>Enregistrer</button></div></form>${tiersForm(e, csrf)}`)}`; };

const logo = (f, logoFiles = []) => (logoFiles.includes(f.id) ? html`<img class="logo" src="/static/logos/${f.id}.svg" alt="" width="34" height="34">` : html`<span class="logo" style="background:${BRANDS[f.id]?.[0] ?? '#6b7280'}" aria-hidden="true">${BRANDS[f.id]?.[1] ?? '?'}</span>`);
const famCard = (f, { csrf, defaultEngine, keyProtection, logoFiles, logins }) => html`<div class="card ai-card"><h2 style="margin-top:0">${logo(f, logoFiles)}${f.label}</h2>
${f.id === 'gemini' && f.sub && f.api ? html`${apiBlock(f, csrf, defaultEngine, keyProtection)}<hr>${subBlock(f, csrf, defaultEngine, logins)}` : html`${f.sub ? subBlock(f, csrf, defaultEngine, logins) : ''}${f.sub && f.api ? html`<details style="margin-top:10px"><summary><b>Clé d'API (option, facturée à l'usage)</b>${f.api.hasKey ? ', clé enregistrée' : ''}</summary>${apiBlock(f, csrf, defaultEngine, keyProtection)}</details>` : f.api ? apiBlock(f, csrf, defaultEngine, keyProtection) : ''}${f.local ? localBlock(f, csrf, defaultEngine) : ''}`}</div>`;

/** Plafonds d'usage de l'IA, dits en clair (une recherche = combien d'offres analysées, combien de dossiers préparés). */
function capsCard(caps, csrf) {
  if (!caps) return '';
  const opt = (v, cur, label) => html`<option value="${v}" ${Number(cur) === v ? raw('selected') : ''}>${label}</option>`;
  return html`<section class="card" id="plafonds"><h3>Pendant une recherche d’offres</h3><form method="post" action="/ia/plafonds">${csrfField(csrf)}
<label for="score_max">À chaque recherche, analyser en profondeur</label>
<select id="score_max" name="score_max">${opt(0, caps.scoreMax, 'aucune offre : score calculé sans IA (conseillé)')}${[10, 20, 50].map((v) => opt(v, caps.scoreMax, `les ${v} meilleures offres`))}${[0, 10, 20, 50].includes(Number(caps.scoreMax)) ? '' : html`<option value="${caps.scoreMax}" selected>les ${caps.scoreMax} meilleures offres (réglage actuel)</option>`}</select>
<label for="draft_max">puis préparer le dossier complet (message, lettre, e-mail) des</label>
<select id="draft_max" name="draft_max">${opt(0, caps.draftMax, 'aucune : je prépare à la demande')}${[3, 5, 10, 20, 30, 50, 100].map((v) => opt(v, caps.draftMax, `${v} meilleures`))}${[0, 3, 5, 10, 20, 30, 50, 100].includes(Number(caps.draftMax)) ? '' : html`<option value="${caps.draftMax}" selected>${caps.draftMax} meilleures (réglage actuel)</option>`}</select>
${caps.level === 'faible' ? html`<p class="meta">Mode Faible : la recherche est limitée à <b>${caps.applied.scoreMax}</b> offres analysées et <b>${caps.applied.draftMax}</b> dossiers, sans appel facultatif. Vos réglages reviennent tels quels en changeant de mode.</p>` : ''}
<p class="meta">Seules les offres notées « très bon » sont préparées : il peut y en avoir moins. Un dossier = 1 appel IA, donc 100 dossiers peuvent consommer 100 appels et entamer vite votre abonnement (vos limites par jour s’appliquent). Le tri et le score se font sans IA.</p>
<p class="meta">Options qui ajoutent un appel par dossier :</p>
<label><input type="checkbox" name="letter_review" value="on" ${caps.letterReview ? raw('checked') : ''}> Relecture IA systématique de chaque lettre</label>
<label><input type="checkbox" name="analysis_deep" value="on" ${caps.analysisDeep ? raw('checked') : ''}> Analyse IA approfondie de l'annonce avant la rédaction</label>
<div class="actions"><button class="primary">Enregistrer</button></div></form></section>`;
}

const nf = new Intl.NumberFormat('fr-FR');
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

/** Les trois modes, en un clic. */
const levelCard = ({ level, levels, csrf }) => html`<section id="niveau" style="margin-top:22px"><div class="sect2"><h2>2. Économie ou qualité</h2></div>
<div class="levels">${levels.map((l) => html`<form method="post" action="/ia/niveau">${csrfField(csrf)}<input type="hidden" name="level" value="${l.id}"><button class="level ${l.id === level ? 'on' : ''}" ${l.id === level ? raw('aria-pressed="true"') : raw('aria-pressed="false"')}><b>${l.label}${l.id === level ? html` <span class="tag good">actif</span>` : ''}</b><span>${l.hint}</span></button></form>`)}</div></section>`;

/** Vos IA, une ligne chacune : prête ou à connecter, le modèle habituel, les appels du jour. */
const providersCard = ({ providers }) => html`<section id="vos-ia" style="margin-top:22px"><div class="sect2"><h2>1. Vos IA</h2><a href="#gerer">Ajouter ou gérer</a></div>${providers.length ? html`<ul class="act-list flat">${providers.map((e) => html`<li><div class="t"><b>${e.name}</b><span>${e.ready ? `${e.kind === 'api' ? 'clé d’API, facturée à l’usage' : e.kind === 'local' ? 'sur votre ordinateur' : 'votre abonnement'}, ${/^modèle/.test(e.model ?? '') ? e.model : `modèle ${e.model}`}` : e.reason}</span></div><span class="val${e.ready ? ' ok' : ' bad'}">${e.ready ? '✓ prête' : 'à connecter'}${e.today ? html`<br><small>${e.today}${e.perDay ? ` / ${e.perDay}` : ''} appel${e.today > 1 ? 's' : ''} aujourd’hui</small>` : ''}</span></li>`)}</ul>` : html`<div class="card"><p><b>Aucune IA n'est connectée</b> : l'application fonctionne avec ses règles locales. Connectez-en une ci-dessous.</p></div>`}</section>`;

/** Qui fait quoi maintenant, et pourquoi : lecture seule, aucun appel. */
const planCard = ({ plan }) => (plan.length ? openRow({ title: 'Pourquoi ces choix ?', text: 'tâche par tâche : l’IA, le modèle et la raison', edit: 'Voir', body: html`<ul class="lines tight">${plan.map((x) => html`<li><div class="t"><b>${x.label}</b><div class="meta">${x.why}${x.nextNames.length ? html` · en secours : ${x.nextNames.join(', ')}` : ''}</div></div><div class="go">${x.engine ? html`<span class="tag info">${x.engineName}</span><span class="tag">${x.model}</span>` : html`<span class="tag">Règles locales</span>`}</div></li>`)}</ul>` }) : '');

/** Suivi des usages sur 30 jours (journal local). */
export const TASK_LABELS = Object.fromEntries(Object.entries(TASKS).map(([k, t]) => [k, t.label]));
const usageCard = ({ usage: u, engineNames }) => {
  if (!u) return '';
  const row = (name, v) => html`<tr><td>${name}</td><td>${nf.format(v.calls)}</td><td>${v.errors ? nf.format(v.errors) : '0'}</td><td>${v.tokensIn + v.tokensOut ? compact.format(v.tokensIn + v.tokensOut) : 'non communiqué'}</td></tr>`;
  const sorted = (o) => Object.entries(o).sort((a, b) => b[1].calls - a[1].calls);
  const label = (k) => { const [e, ...m] = k.split('/'); return `${engineNames[e] ?? e} · ${m.join('/')}`; };
  return openRow({ id: 'usages', title: raw('Utilisation de l\'IA'), text: `${u.days} derniers jours`, value: `${nf.format(u.requests)} appel${u.requests > 1 ? 's' : ''}`, edit: 'Voir', body: html`<div class="stats"><div class="stat"><b>${nf.format(u.today)}</b><span>demandes aujourd'hui</span></div><div class="stat"><b>${nf.format(u.requests)}</b><span>appels envoyés</span>${u.errors ? html`<small>dont ${u.errors} en erreur</small>` : ''}</div><div class="stat"><b>${nf.format(u.cached)}</b><span>appels évités</span><small>réponse déjà connue</small></div><div class="stat"><b>${compact.format(u.tokensIn + u.tokensOut)}</b><span>jetons annoncés</span>${u.costUsd ? html`<small>≈ ${u.costUsd.toFixed(2).replace('.', ',')} $ (estimation de Claude Code, non facturée avec un abonnement)</small>` : ''}</div></div>
${u.requests ? html`<details class="fold"><summary><b>Détail par modèle et par tâche</b></summary><div class="two"><div><h3>Par modèle</h3><table><thead><tr><th>IA et modèle</th><th>Appels</th><th>Erreurs</th><th>Jetons</th></tr></thead><tbody>${sorted(u.byModel).map(([k, v]) => row(label(k), v))}</tbody></table></div>
<div><h3>Par tâche</h3><table><thead><tr><th>Tâche</th><th>Demandes</th><th>Erreurs</th><th>Jetons</th></tr></thead><tbody>${sorted(u.byTask).map(([k, v]) => row(TASK_LABELS[k] ?? 'Autre', v))}</tbody></table></div></div></details>` : ''}
<p class="meta">Journal local (date, IA, modèle, tâche, jetons, résultat) : jamais le contenu de vos échanges.</p>` });
};

const limitsCard = (rows, csrf) => (rows?.length ? html`<section class="card" id="limites"><h3>Préserver mes limites</h3><form method="post" action="/ia/limites">${csrfField(csrf)}
<p class="meta">Appels maximum par jour. 0 = sans limite.</p>
<div class="ai-limits">${rows.map((r) => html`<label for="max_${r.key}">${r.name} <span class="meta">${r.used} aujourd’hui</span></label><input type="number" id="max_${r.key}" name="max_${r.key}" min="0" max="9999" value="${r.max}">`)}</div>
<p class="meta">La limite atteinte, l’IA suivante prend le relais (sinon le texte est écrit sans IA). L’application compte ses propres appels : elle ne peut pas lire ce qu’il reste sur votre abonnement.</p>
<div class="actions"><button class="primary">Enregistrer</button></div></form></section>` : '');

/** Qui fait quoi : un choix par travail, tout visible ; les IA connectées seulement. */
// le nom n'est annoncé que si cette IA est connectée
const recommended = (job, connected) => { const has = (...ids) => connected.some((c) => ids.includes(c.id));
  const who = job === 'analyse' ? [has('gemini', 'google') && 'Gemini', has('mistral') && 'Mistral'].filter(Boolean).join(' et ').replace(/.$/, '$& d’abord') : !has('claude') ? '' : job === 'redaction' && has('codex') ? 'Claude, puis ChatGPT' : 'Claude d’abord';
  return who ? `Conseillé : ${who}` : 'Conseillé'; };
const jobsCard = ({ jobs, connected, fallback, fallbacks, csrf }) => html`<section id="taches" style="margin-top:22px"><div class="sect2"><h2>3. Quelle IA fait quoi ?</h2></div>
<form method="post" action="/ia/jobs" id="ia-jobs" class="card">${csrfField(csrf)}
${jobs.map((j) => { const pick = (value, label) => html`<label class="chip-check"><input type="radio" name="job_${j.id}" value="${value}"${j.value === value ? raw(' checked') : ''}> ${label}</label>`;
    return html`<fieldset class="ai-pick"><legend><b>${j.label}</b> <span class="meta">${j.hint}</span></legend>
<div class="chips">${pick('auto', recommended(j.id, connected))}${connected.map((c) => pick(c.id, c.name))}${j.id === 'redaction' && (connected.length > 1 || j.value === 'alterne') ? pick('alterne', 'Alterner Claude et ChatGPT') : ''}${pick('local', 'Sans IA')}</div>
<p class="meta">${j.value === 'local' ? 'Règles locales uniquement.' : j.tryOrder?.length ? html`${j.value === 'alterne' ? 'La moins utilisée aujourd’hui passe devant : ' : 'Ordre d’essai : '}${j.tryOrder.map((x, i) => html`${i ? ' → ' : ''}${x.name}${x.api ? ' (API)' : ''}`)}` : 'Actuellement : règles locales (aucune IA disponible pour cette tâche).'}</p></fieldset>`; })}
<label><input type="checkbox" name="fallback" value="on" ${fallback ? raw('checked') : ''}> Si une IA ne répond pas (quota, déconnexion), passer automatiquement à la suivante</label>
<div class="actions"><button class="primary">Enregistrer</button> <span class="meta">Bascules effectuées depuis le lancement : ${fallbacks}.</span></div></form></section>`;

/** Modèle précis par travail (rarement utile) : ces champs s'enregistrent avec « Quelle IA fait quoi ? ». */
const modelsRow = ({ jobs, providers }) => openRow({ title: 'Un modèle précis par travail', text: 'facultatif : sinon le niveau choisi décide', value: jobs.some((j) => j.model?.model) ? 'choisi par vous' : 'selon le niveau', body: html`${jobs.map((j) => html`<label for="model_${j.id}">${j.label}</label><input type="text" id="model_${j.id}" name="model_${j.id}" form="ia-jobs" value="${j.model?.model ?? ''}" list="dl_models" placeholder="Modèle : selon le niveau">`)}
<datalist id="dl_models">${[...new Set(providers.flatMap((e) => e.choices ?? []))].map((m) => html`<option value="${m}">`)}</datalist>
<p class="meta">Un modèle indiqué ici est utilisé tel quel, avec l’IA choisie pour ce travail.</p>
<div class="actions"><button form="ia-jobs" class="primary">Enregistrer</button></div>` });

export function aiPage({ limits = [], manage = false, level = 'equilibre', levels = [], plan = [], providers = [], usage = null, engineNames = {}, fallback = true, fallbacks = 0, connected = [], jobs = [], engines, families, logoFiles = [], defaultEngine, keyProtection, cache, caps = null, local, routeChoices, csrf, msg, err, logins = {} }) {
  const card = (f) => famCard(f, { csrf, defaultEngine, keyProtection, logoFiles, logins });
  const group = (g) => html`<div class="ai-grid">${families.filter((f) => f.group === g).map(card)}</div>`;
  const connect = html`<div class="sect2" style="margin-top:22px" id="gerer"><h2>Connecter une IA</h2></div>
<p class="meta">Une seule suffit. Un abonnement n'ouvre pas l'accès à l'API : les clés sont facturées à part.${defaultEngine ? html` Moteur par défaut : <b>${engines.find((x) => x.id === defaultEngine)?.name}</b>.` : ''}</p>
<h3>Par votre abonnement <span class="meta">— aucune clé</span></h3>
${group('browser')}
<h3>Par clé d'API <span class="meta">— facturée à l'usage par le fournisseur</span></h3>
${group('api')}
<h3>Sur votre ordinateur <span class="meta">— rien ne sort</span></h3>
${group('local')}`;
  return layout({
    refresh: engines.some((e) => e.state === 'checking') ? 3 : Object.keys(logins).length ? 5 : 0,
    title: 'Intelligence artificielle', msg, err,
    body: html`${settingsBack}<h1>Intelligence artificielle</h1>
<p class="meta">Le tri de départ des offres reste toujours local, sans IA, et rien n'est jamais envoyé à un recruteur par une IA.${local ? html` <b>IA désactivée (AI_MODE=local).</b>` : ''}</p>
${connected.length ? html`<nav class="ai-steps" aria-label="Sections de la page"><a href="#vos-ia">1. Vos IA</a><a href="#niveau">2. Qualité</a><a href="#taches">3. Qui fait quoi</a><a href="#conso">4. Consommation</a></nav>` : ''}
${providersCard({ providers })}
${connected.length > 1 && jobs.some((j) => !['auto', 'local', 'alterne'].includes(j.value)) ? html`<form method="post" action="/ia/jobs" class="actions">${csrfField(csrf)}<input type="hidden" name="fallback" value="on">${jobs.filter((j) => j.value === 'local').map((j) => html`<input type="hidden" name="job_${j.id}" value="local">`)}<button class="primary">Revenir aux choix conseillés</button> <span class="meta">Vous avez fixé une IA précise pour un travail.</span></form>` : ''}
${connected.length ? '' : connect}
${levelCard({ level, levels, csrf })}
${jobsCard({ jobs, connected, fallback, fallbacks, csrf })}
<div class="sect2" style="margin-top:22px" id="conso"><h2>4. Ma consommation</h2></div>
<div class="ai-conso">${limitsCard(limits, csrf)}${capsCard(caps, csrf)}</div>
<div class="sect2" style="margin-top:22px"><h2>Pour aller plus loin</h2></div>
<div class="open-list">${modelsRow({ jobs, providers })}
${planCard({ plan })}
${usageCard({ usage, engineNames })}
${openRow({ title: 'Réponses gardées en mémoire', text: 'une même demande n’appelle jamais deux fois une IA', value: cache.enabled ? nb`${cache.count} réponse(s)` : 'désactivé', body: html`<p class="meta">${cache.enabled ? `Conservées ${cache.days} jours.` : 'Désactivé.'}</p><div class="actions">${postForm('/ia/cache/clear', csrf, html`<button class="danger">Vider le cache</button>`)}</div>` })}</div>
${connected.length ? connect : ''}
<section class="card" id="sans-abonnement"><h2>Écrire sans abonnement, ou sans rien consommer</h2><ul>
<li><b>Sans IA</b> (gratuit, illimité) : la lettre est complétée à partir de votre modèle et de vos CV. Choisissez « Sans IA » au moment de générer, ou pour toujours dans « Quelle IA fait quoi ? ».</li>
<li><b>Ollama, sur votre ordinateur</b> (gratuit, illimité) : à activer sur cette page ; texte moins soigné qu’avec Claude ou ChatGPT.</li>
<li><b>IA économique avec une clé d’API</b> (Gemini, Mistral, DeepSeek…) : facturée à l’usage par le fournisseur, certains ont un palier gratuit.</li>
</ul></section>`,
  });
}
