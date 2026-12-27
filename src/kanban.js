/**
 * KANBAN des candidatures : colonnes calculées à partir du statut et du suivi, déplacements qui passent TOUJOURS par les services
 * de src/applications.js (jamais d'écriture directe du statut) : aucune validation métier ne peut être contournée.
 */
import * as A from './applications.js';
import { listApplications, filterApplications, ON_BOARD } from './suivi-data.js';
import { setKept } from './offers-list.js';

/** Les cinq étapes d'une candidature, dans l'ordre. Les offres pas encore gardées restent sur la page « Offres ». */
export const COLUMNS = [
  { id: 'preparer', label: 'À préparer', empty: 'Gardez une offre pour la retrouver ici.' },
  { id: 'relire', label: 'À relire', empty: 'Aucune lettre à relire.' },
  { id: 'envoyees', label: 'Envoyées', empty: 'Rien d’envoyé pour l’instant.' },
  { id: 'entretien', label: 'Entretien', empty: 'Aucun entretien prévu.' },
  { id: 'terminees', label: 'Terminées', empty: 'Rien de terminé.' },
];
export const COLUMN_IDS = COLUMNS.map((c) => c.id);

/** Étape d'une candidature (ligne de `listApplications`), ou null : simple offre, pas encore gardée, ou offre écartée sans candidature. */
export function columnOf(row) {
  switch (row.status) {
    // « À examiner » est posé tout seul sur les offres bien notées : seul votre choix (garder, ou un dossier déjà écrit) en fait une candidature
    case 'DISCOVERED': case 'REVIEW': return row.kept_at || row.cover_letter ? 'preparer' : null;
    case 'READY': case 'APPROVED': return 'relire';
    case 'APPLIED': return 'envoyees';
    case 'INTERVIEW': return 'entretien';
    case 'OFFER': case 'REJECTED': return 'terminees';
    default: return row.applied_at ? 'terminees' : null;
  }
}

/** À relancer aujourd'hui : même règle que l'accueil et « À traiter » (délai dépassé, coordonnées visibles, aucune réponse). */
export const toRelance = (row, today) => row.status === 'APPLIED' && Boolean(row.due) && row.due <= today && !row.response_at;

const desc = (k) => (a, b) => String(b[k] ?? '').localeCompare(String(a[k] ?? ''));
/** Ce qui demande un geste d'abord, puis le plus récent. */
const ORDER = {
  preparer: (a, b) => (b.score ?? 0) - (a.score ?? 0),
  relire: desc('updated_at'),
  envoyees: (a, b) => Number(b.relance) - Number(a.relance) || desc('applied_at')(a, b),
  entretien: (a, b) => String(a.interview_at ?? '').localeCompare(String(b.interview_at ?? '')),
  terminees: (a, b) => Number(b.status === 'OFFER') - Number(a.status === 'OFFER') || desc('updated_at')(a, b),
};

/**
 * Cartes du tableau, par étape. `perColumn` : nombre de cartes affichées ; `more` : { colonne: nombre } pour en voir plus.
 * `filters` : mêmes clés que filterApplications ; les colonnes vides sont alors masquées.
 */
export function boardData(db, _config, now = new Date(), { perColumn = null, more = {}, filters = {} } = {}) {
  const today = now.toISOString().slice(0, 10);
  const filtered = Object.keys(filters).length > 0;
  const cols = Object.fromEntries(COLUMN_IDS.map((id) => [id, []]));
  for (const r of filterApplications(listApplications(db, now, { boardOnly: true }), filters, now)) {
    const id = columnOf(r);
    if (id) cols[id].push({ ...r, relance: toRelance(r, today) });
  }
  const columns = COLUMNS.map((c) => {
    const all = cols[c.id].sort(ORDER[c.id]);
    const limit = more[c.id] ?? perColumn;
    return { ...c, cards: limit ? all.slice(0, limit) : all, total: all.length };
  });
  return { columns: columns.filter((c) => !filtered || c.total) };
}

/** Nombre de candidatures (toutes étapes), pour l'onglet. */
export const boardCount = (db) => db.prepare(`SELECT COUNT(*) c FROM applications a WHERE ${ON_BOARD}`).get().c;
/** Candidatures à préparer, les mieux notées d'abord. */
export const toPrepare = (db) => boardData(db, null).columns.find((c) => c.id === 'preparer').cards;

const refuse = (message) => ({ ok: false, message });
const NEEDS = { date: (message) => ({ ok: false, needs: 'date', message }), confirm: (message) => ({ ok: false, needs: 'confirm', message }) };

