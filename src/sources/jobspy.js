import { nb } from '../util/accord.js';
import { spawn, spawnSync } from 'node:child_process';
import { asyncDetector } from '../llm/detect-async.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { htmlToText } from '../util/text.js';
import { knownContract, detectRemote } from './offer.js';

/**
 * JobSpy (https://github.com/speedyapply/JobSpy, licence MIT) : bibliothèque Python qui interroge Indeed, LinkedIn, HelloWork, Glassdoor…
 * Installation séparée (`pip install -U python-jobspy`, Python 3.10 ou plus) ; source activée par défaut, ignorée tant que JobSpy n'est pas installé.
 * Ces sites interdisent en général la collecte automatisée dans leurs conditions d'utilisation : c'est votre choix et votre responsabilité.
 * Aucune limite ajoutée par ce programme : JobSpy applique les siennes (nombre de résultats par défaut, etc.).
 */
export const JOBSPY_SITES = [['indeed', 'Indeed'], ['hellowork', 'HelloWork'], ['linkedin', 'LinkedIn'], ['glassdoor', 'Glassdoor']];
const BRIDGE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'jobspy_bridge.py');
const sleepDefault = (ms) => new Promise((r) => setTimeout(r, ms));
/** Délai maximal d'attente de la détection de Python/JobSpy avant une recherche (le premier passage peut durer quelques secondes). */
const DETECT_WAIT_MS = 30_000;
/** Résultats demandés par site et par recherche : sans limite pratique (un mois d'offres d'un métier tient largement). Modifiable : Agrégateurs → JobSpy. */
export const JOBSPY_DEFAULT_RESULTS = 500;

