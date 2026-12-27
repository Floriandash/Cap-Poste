import { importResumes } from '../src/profile/build.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { acceptSuggestion, pendingSuggestions } from '../src/suggestions.js';
import fs from 'node:fs';
import path from 'node:path';
import { computeAnalytics } from '../src/analytics.js';
import { sectorOf } from '../src/util/sector.js';
import { extractRefusalInsight, buildOpportunities, improvementIdeas } from '../src/insights.js';
import { buildInterviewPrep, generateInterviewPrep, loadInterviewPrep, analyzeAnswer, practiceAnswer, renderInterviewMarkdown } from '../src/interview.js';
import { exportPack, slug } from '../src/documents/pack.js';
import { saveOffer } from '../src/db/jobs.js';
import { scorePending } from '../src/matching/index.js';
import { prepareApplication, approve, markApplied, recordOutcome, updateDraft, WorkflowError } from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { processMessages } from '../src/mail/inbox.js';
import { findUnsupportedClaims } from '../src/matching/guard.js';
import { loadProfile } from '../src/profile/build.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { sha256 } from '../src/util/text.js';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';

let n = 0;
const add = (ctx, o = {}) => (saveOffer(ctx.db, offerBase({ company: `Entreprise ${++n}`, url: `https://x/${n}`, sourceId: `L${n}`, ...o })), ctx.db.prepare('SELECT MAX(id) id FROM job_offers').get().id);
const app = (ctx, id) => ctx.db.prepare('SELECT * FROM applications WHERE job_id = ?').get(id);
const setApp = (ctx, id, f) => ctx.db.prepare(`UPDATE applications SET ${Object.keys(f).map((k) => `${k} = @${k}`).join(', ')} WHERE job_id = @id`).run({ ...f, id });
const ev = (ctx, id, category, direction = 'in') => ctx.db.prepare("INSERT INTO email_events (application_id, direction, subject, received_at, category, processed_at) VALUES (?,?,?,?,?,?)").run(app(ctx, id).id, direction, 's', '2026-09-05T00:00:00Z', category, '2026-09-05T00:00:00Z');

async function analyticsFixture() {
  const ctx = await seededCtx();
  const rows = [
    ['CV_A', 'Chargé de communication interne', '92 - SURESNES', '2026-09-01', '2026-09-04', 'INTERVIEW', 'INTERVIEW'],
    ['CV_A', 'Chargé de communication interne', '92 - SURESNES', '2026-09-02', '2026-09-06', 'REJECTED', 'REFUSAL'],
    ['CV_A', 'Chargé de communication interne', '92 - COURBEVOIE', '2026-09-03', null, 'APPLIED', 'AUTO_REPLY'],
    ['CV_B', 'Chargé de communication digitale', '75 - PARIS 8E ARRONDISSEMENT', '2026-09-10', '2026-09-12', 'REJECTED', 'REFUSAL'],
    ['CV_B', 'Chargé de communication digitale', '75 - PARIS 9E ARRONDISSEMENT', '2026-09-11', null, 'APPLIED', null],
    ['CV_B', 'Chargé de communication digitale', '75 - PARIS 1ER ARRONDISSEMENT', '2026-09-12', null, 'APPLIED', null],
  ];
  const ids = rows.map(([cv, title, loc, applied, resp, status, cat]) => {
    const id = add(ctx, { title, location: loc, company: `Mairie de Ville ${n + 1}` });
    setApp(ctx, id, { status, applied_at: `${applied}T09:00:00Z`, response_at: resp ? `${resp}T09:00:00Z` : null, cv_used: cv, job_title: title });
    if (cat) ev(ctx, id, cat);
    return id;
  });
  add(ctx, {}); // jamais envoyée : exclue
  return { ctx, ids };
}

