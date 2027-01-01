/**
 * Date et heure en heure LOCALE de l'ordinateur. Les horodatages sont stockés en UTC (ISO) : sans conversion, 17 h 43 s'affichait 15 h 43.
 * Utilisé par le web et le terminal.
 */
const YMD = /^(\d{4})-(\d{2})-(\d{2})/;
/** Jour en français : « 3 décembre », avec l'année si ce n'est pas l'année en cours. Prend la partie date telle quelle (aucun décalage de fuseau). */
export const dateFr = (v, { year = false } = {}) => {
  const m = YMD.exec(String(v ?? ''));
  if (!m) return String(v ?? '');
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return Number.isNaN(d.getTime()) ? String(v) : d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', ...(!year && Number(m[1]) === new Date().getFullYear() ? {} : { year: 'numeric' }), timeZone: 'UTC' });
};
/** Jour et heure : « 3 décembre à 14 h 30 ». Un horodatage UTC (fin en Z) est converti en heure locale ; une heure saisie est affichée telle quelle. */
export const momentFr = (v, o) => {
  let s = String(v ?? '');
  if (/T.*Z$/.test(s)) {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) return s;
    const p = (n) => String(n).padStart(2, '0');
    s = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }
  const t = /^\d{4}-\d{2}-\d{2}[T ](\d{2}):(\d{2})/.exec(s);
  return `${dateFr(s, o)}${t ? ` à ${Number(t[1])} h ${t[2]}` : ''}`;
};
export const dateTimeFr = (v) => momentFr(v);
/** Pour un fichier gardé longtemps : l'année est toujours écrite. */
export const stampFr = (v) => momentFr(v, { year: true });
