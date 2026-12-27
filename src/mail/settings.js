import fs from 'node:fs';
import path from 'node:path';

/** Fenêtre de lecture des e-mails (jours). Réglable dans Comptes e-mail ; 30 jours par défaut. */
export const DEFAULT_LOOKBACK_DAYS = 30;
const file = (dataDir) => path.join(dataDir, 'mail-settings.json');

export function lookbackDays(dataDir) {
  try {
    const n = Number(JSON.parse(fs.readFileSync(file(dataDir), 'utf8')).lookbackDays);
    return Number.isInteger(n) && n >= 1 && n <= 90 ? n : DEFAULT_LOOKBACK_DAYS;
  } catch {
    return DEFAULT_LOOKBACK_DAYS;
  }
}

export function saveLookbackDays(dataDir, days) {
  const n = Number(days);
  if (!Number.isInteger(n) || n < 1 || n > 90) throw new Error('Fenêtre de lecture : entier de 1 à 90 jours.');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file(dataDir), JSON.stringify({ lookbackDays: n }, null, 2), { mode: 0o600 });
  return n;
}
