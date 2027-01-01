import fs from 'node:fs';
import zlib from 'node:zlib';
import { norm } from '../util/text.js';
import { zipEntry, zipNames } from '../util/docx.js';
import { detectSkills, skillById } from './taxonomy.js';
import { now } from '../db/index.js';

/**
 * Import du profil LinkedIn par l'EXPORT OFFICIEL de vos données (LinkedIn → Paramètres et confidentialité → Confidentialité des données →
 * « Obtenir une copie de vos données »), reçu sous forme d'archive ZIP de fichiers CSV. Aucune connexion au compte, aucun mot de passe,
 * aucune collecte automatique : c'est vous qui fournissez le fichier. Les données importées sont des DÉCLARATIONS du candidat : elles
 * complètent le profil (expériences, formations, compétences, langues) et servent de source au garde-fou anti-invention.
 */

/** CSV (guillemets, doubles guillemets, retours à la ligne dans un champ) → tableau d'objets selon la ligne d'en-têtes. */
export function parseCsv(text, headerHint = null) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let q = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (c === '"') q = false; else cell += c;
    } else if (c === '"') q = true;
    else if (c === ',') { row.push(cell); cell = ''; } else if (c === '\n' || c === '\r') {
      if (c === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim())) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  // l'en-tête n'est pas toujours la première ligne (certains fichiers commencent par des notes)
  const h = headerHint ? rows.findIndex((r) => headerHint.every((k) => r.map((x) => x.trim()).includes(k))) : 0;
  if (h < 0) return [];
  const head = rows[h].map((x) => x.trim());
  return rows.slice(h + 1).map((r) => Object.fromEntries(head.map((k, i) => [k, (r[i] ?? '').trim()])));
}

const year = (s) => {
  const m = String(s ?? '').match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
};
const clean = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

function bulletsOf(desc) {
  const parts = String(desc ?? '').split(/\r?\n|•|(?:^|\s)[-–]\s+/).map(clean).filter((x) => x.length >= 12);
  return parts.slice(0, 8).map((x) => x.slice(0, 320));
}

/** Fichiers de l'export (ZIP officiel, ou un fichier CSV isolé) → { 'Positions.csv': 'texte', … }. */
export function readExportFiles(buf, filename = '') {
  if (buf.subarray(0, 2).toString('latin1') === 'PK') {
    const out = {};
    for (const name of zipNames(buf)) {
      const base = name.split('/').pop();
      if (!/\.csv$/i.test(base)) continue;
      const data = zipEntry(buf, name);
      if (data) out[base] = data.toString('utf8');
    }
    return out;
  }
  return { [filename.split('/').pop() || 'Positions.csv']: buf.toString('utf8') };
}

/** Données normalisées d'un export LinkedIn. @returns {{ profile, experiences, education, skills, languages, certifications, projects, counts }} */
export function normalizeLinkedin(files) {
  const csv = (name, hint) => {
    const key = Object.keys(files).find((k) => k.toLowerCase() === name.toLowerCase());
    return key ? parseCsv(files[key], hint) : [];
  };
  const p = csv('Profile.csv', ['First Name'])[0] ?? {};
  const experiences = csv('Positions.csv', ['Company Name', 'Title']).map((r) => ({
    title: clean(r['Title']), employer: clean(r['Company Name']), location: clean(r['Location']) || null,
    start: year(r['Started On']), end: year(r['Finished On']), description: clean(r['Description']), bullets: bulletsOf(r['Description']),
  })).filter((e) => e.title && e.employer);
  const education = csv('Education.csv', ['School Name']).map((r) => ({
    degree: clean(r['Degree Name']) || clean(r['School Name']), school: clean(r['School Name']), start: year(r['Start Date']), end: year(r['End Date']), details: clean(`${r['Notes'] ?? ''} ${r['Activities'] ?? ''}`),
  })).filter((e) => e.degree);
  const skills = csv('Skills.csv', ['Name']).map((r) => clean(r['Name'])).filter(Boolean);
  const languages = csv('Languages.csv', ['Name']).map((r) => ({ name: clean(r['Name']), level: clean(r['Proficiency']) || null })).filter((l) => l.name);
  const certifications = csv('Certifications.csv', ['Name']).map((r) => ({ name: clean(r['Name']), authority: clean(r['Authority']) || null, start: year(r['Started On']) })).filter((c) => c.name);
  const projects = csv('Projects.csv', ['Title']).map((r) => ({ title: clean(r['Title']), description: clean(r['Description']), url: clean(r['Url']) || null })).filter((x) => x.title);
  const profile = { first_name: clean(p['First Name']), last_name: clean(p['Last Name']), headline: clean(p['Headline']), summary: clean(p['Summary']), location: clean(p['Geo Location']), industry: clean(p['Industry']) };
  const counts = { experiences: experiences.length, education: education.length, skills: skills.length, languages: languages.length, certifications: certifications.length, projects: projects.length };
  if (!Object.values(counts).some(Boolean) && !profile.headline) throw new Error('Aucune donnée de profil reconnue : utilisez l’archive ZIP « Obtenir une copie de vos données » de LinkedIn (cochez au moins Profil, Postes, Formations, Compétences).');
  return { profile, experiences, education, skills, languages, certifications, projects, counts };
}

