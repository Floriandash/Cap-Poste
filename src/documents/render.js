import PDFDocument from 'pdfkit';
import { naturalCompany, naturalRole } from '../util/text.js';
import { roleOf } from './letter.js';
import { requiredSkills } from '../matching/heuristics.js';
import { detectSkills } from '../profile/taxonomy.js';
import { repairContactSymbols } from '../util/symbols.js';

const collect = (doc) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.end();
  });

/**
 * « CV adapté » = les MÊMES informations, réordonnées : compétences pertinentes en premier, puces les plus
 * pertinentes en tête de chaque expérience. Aucun texte n'est ajouté, supprimé ni reformulé.
 */
export function arrangeCv(profile, offer) {
  const req = new Set(requiredSkills(offer));
  const rel = (text) => detectSkills(text).filter((id) => req.has(id)).length;
  const stableSort = (arr, f) => arr.map((x, i) => ({ x, i, s: f(x) })).sort((a, b) => b.s - a.s || a.i - b.i).map((o) => o.x);
  return {
    identity: profile.identity,
    headline: profile.headline,
    summary: profile.summary,
    keySkills: stableSort(profile.skills.key, rel),
    tools: stableSort(profile.skills.tools, rel),
    experiences: profile.experiences.map((e) => ({ title: e.title, employer: e.employer, location: e.location, start: e.start, end: e.end, bullets: stableSort(e.bullets.map((b) => b.text), rel) })), // ordre chronologique conservé
    education: profile.education.map((d) => ({ degree: d.degree, start: d.start, end: d.end, details: d.details })),
    languages: profile.languages,
    interests: profile.interests,
  };
}

/** Liste à plat de tous les textes d'un CV arrangé (sert aux contrôles : doit être un réordonnancement du profil). */
export function cvFacts(a) {
  return [a.headline, a.summary, ...a.keySkills, ...a.tools, ...a.experiences.flatMap((e) => [e.title, e.employer, ...e.bullets]), ...a.education.flatMap((d) => [d.degree, d.details]), ...a.languages.flatMap((l) => [l.name, l.level]), ...a.interests].filter(Boolean);
}

export function renderCvPdf(a) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, info: { Title: `CV ${a.identity.full_name}`, Author: a.identity.full_name } });
  const H = (t) => {
    doc.moveDown(0.5).font('Helvetica-Bold').fontSize(10.5).fillColor('#1f3a6e').text(t.toUpperCase()).moveDown(0.15);
    doc.moveTo(doc.x, doc.y).lineTo(doc.page.width - 40, doc.y).strokeColor('#c9d3e6').lineWidth(0.7).stroke().moveDown(0.3);
    doc.fillColor('#111').font('Helvetica').fontSize(9.3);
  };
  const li = (t) => doc.text(`•  ${t}`, { indent: 0, paragraphGap: 0.8 });
  doc.font('Helvetica-Bold').fontSize(20).fillColor('#111').text(a.identity.full_name);
  if (a.headline) doc.font('Helvetica').fontSize(12).fillColor('#444').text(a.headline);
  doc.fontSize(9.5).fillColor('#444').text([a.identity.email, a.identity.phone, a.identity.city].filter(Boolean).join('  ·  '));
  doc.fillColor('#111').font('Helvetica').fontSize(9.3);
  if (a.summary) (H('À propos de moi'), doc.text(a.summary, { align: 'left' }));
  if (a.keySkills.length) (H('Compétences clés'), doc.text(a.keySkills.join('  ·  ')));
  if (a.tools.length) (H('Compétences informatiques'), doc.text(a.tools.join('  ·  ')));
  H('Expériences professionnelles');
  for (const e of a.experiences) {
    doc.font('Helvetica-Bold').fontSize(10).text(`${e.employer}${e.location ? '  ' + e.location : ''}   ${e.start ?? ''}${e.end && e.end !== e.start ? ' - ' + e.end : ''}`);
    doc.font('Helvetica-Oblique').fontSize(9.3).text(e.title).font('Helvetica').moveDown(0.05);
    e.bullets.forEach(li);
    doc.moveDown(0.25);
  }
  H('Formations');
  for (const d of a.education) {
    doc.font('Helvetica-Bold').text(`${d.degree}   ${d.start ?? ''}${d.end && d.end !== d.start ? ' - ' + d.end : ''}`).font('Helvetica');
    if (d.details) doc.text(d.details);
    doc.moveDown(0.15);
  }
  if (a.languages.length) (H('Langues'), doc.text(a.languages.map((l) => `${l.name}${l.level ? ' : ' + l.level : ''}`).join('  ·  ')));
  if (a.interests.length) (H("Centres d'intérêts"), doc.text(a.interests.join('  ·  ')));
  return collect(doc);
}

