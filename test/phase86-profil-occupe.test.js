import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { launchProfile } from '../src/util/browser-errors.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'profil-'));
const BUSY = new Error('browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory.');

test('profil ouvert par un Chrome déjà lancé : une fenêtre à part s’ouvre, sans erreur', async () => {
  const base = path.join(tmp(), 'profile');
  const tried = [];
  const chromium = { launchPersistentContext: async (dir, o) => { tried.push([dir, o.channel]); if (dir === base) throw BUSY; return { id: 'ok' }; } };
  const r = await launchProfile(chromium, base, {}, [{ channel: 'chrome' }, { channel: 'msedge' }]);
  assert.deepEqual(r.context, { id: 'ok' });
  assert.equal(tried.length, 2, 'un seul essai sur le profil occupé, puis la fenêtre à part');
  assert.equal(tried[1][0], `${base}-fenetre-2`);
  assert.ok(fs.existsSync(`${base}-fenetre-2`));
});

test('une autre erreur (canal introuvable) passe au canal suivant, sans fenêtre à part', async () => {
  const base = path.join(tmp(), 'profile');
  const tried = [];
  const chromium = { launchPersistentContext: async (dir, o) => { tried.push([dir, o.channel]); if (o.channel === 'chrome') throw new Error('chrome: executable not found'); return { id: 'edge' }; } };
  const r = await launchProfile(chromium, base, {}, [{ channel: 'chrome' }, { channel: 'msedge' }]);
  assert.deepEqual(r.context, { id: 'edge' });
  assert.deepEqual(tried.map((t) => t[0]), [base, base]);
});

test('tous les profils occupés : message clair, rien d’inventé', async () => {
  const base = path.join(tmp(), 'profile');
  const chromium = { launchPersistentContext: async () => { throw BUSY; } };
  const r = await launchProfile(chromium, base, {}, [{ channel: 'chrome' }]);
  assert.equal(r.context, null);
  assert.equal(r.errors.length, 3);
});
