import { nb } from '../util/accord.js';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const git = (root, args, { timeout = 30000 } = {}) =>
  execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (root, args, opts) => {
  try {
    return git(root, args, opts);
  } catch {
    return null;
  }
};

/** Fichiers suivis modifiés localement (les simples changements de droits d'exécution sont ignorés). */
export function changedFiles(root) {
  const out = tryGit(root, ['-c', 'core.fileMode=false', 'status', '--porcelain', '--untracked-files=no']);
  return out ? out.split('\n').map((l) => l.replace(/^\s*\S{1,2}\s+/, '').trim().replace(/^"|"$/g, '')).filter(Boolean) : [];
}

/** Fichiers générés par npm : leur modification locale est sans importance et peut être abandonnée sans risque. */
export const GENERATED = new Set(['package-lock.json']);

/** Abandonne les modifications locales de fichiers précis (git checkout). À n'appeler qu'après confirmation. */
export function discardChanges(root, files) {
  if (!files.length) return;
  git(root, ['checkout', '--', ...files]);
}

/**
 * GitHub ne garde qu'un commit, remplacé à chaque publication. Cette référence locale retient la version publiée que vous avez,
 * pour ne pas la prendre ensuite pour une modification de votre part.
 */
export const PUBLISHED = 'refs/capposte/publiee';
const remember = (root) => tryGit(root, ['update-ref', PUBLISHED, 'HEAD']);

