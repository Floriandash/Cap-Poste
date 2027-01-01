import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, offerBase, tmpDir, locationOf } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { generateBundle } from '../src/documents/bundle.js';
import { generateLetter, validateLetter, evidenceLetter, BANNED } from '../src/documents/letter.js';
import { hookIssue, proofIssue, cvCopyIssue, similarity, similarToPrevious } from '../src/documents/quality.js';
import { editSuggestions, decideEditRule } from '../src/documents/edit-learning.js';
import { loadLetterStyle } from '../src/documents/letter-style.js';
import { findUnsupportedClaims } from '../src/matching/guard.js';
import { countingLlm, metricsSummary } from '../src/metrics.js';
import { buildConfig } from '../src/config.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { createLlm } from '../src/llm/client.js';
import { runSearchPipeline } from '../src/pipeline.js';

// — Textes « IA » de test, uniquement faits du profil synthétique (Mairie de Testville, Association Démo Paris, 300 agents, +1 200 abonnés)
const P1 = "Le poste de chargé de communication interne chez Acme SA m'intéresse : votre annonce parle d'intranet, de newsletters et d'événements internes, trois sujets que je pratique déjà au quotidien.";
const P2 = "À l'Association Démo Paris, je rédigeais chaque mois la lettre interne lue par 300 agents. J'y organisais aussi les événements internes, en particulier l'accueil des nouveaux arrivants, avec les équipes concernées et dans des délais courts.";
const P3 = "Plus récemment, à la Mairie de Testville, j'ai fait grandir le compte LinkedIn de la mairie de plus de 1 200 abonnés, tout en écrivant le magazine municipal. J'ai appris à adapter un même message à des publics très différents, à le relire avec soin et à mesurer ce qui fonctionne.";
const FILL = "Je prépare mes sujets en amont, je partage l'avancement avec mes interlocuteurs et je vérifie que chaque support répond au besoin exprimé. Cette méthode me permet de tenir les délais sans perdre en qualité, même quand plusieurs demandes arrivent en même temps.";
const P4 = `Rejoindre Acme SA me permettrait de mettre cette expérience au service de votre communication interne, sur WordPress comme sur Canva, dès les premières semaines. ${FILL} ${FILL} Je reste disponible pour un échange quand vous le souhaitez.`;
const LETTER = [P1, `${P2} ${FILL}`, `${P3} ${FILL}`, P4];
const SHORT = [P1, "À l'Association Démo Paris, je rédigeais chaque mois la lettre interne lue par 300 agents et j'organisais les événements internes, dont l'accueil des nouveaux arrivants. À la Mairie de Testville, j'ai aussi fait grandir le compte LinkedIn de plus de 1 200 abonnés. Je suis disponible rapidement et serais heureuse d'en parler avec vous."];
const EMAIL = "Je vous propose ma candidature au poste de chargé de communication interne chez Acme SA. Votre annonce parle d'intranet et de newsletters : à l'Association Démo Paris, je rédigeais chaque mois la lettre interne lue par 300 agents.";

const keysOf = (req) => Object.keys(req.schema.shape ?? {});
/** Faux moteur : répond aux demandes groupées selon `answer(keys, req, n)` et note chaque appel. */
function fakeLlm(answer) {
  const calls = [];
  return { calls, llm: { available: true, availableFor: () => true, json: async (req) => { calls.push(req); return answer(keysOf(req), req, calls.length); } } };
}
const full = (keys) => Object.fromEntries(keys.map((k) => [k, { short: SHORT, letter: LETTER, email: EMAIL }[k]]));

test('textes de test valides pour les contrôles (sinon les tests suivants ne prouvent rien)', async () => {
  const ctx = await seededCtx({});
  const offer = { ...offerBase(), analysis: { missions: ['Animer l’intranet et les newsletters'], keywords: ['intranet'] } };
  const letter = `Madame, Monsieur,\n\n${LETTER.join('\n\n')}\n\nCordialement,\nJeanne Exemple`;
  assert.deepEqual(validateLetter(letter, { offer, profile: ctx.profile, mode: 'full' }), []);
  const short = `Madame, Monsieur,\n\n${SHORT.join('\n\n')}\n\nCordialement,\nJeanne Exemple`;
  assert.deepEqual(validateLetter(short, { offer, profile: ctx.profile, mode: 'short', maxChars: 1500 }), []);
});

