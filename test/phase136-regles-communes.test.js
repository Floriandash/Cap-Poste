/** Même règle et même présentation partout : relances, réponses, refus, pluriels, dates, police, onglets. */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { removeAll } from '../src/util/text.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { isSilent, relanceDue, relancesUntil, SILENT_DAYS } from '../src/tracking.js';
import { homeCounters } from '../src/stats.js';
import { cockpitData } from '../src/cockpit.js';
import { computeNotifications } from '../src/notifications.js';
import { listApplications, timeline } from '../src/suivi-data.js';
import { boardData } from '../src/kanban.js';
import { syncAutoTasks } from '../src/org-auto.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { html } from '../src/web/html.js';
import { nb } from '../src/util/accord.js';
import { momentFr, dateFr } from '../src/util/date.js';

const NOW = new Date('2026-11-20T10:00:00Z');
mock.timers.enable({ apis: ['Date'], now: NOW });
const ago = (n) => new Date(NOW - n * 86400_000).toISOString();
const sent = (ctx, k, days, contact = true) => {
  const id = saveOffer(ctx.db, offerBase({ sourceId: k, title: `Poste ${k}`, company: `Société ${k}` })).id;
  A.recordExternalApplication(ctx, id, { at: ago(days) });
  if (contact) knownContact(ctx, id);
  return id;
};

test('relances : une seule liste, la même sur l’accueil, dans les candidatures et les notifications', async () => {
  const ctx = await seededCtx();
  const due = sent(ctx, 'due', 10); sent(ctx, 'fresh', 2); const old = sent(ctx, 'old', SILENT_DAYS + 5); sent(ctx, 'nocontact', 10, false);
  const app = (id) => listApplications(ctx.db, NOW).find((r) => r.job_id === id);
  assert.equal(isSilent(app(due), NOW), false);
  assert.equal(isSilent(app(old), NOW), true, 'après trois semaines : on demande où en est la candidature');
  assert.equal(relanceDue(app(old), NOW), null, 'une candidature sans nouvelles n’est plus proposée en relance');
  const today = NOW.toISOString().slice(0, 10);
  const list = relancesUntil(ctx.db, today, NOW).map((r) => r.job_id);
  assert.deepEqual(list, [due]);
  assert.equal(homeCounters(ctx.db, ctx.config).relancesRetard, list.length);
  assert.equal(cockpitData(ctx.db, ctx.config).relances.total, list.length);
  const notes = computeNotifications(ctx.db);
  assert.equal(notes.filter((n) => n.kind === 'relance').length, list.length);
  assert.equal(notes.filter((n) => n.kind === 'nouvelles').length, 1, 'une seule notification pour toutes les candidatures sans nouvelles');
  const col = boardData(ctx.db, ctx.config, NOW).columns.find((c) => c.id === 'envoyees');
  assert.deepEqual(col.cards.filter((c) => c.relance).map((c) => c.job_id), list);
});

test('relance devenue ancienne : sa tâche automatique se ferme et n’apparaît pas dans l’historique', async () => {
  const ctx = await seededCtx();
  sent(ctx, 'x', 10);
  syncAutoTasks(ctx.db, '2026-11-20');
  const open = () => ctx.db.prepare("SELECT COUNT(*) c FROM tasks WHERE description LIKE 'auto:relance%' AND done_at IS NULL").get().c;
  assert.equal(open(), 1);
  syncAutoTasks(ctx.db, '2026-12-15');
  assert.equal(open(), 0);
  assert.ok(!JSON.stringify(timeline(ctx.db)).includes('tache_auto'));
});

test('pluriel : accordé d’après le nombre ; un texte inséré n’est jamais modifié', () => {
  assert.equal(nb`${1} offre(s) trouvée(s)`, '1 offre trouvée');
  assert.equal(nb`${3} offre(s) trouvée(s)`, '3 offres trouvées');
  assert.equal(nb`${0} réponse(s)`, '0 réponse');
  assert.equal(html`<b>${2} CV gardé(s)</b>`.toString(), '<b>2 CV gardés</b>');
  assert.match(html`${2} offre(s) : ${'Assistant(s) RH'}`.toString(), /^2 offres : Assistant\(s\) RH$/);
});

test('dates : jour en toutes lettres, l’année seulement si elle change', () => {
  assert.equal(momentFr('2026-12-23T09:12'), '23 décembre à 9 h 12');
  assert.equal(dateFr('2025-12-23'), '23 décembre 2025');
});

test('pages : une police, un seul grand titre, aucun « (s) », aucune date brute, onglets communs', async () => {
  const ctx = await seededCtx(); const id = sent(ctx, 'p', 10);
  A.recordTracking(ctx, id, { kind: 'entretien', at: '2026-11-25T14:30', place: 'Visio' });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const text = async (p) => { const r = await fetch(`${srv.url}${p}`); assert.equal(r.status, 200, p); return r.text(); };
  try {
    for (const p of ['/', '/all', '/candidatures', '/candidatures?vue=relances', '/candidatures?vue=chronologie', `/offer/${id}?onglet=suivi`, `/offer/${id}/interview`, `/offer/${id}/interlocuteur`, '/organisation', '/organisation?onglet=listes', '/analytics', '/analytics?vue=detail', '/logs', '/maj', '/planification', '/demarrage', '/documents', '/profile', '/add', '/recherche-globale?q=poste', '/recherche/historique', '/notifications', '/reglages', '/reglages/affichage', '/reglages/objectif', '/aide', '/swipe', '/comptes', '/alertes']) {
      const page = await text(p);
      const body = removeAll(removeAll(page.slice(page.indexOf('<main') > 0 ? page.indexOf('<main') : page.indexOf('</header>')), /<(script|style)[\s\S]*?<\/\1>/g), /<[^>]+>/g, ' ');
      assert.equal((page.match(/<h1/g) ?? []).length, 1, `${p} : un seul titre principal`);
      assert.doesNotMatch(body, /\p{L}\(s\)/u, p);
      assert.doesNotMatch(body, /\b20\d\d-\d\d-\d\d\b/, `${p} : date brute`);
      assert.doesNotMatch(page, /Newsreader|--serif/, p);
    }
    for (const p of ['/candidatures', `/offer/${id}`]) assert.match(await text(p), /<nav class="utabs"[^>]*>[\s\S]*aria-current="page"/, p);
    const itw = await text(`/offer/${id}/interview`);
    assert.ok(itw.indexOf('25 novembre à 14 h 30') < itw.indexOf('Quel entretien préparez-vous'), 'la date de l’entretien d’abord');
    const follow = await text(`/offer/${id}?onglet=suivi`);
    assert.ok((follow.match(/<(?:button|a)[^>]*class="[^"]*\bprimary\b/g) ?? []).length <= 1, 'un seul bouton principal : l’étape suivante');
  } finally { srv.server.close(); }
  assert.deepEqual(fs.readdirSync(path.join(import.meta.dirname, '../assets/fonts')).filter((f) => /newsreader/i.test(f)), []);
});
