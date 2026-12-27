import { humanPunctuation } from '../src/util/text.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { generateLetter, userTemplateLetter, valuesFor, validateLetter } from '../src/documents/letter.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { findUnsupportedClaims } from '../src/matching/guard.js';
import { STARTER_TEMPLATE, loadLetterStyle, saveTemplate, addNote, removeNote, saveStyle, ensureTemplateFile, unknownPlaceholders, renderTemplate, withEnvelope, declaredText, letterFiles } from '../src/documents/letter-style.js';
import { saveOffer } from '../src/db/jobs.js';
import { seededCtx, offerBase, tmpDir } from './helpers.js';

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const MODEL = `# commentaire ignoré
Madame, Monsieur,

Votre annonce de {{poste}} chez {{entreprise}} a retenu mon attention : j'aime les postes où l'on écrit pour des personnes réelles.

{{accroche_offre}}

{{experience_pertinente}}

{{outils}} Mon objectif est de gagner en motivation chaque jour.

Bien à vous,
{{nom_complet}}`;
const offer = (o = {}) => ({ ...offerBase({ title: 'Chargé de communication interne H/F', company: 'Acme', location: '92 - SURESNES', description: 'Poste de chargé de communication interne : newsletter, intranet, réseaux sociaux, organisation d’événements. CDI.' }), contract_type: 'CDI', ...o });

test('modèle personnel : fichiers privés, commentaires ignorés, informations, ton, variables', async () => {
  const dir = tmpDir();
  assert.deepEqual(loadLetterStyle(dir), { template: '', notes: [], tone: 'sobre', enabled: false, hasTemplate: false, invalidTemplate: false, avoid: '', gender: '', avoidPhrases: [] });
  const f = ensureTemplateFile(dir);
  assert.equal(fs.readFileSync(f, 'utf8'), STARTER_TEMPLATE);
  assert.equal((fs.statSync(f).mode & 0o777).toString(8), '600');
  saveTemplate(dir, MODEL);
  addNote(dir, '  J’ai   animé la newsletter interne d’une association  ');
  addNote(dir, 'Je privilégie Suresnes et Courbevoie');
  saveStyle(dir, { tone: 'chaleureux' });
  const st = loadLetterStyle(dir);
  assert.ok(!st.template.includes('commentaire ignoré'));
  assert.deepEqual(st.notes, ['J’ai animé la newsletter interne d’une association', 'Je privilégie Suresnes et Courbevoie']);
  assert.deepEqual([st.tone, st.enabled, st.hasTemplate], ['chaleureux', true, true]);
  assert.equal(removeNote(dir, 0), true);
  assert.deepEqual(loadLetterStyle(dir).notes, ['Je privilégie Suresnes et Courbevoie']);
  saveStyle(dir, { enabled: false });
  assert.equal(loadLetterStyle(dir).enabled, false);
  assert.deepEqual(unknownPlaceholders('{{poste}} {{inconnu}} {{ lieu }}'), ['inconnu']);
  assert.equal(renderTemplate('{{poste}} / {{x}}', { poste: 'A' }), 'A / {{x}}');
  assert.equal(withEnvelope('Texte.', 'Jeanne Exemple'), 'Madame, Monsieur,\n\nTexte.\n\nCordialement,\nJeanne Exemple');
  assert.equal(withEnvelope('Bonjour,\n\nTexte.\n\nBien à vous,\nJ.', 'X'), 'Bonjour,\n\nTexte.\n\nBien à vous,\nJ.', 'appel et politesse du candidat conservés');
  assert.deepEqual(Object.keys(letterFiles(dir)), ['template', 'notes', 'style']);
});

