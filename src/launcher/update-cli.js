import { runUpdate, repairToLatest, updateInfo } from './update.js';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Exécuté dans un PROCESSUS À PART par le tableau de bord web (le serveur reste réactif pendant « npm install »).
 * Usage : node update-cli.js <update|repair|check>. Écrit le déroulé sur la sortie, puis une dernière ligne « RESULT {json} ».
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const [kind, commit] = process.argv.slice(2);
const log = (m) => console.log(m);
let result;
try {
  // « check » : vérification de mise à jour (git fetch) dans ce processus, résultat écrit dans le cache data/.update-check.json
  if (kind === 'check') {
    const info = updateInfo(root, { dataDir: commit || path.join(root, 'data'), env: {}, force: true });
    console.log(`RESULT ${JSON.stringify({ status: 'checked', ...info })}`);
    process.exit(0);
  }
  result = kind === 'repair' ? repairToLatest(root, { log }) : runUpdate(root, { log });
} catch (e) {
  result = { status: 'error', message: `La mise à jour a échoué : ${String(e.message).split('\n')[0]}` };
}
console.log(`RESULT ${JSON.stringify(result)}`);
