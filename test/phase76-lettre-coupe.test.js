import test from 'node:test';
import assert from 'node:assert/strict';
import { fitToLimit } from '../src/documents/letter.js';

const sentence = 'J’ai piloté la communication digitale du parquet, avec un suivi mensuel des indicateurs. ';

test('lettre trop longue sans formule de fin (modèle du candidat) : coupe à une phrase complète, jamais au milieu d’un mot', () => {
  const text = `${sentence.repeat(30)}`.trim();
  const out = fitToLimit(text, 1500);
  assert.ok(out.length <= 1500);
  assert.ok(/[.!?]$/.test(out), `se termine par une fin de phrase : « …${out.slice(-30)} »`);
  assert.ok(!/\bagen$|\bcommu$/.test(out));
});

test('lettre avec formule de fin : retire des paragraphes entiers, sans couper une phrase', () => {
  const body = [sentence.repeat(6).trim(), sentence.repeat(6).trim(), sentence.repeat(6).trim()].join('\n\n');
  const text = `Madame, Monsieur,\n\n${body}\n\nCordialement,\nJean Dupont`;
  const out = fitToLimit(text, 1500);
  assert.ok(out.length <= 1500);
  assert.ok(out.startsWith('Madame, Monsieur,\n\n'));
  assert.ok(out.endsWith('Cordialement,\nJean Dupont'));
  assert.ok(/[.!?]\n\n|[.!?]\n\nCordialement/.test(out), 'chaque paragraphe finit par une phrase complète');
});

test('lettre déjà sous la limite : inchangée', () => {
  assert.equal(fitToLimit('Bonjour.', 1500), 'Bonjour.');
  assert.equal(fitToLimit('Bonjour.', null), 'Bonjour.');
});

test('message court : 1 500 caractères au maximum pour toutes les offres, pas seulement France Travail', async () => {
  const { maxCharsFor, generateLetter } = await import('../src/documents/letter.js');
  const { seededCtx, offerBase } = await import('./helpers.js');
  assert.equal(maxCharsFor({ source: 'jobspy' }, 'short'), 1500);
  assert.equal(maxCharsFor({ source: 'jobspy' }, 'full'), null, 'la lettre de motivation reste sans limite');
  const ctx = await seededCtx({});
  const long = { paragraphs: ['Je vous écris au sujet du poste de chargé de communication interne chez Acme SA. '.repeat(12), 'Dans mon poste, '.repeat(60), 'Je reste disponible. '.repeat(20)] };
  const llm = { available: true, availableFor: () => true, json: async () => long };
  const r = await generateLetter({ offer: offerBase({ title: 'Chargé de communication interne H/F', company: 'Acme SA', source: 'jobspy' }), profile: ctx.profile, llm, mode: 'short', style: null, engine: null });
  assert.ok(r.text.length <= 1500, `${r.text.length} caractères`);
});