test('un seul appel IA pour le message court, la lettre et l’e-mail ; l’e-mail garde appel, pièces jointes et signature fixes', async () => {
  const ctx = await seededCtx({});
  const { calls, llm } = fakeLlm((keys) => full(keys));
  ctx.llm = countingLlm(llm);
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'g1' })).id;
  A.ensureApplication?.(ctx.db, id);
  const r = await prepareDocuments(ctx, id, { force: true });
  assert.equal(calls.length, 1, 'un seul appel');
  assert.deepEqual(keysOf(calls[0]).sort(), ['email', 'letter', 'short']);
  assert.equal(r.grouped, true);
  const app = A.getApplicationByJob(ctx.db, id);
  assert.match(app.cover_letter, /lettre interne lue par 300 agents/);
  assert.match(app.short_message, /^Madame, Monsieur,/);
  assert.match(app.email_body, /Je vous propose ma candidature/);
  assert.match(app.email_body, /Vous trouverez ci-joint mon CV et ma lettre de motivation\./);
  assert.match(app.email_body, /Cordialement,\nJeanne Exemple/);
  // l'IA ne reçoit que l'analyse, les preuves choisies et un parcours résumé : pas les lignes du CV hors preuves
  assert.match(calls[0].content, /PREUVES CHOISIES POUR CETTE OFFRE/);
  assert.ok(!calls[0].content.includes('Rédaction du magazine municipal et gestion des relations presse'), 'ligne de CV non choisie absente');
  // mesure : 1 appel IA compté pour cette candidature
  assert.equal(metricsSummary(ctx.db).aiPerApplication.max, 1);
});

test('un seul appel : un texte fautif n’est pas redemandé, le gabarit sûr le remplace', async () => {
  const ctx = await seededCtx({});
  const bad = [P1.replace('m\'intéresse', 'm\'intéresse, je suis dynamique'), ...LETTER.slice(1)];
  const { calls, llm } = fakeLlm((keys) => ({ ...full(keys), letter: bad }));
  ctx.llm = llm;
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'g2' })).id;
  await prepareDocuments(ctx, id, { force: true });
  assert.equal(calls.length, 1);
  const v = ctx.db.prepare("SELECT by FROM letter_versions WHERE mode = 'full' ORDER BY id DESC").get();
  assert.ok(!/^ai/.test(v.by), v.by);
});

test('un seul appel : texte fautif → gabarit construit depuis les preuves, sans invention', async () => {
  const ctx = await seededCtx({});
  // l'IA invente un employeur et un chiffre : refusé
  const invented = [P1, "Chez Google, j'ai géré une communauté de 5 000 abonnés.", ...LETTER.slice(2)];
  const { calls, llm } = fakeLlm((keys) => ({ ...full(keys), letter: invented }));
  ctx.llm = llm;
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'g3' })).id;
  await prepareDocuments(ctx, id, { force: true });
  assert.equal(calls.length, 1, 'un seul appel, jamais de relance');
  const app = A.getApplicationByJob(ctx.db, id);
  assert.ok(!/Google|5 000/.test(app.cover_letter), 'l’invention n’est jamais enregistrée');
  const v = ctx.db.prepare("SELECT by FROM letter_versions WHERE mode = 'full' ORDER BY id DESC").get();
  assert.equal(v.by, 'preuves');
  assert.deepEqual(findUnsupportedClaims(app.cover_letter, { profile: ctx.profile, offer: offerBase() }), [], 'le repli ne contient que des faits vérifiés');
  assert.match(app.short_message, /300 agents/, 'le message court, valide, est gardé tel quel');
});

test('IA en panne : aucun 2e appel, tout est rédigé par les gabarits ; e-mail standard', async () => {
  const ctx = await seededCtx({});
  const { calls, llm } = fakeLlm(() => { throw new Error('quota'); });
  ctx.llm = llm;
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'g4' })).id;
  await prepareDocuments(ctx, id, { force: true });
  assert.equal(calls.length, 1);
  const app = A.getApplicationByJob(ctx.db, id);
  assert.ok(app.cover_letter && app.short_message);
  assert.match(app.email_body, /Je vous adresse ma candidature/);
});

