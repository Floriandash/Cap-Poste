/** Routes « Intelligence artificielle » : moteurs (programmes, clés d'API, Ollama), choix par tâche, plafonds d'appels. Les clés vont dans le coffre chiffré ou le .env, jamais dans Git. */
import { nb } from '../util/accord.js';
import fs from 'node:fs';
import * as V from './views.js';
import { resetAsyncDetection } from '../llm/detect-async.js';
import path from 'node:path';
import { ROOT, buildConfig } from '../config.js';
import { createLlm } from '../llm/client.js';
import { ENGINE_IDS, GROUPS, GROUP_LABELS, AUTO_ORDER, isEngineEnabled, enableEnv } from '../llm/routing.js';
import { API_IDS, API_PROVIDERS, API_PRIVACY } from '../llm/providers.js';
import { familyViews, engineView, currentDefault, defaultEnv, startLogin, logoutCli, installCli, installSteps, CLI_PACKAGES, MODEL_ENV } from '../llm/settings.js';
import { FAMILIES } from '../llm/providers.js';
import { ENGINE_NAMES, ENGINE_LABELS, PRIVACY, CODEX_INSTALL_HELP, GEMINI_INSTALL_HELP, ANTIGRAVITY_INSTALL_HELP, OLLAMA_INSTALL_HELP } from '../llm/info.js';
import { z } from 'zod';
import { LEVELS, TIERS, lightVar, strongVar, taskModelVar, KNOWN_MODELS } from '../llm/modes.js';
import { getUi, setUi } from '../ui-state.js';
import { setEnvValues } from '../envfile.js';

