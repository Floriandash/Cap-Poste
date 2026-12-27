/**
 * COCKPIT (accueil) : ce qui se passe et ce qu'il y a à faire, en quelques requêtes SQL ciblées.
 * Rien n'est écrit, aucune IA, et la description des offres n'est jamais lue ici : le coût ne dépend pas du nombre d'offres enregistrées.
 */
import { newsToAsk, BY_ITSELF } from './nouvelles.js';
import { relancesUntil } from './tracking.js';
import { eventLabel } from './suivi-data.js';
import { pendingSuggestions, messagesToAttach } from './suggestions.js';
import { messagesToReply } from './mail/reply.js';
import { STATUTS } from './statuts.js';

const ymd = (d) => d.toISOString().slice(0, 10);
const plus = (d, n) => ymd(new Date(d.getTime() + n * 86400_000));
/** Date et heure locales « AAAA-MM-JJTHH:MM », comparables aux rendez-vous saisis (sans fuseau). */
const localStamp = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
const NAMES = 'a.id AS app_id, a.job_id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title';
const FROM = 'FROM applications a JOIN job_offers j ON j.id = a.job_id';

/** Nombre de candidatures par statut ; « À examiner » ne compte que les offres au-dessus du seuil choisi dans les réglages. */
export function pipeline(db, config) {
  const n = Object.fromEntries(db.prepare("SELECT status, COUNT(*) c FROM applications WHERE status <> 'DISCOVERED' GROUP BY status").all().map((r) => [r.status, r.c]));
  n.DISCOVERED = db.prepare("SELECT COUNT(*) c FROM applications WHERE status = 'DISCOVERED' AND COALESCE(match_score, 0) >= ?").get(config.scoreReview ?? 0).c;
  const stages = STATUTS.map((s) => ({ ...s, count: n[s.code] ?? 0 }));
  const followed = stages.filter((s) => s.code !== 'DISCOVERED').reduce((t, s) => t + s.count, 0);
  return { stages, followed };
}

/** Dernières activités : étapes du suivi et messages reçus, les plus récents d'abord (les créations automatiques d'offres sont exclues). */
export function recentActivity(db, limit = 7) {
  const ev = db.prepare(`SELECT e.at, e.kind, e.from_status, e.to_status, e.detail, ${NAMES} FROM app_events e JOIN applications a ON a.id = e.application_id JOIN job_offers j ON j.id = a.job_id
    WHERE e.kind IN ('status','correction','appel','entretien','relance','suggestion','brouillon') AND COALESCE(e.to_status, '') NOT IN ('REVIEW','DISCOVERED') AND COALESCE(e.detail, '') <> ? ORDER BY e.at DESC, e.id DESC LIMIT ?`).all(BY_ITSELF, limit).map((r) => ({ ...r, label: eventLabel(r) }));
  const mails = db.prepare(`SELECT COALESCE(m.received_at, m.processed_at) AS at, m.subject AS detail, ${NAMES} FROM email_events m JOIN applications a ON a.id = m.application_id JOIN job_offers j ON j.id = a.job_id
    WHERE m.direction = 'in' ORDER BY COALESCE(m.received_at, m.processed_at) DESC LIMIT ?`).all(limit).map((r) => ({ ...r, kind: 'message', label: 'Message reçu' }));
  return [...ev, ...mails].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

/** Tâches ouvertes à échéance proche (ou prioritaires sans date). Les relances automatiques ont déjà leur bloc : elles ne sont pas répétées. */
function dueTasks(db, today, soon, limit) {
  const where = "t.done_at IS NULL AND COALESCE(t.description, '') NOT LIKE 'auto:relance%' AND ((t.due_on IS NOT NULL AND t.due_on <= ?) OR (t.due_on IS NULL AND t.priority = 'high'))";
  return {
    items: db.prepare(`SELECT t.id, t.title, t.due_on, t.priority, a.job_id FROM tasks t LEFT JOIN applications a ON a.id = t.application_id WHERE ${where} ORDER BY (t.due_on IS NULL), t.due_on, t.priority = 'high' DESC, t.id LIMIT ?`).all(soon, limit).map((t) => ({ ...t, late: Boolean(t.due_on && t.due_on < today), today: t.due_on === today })),
    total: db.prepare(`SELECT COUNT(*) c FROM tasks t WHERE ${where}`).get(soon).c,
  };
}

/** Ce qui attend une décision de votre part, du plus urgent au moins urgent. Une ligne par type, jamais une longue liste. */
function interventions(db) {
  const out = [];
  const add = (items, o) => items.length && out.push({ count: items.length, names: [...new Set(items.map((x) => x.company ?? x.from_name ?? x.from_addr).filter(Boolean))].slice(0, 3), ...o });
  const by = (sql, ...a) => db.prepare(`SELECT ${NAMES} ${FROM} WHERE ${sql} ORDER BY a.updated_at DESC LIMIT 50`).all(...a);
  add(by("EXISTS (SELECT 1 FROM send_queue q WHERE q.application_id = a.id AND q.status = 'uncertain')"), { key: 'incertain', tone: 'bad', one: 'envoi au résultat incertain', many: 'envois au résultat incertain', action: 'Vérifier', href: '/a-valider' });
  const reply = messagesToReply(db);
  add(reply, { key: 'repondre', tone: 'warn', one: 'message de recruteur attend votre réponse', many: 'messages de recruteurs attendent votre réponse', action: 'Répondre', href: reply.length === 1 ? `/reponses/${reply[0].id}` : '/candidatures?vue=traiter#repondre' });
  const sugg = pendingSuggestions(db);
  add(sugg, { key: 'suggestion', tone: 'warn', one: 'changement de statut à confirmer', many: 'changements de statut à confirmer', action: 'Confirmer', href: '/candidatures?vue=traiter#confirmer' });
  add(messagesToAttach(db), { key: 'rattacher', tone: 'warn', one: 'message à rattacher à une candidature', many: 'messages à rattacher', action: 'Rattacher', href: '/candidatures?vue=traiter#rattacher' });
  const approved = by("a.status = 'APPROVED'");
  add(approved, { key: 'envoyer', tone: 'info', one: 'candidature validée à envoyer', many: 'candidatures validées à envoyer', action: 'Envoyer', href: approved.length === 1 ? `/offer/${approved[0].job_id}/apply` : '/a-valider' });
  add(by("a.status = 'READY'"), { key: 'relire', tone: 'info', one: 'dossier prêt à relire', many: 'dossiers prêts à relire', action: 'Relire', href: '/a-valider' });
  return out;
}

/** Toutes les données de l'accueil. */
export function cockpitData(db, config, now = new Date()) {
  const today = ymd(now);
  const news = newsToAsk(db, now, { limit: 1000 });
  const relances = relancesUntil(db, today, now); // sans signe depuis trois semaines : « Avez-vous des nouvelles ? » la remplace
  return {
    today,
    pipeline: pipeline(db, config),
    interventions: interventions(db),
    interviews: db.prepare(`SELECT ${NAMES}, a.interview_at, a.interview_place ${FROM} WHERE (a.interview_at IS NOT NULL AND a.interview_at >= ? AND a.status NOT IN ('REJECTED','CLOSED')) OR (a.status = 'INTERVIEW' AND a.interview_at IS NULL) ORDER BY (a.interview_at IS NULL), a.interview_at LIMIT 5`).all(localStamp(now).slice(0, 10)),
    news,
    relances: { items: relances.slice(0, 5), total: relances.length },
    tasks: dueTasks(db, today, plus(now, 7), 6),
    activity: recentActivity(db),
  };
}