/** Où en est la copie locale par rapport à GitHub ? (fetch facultatif, jamais de modification du code) */
export function repoStatus(root, { fetch = true, timeout = 15000 } = {}) {
  if (tryGit(root, ['rev-parse', '--is-inside-work-tree']) !== 'true') return { state: 'not-git' };
  const branch = tryGit(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  let upstream = tryGit(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (!upstream) return { state: 'no-upstream', branch };
  let retargeted = null;
  if (fetch) {
    // avant de regarder GitHub : la version en place vient-elle de là ?
    if (spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', 'HEAD', '@{u}']).status === 0) remember(root);
    try {
      git(root, ['fetch', '--quiet', '--prune'], { timeout });
    } catch (e) {
      return { state: 'offline', branch, upstream, error: String(e.message).split('\n')[0] };
    }
    // branche suivie renommée ou supprimée sur GitHub (ex. passage à « main ») : on suit la branche par défaut, si elle prolonge la vôtre
    if (!tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${upstream}`])) {
      retargeted = followDefaultBranch(root, upstream, { timeout });
      if (!retargeted) return { state: 'no-upstream', branch, gone: upstream };
      upstream = retargeted;
    }
  }
  let [ahead, behind] = (tryGit(root, ['rev-list', '--left-right', '--count', 'HEAD...@{u}']) ?? '0\t0').split(/\s+/).map(Number);
  // « en avance » seulement parce que l'historique a été remplacé : aucun commit à vous
  if (ahead > 0 && tryGit(root, ['rev-parse', 'HEAD']) === tryGit(root, ['rev-parse', '--verify', '--quiet', PUBLISHED])) ahead = 0;
  const dirtyFiles = changedFiles(root);
  const dirty = dirtyFiles.length > 0;
  return { state: 'ok', branch, upstream, ahead, behind, dirty, dirtyFiles, head: tryGit(root, ['rev-parse', '--short', 'HEAD']), ...(retargeted ? { retargeted } : {}) };
}

/**
 * La branche suivie n'existe plus sur GitHub : si la branche par défaut du dépôt (ex. « main ») contient votre version,
 * votre copie la suit désormais (git branch --set-upstream-to). Sinon rien n'est changé.
 * @returns {string|null} la nouvelle branche suivie (origin/main…)
 */
export function followDefaultBranch(root, gone, { timeout = 15000 } = {}) {
  const remote = String(gone).split('/')[0] || 'origin';
  const head = tryGit(root, ['ls-remote', '--symref', remote, 'HEAD'], { timeout });
  const m = head?.match(/^ref: refs\/heads\/(\S+)\s+HEAD/m);
  if (!m) return null;
  const target = `${remote}/${m[1]}`;
  if (!tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${target}`])) tryGit(root, ['fetch', '--quiet', remote, m[1]], { timeout });
  if (!tryGit(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${target}`])) return null;
  // votre version doit être dans l'historique de la nouvelle branche (sinon ce n'est pas un simple renommage)
  if (spawnSync('git', ['-C', root, 'merge-base', '--is-ancestor', 'HEAD', target]).status !== 0) return null;
  if (tryGit(root, ['branch', `--set-upstream-to=${target}`]) === null) return null;
  return target;
}

/**
 * MET À JOUR le programme avec la version de GitHub — sans jamais se bloquer sur vos modifications locales :
 *  - vos modifications des fichiers du programme sont mises de côté d'abord (git stash) et vos commits locaux gardés dans une branche
 *    de sauvegarde (candidature-sauvegarde-AAAAMMJJHHMM) : rien n'est perdu ;
 *  - `package-lock.json` (réécrit par npm) est simplement remis à l'état d'origine ;
 *  - le programme est remplacé par la version de GitHub, puis les dépendances sont réinstallées si elles ont changé ;
 *  - `.env`, `data/` (CV, base, jetons, session Outlook Web) et tout fichier ignoré par Git ne sont JAMAIS touchés.
 * `force` (réparation) : remplace et réinstalle même si la version est déjà la dernière.
 */
function syncToUpstream(root, { log, install, verify, test, now, force }) {
  const st = repoStatus(root);
  if (st.state === 'not-git') return { status: 'not-git', message: 'Ce dossier n’est pas un dépôt Git : réinstallez avec « git clone » (voir README).' };
  if (st.state === 'no-upstream' && st.gone) return { status: 'no-upstream', message: `La branche suivie « ${st.gone} » n’existe plus sur GitHub et la branche par défaut ne prolonge pas votre version : cliquez sur « Réinstaller proprement » (page Mise à jour).` };
  if (st.state === 'no-upstream') return { status: 'no-upstream', message: `La branche « ${st.branch} » ne suit aucune branche GitHub : « git branch --set-upstream-to=origin/${st.branch} ».` };
  if (st.state === 'offline') return { status: 'offline', message: `GitHub injoignable (${st.error}). Réessayez avec une connexion.` };
  if (!force && st.behind === 0) return { status: 'up-to-date', message: `Déjà à jour (${st.branch} @ ${st.head}).`, ahead: st.ahead };

  const stamp = now().toISOString().replace(/[-:T]/g, '').slice(0, 12);
  const backups = {};
  const files = st.dirtyFiles ?? [];
  const generated = files.filter((f) => GENERATED.has(f));
  const mine = files.filter((f) => !GENERATED.has(f));
  if (generated.length) {
    discardChanges(root, generated);
    log(`Fichier généré par npm remis à l'état d'origine : ${generated.join(', ')}`);
  }
  if (mine.length) {
    git(root, ['stash', 'push', '-m', `candidature-sauvegarde-${stamp}`]);
    backups.stash = `candidature-sauvegarde-${stamp}`;
    log(`Vos modifications (${mine.join(', ')}) sont mises de côté : « git stash list » pour les retrouver.`);
  }
  if (st.ahead > 0) {
    backups.branch = `candidature-sauvegarde-${stamp}`;
    git(root, ['branch', backups.branch, 'HEAD']);
    log(`Vos commits locaux sont conservés dans la branche « ${backups.branch} ».`);
  }
  const before = git(root, ['rev-parse', 'HEAD']);
  const news = st.behind > 0 ? git(root, ['log', '--format=  • %s', 'HEAD..@{u}']) : '';
  if (st.behind > 0) log(nb`Mise à jour : ${st.behind} nouveauté(s) sur ${st.upstream}\n${news}`);
  try {
    git(root, ['reset', '--hard', '@{u}']);
    remember(root);
  } catch (e) {
    return { status: 'merge-failed', backups, message: `La mise à jour a échoué (${String(e.stderr ?? e.message).split('\n').find((l) => l.trim()) ?? 'erreur Git'}). Vos modifications sont sauvegardées ; essayez « git status ».` };
  }
  const after = git(root, ['rev-parse', 'HEAD']);
  const changed = before === after ? [] : git(root, ['diff', '--name-only', before, after]).split('\n');
  const depsChanged = force || changed.some((f) => f === 'package.json' || f === 'package-lock.json');
  if (depsChanged) {
    log('Dépendances : npm install…');
    const r = install(root);
    if (!r.ok) return { status: 'install-failed', backups, message: 'Le programme est à jour, mais « npm install » a échoué : relancez-le à la main dans le dossier du projet.', changed };
  }
  let tests = null;
  if (verify) {
    log('Vérification (npm test)…');
    tests = test(root);
  }
  const saved = backups.stash || backups.branch ? ' Vos modifications sont sauvegardées (git stash list / git branch).' : '';
  const head = tryGit(root, ['rev-parse', '--short', 'HEAD']);
  return force
    ? { status: 'repaired', backups, head, changed, tests, message: `Programme réinstallé proprement (${st.upstream} @ ${head}).${saved}` }
    : { status: 'updated', backups, head, changed, tests, message: `Mis à jour (${st.behind} nouveauté${st.behind > 1 ? 's' : ''}).${depsChanged ? ' Dépendances réinstallées.' : ''}${saved}` };
}

export function runUpdate(root, { log = console.log, install = defaultInstall, verify = false, test = defaultTest, now = () => new Date() } = {}) {
  return syncToUpstream(root, { log, install, verify, test, now, force: false });
}

/** RÉPARATION : comme la mise à jour, mais remplace et réinstalle même si la version est déjà la dernière. */
export function repairToLatest(root, { log = console.log, install = defaultInstall, now = () => new Date() } = {}) {
  return syncToUpstream(root, { log, install, verify: false, test: defaultTest, now, force: true });
}

export function defaultInstall(root) {
  const win = process.platform === 'win32'; // sous Windows, npm est un fichier .cmd : il lui faut un interpréteur
  const r = spawnSync(win ? 'npm.cmd' : 'npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: win });
  return { ok: r.status === 0 };
}
export function defaultTest(root) {
  const r = spawnSync('npm', ['test'], { cwd: root, stdio: 'inherit' });
  return { ok: r.status === 0 };
}

/** Version annoncée par package.json sur la branche suivie (ou null). */
export function incomingVersion(root) {
  try {
    return JSON.parse(git(root, ['show', '@{u}:package.json'])).version ?? null;
  } catch {
    return null;
  }
}

/** Liste lisible des nouveautés à venir (sujets de commits). */
export function incomingChanges(root, max = 20) {
  const out = tryGit(root, ['log', `--max-count=${max}`, '--format=%s', 'HEAD..@{u}']);
  return out ? out.split('\n').filter(Boolean) : [];
}

export function currentVersion(root) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
  } catch {
    return null;
  }
}

/**
 * État de mise à jour pour le tableau de bord : { current, state: 'latest'|'available'|'unknown', behind, incoming }.
 * Une vérification réseau au plus par jour (cache), sauf `force`. Ne modifie jamais le code.
 */
/** Commit installé (HEAD). Le cache de vérification est lié à ce commit : après une mise à jour, il n'est plus valable. */
export function headOf(root) {
  return tryGit(root, ['rev-parse', 'HEAD']) ?? null;
}

export function updateInfo(root, { dataDir = path.join(root, 'data'), now = Date.now(), env = process.env, maxAgeHours = 24, force = false, status = repoStatus } = {}) {
  const current = currentVersion(root);
  if (env.CANDIDATURE_NO_UPDATE_CHECK && !force) return { current, state: 'unknown', behind: 0, incoming: null };
  const cache = path.join(dataDir, '.update-check.json');
  let c = null;
  try {
    c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  } catch {
    /* pas de cache */
  }
  const head = headOf(root);
  // cache fait sur un autre commit (mise à jour installée depuis) : on revérifie, sinon « disponible » reste affiché à tort
  const stale = Boolean(c && head && c.head !== head);
  if (force || !c || stale || now - c.checkedAt > maxAgeHours * 3600 * 1000) {
    const st = status(root, { fetch: true, timeout: force ? 15000 : 4000 });
    c = st.state === 'ok' ? { checkedAt: now, behind: st.behind, incoming: st.behind ? incomingVersion(root) : null, ok: true, head } : { checkedAt: now, behind: 0, incoming: null, ok: false, head };
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(cache, JSON.stringify(c));
    } catch {
      /* lecture seule */
    }
  }
  return { current, state: !c.ok && c.ok !== undefined ? 'unknown' : c.behind > 0 ? 'available' : 'latest', behind: c.behind, incoming: c.incoming ?? null };
}

/**
 * Rappel discret (jamais de mise à jour automatique) : au plus une vérification toutes les 24 h.
 * Désactivable avec CANDIDATURE_NO_UPDATE_CHECK=1.
 */
export function updateNotice(root, { dataDir = path.join(root, 'data'), now = Date.now(), env = process.env, maxAgeHours = 24, status = repoStatus } = {}) {
  if (env.CANDIDATURE_NO_UPDATE_CHECK) return null;
  const cache = path.join(dataDir, '.update-check.json');
  let c = null;
  try {
    c = JSON.parse(fs.readFileSync(cache, 'utf8'));
  } catch {
    /* pas de cache */
  }
  const head = headOf(root);
  const stale = Boolean(c && head && c.head !== head);
  if (!c || stale || now - c.checkedAt > maxAgeHours * 3600 * 1000) {
    const st = status(root, { fetch: true, timeout: 4000 });
    c = { checkedAt: now, behind: st.state === 'ok' ? st.behind : 0, head };
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      fs.writeFileSync(cache, JSON.stringify(c));
    } catch {
      /* lecture seule : tant pis */
    }
  }
  return c.behind > 0 ? `Mise à jour disponible (${c.behind} nouveauté${c.behind > 1 ? 's' : ''}) : ouvrez la page Mise à jour` : null;
}
