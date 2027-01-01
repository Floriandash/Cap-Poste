import { nb } from '../util/accord.js';
import { generateLetter, reviewLetter } from './letter.js';
import { humanPunctuation } from '../util/text.js';
import { buildApplicationEmail } from './application-email.js';
import { getFull, setStatus, getApplicationByJob } from '../applications.js';
import { loadProfile } from '../profile/build.js';
import { now } from '../db/index.js';
import { effectiveLetterMode } from './letter-mode.js';
import { recordRevision } from '../applications.js';
import { loadLetterStyle } from './letter-style.js';
import { isGarbled } from '../util/text.js';
import { addVersion } from './letter-versions.js';
import { loadLetterInfo, effectiveGender } from './letter-info.js';
import { pickModel } from './library.js';
import { matchingTargets } from '../matching/relevance.js';
import { offerReadiness, contactFor } from '../offer-details.js';
import { withMeasure } from '../metrics.js';
import { getAnalysis } from '../analysis/offer-analysis.js';
import { syncEvidence, selectEvidence, usedForm } from '../evidence/bank.js';
import { generateBundle } from './bundle.js';
import { canUse } from '../llm/util.js';
import { similarToPrevious, similarityNote } from './quality.js';

/** Style de lettre pour une offre : modèle choisi pour cette offre, sinon le mieux adapté à son métier et à la longueur recommandée, sinon le modèle par défaut, sinon le gabarit automatique. */
export function styleFor(ctx, offer, mode = 'full', preferred = '') {
  const dir = ctx.config?.dataDir;
  if (!dir) return null;
  const base = loadLetterStyle(dir);
  const target = ctx.config.search ? matchingTargets(offer, ctx.config.search)[0]?.id : null;
  const model = pickModel(dir, { targetId: target, mode, preferred });
  return model ? { ...base, template: model.text, hasTemplate: true, enabled: true, modelLabel: model.label } : base;
}

/** Relecture de plus : seulement si vous l'avez cochée (réglage). Jamais d'appel ajouté tout seul. */
function wantsReview(ctx, doc) {
  return Boolean(ctx.config?.ai?.letterReview) && /^ai/.test(doc?.by ?? '');
}

/**
 * Rédige UN document : « short » (message court, règles de longueur du choix court) ou « full » (lettre de motivation).
 * Chaque version est enregistrée dans l'historique (« Versions »).
 */
async function writeDocument(ctx, app, offer, profile, { kind, engine = null }) {
  const mode = kind === 'short' ? 'short' : 'full';
  const style = styleFor(ctx, offer, mode, app.letter_model ?? '');
  // preuves choisies pour cette offre : données à la rédaction comme informations déclarées (le garde-fou les accepte, rien d'autre)
  if (style && offer.evidence?.length) style.notes = [...(style.notes ?? []), ...offer.evidence.map((x) => x.evidence.text)];
  const doc = await generateLetter({ offer, profile, llm: ctx.llm, mode, style, engine, review: (r) => wantsReview(ctx, r) });
  if (doc.text) addVersion(ctx.db, app.id, { text: doc.text, engine: doc.engine, recommended: !engine, mode, by: doc.by, modelLabel: null, issues: doc.issues });
  return doc;
}

/**
 * Prépare le message court ET la lettre de motivation d'une offre, plus l'e-mail de candidature.
 * `kind` : 'both' (défaut : meilleures correspondances, préparation de candidature), 'short' ou 'full' (génération à la demande).
 * N'écrase jamais un texte déjà présent (vos modifications sont préservées) sauf `force`.
 * `keepCurrent` : la version est seulement proposée dans l'historique (réécriture avec une autre IA).
 */
export async function prepareDocuments(ctx, jobId, opts = {}) {
  return withMeasure(ctx, { jobId, kind: 'generate' }, () => prepareDocumentsNow(ctx, jobId, opts));
}

