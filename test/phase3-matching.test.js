import test from 'node:test';
import assert from 'node:assert/strict';
import { heuristicParts, combine, WEIGHTS, requiredYears, scoreMetier, hasSalary } from '../src/matching/heuristics.js';
import { scoreOffer, scorePending } from '../src/matching/index.js';
import { findUnsupportedClaims } from '../src/matching/guard.js';
import { selectResume } from '../src/documents/cv-select.js';
import { saveOffer } from '../src/db/jobs.js';
import { seededCtx, offerBase } from './helpers.js';

test('les pondérations demandées sont exactes et somment à 100 %', () => {
  assert.deepEqual(WEIGHTS, { metier: 0.25, competences: 0.25, experience: 0.15, localisation: 0.15, contrat: 0.1, seniorite: 0.05, autres: 0.05 });
  assert.equal(Math.round(Object.values(WEIGHTS).reduce((a, b) => a + b, 0) * 100), 100);
  const parts = Object.fromEntries(Object.keys(WEIGHTS).map((k, i) => [k, { score: [80, 60, 100, 40, 100, 20, 0][i] }]));
  // 0.25·80 + 0.25·60 + 0.15·100 + 0.15·40 + 0.10·100 + 0.05·20 + 0.05·0 = 20+15+15+6+10+1+0 = 67
  assert.equal(combine(parts).total, 67);
});

test('plafonds : hors métier, expérience très supérieure, hors zone, stage', () => {
  const ok = (o) => Object.fromEntries(Object.keys(WEIGHTS).map((k) => [k, { score: 100, ...o[k] }]));
  assert.equal(combine(ok({ metier: { score: 10 } })).total, 45);
  assert.equal(combine(ok({ experience: { score: 15 } })).total, 55);
  assert.equal(combine(ok({ localisation: { score: 20 } })).total, 55);
  assert.equal(combine(ok({ contrat: { score: 0 } })).total, 20);
  assert.equal(combine(ok({})).total, 100);
});

test('intitulés : cible > voisin > hors sujet ; (e) et H/F tolérés', () => {
  const s = (t) => scoreMetier({ title: t, description: '' }).score;
  assert.equal(s('Chargé(e) de communication interne H/F'), 100);
  assert.equal(s('Chargée de communication digitale'), 100);
  assert.ok(s('Chargé de communication') >= 97);
  assert.ok(s('Responsable communication junior') >= 90);
  assert.ok(s('Community manager') < s('Chargé de communication'));
  assert.ok(s('Directeur de la communication') < 50);
  assert.ok(s('Comptable') < 30);
});

test('expérience demandée et salaire détectés dans le texte', () => {
  assert.deepEqual(requiredYears({ description: 'Vous justifiez de 3 à 5 ans d’expérience' }), { years: 3, beginner: false });
  assert.deepEqual(requiredYears({ experience: 'Débutant accepté' }), { years: 0, beginner: true });
  assert.equal(requiredYears({ description: 'sans précision' }).years, null);
  assert.equal(hasSalary({ description: 'Rémunération : 38 000 € brut annuel' }), true);
  assert.equal(hasSalary({ description: 'Rejoignez-nous' }), false);
});

test('scoring heuristique sur un profil synthétique : offre idéale > offre éloignée > hors sujet', async () => {
  const ctx = await seededCtx();
  const sc = async (o) => (await scoreOffer({ offer: o, profile: ctx.profile, llm: { available: false }, config: ctx.config })).total;
  const ideal = await sc(offerBase());
  const lyon = await sc(offerBase({ location: '69 - LYON 3E' }));
  const compta = await sc(offerBase({ title: 'Comptable général', description: 'Comptabilité, bilans.' }));
  assert.ok(ideal >= 85, `idéale = ${ideal}`);
  assert.ok(lyon <= 55, `lyon = ${lyon}`);
  assert.ok(compta <= 45, `compta = ${compta}`);
  const r = await scoreOffer({ offer: offerBase({ description: 'Maîtrise de Photoshop et InDesign exigée. Anglais courant.' }), profile: ctx.profile, llm: { available: false }, config: ctx.config });
  assert.ok(r.vigilance.some((v) => /Photoshop|Anglais/.test(v)), 'les écarts sont signalés');
  assert.ok(r.why.length >= 3);
  assert.ok(!r.why.join(' ').includes('Photoshop'), 'jamais crédité d’une compétence absente du CV');
});

