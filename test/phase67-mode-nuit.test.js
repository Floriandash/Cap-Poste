import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import * as V from '../src/web/views.js';

test('affichage : bouton dans la barre du haut, deux liens (le mode opposé), « Système » jamais proposé', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    const home = await (await fetch(`${srv.url}/`)).text();
    assert.match(home, /<a class="theme-btn theme-to-dark" href="\/theme\/dark"[^>]*><svg[^>]*>.*?<\/svg> Nuit<\/a>/, 'lien vers la nuit');
    assert.match(home, /<a class="theme-btn theme-to-light" href="\/theme\/light"[^>]*><svg[^>]*>.*?<\/svg> Jour<\/a>/, 'lien vers le jour');
    assert.ok(!home.includes('Système'), 'le choix « Système » n’est pas proposé dans le bouton');
    assert.ok(!/<html lang="fr" data-theme=/.test(home), 'sans choix : le navigateur suit l’ordinateur');
    assert.match(home, /<div class="updbar">[\s\S]*theme-btn/, 'dans la barre du haut, avec la version');
    assert.match(home, /<meta name="color-scheme" content="light dark">/);

    const set = await fetch(`${srv.url}/theme/dark`, { redirect: 'manual' });
    assert.equal(set.status, 303);
    assert.ok(/theme=dark/.test(set.headers.get('set-cookie') ?? ''), 'cookie theme=dark posé');

    const dark = await (await fetch(`${srv.url}/comptes`, { headers: { cookie: 'theme=dark' } })).text();
    assert.match(dark, /<html lang="fr" data-theme="dark">/);
    assert.match(dark, /<a class="theme-btn theme-to-light" href="\/theme\/light"/, 'en nuit : le lien vers le jour reste proposé');

    const bad = await fetch(`${srv.url}/theme/bizarre`, { redirect: 'manual' });
    assert.equal(bad.headers.get('set-cookie'), null, 'valeur inconnue : aucun cookie');

    const back = await fetch(`${srv.url}/theme/light`, { redirect: 'manual', headers: { referer: `${srv.url}/comptes` } });
    assert.equal(back.headers.get('location'), '/comptes', 'retour à la page d’origine');

    const hidden = await (await fetch(`${srv.url}/comptes`, { headers: { cookie: 'themebtn=off; theme=light' } })).text();
    assert.ok(!hidden.includes('theme-btn'), 'un seul mode choisi dans Réglages : aucun bouton');
  } finally {
    srv.server.close();
  }
});

test('Réglages : « Affichage » suit l’ordinateur par défaut ; un seul mode masque le bouton', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    const hub = await (await fetch(`${srv.url}/reglages`)).text();
    assert.match(hub, /<a class="hubline" href="\/reglages\/affichage"/, 'ligne « Affichage » dans Réglages');
    assert.ok(!hub.includes('<form method="post" action="/reglages/affichage"'), 'pas de formulaire en première page');
    const page = await (await fetch(`${srv.url}/reglages/affichage`)).text();
    assert.match(page, /<form method="post" action="\/reglages\/affichage"/);
    assert.match(page, /<input type="radio" name="mode" value="auto"\s+checked>/, 'par défaut : suivre l’ordinateur');
    const fixed = await (await fetch(`${srv.url}/reglages/affichage`, { headers: { cookie: 'themebtn=off; theme=dark' } })).text();
    assert.match(fixed, /<input type="radio" name="mode" value="dark"\s+checked>/, 'nuit imposée : coché');

    const csrf = srv.csrfToken;
    const post = (mode) => fetch(`${srv.url}/reglages/affichage`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: csrf, mode }) });
    const dark = await post('dark');
    assert.ok(/theme=dark/.test(dark.headers.get('set-cookie') ?? '') && /themebtn=off/.test(dark.headers.get('set-cookie') ?? ''), 'nuit imposée : bouton masqué');
    const auto = await post('auto');
    assert.ok(/theme=;|theme=; Path|Expires=Thu, 01 Jan 1970/.test(auto.headers.get('set-cookie') ?? ''), 'suivre l’ordinateur : cookie effacé');
    const bad = await post('n-importe-quoi');
    assert.match(decodeURIComponent(bad.headers.get('location') ?? ''), /inconnu/);
  } finally {
    srv.server.close();
  }
});

test('CSS : le bouton montre le mode opposé selon le choix réel (système ou cookie)', () => {
  const css = V.CSS;
  assert.match(css, /@media \(prefers-color-scheme:dark\)\{\.theme-to-dark\{display:none\}/);
  assert.match(css, /:root\[data-theme="dark"\] \.theme-to-dark\{display:none\}/);
  assert.match(css, /:root\[data-theme="light"\] \.theme-to-light\{display:none\}/);
  assert.ok(!/\.theme-btn\{[^}]*display:inline-block/.test(css), 'la règle générale ne réaffiche pas les liens cachés');
});

test('CSS : les variables sombres s’appliquent au choix explicite, et le clair force le jour', () => {
  const css = V.CSS;
  assert.match(css, /@media \(prefers-color-scheme:dark\)\{:root:not\(\[data-theme="light"\]\)\{/);
  assert.match(css, /:root\[data-theme="dark"\]\{--bg:#0a1030/);
});

test('tableau de bord : les six compteurs tiennent sur une seule ligne sur ordinateur', () => {
  assert.match(V.CSS, /\.stats\.slim\{grid-template-columns:repeat\(auto-fit,minmax\(110px,1fr\)\)\}/);
});

test('Toutes les offres et Candidatures se rejoignent d’une page à l’autre par le menu, avec l’entrée courante en évidence', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    for (const [p, active] of [['/all', '/all'], ['/candidatures?vue=statuts', '/candidatures']]) {
      const nav = (await (await fetch(`${srv.url}${p}`)).text()).match(/<nav class="tiles"[\s\S]*?<\/nav>/)[0];
      for (const h of ['/all', '/candidatures']) assert.ok(nav.includes(`<a href="${h}"`), `${p} : lien ${h}`);
      assert.ok(nav.includes(`<a href="${active}" class="on" aria-current="page"`), `${p} : entrée active`);
      assert.equal((nav.match(/aria-current/g) ?? []).length, 1);
    }
  } finally {
    srv.server.close();
  }
});

test('bannière de recherche : fond teinté (pas de blanc en mode sombre), et plus d’invitation inutile', () => {
  assert.ok(!V.CSS.includes('background:#fff8e8'), 'plus de fond clair en dur');
  assert.match(V.CSS, /\.day-banner\.today-todo\{[^}]*color-mix\(in srgb,#c77d00 14%,var\(--card,#fff\)\)/);
});

test('recherche en cours : le détail donne un mot par site, sans barre', async () => {
  const { sourcesDetail } = await import('../src/web/views-search-status.js');
  const t = sourcesDetail({ state: 'running', sources: [
    { name: 'francetravail', state: 'run', progress: { detailsDone: 1, detailsTotal: 3 } },
    { name: 'servicepublic', state: 'ok', found: 2 },
  ] }).toString();
  assert.match(t, /France Travail<\/span><b>annonce 1 sur 3/, 'détail de la source en cours');
  assert.match(t, /Choisir le service public<\/span><b>2<\/b>/, 'détail de la source terminée');
  assert.equal((t.match(/class="bar/g) ?? []).length, 0, 'aucune barre dans le détail : la progression globale est affichée ailleurs');
});
