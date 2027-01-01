/** Réglages en cartes, sites à interrupteurs, journal en phrases, Analyse, tri une par une avec « Garder ». */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, makeCtx, offerBase, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { loadManual } from '../src/profile/manual.js';
import { journalDays, logSentence } from '../src/web/log-fr.js';
import { adEssential } from '../src/web/views.js';

async function boot(ctx) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) }, aggregators: { jobspyDetect: () => ({ state: 'ready', python: 'p' }) } });
  return {
    db: ctx.db, ctx, close: () => srv.server.close(),
    get: async (p) => (await fetch(srv.url + p)).text(),
    post: (p, form = {}, csrf = true) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ...(csrf ? { _csrf: srv.csrfToken } : {}), ...form }) }),
  };
}
const loc = (r) => decodeURIComponent(locationOf(r) ?? '');
const review = (ctx, o) => {
  const { id } = saveOffer(ctx.db, offerBase(o));
  ctx.db.prepare("UPDATE applications SET status='REVIEW', match_score=? WHERE job_id=?").run(o.score, id);
  ctx.db.prepare('UPDATE job_offers SET match_score=? WHERE id=?').run(o.score, id);
  return id;
};

test('sites d’emploi : un interrupteur par site, dit à voix haute ; au plus un bouton principal visible', async () => {
  const w = await boot(await seededCtx({}));
  try {
    let page = await w.get('/agregateurs');
    const sw = (html) => /action="\/agregateurs\/source\/meteojob\/toggle"[\s\S]*?role="switch" aria-checked="(true|false)" aria-label="([^"]+)"/.exec(html);
    assert.deepEqual(sw(page).slice(1), ['false', 'Meteojob']);
    await w.post('/agregateurs/source/meteojob/toggle');
    page = await w.get('/agregateurs');
    assert.equal(sw(page)[1], 'true');
    assert.match(page, /2 en service/); // France Travail (site public) + Meteojob
    const open = page.replace(/<details[\s\S]*?<\/details>/g, '');
    assert.ok((open.match(/class="primary"/g) ?? []).length <= 1);
  } finally { w.close(); }
});

