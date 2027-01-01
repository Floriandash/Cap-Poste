import { safeJson, ACTIVE_RESUME_SQL } from '../db/jobs.js';
import { loadLinkedin, mergeLinkedin } from './linkedin.js';
import { loadManual, mergeManual } from './manual.js';
import { reconcileProfile } from './reconcile.js';
import fs from 'node:fs';
import path from 'node:path';
import { now } from '../db/index.js';
import { sha256, norm } from '../util/text.js';
import { extractPdfText } from './extract-text.js';
import { parseCvText } from './parse-cv.js';
import { buildCorpus, repairSpacing, verifyProfile, findDiscrepancies } from './verify.js';

import { AiProfileSchema } from './schema.js';
import { pdfBlock } from '../llm/client.js';
import { attachEvidence, loadPortfolio, PROFILE_SCHEMA_VERSION } from './evidence.js';
import { splitVariants } from './split.js';
import { yearsOfExperience } from './years.js';
import { detectGender } from './gender.js';
import { detectSkills, skillById } from './taxonomy.js';
import { canUse } from '../llm/util.js';

const AI_SYSTEM = `Tu extrais le contenu factuel de CV (PDF) en données structurées.
Règles strictes :
- Recopie les textes MOT POUR MOT depuis le CV (puces, intitulés, employeurs, diplômes). Ne reformule pas, ne corrige pas, ne complète pas.
- N'ajoute AUCUNE expérience, compétence, diplôme, chiffre ou outil absent du CV.
- Si une information est absente, utilise null ou une liste vide.
- Les CV fournis peuvent être des variantes d'un même CV : produis une seule extraction, en recopiant la formulation du CV le plus complet.`;

/** Orientation d'un CV : « business » si son titre / son contenu est commercial, « communication » sinon. */
export function orientationOf(text, headline = null) {
  const head = norm(`${headline ?? ''} ${String(text).slice(0, 500)}`);
  const ids = detectSkills(text);
  const sales = ids.filter((id) => skillById(id)?.group === 'vente').length;
  const other = ids.length - sales;
  if (/business developer|developpement commercial|ingenieur d affaires|charge d affaires|commercial b2b/.test(head)) return { orientation: 'business', sales, other };
  if (sales >= 5 && sales >= other / 2) return { orientation: 'business', sales, other };
  return { orientation: other ? 'communication' : 'inconnue', sales, other };
}

