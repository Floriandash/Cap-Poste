/**
 * SUIVI DES CANDIDATURES, comme un tableur : état lisible, prochaine étape, rappels de relance et fichiers d'agenda.
 * Fonctions pures (aucune écriture) ; les actions passent par src/applications.js.
 */

/** Trois semaines sans signe : on ne propose plus de relancer, on demande « Avez-vous des nouvelles ? » (src/nouvelles.js). */
export const SILENT_DAYS = 21;
export const RELANCE_DELAY_DAYS = 7; // relance conseillée sans réponse après ce délai (depuis l'envoi, ou depuis la dernière relance)
export const ETATS = { attente: 'En attente', appel: 'Appel', entretien: 'Entretien', relance: 'Relancée', refus: 'Refus', offre: 'Offre' };

const day = (iso) => (iso ? String(iso).slice(0, 10) : null);
const plusDays = (iso, n) => new Date(new Date(iso).getTime() + n * 86400_000).toISOString().slice(0, 10);

/**
 * Des COORDONNÉES sont-elles connues pour cette candidature ? (e-mail ou téléphone d'un contact, ou adresse publiée par l'offre).
 * Un simple nom ne suffit pas, une adresse « ne pas répondre » non plus : on ne relance que quelqu'un que l'on peut joindre.
 * Expressions SQL à inclure dans toute requête sur `applications a` qui alimente relanceDue : `has_contact` et `contact_mail`.
 */
const mailOk = (col) => `(COALESCE(${col}, '') <> '' AND LOWER(${col}) NOT LIKE 'no-reply%' AND LOWER(${col}) NOT LIKE 'noreply%' AND LOWER(${col}) NOT LIKE 'ne-pas-repondre%' AND LOWER(${col}) NOT LIKE 'nepasrepondre%' AND LOWER(${col}) NOT LIKE 'donotreply%' AND LOWER(${col}) NOT LIKE 'do-not-reply%')`;
export const visibleContactSql = (a) => `(EXISTS (SELECT 1 FROM contacts c WHERE c.application_id = ${a}.id AND (${mailOk('c.email')} OR COALESCE(c.phone, '') <> ''))
  OR EXISTS (SELECT 1 FROM job_offers jo WHERE jo.id = ${a}.job_id AND ${mailOk('jo.contact_email')}))`;
export const CONTACT_COLUMNS = `${visibleContactSql('a')} AS has_contact,
  (SELECT MAX(e.at) FROM app_events e WHERE e.application_id = a.id AND e.kind = 'nouvelles') AS news_at,
  (SELECT c.phone FROM contacts c WHERE c.application_id = a.id AND COALESCE(c.phone, '') <> '' ORDER BY c.id LIMIT 1) AS contact_phone,
  COALESCE((SELECT c.email FROM contacts c WHERE c.application_id = a.id AND ${mailOk('c.email')} ORDER BY c.id LIMIT 1),
    (SELECT jo.contact_email FROM job_offers jo WHERE jo.id = a.job_id AND ${mailOk('jo.contact_email')})) AS contact_mail`;

/** Envoyée, sans réponse, et rien de noté depuis trois semaines (ni relance, ni « toujours rien »). */
export function isSilent(a, now = new Date()) {
  if (a.status !== 'APPLIED' || a.response_at || !a.applied_at) return false;
  const last = Math.max(...[a.applied_at, a.relance_at, a.news_at].filter(Boolean).map((d) => new Date(d).getTime()));
  return now.getTime() - last >= SILENT_DAYS * 86400_000;
}

/**
 * Date conseillée de la prochaine relance (AAAA-MM-JJ), ou null quand il n'y a rien à proposer.
 * Règle : pas de relance après une réponse, un refus ou une offre ; pas de relance si l'utilisateur a choisi « pas de relance » ;
 * au-delà de trois semaines sans signe, la question « Avez-vous des nouvelles ? » remplace la relance : jamais les deux ;
 * sans téléphone ni e-mail connu, aucune relance : il n'y a personne à joindre. Elle revient dès qu'un contact est ajouté.
 */
export function relanceDue(a, now = new Date()) {
  if (a.status !== 'APPLIED' || a.response_at || !a.applied_at) return null;
  if (a.relance_decision === 'pas_de_relance') return null;
  if (!a.has_contact) return null;
  if (isSilent(a, now)) return null;
  return plusDays(a.relance_at || a.applied_at, RELANCE_DELAY_DAYS);
}

