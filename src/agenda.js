/**
 * AGENDA À EXPORTER (.ics) : une seule source pour l'export global et l'export d'une candidature.
 * Aucune connexion à un agenda extérieur : un fichier que vous importez vous-même.
 * Chaque événement a un identifiant stable (`app-<offre>-entretien`, `-preparation`, `-relance`, `-appel`, `tache-<id>`) :
 * réimporter le fichier met à jour l'événement au lieu d'en créer un second.
 */
import { relanceDue, icsEvent, icsDocument, prepDay, CONTACT_COLUMNS } from './tracking.js';

export const AGENDA_TYPES = { entretien: 'Entretiens', preparation: 'Préparations d’entretien', relance: 'Relances à faire', appel: 'Appels', tache: 'Tâches' };
const CLOSED = ['REJECTED', 'CLOSED'];

/**
 * Événements à exporter, sans doublon d'identifiant.
 * Un entretien à venir d'une candidature refusée ou fermée est exporté comme ANNULÉ, pour que l'agenda le retire.
 */
export function agendaEvents(db, { now = new Date(), types = null, jobId = null } = {}) {
  const today = now.toISOString().slice(0, 10);
  const wants = (t) => !types || types.includes(t);
  const out = new Map();
  const add = (e) => { if (!out.has(e.uid)) out.set(e.uid, e); };
  const rows = db.prepare(`SELECT a.id, a.job_id, a.status, a.applied_at, a.response_at, a.call_at, a.interview_at, a.interview_place, a.relance_at, a.relance_decision, a.notes, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS job_title, j.url, ${CONTACT_COLUMNS}
    FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE (a.applied_at IS NOT NULL OR a.interview_at IS NOT NULL OR a.call_at IS NOT NULL) ${jobId ? 'AND a.job_id = ?' : ''} ORDER BY a.id`).all(...(jobId ? [jobId] : []));
  for (const r of rows) {
    const what = `${r.job_title ?? 'candidature'} · ${r.company ?? ''}`;
    const common = { jobId: r.job_id, company: r.company, url: r.url ?? '', description: `Candidature : ${r.job_title ?? ''} chez ${r.company ?? ''}` };
    const over = CLOSED.includes(r.status);
    if (r.interview_at) {
      const coming = r.interview_at.slice(0, 10) >= today;
      const cancelled = over && coming;
      add({ ...common, type: 'entretien', uid: `app-${r.job_id}-entretien`, start: r.interview_at, place: r.interview_place ?? '', title: `Entretien : ${what}`, cancelled });
      const at = r.interview_at.length > 10 ? ` à ${r.interview_at.slice(11, 16).replace(':', 'h')}` : '';
      if (coming) add({ ...common, type: 'preparation', uid: `app-${r.job_id}-preparation`, start: prepDay(r.interview_at), title: `Préparer l’entretien : ${what}`, cancelled, description: `Entretien le lendemain${at}${r.interview_place ? ` (${r.interview_place})` : ''}.\nRelire l’annonce et la lettre envoyée, préparer trois exemples et vos questions.` });
    }
    if (r.call_at && r.call_at.slice(0, 10) >= today && !over) add({ ...common, type: 'appel', uid: `app-${r.job_id}-appel`, start: r.call_at, title: `Appel : ${what}` });
    const planned = /relance prévue le (\d{4}-\d{2}-\d{2})/.exec(r.notes ?? '')?.[1];
    const open = r.status === 'APPLIED' && !r.response_at && r.relance_decision !== 'pas_de_relance';
    const due = open && planned && planned >= today ? planned : relanceDue(r, now);
    if (due) add({ ...common, type: 'relance', uid: `app-${r.job_id}-relance`, start: due, title: `Relancer : ${what}` });
  }
  {
    const tasks = db.prepare(`SELECT t.id, t.title, t.description, t.due_on, a.job_id, j.company FROM tasks t LEFT JOIN applications a ON a.id = t.application_id LEFT JOIN job_offers j ON j.id = a.job_id
      WHERE t.due_on IS NOT NULL AND t.done_at IS NULL ${jobId ? 'AND a.job_id = ?' : ''} ORDER BY t.due_on, t.id`).all(...(jobId ? [jobId] : []));
    // tâche automatique de « Mon organisation » : déjà représentée par la relance ou la préparation de la même candidature
    const doubles = (t) => (/^auto:relance/.test(t.description ?? '') && out.has(`app-${t.job_id}-relance`)) || (/^auto:entretien/.test(t.description ?? '') && (out.has(`app-${t.job_id}-preparation`) || out.has(`app-${t.job_id}-entretien`)));
    for (const t of tasks) if (!doubles(t)) add({ type: 'tache', uid: `tache-${t.id}`, jobId: t.job_id ?? null, company: t.company ?? null, start: t.due_on, title: t.company ? `${t.title} · ${t.company}` : t.title, description: /^auto:/.test(t.description ?? '') ? '' : t.description ?? '' });
  }
  return [...out.values()].filter((e) => wants(e.type)).sort((a, b) => a.start.localeCompare(b.start) || a.uid.localeCompare(b.uid));
}

export const agendaFile = (events, stamp) => icsDocument(events.map((e) => icsEvent({ ...e, kind: e.type }, stamp)));
