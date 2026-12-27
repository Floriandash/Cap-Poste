import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seededCtx, offerBase, tmpDir } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { saveLetterInfo } from '../src/documents/letter-info.js';
import { listLetterModels } from '../src/documents/library.js';
import { hasPersonalModel } from '../src/documents/prepare.js';
import { getFull } from '../src/applications.js';

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const okLlm = { available: true, availableFor: () => true, json: async () => ({ paragraphs: ['Madame, Monsieur,', 'Je vous écris au sujet du poste de {{poste}} chez {{entreprise}}.', 'Cordialement,', '{{nom_complet}}'] }) };

async function web() {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const loc = (r) => decodeURIComponent(r.headers.get('location') ?? '');
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { ctx, loc, post, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), close: () => srv.server.close() };
}

test('web : sans modèle, la fiche propose de rédiger un modèle par l’IA ; la route exige ville ou disponibilité puis associe le modèle au métier', async () => {
  const w = await web();
  try {
    const r = saveOffer(w.ctx.db, offerBase({ sourceId: 'dr1', url: 'https://t.example/dr1' }));
    assert.match(await w.get(`/offer/${r.id}?onglet=candidature`), /Rédiger un modèle avec l/);
    w.ctx.llm = okLlm;
    const refused = await w.post(`/offer/${r.id}/model-generate`);
    assert.match(w.loc(refused), /Renseignez d’abord votre ville/);
    assert.equal(listLetterModels(w.ctx.config.dataDir).length, 0);
    saveLetterInfo(w.ctx.config.dataDir, { city: 'Suresnes' });
    const ok = await w.post(`/offer/${r.id}/model-generate`);
    assert.match(w.loc(ok), /Modèle « .* » rédigé pour « Chargé de communication » par l’IA/);
    const models = listLetterModels(w.ctx.config.dataDir);
    assert.equal(models.length, 1);
    assert.deepEqual(models[0].targets, ['communication']);
    assert.ok(hasPersonalModel(w.ctx, getFull(w.ctx.db, r.id).offer), 'le modèle est désormais utilisable pour cette offre');
  } finally {
    w.close();
  }
});

test('CV supprimé : aucun résultat ne garde ce CV (ouvert → effacé ; écarté → effacé ; envoyé → statut et dates gardés)', async () => {
  const { removeResume } = await import('../src/documents/library.js');
  const { saveOffer: save } = await import('../src/db/jobs.js');
  const ctx = await seededCtx({});
  const [first, second] = ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
  // titres distincts : des offres identiques seraient dédoublonnées
  const mk = (n) => save(ctx.db, offerBase({ title: `Poste de communication ${n}`, sourceId: `rm${n}`, url: `https://t.example/rm${n}` })).id;
  const open = mk(1), closed = mk(2), sent = mk(3);
  const set = (job, status, cv) => ctx.db.prepare('UPDATE applications SET status = ?, cv_resume_id = ?, cv_used = ? WHERE job_id = ?').run(status, cv.id, cv.label, job);
  set(open, 'REVIEW', first);
  set(closed, 'CLOSED', first);
  set(sent, 'APPLIED', first);
  const r = await removeResume(ctx, first.id);
  assert.deepEqual([r.deleted, r.dropped], [1, 1]);
  const row = (job) => ctx.db.prepare('SELECT status, cv_resume_id, cv_used FROM applications WHERE job_id = ?').get(job);
  assert.equal(row(open), undefined, 'non envoyée liée au CV retiré : supprimée (plus de proposition périmée)');
  assert.equal(ctx.db.prepare("SELECT value FROM state WHERE key = 'search_stale'").get() !== undefined, true, 'nouvelle recherche demandée');
  assert.equal(row(closed).cv_resume_id, null, 'écarté : plus de CV retiré');
  assert.equal(row(closed).cv_used, null);
  assert.equal(row(sent).status, 'APPLIED', 'envoyé : statut conservé');
  assert.equal(row(sent).cv_resume_id, null, 'envoyé : lien vers le CV effacé');
});

test('suivi : Entretien et Refus directement sur une candidature envoyée, sans messagerie', async () => {
  const w = await web();
  try {
    const r = saveOffer(w.ctx.db, offerBase({ title: 'Chargé de communication suivi', sourceId: 'oc1', url: 'https://t.example/oc1' }));
    w.ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(new Date(Date.now() - 5 * 86400_000).toISOString(), r.id);
    const board = await w.get('/candidatures?vue=liste');
    assert.match(board, /<option value="entretien">Entretien<\/option>/, 'depuis le menu « … » de la carte');
    assert.match(board, /<option value="terminees">Terminées<\/option>/);
    const go = await w.post(`/offer/${r.id}/outcome`, { type: 'INTERVIEW', ret: 'candidatures' });
    assert.match(w.loc(go), /^\/candidatures\?msg=/, 'retour sur la liste des candidatures');
    assert.equal(w.ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(r.id).status, 'INTERVIEW');
    assert.match(await w.get('/candidatures?vue=liste'), /<option value="terminees">/, 'en entretien : refus encore possible');
    await w.post(`/offer/${r.id}/outcome`, { type: 'REFUSAL', ret: 'candidatures' });
    assert.equal(w.ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(r.id).status, 'REJECTED');
  } finally {
    w.close();
  }
});

