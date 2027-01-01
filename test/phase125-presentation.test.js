import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import * as V from '../src/web/views.js';
import { scoreBadge, moreMenu, pager } from '../src/web/ui.js';
import { dateFr, momentFr } from '../src/util/date.js';
import { calendarView } from '../src/web/views-suivi.js';
import { simpleParser } from 'mailparser';

const boot = async (n, patch = () => ({})) => {
  const ctx = makeCtx();
  const ids = Array.from({ length: n }, (_, i) => saveOffer(ctx.db, offerBase({ title: `Chargé de communication ${i}`, url: `https://ex.test/${i}`, sourceId: `S${i}`, company: `Société ${i}`, publishedAt: new Date().toISOString(), ...patch(i) })).id);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  return { ctx, ids, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), close: () => srv.server.close() };
};

test('cartes d’offres : une seule règle de mise en page « .job » par largeur, le Centre IA a la sienne', () => {
  const wide = V.CSS.replace(/@media[^{]*\{(?:[^{}]*\{[^{}]*\})*[^{}]*\}/g, '');
  const cols = [...wide.matchAll(/(?:^|[}\s])\.job\{([^}]*)\}/g)].map((m) => m[1].match(/grid-template-columns:([^;]+)/)?.[1]).filter(Boolean);
  assert.ok(cols.length && cols.every((c) => c.startsWith('56px')), `la pastille garde une colonne étroite : ${cols.join(' | ')}`);
  assert.match(V.CSS, /\.ai-pick\{/);
});

test('pastille de score : anneau proportionnel, offre pas encore notée neutre', () => {
  assert.match(String(scoreBadge(91)), /class="score good" style="--p:91"/);
  assert.match(String(scoreBadge(65)), /score mid/);
  assert.match(String(scoreBadge(0)), /score low/);
  assert.match(String(scoreBadge(null)), /class="score none" title="Pas encore notée">–/);
});

test('menu « … » et pages : rien d’affiché quand il n’y a rien à montrer', () => {
  assert.equal(moreMenu(['', null, undefined]), '');
  assert.equal(pager({ page: 1, pages: 1, href: () => '' }), '');
  const p = String(pager({ page: 2, pages: 3, href: (n) => `/all?page=${n}` }));
  assert.match(p, /page=1/); assert.match(p, /page=3/); assert.match(p, /Page 2 sur 3/);
});

test('dates : en français, sans décalage de jour ; une heure saisie reste telle quelle', () => {
  const y = new Date().getFullYear(); // l'année n'est écrite que pour les autres années
  assert.equal(dateFr(`${y}-12-03T23:59:00Z`), '3 décembre');
  assert.equal(dateFr(`${y}-08-01`), '1 août');
  assert.equal(dateFr(`${y - 1}-08-01`), `1 août ${y - 1}`);
  assert.equal(dateFr(null), '');
  assert.equal(momentFr(`${y}-12-03T14:30`), '3 décembre à 14 h 30');
  assert.equal(momentFr(`${y}-12-03`), '3 décembre');
});

test('Toutes les offres : titre d’abord, cent par page, aucune offre perdue, filtres gardés d’une page à l’autre', async () => {
  const w = await boot(260);
  try {
    const seen = new Set();
    for (const n of [1, 2, 3]) {
      const page = await w.get(`/all?periode=30j&page=${n}`);
      const cards = [...page.matchAll(/class="offer-row[^"]*"[\s\S]*?href="\/offer\/(\d+)/g)].map((m) => m[1]);
      cards.forEach((x) => seen.add(x));
      assert.equal(cards.length, n < 3 ? 100 : 60);
      assert.match(page, /À regarder <small>260</);
    }
    assert.equal(seen.size, 260);
    const first = await w.get('/all?periode=30j');
    const main = first.slice(first.indexOf('<main'));
    assert.ok(main.indexOf('<h1>') < main.indexOf('/offres/nettoyer'), 'l’entretien de la liste vient après les offres');
    assert.match(first, /href="\/all\?tri=recentes&amp;periode=30j&amp;page=2"/);
    assert.match(await w.get('/all?page=999'), /Page 3 sur 3/, 'page hors limites : la dernière');
    assert.match(await w.get('/all?status=OFFER'), /Aucune offre/);
  } finally { w.close(); }
});

