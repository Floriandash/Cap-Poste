import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { uninstall, isAppFolder, taskPointsHere } from '../src/launcher/uninstall.js';
import { MAC_LABEL, macPlist } from '../src/search-schedule.js';

// Faux dossier d'application et faux dossier personnel : aucune tâche réelle de l'ordinateur n'est touchée.
function fake() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-'));
  const root = path.join(home, 'Cap-Poste');
  for (const [f, text] of [['package.json', '{ "name": "cap-poste" }'], ['src/launcher/start.js', ''], ['.env', 'PORT=3000\n'], ['data/cv/mon-cv.txt', 'CV fictif']]) {
    fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
    fs.writeFileSync(path.join(root, f), text);
  }
  const calls = [];
  const exec = (cmd, args = []) => { calls.push([cmd, ...args].join(' ')); return { code: 1, stdout: '', stderr: '' }; };
  return { home, root, calls, deps: { root, home, exec, platform: 'darwin', running: async () => null, log: () => {} } };
}

test('désinstallation : sans le mot de confirmation, rien n’est touché', async () => {
  const { root, deps } = fake();
  assert.equal((await uninstall({ ...deps, argv: [], question: async () => 'non' })).status, 'cancelled');
  assert.equal((await uninstall({ ...deps, argv: ['--tout'], question: async () => 'oui' })).status, 'cancelled', '--tout demande « supprimer »');
  assert.ok(fs.existsSync(path.join(root, 'data/cv/mon-cv.txt')));
});

test('désinstallation : les données sont mises de côté, puis le dossier est supprimé', async () => {
  const { root, deps } = fake();
  const r = await uninstall({ ...deps, argv: [], question: async () => 'oui' });
  assert.equal(r.status, 'done');
  assert.ok(!fs.existsSync(root));
  assert.equal(fs.readFileSync(path.join(r.backup, 'data/cv/mon-cv.txt'), 'utf8'), 'CV fictif');
  assert.ok(fs.existsSync(path.join(r.backup, '.env')));
});

test('désinstallation : --tout ne garde rien ; application ouverte ou dossier inconnu : refus', async () => {
  const a = fake();
  assert.equal((await uninstall({ ...a.deps, argv: ['--tout'], question: async () => 'supprimer' })).backup, null);
  assert.deepEqual(fs.readdirSync(a.home), []);
  const b = fake();
  assert.equal((await uninstall({ ...b.deps, argv: ['--oui'], running: async () => 'http://127.0.0.1:3000' })).status, 'running');
  assert.ok(fs.existsSync(b.root));
  assert.equal(isAppFolder(b.home, b.home), false);
  fs.writeFileSync(path.join(b.root, 'package.json'), '{ "name": "autre-chose" }');
  assert.equal((await uninstall({ ...b.deps, argv: ['--oui'] })).status, 'refused');
  assert.ok(fs.existsSync(b.root));
});

test('désinstallation : la recherche quotidienne n’est retirée que si elle vise ce dossier', async () => {
  const { home, root, calls, deps } = fake();
  const plist = path.join(home, 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`);
  fs.mkdirSync(path.dirname(plist), { recursive: true });
  const write = (dir) => fs.writeFileSync(plist, macPlist({ time: '09:00', node: '/usr/bin/node', script: path.join(dir, 'src', 'cli', 'search.js'), cwd: dir, logFile: '/tmp/x.log' }));
  write(path.join(home, 'Autre-installation'));
  assert.equal(taskPointsHere(root, deps), false);
  write(root);
  assert.equal(taskPointsHere(root, deps), true);
  await uninstall({ ...deps, argv: ['--oui'] });
  assert.ok(!fs.existsSync(plist), 'tâche retirée');
  assert.ok(calls.some((c) => c.startsWith('launchctl bootout')));
});
