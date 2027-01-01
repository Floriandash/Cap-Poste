/**
 * MISE À JOUR DE SÉCURITÉ obligatoire. Le projet publie dans securite.json la plus ancienne version encore sûre. Au lancement,
 * une version plus ancienne est mise à jour sans rien demander : la base est copiée avant, et si la nouvelle version ne démarre pas,
 * on revient à la précédente. Les autres nouveautés restent proposées avec un clic.
 * Jamais sur une copie que vous avez modifiée, ni sans connexion.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoStatus, runUpdate, defaultInstall, GENERATED, PUBLISHED } from './update.js';

const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 60_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const numbers = (v) => String(v).split('.').map((n) => Number.parseInt(n, 10) || 0);
export function olderThan(version, minimum) {
  const [a, b] = [numbers(version), numbers(minimum)];
  for (let i = 0; i < 3; i += 1) if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0);
  return false;
}

/** Copie cohérente de la base (ou null s'il n'y en a pas encore). */
async function copyDatabase(dbPath, dest) {
  if (!fs.existsSync(dbPath)) return null;
  const { default: Database } = await import('better-sqlite3');
  const db = new Database(dbPath);
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    await db.backup(dest);
    return dest;
  } finally {
    db.close();
  }
}

/**
 * @returns {Promise<{status: 'skipped'|'not-needed'|'manual'|'failed-before'|'failed'|'updated'|'rolled-back'}>}
 */
export async function applySecurityUpdate(root, { dataDir, dbPath, log = console.log, env = process.env, install = defaultInstall, selfcheck, now = () => new Date() } = {}) {
  if (env.CANDIDATURE_NO_UPDATE_CHECK) return { status: 'skipped' };
  const st = repoStatus(root, { timeout: 8000 });
  if (st.state !== 'ok' || !st.behind) return { status: 'skipped' };
  let minimum;
  let target;
  try {
    minimum = JSON.parse(git(root, 'show', '@{u}:securite.json')).version;
    target = git(root, 'rev-parse', '@{u}');
  } catch {
    return { status: 'not-needed' };
  }
  const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  if (!minimum || !olderThan(current, minimum)) return { status: 'not-needed' };

  log(`\nMise à jour de sécurité : votre version ${current} n’est plus sûre (il faut au moins la ${minimum}).`);
  if (st.ahead > 0 || (st.dirtyFiles ?? []).some((f) => !GENERATED.has(f))) {
    log('Vous avez modifié le programme : il n’est pas touché. Mettez-le à jour depuis la page « Mise à jour ».');
    return { status: 'manual' };
  }
  const memo = path.join(dataDir, '.securite-echec.json');
  try {
    if (JSON.parse(fs.readFileSync(memo, 'utf8')).target === target) {
      log('Cette mise à jour n’a pas démarré la dernière fois : nouvel essai dès qu’une correction sera publiée.');
      return { status: 'failed-before' };
    }
  } catch { /* aucun échec connu */ }

  // chargé avant la mise à jour : c'est la version en cours qui contrôle la nouvelle
  const check = selfcheck ?? (await import('./web-update.js').then((m) => (r) => m.defaultSelfcheck(r, { timeoutMs: 60_000 })));
  const stamp = now().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  let copy;
  try {
    copy = await copyDatabase(dbPath, path.join(dataDir, 'backups', `avant-securite-${stamp}.db`));
  } catch (e) {
    log(`Copie de vos données impossible (${e.message.split('\n')[0]}) : rien n’a été modifié.`);
    return { status: 'failed' };
  }

  const before = git(root, 'rev-parse', 'HEAD');
  const r = runUpdate(root, { log, install });
  if (r.status === 'updated') {
    const ok = await check(root);
    if (ok.ok) {
      log('Mise à jour de sécurité installée.');
      return { status: 'updated' };
    }
    log('La nouvelle version ne démarre pas.');
  } else if (r.status !== 'install-failed') {
    log(r.message);
    return { status: 'failed' };
  } else {
    log(r.message);
  }

  // retour à la version précédente, programme et base
  git(root, 'reset', '--hard', before);
  git(root, 'update-ref', PUBLISHED, before); // toujours la version publiée, pas une modification à vous
  install(root);
  if (copy) {
    for (const suffix of ['-wal', '-shm']) fs.rmSync(`${dbPath}${suffix}`, { force: true });
    fs.copyFileSync(copy, dbPath);
  }
  // échec d'installation : souvent la connexion, on réessaiera ; échec de démarrage : on attend une correction
  if (r.status === 'updated') fs.writeFileSync(memo, JSON.stringify({ target }));
  log('Version précédente remise en place, vos données avec.');
  return { status: 'rolled-back' };
}
