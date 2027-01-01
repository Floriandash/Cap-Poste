import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { updateInfo } from '../src/launcher/update.js';
import { tmpDir } from './helpers.js';

function repo() {
  const root = tmpDir();
  const g = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  g('init', '-q');
  g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '--allow-empty', '-qm', 'one');
  return { root, head: g('rev-parse', 'HEAD') };
}

test('après une mise à jour (nouveau commit), un cache « disponible » ne reste pas affiché : revérification', () => {
  const { root, head } = repo();
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(path.join(dataDir, '.update-check.json'), JSON.stringify({ checkedAt: Date.now(), behind: 3, incoming: '9.9.9', ok: true, head: 'ancien-commit' }));
  let calls = 0;
  const status = () => (calls++, { state: 'ok', behind: 0 });
  const r = updateInfo(root, { dataDir, status, env: {} });
  assert.equal(calls, 1, 'une seule revérification');
  assert.equal(r.state, 'latest', 'plus de « disponible » rouge après la mise à jour');
  const c = JSON.parse(fs.readFileSync(path.join(dataDir, '.update-check.json'), 'utf8'));
  assert.equal(c.head, head);
  // même commit, cache récent : pas de nouvel appel
  updateInfo(root, { dataDir, status, env: {} });
  assert.equal(calls, 1);
});
