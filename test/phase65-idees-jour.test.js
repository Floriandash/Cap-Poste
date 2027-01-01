import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { dailySummary } from '../src/dashboard.js';

test('résumé du jour : compte ce qu’il faut faire, sans requête (vue synthétique)', () => {
  const view = {
    stats: { newToday: 7 },
    today: [{}, {}],
    pending: { toSend: [{}], interviews: [{}, {}, {}], followUps: [] },
    waiting: 4,
  };
  assert.deepEqual(dailySummary(view), { found: 7, toHandle: 2, toSend: 1, interviews: 3, followUps: 0, waiting: 4 });
  assert.deepEqual(dailySummary({}), { found: 0, toHandle: 0, toSend: 0, interviews: 0, followUps: 0, waiting: 0 }, 'vue vide : zéro partout');
});

test('raccourcis clavier : script à nonce sur le tableau de bord et la liste, aucun script ailleurs', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    for (const p of ['/', '/all']) {
      const r = await fetch(`${srv.url}${p}`);
      const csp = r.headers.get('content-security-policy');
      const nonce = /script-src 'nonce-([^']+)'/.exec(csp)?.[1];
      assert.ok(nonce, `${p} : nonce dans la CSP`);
      const body = await r.text();
      assert.ok(body.includes(`<script nonce="${nonce}">`), `${p} : script avec le même nonce`);
      assert.match(body, /e\.key==='j'/);
      assert.match(body, /e\.key==='\?'/);
      const handler = body.slice(body.indexOf('<script nonce'));
      assert.ok(!/e\.key==='(a|A|y|s|p)'/.test(handler), 'aucune touche ne lance d’action (pas d’approbation ni d’envoi)');
    }
    const other = await fetch(`${srv.url}/comptes`);
    assert.ok(!(await other.text()).includes('e.key==='), 'pas de script sur les autres pages');
    assert.ok(!(other.headers.get('content-security-policy') ?? '').includes('script-src'), 'CSP sans script ailleurs');
  } finally {
    srv.server.close();
  }
});

test('installation bureau : manifest autonome, icône, lien dans chaque page, CSP autorise le manifest', async () => {
  const srv = await startServer(makeCtx(), { port: 0, hooks: defaultHooks() });
  try {
    const m = await fetch(`${srv.url}/manifest.webmanifest`);
    assert.match(m.headers.get('content-type'), /manifest\+json/);
    const json = await m.json();
    assert.equal(json.display, 'standalone');
    assert.equal(json.start_url, '/');
    assert.equal(json.icons[0].src, '/icon.svg');
    const icon = await fetch(`${srv.url}/icon.svg`);
    assert.match(icon.headers.get('content-type'), /image\/svg\+xml/);
    const page = await (await fetch(`${srv.url}/comptes`)).text();
    assert.match(page, /<link rel="manifest" href="\/manifest\.webmanifest">/);
    const csp = (await fetch(`${srv.url}/comptes`)).headers.get('content-security-policy');
    assert.match(csp, /manifest-src 'self'/);
  } finally {
    srv.server.close();
  }
});
