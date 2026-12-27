import test from 'node:test';
import assert from 'node:assert/strict';
import { parseListPage, refOf, createServicePublicSource } from '../src/sources/service-public.js';
import { normalizeSearch } from '../src/search-config.js';
import { passesRelevance, stemmed } from '../src/matching/relevance.js';
import { cleanTitle } from '../src/matching/relevance.js';

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const daysAgo = (n) => {
  const d = new Date(Date.now() - n * 86400_000);
  return `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
};

/** Carte de liste au même balisage que le site (lieu avec le département dans <strong>). */
function card({ href, title, place, since }) {
  return `<li class="fr-col-12 item">
  <div class="fr-card fr-card--horizontal"><div class="fr-card__body"><div class="fr-card__content">
    <h3 class="fr-card__title"><a href="${href}" class="is-same-domain">${title}</a></h3>
    <div class="fr-card__start"><ul class="fr-tags-group"><li><p class="fr-tag ">Communication</p></li></ul></div>
    <ul class="fr-card__desc">
      <li class="fr-icon-map-pin-2-line fr-icon--sm"><span class="sr-only">Localisation : </span>${place}</li>
      <li class="fr-icon-file-line fr-icon--sm"><span class="sr-only">Fonction publique : </span>Fonction publique territoriale</li>
      <li class="fr-icon-user-line fr-icon--sm"><span class="sr-only">Employeur : </span>Ville test</li>
      <li class="fr-icon-calendar-line fr-icon--sm">En ligne depuis le ${since}</li>
    </ul>
  </div></div></div>
</li>`;
}
const page = (...cards) => `<html><body><span class="number">${cards.length}</span> offres${cards.join('\n')}</body></html>`;
const OFFER = (ref, slug) => `https://choisirleservicepublic.gouv.fr/offre-emploi/${slug}-reference-${ref}/`;

test('référence : le tiret bas fait partie de la référence (MEF_…, MINT_…)', () => {
  assert.equal(refOf('https://choisirleservicepublic.gouv.fr/offre-emploi/chargee-de-communication-community-manager-hf-reference-MEF_2026-33161/'), 'MEF_2026-33161');
  assert.equal(refOf('https://choisirleservicepublic.gouv.fr/offre-emploi/cheffe-de-cabinet-reference-MINT_BA060ATA-127457/'), 'MINT_BA060ATA-127457');
  assert.equal(refOf('https://choisirleservicepublic.gouv.fr/offre-emploi/technicien-reference-2026-2439771/'), '2026-2439771', 'les références classiques ne changent pas');
});

test('liste : aucune offre n’a d’identifiant vide, même sans référence reconnue (sinon elles se suppriment entre elles)', () => {
  const html = page(
    card({ href: OFFER('MEF_2026-33161', 'chargee-de-communication-a'), title: 'Chargé(e) de communication A', place: 'Paris <strong>(75)</strong>', since: daysAgo(1) }),
    card({ href: 'https://choisirleservicepublic.gouv.fr/offre-emploi/offre-sans-reference/', title: 'Chargé de communication B', place: 'Paris <strong>(75)</strong>', since: daysAgo(1) }),
    card({ href: 'https://choisirleservicepublic.gouv.fr/offre-emploi/offre-autre/', title: 'Chargé de communication C', place: 'Paris <strong>(75)</strong>', since: daysAgo(1) }),
  );
  const { offers } = parseListPage(html);
  assert.equal(offers.length, 3);
  for (const o of offers) assert.ok(o.sourceId, `identifiant manquant pour ${o.title}`);
  assert.equal(new Set(offers.map((o) => o.sourceId)).size, 3, 'trois identifiants distincts');
  assert.equal(offers[0].sourceId, 'MEF_2026-33161');
  assert.equal(offers[1].sourceId, 'https://choisirleservicepublic.gouv.fr/offre-emploi/offre-sans-reference/');
});

test('ciblage : la forme inclusive « Chargé.e », « Chargé·e », « Chef.fe » est reconnue, le libellé affiché ne change pas', () => {
  const search = normalizeSearch({
    targets: [{ id: 'communication', label: 'Chargé de communication', enabled: true, titles: ['chargé de communication', 'chargée de communication'], keywords: ['chargé de communication'] }],
    location: { departments: [] },
  });
  for (const title of ['Chargé.e de communication des Programmes Européens', 'Chargé·e de communication', 'CHARGÉ·E DE COMMUNICATION F/H', 'Chargé.é de communication', 'Chargé(e) de communication F/H', 'Chargée de communication']) {
    assert.equal(passesRelevance({ title, description: '' }, search).ok, true, `doit être retenue : ${title}`);
  }
  assert.equal(passesRelevance({ title: 'Directeur de la communication H/F', description: '' }, search).ok, false, 'un autre métier reste écarté');
  assert.equal(cleanTitle('Chargé.e de communication'), 'Chargé.e de communication', 'affichage (cleanTitle) inchangé');
  assert.match(stemmed('Chargé.e de communication'), / charg de communication /);
});

test('lecture de la liste : Paris et Hauts-de-Seine retenus, sans référence ni tiret bas perdus, autres départements écartés', async () => {
  const BASE = 'https://choisirleservicepublic.gouv.fr';
  const listPage1 = page(
    card({ href: OFFER('MEF_2026-33161', 'chargee-de-communication-community-manager-hf'), title: 'Chargé(e) de communication community manager H/F', place: 'Paris <strong>(75)</strong>', since: daysAgo(2) }),
    card({ href: OFFER('MINT_BA075ACB-127535', 'charge-e-de-communication-des-programmes-europeens'), title: 'Chargé.e de communication des Programmes Européens', place: 'Paris <strong>(75)</strong>', since: daysAgo(3) }),
    card({ href: `${BASE}/offre-emploi/chargee-de-communication-sans-reference/`, title: 'Chargé de communication (sans référence)', place: 'Hauts-de-Seine <strong>(92)</strong>', since: daysAgo(4) }),
    card({ href: OFFER('2026-2439771', 'chargee-de-communication-95'), title: 'Chargé de communication', place: 'Val d’Oise <strong>(95)</strong>', since: daysAgo(4) }),
    card({ href: OFFER('2026-2439772', 'chargee-de-communication-37'), title: 'Chargé de communication', place: 'Indre et Loire <strong>(37)</strong>', since: daysAgo(5) }),
  );
  const pages = { [`${BASE}/nos-offres/filtres/domaine/3509/`]: listPage1, [`${BASE}/nos-offres/filtres/domaine/3509/page/2/`]: page() };
  const fetchImpl = async (url) => {
    const u = String(url);
    if (u.endsWith('/robots.txt')) return { ok: true, status: 200, text: async () => 'User-agent: *\nDisallow: /wp-admin/\n' };
    const body = pages[u];
    return body === undefined ? { ok: false, status: 404, text: async () => '' } : { ok: true, status: 200, text: async () => body };
  };
  const search = normalizeSearch({
    targets: [{ id: 'communication', label: 'Chargé de communication', enabled: true, titles: ['chargé de communication', 'chargée de communication'], keywords: ['chargé de communication'] }],
    location: { home: 'Suresnes', maxDistanceKm: 25, departments: ['75', '92'], includeRemote: true, unknownLocation: 'keep' },
    sources: { servicepublic: { enabled: true, domains: [3509], maxDetails: 0 } },
  });
  const config = { search };
  const src = createServicePublicSource(config, { fetchImpl, sleep: async () => {}, delayMs: 0 });
  const offers = await src.fetch(search, {});
  const titles = offers.map((o) => o.title).sort();
  assert.deepEqual(titles, ['Chargé de communication (sans référence)', 'Chargé.e de communication des Programmes Européens', 'Chargé(e) de communication community manager H/F'].sort());
  assert.ok(offers.every((o) => o.sourceId), 'chaque offre retenue a un identifiant');
});