/** Relances à proposer jusqu'à `until` (AAAA-MM-JJ) : la même liste pour l'accueil, les candidatures, l'organisation et les notifications. */
export function relancesUntil(db, until, now = new Date()) {
  return db.prepare(`SELECT a.job_id, COALESCE(a.company, j.company) AS company, COALESCE(a.job_title, j.title) AS title, a.status, a.applied_at, a.response_at, a.relance_at, a.relance_decision, ${CONTACT_COLUMNS}
    FROM applications a JOIN job_offers j ON j.id = a.job_id WHERE a.status = 'APPLIED' AND a.response_at IS NULL AND a.applied_at IS NOT NULL`).all()
    .map((r) => ({ ...r, due: relanceDue(r, now) })).filter((r) => r.due && r.due <= until).sort((a, b) => b.due.localeCompare(a.due));
}

/** Ajoute `has_contact` et `contact_mail` à une ligne d'application lue sans CONTACT_COLUMNS (fiche, rappels). */
export function withContact(db, row) {
  if (!row || row.has_contact !== undefined) return row;
  const c = db.prepare(`SELECT ${CONTACT_COLUMNS} FROM applications a WHERE a.id = ?`).get(row.id);
  return { ...row, has_contact: c?.has_contact ?? 0, news_at: c?.news_at ?? null, contact_mail: c?.contact_mail ?? null, contact_phone: c?.contact_phone ?? null };
}

/** État lisible d'une candidature à partir de ses champs. */
export function trackerState(a, now = new Date()) {
  if (a.status === 'REJECTED') return { key: 'refus', label: ETATS.refus, next: null, closed: true };
  if (a.status === 'OFFER') return { key: 'offre', label: ETATS.offre, next: null, closed: true };
  if (a.interview_at || a.status === 'INTERVIEW') {
    const when = a.interview_at ? new Date(a.interview_at) : null;
    const past = when && when < now;
    return { key: 'entretien', label: ETATS.entretien, next: when && !past ? { date: a.interview_at, text: `Entretien${a.interview_place ? ` · ${a.interview_place}` : ''}` } : null, closed: false };
  }
  if (a.status === 'CLOSED') return { key: 'close', label: a.applied_at ? 'Sans suite' : 'Écartée', next: null, closed: true };
  if (!a.applied_at) return { key: 'brouillon', label: 'Non envoyée', next: null, closed: false };
  if (a.call_at && !a.response_at) return { key: 'appel', label: ETATS.appel, next: null, closed: false };
  const due = relanceDue(a, now);
  if (a.relance_at && !a.response_at) return { key: 'relance', label: ETATS.relance, next: due ? { date: due, text: 'Relancer à nouveau' } : null, closed: false };
  if (due) {
    const overdue = due <= now.toISOString().slice(0, 10);
    return { key: 'attente', label: overdue ? 'À relancer' : ETATS.attente, next: { date: due, text: overdue ? 'Relancer maintenant' : 'Relancer si pas de réponse' }, closed: false };
  }
  return { key: 'attente', label: ETATS.attente, next: null, closed: false };
}

/** « 2026-11-03T14:30 » → « 20261103T143000 » (heure locale, sans fuseau : l'agenda l'affiche à l'heure de l'utilisateur). */
export const icsLocal = (iso) => { const [, d, h = '00', m = '00'] = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):(\d{2}))?/.exec(String(iso)) ?? [null, '1970-01-01']; return `${d.replace(/-/g, '')}T${h}${m}00`; };
/** Une heure plus tard, à l'heure du mur : calcul indépendant du fuseau et du changement d'heure. */
const hourLater = (iso) => new Date(Date.parse(`${String(iso).slice(0, 10)}T${String(iso).slice(11, 16) || '00:00'}:00Z`) + 3600_000).toISOString().slice(0, 16);
/** Veille d'un entretien : jour conseillé pour le préparer. */
export const prepDay = (iso) => plusDays(`${String(iso).slice(0, 10)}T00:00:00Z`, -1);
const icsDate = (ymd) => ymd.replace(/-/g, '');
const esc = (s) => String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
/** Découpe les lignes de plus de 75 octets (RFC 5545). */
function fold(line) {
  const out = [];
  let rest = line;
  while (Buffer.byteLength(rest, 'utf8') > 75) {
    let cut = rest.length;
    while (Buffer.byteLength(rest.slice(0, cut), 'utf8') > 75) cut--;
    out.push(rest.slice(0, cut));
    rest = ` ${rest.slice(cut)}`;
  }
  out.push(rest);
  return out.join('\r\n');
}