/** Python et JobSpy sont-ils installés ? @returns {{state:'ready'|'no-python'|'no-jobspy', python:string, reason:string|null}} */
const detectCache = new Map();
/** Détection mise en cache 2 minutes (elle lance Python en synchrone : sinon chaque affichage du tableau de bord la relançait). */
let asyncMode = false;
/** Serveur web : la détection de Python/JobSpy se fait dans un fil à part (état « checking » le temps du calcul). */
export const setJobspyAsyncDetection = (on) => { asyncMode = Boolean(on); };
/** Python de l'espace dédié à JobSpy (créé par le bouton « Installer JobSpy »), sous data/ : le Python de l'ordinateur n'est pas modifié. */
export const jobspyVenvPython = (dataDir, platform = process.platform) => path.join(dataDir, 'jobspy-venv', ...(platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
const withVenv = (config) => {
  if (config.jobspy?.python || !config.dataDir) return config;
  const venv = jobspyVenvPython(config.dataDir);
  return fs.existsSync(venv) ? { ...config, jobspy: { ...config.jobspy, python: venv } } : config;
};

export function detectJobspy(given, opts = {}) {
  const config = withVenv(given);
  if (opts.spawnSyncImpl) return detectJobspyUncached(config, opts);
  if (asyncMode) return asyncDetector('jobspy')({ python: config.jobspy?.python });
  const key = config.jobspy?.python ?? '';
  const hit = detectCache.get(key);
  if (hit && Date.now() - hit.at < 120_000) return hit.value;
  const value = detectJobspyUncached(config, opts);
  detectCache.set(key, { at: Date.now(), value });
  return value;
}
export const resetJobspyDetection = () => detectCache.clear();

export function detectJobspyUncached(config, { spawnSyncImpl = spawnSync } = {}) {
  const wanted = config.jobspy?.python;
  const candidates = wanted ? [wanted] : process.platform === 'win32' ? ['python', 'py'] : ['python3', 'python'];
  for (const py of candidates) {
    const r = spawnSyncImpl(py, ['-c', 'import sys;print(sys.version_info>=(3,10))'], { encoding: 'utf8', timeout: 15000 });
    if (r.error || r.status !== 0) continue;
    if (!/True/.test(r.stdout)) return { state: 'no-python', python: py, reason: 'Python 3.10 ou plus est requis' };
    const j = spawnSyncImpl(py, ['-c', 'import jobspy'], { encoding: 'utf8', timeout: 30000 });
    return j.status === 0 ? { state: 'ready', python: py, reason: null } : { state: 'no-jobspy', python: py, reason: 'JobSpy n’est pas installé' };
  }
  return { state: 'no-python', python: candidates[0], reason: 'Python introuvable (installez Python 3.10 ou plus)' };
}
export const JOBSPY_INSTALL_HELP = ['Installer Python 3.10 ou plus depuis python.org/downloads (installateur classique).', 'Puis cliquez sur « Installer JobSpy » dans la page Sites d’emploi.'];

const exec = (spawnImpl, cmd, args, timeoutMs) => new Promise((resolve) => {
  let out = '';
  const child = spawnImpl(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  const timer = setTimeout(() => child.kill(), timeoutMs);
  child.stdout?.on('data', (d) => { out += d; });
  child.stderr?.on('data', (d) => { out += d; });
  child.on('error', (e) => { clearTimeout(timer); resolve({ ok: false, out: e.message }); });
  child.on('close', (code) => { clearTimeout(timer); resolve({ ok: code === 0, out }); });
});

/** Installe JobSpy dans data/jobspy-venv, à la demande (bouton confirmé du tableau de bord). */
export async function installJobspy(config, { spawnImpl = spawn, platform = process.platform, timeoutMs = 600_000 } = {}) {
  let python = null;
  for (const py of platform === 'win32' ? ['py', 'python'] : ['python3', 'python']) {
    const r = await exec(spawnImpl, py, ['-c', 'import sys;print(sys.version_info>=(3,10))'], 15_000);
    if (r.ok && /True/.test(r.out)) { python = py; break; }
  }
  if (!python) return { ok: false, message: 'Python 3.10 ou plus est introuvable : installez-le depuis python.org/downloads, puis recliquez sur « Installer JobSpy ».' };
  const venv = jobspyVenvPython(config.dataDir, platform);
  const made = await exec(spawnImpl, python, ['-m', 'venv', path.join(config.dataDir, 'jobspy-venv')], 120_000);
  if (!made.ok) return { ok: false, message: `Préparation impossible : ${made.out.trim().split('\n').pop().slice(0, 200)}` };
  const pip = await exec(spawnImpl, venv, ['-m', 'pip', 'install', '--upgrade', 'python-jobspy'], timeoutMs);
  return pip.ok ? { ok: true, message: 'JobSpy est installé.' } : { ok: false, message: `Installation de JobSpy impossible : ${pip.out.trim().split('\n').pop().slice(0, 200)}` };
}

const money = (j) => (j.min_amount || j.max_amount ? `${[j.min_amount, j.max_amount].filter(Boolean).join(' - ')} ${j.currency ?? ''}${j.interval ? ` / ${j.interval}` : ''}`.trim() : null);

export function mapJobspyOffer(j) {
  const desc = htmlToText(String(j.description ?? '').replace(/\\([-.()+!])/g, '$1'));
  const url = j.job_url_direct || j.job_url;
  return {
    source: 'jobspy',
    sourceId: j.id ? String(j.id) : url,
    url: j.job_url || url,
    title: String(j.title ?? '').replace(/\s+/g, ' ').trim(),
    company: j.company || 'Entreprise non communiquée',
    location: j.location ?? null,
    contractType: knownContract(j.job_type, desc.slice(0, 400)),
    salary: money(j),
    description: desc,
    skills: Array.isArray(j.skills) ? j.skills.map(String) : [],
    remote: j.is_remote === true ? 'télétravail possible' : detectRemote(`${j.title ?? ''} ${desc.slice(0, 500)}`), // texte, jamais un booléen (SQLite ne l'accepte pas)
    publishedAt: j.date_posted ? new Date(j.date_posted).toISOString() : null,
    raw: { via: j.site ?? null, attribution: `JobSpy · ${j.site ?? ''}`.trim(), incomplete: !desc, applyUrl: j.job_url_direct ?? null },
  };
}

/** Lance le pont Python (une requête JSON en entrée, un JSON en sortie). Pas de shell : arguments fixes. */
export function runBridge(python, request, { timeoutMs = 150_000, spawnImpl = spawn, extraEnv = {} } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawnImpl(python, [BRIDGE], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: process.env.HOME, SYSTEMROOT: process.env.SYSTEMROOT, PYTHONIOENCODING: 'utf-8', ...extraEnv } });
    let out = '';
    let err = '';
    const timer = setTimeout(() => (child.kill('SIGKILL'), reject(new Error('JobSpy n’a pas répondu à temps'))), timeoutMs);
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (err += d));
    child.on('error', (e) => (clearTimeout(timer), reject(e)));
    child.on('close', () => {
      clearTimeout(timer);
      try {
        const data = JSON.parse(out);
        if (data.error) reject(new Error(`JobSpy : ${data.error}`));
        else resolve(data.jobs ?? []);
      } catch {
        reject(new Error(`JobSpy : réponse illisible ${err.slice(0, 160)}`.trim()));
      }
    });
    child.stdin.end(JSON.stringify(request));
  });
}

/** Processus Python gardé ouvert : une requête par ligne (JobSpy n'est chargé qu'une fois). Perdu (délai, plantage) → la session se referme. */
export function openSession(python, { timeoutMs = 150_000, spawnImpl = spawn, extraEnv = {} } = {}) {
  const child = spawnImpl(python, [BRIDGE], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env.PATH, HOME: process.env.HOME, SYSTEMROOT: process.env.SYSTEMROOT, PYTHONIOENCODING: 'utf-8', ...extraEnv } });
  let buf = '';
  let err = '';
  let dead = null;
  const waiting = [];
  const fail = (e) => {
    dead ??= e;
    while (waiting.length) waiting.shift().reject(dead);
  };
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i);
      buf = buf.slice(i + 1);
      const w = waiting.shift();
      if (!w) continue;
      clearTimeout(w.timer);
      try {
        const data = JSON.parse(line);
        if (data.error) w.reject(new Error(`JobSpy : ${data.error}`));
        else w.resolve(data.jobs ?? []);
      } catch {
        w.reject(new Error(`JobSpy : réponse illisible ${err.slice(0, 160)}`.trim()));
      }
    }
  });
  child.stderr.on('data', (d) => (err += d));
  child.on('error', (e) => fail(e));
  child.on('close', () => fail(new Error(`JobSpy : processus arrêté ${err.slice(0, 160)}`.trim())));
  return {
    ask(request) {
      if (dead) return Promise.reject(dead);
      return new Promise((resolve, reject) => {
        const w = { resolve, reject, timer: setTimeout(() => (child.kill('SIGKILL'), fail(new Error('JobSpy n’a pas répondu à temps'))), timeoutMs) };
        waiting.push(w);
        child.stdin.write(`${JSON.stringify(request)}\n`);
      });
    },
    close() {
      try { child.stdin.end(); } catch { /* déjà fermé */ }
    },
  };
}

