import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildConfig } from '../src/config.js';
import { createJobspySource, detectJobspy, mapJobspyOffer, runBridge } from '../src/sources/jobspy.js';
import { defaultSources } from '../src/sources/index.js';
import { tmpDir } from './helpers.js';

const cfg = (env = {}, sources = {}) => {
  const c = buildConfig({ DATA_DIR: tmpDir(), ...env });
  c.search = { ...c.search, sources: { ...c.search.sources, ...sources } };
  return c;
};
const search = { searchKeywords: ['chargé de communication', 'business developer', 'community manager', 'quatrième'], location: { home: 'Suresnes', maxDistanceKm: 20 }, maxAgeHours: 72 };
const hasPython = spawnSync('python3', ['--version']).status === 0;

test('JobSpy : désactivé par défaut, JAMAIS lancé sans activation ni installation', async () => {
  const c = cfg();
  assert.equal(c.search.sources.jobspy.enabled, false);
  const s = createJobspySource(c, { detect: () => { throw new Error('détection inutile'); } });
  assert.equal(s.enabled, false);
  assert.match(s.disabledReason, /désactivée/);
  const on = createJobspySource(cfg({}, { jobspy: { enabled: true } }), { detect: () => ({ state: 'no-jobspy', python: 'python3', reason: 'JobSpy n’est pas installé' }) });
  assert.equal(on.enabled, false);
  assert.match(on.disabledReason, /pas installé/);
  assert.ok(defaultSources(c).some((x) => x.name === 'jobspy'));
});

test('JobSpy : aucune limite ajoutée (toutes les recherches, limites de JobSpy), une recherche en échec n’arrête pas les autres', async () => {
  const calls = [];
  const c = cfg({}, { jobspy: { enabled: true, sites: ['indeed', 'hellowork', 'inconnu'] } });
  const row = (i) => ({ id: `in-${i}`, site: 'indeed', job_url: `https://fr.indeed.com/viewjob?jk=${i}`, title: `Chargé de communication ${i} (H/F)`, company: 'Agence Exemple', location: 'Suresnes, 92', date_posted: '2026-10-07', job_type: 'fulltime', min_amount: 32000, max_amount: 38000, currency: 'EUR', interval: 'yearly', is_remote: false, description: 'CDI. Vous animez la communication digitale.' });
  const s = createJobspySource(c, { detect: () => ({ state: 'ready', python: 'py-test' }), sleep: async () => { throw new Error('aucune pause ajoutée'); }, run: async (py, req) => { calls.push([py, req]); if (calls.length === 2) throw new Error('JobSpy : 429'); return [row(calls.length), row(1)]; } });
  assert.equal(s.enabled, true);
  const offers = await s.fetch(search, {});
  assert.equal(calls.length, 8, 'toutes les recherches sont lancées : un appel par mot-clé et par site');
  assert.deepEqual([...new Set(calls.map((c) => c[1].sites[0]))].sort(), ['hellowork', 'indeed'], 'seuls les sites connus, un site par appel');
  assert.equal(calls[0][1].location, 'Suresnes');
  assert.equal(calls[0][1].hours_old, 72);
  assert.equal(calls[0][1].results_wanted, 500, 'résultats par site : 500 par défaut, sans limite pratique');
  assert.ok(!('proxies' in calls[0][1]));
  assert.equal(offers.length, 7, 'doublons fusionnés, appel en échec ignoré');
  assert.equal(offers[0].source, 'jobspy');
  assert.equal(offers[0].contractType, 'CDI');
  assert.match(offers[0].salary, /32000/);
  assert.match(offers[0].raw.attribution, /JobSpy/);
  // limites facultatives choisies par l'utilisateur
  const mine = [];
  const lim = createJobspySource(cfg({}, { jobspy: { enabled: true, resultsWanted: 7, maxQueries: 1 } }), { detect: () => ({ state: 'ready', python: 'py' }), run: async (py, req) => (mine.push(req), []) });
  await lim.fetch(search, {});
  assert.equal(mine.length, 2, 'un mot-clé × deux sites par défaut');
  assert.equal(mine[0].results_wanted, 7);
  // toutes les recherches échouent : l'erreur remonte
  const bad = createJobspySource(c, { detect: () => ({ state: 'ready', python: 'py' }), run: async () => { throw new Error('bloqué'); } });
  await assert.rejects(() => bad.fetch(search, {}), /bloqué/);
});