export const frDate = (d = new Date()) => d.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' });

/** Une ligne de coordonnées : le téléphone ou l'enveloppe en début de ligne est dessiné ; ailleurs, il est écrit en toutes lettres. */
function symbolLine(doc, line, size, gap) {
  const [, icon, rest] = /^\s*([☎✆✉])?\s*(.*)$/.exec(line);
  const text = rest.replace(/[☎✆]\s*/g, 'Tél. : ').replace(/✉\s*/g, 'E-mail : ').replace(/\t/g, '   ');
  if (!icon) return doc.text(text, { lineGap: gap });
  const x = doc.page.margins.left;
  const y = doc.y;
  const s = size * 0.85;
  doc.save().lineWidth(0.8).strokeColor('#111').fillColor('#111');
  if (icon === '✉') doc.rect(x, y + 1, s * 1.3, s * 0.85).moveTo(x, y + 1).lineTo(x + s * 0.65, y + 1 + s * 0.45).lineTo(x + s * 1.3, y + 1).stroke();
  else doc.translate(x, y + 0.5).scale(s / 24).path('M5 1 L10 1 L12 8 L8.500 10 C10 14 11 15 15 16.500 L17 13 L23 15 L23 20 C23 22 21 23 19 23 C9 22 2 15 1 5 C1 3 3 1 5 1 Z').fill();
  doc.restore();
  return doc.text(text, x + s * 1.3 + 6, y, { lineGap: gap }).text('', x, doc.y);
}

export function renderLetterPdf({ text, profile, offer, date = new Date(), city = '', gender = '' }) {
  const id = profile.identity;
  const doc = new PDFDocument({ size: 'A4', margin: 64, info: { Title: `Lettre de motivation ${id.full_name}`, Author: id.full_name } });
  doc.font('Helvetica-Bold').fontSize(11).text(id.full_name).font('Helvetica').fontSize(10).fillColor('#333');
  for (const l of [id.email, id.phone, id.city].filter(Boolean)) doc.text(l);
  doc.fillColor('#111').moveDown(1.2);
  if (offer.company && !/non communiqu/i.test(offer.company)) doc.fontSize(11).text(naturalCompany(offer.company), { align: 'right' }).text('Service recrutement', { align: 'right' });
  doc.fontSize(10).text(city || id.city ? `${city || id.city}, le ${frDate(date)}` : `Le ${frDate(date)}`, { align: 'right' }).moveDown(1.2);
  doc.font('Helvetica-Bold').fontSize(11).text(`Objet : candidature au poste de ${naturalRole(roleOf(offer.title), gender)}`).font('Helvetica').moveDown(1);
  // la lettre tient sur UNE page A4 : la taille du texte s'adapte à la longueur (jamais plus de deux pages)
  const words = text.split(/\s+/).filter(Boolean).length;
  const size = words <= 330 ? 11 : words <= 380 ? 10.5 : words <= 430 ? 10 : 9.5;
  const gap = words <= 330 ? 3 : 2;
  doc.fontSize(size);
  for (const para of repairContactSymbols(text).split(/\n{2,}/)) {
    if (/[☎✆✉]/.test(para)) for (const line of para.split('\n')) symbolLine(doc, line, size, gap);
    else doc.text(para, { align: 'left', lineGap: gap });
    doc.moveDown(words <= 330 ? 0.8 : 0.6);
  }
  return collect(doc);
}
