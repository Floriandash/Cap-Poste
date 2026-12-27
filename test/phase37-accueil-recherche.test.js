import fs from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSearch } from '../src/search-config.js';
import { primaryTargetIdOf, filterByPrimaryTarget, countByPrimaryTarget } from '../src/matching/offer-targets.js';
import { ingestOffers } from '../src/sources/index.js';
import { saveOffer } from '../src/db/jobs.js';
import { createUsageLog } from '../src/llm/usage-log.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { seededCtx, offerBase, tmpDir, makeCtx } from './helpers.js';

const TARGETS = [
  { id: 'communication', label: 'Chargé de communication', enabled: true, titles: ['chargé de communication'], keywords: ['communication', 'relations presse'] },
  { id: 'business-developer', label: 'Business developer', enabled: true, titles: ['business developer'], keywords: ['développement commercial', 'prospection'] },
];
const search = normalizeSearch({ targets: TARGETS, relevance: 'normal' });

test('métiers séparés : chaque offre a un métier principal (titre d’abord), l’onglet « Tous » garde tout', () => {
  const com = { title: 'Chargé de communication digitale (F/H)', description: 'Vous assurez la prospection de partenaires et les relations presse.' };
  const bd = { title: 'Business developer junior', description: 'Missions de communication interne et événementielle.' };
  const other = { title: 'Comptable', description: 'Tenue de comptes.' };
  assert.equal(primaryTargetIdOf(com, search), 'communication', 'l’intitulé l’emporte sur la description');
  assert.equal(primaryTargetIdOf(bd, search), 'business-developer');
  const both = { title: 'Chargé de communication et business development H/F', description: 'communication et business development' };
  assert.equal(primaryTargetIdOf(both, search), 'communication', 'deux intitulés : le métier placé le plus haut dans vos réglages');
  assert.equal(primaryTargetIdOf(other, search), null);
  const all = [com, bd, other];
  assert.deepEqual(filterByPrimaryTarget(all, ['communication'], search), [com]);
  assert.deepEqual(countByPrimaryTarget(all, search), { communication: 1, 'business-developer': 1 });
});

test('offre déjà postulée : jamais remise en avant comme nouvelle, même si elle réapparaît dans une recherche', () => {
  const ctx = makeCtx();
  ctx.config.search = normalizeSearch({ relevance: 'broad', targets: [], contractTypes: ['CDI', 'CDD'] });
  const o = offerBase({ title: 'Chargé de communication', company: 'Acme', url: 'https://ex.test/o/1', sourceId: 'X1', contractType: 'CDI', publishedAt: new Date().toISOString() });
  const first = saveOffer(ctx.db, o);
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED' WHERE job_id = ?").run(first.id);
  const stats = { found: 0, inserted: [], duplicates: 0, rejected: 0, alreadyTreated: 0 };
  ingestOffers({ db: ctx.db, config: ctx.config, logger: ctx.logger }, [o], stats);
  assert.deepEqual(stats.inserted, [], 'aucune nouvelle offre');
  assert.equal(stats.alreadyTreated, 1, 'comptée comme déjà traitée');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM job_offers').get().n, 1);
});

test('journal de l’usage IA : compte les appels, les erreurs et les réponses du cache, sans contenu', () => {
  const dir = tmpDir();
  const log = createUsageLog(`${dir}/ai-usage-log.jsonl`);
  log.record({ engine: 'claude', task: 'score', ok: true, ms: 10 });
  log.record({ engine: 'claude', task: 'score', ok: false, error: 'erreur' });
  log.record({ engine: 'cache', task: 'letter', ok: true, cached: true });
  const s = log.summary({ days: 30 });
  assert.equal(s.total, 3);
  assert.equal(s.ok, 1);
  assert.equal(s.errors, 1);
  assert.equal(s.cached, 1);
  assert.equal(s.byEngine.claude.calls, 2);
  assert.equal(s.byTask.letter.calls, 1);
  const raw = fs.readFileSync(`${dir}/ai-usage-log.jsonl`, 'utf8');
  assert.ok(!/description|title|resume|email/i.test(raw), 'aucun contenu d’offre ou de CV');
});

