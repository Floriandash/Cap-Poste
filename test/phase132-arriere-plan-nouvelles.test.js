// Recherche en arrière-plan, message de fin court, « Avez-vous des nouvelles ? », suppression de CV, page « Mes réalisations ».
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact, locationOf } from './helpers.js';
import { removeAll } from '../src/util/text.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { newsToAsk, answerNews, closeAsked } from '../src/nouvelles.js';
import { removeResume } from '../src/documents/library.js';
import { deleteOffer } from '../src/maintenance/app-children.js';
import { searchResult, listFr } from '../src/web/views-search-status.js';
import { keyFigure, groupByPlace } from '../src/web/views-evidence.js';
import { headlineStats } from '../src/stats.js';
import { openInbox, looksLikeLanding } from '../src/mail/outlook-web.js';
import { boardData } from '../src/kanban.js';

const daysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString();
let seq = 0;
const sent = (ctx, days, over = {}) => {
  const id = saveOffer(ctx.db, offerBase({ sourceId: `n${++seq}`, url: `https://t.example/n${seq}`, company: `Société ${seq}`, ...over })).id;
  ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = ? WHERE job_id = ?").run(daysAgo(days), id);
  return id;
};
const boot = async (ctx, opts = {}) => {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), ...opts });
  return {
    raw: (p) => fetch(srv.url + p),
    get: async (p) => (await fetch(srv.url + p)).text(),
    post: (p, body = [], csrf = true) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams([...(csrf ? [['_csrf', srv.csrfToken]] : []), ...body]) }),
    close: () => srv.server.close(),
  };
};
const tick = (ms = 40) => new Promise((r) => { setTimeout(r, ms); });

test('supprimer un ancien CV : une annonce déjà vérifiée en ligne ou analysée ne bloque plus ; l’envoyée garde son historique', async () => {
  const ctx = await seededCtx({});
  const cv = ctx.db.prepare('SELECT id FROM resumes ORDER BY id LIMIT 1').get().id;
  const draft = saveOffer(ctx.db, offerBase({ sourceId: 'cv1', url: 'https://t.example/cv1' })).id;
  const done = sent(ctx, 10);
  for (const id of [draft, done]) ctx.db.prepare('INSERT INTO offer_checks (job_id, status, checked_at) VALUES (?,?,?)').run(id, 'open', new Date().toISOString());
  ctx.db.prepare("UPDATE applications SET status = 'REVIEW' WHERE job_id = ?").run(draft);
  ctx.db.prepare('UPDATE applications SET cv_resume_id = ? WHERE job_id IN (?,?)').run(cv, draft, done);
  const r = await removeResume(ctx, cv);
  assert.ok(r.deleted >= 1);
  assert.equal(ctx.db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(draft), undefined);
  assert.equal(A.getApplicationByJob(ctx.db, done).status, 'APPLIED');
  assert.deepEqual(ctx.db.pragma('foreign_key_check'), []);
  assert.equal(deleteOffer(ctx.db, 999_999), 0);
});

