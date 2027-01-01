/** OBJECTIF de candidatures : un nombre, par jour ou par semaine, affiché ou non sur l'accueil. Seuls les envois réels comptent. */
const KEY = 'goal';
export const GOAL_MAX = 200;
export const GOAL_PERIODS = { jour: 'par jour', semaine: 'par semaine' };

/** Objectif choisi dans Réglages ; à défaut, l'ancien réglage de la recherche ou DAILY_APPLICATION_GOAL (par jour). */
export function readGoal(db, config) {
  const fallback = { count: config.search?.dailyGoal ?? config.dailyGoal ?? 10, per: 'jour', show: true };
  try {
    const v = JSON.parse(db.prepare('SELECT value FROM app_settings WHERE key = ?').get(KEY)?.value ?? '{}');
    return { count: Number.isInteger(v.count) && v.count > 0 ? v.count : fallback.count, per: GOAL_PERIODS[v.per] ? v.per : fallback.per, show: v.show !== false };
  } catch {
    return fallback;
  }
}

export function saveGoal(db, { count, per, show }) {
  const n = Number(String(count ?? '').trim());
  if (!Number.isInteger(n) || n < 1 || n > GOAL_MAX) throw new Error(`Objectif : un nombre entre 1 et ${GOAL_MAX}.`);
  if (!GOAL_PERIODS[per]) throw new Error('Choisissez « par jour » ou « par semaine ».');
  const value = JSON.stringify({ count: n, per, show: Boolean(show) });
  db.prepare('INSERT INTO app_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at').run(KEY, value, new Date().toISOString());
}

/** Avancement : candidatures envoyées aujourd'hui, ou depuis lundi. */
export function goalProgress(db, config, now = new Date()) {
  const goal = readGoal(db, config);
  const from = new Date(now);
  from.setHours(0, 0, 0, 0);
  if (goal.per === 'semaine') from.setDate(from.getDate() - ((from.getDay() + 6) % 7));
  const done = db.prepare('SELECT COUNT(*) c FROM applications WHERE applied_at IS NOT NULL AND julianday(applied_at) >= julianday(?) AND julianday(applied_at) <= julianday(?)').get(from.toISOString(), now.toISOString()).c;
  return { ...goal, done, left: Math.max(0, goal.count - done) };
}
