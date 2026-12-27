/** Routes « Mode avancé » : diagnostic du système, configuration avancée (.env hors secrets), contrôle de santé à la demande. */
import { nb } from '../util/accord.js';
import path from 'node:path';
import { runHealthCheck, lastHealth, healthMode, saveHealthMode, HEALTH_MODES } from '../health.js';
import { diagnose } from '../diagnostic.js';
import { metricsSummary } from '../metrics.js';
import { VARS, isSecret, readEnv, setEnvValues } from '../envfile.js';
import { ROOT, buildConfig } from '../config.js';
import { createLlm } from '../llm/client.js';
import * as V from './views.js';

export function registerMaintenanceRoutes(app, { ctx, db, config, csrf, send, back, wrap, flash, mailing = {}, ai = {} }) {
  // — Diagnostic du système (page Diagnostic), à la demande ; l'appel réel au moteur IA est facultatif
  let diag = { state: 'idle', lines: [], at: null, aiCall: false };
  app.get('/diagnostic', (_req, res) => send(res, V.diagnosticPage({ diag, health: lastHealth(ctx), healthMode: healthMode(config.dataDir), healthModes: HEALTH_MODES, measures: metricsSummary(db), csrf, ...flash(_req) })));
  app.post('/diagnostic/automatique', wrap((req, res) => {
    try {
      const m = saveHealthMode(config.dataDir, String(req.body?.mode ?? ''));
      ctx.healthWatch?.reload?.();
      back(res, '/diagnostic', m === 'never' ? 'Aucun contrôle automatique : vérifications uniquement à la demande.' : m === 'daily' ? 'Contrôle automatique une fois par jour.' : 'Contrôle automatique à chaque démarrage.');
    } catch (e) {
      back(res, '/diagnostic', e.message, true);
    }
  }));
  app.post('/diagnostic/lancer', wrap((req, res) => {
    if (diag.state === 'running') return back(res, '/diagnostic', 'Un diagnostic est déjà en cours.', true);
    const aiCall = req.body?.ia === 'on';
    const job = { state: 'running', lines: [], at: new Date().toISOString(), aiCall };
    diag = job;
    const push = (kind) => (text, hint) => job.lines.push({ kind, text, hint: hint ?? null });
    diagnose(ctx, { section: (t) => job.lines.push({ kind: 'section', text: t }), ok: push('ok'), ko: push('ko'), na: push('na') }, { aiCall })
      .catch((e) => job.lines.push({ kind: 'ko', text: `Diagnostic interrompu : ${e.message}` }))
      .finally(() => { job.state = 'done'; });
    back(res, '/diagnostic', 'Diagnostic lancé.');
  }));
  // — Configuration avancée : les variables du fichier .env hors secrets et hors chemins de programmes (qui restent à éditer à la main)
  const CONFIG_GROUPS = [['claude', 'Intelligence artificielle'], ['email', 'E-mails et notifications'], ['security', 'Sécurité et envoi automatique'], ['advanced', 'Avancé']];
  // ce qui se règle ailleurs (IA, Réglages, Comptes, heure de la recherche) n'est pas dupliqué ici ; le haut de page ne garde que quelques réglages courants
  const CONFIG_HIDDEN = new Set(['AI_LEVEL', 'AI_ENGINE', 'AI_MODE', 'AI_FALLBACK', 'AI_EXCLUDE', 'AI_API_ENABLED', 'AI_ROUTE_ANALYSIS', 'AI_ROUTE_LETTER', 'AI_ROUTE_REPLY', 'AI_ROUTE_INTERVIEW', 'AI_ROUTE_PROFILE', 'SCHEDULE_CRON', 'SCHEDULE_TZ']);
  const CONFIG_BASIC = ['NOTIFY_EMAIL', 'CANDIDATE_EMAIL', 'SCORE_GOOD', 'SCORE_REVIEW'];
  const editableVar = (v) => CONFIG_GROUPS.some(([g]) => g === v.group) && !CONFIG_HIDDEN.has(v.key) && !isSecret(v.key) && !/_(BIN|PATH)$|^JOBSPY_PYTHON$|^DATA_DIR$/.test(v.key);
  const configEnv = () => ({ ...readEnv(mailing.envFile ?? path.join(ROOT, '.env')) });
  app.get('/configuration', (req, res) => {
    const basic = CONFIG_BASIC.map((k) => VARS.find((v) => v.key === k)).filter((v) => v && editableVar(v));
    const groups = CONFIG_GROUPS.map(([g, label]) => ({ id: g, label, vars: VARS.filter((v) => v.group === g && editableVar(v) && !CONFIG_BASIC.includes(v.key)) }));
    send(res, V.configurationPage({ basic, groups, values: configEnv(), csrf, ...flash(req) }));
  });
  app.post('/configuration', wrap((req, res) => {
    const cur = configEnv();
    const values = {};
    for (const v of VARS.filter(editableVar)) {
      if (!(`v_${v.key}` in (req.body ?? {})) && v.type !== 'bool') continue;
      let raw = v.type === 'bool' ? (req.body?.[`v_${v.key}`] === 'on' ? 'true' : 'false') : String(req.body?.[`v_${v.key}`] ?? '').trim();
      if (/[\r\n]/.test(raw) || raw.length > 300) return back(res, '/configuration', `Valeur invalide pour « ${v.label} ».`, true);
      if (v.type === 'number' && raw !== '' && !/^\d+$/.test(raw)) return back(res, '/configuration', `« ${v.label} » : un nombre entier est attendu.`, true);
      if (v.type === 'choice' && raw !== '' && !v.choices.some(([k]) => k === raw)) return back(res, '/configuration', `« ${v.label} » : choix inconnu.`, true);
      const before = cur[v.key] ?? '';
      if (v.type === 'bool' && before === '' && raw === (v.def ?? 'false')) continue; // inchangé : on ne réécrit pas la valeur par défaut
      if (raw === before || (raw === '' && before === '')) continue;
      values[v.key] = raw === '' ? null : raw;
    }
    if (!Object.keys(values).length) return back(res, '/configuration', 'Aucun changement.');
    setEnvValues(mailing.envFile ?? path.join(ROOT, '.env'), values, { template: path.join(ROOT, '.env.example') });
    const env = mailing.env ?? process.env;
    for (const [k, v] of Object.entries(values)) { if (v === null) delete env[k]; else env[k] = String(v); }
    const fresh = buildConfig(env);
    Object.assign(ctx.config, fresh, { search: ctx.config.search, searchPaths: ctx.config.searchPaths });
    if (Object.keys(values).some((k) => /^(AI_|CLAUDE_|CODEX_|GEMINI_|OLLAMA_)/.test(k))) ctx.llm = createLlm(ctx.config, { env, asyncDetect: Boolean(ctx.asyncDetect), ...(ai.llmOptions ?? {}) });
    ctx.logger?.log({ source: 'web', action: 'config.save', result: `réglages modifiés : ${Object.keys(values).join(', ')}` });
    back(res, '/configuration', nb`${Object.keys(values).length} réglage(s) enregistré(s) dans .env.`);
  }));
  // contrôle de santé à la demande (IA + agrégateurs) : requêtes légères, aucune donnée modifiée
  app.post('/sante/verifier', wrap(async (req, res) => {
    const r = await runHealthCheck(ctx, ctx.healthDeps ?? {});
    back(res, ({ diagnostic: '/diagnostic' })[String(req.body?.ret)] ?? '/agregateurs', r.worst === 'ok' ? 'Contrôle terminé : tout répond.' : 'Contrôle terminé : voir le détail ci-dessous.', r.worst === 'error');
  }));
  // flux RSS / Atom déclarés par vous (enregistrés dans data/search.local.json)
}