test('recherche en arrière-plan : pastille et avancement sur les autres pages, sans rechargement, puis annonce unique à la fin', async () => {
  const ctx = await seededCtx({});
  const news = saveOffer(ctx.db, offerBase({ sourceId: 'bg1', url: 'https://t.example/bg1' })).id;
  let release;
  const gate = new Promise((r) => { release = r; });
  const runPipeline = async (_c, { progress }) => {
    progress.stage('collect');
    progress.source({ name: 'francetravail', state: 'ok', found: 3, ms: 10 });
    progress.source({ name: 'hellowork', state: 'error', reason: 'HTTP 403', refused: true });
    await gate;
    return { collected: { inserted: [news], rejected: 0, errors: 1, duplicates: 0, found: 3 }, scored: 0, prepared: 0, notified: { sent: 0, candidates: 0 } };
  };
  const w = await boot(ctx, { search: { runPipeline } });
  try {
    assert.doesNotMatch(await w.get('/documents'), /id="bgjob"|search\.js/, 'rien quand rien ne tourne');
    await w.post('/recherche/lancer');
    for (const p of ['/documents', '/all', '/candidatures?vue=liste', '/analytics']) {
      const r = await w.raw(p);
      const page = await r.text();
      assert.match(page, /id="bgjob"[\s\S]*Recherche \d+ %/, p);
      assert.doesNotMatch(page, /http-equiv="refresh"/, `${p} : la page ne se recharge pas pendant que vous lisez`);
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /script-src[^;]*'self'/, p);
      assert.match(csp, /connect-src[^;]*'self'/, p);
      assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/, p);
    }
    const home = await w.get('/');
    assert.doesNotMatch(home, /id="bgjob"/, 'l’accueil montre déjà la carte');
    assert.match(home, /data-bg-card/);
    const state = await (await w.raw('/recherche/etat')).json();
    assert.equal(state.running, true);
    assert.match(state.line, /2 sites sur 2 · 3 offres lues/);
    assert.match(state.detail, /HelloWork<\/span><b>refusé/);
    release();
    await tick();
    assert.match(await w.get('/documents'), /class="bgjob done"[\s\S]*Recherche terminée : 1 nouvelle offre/);
    assert.doesNotMatch(await w.get('/documents'), /id="bgjob"/, 'annoncée une seule fois');
    const end = await (await w.raw('/recherche/etat')).json();
    assert.equal(end.active, false);
  } finally { release(); w.close(); }
});

test('message de fin : une phrase, un seul bouton pour un site refusé lisible dans le navigateur, les raisons repliées', () => {
  const job = { state: 'done', summary: { fresh: 41, excellent: 29, good: 10, discarded: 1162, alreadyTreated: 0, prepared: 5 }, durationMs: 215_000, followUp: '5 brouillons prêts à relire', sources: [
    { name: 'hellowork', state: 'error', refused: true, reason: 'HTTP 403' }, { name: 'talent', state: 'error', refused: true, reason: 'HTTP 403' },
    { name: 'francetravail', state: 'ok', found: 132 }] };
  const html = String(searchResult(job, { csrf: 'x' }));
  const visible = removeAll(html.slice(0, html.indexOf('<details>')), /<[^>]+>/g);
  assert.match(visible, /41 nouvelles offres, dont 29 excellentes et 10 bonnes/);
  assert.match(visible, /HelloWork refuse la lecture automatique/);
  assert.doesNotMatch(visible, /403|1162|\(s\)/);
  assert.equal((html.match(/action="\/agregateurs\/navigateur"/g) ?? []).length, 1);
  assert.match(html, /name="site" value="hellowork"/);
  assert.doesNotMatch(html, /name="site" value="talent"/, 'site qui ne se lit pas dans le navigateur');
  const after = String(searchResult(job, { csrf: 'x', already: ['hellowork'] }));
  assert.doesNotMatch(after, /agregateurs\/navigateur/, 'déjà lus aujourd’hui : plus proposés');
  assert.equal(listFr(['a', 'b', 'c']), 'a, b et c');
});

test('lecture dans le navigateur : un seul essai, l’échec est expliqué ; les sites retirés ou exclus ne s’ouvrent pas', async () => {
  const ctx = await seededCtx({});
  // faux navigateur : aucun vrai Chrome n'est lancé, aucun site n'est ouvert
  let launches = 0;
  const launchPersistentContext = async () => {
    launches += 1;
    await tick(5);
    throw new Error('Aucun navigateur ici.');
  };
  const w = await boot(ctx, { aggregators: { siteBrowser: { playwright: { chromium: { launchPersistentContext } } } } });
  try {
    assert.equal((await w.post('/agregateurs/navigateur', [['site', 'hellowork']], false)).status, 403, 'CSRF');
    for (const id of ['linkedin', 'indeed', 'cadremploi', 'apec', 'wttj']) assert.equal((await w.post('/agregateurs/navigateur', [['site', id]])).status, 404, id);
    assert.equal(launches, 0);
    const r = await w.post('/agregateurs/navigateur', [['site', 'hellowork'], ['site', 'apec'], ['back', 'https://exemple.test']]);
    assert.match(decodeURIComponent(locationOf(r)), /^\/\?msg=HelloWork : une fenêtre s’ouvre/);
    let home = '';
    for (let i = 0; i < 40 && !/class="msg err"/.test(home); i++) { await tick(25); home = await w.get('/'); }
    assert.match(home, /class="msg err"/, 'le résultat est montré sur l’accueil');
    assert.ok(launches >= 1, 'le faux navigateur est bien celui utilisé');
  } finally { w.close(); }
});

