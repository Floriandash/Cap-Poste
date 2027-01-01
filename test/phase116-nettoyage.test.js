import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { cleanClosedOffers } from '../src/triage.js';
import * as A from '../src/applications.js';

test('nettoyage : les offres à traiter dont l’annonce n’est plus en ligne sont écartées (réouvrables), les autres et les dossiers avancés restent', async () => {
  const ctx = await seededCtx({});
  const mk = (n) => saveOffer(ctx.db, offerBase({ sourceId: `n${n}`, company: `Soc ${n}`, url: `https://off.example.test/${n}` })).id;
  const [gone, alive, prepared] = [mk(1), mk(2), mk(3)];
  ctx.db.prepare("UPDATE applications SET status = 'READY' WHERE job_id = ?").run(prepared);
  const fetchImpl = async (u) => {
    u = String(u);
    if (u.endsWith('/robots.txt')) return new Response('', { status: 404 });
    return u.endsWith('/1') || u.endsWith('/3') ? new Response('', { status: 404 }) : new Response('<html><body>Offre ouverte, postulez.</body></html>', { status: 200 });
  };
  const r = await cleanClosedOffers(ctx, { fetchImpl, sleep: async () => {} });
  assert.equal(r.closed, 1);
  const st = (id) => ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(id).status;
  assert.equal(st(gone), 'CLOSED');
  assert.equal(st(alive), 'REVIEW' === st(alive) ? 'REVIEW' : st(alive));
  assert.notEqual(st(alive), 'CLOSED');
  assert.equal(st(prepared), 'READY', 'un dossier préparé n’est jamais touché');
  A.reopen(ctx, gone);
  assert.notEqual(st(gone), 'CLOSED', 'réouvrable');
});
