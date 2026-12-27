import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { seededCtx } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { normalizeSearch, targetTitlesOf } from '../src/search-config.js';
import { suggestRelatedTitles } from '../src/profile/suggest.js';

test('un seul champ : les anciens mots-clés sont fusionnés dans les intitulés (sans doublon) et servent de requêtes', () => {
  const s = normalizeSearch({ targets: [{ id: 'communication', label: 'Chargé de communication', titles: ['chargé de communication', 'chef de projet digital'], keywords: ['chargé de communication', 'communication institutionnelle'] }] });
  const [t] = s.targets;
  assert.deepEqual(t.titles, ['chargé de communication', 'chef de projet digital', 'communication institutionnelle']);
  assert.equal(t.keywords, undefined, 'plus de champ mots-clés séparé');
  assert.deepEqual(s.searchKeywords, t.titles, 'les requêtes envoyées aux sites viennent des intitulés');
  assert.deepEqual(targetTitlesOf({ titles: ['A'], keywords: ['a', ' B '] }), ['A', 'B'], 'dédoublonnage et espaces');
});

test('intitulés voisins : l’IA propose, on retire les doublons, les termes trop généraux et ce qui est déjà recherché', async () => {
  const llm = { available: true, json: async () => ({ titles: ['Chef de projet digital', 'chef de projet', 'Chargé de communication', 'Chef de projet événementiel', 'communication', 'Responsable communication'] }) };
  const r = await suggestRelatedTitles({ llm, target: { label: 'Chargé de communication', titles: ['chargé de communication'] } });
  assert.equal(r.by, 'ai');
  assert.deepEqual(r.titles, ['Chef de projet digital', 'Chef de projet événementiel', 'Responsable communication']);
});

test('intitulés voisins : sans IA, rien n’est proposé (aucun ajout automatique)', async () => {
  const r = await suggestRelatedTitles({ llm: { available: false }, target: { label: 'Chargé de communication', titles: [] } });
  assert.deepEqual(r, { titles: [], by: 'none' });
});

async function web() {
  const ctx = await seededCtx({});
  const runPipeline = async () => ({ collected: { inserted: [], rejected: 0, errors: 0, duplicates: 0, found: 0 }, scored: 0, prepared: 0, notified: { sent: 0, candidates: 0 } });
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline } });
  const loc = (r) => decodeURIComponent(r.headers.get('location') ?? '');
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  return { ctx, srv, loc, post, get, close: () => srv.server.close() };
}

test('Réglages : un seul champ d’intitulés ; ajout des intitulés voisins cochés seulement', async () => {
  const w = await web();
  try {
    const page = await w.get('/settings');
    assert.doesNotMatch(page, /name="new_keywords"|_keywords"/, 'plus aucun champ mots-clés');
    assert.match(page, /name="new_titles"/);
    assert.match(w.loc(await w.post('/settings/metiers/ajouter', { new_label: 'Community manager', new_titles: 'community manager\nresponsable réseaux sociaux' })), /Métier « Community manager » ajouté/);
    const cfg = JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8'));
    const added = cfg.targets.find((t) => t.label === 'Community manager');
    assert.deepEqual(added.titles, ['community manager', 'responsable réseaux sociaux']);
    assert.equal(added.keywords, undefined);
    // rien coché : rien n’est ajouté
    assert.match(w.loc(await w.post('/settings/metiers/community-manager/intitules', { 't_community-manager_titles': '' })), /Cochez au moins un intitulé/);
    // coché : ajouté aux intitulés déjà saisis
    assert.match(w.loc(await w.post('/settings/metiers/community-manager/intitules', { 't_community-manager_titles': 'community manager', 'rel_community-manager': 'animateur de communauté' })), /1 intitulé ajouté/);
    const after = JSON.parse(fs.readFileSync(w.ctx.config.searchPaths.localPath, 'utf8')).targets.find((t) => t.id === 'community-manager');
    assert.deepEqual(after.titles, ['community manager', 'animateur de communauté']);
    // sans IA disponible : message clair, rien n’est proposé
    assert.match(w.loc(await w.post('/settings/metiers/communication/intitules-proposes', {})), /Aucun intitulé voisin/);
  } finally {
    w.close();
  }
});