async function prepareDocumentsNow(ctx, jobId, { force = false, engine = null, keepCurrent = false, kind = 'both' } = {}) {
  const { db, llm, logger } = ctx;
  const full = getFull(db, jobId);
  const profile = loadProfile(db);
  if (!full || !profile) throw new Error('Offre ou profil introuvable');
  const { app, offer } = full;
  // sans annonce lisible, l'IA n'a rien d'exact à raconter : aucune rédaction (récupérer ou compléter l'annonce d'abord)
  const ready = offerReadiness(offer);
  if (!ready.ready) return { skipped: true, incomplete: true, message: ready.message };
  // analyse unique de l'offre (cache en base ; complément IA seulement si l'offre est prometteuse) : les textes s'appuient dessus
  // complément IA de l'analyse : option (AI_ANALYSIS_DEEP), désactivée par défaut pour tenir 2 appels IA au plus par candidature
  offer.analysis = await getAnalysis(ctx, jobId, { useAi: Boolean(ctx.config?.ai?.analysisDeep) });
  // banque de preuves : mise à jour depuis les CV, informations et portfolio, puis 3 à 5 preuves choisies pour cette offre (avec leur raison)
  try {
    syncEvidence(ctx);
    offer.evidence = selectEvidence(db, offer.analysis);
    db.prepare('UPDATE applications SET evidence_used = ? WHERE id = ?').run(JSON.stringify(usedForm(offer.evidence)), app.id);
  } catch (e) {
    offer.evidence = [];
    logger?.log({ source: 'evidence', offer: offer.title, action: 'evidence.select', result: 'sélection impossible (rédaction sans preuves choisies)', error: e });
  }
  const lm = effectiveLetterMode(app, offer);
  const wantLetter = lm.mode !== 'none'; // « aucune lettre » demandée par l'annonce : seul le message court est rédigé
  const wantShort = kind !== 'full';
  const wantFull = wantLetter && kind !== 'short';
  const haveShort = Boolean(app.short_message && !isGarbled(app.short_message));
  const haveFull = Boolean(app.cover_letter && !isGarbled(app.cover_letter));
  if (!force && (!wantShort || haveShort) && (!wantFull || haveFull)) return { skipped: true };
  // rédaction groupée : message court + lettre + e-mail en UN appel IA (si un contrôle échoue : texte de base tiré du profil, régénérable)
  const grouped = !engine && !keepCurrent && canUse(ctx.llm, 'letter');
  let short = null;
  let letter = null;
  let emailCore = null;
  if (grouped) {
    const style = styleFor(ctx, offer, wantFull ? 'full' : 'short', app.letter_model ?? '');
    if (style && offer.evidence?.length) style.notes = [...(style.notes ?? []), ...offer.evidence.map((x) => x.evidence.text)];
    const gender = effectiveGender(style?.gender ?? loadLetterInfo(ctx.config.dataDir).gender, profile);
    const parts = [wantShort && 'short', wantFull && 'letter', kind !== 'short' && 'email'].filter(Boolean);
    const b = await generateBundle({ offer, profile, llm: ctx.llm, style, evidence: offer.evidence ?? [], gender, parts });
    short = b.short ?? null;
    letter = b.letter ?? null;
    emailCore = b.email?.text ?? null;
    if (letter && wantsReview(ctx, letter)) {
      const r = await reviewLetter({ text: letter.text, offer, profile, llm: ctx.llm, mode: 'full', style, engine: null, meta: {} });
      if (r) letter = { ...letter, text: humanPunctuation(r.text), issues: r.issues, reviewed: true };
    }
    if (short) addVersion(db, app.id, { text: short.text, engine: b.engine, recommended: true, mode: 'short', by: short.by, modelLabel: null, issues: short.issues });
    if (letter) addVersion(db, app.id, { text: letter.text, engine: b.engine, recommended: true, mode: 'full', by: letter.by, modelLabel: null, issues: letter.issues });
    for (const d of [short, letter]) if (d) d.engine = b.engine;
  } else {
    short = wantShort ? await writeDocument(ctx, app, offer, profile, { kind: 'short', engine }) : null;
    letter = wantFull ? await writeDocument(ctx, app, offer, profile, { kind: 'full', engine }) : null;
  }
  if (keepCurrent) {
    const d = letter ?? short;
    return { by: d?.by, mode: letter ? 'full' : 'short', issues: d?.issues ?? [], engine: d?.engine, text: d?.text ?? null };
  }
  const shortText = short ? humanPunctuation(short.text) : app.short_message;
  const letterText = letter ? humanPunctuation(letter.text) : app.cover_letter;
  // régénérer la lettre seule (IA choisie, ou sans IA) ne touche pas à votre e-mail : il a son propre bouton
  const keepMail = kind !== 'short' && !emailCore && Boolean(app.email_body);
  if (keepMail) {
    db.prepare('UPDATE applications SET cover_letter=?, short_message=?, updated_at=? WHERE id=?').run(letterText ?? null, shortText ?? null, now(), app.id);
  } else if (kind !== 'short') {
    const email = buildApplicationEmail({ offer, profile, withLetter: wantLetter, gender: effectiveGender(loadLetterInfo(ctx.config.dataDir).gender, profile), contact: contactFor(db, offer, app.id), core: emailCore });
    db.prepare('UPDATE applications SET cover_letter=?, short_message=?, email_subject=?, email_body=?, updated_at=? WHERE id=?').run(letterText ?? null, shortText ?? null, email.subject, email.body, now(), app.id);
    recordRevision(db, app.id, 'email_body', app.email_body, email.body, 'agent');
  } else {
    db.prepare('UPDATE applications SET short_message=?, updated_at=? WHERE id=?').run(shortText ?? null, now(), app.id);
  }
  // une candidature validée dont un texte est réécrit perd sa validation (et son envoi programmé) : à relire
  if (app.status === 'APPROVED') {
    setStatus(ctx, jobId, 'READY', { note: 'textes réécrits après validation' });
  }
  if (letter) recordRevision(db, app.id, 'cover_letter', app.cover_letter, letter.text, 'agent');
  if (short) recordRevision(db, app.id, 'short_message', app.short_message, short.text, 'agent');
  const parts = [short && `message court · ${short.by}`, letter && `lettre · ${letter.by}`].filter(Boolean).join(' ; ');
  const issues = [...(short?.issues ?? []), ...(letter?.issues ?? [])];
  // lettre trop proche d'une lettre écrite pour une autre offre : signalée (jamais bloquante)
  const similar = letter ? similarityNote(similarToPrevious(db, letter.text, { appId: app.id })) : null;
  logger?.log({ source: offer.source, offer: offer.title, action: 'letter.generate', result: `${parts}${issues.length ? nb` — ${issues.length} remarque(s) : ${issues.join(' ; ')}` : ''}${similar ? ` — ${similar}` : ''}` });
  return { by: letter?.by ?? short?.by, mode: wantLetter ? 'full' : 'short', issues, engine: (letter ?? short)?.engine, warnings: similar ? [similar] : [], grouped };
}