test('IA : sous-scores fusionnés, formule appliquée en code, phrases invérifiables retirées', async () => {
  const ctx = await seededCtx();
  const calls = [];
  const llm = {
    available: true, model: 'fake',
    json: async ({ system, content, schema }) => {
      calls.push(content);
      return { job_fit: 90, skills_fit: 80, experience_fit: 70, other_fit: 60,
        why_match: ['Vous avez animé le compte LinkedIn de la mairie (+1 200 abonnés), comme demandé.', 'Vous avez doublé le trafic du site de 9 999 % chez Google.', 'Vous maîtrisez Photoshop.'],
        vigilance: ['Anglais non évalué.'] };
    },
  };
  const r = await scoreOffer({ offer: offerBase(), profile: ctx.profile, llm, config: ctx.config });
  assert.equal(r.by, 'ai');
  assert.equal(r.parts.metier.score, 90);
  const expected = Math.round(0.25 * 90 + 0.25 * 80 + 0.15 * 70 + 0.15 * r.parts.localisation.score + 0.1 * r.parts.contrat.score + 0.05 * r.parts.seniorite.score + 0.05 * 60);
  assert.equal(r.total, expected);
  assert.ok(r.why.includes('Vous avez animé le compte LinkedIn de la mairie (+1 200 abonnés), comme demandé.'), 'la phrase vérifiable est conservée');
  assert.ok(r.why.every((w) => !/9 999|Google|Photoshop/.test(w)), `phrases inventées conservées : ${r.why}`);
  assert.match(calls[0], /non_confirmes/);
  assert.doesNotMatch(calls[0], /jeanne\.exemple@/, 'les coordonnées ne sont pas envoyées à l’IA');
});

test('IA en échec ou hors sujet : repli heuristique, aucun appel pour une offre hors sujet', async () => {
  const ctx = await seededCtx();
  let n = 0;
  const failing = { available: true, model: 'fake', json: async () => { n++; throw new Error('429'); } };
  const logs = [];
  const r = await scoreOffer({ offer: offerBase(), profile: ctx.profile, llm: failing, config: ctx.config, log: (l) => logs.push(l) });
  assert.equal(r.by, 'heuristic');
  assert.ok(logs.some((l) => l.action === 'score.ai'));
  n = 0;
  await scoreOffer({ offer: offerBase({ title: 'Plombier', description: 'Chauffage' }), profile: ctx.profile, llm: failing, config: ctx.config });
  assert.equal(n, 0, 'pas d’appel IA pour une offre hors sujet');
});

test('garde-fou : nombres, années et outils non présents dans le profil', async () => {
  const ctx = await seededCtx();
  const offer = offerBase({ description: 'Budget de 500 000 €. Photoshop apprécié.' });
  const f = (t) => findUnsupportedClaims(t, { profile: ctx.profile, offer });
  assert.deepEqual(f('Animation du compte LinkedIn (+1 200 abonnés) en 2024.'), []);
  assert.ok(f('Une audience multipliée par 40').length === 1);
  assert.ok(f('Responsable chez Google pendant cette période').some((x) => /Google/.test(x)));
  assert.deepEqual(f('Vous avez travaillé au Mairie de Testville pour Acme SA à Suresnes'), []);
  assert.ok(f('En 2012, j’ai dirigé 35 personnes').length >= 1);
  assert.ok(f('Je maîtrise Photoshop').length >= 1, 'outil cité par l’offre mais pas par le CV');
  assert.deepEqual(f('Le poste mentionne un budget de 500 000 €'), []);
  assert.deepEqual(f('Madame, Monsieur,\n\nJ’ai animé le compte LinkedIn (+1 200 abonnés).\n\nCordialement,\nJeanne Exemple'), [], 'salutation et signature ne sont pas des affirmations');
  assert.ok(f('Madame, Monsieur,\n\nJ’ai travaillé chez Google.\n\nCordialement,\nX').length >= 1);
});

