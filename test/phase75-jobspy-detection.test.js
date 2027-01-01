import test from 'node:test';
import assert from 'node:assert/strict';
import { buildConfig } from '../src/config.js';
import { createJobspySource } from '../src/sources/jobspy.js';
import { tmpDir } from './helpers.js';

const cfg = (sources = {}) => {
  const c = buildConfig({ DATA_DIR: tmpDir() });
  c.search = { ...c.search, sources: { ...c.search.sources, ...sources } };
  return c;
};
const search = { searchKeywords: ['chargé de communication'], location: { home: 'Suresnes' }, maxAgeHours: 720 };
const row = {
  id: 'in-1', site: 'indeed', job_url: 'https://fr.indeed.com/viewjob?jk=1', title: 'Chargé de communication digitale (H/F)', company: 'Agence Exemple',
  location: 'Suresnes, 92', date_posted: '2026-10-07', description: 'CDI. Vous animez la communication digitale.',
};

test('JobSpy : une détection « en cours » (serveur web) ne fait pas sauter la source : la recherche attend le résultat', async () => {
  const states = [{ state: 'checking', reason: 'vérification en cours…' }, { state: 'checking', reason: 'vérification en cours…' }, { state: 'ready', python: 'py-test' }];
  let calls = 0;
  const detect = () => states[Math.min(calls++, states.length - 1)];
  const runs = [];
  const s = createJobspySource(cfg({ jobspy: { enabled: true, sites: ['indeed'] } }), { detect, sleep: async () => {}, run: async (py, req) => (runs.push([py, req]), [row]) });
  assert.equal(s.enabled, true, 'pendant la détection la source reste activable');
  const offers = await s.fetch(search, {});
  assert.equal(offers.length, 1, 'les offres sont récupérées une fois la détection finie');
  assert.equal(runs[0][0], 'py-test', 'Python de la détection terminée');
});

test('JobSpy : détection terminée sans JobSpy → erreur claire (pas de recherche silencieuse)', async () => {
  const states = [{ state: 'checking', reason: 'vérification en cours…' }, { state: 'no-jobspy', python: 'python3', reason: 'JobSpy n’est pas installé' }];
  let calls = 0;
  const s = createJobspySource(cfg({ jobspy: { enabled: true } }), { detect: () => states[Math.min(calls++, 1)], sleep: async () => {}, run: async () => [row] });
  await assert.rejects(() => s.fetch(search, {}), /pas installé/);
});

test('JobSpy : une fois prête, la détection n’est plus relancée à chaque recherche', async () => {
  let calls = 0;
  const detect = () => (calls++, { state: 'ready', python: 'py' });
  const s = createJobspySource(cfg({ jobspy: { enabled: true, sites: ['indeed'] } }), { detect, sleep: async () => {}, run: async () => [] });
  await s.fetch(search, {});
  assert.equal(s.enabled, true);
  assert.equal(calls, 1);
});