test('analytics : chiffres exacts calculés depuis la base', async () => {
  const { ctx } = await analyticsFixture();
  const a = computeAnalytics(ctx.db, { now: new Date('2026-09-30T00:00:00Z') });
  assert.deepEqual(a.totals, { applications: 6, interviews: 1, rejections: 2, waiting: 3, responses: 3, offers: 0 });
  assert.deepEqual([a.rates.response, a.rates.interview], [50, 16.7]);
  assert.deepEqual(a.delay, { avgDays: 3, n: 3 });
  const cvA = a.byCv.find((g) => g.key === 'CV_A');
  const cvB = a.byCv.find((g) => g.key === 'CV_B');
  assert.deepEqual([cvA.applications, cvA.responses, cvA.interviews, cvA.responseRate, cvA.interviewRate], [3, 2, 1, 66.7, 33.3]);
  assert.deepEqual([cvB.applications, cvB.responses, cvB.interviews, cvB.interviewRate], [3, 1, 0, 0]);
  assert.equal(a.best.cv.key, 'CV_A');
  assert.ok(cvA.lowSample && cvB.lowSample, 'moins de 5 candidatures : échantillon faible signalé');
  const role = a.byRole.find((g) => g.key === 'charge de communication interne');
  assert.deepEqual([role.applications, role.label], [3, 'Chargé de communication interne']);
  assert.equal(a.byLocation.find((g) => g.key === 'Paris').applications, 3);
  assert.equal(a.bySector.find((g) => g.key === 'Institution / public').applications, 6);
  assert.equal(a.timeline.length, 12);
  assert.equal(a.timeline.reduce((s, w) => s + w.applied, 0), 6);
  assert.equal(a.timeline.reduce((s, w) => s + w.responses, 0), 3, 'l’accusé de réception automatique n’est pas une réponse');
  assert.equal(a.timeline.reduce((s, w) => s + w.interviews, 0), 1);
});

test('analytics : base vide sans division par zéro ; secteurs', async () => {
  const ctx = await seededCtx();
  const a = computeAnalytics(ctx.db);
  assert.deepEqual([a.totals.applications, a.rates.response, a.rates.interview, a.delay.avgDays, a.best.cv], [0, null, null, null, null]);
  assert.equal(sectorOf({ company: 'Mairie de X', title: 'Chargé de communication' }), 'Institution / public');
  assert.equal(sectorOf({ company: 'Fondation Y', title: 't' }), 'Association / fondation');
  assert.equal(sectorOf({ company: 'Z', title: 't', rawMeta: { secteurActiviteLibelle: 'Activités juridiques' } }), 'Activités juridiques');
  assert.equal(sectorOf({ company: 'Z', title: 't', description: 'rien' }), 'Non renseigné');
});

test('réponse saisie à la main : mêmes effets qu’une réponse détectée, cohérent avec les statistiques', async () => {
  const ctx = await seededCtx();
  const id = add(ctx);
  assert.throws(() => recordOutcome(ctx, id, { type: 'REFUSAL' }), WorkflowError, 'refus impossible avant envoi');
  setApp(ctx, id, { status: 'APPLIED', applied_at: '2026-09-01T00:00:00Z' });
  assert.throws(() => recordOutcome(ctx, id, { type: 'N’IMPORTE QUOI' }), /inconnu/);
  recordOutcome(ctx, id, { type: 'REFUSAL', note: 'appel', reason: 'Profil plus expérimenté retenu', skills: ['Journalisme', 'inconnue'], experienceLevel: '5 ans', at: '2026-09-04T10:00:00Z' });
  const a = app(ctx, id);
  assert.equal(a.status, 'REJECTED');
  assert.equal(a.response_at, '2026-09-04T10:00:00Z');
  const ins = ctx.db.prepare('SELECT * FROM refusal_insights WHERE application_id = ?').get(a.id);
  assert.deepEqual([ins.reason, JSON.parse(ins.skills), ins.experience_level, ins.source], ['Profil plus expérimenté retenu', ['journalisme'], '5 ans', 'manual']);
  const an = computeAnalytics(ctx.db);
  assert.deepEqual([an.totals.responses, an.totals.rejections, an.delay.avgDays], [1, 1, 3.4]);
  const id2 = add(ctx);
  setApp(ctx, id2, { status: 'APPLIED', applied_at: '2026-09-01T00:00:00Z' });
  recordOutcome(ctx, id2, { type: 'INTERVIEW' });
  assert.equal(app(ctx, id2).status, 'INTERVIEW');
});

