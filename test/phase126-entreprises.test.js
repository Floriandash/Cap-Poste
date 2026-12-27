import test from 'node:test';
import assert from 'node:assert/strict';
import { makeCtx, seededCtx, offerBase } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import * as C from '../src/companies.js';
import * as A from '../src/applications.js';
import { addContact } from '../src/organisation.js';
import { templateLetter, assembleLetter, validateLetter, mentionsAd, userTemplateLetter } from '../src/documents/letter.js';
import { buildApplicationEmail } from '../src/documents/application-email.js';
import { reviewChecks } from '../src/sending/queue.js';
import { scorePending } from '../src/matching/index.js';
import { requiredSkills } from '../src/matching/heuristics.js';
import { analyzeLocally } from '../src/analysis/offer-analysis.js';
import { wordsReport, readabilityChecks, atsReport } from '../src/documents/ats-view.js';
import { FAKE_CV_LINES } from './helpers.js';

const place = (o = {}) => ({ adresse: '1 RUE DU TEST 92800 SURESNES', code_postal: '92800', libelle_commune: 'SURESNES', commune: '92073', latitude: '48.8845', longitude: '2.2380', etat_administratif: 'A', est_siege: true, tranche_effectif_salarie: '12', ...o });
const firm = (o = {}) => ({
  siren: '123456789', nom_complet: 'AGENCE LUMIERE (AL)', nom_raison_sociale: 'AGENCE LUMIERE', activite_principale: '73.11Z', tranche_effectif_salarie: '12', annee_tranche_effectif_salarie: '2023', etat_administratif: 'A', statut_diffusion: 'O',
  siege: place(), matching_etablissements: [place()],
  dirigeants: [
    { type_dirigeant: 'personne physique', nom: 'EXEMPLE (DUPONT)', prenoms: 'CAMILLE LOU', qualite: 'Président de SAS', annee_de_naissance: '1970' },
    { type_dirigeant: 'personne morale', denomination: 'AUDIT', qualite: 'Commissaire aux comptes titulaire' },
  ], ...o });
const reply = (results, extra = {}) => ({ status: 200, ok: true, json: async () => ({ results, total_results: results.length, page: 1, per_page: 25, total_pages: 1, ...extra }) });
const fakeApi = (fn) => { const calls = []; const f = async (url) => { calls.push(new URL(url)); return fn(new URL(url)); }; f.calls = calls; return f; };
const POLICY = { home: 'Suresnes', maxDistanceKm: 20 };

test('annuaire : seuls le secteur, la taille et la zone partent ; les entreprises hors rayon sont masquées et comptées', async () => {
  const far = firm({ siren: '987654321', nom_raison_sociale: 'LOIN SA', siege: place({ latitude: '43.6', longitude: '3.88' }), matching_etablissements: [] });
  const f = fakeApi(() => reply([firm(), far]));
  const r = await C.searchCompanies({ sectors: ['agences'], policy: POLICY }, { fetchImpl: f });
  assert.deepEqual(r.items.map((c) => c.name), ['Agence Lumiere']);
  assert.equal(r.outside, 1);
  assert.deepEqual([...f.calls[0].searchParams.keys()].sort(), ['activite_principale', 'departement', 'etat_administratif', 'page', 'per_page', 'tranche_effectif_salarie']);
  assert.match(f.calls[0].searchParams.get('departement'), /(^|,)92(,|$)/);
  await assert.rejects(C.searchCompanies({ sectors: [], policy: POLICY }, { fetchImpl: f }), /Cochez/);
  assert.deepEqual(C.departmentsFor({ ...POLICY, departments: ['75'] }), ['75']);
});

test('annuaire : panne, limite et réponse illisible donnent un message clair, jamais une erreur brute', async () => {
  const run = (fetchImpl) => C.searchCompanies({ sectors: ['agences'], policy: POLICY }, { fetchImpl });
  await assert.rejects(run(async () => { throw new Error('ECONNRESET'); }), (e) => e instanceof C.CompaniesError && /ne répond pas/.test(e.message));
  await assert.rejects(run(async () => ({ status: 429, ok: false })), /ralentir/);
  await assert.rejects(run(async () => ({ status: 400, ok: false })), /code 400/);
  await assert.rejects(run(async () => ({ status: 200, ok: true, json: async () => { throw new Error('x'); } })), /illisible/);
});