test('gabarit de repli depuis les preuves : chaque réalisation citée vient de la banque de preuves', async () => {
  const ctx = await seededCtx({});
  const evidence = [
    { evidence: { kind: 'realisation', text: 'Rédaction de la lettre interne mensuelle auprès de 300 agents', detail: { title: 'Chargée de communication interne', employer: 'Association Démo Paris', period: '2022–2023' } }, reason: 'chiffrée' },
    { evidence: { kind: 'motivation', text: 'Travailler au service des habitants' }, reason: '' },
  ];
  const offer = { ...offerBase(), analysis: { missions: ['Animer l’intranet et les newsletters internes'] } };
  const paras = evidenceLetter({ offer, profile: ctx.profile, evidence, mode: 'full' });
  const text = paras.join('\n\n');
  assert.match(text, /mon poste de chargée de communication interne \(Association Démo Paris, 2022–2023\) : rédaction de la lettre interne mensuelle auprès de 300 agents\./);
  assert.match(text, /animer l’intranet et les newsletters internes/);
  assert.match(text, /travailler au service des habitants/);
  assert.ok(!/Testville/.test(text), 'aucune expérience hors preuves');
  assert.deepEqual(findUnsupportedClaims(text, { profile: ctx.profile, offer, declared: 'Travailler au service des habitants' }), []);
});

test('relecture IA systématique supprimée : désactivée par défaut, disponible en option', async () => {
  const ctx = await seededCtx({});
  const seen = [];
  const llm = { available: true, availableFor: () => true, json: async (req) => { seen.push(req.system); return { paragraphs: LETTER }; } };
  const offer = offerBase();
  await generateLetter({ offer, profile: ctx.profile, llm, mode: 'full' });
  assert.ok(!seen.some((s) => /relis et améliores/.test(s)), 'pas de relecture par défaut');
  seen.length = 0;
  await generateLetter({ offer, profile: ctx.profile, llm, mode: 'full', review: true });
  assert.ok(seen.some((s) => /relis et améliores/.test(s)), 'relecture sur option');
  assert.equal(buildConfig({}).ai.letterReview, false);
  assert.equal(buildConfig({ AI_LETTER_REVIEW: 'true' }).ai.letterReview, true);
});

test('« motivation » n’est plus une formule interdite ; plafonds cohérents (aucune lettre préparée sans clic, partout)', () => {
  assert.ok(!BANNED.includes('motivation'));
  const cfg = buildConfig({});
  assert.equal(cfg.ai.draftMax, 0);
  assert.match(fs.readFileSync(path.join(process.cwd(), '.env.example'), 'utf8'), /^AI_AUTO_DRAFTS=0$/m);
  assert.equal(cfg.ai.draftParallel, 3);
  assert.equal(buildConfig({ AI_DRAFT_PARALLEL: '9' }).ai.draftParallel, 3);
  assert.equal(cfg.ai.analysisDeep, false);
});

