import fs from 'node:fs';
import path from 'node:path';

/**
 * Plafonds par moteur : par exécution (compteur en mémoire) et par jour (compteur dans data/ai-usage.json), plus un espacement minimal
 * entre deux appels (quota par minute). `0` = pas de plafond. Un plafond atteint ne coupe pas le programme : le moteur suivant prend le relais.
 */
export function createUsage({ file = null, caps = {}, today = () => new Date().toISOString().slice(0, 10) } = {}) {
  const run = {};
  let day = { date: today(), counts: {} };
  try {
    if (file) {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (d.date === today()) day = d;
    }
  } catch {
    /* premier lancement */
  }
  const save = () => {
    if (!file) return;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, JSON.stringify(day), { mode: 0o600 });
    } catch {
      /* compteur facultatif */
    }
  };
  const roll = () => {
    if (day.date !== today()) day = { date: today(), counts: {} };
  };
  const last = {};
  return {
    caps,
    perRun: (id) => run[id] ?? 0,
    perDay: (id) => (roll(), day.counts[id] ?? 0),
    /** Raison du blocage, ou null si l'appel est autorisé. */
    blocked(id) {
      roll();
      const c = caps[id] ?? {};
      if (c.perRun && (run[id] ?? 0) >= c.perRun) return `plafond de ${c.perRun} appels par exécution atteint (${c.perRunVar ?? 'plafond'})`;
      if (c.perDay && (day.counts[id] ?? 0) >= c.perDay) return `plafond de ${c.perDay} appels par jour atteint (${c.perDayVar ?? 'plafond'}) : reprise demain`;
      return null;
    },
    record(id) {
      roll();
      run[id] = (run[id] ?? 0) + 1;
      day.counts[id] = (day.counts[id] ?? 0) + 1;
      save();
    },
    /** Attente éventuelle avant un appel (quota par minute). */
    async pace(id, sleep = (ms) => new Promise((r) => setTimeout(r, ms))) {
      const gap = caps[id]?.minGapMs ?? 0;
      if (!gap) return;
      const wait = (last[id] ?? 0) + gap - Date.now();
      last[id] = Math.max(Date.now(), (last[id] ?? 0) + gap);
      if (wait > 0) await sleep(wait);
    },
    newRun() {
      for (const k of Object.keys(run)) delete run[k];
    },
    snapshot: () => ({ run: { ...run }, day: { date: day.date, counts: { ...day.counts } } }),
  };
}
