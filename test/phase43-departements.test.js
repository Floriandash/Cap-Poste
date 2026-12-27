import test from 'node:test';
import assert from 'node:assert/strict';
import { passesLocation } from '../src/util/geo.js';
import { planQueries } from '../src/sources/francetravail.js';
import { normalizeSearch } from '../src/search-config.js';
import { seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { tmpDir } from './helpers.js';

const pol = (over = {}) => ({ home: 'Suresnes', maxDistanceKm: null, departments: ['75', '92'], includeRemote: true, unknownLocation: 'keep', ...over });

test('départements choisis : seules les offres 75 et 92 passent, les autres sont écartées', () => {
  assert.equal(passesLocation({ location: 'Paris (75)' }, pol()).ok, true);
  assert.equal(passesLocation({ location: 'Boulogne-Billancourt (92)' }, pol()).ok, true);
  assert.equal(passesLocation({ location: 'Montpellier (34)' }, pol()).ok, false);
  assert.match(passesLocation({ location: 'Montpellier (34)' }, pol()).reason, /département 34/);
});

test('lieu inconnu : gardé par défaut, écarté si le réglage le demande', () => {
  assert.equal(passesLocation({ location: 'Quelque part' }, pol()).ok, true);
  assert.equal(passesLocation({ location: 'Quelque part' }, pol({ unknownLocation: 'drop' })).ok, false);
});

test('sans départements ni distance : aucun filtre (comportement inchangé)', () => {
  assert.equal(passesLocation({ location: 'Montpellier (34)' }, pol({ departments: [] })).ok, true);
});

test('télétravail complet accepté quelle que soit la zone (réglage par défaut)', () => {
  assert.equal(passesLocation({ location: 'Montpellier (34)', remote: 'Télétravail 100 %' }, pol()).ok, true);
  assert.equal(passesLocation({ location: 'Montpellier (34)', remote: 'Télétravail 100 %' }, pol({ includeRemote: false })).ok, false);
});

test('France Travail : une requête par département choisi', () => {
  const s = normalizeSearch({ searchKeywords: ['communication'], location: { home: 'Suresnes', departments: ['92', '75'] }, targets: [] });
  const q = planQueries(s);
  assert.deepEqual(q.map((x) => x.departement), ['92', '75']);
});

test('normalisation : codes en majuscules, doublons retirés, champ absent = vide', () => {
  assert.deepEqual(normalizeSearch({ location: { departments: ['2a', '75', '75'] }, targets: [] }).location.departments, ['2A', '75']);
  assert.deepEqual(normalizeSearch({ targets: [] }).location.departments, []);
});

test('réglages web : liste des départements enregistrée, page affichant la liste', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/settings`)).text();
    assert.match(page, /name="departments" value="92"/);
    assert.match(page, /Toute la France|toute la France/);
    const body = new URLSearchParams([['_csrf', srv.csrfToken], ['home', 'Suresnes'], ['maxDistanceKm', ''], ['departments', '75'], ['departments', '92'], ['c_CDI', 'on'], ['maxAgeDays', '15']]);
    await fetch(`${srv.url}/settings`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
    assert.deepEqual([...ctx.config.search.location.departments].sort(), ['75', '92']);
  } finally {
    srv.server.close();
  }
});

test('navigateur : profil verrouillé (fenêtre déjà ouverte) → message clair, pas la liste technique', async () => {
  const { friendlyBrowserError } = await import('../src/util/browser-errors.js');
  const msg = friendlyBrowserError(['chrome : browserType.launchPersistentContext: Failed to create a ProcessSingleton for your profile directory.', 'msedge : Chromium distribution \'msedge\' is not found'], { product: 'Outlook Web' });
  assert.match(msg, /fenêtre du navigateur .* déjà ouverte/);
  assert.match(msg, /Fermez-la/);
  const none = friendlyBrowserError(['chrome : executable doesn\'t exist', 'msedge : not found'], { product: 'LinkedIn' });
  assert.match(none, /Installez Google Chrome/);
});

test('verrou de navigateur : un verrou laissé par un processus disparu est retiré ; un processus vivant est respecté', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { clearStaleBrowserLock } = await import('../src/util/browser-errors.js');
  const dir = tmpDir();
  fs.symlinkSync('mac-999999', path.join(dir, 'SingletonLock'));
  fs.writeFileSync(path.join(dir, 'SingletonCookie'), 'x');
  const r = clearStaleBrowserLock(dir, { isAlive: () => false });
  assert.equal(r.removed, true);
  assert.equal(fs.existsSync(path.join(dir, 'SingletonCookie')), false);
  fs.symlinkSync(`mac-${process.pid}`, path.join(dir, 'SingletonLock'));
  const live = clearStaleBrowserLock(dir, { isAlive: () => true });
  assert.equal(live.removed, false);
  assert.equal(live.alive, true);
  assert.equal(fs.lstatSync(path.join(dir, 'SingletonLock')).isSymbolicLink(), true, 'verrou d’un processus vivant conservé');
  assert.equal(clearStaleBrowserLock(tmpDir()).removed, false, 'pas de verrou : rien à faire');
});

test('profil verrouillé par un navigateur vivant : fenêtre à part sur un second profil, sans demander de fermer', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { browserProfileDir } = await import('../src/util/browser-errors.js');
  const dir = tmpDir();
  fs.symlinkSync(`mac-${process.pid}`, path.join(dir, 'SingletonLock'));
  const used = browserProfileDir(dir, { isAlive: () => true });
  assert.equal(used, `${dir}-fenetre-2`);
  assert.equal(fs.existsSync(used), true);
  const free = browserProfileDir(tmpDir(), { isAlive: () => false });
  assert.ok(!free.endsWith('-fenetre-2'));
});
