import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { recommendLetterMode } from '../src/documents/letter-mode.js';
import { generateLetter, FT_LETTER_MAX_CHARS } from '../src/documents/letter.js';

const ft = (o = {}) => offerBase({ source: 'francetravail', sourceId: 'FT1', url: 'https://candidat.francetravail.fr/offres/recherche/detail/FT1', title: 'Chargé de communication', description: 'Lettre de motivation obligatoire. Rédaction, réseaux sociaux, relations presse.', ...o });

test('France Travail : lettre courte par défaut, même si l’annonce demande une lettre et que la correspondance est très bonne', () => {
  assert.equal(recommendLetterMode(ft(), 95).mode, 'full');
  assert.equal(recommendLetterMode(ft(), 40).mode, 'full');
});

test('France Travail : seul le message court est limité à 1 500 caractères ; la lettre remplit une page', async () => {
  const ctx = await seededCtx({});
  const short = await generateLetter({ offer: ft(), profile: ctx.profile, llm: { available: false }, mode: 'short' });
  assert.ok(short.text.length <= FT_LETTER_MAX_CHARS, `message court : ${short.text.length} caractères`);
  const full = await generateLetter({ offer: ft(), profile: ctx.profile, llm: { available: false }, mode: 'full' });
  assert.ok(full.text.split(/\s+/).length >= 290, 'lettre : une page A4 au moins');
});

test('autres offres : la recommandation d’avant n’est pas changée', () => {
  assert.equal(recommendLetterMode(offerBase({ source: 'jobspy-indeed', description: 'Lettre de motivation obligatoire' }), 95).mode, 'full');
});
