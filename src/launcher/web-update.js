import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoStatus, incomingChanges, incomingVersion, currentVersion, headOf } from './update.js';
import { exportBackup } from '../maintenance/backup.js';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), 'update-cli.js');
const LAST = (dataDir) => path.join(dataDir, '.update-last.json');

/**
 * MISE À JOUR depuis le tableau de bord web — sauvegarde, vérification, puis redémarrage :
 *  - uniquement ce qui est suivi par Git ; `.env`, `data/` (CV, base, jetons) ne sont jamais touchés ;
 *  - sauvegarde de vos données (ZIP dans data/backups) AVANT toute modification ;
 *  - refusée pendant une recherche ou une autre mise à jour ; jamais lancée sans confirmation explicite ;
 *  - le déroulé s'exécute dans un processus séparé (le serveur reste réactif) ;
 *  - pas de retour à une ancienne version : une mise à jour est une correction, l'ancien programme n'est pas forcément compatible ;
 *  - le programme en mémoire reste l'ancien jusqu'au redémarrage : l'interface le dit clairement.
 */
const WEB_CLI = path.join(path.dirname(CLI), '..', 'cli', 'web.js');

/**
 * VÉRIFICATION RAPIDE du démarrage de la nouvelle version : `web.js --selfcheck` charge tout le programme et ouvre la base,
 * puis s'arrête sans écouter de port (environ une seconde). Le serveur actuel n'est remplacé que si elle réussit.
 */
export function defaultSelfcheck(root, { spawnImpl = spawn, timeoutMs = 20_000 } = {}) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    let out = '';
    let settled = false;
    const done = (r) => { if (!settled) { settled = true; resolve({ ...r, ms: Date.now() - t0 }); } };
    let child;
    try {
      child = spawnImpl(process.execPath, [WEB_CLI, '--selfcheck'], { cwd: root, env: { ...process.env, CANDIDATURE_NO_UPDATE_CHECK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      return done({ ok: false, error: e.message });
    }
    const timer = setTimeout(() => { try { child.kill(); } catch { /* déjà arrêté */ } done({ ok: false, error: 'délai dépassé (20 s)' }); }, timeoutMs);
    timer.unref?.();
    child.stdout?.on('data', (d) => { out += String(d); });
    child.stderr?.on('data', (d) => { out += String(d); });
    child.on('error', (e) => done({ ok: false, error: e.message }));
    child.on('close', (code) => { clearTimeout(timer); done(code === 0 && /SELFCHECK OK/.test(out) ? { ok: true } : { ok: false, error: out.trim().split('\n').slice(-3).join(' | ') || `code ${code}` }); });
  });
}

