/** « À TRAITER » : tout ce qui attend un geste de votre part, aux mêmes conditions que l'accueil. Lecture seule. */
import { messagesToReply } from './mail/reply.js';
import { pendingSuggestions, messagesToAttach } from './suggestions.js';
import { reviewQueue } from './sending/queue.js';
import { relancesUntil } from './tracking.js';
import { newsToAsk } from './nouvelles.js';

/** Candidatures validées dont l'envoi reste à finir : résultat incertain, dépôt à faire sur le site, ou aucun envoi programmé. */
function toFinish(db) {
  return db.prepare(`SELECT a.job_id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title, a.status, q.status AS queued
    FROM applications a JOIN job_offers j ON j.id = a.job_id LEFT JOIN send_queue q ON q.id = (SELECT MAX(id) FROM send_queue WHERE application_id = a.id AND status IN ('pending','sending','manual','uncertain'))
    WHERE (a.status = 'APPROVED' AND COALESCE(q.status, '') NOT IN ('pending','sending')) OR q.status = 'uncertain' ORDER BY (q.status = 'uncertain') DESC, a.updated_at DESC`).all();
}

export function todoData(db, now = new Date()) {
  const d = {
    reply: messagesToReply(db), review: reviewQueue(db), finish: toFinish(db), relances: relancesUntil(db, now.toISOString().slice(0, 10), now),
    suggestions: pendingSuggestions(db), attach: messagesToAttach(db), news: newsToAsk(db, now, { limit: 1 }).total,
  };
  // les candidatures sans nouvelles comptent pour une seule chose à faire : une page les regroupe
  return { ...d, count: d.reply.length + d.review.length + d.finish.length + d.relances.length + d.suggestions.length + d.attach.length + (d.news ? 1 : 0) };
}
