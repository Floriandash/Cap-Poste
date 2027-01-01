import test from 'node:test';
import assert from 'node:assert/strict';
import { seededCtx, offerBase, withLetterModel } from './helpers.js';
import { saveOffer } from '../src/db/jobs.js';
import * as A from '../src/applications.js';
import { analyzeLocally, getAnalysis, cachedAnalysis, analysisKey, offerTextForAi, sectionsOf } from '../src/analysis/offer-analysis.js';
import { importableItems, syncEvidence, addEvidence, removeEvidence, listEvidence, selectEvidence, EvidenceError } from '../src/evidence/bank.js';
import { prepareDocuments } from '../src/documents/prepare.js';
import { countingLlm } from '../src/metrics.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';

const AD = `Qui sommes-nous ?
La Mairie de Test, commune de 40 000 habitants, renforce son service communication.
Vos missions :
- Animer l'intranet et les newsletters internes
- Organiser les événements internes
- Rédiger les supports de communication
Votre profil :
- Maîtrise de WordPress indispensable
- Canva apprécié
- Anglais serait un plus
Date limite de candidature : 15/01/2027`;

test('analyse par règles : missions, indispensable, souhaité, contexte, date limite, points flous ; rien qui ne soit dans l’annonce', () => {
  const a = analyzeLocally({ title: 'Chargé de communication interne H/F', company: 'Mairie de Test', contract_type: 'CDD', description: AD });
  assert.deepEqual(a.missions, ["Animer l'intranet et les newsletters internes", 'Organiser les événements internes', 'Rédiger les supports de communication']);
  assert.ok(a.mustHave.includes('WordPress'));
  assert.ok(a.niceToHave.includes('Canva'), 'Canva est souhaité, pas indispensable');
  assert.ok(!a.mustHave.includes('Canva'));
  assert.equal(a.deadline, '2027-01-15');
  assert.match(a.context[0], /Mairie de Test/);
  assert.ok(a.unclear.includes('salaire non indiqué'));
  assert.ok(a.unclear.includes('durée du CDD non précisée'));
  for (const m of a.missions) assert.ok(AD.includes(m), `mission tirée du texte : ${m}`);
  assert.equal(a.by, 'regles');
  assert.deepEqual(Object.keys(sectionsOf(AD)).sort(), ['context', 'missions', 'offer', 'other', 'profile']);
});

test('analyse en cache : calculée une fois, recalculée quand l’annonce change', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'an1', description: AD })).id;
  const a1 = cachedAnalysis(ctx.db, id);
  const row1 = ctx.db.prepare('SELECT key, updated_at FROM offer_analysis WHERE job_id = ?').get(id);
  const a2 = cachedAnalysis(ctx.db, id);
  assert.deepEqual(a2, a1);
  assert.equal(ctx.db.prepare('SELECT updated_at FROM offer_analysis WHERE job_id = ?').get(id).updated_at, row1.updated_at, 'servie depuis la base, pas recalculée');
  ctx.db.prepare('UPDATE job_offers SET description = ? WHERE id = ?').run(`${AD}\nVos missions :\n- Piloter le budget communication`, id);
  const a3 = cachedAnalysis(ctx.db, id);
  assert.notEqual(ctx.db.prepare('SELECT key FROM offer_analysis WHERE job_id = ?').get(id).key, row1.key, 'nouvelle empreinte');
  assert.ok(a3.missions.some((m) => /budget/.test(m)), 'le nouveau texte est pris en compte');
  assert.equal(analysisKey({ title: 'a', description: 'b' }), analysisKey({ title: 'a', description: 'b' }));
});

test('complément IA : jamais pour une offre peu prometteuse ; une seule fois pour une offre prometteuse ; ce qui n’est pas dans l’annonce est écarté', async () => {
  const ctx = await seededCtx({});
  let calls = 0;
  ctx.llm = { available: true, availableFor: () => true, json: async () => { calls += 1; return { missions: ['Piloter la marque employeur sur les salons'], mustHave: ['Pilotage de projets spatiaux'], niceToHave: [], context: [], unclear: ['télétravail non évoqué'] }; } };
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'an2', description: `${AD}\nVous participerez aussi à la marque employeur lors de salons.`.repeat(1) })).id;
  ctx.db.prepare('UPDATE applications SET match_score = 30 WHERE job_id = ?').run(id);
  await getAnalysis(ctx, id, { useAi: true });
  assert.equal(calls, 0, 'offre peu prometteuse : aucun appel IA');
  ctx.db.prepare('UPDATE applications SET match_score = 85 WHERE job_id = ?').run(id);
  const a = await getAnalysis(ctx, id, { useAi: true });
  assert.equal(calls, 1);
  assert.equal(a.by, 'regles+ia');
  assert.ok(a.missions.some((m) => /marque employeur/.test(m)), 'élément présent dans l’annonce : gardé');
  assert.ok(!a.mustHave.some((m) => /spatiaux/.test(m)), 'élément absent de l’annonce : écarté');
  await getAnalysis(ctx, id, { useAi: true });
  assert.equal(calls, 1, 'déjà complétée : servie depuis la base');
});

