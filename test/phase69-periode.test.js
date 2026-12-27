import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { PERIODS, DEFAULT_PERIOD, periodOf, inPeriod } from '../src/period.js';

const daysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString();

test('filtre de période : 24 h, 48 h, 1 semaine, 2 semaines, 1 mois ; par défaut la dernière semaine', () => {
  assert.deepEqual(PERIODS.map((p) => p.key), ['24h', '48h', '7j', '14j', '30j']);
  assert.equal(DEFAULT_PERIOD, '7j');
  assert.equal(periodOf(undefined).key, '7j', 'absent : dernière semaine');
  assert.equal(periodOf('n’importe').key, '7j', 'inconnu : dernière semaine');
  assert.equal(periodOf('24h').hours, 24);
});

test('inPeriod : publiée depuis moins de N heures ; sans date lisible, l’offre reste visible', () => {
  const now = Date.now();
  assert.equal(inPeriod({ published_at: daysAgo(3) }, 168, now), true);
  assert.equal(inPeriod({ published_at: daysAgo(10) }, 168, now), false);
  assert.equal(inPeriod({ published_at: null, discovered_at: daysAgo(2) }, 24, now), false, 'à défaut de date de publication : date de découverte');
  assert.equal(inPeriod({ published_at: null, discovered_at: null }, 24, now), true, 'aucune date : jamais caché');
});

test('pages : la page Offres montre toutes les dates, et on peut restreindre la période', async () => {
  const ctx = await seededCtx({});
  const recent = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication récent', url: 'https://t/p-recent', sourceId: 'P1', publishedAt: daysAgo(3) }));
  const old = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication ancien', url: 'https://t/p-old', sourceId: 'P2', publishedAt: daysAgo(20) }));
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW' WHERE job_id IN (?, ?)").run(recent.id, old.id);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const def = await (await fetch(`${srv.url}/all`)).text();
    assert.match(def, /Chargé de communication récent/, 'offre de 3 jours : visible par défaut');
    assert.match(def, /Chargé de communication ancien/, 'offre de 20 jours : visible par défaut (toutes les dates)');
    assert.match(def, /<select id="periode" name="periode"/, 'le choix de période est affiché');

    const week = await (await fetch(`${srv.url}/all?periode=7j`)).text();
    assert.doesNotMatch(week, /Chargé de communication ancien/, 'une semaine : l’offre de 20 jours disparaît');

    const month = await (await fetch(`${srv.url}/all?periode=30j`)).text();
    assert.match(month, /Chargé de communication ancien/, 'un mois : l’offre de 20 jours revient');

    const day = await (await fetch(`${srv.url}/all?periode=24h`)).text();
    assert.doesNotMatch(day, /Chargé de communication récent/, '24 h : l’offre de 3 jours disparaît');
  } finally {
    srv.server.close();
  }
});

test('recherche terminée : la bannière nomme la source en erreur et la raison', async () => {
  const { searchResult } = await import('../src/web/views-search-status.js');
  const job = { state: 'done', summary: { fresh: 6, excellent: 1, good: 3, discarded: 1571, alreadyTreated: 2, errors: 1 }, durationMs: 73000,
    sources: [{ name: 'servicepublic', state: 'error', reason: 'site injoignable (HTTP 503)' }, { name: 'francetravail', state: 'ok', found: 6 }] };
  const page = searchResult(job, { csrf: 'x' }).toString();
  assert.match(page, /Pas de réponse de Choisir le service public cette fois/);
  assert.match(page, /Choisir le service public : site injoignable \(HTTP 503\)/, 'raison dans le détail replié');
  assert.match(page, /<a href="\/logs">journal<\/a>/, 'le journal reste accessible');
});

test('anciennes adresses avec période : la page Offres garde le choix', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    for (const p of ['/?liste=1&periode=48h', '/recherche?vue=meilleures&periode=30j']) {
      const r = await fetch(`${srv.url}${p}`);
      assert.equal(r.status, 200, p);
      assert.match(await r.text(), /<select id="periode" name="periode"/, `${p} : choix de période`);
    }
  } finally {
    srv.server.close();
  }
});
