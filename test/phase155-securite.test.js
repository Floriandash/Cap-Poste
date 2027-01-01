import './setup-base.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertPublicUrl, publicFetch, limitedText } from '../src/util/safe-fetch.js';
import { ensureDirs, buildConfig } from '../src/config.js';
import { checkOfferOnline } from '../src/triage.js';
import { prepareExtension, proofFor, allowedCaller } from '../src/experimental/extension.js';
import { makeCtx, tmpDir } from './helpers.js';
import { readInBrowser } from '../src/sources/ad-reader.js';

test('adresses locales ou privées refusées, adresses publiques acceptées', async () => {
  for (const url of ['http://127.0.0.1:3000/', 'http://localhost/', 'http://2130706433/', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/', 'http://192.168.1.1/', 'http://169.254.169.254/latest', 'http://box.local/', 'http://routeur/', 'file:///etc/passwd']) {
    await assert.rejects(assertPublicUrl(url, { resolve: false }), url);
  }
  await assertPublicUrl('https://www.francetravail.fr/offre', { resolve: false });
});

test('une redirection vers le réseau local est refusée avant d’être suivie', async () => {
  const seen = [];
  const web = publicFetch(async (url) => (seen.push(url), new Response(null, { status: 302, headers: { location: 'http://192.168.1.1/admin' } })));
  await assert.rejects(web('https://emploi.example.com/a'), /privée/);
  assert.deepEqual(seen, ['https://emploi.example.com/a']);
  const r = await checkOfferOnline('http://127.0.0.1:9/x', { fetchImpl: async () => assert.fail('aucune requête') });
  assert.equal(r.status, 'non_verifiable');
});

test('une page géante n’est lue que jusqu’à la limite', async () => {
  assert.equal((await limitedText(new Response('a'.repeat(5000)), 100)).length, 100);
});

test('dossier de données réservé à votre compte', { skip: process.platform === 'win32' }, () => {
  const dir = path.join(tmpDir(), 'data');
  fs.mkdirSync(dir, { mode: 0o755 });
  ensureDirs(buildConfig({ DATA_DIR: dir }));
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
});

test('extension : l’application prouve qu’elle a la clé, sans la dévoiler, et pas aux pages web', () => {
  const ctx = makeCtx();
  const dir = prepareExtension(ctx, 3000);
  const key = JSON.parse(fs.readFileSync(path.join(dir, 'config.js'), 'utf8').match(/= (\{.*\});/)[1]).cle;
  const nonce = 'ab'.repeat(16);
  assert.equal(proofFor(ctx, {}, nonce, 3001), crypto.createHmac('sha256', key).update(`${nonce}:3001`).digest('hex'));
  assert.equal(proofFor(ctx, { origin: 'https://pirate.example' }, nonce, 3001), null);
  assert.equal(proofFor(ctx, {}, 'court', 3001), null);
  assert.ok(allowedCaller(ctx, { 'x-candidature-cle': key }));
  assert.match(fs.readFileSync(path.join(dir, 'popup.js'), 'utf8'), /if \(!\(await proven\(CANDIDATURE\.port \+ i\)\)\) continue;/);
});

test('annonce ouverte dans le navigateur : ni adresse locale, ni redirection vers votre réseau', async () => {
  const dir = tmpDir();
  const config = buildConfig({ DATA_DIR: dir });
  await assert.rejects(readInBrowser(config, 'http://127.0.0.1:3000/comptes', { playwright: {} }), /privée/);
  const page = { goto: async () => {}, url: () => 'http://192.168.1.1/admin', evaluate: async () => 'secret '.repeat(100), content: async () => '<p>secret</p>', title: async () => '' };
  const playwright = { chromium: { launchPersistentContext: async () => ({ pages: () => [page], close: async () => {} }) } };
  await assert.rejects(readInBrowser(config, 'https://emploi.example.com/a', { playwright, sleep: async () => {} }), /privée/);
});