test('sans réponse : la question se pose après 3 semaines ; « j’attends encore » la repousse ; refus, entretien et pas de nouvelle changent le statut', async () => {
  const ctx = await seededCtx({});
  const [recent, a, b, c, d] = [5, 25, 40, 70, 90].map((n) => sent(ctx, n));
  const ids = () => newsToAsk(ctx.db).items.map((r) => r.job_id);
  assert.deepEqual(ids(), [d, c, b, a], 'les plus anciennes d’abord ; la récente n’est pas concernée');
  answerNews(ctx, a, 'attendre');
  assert.ok(!ids().includes(a));
  assert.equal(A.getApplicationByJob(ctx.db, a).status, 'APPLIED', 'aucun statut supposé');
  assert.ok(newsToAsk(ctx.db, new Date(Date.now() + 22 * 86400_000)).items.some((r) => r.job_id === a), 'la question revient');
  answerNews(ctx, b, 'refus');
  assert.equal(A.getApplicationByJob(ctx.db, b).status, 'REJECTED');
  assert.throws(() => answerNews(ctx, b, 'rien'), A.WorkflowError);
  assert.throws(() => answerNews(ctx, c, 'autre'), A.WorkflowError);
  assert.equal(closeAsked(ctx), 2);
  assert.equal(A.getApplicationByJob(ctx.db, d).status, 'CLOSED');
  A.reopen(ctx, d);
  assert.equal(A.getApplicationByJob(ctx.db, d).status, 'APPLIED', 'réversible');
  answerNews(ctx, recent, 'entretien');
  assert.equal(A.getApplicationByJob(ctx.db, recent).status, 'INTERVIEW');
});

test('relance : seulement avec une adresse ou un téléphone visible ; un nom seul ne suffit pas', async () => {
  const ctx = await seededCtx({});
  const [none, name, tel, mail] = [10, 10, 10, 10].map((n) => sent(ctx, n));
  const contact = (id, col, v) => ctx.db.prepare(`INSERT INTO contacts (application_id, ${col}, created_at) VALUES (?,?,?)`).run(A.getApplicationByJob(ctx.db, id).id, v, daysAgo(0));
  contact(name, 'name', 'Camille Martin');
  contact(tel, 'phone', '01 02 03 04 05');
  knownContact(ctx, mail, 'rh@societe.example');
  const col = boardData(ctx.db, ctx.config).columns.find((x) => x.id === 'envoyees').cards.filter((x) => x.relance).map((x) => x.job_id).sort();
  assert.deepEqual(col, [tel, mail].sort());
  assert.equal(headlineStats(ctx.db, ctx.config).toFollowUp ?? 2, 2, 'même règle dans les compteurs');
  const w = await boot(ctx);
  try {
    const page = await w.get('/candidatures?vue=relances');
    const main = page.slice(page.indexOf('Relances possibles'), page.indexOf('Aucun contact connu'));
    assert.match(main, /href="tel:0102030405"/);
    assert.match(main, /mailto:rh@societe\.example/);
    assert.doesNotMatch(main, new RegExp(`/candidature/${none}"|/candidature/${name}"`));
    assert.equal((await w.post(`/candidature/${none}/nouvelles`, [['value', 'rien']], false)).status, 403);
    assert.equal(locationOf(await w.post(`/candidature/${none}/nouvelles`, [['value', 'refus'], ['back', '/']])).startsWith('/?msg='), true);
  } finally { w.close(); }
});

