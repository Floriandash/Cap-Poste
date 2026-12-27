import { loadConfig, ensureDirs, applyProfileEmailFallback } from '../config.js';
import { openDb } from '../db/index.js';
import { createLogger } from '../logger.js';
import { createLlm } from '../llm/client.js';
import { createMailer } from '../mail/index.js';
import { loadProfile } from '../profile/build.js';

/** Contexte commun des commandes : config, base, journal, IA. */
export function boot({ echo = true } = {}) {
  const config = loadConfig();
  ensureDirs(config);
  const db = openDb(config.dbPath);
  const logger = createLogger(db, { logDir: config.logDir, echo });
  // adresse non configurée : on reprend celle du CV (même adresse que celle demandée pour les notifications)
  applyProfileEmailFallback(config, loadProfile(db));
  const llm = createLlm(config);
  const mailer = createMailer(config);
  return { config, db, logger, llm, mailer };
}

export function run(main) {
  main().catch((e) => {
    console.error(`\nErreur : ${e.message}`);
    if (process.env.DEBUG) console.error(e.stack);
    process.exit(1);
  });
}