test('réglages : un lien vers une ligne repliée trouve sa ligne, et la page sait l’ouvrir', async () => {
  const w = await boot(await seededCtx({}));
  try {
    const r = await w.post('/agregateurs/flux/ajouter', { urls: 'nimporte quoi' });
    assert.match(loc(r), /#flux$/);
    const page = await w.get('/agregateurs');
    assert.match(page, /<details class="open-row" id="flux"/);
    assert.match(page, /src="\/static\/app\.js/);
  } finally { w.close(); }
});

test('messagerie : l’adresse d’abord ; les deux façons de se connecter restent repliées', async () => {
  const w = await boot(makeCtx());
  try {
    const page = await w.get('/messagerie');
    assert.ok(page.indexOf('Quelle est votre adresse') < page.indexOf('Avec votre navigateur'));
    assert.match(page, /<details class="fold"><summary>Continuer sans donner mon adresse/);
    assert.doesNotMatch(await w.get('/messagerie?address=a@gmail.com&provider=gmail'), /Continuer sans donner/);
  } finally { w.close(); }
});

test('alertes e-mail retirées : ni page ni ligne de réglage, le marque-page est sur « Ajouter une offre »', async () => {
  const w = await boot(await seededCtx({}));
  try {
    for (const p of ['/reglages', '/comptes', '/agregateurs']) assert.doesNotMatch(await w.get(p), /[Aa]lertes? e-mail|href="\/alertes"/, p);
    assert.match(await w.get('/add'), /href="javascript:/);
  } finally { w.close(); }
});

test('journal : des phrases groupées par jour, les actions techniques seulement dans le relevé', async () => {
  assert.equal(logSentence({ action: 'cache.hit' }), null);
  const rows = [{ ts: '2026-12-24T10:00:10.000Z', action: 'apply.sent', offer: 'Poste A' }, { ts: '2026-12-24T10:00:05.000Z', action: 'apply.sent', offer: 'Poste A' }, { ts: '2026-12-23T09:00:00.000Z', action: 'search.run', error: 'HTTP 500' }, { ts: '2026-12-23T08:00:00.000Z', action: 'inconnue' }];
  const days = journalDays(rows);
  assert.deepEqual(days.map(([d, l]) => [d, l.length]), [['2026-12-24', 1], ['2026-12-23', 1]]);
  assert.equal(days[1][1][0].failed, true);
  const w = await boot(await seededCtx({}));
  try {
    w.ctx.logger?.log({ source: 'web', action: 'truc.technique', result: 'détail' });
    const page = await w.get('/logs');
    assert.match(page, /Relevé technique/);
    assert.ok(!page.split('Relevé technique')[0].includes('truc.technique'));
  } finally { w.close(); }
});

test('Analyse : « Je l’ai déjà fait » ajoute la compétence au profil sur clic seulement, puis elle quitte la liste', async () => {
  const ctx = await seededCtx({});
  for (let i = 0; i < 4; i++) {
    const { id } = saveOffer(ctx.db, offerBase({ sourceId: `g${i}`, url: `https://x.example/g${i}`, company: `Société ${i}`, location: `Ville ${i}`, description: 'Montage vidéo avec Premiere Pro et InDesign.' }));
    ctx.db.prepare('UPDATE job_offers SET score_breakdown = ? WHERE id = ?').run(JSON.stringify({ metier: { score: 90 } }), id);
  }
  const w = await boot(ctx);
  try {
    const listed = (p) => /<b>[^<]*InDesign<\/b>/.test(p);
    assert.ok(listed(await w.get('/analytics')));
    assert.deepEqual(loadManual(w.db).skills, [], 'l’affichage n’ajoute rien');
    const label = /name="label" value="([^"]*InDesign[^"]*)"/.exec(await w.get('/analytics'))[1];
    const r = await w.post('/profile/ajouter/skill', { label, retour: 'analyse' });
    assert.match(loc(r), /^\/analytics\?msg=.*ajoutée à votre profil.*#competences$/);
    assert.deepEqual(loadManual(w.db).skills, [label]);
    assert.ok(!listed(await w.get('/analytics')), 'elle n’est plus présentée comme absente');
    assert.match(await w.get('/improvements'), /id="ameliorations"/, 'l’ancienne adresse ouvre les compétences demandées');
    assert.match(await w.get('/analytics?vue=detail'), /id="competences"/, 'les liens vers l’ancien détail restent bons');
  } finally { w.close(); }
});

test('trier une par une : trois gestes nommés ; « Garder pour plus tard » sort de la pile et s’annule', async () => {
  const ctx = await seededCtx({});
  const a = review(ctx, { title: 'Chargé de communication A', score: 90, description: 'Vos missions :\n- Rédiger la lettre interne\n- Animer le site' });
  review(ctx, { title: 'Chargé de communication B', score: 70, sourceId: 'b', url: 'https://x.example/b' });
  const w = await boot(ctx);
  const kept = () => w.db.prepare('SELECT kept_at, status FROM applications WHERE job_id = ?').get(a);
  try {
    const page = await w.get('/swipe');
    for (const t of ['Préparer', 'Plus tard', 'Pas intéressé', 'id="swipe-kept"', 'class="round"']) assert.ok(page.includes(t), t);
    assert.match(page, /<li>Rédiger la lettre interne<\/li>/);
    assert.equal((await w.post(`/swipe/${a}/garder`, {}, false)).status, 403, 'jeton obligatoire');
    assert.match(loc(await w.post(`/swipe/${a}/garder`)), /Gardée pour plus tard/);
    assert.ok(kept().kept_at);
    assert.equal(kept().status, 'REVIEW', 'ni préparée, ni écartée');
    assert.doesNotMatch(await w.get('/swipe'), /communication A/);
    await w.post(`/swipe/${a}/annuler`);
    assert.equal(kept().kept_at, null);
    assert.match(await w.get('/swipe'), /communication A/);
  } finally { w.close(); }
});

test('essentiel d’une annonce : ses propres mots, missions d’abord', () => {
  const e = adEssential('Une entreprise.\n\nVos missions :\n- Rédiger\n- Publier\n\nProfil :\n- Bac +3');
  assert.deepEqual(e.items, ['Rédiger', 'Publier']);
  const long = `${'mot '.repeat(200)}fin.`;
  assert.ok(adEssential(long).text.length <= 425 && long.startsWith(adEssential(long).text.slice(0, -1)));
});
