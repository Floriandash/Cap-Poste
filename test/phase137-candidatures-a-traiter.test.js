import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, knownContact } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { setKept } from '../src/offers-list.js';
import { boardData, boardCount, moveCard } from '../src/kanban.js';
import { todoData } from '../src/a-traiter.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const DESC = 'Vous animez la communication interne, les newsletters et les événements de l’entreprise. '.repeat(8);
const daysAgo = (n) => new Date(Date.now() - n * 86400_000).toISOString();
let seq = 0;
function mk(ctx, { company, status, at, letter, kept, description = DESC } = {}) {
  const k = `p137-${++seq}`;
  const id = saveOffer(ctx.db, offerBase({ sourceId: k, url: `https://t.example/${k}`, title: `Chargé de communication ${seq}`, company: company ?? `Société ${seq}`, description })).id;
  if (status) ctx.db.prepare('UPDATE applications SET status = ?, applied_at = ? WHERE job_id = ?').run(status, at ?? null, id);
  if (letter) ctx.db.prepare('UPDATE applications SET cover_letter = ? WHERE job_id = ?').run(letter, id);
  if (kept) setKept(ctx.db, id, true);
  return id;
}
async function boot(ctx, hooks = defaultHooks()) {
  const srv = await startServer(ctx, { port: 0, hooks, search: { runPipeline: async () => ({}) } });
  const raw = (p, o) => fetch(srv.url + p, o);
  return {
    raw, get: async (p) => (await raw(p)).text(), close: () => srv.server.close(),
    post: (p, form = {}, csrf = true) => raw(p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) }),
  };
}
const section = (page, id) => page.match(new RegExp(`<section id="${id}">[\\s\\S]*?</section>`))?.[0] ?? '';

test('cinq étapes : une simple offre n’y est pas, une offre gardée y entre et en sort sans rien perdre', async () => {
  const ctx = await seededCtx({});
  const free = mk(ctx, { status: 'REVIEW' });
  const kept = mk(ctx, { kept: true });
  mk(ctx, { status: 'READY', letter: 'Madame, Monsieur' }); mk(ctx, { status: 'APPLIED', at: daysAgo(2) }); mk(ctx, { status: 'REJECTED', at: daysAgo(9) }); mk(ctx, { status: 'CLOSED' });
  const ids = () => Object.fromEntries(boardData(ctx.db).columns.map((c) => [c.id, c.cards.map((x) => x.job_id)]));
  assert.deepEqual(Object.entries(ids()).map(([k, v]) => [k, v.length]), [['preparer', 1], ['relire', 1], ['envoyees', 1], ['entretien', 0], ['terminees', 1]]);
  assert.deepEqual(ids().preparer, [kept]);
  assert.equal(boardCount(ctx.db), 4, 'l’onglet compte les mêmes candidatures que les étapes');
  assert.equal((await moveCard(ctx, kept, 'offres')).ok, true);
  assert.deepEqual(ids().preparer, []);
  assert.ok(ctx.db.prepare('SELECT 1 FROM job_offers WHERE id = ?').get(kept), 'l’offre existe toujours');
  assert.equal((await moveCard(ctx, free, 'offres')).ok, false);
  const written = mk(ctx, { status: 'REVIEW', letter: 'Brouillon' });
  assert.match((await moveCard(ctx, written, 'offres')).message, /lettre est déjà écrite/, 'une lettre écrite n’est jamais perdue de vue');
});

test('chaque carte dit la prochaine chose à faire', async () => {
  const ctx = await seededCtx({});
  const [prep, ready, late, itw] = [mk(ctx, { kept: true }), mk(ctx, { status: 'READY', letter: 'Bonjour' }), mk(ctx, { status: 'APPLIED', at: daysAgo(10) }), mk(ctx, { status: 'INTERVIEW', at: daysAgo(9) })];
  knownContact(ctx, late);
  const w = await boot(ctx);
  try {
    const page = await w.get('/candidatures');
    const card = (id) => page.match(new RegExp(`<article class="kb-card[^>]*data-job="${id}"[\\s\\S]*?</article>`))[0];
    assert.match(card(prep), new RegExp(`href="/offer/${prep}\\?onglet=candidature">Préparer<`));
    assert.match(card(prep), /Retirer de la liste/);
    assert.match(card(ready), new RegExp(`href="/a-valider\\?id=${ready}">Relire et valider<`));
    assert.doesNotMatch(card(ready), /Retirer de la liste/);
    assert.match(card(late), />Relancer</);
    assert.match(card(itw), />Noter la date</);
  } finally { w.close(); }
});

