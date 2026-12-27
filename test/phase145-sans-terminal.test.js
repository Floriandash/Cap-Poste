import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { alreadyRunning, ensureFiles, linkToRepository, missingDependencies } from '../src/launcher/start.js';
import { installJobspy, jobspyVenvPython } from '../src/sources/jobspy.js';
import { tmpDir, seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { startSearchSchedule } from '../src/search-schedule.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

test('lanceurs à double-clic : présents, exécutables, et pointent sur le démarrage', () => {
  for (const f of ['Candidature.command', 'Candidature.sh', 'Candidature.bat']) assert.match(read(f), /node src[/\\]launcher[/\\]start\.js/, f);
  if (process.platform !== 'win32') for (const f of ['Candidature.command', 'Candidature.sh']) assert.ok(fs.statSync(path.join(ROOT, f)).mode & 0o100, `${f} exécutable`);
});

test('premier démarrage : .env et data/ créés une seule fois, rien n’est écrasé ; composants manquants repérés', () => {
  const root = tmpDir();
  fs.writeFileSync(path.join(root, '.env.example'), 'PORT=3000\n');
  fs.writeFileSync(path.join(root, 'package.json'), '{"dependencies":{"absent-exprès":"1.0.0"}}');
  assert.deepEqual(ensureFiles(root), ['.env', 'data/', 'data/cv/']);
  fs.writeFileSync(path.join(root, '.env'), 'PORT=4000\n');
  assert.deepEqual(ensureFiles(root), []);
  assert.equal(fs.readFileSync(path.join(root, '.env'), 'utf8'), 'PORT=4000\n');
  assert.deepEqual(missingDependencies(root), ['absent-exprès']);
  assert.deepEqual(missingDependencies(ROOT), []);
});

test('dossier téléchargé en ZIP : relié à la version publiée, sans toucher aux données personnelles', () => {
  const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'ignore' });
  const base = tmpDir();
  const remote = path.join(base, 'r.git');
  const dev = path.join(base, 'dev');
  g(base, 'init', '--bare', '-b', 'main', remote);
  g(base, 'clone', remote, dev);
  fs.writeFileSync(path.join(dev, 'app.txt'), 'publié\n');
  fs.writeFileSync(path.join(dev, '.gitignore'), 'data/\n.env\n');
  g(dev, 'add', '-A');
  g(dev, 'commit', '-m', 'v1');
  g(dev, 'push', '-u', 'origin', 'main');
  const zip = path.join(base, 'zip');
  fs.mkdirSync(path.join(zip, 'data'), { recursive: true });
  fs.writeFileSync(path.join(zip, 'app.txt'), 'ancien\n');
  fs.writeFileSync(path.join(zip, '.env'), 'PORT=1\n');
  fs.writeFileSync(path.join(zip, 'data', 'app.db'), 'BASE');
  // adresse injoignable : aucun .git laissé à moitié
  assert.equal(linkToRepository(zip, { url: path.join(base, 'nulle-part.git') }).status, 'failed');
  assert.ok(!fs.existsSync(path.join(zip, '.git')));
  assert.equal(linkToRepository(zip, { url: remote }).status, 'linked');
  assert.equal(fs.readFileSync(path.join(zip, 'app.txt'), 'utf8'), 'publié\n');
  assert.equal(fs.readFileSync(path.join(zip, '.env'), 'utf8'), 'PORT=1\n');
  assert.equal(fs.readFileSync(path.join(zip, 'data', 'app.db'), 'utf8'), 'BASE');
  assert.equal(linkToRepository(zip, { url: remote }).status, 'already');
  assert.equal(linkToRepository(tmpDir(), { url: remote, run: () => ({ status: 1 }) }).status, 'no-git');
});

test('application déjà ouverte : reconnue, on ne la lance pas une seconde fois', async () => {
  const fetchImpl = async (u) => {
    if (u.includes(':3001/')) return { ok: true, text: async () => '{"name":"Candidature"}' };
    throw new Error('rien');
  };
  assert.equal(await alreadyRunning(3000, { fetchImpl, tries: 3 }), 'http://127.0.0.1:3001');
  assert.equal(await alreadyRunning(3000, { fetchImpl, tries: 1 }), null);
});

test('installation de JobSpy : dans data/, avec un message clair si Python manque', async () => {
  const fake = (answers) => {
    const calls = [];
    const spawnImpl = (cmd, args) => {
      calls.push([cmd, ...args]);
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => {};
      const { code, out } = answers(cmd, args);
      setImmediate(() => { child.stdout.emit('data', out ?? ''); child.emit('close', code); });
      return child;
    };
    return { calls, spawnImpl };
  };
  const config = { dataDir: '/tmp/donnees' };
  const none = fake(() => ({ code: 1 }));
  const r = await installJobspy(config, { spawnImpl: none.spawnImpl, platform: 'linux' });
  assert.equal(r.ok, false);
  assert.match(r.message, /python\.org/);
  const ok = fake((cmd, args) => ({ code: 0, out: args[0] === '-c' ? 'True\n' : '' }));
  assert.equal((await installJobspy(config, { spawnImpl: ok.spawnImpl, platform: 'linux' })).ok, true);
  assert.deepEqual(ok.calls[1], ['python3', '-m', 'venv', path.join('/tmp/donnees', 'jobspy-venv')]);
  assert.deepEqual(ok.calls[2], [jobspyVenvPython('/tmp/donnees', 'linux'), '-m', 'pip', 'install', '--upgrade', 'python-jobspy']);
});

test('plus aucune commande à taper dans les messages de l’application', () => {
  const files = fs.readdirSync(path.join(ROOT, 'src'), { recursive: true }).filter((f) => f.endsWith('.js')).map((f) => path.join('src', f));
  for (const f of files) assert.doesNotMatch(read(f), /candidature (web|maj|doctor|mailing|cv|reglages)\b|npm run |pip install -U python-jobspy »|claude auth login/, f);
});

test('application déjà ouverte : le vrai serveur est reconnu', async () => {
  const srv = await startServer(await seededCtx({}), { port: 0, hooks: defaultHooks() });
  try {
    assert.equal(await alreadyRunning(Number(new URL(srv.url).port), { tries: 1 }), srv.url);
  } finally {
    srv.server.close();
  }
});

test('installation neuve sans métier : pas de recherche de rattrapage (donc pas d’erreur au démarrage)', () => {
  let runs = 0;
  const s = startSearchSchedule({ config: { dataDir: tmpDir(), search: { searchKeywords: [] } } }, { run: () => { runs++; } });
  assert.equal(s.check(), false);
  s.stop();
  assert.equal(runs, 0);
});

test('consigne à l’IA : les lieux à privilégier sont ceux de la personne', async () => {
  const { preferredPlaces } = await import('../src/matching/ai.js');
  assert.equal(preferredPlaces({ home: 'Lyon', places: [{ name: 'Lyon' }, { name: 'Villeurbanne' }] }), 'Lyon, Villeurbanne');
  assert.equal(preferredPlaces({}), 'sans préférence');
});
