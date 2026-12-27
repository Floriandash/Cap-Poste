import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { generateLetter, FT_LETTER_MAX_CHARS } from '../src/documents/letter.js';

const LONG_MODEL = Array.from({ length: 12 }, (_, i) => `Paragraphe ${i + 1} : je m’appuie sur mon expérience de communication interne, de rédaction de newsletters et de relations presse pour porter cette mission avec méthode et rigueur.`).join('\n\n');

test('France Travail + modèle de lettre très long : message court sous 1 500 caractères ; lettre ramenée à une page (pas de 475 mots)', async () => {
  const ctx = await seededCtx({});
  const offer = offerBase({ source: 'francetravail', sourceId: 'FTM1', url: 'https://candidat.francetravail.fr/offres/recherche/detail/FTM1', title: 'Chargé de communication', description: 'Communication interne et externe.' });
  const style = { enabled: true, template: `Madame, Monsieur,\n\n${LONG_MODEL}\n\nCordialement,`, tone: 'sobre', gender: '', notes: [], avoid: '' };
  for (const mode of ['short', 'full']) {
    const r = await generateLetter({ offer, profile: ctx.profile, llm: { available: false }, mode, style });
    if (mode === 'short') assert.ok(r.text.length <= FT_LETTER_MAX_CHARS, `${mode} : ${r.text.length} caractères`);
    else assert.ok(r.text.split(/\s+/).length <= 420, `${mode} : ${r.text.split(/\s+/).length} mots`);
    assert.match(r.text, /Cordialement,/, `${mode} : formule de politesse conservée`);
  }
});
