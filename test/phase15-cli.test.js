import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dotenv from 'dotenv';
import { execFileSync } from 'node:child_process';
import { buildConfig } from '../src/config.js';
import { openDb } from '../src/db/index.js';
import { createLogger } from '../src/logger.js';
import { createLlm } from '../src/llm/client.js';
import { createMailer } from '../src/mail/index.js';
import { loadProfile } from '../src/profile/build.js';
import { readEnv, setEnvValues, display, formatValue, isSecret, VARS } from '../src/envfile.js';
import { runSearchPipeline } from '../src/pipeline.js';
import { updateInfo } from '../src/launcher/update.js';
import { saveOffer } from '../src/db/jobs.js';
import { tmpDir, makeCvPdf, seededCtx, offerBase } from './helpers.js';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SECRET = 'SECRET-SYNTHETIQUE-123';
const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');

/** Application de test : racine temporaire (avec .env.example), environnement isolé, prompts programmés, sortie capturée. */
const BACK = 'back';

// ── .env ──────────────────────────────────────────────────────────────────────────────────────────────────────
test('.env : lecture/écriture sans perdre commentaires ni ordre, droits 600, valeurs à guillemets', () => {
  const dir = tmpDir();
  const file = path.join(dir, '.env');
  fs.writeFileSync(file, '# mon commentaire\nA=1\n\nB=deux\n# fin\n', { mode: 0o644 });
  setEnvValues(file, { A: '10', C: 'a b#c' });
  const txt = fs.readFileSync(file, 'utf8');
  assert.equal(txt, '# mon commentaire\nA=10\n\nB=deux\n# fin\nC="a b#c"\n');
  assert.equal((fs.statSync(file).mode & 0o777).toString(8), '600');
  assert.deepEqual(readEnv(file), { A: '10', B: 'deux', C: 'a b#c' });
  setEnvValues(file, { B: null });
  assert.equal(readEnv(file).B, '');
  // doublons : on garde la première occurrence
  fs.writeFileSync(file, 'X=1\nX=2\n');
  setEnvValues(file, { X: '3' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'X=3\n');
  for (const v of ['simple', 'avec espace', "l'apostrophe", 'a"b', '=x=', '#hash', '']) {
    if (v === "l'apostrophe" || v === 'a"b' || v === 'avec espace' || v === '#hash') assert.equal(dotenv.parse(`K=${formatValue(v)}`).K, v, v);
  }
  assert.throws(() => formatValue('a\nb'), /retours à la ligne/);
  assert.throws(() => formatValue(`a"b'c`), /guillemets/);
});

test('.env : créé depuis .env.example si absent ; secrets et identifiants jamais affichés en clair', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, '.env.example'), '# modèle\nFT_CLIENT_ID=\n');
  const file = path.join(dir, '.env');
  setEnvValues(file, { FT_CLIENT_ID: 'abcd1234' }, { template: path.join(dir, '.env.example') });
  assert.match(fs.readFileSync(file, 'utf8'), /^# modèle\nFT_CLIENT_ID=abcd1234\n$/);
  assert.equal(display('FT_CLIENT_SECRET', SECRET), '•••••••• (défini)');
  assert.ok(!display('FT_CLIENT_ID', 'abcd1234').includes('1234'));
  assert.equal(display('FT_CLIENT_SECRET', ''), 'non défini');
  assert.equal(display('PORT', '3000'), '3000');
  for (const k of ['FT_CLIENT_SECRET', 'TOKEN_ENCRYPTION_KEY', 'ADZUNA_APP_KEY', 'MY_NEW_PASSWORD']) assert.ok(isSecret(k), k);
  // toutes les variables du modèle .env.example sont connues du menu
  const known = new Set(VARS.map((v) => v.key));
  const inExample = fs.readFileSync(path.join(ROOT, '.env.example'), 'utf8').split('\n').map((l) => l.match(/^([A-Z_]+)=/)?.[1]).filter(Boolean);
  assert.deepEqual(inExample.filter((k) => !known.has(k)), []);
});

// ── état et tableau de bord ───────────────────────────────────────────────────────────────────────────────────