test('texte donné à l’IA : l’analyse puis un court extrait, au lieu d’un long morceau tronqué', () => {
  const long = `${AD}\n${'Texte complémentaire. '.repeat(500)}`;
  const offer = { title: 'Chargé de communication', description: long };
  offer.analysis = analyzeLocally(offer);
  const t = offerTextForAi(offer, 6000);
  assert.match(t, /^MISSIONS CLÉS :/);
  assert.match(t, /INDISPENSABLE :/);
  assert.ok(t.length < 3800, `texte compact (${t.length} caractères)`);
  assert.equal(offerTextForAi({ description: 'court' }, 6000), 'court');
});

test('banque de preuves : import des réalisations chiffrées, des informations et du portfolio ; les saisies ne sont jamais touchées', async () => {
  const items = importableItems({
    profile: { experiences: [{ employer: 'Acme', title: 'Chargée de communication', start: '2021', end: '2024', bullets: [{ id: 'b1', text: 'Refonte de l’intranet pour 800 salariés' }, { id: 'b2', text: 'Veille sectorielle' }] }] },
    info: { highlights: 'Lancement d’une newsletter lue par 3 000 abonnés ; prix interne 2023', avoid: 'mon ancien employeur', availability: 'Immédiate' },
    portfolio: [{ title: 'Site associatif', description: 'WordPress', url: 'https://exemple.test', year: 2022 }],
  });
  assert.deepEqual(items.filter((x) => x.kind === 'realisation').map((x) => x.source), ['cv:CV', 'informations-lettres', 'informations-lettres']);
  assert.ok(!items.some((x) => /Veille sectorielle/.test(x.text)), 'ligne sans chiffre : pas une réalisation chiffrée');
  assert.ok(items.some((x) => x.kind === 'projet' && x.detail.url === 'https://exemple.test'));
  assert.ok(items.some((x) => x.kind === 'preference' && x.detail.avoid));
  const ctx = await seededCtx({});
  const mine = addEvidence(ctx.db, { kind: 'anecdote', text: 'J’ai organisé un séminaire de 120 personnes en 3 semaines', date: '2023' });
  const s1 = syncEvidence(ctx);
  const s2 = syncEvidence(ctx);
  assert.equal(s2.added, 0, 'deuxième mise à jour : rien de nouveau');
  assert.ok(listEvidence(ctx.db).some((e) => e.id === mine), 'saisie conservée');
  assert.ok(s1.added >= 0);
  assert.throws(() => addEvidence(ctx.db, { kind: 'inconnu', text: 'xxxxxxxxxx' }), EvidenceError);
  assert.throws(() => addEvidence(ctx.db, { kind: 'projet', text: 'Mon projet fictif', url: 'javascript:alert(1)' }), /http/);
  removeEvidence(ctx.db, mine);
  assert.ok(!listEvidence(ctx.db, { all: true }).some((e) => e.id === mine), 'une saisie retirée est supprimée');
});

