/** Mon profil réuni, Organisation par échéance, modèles à champs, notifications en deux groupes. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { addTask, getTask, listTemplates, templateFromForm } from '../src/organisation.js';
import { periodFr, planningWeek } from '../src/planning.js';
import { groupNotifications } from '../src/notifications.js';
import { dueFr, groupByDue } from '../src/web/views-organisation.js';
import { profileReadiness, plainWarning } from '../src/web/views-profil.js';

async function boot() {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  return {
    db: ctx.db, close: () => srv.server.close(),
    get: async (p) => (await fetch(srv.url + p)).text(), head: (p) => fetch(srv.url + p, { redirect: 'manual' }),
    post: (p, form = {}) => fetch(srv.url + p, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams([['_csrf', srv.csrfToken], ...(Array.isArray(form) ? form : Object.entries(form))]) }),
  };
}

test('échéances en mots et trois groupes : aujourd’hui avec les retards, cette semaine, plus tard', () => {
  const today = '2026-12-23'; // mercredi
  assert.deepEqual(['2026-12-22', '2026-12-20', today, '2026-12-24', '2026-12-25', '2027-01-12'].map((d) => dueFr(d, today)).slice(0, 5), ['en retard d’un jour', 'en retard de 3 jours', 'aujourd’hui', 'demain', 'vendredi']);
  assert.match(dueFr('2027-01-12', today), /^12 janvier/);
  const ids = (g) => Object.fromEntries(Object.entries(g).map(([k, l]) => [k, l.map((t) => t.due_on)]));
  const tasks = ['2026-12-20', today, '2026-12-27', '2026-12-28', null].map((due_on) => ({ due_on }));
  assert.deepEqual(ids(groupByDue(tasks, today)), { now: ['2026-12-20', today], week: ['2026-12-27'], later: ['2026-12-28', null] });
  assert.deepEqual(ids(groupByDue([{ due_on: '2026-12-28' }], '2026-12-27')).later, ['2026-12-28'], 'le dimanche, lundi est la semaine suivante');
});

test('périodes lisibles ; dans la semaine, les relances se comptent au lieu de s’empiler', async () => {
  assert.match(periodFr('week', '2026-W52'), /^Semaine du 21 décembre( 2026)?$/); // l'année s'ajoute une fois passée
  assert.equal(periodFr('month', '2026-12'), 'Décembre 2026');
  const ctx = await seededCtx({});
  for (const n of [1, 2]) addTask(ctx.db, { title: `Relancer ${n}`, dueOn: '2026-12-22', description: `auto:relance:${n}` });
  addTask(ctx.db, { title: 'Appeler', dueOn: '2026-12-22' });
  const day = planningWeek(ctx.db, '2026-12-23').days.find((d) => d.date === '2026-12-22');
  assert.deepEqual(day.tasks.map((t) => t.title), ['Appeler']);
  assert.ok(day.relances >= 1);
});

test('modèle de liste : une ligne par tâche, sans syntaxe à connaître', async () => {
  assert.deepEqual(templateFromForm({ t_0: ' Lire ', t_1: '', i_1: '1', t_2: 'Appeler', i_2: '1', j_2: '7', t_3: 'Relire', j_3: 'abc' }), [{ title: 'Lire' }, { title: 'Appeler', offsetDays: 7, priority: 'high' }, { title: 'Relire' }]);
  const w = await boot();
  try {
    await w.post('/organisation/modeles/enregistrer', { name: 'Après entretien', t_0: 'Remercier', j_0: '1', t_1: '' });
    assert.deepEqual(listTemplates(w.db).find((t) => t.name === 'Après entretien').items, [{ title: 'Remercier', offsetDays: 1 }]);
    assert.match(await w.get('/organisation/modeles'), /value="Remercier"/);
  } finally { w.close(); }
});

test('Organisation : ajouter, modifier, retirer « important », garder la note ; les relances tiennent en une ligne', async () => {
  const w = await boot();
  try {
    const id = addTask(w.db, { title: 'Envoyer le portfolio', dueOn: '2020-01-01', priority: 'high', description: 'https://ex.example/x\nauto:demo' });
    const page = await w.get('/organisation');
    assert.match(page, /<h1>Organisation<\/h1>/);
    assert.match(page, /<h2>À faire<\/h2><span class="meta">1<\/span>/, 'nombre sur la carte À faire');
    assert.match(page, /class="due late">en retard de \d+ jours/);
    assert.ok(!page.replace(/<input type="hidden"[^>]*>/g, '').includes('auto:demo'), 'aucune marque technique affichée');
    // case décochée : seul le champ caché part
    await w.post(`/taches/${id}/modifier`, { title: 'Envoyer mon portfolio', description: getTask(w.db, id).description, due_on: '2026-12-24', priority: 'normal' });
    assert.deepEqual([getTask(w.db, id).title, getTask(w.db, id).priority, getTask(w.db, id).due_on], ['Envoyer mon portfolio', 'normal', '2026-12-24']);
    assert.match(getTask(w.db, id).description, /ex\.example/);
    await w.post(`/taches/${id}/modifier`, [['title', 'Envoyer mon portfolio'], ['priority', 'normal'], ['priority', 'high']]);
    assert.equal(getTask(w.db, id).priority, 'high', 'case cochée');
    for (const [k, t] of [['planning', 'Semaine du'], ['listes', 'Nouvelle liste'], ['notes', 'Noter quelque chose'], ['bilans', 'Qu’est-ce qui a bien marché']]) assert.ok((await w.get(`/organisation?onglet=${k}`)).includes(t), k);
  } finally { w.close(); }
});

test('Mon profil : quatre onglets, un seul titre, plus de « Documents » dans le menu ; anciennes adresses conservées', async () => {
  const w = await boot();
  try {
    for (const p of ['/profile', '/documents', '/documents?onglet=lettres', '/profil-candidature']) {
      const page = await w.get(p);
      assert.match(page, /<h1>Mon profil<\/h1>/, p);
      const nav = page.match(/<nav class="utabs"[\s\S]*?<\/nav>/)[0];
      assert.equal((nav.match(/<a /g) ?? []).length, 4, p);
      assert.equal((nav.match(/aria-current/g) ?? []).length, 1, p);
      assert.match(page, /action="\/documents\/cv\/ajouter"/, 'ajouter un CV depuis chaque onglet');
    }
    assert.equal(locationOf(await w.head('/resume/1')), '/documents/cv/1');
    const prof = await w.get('/profile');
    assert.match(prof, /action="\/profil\/restaurer"[\s\S]*?<button>Restaurer<\/button>/, 'une restauration demande toujours un clic');
    assert.ok(!/action="\/profil\/restaurer"[^>]*>(?:(?!<\/form>)[\s\S])*data-autosubmit/.test(prof));
  } finally { w.close(); }
});

test('profil : ce qui manque est nommé, rien n’est supposé ; remarques en phrases simples', () => {
  const profile = { identity: { email: 'a@ex.test', phone: '', city: 'Lyon' }, experiences: [{}], education: [{}], skills: { detected: [{}] } };
  const r = profileReadiness(profile, {}, 1);
  assert.deepEqual(r.missing, ['votre téléphone', 'votre disponibilité', 'votre mobilité']);
  assert.equal(r.pct, 63);
  assert.deepEqual(profileReadiness(null, {}, 0).pct, 0);
  assert.equal(plainWarning('phrase inconnue'), 'phrase inconnue', 'jamais masquée');
});

test('notifications : une ligne par sujet, l’urgent d’abord, les relances regroupées sans urgence', async () => {
  const n = (kind, k, o = {}) => ({ key: `${kind}:${k}`, kind, href: '/x', text: '', read: false, ...o });
  const g = groupNotifications([n('relance', 1, { who: 'A' }), n('relance', 2, { who: 'B' }), n('repondre', 1, { who: 'C', category: 'INTERVIEW' }), n('repondre', 2, { who: 'D', category: 'INFO_REQUEST' }), n('repondre', 3, { who: 'E', category: 'AUTRE' }), n('tache', 1, { who: 't1' }), n('tache', 2, { who: 't2' }), n('tache', 3, { who: 't3' })]);
  assert.deepEqual(g.now.map((l) => l.title), ['C propose un entretien', 'D demande une information', 'E attend une réponse', '3 tâches à faire']);
  assert.deepEqual(g.later.map((l) => [l.title, l.sub, l.keys.length]), [['2 relances à écrire', 'A, B', 2]]);
  const w = await boot();
  try {
    addTask(w.db, { title: 'Mettre à jour', dueOn: '2020-01-01' });
    const page = await w.get('/notifications');
    assert.match(page, /À faire maintenant/);
    assert.match(page, /Mettre à jour/);
  } finally { w.close(); }
});
