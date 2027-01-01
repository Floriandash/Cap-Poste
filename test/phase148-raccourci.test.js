import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { ensureShortcut, removeShortcut, shortcutName } from '../src/launcher/shortcut.js';

const NAME = shortcutName(path.resolve(import.meta.dirname, '..'));

// Faux dossier personnel et faux dossier d'application : l'ordinateur n'est pas touché.
function fake(pathVar) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'maison-'));
  const root = path.join(home, "Dossier d'essai");
  fs.mkdirSync(path.join(root, 'src', 'launcher'), { recursive: true });
  fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'cap-poste', type: 'module', raccourci: NAME }));
  fs.writeFileSync(path.join(root, 'src', 'launcher', 'start.js'), "console.log('ouvert ' + process.argv.slice(2).join(' '));\n");
  const env = { PATH: pathVar ?? `${path.join(home, '.local', 'bin')}:/usr/bin`, SHELL: '/bin/zsh' };
  return { home, root, opts: { platform: 'linux', home, env } };
}

test('le raccourci est déclaré et ouvre l’application', () => {
  assert.match(NAME, /^(capposte|candidature)$/);
  const { root, opts } = fake();
  const r = ensureShortcut(root, opts);
  assert.equal(r.status, 'created');
  assert.equal(r.newTerminal, false);
  if (process.platform !== 'win32') assert.equal(execFileSync(r.file, ['ici'], { encoding: 'utf8', env: { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin` } }).trim(), 'ouvert ici');
  assert.equal(ensureShortcut(root, opts).status, 'ok');
});

test('dossier absent du PATH : la ligne est ajoutée une fois, puis retirée à la désinstallation', () => {
  const { home, root, opts } = fake('/usr/bin');
  const rc = path.join(home, '.zshrc');
  fs.writeFileSync(rc, 'alias ll="ls -l"\n');
  const r = ensureShortcut(root, opts);
  assert.equal(r.newTerminal, true);
  ensureShortcut(root, opts);
  assert.equal(fs.readFileSync(rc, 'utf8').match(/\.local\/bin/g).length, 1);
  assert.deepEqual(removeShortcut(root, opts), [r.file]);
  assert.ok(!fs.existsSync(r.file));
  assert.match(fs.readFileSync(rc, 'utf8'), /alias ll/);
  assert.doesNotMatch(fs.readFileSync(rc, 'utf8'), /\.local\/bin/);
});

test('une commande du même nom venue d’ailleurs n’est jamais écrasée ; un ancien lien cassé est remplacé', () => {
  const a = fake();
  const file = path.join(a.home, '.local', 'bin', NAME);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\necho autre\n');
  assert.equal(ensureShortcut(a.root, a.opts).status, 'taken');
  assert.deepEqual(removeShortcut(a.root, a.opts), []);
  assert.match(fs.readFileSync(file, 'utf8'), /echo autre/);
  fs.rmSync(file);
  fs.symlinkSync(path.join(a.home, 'candidature-ancienne', 'bin.js'), file);
  assert.equal(ensureShortcut(a.root, a.opts).status, 'created');
  assert.ok(fs.lstatSync(file).isFile());
});

test('Windows : un fichier .cmd dans le dossier des commandes de npm', () => {
  const { home, root } = fake();
  const appdata = path.join(home, 'AppData', 'Roaming');
  const opts = { platform: 'win32', home, env: { APPDATA: appdata, Path: path.join(appdata, 'npm') } };
  const r = ensureShortcut(root, opts);
  assert.equal(r.file, path.join(appdata, 'npm', `${NAME}.cmd`));
  assert.match(fs.readFileSync(r.file, 'utf8'), /@echo off\r\n[\s\S]*node "%USERPROFILE%.*start\.js" %\*/);
  assert.deepEqual(removeShortcut(root, opts), [r.file]);
});