test('analyse d’un refus : seulement ce qui est écrit ; aucun enseignement inventé', () => {
  const r = extractRefusalInsight("Bonjour. Nous avons retenu un candidat dont le profil correspondait davantage à nos besoins, car nous recherchions une maîtrise du journalisme et 5 ans d'expérience. Cordialement.");
  assert.equal(r.found, true);
  assert.match(r.reason, /car nous recherchions/);
  assert.deepEqual(r.skills, ['journalisme']);
  assert.match(r.experience_level, /5 ans/);
  assert.match(r.profile_type, /dont le profil correspondait/);
  const none = extractRefusalInsight('Bonjour, malheureusement nous ne donnerons pas suite à votre candidature. Bonne continuation.');
  assert.deepEqual([none.found, none.reason, none.skills, none.experience_level, none.profile_type], [false, null, [], null, null]);
  assert.equal(extractRefusalInsight('Nous avons retenu un profil plus expérimenté.').experience_level, 'profil plus expérimenté retenu');
});

test('refus reçu par e-mail : enseignement enregistré (source email)', async () => {
  const ctx = await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } });
  const id = add(ctx, { company: 'Groupe Acme' });
  setApp(ctx, id, { status: 'APPLIED', applied_at: '2026-09-01T00:00:00Z' });
  ctx.db.prepare('INSERT INTO contacts (application_id, company, email, source, created_at) VALUES (?,?,?,?,?)').run(app(ctx, id).id, 'Groupe Acme', 'rh@acme.fr', 'x', 'x');
  await processMessages(ctx, [{ id: '<r1>', subject: 'Votre candidature', from: 'rh@acme.fr', fromName: 'RH', receivedAt: '2026-09-05T00:00:00Z', body: "Malheureusement, nous n'avons pas retenu votre candidature, car nous cherchions une expérience en journalisme.", headers: {} }]);
  assert.equal(app(ctx, id).status, 'APPLIED', 'le refus est proposé, jamais appliqué seul');
  acceptSuggestion(ctx, pendingSuggestions(ctx.db)[0].id);
  const ins = ctx.db.prepare('SELECT * FROM refusal_insights WHERE application_id = ?').get(app(ctx, id).id);
  assert.equal(ins.source, 'email');
  assert.deepEqual(JSON.parse(ins.skills), ['journalisme']);
  assert.equal(app(ctx, id).status, 'REJECTED');
});

test('opportunités d’amélioration : écarts récurrents, statuts honnêtes, rien présenté comme acquis', async () => {
  const ctx = await seededCtx();
  // déclarée par la personne, absente des CV : lue dans son fichier local, puis conservée d'un import à l'autre
  const own = path.join(ctx.config.dataDir, 'profile-overrides.json');
  const cvs = ['CV_ATS.pdf', 'CV_visuel.pdf'].map((f) => path.join(ctx.dir, 'cv', f));
  fs.writeFileSync(own, JSON.stringify({ stated_skills: ['indesign', 'wordpress'] }));
  await importResumes(ctx, cvs);
  fs.rmSync(own);
  await importResumes(ctx, cvs);
  assert.deepEqual(loadProfile(ctx.db).skills.user_stated_unconfirmed.map((s) => s.id), ['indesign'], 'wordpress est dans le CV ; indesign reste, non confirmé');
  for (let i = 0; i < 5; i++) add(ctx, { title: 'Chargé de communication', description: 'Journalisme, reportage et rédaction. LinkedIn et InDesign. Relations presse, communication interne.', location: '92 - SURESNES' });
  add(ctx, { title: 'Comptable', description: 'compta' });
  await scorePending(ctx, {});
  const opp = buildOpportunities(ctx);
  assert.equal(opp.targeted, 5, 'seules les offres ciblées comptent');
  const by = Object.fromEntries(opp.items.map((i) => [i.skillId, i]));
  assert.equal(by.journalisme.status, 'absent du profil');
  assert.deepEqual([by.journalisme.offers, by.journalisme.share], [5, 100]);
  assert.equal(by.indesign.status, 'non confirmé');
  assert.equal(by['com-interne'].status, 'peu représenté', 'métier présent dans une seule expérience et non listé');
  assert.ok(!by.linkedin && !by['relations-presse'] && !by.wordpress, 'outils / compétences listés dans le CV : pas d’opportunité');
  assert.ok(opp.items.every((i) => i.note && !/acquis|maîtris/.test(i.note.replace("ne pas l'afficher comme acquis", ''))));
  // un refus qui cite une compétence la fait remonter même sans forte demande
  const rid = add(ctx, { title: 'Responsable communication', description: 'Podcast', company: 'Radio X' });
  setApp(ctx, rid, { status: 'APPLIED', applied_at: '2026-09-01T00:00:00Z' });
  recordOutcome(ctx, rid, { type: 'REFUSAL', skills: ['Podcast / audio'] });
  const opp2 = buildOpportunities(ctx);
  assert.equal(opp2.items.find((i) => i.skillId === 'podcast').refusals, 1);
  assert.equal(opp2.refusals.total, 1);
  // pistes IA : filtrées si elles prétendent à un acquis
  const llm = { available: true, json: async () => ({ ideas: [{ skill_id: 'journalisme', idea: 'Rédiger deux articles pour un média associatif.' }, { skill_id: 'journalisme', idea: 'Vous maîtrisez déjà le journalisme.' }, { skill_id: 'inconnu', idea: 'Idée hors liste' }] }) };
  const ideas = await improvementIdeas({ ...ctx, llm }, opp);
  assert.deepEqual(ideas.map((i) => i.idea), ['Rédiger deux articles pour un média associatif.']);
  assert.deepEqual(await improvementIdeas(ctx, opp), [], 'sans IA : aucune piste inventée');
});