test('dirigeants : seulement les personnes publiées et utiles, sans date de naissance ; rien si l’entreprise s’y oppose', () => {
  const c = C.toCompany(firm());
  assert.deepEqual(c.leaders, [{ name: 'Camille Exemple', role: 'présidence' }]);
  assert.ok(!JSON.stringify(c).includes('1970'));
  assert.deepEqual(C.leadersOf({ dirigeants: [{ type_dirigeant: 'personne physique', nom: 'X', prenoms: 'Y', qualite: 'Administrateur' }, { type_dirigeant: 'personne physique', nom: 'Z', prenoms: 'W', qualite: 'Président du conseil d’administration' }] }), [{ name: 'W Z', role: 'présidence' }]);
  // une fonction inconnue n'est jamais transformée en « direction »
  for (const q of ['Autre', 'Administrateur', 'Membre du conseil de surveillance', 'Vice-Président du conseil de surveillance', 'Président du conseil de surveillance', 'Contrôleur de gestion', null]) assert.equal(C.roleLabel(q), null, String(q));
  assert.equal(C.roleLabel('Président-directeur général'), 'présidence et direction générale');
  const hidden = C.toCompany(firm({ statut_diffusion: 'P' }));
  assert.deepEqual([hidden.leaders, hidden.address], [[], '']);
  assert.equal(C.toCompany(firm({ dirigeants: [{ type_dirigeant: 'personne physique', nom: 'A', prenoms: 'B', qualite: 'Liquidateur' }] })).closed, true);
});

const spontaneous = (ctx, role = 'Chargé de communication') => C.createSpontaneous(ctx, C.toCompany(firm()), { role });

test('candidature spontanée : données publiques seulement, pas de doublon, pas de score, pas de reproche à une annonce absente', async () => {
  const ctx = await seededCtx();
  const a = spontaneous(ctx);
  assert.equal(spontaneous(ctx).jobId, a.jobId);
  assert.equal(spontaneous(ctx).duplicate, true);
  const { offer } = A.getFull(ctx.db, a.jobId);
  assert.match(offer.description, /aucune annonce n’est publiée/);
  assert.ok(!/Camille/.test(JSON.stringify(offer)), 'aucun nom de personne enregistré sans votre choix');
  assert.ok(!offer.contact_email);
  await scorePending(ctx, { useAi: false });
  await scorePending(ctx, { only: [a.jobId], useAi: false });
  assert.equal(ctx.db.prepare('SELECT match_score FROM job_offers WHERE id=?').get(a.jobId).match_score, null);
  assert.deepEqual(analyzeLocally(offer).unclear, []);
  assert.ok(!requiredSkills(offer).includes('publicite') || /publicit/i.test(offer.title), 'le secteur de l’entreprise n’est pas une compétence demandée');
  assert.throws(() => C.createSpontaneous(ctx, C.toCompany(firm()), { role: ' ' }), /poste/);
});

