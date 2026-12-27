import { spawn } from 'node:child_process';

/** Commande du système qui ouvre une adresse ou un fichier avec le programme habituel. */
export function openCommand(target, platform = process.platform) {
  if (platform === 'darwin') return ['open', [target]];
  if (platform === 'win32') return ['cmd', ['/c', 'start', '""', target]];
  return ['xdg-open', [target]];
}

/** Ouvre une page dans le navigateur ; jamais bloquant, jamais d'erreur remontée. */
export function openTarget(target) {
  const [cmd, args] = openCommand(target);
  try {
    const child = spawn(cmd, args, { stdio: 'ignore', detached: true });
    child.on('error', () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}