export function createUpdateManager(ctx, { root = path.resolve(path.dirname(CLI), '..', '..'), spawnImpl = spawn, statusImpl = repoStatus, busy = () => false, restart = null, selfcheck = (r) => defaultSelfcheck(r), restartDelayMs = 1500, now = () => new Date() } = {}) {
  const dataDir = ctx.config.dataDir;
  let job = { state: 'idle', kind: null, log: [], result: null };

  const readLast = () => {
    try {
      return JSON.parse(fs.readFileSync(LAST(dataDir), 'utf8'));
    } catch {
      return null;
    }
  };
  const writeLast = (v) => {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(LAST(dataDir), JSON.stringify(v));
    } catch { /* facultatif */ }
  };

  function status({ fetch = false } = {}) {
    const st = statusImpl(root, { fetch });
    const last = readLast();
    return {
      git: st,
      version: currentVersion(root),
      incomingVersion: st.state === 'ok' && st.behind > 0 ? incomingVersion(root) : null,
      changes: st.state === 'ok' && st.behind > 0 ? incomingChanges(root) : [],
      last,
      canRestart: Boolean(restart),
      job: { state: job.state, kind: job.kind, log: job.log.slice(-60), result: job.result, phase: job.phase ?? null },
    };
  }

  /** Lance la mise à jour (`update`) ou la réinstallation propre (`repair`), en un clic (sauvegarde des données faite avant). Retourne { ok, error? }. */
  function start(kind) {
    if (!['update', 'repair'].includes(kind)) return { ok: false, error: 'Action inconnue.' };
    if (job.state === 'running') return { ok: false, error: 'Une mise à jour est déjà en cours.' };
    if (busy()) return { ok: false, error: 'Une recherche est en cours : attendez sa fin avant de mettre à jour.' };
    const st = statusImpl(root, { fetch: kind === 'update' });
    if (st.state !== 'ok') {
      const why = { 'not-git': 'ce dossier n’est pas un dépôt Git', 'no-upstream': 'la branche ne suit aucune branche GitHub', offline: 'GitHub est injoignable (hors ligne ?)' }[st.state] ?? st.state;
      return { ok: false, error: `Impossible : ${why}.` };
    }
    if (kind === 'update' && st.behind === 0) return { ok: false, error: 'Déjà à jour : rien à installer.' };
    // 1) sauvegarde de vos données, avant toute modification ; si elle échoue, on n'y touche pas
    const stamp = now().toISOString().replace(/[-:T]/g, '').slice(0, 12);
    let backupFile = null;
    try {
      const dir = path.join(dataDir, 'backups');
      fs.mkdirSync(dir, { recursive: true });
      backupFile = path.join(dir, `avant-maj-${stamp}.zip`);
      fs.writeFileSync(backupFile, exportBackup(ctx.db, ctx.config));
    } catch (e) {
      return { ok: false, error: `Sauvegarde préalable impossible (${String(e.message).split('\n')[0]}) : mise à jour annulée, rien n'a été modifié.` };
    }
    job = { state: 'running', kind, log: [`Sauvegarde de vos données : ${path.basename(backupFile)}`], result: null, phase: null };
    const before = st.head;
    const child = spawnImpl(process.execPath, [CLI, kind], { cwd: root, env: { ...process.env, CANDIDATURE_NO_UPDATE_CHECK: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    let buf = '';
    const onData = (d) => {
      buf += String(d);
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const l of lines) if (l.trim() && !l.startsWith('RESULT ')) job.log.push(l.trim());
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    let result = null;
    child.stdout?.on('data', (d) => {
      const m = String(d).match(/^RESULT (.*)$/m);
      if (m) {
        try { result = JSON.parse(m[1]); } catch { /* ignoré */ }
      }
    });
    child.on('error', (e) => {
      job.state = 'done';
      job.result = { status: 'error', message: `Impossible de lancer la mise à jour : ${e.message}` };
    });
    child.on('close', (code) => {
      job.state = 'done';
      job.result = result ?? { status: 'error', message: `La mise à jour s'est arrêtée (code ${code}) : voir le déroulé.` };
      job.result.backupFile = backupFile ? path.basename(backupFile) : null;
      if (['updated', 'repaired'].includes(job.result.status)) writeLast({ before, at: now().toISOString(), status: job.result.status, backupFile: job.result.backupFile });
      ctx.logger?.log({ source: 'web', action: 'update.run', result: `${kind} : ${job.result.status}` });
      // nouvelle version installée : vérification rapide du démarrage, puis redémarrage AUTOMATIQUE (jamais pendant une recherche)
      if (['updated', 'repaired'].includes(job.result.status)) afterInstall();
    });
    return { ok: true };
  }

  /** Vérifie que la nouvelle version démarre ; si oui et qu'un redémarrage est possible, relance l'application toute seule. */
  async function afterInstall() {
    job.phase = 'selfcheck';
    let check;
    try {
      check = await selfcheck(root);
    } catch (e) {
      check = { ok: false, error: e.message };
    }
    job.result.selfcheck = check;
    if (!check.ok) {
      job.phase = 'selfcheck-failed';
      job.result.message = `${job.result.message} Mais la nouvelle version ne démarre pas correctement (${check.error}) : l'application actuelle reste active. Utilisez « Réinstaller proprement ».`;
      ctx.logger?.log({ source: 'web', action: 'update.selfcheck', result: `échec : ${check.error}` });
      return;
    }
    ctx.logger?.log({ source: 'web', action: 'update.selfcheck', result: `réussie en ${check.ms ?? '?'} ms` });
    if (!restart) { job.phase = 'restart-manual'; return; }
    job.phase = 'restarting';
    const go = () => { if (busy()) return setTimeout(go, Math.min(2000, Math.max(50, restartDelayMs))).unref?.(); restart(); };
    setTimeout(go, restartDelayMs).unref?.();
  }

  return { status, start, restart: () => (restart ? (restart(), true) : false) };
}

/** État de mise à jour d'après le CACHE seulement (aucun réseau, aucun processus) : lu à chaque page pour la pastille de l'en-tête. */
const headCache = new Map();
export function cachedUpdateInfo(root, dataDir) {
  const current = currentVersion(root);
  try {
    const c = JSON.parse(fs.readFileSync(path.join(dataDir, '.update-check.json'), 'utf8'));
    if (c.ok === false) return { current, state: 'unknown', behind: 0 };
    // vérification faite sur un autre commit (mise à jour installée depuis) : on ne dit rien tant qu'elle n'est pas refaite
    if (!headCache.has(root)) headCache.set(root, headOf(root));
    if (c.head && headCache.get(root) && c.head !== headCache.get(root)) return { current, state: 'unknown', behind: 0 };
    return { current, state: c.behind > 0 ? 'available' : 'latest', behind: c.behind ?? 0, incoming: c.incoming ?? null, checkedAt: c.checkedAt };
  } catch {
    return { current, state: 'unknown', behind: 0 };
  }
}

/**
 * Vérification des mises à jour en arrière-plan : au démarrage si le cache a plus de 24 h (ou n'existe pas), puis toutes les 24 h,
 * dans un processus séparé (le serveur n'attend jamais le réseau). Désactivée par CANDIDATURE_NO_UPDATE_CHECK.
 */
export function startUpdateWatch(ctx, { root = path.resolve(path.dirname(CLI), '..', '..'), spawnImpl = spawn, firstDelayMs = 3000, dayMs = 24 * 3600_000, maxAgeMs = 2 * 3600_000, touchGapMs = 10 * 60_000, env = process.env, now = () => Date.now() } = {}) {
  if (env.CANDIDATURE_NO_UPDATE_CHECK) return { checkNow: async () => null, touch() {}, stop() {} };
  const file = path.join(ctx.config.dataDir, '.update-check.json');
  let running = null;
  const checkNow = () => {
    if (running) return running;
    running = new Promise((resolve) => {
      let out = '';
      let child;
      try {
        child = spawnImpl(process.execPath, [CLI, 'check', ctx.config.dataDir], { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        return resolve(null);
      }
      child.stdout?.on('data', (d) => { out += String(d); });
      child.on('error', () => resolve(null));
      child.on('close', () => {
        try { resolve(JSON.parse(out.match(/^RESULT (.*)$/m)?.[1])); } catch { resolve(null); }
      });
    }).finally(() => { running = null; });
    return running;
  };
  const stale = () => {
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      return !c.checkedAt || now() - c.checkedAt > maxAgeMs;
    } catch {
      return true;
    }
  };
  // « actualiser la page » suffit à voir une nouvelle version : au plus une vérification toutes les `touchGapMs` (10 min), lancée
  // en arrière-plan dans un processus séparé — la page n'attend jamais le réseau (la pastille se met à jour à l'actualisation suivante)
  let lastTouch = 0;
  const touch = () => {
    if (running || now() - lastTouch < touchGapMs) return;
    try {
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (c.checkedAt && now() - c.checkedAt < touchGapMs) { lastTouch = now(); return; }
    } catch { /* pas de cache : on vérifie */ }
    lastTouch = now();
    checkNow();
  };
  const first = setTimeout(() => { if (stale()) checkNow(); }, firstDelayMs);
  const every = setInterval(() => { if (stale()) checkNow(); }, Math.min(dayMs, 3600_000));
  first.unref?.();
  every.unref?.();
  return { checkNow, touch, stop: () => { clearTimeout(first); clearInterval(every); } };
}