test('sélection : 3 à 5 preuves pour l’offre, les plus pertinentes d’abord, avec la raison ; « à ne pas évoquer » jamais choisi', async () => {
  const ctx = await seededCtx({});
  ctx.db.prepare('DELETE FROM evidence').run();
  addEvidence(ctx.db, { kind: 'realisation', text: 'Refonte du site WordPress de la commune : +35 % de visites', date: '2024' });
  addEvidence(ctx.db, { kind: 'realisation', text: 'Création d’une newsletter interne envoyée à 900 agents', date: '2023' });
  addEvidence(ctx.db, { kind: 'anecdote', text: 'Organisation des vœux du maire pour 400 invités', date: '2022' });
  addEvidence(ctx.db, { kind: 'realisation', text: 'Gestion de la comptabilité fournisseurs pendant 2 ans', date: '2015' });
  addEvidence(ctx.db, { kind: 'preference', text: 'À ne pas évoquer : WordPress chez mon ancien employeur' });
  const a = analyzeLocally({ title: 'Chargé de communication interne', description: AD });
  const sel = selectEvidence(ctx.db, a);
  assert.ok(sel.length >= 3 && sel.length <= 5);
  assert.match(sel[0].reason, /indispensable/, 'la première répond à l’indispensable');
  const wp = sel.find((x) => /WordPress/.test(x.evidence.text) && x.evidence.kind !== 'preference');
  assert.ok(wp && /indispensable : .*WordPress/.test(wp.reason), 'la preuve WordPress est choisie, avec sa raison');
  assert.ok(!sel.some((x) => /comptabilité/.test(x.evidence.text)) || sel.length === 3, 'hors sujet : seulement pour compléter le minimum');
  assert.ok(!sel.some((x) => x.evidence.kind === 'preference'));
  assert.ok(sel.every((x) => x.reason.length > 0));
});

test('génération : les preuves choisies sont enregistrées avec la candidature (ce qui a servi, et pourquoi)', async () => {
  const ctx = await seededCtx({});
  withLetterModel(ctx);
  ctx.llm = countingLlm({ available: false });
  addEvidence(ctx.db, { kind: 'realisation', text: 'Refonte de l’intranet WordPress pour 800 salariés', date: '2024' });
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'an3', description: AD })).id;
  await prepareDocuments(ctx, id, { force: true });
  const used = JSON.parse(A.getApplicationByJob(ctx.db, id).evidence_used);
  assert.ok(used.length >= 1);
  assert.ok(used[0].reason);
  assert.ok(ctx.db.prepare('SELECT 1 FROM offer_analysis WHERE job_id = ?').get(id), 'analyse calculée et gardée');
});

test('pages : analyse et preuves en haut de la fiche offre ; « Mon profil de candidature » : ajouter, retirer', async () => {
  const ctx = await seededCtx({});
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'an4', description: AD })).id;
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks(), search: { runPipeline: async () => ({}) } });
  const get = async (p) => (await fetch(`${srv.url}${p}`)).text();
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const page = await get(`/offer/${id}`);
    assert.match(page, /Ce que l’annonce demande/);
    assert.match(page, /Animer l&#39;intranet|Animer l'intranet/);
    assert.match(page, /date limite : 2027-01-15/);
    assert.match(page, /Réalisations à citer pour cette offre/);
    assert.match(await get('/profil-candidature'), /Mes réalisations/);
    assert.equal((await post('/profil-candidature/ajouter', { kind: 'realisation', text: 'Campagne de recrutement : 45 candidatures en 2 semaines', date: '2024' })).status, 302);
    const e = listEvidence(ctx.db).find((x) => /45 candidatures/.test(x.text));
    assert.ok(e);
    assert.match(await get('/profil-candidature'), /45 candidatures/);
    assert.equal((await post(`/profil-candidature/${e.id}/retirer`)).status, 302);
    assert.ok(!(await get('/profil-candidature')).includes('45 candidatures'));
  } finally { srv.server.close(); }
});

test('maintenance : les preuves saisies sont sauvegardées et restaurées ; l’effacement complet les retire', async () => {
  const { exportBackup, importBackup } = await import('../src/maintenance/backup.js');
  const { eraseAllPersonalData } = await import('../src/maintenance/erase.js');
  const ctx = await seededCtx({});
  addEvidence(ctx.db, { kind: 'motivation', text: 'Travailler pour une collectivité au service des habitants' });
  const id = saveOffer(ctx.db, offerBase({ sourceId: 'an5', description: AD })).id;
  cachedAnalysis(ctx.db, id);
  const zip = exportBackup(ctx.db, ctx.config);
  const other = await seededCtx({});
  importBackup(other.db, other.config, zip);
  assert.ok(listEvidence(other.db).some((e) => /collectivité au service/.test(e.text)), 'preuve restaurée');
  eraseAllPersonalData(ctx.db, ctx.config);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM evidence').get().n, 0);
  assert.equal(ctx.db.prepare('SELECT COUNT(*) n FROM offer_analysis').get().n, 0);
});
