/**
 * RATTACHEMENT d'un message à une candidature envoyée, avec un niveau de confiance lisible :
 *   sur      : adresse du contact, ou réponse à un message déjà suivi, sans concurrent proche ;
 *   probable : plusieurs indices concordants (domaine de l'entreprise, nom cité, intitulé, référence) ;
 *   doute    : plusieurs candidatures possibles, ou un seul indice faible : l'utilisateur choisit.
 */
import { norm } from '../util/text.js';

const GENERIC = new Set(['gmail.com', 'outlook.com', 'outlook.fr', 'hotmail.com', 'hotmail.fr', 'yahoo.fr', 'yahoo.com', 'live.fr', 'live.com', 'icloud.com', 'orange.fr', 'free.fr', 'wanadoo.fr', 'sfr.fr']);
const domainOf = (addr) => String(addr ?? '').split('@')[1]?.toLowerCase() ?? '';
const bareId = (id) => String(id ?? '').trim().replace(/^<|>$/g, '');

export const MATCH_LABELS = { sur: 'Rattachement sûr', probable: 'Rattachement probable', doute: 'À confirmer', manuel: 'Rattaché par vous', ignore: 'Ignoré' };

/** Identifiants des messages auxquels celui-ci répond (en-têtes In-Reply-To et References). */
export function referencedIds(msg) {
  const h = Object.fromEntries(Object.entries(msg.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const text = [msg.inReplyTo, h['in-reply-to'], Array.isArray(h.references) ? h.references.join(' ') : h.references].filter(Boolean).join(' ');
  return [...new Set(text.split(/[\s,]+/).map(bareId).filter((x) => x.includes('@')))].slice(0, 50);
}

/** @returns {{level:'sur'|'probable'|'doute'|null, best:object|null, score:number, reasons:string[], candidates:{jobId:number,company:string,title:string,score:number,reasons:string[]}[]}} */
export function rankMatches(db, msg) {
  const apps = db.prepare(`SELECT a.id, a.job_id, a.company, a.job_title, a.applied_at, a.email_subject, a.status, j.source_id,
      (SELECT GROUP_CONCAT(c.email, ',') FROM contacts c WHERE c.application_id = a.id AND c.email IS NOT NULL) AS contact
    FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.applied_at IS NOT NULL`).all();
  const body = msg.body ?? msg.text ?? '';
  const text = ` ${norm(`${msg.subject ?? ''}\n${body}`)} `;
  const subject = norm(msg.subject).replace(/^((re|tr|fw|fwd) )+/, '');
  const from = String(msg.from ?? '').toLowerCase();
  const dom = domainOf(from);
  const refs = referencedIds(msg);
  const thread = new Set();
  if (refs.length) {
    const marks = refs.map(() => '?').join(',');
    for (const r of db.prepare(`SELECT DISTINCT application_id FROM email_events WHERE application_id IS NOT NULL AND TRIM(message_id, '<>') IN (${marks})`).all(...refs)) thread.add(r.application_id);
  }
  const scored = [];
  for (const a of apps) {
    if (msg.receivedAt && new Date(msg.receivedAt) < new Date(a.applied_at)) continue; // antérieur à la candidature
    let s = 0;
    const reasons = [];
    const add = (n, why) => { s += n; reasons.push(why); };
    if (thread.has(a.id)) add(10, 'répond à un message déjà suivi');
    // plusieurs contacts possibles par candidature (recruteur, RH, manager…) : l'expéditeur peut être l'un d'eux
    const contacts = String(a.contact ?? '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
    if (contacts.includes(from)) add(5, 'adresse du contact');
    else if (contacts.some((c) => domainOf(c) === dom) && !GENERIC.has(dom)) add(3, 'même domaine que le contact');
    const company = norm(a.company);
    if (company.length > 2 && !/non communiqu/.test(company) && text.includes(` ${company} `)) add(2, 'entreprise citée');
    const title = norm(a.job_title).replace(/\b(h f|f h)\b/g, '').trim();
    if (title && text.includes(title)) add(1, 'intitulé du poste cité');
    if (a.source_id && String(a.source_id).length > 5 && text.includes(norm(a.source_id))) add(2, 'référence de l’annonce citée');
    if (a.email_subject && subject.includes(norm(a.email_subject).slice(0, 30))) add(2, 'réponse à l’objet de votre e-mail');
    if (s > 0) scored.push({ a, s, reasons });
  }
  scored.sort((x, y) => y.s - x.s || String(y.a.applied_at).localeCompare(String(x.a.applied_at)));
  const candidates = scored.filter((x) => x.s >= 2).slice(0, 6).map((x) => ({ jobId: x.a.job_id, company: x.a.company, title: x.a.job_title, score: x.s, reasons: x.reasons }));
  const [first, second] = scored;
  if (!first || first.s < 2) return { level: null, best: null, score: first?.s ?? 0, reasons: [], candidates: [] };
  const margin = first.s - (second?.s ?? 0);
  const level = first.s >= 5 && margin >= 2 ? 'sur' : first.s >= 3 && margin >= 1 ? 'probable' : 'doute';
  return { level, best: first.a, score: first.s, reasons: first.reasons, candidates };
}

/** Candidature rattachée avec assez de certitude, sinon null. */
export function matchApplication(db, msg) {
  const m = rankMatches(db, msg);
  return m.level === 'sur' || m.level === 'probable' ? { a: m.best, s: m.score, level: m.level, reasons: m.reasons } : null;
}
