import test from 'node:test';
import assert from 'node:assert/strict';
import { generateLetter, maxCharsFor, templateLetter, assembleLetter, validateLetter, lengthSpec } from '../src/documents/letter.js';
import { renderLetterPdf } from '../src/documents/render.js';
import { seededCtx, offerBase } from './helpers.js';

const words = (t) => t.split(/\s+/).filter(Boolean).length;
const pages = (buf) => (buf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
const filler = (n) => Array.from({ length: n }, (_, i) => `mot${i}`).join(' ');

test('lettre : une page A4 au moins (290 mots), jamais plus d’une page et demie ; seul le message court est limité à 1 500 caractères', () => {
  assert.deepEqual(lengthSpec('full').words, [290, 420]);
  assert.equal(maxCharsFor({ source: 'francetravail' }, 'full'), null, 'France Travail aussi : la lettre n’est pas plafonnée');
  assert.equal(maxCharsFor({ source: 'francetravail' }, 'short'), 1500);
  assert.equal(maxCharsFor({ source: 'jobspy' }, 'short'), 1500);
});

test('PDF de la lettre : 350 et 420 mots tiennent sur une seule page ; 520 mots restent sous deux pages', async () => {
  const ctx = await seededCtx({});
  const offer = offerBase({ title: 'Chargé de communication interne H/F', company: 'Acme SA' });
  const make = (n) => `Madame, Monsieur,\n\n${[filler(n / 4), filler(n / 4), filler(n / 4), filler(n / 4)].join('\n\n')}\n\nCordialement,\nJeanne Exemple`;
  for (const n of [350, 420]) {
    const buf = await renderLetterPdf({ text: make(n), profile: ctx.profile, offer });
    assert.equal(pages(buf), 1, `${n} mots sur ${pages(buf)} page(s)`);
  }
  const buf = await renderLetterPdf({ text: make(520), profile: ctx.profile, offer });
  assert.ok(pages(buf) <= 2, `${pages(buf)} pages`);
});

test('lettre rédigée sans IA : remplit la page (290 mots au moins) à partir du seul profil vérifié, sans remarque', async () => {
  const ctx = await seededCtx({});
  const offer = offerBase({ title: 'Chargé de communication interne H/F', company: 'Acme SA', source: 'francetravail' });
  const r = await generateLetter({ offer, profile: ctx.profile, llm: { available: false }, mode: 'full' });
  assert.ok(words(r.text) >= 290, `${words(r.text)} mots`);
  assert.ok(words(r.text) <= 420, `${words(r.text)} mots`);
  assert.deepEqual(r.issues, []);
});

test('relecture par l’IA (option AI_LETTER_REVIEW) : le texte du gabarit est repris par l’IA ; refusé si le garde-fou y voit un défaut', async () => {
  const ctx = await seededCtx({});
  const offer = offerBase({ title: 'Chargé de communication interne H/F', company: 'Acme SA' });
  const calls = [];
  const good = Array.from({ length: 4 }, () => 'Je vous écris au sujet du poste de chargé de communication interne chez Acme SA, dont votre annonce détaille les missions autour de l’intranet, des newsletters et des événements internes que je pratique déjà au quotidien avec les équipes, en veillant à la clarté des messages et au respect des délais. '.repeat(2).trim());
  // IA indisponible pour la rédaction initiale (échec), disponible pour la relecture : le gabarit est relu et amélioré
  const llm = { available: true, availableFor: () => true, json: async (req) => { calls.push(req.system.slice(0, 30)); if (/relis et améliores/.test(req.system)) return { paragraphs: good }; throw new Error('panne'); } };
  const r = await generateLetter({ offer, profile: ctx.profile, llm, mode: 'full', review: true });
  assert.ok(calls.some((c) => /Tu relis et améliores/.test(c)), 'passe de relecture lancée');
  assert.equal(r.reviewed, true);
  assert.match(r.text, /intranet, des newsletters/);
  // relecture invalide (trop courte) : on garde le texte d’origine
  const bad = { available: true, availableFor: () => true, json: async (req) => { if (/relis et améliores/.test(req.system)) return { paragraphs: ['Trop court.'] }; throw new Error('panne'); } };
  const r2 = await generateLetter({ offer, profile: ctx.profile, llm: bad, mode: 'full', review: true });
  assert.equal(r2.reviewed, undefined);
  assert.ok(words(r2.text) >= 290);
});
