import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isLocalUrl, redirectLocal } from '../src/web/redirect.js';

test('redirections : seules les pages de l’application sont acceptées', () => {
  for (const u of ['/', '/offres?msg=ok', '/offer/3?onglet=lettre#versions']) assert.ok(isLocalUrl(u), u);
  for (const u of ['//exemple.org', '/\\exemple.org', 'https://exemple.org', 'offres', '/\t/exemple.org', '']) assert.ok(!isLocalUrl(u), u);
  const seen = [];
  redirectLocal({ redirect: (s, u) => seen.push([s, u]) }, '//exemple.org', 303);
  assert.deepEqual(seen, [[303, '/']]);
  redirectLocal({ redirect: (s, u) => seen.push([s, u]) }, '/offer/3?msg=ok#versions', 303);
  assert.equal(seen[1][1], '/./offer/3?msg=ok#versions');
  // le navigateur retrouve exactement la page voulue, sur la même adresse
  assert.equal(new URL(seen[1][1], 'http://app.test/candidatures').href, 'http://app.test/offer/3?msg=ok#versions');
});