test('qualité : accroche spécifique, preuve concrète, pas de phrase recopiée du CV, similarité', async () => {
  const ctx = await seededCtx({});
  const offer = { ...offerBase(), analysis: { missions: ['Animer l’intranet et les newsletters'], keywords: ['intranet'] } };
  assert.match(hookIssue('Madame, Monsieur,\n\nJe souhaite rejoindre une structure ambitieuse.\n\nSuite.', offer), /accroche générique/);
  assert.equal(hookIssue(`Madame, Monsieur,\n\n${P1}\n\nSuite.`, offer), null);
  const ev = [{ evidence: { text: 'Rédaction de la lettre interne mensuelle auprès de 300 agents' } }];
  assert.match(proofIssue('Je suis à l’aise avec la rédaction.', ev), /aucune preuve concrète/);
  assert.equal(proofIssue('Je rédigeais la lettre lue par 300 agents.', ev), null);
  const copied = 'Madame, Monsieur,\n\nJ’ai fait ceci : animation du compte LinkedIn de la mairie (+1 200 abonnés) et rédaction du magazine municipal et gestion des relations presse.\n\nCordialement,\nX';
  assert.match(cvCopyIssue(copied, ctx.profile) ?? '', /phrase recopiée du CV/);
  assert.equal(cvCopyIssue(`Madame, Monsieur,\n\n${P3}`, ctx.profile), null);
  const L = LETTER.join('\n\n');
  assert.ok(similarity(L, L) > 0.99);
  assert.ok(similarity(L, 'Un tout autre texte sans rapport avec le premier, écrit pour une autre offre de chargé de mission.') < 0.05);
  const a = saveOffer(ctx.db, offerBase({ sourceId: 'q1', title: 'Chargé de communication', company: 'Alpha' })).id;
  ctx.db.prepare('UPDATE applications SET cover_letter = ? WHERE job_id = ?').run(L, a);
  const s = similarToPrevious(ctx.db, L, { appId: -1 });
  assert.equal(s?.company, 'Alpha', 'la lettre presque identique est signalée');
});