test('liste des offres : un seul bouton principal sur la page', async () => {
  const w = await boot(3);
  try {
    const page = await w.get('/all');
    assert.equal((page.match(/class="offer-row/g) ?? []).length, 3);
    assert.equal((page.slice(page.indexOf('<main')).match(/class="(?:btn )?primary"/g) ?? []).length, 1, 'le seul bouton principal est celui de l’offre ouverte à droite');
  } finally { w.close(); }
});

test('Liste : 5 cartes par colonne, « Voir les autres » agrandit la colonne demandée', async () => {
  const w = await boot(18);
  try {
    w.ctx.db.prepare("UPDATE applications SET status = 'REVIEW', kept_at = '2026-10-01', match_score = 80").run();
    const count = (h) => (h.match(/data-col="preparer"[^>]*aria-label/g) ? (h.match(/<article class="kb-card[^>]*data-col="preparer"/g) ?? []).length : -1);
    const page = await w.get('/candidatures?vue=liste');
    assert.equal(count(page), 5);
    assert.match(page, /href="\/candidatures\?vue=liste&amp;col=preparer&amp;n=18#col-preparer">Voir les 13 autres/);
    assert.equal(count(await w.get('/candidatures?vue=liste&col=preparer&n=30')), 18);
  } finally { w.close(); }
});

test('calendrier : « Relancer X » et « à relancer » le même jour ne font qu’une ligne ; liste de jours pour le téléphone', () => {
  const ev = [{ kind: 'tache', date: '2026-12-23', title: 'Relancer Acme', jobId: 1, taskId: 9, company: 'Acme' }, { kind: 'conseil', date: '2026-12-23', title: 'Poste', jobId: 1, company: 'Acme' }, { kind: 'conseil', date: '2026-12-24', title: 'Poste', jobId: 2, company: 'Beta' }];
  const html = String(calendarView({ mode: 'mois', date: '2026-12-23', range: { from: '2026-12-01', to: '2027-01-01', prev: '2026-11-01', next: '2027-01-01' }, events: ev, counts: { conseil: 2, tache: 1 }, types: [], today: '2026-12-23', csrf: 'x' }));
  assert.ok(!html.includes('à relancer : Acme'));
  assert.ok(html.includes('à relancer : Beta'));
  assert.match(html, /class="cal-agenda"/);
});

test('barre du haut : la cloche compte seulement ce qui presse ; la version est en bas de page', async () => {
  const w = await boot(1);
  try {
    w.ctx.db.prepare("INSERT INTO tasks (title, due_on, created_at) VALUES ('En retard', '2020-01-01', '2020-01-01'), ('Du jour', ?, '2020-01-01')").run(new Date().toISOString().slice(0, 10));
    const page = await w.get('/');
    assert.match(page, /<span class="badge">1<\/span>/);
    assert.ok(!page.slice(0, page.indexOf('</header>')).includes('Version '));
    assert.ok(page.slice(page.indexOf('<footer')).includes('Version '));
    const plus = page.match(/<details class="nav-more">[\s\S]*?<\/details>/)[0];
    for (const h of ['/analytics', '/reglages']) assert.ok(plus.includes(`href="${h}"`), h);
  } finally { w.close(); }
});

test('lecture des e-mails HTML : même texte avec le composant corrigé, un message très imbriqué ne bloque rien', async () => {
  const mail = (b) => Buffer.from(`From: a@ex.test\r\nSubject: Test\r\nMIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8\r\n\r\n${b}`);
  assert.match((await simpleParser(mail('<p>Bonjour &eacute;t&eacute;,<br>entretien <b>lundi</b></p>'))).text, /Bonjour été,\nentretien lundi/);
  const t = Date.now();
  await simpleParser(mail(`${'<div>'.repeat(30000)}x`));
  assert.ok(Date.now() - t < 5000);
});
