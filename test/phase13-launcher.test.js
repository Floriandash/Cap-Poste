import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { repoStatus, runUpdate, updateNotice } from '../src/launcher/update.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const tmp = () => fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'cand-launcher-'));
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' }).trim();

/** Faux dépôt GitHub (bare) + deux copies : « machine » (l'utilisateur) et « dev » (qui publie). */
function fixture() {
  const base = tmp();
  const remote = path.join(base, 'remote.git');
  g(base, 'init', '--bare', '-b', 'main', remote);
  const dev = path.join(base, 'dev');
  g(base, 'clone', remote, dev);
  fs.writeFileSync(path.join(dev, 'package.json'), '{"name":"x"}\n');
  fs.writeFileSync(path.join(dev, 'app.txt'), 'v1\n');
  fs.writeFileSync(path.join(dev, '.gitignore'), 'data/\n.env\n');
  g(dev, 'add', '-A');
  g(dev, 'commit', '-m', 'v1');
  g(dev, 'push', '-u', 'origin', 'main');
  const machine = path.join(base, 'machine');
  g(base, 'clone', remote, machine);
  const publish = (file, text, msg) => {
    fs.writeFileSync(path.join(dev, file), text);
    g(dev, 'add', '-A');
    g(dev, 'commit', '-m', msg);
    g(dev, 'push');
  };
  return { base, machine, dev, publish };
}

test('mise à jour : à jour → rien ; nouveauté → fast-forward ; données locales intactes', () => {
  const f = fixture();
  assert.equal(runUpdate(f.machine, { log() {} }).status, 'up-to-date');
  fs.mkdirSync(path.join(f.machine, 'data'));
  fs.writeFileSync(path.join(f.machine, 'data', 'app.db'), 'MES DONNEES');
  fs.writeFileSync(path.join(f.machine, '.env'), 'SECRET=1');
  f.publish('app.txt', 'v2\n', 'v2 : nouveauté');
  const st = repoStatus(f.machine);
  assert.deepEqual([st.state, st.behind, st.ahead], ['ok', 1, 0]);
  const logs = [];
  const r = runUpdate(f.machine, { log: (m) => logs.push(m) });
  assert.equal(r.status, 'updated');
  assert.match(logs.join('\n'), /v2 : nouveauté/);
  assert.equal(fs.readFileSync(path.join(f.machine, 'app.txt'), 'utf8'), 'v2\n');
  assert.equal(fs.readFileSync(path.join(f.machine, 'data', 'app.db'), 'utf8'), 'MES DONNEES');
  assert.equal(fs.readFileSync(path.join(f.machine, '.env'), 'utf8'), 'SECRET=1');
  assert.equal(runUpdate(f.machine, { log() {} }).status, 'up-to-date');
});

test('mise à jour : npm install seulement si les dépendances changent', () => {
  const f = fixture();
  let installs = 0;
  const install = () => (installs++, { ok: true });
  f.publish('app.txt', 'v2\n', 'sans dépendances');
  assert.equal(runUpdate(f.machine, { log() {}, install }).status, 'updated');
  assert.equal(installs, 0);
  f.publish('package.json', '{"name":"x","dependencies":{"a":"1"}}\n', 'avec dépendance');
  assert.equal(runUpdate(f.machine, { log() {}, install }).status, 'updated');
  assert.equal(installs, 1);
  f.publish('package.json', '{"name":"x","dependencies":{"a":"2"}}\n', 'encore');
  const bad = runUpdate(f.machine, { log() {}, install: () => ({ ok: false }) });
  assert.equal(bad.status, 'install-failed');
});