test('apprentissage des corrections : règle proposée après 2 candidatures, appliquée seulement si acceptée', async () => {
  const ctx = await seededCtx({});
  const dir = ctx.config.dataDir;
  const phrase = 'je me tiens à votre entière disposition';
  for (const k of ['e1', 'e2']) {
    const id = saveOffer(ctx.db, offerBase({ sourceId: k, company: `Société ${k}` })).id;
    const app = A.getApplicationByJob(ctx.db, id);
    A.recordRevision(ctx.db, app.id, 'cover_letter', `Texte de départ pour ${k}. Pour finir, ${phrase} pour un entretien.`, `Texte de départ pour ${k}. Pour finir, au plaisir d'échanger.`, 'candidat');
  }
  // une modification de l'agent ne compte pas
  const s = editSuggestions(ctx.db, dir);
  const rule = s.find((x) => x.type === 'avoid' && x.phrase.includes('votre entière disposition'));
  assert.ok(rule, JSON.stringify(s));
  assert.deepEqual(loadLetterStyle(dir).avoidPhrases, [], 'rien n’est appliqué sans accord');
  decideEditRule(ctx.db, dir, rule.key, true);
  assert.ok(loadLetterStyle(dir).avoidPhrases.includes(rule.phrase));
  assert.ok(!editSuggestions(ctx.db, dir).some((x) => x.key === rule.key), 'plus proposée une fois traitée');
  const issues = validateLetter(`Madame, Monsieur,\n\nBla. ${rule.phrase[0].toUpperCase()}${rule.phrase.slice(1)}.\n\nCordialement,\nX`, { offer: offerBase(), profile: ctx.profile, mode: 'short', avoid: loadLetterStyle(dir).avoidPhrases });
  assert.ok(issues.some((i) => /formule que vous retirez d'habitude/.test(i)));
});

test('pages : plafonds lisibles sur /ia ; règles apprises sur « Mes documents »', async () => {
  const ctx = await seededCtx({});
  const envFile = path.join(tmpDir(), '.env');
  fs.writeFileSync(envFile, '');
  const env = { DATA_DIR: ctx.dir };
  const llmOptions = { detect: () => ({ state: 'missing', reason: 'absent' }), codex: { detect: () => ({ state: 'missing', reason: 'absent' }) }, gemini: { detect: () => ({ state: 'missing', reason: 'absent' }) }, ollama: { detect: () => ({ state: 'missing', reason: 'absent' }) } };
  ctx.llm = createLlm(ctx.config, { env, ...llmOptions });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), mailing: { envFile, env }, ai: { llmOptions }, search: { runPipeline: async () => ({}) } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await (await fetch(`${srv.url}/ia`)).text();
    assert.match(page, /analyser en profondeur/);
    assert.match(page, /les 20 meilleures offres/);
    assert.match(page, /Utilisation de l'IA/);
    assert.equal((await post('/ia/plafonds', { score_max: '10', draft_max: '3' })).status, 302);
    assert.match(fs.readFileSync(envFile, 'utf8'), /AI_AUTO_ANALYSES=10/);
    assert.match(fs.readFileSync(envFile, 'utf8'), /AI_AUTO_DRAFTS=3/);
    assert.equal(ctx.config.ai.scoreMax, 10);
    assert.equal(ctx.config.ai.letterReview, false);
    const r = await post('/ia/plafonds', { score_max: '999', draft_max: '3' });
    assert.match(decodeURIComponent(locationOf(r)), /Valeur non prévue/);
    for (const k of ['r1', 'r2']) {
      const id = saveOffer(ctx.db, offerBase({ sourceId: k, company: `Société ${k}` })).id;
      A.recordRevision(ctx.db, A.getApplicationByJob(ctx.db, id).id, 'short_message', 'Début. Je reste à votre entière disposition pour en parler.', 'Début. Au plaisir.', 'candidat');
    }
    const docs = await (await fetch(`${srv.url}/documents?onglet=lettres`)).text();
    assert.match(docs, /D’après vos corrections/);
    const key = editSuggestions(ctx.db, ctx.config.dataDir)[0].key;
    assert.equal((await post('/documents/regles/decider', { key, decision: 'accepter' })).status, 302);
    assert.ok(loadLetterStyle(ctx.config.dataDir).avoidPhrases.length === 1);
  } finally { srv.server.close(); }
});

test('pipeline quotidien : dossiers préparés 3 par 3 en parallèle (AI_DRAFT_PARALLEL), chacun en un appel', async () => {
  const ctx = await seededCtx({});
  ctx.config.ai.refine = false;
  let live = 0;
  let peak = 0;
  const { calls, llm } = fakeLlm(async (keys, req) => {
    live++;
    peak = Math.max(peak, live);
    await new Promise((r) => setTimeout(r, 40));
    live--;
    const company = req.content.match(/^ENTREPRISE : (.+)$/m)[1];
    const swap = (x) => (Array.isArray(x) ? x.map(swap) : x.replaceAll('Acme SA', company));
    return Object.fromEntries(Object.entries(full(keys)).map(([k, v]) => [k, swap(v)]));
  });
  ctx.llm = llm;
  const ids = ['p1', 'p2', 'p3', 'p4', 'p5'].map((k) => saveOffer(ctx.db, offerBase({ sourceId: k, company: `Entreprise ${k}` })).id);
  for (const id of ids) ctx.db.prepare("UPDATE applications SET match_score = 95, status = 'REVIEW' WHERE job_id = ?").run(id);
  const r = await runSearchPipeline(ctx, { sources: [], prepare: true, notify: false });
  assert.equal(r.prepared, 5);
  assert.equal(peak, 3, 'trois dossiers en même temps, pas plus');
  assert.equal(calls.length, 5, 'un appel par dossier');
});

test('dossiers automatiques : préparés aussi quand la note est calculée sans IA, jusqu’au nombre choisi', async () => {
  const ctx = await seededCtx({});
  ctx.llm = fakeLlm(async (keys) => full(keys)).llm;
  ctx.config.ai.scoreMax = 0;
  ctx.config.ai.draftMax = 20;
  const ids = ['d1', 'd2'].map((k) => saveOffer(ctx.db, offerBase({ sourceId: k, company: `Entreprise ${k}` })).id);
  for (const id of ids) ctx.db.prepare("UPDATE applications SET match_score = 95, status = 'REVIEW' WHERE job_id = ?").run(id);
  saveOffer(ctx.db, offerBase({ sourceId: 'nouvelle', company: 'Nouvelle' })); // la recherche a trouvé une offre à noter
  const r = await runSearchPipeline(ctx, { sources: [], notify: false });
  assert.ok(r.prepared >= 2, `dossiers préparés : ${r.prepared}`);
});

test('100 dossiers demandés : le plafond d’appels par recherche suit, et repart à chaque recherche', () => {
  assert.equal(createLlm(buildConfig({})).usage.caps.claude.perRun, 40);
  const llm = createLlm(buildConfig({ AI_AUTO_DRAFTS: '100' }));
  assert.equal(llm.usage.caps.claude.perRun, 110);
  llm.usage.record('claude');
  llm.newRun();
  assert.equal(llm.usage.perRun('claude'), 0);
});