test('choix du CV : ATS pour un portail, version visuelle pour un envoi direct', async () => {
  const ctx = await seededCtx();
  const resumes = ctx.db.prepare('SELECT * FROM resumes ORDER BY id').all();
  // le second CV est identique en contenu mais son analyse « ATS » est la même → on force une variante visuelle
  ctx.db.prepare("UPDATE resumes SET analysis = json_set(analysis, '$.ats_friendly', json('false'), '$.layout', 'visuel') WHERE label = 'CV_visuel'").run();
  const rs = ctx.db.prepare('SELECT * FROM resumes ORDER BY id').all();
  assert.equal(rs.length, resumes.length);
  const portal = await selectResume({ resumes: rs, offer: offerBase() });
  assert.equal(portal.resume.label, 'CV_ATS');
  assert.match(portal.reason, /ATS/);
  const direct = await selectResume({ resumes: rs, offer: offerBase({ contactEmail: 'rh@acme.fr' }) });
  assert.equal(direct.resume.label, 'CV_visuel');
  // contenus différents + IA : l'IA tranche (libellé inconnu → repli règles)
  ctx.db.prepare("UPDATE resumes SET analysis = json_set(analysis, '$.skills', json('[\"canva\"]')) WHERE label = 'CV_visuel'").run();
  const rs2 = ctx.db.prepare('SELECT * FROM resumes ORDER BY id').all();
  const ai = await selectResume({ resumes: rs2, offer: offerBase(), useAi: true, llm: { available: true, json: async () => ({ resume_label: 'CV_visuel', reason: 'plus orienté contenu' }) } });
  assert.equal(ai.by, 'ai');
  const bad = await selectResume({ resumes: rs2, offer: offerBase(), useAi: true, llm: { available: true, json: async () => ({ resume_label: 'inconnu', reason: '?' }) } });
  assert.equal(bad.by, 'rules');
});

test('scorePending : enregistre score, détail, explications, CV ; statuts selon les seuils', async () => {
  const ctx = await seededCtx();
  saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne', company: 'A', url: 'https://t/a' }));
  saveOffer(ctx.db, offerBase({ title: 'Comptable', description: 'compta', company: 'B', url: 'https://t/b' }));
  const res = await scorePending(ctx, {});
  assert.equal(res.length, 2);
  const rows = ctx.db.prepare('SELECT j.title, j.match_score, j.score_breakdown, j.why_match, j.recommended_resume_id, j.scored_by, a.status, a.match_score ams, a.cv_used FROM job_offers j JOIN applications a ON a.job_id=j.id ORDER BY j.id').all();
  assert.equal(rows[0].status, 'REVIEW');
  assert.equal(rows[0].ams, rows[0].match_score);
  assert.equal(rows[1].status, 'DISCOVERED');
  assert.ok(JSON.parse(rows[0].score_breakdown).metier.weight === 0.25);
  assert.ok(JSON.parse(rows[0].why_match).length >= 3);
  assert.ok(rows[0].recommended_resume_id && rows[0].cv_used);
  assert.deepEqual(await scorePending(ctx, {}), [], 'une offre n’est évaluée qu’une fois');
  assert.ok(ctx.db.prepare("SELECT COUNT(*) c FROM action_log WHERE action='offer.score'").get().c === 2);
});
