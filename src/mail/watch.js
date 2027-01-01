import { checkInbox } from './inbox.js';
import { mailSources } from './tracking.js';

/**
 * Relève la messagerie EN ARRIÈRE-PLAN pendant que l'interface tourne : une fois peu après le lancement, puis toutes les 30 minutes.
 * Lecture seule. Sans compte connecté, ne fait rien. Une seule vérification à la fois. Les erreurs sont journalisées, jamais bloquantes.
 */
export function startMailWatch(ctx, { check = checkInbox, firstDelayMs = 5000, everyMs = 30 * 60_000 } = {}) {
  let running = false;
  const run = async () => {
    if (running) return null;
    if (!mailSources(ctx).any) return null;
    running = true;
    try {
      const r = await check(ctx);
      ctx.db.prepare("INSERT INTO state (key, value) VALUES ('mail_last_check', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(new Date().toISOString());
      return r;
    } catch (e) {
      ctx.logger?.log({ source: 'inbox', action: 'inbox.watch', result: 'échec de la vérification en arrière-plan', error: e });
      return null;
    } finally {
      running = false;
    }
  };
  const first = setTimeout(run, firstDelayMs);
  const every = setInterval(run, everyMs);
  first.unref?.();
  every.unref?.();
  return { runNow: run, stop: () => { clearTimeout(first); clearInterval(every); } };
}
