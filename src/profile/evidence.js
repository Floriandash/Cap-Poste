import { nb } from '../util/accord.js';
import fs from 'node:fs';
import { z } from 'zod';
import { compact } from './verify.js';
import { TAXONOMY, detectSkills, findSkillSnippet, skillById } from './taxonomy.js';
import { safeHttpUrl } from '../util/text.js';

export const PROFILE_SCHEMA_VERSION = 2;

const PortfolioItem = z.object({
  title: z.string().min(2).max(120),
  url: z.string().optional(),
  description: z.string().max(600).optional(),
  skills: z.array(z.string()).optional(),
  employer: z.string().optional(),
  year: z.number().int().optional(),
});

const idOrLabel = (s) => TAXONOMY.find((t) => t.id === s || t.label.toLowerCase() === String(s).toLowerCase())?.id ?? null;

/**
 * Portfolio fourni par le candidat (fichier local hors Git) : [{ "title", "url", "description", "skills": [...], "employer", "year" }].
 * Les éléments invalides sont écartés avec un avertissement ; les compétences doivent exister dans la taxonomie.
 */
export function loadPortfolio(file) {
  const warnings = [];
  if (!file || !fs.existsSync(file)) return { items: [], warnings };
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return { items: [], warnings: [`portfolio illisible : ${e.message}`] };
  }
  const items = [];
  for (const [i, r] of (Array.isArray(raw) ? raw : []).entries()) {
    const p = PortfolioItem.safeParse(r);
    if (!p.success) {
      warnings.push(`portfolio[${i}] ignoré : ${p.error.issues[0]?.message}`);
      continue;
    }
    const skills = (p.data.skills ?? []).map(idOrLabel).filter(Boolean);
    const unknown = (p.data.skills ?? []).filter((s) => !idOrLabel(s));
    if (unknown.length) warnings.push(nb`portfolio « ${p.data.title} » : compétence(s) inconnue(s) ignorée(s) : ${unknown.join(', ')}`);
    items.push({ id: `pf${items.length + 1}`, title: p.data.title, url: safeHttpUrl(p.data.url), description: p.data.description ?? '', skills, employer: p.data.employer ?? null, year: p.data.year ?? null, status: 'declared_by_candidate' });
  }
  return { items, warnings };
}

/**
 * Relie chaque élément du profil à ses sources : CV où il figure (verbatim), extrait lisible pour les compétences,
 * projets du portfolio. Fonction pure : aucune information n'est ajoutée au profil, seulement des preuves.
 * `resumes` : [{ id, label, text }]
 */
export function attachEvidence(profile, resumes, portfolio = []) {
  const p = structuredClone(profile);
  const docs = resumes.map((r) => ({ label: r.label, id: r.id, text: r.text, compact: compact(r.text) }));
  const where = (value) => docs.filter((d) => compact(value) && d.compact.includes(compact(value))).map((d) => d.label);
  for (const e of p.experiences) {
    e.evidence = { status: 'verified', source: 'cv', cv: where(`${e.employer}`).length ? where(e.employer) : where(e.title) };
    for (const b of e.bullets) b.evidence = { status: where(b.text).length ? 'verified' : 'unverified', source: 'cv', cv: where(b.text) };
  }
  for (const d of p.education) d.evidence = { status: where(d.degree).length ? 'verified' : 'unverified', source: 'cv', cv: where(d.degree) };
  p.portfolio = portfolio;
  const pf = (id) => portfolio.filter((x) => x.skills.includes(id)).map((x) => x.id);
  p.skills.detected = p.skills.detected.map((s) => {
    const cv = docs.filter((d) => detectSkills(d.text).includes(s.id));
    const snippet = cv.length ? findSkillSnippet(cv[0].text, s.id) : null;
    return { id: s.id, label: s.label, kind: s.kind, status: cv.length ? 'verified' : 'unverified', evidence: cv.map((d) => ({ cv: d.label, snippet: findSkillSnippet(d.text, s.id) })), snippet, portfolio: pf(s.id) };
  });
  p.skills.user_stated_unconfirmed = (p.skills.user_stated_unconfirmed ?? []).map((s) => ({ ...s, status: 'unconfirmed' }));
  p.schema_version = PROFILE_SCHEMA_VERSION;
  return p;
}

/** Preuves d'une compétence : extraits de CV + projets du portfolio (sert au brief et à l'entretien). */
export function evidenceFor(profile, skillId) {
  const s = profile.skills.detected.find((x) => x.id === skillId);
  if (!s) return null;
  return { label: s.label, cv: [...new Set((s.evidence ?? []).map((e) => e.cv))], snippet: s.snippet ?? null, portfolio: (s.portfolio ?? []).map((id) => profile.portfolio?.find((x) => x.id === id)).filter(Boolean) };
}

/**
 * Contrôle de cohérence « evidence-based » : rien dans le profil ne doit être sans source.
 * @returns {{ok:boolean, issues:string[]}}
 */
export function checkProfileConsistency(profile, resumes) {
  const issues = [];
  const docs = resumes.map((r) => ({ label: r.label, compact: compact(r.text), text: r.text }));
  const inAny = (v) => docs.some((d) => compact(v) && d.compact.includes(compact(v)));
  const ids = new Set();
  for (const e of profile.experiences) {
    if (e.evidence?.source === 'linkedin') continue; // importé de LinkedIn (déclaré par le candidat) : pas de CV à retrouver
    if (ids.has(e.id)) issues.push(`identifiant dupliqué : ${e.id}`);
    ids.add(e.id);
    if (!inAny(e.employer)) issues.push(`employeur sans source : ${e.employer}`);
    if (e.start && e.end && e.start > e.end) issues.push(`dates incohérentes : ${e.employer} ${e.start}-${e.end}`);
    for (const b of e.bullets) {
      if (ids.has(b.id)) issues.push(`identifiant dupliqué : ${b.id}`);
      ids.add(b.id);
      if (!inAny(b.text)) issues.push(`réalisation sans source : ${b.text.slice(0, 60)}`);
      if (b.evidence && b.evidence.status !== 'verified') issues.push(`réalisation non vérifiée : ${b.text.slice(0, 60)}`);
    }
  }
  for (const d of profile.education) if (d.evidence?.source !== 'linkedin' && !inAny(d.degree)) issues.push(`diplôme sans source : ${d.degree}`);
  const unconfirmed = new Set((profile.skills.user_stated_unconfirmed ?? []).map((s) => s.id));
  for (const s of profile.skills.detected) {
    if (!docs.some((d) => detectSkills(d.text).includes(s.id)) && !s.evidence?.some?.((x) => x.cv === 'LinkedIn')) issues.push(`compétence sans preuve dans les CV : ${s.label}`);
    if (unconfirmed.has(s.id)) issues.push(`compétence à la fois détectée et « non confirmée » : ${s.label}`);
  }
  for (const id of profile.skills.confirmed_by_candidate ?? []) if (!skillById(id)) issues.push(`compétence confirmée inconnue : ${id}`);
  for (const l of profile.languages) if (l.source !== 'linkedin' && !inAny(l.name)) issues.push(`langue sans source : ${l.name}`);
  for (const it of profile.portfolio ?? []) {
    if (it.status !== 'declared_by_candidate') issues.push(`portfolio « ${it.title} » : statut inattendu`);
    for (const sk of it.skills) if (!skillById(sk)) issues.push(`portfolio « ${it.title} » : compétence inconnue ${sk}`);
  }
  return { ok: issues.length === 0, issues };
}
