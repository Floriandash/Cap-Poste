import fs from 'node:fs';
import path from 'node:path';
import { now } from './db/index.js';

/**
 * Journalise chaque action : date, source, offre, action, résultat, erreur.
 * Écrit dans la table action_log ET dans data/logs/agent-AAAA-MM-JJ.jsonl.
 */
export function createLogger(db, { logDir, echo = true } = {}) {
  const insert = db.prepare('INSERT INTO action_log (ts, source, offer, action, result, error) VALUES (?,?,?,?,?,?)');
  function log({ source = null, offer = null, action, result = 'ok', error = null }) {
    const ts = now();
    const err = error ? String(error.message || error) : null;
    insert.run(ts, source, offer, action, result, err);
    if (logDir) {
      try {
        fs.mkdirSync(logDir, { recursive: true });
        fs.appendFileSync(path.join(logDir, `agent-${ts.slice(0, 10)}.jsonl`), JSON.stringify({ ts, source, offer, action, result, error: err }) + '\n');
      } catch { /* la journalisation ne doit jamais faire échouer une action */ }
    }
    if (echo) {
      const tag = err ? '✗' : '·';
      console.log(`${tag} [${action}] ${source ? source + ' ' : ''}${offer ? '«' + offer + '» ' : ''}${result}${err ? ' — ' + err : ''}`);
    }
  }
  return { log };
}
