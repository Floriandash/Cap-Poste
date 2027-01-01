/**
 * Notifications calculées à la volée (aucune table de rappels) : candidatures prêtes à relire, relances proposées en retard (sans urgence), entretiens sous 48 h,
 * tâches échues, nouvelles réponses, statuts à confirmer et messages à rattacher. L'état de lecture est mémorisé par clé (state : ui:notif-state) :
 *  - « lu » : reste affiché, en grisé, sans compter dans la cloche ;
 *  - « ignoré » : masqué.
 * La clé contient la date de l'événement : un rappel ignoré revient si sa date change (nouvelle relance, entretien déplacé).
 */
import { relanceDue, CONTACT_COLUMNS } from './tracking.js';
import { pendingSuggestions, messagesToAttach } from './suggestions.js';
import { messagesToReply } from './mail/reply.js';
import { newsToAsk, quietlyClosed } from './nouvelles.js';
import { reviewQueue } from './sending/queue.js';
import { nb } from './util/accord.js';
import { getUi, setUi } from './ui-state.js';

const STATE = 'notif-state';
const ymd = (d) => d.toISOString().slice(0, 10);

export function computeNotifications(db, now = new Date()) {
  const today = ymd(now);
  const soon = new Date(now.getTime() + 48 * 3600_000).toISOString();
  const out = [];
  // cette fonction s'exécute à CHAQUE page (cloche) : seules les candidatures envoyées ou avec un rendez-vous sont lues, sans le texte des offres
  const rows = db.prepare(`SELECT a.job_id, a.status, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS job_title, a.applied_at, a.response_at, a.interview_at, a.relance_at, a.relance_decision, ${CONTACT_COLUMNS}
    FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.applied_at IS NOT NULL OR a.interview_at IS NOT NULL`).all().map((r) => ({ ...r, due: relanceDue(r, now) }));
  const suggestions = pendingSuggestions(db);
  const toConfirm = new Set(suggestions.map((s) => s.job_id));
  const relanced = new Set();
  for (const s of suggestions) out.push({ key: `suggestion:${s.id}`, kind: 'suggestion', who: s.company, label: s.label, urgent: true, text: `Statut à confirmer : ${s.company ?? '?'} → ${s.label}`, href: '/candidatures?vue=traiter#confirmer', at: s.created_at });
  for (const m of messagesToAttach(db)) out.push({ key: `rattacher:${m.id}`, kind: 'rattacher', who: m.subject || m.from_addr, urgent: false, text: `Message à rattacher : ${m.subject || m.from_addr}`, href: '/candidatures?vue=traiter#rattacher', at: m.received_at ?? m.processed_at });
  // un message qui attend une réponse remplace la simple ligne « Nouvelle réponse » de la même candidature
  const toReply = messagesToReply(db, { at: now });
  const waiting = new Set(toReply.map((m) => m.job_id));
  for (const m of toReply) out.push({ key: `repondre:${m.id}`, kind: 'repondre', who: m.company, category: m.category, urgent: ['INTERVIEW', 'AVAILABILITY', 'OFFER'].includes(m.category), text: `À répondre : ${m.company ?? '?'}`, href: `/reponses/${m.id}`, at: m.received_at });
  // sans signe depuis trois semaines : une seule ligne pour toutes, sans urgence
  const ready = reviewQueue(db);
  if (ready.length) out.push({ key: `relire:${ready.map((r) => r.job_id).sort((a, b) => a - b).join('-').slice(0, 120)}`, kind: 'relire', urgent: false, names: ready.map((r) => r.company), text: nb`${ready.length} candidature(s) prête(s) à relire`, href: '/a-valider', at: ready[0].updated_at });
  const silent = newsToAsk(db, now, { limit: 1 }).total;
  if (silent) out.push({ key: `nouvelles:${silent}`, kind: 'nouvelles', urgent: false, text: `${silent} candidature${silent > 1 ? 's' : ''} sans réponse depuis plus de 3 semaines`, href: '/candidatures?vue=relances', at: today });
  // sorties du suivi toutes seules : annoncées pendant une semaine
  const gone = quietlyClosed(db).filter((r) => r.auto && now - new Date(r.closed_at) < 7 * 86400_000);
  if (gone.length) out.push({ key: `retirees:${gone[0].closed_at.slice(0, 10)}:${gone.length}`, kind: 'retirees', urgent: false, names: gone.map((r) => r.company), text: nb`${gone.length} candidature(s) retirée(s) du suivi`, href: '/candidatures?vue=relances#retirees', at: gone[0].closed_at });
  for (const r of rows) {
    if (r.due) relanced.add(r.job_id);
    const href = `/candidature/${r.job_id}`;
    if (r.due && r.due.slice(0, 10) < today) out.push({ key: `relance:${r.job_id}:${r.due}`, kind: 'relance', who: r.company, urgent: false, text: `Relance en retard : ${r.company ?? '?'} (${r.job_title ?? ''})`, href, at: r.due });
    if (r.interview_at && r.interview_at >= now.toISOString().slice(0, 16) && r.interview_at <= soon) out.push({ key: `entretien:${r.job_id}:${r.interview_at}`, kind: 'entretien', who: r.company, urgent: true, text: `Entretien dans moins de 48 h : ${r.company ?? '?'}`, href, at: r.interview_at });
    if (r.response_at && !toConfirm.has(r.job_id) && !waiting.has(r.job_id)) out.push({ key: `reponse:${r.job_id}:${r.response_at}`, kind: 'reponse', who: r.company, urgent: false, text: `Nouvelle réponse : ${r.company ?? '?'}`, href, at: r.response_at });
  }
  for (const t of db.prepare('SELECT t.id, t.title, t.due_on, t.description, a.job_id FROM tasks t LEFT JOIN applications a ON a.id = t.application_id WHERE t.done_at IS NULL AND t.due_on IS NOT NULL AND t.due_on <= ? ORDER BY t.due_on').all(today)) {
    if (relanced.has(t.job_id) && String(t.description ?? '').startsWith('auto:relance')) continue; // déjà signalée comme relance
    out.push({ key: `tache:${t.id}:${t.due_on}`, kind: 'tache', who: t.title, late: t.due_on < today, urgent: t.due_on < today, text: `Tâche ${t.due_on < today ? 'en retard' : 'du jour'} : ${t.title}`, href: t.job_id ? `/candidature/${t.job_id}?onglet=listes` : '/organisation', at: t.due_on });
  }
  return out.sort((a, b) => Number(b.urgent) - Number(a.urgent) || String(a.at).localeCompare(String(b.at)));
}

