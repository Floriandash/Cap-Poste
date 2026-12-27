import { offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';

let n = 0;
/** Candidature envoyée, avec son contact. */
export function sent(ctx, { company = 'Groupe Acme', mail = 'rh@acme.fr', title = 'Chargé de communication interne', at = '2026-10-01T10:00:00.000Z' } = {}) {
  const id = saveOffer(ctx.db, offerBase({ title: `${title} ${++n}`, company, url: `https://t/f${n}`, sourceId: `REF88${n}77` })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(at, id);
  if (mail) ctx.db.prepare('INSERT INTO contacts (application_id, company, email, source, created_at) VALUES ((SELECT id FROM applications WHERE job_id = ?),?,?,?,?)').run(id, company, mail, 'offre', at);
  return id;
}
