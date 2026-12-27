/** Recherche globale : offres, entreprises, candidatures, notes, contacts et tâches. Requêtes paramétrées, lecture seule. */
const like = (q) => `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const LIMIT = 15;

export function globalSearch(db, query) {
  const q = String(query ?? '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const empty = { q, offers: [], applications: [], notes: [], contacts: [], tasks: [], total: 0 };
  if (q.length < 2) return empty;
  const p = like(q);
  const offers = db.prepare(`SELECT j.id, j.title, j.company, j.location, j.contract_type, j.published_at, j.discovered_at, a.status, a.match_score FROM job_offers j LEFT JOIN applications a ON a.job_id = j.id
    WHERE LOWER(COALESCE(j.title,'') || ' ' || COALESCE(j.company,'')) LIKE ? ESCAPE '\\' ORDER BY COALESCE(a.match_score, -1) DESC, j.id DESC LIMIT ?`).all(p, LIMIT);
  const applications = db.prepare(`SELECT a.job_id, a.status, a.company, a.job_title, a.applied_at, a.match_score, j.location, j.contract_type, j.published_at, j.discovered_at FROM applications a JOIN job_offers j ON j.id = a.job_id
    WHERE a.applied_at IS NOT NULL AND LOWER(COALESCE(a.company,'') || ' ' || COALESCE(a.job_title,'') || ' ' || COALESCE(a.notes,'')) LIKE ? ESCAPE '\\' ORDER BY a.applied_at DESC LIMIT ?`).all(p, LIMIT);
  const notes = db.prepare(`SELECT n.id, n.title, n.body, n.kind, n.company, a.job_id FROM notes n LEFT JOIN applications a ON a.id = n.application_id
    WHERE LOWER(COALESCE(n.title,'') || ' ' || n.body || ' ' || COALESCE(n.company,'')) LIKE ? ESCAPE '\\' ORDER BY n.updated_at DESC LIMIT ?`).all(p, LIMIT);
  const contacts = db.prepare(`SELECT c.id, c.name, c.role, c.email, c.company, a.job_id FROM contacts c LEFT JOIN applications a ON a.id = c.application_id
    WHERE LOWER(COALESCE(c.name,'') || ' ' || COALESCE(c.email,'') || ' ' || COALESCE(c.company,'') || ' ' || COALESCE(c.role,'')) LIKE ? ESCAPE '\\' ORDER BY c.id DESC LIMIT ?`).all(p, LIMIT);
  const tasks = db.prepare(`SELECT t.id, t.title, t.due_on, t.done_at, a.job_id FROM tasks t LEFT JOIN applications a ON a.id = t.application_id
    WHERE LOWER(t.title || ' ' || COALESCE(t.description,'')) LIKE ? ESCAPE '\\' ORDER BY t.done_at IS NOT NULL, t.due_on LIMIT ?`).all(p, LIMIT);
  return { q, offers, applications, notes, contacts, tasks, total: offers.length + applications.length + notes.length + contacts.length + tasks.length };
}
