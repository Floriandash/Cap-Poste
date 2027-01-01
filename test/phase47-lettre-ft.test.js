import test from 'node:test';
import assert from 'node:assert/strict';
import { fitToLimit, maxCharsFor, validateLetter, FT_LETTER_MAX_CHARS, assembleLetter } from '../src/documents/letter.js';
import { effectiveGender } from '../src/documents/letter-info.js';
import { detectGender } from '../src/profile/gender.js';
import { templateLetter } from '../src/documents/letter.js';

const base = (extra = {}) => ({ identity: { full_name: 'X' }, headline: null, summary: null, experiences: [], education: [], skills: { detected: [] }, languages: [], ...extra });
const para = (w) => Array.from({ length: w }, (_, i) => `mot${i}`).join(' ') + '.';

test('France Travail : lettre (toutes longueurs) ramenée sous 1500 caractères, texte complet et signature gardée', () => {
  const long = assembleLetter([para(120), para(120), para(120), para(120)], { identity: { full_name: 'Jeanne Test' } });
  assert.ok(long.length > 1500);
  const out = fitToLimit(long, FT_LETTER_MAX_CHARS);
  assert.ok(out.length <= 1500, `${out.length} caractères`);
  assert.match(out, /^Madame, Monsieur,\n\n/);
  assert.match(out, /Cordialement,\nJeanne Test$/);
  assert.match(out, /\.\n\nCordialement,/, 'coupe propre, en fin de phrase');
});

test('limite : seulement pour les offres France Travail ; les autres offres ne sont pas limitées', () => {
  assert.equal(maxCharsFor({ source: 'francetravail' }, 'short'), 1500);
  assert.equal(maxCharsFor({ source: 'service-public' }, 'short'), 1500, 'message court : limité partout');
  assert.equal(maxCharsFor({ source: 'francetravail' }, 'full'), null, 'la lettre n’est pas limitée');
  const bad = 'Madame, Monsieur,\n\n' + 'x'.repeat(1600) + '\n\nCordialement,\nJ';
  assert.ok(validateLetter(bad, { offer: { title: 'Chargé de communication', source: 'francetravail' }, profile: base(), maxChars: 1500 }).some((i) => /1500 maximum/.test(i)));
});

test('genre : votre choix, sinon celui du CV, sinon masculin', () => {
  assert.equal(effectiveGender(''), 'masculin');
  assert.equal(effectiveGender('masculin'), 'masculin');
  assert.equal(effectiveGender('féminin'), 'féminin');
  assert.equal(effectiveGender('', { identity: { gender: 'féminin' } }), 'féminin', 'CV : civilité détectée');
  assert.equal(effectiveGender('masculin', { identity: { gender: 'féminin' } }), 'masculin', 'votre choix l’emporte');
  assert.equal(detectGender('Madame Jeanne Test\nChargée de communication'), 'féminin');
  assert.equal(detectGender('M. Jean Test\nChargé de communication'), 'masculin');
  assert.equal(detectGender('Jeanne Test, chargée de communication'), null, 'sans civilité : pas de déduction');
});

test('lettre courte France Travail : jamais plus de 1500 caractères (impératif), mais pas un message minuscule', () => {
  const offer = { title: 'Chargé de communication', company: 'Mairie', source: 'francetravail' };
  const prof = base({ experiences: [{ id: 'e1', title: 'Chargé de communication', employer: 'Exemple', start: '2020', end: '2023', bullets: [{ id: 'b', text: 'Animation des réseaux sociaux et de la newsletter.', evidence: { status: 'verified' } }], evidence: { status: 'verified' } }] });
  const paras = templateLetter({ offer, profile: prof, mode: 'short', compact: true });
  const text = fitToLimit(assembleLetter(paras, prof), maxCharsFor(offer));
  assert.ok(text.length <= 1500, `${text.length} caractères`);
  assert.match(text, /Cordialement,/);
});


test('passionné : toujours signalé (formule à éviter), même si elle figure dans le profil', () => {
  const text = 'Madame, Monsieur,\n\nJe suis passionné par la communication et le poste de chargé de communication m’intéresse.\n\nCordialement,\nX';
  assert.ok(validateLetter(text, { offer: { title: 'Chargé de communication' }, profile: base({ summary: 'Je suis passionné.' }) }).some((i) => /passionné/.test(i)));
});
