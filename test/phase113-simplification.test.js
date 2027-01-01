import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import * as V from '../src/web/views.js';

const get = async (srv, p) => (await fetch(`${srv.url}${p}`)).text();

test('Réglages : cartes avec picto (Ma recherche, Mes documents, Connexions), le système en liste, sans perdre une seule page', async () => {
  const ctx = await seededCtx({});
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  try {
    const hub = await get(srv, '/reglages');
    const sections = [...hub.matchAll(/<section class="setgroup" id="(\w+)"><h2>([^<]+)<\/h2>/g)].map((m) => [m[1], m[2]]);
    assert.deepEqual(sections, [['recherche', 'Ma recherche'], ['documents', 'Mes documents'], ['connexions', 'Connexions'], ['avance', 'Système et maintenance'], ['effacer', 'Effacer']]);
    assert.match(hub, /<section class="setgroup" id="avance"><h2>Système et maintenance<\/h2>/, 'tout reste affiché, rien de replié');
    assert.ok(!hub.slice(hub.indexOf('<main')).includes('<details'), 'aucune rubrique repliée');
    const at = (id) => hub.indexOf(`id="${id}"`);
    const where = (href) => { const i = hub.indexOf(`href="${href}"`, at('recherche')); assert.ok(i > 0, `${href} présent`); return ['recherche', 'documents', 'connexions', 'avance', 'effacer'].filter((id) => at(id) < i).pop(); };
    for (const h of ['/settings', '/planification', '/agregateurs', '/reglages/suivi', '/a-valider']) assert.equal(where(h), 'recherche', h);
    for (const h of ['/documents', '/profile', '/profil-candidature']) assert.equal(where(h), 'documents', h);
    for (const h of ['/ia', '/comptes']) assert.equal(where(h), 'connexions', h);
    for (const h of ['/diagnostic', '/maj', '/logs', '/configuration', '/reglages/affichage']) assert.equal(where(h), 'avance', h);
    assert.equal(where('/reglages/effacer'), 'effacer', 'l’effacement est à part, en dernier');
    assert.match(hub, /5 par jour, mode essai/, 'état des envois visible');
    // chaque page déplacée répond toujours (la page IA, qui exige des moteurs détectés, est couverte par phase24/25/58)
    for (const p of ['/diagnostic', '/configuration', '/maj', '/documents', '/comptes', '/agregateurs', '/settings']) {
      const r = await fetch(`${srv.url}${p}`);
      assert.equal(r.status, 200, p);
    }
  } finally {
    srv.server.close();
  }
});

test('Découpe par domaine : les vues déplacées restent accessibles depuis views.js (aucun appel existant cassé)', () => {
  for (const name of ['aiPage', 'diagnosticPage', 'configurationPage', 'updatePage', 'reglagesPage', 'layout']) assert.equal(typeof V[name], 'function', name);
  for (const f of ['routes-ia.js', 'routes-maintenance.js', 'views-ia.js', 'views-maintenance.js']) assert.ok(fs.existsSync(`src/web/${f}`), f);
  const server = fs.readFileSync('src/web/server.js', 'utf8');
  assert.ok(!server.includes("app.get('/ia'"), 'les routes IA ne sont plus dans server.js');
  assert.ok(!server.includes("app.get('/diagnostic'"), 'les routes de diagnostic ne sont plus dans server.js');
});

test('README réduit : installation sans nom de branche, parcours en bref, le détail dans docs/ (liens valides)', () => {
  const md = fs.readFileSync('README.md', 'utf8');
  assert.ok(md.split('\n').length < 220, 'README court');
  assert.match(md, /git clone https:\/\/github\.com\/Floriandash\/cap-poste "\$HOME\/Cap-Poste"/, 'installation par commande');
  assert.match(md, /node "\$HOME\/Cap-Poste\/src\/launcher\/uninstall\.js"/, 'désinstallation par commande');
  assert.ok(!md.includes('archive/refs/heads'), 'plus de ZIP');
  for (const f of ['Cap Poste.command', 'Cap Poste.bat', 'Cap Poste.sh']) assert.ok(md.includes(f) && fs.existsSync(f), f);
  assert.match(md, /## Le parcours : du lien à l'envoi/);
  assert.match(md, /10 minutes plus tard/);
  for (const [, link] of md.matchAll(/\]\(((?:docs\/)?[A-Z][\w-]*\.md)\)/g)) assert.ok(fs.existsSync(link), `lien ${link}`);
  const guide = fs.readFileSync('docs/GUIDE-COMPLET.md', 'utf8');
  for (const h of ['## 6. Intelligence artificielle', '## 9. Recherche et ciblage', '## Configuration (`.env`)', '## Limites connues', '## Dépannage']) assert.ok(guide.includes(h), h);
  assert.match(guide, /AUTO_APPLY n'envoie plus rien/, 'la documentation suit le nouveau comportement');
});