test('candidature spontanée : lettre et e-mail ne parlent jamais d’une annonce ; la relecture bloque si c’est le cas', async () => {
  const ctx = await seededCtx();
  const { jobId } = spontaneous(ctx);
  const { offer } = A.getFull(ctx.db, jobId);
  for (const mode of ['full', 'short']) {
    const text = assembleLetter(templateLetter({ offer, profile: ctx.profile, mode, gender: 'féminin' }), ctx.profile);
    assert.match(text, /candidature spontanée/);
    assert.equal(mentionsAd(text, offer), false, text);
    assert.ok(!/annonce/i.test(text), text);
  }
  const own = userTemplateLetter({ offer, profile: ctx.profile, style: { template: 'Madame, Monsieur,\n\n{{accroche_offre}}\n\nCordialement,\n{{nom}}', notes: [] } });
  assert.ok(!/annonce/i.test(own), own);
  assert.ok(validateLetter('Madame, Monsieur,\n\nVotre annonce m’intéresse.\n\nCordialement,\nJ', { offer, profile: ctx.profile }).some((i) => /candidature spontanée/.test(i)));
  assert.equal(mentionsAd('Votre annonce', { source: 'test' }), false);
  const mail = buildApplicationEmail({ offer, profile: ctx.profile });
  assert.match(mail.subject, /^Candidature spontanée : /);
  assert.match(mail.body, /candidature spontanée pour un poste de/);
  ctx.db.prepare("UPDATE applications SET status='READY', cover_letter=? WHERE job_id=?").run('Madame, Monsieur,\n\nJe réponds à votre annonce.\n\nCordialement,\nJeanne Exemple', jobId);
  const r = reviewChecks(ctx, jobId);
  assert.ok(r.blocks.some((b) => /parle d’une annonce/.test(b)));
  assert.ok(r.alerts.some((b) => /ne dit pas que c’est une candidature spontanée/.test(b)));
  // un contact que VOUS avez ajouté n'est pas une invention ; un nom inconnu reste bloqué
  C.setRecipient(ctx, jobId, 'rh@exemple.test');
  const body = "À l'attention de Camille Durandal, présidence.\n\nMadame, Monsieur,\n\nCi-joint mon CV.";
  ctx.db.prepare('UPDATE applications SET email_subject=?, email_body=? WHERE job_id=?').run('Candidature spontanée', body, jobId);
  assert.ok(reviewChecks(ctx, jobId).blocks.some((b) => /Durandal/.test(b)));
  addContact(ctx.db, A.getFull(ctx.db, jobId).app.id, { name: 'Camille Durandal', role: 'présidence' });
  assert.ok(!reviewChecks(ctx, jobId).blocks.some((b) => /Durandal/.test(b)));
});

test('adresse du destinataire : saisie par vous, contrôlée, et figée après validation', async () => {
  const ctx = await seededCtx();
  const { jobId } = spontaneous(ctx);
  assert.throws(() => C.setRecipient(ctx, jobId, 'pas-une-adresse'), /valide/);
  C.setRecipient(ctx, jobId, 'rh@exemple.test');
  assert.equal(A.getFull(ctx.db, jobId).offer.contact_email, 'rh@exemple.test');
  ctx.db.prepare("UPDATE applications SET status='APPROVED' WHERE job_id=?").run(jobId);
  assert.throws(() => C.setRecipient(ctx, jobId, 'autre@exemple.test'), /retirez d’abord/);
  assert.equal(A.getFull(ctx.db, jobId).offer.contact_email, 'rh@exemple.test');
});

const CV = FAKE_CV_LINES.join('\n');
test('robot de tri : mots présents, dits autrement, dans le profil ou absents ; rien n’est inventé', async () => {
  const ctx = await seededCtx();
  const offer = offerBase({ title: 'Chargé de communication H/F', description: 'Relations presse, réseaux sociaux, InDesign et Canva.' });
  const w = wordsReport({ offer, text: CV, profile: ctx.profile });
  const by = (s) => w.words.filter((x) => x.state === s).map((x) => x.word.toLowerCase());
  assert.ok(w.words[0].title && w.words[0].state === 'exact', 'Chargée = Chargé');
  assert.ok(by('exact').includes('canva') && by('exact').includes('relations presse'));
  assert.ok(by('absent').includes('indesign'));
  assert.equal(w.found, by('exact').length + by('autre').length);
  const without = wordsReport({ offer, text: 'Chargée de communication', profile: ctx.profile });
  assert.ok(without.words.some((x) => x.word === 'Canva' && x.state === 'profil'));
  const r = atsReport({ resume: { id: 1, text: 'Chargée de communication', a: {} }, offer, profile: ctx.profile, others: [{ id: 1, label: 'A', text: '' }, { id: 2, label: 'B', text: CV }] });
  assert.equal(r.better.id, 2);
});

