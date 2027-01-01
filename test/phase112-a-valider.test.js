import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seededCtx, offerBase, withLetterModel, locationOf } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { buildConfig } from '../src/config.js';
import { QUEUE_SEND } from '../src/apply.js';
import {
  reviewChecks, validateApplication, processSendQueue, cancelSend, confirmPortalDeposit, sendSettings, setSetting, newIdemKey, trustSummary, SEND_DELAY_MIN,
} from '../src/sending/queue.js';
import { rollback, migrate, versionOf, LATEST } from '../src/db/migrations.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const MIN = 60000;
let seq = 0;

/** Contexte avec un transport « réel » de test (aucun réseau) : on compte ce qui part vraiment. */
async function setup({ trial = true } = {}) {
  const ctx = withLetterModel(await seededCtx({}));
  const sent = []; // candidatures réellement parties (les notifications à soi-même ne comptent pas)
  ctx.mailer = { kind: 'test', real: true, async send(m) { if (/^Candidature/.test(m.subject)) sent.push(m); return { real: true, id: `t${sent.length}` }; } };
  ctx.config = { ...ctx.config, ...buildConfig({ DATA_DIR: ctx.dir, CANDIDATE_EMAIL: 'moi@example.org' }) };
  if (!trial) setSetting(ctx.db, 'trial_off', '1');
  return { ctx, sent };
}
/** Une candidature préparée (CV, lettre, e-mail) : statut READY, prête à relire. */
async function prepared(ctx, { email = 'rh@acme.fr' } = {}) {
  const n = ++seq;
  const id = saveOffer(ctx.db, offerBase({ sourceId: `v${n}`, company: `Acme ${n}`, contactEmail: email, url: `https://t.example/v${n}` })).id;
  await A.prepareApplication(ctx, id, { prepareDocuments });
  assert.equal(A.getApplicationByJob(ctx.db, id).status, 'READY');
  return id;
}
const validate = (ctx, id, extra = {}) => validateApplication(ctx, id, { idemKey: newIdemKey(), fingerprint: reviewChecks(ctx, id).fingerprint, ...extra });
const later = (min) => new Date(Date.now() + min * MIN);
const status = (ctx, id) => A.getApplicationByJob(ctx.db, id).status;

test('dossier préparé : aucun blocage ; validation = approbation + instantané figé + envoi programmé dans 10 minutes', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx);
  const c = reviewChecks(ctx, id);
  assert.deepEqual(c.blocks, [], c.blocks.join(' | '));
  assert.equal(c.channel, 'email');
  const { row } = validate(ctx, id);
  assert.equal(row.status, 'pending');
  assert.equal(status(ctx, id), 'APPROVED');
  assert.ok(row.snapshot_id, 'instantané figé');
  assert.ok(Math.abs(new Date(row.due_at) - Date.now() - SEND_DELAY_MIN * MIN) < 5000);
  // avant l'échéance : rien ne part
  assert.equal((await processSendQueue(ctx, { at: later(5) })).sent, 0);
  assert.equal(sent.length, 0);
  // à l'échéance : un envoi, la candidature passe « envoyée »
  assert.equal((await processSendQueue(ctx, { at: later(11) })).sent, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'rh@acme.fr');
  assert.equal(status(ctx, id), 'APPLIED');
});

test('blocage dur : un fait inventé dans la lettre rend la candidature NON validable', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  const app = A.getApplicationByJob(ctx.db, id);
  ctx.db.prepare('UPDATE applications SET cover_letter = ? WHERE id = ?').run(`${app.cover_letter}\n\nChez Google, j'ai géré 5 000 abonnés.`, app.id);
  const c = reviewChecks(ctx, id);
  assert.ok(c.blocks.some((b) => /lettre : (nom propre|nombre) non vérifiable/.test(b)), c.blocks.join(' | '));
  assert.throws(() => validate(ctx, id), /Validation impossible/);
  assert.equal(status(ctx, id), 'READY');
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM send_queue').get().n, 0);
  // autres blocages : CV absent, emplacement non rempli
  ctx.db.prepare('UPDATE applications SET cv_resume_id = NULL, cover_letter = ? WHERE id = ?').run('Madame, Monsieur,\n\nBonjour {{entreprise}}.\n\nCordialement,\nJeanne', app.id);
  const c2 = reviewChecks(ctx, id);
  assert.ok(c2.blocks.includes('aucun CV choisi'));
  assert.ok(c2.blocks.some((b) => /emplacement non rempli/.test(b)));
});