test('sans IA : le modèle est complété par des faits vérifiés, la voix du candidat est conservée', async () => {
  const ctx = await seededCtx();
  const dir = tmpDir();
  saveTemplate(dir, MODEL);
  const style = loadLetterStyle(dir);
  const o = offer();
  const text = userTemplateLetter({ offer: o, profile: ctx.profile, style });
  assert.match(text, /Votre annonce de chargé de communication interne chez Acme a retenu mon attention/);
  assert.match(text, /j'aime les postes où l'on écrit pour des personnes réelles/, 'phrase du candidat intacte');
  assert.match(text, /Bien à vous,\n/, 'sa formule de politesse');
  assert.ok(!/\{\{/.test(text), 'aucune variable restante');
  assert.ok(!/\n{3,}/.test(text));
  const r = await generateLetter({ offer: o, profile: ctx.profile, llm: { available: false }, mode: 'full', style });
  assert.equal(r.by, 'modele');
  assert.equal(r.text, humanPunctuation(text), 'ponctuation humaine : pas de tiret cadratin ni demi-cadratin');
  assert.ok(!r.issues.some((i) => /formule à éviter/.test(i)), 'ses propres formulations (« motivation ») restent permises');
  assert.ok(!r.issues.some((i) => /non vérifiable|non présent/.test(i)));
  // sans modèle : comportement historique inchangé
  const std = await generateLetter({ offer: o, profile: ctx.profile, llm: { available: false }, mode: 'full', style: null });
  assert.equal(std.by, 'template');
  // modèle désactivé : idem
  saveStyle(dir, { enabled: false });
  assert.equal((await generateLetter({ offer: o, profile: ctx.profile, llm: { available: false }, style: loadLetterStyle(dir) })).by, 'template');
  // entreprise inconnue : jamais inventée
  const anon = userTemplateLetter({ offer: offer({ company: 'Non communiqué' }), profile: ctx.profile, style });
  assert.match(anon, /chez votre structure/);
  assert.equal(valuesFor({ offer: o, profile: ctx.profile }).poste, 'chargé de communication interne');
});

test('avec Claude : le modèle et les informations sont transmis ; les faits inventés sont refusés', async () => {
  const ctx = await seededCtx();
  const dir = tmpDir();
  saveTemplate(dir, MODEL);
  addNote(dir, 'Je gère depuis 3 ans la newsletter de mon association Les Voisins.');
  saveStyle(dir, { tone: 'chaleureux' });
  const style = loadLetterStyle(dir);
  const calls = [];
  const good = ['Madame, Monsieur,', "Votre annonce de Chargé de communication interne chez Acme m'intéresse : newsletter, intranet et réseaux sociaux sont mon quotidien. Je gère depuis 3 ans la newsletter de mon association Les Voisins. Mon parcours m'a appris à rédiger vite et juste, à adapter le ton à chaque public et à mesurer l'effet de chaque publication. Je serais heureuse de vous présenter ces réalisations de vive voix.", 'Bien à vous,\nJeanne Exemple'];
  const llm = (answers) => ({ available: true, json: async (req) => (calls.push(req), { paragraphs: answers.shift() }) });
  const ok = await generateLetter({ offer: offer(), profile: ctx.profile, llm: llm([good]), mode: 'short', style });
  assert.equal(ok.by, 'ai+modele');
  assert.deepEqual(ok.issues, []);
  const req = calls[0];
  assert.match(req.system, /garde la formule d'appel|Garde la formule d'appel/);
  assert.match(req.content, /TON SOUHAITÉ : chaleureux/);
  assert.match(req.content, /MODÈLE DU CANDIDAT/);
  assert.match(req.content, /j'aime les postes où l'on écrit pour des personnes réelles/);
  assert.match(req.content, /newsletter de mon association Les Voisins/);
  assert.ok(!/\{\{poste\}\}|\{\{entreprise\}\}/.test(req.content), 'variables simples déjà remplacées');
  assert.ok(!req.content.includes('commentaire ignoré'));
  // faits inventés (outil absent des CV + chiffre inconnu + employeur inconnu) : refusés deux fois → repli sur le modèle complété
  const bad = ['Madame, Monsieur,', "J'utilise Photoshop et j'ai augmenté l'audience de 450 % chez Banque Imaginaire. Votre annonce de Chargé de communication interne chez Acme m'intéresse.", 'Cordialement,\nJeanne Exemple'];
  const calls2 = [];
  const fb = await generateLetter({ offer: offer(), profile: ctx.profile, llm: { available: true, json: async (r) => (calls2.push(r), { paragraphs: bad }) }, mode: 'full', style });
  assert.equal(fb.by, 'modele');
  assert.equal(calls2.length, 2, 'une relance avec les défauts, puis repli sur le modèle (plus de relecture IA systématique)');
  assert.match(calls2[1].content, /nombre non vérifiable|nom propre non vérifiable|outil non présent/);
  assert.match(fb.fallbackReason, /nombre non vérifiable|outil non présent|nom propre/);
  assert.ok(!fb.text.includes('Photoshop') && !fb.text.includes('450'));
});

test('garde-fou : ce que le candidat déclare lui-même est une source ; sinon rien ne passe', async () => {
  const ctx = await seededCtx();
  const text = 'J’ai suivi 120 abonnés avec Photoshop pour l’association Les Voisins.';
  const none = findUnsupportedClaims(text, { profile: ctx.profile, offer: offer() });
  assert.ok(none.length >= 2, none.join(' | '));
  const declared = 'Photoshop 120 abonnés association Les Voisins';
  assert.deepEqual(findUnsupportedClaims(text, { profile: ctx.profile, offer: offer(), declared }), []);
  assert.match(declaredText({ enabled: true, template: 'A', notes: ['B'] }), /A\nB/);
  assert.equal(declaredText({ enabled: false, notes: [] }), '');
  assert.ok(validateLetter('Madame, Monsieur,\n\nje suis dynamique.\n\nCordialement,\nX', { offer: offer(), profile: ctx.profile, declared: '' }).some((i) => /formule à éviter/.test(i)));
  assert.ok(!validateLetter('Madame, Monsieur,\n\nma motivation.\n\nCordialement,\nX', { offer: offer(), profile: ctx.profile, declared: '' }).some((i) => /formule à éviter/.test(i)), '« motivation » est un mot normal');
});

test('préparation d’une candidature : le modèle de data/ est utilisé', async () => {
  const ctx = await seededCtx();
  saveTemplate(ctx.config.dataDir, MODEL);
  const r = saveOffer(ctx.db, offerBase({ sourceId: 'lm1', url: 'https://example.org/o/lm1', title: 'Chargé de communication interne H/F', company: 'Acme', location: '92 - SURESNES', description: 'Poste de chargé de communication interne : newsletter, intranet, réseaux sociaux. Lettre de motivation demandée. CDI.' }));
  ctx.db.prepare('UPDATE applications SET match_score = 90, status = ? WHERE job_id = ?').run('REVIEW', r.id);
  const out = await prepareDocuments(ctx, r.id, { force: true });
  assert.equal(out.by, 'modele');
  const letter = ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = ?').get(r.id).cover_letter;
  assert.match(letter, /Votre annonce de chargé de communication interne chez Acme/);
  assert.match(letter, /j'aime les postes où l'on écrit/);
});

test('sites carrière : robots.txt respecté par défaut ; « respectRobots: false » est un choix explicite par site, sans contourner 403', async () => {
  const { createCareerSiteSource } = await import('../src/sources/careersite.js');
  const html = (t) => `<html><script type="application/ld+json">${JSON.stringify({ '@context': 'https://schema.org', '@type': 'JobPosting', title: t, description: '<p>CDI communication</p>', datePosted: '2026-10-01', hiringOrganization: { name: 'Groupe Test' }, jobLocation: { address: { addressLocality: 'Courbevoie' } } })}</script></html>`;
  const run = async (site) => {
    const visited = [];
    const logs = [];
    const fetchImpl = async (url) => {
      const u = String(url);
      visited.push(u);
      if (u.endsWith('/robots.txt')) return new Response('User-agent: *\nDisallow: /prive');
      if (u.endsWith('/bloque')) return new Response('captcha', { status: 403 });
      return new Response(html('Chargé de communication'));
    };
    const src = createCareerSiteSource({ search: { careerSites: [{ name: 'groupe', urls: ['https://groupe.test/prive/1', 'https://groupe.test/bloque'], ...site }] } }, { fetchImpl, sleep: async () => {}, delayMs: 0 });
    const offers = await src.fetch({}, { log: (l) => logs.push(l) });
    return { offers, visited, logs };
  };
  const strict = await run({});
  assert.equal(strict.offers.length, 0);
  assert.ok(!strict.visited.includes('https://groupe.test/prive/1'));
  const open = await run({ respectRobots: false });
  assert.equal(open.offers.length, 1);
  assert.ok(open.logs.some((l) => l.action === 'robots.ignore'));
  assert.ok(open.logs.some((l) => l.action === 'page.blocked'), 'un refus (403 / CAPTCHA) arrête toujours la lecture, sans contournement');
});