test('À traiter : tout ce qui attend un geste, et le même nombre sur l’onglet', async () => {
  const ctx = await seededCtx({});
  const ready = mk(ctx, { status: 'READY', letter: 'Bonjour' });
  const approved = mk(ctx, { status: 'APPROVED', letter: 'Bonjour' });
  const late = mk(ctx, { status: 'APPLIED', at: daysAgo(10) }); knownContact(ctx, late, 'rh@societe.example');
  for (const n of [40, 50]) mk(ctx, { status: 'APPLIED', at: daysAgo(n) });
  const d = todoData(ctx.db);
  assert.deepEqual([d.review.length, d.finish.length, d.relances.length, d.news, d.count], [1, 1, 1, 2, 4], 'les candidatures sans nouvelles comptent pour une chose à faire');
  const w = await boot(ctx);
  try {
    const page = await w.get('/candidatures?vue=traiter');
    assert.match(page, /À traiter <small>4<\/small>/);
    assert.match(section(page, 'relire'), new RegExp(`/a-valider\\?id=${ready}"`));
    assert.match(section(page, 'terminer'), new RegExp(`/offer/${approved}/apply"`));
    assert.match(section(page, 'relancer'), /mailto:rh@societe\.example\?subject=/);
    assert.match(page, /2 candidatures sans nouvelles[\s\S]*href="\/candidatures\?vue=relances">Faire le point/);
    const r = await w.post(`/suivi/${late}/etape`, { kind: 'relance', back: '/candidatures?vue=traiter' });
    assert.match(r.headers.get('location'), /^\/candidatures\?vue=traiter&msg=/, 'on reste sur la page');
    assert.equal(section(await w.get('/candidatures?vue=traiter'), 'relancer'), '');
  } finally { w.close(); }
  const empty = await boot(await seededCtx({}));
  try { assert.match(await empty.get('/candidatures?vue=traiter'), /Rien ne vous attend ici/); } finally { empty.close(); }
});

test('« Préparer les N » : une lettre à la fois, rien n’est validé ni envoyé, un échec n’arrête pas la suite', async () => {
  const ctx = await seededCtx({});
  const good = [mk(ctx, { kept: true }), mk(ctx, { kept: true })];
  const bad = mk(ctx, { kept: true, company: 'Échec SA' });
  const other = mk(ctx, { status: 'REVIEW' });
  let running = 0; let peak = 0; const seen = [];
  const hooks = { ...defaultHooks(), prepareDocuments: async (c, id) => {
    seen.push(id); peak = Math.max(peak, ++running); await new Promise((r) => setTimeout(r, 20)); running--;
    if (id === bad) throw new A.WorkflowError('modèle indisponible');
    c.db.prepare("UPDATE applications SET cover_letter = 'Lettre', cv_resume_id = (SELECT id FROM resumes LIMIT 1) WHERE job_id = ?").run(id);
  } };
  const w = await boot(ctx, hooks);
  try {
    assert.match(await w.get('/candidatures'), /Préparer les 3<\/summary>[\s\S]*Rien n’est envoyé/);
    assert.equal((await w.post('/candidatures/preparer', {}, false)).status, 403);
    assert.equal(seen.length, 0);
    assert.equal((await w.post('/candidatures/preparer')).status, 302);
    assert.match(await w.get('/candidatures'), /Rédaction en cours : \d sur 3/);
    assert.match(decodeURIComponent((await w.post('/candidatures/preparer')).headers.get('location')), /déjà en cours/);
    let page = '';
    for (let i = 0; i < 100; i++) { page = await w.get('/candidatures'); if (/prêtes à relire/.test(page)) break; await new Promise((r) => setTimeout(r, 20)); }
    assert.match(page, /2 candidatures prêtes à relire/);
    assert.match(page, /Échec SA<\/a> : modèle indisponible/);
    assert.equal(peak, 1, 'jamais deux rédactions en même temps');
    assert.deepEqual([...seen].sort((a, b) => a - b), [...good, bad]);
    const st = (id) => A.getApplicationByJob(ctx.db, id).status;
    assert.deepEqual(good.map(st), ['READY', 'READY'], 'à relire, pas validées');
    assert.equal(st(other), 'REVIEW', 'une offre non gardée n’est jamais préparée');
    assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM send_queue').get().n, 0);
  } finally { w.close(); }
});

test('relecture : les vérifications ne cochent que ce qui a été contrôlé ; ce qui bloque désactive la validation', async () => {
  const ctx = await seededCtx({});
  const id = mk(ctx, { status: 'READY', letter: 'Madame, Monsieur, [à compléter]' });
  const w = await boot(ctx);
  try {
    const page = await w.get(`/a-valider?id=${id}`);
    assert.match(page, /À corriger avant de valider/);
    assert.match(page, /<button disabled>/);
    assert.match(page, /emplacement non rempli \(\[à compléter\]\)/, 'un trou dans la lettre bloque la validation');
    assert.doesNotMatch(page, /<li>CV choisi<\/li>/, 'aucun CV : rien de coché');
    assert.doesNotMatch(page, /<li>Aucun passage resté à compléter<\/li>/);
    assert.match(page, /href="\/candidatures\?vue=traiter">← À traiter/);
  } finally { w.close(); }
});
