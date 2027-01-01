import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { scoreOffer, SCORING_METHOD } from '../src/matching/index.js';
import { profileForTarget, targetProfilesOf } from '../src/matching/target-profile.js';

const COM_CV = 'Chargé de communication interne. Rédaction de newsletters, gestion des réseaux sociaux, relations presse, Canva, WordPress.';
const commTarget = { id: 'comm', label: 'Chargé de communication', titles: ['charge de communication interne'] };

test('profil par métier : les compétences viennent seulement des CV associés au métier', async () => {
  const ctx = await seededCtx({});
  const base = ctx.profile;
  const p = profileForTarget(base, [COM_CV]);
  const ids = p.skills.detected.map((s) => s.id);
  assert.ok(ids.includes('newsletter') && ids.includes('canva') && ids.includes('relations-presse'), 'compétences du CV de communication');
  assert.deepEqual(p.skills.confirmed_by_candidate, [], 'pas de compétences validées venues d’un autre métier');
  assert.equal(profileForTarget(base, []), null, 'aucun CV associé : pas de profil dédié');
});

test('targetProfilesOf : un profil par métier qui a un CV associé, les autres gardent le profil global', async () => {
  const ctx = await seededCtx({});
  const resumes = [{ text: COM_CV, analysis: { targets: ['comm'] } }, { text: 'Business developer, prospection B2B, CRM', analysis: { targets: ['bd'] } }];
  const tps = targetProfilesOf(ctx.profile, resumes, [commTarget, { id: 'sans-cv', label: 'Sans CV' }]);
  assert.ok(tps.comm, 'métier avec CV');
  assert.equal(tps['sans-cv'], undefined, 'métier sans CV : profil global');
});

test('notation : une offre du métier de communication est notée avec le CV de communication (compétences plus fortes)', async () => {
  const ctx = await seededCtx({});
  const config = { ...ctx.config, search: { ...ctx.config.search, targets: [commTarget] } };
  const offer = offerBase({ title: 'Chargé de communication interne H/F', description: 'Newsletters internes, réseaux sociaux, relations presse, Canva et WordPress.' });
  const llm = { available: false };
  const globalOnly = await scoreOffer({ offer, profile: ctx.profile, llm, config });
  const dedicated = await scoreOffer({ offer, profile: ctx.profile, llm, config, targetProfiles: { comm: profileForTarget(ctx.profile, [COM_CV]) } });
  assert.ok(dedicated.parts.competences.score > globalOnly.parts.competences.score, `compétences : ${dedicated.parts.competences.score} > ${globalOnly.parts.competences.score}`);
  assert.ok(dedicated.total > globalOnly.total, `total : ${dedicated.total} > ${globalOnly.total}`);
  assert.equal(dedicated.parts.metier.target, 'comm', 'l’offre est reconnue comme visant ce métier');
});

test('méthode de notation versionnée (une seule re-notation à la mise à jour)', () => {
  assert.equal(SCORING_METHOD, 'metier-1');
});
