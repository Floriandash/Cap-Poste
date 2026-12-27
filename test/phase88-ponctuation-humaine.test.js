import test from 'node:test';
import assert from 'node:assert/strict';
import { humanPunctuation } from '../src/util/text.js';
import { buildApplicationEmail } from '../src/documents/application-email.js';
import { seededCtx, offerBase } from './helpers.js';
import { generateLetter } from '../src/documents/letter.js';

test('ponctuation : pas de tiret cadratin ni demi-cadratin dans les textes générés', () => {
  assert.equal(humanPunctuation('Bonjour — je suis là.'), 'Bonjour, je suis là.');
  assert.equal(humanPunctuation('Poste — Acme – Paris'), 'Poste, Acme, Paris');
  assert.equal(humanPunctuation('Association (2022–2023) : rédaction'), 'Association (2022-2023) : rédaction');
  assert.equal(humanPunctuation(null), '');
});

test('e-mail de candidature : ni objet ni corps avec tiret cadratin', async () => {
  const ctx = await seededCtx({});
  const { subject, body } = buildApplicationEmail({ offer: offerBase({ title: 'Chargé de communication interne', source: 'francetravail', sourceId: 'FT1' }), profile: ctx.profile, withLetter: true });
  assert.doesNotMatch(subject + body, /[—–]/);
  assert.match(subject, /^Candidature : /);
});

test('lettre générée par l’IA : la consigne interdit les tirets, et la sortie est nettoyée', async () => {
  const ctx = await seededCtx({});
  let system = '';
  const llm = { available: true, model: 'f', json: async ({ system: s }) => { system = s; return { paragraphs: ['Votre annonce de chargé de communication chez Acme m’intéresse — je pratique déjà ces sujets dans mes postes.', 'Chez Association Démo (2022–2023), j’ai animé l’intranet.'] }; } };
  const r = await generateLetter({ offer: offerBase(), profile: ctx.profile, llm, mode: 'full' });
  assert.match(system, /tiret cadratin/);
  assert.doesNotMatch(r.text, /[—–]/);
});