test('mise à jour : ne se bloque jamais sur des modifications locales — elles sont sauvegardées avant remplacement', () => {
  const f = fixture();
  fs.mkdirSync(path.join(f.machine, 'data'));
  fs.writeFileSync(path.join(f.machine, 'data', 'app.db'), 'MES DONNEES');
  f.publish('app.txt', 'v2\n', 'v2');
  fs.writeFileSync(path.join(f.machine, 'app.txt'), 'MA MODIF\n');
  const r = runUpdate(f.machine, { log() {}, now: () => new Date('2026-10-08T10:00:00Z') });
  assert.equal(r.status, 'updated');
  assert.equal(fs.readFileSync(path.join(f.machine, 'app.txt'), 'utf8'), 'v2\n', 'version de GitHub');
  assert.match(g(f.machine, 'stash', 'list'), /candidature-sauvegarde-202610081000/, 'modification sauvegardée');
  assert.equal(g(f.machine, 'stash', 'show', '-p', 'stash@{0}').includes('MA MODIF'), true);
  assert.equal(fs.readFileSync(path.join(f.machine, 'data', 'app.db'), 'utf8'), 'MES DONNEES');
  // historique divergent : le commit local est conservé dans une branche de sauvegarde
  f.publish('app.txt', 'v3\n', 'v3');
  fs.writeFileSync(path.join(f.machine, 'local.txt'), 'x');
  g(f.machine, 'add', '-A');
  g(f.machine, 'commit', '-m', 'commit local');
  const d = runUpdate(f.machine, { log() {}, now: () => new Date('2026-10-08T11:00:00Z') });
  assert.equal(d.status, 'updated');
  assert.match(g(f.machine, 'branch', '--list', 'candidature-sauvegarde-202610081100'), /candidature-sauvegarde-202610081100/);
  assert.equal(g(f.machine, 'show', 'candidature-sauvegarde-202610081100:local.txt'), 'x');
  assert.equal(fs.existsSync(path.join(f.machine, 'local.txt')), false);
  assert.equal(runUpdate(f.machine, { log() {} }).status, 'up-to-date');
});

test('mise à jour : hors dépôt Git, sans réseau ou sans branche suivie → message clair', () => {
  assert.equal(runUpdate(tmp(), { log() {} }).status, 'not-git');
  const f = fixture();
  g(f.machine, 'remote', 'set-url', 'origin', path.join(f.base, 'absent.git'));
  assert.equal(runUpdate(f.machine, { log() {} }).status, 'offline');
  g(f.machine, 'checkout', '-b', 'locale');
  assert.equal(runUpdate(f.machine, { log() {} }).status, 'no-upstream');
});

test('rappel de mise à jour : discret, mis en cache 24 h, désactivable, jamais automatique', () => {
  const f = fixture();
  f.publish('app.txt', 'v2\n', 'v2');
  const dataDir = path.join(f.machine, 'data');
  let fetches = 0;
  const status = (root, o) => (fetches++, repoStatus(root, o));
  const t0 = 1_000_000_000_000;
  assert.match(updateNotice(f.machine, { dataDir, now: t0, status, env: {} }), /page Mise à jour/);
  assert.equal(fetches, 1);
  assert.match(updateNotice(f.machine, { dataDir, now: t0 + 3600_000, status, env: {} }), /1 nouveauté/);
  assert.equal(fetches, 1, 'pas de nouveau fetch avant 24 h');
  updateNotice(f.machine, { dataDir, now: t0 + 25 * 3600_000, status, env: {} });
  assert.equal(fetches, 2);
  assert.equal(updateNotice(f.machine, { dataDir, now: t0, status, env: { CANDIDATURE_NO_UPDATE_CHECK: '1' } }), null);
  assert.equal(fs.readFileSync(path.join(f.machine, 'app.txt'), 'utf8'), 'v1\n', 'le rappel ne modifie jamais le code');
});

test('branche par défaut renommée sur GitHub (ex. vers « main ») : la copie suit la nouvelle branche et voit les mises à jour', () => {
  const base = tmp();
  const remote = path.join(base, 'remote.git');
  g(base, 'init', '--bare', '-b', 'ancienne-branche', remote);
  const dev = path.join(base, 'dev');
  g(base, 'clone', remote, dev);
  fs.writeFileSync(path.join(dev, 'app.txt'), 'v1\n');
  g(dev, 'add', '-A');
  g(dev, 'commit', '-m', 'v1');
  g(dev, 'push', '-u', 'origin', 'ancienne-branche');
  const machine = path.join(base, 'machine');
  g(base, 'clone', remote, machine);
  // renommage côté GitHub : nouvelle branche « main », branche par défaut, ancienne supprimée ; puis une mise à jour publiée
  g(dev, 'branch', '-m', 'main');
  g(dev, 'push', '-u', 'origin', 'main');
  g(remote, 'symbolic-ref', 'HEAD', 'refs/heads/main');
  g(dev, 'push', 'origin', '--delete', 'ancienne-branche');
  fs.writeFileSync(path.join(dev, 'app.txt'), 'v2\n');
  g(dev, 'commit', '-am', 'v2');
  g(dev, 'push');
  const st = repoStatus(machine);
  assert.equal(st.state, 'ok');
  assert.equal(st.retargeted, 'origin/main');
  assert.equal(st.upstream, 'origin/main');
  assert.equal(st.behind, 1, 'la mise à jour publiée sur main est vue');
  assert.equal(g(machine, 'rev-parse', '--abbrev-ref', '@{u}'), 'origin/main');
});