test('JobSpy : détection de Python / JobSpy', () => {
  const sp = (map) => (bin, args) => map(bin, args);
  const c = cfg();
  assert.equal(detectJobspy(c, { spawnSyncImpl: () => ({ error: new Error('ENOENT') }) }).state, 'no-python');
  assert.equal(detectJobspy(c, { spawnSyncImpl: sp((b, a) => (a[1].includes('version_info') ? { status: 0, stdout: 'False' } : { status: 0 })) }).state, 'no-python');
  assert.equal(detectJobspy(c, { spawnSyncImpl: sp((b, a) => (a[1].includes('version_info') ? { status: 0, stdout: 'True' } : { status: 1 })) }).state, 'no-jobspy');
  assert.equal(detectJobspy(c, { spawnSyncImpl: sp(() => ({ status: 0, stdout: 'True' })) }).state, 'ready');
  assert.equal(mapJobspyOffer({ title: 'X', job_url: 'https://e/1', description: '' }).raw.incomplete, true);
});

test('JobSpy : pont Python réel avec une fausse bibliothèque (JSON en entrée, JSON en sortie)', { skip: !hasPython }, async () => {
  const dir = tmpDir('jsstub-');
  fs.mkdirSync(path.join(dir, 'jobspy'));
  fs.writeFileSync(path.join(dir, 'jobspy', '__init__.py'), `
import datetime, json, os
class DF:
    def __init__(self, rows): self.rows = rows
    def to_dict(self, orient): return self.rows
def scrape_jobs(**kw):
    open(os.environ['JS_LOG'], 'w').write(json.dumps({k: v for k, v in kw.items()}))
    return DF([{"id": "x1", "site": "indeed", "job_url": "https://e/1", "title": "Business developer", "company": "Acme", "location": "Paris", "date_posted": datetime.date(2026, 10, 7), "min_amount": float("nan"), "description": "CDI"}])
`);
  const log = path.join(dir, 'log.json');
  const jobs = await runBridge('python3', { sites: ['indeed', 'evil'], search_term: 'business developer', location: 'Suresnes', hours_old: 24 }, { extraEnv: { PYTHONPATH: dir, JS_LOG: log } });
  assert.equal(jobs[0].title, 'Business developer');
  assert.equal(jobs[0].date_posted, '2026-10-07');
  assert.equal(jobs[0].min_amount, null, 'NaN converti en null');
  const kw = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(kw.site_name, ['indeed']);
  assert.ok(!('results_wanted' in kw), 'aucun plafond ajouté');
  assert.equal(kw.country_indeed, 'France');
  assert.ok(!('proxies' in kw));
  await assert.rejects(() => runBridge('python3', { sites: ['indeed'] }, { extraEnv: { PYTHONPATH: tmpDir() } }), /JobSpy/);
});

import { openSession } from '../src/sources/jobspy.js';
test('JobSpy : une session Python gardée ouverte traite plusieurs recherches (JobSpy chargé une seule fois) ; le budget de durée saute les recherches restantes', { skip: !hasPython }, async () => {
  const dir = tmpDir('jssess-');
  fs.mkdirSync(path.join(dir, 'jobspy'));
  fs.writeFileSync(path.join(dir, 'jobspy', '__init__.py'), `
import os
with open(os.environ['JS_LOG'], 'a') as f: f.write('import\\n')
class DF:
    def __init__(self, rows): self.rows = rows
    def to_dict(self, orient): return self.rows
def scrape_jobs(**kw):
    return DF([{"id": kw["search_term"], "site": "indeed", "job_url": "https://e/" + kw["search_term"], "title": kw["search_term"], "company": "Acme"}])
`);
  const log = path.join(dir, 'log.txt');
  const s = openSession('python3', { extraEnv: { PYTHONPATH: dir, JS_LOG: log } });
  try {
    assert.equal((await s.ask({ sites: ['indeed'], search_term: 'a' }))[0].title, 'a');
    assert.equal((await s.ask({ sites: ['indeed'], search_term: 'b' }))[0].title, 'b');
  } finally {
    s.close();
  }
  assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').length, 1, 'bibliothèque importée une seule fois');
  const src = createJobspySource({ jobspy: {}, search: { sources: { jobspy: { enabled: true, budgetSec: 0.001, concurrency: 1 } } } }, { detect: () => ({ state: 'ready', python: 'p' }), run: async (_p, r) => (await new Promise((res) => setTimeout(res, 20)), [{ id: r.search_term, job_url: `https://e/${r.search_term}`, title: r.search_term }]) });
  const offers = await src.fetch({ searchKeywords: ['a', 'b', 'c'] });
  assert.equal(offers.length, 1, 'seule la première recherche est lancée, les autres dépassent le budget');
});