async function interviewCtx(desc = 'Communication interne, newsletters, événements internes, WordPress. Journalisme apprécié. Anglais courant. 3 ans d’expérience. Salaire 40 000 €.') {
  const ctx = await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } });
  const id = add(ctx, { title: 'Chargé de communication interne', company: 'Groupe Test', description: desc });
  await scorePending(ctx, {});
  setApp(ctx, id, { status: 'INTERVIEW', applied_at: '2026-09-01T00:00:00Z' });
  return { ctx, id };
}

test('préparation d’entretien : toutes les sections, 10 questions, réponses fondées sur le profil, manques signalés', async () => {
  const { ctx, id } = await interviewCtx();
  const profile = loadProfile(ctx.db);
  const p = buildInterviewPrep(ctx, id);
  assert.equal(p.questions.length, 10);
  assert.ok(p.pitch30s && p.journey.length === profile.experiences.length && p.whyRole.length && p.whyCompany.length && p.askRecruiter.length === 6 && p.keywords.length);
  assert.ok(p.topExperiences.length >= 1 && p.topExperiences.length <= 3);
  const offer = { title: 'Chargé de communication interne', company: 'Groupe Test', description: 'Communication interne, newsletters, événements internes, WordPress. Journalisme apprécié. Anglais courant. 3 ans d’expérience. Salaire 40 000 €.', salary: null, location: '92 - SURESNES' };
  const bullets = new Set(profile.experiences.flatMap((e) => e.bullets.map((b) => b.text)));
  for (const q of p.questions) {
    assert.deepEqual(findUnsupportedClaims(q.answer.text, { profile, offer }).filter((x) => !/Journalisme/.test(x)), [], `affirmation non vérifiable dans « ${q.question} »`);
    for (const e of q.answer.evidence) assert.ok(bullets.has(e.bullet), 'preuve = réalisation réelle du profil');
  }
  assert.deepEqual(findUnsupportedClaims(p.pitch30s, { profile, offer }), []);
  const gapQ = p.questions.find((q) => q.category === 'Compétence' && q.answer.gap);
  assert.ok(gapQ && /ne figure pas dans vos CV/.test(gapQ.answer.text), 'compétence absente : réponse « à préparer », pas d’invention');
  assert.ok(p.questions.some((q) => q.category === 'Compétence' && !q.answer.gap), 'et une question sur une compétence réellement documentée');
  const listedOnly = p.questions.filter((q) => q.category === 'Compétence' && q.answer.gap && /figure dans vos CV, mais aucune réalisation/.test(q.answer.text));
  assert.ok(listedOnly.every((q) => !/ne figure pas/.test(q.answer.text)), 'jamais « absent des CV » pour une compétence listée');
  assert.ok(p.weaknesses.some((w) => /Journalisme demandé mais absent/.test(w.point)));
  assert.ok(p.weaknesses.some((w) => /Anglais/.test(w.point)));
  assert.ok(p.questions.some((q) => /anglais/i.test(q.question) && /B2/.test(q.answer.text)), 'niveau d’anglais réel (B2)');
  const md = renderInterviewMarkdown(p);
  for (const h of ['Pitch de 30 secondes', 'Présentation de parcours', 'Pourquoi ce poste', 'Pourquoi cette entreprise', '3 expériences à mettre en avant', '10 questions probables', 'Points faibles potentiels', 'Questions à poser au recruteur', "Mots-clés de l'offre", 'À PRÉPARER']) assert.ok(md.includes(h), h);
});

