import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { fillPlaceholders, leftoverPlaceholders } from '../src/documents/placeholders.js';
import { userTemplateLetter, validateLetter } from '../src/documents/letter.js';
import { buildApplicationEmail } from '../src/documents/application-email.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { offerReadiness, contactFromText, fetchOfferDetails, ensureOfferReady } from '../src/offer-details.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const DETAIL = (extra = '') => `<html><head><script type="application/ld+json">{"@type":"JobPosting","title":"Chargé de communication","description":"Vous pilotez la communication interne de la direction : intranet, newsletters, événements. Vous travaillez avec la direction des ressources humaines et suivez le budget annuel.","datePosted":"01/10/2026","hiringOrganization":{"name":"Mairie de Test"}}</script></head><body><p>Personne à contacter : Mme Claire Dupont, Directrice des ressources humaines</p><p>Envoyer votre dossier à <a href="mailto:rh@mairie-test.fr">rh@mairie-test.fr</a></p>${extra}</body></html>`;
const fakeFetch = (pages) => async (url) => {
  const u = String(url);
  if (/robots\.txt/.test(u)) return new Response('', { status: 404 });
  return new Response(pages[u] ?? '', { status: pages[u] ? 200 : 404, headers: { 'content-type': 'text/html; charset=utf-8' } });
};

test('modèle avec des « X » : remplacés par le poste et l’institution, selon le contexte ; les restes sont signalés', () => {
  const v = { poste: 'chargé de communication', entreprise: 'la Mairie de Test' };
  const out = fillPlaceholders('Je candidate au poste de X au sein de X. Offre [intitulé du poste] chez [nom de l’institution].', v);
  assert.equal(out, 'Je candidate au poste de chargé de communication au sein de la Mairie de Test. Offre chargé de communication chez la Mairie de Test.');
  assert.deepEqual(leftoverPlaceholders(out), []);
  assert.deepEqual(leftoverPlaceholders('Bonjour X, voyez [poste] ici'), ['X', '[poste]']);
  assert.deepEqual(leftoverPlaceholders('Louis XIV, taille XL'), []);
});

test('lettre sans IA depuis un modèle contenant des « X » : institution et poste de l’offre, aucun X restant', async () => {
  const ctx = await seededCtx({});
  const style = { enabled: true, template: 'Madame, Monsieur,\n\nJe vous écris au sujet du poste de X au sein de X.\n\nCordialement,', gender: '' };
  const text = userTemplateLetter({ offer: offerBase({ company: 'Mairie de Test', title: 'Chargé de communication H/F' }), profile: ctx.profile, style });
  assert.match(text, /poste de chargé de communication/);
  assert.match(text, /Mairie de Test/);
  assert.deepEqual(leftoverPlaceholders(text), []);
  const issues = validateLetter('Je candidate au poste de X chez Acme.', { offer: offerBase(), profile: ctx.profile });
  assert.ok(issues.some((i) => /emplacement non rempli/.test(i)), 'un emplacement restant est un défaut');
});

test('annonce illisible : aucune rédaction (ni IA ni modèle), message clair ; complète : rédaction normale', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const empty = saveOffer(ctx.db, offerBase({ sourceId: 'e1', description: '' })).id;
  assert.equal(offerReadiness({ description: '', company: 'X' }).ready, false);
  const r = await prepareDocuments(ctx, empty, { force: true });
  assert.equal(r.incomplete, true);
  assert.match(r.message, /Annonce incomplète/);
  assert.equal(A.getApplicationByJob(ctx.db, empty).cover_letter, null, 'aucune lettre inventée');
  await assert.rejects(A.prepareApplication(ctx, empty, { prepareDocuments }), /Annonce incomplète/);
  assert.notEqual(A.getApplicationByJob(ctx.db, empty).status, 'READY', 'la candidature n’avance pas sans lettre');
  const ok = saveOffer(ctx.db, offerBase({ sourceId: 'e2', company: 'Autre Société', title: 'Responsable communication interne' })).id;
  const r2 = await prepareDocuments(ctx, ok, { force: true });
  assert.ok(!r2.incomplete);
  assert.ok(A.getApplicationByJob(ctx.db, ok).cover_letter);
});

