/**
 * Les réglages livrés (config/search.json) sont neutres : une ville par défaut, aucun métier. Une installation déjà utilisée
 * qui s'appuyait sur les anciens réglages livrés les garde : au premier lancement après la mise à jour, ce qu'elle n'avait
 * pas enregistré elle-même est recopié dans son fichier local, depuis la version précédente du programme (ORIG_HEAD).
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const previousVersion = (root) => execFileSync('git', ['-C', root, 'show', 'ORIG_HEAD:config/search.json'], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });

/** @returns {boolean} vrai si des réglages ont été recopiés. Ne remplace jamais un réglage enregistré, ne bloque jamais le démarrage. */
export function keepPreviousSearch({ root, dbPath, localPath, read = previousVersion }) {
  try {
    if (!fs.existsSync(dbPath)) return false; // installation neuve : rien à conserver
    const local = fs.existsSync(localPath) ? JSON.parse(fs.readFileSync(localPath, 'utf8')) : {};
    if (local.targets && local.location?.home && local.location?.places) return false;
    const old = JSON.parse(read(root));
    if (!old.targets?.length) return false; // la version précédente était déjà neutre
    const next = { ...local, targets: local.targets ?? old.targets, location: { ...old.location, ...local.location } };
    fs.mkdirSync(path.dirname(localPath), { recursive: true });
    fs.writeFileSync(localPath, JSON.stringify(next, null, 2), { mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}
