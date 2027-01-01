import test from 'node:test';
import assert from 'node:assert/strict';
import { norm, htmlToText, removeAll, trimLineEnds, looksLikeEmail } from '../src/util/text.js';
import { decodeEntities } from '../src/sources/scrape.js';
import { stripEnvelope } from '../src/matching/guard.js';
import { parsePastedOffer } from '../src/sources/manual.js';
import { seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

test('entités : une seule lecture, « &amp;lt; » reste « &lt; »', () => {
  assert.equal(htmlToText('R&amp;D &amp;lt;b&gt; &amp;#60;'), 'R&D &lt;b> &#60;');
  assert.equal(decodeEntities('A &amp;lt; B &lt; C'), 'A &lt; B < C');
});

test('textes piégés : traités vite, résultat inchangé sur un texte normal', () => {
  const t0 = Date.now();
  norm(`${'.'.repeat(100_000)}a`);
  trimLineEnds(`${' '.repeat(100_000)}a`);
  stripEnvelope(`${'\n'.repeat(100_000)}a`);
  looksLikeEmail(`a@${'.'.repeat(100_000)} `);
  assert.ok(Date.now() - t0 < 2000);
  assert.equal(norm('Développeur .NET, niveau senior... (CI/CD).'), 'developpeur net niveau senior ci cd');
  assert.equal(norm('Node.js et C++ '), 'node.js et c++');
  assert.equal(trimLineEnds('a  \nb\t\n c '), 'a\nb\n c');
  assert.equal(stripEnvelope('Madame, Monsieur,\nTexte.\n\nCordialement,\nMoi').trim(), 'Texte.');
  assert.deepEqual(['a@b.fr', 'prenom.nom@mail.societe.co', 'a@b', 'a b@c.fr', 'a@b..fr'].map(looksLikeEmail), [true, true, false, false, false]);
  assert.equal(removeAll('<<b>i>texte', /<[^<>]*>/g), 'texte');
  assert.equal(parsePastedOffer('Poste :\n  Technicien support\nLieu : Lyon').title, 'Technicien support');
});

test('rafales : l’application répond normalement, puis refuse au-delà de la limite par minute', async () => {
  const ctx = await seededCtx();
  const server = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const url = `${server.url}/favicon.ico`;
    const codes = [];
    for (let i = 0; i < 1201; i += 1) codes.push((await fetch(url)).status);
    assert.equal(codes[0], 200);
    assert.equal(codes[1199], 200);
    assert.equal(codes[1200], 429);
  } finally { server.server.closeAllConnections(); server.server.close(); }
});