test('recherche : terminée dès les résultats (avant l’analyse IA) ; la page ne se rafraîchit plus ; le bandeau d’accueil invite à relancer', async () => {
  const ctx = await seededCtx({});
  ctx.config.search = normalizeSearch({ ...ctx.config.search, relevance: 'broad', targets: [] });
  let release;
  const gate = new Promise((r) => (release = r));
  const runPipeline = async (c, { progress }) => {
    progress.stage('collect');
    progress.collected({ found: 0, inserted: [], duplicates: 0, rejected: 0, errors: 0, alreadyTreated: 0 });
    progress.stage('refine');
    await gate; // analyse IA longue
    progress.stage('prepare');
    return { collected: { inserted: [], rejected: 0, errors: 0, alreadyTreated: 0 }, prepared: 2 };
  };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline }, aggregators: { fetchImpl: async () => new Response('', { status: 200 }) } });
  try {
    const home = await (await fetch(`${srv.url}/`)).text();
    assert.match(home, /Aucune recherche pour l'instant|Lancer ma première recherche/);
    await fetch(`${srv.url}/recherche/lancer`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    await new Promise((r) => setTimeout(r, 150));
    const page = await (await fetch(`${srv.url}/`)).text();
    assert.match(page, /Recherche terminée/, 'la recherche est terminée malgré l’IA en cours');
    assert.match(page, /en arrière-plan/);
    assert.doesNotMatch(page, /http-equiv="refresh"/, 'la page ne se rafraîchit plus');
    release();
    await new Promise((r) => setTimeout(r, 150));
    const after = await (await fetch(`${srv.url}/`)).text();
    assert.match(after, /2 dossiers \(CV et lettre\) prêts à relire[\s\S]*Relire/);
  } finally {
    srv.server.close();
  }
});

test('accueil : la date de la dernière recherche sous le titre, sans encart ni « revérifier »', async () => {
  const ctx = await seededCtx({});
  ctx.config.search = normalizeSearch({ ...ctx.config.search, relevance: 'broad', targets: [] });
  const yesterday = new Date(Date.now() - 26 * 3600_000).toISOString();
  ctx.db.prepare('INSERT INTO search_runs (started_at, finished_at, found, new_offers, duplicates) VALUES (?, ?, 0, 0, 0)').run(yesterday, yesterday);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { fetchImpl: async () => new Response('', { status: 200 }) } });
  try {
    const home = await (await fetch(`${srv.url}/`)).text();
    assert.match(home, /Dernière recherche hier à \d+ h \d\d|Dernière recherche le \d+ /, 'la date de la dernière recherche est sous le titre');
    assert.match(home, /Chercher de nouvelles offres/);
    assert.doesNotMatch(home, /Revérifier les offres/, 'plus de bouton de revérification sur l’accueil');
    // recherche du jour faite : plus aucun encart
    const now = new Date().toISOString();
    ctx.db.prepare('INSERT INTO search_runs (started_at, finished_at, found, new_offers, duplicates) VALUES (?, ?, 0, 0, 0)').run(now, now);
    const done = await (await fetch(`${srv.url}/`)).text();
    assert.match(done, /Dernière recherche aujourd’hui à/);
    assert.doesNotMatch(done, /Pas encore de recherche|Aucune recherche pour l'instant|Recherche du jour faite|Revérifier/);
  } finally {
    srv.server.close();
  }
  // jamais de recherche : l'invitation s'affiche (une seule fois : elle disparaît dès la première recherche faite ci-dessus)
  const fresh = await seededCtx({});
  const srv2 = await startServer(fresh, { port: 0, hooks: defaultHooks(), aggregators: { fetchImpl: async () => new Response('', { status: 200 }) } });
  try {
    assert.match(await (await fetch(`${srv2.url}/`)).text(), /Aucune recherche pour l’instant/);
  } finally {
    srv2.server.close();
  }
});

test('origine : chaque offre affiche son agrégateur d’origine ; le filtre par origine la retire de la liste', async () => {
  const ctx = await seededCtx({});
  ctx.config.search = normalizeSearch({ ...ctx.config.search, relevance: 'broad', targets: [] });
  const id = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication', company: 'Mairie Test', url: 'https://t/origine-1', sourceId: 'OR1', source: 'service-public', raw: { attribution: 'x' } })).id;
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW', match_score = 90 WHERE job_id = ?").run(id);
  ctx.db.prepare('UPDATE job_offers SET match_score = 90 WHERE id = ?').run(id);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { fetchImpl: async () => new Response('', { status: 200 }) } });
  try {
    const home = await (await fetch(`${srv.url}/?liste=1`)).text();
    assert.match(home, /Choisir le service public/, 'origine affichée sur la carte');
    const off = await (await fetch(`${srv.url}/?origine=francetravail`)).text();
    assert.doesNotMatch(off, /Mairie Test/, 'filtré : une autre origine est choisie');
    const on = await (await fetch(`${srv.url}/?origine=service-public`)).text();
    assert.match(on, /Mairie Test/);
    const tab = await (await fetch(`${srv.url}/?vue=meilleures&origine=service-public`)).text();
    assert.match(tab, /Mairie Test/, 'combinable avec les autres vues');
  } finally {
    srv.server.close();
  }
});

test('Profil : la page s’affiche sans IA connectée (l’utilisation de l’IA est sur la page IA, voir phase111)', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), aggregators: { fetchImpl: async () => new Response('', { status: 200 }) } });
  try {
    const res = await fetch(`${srv.url}/profile`);
    const page = await res.text();
    assert.equal(res.status, 200);
    assert.match(page, /<h1>Mon profil<\/h1>/);
    assert.doesNotMatch(page, /is not a function/);
  } finally {
    srv.server.close();
  }
});