// ── France Travail ────────────────────────────────────────────────────────────────────────────────────────────

// ── Outlook ───────────────────────────────────────────────────────────────────────────────────────────────────

// ── Claude Code ───────────────────────────────────────────────────────────────────────────────────────────────
function fakeClaudeBin(dir, { auth = 'claude.ai' } = {}) {
  const f = path.join(dir, 'claude');
  fs.writeFileSync(f, `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ] && [ "$2" = "status" ]; then echo '{"loggedIn":true,"authMethod":"${auth}"}'; exit 0; fi\nexit 1\n`, { mode: 0o755 });
  return f;
}
const okRunner = async () => ({ code: 0, stderr: '', stdout: JSON.stringify({ is_error: false, total_cost_usd: 0.01, structured_output: { reponse: 'ok' } }) });

// ── Configuration ─────────────────────────────────────────────────────────────────────────────────────────────

// ── CV et profil ──────────────────────────────────────────────────────────────────────────────────────────────

// ── Recherche ─────────────────────────────────────────────────────────────────────────────────────────────────

test('pipeline réel : les rappels de progression sont appelés, rien n’est envoyé', async () => {
  const ctx0 = await seededCtx();
  const events = [];
  const source = { name: 'fake', enabled: true, fetch: async () => [offerBase({ sourceId: 'p1', url: 'https://example.org/o/p1', title: 'Chargé de communication H/F', company: 'Acme', location: '92 - SURESNES', description: 'Poste de chargé de communication interne et externe. Newsletter, intranet, réseaux sociaux. CDI.' })] };
  const r = await runSearchPipeline(ctx0, { sources: [source], notify: false, progress: { stage: (s) => events.push(`stage:${s}`), source: (e) => events.push(`source:${e.name}:${e.state}`), scored: (i, n) => events.push(`score:${i}/${n}`) } });
  assert.deepEqual(events.filter((e) => !e.startsWith('score')), ['stage:collect', 'source:fake:run', 'source:fake:ok', 'stage:score', 'stage:prepare', 'stage:notify']);
  assert.ok(events.includes('score:1/1'));
  assert.equal(r.collected.inserted.length, 1);
  assert.equal(ctx0.mailer.kind, 'file');
  assert.equal(ctx0.db.prepare("SELECT COUNT(*) c FROM applications WHERE status = 'APPLIED'").get().c, 0);
});

// ── mise à jour ───────────────────────────────────────────────────────────────────────────────────────────────
const g = (cwd, ...a) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
function gitFixture() {
  const base = fs.realpathSync(tmpDir());
  const remote = path.join(base, 'r.git');
  g(base, 'init', '--bare', '-b', 'main', remote);
  const dev = path.join(base, 'dev');
  g(base, 'clone', remote, dev);
  fs.writeFileSync(path.join(dev, 'package.json'), '{"name":"x","version":"0.1.0"}\n');
  fs.writeFileSync(path.join(dev, '.gitignore'), 'data/\n.env\n');
  g(dev, 'add', '-A');
  g(dev, 'commit', '-m', 'v0.1.0');
  g(dev, 'push', '-u', 'origin', 'main');
  const machine = path.join(base, 'machine');
  g(base, 'clone', remote, machine);
  return { dev, machine, publish: (v, msg) => (fs.writeFileSync(path.join(dev, 'package.json'), `{"name":"x","version":"${v}"}\n`), g(dev, 'add', '-A'), g(dev, 'commit', '-m', msg), g(dev, 'push')) };
}

// ── assistant de premier lancement ────────────────────────────────────────────────────────────────────────────