const readState = (db) => {
  const s = getUi(db, STATE, {});
  return { read: s.read ?? {}, ignored: s.ignored ?? {} };
};

/** Liste affichée : sans les ignorées ; chaque ligne porte son état (nouvelle ou lue). Enregistre aussi le nettoyage des clés disparues. */
export function notificationsView(db, now = new Date()) {
  const all = computeNotifications(db, now);
  const st = readState(db);
  const keep = (m) => Object.fromEntries(Object.entries(m).filter(([k]) => all.some((n) => n.key === k)));
  const pruned = { read: keep(st.read), ignored: keep(st.ignored) };
  if (JSON.stringify(pruned) !== JSON.stringify(st)) setUi(db, STATE, pruned);
  const items = all.filter((n) => !pruned.ignored[n.key]).map((n) => ({ ...n, read: Boolean(pruned.read[n.key]) }));
  return { items, count: items.filter((n) => !n.read).length, urgentCount: items.filter((n) => !n.read && n.urgent).length, ignoredCount: Object.keys(pruned.ignored).length };
}

const ASKS = { INTERVIEW: 'propose un entretien', AVAILABILITY: 'demande vos disponibilités', OFFER: 'parle d’une embauche', INFO_REQUEST: 'demande une information', POSITIVE: 'a répondu positivement' };
const NOW = ['repondre', 'suggestion', 'entretien', 'relire', 'tache'];
const namesFr = (xs, max = 3) => { const u = [...new Set(xs.filter(Boolean))]; return u.length > max ? `${u.slice(0, max).join(', ')} et ${u.length - max} autre${u.length - max > 1 ? 's' : ''}` : u.join(', '); };

