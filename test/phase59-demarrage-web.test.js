import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeCtx, seededCtx, locationOf } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { onboardingState, onboardingDone, markerFile } from '../src/onboarding.js';

async function web(ctx) {
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  return { srv, post, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), loc: (r) => decodeURIComponent(locationOf(r) ?? '') };
}

test('démarrage web : profil construit → étapes cochées, essentiel prêt, assistant non imposé', async () => {
  const ctx = await seededCtx();
  const st = onboardingState(ctx);
  const by = Object.fromEntries(st.steps.map((s) => [s.id, s]));
  assert.equal(by.cv.done, true);
  assert.equal(by.profile.done, true);
  assert.equal(st.first, false, 'un profil existe : pas un premier lancement');
  const w = await web(ctx);
  try {
    assert.doesNotMatch(await w.get('/'), /Ouvrir l'assistant de démarrage/);
    const page = await w.get('/demarrage');
    assert.match(page, /<li class="done"><div class="t"><b>Ajouter votre CV/);
    assert.match(page, /Modifier/);
  } finally {
    w.srv.server.close();
  }
});

test('démarrage du serveur : port déjà pris → port suivant ; port imposé occupé → message clair (plus de plantage)', async () => {
  const net = await import('node:net');
  const blocker = net.createServer();
  await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
  const taken = blocker.address().port;
  const ctx = makeCtx();
  ctx.config.port = taken;
  const a = await startServer(ctx, { hooks: {} });
  try {
    assert.ok(a.port > taken && a.port < taken + 20, 'port suivant utilisé');
    assert.match(a.url, new RegExp(`:${a.port}$`));
  } finally {
    a.server.close();
  }
  await assert.rejects(startServer(ctx, { port: taken, hooks: {} }), /déjà utilisé/);
  blocker.close();
});

test('navigation : 6 entrées principales, l’accueil par le logo (les documents sont dans Profil), plus de menu déroulant ; réglages et outils regroupés dans le hub Réglages', async () => {
  const w = await web(makeCtx());
  try {
    const page = await w.get('/');
    const main = page.slice(page.indexOf('<nav class="tiles"'), page.indexOf('</nav>'));
    assert.ok(!main.includes('<details'), 'aucun menu déroulant');
    assert.equal((main.match(/<a /g) ?? []).length, 6, 'barre principale épurée');
    assert.ok(page.includes('<a class="brand" href="/"'), 'le logo ouvre l’accueil');
    for (const h of ['/candidatures"', '/organisation"', '/all"', '/profile"', '/analytics"', '/reglages"']) assert.ok(main.includes(`href="${h}`), h);
    assert.ok(!main.includes('href="/recherche"'), 'la page Recherche n’est plus dans le menu : tout se fait depuis le tableau de bord');
    const hub = await w.get('/reglages');
    for (const h of ['/settings', '/ia', '/comptes', '/agregateurs', '/diagnostic', '/maj', '/logs', '/configuration', '/aide']) assert.ok(hub.includes(`href="${h}"`), `${h} dans le hub Réglages`);
    for (const h of ['/diagnostic', '/maj', '/configuration', '/ia']) assert.ok(!main.includes(`href="${h}"`), `${h} hors de la barre principale`);
    const diag = await w.get('/diagnostic');
    assert.match(diag, /<a href="\/reglages" class="on" aria-current="page"/);
  } finally {
    w.srv.server.close();
  }
});