test('entretien : reformulation IA acceptée seulement si elle ne contient aucun fait nouveau ; plan enregistré', async () => {
  const { ctx, id } = await interviewCtx();
  const base = buildInterviewPrep(ctx, id);
  const [ok, bad] = base.questions.filter((q) => !q.answer.gap && q.answer.evidence.length);
  const llm = { available: true, model: 'f', json: async () => ({ answers: [{ id: ok.id, text: `Dans mon parcours, ${ok.answer.text}` }, { id: bad.id, text: 'J’ai multiplié l’audience par 40 chez Google.' }] }) };
  const prep = await generateInterviewPrep({ ...ctx, llm }, id);
  assert.equal(prep.by, 'ai');
  assert.match(prep.questions.find((q) => q.id === ok.id).answer.text, /^Dans mon parcours/);
  assert.equal(prep.questions.find((q) => q.id === bad.id).answer.text, bad.answer.text, 'reformulation inventée rejetée');
  assert.equal(loadInterviewPrep(ctx.db, id).by, 'ai');
  const rules = await generateInterviewPrep(ctx, id);
  assert.equal(rules.by, 'rules');
});

test('entraînement : analyse déterministe (structure, preuves, mots-clés, tics) et affirmations non vérifiables signalées', async () => {
  const { ctx, id } = await interviewCtx();
  await generateInterviewPrep(ctx, id);
  const profile = loadProfile(ctx.db);
  const prep = loadInterviewPrep(ctx.db, id);
  const offer = { title: 'Chargé de communication interne', company: 'Groupe Test', description: 'Communication interne', location: '' };
  const good = analyzeAnswer({ question: 'q', profile, offer, prep, answer: "Dans le cadre de ma mission chez Association Démo en 2022, j'avais pour objectif d'informer 300 agents. J'ai rédigé et diffusé la lettre interne mensuelle, organisé l'accueil des nouveaux arrivants et animé les événements internes. Grâce à ce dispositif, la communication interne et les newsletters ont touché 300 agents chaque mois, avec un retour très positif des équipes et de la direction sur la clarté des messages." });
  assert.ok(good.score >= 70, `score ${good.score}`);
  assert.ok(Object.values(good.structure).every(Boolean) && good.mentionsEmployer && good.hasNumber);
  const weak = analyzeAnswer({ question: 'q', profile, offer, prep, answer: 'Euh, en fait, du coup je sais faire ça.' });
  assert.ok(weak.score < good.score - 30);
  assert.equal(weak.fillers, 3);
  assert.ok(weak.tips.some((t) => /Réponse courte/.test(t)) && weak.tips.some((t) => /Structure/.test(t)));
  const lie = analyzeAnswer({ question: 'q', profile, offer, prep, answer: "Chez Google j'ai dirigé 40 personnes et multiplié l'audience par 12 en 2011 grâce à ma mission d'équipe de communication interne pour notre objectif de croissance, ce qui a permis d'organiser plusieurs événements." });
  assert.ok(lie.unsupported.length >= 2);
  assert.ok(lie.tips[0].startsWith('⚠ À vérifier'));
  assert.ok(lie.score < good.score);
  const llm = { available: true, json: async () => ({ strengths: ['Bonne structure'], improvements: ['Ajouter un chiffre', 'Vous avez dirigé 40 personnes chez Google'] }) };
  const res = await practiceAnswer({ ...ctx, llm }, id, { question: 'Parlez de vous', answer: 'Bonjour, je suis chargé de communication.' });
  assert.deepEqual(res.ai.improvements, ['Ajouter un chiffre'], 'conseil IA contenant un fait inventé écarté');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM interview_practice').get().c, 1);
  await assert.rejects(() => practiceAnswer(ctx, id, { question: 'q', answer: '  ' }), /vide/);
});