/**
 * Une ligne par sujet, en deux groupes : « maintenant » et « quand vous aurez le temps ». Les relances, les messages à rattacher
 * et plusieurs tâches tiennent chacun en une ligne. @returns {{ now: Line[], later: Line[] }} — Line : { title, sub, at, href, go, keys, read }
 */
export function groupNotifications(items) {
  const lines = [];
  const line = (list, l) => lines.push({ group: NOW.includes(list[0].kind) ? 'now' : 'later', keys: list.map((n) => n.key), read: list.every((n) => n.read), href: list[0].href, ...l });
  const of = (kind) => items.filter((n) => n.kind === kind);
  for (const n of of('repondre')) line([n], { title: `${n.who ?? 'Un recruteur'} ${ASKS[n.category] ?? 'attend une réponse'}`, at: n.at, go: 'Répondre', main: true });
  for (const n of of('entretien')) line([n], { title: `Entretien ${n.who ?? ''}`.trim(), at: n.at, go: 'Préparer' });
  for (const n of of('suggestion')) line([n], { title: `${n.who ?? 'Un message'} : est-ce bien « ${n.label} » ?`, sub: 'D’après un message reçu', go: 'Confirmer' });
  for (const n of of('relire')) line([n], { title: n.text, sub: namesFr(n.names), go: 'Relire' });
  const tasks = of('tache');
  if (tasks.length > 2) line(tasks, { title: `${tasks.length} tâches à faire`, sub: namesFr(tasks.map((t) => t.who)), href: '/organisation', go: 'Voir' });
  else for (const n of tasks) line([n], { title: n.who, sub: n.late ? 'Tâche en retard' : 'Tâche du jour', go: 'Voir' });
  const later = (kind, title, sub, href, go) => { const l = of(kind); if (l.length) line(l, { title: title(l.length), sub: sub(l), href, go }); };
  for (const n of of('reponse')) line([n], { title: `Réponse reçue : ${n.who ?? '?'}`, at: n.at, go: 'Voir' });
  later('relance', (n) => nb`${n} relance(s) à écrire`, (l) => namesFr(l.map((n) => n.who)), '/candidatures?vue=traiter#relancer', 'Voir');
  later('rattacher', (n) => nb`${n} message(s) à rattacher à une candidature`, (l) => namesFr(l.map((n) => n.who), 2), '/candidatures?vue=traiter#rattacher', 'Voir');
  for (const n of of('nouvelles')) line([n], { title: n.text.replace(/ sans réponse.*/, ' sans nouvelles'), sub: 'Envoyées il y a plus de trois semaines', go: 'Faire le point' });
  for (const n of of('retirees')) line([n], { title: n.text, sub: `Sans nouvelles depuis longtemps : ${namesFr(n.names)}`, go: 'Voir' });
  return { now: lines.filter((l) => l.group === 'now'), later: lines.filter((l) => l.group === 'later') };
}

/** Cloche : seulement ce qui presse (non lu, non ignoré). Le reste est dans la page Notifications. */
export const notificationCount = (db, now = new Date()) => notificationsView(db, now).urgentCount;

/** Action sur une ou plusieurs clés (ou toutes les notifications affichées) : 'read' | 'unread' | 'ignore' | 'restore'. */
export function actOnNotifications(db, { keys = [], all = false, action }, now = new Date()) {
  const view = notificationsView(db, now);
  const st = readState(db);
  const targets = all ? (action === 'restore' ? Object.keys(st.ignored) : view.items.map((n) => n.key)) : keys.filter((k) => typeof k === 'string');
  for (const k of targets) {
    if (action === 'read') st.read[k] = true;
    else if (action === 'unread') delete st.read[k];
    else if (action === 'ignore') { st.ignored[k] = true; delete st.read[k]; }
    else if (action === 'restore') delete st.ignored[k];
  }
  setUi(db, STATE, st);
  return targets.length;
}
