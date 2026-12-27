/**
 * Rapproche les messages du dossier Envoyés (enveloppes seulement) des offres pas encore suivies.
 *  - « forte » : le message part vers l'adresse de candidature publiée par l'offre ;
 *  - « possible » : le nom de l'entreprise figure dans l'objet, et l'intitulé partage au moins deux mots distinctifs.
 * Aucune donnée n'est enregistrée ici : le candidat confirme (ou non) dans l'interface.
 */
const STATUSES_OPEN = ['DISCOVERED', 'REVIEW', 'READY', 'APPROVED'];
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').replace(/\s+/g, ' ').trim();
const WORDS = (s) => norm(s).split(' ').filter((w) => w.length >= 5);

/** Clé stable d'une suggestion : le même message ne revient pas une fois ignoré. */
export const suggestionKey = (accountId, uid, jobId) => `${accountId}:${uid}:${jobId}`;

/**
 * @param {{accountId:string, messages:{uid:number,date:string,to:string[],subject:string}[]}[]} sources
 * @param {{job_id:number, company:string, job_title:string, contact_email:string|null, status:string}[]} offers
 * @param {Set<string>} dismissed  clés déjà ignorées
 */
export function matchSentToOffers(sources, offers, dismissed = new Set()) {
  const open = offers.filter((o) => STATUSES_OPEN.includes(o.status));
  const out = [];
  for (const src of sources) {
    for (const m of src.messages) {
      const subject = norm(m.subject);
      const best = new Map();
      for (const o of open) {
        const forte = Boolean(o.contact_email) && m.to.includes(String(o.contact_email).toLowerCase());
        const company = norm(o.company);
        const companyInSubject = company.length >= 4 && subject.includes(company);
        const shared = WORDS(o.job_title).filter((w) => subject.includes(w)).length;
        const possible = companyInSubject || shared >= 2;
        if (!forte && !possible) continue;
        const key = suggestionKey(src.accountId, m.uid, o.job_id);
        if (dismissed.has(key)) continue;
        best.set(o.job_id, { key, jobId: o.job_id, company: o.company, title: o.job_title, sentAt: m.date, to: m.to[0] ?? '', subject: m.subject, confidence: forte ? 'forte' : 'possible' });
      }
      out.push(...best.values());
    }
  }
  // une seule suggestion par offre (la plus fiable, puis la plus récente)
  const byJob = new Map();
  for (const s of out) {
    const cur = byJob.get(s.jobId);
    if (!cur || (s.confidence === 'forte' && cur.confidence !== 'forte') || (s.confidence === cur.confidence && s.sentAt > cur.sentAt)) byJob.set(s.jobId, s);
  }
  return [...byJob.values()].sort((a, b) => b.sentAt.localeCompare(a.sentAt));
}