async function sentCtx() {
  const ctx = withLetterModel(await seededCtx({ env: { NOTIFY_EMAIL: 'moi@example.org' } }));
  const id = add(ctx, { company: 'Société <Pack>/../x', contactEmail: 'rh@acme.fr', description: 'Communication interne, newsletters. 3 ans.' });
  await scorePending(ctx, {});
  await prepareApplication(ctx, id, { prepareDocuments });
  updateDraft(ctx, id, { cover_letter: 'Lettre VALIDÉE par le candidat chez Société.', email_subject: 'Objet validé', email_body: 'Corps validé' });
  approve({ ...ctx, requireLetter: true }, id);
  markApplied(ctx, id, { recipient: 'rh@acme.fr' });
  return { ctx, id, base: path.join(ctx.dir, 'applications') };
}

test('Application Pack : structure, contenu exact validé/envoyé, CV intact, historique', async () => {
  const { ctx, id, base } = await sentCtx();
  const r = await exportPack(ctx, id, { baseDir: base, today: new Date('2026-10-07T00:00:00Z') });
  assert.ok(r.dir.startsWith(path.resolve(base) + path.sep), 'jamais en dehors du dossier des packs');
  assert.match(path.relative(base, r.dir), /^societe-pack-x\/\d{4}-\d{2}-\d{2}_offre-\d+$/);
  for (const f of ['offre.md', 'analyse.md', 'CV.pdf', 'lettre.pdf', 'lettre.txt', 'email.txt', 'entretien.md', 'notes.md', 'historique.md', 'manifeste.json']) assert.ok(fs.existsSync(path.join(r.dir, f)), f);
  assert.equal(r.version, 'envoyé');
  // modifications ultérieures du brouillon : le pack garde ce qui a été validé / envoyé
  setApp(ctx, id, { cover_letter: 'Texte modifié APRÈS envoi', email_body: 'Corps modifié' });
  const r2 = await exportPack(ctx, id, { baseDir: base });
  assert.equal(fs.readFileSync(path.join(r2.dir, 'lettre.txt'), 'utf8'), 'Lettre VALIDÉE par le candidat chez Société.');
  assert.match(fs.readFileSync(path.join(r2.dir, 'email.txt'), 'utf8'), /Corps validé/);
  assert.match(fs.readFileSync(path.join(r2.dir, 'email.txt'), 'utf8'), /À : rh@acme\.fr/);
  const orig = ctx.db.prepare('SELECT path, sha256 FROM resumes WHERE id = (SELECT cv_resume_id FROM applications WHERE job_id = ?)').get(id);
  assert.equal(sha256(fs.readFileSync(path.join(r2.dir, 'CV.pdf'))), orig.sha256, 'CV = octets du PDF d’origine');
  const m = JSON.parse(fs.readFileSync(path.join(r2.dir, 'manifeste.json'), 'utf8'));
  assert.deepEqual([m.version, m.cv.sha256, m.recipient, m.warnings], ['envoyé', orig.sha256, 'rh@acme.fr', []]);
  assert.match(fs.readFileSync(path.join(r2.dir, 'offre.md'), 'utf8'), /Description/);
  assert.match(fs.readFileSync(path.join(r2.dir, 'analyse.md'), 'utf8'), /Match : \d+\/100.*Priorité/);
  const hist = fs.readFileSync(path.join(r2.dir, 'historique.md'), 'utf8');
  assert.match(hist, /\*\*approved\*\*/);
  assert.match(hist, /\*\*sent\*\*/);
  assert.match(hist, /Lettre VALIDÉE/);
  assert.equal(slug('../../etc/passwd'), 'etc-passwd');
});

