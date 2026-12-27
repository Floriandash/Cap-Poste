import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { recordExternalApplication } from '../src/applications.js';

mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-13T10:00:00Z') }); // dates fixes : la règle des trois semaines dépend du jour

test('calendrier : envois, réponses, relances prévues et à relancer, jour par jour', async () => {
  const ctx = await seededCtx({});
  const r1 = saveOffer(ctx.db, offerBase({ company: 'Acme', title: 'Chargé de communication A', sourceId: 'a' }));
  const r2 = saveOffer(ctx.db, offerBase({ company: 'Beta', title: 'Chargée de communication B', sourceId: 'b' }));
  recordExternalApplication(ctx, r1.id, { at: '2026-10-05T12:00:00.000Z', note: 'envoyée hors de l’outil (Site) · relance prévue le 2026-10-19' });
  recordExternalApplication(ctx, r2.id, { at: '2026-10-06T12:00:00.000Z', note: 'envoyée hors de l’outil (E-mail direct)' });
  ctx.db.prepare("UPDATE applications SET response_at = '2026-10-12T09:00:00.000Z' WHERE job_id = ?").run(r2.id);
  knownContact(ctx, r1.id);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    const page = await (await fetch(`${srv.url}/calendrier?mois=2026-10`)).text();
    assert.match(page, /Calendrier du suivi/);
    assert.match(page, /k-envoi"[^>]*><svg[^>]*>.*?<\/svg> Acme/);
    assert.match(page, /k-envoi"[^>]*><svg[^>]*>.*?<\/svg> Beta/);
    assert.match(page, /k-reponse"[^>]*><svg[^>]*>.*?<\/svg> Beta/, 'réponse le 12');
    assert.match(page, /k-relance"[^>]*><svg[^>]*>.*?<\/svg> Acme/, 'relance prévue le 19');
    assert.match(page, /k-conseil"[^>]*><svg[^>]*>.*?<\/svg> Acme/, 'sans réponse : relance conseillée 7 jours après l’envoi (12)');
    assert.match(page, /<b>2<\/b> envoyées · <b>1<\/b> réponse/);
    assert.match(await (await fetch(`${srv.url}/calendrier?mois=2026-11`)).text(), /Calendrier du suivi/);
    assert.match(await (await fetch(`${srv.url}/candidatures`)).text(), /id="kanban"/, 'mes candidatures : la vue par défaut');
  } finally {
    srv.server.close();
  }
});