test('double clic = un seul envoi (même clé), et deux traitements simultanés n’envoient qu’une fois', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx);
  const key = newIdemKey();
  const fp = reviewChecks(ctx, id).fingerprint;
  const a = validateApplication(ctx, id, { idemKey: key, fingerprint: fp });
  const b = validateApplication(ctx, id, { idemKey: key, fingerprint: fp });
  assert.equal(b.repeated, true);
  assert.equal(a.row.id, b.row.id);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM send_queue').get().n, 1);
  // second onglet (autre clé) : refusé, la candidature est déjà validée
  assert.throws(() => validateApplication(ctx, id, { idemKey: newIdemKey(), fingerprint: fp }), /déjà validée/);
  const [r1, r2] = await Promise.all([processSendQueue(ctx, { at: later(11) }), processSendQueue(ctx, { at: later(11) })]);
  assert.equal(r1.sent + r2.sent, 1);
  assert.equal(sent.length, 1);
});

test('annulation pendant le délai : rien ne part, la candidature redevient « à valider »', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx);
  const { row } = validate(ctx, id);
  cancelSend(ctx, row.id);
  assert.equal(status(ctx, id), 'READY');
  await processSendQueue(ctx, { at: later(11) });
  assert.equal(sent.length, 0);
  assert.equal(ctx.db.prepare('SELECT status FROM send_queue WHERE id = ?').get(row.id).status, 'cancelled');
  assert.throws(() => cancelSend(ctx, row.id), /plus annulable/);
});

test('modification après validation : approbation retirée, envoi annulé ; ce qui part est exactement ce qui a été relu', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx);
  const { row } = validate(ctx, id);
  const r = A.updateDraft(ctx, id, { cover_letter: `${A.getApplicationByJob(ctx.db, id).cover_letter}\n\nP.-S. modifié.` });
  assert.equal(r.revoked, true);
  assert.equal(status(ctx, id), 'READY');
  assert.equal(ctx.db.prepare('SELECT status FROM send_queue WHERE id = ?').get(row.id).status, 'cancelled');
  await processSendQueue(ctx, { at: later(11) });
  assert.equal(sent.length, 0);
  // changement direct en base (hors écran) : l'empreinte ne correspond plus, rien ne part
  const id2 = await prepared(ctx);
  const v2 = validate(ctx, id2);
  ctx.db.prepare('UPDATE applications SET email_body = email_body || ? WHERE job_id = ?').run(' (ajout)', id2);
  const out = await processSendQueue(ctx, { at: later(11) });
  assert.equal(out.cancelled, 1);
  assert.equal(sent.length, 0);
  assert.equal(status(ctx, id2), 'READY');
  assert.match(ctx.db.prepare('SELECT detail FROM send_queue WHERE id = ?').get(v2.row.id).detail, /modifiée après validation/);
  // empreinte affichée périmée : validation refusée
  assert.throws(() => validateApplication(ctx, id2, { idemKey: newIdemKey(), fingerprint: 'ancienne' }), /a changé depuis son affichage/);
});

test('plafond : la 6e validation du jour est bloquée (réglable)', async () => {
  const { ctx } = await setup();
  const ids = [];
  for (let i = 0; i < 6; i++) ids.push(await prepared(ctx));
  for (const id of ids.slice(0, 5)) validate(ctx, id);
  assert.equal(sendSettings(ctx).leftToday, 0);
  assert.ok(reviewChecks(ctx, ids[5]).blocks.some((b) => /plafond du jour atteint \(5/.test(b)));
  assert.throws(() => validate(ctx, ids[5]), /plafond du jour/);
  // une annulation libère une place ; un plafond plus haut aussi
  cancelSend(ctx, ctx.db.prepare("SELECT id FROM send_queue WHERE status = 'pending' LIMIT 1").get().id);
  assert.equal(sendSettings(ctx).leftToday, 1);
  setSetting(ctx.db, 'daily_max', 8);
  assert.equal(sendSettings(ctx).leftToday, 4);
});

test('mode essai (par défaut, 20 premières) : simulation écrite dans data/outbox, rien ne part, même avec un vrai transport', async () => {
  const { ctx, sent } = await setup();
  assert.equal(sendSettings(ctx).trial, true);
  const id = await prepared(ctx);
  const { row } = validate(ctx, id);
  assert.equal(row.trial, 1);
  const out = await processSendQueue(ctx, { at: later(11) });
  assert.equal(out.simulated, 1);
  assert.equal(sent.length, 0, 'aucun envoi réel');
  assert.ok(fs.readdirSync(ctx.config.outboxDir).some((f) => f.endsWith('.eml')), 'e-mail complet écrit pour vérification');
  assert.equal(status(ctx, id), 'READY', 'après la simulation : de nouveau « à valider », jamais marquée envoyée');
  assert.ok(reviewChecks(ctx, id).alerts.some((a) => /déjà simulée en mode essai/.test(a)), 'état clair affiché');
  assert.equal(sendSettings(ctx).trialUsed, 1);
  assert.equal(sendSettings(ctx).trialLeft, 19);
  // un dépôt sur un site n'envoie jamais rien : il ne consomme pas le mode essai
  const portal = await prepared(ctx, { email: null });
  assert.equal(validate(ctx, portal).row.trial, 0);
  assert.equal(sendSettings(ctx).trialUsed, 1);
});

test('pause générale : aucune validation, et les envois programmés attendent', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx);
  const id2 = await prepared(ctx);
  validate(ctx, id);
  setSetting(ctx.db, 'paused', '1');
  assert.ok(reviewChecks(ctx, id2).blocks.some((b) => /pause générale/.test(b)));
  assert.equal((await processSendQueue(ctx, { at: later(30) })).paused, true);
  assert.equal(sent.length, 0);
  // l'envoi direct (fiche de l'offre, terminal) est lui aussi suspendu
  const { sendApplication } = await import('../src/apply.js');
  await assert.rejects(() => sendApplication(ctx, id, { via: QUEUE_SEND }), /Pause générale/);
  setSetting(ctx.db, 'paused', '0');
  assert.equal((await processSendQueue(ctx, { at: later(30) })).sent, 1);
});

