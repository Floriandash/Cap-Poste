import fs from 'node:fs';
import path from 'node:path';

/**
 * Messages lisibles quand aucun navigateur ne peut ouvrir le profil de l'application (Outlook Web, LinkedIn).
 * errors : liste « canal : message technique ». Les messages techniques restent visibles en fin de texte.
 */
export function friendlyBrowserError(errors, { product = 'ce service' } = {}) {
  const all = errors.join(' · ');
  if (/ProcessSingleton|already in use|profile is already/i.test(all)) {
    return `Une fenêtre du navigateur utilisée pour ${product} est déjà ouverte (souvent une connexion précédente restée ouverte). Fermez-la, ou quittez Chrome/Edge si la fenêtre y est ouverte, puis réessayez. (Détail : ${errors.find((e) => /ProcessSingleton|already in use|profile is already/i.test(e)) ?? all})`;
  }
  if (errors.every((e) => /not found|n'existe pas|doesn't exist|introuvable|ENOENT/i.test(e))) {
    return `Aucun navigateur compatible trouvé pour ${product}. Installez Google Chrome (recommandé), ou définissez OUTLOOK_WEB_BROWSER_PATH avec le chemin de votre navigateur.`;
  }
  return `Le navigateur n'a pas pu s'ouvrir pour ${product} : ${errors[0] ?? 'raison inconnue'}. Installez Google Chrome, puis réessayez.`;
}

/**
 * Verrou laissé par une session Chrome/Edge qui ne s'est pas fermée proprement (SingletonLock pointe vers « hôte-PID »).
 * Si ce processus n'existe plus, les fichiers de verrou sont retirés : la fenêtre s'ouvre alors normalement, avec la même session.
 * Si le processus existe encore, on ne touche à rien (ouvrir le même profil à deux risquerait de l'abîmer).
 * @returns {{removed:boolean, pid:number|null, alive:boolean}}
 */
export function clearStaleBrowserLock(profileDir, { fsImpl = fs, isAlive = defaultIsAlive } = {}) {
  const lock = path.join(profileDir, 'SingletonLock');
  let target = null;
  try {
    target = fsImpl.readlinkSync(lock);
  } catch {
    return { removed: false, pid: null, alive: false }; // pas de verrou
  }
  const pid = Number(String(target).split('-').pop());
  const alive = Number.isInteger(pid) && pid > 0 && isAlive(pid);
  if (alive) return { removed: false, pid, alive: true };
  for (const f of ['SingletonLock', 'SingletonCookie', 'SingletonSocket']) fsImpl.rmSync(path.join(profileDir, f), { force: true });
  return { removed: true, pid: Number.isInteger(pid) ? pid : null, alive: false };
}
function defaultIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // processus existant mais d'un autre utilisateur
  }
}

/**
 * Dossier de profil à utiliser pour ouvrir la fenêtre. Si le profil est encore tenu par un navigateur vivant, on n'attend pas
 * et on n'exige pas de le fermer : une fenêtre à part s'ouvre sur un second profil dédié (connexion à refaire une fois dedans).
 */
export function browserProfileDir(profileDir, { fsImpl = fs, isAlive = defaultIsAlive } = {}) {
  const r = clearStaleBrowserLock(profileDir, { fsImpl, isAlive });
  const dir = r.alive ? `${profileDir}-fenetre-2` : profileDir;
  fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Erreur de Chrome/Edge : ce profil est déjà ouvert par un autre navigateur (verrou non détecté par l'application). */
export const PROFILE_BUSY = /ProcessSingleton|already in use|profile is already|SingletonLock/i;

/**
 * Ouvre un profil persistant. Si le profil est tenu par un navigateur ouvert (Chrome déjà lancé, verrou non visible pour
 * l'application), on passe à une fenêtre à part sur un profil dédié (« -fenetre-2 », puis « -fenetre-3 ») : la fenêtre s'ouvre
 * toujours, la connexion est à refaire une fois dans ce profil. Les autres erreurs (canal introuvable…) passent au canal suivant.
 * @returns {Promise<{context:object|null, errors:string[]}>}
 */
export async function launchProfile(chromium, profileDir, opts, attempts, { fsImpl = fs } = {}) {
  const errors = [];
  const dirs = [profileDir, `${profileDir}-fenetre-2`, `${profileDir}-fenetre-3`];
  for (const dir of dirs) {
    fsImpl.mkdirSync(dir, { recursive: true, mode: 0o700 });
    let busy = false;
    for (const a of attempts) {
      try {
        return { context: await chromium.launchPersistentContext(dir, { ...opts, ...a }), errors };
      } catch (e) {
        const msg = String(e.message).split('\n')[0];
        errors.push(`${a.channel ?? a.executablePath} : ${msg}`);
        if (PROFILE_BUSY.test(String(e.message))) {
          busy = true;
          break; // ce profil est occupé : inutile d'essayer les autres canaux dessus
        }
      }
    }
    if (!busy) break; // échec pour une autre raison : inutile d'ouvrir une fenêtre à part
  }
  return { context: null, errors };
}