test('recherche annulée : le bouton arrête la recherche et rien n’est enregistré', async () => {
  const w = await web();
  let release;
  const gate = new Promise((r) => { release = r; });
  const runPipeline = async (c, { progress }) => {
    progress.stage?.('collect');
    await gate; // la recherche reste en cours jusqu'à l'annulation
    if (progress.cancelled?.()) return { collected: { inserted: [] }, cancelled: true };
    throw new Error('ne devait pas aller au bout');
  };
  const { startServer: start } = await import('../src/web/server.js');
  const srv = await start(w.ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline } });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    await post('/recherche/lancer');
    assert.match(await (await fetch(`${srv.url}/`)).text(), /action="\/recherche\/annuler"/);
    const c = await post('/recherche/annuler');
    assert.match(decodeURIComponent(c.headers.get('location')), /Recherche annulée/);
    assert.match(await (await fetch(`${srv.url}/`)).text(), /Recherche annulée/);
    release();
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(w.ctx.db.prepare('SELECT COUNT(*) c FROM job_offers').get().c, 0);
  } finally {
    release();
    srv.server.close();
    w.close();
  }
});

test('recherche annulée pendant la collecte : aucune offre enregistrée, pipeline arrêté avant la suite', async () => {
  const { runSearchPipeline } = await import('../src/pipeline.js');
  const ctx = await seededCtx({});
  let cancelled = false;
  const src = { name: 'test', enabled: true, fetch: async () => { cancelled = true; return [offerBase({ title: 'Poste annulé', sourceId: 'x1', url: 'https://t.example/x1' })]; } };
  const r = await runSearchPipeline(ctx, { sources: [src], notify: false, progress: { cancelled: () => cancelled } });
  assert.equal(r.cancelled, true);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM job_offers').get().c, 0);
});

test('flux RSS : un refus est nommé (page web, 403, réseau) ; si tous les flux échouent la source échoue au lieu de paraître lue à vide', async () => {
  const { readOneFeed, createFeedsSource } = await import('../src/sources/feeds.js');
  const { probeFeed } = await import('../src/sources/feed-admin.js');
  const RSS = '<?xml version="1.0"?><rss version="2.0"><channel><item><title>Chargé de communication H/F</title><link>https://ex.fr/o/1</link><description>Communication interne</description></item></channel></rss>';
  const page = () => new Response('<html><head><title>Request Rejected</title></head><body>rejected</body></html>', { status: 200 });
  const f = { name: 'Test', url: 'https://flux.example/rss' };
  assert.match((await readOneFeed(f, { fetchImpl: async () => page() })).reason, /page web au lieu du flux : accès refusé/);
  assert.match((await readOneFeed(f, { fetchImpl: async () => new Response('x', { status: 403 }) })).reason, /HTTP 403 : accès refusé/);
  assert.match((await readOneFeed(f, { fetchImpl: async () => { throw Object.assign(new Error('fetch failed'), { cause: { code: 'ENOTFOUND' } }); } })).reason, /échec réseau \(ENOTFOUND\)/);
  const ok = await readOneFeed(f, { fetchImpl: async () => new Response(RSS, { status: 200 }) });
  assert.equal(ok.ok, true);
  const cfg = (feeds) => ({ search: { sources: { feeds } }, ai: {} });
  await assert.rejects(createFeedsSource(cfg([f, { name: 'B', url: 'https://b.example/rss' }]), { fetchImpl: async () => page() }).fetch({}, {}), /flux refusés ou illisibles — Test : .*B : /);
  const mixed = await createFeedsSource(cfg([f, { name: 'B', url: 'https://b.example/rss' }]), { fetchImpl: async (u) => (u.includes('flux.example') ? new Response(RSS) : page()) }).fetch({}, {});
  assert.equal(mixed.length, 1, 'un flux lu suffit : les offres sont gardées');
  const p = await probeFeed({ search: { sources: {} } }, f, { fetchImpl: async () => page() });
  assert.equal(p.ok, false);
  assert.match(p.message, /Flux refusé ou vide : le site renvoie une page web/);
});

test('agrégateurs : les flux RSS sont dans la vérification ; APEC n’a plus d’encart ; Emploi-Territorial activés par défaut', async () => {
  const { aggregatorsSummary } = await import('../src/sources/catalog.js');
  const w = await web();
  try {
    const none = aggregatorsSummary({ ...w.ctx.config, search: { ...w.ctx.config.search, sources: { feeds: [] } } });
    assert.equal(none.items.find((x) => x.id === 'feeds').ready, false);
    const some = aggregatorsSummary({ ...w.ctx.config, search: { ...w.ctx.config.search, sources: { feeds: [{ name: 'A', url: 'https://a.example/rss', enabled: true }] } } });
    assert.equal(some.items.find((x) => x.id === 'feeds').ready, true);
    const page = await w.get('/agregateurs');
    assert.match(page, /Flux RSS/);
    assert.doesNotMatch(page, /id="apec"|anti-robots/);
    const { FEED_PRESETS } = await import('../src/sources/feed-admin.js');
    assert.equal(FEED_PRESETS.length, 0);
    const cfg = JSON.parse(fs.readFileSync('config/search.json', 'utf8'));
    assert.equal(cfg.sources.feeds.length, 0);
    assert.equal(cfg.sources.servicepublic.enabled, true, 'activés par défaut (nouvelle installation)');
    assert.equal(cfg.sources.emploiterritorial.enabled, true);
  } finally {
    w.close();
  }
});