export function createJobspySource(config, { run, detect = detectJobspy, sleep = sleepDefault, open = openSession } = {}) {
  const cfg = config.search.sources?.jobspy ?? {};
  let detection = null;
  // « checking » (détection en cours, serveur web) n'est jamais gardé : sinon la source était sautée à chaque recherche tant qu'elle n'était pas finie
  const state = () => {
    if (!detection || detection.state === 'checking') detection = detect(config);
    return detection;
  };
  // attend la fin de la détection (quelques secondes au plus) avant de lancer les recherches
  const settled = async () => {
    const t0 = Date.now();
    while (state().state === 'checking' && Date.now() - t0 < DETECT_WAIT_MS) await sleep(250);
    return state();
  };
  return {
    name: 'jobspy',
    get enabled() {
      return cfg.enabled === true && ['ready', 'checking'].includes(state().state);
    },
    get disabledReason() {
      if (cfg.enabled !== true) return 'désactivée (option, menu Connecter job API → JobSpy)';
      return state().reason ?? 'JobSpy indisponible';
    },
    async fetch(search, { log } = {}) {
      const st = await settled();
      if (st.state !== 'ready') throw new Error(st.reason ?? 'JobSpy indisponible');
      const python = st.python;
      const sites = (cfg.sites ?? ['indeed', 'hellowork']).filter((s) => JOBSPY_SITES.some(([k]) => k === s));
      const queries = (search.searchKeywords ?? []).slice(0, cfg.maxQueries ?? Infinity); // toutes les recherches, sauf limite choisie par vous
      const out = new Map();
      let failure = null;
      // une tâche = un mot-clé sur UN site : les sites lents (LinkedIn, Glassdoor) ne retardent plus les autres, et 4 tâches tournent en parallèle
      // (une pause réglée par vous impose l'ordre séquentiel)
      const width = cfg.delayMs ? 1 : Math.max(1, Math.min(4, cfg.concurrency ?? 4));
      const tasks = queries.flatMap((q) => sites.map((site) => ({ q, site })));
      const t0 = Date.now();
      let skipped = 0;
      const results = new Array(tasks.length);
      let next = 0;
      const worker = async () => {
        let session = null;
        const exec = (req) => {
          if (run) return run(python, req); // injecté (tests)
          session ??= open(python);
          return session.ask(req).catch((e) => {
            session = null; // session perdue : la suivante repart d'un processus neuf
            throw e;
          });
        };
        while (next < tasks.length) {
          const i = next++;
          const { q, site } = tasks[i];
          // durée maximale de la recherche JobSpy : au-delà, on garde ce qui est déjà trouvé (les premiers mots-clés sont les plus importants)
          if (cfg.budgetSec && Date.now() - t0 > cfg.budgetSec * 1000) {
            skipped++;
            results[i] = null;
            continue;
          }
          if (i && cfg.delayMs) await sleep(cfg.delayMs);
          try {
            results[i] = await exec({ sites: [site], search_term: q, location: search.location?.home ?? '', results_wanted: cfg.resultsWanted || JOBSPY_DEFAULT_RESULTS, hours_old: search.maxAgeHours ?? (search.maxAgeDays ? search.maxAgeDays * 24 : undefined), distance: search.location?.maxDistanceKm });
          } catch (e) {
            failure = e;
            log?.({ source: 'jobspy', action: 'search.query', result: `« ${q} » (${site}) : ${e.message}`, error: e });
            results[i] = null; // une recherche en échec n'empêche pas les autres
          }
        }
        session?.close();
      };
      await Promise.all(Array.from({ length: Math.min(width, tasks.length) }, worker));
      queries.forEach((q) => {
        let n = 0;
        tasks.forEach((t, i) => {
          if (t.q !== q || !results[i]) return;
          n += results[i].length;
          for (const j of results[i]) out.set(j.job_url || j.id, j);
        });
        log?.({ source: 'jobspy', action: 'search.query', result: `${n} offres pour « ${q} » (${sites.join(', ')})` });
      });
      if (skipped) log?.({ source: 'jobspy', action: 'search.budget', result: nb`durée maximale atteinte (${cfg.budgetSec} s) : ${skipped} recherche(s) non lancée(s) sur ${tasks.length}` });
      if (!out.size && failure) throw failure;
      return [...out.values()].map(mapJobspyOffer).filter((o) => o.url && o.title);
    },
  };
}