test('accueil : une seule ligne pour les candidatures sans nouvelles, et pas de relance en double pour la même candidature', async () => {
  const ctx = await seededCtx({});
  for (const n of [30, 35, 45, 50]) sent(ctx, n);
  knownContact(ctx, sent(ctx, 55));
  const w = await boot(ctx);
  try {
    const home = await w.get('/');
    assert.equal((home.match(/<b>Mettre à jour<\/b>/g) ?? []).length, 1, 'une seule ligne pour toutes les candidatures sans nouvelles');
    assert.match(home, /<b>Mettre à jour<\/b> 5 candidatures sans nouvelles/);
    assert.equal(((await w.get('/candidatures?vue=relances')).match(/value="rien"/g) ?? []).length >= 3, true, 'la question « des nouvelles ? » est dans À relancer');
    assert.doesNotMatch(home, /✓ Relancée/);
  } finally { w.close(); }
});

test('Mes réalisations : rangées par employeur, chiffre repris tel quel du texte, jamais une année ni un chiffre inventé', async () => {
  assert.equal(keyFigure({ text: 'Refonte de l’intranet : +35 % de visites en 6 mois' }), '+35 %');
  assert.equal(keyFigure({ text: 'Newsletter envoyée à 1 200 agents depuis 2023' }), '1 200 agents');
  assert.equal(keyFigure({ text: 'Depuis 2021 dans la fonction publique' }), null);
  assert.equal(keyFigure({ text: 'Gestion du site', detail: { figure: 'x3' } }), 'x3');
  const g = groupByPlace([{ detail: {}, date: '2025' }, { detail: { employer: 'Mairie' }, date: '2020' }, { detail: { employer: 'Agence' }, date: '2024' }]);
  assert.deepEqual(g.map((x) => x.name), ['Agence', 'Mairie', '']);
  const ctx = await seededCtx({});
  const w = await boot(ctx);
  try {
    await w.post('/profil-candidature/ajouter', [['kind', 'projet'], ['text', 'Portfolio <b>vidéo</b> pour 12 clients'], ['url', 'https://t.example/p']]);
    const page = await w.get('/profil-candidature');
    assert.match(page, /class="real-fig">12 clients/);
    assert.match(page, /Portfolio &lt;b&gt;vidéo/);
    assert.doesNotMatch(page, /🗑️|source : /);
  } finally { w.close(); }
});

test('Outlook : page de présentation = déconnecté (message clair) ; repères changés = lecture par rôle ; boîte vide = aucun message', async () => {
  assert.equal(looksLikeLanding('https://www.microsoft.com/fr-fr/microsoft-365/outlook/email'), true);
  assert.equal(looksLikeLanding('https://outlook.live.com/mail/0/inbox'), false);
  const page = (over) => ({ url: () => 'https://outlook.live.com/mail/0/inbox', goto: async () => {}, reload: async () => {}, waitForTimeout: () => tick(1), waitForLoadState: async () => {}, $: async () => null, evaluate: async () => '', ...over });
  const cfg = { mail: { webUrl: 'https://outlook.live.com/mail/0/inbox' } };
  const fast = { timeout: 80, fallbackAfter: 0 };
  await assert.rejects(openInbox(page({ url: () => 'https://www.microsoft.com/fr-fr/outlook' }), cfg, fast), (e) => e.signedOut === true && /reconnectez-vous/.test(e.message));
  assert.equal(await openInbox(page({ $: async (sel) => (sel.includes('listbox') ? {} : null) }), cfg, fast), true);
  assert.equal(await openInbox(page({ evaluate: async () => 'Boîte de réception\nVous avez tout lu' }), cfg, fast), false);
  await assert.rejects(openInbox(page({ evaluate: async (fn) => (String(fn).includes('location') ? { path: 'outlook.live.com/mail/0/inbox', lists: 2, options: 0, rows: 0, dialogs: 1 } : '') }), cfg, fast), /ne s’est pas affichée[\s\S]*listes 2, lignes 0, messages 0, fenêtres 1/);
});
