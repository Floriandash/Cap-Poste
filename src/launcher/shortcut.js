/**
 * RACCOURCI de terminal : taper « capposte » (le nom est le champ « raccourci » de package.json) ouvre l'application.
 * Créé au démarrage, retiré par la désinstallation. N'écrase jamais une commande qui ne vient pas d'elle.
 * N'utilise que des modules de Node.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const MARK = 'raccourci de cette application';

export function shortcutName(root) {
  try {
    const name = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).raccourci;
    return /^[a-z]{3,30}$/.test(name ?? '') ? name : null;
  } catch { return null; }
}

const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
const exists = (f) => { try { fs.lstatSync(f); return true; } catch { return false; } };

/** Dossiers où poser la commande, le préféré d'abord. */
function dirsFor({ platform, home, env }) {
  if (platform === 'win32') return [path.join(env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'npm'), path.dirname(process.execPath)];
  return [path.join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'];
}

const fileIn = (dir, name, platform) => path.join(dir, platform === 'win32' ? `${name}.cmd` : name);

function script(root, { platform, home }) {
  if (platform === 'win32') {
    // %USERPROFILE% plutôt que le chemin en clair : un nom d'utilisateur accentué reste lisible par Windows
    const dir = root.startsWith(home + path.sep) ? `%USERPROFILE%${root.slice(home.length)}` : root;
    return `@echo off\r\nrem ${MARK} : ${root}\r\nnode "${dir}${path.sep}src${path.sep}launcher${path.sep}start.js" %*\r\n`;
  }
  const quoted = `'${path.join(root, 'src', 'launcher', 'start.js').replace(/'/g, "'\\''")}'`;
  return `#!/bin/sh\n# ${MARK} : ${root}\nexec node ${quoted} "$@"\n`;
}

/** Ancien raccourci posé par « npm link » (lien cassé ou pointant dans ce dossier) : il peut être remplacé. */
function isOldLink(file, root) {
  try {
    if (!fs.lstatSync(file).isSymbolicLink()) return false;
    if (!fs.existsSync(file)) return /candidature|cap-poste/i.test(fs.readlinkSync(file));
    return fs.realpathSync(file).startsWith(fs.realpathSync(root) + path.sep);
  } catch { return false; }
}

const inPath = (dir, env, platform) => {
  const norm = (d) => (platform === 'win32' ? path.resolve(d).toLowerCase() : path.resolve(d));
  return String(env.PATH ?? env.Path ?? '').split(platform === 'win32' ? ';' : ':').filter(Boolean).some((d) => norm(d) === norm(dir));
};

const writable = (dir) => { try { fs.accessSync(dir, fs.constants.W_OK); return true; } catch { return false; } };

const rcFile = (home, env, platform) => {
  if (/zsh$/.test(env.SHELL ?? '') || (platform === 'darwin' && !/bash$/.test(env.SHELL ?? ''))) return path.join(home, '.zshrc');
  return path.join(home, platform === 'darwin' ? '.bash_profile' : '.bashrc');
};

/** @returns {{status:'created'|'ok'|'taken'|'none', name?:string, file?:string, newTerminal?:boolean}} */
export function ensureShortcut(root, { platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const name = shortcutName(root);
  if (!name) return { status: 'none' };
  const dirs = dirsFor({ platform, home, env });
  const ready = dirs.find((d) => inPath(d, env, platform) && (writable(d) || (!fs.existsSync(d) && d.startsWith(home + path.sep))));
  const dir = ready ?? dirs[0];
  const file = fileIn(dir, name, platform);
  const text = script(root, { platform, home });
  if (read(file) === text) return { status: 'ok', name, file };
  if (platform === 'win32') {
    for (const old of [path.join(dir, name), path.join(dir, `${name}.ps1`)]) if (/node_modules[\\/]candidature-agent/.test(read(old))) fs.rmSync(old, { force: true });
  }
  if (exists(file) && !read(file).includes(MARK) && !isOldLink(file, root) && !/node_modules[\\/]candidature-agent/.test(read(file))) return { status: 'taken', name, file };
  fs.mkdirSync(dir, { recursive: true });
  fs.rmSync(file, { force: true }); // un lien ne doit jamais être écrit « au travers »
  fs.writeFileSync(file, text, { mode: 0o755 });
  if (!ready && platform !== 'win32') {
    const rc = rcFile(home, env, platform);
    if (!read(rc).includes('.local/bin')) fs.appendFileSync(rc, `\nexport PATH="$HOME/.local/bin:$PATH" # ${MARK}\n`);
  }
  return { status: 'created', name, file, newTerminal: !ready };
}

/** Retire le raccourci de CE dossier (celui d'une autre installation reste). */
export function removeShortcut(root, { platform = process.platform, home = os.homedir(), env = process.env } = {}) {
  const name = shortcutName(root);
  if (!name) return [];
  const removed = [];
  for (const dir of dirsFor({ platform, home, env })) {
    const file = fileIn(dir, name, platform);
    const text = read(file);
    if (text.includes(`${MARK} : ${root}\n`) || text.includes(`${MARK} : ${root}\r\n`)) {
      fs.rmSync(file, { force: true });
      removed.push(file);
    }
  }
  const local = path.join(home, '.local', 'bin');
  const others = fs.existsSync(local) && fs.readdirSync(local).some((f) => read(path.join(local, f)).includes(MARK));
  if (removed.length && !others && platform !== 'win32') {
    for (const rc of ['.zshrc', '.bashrc', '.bash_profile'].map((f) => path.join(home, f))) {
      const text = read(rc);
      if (text.includes(`# ${MARK}`)) fs.writeFileSync(rc, text.split('\n').filter((l) => !l.endsWith(`# ${MARK}`)).join('\n'));
    }
  }
  return removed;
}
