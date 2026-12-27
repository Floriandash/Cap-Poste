import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { seededCtx, offerBase } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { addTask } from '../src/organisation.js';

const start = async (prepare = () => {}) => {
  const ctx = await seededCtx({});
  await prepare(ctx);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const get = async (p) => { const r = await fetch(`${srv.url}${p}`); return { status: r.status, text: await r.text() }; };
  return { ctx, srv, get };
};
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString();
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u;

test('accueil : quatre blocs, chaque information une seule fois, entretiens et tâches dans une liste triée par date', async () => {
  const { srv, get } = await start((ctx) => {
    const app = (n, status, extra = '') => {
      const id = saveOffer(ctx.db, offerBase({ sourceId: n, title: `Poste ${n}`, company: n, url: `https://x.example/${n}` })).id;
      ctx.db.prepare(`UPDATE applications SET status = ?, applied_at = ? ${extra} WHERE job_id = ?`).run(status, day(-3), id);
      return id;
    };
    const loin = app('Lointaine', 'INTERVIEW'); app('Sansdate', 'INTERVIEW');
    ctx.db.prepare('UPDATE applications SET interview_at = ? WHERE job_id = ?').run(`${day(6).slice(0, 10)}T10:00`, loin);
    addTask(ctx.db, { title: 'Tache proche', dueOn: day(2).slice(0, 10) });
    addTask(ctx.db, { title: 'Tache en retard', dueOn: day(-2).slice(0, 10) });
  });
  try {
    const { text } = await get('/');
    const main = text.slice(text.indexOf('home-head'));
    const titles = [...main.matchAll(/<h2[^>]*>(.*?)<\/h2>/g)].map((m) => m[1]);
    assert.deepEqual(titles.filter((t) => !/version disponible/.test(t)), ['À regarder en premier', 'À faire', 'À venir']);
    const at = ['Tache en retard', 'Entretien · Sansdate', 'Tache proche', 'Entretien · Lointaine'].map((x) => main.indexOf(x));
    assert.ok(at.every((x) => x > 0), String(at));
    assert.deepEqual([...at].sort((a, b) => a - b), at, 'du plus urgent au plus lointain');
    assert.match(main, /class="card goal"/, 'la carte objectif reste');
    const stats = await fetch(`${srv.url}/?stats=mois`, { redirect: 'manual' });
    assert.match(stats.headers.get('location'), /^\/analytics/, 'les chiffres sont dans Analyse');
    const offres = (await get('/all')).text; const cand = (await get('/candidatures')).text;
    for (const h of ['/add', '/swipe']) assert.ok(offres.includes(`href="${h}"`), h);
    assert.ok(cand.includes('href="/suivi/nouvelle"'));
  } finally { srv.server.close(); }
});

test('Mon profil : CV et lettres sur deux onglets ; LinkedIn est dans le parcours ; toutes les actions restent là', async () => {
  const { srv, get } = await start();
  try {
    const doc = (await get('/documents')).text;
    const lettres = (await get('/documents?onglet=lettres')).text;
    for (const [page, ids] of [[doc, ['cv', 'metiers']], [lettres, ['lettres', 'infos']]]) for (const id of ids) assert.match(page, new RegExp(`id="${id}"`));
    for (const a of ['cv/ajouter', 'profil/reconstruire', 'metiers']) assert.ok(doc.includes(`action="/documents/${a}"`), a);
    for (const a of ['cv/ajouter', 'infos', 'defaut/enregistrer', 'modeles/ajouter', 'modeles/generer']) assert.ok(lettres.includes(`action="/documents/${a}"`), a);
    assert.match(doc, /action="\/documents\/cv\/\d+\/supprimer"[\s\S]*?name="confirme"[^>]*required/, 'la suppression demande toujours une confirmation');
    assert.ok(!doc.includes('action="/documents/linkedin/'));
    assert.ok(doc.includes('<script src="/static/app.js">'), 'un lien vers un modèle replié l’ouvre');
    const prof = (await get('/profile')).text;
    for (const a of ['connecter', 'importer']) assert.ok(prof.includes(`action="/documents/linkedin/${a}"`), a);
    const r = await fetch(`${srv.url}/documents/linkedin/connecter`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.match(r.headers.get('location'), /^\/profile\?.*#linkedin$/, 'retour au bon endroit');
  } finally { srv.server.close(); }
});

test('icônes : aucun emoji dans les pages, aucune icône affichée comme du texte', async () => {
  let id;
  const { srv, get } = await start((ctx) => { id = saveOffer(ctx.db, offerBase({ sourceId: 'ic', title: 'Poste', company: 'Acme', url: 'https://x.example/ic' })).id; addTask(ctx.db, { title: 'Tâche', dueOn: day(0).slice(0, 10) }); });
  try {
    const pages = ['/', '/recherche/historique', '/candidatures?vue=liste', '/candidatures?vue=calendrier', '/candidatures?vue=chronologie', '/candidatures?vue=relances', '/candidatures?vue=statuts', '/suivi', '/organisation', '/organisation?onglet=listes', '/organisation?onglet=planning', '/organisation?onglet=notes', '/organisation?onglet=bilans', '/organisation/modeles', '/documents', '/profile', '/profil-candidature', '/analytics', '/reglages', '/settings', '/comptes', '/alertes', '/agregateurs', '/diagnostic', '/maj', '/aide', '/a-valider', '/reponses', '/swipe', '/add', '/suivi/nouvelle', '/demarrage', '/marche-cache', '/reglages/experimental', `/offer/${id}`, `/offer/${id}?onglet=suivi`, `/offer/${id}?onglet=notes`, `/offer/${id}/apply`];
    for (const p of pages) {
      const r = await get(p);
      assert.equal(r.status, 200, p);
      assert.equal(EMOJI.exec(r.text)?.[0], undefined, p);
      assert.ok(!/\$\{icon\(|&lt;svg|\[object Object\]|>undefined</.test(r.text), p);
    }
  } finally { srv.server.close(); }
  const dir = new URL('../src/web/', import.meta.url).pathname;
  for (const f of fs.readdirSync(dir, { recursive: true }).filter((x) => x.endsWith('.js'))) assert.equal(EMOJI.exec(fs.readFileSync(path.join(dir, f), 'utf8'))?.[0], undefined, `emoji dans src/web/${f}`);
});
