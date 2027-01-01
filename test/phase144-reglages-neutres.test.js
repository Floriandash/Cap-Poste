import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { keepPreviousSearch } from '../src/keep-settings.js';
import { loadSearchConfig } from '../src/search-config.js';
import { runSearchPipeline } from '../src/pipeline.js';
import { makeCtx, tmpDir } from './helpers.js';

const OLD = { targets: [{ id: 'jardin', label: 'Jardinier', enabled: true, titles: ['jardinier'] }], location: { home: 'Nantes', maxDistanceKm: 10, places: [{ name: 'Nantes', insee: '44109', tier: 1 }] } };
const read = () => JSON.stringify(OLD);
const setup = (local) => {
  const dir = tmpDir();
  const p = { root: dir, dbPath: path.join(dir, 'app.db'), localPath: path.join(dir, 'search.local.json') };
  fs.writeFileSync(p.dbPath, '');
  if (local) fs.writeFileSync(p.localPath, JSON.stringify(local));
  return p;
};
const saved = (p) => JSON.parse(fs.readFileSync(p.localPath, 'utf8'));

test('réglages livrés : une ville, aucun métier choisi', () => {
  const s = loadSearchConfig({ basePath: 'config/search.json', localPath: null, env: {} });
  assert.deepEqual(s.targets, []);
  assert.equal(s.location.home, 'Paris');
});

test('installation existante : ce qui n’était pas enregistré est repris de la version précédente, le reste n’est pas touché', () => {
  const p = setup({ location: { maxDistanceKm: 40 }, maxAgeDays: 7 });
  assert.equal(keepPreviousSearch({ ...p, read }), true);
  assert.deepEqual(saved(p).targets, OLD.targets);
  assert.deepEqual([saved(p).location.home, saved(p).location.maxDistanceKm, saved(p).maxAgeDays], ['Nantes', 40, 7]);
  assert.equal(keepPreviousSearch({ ...p, read }), false, 'une seule fois');
});

test('réglages conservés : jamais pour une installation neuve, ni si la version précédente est déjà neutre ou illisible', () => {
  const fresh = setup();
  fs.rmSync(fresh.dbPath);
  assert.equal(keepPreviousSearch({ ...fresh, read }), false);
  assert.equal(keepPreviousSearch({ ...setup(), read: () => '{"targets":[]}' }), false);
  assert.equal(keepPreviousSearch({ ...setup(), read: () => { throw new Error('pas de version précédente'); } }), false);
});

test('après « git reset » vers une version neutre, les anciens réglages sont lus dans ORIG_HEAD', () => {
  const p = setup();
  const env = { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.test', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.test' };
  const git = (...a) => execFileSync('git', ['-C', p.root, ...a], { env, stdio: 'pipe' });
  const file = path.join(p.root, 'config', 'search.json');
  fs.mkdirSync(path.dirname(file));
  git('init', '-q');
  fs.writeFileSync(file, JSON.stringify(OLD));
  git('add', 'config'); git('commit', '-qm', 'avant');
  fs.writeFileSync(file, '{"targets":[]}');
  git('commit', '-qam', 'neutre');
  git('reset', '-q', '--hard', 'HEAD~1');
  git('reset', '-q', '--hard', 'HEAD@{1}');
  assert.equal(keepPreviousSearch(p), true);
  assert.equal(saved(p).location.home, 'Nantes');
});

test('recherche sans métier : un message clair, aucun site interrogé', async () => {
  const ctx = makeCtx();
  ctx.config.search = loadSearchConfig({ basePath: 'config/search.json', localPath: null, env: {} });
  await assert.rejects(runSearchPipeline(ctx), /Choisissez d’abord au moins un métier/);
});
