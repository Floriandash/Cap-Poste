import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { parseCvText } from '../src/profile/parse-cv.js';
import { verifyProfile, repairSpacing, buildCorpus, findDiscrepancies } from '../src/profile/verify.js';
import { detectSkills } from '../src/profile/taxonomy.js';
import { importResumes, loadProfile } from '../src/profile/build.js';
import { locationScore } from '../src/util/geo.js';
import { normalizeUrl, norm } from '../src/util/text.js';
import { FAKE_CV_LINES, makeCvPdf, makeCtx } from './helpers.js';

const CV_TEXT = FAKE_CV_LINES.join('\n');

test('parseCvText : identité, expériences, puces, formations, langues', () => {
  const p = parseCvText(CV_TEXT);
  assert.equal(p.identity.fullName, 'Jeanne Exemple');
  assert.equal(p.identity.email, 'jeanne.exemple@example.org');
  assert.equal(p.identity.phone, '06 00 00 00 00');
  assert.equal(p.identity.city, 'Suresnes');
  assert.equal(p.experiences.length, 2);
  assert.equal(p.experiences[0].employer, 'Mairie de Testville');
  assert.equal(p.experiences[0].title, 'Chargée de communication');
  assert.deepEqual([p.experiences[0].period.start, p.experiences[0].period.end], [2024, 2025]);
  assert.equal(p.experiences[1].employer, 'Association Démo');
  assert.equal(p.experiences[1].location, 'Paris');
  assert.equal(p.experiences[1].bullets.length, 2);
  assert.equal(p.education.length, 2);
  assert.match(p.education[0].details, /École B/);
  assert.deepEqual(p.languages, [{ name: 'Français', level: 'Langue maternelle' }, { name: 'Anglais', level: 'B2' }]);
  assert.ok(p.quality.ok);
});

test('un nom de commune dans le nom de l’employeur n’est pas pris pour la localisation', () => {
  const p = parseCvText('Jeanne Exemple\nEXPÉRIENCES PROFESSIONNELLES\nMaison de quartier de Nanterre 2025 - 2026\nChargé de communication\n• Une puce');
  assert.equal(p.experiences[0].employer, 'Maison de quartier de Nanterre');
  assert.equal(p.experiences[0].location, null);
});

test('detectSkills : uniquement les alias réellement présents', () => {
  const ids = detectSkills('Gestion du site (WordPress) et relations presse. Anglais B2.');
  assert.ok(ids.includes('wordpress') && ids.includes('relations-presse') && ids.includes('anglais'));
  assert.ok(!ids.includes('photoshop') && !ids.includes('indesign') && !ids.includes('m365'));
});

test('verifyProfile retire tout ce qui est absent des CV (anti-invention)', () => {
  const base = parseCvText(CV_TEXT);
  const profile = {
    experiences: [
      ...base.experiences.map((e) => ({ ...e, bullets: e.bullets.map((t) => ({ text: t })) })),
      { employer: 'Google', title: 'Directrice communication', bullets: [{ text: 'Piloté un budget de 5 M€' }] },
    ],
    education: [...base.education, { degree: 'Doctorat en astrophysique', details: '' }],
    skills: { key: [...base.keySkills, 'Maîtrise de Photoshop'], tools: base.tools },
    languages: [...base.languages, { name: 'Japonais', level: 'C1' }],
    interests: base.interests,
    summary: base.summary,
  };
  const r = verifyProfile(profile, [CV_TEXT]);
  assert.equal(r.profile.experiences.length, 2);
  assert.ok(!r.profile.education.some((d) => /Doctorat/.test(d.degree)));
  assert.ok(!r.profile.skills.key.includes('Maîtrise de Photoshop'));
  assert.ok(!r.profile.languages.some((l) => l.name === 'Japonais'));
  assert.ok(r.removed.length >= 4);
  assert.equal(verifyProfile({ ...profile, experiences: profile.experiences.slice(0, 2), education: base.education, skills: { key: base.keySkills, tools: base.tools }, languages: base.languages }, [CV_TEXT]).ok, true);
});

test('repairSpacing corrige les artefacts d’extraction via un autre CV', () => {
  const corpus = buildCorpus(['Veille et appui à la ligne\néditoriale et à la stratégie de contenu']);
  assert.equal(repairSpacing('Veille et appui à laligne éditoriale et à lastratégie de contenu', corpus), 'Veille et appui à la ligne éditoriale et à la stratégie de contenu');
  assert.equal(repairSpacing('Texte absent du corpus entièrement', corpus), 'Texte absent du corpus entièrement');
});