export function registerAiRoutes(app, { ctx, config, csrf, send, back, wrap, flash, mailing = {}, ai = {} }) {
  // — Intelligence artificielle : moteurs (Claude, ChatGPT/Codex, Gemini, Ollama) à activer, connecter, tester ; mode et moteur par tâche.
  //   Réglages écrits dans .env ; aucune clé d'API, aucun secret dans les pages.
  const applyAi = (values, { redetect = false } = {}) => {
    if (redetect) resetAsyncDetection(); // connexion / déconnexion / installation / « Actualiser » : seul cas où la détection est refaite
    setEnvValues(mailing.envFile ?? path.join(ROOT, '.env'), values, { template: path.join(ROOT, '.env.example') });
    const env = mailing.env ?? process.env;
    for (const [k, v] of Object.entries(values)) {
      if (v === null || v === '') delete env[k];
      else env[k] = String(v);
    }
    ctx.config.ai = buildConfig(env).ai;
    ctx.llm = createLlm(ctx.config, { env, asyncDetect: Boolean(ctx.asyncDetect), ...(ai.llmOptions ?? {}) });
  };
  // connexions par navigateur en cours (adresse affichée en lien tant que la connexion n'est pas terminée, 3 min au plus)
  const pending = new Map();
  const logins = () => { for (const [id, v] of pending) if (v.until < Date.now()) pending.delete(id); return Object.fromEntries(pending); };
  const beginLogin = async (id) => {
    let done = false;
    const r = await startLogin(id, ctx.config.ai, mailing.env ?? process.env, { spawnImpl: ai.spawnImpl, onDone: () => { done = true; pending.delete(id); applyAi({}, { redetect: true }); }, waitMs: ai.loginWaitMs });
    if (r.started && !done) pending.set(id, { url: /^https:\/\//.test(r.url ?? '') ? r.url : null, until: Date.now() + 3 * 60_000 });
    return r;
  };
  const install = async (id) => {
    const r = await (ai.installImpl ?? installCli)(id);
    applyAi({}, { redetect: true });
    ctx.logger?.log({ source: 'web', action: 'ai.install', result: `${id} : ${r.ok ? 'installé' : 'échec'}` });
    return r;
  };
  const okModel = (v) => v.length <= 120 && !/[\s"'`$\\]/.test(v); // un nom de modèle, rien d'autre (il finit dans le .env et en argument)
  const AI_JOBS = [
    { id: 'analyse', label: 'Analyse et tri des offres, réponses des recruteurs', hint: 'tâches fréquentes et simples : une IA économique suffit', groups: ['analysis', 'reply'] },
    { id: 'redaction', label: 'Lettres de motivation et entretiens', hint: 'rédaction : privilégiez votre meilleure IA', groups: ['letter', 'interview'] },
    { id: 'cv', label: 'Lecture des CV', hint: 'les PDF ne sont lus que par Claude Code ; le texte seul peut aller ailleurs', groups: ['profile'] },
  ];
  /** Modèles proposés à la saisie : ceux déjà réglés, les alias connus, et la dernière liste demandée au fournisseur (jamais relue au chargement). */
  const modelsOf = (id, e, listed) => [...new Set([e.configuredModel, e.light, e.strong, KNOWN_MODELS[id]?.light, KNOWN_MODELS[id]?.strong, id === 'claude' ? 'sonnet' : null, ...(e.models ?? []), ...(listed[id] ?? [])].filter(Boolean))].slice(0, 80);
  const aiView = () => {
    const llm = ctx.llm;
    const cfgAi = ctx.config.ai;
    const help = { claude: ['Installer Claude Code : bouton « Installer » de cette fiche.', 'Puis bouton « Se connecter (navigateur) ».'], codex: CODEX_INSTALL_HELP, gemini: GEMINI_INSTALL_HELP, antigravity: ANTIGRAVITY_INSTALL_HELP, ollama: OLLAMA_INSTALL_HELP };
    const groups = GROUPS.map((g) => ({ id: g, label: GROUP_LABELS[g], auto: AUTO_ORDER[g].map((i) => ENGINE_NAMES[i]).join(' → '), chain: (llm.chainOf?.({ analysis: 'score', letter: 'letter', reply: 'classify', interview: 'interview', profile: 'profile' }[g]) ?? null)?.map((i) => ENGINE_NAMES[i]).join(' → ') ?? null, tryOrder: (llm.chainOf?.({ analysis: 'score', letter: 'letter', reply: 'classify', interview: 'interview', profile: 'profile' }[g]) ?? []).filter((i) => llm.engines[i] && (llm.engines[i].reason ?? null) === null).map((i) => ({ id: i, name: ENGINE_NAMES[i], api: API_IDS.includes(i) })) }));
    const listed = getUi(ctx.db, 'ai-models', {});
    const plan = llm.plan?.() ?? [];
    const groupsById = Object.fromEntries(groups.map((g) => [g.id, g]));
    return {
      mode: cfgAi.engine, modes: Object.entries(ENGINE_LABELS), routes: cfgAi.routes, groups,
      fallback: cfgAi.fallback, fallbacks: llm.stats?.fallbacks ?? 0,
      engines: ENGINE_IDS.map((id) => ({ ...engineView(llm, cfgAi, id), help: help[id] ?? [] })),
      families: familyViews(llm, cfgAi).map((f) => ({ ...f, sub: f.sub && { ...f.sub, help: help[f.sub.id] ?? [] }, local: f.local && { ...f.local, help: help.ollama } })),
      logoFiles: FAMILIES.filter((f) => fs.existsSync(path.join(ROOT, 'assets', 'logos', `${f.id}.svg`))).map((f) => f.id),
      level: cfgAi.level, levels: Object.entries(LEVELS).map(([id, l]) => ({ id, ...l })),
      plan: plan.map((x) => ({ ...x, engineName: x.engine ? ENGINE_NAMES[x.engine] : null, tierLabel: x.tier ? TIERS[x.tier] : null, nextNames: x.next.map((i) => ENGINE_NAMES[i]) })),
      providers: ENGINE_IDS.filter((id) => isEngineEnabled(cfgAi, id)).map((id) => { const e = engineView(llm, cfgAi, id); return { ...e, choices: modelsOf(id, e, listed) }; }).filter((e) => e.ready || e.hasKey || e.state === 'not-logged-in'),
      usage: llm.usageSummary?.({ days: 30 }) ?? null, engineNames: ENGINE_NAMES,
      defaultEngine: currentDefault(cfgAi), keyProtection: llm.keys?.protection ?? null,
      connected: ENGINE_IDS.filter((id) => isEngineEnabled(cfgAi, id) && llm.engines[id]?.detection?.state === 'ready').map((id) => ({ id, name: ENGINE_NAMES[id], api: API_IDS.includes(id) })),
      jobs: AI_JOBS.map((j) => {
        const first = groupsById[j.groups[0]];
        return { id: j.id, label: j.label, hint: j.hint, value: cfgAi.routes[j.groups[0]] ?? 'auto', model: cfgAi.taskModels?.[j.groups[0]] ?? null, tryOrder: first?.tryOrder ?? [] };
      }),
      cache: { enabled: cfgAi.cache, count: llm.cache?.count?.() ?? 0, days: cfgAi.cacheDays },
      logins: logins(),
      limits: ENGINE_IDS.filter((id) => isEngineEnabled(cfgAi, id) && llm.engines[id]?.detection?.state === 'ready' && id !== 'ollama').reduce((rows, id) => {
        const key = API_IDS.includes(id) ? 'api' : id;
        const used = llm.usage?.snapshot?.().day.counts[id] ?? 0;
        const row = rows.find((r) => r.key === key);
        if (row) { row.used += used; row.name = 'Clés d’API (ensemble, par fournisseur)'; } else rows.push({ key, name: ENGINE_NAMES[id], used, max: cfgAi.limits[key]?.perDay ?? 0 });
        return rows;
      }, []),
      caps: { ...(cfgAi.asked ?? cfgAi), applied: { scoreMax: cfgAi.scoreMax, draftMax: cfgAi.draftMax }, level: cfgAi.level },
      local: cfgAi.mode === 'local',
    };
  };
  app.get('/ia', (req, res) => send(res, V.aiPage({ ...aiView(), manage: req.query.gerer === '1', routeChoices: [['auto', 'Automatique (recommandé)'], ...ENGINE_IDS.map((i) => [i, ENGINE_NAMES[i]]), ['local', 'Sans IA (règles locales)']], csrf, ...flash(req) })));
  app.post('/ia/mode', wrap((req, res) => {
    const mode = String(req.body?.mode ?? '');
    if (!ENGINE_LABELS[mode]) return back(res, '/ia', 'Mode inconnu.', true);
    const values = { AI_ENGINE: mode };
    if (ENGINE_IDS.includes(mode) && !isEngineEnabled(ctx.config.ai, mode)) {
      if (mode !== 'ollama' && req.body?.confirm !== 'on') return back(res, '/ia', `${PRIVACY[mode]} Cochez la case de confirmation pour choisir ce moteur seul (il sera activé).`, true);
      Object.assign(values, enableEnv(ctx.config.ai, mode, true));
    }
    applyAi(values);
    back(res, '/ia', `Mode : ${ENGINE_LABELS[mode]}.`);
  }));
  // mode Faible / Équilibré / Extra : choisit les modèles et les appels facultatifs ; vos choix manuels restent prioritaires
  app.post('/ia/niveau', wrap((req, res) => {
    const level = String(req.body?.level ?? '');
    if (!LEVELS[level]) return back(res, '/ia', 'Mode inconnu.', true);
    applyAi({ AI_LEVEL: level });
    back(res, '/ia', `Mode ${LEVELS[level].label} : ${LEVELS[level].hint}`);
  }));
  // modèle léger et modèle performant d'une IA (vide = proposition du mode, ou modèle habituel)
  app.post('/ia/engine/:id/tiers', wrap((req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    if (id === 'antigravity') return back(res, '/ia', 'Antigravity n’accepte pas de choix de modèle.', true);
    const clean = (v) => String(v ?? '').trim();
    if ([req.body?.light, req.body?.strong].some((v) => !okModel(clean(v)))) return back(res, '/ia', 'Nom de modèle invalide.', true);
    applyAi({ [lightVar(id)]: clean(req.body?.light) || null, [strongVar(id)]: clean(req.body?.strong) || null });
    back(res, '/ia', `${ctx.llm.engines[id].label} : modèles léger et performant enregistrés.`);
  }));
  // plafonds lisibles : combien d'offres l'IA analyse en profondeur, combien de dossiers sont préparés par recherche
  // appels maximum par jour et par IA (0 = sans limite) : la limite atteinte, l'IA suivante prend le relais
  app.post('/ia/limites', wrap((req, res) => {
    const values = {};
    for (const key of ['claude', 'codex', 'gemini', 'antigravity', 'api']) {
      const v = req.body?.[`max_${key}`];
      if (v === undefined) continue;
      if (!/^\d{1,4}$/.test(String(v))) return back(res, '/ia', 'Indiquez un nombre entre 0 et 9999.', true);
      values[`AI_DAILY_${key.toUpperCase()}`] = String(Number(v));
    }
    applyAi(values);
    back(res, '/ia', 'Limites par jour enregistrées.');
  }));
  app.post('/ia/plafonds', wrap((req, res) => {
    const score = Number(req.body?.score_max);
    const draft = Number(req.body?.draft_max);
    if (![0, 10, 20, 50].includes(score) || ![0, 3, 5, 10, 20, 30, 50, 100].includes(draft)) return back(res, '/ia', 'Valeur non prévue.', true);
    applyAi({ AI_AUTO_ANALYSES: String(score), AI_AUTO_DRAFTS: String(draft), AI_LETTER_REVIEW: req.body?.letter_review === 'on' ? 'true' : 'false', AI_ANALYSIS_DEEP: req.body?.analysis_deep === 'on' ? 'true' : 'false' });
    back(res, '/ia', `Enregistré : ${score ? `les ${score} meilleures offres analysées en profondeur` : 'score calculé sans IA'}, ${draft ? `${draft} dossiers préparés` : 'aucun dossier préparé automatiquement'} par recherche.`);
  }));
  app.post('/ia/engine/:id/toggle', wrap((req, res) => {
    const id = req.params.id;
    if (!ENGINE_IDS.includes(id)) return res.status(404).send('Moteur inconnu');
    const enabling = !isEngineEnabled(ctx.config.ai, id);
    if (enabling && id !== 'ollama' && req.body?.confirm !== 'on') return back(res, '/ia', `${PRIVACY[id]} Cochez la case de confirmation pour activer ${ENGINE_NAMES[id]}.`, true);
    applyAi(enableEnv(ctx.config.ai, id, enabling));
    const d = ctx.llm.engines[id].detection;
    back(res, '/ia', `${ENGINE_NAMES[id]} ${enabling ? 'activé' : 'désactivé'}.${enabling && d.state !== 'ready' ? ` Il n’est pas encore utilisable : ${d.reason}` : ''}`);
  }));
  app.post('/ia/engine/:id/test', wrap(async (req, res) => {
    const id = req.params.id;
    if (!ENGINE_IDS.includes(id)) return res.status(404).send('Moteur inconnu');
    const e = ctx.llm.engines[id];
    if (!e.available) return back(res, '/ia', `${e.label} : ${e.reason}`, true);
    try {
      const t0 = Date.now();
      const r = await e.call({ system: 'Réponds au format demandé.', parts: [{ type: 'text', text: 'Dis « ok ».' }], text: 'Dis « ok ».', schema: z.object({ reponse: z.string() }), task: 'other' });
      back(res, '/ia', `${e.label} : test réussi en ${Math.round((Date.now() - t0) / 1000)} s (« ${r.reponse} »)${e.kind === 'local' ? '' : ' : un appel de votre quota d’abonnement, pas d’argent'}.`);
    } catch (err) {
      back(res, '/ia', `${e.label} : ${err.message}`, true);
    }
  }));
  // — Fournisseurs : clé d'API (coffre chiffré), modèle, Ollama, connexion / déconnexion des programmes officiels, moteur par défaut
  const engineOr404 = (req, res) => (ENGINE_IDS.includes(req.params.id) ? req.params.id : (res.status(404).send('Moteur inconnu'), null));
  app.post('/ia/refresh', (_req, res) => { applyAi({}, { redetect: true }); back(res, '/ia', 'État des moteurs actualisé.'); });
  app.post('/ia/engine/:id/key', wrap(async (req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    if (!API_IDS.includes(id)) return back(res, '/ia', 'Ce moteur n’utilise pas de clé d’API.', true);
    const key = String(req.body?.key ?? '').trim();
    const values = {};
    if (key) {
      if (key.length < 8 || /\s/.test(key)) return back(res, '/ia', 'Clé invalide (trop courte ou contenant des espaces).', true);
      ctx.llm.keys.set(id, key);
    }
    const model = String(req.body?.model ?? '').trim();
    if (model || req.body?.model !== undefined) values[MODEL_ENV[id]] = model || null;
    if (id === 'custom') {
      const url = String(req.body?.url ?? '').trim();
      if (url) {
        let u;
        try { u = new URL(url); } catch { return back(res, '/ia', 'Adresse invalide (exemple : https://openrouter.ai/api/v1).', true); }
        if (!/^https?:$/.test(u.protocol)) return back(res, '/ia', 'Adresse invalide (http ou https).', true);
        values.AI_CUSTOM_URL = url.replace(/\/$/, '');
      }
      if (req.body?.name !== undefined) values.AI_CUSTOM_NAME = String(req.body.name).trim() || null;
    }
    if (!ctx.llm.keys.has(id) && !API_PROVIDERS[id].keyOptional) return back(res, '/ia', 'Collez une clé d’API pour ce fournisseur.', true);
    if (!isEngineEnabled(ctx.config.ai, id)) {
      if (req.body?.confirm !== 'on') return back(res, '/ia', `${API_PRIVACY(id)} Cochez la case de confirmation pour enregistrer et activer.`, true);
      Object.assign(values, enableEnv(ctx.config.ai, id, true));
    }
    applyAi(values);
    ctx.logger?.log({ source: 'web', action: 'ai.key', result: `${id} : clé enregistrée dans le coffre chiffré` });
    const r = await ctx.llm.engines[id].listModels();
    back(res, '/ia', r.ok ? `${ctx.llm.engines[id].label} : clé acceptée (${r.message}) et enregistrée dans le coffre chiffré.` : `${ctx.llm.engines[id].label} : enregistré, mais ${r.message}.`, !r.ok && !/ne fournit pas/.test(r.message));
  }));
  app.post('/ia/engine/:id/key/delete', wrap((req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    if (!API_IDS.includes(id)) return back(res, '/ia', 'Ce moteur n’utilise pas de clé d’API.', true);
    ctx.llm.keys.delete(id);
    applyAi(enableEnv(ctx.config.ai, id, false));
    back(res, '/ia', `${ctx.llm.engines[id].label} : clé supprimée du coffre et moteur désactivé.`);
  }));
  app.post('/ia/engine/:id/models', wrap(async (req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    const e = ctx.llm.engines[id];
    if (e.listModels) {
      const r = await e.listModels();
      if (r.ok) setUi(ctx.db, 'ai-models', { ...getUi(ctx.db, 'ai-models', {}), [id]: r.models.slice(0, 200) });
      return back(res, '/ia', r.ok ? `${ctx.llm.engines[id].label} : modèles : ${r.models.slice(0, 40).join(', ')}${r.models.length > 40 ? '…' : ''}` : r.message, !r.ok);
    }
    const m = e.detection.models;
    back(res, '/ia', m?.length ? `${ctx.llm.engines[id].label} : modèles installés : ${m.join(', ')}` : e.reason ?? 'Aucun modèle connu.', !m?.length);
  }));
  app.post('/ia/engine/:id/model', wrap((req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    const model = String(req.body?.model ?? '').trim();
    applyAi({ [MODEL_ENV[id]]: model || null });
    back(res, '/ia', `${ctx.llm.engines[id].label} : modèle ${model ? `« ${model} »` : 'par défaut'} enregistré.`);
  }));
  app.post('/ia/ollama', wrap((req, res) => {
    const host = String(req.body?.host ?? '').trim() || 'http://127.0.0.1:11434';
    try { if (!/^https?:$/.test(new URL(host).protocol)) throw new Error(); } catch { return back(res, '/ia', 'Adresse invalide (exemple : http://127.0.0.1:11434).', true); }
    applyAi({ OLLAMA_HOST: host, OLLAMA_MODEL: String(req.body?.model ?? '').trim() || null });
    const e = ctx.llm.engines.ollama;
    back(res, '/ia', e.available ? `Ollama : prêt sur ${host} (modèle ${e.model}).` : `Ollama enregistré (${host}) mais ${e.reason}`, !e.available);
  }));
  app.post('/ia/engine/:id/login', wrap(async (req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    // programme officiel absent : on explique les étapes au lieu d'un échec muet
    if (CLI_PACKAGES[id] && ctx.llm.engines[id].detection.state === 'missing') return back(res, '/ia', installSteps(id).join(' '), true);
    const r = await beginLogin(id);
    if (!r.started) return back(res, '/ia', r.message, !r.already);
    back(res, '/ia', r.url ? `Connexion lancée sur cet ordinateur : terminez-la dans le navigateur (adresse si rien ne s’ouvre : ${r.url}), puis cliquez sur « Actualiser ».` : (r.message ?? 'Connexion lancée : terminez-la dans le navigateur, puis cliquez sur « Actualiser ».'));
  }));
  // un seul clic : installe le programme officiel s'il manque, ouvre la connexion du fournisseur et active l'IA
  app.post('/ia/engine/:id/connect', wrap(async (req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    if (id !== 'ollama' && !CLI_PACKAGES[id]) return back(res, '/ia', 'Ce moteur ne se connecte pas en un clic.', true);
    if (id !== 'ollama' && req.body?.confirm !== 'on') return back(res, '/ia', `${PRIVACY[id]} Confirmez pour connecter ${ENGINE_NAMES[id]}.`, true);
    const enable = () => { if (!isEngineEnabled(ctx.config.ai, id)) applyAi(enableEnv(ctx.config.ai, id, true)); };
    if (id === 'ollama') {
      enable();
      applyAi({}, { redetect: true });
      const e = ctx.llm.engines.ollama;
      return back(res, '/ia', e.detection.state === 'missing' ? `Ollama n’est pas encore prêt : ${e.reason}` : 'Ollama activé.', e.detection.state === 'missing');
    }
    let note = '';
    if (ctx.llm.engines[id].detection.state === 'missing') {
      const r = await install(id);
      if (!r.ok) return back(res, '/ia', r.message, true);
      note = `${r.message} `;
    }
    if (ctx.llm.engines[id].detection.state === 'ready') {
      enable();
      return back(res, '/ia', `${note}${ENGINE_NAMES[id]} est connecté.`);
    }
    const r = await beginLogin(id);
    if (!r.started) return back(res, '/ia', `${note}${r.message}`, !r.already);
    enable();
    back(res, '/ia', `${note}${pending.has(id) ? 'Terminez la connexion dans le nouvel onglet.' : r.message ?? 'Connexion terminée.'}`);
  }));
  app.post('/ia/engine/:id/install', wrap(async (req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    if (!CLI_PACKAGES[id]) return back(res, '/ia', 'Aucun programme à installer pour ce moteur.', true);
    if (req.body?.confirm !== 'on') return back(res, '/ia', `Cochez la case de confirmation : cela exécute « npm install -g ${CLI_PACKAGES[id]} » sur cet ordinateur.`, true);
    const r = await install(id);
    back(res, '/ia', r.ok ? `${r.message} Cliquez maintenant sur « Se connecter (navigateur) ».` : r.message, !r.ok);
  }));
  app.get('/static/logos/:id.svg', (req, res) => {
    const id = String(req.params.id);
    const f = path.join(ROOT, 'assets', 'logos', `${id}.svg`);
    if (!FAMILIES.some((x) => x.id === id) || !fs.existsSync(f)) return res.status(404).send('Logo introuvable');
    res.type('image/svg+xml').send(fs.readFileSync(f));
  });
  app.post('/ia/engine/:id/logout', wrap((req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    const r = (ai.logoutImpl ?? logoutCli)(id, ctx.config.ai, mailing.env ?? process.env);
    applyAi({}, { redetect: true });
    back(res, '/ia', r.message, !r.ok);
  }));
  app.post('/ia/engine/:id/default', wrap((req, res) => {
    const id = engineOr404(req, res);
    if (!id) return;
    if (!isEngineEnabled(ctx.config.ai, id)) {
      if (id !== 'ollama' && req.body?.confirm !== 'on') return back(res, '/ia', `${PRIVACY[id]} Cochez la case de confirmation pour en faire le moteur par défaut (il sera activé).`, true);
      applyAi({ ...enableEnv(ctx.config.ai, id, true), ...defaultEnv(id) });
    } else applyAi(defaultEnv(id));
    back(res, '/ia', `${ENGINE_NAMES[id]} est le moteur par défaut de toutes les tâches (les autres moteurs activés restent en secours).`);
  }));
  app.post('/ia/routes', wrap((req, res) => {
    const values = {};
    for (const g of GROUPS) {
      const v = String(req.body?.[`route_${g}`] ?? 'auto');
      if (![...ENGINE_IDS, 'auto', 'local', ...(['letter', 'interview'].includes(g) ? ['alterne'] : [])].includes(v)) return back(res, '/ia', 'Choix de moteur invalide.', true);
      values[`AI_ROUTE_${g.toUpperCase()}`] = v;
    }
    applyAi(values);
    back(res, '/ia', 'Moteur par tâche enregistré.');
  }));
  // « Quelle IA fait quoi ? » : un choix par type de travail, appliqué à toutes les tâches du groupe (l'ordre automatique par défaut reste inchangé)
  app.post('/ia/jobs', wrap((req, res) => {
    const values = { AI_ENGINE: 'auto', AI_FALLBACK: req.body?.fallback === 'on' ? 'true' : 'false' };
    for (const j of AI_JOBS) {
      const v = String(req.body?.[`job_${j.id}`] ?? 'auto');
      if (![...ENGINE_IDS, 'auto', 'local', ...(j.id === 'redaction' ? ['alterne'] : [])].includes(v)) return back(res, '/ia', 'Choix d’IA invalide.', true);
      const before = { engine: ctx.config.ai.routes[j.groups[0]] ?? 'auto', model: ctx.config.ai.taskModels?.[j.groups[0]] ?? null };
      for (const g of j.groups) values[`AI_ROUTE_${g.toUpperCase()}`] = v;
      if (req.body?.[`model_${j.id}`] === undefined) continue;
      const m = String(req.body[`model_${j.id}`]).trim();
      if (!okModel(m)) return back(res, '/ia', 'Nom de modèle invalide.', true);
      // un modèle appartient à une IA : si vous changez d'IA sans changer le modèle affiché, il ne s'applique plus
      const stale = m && before.model?.model === m && v !== before.engine && v !== before.model.engine;
      const engine = ENGINE_IDS.includes(v) ? v : before.model?.model === m ? before.model.engine : ctx.llm.plan().find((x) => x.group === j.groups[0] && x.engine)?.engine;
      if (m && v !== 'local' && !stale && !engine) return back(res, '/ia', `Choisissez d’abord une IA connectée pour « ${j.label} » avant d’indiquer un modèle.`, true);
      for (const g of j.groups) values[taskModelVar(g)] = m && v !== 'local' && !stale ? `${engine}:${m}` : null;
    }
    applyAi(values);
    back(res, '/ia', 'Choix enregistrés : chaque type de travail utilise l’IA indiquée.');
  }));
  // bascule automatique : si un moteur ne répond pas (ou est indisponible), le suivant de la liste prend le relais
  app.post('/ia/fallback', wrap((req, res) => {
    const on = req.body?.fallback === 'on';
    applyAi({ AI_FALLBACK: on ? 'true' : 'false' });
    back(res, '/ia#bascule', on ? 'Bascule automatique activée : un moteur indisponible laisse la main au suivant.' : 'Bascule automatique désactivée : seul le moteur choisi pour la tâche est essayé.');
  }));
  app.post('/ia/cache/clear', (_req, res) => {
    const n = ctx.llm.cache?.clear?.() ?? 0;
    back(res, '/ia', nb`${n} réponse(s) mémorisée(s) supprimée(s).`);
  });
  return { aiView };
}