test('réparation : version propre de GitHub, sauvegardes avant remplacement, .env et data/ intacts', async () => {
  const { repairToLatest } = await import('../src/launcher/update.js');
  const f = gitFixture();
  fs.mkdirSync(path.join(f.machine, 'data'));
  fs.writeFileSync(path.join(f.machine, 'data', 'app.db'), 'BASE');
  fs.writeFileSync(path.join(f.machine, '.env'), `FT_CLIENT_SECRET=${SECRET}\n`);
  // état « cassé » : fichier modifié, commit local en plus, et nouveauté sur GitHub
  fs.writeFileSync(path.join(f.machine, 'package.json'), '{"name":"x","version":"0.1.0","bricolé":true}\n');
  g(f.machine, 'commit', '-qam', 'ma modification locale');
  fs.writeFileSync(path.join(f.machine, 'package.json'), '{"name":"x","version":"0.1.0","bricolé":"encore"}\n');
  f.publish('0.9.0', 'version officielle');
  let installs = 0;
  const logs = [];
  const r = repairToLatest(f.machine, { log: (m) => logs.push(m), install: () => (installs++, { ok: true }), now: () => new Date('2026-10-08T12:34:00Z') });
  assert.equal(r.status, 'repaired');
  assert.equal(installs, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.machine, 'package.json'), 'utf8')).version, '0.9.0', 'exactement la version de GitHub');
  assert.equal(g(f.machine, 'status', '--porcelain', '--untracked-files=no'), '');
  assert.match(g(f.machine, 'stash', 'list'), /candidature-sauvegarde-202610081234/);
  assert.match(g(f.machine, 'branch', '--list', 'candidature-sauvegarde-*'), /candidature-sauvegarde-202610081234/);
  assert.equal(fs.readFileSync(path.join(f.machine, 'data', 'app.db'), 'utf8'), 'BASE');
  assert.match(fs.readFileSync(path.join(f.machine, '.env'), 'utf8'), new RegExp(SECRET));
  assert.match(logs.join('\n'), /mises de côté/);
  assert.match(r.message, /sauvegardées/);
  // une mise à jour normale fonctionne ensuite
  f.publish('1.0.0', 'suite');
  assert.equal((await import('../src/launcher/update.js')).runUpdate(f.machine, { log() {}, install: () => ({ ok: true }) }).status, 'updated');
  // hors dépôt / hors ligne : messages clairs, rien n'est modifié
  assert.equal(repairToLatest(tmpDir(), { log() {} }).status, 'not-git');
});

test('mise à jour : .env et data/ intacts, modifications locales mises de côté, fichiers générés remis en état', async () => {
  const { runUpdate } = await import('../src/launcher/update.js');
  const f = gitFixture();
  fs.writeFileSync(path.join(f.dev, 'package-lock.json'), '{"lockfileVersion":3}\n');
  g(f.dev, 'add', '-A');
  g(f.dev, 'commit', '-m', 'lock');
  g(f.dev, 'push');
  g(f.machine, 'pull', '-q');
  fs.mkdirSync(path.join(f.machine, 'data'));
  fs.writeFileSync(path.join(f.machine, 'data', 'app.db'), 'BASE');
  fs.writeFileSync(path.join(f.machine, '.env'), `FT_CLIENT_SECRET=${SECRET}\n`);
  f.publish('0.2.0', 'nouveauté');
  fs.writeFileSync(path.join(f.machine, 'package-lock.json'), '{"lockfileVersion":3,"modifié":"par npm"}\n');
  const logs = [];
  const version = () => JSON.parse(fs.readFileSync(path.join(f.machine, 'package.json'), 'utf8')).version;
  assert.equal(runUpdate(f.machine, { log: (m) => logs.push(m), install: () => ({ ok: true }) }).status, 'updated');
  assert.match(logs.join('\n'), /Fichier généré par npm remis à l'état d'origine : package-lock\.json/);
  assert.equal(version(), '0.2.0');
  // modification faite à la main : sauvegardée, puis mise à jour
  f.publish('0.3.0', 'autre');
  fs.writeFileSync(path.join(f.machine, 'package.json'), '{"name":"x","version":"0.2.0","modif":"locale"}\n');
  assert.equal(runUpdate(f.machine, { log() {}, install: () => ({ ok: true }) }).status, 'updated');
  assert.equal(version(), '0.3.0');
  assert.match(g(f.machine, 'stash', 'list'), /candidature-sauvegarde/);
  assert.equal(fs.readFileSync(path.join(f.machine, 'data', 'app.db'), 'utf8'), 'BASE');
  assert.match(fs.readFileSync(path.join(f.machine, '.env'), 'utf8'), new RegExp(SECRET));
});
