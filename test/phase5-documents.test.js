import test from 'node:test';
import assert from 'node:assert/strict';
import { generateLetter, templateLetter, assembleLetter, validateLetter, roleOf, BANNED, pickEvidence } from '../src/documents/letter.js';
import { arrangeCv, cvFacts, renderCvPdf, renderLetterPdf } from '../src/documents/render.js';
import { buildApplicationEmail } from '../src/documents/application-email.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { prepareApplication, approve, updateDraft } from '../src/applications.js';
import { extractPdfText } from '../src/profile/extract-text.js';
import { saveOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import fs from 'node:fs';
import path from 'node:path';

const offer = (o = {}) => ({ ...offerBase(), source_id: 'FT123', source: 'francetravail', company: 'Groupe Test', ...o });

test('roleOf retire H/F sans abîmer l’intitulé', () => {
  assert.equal(roleOf('Chargé de communication interne H/F'), 'Chargé de communication interne');
  assert.equal(roleOf('Chargée de communication (F/H)'), 'Chargée de communication');
});

test('lettre par gabarit : factuelle, entreprise et poste cités, aucune formule générique', async () => {
  const ctx = await seededCtx();
  const { text, by, issues } = await generateLetter({ offer: offer(), profile: ctx.profile, llm: { available: false } });
  assert.equal(by, 'template');
  assert.match(text, /^Madame, Monsieur,/);
  assert.match(text, /Groupe Test/);
  assert.match(text, /chargé de communication interne/);
  assert.match(text, /Mairie de Testville|Association Démo/);
  assert.match(text, /Cordialement,\nJeanne Exemple$/);
  assert.deepEqual(issues.filter((i) => !/trop courte/.test(i)), [], issues.join(' | '));
  for (const b of BANNED) assert.ok(!` ${text.toLowerCase()} `.includes(` ${b} `), b);
  // réalisations reprises mot pour mot du profil
  const evidence = pickEvidence(offer(), ctx.profile);
  assert.ok(evidence.length >= 1 && evidence.every(({ best }) => ctx.profile.experiences.some((e) => e.bullets.some((b) => b.text === best.text))));
});

test('lettre IA : acceptée si conforme ; relancée avec retour d’erreurs ; repli gabarit si toujours invalide', async () => {
  const ctx = await seededCtx();
  const good = ['Le poste de Chargé de communication interne chez Groupe Test m’intéresse : vous cherchez quelqu’un pour animer l’intranet, les newsletters et des événements internes.', 'Chez Association Démo (2022–2023), j’ai assuré la rédaction de la lettre interne mensuelle auprès de 300 agents, et organisé l’accueil des nouveaux arrivants. À la Mairie de Testville, j’ai animé le compte LinkedIn (+1 200 abonnés) et géré les relations presse.', 'Je travaille avec WordPress et Canva, que votre annonce cite. Je reste disponible pour en parler de vive voix, au rythme qui vous convient et selon vos disponibilités pour un premier échange avec l’équipe.', 'Je reste à votre disposition pour échanger de vive voix sur mon intérêt pour ce poste et sur la manière dont je pourrais contribuer dès mon arrivée dans l’équipe. Mes réalisations récentes montrent que je sais planifier une publication, rédiger pour différents publics et mesurer les résultats, ce qui correspond à vos attentes sur ce poste.'];
  const bad = ['Passionné et dynamique, je suis une véritable force de proposition chez Google depuis 2012.', 'x'];
  let n = 0;
  const seen = [];
  const llm = (seq) => ({ available: true, model: 'fake', json: async ({ content }) => { seen.push(content); return { paragraphs: seq[Math.min(n++, seq.length - 1)] }; } });
  let r = await generateLetter({ offer: offer(), profile: ctx.profile, mode: 'short', llm: llm([good]) });
  assert.equal(r.by, 'ai', r.issues.join(' | '));
  n = 0; seen.length = 0;
  r = await generateLetter({ offer: offer(), profile: ctx.profile, mode: 'short', llm: llm([bad, good]) });
  assert.equal(r.by, 'ai');
  assert.match(seen[1], /Corrige ta précédente version/);
  assert.match(seen[1], /formule à éviter/);
  n = 0;
  r = await generateLetter({ offer: offer(), profile: ctx.profile, mode: 'short', llm: llm([bad, bad]) });
  assert.equal(r.by, 'template');
  assert.match(r.text, /Groupe Test/);
  assert.doesNotMatch(r.text, /Google/);
});

test('validateLetter repère invention, longueur, entreprise absente', async () => {
  const ctx = await seededCtx();
  const o = offer();
  const issues = validateLetter('Madame, Monsieur,\n\nJe suis dynamique. J’ai dirigé 35 personnes chez Google.\n\nCordialement,\nX', { offer: o, profile: ctx.profile });
  assert.ok(issues.some((i) => /trop courte/.test(i)));
  assert.ok(issues.some((i) => /Groupe Test/.test(i)));
  assert.ok(issues.some((i) => /dynamique/.test(i)));
  assert.ok(issues.some((i) => /35/.test(i)));
  assert.ok(issues.some((i) => /Google/.test(i)));
});

test('CV adapté = simple réordonnancement des informations du profil', async () => {
  const ctx = await seededCtx();
  const o = offer({ description: 'Gestion du site WordPress, newsletters, réseaux sociaux.' });
  const a = arrangeCv(ctx.profile, o);
  const orig = arrangeCv(ctx.profile, offer({ description: 'rien' }));
  const sortF = (x) => [...cvFacts(x)].sort();
  assert.deepEqual(sortF(a), sortF(orig), 'même multiensemble de textes');
  const profileFacts = new Set([ctx.profile.headline, ctx.profile.summary, ...ctx.profile.skills.key, ...ctx.profile.skills.tools, ...ctx.profile.experiences.flatMap((e) => [e.title, e.employer, ...e.bullets.map((b) => b.text)]), ...ctx.profile.education.flatMap((d) => [d.degree, d.details]), ...ctx.profile.languages.flatMap((l) => [l.name, l.level]), ...ctx.profile.interests, ].filter(Boolean));
  assert.ok(cvFacts(a).every((f) => profileFacts.has(f)), 'aucun texte nouveau');
  assert.deepEqual(a.experiences.map((e) => e.employer), ctx.profile.experiences.map((e) => e.employer), 'ordre chronologique conservé');
  assert.equal(a.tools[0], 'WordPress, Drupal', 'l’outil demandé passe en premier');
  const buf = await renderCvPdf(a);
  assert.ok(buf.subarray(0, 4).toString() === '%PDF');
  const f = path.join(ctx.dir, 'adapted.pdf');
  fs.writeFileSync(f, buf);
  const { text } = await extractPdfText(f);
  for (const e of ctx.profile.experiences) assert.ok(text.replace(/\s+/g, '').includes(e.employer.replace(/\s+/g, '')));
});

test('PDF de la lettre et e-mail de candidature', async () => {
  const ctx = await seededCtx();
  const letter = assembleLetter(['Paragraphe un chez Groupe Test.', 'Paragraphe deux.'], ctx.profile);
  const buf = await renderLetterPdf({ text: letter, profile: ctx.profile, offer: offer(), date: new Date('2026-10-07') });
  const f = path.join(ctx.dir, 'l.pdf');
  fs.writeFileSync(f, buf);
  const { text } = await extractPdfText(f);
  assert.match(text, /7 octobre 2026/);
  assert.match(text, /Objet : candidature au poste de chargé de communication interne/);
  const mail = buildApplicationEmail({ offer: offer(), profile: ctx.profile });
  assert.equal(mail.subject, 'Candidature : Chargé de communication interne, Jeanne Exemple (réf. FT123)');
  assert.match(mail.body, /ci-joint mon CV et ma lettre/);
});

test('préparation : lettre générée, modifications préservées, approbation exige une lettre', async () => {
  const ctx = withLetterModel(await seededCtx());
  const logs = ctx.db;
  saveOffer(ctx.db, offerBase({ url: 'https://t/p1', sourceId: 'p1', company: 'Groupe Test' }));
  await scorePending(ctx, {});
  const hooks = defaultHooks();
  await assert.rejects(async () => { const c = { ...ctx, requireLetter: true }; (await prepareApplication(c, 1)); approve(c, 1); }, /Aucune lettre/);
  await prepareApplication(ctx, 1, { prepareDocuments: hooks.prepareDocuments });
  let app = ctx.db.prepare('SELECT * FROM applications WHERE job_id = 1').get();
  assert.equal(app.status, 'READY');
  assert.match(app.cover_letter, /Groupe Test/);
  assert.match(app.email_subject, /^Candidature : /);
  // ré-appel : le texte édité n'est pas écrasé
  updateDraft(ctx, 1, { cover_letter: 'Ma version éditée.' });
  assert.deepEqual(await prepareDocuments(ctx, 1), { skipped: true });
  assert.equal(ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = 1').get().cover_letter, 'Ma version éditée.');
  await prepareDocuments(ctx, 1, { force: true });
  assert.match(ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = 1').get().cover_letter, /^Madame, Monsieur/);
  approve({ ...ctx, requireLetter: true }, 1);
  assert.equal(ctx.db.prepare('SELECT status FROM applications WHERE job_id = 1').get().status, 'APPROVED');
  assert.ok(ctx.db.prepare("SELECT 1 FROM action_log WHERE action = 'letter.generate'").get());
});

test('web : PDF de la lettre et du CV adapté, choix de la version du CV', async () => {
  const ctx = withLetterModel(await seededCtx());
  saveOffer(ctx.db, offerBase({ url: 'https://t/w1', sourceId: 'w1', company: 'Groupe Test' }));
  await scorePending(ctx, {});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const call = (m, p, form) => fetch(srv.url + p, { method: m, redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form ? new URLSearchParams({ _csrf: srv.csrfToken, ...form }) : undefined });
  try {
    assert.equal((await call('GET', '/offer/1/letter.pdf')).status, 404, 'pas de lettre avant préparation');
    await call('POST', '/offer/1/prepare', {});
    const l = await call('GET', '/offer/1/letter.pdf');
    assert.equal(l.headers.get('content-type'), 'application/pdf');
    assert.equal((await call('GET', '/offer/1/cv-adapted.pdf')).status, 200);
    await call('POST', '/offer/1/edit', { cv_variant: 'adapted' });
    assert.equal(ctx.db.prepare('SELECT cv_variant FROM applications WHERE job_id = 1').get().cv_variant, 'adapted');
    const bad = await call('POST', '/offer/1/edit', { cv_variant: 'hack' });
    assert.match(decodeURIComponent(bad.headers.get('location')), /Version de CV inconnue/);
    const page = await (await call('GET', '/offer/1')).text();
    assert.match(page, /adaptée \(mêmes informations, réordonnées/);
    // approbation possible maintenant qu'il y a une lettre
    approve({ ...ctx, requireLetter: true }, 1);
    assert.equal(ctx.db.prepare('SELECT status FROM applications WHERE job_id = 1').get().status, 'APPROVED');
  } finally { srv.server.close(); }
});
