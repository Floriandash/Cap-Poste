import fs from 'node:fs';
import path from 'node:path';

/**
 * Journal de l'usage de l'IA (un enregistrement par appel réussi, en erreur ou servi par le cache) : JSON Lines dans data/.
 * Aucun contenu d'offre ni de CV n'y est écrit : seulement la date, le moteur, le modèle, la tâche, les jetons annoncés et le résultat.
 * Lecture tolérante : une ligne illisible est ignorée. Écriture facultative : une erreur de disque n'arrête jamais l'application.
 */
export function createUsageLog(file, { now = () => new Date() } = {}) {
  return {
    record(entry) {
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
        fs.appendFileSync(file, `${JSON.stringify({ at: now().toISOString(), ...entry })}\n`, { mode: 0o600 });
      } catch {
        /* journal facultatif */
      }
    },
    /** Résumé des `days` derniers jours : totaux, par moteur, par tâche, aujourd'hui. */
    summary({ days = 30 } = {}) {
      let lines = [];
      try {
        lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
      } catch {
        /* pas encore d'appel */
      }
      const since = now().getTime() - days * 86400_000;
      const today = now().toISOString().slice(0, 10);
      const out = { days, total: 0, ok: 0, errors: 0, cached: 0, today: 0, byEngine: {}, byTask: {}, byModel: {}, tokensIn: 0, tokensOut: 0, costUsd: 0, requests: 0 };
      const bump = (map, key, ok, entry) => {
        const e = (map[key] ??= { calls: 0, errors: 0, cached: 0, tokensIn: 0, tokensOut: 0, costUsd: 0 });
        e.calls++;
        if (!ok) e.errors++;
        e.tokensIn += entry.in ?? 0;
        e.tokensOut += entry.out ?? 0;
        e.costUsd += entry.cost ?? 0;
      };
      for (const line of lines) {
        let e;
        try {
          e = JSON.parse(line);
        } catch {
          continue;
        }
        if (Date.parse(e.at) < since) continue;
        out.total++;
        if (e.cached) out.cached++;
        else if (e.ok) out.ok++;
        else out.errors++;
        if (String(e.at).slice(0, 10) === today) out.today++;
        bump(out.byEngine, e.engine ?? 'inconnu', e.ok !== false, e);
        bump(out.byTask, e.task ?? 'autre', e.ok !== false, e);
        if (!e.cached) {
          bump(out.byModel, `${e.engine ?? 'inconnu'}/${e.model ?? 'modèle non précisé'}`, e.ok !== false, e);
          out.requests += e.requests ?? 1;
          out.tokensIn += e.in ?? 0;
          out.tokensOut += e.out ?? 0;
          out.costUsd += e.cost ?? 0;
        }
        if (e.cached) out.byEngine[e.engine ?? 'inconnu'].cached++;
      }
      return out;
    },
  };
}
