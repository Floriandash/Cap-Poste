import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeCtx, makeCvPdf, FAKE_CV_LINES, locationOf } from './helpers.js';
import { addResumeFile, ensureProfile } from '../src/documents/library.js';
import { loadProfile } from '../src/profile/build.js';
import { localSuggestions } from '../src/profile/suggest.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { onboardingState } from '../src/onboarding.js';

// CV inventés : de petites différences de présentation suffisaient à faire refuser tout le fichier.
const LINES = ['Camille Exemple', 'Chargée de communication', 'camille@example.org', 'Expériences professionnelles', 'Chargée de communication - Société Alpha', '2022 - 2024', '• Rédaction de contenus pour le site', 'Assistante marketing - Société Beta', '2021 - 2022', 'Formation', 'Master Communication 2021'];
const pdf = async (ctx, lines) => {
  const f = path.join(ctx.dir, 'x.pdf');
  await makeCvPdf(f, lines);
  return fs.readFileSync(f);
};

// Présentation reconnue (« employeur et dates », puis poste) mais une expérience sans puce.
const SANS_PUCE = ['Camille Exemple', 'Chargée de communication', 'camille@example.org', 'Expériences professionnelles', 'Société Alpha 2022 - 2024', 'Chargée de communication', '• Rédaction de contenus pour le site', 'Société Beta 2021 - 2022', 'Assistante marketing', 'Formation', 'Master Communication 2021'];

test('CV avec une expérience sans puce : les deux expériences sont reprises, et c’est signalé', async () => {
  const ctx = makeCtx({});
  const r = await addResumeFile(ctx, { filename: 'mon-cv.pdf', data: await pdf(ctx, SANS_PUCE) });
  assert.equal(r.partial, true);
  assert.match(r.warnings.join(' '), /lu en partie/);
  assert.deepEqual(loadProfile(ctx.db).experiences.map((e) => [e.employer, e.title]), [['Société Alpha', 'Chargée de communication'], ['Société Beta', 'Assistante marketing']]);
});

test('présentation non reconnue : un profil quand même, sans expérience devinée, et des métiers proposés', async () => {
  const ctx = makeCtx({});
  await addResumeFile(ctx, { filename: 'mon-cv.pdf', data: await pdf(ctx, LINES) });
  const p = loadProfile(ctx.db);
  assert.deepEqual(p.experiences, []);
  assert.ok(localSuggestions(p, {}).some((x) => x.label === 'Chargée de communication'));
});

test('CV complet : lecture entière, sans mention « en partie »', async () => {
  const ctx = makeCtx({});
  const r = await addResumeFile(ctx, { filename: 'cv.pdf', data: await pdf(ctx, FAKE_CV_LINES) });
  assert.equal(r.partial, false);
});

test('PDF sans texte (image) : message qui dit quoi faire, et non « Ajoutez d’abord un CV »', async () => {
  const ctx = makeCtx({});
  await assert.rejects(addResumeFile(ctx, { filename: 'scan.pdf', data: await pdf(ctx, ['']) }), /pas de texte lisible/);
});

test('CV déjà enregistré mais sans profil : « Proposer des métiers » le construit au lieu de réclamer un CV', async () => {
  const ctx = makeCtx({});
  fs.mkdirSync(ctx.config.cvDir, { recursive: true });
  fs.writeFileSync(path.join(ctx.config.cvDir, 'ancien.pdf'), await pdf(ctx, LINES));
  assert.equal(loadProfile(ctx.db), null);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const r = await fetch(`${srv.url}/settings/metiers/suggerer`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken }) });
    assert.doesNotMatch(decodeURIComponent(locationOf(r)), /Ajoutez d/);
    assert.ok(loadProfile(ctx.db));
    assert.ok(await ensureProfile(ctx));
    const page = await (await fetch(`${srv.url}/documents?onglet=lettres`)).text();
    const carte = page.indexOf('id="deposer"');
    assert.ok(carte > 0, 'dépôt de la lettre Word visible');
    assert.ok(carte < page.indexOf('id="defaut"'), 'avant les blocs repliés');
  } finally { srv.server.closeAllConnections(); srv.server.close(); }
});

test('guide du début : l’IA est proposée en premier, fortement recommandée sans être obligatoire', async () => {
  const ctx = makeCtx({});
  const [first] = onboardingState(ctx).steps;
  assert.deepEqual([first.id, first.recommended, first.required], ['ai', true, false]);
  assert.match(first.detail, /fortement recommandé/);
  await addResumeFile(ctx, { filename: 'mon-cv.pdf', data: await pdf(ctx, LINES) });
  assert.match(onboardingState(ctx).steps.find((s) => s.id === 'profile').detail, /lu en partie/);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  try {
    const page = await (await fetch(`${srv.url}/demarrage`)).text();
    assert.ok(page.indexOf('Connecter une intelligence artificielle') < page.indexOf('Ajouter votre CV'));
  } finally { srv.server.closeAllConnections(); srv.server.close(); }
});