const REMINDERS = {
  entretien: [['-P1D', 'Entretien dans 1 jour'], ['-PT1H', 'Entretien dans 1 heure']],
  appel: [['-PT30M', 'Appel dans 30 minutes']],
  // journée entière : rappel à 9 h ce jour-là (décalage depuis minuit, donc à l'heure de l'utilisateur)
  preparation: [['PT9H', 'Entretien demain : à préparer aujourd’hui']],
  relance: [['PT9H', 'Relance à envoyer aujourd’hui']],
  tache: [['PT9H', 'Tâche prévue aujourd’hui']],
};

/**
 * Un événement d'agenda. Entretien et appel : heure de début, 1 h ; les autres types : journée entière.
 * @param {{uid:string, kind:'entretien'|'preparation'|'relance'|'appel'|'tache', start:string, place?:string, title:string, description?:string, url?:string, cancelled?:boolean}} e
 */
export function icsEvent({ uid, kind, start, place = '', title, description = '', url = '', cancelled = false }, nowStamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '')) {
  const link = /^https?:\/\/[^\s]+$/.test(url) ? url : '';
  const desc = [description, link ? `Annonce : ${link}` : ''].filter(Boolean).join('\n');
  const timed = kind === 'entretien' || (kind === 'appel' && String(start).length > 10);
  const lines = ['BEGIN:VEVENT', `UID:${uid}@candidature`, `DTSTAMP:${nowStamp}`];
  if (timed) lines.push(`DTSTART:${icsLocal(start)}`, `DTEND:${icsLocal(hourLater(start))}`);
  else lines.push(`DTSTART;VALUE=DATE:${icsDate(String(start).slice(0, 10))}`, `DTEND;VALUE=DATE:${icsDate(plusDays(String(start).slice(0, 10), 1))}`, 'TRANSP:TRANSPARENT');
  lines.push(`SUMMARY:${esc(cancelled ? `Annulé : ${title}` : title)}`);
  if (cancelled) lines.push('STATUS:CANCELLED');
  if (place) lines.push(`LOCATION:${esc(place)}`);
  if (desc) lines.push(`DESCRIPTION:${esc(desc)}`);
  if (link) lines.push(`URL:${link}`);
  if (!cancelled) for (const [at, text] of REMINDERS[kind] ?? []) lines.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text}`, `TRIGGER:${at}`, 'END:VALARM');
  lines.push('END:VEVENT');
  return lines.map(fold).join('\r\n');
}

/** Fichier .ics complet (importable dans Apple Agenda, Outlook, Google Agenda, Thunderbird…). */
export function icsDocument(events) {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Candidature//Suivi//FR', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH', ...events, 'END:VCALENDAR'].join('\r\n') + '\r\n';
}

/** Liens « ajouter à l'agenda » (Google Agenda, Outlook Web) : ouverts seulement sur clic de l'utilisateur. */
export function calendarLinks({ title, start, place = '', description = '' }) {
  const isDate = String(start).length <= 10;
  const s = isDate ? icsDate(start) : icsLocal(start);
  const endIso = isDate ? plusDays(start, 1) : hourLater(start);
  const e = isDate ? icsDate(endIso) : icsLocal(endIso.slice(0, 16));
  const google = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(title)}&dates=${s}/${e}&location=${encodeURIComponent(place)}&details=${encodeURIComponent(description)}`;
  const outlook = `https://outlook.live.com/calendar/0/deeplink/compose?subject=${encodeURIComponent(title)}&startdt=${encodeURIComponent(isDate ? start : start.slice(0, 16))}&enddt=${encodeURIComponent(isDate ? endIso : endIso.slice(0, 16))}&location=${encodeURIComponent(place)}&body=${encodeURIComponent(description)}`;
  return { google, outlook };
}

/** Ligne de tableur : séparateur « ; », guillemets doublés, BOM pour qu'Excel lise bien les accents. */
export function csvDocument(header, rows) {
  const cell = (v) => { const t = v === null || v === undefined ? '' : String(v); return /[";\r\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };
  return '\uFEFF' + [header, ...rows].map((r) => r.map(cell).join(';')).join('\r\n') + '\r\n';
}