test('repairSpacing conserve la ponctuation de bord (parenthèse fermante, points de suspension)', () => {
  const corpus = buildCorpus(['Création de contenus et newsletters (Brevo,\nCanva) et plus']);
  assert.equal(repairSpacing('Création de contenus et newsletters (Brevo, Canva)', corpus), 'Création de contenus et newsletters (Brevo, Canva)');
  const c2 = buildCorpus(['Conception de supports (audience\nsolennelle, événements du quartier...)']);
  assert.equal(repairSpacing('Conception de supports (audience solennelle, événements du quartier...)', c2), 'Conception de supports (audience solennelle, événements du quartier...)');
});

test('findDiscrepancies signale les formulations divergentes entre CV', () => {
  const d = findDiscrepancies({ experiences: [{ employer: 'Maison de quartier de Nanterre' }], education: [] }, ['Maison de Nanterre / 2025 - 2026']);
  assert.equal(d.length, 1);
});

test('import de PDF : profil construit, enregistré, sans appel IA', async () => {
  const ctx = makeCtx();
  const f1 = path.join(ctx.dir, 'cv', 'CV_ATS.pdf');
  await makeCvPdf(f1);
  const res = await importResumes(ctx, [f1]);
  assert.equal(res.builtBy, 'parser(CV_ATS)');
  const stored = loadProfile(ctx.db);
  assert.equal(stored.identity.full_name, 'Jeanne Exemple');
  assert.equal(stored.experiences.length, 2);
  assert.ok(stored.experience_years_estimate >= 2);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c, 1);
  assert.ok(stored.skills.detected.some((s) => s.id === 'canva'));
  // ré-import = idempotent (même sha256)
  await importResumes(ctx, [f1]);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c, 1);
});

test('import avec IA : une expérience inventée par le modèle est neutralisée', async () => {
  const fakeLlm = {
    available: true,
    model: 'fake',
    json: async () => ({
      full_name: 'Jeanne Exemple',
      headline: 'Chargée de communication',
      summary: null,
      experiences: [
        { employer: 'Mairie de Testville', title: 'Chargée de communication', location: null, start_year: 2024, end_year: 2025, bullets: ['Animation du compte LinkedIn de la mairie (+1 200 abonnés)', 'A doublé l’audience en 3 mois'] },
        { employer: 'Banque Imaginaire', title: 'Directrice de la communication', location: null, start_year: 2019, end_year: 2021, bullets: ['Pilotage d’une équipe de 12 personnes'] },
      ],
      education: [{ degree: 'Licence information-communication (Bac +3)', start_year: 2017, end_year: 2020, details: 'Université C' }],
      key_skills: ['Communication corporate', 'Expert SEO'],
      tools: ['Canva'],
      languages: [{ name: 'Français', level: 'Langue maternelle' }],
      interests: [],
    }),
  };
  const ctx = makeCtx({ llm: fakeLlm });
  const f = path.join(ctx.dir, 'cv', 'cv.pdf');
  await makeCvPdf(f);
  const { profile, warnings } = await importResumes(ctx, [f]);
  assert.deepEqual(profile.experiences.map((e) => e.employer), ['Mairie de Testville']);
  assert.equal(profile.experiences[0].bullets.length, 1);
  assert.ok(!profile.skills.key.includes('Expert SEO'));
  assert.ok(warnings.some((w) => /Banque Imaginaire/.test(w)));
  assert.ok(warnings.some((w) => /Expert SEO/.test(w)));
});

test('locationScore : plus l’offre est proche de votre ville, plus la note est haute', () => {
  const policy = { home: 'Suresnes', maxDistanceKm: 25 };
  const s = (l, extra = {}) => locationScore({ location: l, ...extra }, policy).score;
  assert.ok(s('92 - SURESNES') >= s('75 - PARIS 8E ARRONDISSEMENT'));
  assert.ok(s('75 - PARIS 8E ARRONDISSEMENT') > s('69 - LYON 3E'));
  assert.equal(s('69 - LYON 3E', { remote: 'télétravail complet' }), 85);
  assert.equal(locationScore({ location: '93 - CLICHY-SOUS-BOIS' }, policy).commune, null);
  assert.match(locationScore({ location: '75 - PARIS' }).detail, /de Paris/, 'sans réglage : Paris');
});

test('normalizeUrl retire le tracking et le fragment', () => {
  assert.equal(normalizeUrl('https://www.Example.com/job/1/?utm_source=x&b=2&a=1#top'), 'https://example.com/job/1?a=1&b=2');
  assert.equal(norm('Chargé(e) de Communication – Œuvre'), 'charge e de communication oeuvre');
});
