#!/usr/bin/env node
/**
 * DÉMARRAGE par double-clic (Cap Poste.command, Cap Poste.bat, Cap Poste.sh) : prépare le dossier, puis ouvre le
 * tableau de bord web dans le navigateur. Rien à taper : tout le reste se fait à l'écran.
 * N'utilise que des modules de Node tant que les dépendances ne sont pas installées.
 */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { openTarget } from '../util/open.js';
import { repairToLatest } from './update.js';
import { ensureShortcut } from './shortcut.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const pkgOf = (root) => JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const WIN = process.platform === 'win32';

/** Fichier .env et dossiers de données (rien n'est écrasé). */
export function ensureFiles(root = ROOT) {
  const created = [];
  const env = path.join(root, '.env');
  if (!fs.existsSync(env)) {
    fs.copyFileSync(path.join(root, '.env.example'), env);
    fs.chmodSync(env, 0o600);
    created.push('.env');
  }
  for (const d of ['data', 'data/cv']) {
    const p = path.join(root, d);
    if (!fs.existsSync(p)) {
      fs.mkdirSync(p, { recursive: true });
      created.push(`${d}/`);
    }
  }
  return created;
}

export const missingDependencies = (root = ROOT) => Object.keys(pkgOf(root).dependencies ?? {}).filter((d) => !fs.existsSync(path.join(root, 'node_modules', d, 'package.json')));

/**
 * Dossier téléchargé en ZIP (sans Git) : on le relie à la version officielle pour que le bouton « Mise à jour » fonctionne.
 * Les fichiers du programme sont alignés sur la version publiée ; data/, .env et les autres fichiers ignorés ne bougent pas.
 */
export function linkToRepository(root = ROOT, { url = pkgOf(root).repository?.url, run = spawnSync } = {}) {
  if (fs.existsSync(path.join(root, '.git'))) return { status: 'already' };
  const git = (...args) => run('git', args, { cwd: root, encoding: 'utf8', timeout: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  if (!url || git('--version').status !== 0) return { status: 'no-git' };
  const steps = [['init', '--quiet'], ['remote', 'add', 'origin', url], ['fetch', '--quiet', 'origin', 'main'], ['checkout', '--quiet', '--force', '-B', 'main', '--track', 'origin/main']];
  for (const s of steps) {
    if (git(...s).status !== 0) {
      fs.rmSync(path.join(root, '.git'), { recursive: true, force: true }); // .git vient d'être créé ici : on repart propre
      return { status: 'failed' };
    }
  }
  return { status: 'linked' };
}

function installDependencies(root, log) {
  if (!missingDependencies(root).length) return true;
  log('Première mise en place : installation des composants (une à deux minutes)…');
  const r = spawnSync(WIN ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: WIN });
  return r.status === 0 && !missingDependencies(root).length;
}

/** Adresse de l'application si elle tourne déjà (autre fenêtre, ou redémarrage après mise à jour). */
export async function alreadyRunning(port, { fetchImpl = fetch, tries = 20 } = {}) {
  for (let p = port; p < port + tries; p += 1) {
    try {
      const r = await fetchImpl(`http://127.0.0.1:${p}/manifest.webmanifest`, { signal: AbortSignal.timeout(700) });
      if (r.ok && (await r.text()).match(/Cap Poste|Candidature/)) return `http://127.0.0.1:${p}`;
    } catch { /* rien à cette adresse */ }
  }
  return null;
}

const runServer = (root) => new Promise((resolve) => {
  const child = spawn(process.execPath, [path.join(root, 'src', 'cli', 'web.js')], { cwd: root, stdio: 'inherit' });
  child.on('close', (code) => resolve(code ?? 0));
  child.on('error', () => resolve(1));
});

async function askRepair() {
  if (!process.stdin.isTTY) return false;
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question('\nL’application n’a pas pu démarrer. Réinstaller proprement la dernière version ? Vos données ne sont pas touchées. (O puis Entrée) ');
  rl.close();
  return /^o/i.test(a.trim());
}

export async function start({ root = ROOT, log = console.log } = {}) {
  if (Number(process.versions.node.split('.')[0]) < 22) {
    log(`Node.js 22 ou plus est nécessaire (version actuelle : ${process.versions.node}). Installez la dernière version depuis https://nodejs.org puis relancez.`);
    openTarget('https://nodejs.org/fr/download');
    process.exitCode = 1;
    return;
  }
  ensureFiles(root);
  const linked = linkToRepository(root);
  if (linked.status === 'no-git') log('Git n’est pas installé : l’application fonctionne, mais le bouton « Mise à jour » demande Git (https://git-scm.com).');
  if (!installDependencies(root, log)) {
    log('L’installation des composants a échoué. Vérifiez la connexion internet, puis relancez.');
    process.exitCode = 1;
    return;
  }
  try {
    const s = ensureShortcut(root);
    if (s.status === 'created') log(`Raccourci prêt : tapez « ${s.name} » dans ${s.newTerminal ? 'un NOUVEAU terminal' : 'un terminal'} pour ouvrir l’application.`);
    if (s.status === 'taken') log(`Le raccourci « ${s.name} » n’a pas été créé : une autre commande porte déjà ce nom (${s.file}).`);
  } catch (e) {
    log(`Le raccourci de terminal n’a pas pu être créé : ${e.message}`);
  }
  const { loadConfig } = await import('../config.js');
  const config = loadConfig();
  const url = await alreadyRunning(config.port);
  if (url) {
    openTarget(url);
    log(`L’application est déjà ouverte : ${url}`);
    return;
  }
  // version vulnérable : mise à jour obligatoire avant d'ouvrir (retour arrière automatique si la nouvelle ne démarre pas)
  try {
    const { applySecurityUpdate } = await import('./securite.js');
    await applySecurityUpdate(root, { dataDir: config.dataDir, dbPath: config.dbPath, log });
    installDependencies(root, log);
  } catch (e) {
    log(`Mise à jour de sécurité impossible : ${e.message}`);
  }
  let code = await runServer(root);
  if (code && (await askRepair())) {
    const r = repairToLatest(root);
    log(r.message);
    if (r.status === 'repaired' && installDependencies(root, log)) code = await runServer(root);
  }
  process.exitCode = code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) start();
