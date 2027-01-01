import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { cspDomainsForTargets, etFiltersForTargets, unfilteredTargets } from '../src/sources/site-filters.js';
import { createEmploiTerritorialSource } from '../src/sources/emploi-territorial.js';
import { createServicePublicSource } from '../src/sources/service-public.js';
import { normalizeSearch, saveLocalSettings, MAX_TARGETS } from '../src/search-config.js';
import { departmentOf } from '../src/util/geo.js';
import { tmpDir } from './helpers.js';

const COM = { id: 'communication', label: 'Chargé de communication', enabled: true, titles: ['chargé de communication'], keywords: ['communication'] };
const BD = { id: 'business-developer', label: 'Business developer (junior)', enabled: true, titles: ['business developer'], keywords: ['développement commercial'] };
const CUSTOM = { id: 'metier-perso-1', label: 'Community manager', enabled: true, titles: ['community manager'], keywords: ['réseaux sociaux'] };
const ET_LIST = fs.readFileSync(new URL('./fixtures/scrape/et-list.html', import.meta.url), 'utf8');
const sleep = async () => {};

test('filtres du site : « Chargé de communication » → domaine Communication (3509) et famille Communication (A6)', () => {
  assert.deepEqual(cspDomainsForTargets([COM]), [3509]);
  assert.deepEqual(etFiltersForTargets([COM]), ['search-fam-metier=A6']);
});

test('métier sans équivalent sur le site : pas de domaine → il faut la liste générale ; « business developer » → développement économique (alias)', () => {
  assert.deepEqual(cspDomainsForTargets([CUSTOM]), []);
  assert.deepEqual(unfilteredTargets([COM, CUSTOM], cspDomainsForTargets).map((t) => t.id), ['metier-perso-1']);
  assert.deepEqual(etFiltersForTargets([BD]), ['search-fam-metier=D3'], 'équivalent public de business developer');
});

test('Emploi-Territorial : la liste est lue AVEC le filtre de métier (pas la liste nationale)', async () => {
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(String(u));
    if (String(u).endsWith('robots.txt')) return { ok: true, status: 200, text: async () => '' };
    return { ok: true, status: 200, text: async () => ET_LIST };
  };
  const config = { search: normalizeSearch({ relevance: 'broad', targets: [COM], sources: { emploiterritorial: { enabled: true, maxDetails: 0 } } }) };
  await createEmploiTerritorialSource(config, { fetchImpl, sleep }).fetch(config.search, {});
  assert.ok(urls.some((u) => u.includes('search-fam-metier=A6')), 'requête filtrée par famille Communication');
  assert.ok(!urls.some((u) => /rechercher(\?page=\d+)?$/.test(u)), 'aucune lecture de la liste nationale');
});

test('Choisir le service public : métier sans domaine → liste générale ajoutée, sans doublon', async () => {
  const urls = [];
  const fetchImpl = async (u) => {
    urls.push(String(u));
    if (String(u).endsWith('robots.txt')) return { ok: true, status: 200, text: async () => '' };
    const card = '<li class="fr-col-12 item"><a href="https://choisirleservicepublic.gouv.fr/offre-emploi/ancienne-reference-2026-1/"><h3 class="fr-card__title">Ancienne offre</h3></a><p class="fr-tag fr-tag--sm">Communication</p><ul><li><span class="sr-only">Localisation : </span>Paris (75)</li></ul><p>En ligne depuis le 01 janvier 2000</p></li>';
    return { ok: true, status: 200, text: async () => `<span class="number">1</span> offres<ul>${card}</ul>` };
  };
  const config = { search: normalizeSearch({ relevance: 'broad', targets: [COM, CUSTOM], sources: { servicepublic: { enabled: true, maxDetails: 0 } } }) };
  await createServicePublicSource(config, { fetchImpl, sleep }).fetch(config.search, {});
  assert.ok(urls.some((u) => u.includes('/filtres/domaine/3509/')), 'domaine Communication lu');
  assert.ok(urls.some((u) => u === 'https://choisirleservicepublic.gouv.fr/nos-offres/'), 'liste générale lue pour le métier sans domaine');
});

test('5 métiers recherchés au maximum : le 6ᵉ activé est refusé avec un message clair', () => {
  const dir = tmpDir();
  const basePath = `${dir}/base.json`;
  const localPath = `${dir}/local.json`;
  const targets = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, label: `Métier ${i}`, enabled: false, titles: [`metier ${i}`], keywords: [] }));
  fs.writeFileSync(basePath, JSON.stringify({ targets }));
  assert.equal(MAX_TARGETS, 5);
  for (let i = 0; i < 5; i++) saveLocalSettings({ basePath, localPath }, { targets: [{ id: `m${i}`, enabled: true }] });
  assert.throws(() => saveLocalSettings({ basePath, localPath }, { targets: [{ id: 'm5', enabled: true }] }), /Cinq métiers recherchés au maximum/);
  saveLocalSettings({ basePath, localPath }, { targets: [{ id: 'm0', enabled: false }] });
  saveLocalSettings({ basePath, localPath }, { targets: [{ id: 'm5', enabled: true }] });
});

test('abréviations de départements des sites : « Alpes-de-Hte-Provence » ne passe plus pour une localisation inconnue', () => {
  assert.equal(departmentOf('Alpes-de-Hte-Provence'), '04');
  assert.equal(departmentOf('Hte-Garonne'), '31');
  assert.equal(departmentOf('Yvelines'), '78');
});
