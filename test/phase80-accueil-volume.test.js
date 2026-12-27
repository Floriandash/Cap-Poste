import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { buildDashboard, dailySummary } from '../src/dashboard.js';

test('accueil : toutes les offres de la période sont proposées (par priorité), le seuil est un choix ; le compteur suit la période', async () => {
  const ctx = await seededCtx({});
  const now = new Date();
  const day = (n) => new Date(now.getTime() - n * 86_400_000).toISOString();
  const mk = (n, score, age) => {
    const id = saveOffer(ctx.db, offerBase({ title: `Chargé de communication ${n}`, company: `Entreprise ${n}`, description: '', sourceId: `acc${n}`, url: `https://t.example/acc${n}`, publishedAt: day(age) })).id;
    ctx.db.prepare("UPDATE applications SET status = 'REVIEW', match_score = ? WHERE job_id = ?").run(score, id);
    return id;
  };
  mk(1, 90, 1);
  mk(2, 70, 3);
  mk(3, 45, 5); // sous le seuil « à examiner » : ne doit pas disparaître de l'accueil
  mk(4, 30, 40); // hors période de 14 jours
  const all = buildDashboard(ctx, { now, periodHours: 24 * 14 });
  assert.equal(all.today.length + all.next.length, 3, 'les 3 offres de la période, sous le seuil compris');
  assert.deepEqual(all.today.map((x) => x.app.match_score), [90, 70, 45], 'triées par priorité');
  const good = buildDashboard(ctx, { now, periodHours: 24 * 14, minScore: 80 });
  assert.equal(good.today.length, 1, 'seuil « très bonnes » : seulement celle à 90');
  assert.equal(dailySummary(all).found, 3, 'compteur : 3 offres trouvées sur la période');
  assert.equal(all.foundPeriod, 3, 'hors période (40 j) non comptée');
});