// ── Stockage (table linkedin_import) et fusion dans le profil ───────────────────────────────────────────────────
export function saveLinkedin(db, data) {
  db.prepare('INSERT INTO linkedin_import (id, data, imported_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data, imported_at = excluded.imported_at').run(JSON.stringify(data), now());
}
export function loadLinkedin(db) {
  const row = db.prepare('SELECT data, imported_at FROM linkedin_import WHERE id = 1').get();
  return row ? { ...JSON.parse(row.data), imported_at: row.imported_at } : null;
}
export const clearLinkedin = (db) => db.prepare('DELETE FROM linkedin_import WHERE id = 1').run();

/** Importe un export LinkedIn (contenu du fichier) : normalise, enregistre. */
export function importLinkedin(db, buf, filename = '') {
  const data = normalizeLinkedin(readExportFiles(buf, filename));
  saveLinkedin(db, data);
  return data;
}

const LI = { status: 'verified', source: 'linkedin' };

/**
 * Complète un profil avec les données LinkedIn : seuls les éléments ABSENTS du profil (issu des CV) sont ajoutés, chacun marqué
 * `source: 'linkedin'`. Rien n'est modifié ni supprimé dans ce que les CV établissent.
 */
export function mergeLinkedin(profile, li) {
  if (!li) return profile;
  const p = structuredClone(profile);
  let n = 0;
  for (const e of li.experiences ?? []) {
    if (!e.employer) continue; // doublons : réconciliés ensuite (src/profile/reconcile.js), la version la plus complète est gardée
    n++;
    p.experiences.push({ id: `li-exp${n}`, employer: e.employer, title: e.title, location: e.location, start: e.start, end: e.end, bullets: (e.bullets ?? []).map((t, i) => ({ id: `li-exp${n}-b${i + 1}`, text: t, evidence: { ...LI } })), skills: detectSkills(`${e.title} ${e.description}`), evidence: { ...LI } });
  }
  let m = 0;
  for (const d of li.education ?? []) {
    if (!d.degree && !d.school) continue;
    m++;
    p.education.push({ id: `li-edu${m}`, degree: d.school && d.degree !== d.school ? `${d.degree}` : d.degree, start: d.start, end: d.end, details: [d.school, d.details].filter(Boolean).join(' — '), evidence: { ...LI } });
  }
  const have = new Set(p.skills.detected.map((s) => s.id));
  for (const name of li.skills ?? []) {
    for (const id of detectSkills(name)) {
      if (have.has(id)) continue;
      const t = skillById(id);
      if (!t) continue;
      have.add(id);
      p.skills.detected.push({ id, label: t.label, kind: t.kind, status: 'verified', evidence: [{ cv: 'LinkedIn', snippet: name }], snippet: name, portfolio: [] });
    }
  }
  for (const l of li.languages ?? []) if (!p.languages.some((x) => norm(x.name) === norm(l.name))) p.languages.push({ name: l.name, level: l.level, source: 'linkedin' });
  if (!p.headline && li.profile?.headline) p.headline = li.profile.headline;
  if (!p.summary && li.profile?.summary) p.summary = li.profile.summary;
  p.linkedin = { imported_at: li.imported_at, counts: li.counts, added: { experiences: n, education: m } };
  return p;
}

/** Texte de l'export (pour les contrôles de cohérence) : une chaîne contenant postes, formations, compétences, langues. */
export function linkedinText(li) {
  if (!li) return '';
  return [li.profile?.headline, li.profile?.summary, ...(li.experiences ?? []).flatMap((e) => [e.title, e.employer, e.description]), ...(li.education ?? []).flatMap((e) => [e.degree, e.school, e.details]), ...(li.skills ?? []), ...(li.languages ?? []).map((l) => l.name)].filter(Boolean).join('\n');
}
