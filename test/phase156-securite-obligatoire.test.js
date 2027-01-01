import './setup-base.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { applySecurityUpdate, olderThan } from '../src/launcher/securite.js';
import { tmpDir } from './helpers.js';

const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();

/** Une « machine » en 1.0.0, avec une base, et un dépôt distant qui publie la suite. */
function fixture() {
  const base = fs.realpathSync(tmpDir());
  const remote = path.join(base, 'r.git');
  g(base, 'init', '--bare', '-b', 'main', remote);
  const dev = path.join(base, 'dev');
  g(base, 'clone', remote, dev);
  const publish = (version, minimum) => {
    fs.writeFileSync(path.join(dev, 'package.json'), `{"name":"x","version":"${version}"}\n`);
    if (minimum) fs.writeFileSync(path.join(dev, 'securite.json'), `{"version":"${minimum}"}\n`);
    g(dev, 'add', '-A'); g(dev, 'commit', '-m', version); g(dev, 'push', '-u', 'origin', 'main');
  };
  fs.writeFileSync(path.join(dev, '.gitignore'), 'data/\n');
  publish('1.0.0');
  const machine = path.join(base, 'machine');
  g(base, 'clone', remote, machine);
  const dataDir = path.join(machine, 'data');
  fs.mkdirSync(dataDir);
  const dbPath = path.join(dataDir, 'app.db');
  const write = (v) => { const db = new Database(dbPath); db.exec('CREATE TABLE IF NOT EXISTS t(v)'); db.prepare('INSERT INTO t VALUES (?)').run(v); db.close(); };
  const rows = () => { const db = new Database(dbPath); try { return db.prepare('SELECT v FROM t').all().map((r) => r.v); } finally { db.close(); } };
  write('avant');
  const version = () => JSON.parse(fs.readFileSync(path.join(machine, 'package.json'), 'utf8')).version;
  const logs = [];
  const run = (opts = {}) => applySecurityUpdate(machine, { dataDir, dbPath, env: {}, log: (m) => logs.push(m), install: () => ({ ok: true }), selfcheck: async () => ({ ok: true }), ...opts });
  /** Publication comme sur GitHub : un seul commit, qui remplace tout l'historique. */
  const replace = (version, minimum) => {
    fs.writeFileSync(path.join(dev, 'package.json'), `{"name":"x","version":"${version}"}\n`);
    fs.writeFileSync(path.join(dev, 'securite.json'), `{"version":"${minimum}"}\n`);
    g(dev, 'add', '-A');
    g(dev, 'reset', '--soft', g(dev, 'commit-tree', g(dev, 'write-tree'), '-m', version));
    g(dev, 'push', '-qf', 'origin', 'main');
  };
  return { machine, dataDir, publish, replace, version, run, logs, write, rows };
}

test('versions comparées comme des nombres ; securite.json ne demande jamais une version non publiée', () => {
  assert.ok(olderThan('1.0.9', '1.0.10') && olderThan('0.9.0', '1.0.0') && !olderThan('1.0.1', '1.0.1') && !olderThan('2.0.0', '1.9.9'));
  const read = (f) => JSON.parse(fs.readFileSync(new URL(`../${f}`, import.meta.url), 'utf8')).version;
  assert.ok(!olderThan(read('package.json'), read('securite.json')));
});

test('version sûre : une simple nouveauté n’est pas installée d’office', async () => {
  const f = fixture();
  f.publish('1.1.0', '1.0.0');
  assert.equal((await f.run()).status, 'not-needed');
  assert.equal(f.version(), '1.0.0');
});

test('version vulnérable : mise à jour sans rien demander, base copiée avant', async () => {
  const f = fixture();
  f.publish('1.0.2', '1.0.1');
  assert.equal((await f.run()).status, 'updated');
  assert.equal(f.version(), '1.0.2');
  assert.equal(fs.readdirSync(path.join(f.dataDir, 'backups')).filter((n) => n.startsWith('avant-securite-')).length, 1);
  assert.deepEqual(f.rows(), ['avant']);
});

test('la nouvelle version ne démarre pas : retour au programme et à la base d’avant, sans boucle au lancement suivant', async () => {
  const f = fixture();
  f.publish('1.0.2', '1.0.1');
  const broken = async () => { f.write('abîmé'); return { ok: false, error: 'casse' }; };
  assert.equal((await f.run({ selfcheck: broken })).status, 'rolled-back');
  assert.equal(f.version(), '1.0.0');
  assert.deepEqual(f.rows(), ['avant']);
  assert.equal((await f.run({ selfcheck: broken })).status, 'failed-before');
  f.publish('1.0.3');
  assert.equal((await f.run()).status, 'updated');
  assert.equal(f.version(), '1.0.3');
});

test('jamais sur un programme modifié, ni sans connexion, ni si les vérifications sont désactivées', async () => {
  const f = fixture();
  f.publish('1.0.2', '1.0.1');
  assert.equal((await f.run({ env: { CANDIDATURE_NO_UPDATE_CHECK: '1' } })).status, 'skipped');
  fs.writeFileSync(path.join(f.machine, 'package.json'), '{"name":"x","version":"1.0.0","modif":1}\n');
  assert.equal((await f.run()).status, 'manual');
  assert.match(fs.readFileSync(path.join(f.machine, 'package.json'), 'utf8'), /modif/);
  g(f.machine, 'checkout', '--', 'package.json');
  g(f.machine, 'remote', 'set-url', 'origin', path.join(f.machine, 'absent.git'));
  assert.equal((await f.run()).status, 'skipped');
  assert.equal(f.version(), '1.0.0');
});

test('historique remplacé sur GitHub : ni pris pour une modification, ni branche de sauvegarde, même après un retour arrière', async () => {
  const f = fixture();
  f.replace('1.0.2', '1.0.1');
  const broken = async () => ({ ok: false, error: 'casse' });
  assert.equal((await f.run({ selfcheck: broken })).status, 'rolled-back');
  assert.equal(f.version(), '1.0.0');
  f.replace('1.0.3', '1.0.1');
  assert.equal((await f.run()).status, 'updated');
  assert.equal(f.version(), '1.0.3');
  f.replace('1.0.4', '1.0.4');
  assert.equal((await f.run()).status, 'updated');
  assert.equal(g(f.machine, 'branch', '--list', 'candidature-sauvegarde-*'), '');
  // un commit à vous reste reconnu et protégé
  fs.writeFileSync(path.join(f.machine, 'moi.txt'), 'x');
  g(f.machine, 'add', '-A'); g(f.machine, 'commit', '-qm', 'à moi');
  f.replace('1.0.5', '1.0.5');
  assert.equal((await f.run()).status, 'manual');
  assert.ok(fs.existsSync(path.join(f.machine, 'moi.txt')));
});