test('robot de tri : lisibilité (image, coordonnées, colonnes, titres espacés)', () => {
  assert.equal(readabilityChecks('').length, 1);
  assert.equal(readabilityChecks('')[0].ok, false);
  const bad = (t, a) => readabilityChecks(t, a).filter((c) => !c.ok).map((c) => c.text).join('|');
  assert.equal(bad(CV), '');
  assert.match(bad(CV, { layout: 'deux colonnes / visuel' }), /colonnes/);
  assert.match(bad(CV.replace('jeanne.exemple@example.org', '')), /e-mail/);
  assert.match(bad(`${CV}\nE X P E R I E N C E S`), /espacées/);
});

test('pages : aucun appel réseau sans demande, parcours complet, aucun nouveau menu, aucun envoi', async () => {
  const ctx = await seededCtx();
  const api = fakeApi((u) => reply(u.searchParams.get('q') === 'introuvable' ? [] : [firm()]));
  ctx.companiesDeps = { fetchImpl: api };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const get = async (p) => { const r = await fetch(`${srv.url}${p}`); return { status: r.status, text: await r.text() }; };
  try {
    const first = await get('/marche-cache');
    assert.equal(first.status, 200);
    assert.equal(api.calls.length, 0);
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await get('/organisation')).text)[1];
    const post = (p, body) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: srv.url }, body: new URLSearchParams({ _csrf: csrf, ...body }) });
    assert.match((await get('/marche-cache?go=1&poste=Community+manager')).text, /Cochez au moins un secteur/);
    const list = await get('/marche-cache?go=1&secteur=agences&poste=Community+manager');
    assert.match(list.text, /Agence Lumiere/);
    const nav = /<nav[\s\S]*?<\/nav>/.exec(list.text)[0];
    assert.ok(!/marche-cache/.test(nav), 'pas de nouvelle entrée de menu');
    const made = await post('/marche-cache/preparer', { siren: '123456789', poste: 'Community manager' });
    const id = Number(/\/offer\/(\d+)/.exec(made.headers.get('location'))[1]);
    const fiche = await get(`/offer/${id}`);
    assert.match(fiche.text, /candidature spontanée/i);
    assert.ok(!/Détail du score|Détail de la priorité|Offre très récente/.test(fiche.text));
    assert.match((await get('/marche-cache?go=1&secteur=agences')).text, /Ouvrir le dossier/);
    const who = await get(`/offer/${id}/interlocuteur`);
    assert.match(who.text, /Camille Exemple/);
    await post(`/offer/${id}/interlocuteur/contact`, { name: 'Camille Exemple', role: 'présidence' });
    assert.match((await get(`/offer/${id}/interlocuteur`)).text, /dans vos contacts/);
    await post(`/offer/${id}/interlocuteur/adresse`, { email: 'rh@exemple.test' });
    assert.equal(A.getFull(ctx.db, id).offer.contact_email, 'rh@exemple.test');
    assert.match((await get(`/offer/${id}/ats`)).text, /pas d’annonce/);
    const ad = saveOffer(ctx.db, offerBase({ company: 'Agence Lumiere' })).id;
    const before = api.calls.length;
    assert.match((await get(`/offer/${ad}/interlocuteur`)).text, /Chercher dans l’annuaire officiel/);
    assert.equal(api.calls.length, before);
    assert.match((await get(`/offer/${ad}/interlocuteur?chercher=1`)).text, /C’est elle/);
    await post(`/offer/${ad}/interlocuteur/entreprise`, { siren: '123456789' });
    assert.match((await get(`/offer/${ad}/interlocuteur`)).text, /Personnes publiées/);
    assert.match((await get(`/offer/${ad}/ats`)).text, /mots? de l’annonce sur/);
    assert.match((await get('/resume/1')).text, /Ce que lit le robot de tri/);
    assert.match((await post('/marche-cache/preparer', { siren: 'abc', poste: 'x' })).headers.get('location'), /err=/);
    assert.equal((await get('/offer/99999/ats')).status, 404);
    assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM send_queue').get().n, 0);
  } finally { srv.server.close(); }
});
