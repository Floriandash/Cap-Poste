import test from 'node:test';
import assert from 'node:assert/strict';
import { reconcileProfile, sameExperience, sameEducation, keyOfExperience } from '../src/profile/reconcile.js';
import { mergeLinkedin } from '../src/profile/linkedin.js';
import { hideItem, unhideItem, loadManual } from '../src/profile/manual.js';
import { openDb } from '../src/db/index.js';
import { tmpDir } from './helpers.js';

const cvExp = (over = {}) => ({ id: 'e1', employer: 'Mairie de Suresnes', title: 'Chargée de communication', start: '2021', end: '2023', bullets: [{ id: 'b1', text: 'Newsletter mensuelle', evidence: { source: 'cv' } }], evidence: { source: 'cv', status: 'verified' }, ...over });
const liExp = (over = {}) => ({ id: 'li-exp1', employer: 'Ville de Suresnes', title: 'Chargé de communication digitale', start: '2021', end: '2023', bullets: [{ id: 'b', text: 'Newsletter mensuelle', evidence: { source: 'linkedin' } }, { id: 'c', text: 'Réseaux sociaux (4 comptes)', evidence: { source: 'linkedin' } }], evidence: { source: 'linkedin' }, ...over });
const base = (experiences, education = []) => ({ identity: {}, experiences, education, skills: { detected: [] } });

test('même expérience dans le CV et LinkedIn : une seule ligne, la version la plus complète (LinkedIn ici)', () => {
  assert.ok(sameExperience(cvExp(), liExp()), 'employeur « Mairie de Suresnes » ≈ « Ville de Suresnes »');
  const p = reconcileProfile(base([cvExp(), liExp()]), {});
  assert.equal(p.experiences.length, 1);
  assert.equal(p.experiences[0].evidence.source, 'linkedin');
  assert.equal(p.linkedin ?? null, null, 'pas de bloc linkedin sans import');
});

test('à contenu égal : LinkedIn l’emporte ; CV plus complet : le CV reste', () => {
  const same = reconcileProfile(base([cvExp({ bullets: [{ id: 'b', text: 'Newsletter', evidence: {} }] }), liExp({ bullets: [{ id: 'b', text: 'Newsletter', evidence: {} }] })]));
  assert.equal(same.experiences[0].evidence.source, 'linkedin');
  const cvRicher = reconcileProfile(base([cvExp(), liExp({ bullets: [{ id: 'b', text: 'Newsletter', evidence: {} }] })]));
  assert.equal(cvRicher.experiences[0].evidence.source, 'cv');
});

test('deux postes différents chez le même employeur restent distincts', () => {
  const p = reconcileProfile(base([cvExp({ title: 'Assistante', start: '2019', end: '2020' }), cvExp({ id: 'e2', title: 'Chargée de communication', start: '2022', end: '2024' })]));
  assert.equal(p.experiences.length, 2);
});

test('formations : même diplôme (CV et LinkedIn) → une seule', () => {
  const cv = { id: 'edu1', degree: 'Master Communication', start: null, end: '2020', details: 'Université Paris 8', evidence: { source: 'cv' } };
  const li = { id: 'li-edu1', degree: 'Master Communication', start: '2018', end: '2020', details: 'Université Paris 8 — communication', evidence: { source: 'linkedin' } };
  assert.ok(sameEducation(cv, li));
  assert.equal(reconcileProfile(base([], [cv, li])).education.length, 1);
});

test('mergeLinkedin ne saute plus les doublons à la fusion : la réconciliation tranche', () => {
  const cv = base([cvExp()]);
  const merged = mergeLinkedin(cv, { experiences: [{ employer: 'Ville de Suresnes', title: 'Chargé de communication digitale', start: '2021', end: '2023', bullets: ['Newsletter mensuelle', 'Réseaux sociaux'] }], education: [], skills: [], languages: [], profile: {} });
  assert.equal(merged.experiences.length, 2, 'les deux versions arrivent à la fusion');
  assert.equal(reconcileProfile(merged).experiences.length, 1, 'puis une seule est gardée');
});

test('masquer un élément du CV le retire ; le rétablir le fait revenir ; LinkedIn n’a pas de masquage', () => {
  const db = openDb(`${tmpDir()}/h.db`);
  const exp = cvExp();
  hideItem(db, 'experiences', keyOfExperience(exp), 'Chargée — Mairie');
  const m = loadManual(db);
  assert.deepEqual(reconcileProfile(base([exp]), m.hidden).experiences, []);
  assert.equal(m.hiddenLabels[`experiences:${keyOfExperience(exp)}`], 'Chargée — Mairie');
  unhideItem(db, 'experiences', keyOfExperience(exp));
  assert.equal(reconcileProfile(base([exp]), loadManual(db).hidden).experiences.length, 1);
});

test('doublons annoncés : le décompte des écartés remonte pour le message d’import', () => {
  const p = reconcileProfile(base([cvExp(), liExp()], []));
  assert.equal(p.duplicates.experiences, 1);
  assert.equal(p.duplicates.education, 0);
});