const slug = (s) => s.toLowerCase().normalize('NFD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

function toStructuredProfile({ parsed, corpusAll, warnings }) {
  const experiences = parsed.experiences.map((e, i) => ({
    id: `exp${i + 1}`,
    employer: e.employer,
    title: e.title,
    location: e.location || null,
    start: e.start ?? e.period?.start ?? null,
    end: e.end ?? e.period?.end ?? null,
    bullets: e.bullets.map((b, j) => ({ id: `exp${i + 1}-b${j + 1}`, text: repairSpacing(typeof b === 'string' ? b : b.text, corpusAll) })),
  }));
  for (const e of experiences) e.skills = detectSkills([e.title, ...e.bullets.map((b) => b.text)].join(' . '));
  return {
    schema_version: 1,
    identity: {
      full_name: parsed.identity.fullName,
      first_name: parsed.identity.fullName?.split(' ')[0] ?? null,
      last_name: parsed.identity.fullName?.split(' ').slice(1).join(' ') || null,
      email: parsed.identity.email,
      phone: parsed.identity.phone,
      city: parsed.identity.city,
    },
    headline: parsed.headline,
    summary: parsed.summary ? repairSpacing(parsed.summary, corpusAll) : null,
    experiences,
    education: parsed.education.map((d, i) => ({ id: `edu${i + 1}`, degree: d.degree, start: d.period?.start ?? d.start ?? null, end: d.period?.end ?? d.end ?? null, details: d.details || '' })),
    skills: { key: parsed.keySkills, tools: parsed.tools },
    languages: parsed.languages,
    interests: parsed.interests,
    warnings,
  };
}

/**
 * Importe un ou plusieurs CV PDF : extraction du texte, enregistrement (table resumes),
 * construction + vérification du profil candidat (table candidate_profile).
 */
export async function importResumes({ db, config, llm, logger }, files, { overridesPath } = {}) {
  const log = logger?.log ?? (() => {});
  const resumes = [];
  const notes = [];
  // surcharges facultatives par CV (fichier local hors Git) : { "<label>": { "orientation": "business", "ats": true, "ignore": false } }
  const metaPath = path.join(config.cvDir, 'resumes.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};

  // 1. un PDF peut contenir plusieurs variantes d'une page : on les sépare (jamais de doublons envoyés à un recruteur)
  const units = [];
  for (const file of files) {
    const abs = path.resolve(file);
    const split = await splitVariants(abs, path.join(config.cvDir, '_variants'));
    if (split) {
      notes.push(`${path.basename(abs)} contient ${split.pages} variantes d'une page : séparées en ${split.pages} CV distincts (data/cv/_variants/).`);
      for (const v of split.variants) units.push({ abs: v.file, label: `${path.basename(abs, path.extname(abs))}-p${v.page}`, variantOf: path.basename(abs), page: v.page, text: v.text });
    } else units.push({ abs, label: path.basename(abs, path.extname(abs)) });
  }

  for (const u of units) {
    if (meta[u.label]?.ignore) {
      notes.push(`${u.label} ignoré (resumes.json).`);
      continue;
    }
    const buf = fs.readFileSync(u.abs);
    const hash = sha256(buf);
    const text = u.text ?? (await extractPdfText(u.abs)).text;
    const parsed = parseCvText(text);
    const o = orientationOf(text, parsed.headline);
    const ov = meta[u.label] ?? {};
    const analysis = {
      pages: u.page ? 1 : (await extractPdfText(u.abs)).pages,
      chars: text.length,
      ats_friendly: ov.ats ?? parsed.quality.ok,
      layout: (ov.ats ?? parsed.quality.ok) ? 'linéaire (lisible par les ATS)' : 'deux colonnes / visuel (ordre de lecture brouillé pour les ATS)',
      headline: parsed.headline ?? (/business developer/i.test(text.slice(0, 300)) ? 'Business Developer junior' : null),
      orientation: ov.orientation ?? o.orientation,
      targets: Array.isArray(ov.targets) && ov.targets.length ? ov.targets : null, // association choisie CV ↔ métier(s)
      variant_of: u.variantOf ?? null,
      skills: detectSkills(text),
    };
    const existing = db.prepare('SELECT id, analysis FROM resumes WHERE sha256 = ?').get(hash);
    let id;
    if (existing) {
      id = existing.id;
      // ce qui a été VALIDÉ ou REFUSÉ par vous (fiche du CV), et votre association de métiers, ne sont jamais écrasés par une relecture
      const prev = safeJson(existing.analysis, {});
      analysis.review = prev.review ?? null;
      analysis.targets = ov.targets ?? prev.targets ?? null;
      if (prev.archived) analysis.archived = true;
      db.prepare('UPDATE resumes SET label=?, filename=?, path=?, text=?, analysis=? WHERE id=?').run(u.label, path.basename(u.abs), u.abs, text, JSON.stringify(analysis), id);
    } else {
      id = db.prepare('INSERT INTO resumes (label, filename, path, sha256, text, analysis, created_at) VALUES (?,?,?,?,?,?,?)').run(u.label, path.basename(u.abs), u.abs, hash, text, JSON.stringify(analysis), now()).lastInsertRowid;
    }
    resumes.push({ id, label: u.label, abs: u.abs, buf, text, parsed, analysis });
    log({ source: 'import-cv', offer: u.label, action: 'resume.import', result: `${existing ? 'mis à jour' : 'ajouté'} · orientation ${analysis.orientation}` });
  }

  const texts = resumes.map((r) => r.text);
  const corpusAll = buildCorpus(texts);
  const warnings = [];
  let profile;
  let builtBy;

  if (canUse(llm, 'profile')) {
    try {
      const ai = await llm.json({
        system: AI_SYSTEM,
        content: [...resumes.map((r) => pdfBlock(r.abs, r.label)), { type: 'text', text: 'Extrais le profil structuré de ce candidat.' }],
        schema: AiProfileSchema,
        task: 'profile',
      });
      const base = parseCvText(resumes.find((r) => r.parsed.quality.ok)?.text ?? texts[0]);
      profile = toStructuredProfile({
        parsed: {
          identity: { fullName: ai.full_name, email: base.identity.email, phone: base.identity.phone, city: base.identity.city },
          headline: ai.headline,
          summary: ai.summary,
          keySkills: ai.key_skills,
          tools: ai.tools,
          languages: ai.languages.map((l) => ({ name: l.name, level: l.level })),
          interests: ai.interests,
          experiences: ai.experiences.map((e) => ({ employer: e.employer, title: e.title, location: e.location, start: e.start_year, end: e.end_year, bullets: e.bullets })),
          education: ai.education.map((d) => ({ degree: d.degree, start: d.start_year, end: d.end_year, details: d.details })),
        },
        corpusAll,
        warnings,
      });
      builtBy = 'ai';
    } catch (e) {
      log({ source: 'import-cv', action: 'profile.ai', result: 'repli sur le parseur', error: e });
    }
  }
  let partial = false;
  if (!profile) {
    let best = [...resumes]
      .filter((r) => r.parsed.quality.ok)
      .sort((a, b) => b.parsed.quality.experiences - a.parsed.quality.experiences || Number(b.analysis.orientation === 'communication') - Number(a.analysis.orientation === 'communication'))[0];
    let parsed = best?.parsed;
    if (!best) {
      // mise en page difficile : on garde ce qui est sûr plutôt que de tout refuser (rien n'est deviné, et vous complétez dans « Mon profil »)
      if (texts.join('').replace(/\s/g, '').length < 80) {
        throw new Error('Ce PDF ne contient pas de texte lisible (c’est sans doute une image). Exportez votre CV en PDF depuis Word, LibreOffice ou Canva, puis ajoutez-le de nouveau.');
      }
      best = [...resumes].sort((a, b) => b.parsed.quality.withBullets - a.parsed.quality.withBullets || b.text.length - a.text.length)[0];
      // une expérience n'est reprise que si son poste ET son employeur sont lus ; si la moitié ou plus manque, la lecture est brouillée : aucune
      const complete = best.parsed.experiences.filter((e) => e.title && e.employer);
      parsed = { ...best.parsed, experiences: complete.length * 2 > best.parsed.experiences.length ? complete : [] };
      partial = true;
      warnings.push(`CV lu en partie seulement (mise en page complexe ou rubriques non reconnues) : ${parsed.experiences.length} expérience(s) reprise(s). Vérifiez « Mon profil » et complétez ce qui manque, ou connectez une IA pour une lecture complète.`);
    }
    const others = resumes.filter((r) => r !== best).map((r) => r.text);
    profile = toStructuredProfile({ parsed, corpusAll: buildCorpus(others.length ? others : texts), warnings });
    builtBy = `${partial ? 'parser-partiel' : 'parser'}(${best.label})`;
  }

  // Dates en années — puis vérification anti-invention contre le texte de TOUS les CV
  const checked = verifyProfile(
    {
      ...profile,
      experiences: profile.experiences,
      skills: profile.skills,
    },
    texts,
  );
  profile = checked.profile;
  for (const r of checked.removed) warnings.push(`Élément non retrouvé dans les CV, retiré : ${r.path} — « ${String(r.value).slice(0, 80)} »`);
  for (const d of findDiscrepancies(profile, resumes.map((r) => r.text))) {
    warnings.push(`Écart entre vos CV (${d.kind}) : « ${d.profileValue} » ≠ « ${d.otherCv} » — harmonisez vos CV.`);
  }

  // Compétences : détectées UNIQUEMENT si présentes dans un CV
  const detected = [...new Set(detectSkills(texts.join('\n')))];
  profile.skills.detected = detected.map((id) => ({ id, label: skillById(id).label, kind: skillById(id).kind }));

  // Surcharges explicites du candidat (fichier local non versionné) — ex. compétences confirmées
  const ovPath = overridesPath ?? path.join(config.dataDir, 'profile-overrides.json');
  if (fs.existsSync(ovPath)) {
    const ov = JSON.parse(fs.readFileSync(ovPath, 'utf8'));
    if (ov.phone) profile.identity.phone = ov.phone;
    if (ov.email) profile.identity.email = ov.email;
    profile.skills.confirmed_by_candidate = ov.confirmed_skills ?? [];
    profile.overrides_applied = ovPath;
  }

  // Compétences déclarées par la personne mais absentes des CV (« stated_skills » du même fichier, sinon celles déjà enregistrées) :
  // signal faible pour le matching, jamais dans les lettres.
  const ov = profile.overrides_applied ? JSON.parse(fs.readFileSync(ovPath, 'utf8')) : {};
  const stated = ov.stated_skills ?? (loadProfile(db)?.skills.user_stated_unconfirmed ?? []).map((s) => s.id);
  profile.skills.user_stated_unconfirmed = [...new Set(stated)]
    .filter((id) => skillById(id) && !detected.includes(id))
    .map((id) => ({ id, label: skillById(id).label, note: 'déclarée par vous, absente des CV' }));
  for (const s of profile.skills.user_stated_unconfirmed) warnings.push(`« ${s.label} » : ${s.note}. Jamais utilisée dans les lettres.`);

  profile.experience_years_estimate = yearsOfExperience(profile.experiences);
  // genre : seulement si un CV le dit (civilité) ; sinon la lettre reste au masculin par défaut
  profile.identity.gender = resumes.map((r) => detectGender(r.text)).find(Boolean) ?? null;
  // titres de poste par orientation de CV (ex. « Chargé de communication » / « Business Developer junior »)
  profile.headlines = {};
  for (const r of resumes) if (r.analysis.headline && !profile.headlines[r.analysis.orientation]) profile.headlines[r.analysis.orientation] = r.analysis.headline;
  const pf = loadPortfolio(path.join(config.dataDir, 'portfolio.json'));
  for (const w of pf.warnings) warnings.push(w);
  profile = attachEvidence(profile, resumes.map((r) => ({ id: r.id, label: r.label, text: r.text })), pf.items);
  profile.meta = { built_at: now(), built_by: builtBy, resume_ids: resumes.map((r) => r.id), verified: true, verification_removed: checked.removed.length, warnings };
  profile.warnings = undefined;

  db.prepare(`INSERT INTO candidate_profile (id, data, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`).run(JSON.stringify(profile), now());
  log({ source: 'import-cv', action: 'profile.build', result: `${profile.experiences.length} expériences, ${profile.skills.detected.length} compétences (${builtBy})` });
  return { profile, resumes: resumes.map(({ id, label, analysis }) => ({ id, label, analysis })), warnings: [...notes, ...warnings], builtBy, partial };
}

/** Charge le profil ; un profil enregistré avant l'ajout des preuves (schema_version < 2) est enrichi à la volée. */
function loadManualSafe(db) {
  try {
    return loadManual(db);
  } catch {
    return null; // base ancienne : la table est créée à l'ouverture
  }
}

function loadLinkedinSafe(db) {
  try {
    return loadLinkedin(db);
  } catch {
    return null; // base ancienne : la table est créée à l'ouverture, sinon aucun import
  }
}

export function loadProfile(db) {
  const row = db.prepare('SELECT data FROM candidate_profile WHERE id = 1').get();
  if (!row) return null;
  let profile = JSON.parse(row.data);
  if ((profile.schema_version ?? 1) < PROFILE_SCHEMA_VERSION) profile = attachEvidence(profile, db.prepare(`SELECT id, label, text FROM resumes WHERE ${ACTIVE_RESUME_SQL} ORDER BY id`).all(), profile.portfolio ?? []);
  const manual = loadManualSafe(db);
  return reconcileProfile(mergeManual(mergeLinkedin(profile, loadLinkedinSafe(db)), manual), manual?.hidden ?? {}); // données LinkedIn importées : complètent le profil, sans rien modifier de ce que les CV établissent
}
