import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, locationOf } from './helpers.js';
import { passesLocation } from '../src/util/geo.js';
import { saveOffer } from '../src/db/jobs.js';
import { hiddenByTargetChoice } from '../src/matching/offer-targets.js';
import { countSearchResetOffers, resetSearchOffers } from '../src/maintenance/scope.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const pol = { maxDistanceKm: 5, departments: ['92', '75'], home: 'Suresnes', includeRemote: true, unknownLocation: 'keep' };

test('zone de 5 km autour de Suresnes : Châtenay-Malabry (13 km) écartée, Courbevoie gardée, Paris 16e gardé', () => {
  assert.equal(passesLocation({ location: '92 - CHATENAY MALABRY' }, pol).ok, false, 'Châtenay-Malabry : 13 km');
  assert.equal(passesLocation({ location: '92 - COURBEVOIE' }, pol).ok, true);
  assert.equal(passesLocation({ location: '75 - PARIS 16E' }, pol).ok, true, 'arrondissement de Paris connu');
  assert.equal(passesLocation({ location: '75 - PARIS 1ER' }, pol).ok, false, 'Paris 1er : ~9 km');
});

test('lieu au niveau du département seul : gardé avec la mention « approximatif » (ex. Emploi-Territorial), commune connue : distance exacte', () => {
  const r = passesLocation({ location: '92 - VILLE INCONNUE' }, pol);
  assert.equal(r.ok, true);
  assert.equal(r.approx, true);
  assert.match(r.reason, /approximatif/);
  assert.equal(passesLocation({ location: '92 - CHATENAY MALABRY' }, pol).approx, false, 'commune connue : pas d’approximation');
});

test('métier décoché : une offre qui ne correspond qu’à ce métier n’est plus proposée à candidater ; une offre suivie reste visible', async () => {
  const ctx = await seededCtx({});
  const search = { ...ctx.config.search, targets: [
    { id: 'comm', label: 'Chargé de communication', titles: ['charge de communication'], enabled: true },
    { id: 'bd', label: 'Business developer', titles: ['business developer'], enabled: false },
  ] };
  const bd = offerBase({ title: 'Business developer junior', description: 'Prospection B2B.' });
  assert.equal(hiddenByTargetChoice(bd, 'DISCOVERED', search), true, 'métier décoché, à candidater : masquée');
  assert.equal(hiddenByTargetChoice(bd, 'APPLIED', search), false, 'candidature envoyée : toujours suivie');
  assert.equal(hiddenByTargetChoice(offerBase({ title: 'Chargé de communication interne' }), 'DISCOVERED', search), false, 'métier actif : visible');
  assert.equal(hiddenByTargetChoice(offerBase({ title: 'Plombier' }), 'DISCOVERED', search), false, 'sans métier : jamais masquée');
});

test('repartir à zéro : retire les offres non candidatées, garde les candidatures envoyées et les offres saisies à la main', async () => {
  const ctx = await seededCtx({});
  const discovered = saveOffer(ctx.db, offerBase({ title: 'À trier', url: 'https://t/reset-1', sourceId: 'R1' })).id;
  const sent = saveOffer(ctx.db, offerBase({ title: 'Envoyée', url: 'https://t/reset-2', sourceId: 'R2' })).id;
  const manual = saveOffer(ctx.db, offerBase({ title: 'Saisie', url: 'https://t/reset-3', sourceId: 'R3', source: 'manual' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED' WHERE job_id = ?").run(sent);
  ctx.db.prepare("UPDATE applications SET status = 'DISCOVERED' WHERE job_id = ?").run(manual);
  assert.ok(countSearchResetOffers(ctx.db) >= 1);
  const r = resetSearchOffers(ctx.db);
  assert.ok(r.applications >= 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM job_offers WHERE id = ?').get(discovered).n, 0, 'offre non candidatée retirée');
  assert.equal(ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(sent).status, 'APPLIED', 'candidature envoyée conservée');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM job_offers WHERE id = ?').get(manual).n, 1, 'offre saisie à la main conservée');
});

test('repartir à zéro : confirmation obligatoire', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const r = await fetch(`${srv.url}/recherche/reinitialiser`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.match(decodeURIComponent(locationOf(r) ?? ''), /Cochez la case/);
    const page = await (await fetch(`${srv.url}/reglages/effacer`)).text();
    assert.match(page, /Vider la liste d'offres/);
  } finally {
    srv.server.close();
  }
});
