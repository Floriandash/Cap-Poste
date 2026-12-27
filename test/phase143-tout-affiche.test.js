/** Organisation, Analyse, Profil : tout à l'écran (rien à dérouler). Alertes e-mail : ni lues ni proposées. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { processMessages } from '../src/mail/inbox.js';

async function boot(ctx) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  return { close: () => srv.server.close(), get: async (p) => (await fetch(srv.url + p)).text() };
}
const main = (page) => page.slice(page.indexOf('<main'), page.indexOf('</main>'));

test('Organisation, Analyse et Profil : aucun bloc à dérouler, le détail est affiché', async () => {
  const ctx = await seededCtx({});
  const { id } = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication', company: 'Acme' }));
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(new Date().toISOString(), id);
  const w = await boot(ctx);
  try {
    for (const p of ['/organisation', '/organisation?onglet=planning', '/organisation?onglet=bilans', '/analytics', '/profile']) {
      const page = main(await w.get(p));
      assert.ok(page.length > 500, p);
      assert.doesNotMatch(page, /<details(?![^>]*class="more)/, p);
    }
    const org = await w.get('/organisation');
    for (const t of ['class="quick-more"', 'La semaine', 'Mon bilan', 'Modèles de listes']) assert.ok(org.includes(t), t);
    const an = await w.get('/analytics');
    for (const t of ['Candidatures envoyées', 'Où en sont vos candidatures', 'Ce qu’il faut retenir']) assert.ok(an.includes(t), t);
    const prof = await w.get('/profile');
    for (const t of ['id="profil"', 'id="formations"', 'id="competences"', 'id="coordonnees"']) assert.ok(prof.includes(t), t);
  } finally { w.close(); }
});

test('un envoi automatique d’un site d’emploi n’est jamais pris pour la réponse d’un recruteur', async () => {
  const ctx = await seededCtx({});
  const { id } = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication', company: 'Groupe Acme' }));
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = '2026-10-01T10:00:00.000Z' WHERE job_id = ?").run(id);
  const out = await processMessages(ctx, [{ id: 'a1@indeed.com', from: 'alert@indeed.com', subject: 'Chargé de communication chez Groupe Acme', body: 'Une nouvelle offre chez Groupe Acme.', receivedAt: '2026-10-05T08:00:00Z' }]);
  assert.equal(out.toAttach, 0, 'jamais proposé « à rattacher »');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) c FROM status_suggestions').get().c, 0);
});