/**
 * Déplace une carte vers une colonne. Retourne { ok, message, needs?, prepare? }.
 *  - needs 'date' : l'étape demande une date (entretien) ; needs 'confirm' : changement important, à confirmer (confirm: true).
 *  - prepare : la préparation du dossier (CV + lettre) est longue ; l'appelant la lance en tâche de fond.
 */
export async function moveCard(ctx, jobId, to, { at = '', place = '', confirm = false } = {}) {
  if (!COLUMN_IDS.includes(to) && to !== 'offres') return refuse('Colonne inconnue.');
  const row = listApplications(ctx.db, new Date(), { jobId: Number(jobId) || -1 })[0];
  if (!row) return refuse('Candidature introuvable.');
  const from = columnOf(row);
  if (from === to) return { ok: true, message: 'Déjà dans cette colonne.' };
  const engaged = Boolean(row.applied_at);
  try {
    switch (to) {
      case 'offres': // retirer de la liste : l'offre retourne avec les autres, rien n'est perdu
        if (from !== 'preparer') return refuse('Une candidature déjà avancée reste dans la liste. Pour l’abandonner, choisissez « Terminées ».');
        if (row.cover_letter) return refuse('Une lettre est déjà écrite pour cette offre. Pour l’abandonner, choisissez « Terminées ».');
        setKept(ctx.db, jobId, false);
        return { ok: true, message: 'Retirée de vos candidatures : elle reste dans « Offres ».' };
      case 'preparer': {
        const keep = (message) => { setKept(ctx.db, jobId, true); return { ok: true, message }; };
        if (['DISCOVERED', 'REVIEW'].includes(row.status)) return keep('Offre gardée : à préparer.');
        if (row.status === 'CLOSED' && !engaged) { A.reopen(ctx, jobId); return keep('Offre rouverte.'); }
        if (row.status === 'READY') { A.setStatus(ctx, jobId, 'REVIEW'); return keep('Dossier remis à préparer.'); }
        if (row.status === 'APPROVED') {
          if (!confirm) return NEEDS.confirm('Cette candidature est approuvée : elle redeviendra « à préparer » et devra être relue et validée de nouveau.');
          A.revoke(ctx, jobId); A.setStatus(ctx, jobId, 'REVIEW');
          return keep('Approbation retirée : à préparer.');
        }
        return refuse('Une candidature envoyée ne revient pas à « À préparer ».');
      }
      case 'relire':
        if (['DISCOVERED', 'REVIEW'].includes(row.status)) return { ok: true, prepare: true, message: 'Préparation lancée : le CV et la lettre sont rédigés en arrière-plan.' };
        return refuse('Cette candidature est déjà plus avancée.');
      case 'envoyees':
        if (row.status === 'APPROVED') {
          if (!confirm) return NEEDS.confirm('Confirmez-vous avoir envoyé cette candidature ?');
          A.markApplied(ctx, jobId);
          return { ok: true, message: 'Candidature marquée comme envoyée.' };
        }
        if (['DISCOVERED', 'REVIEW', 'READY'].includes(row.status)) return refuse('Pour passer en « Envoyées », le dossier doit d’abord être préparé puis approuvé dans sa fiche. Si vous avez postulé ailleurs, utilisez « Noter une candidature faite ailleurs ».');
        return refuse('Une candidature envoyée ne revient pas en arrière.');
      case 'entretien':
        if (!engaged || !['APPLIED'].includes(row.status)) return refuse('Un entretien se planifie sur une candidature envoyée.');
        if (!at) return NEEDS.date('Quand a lieu l’entretien ?');
        A.recordTracking(ctx, jobId, { kind: 'entretien', at, place });
        return { ok: true, message: 'Entretien enregistré.' };
      case 'terminees':
        if (engaged && ['APPLIED', 'INTERVIEW', 'OFFER'].includes(row.status)) {
          if (!confirm) return NEEDS.confirm('Noter un refus ? Plus aucun rappel ne sera fait pour cette candidature.');
          A.recordOutcome(ctx, jobId, { type: 'REFUSAL', at: new Date().toISOString() });
          return { ok: true, message: 'Refus noté.' };
        }
        if (!confirm) return NEEDS.confirm('Ne plus postuler à cette offre ? Elle quitte vos candidatures et reste dans « Offres », onglet « Écartées ».');
        A.dismiss(ctx, jobId);
        return { ok: true, message: 'Offre écartée : vous la retrouverez dans « Offres ».' };
      default:
        return refuse('Déplacement impossible.');
    }
  } catch (e) {
    if (e instanceof A.WorkflowError) return refuse(e.message);
    throw e;
  }
}