/** Régénère seulement l'e-mail de candidature (objet et corps), avec la personne à contacter si elle est connue. Aucune IA. */
export function regenerateEmail(ctx, jobId) {
  const { db } = ctx;
  const full = getFull(db, jobId);
  const profile = loadProfile(db);
  if (!full || !profile) throw new Error('Offre ou profil introuvable');
  const { app, offer } = full;
  const withLetter = effectiveLetterMode(app, offer).mode !== 'none';
  return buildApplicationEmail({ offer, profile, withLetter, gender: effectiveGender(loadLetterInfo(ctx.config.dataDir).gender, profile), contact: contactFor(db, offer, app.id) });
}

/**
 * Répare les lettres déjà enregistrées avec du texte illisible (ancien bug : modèle .docx lu comme du texte) :
 * elles sont régénérées proprement ; une candidature approuvée dont la lettre était corrompue repasse en « prête » (à relire).
 * Les candidatures déjà envoyées ne sont jamais touchées.
 * @returns {Promise<{ found: number, fixed: number }>}
 */
export async function repairGarbledLetters(ctx, { generate = prepareDocuments } = {}) {
  const { db, logger } = ctx;
  const rows = db.prepare("SELECT job_id, status, cover_letter FROM applications WHERE cover_letter IS NOT NULL AND status IN ('DISCOVERED','REVIEW','READY','APPROVED')").all().filter((r) => isGarbled(r.cover_letter));
  let fixed = 0;
  for (const r of rows) {
    try {
      await generate(ctx, r.job_id, { force: true });
      if (getApplicationByJob(db, r.job_id)?.status === 'APPROVED') setStatus(ctx, r.job_id, 'READY', { note: 'lettre illisible régénérée : à relire' });
      fixed++;
    } catch (e) {
      logger?.log({ source: 'letters', action: 'letter.repair', result: `offre #${r.job_id} : échec`, error: e });
    }
  }
  if (rows.length) logger?.log({ source: 'letters', action: 'letter.repair', result: nb`${fixed}/${rows.length} lettre(s) illisible(s) régénérée(s)` });
  return { found: rows.length, fixed };
}

/** Un modèle PERSONNEL existe-t-il pour cette offre (modèle de son métier, modèle par défaut) ? Sans lui, pas de lettre rédigée automatiquement. */
export function hasPersonalModel(ctx, offer) {
  return Boolean(styleFor(ctx, offer, 'full', '')?.hasTemplate);
}

// marque la rédaction de production (le contrôle « modèle obligatoire » s'applique à elle, pas aux stubs de test)
prepareDocuments.production = true;
