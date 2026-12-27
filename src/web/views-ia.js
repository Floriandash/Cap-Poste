/** Page « Intelligence artificielle » : familles de moteurs (abonnement, clé d'API, local), choix par tâche, plafonds d'appels. */
import { nb } from '../util/accord.js';
import { BRANDS } from '../llm/providers.js';
import { html, raw } from './html.js';
import { icon } from './icons.js';
import { layout, csrfField, postForm } from './views.js';
import { settingsBack, openRow } from './ui.js';
import { TASKS } from '../llm/modes.js';

const enginePill = (e) => (e.state === 'checking' ? html`<span class="pill have-partial" style="margin-left:0">${icon('clock')} vérification en cours…</span>` : !e.enabled ? html`<span class="pill have-partial" style="margin-left:0">○ désactivé</span>` : e.ready ? html`<span class="pill have-ok" style="margin-left:0">✓ activé et prêt</span>` : html`<span class="pill have-missing" style="margin-left:0">${icon('alert')} activé mais à connecter</span>`);
const toggleForm = (e, csrf, label = 'Activer') => (e.enabled ? postForm(`/ia/engine/${e.id}/toggle`, csrf, html`<button>Désactiver</button>`) : html`<form method="post" action="/ia/engine/${e.id}/toggle" style="display:inline">${csrfField(csrf)}${e.id !== 'ollama' ? html`<label><input type="checkbox" name="confirm"> J'ai compris où partent mes données</label> ` : ''}<button class="primary">${label}</button></form>`);
const modelForm = (e, csrf, suggestions = []) => html`<form method="post" action="/ia/engine/${e.id}/model">${csrfField(csrf)}<label for="m_${e.id}">Modèle (vide = défaut)</label><input type="text" id="m_${e.id}" name="model" value="${e.configuredModel ?? ''}" list="ml_${e.id}" placeholder="${e.model ?? ''}"><datalist id="ml_${e.id}">${suggestions.map((m) => html`<option value="${m}">`)}</datalist><div class="actions"><button>Enregistrer le modèle</button></div></form>`;
/** Modèle léger et modèle performant : utilisés selon le mode (tri / rédaction en Extra). */
const tiersForm = (e, csrf) => (e.tiers === false ? '' : html`<form method="post" action="/ia/engine/${e.id}/tiers">${csrfField(csrf)}<div class="two"><div><label for="tl_${e.id}">Modèle léger <span class="meta">(tri, classement)</span></label><input type="text" id="tl_${e.id}" name="light" value="${e.known?.light === e.light ? '' : e.light}" placeholder="${e.known?.light ?? 'vide = modèle habituel'}"></div><div><label for="ts_${e.id}">Modèle performant <span class="meta">(rédaction en mode Extra)</span></label><input type="text" id="ts_${e.id}" name="strong" value="${e.known?.strong === e.strong ? '' : e.strong}" placeholder="${e.known?.strong ?? 'vide = modèle habituel'}"></div></div><div class="actions"><button>Enregistrer ces deux modèles</button></div></form>`);
const subBlock = (f, csrf, defaultEngine) => { const e = f.sub; return html`<h3 style="margin-bottom:4px">${f.id === 'gemini' ? html`Antigravity (compte Google, expérimental)` : html`Connexion par abonnement`} ${enginePill(e)}</h3>
${e.note ? html`<div class="msg err">${e.note}</div>` : ''}
<p class="meta">${e.ready ? `Connecté${e.version ? ` (${e.version})` : ''}${e.model ? ` · modèle : ${e.model}` : ''}${e.today ? nb` · ${e.today} appel(s) aujourd'hui` : ''}` : e.reason}</p>
<p class="meta">${e.privacy} Un abonnement grand public n'ouvre pas l'accès à l'API : la connexion passe par le programme officiel, sur cet ordinateur.</p>
${e.state === 'missing' && !e.pkg ? html`<div class="steps"><b>Ce programme n'est pas installable depuis l'application (ce n'est pas un paquet npm).</b><ol><li>Téléchargez et installez Antigravity CLI depuis <code>antigravity.google/download</code>.</li><li>Dans un terminal, lancez <code>agy</code> une fois et connectez votre compte Google.</li><li>Revenez ici, cliquez sur « Actualiser », puis activez le moteur et « Tester ».</li></ol></div>` : e.state === 'missing' ? html`<div class="steps"><b>Avant de vous connecter, ce programme officiel doit être installé sur cet ordinateur.</b><ol><li>Cliquez sur « Installer » ci-dessous (lance <code>npm install -g ${e.pkg}</code>), ou tapez cette commande dans un terminal.</li><li>Cliquez sur « Se connecter (navigateur) » : la page de connexion s'ouvre.</li><li>Revenez ici et cliquez sur « Actualiser ».</li></ol>
<form method="post" action="/ia/engine/${e.id}/install">${csrfField(csrf)}<label><input type="checkbox" name="confirm"> J'autorise l'installation de <code>${e.pkg}</code> sur cet ordinateur</label><div class="actions"><button class="primary">Installer ${e.programName}</button></div></form></div>` : e.ready ? '' : html`<details><summary>Comment le connecter ?</summary><ul>${e.help.map((l) => html`<li>${l}</li>`)}</ul></details>`}
<div class="actions">${e.pkg ? postForm(`/ia/engine/${e.id}/login`, csrf, html`<button class="primary">${e.ready ? 'Se reconnecter (navigateur)' : 'Se connecter (navigateur)'}</button>`) : ''}
${postForm('/ia/refresh', csrf, html`<button>Actualiser</button>`)}
${toggleForm(e, csrf)}
${e.enabled && e.ready ? postForm(`/ia/engine/${e.id}/test`, csrf, html`<button>Tester (un appel)</button>`) : ''}
${e.enabled && defaultEngine !== e.id ? postForm(`/ia/engine/${e.id}/default`, csrf, html`<button>Moteur par défaut</button>`) : ''}
${e.pkg ? postForm(`/ia/engine/${e.id}/logout`, csrf, html`<button class="danger">Se déconnecter</button>`) : ''}</div>
${e.pkg ? html`${modelForm(e, csrf)}${tiersForm(e, csrf)}` : ''}`; };
const apiBlock = (f, csrf, defaultEngine, protection) => { const e = f.api; return html`<h3 style="margin-bottom:4px">${f.id === 'gemini' ? html`Clé d'API Google AI Studio (secours)` : html`Clé d'API (option)`} ${enginePill(e)}</h3>
<p class="meta">${e.ready ? `Clé enregistrée ${e.keyHint ?? ''} · modèle : ${e.model}${e.today ? nb` · ${e.today} appel(s) aujourd'hui` : ''}` : e.reason}</p>
<p class="meta">${e.privacy}${e.keyUrl ? html` Générer une clé : <a href="${e.keyUrl}">${e.keyUrl}</a>.` : ''} Aucune connexion par navigateur n'existe pour cette API : seule une clé la protège. Elle est chiffrée dans <code>data/ai-vault.json</code>${protection === 'passphrase' ? ' (phrase TOKEN_ENCRYPTION_KEY)' : ''}, jamais affichée ni envoyée à une IA.</p>
<form method="post" action="/ia/engine/${e.id}/key">${csrfField(csrf)}
${f.id === 'custom' ? html`<label for="cn">Nom affiché</label><input type="text" id="cn" name="name" value="${e.customName ?? ''}" placeholder="OpenRouter, Groq…"><label for="cu">Adresse de l'API (compatible OpenAI)</label><input type="text" id="cu" name="url" value="${e.customUrl ?? ''}" placeholder="https://openrouter.ai/api/v1">` : ''}
<label for="k_${e.id}">${e.hasKey ? 'Remplacer la clé (vide = conserver)' : `Clé d'API${e.optionalKey ? ' (facultative)' : ''}`}</label><input type="password" id="k_${e.id}" name="key" autocomplete="off" placeholder="${e.hasKey ? e.keyHint : ''}">
<label for="mm_${e.id}">Modèle (vide = ${e.suggested || 'à saisir'})</label><input type="text" id="mm_${e.id}" name="model" value="${e.configuredModel ?? ''}" placeholder="${e.suggested}">
${e.enabled ? '' : html`<label><input type="checkbox" name="confirm"> J'ai compris : mes CV, offres et messages partent chez ce fournisseur, par son API facturée à l'usage</label>`}
<div class="actions"><button class="primary">${e.hasKey ? 'Enregistrer' : 'Connecter'}</button></div></form>
<div class="actions">${e.hasKey || e.optionalKey ? postForm(`/ia/engine/${e.id}/models`, csrf, html`<button>${e.canList ? 'Lister les modèles' : 'Tester la clé'}</button>`) : ''}
${e.enabled ? toggleForm(e, csrf) : ''}
${e.enabled && e.ready ? postForm(`/ia/engine/${e.id}/test`, csrf, html`<button>Tester (un appel)</button>`) : ''}
${e.enabled && e.ready && defaultEngine !== e.id ? postForm(`/ia/engine/${e.id}/default`, csrf, html`<button>Moteur par défaut</button>`) : ''}
${e.hasKey ? postForm(`/ia/engine/${e.id}/key/delete`, csrf, html`<button class="danger">Supprimer la clé</button>`) : ''}</div>${e.hasKey || e.optionalKey ? tiersForm(e, csrf) : ''}`; };
const localBlock = (f, csrf, defaultEngine) => { const e = f.local; return html`<h3 style="margin-bottom:4px">Modèle local ${enginePill(e)}</h3>
<p class="meta">${e.ready ? `Prêt${e.version ? ` (${e.version})` : ''} · modèle : ${e.model}${e.today ? nb` · ${e.today} appel(s) aujourd'hui` : ''}` : e.reason}</p>
<p class="meta">${e.privacy}</p>
${e.ready ? '' : html`<details><summary>Comment l'installer ?</summary><ul>${e.help.map((l) => html`<li>${l}</li>`)}</ul></details>`}
<form method="post" action="/ia/ollama">${csrfField(csrf)}<label for="oh">Adresse du serveur Ollama</label><input type="text" id="oh" name="host" value="${e.host}">
<label for="om">Modèle (vide = premier modèle installé)</label><input type="text" id="om" name="model" value="${e.configuredModel ?? ''}" list="oml" placeholder="${e.model ?? ''}"><datalist id="oml">${(e.models ?? []).map((m) => html`<option value="${m}">`)}</datalist>
<div class="actions"><button class="primary">Enregistrer</button></div></form>
<div class="actions">${postForm(`/ia/engine/${e.id}/models`, csrf, html`<button>Lister les modèles installés</button>`)}${toggleForm(e, csrf)}
${e.enabled && e.ready ? postForm(`/ia/engine/${e.id}/test`, csrf, html`<button>Tester (un appel)</button>`) : ''}
${e.enabled && e.ready && defaultEngine !== e.id ? postForm(`/ia/engine/${e.id}/default`, csrf, html`<button>Moteur par défaut</button>`) : ''}</div>${tiersForm(e, csrf)}`; };

const logo = (f, logoFiles = []) => (logoFiles.includes(f.id) ? html`<img class="logo" src="/static/logos/${f.id}.svg" alt="" width="34" height="34">` : html`<span class="logo" style="background:${BRANDS[f.id]?.[0] ?? '#6b7280'}" aria-hidden="true">${BRANDS[f.id]?.[1] ?? '?'}</span>`);
const famCard = (f, { csrf, defaultEngine, keyProtection, logoFiles }) => html`<div class="card"><h2 style="margin-top:0">${logo(f, logoFiles)}${f.label}</h2>
${f.sub && f.api && f.id === 'gemini' ? html`<p class="meta">Deux voies pour Google Gemini, au même niveau : Antigravity (compte Google, expérimental) d'abord, et si elle ne répond pas, la clé d'API Google AI Studio prend le relais. Chacune a son bouton « Tester ». Vous pouvez n'en utiliser qu'une.</p>${subBlock(f, csrf, defaultEngine)}<hr>${apiBlock(f, csrf, defaultEngine, keyProtection)}` : f.sub ? subBlock(f, csrf, defaultEngine) : ''}${f.sub && f.api && f.id === 'gemini' ? '' : f.sub && f.api ? html`<details style="margin-top:10px"><summary><b>Clé d'API (option, facturée à l'usage)</b>${f.api.hasKey ? ', clé enregistrée' : ''}</summary>${apiBlock(f, csrf, defaultEngine, keyProtection)}</details>` : f.api ? apiBlock(f, csrf, defaultEngine, keyProtection) : ''}${f.local ? localBlock(f, csrf, defaultEngine) : ''}</div>`;

/** Plafonds d'usage de l'IA, dits en clair (une recherche = combien d'offres analysées, combien de dossiers préparés). */
function capsCard(caps, csrf) {
  if (!caps) return '';
  const opt = (v, cur, label) => html`<option value="${v}" ${Number(cur) === v ? raw('selected') : ''}>${label}</option>`;
  return openRow({ id: 'plafonds', title: 'Combien l’IA en fait', text: 'à chaque recherche', value: `${caps.applied?.scoreMax ?? caps.scoreMax} offres analysées, ${(caps.applied?.draftMax ?? caps.draftMax) || 'aucun'} dossier${(caps.applied?.draftMax ?? caps.draftMax) > 1 ? 's' : ''}`, body: html`<form method="post" action="/ia/plafonds">${csrfField(csrf)}
<label for="score_max">À chaque recherche, analyser en profondeur</label>
<select id="score_max" name="score_max">${[10, 20, 50].map((v) => opt(v, caps.scoreMax, `les ${v} meilleures offres`))}${[10, 20, 50].includes(Number(caps.scoreMax)) ? '' : html`<option value="${caps.scoreMax}" selected>les ${caps.scoreMax} meilleures offres (réglage actuel)</option>`}</select>
<label for="draft_max">puis préparer le dossier complet (message, lettre, e-mail) des</label>
<select id="draft_max" name="draft_max">${opt(0, caps.draftMax, 'aucune : je prépare à la demande')}${[3, 5, 10].map((v) => opt(v, caps.draftMax, `${v} meilleures`))}${[0, 3, 5, 10].includes(Number(caps.draftMax)) ? '' : html`<option value="${caps.draftMax}" selected>${caps.draftMax} meilleures (réglage actuel)</option>`}</select>
${caps.level === 'faible' ? html`<p class="meta">Mode Faible : la recherche est limitée à <b>${caps.applied.scoreMax}</b> offres analysées et <b>${caps.applied.draftMax}</b> dossiers, sans appel facultatif. Vos réglages reviennent tels quels en changeant de mode.</p>` : ''}
<p class="meta">Un dossier = 1 appel IA (2 au plus si un contrôle demande une correction). Le tri de départ reste local, sans IA.</p>
<details><summary class="meta">Options qui ajoutent un appel par dossier</summary>
<label><input type="checkbox" name="letter_review" value="on" ${caps.letterReview ? raw('checked') : ''}> Relecture IA systématique de chaque lettre</label>
<label><input type="checkbox" name="analysis_deep" value="on" ${caps.analysisDeep ? raw('checked') : ''}> Analyse IA approfondie de l'annonce avant la rédaction</label></details>
<div class="actions"><button class="primary">Enregistrer</button></div></form>` });
}

const nf = new Intl.NumberFormat('fr-FR');
const compact = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 });

/** Les trois modes, en un clic. */
const levelCard = ({ level, levels, csrf }) => html`<section><div class="sect2"><h2>Économie ou qualité</h2></div>
<div class="levels">${levels.map((l) => html`<form method="post" action="/ia/niveau">${csrfField(csrf)}<input type="hidden" name="level" value="${l.id}"><button class="level ${l.id === level ? 'on' : ''}" ${l.id === level ? raw('aria-pressed="true"') : raw('aria-pressed="false"')}><b>${l.label}${l.id === level ? html` <span class="tag good">actif</span>` : ''}</b><span>${l.hint}</span></button></form>`)}</div></section>`;

/** Vos IA, une ligne chacune : prête ou à connecter, le modèle habituel, les appels du jour. */
const providersCard = ({ providers }) => html`<section style="margin-top:22px"><div class="sect2"><h2>Vos IA</h2><a href="/ia?gerer=1#gerer">Ajouter ou gérer</a></div>${providers.length ? html`<ul class="act-list flat">${providers.map((e) => html`<li><div class="t"><b>${e.name}</b><span>${e.ready ? `${e.kind === 'api' ? 'clé d’API, facturée à l’usage' : e.kind === 'local' ? 'sur votre ordinateur' : 'votre abonnement'}, ${/^modèle/.test(e.model ?? '') ? e.model : `modèle ${e.model}`}` : e.reason}</span></div><span class="val${e.ready ? ' ok' : ' bad'}">${e.ready ? '✓ prête' : 'à connecter'}${e.today ? html`<br><small>${e.today}${e.perDay ? ` / ${e.perDay}` : ''} appel${e.today > 1 ? 's' : ''} aujourd’hui</small>` : ''}</span></li>`)}</ul>` : html`<div class="card"><p><b>Aucune IA n'est connectée</b> : l'application fonctionne avec ses règles locales. Connectez-en une plus bas (votre abonnement, une clé ou un modèle local).</p></div>`}</section>`;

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

export function aiPage({ manage = false, level = 'equilibre', levels = [], plan = [], providers = [], usage = null, engineNames = {}, fallback = true, fallbacks = 0, connected = [], jobs = [], engines, families, logoFiles = [], defaultEngine, keyProtection, cache, caps = null, local, routeChoices, csrf, msg, err }) {
  return layout({
    refresh: engines.some((e) => e.state === 'checking') ? 3 : 0,
    title: 'Intelligence artificielle', msg, err,
    body: html`${settingsBack}<h1>Intelligence artificielle</h1>
<p class="meta">Le tri de départ des offres reste toujours local, sans IA, et rien n'est jamais envoyé à un recruteur par une IA.${local ? html` <b>IA désactivée (AI_MODE=local).</b>` : ''}</p>
${levelCard({ level, levels, csrf })}
${providersCard({ providers })}
<div class="sect2" style="margin-top:22px"><h2>Réglages fins</h2></div>
<div class="open-list">${openRow({ id: 'taches', title: 'Quelle IA fait quoi ?', text: 'analyse, rédaction, CV', value: jobs.every((j) => j.value === 'auto') ? 'automatique' : 'choisi par vous', body: html`<form method="post" action="/ia/jobs">${csrfField(csrf)}
${jobs.map((j) => html`<label for="job_${j.id}">${j.label} <span class="meta">(${j.hint})</span></label>
<div class="ai-job"><select id="job_${j.id}" name="job_${j.id}"><option value="auto" ${j.value === 'auto' ? 'selected' : ''}>Automatique (recommandé)</option>${connected.map((c) => html`<option value="${c.id}" ${j.value === c.id ? 'selected' : ''}>${c.name}</option>`)}<option value="local" ${j.value === 'local' ? 'selected' : ''}>Sans IA (règles locales)</option></select>
<input type="text" name="model_${j.id}" value="${j.model?.model ?? ''}" list="dl_models" aria-label="Modèle pour : ${j.label}" placeholder="Modèle : selon le mode"></div>
<div class="meta">${j.value === 'local' ? 'Règles locales uniquement.' : j.tryOrder?.length ? html`Ordre d'essai actuel : ${j.tryOrder.map((x, i) => html`${i ? ' → ' : ''}${x.name}${x.api ? ' (API)' : ''}`)}` : 'Actuellement : règles locales (aucune IA disponible pour cette tâche).'}</div>`)}
<datalist id="dl_models">${[...new Set(providers.flatMap((e) => e.choices ?? []))].map((m) => html`<option value="${m}">`)}</datalist>
<p class="meta">Laissez le modèle vide pour suivre le mode. Un modèle indiqué ici est utilisé tel quel, avec l'IA choisie sur la même ligne.</p>
<label><input type="checkbox" name="fallback" value="on" ${fallback ? raw('checked') : ''}> Si une IA ne répond pas (quota, déconnexion), passer automatiquement à la suivante</label>
<div class="actions"><button class="primary">Enregistrer</button> <span class="meta">Bascules effectuées depuis le lancement : ${fallbacks}.</span></div></form>` })}
${capsCard(caps, csrf)}
${planCard({ plan })}
${usageCard({ usage, engineNames })}
${openRow({ title: 'Réponses gardées en mémoire', text: 'une même demande n’appelle jamais deux fois une IA', value: cache.enabled ? nb`${cache.count} réponse(s)` : 'désactivé', body: html`<p class="meta">${cache.enabled ? `Conservées ${cache.days} jours.` : 'Désactivé.'}</p><div class="actions">${postForm('/ia/cache/clear', csrf, html`<button class="danger">Vider le cache</button>`)}</div>` })}</div>
<div class="sect2" style="margin-top:22px" id="gerer"><h2>Ajouter ou gérer une IA</h2></div>
<details class="fold" ${connected.length && !manage ? '' : raw('open')}><summary>Connexion, clé d'API, installation</summary>
<p class="meta">Un fournisseur se connecte soit par son <b>programme officiel</b> avec votre abonnement (Claude, ChatGPT), soit par une <b>clé d'API</b> (dont Gemini via Google AI Studio) (option, facturée à l'usage par le fournisseur), soit en <b>local</b> (Ollama). Un abonnement ChatGPT ou Claude n'ouvre pas l'accès à l'API, et aucun flux de connexion non officiel n'est utilisé. Un moteur doit être <b>activé</b> et <b>connecté</b> pour servir ; le préfiltrage des offres reste toujours local, sans IA.${defaultEngine ? html` Moteur par défaut : <b>${engines.find((x) => x.id === defaultEngine)?.name}</b>.` : ''}</p>
<div class="legend"><span class="pill have-ok">✓ activé et prêt</span> <span class="pill have-partial">○ désactivé</span> <span class="pill have-missing">${icon('alert')} activé mais à connecter</span></div>
<h2>Par votre abonnement <span class="meta">— aucune clé</span></h2>
${families.filter((f) => f.group === 'browser').map((f) => famCard(f, { csrf, defaultEngine, keyProtection, logoFiles }))}
<h2>Par clé d'API <span class="meta">— facturée à l'usage par le fournisseur</span></h2>
${families.filter((f) => f.group === 'api').map((f) => famCard(f, { csrf, defaultEngine, keyProtection, logoFiles }))}
<h2>Sur votre ordinateur <span class="meta">— rien ne sort</span></h2>
${families.filter((f) => f.group === 'local').map((f) => famCard(f, { csrf, defaultEngine, keyProtection, logoFiles }))}
</details>`,
  });
}
