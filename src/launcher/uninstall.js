#!/usr/bin/env node
/**
 * DÉSINSTALLATION : node "<dossier>/src/launcher/uninstall.js"   (même commande sur Mac, Linux et Windows)
 * Retire la recherche quotidienne de l'ordinateur (si elle vise ce dossier), met les données de côté, puis supprime le dossier.
 * Options : --tout (aucune copie des données), --oui (ne pose pas de question).
 * N'utilise que des modules de Node : fonctionne même si les composants sont absents ou abîmés.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ROOT, alreadyRunning } from './start.js';
import { removeShortcut } from './shortcut.js';
import { TASK_NAME, MAC_LABEL, LINUX_UNIT, removeTask } from '../search-schedule.js';

const defaultExec = (cmd, args = [], opts = {}) => {
  const r = spawnSync(cmd, args, { encoding: 'utf8', input: opts.input, timeout: 30_000 });
  return { code: r.status ?? 1, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
};

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };

/** Valeur d'une ligne NOM=valeur du fichier .env (sans dépendance). */
const envValue = (root, name) => (read(path.join(root, '.env')).match(new RegExp(`^\\s*${name}\\s*=\\s*(.*?)\\s*$`, 'm'))?.[1] ?? '').replace(/^(["'])(.*)\1$/, '$2');

/** Le dossier est-il bien celui de l'application ? (garde-fou avant toute suppression) */
export function isAppFolder(root, home = os.homedir()) {
  const real = path.resolve(root);
  if (real === path.resolve(home) || real === path.parse(real).root) return false;
  return fs.existsSync(path.join(real, 'src', 'launcher', 'start.js')) && /"name":\s*"(cap-poste|candidature-agent|candidature)"/.test(read(path.join(real, 'package.json')));
}

/** La tâche quotidienne du système lance-t-elle CE dossier ? (une autre installation garde la sienne) */
export function taskPointsHere(root, { platform = process.platform, home = os.homedir(), exec = defaultExec } = {}) {
  const script = path.join(root, 'src', 'cli', 'search.js');
  if (platform === 'win32') return exec('schtasks', ['/Query', '/TN', TASK_NAME, '/XML']).stdout.includes(script);
  if (platform === 'darwin') {
    const xml = read(path.join(home, 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`));
    return xml.includes(script.replace(/&/g, '&amp;'));
  }
  return read(path.join(home, '.config', 'systemd', 'user', `${LINUX_UNIT}.service`)).includes(script)
    || exec('crontab', ['-l']).stdout.includes(script);
}

/** Copie data/ et .env hors du dossier. Renvoie le dossier de la copie, ou null s'il n'y a rien à garder. */
export function saveData(root, { home = os.homedir(), now = new Date() } = {}) {
  const items = ['data', '.env'].filter((i) => fs.existsSync(path.join(root, i)));
  if (!items.length) return null;
  const stamp = now.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  const dest = path.join(home, `${path.basename(root)}-sauvegarde-${stamp}`);
  fs.mkdirSync(dest, { mode: 0o700 });
  for (const i of items) fs.cpSync(path.join(root, i), path.join(dest, i), { recursive: true });
  return dest;
}

const ask = async (question) => {
  if (!process.stdin.isTTY) return '';
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const a = await rl.question(question);
  rl.close();
  return a.trim().toLowerCase();
};

export async function uninstall({ root = ROOT, argv = process.argv.slice(2), home = os.homedir(), platform = process.platform, exec = defaultExec, question = ask, running = alreadyRunning, log = console.log } = {}) {
  const all = argv.includes('--tout');
  if (!isAppFolder(root, home)) { log(`Ce dossier n’est pas reconnu comme l’application, rien n’est supprimé : ${root}`); return { status: 'refused' }; }
  if (await running(Number(envValue(root, 'PORT')) || 3000)) { log('L’application est ouverte. Fermez sa fenêtre, puis relancez la désinstallation.'); return { status: 'running' }; }
  log(`\nDésinstallation de ce dossier : ${root}`);
  log('  - la recherche quotidienne et le raccourci de terminal de cet ordinateur sont retirés ;');
  log(all ? '  - TOUT est supprimé, y compris vos CV, vos candidatures et vos réglages. C’est définitif.' : '  - vos données (data/ et .env) sont copiées à côté, dans votre dossier personnel ;');
  if (!all) log('  - puis le dossier est supprimé.');
  if (!argv.includes('--oui')) {
    const word = all ? 'supprimer' : 'oui';
    if ((await question(`\nPour confirmer, écrivez « ${word} » puis Entrée : `)) !== word) { log('Annulé : rien n’a été modifié.'); return { status: 'cancelled' }; }
  }
  const task = taskPointsHere(root, { platform, home, exec });
  if (task) removeTask({ platform, home, exec });
  const backup = all ? null : saveData(root, { home });
  removeShortcut(root, { platform, home });
  const outside = envValue(root, 'DATA_DIR');
  const external = outside && !path.resolve(root, outside).startsWith(path.resolve(root) + path.sep) ? path.resolve(root, outside) : null;
  process.chdir(home); // on ne peut pas supprimer le dossier où l'on se trouve
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  log('\nDésinstallation terminée.');
  if (backup) log(`Vos données sont ici : ${backup}\n(supprimez ce dossier si vous n’en avez plus besoin)`);
  if (external) log(`Votre dossier de données personnalisé n’a pas été touché : ${external}`);
  log('Pensez à supprimer, s’il y en a : l’icône sur votre téléphone, l’extension du navigateur et le mot de passe d’application de votre messagerie.');
  return { status: 'done', backup, task };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) uninstall();