test('portail (pas d’adresse e-mail) : aucune soumission ; dossier prêt, déposé par vous puis confirmé', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx, { email: null });
  const c = reviewChecks(ctx, id);
  assert.equal(c.channel, 'portail');
  assert.ok(c.alerts.some((a) => /rien n'est soumis automatiquement/.test(a)));
  const { row } = validate(ctx, id);
  assert.equal(row.status, 'manual');
  assert.equal(row.due_at, null);
  await processSendQueue(ctx, { at: later(60) });
  assert.equal(sent.length, 0);
  assert.equal(status(ctx, id), 'APPROVED');
  confirmPortalDeposit(ctx, row.id);
  assert.equal(status(ctx, id), 'APPLIED');
});

test('mode confiance désactivé : résumé nominatif seulement, rien n’est validé ni envoyé', async () => {
  const { ctx, sent } = await setup({ trial: false });
  const id = await prepared(ctx);
  ctx.db.prepare('UPDATE applications SET match_score = 99 WHERE job_id = ?').run(id);
  assert.equal(sendSettings(ctx).trustMode, false);
  assert.ok(trustSummary(ctx).some((t) => t.job_id === id), 'nommée dans le résumé');
  assert.equal(sent.length, 0);
  assert.equal(status(ctx, id), 'READY');
});

test('migration 4 réversible : file d’envoi et réglages créés, retirés au retour', async () => {
  const { openDb } = await import('../src/db/index.js');
  const db = openDb(':memory:');
  assert.equal(versionOf(db), LATEST);
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'send_queue'").get());
  rollback(db, { to: 3 });
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'send_queue'").get());
  assert.ok(!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'app_settings'").get());
  migrate(db, {});
  assert.ok(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'app_settings'").get());
});

test('écran « À valider » : relecture sur un seul écran, validation d’un clic, double envoi du formulaire sans effet, annulation', async () => {
  const { ctx } = await setup();
  const id = await prepared(ctx);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const loc = (r) => decodeURIComponent(locationOf(r) ?? '');
  try {
    const page = await get('/a-valider');
    assert.match(page, /Prête à valider/);
    assert.match(page, /Vérifications/);
    assert.match(page, /L’annonce/);
    assert.match(page, /Par e-mail à <b>rh@acme\.fr<\/b>/);
    assert.match(page, /Mode essai/);
    assert.match(page, /Ma lettre de motivation/);
    assert.ok(!/data-key="v"|data-key="[^"]*"[^>]*valider/.test(page), 'aucun raccourci clavier pour valider');
    const field = (n) => page.match(new RegExp(`name="${n}" value="([^"]*)"`))[1];
    const form = { idem: field('idem'), fp: field('fp'), shown: String(Date.now() - 45000) };
    assert.match(loc(await post(`/a-valider/${id}/valider`, form)), /mode essai/);
    assert.match(loc(await post(`/a-valider/${id}/valider`, form)), /Déjà validée/);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM send_queue').get().n, 1);
    // durée de relecture mesurée
    const m = ctx.db.prepare("SELECT ms FROM metrics WHERE kind = 'review'").get();
    assert.ok(m.ms >= 40000 && m.ms < 120000);
    const after = await get('/a-valider');
    assert.match(after, /part dans/);
    const q = ctx.db.prepare('SELECT id FROM send_queue').get().id;
    assert.match(loc(await post(`/a-valider/envoi/${q}/annuler`)), /Envoi annulé/);
    assert.equal(status(ctx, id), 'READY');
    assert.match(loc(await post('/a-valider/pause', { on: '1' })), /Pause générale/);
    assert.match(await get('/a-valider'), /Reprendre les envois/);
    assert.match(loc(await post('/a-valider/plafond', { daily_max: '99' })), /Valeur non prévue/);
  } finally { srv.server.close(); }
});
