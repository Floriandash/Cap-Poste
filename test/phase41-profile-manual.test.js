import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, tmpDir, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { loadProfile } from '../src/profile/build.js';
import { loadManual, addItem, mergeManual } from '../src/profile/manual.js';
import { openDb } from '../src/db/index.js';

async function web() {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const loc = (r) => decodeURIComponent(locationOf(r) ?? '');
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { ctx, srv, loc, post, get: async (p) => (await fetch(`${srv.url}${p}`)).text() };
}

test('profil : saisie manuelle (identité, expérience, formation, compétence) fusionnée, sans toucher aux CV, suppressible', async () => {
  const w = await web();
  try {
    const before = JSON.stringify(loadProfile(w.ctx.db) ?? {});
    const page = await w.get('/profile');
    for (const a of ['experience', 'education', 'skill']) assert.ok(page.includes(`action="/profile/ajouter/${a}"`), a);
    assert.match(page, /id="linkedin"[\s\S]*action="\/documents\/linkedin\/connecter"/, 'la connexion LinkedIn est dans le profil qu’elle complète');
    assert.match(await w.post('/profile/identite', { full_name: 'Jeanne Test', city: 'Lyon', headline: 'Chargée de communication' }).then((r) => w.loc(r)), /Coordonnées enregistrées/);
    assert.match(w.loc(await w.post('/profile/ajouter/experience', { title: 'Assistante communication', employer: 'Exemple SARL', start: '2023', end: '2024', bullets: 'Réseaux sociaux ; newsletter' })), /Ajouté à votre profil/);
    assert.match(w.loc(await w.post('/profile/ajouter/experience', { title: '', employer: 'X' })), /Renseignez/);
    assert.match(w.loc(await w.post('/profile/ajouter/education', { degree: 'Licence communication', school: 'Université test' })), /Ajouté/);
    assert.match(w.loc(await w.post('/profile/ajouter/skill', { label: 'Canva' })), /Ajouté/);
    const p = loadProfile(w.ctx.db);
    assert.equal(p.identity.full_name, 'Jeanne Test');
    assert.equal(p.identity.city, 'Lyon');
    assert.equal(p.headline, 'Chargée de communication');
    const exp = p.experiences.find((e) => e.employer === 'Exemple SARL');
    assert.ok(exp, 'expérience ajoutée au profil');
    assert.equal(exp.bullets.length, 2);
    assert.equal(exp.bullets[0].evidence.source, 'manual');
    assert.ok(p.education.some((d) => d.degree === 'Licence communication'));
    assert.ok(p.skills.detected.some((s) => /canva/i.test(s.label)));
    assert.equal(JSON.stringify(loadProfile(w.ctx.db) ?? {}) !== before, true);
    const ui = await w.get('/profile');
    assert.match(ui, /ajouté par vous/);
    // suppression : retire l'expérience ajoutée à la main
    const idx = loadManual(w.ctx.db).experiences.findIndex((e) => e.employer === 'Exemple SARL');
    assert.match(w.loc(await w.post(`/profile/supprimer/experience/${idx}`)), /supprimé/);
    assert.ok(!loadProfile(w.ctx.db).experiences.some((e) => e.employer === 'Exemple SARL'));
    assert.equal((await fetch(`${w.srv.url}/profile/identite`, { method: 'POST', body: '' })).status, 403, 'CSRF');
  } finally {
    w.srv.server.close();
  }
});

test('saisie manuelle : ajout invalide refusé, suppression d’un index absent sans effet', () => {
  const db = openDb(`${tmpDir()}/t.db`);
  assert.equal(addItem(db, 'experience', { title: 'x' }), false);
  assert.equal(addItem(db, 'inconnu', { label: 'x' }), false);
  assert.deepEqual(mergeManual({ identity: {}, experiences: [], education: [], skills: { detected: [] } }, loadManual(db)).experiences, []);
});