test('Choisir le service public : annonce, e-mail, personne à contacter et fonction récupérés ; contact enregistré pour la relance', async () => {
  const ctx = await seededCtx({});
  const url = 'https://choisirleservicepublic.gouv.fr/offre-emploi/charge-de-communication-reference-1/';
  const id = saveOffer(ctx.db, offerBase({ source: 'service-public', sourceId: 'csp1', url, company: 'Non communiqué', description: 'Extrait.', raw: { incomplete: true, snippet: true } })).id;
  assert.equal(offerReadiness(A.getFull(ctx.db, id).offer).ready, false);
  const out = await ensureOfferReady(ctx, id, { getFull: A.getFull, fetchImpl: fakeFetch({ [url]: DETAIL() }) });
  assert.equal(out.ready, true);
  assert.equal(out.fetched, true);
  const full = A.getFull(ctx.db, id);
  assert.match(full.offer.description, /communication interne/);
  assert.equal(full.offer.contact_email, 'rh@mairie-test.fr');
  assert.equal(full.offer.company, 'Mairie de Test');
  assert.deepEqual([full.offer.rawMeta.contactName, full.offer.rawMeta.contactCivility, full.offer.rawMeta.contactRole], ['Claire Dupont', 'Madame', 'Directrice des ressources humaines']);
  const contacts = ctx.db.prepare('SELECT name, email, role FROM contacts WHERE application_id = ?').all(full.app.id);
  assert.deepEqual(contacts, [{ name: 'Claire Dupont', email: 'rh@mairie-test.fr', role: 'Directrice des ressources humaines' }]);
  await fetchOfferDetails(ctx, id, { fetchImpl: fakeFetch({ [url]: DETAIL() }) });
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM contacts WHERE application_id = ?').get(full.app.id).n, 1, 'pas de doublon');
  const down = await ensureOfferReady(ctx, saveOffer(ctx.db, offerBase({ source: 'service-public', sourceId: 'csp2', url: 'https://choisirleservicepublic.gouv.fr/offre-emploi/x-2/', description: '' })).id, { getFull: A.getFull, fetchImpl: fakeFetch({}) });
  assert.equal(down.ready, false);
  assert.match(down.message, /Annonce incomplète/);
});

test('e-mail de candidature : formule d’appel et fonction de la personne quand l’annonce les donne', () => {
  const profile = { identity: { full_name: 'Jeanne Exemple', phone: '06 00', email: 'j@example.test' } };
  const offer = { title: 'Chargé de communication H/F', company: 'Mairie de Test', source: 'service-public' };
  const named = buildApplicationEmail({ offer, profile, contact: { name: 'Claire Dupont', civility: 'Madame', role: 'Directrice des ressources humaines' } }).body;
  assert.match(named, /^À l'attention de Madame Claire Dupont, Directrice des ressources humaines\./);
  assert.match(named, /\nMadame Dupont,\n/);
  const anonymousName = buildApplicationEmail({ offer, profile, contact: { name: 'Claude Martin', civility: '', role: '' } }).body;
  assert.match(anonymousName, /\nMadame, Monsieur,\n/, 'civilité inconnue : formule neutre');
  assert.match(buildApplicationEmail({ offer, profile }).body, /^Madame, Monsieur,/);
  assert.equal(contactFromText('Contact : Direction des ressources humaines'), null);
});

test('page offre : trois blocs, plus de « versions », annonce à compléter bloque la génération, e-mail régénéré', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  const good = saveOffer(ctx.db, offerBase({ sourceId: 'pg1', company: 'Mairie de Test' })).id;
  await prepareDocuments(ctx, good, { force: true });
  const bad = saveOffer(ctx.db, offerBase({ sourceId: 'pg2', description: '', url: 'https://example.test/vide' })).id;
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await get(`/offer/${good}`);
    for (const t of ['id="message"', 'id="lettre"', 'id="email"', 'Message court', 'Lettre de motivation', 'E-mail de candidature', 'Modifier', 'Régénérer']) assert.ok(page.includes(t), t);
    assert.ok(!page.includes('Versions de la lettre'));
    assert.match(page, /href="\/documents\?onglet=lettres#lettres"/);
    assert.match(page, /href="\/ia"/);
    const before = A.getApplicationByJob(ctx.db, good).email_body;
    ctx.db.prepare('UPDATE applications SET email_body = ? WHERE job_id = ?').run('Texte modifié à la main', good);
    const r = await post(`/offer/${good}/generate`, { kind: 'email' });
    assert.equal(r.status, 302);
    const after = A.getApplicationByJob(ctx.db, good).email_body;
    assert.notEqual(after, 'Texte modifié à la main');
    assert.match(after, /^Madame, Monsieur,/);
    assert.ok(before);
    // édition du message court
    const e = await post(`/offer/${good}/edit`, { short_message: 'Mon message court modifié', cover_letter: 'Lettre', email_subject: 'Objet', email_body: 'Corps' });
    assert.equal(e.status, 302);
    assert.equal(A.getApplicationByJob(ctx.db, good).short_message, 'Mon message court modifié');
    assert.match(await get(`/offer/${good}/edit`), /name="short_message"/);
    // annonce vide : carte d'avertissement, génération refusée, aucune lettre
    assert.match(await get(`/offer/${bad}`), /Compléter l'annonce/, 'signalé dès l’onglet L’annonce');
    const badPage = await get(`/offer/${bad}?onglet=candidature`);
    assert.match(badPage, /Annonce à compléter avant de générer/);
    assert.match(badPage, /Génération suspendue/);
    const g = await post(`/offer/${bad}/generate`, { kind: 'full' });
    assert.match(decodeURIComponent(g.headers.get('location')), /Annonce incomplète/);
    assert.equal(A.getApplicationByJob(ctx.db, bad).cover_letter, null);
  } finally { srv.server.close(); }
});
