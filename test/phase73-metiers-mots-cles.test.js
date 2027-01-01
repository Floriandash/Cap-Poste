import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { dropOutOfTargets } from '../src/maintenance/scope.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

test('actualisation : une candidature non envoyée qui ne correspond plus à aucun métier actif est retirée ; une envoyée reste', async () => {
  const ctx = await seededCtx({});
  ctx.config.search = { ...ctx.config.search, targets: [{ id: 'comm', label: 'Chargé de communication', titles: ['charge de communication'], enabled: true }] };
  const hors = saveOffer(ctx.db, offerBase({ title: 'Plombier chauffagiste', description: 'Installation de chaudières.', url: 'https://t/mk-1', sourceId: 'M1' })).id;
  const ok = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne', url: 'https://t/mk-2', sourceId: 'M2' })).id;
  const envoyee = saveOffer(ctx.db, offerBase({ title: 'Plombier envoyé', description: 'Chauffage.', url: 'https://t/mk-3', sourceId: 'M3' })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED' WHERE job_id = ?").run(envoyee);
  const r = dropOutOfTargets(ctx);
  assert.equal(r.applications, 1);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM job_offers WHERE id = ?').get(hors).n, 0, 'hors métier : retirée');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM job_offers WHERE id = ?').get(ok).n, 1, 'métier actif : gardée');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM job_offers WHERE id = ?').get(envoyee).n, 1, 'candidature envoyée : jamais retirée');
});

test('métiers ciblés : un seul « Enregistrer », toujours visible ; la touche Entrée enregistre au lieu de lancer une proposition', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/settings`)).text();
    const form = page.slice(page.indexOf('<form method="post" action="/settings"'), page.indexOf('</form>', page.indexOf('<form method="post" action="/settings"')));
    assert.equal((form.match(/class="primary"/g) ?? []).length, 1, 'un seul bouton principal');
    assert.match(form, /<div class="savebar"><button class="primary">Enregistrer<\/button>/);
    // un navigateur déclenche le premier bouton du formulaire avec Entrée : c'est l'enregistrement
    assert.match(form.match(/<button[^>]*>/)[0], /^<button class="sr" tabindex="-1" aria-hidden="true">$/);
    assert.doesNotMatch(form, />Supprimer</, 'un métier fourni d’origine se désactive, il ne se supprime pas');
  } finally {
    srv.server.close();
  }
});
