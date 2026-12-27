import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { seededCtx, offerBase } from './helpers.js';
import { loadSearchConfig } from '../src/search-config.js';
import { saveOffer } from '../src/db/jobs.js';
import { markFtAbsence } from '../src/sources/index.js';
import { verifyOffers } from '../src/triage.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const BASE = path.resolve('config/search.json');
const local = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agr-')), 'search.local.json');

test('nouvelle installation : tous les agrégateurs d’offres sont actifs ; les listes vides restent vides', () => {
  const s = loadSearchConfig({ basePath: BASE, localPath: local() });
  for (const k of ['francetravail', 'jobspy', 'servicepublic', 'emploiterritorial', 'makesense', 'meteojob', 'talent', 'profilculture', 'hellowork']) assert.equal(s.sources[k].enabled, true, k);
  for (const k of ['cadremploi', 'apec', 'wttj', 'alerts']) assert.equal(s.sources[k], undefined, k);
  for (const [k, v] of Object.entries(s.sources)) if (v && 'enabled' in v) assert.equal(v.enabled, true, `${k} : aucun agrégateur éteint par défaut`);
  assert.deepEqual(s.careerSites, []);
  assert.deepEqual(s.sources.feeds, []);
});

test('installation existante : un choix enregistré (JobSpy désactivé) est conservé', () => {
  const lp = local();
  fs.writeFileSync(lp, JSON.stringify({ sources: { jobspy: { enabled: false } } }));
  const s = loadSearchConfig({ basePath: BASE, localPath: lp });
  assert.equal(s.sources.jobspy.enabled, false);
  assert.equal(s.sources.servicepublic.enabled, true, 'le reste suit le nouveau défaut');
});

async function web(ctx) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  return { srv, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), close: () => srv.server.close() };
}

test('France Travail : la fiche FT est proposée à côté du site de l’employeur', async () => {
  const ctx = await seededCtx({});
  const r = saveOffer(ctx.db, offerBase({ source: 'francetravail', sourceId: '987XYZ', url: 'https://employeur.example/offre/1' }));
  const w = await web(ctx);
  try {
    const page = await w.get(`/offer/${r.id}`);
    assert.match(page, /employeur\.example\/offre\/1/, 'le site de l’employeur reste le lien principal');
    assert.match(page, /candidat\.francetravail\.fr\/offres\/recherche\/detail\/987XYZ/, 'la fiche FT est proposée');
  } finally {
    w.close();
  }
});

test('offre retirée : absente d’une recherche complète → signalée ; de retour → effacée ; jamais supprimée', async () => {
  const ctx = await seededCtx({});
  const today = new Date().toISOString().slice(0, 10);
  const r = saveOffer(ctx.db, offerBase({ source: 'francetravail', sourceId: 'A1', publishedAt: today }));
  ctx.db.prepare("UPDATE applications SET status='REVIEW' WHERE job_id = ?").run(r.id);
  const raw = () => JSON.parse(ctx.db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(r.id).raw ?? '{}');
  const now = new Date();
  markFtAbsence(ctx.db, new Set(['AUTRE']), ctx.config.search, now);
  assert.equal(raw().absentSince, now.toISOString().slice(0, 10));
  markFtAbsence(ctx.db, new Set(['A1']), ctx.config.search, now);
  assert.equal(raw().absentSince, undefined, 'revenue dans les résultats : signal effacé');
  assert.ok(ctx.db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(r.id), 'rien n’est supprimé');
});

test('offre traitée (candidature envoyée) : jamais signalée', async () => {
  const ctx = await seededCtx({});
  const today = new Date().toISOString().slice(0, 10);
  const r = saveOffer(ctx.db, offerBase({ source: 'francetravail', sourceId: 'B2', publishedAt: today }));
  ctx.db.prepare("UPDATE applications SET status='APPLIED' WHERE job_id = ?").run(r.id);
  markFtAbsence(ctx.db, new Set(), ctx.config.search, new Date());
  assert.equal(JSON.parse(ctx.db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(r.id).raw ?? '{}').absentSince, undefined);
});

test('vérification des liens : une annonce introuvable (404) est signalée sur sa carte', async () => {
  const ctx = await seededCtx({});
  const r = saveOffer(ctx.db, offerBase({ source: 'francetravail', sourceId: 'C3', url: 'https://employeur.example/gone' }));
  const fetchImpl = async (u) => (String(u).endsWith('robots.txt') ? { ok: false, status: 404, text: async () => '' } : { ok: false, status: 404, text: async () => '' });
  await verifyOffers(ctx, [{ id: r.id, url: 'https://employeur.example/gone' }], { fetchImpl, sleep: async () => {}, now: new Date() });
  assert.equal(JSON.parse(ctx.db.prepare('SELECT raw FROM job_offers WHERE id = ?').get(r.id).raw).linkCheck.status, 'expiree');
  const w = await web(ctx);
  try {
    assert.match(await w.get(`/offer/${r.id}`), /annonce introuvable \(lien mort\)/);
  } finally {
    w.close();
  }
});