test('Application Pack : avertissement si le CV d’origine a changé ; CV adapté régénéré à l’identique ; brouillon signalé', async () => {
  const { ctx, id, base } = await sentCtx();
  const res = ctx.db.prepare('SELECT id, path FROM resumes WHERE id = (SELECT cv_resume_id FROM applications WHERE job_id = ?)').get(id);
  fs.appendFileSync(res.path, '\n%modifié');
  const r = await exportPack(ctx, id, { baseDir: base });
  assert.ok(r.warnings.some((w) => /a changé depuis la validation/.test(w)));
  assert.ok(JSON.parse(fs.readFileSync(path.join(r.dir, 'manifeste.json'), 'utf8')).warnings.length >= 1);
  // CV adapté
  const ctx2 = withLetterModel(await seededCtx());
  const id2 = add(ctx2, { description: 'WordPress, newsletters, communication interne.' });
  await scorePending(ctx2, {});
  await prepareApplication(ctx2, id2, { prepareDocuments });
  const draft = await exportPack(ctx2, id2, { baseDir: path.join(ctx2.dir, 'p') });
  assert.equal(draft.version, 'brouillon (NON validé)');
  updateDraft(ctx2, id2, { cv_variant: 'adapted' });
  approve({ ...ctx2, requireLetter: true }, id2);
  const ad = await exportPack(ctx2, id2, { baseDir: path.join(ctx2.dir, 'p') });
  assert.equal(ad.version, 'validé (non envoyé)');
  assert.ok(fs.readFileSync(path.join(ad.dir, 'CV.pdf')).subarray(0, 4).toString() === '%PDF');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ad.dir, 'manifeste.json'), 'utf8')).cv.variant, 'adapted');
  const snap = ctx2.db.prepare("SELECT cv_arrangement FROM application_snapshots WHERE kind = 'approved'").get();
  assert.ok(JSON.parse(snap.cv_arrangement).experiences.length >= 1, 'arrangement exact conservé');
});

test('pages web : analytics, améliorations, entretien, réponse saisie, pack', async () => {
  const { ctx, id } = await interviewCtx();
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const call = (m, p, form) => fetch(srv.url + p, { method: m, redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form ? new URLSearchParams({ _csrf: srv.csrfToken, ...form }) : undefined });
  try {
    const an = await (await call('GET', '/analytics')).text();
    for (const t of ['Candidatures', 'Entretiens', "Taux d'entretien", 'Taux de réponse', 'Ce qui fonctionne le mieux', 'Où en sont vos candidatures', 'Ce qu’il faut retenir', 'Délai moyen']) assert.ok(an.includes(t), t);
    const im = await (await call('GET', '/analytics?vue=ameliorations')).text();
    assert.match(im, /id="ameliorations"/, 'améliorations d’offre : onglet de la page Analyse');
    assert.match(im, /rien n'est ajouté à votre profil sans preuve/);
    // entretien
    let page = await (await call('GET', `/offer/${id}/interview`)).text();
    assert.match(page, /Préparer le plan pour cette étape/);
    await call('POST', `/offer/${id}/interview/generate`, {});
    page = await (await call('GET', `/offer/${id}/interview`)).text();
    for (const t of ['Pitch de 30 secondes', '10 questions probables', 'Questions à poser au recruteur', "M'entraîner"]) assert.ok(page.includes(t), t);
    await call('POST', `/offer/${id}/interview/practice`, { question: 'Q <b>x</b>', answer: '<script>alert(1)</script> Je suis chargé de communication.' });
    page = await (await call('GET', `/offer/${id}/interview`)).text();
    assert.ok(page.includes('Mes entraînements') && !page.includes('<script>alert(1)</script>') && page.includes('&lt;script&gt;'));
    // statut non éligible
    const other = add(ctx, {});
    await scorePending(ctx, {});
    const refused = await call('POST', `/offer/${other}/interview/generate`, {});
    assert.match(decodeURIComponent(refused.headers.get('location')), /err=.*réservée/);
    // réponse saisie + pack
    const out = await call('POST', `/offer/${id}/outcome`, { type: 'REFUSAL', reason: 'Profil plus senior', skills: 'Journalisme' });
    assert.equal(out.status, 302);
    assert.equal(app(ctx, id).status, 'REJECTED');
    const offerPage = await (await call('GET', `/offer/${id}?onglet=suivi`)).text();
    assert.match(offerPage, /Enseignements du refus/);
    assert.ok(!/Exporter l.Application Pack/.test(offerPage), 'export individuel retiré de la fiche (déplacé dans Profil → Mes données et mes exports)');
    assert.match(await (await call('GET', '/profile')).text(), /href="\/profile\/export-candidatures\.zip"/);
  } finally { srv.server.close(); }
});
