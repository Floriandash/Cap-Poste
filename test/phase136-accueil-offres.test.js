/** Accueil, page Offres et objectif : onglets, tri, filtres, garder et écarter avec retour, annonce mise en forme, réglage de l'objectif. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { migrate, rollback, versionOf, LATEST } from '../src/db/migrations.js';
import { placeOf, contractOf, tabOf, setKept } from '../src/offers-list.js';
import { adBlocks } from '../src/web/ad-text.js';
import { goalProgress, readGoal, saveGoal } from '../src/goal.js';
import { dropOutOfTargets, dropOutOfZone, resetSearchOffers } from '../src/maintenance/scope.js';

const ago = (days) => new Date(Date.now() - days * 86400_000).toISOString();
async function boot(offers = []) {
  const ctx = await seededCtx({});
  const ids = offers.map((o, i) => {
    const id = saveOffer(ctx.db, offerBase({ sourceId: `o${i}`, url: `https://ex.example/${i}`, title: `Poste ${i}`, company: `Société ${i}`, publishedAt: ago(1), ...o })).id;
    ctx.db.prepare('UPDATE applications SET status = ?, match_score = ? WHERE job_id = ?').run(o.status ?? 'REVIEW', o.score ?? 70, id);
    ctx.db.prepare('UPDATE job_offers SET match_score = ? WHERE id = ?').run(o.score ?? 70, id);
    return id;
  });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p, headers = {}) => (await fetch(srv.url + p, { headers })).text();
  const post = (p, form = {}, headers = {}) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const row = (id) => ctx.db.prepare('SELECT * FROM applications WHERE job_id = ?').get(id);
  return { ctx, db: ctx.db, ids, srv, get, post, row, close: () => srv.server.close() };
}
const listed = (page) => [...page.matchAll(/class="offer-row[^"]*" href="\/offer\/(\d+)/g)].map((m) => Number(m[1]));

test('lieu et contrat lisibles, onglet selon le statut', () => {
  assert.equal(placeOf('92 - BOULOGNE-BILLANCOURT'), 'Boulogne-Billancourt');
  assert.equal(placeOf('PARIS 6'), 'Paris');
  assert.equal(placeOf(''), null);
  assert.equal(contractOf('Contrat d’apprentissage'), 'Alternance');
  assert.equal(contractOf('CDI'), 'CDI');
  assert.equal(tabOf('REVIEW', null), 'regarder');
  assert.equal(tabOf('REVIEW', '2026-10-01'), 'gardees');
  assert.equal(tabOf('READY', null), 'gardees');
  assert.equal(tabOf('APPLIED', '2026-10-01'), 'envoyees');
  assert.equal(tabOf('CLOSED', null), 'ecartees');
});

test('Offres : quatre onglets, quatre tris, filtres combinés, tri gardé d’une visite à l’autre', async () => {
  const w = await boot([
    { title: 'Alpha', company: 'Zeta', location: '75 - PARIS 6', contractType: 'CDI', score: 60, publishedAt: ago(1) },
    { title: 'Bravo', company: 'Acme', location: 'Nanterre', contractType: 'CDD', score: 95, publishedAt: ago(3) },
    { title: 'Charlie', company: 'Mairie', location: 'Paris 12e', contractType: 'CDI', score: 80, publishedAt: ago(2) },
    { title: 'Envoyée', status: 'APPLIED' }, { title: 'Écartée', status: 'CLOSED' },
  ]);
  const [a, b, c, sent, closed] = w.ids;
  try {
    assert.deepEqual(listed(await w.get('/all')), [a, c, b], 'récentes d’abord');
    assert.deepEqual(listed(await w.get('/all?tri=score')), [b, c, a]);
    assert.deepEqual(listed(await w.get('/all?tri=entreprise')), [b, c, a]);
    assert.deepEqual(listed(await w.get('/all?tri=lieu')).at(0), b);
    assert.deepEqual(listed(await w.get('/all?lieu=Paris&contrat=CDI&tri=score')), [c, a]);
    assert.deepEqual(listed(await w.get('/all?onglet=envoyees')), [sent]);
    assert.deepEqual(listed(await w.get('/all?onglet=ecartees')), [closed]);
    const r = await fetch(`${w.srv.url}/all?tri=score`);
    assert.match(r.headers.get('set-cookie'), /tri=score/);
    assert.deepEqual(listed(await w.get('/all', { cookie: 'tri=score' })), [b, c, a]);
    assert.match(await w.get('/all?contrat=Stage'), /Aucune offre avec ces filtres[\s\S]*Effacer les filtres/);
  } finally { w.close(); }
});

test('garder puis écarter une offre : elle change d’onglet, tout s’annule, ni statut ni texte modifié en gardant', async () => {
  const w = await boot([{}, {}]);
  const [a] = w.ids;
  const app = { 'x-requested-with': 'app' };
  try {
    const before = w.row(a);
    assert.equal((await (await w.post(`/offer/${a}/garder`, { on: '1' }, app)).json()).ok, true);
    const kept = w.row(a);
    assert.ok(kept.kept_at);
    for (const k of ['status', 'cover_letter', 'email_body']) assert.equal(kept[k], before[k], k);
    assert.ok(!listed(await w.get('/all')).includes(a));
    assert.deepEqual(listed(await w.get('/all?onglet=gardees')), [a]);
    await w.post(`/offer/${a}/garder`, { on: '0' }, app);
    assert.equal(w.row(a).kept_at, null);
    await w.post(`/offer/${a}/dismiss`, {}, app);
    assert.equal(w.row(a).status, 'CLOSED');
    await w.post(`/offer/${a}/reopen`, {}, app);
    assert.ok(listed(await w.get('/all')).includes(a));
    // sans script : redirection, et jamais hors du site
    const r = await w.post(`/offer/${a}/dismiss`, { back: 'https://exemple.test/piege' });
    assert.match(r.headers.get('location'), /^\/all/);
    assert.equal((await fetch(`${w.srv.url}/offer/${a}/garder`, { method: 'POST' })).status, 403, 'jeton obligatoire');
  } finally { w.close(); }
});

test('une offre envoyée ne peut plus être gardée', async () => {
  const w = await boot([{ status: 'APPLIED' }]);
  try {
    assert.equal(Boolean(setKept(w.db, w.ids[0], true)), false);
    assert.equal(w.row(w.ids[0]).kept_at, null);
  } finally { w.close(); }
});

test('aperçu à droite : fragment seul, contenu hostile échappé, un seul bouton principal', async () => {
  const w = await boot([{ title: '<img src=x onerror=alert(1)>', description: 'VOS MISSIONS\n- <script>alert(1)</script>\n- Écrire' }]);
  try {
    const t = await w.get(`/offer/${w.ids[0]}/apercu`);
    assert.doesNotMatch(t, /<html|<script|<img src=x/);
    assert.match(t, /<h3>VOS MISSIONS<\/h3><ul><li>&lt;script&gt;/);
    assert.equal((t.match(/class="(?:btn )?primary"/g) ?? []).length, 1);
    assert.match(t, /Garder pour plus tard/);
    assert.equal((await fetch(`${w.srv.url}/offer/9999/apercu`)).status, 404);
  } finally { w.close(); }
});

test('annonce mise en forme : aucun mot ajouté ni retiré', () => {
  const ad = 'Rejoignez-nous.\n\nVos missions :\n- Écrire\n• Publier\n1. Mesurer\n\nPROFIL RECHERCHÉ\nTrois ans d’expérience.';
  const blocks = adBlocks(ad);
  assert.deepEqual(blocks.map((b) => b.kind), ['p', 'h', 'ul', 'h', 'p']);
  const words = (s) => s.match(/[\p{L}\p{N}]{2,}/gu);
  assert.deepEqual(words(blocks.map((b) => b.text ?? b.items.join('\n')).join('\n')), words(ad));
  assert.deepEqual(adBlocks(null), []);
});

test('objectif : par jour ou par semaine, masquable, seuls les envois comptent, valeurs refusées hors limites', async () => {
  const w = await boot([{ status: 'APPLIED' }, { status: 'APPLIED' }, { status: 'READY' }]);
  try {
    const wednesday = new Date(2026, 9, 14, 15, 0);
    const at = (d, h) => new Date(2026, 9, d, h).toISOString();
    w.db.prepare('UPDATE applications SET applied_at = ? WHERE job_id = ?').run(at(14, 9), w.ids[0]);
    w.db.prepare('UPDATE applications SET applied_at = ? WHERE job_id = ?').run(at(12, 9), w.ids[1]);
    saveGoal(w.db, { count: 5, per: 'jour', show: true });
    assert.equal(goalProgress(w.db, w.ctx.config, wednesday).done, 1);
    saveGoal(w.db, { count: 5, per: 'semaine', show: true });
    assert.deepEqual(goalProgress(w.db, w.ctx.config, wednesday), { count: 5, per: 'semaine', show: true, done: 2, left: 3 });
    for (const count of ['0', '201', 'x', '2.5']) assert.throws(() => saveGoal(w.db, { count, per: 'jour' }));
    assert.throws(() => saveGoal(w.db, { count: 3, per: 'mois' }));

    assert.match(await w.get('/'), /Objectif de la semaine/);
    assert.match(await w.get('/reglages'), /href="\/reglages\/objectif"/);
    assert.match((await w.post('/reglages/objectif', { count: '3', per: 'jour' })).headers.get('location'), /msg=/);
    assert.deepEqual(readGoal(w.db, w.ctx.config), { count: 3, per: 'jour', show: false });
    assert.doesNotMatch(await w.get('/'), /class="card goal"/);
    assert.match((await w.post('/reglages/objectif', { count: '999', per: 'jour' })).headers.get('location'), /err=/);
    assert.equal(readGoal(w.db, w.ctx.config).count, 3, 'rien d’enregistré');
    assert.doesNotMatch(await w.get('/settings'), /name="dailyGoal"/, 'réglé à un seul endroit');
  } finally { w.close(); }
});

test('base : « gardées » s’ajoute et se retire sans rien perdre ; vider la liste épargne les offres gardées', async () => {
  const w = await boot([{}, {}]);
  const [a, b] = w.ids;
  try {
    setKept(w.db, a, true);
    resetSearchOffers(w.db);
    assert.ok(w.row(a), 'gardée : reste');
    assert.equal(w.row(b), undefined);
    w.db.prepare("UPDATE job_offers SET title = 'Plombier', description = 'Plomberie', location = 'Marseille' WHERE id = ?").run(a);
    dropOutOfTargets(w.ctx); dropOutOfZone(w.ctx);
    assert.ok(w.row(a), 'gardée : reste même si les métiers ou la zone changent');
    const n = w.db.prepare('SELECT COUNT(*) n FROM applications').get().n;
    rollback(w.db, { to: 6 });
    assert.ok(!w.db.pragma('table_info(applications)').some((c) => c.name === 'kept_at'));
    migrate(w.db);
    assert.equal(versionOf(w.db), LATEST);
    assert.equal(w.db.prepare('SELECT COUNT(*) n FROM applications').get().n, n);
  } finally { w.close(); }
});

test('page d’une offre : trois onglets, anciennes adresses, aucun script en ligne', async () => {
  const w = await boot([{}]);
  const [id] = w.ids;
  try {
    const page = await w.get(`/offer/${id}`);
    assert.equal((page.match(new RegExp(`href="/offer/${id}\\?onglet=(annonce|candidature|suivi)"`, 'g')) ?? []).length >= 3, true);
    assert.match(page, /class="on"[^>]*>L’annonce/);
    w.db.prepare('UPDATE applications SET cover_letter = ? WHERE job_id = ?').run('Ma lettre.', id);
    assert.match(await w.get(`/offer/${id}`), /class="on"[^>]*>Ma candidature/, 'lettre écrite : on arrive dessus');
    for (const [old, now] of [['entretien', 'Suivi'], ['notes', 'Suivi'], ['documents', 'Ma candidature']]) assert.match(await w.get(`/offer/${id}?onglet=${old}`), new RegExp(`class="on"[^>]*>${now}`), old);
  } finally { w.close(); }
});
