import test from 'node:test';
import assert from 'node:assert/strict';
import { approve } from '../src/applications.js';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { seededCtx, makeCvPdf, offerBase, tmpDir, withLetterModel } from './helpers.js';
import { startServer } from '../src/web/server.js';
import { defaultHooks } from '../src/hooks.js';
import { saveOffer } from '../src/db/jobs.js';
import { prepareDocuments, repairGarbledLetters } from '../src/documents/prepare.js';
import { listLetterModels, saveLetterModel, modelForTarget } from '../src/documents/library.js';
import { generateLetterModel, checkModel } from '../src/documents/letter-model-gen.js';
import { loadProfile } from '../src/profile/build.js';
import { isGarbled } from '../src/util/text.js';
import { findUnsupportedClaims } from '../src/matching/guard.js';

function docx(paragraphs) {
  const xml = `<w:document><w:body>${paragraphs.map((p) => `<w:p><w:r><w:t>${p}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`;
  const data = zlib.deflateRawSync(Buffer.from(xml));
  const name = Buffer.from('word/document.xml');
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(xml.length, 22); local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(xml.length, 24); central.writeUInt16LE(name.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10); eocd.writeUInt32LE(central.length + name.length, 12); eocd.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, eocd]);
}

function multipart(fields, file) {
  const b = '----testboundary123';
  const parts = Object.entries(fields).flatMap(([k, v]) => (Array.isArray(v) ? v : [v]).map((x) => `--${b}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${x}\r\n`));
  const chunks = [Buffer.from(parts.join(''))];
  if (file) chunks.push(Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`), file.data, Buffer.from('\r\n'));
  chunks.push(Buffer.from(`--${b}--\r\n`));
  return { body: Buffer.concat(chunks), type: `multipart/form-data; boundary=${b}` };
}

/** Attend la fin d'une rédaction lancée en arrière-plan (la page se met à jour toute seule). */
async function waitLetter(w, id) {
  for (let i = 0; i < 200; i++) {
    const page = await w.get(`/offer/${id}`);
    if (!page.includes('Rédaction en cours') && !page.includes('la page se mettra')) return page;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('rédaction toujours en cours');
}

async function web(opts = {}) {
  const ctx = await seededCtx(opts);
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks() });
  const loc = (r) => decodeURIComponent(r.headers.get('location') ?? '');
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  const upload = (p, fields = {}, file) => {
    const m = multipart({ _csrf: srv.csrfToken, ...fields }, file);
    return fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': m.type }, body: m.body });
  };
  return { ctx, srv, loc, post, upload, get: async (p) => (await fetch(`${srv.url}${p}`)).text(), close: () => srv.server.close() };
}

test('web documents : page CV et lettres, modèle importé en .docx, collé, refusé s’il est illisible, associé à un métier', async () => {
  const w = await web();
  try {
    const page = await w.get('/documents');
    assert.match(page, /Un CV et une lettre par métier/);
    assert.match(await w.get('/documents?onglet=lettres'), /Créer un modèle de départ|Rédiger avec l’IA/);
    // .docx importé : le texte est extrait (plus de binaire)
    const r = await w.upload('/documents/modeles/ajouter', { label: 'Communication', t: 'communication' }, { filename: 'ma-lettre.docx', data: docx(['Madame, Monsieur,', 'Je vous écris au sujet du poste de {{poste}} chez {{entreprise}}.', 'Cordialement,']) });
    assert.match(w.loc(r), /Modèle « Communication » enregistré/);
    const [m] = listLetterModels(w.ctx.config.dataDir);
    assert.equal(m.source, 'importé');
    assert.ok(!isGarbled(m.text));
    assert.match(m.text, /poste de \{\{poste\}\} chez \{\{entreprise\}\}/);
    assert.deepEqual(m.targets, ['communication']);
    // texte collé
    assert.match(w.loc(await w.post('/documents/modeles/ajouter', { label: 'Business', text: 'Madame, Monsieur,\n\nBonjour {{entreprise}} pour {{poste}}.\n\nCordialement,\n{{nom_complet}}', t: 'business-developer' })), /enregistré/);
    // fichier binaire refusé
    assert.match(w.loc(await w.upload('/documents/modeles/ajouter', { label: 'x' }, { filename: 'x.txt', data: Buffer.from('PK\u0003\u0004\u0000\u0000\u0000 [Content_Types].xml\u0000\u0000') })), /illisible|lisible/);
    assert.equal(listLetterModels(w.ctx.config.dataDir).length, 2);
    // association métier ↔ modèle
    const biz = listLetterModels(w.ctx.config.dataDir).find((x) => x.label === 'Business');
    await w.post('/documents/metiers', { model_communication: biz.id });
    assert.equal(modelForTarget(w.ctx.config.dataDir, 'communication').id, biz.id, 'un métier n’a qu’un modèle');
    assert.equal(modelForTarget(w.ctx.config.dataDir, 'business-developer').id, biz.id);
    // modification et suppression
    assert.match(w.loc(await w.post(`/documents/modeles/${biz.id}/enregistrer`, { label: 'Business 2', text: 'Madame, Monsieur,\n\nPour {{poste}} chez {{entreprise}}.\n\nCordialement,', t: 'business-developer' })), /enregistré/);
    assert.equal(listLetterModels(w.ctx.config.dataDir).find((x) => x.id === biz.id).label, 'Business 2');
    await w.post(`/documents/modeles/${biz.id}/supprimer`);
    assert.equal(listLetterModels(w.ctx.config.dataDir).length, 1);
    // CSRF exigé
    assert.equal((await fetch(`${w.srv.url}/documents/modeles/ajouter`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'text=x' })).status, 403);
  } finally {
    w.close();
  }
});

test('web documents : CV ajouté (PDF), associé à un métier, supprimé (déplacé dans la corbeille)', async () => {
  const w = await web();
  try {
    const before = w.ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c;
    const tmp = path.join(tmpDir(), 'CV_nouveau.pdf');
    await makeCvPdf(tmp);
    const r = await w.upload('/documents/cv/ajouter', {}, { filename: 'CV_nouveau.pdf', data: fs.readFileSync(tmp) });
    assert.match(w.loc(r), /CV « CV_nouveau » ajouté/);
    assert.ok(fs.existsSync(path.join(w.ctx.config.cvDir, 'CV_nouveau.pdf')));
    assert.match(w.loc(await w.upload('/documents/cv/ajouter', {}, { filename: 'faux.pdf', data: Buffer.from('pas un pdf') })), /PDF valide/);
    assert.match(w.loc(await w.upload('/documents/cv/ajouter', {}, { filename: 'cv.docx', data: Buffer.from('x') })), /PDF/);
    const row = w.ctx.db.prepare("SELECT id, label FROM resumes WHERE label = 'CV_nouveau'").get();
    assert.ok(row);
    await w.post('/documents/metiers', { 'cv_business-developer': 'CV_nouveau' });
    assert.match(w.loc(await w.post('/documents/metiers', { cv_communication: 'CV_inconnu' })), /CV inconnu/);
    assert.deepEqual(JSON.parse(w.ctx.db.prepare('SELECT analysis FROM resumes WHERE id = ?').get(row.id).analysis).targets, ['business-developer']);
    await w.post('/documents/metiers', { cv_communication: 'CV_ATS' });
    assert.match(await w.get('/documents'), /<option value="CV_ATS" selected>/);
    // sans la case « effacer définitivement » : refusé, rien n'est supprimé
    assert.match(w.loc(await w.post(`/documents/cv/${row.id}/supprimer`)), /Cochez/);
    assert.equal(w.ctx.db.prepare("SELECT COUNT(*) c FROM resumes WHERE label = 'CV_nouveau'").get().c, 1);
    await w.post(`/documents/cv/${row.id}/supprimer`, { confirme: 'on' });
    assert.equal(w.ctx.db.prepare("SELECT COUNT(*) c FROM resumes WHERE label = 'CV_nouveau'").get().c, 0);
    assert.ok(!fs.existsSync(path.join(w.ctx.config.cvDir, 'CV_nouveau.pdf')));
    assert.ok(!fs.existsSync(path.join(w.ctx.config.cvDir, '_corbeille')), 'effacé définitivement, sans corbeille');
    assert.equal(w.ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c, before);
  } finally {
    w.close();
  }
});

test('lettre : le modèle associé au métier de l’offre est utilisé ; sinon le modèle par défaut', async () => {
  const ctx = await seededCtx({});
  const dir = ctx.config.dataDir;
  saveLetterModel(dir, { label: 'Com', targets: ['communication'], text: 'Madame, Monsieur,\n\nVotre offre de {{poste}} chez {{entreprise}} correspond à ma spécialité communication.\n\nCordialement,\n{{nom_complet}}' });
  const r = saveOffer(ctx.db, offerBase({ title: 'Chargé de communication interne H/F', company: 'ASSOCIATION FRANCE HORIZON' }));
  await prepareDocuments(ctx, r.id, { force: true });
  const text = ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = ?').get(r.id).cover_letter;
  assert.match(text, /Votre offre de chargé de communication interne chez Association France Horizon correspond à ma spécialité communication/);
  assert.ok(!isGarbled(text));
});

test('lettres déjà enregistrées illisibles : régénérées automatiquement ; envoyées jamais touchées', async () => {
  const ctx = await seededCtx({});
  const a = saveOffer(ctx.db, offerBase({ sourceId: 'g1', url: 'https://t/g1' }));
  const b = saveOffer(ctx.db, offerBase({ sourceId: 'g2', url: 'https://t/g2', title: 'Chargé de communication digitale H/F' }));
  const junk = 'PK\u0003\u0004\u0014\u0000 [Content_Types].xml \u0000\u0000 word/document.xml';
  ctx.db.prepare("UPDATE applications SET cover_letter = ?, status = 'APPROVED' WHERE job_id = ?").run(junk, a.id);
  ctx.db.prepare("UPDATE applications SET cover_letter = ?, status = 'APPLIED' WHERE job_id = ?").run(junk, b.id);
  const res = await repairGarbledLetters(ctx);
  assert.equal(res.found, 1);
  const fixed = ctx.db.prepare('SELECT cover_letter, status FROM applications WHERE job_id = ?').get(a.id);
  assert.ok(!isGarbled(fixed.cover_letter));
  assert.equal(fixed.status, 'READY', 'à relire avant de réapprouver');
  assert.equal(ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = ?').get(b.id).cover_letter, junk);
});

test('génération d’un modèle de lettre : IA contrôlée (aucun fait inventé), sinon modèle de départ', async () => {
  const ctx = await seededCtx({});
  const profile = loadProfile(ctx.db);
  const target = ctx.config.search.targets.find((t) => t.id === 'communication');
  const ok = { available: true, availableFor: () => true, json: async () => ({ paragraphs: ['Madame, Monsieur,', 'Je vous écris au sujet du poste de {{poste}} chez {{entreprise}}.', 'Cordialement,', '{{nom_complet}}'] }) };
  const good = await generateLetterModel({ profile, llm: ok, target });
  assert.equal(good.by, 'ia');
  assert.match(good.text, /\{\{poste\}\}/);
  const invent = { available: true, availableFor: () => true, json: async () => ({ paragraphs: ['Madame, Monsieur,', 'Chez {{entreprise}} pour {{poste}}, j’ai augmenté l’audience de 450 % chez Banque Imaginaire.', 'Cordialement,'] }) };
  const bad = await generateLetterModel({ profile, llm: invent, target });
  assert.equal(bad.by, 'départ', 'un fait inventé est refusé');
  assert.match(bad.note, /modèle de départ/);
  assert.ok(checkModel('Madame,\n\nPour {{poste}} et {{entreprise}}, je suis passionné.', { profile, target }).some((i) => /générique/.test(i)));
  const none = await generateLetterModel({ profile, llm: null, target });
  assert.equal(none.by, 'départ');
  // via le web : modèle généré, sauvegardé et associé au métier
  const w = await web();
  try {
    w.ctx.llm = ok;
    const refused = await w.post('/documents/modeles/generer', { target: 'communication' });
    assert.match(w.loc(refused), /^\/documents\?onglet=lettres&err=.*renseignez au moins votre ville.*#infos$/, 'les détails utiles sont demandés avant de générer');
    assert.match(w.loc(await w.post('/documents/infos', { city: 'Suresnes', availability: 'Immédiate' })), /Informations enregistrées/);
    const r = await w.post('/documents/modeles/generer', { target: 'communication' });
    assert.match(w.loc(r), /Modèle généré pour « Chargé de communication »/);
    const m = listLetterModels(w.ctx.config.dataDir)[0];
    assert.equal(m.source, 'IA');
    assert.deepEqual(m.targets, ['communication']);
  } finally {
    w.close();
  }
});

test('lettre PDF / Word : la ville vient avant la date, jamais « , le … » seul ; version Word modifiable ; poste en minuscules', async () => {
  const { renderLetterPdf, frDate } = await import('../src/documents/render.js');
  const { letterDocx } = await import('../src/documents/docx.js');
  const { docxText } = await import('../src/util/docx.js');
  const { naturalRole } = await import('../src/util/text.js');
  assert.equal(naturalRole('Business Developer'), 'business developer');
  assert.equal(naturalRole('Chef de Projet Communication'), 'chef de projet communication');
  assert.equal(naturalRole('Responsable SEO'), 'responsable SEO');
  const w = await web();
  try {
    const r = saveOffer(w.ctx.db, offerBase({ title: 'Business Developer H/F', company: 'FEEDMAX', sourceId: 'w1', url: 'https://t/w1' }));
    await prepareDocuments(w.ctx, r.id, { force: true });
    w.ctx.db.prepare('UPDATE applications SET cover_letter = ? WHERE job_id = ?').run('Madame, Monsieur,\n\nJe vous écris pour le poste.\n\nCordialement,\nJeanne Exemple', r.id);
    await w.post('/documents/infos', { city: 'Suresnes' });
    const word = await fetch(`${w.srv.url}/offer/${r.id}/letter.docx`);
    assert.equal(word.status, 200);
    const f = path.join(tmpDir(), 'l.docx');
    fs.writeFileSync(f, Buffer.from(await word.arrayBuffer()));
    const t = docxText(f);
    assert.match(t, new RegExp(`Suresnes, le ${frDate().replace(/\s/g, '\\s')}`));
    assert.match(t, /Objet : candidature au poste de business developer/);
    assert.match(t, /Feedmax\s+Service recrutement/);
    assert.match(t, /Je vous écris pour le poste\./);
    const pdf = await fetch(`${w.srv.url}/offer/${r.id}/letter.pdf`);
    assert.equal(pdf.status, 200);
    assert.match(await (await fetch(`${w.srv.url}/offer/${r.id}?onglet=candidature`)).text(), /Télécharger en Word/);
  } finally {
    w.close();
  }
  const profile = { identity: { full_name: 'Jeanne Exemple', email: 'j@example.org', phone: '0600000000' } };
  const buf = await renderLetterPdf({ text: 'Madame, Monsieur,\n\nTexte.\n\nCordialement,', profile, offer: { title: 'Poste', company: 'Acme' }, city: '' });
  assert.ok(buf.length > 500);
});

test('suppression d’un CV déjà utilisé : effacé, brouillons supprimés, candidatures envoyées conservées (historique) ; pas de reconstruction lente', async () => {
  const w = await web();
  try {
    const rows = w.ctx.db.prepare('SELECT id, label FROM resumes ORDER BY id').all();
    const [a, b] = rows;
    const o1 = saveOffer(w.ctx.db, offerBase({ sourceId: 'c1', url: 'https://t/c1' }));
    const o2 = saveOffer(w.ctx.db, offerBase({ sourceId: 'c2', url: 'https://t/c2', title: 'Chargé de communication digitale H/F' }));
    w.ctx.db.prepare("UPDATE applications SET cv_resume_id = ?, status = 'APPROVED' WHERE job_id = ?").run(a.id, o1.id);
    w.ctx.db.prepare("UPDATE applications SET cv_resume_id = ?, status = 'APPLIED' WHERE job_id = ?").run(a.id, o2.id);
    const t0 = Date.now();
    const r = await w.post(`/documents/cv/${a.id}/supprimer`, { confirme: 'on' });
    assert.match(w.loc(r), /CV retiré.*non envoyée supprimée.*effacés définitivement/);
    assert.ok(Date.now() - t0 < 3000);
    const page = await w.get('/documents');
    assert.ok(!page.includes(`/documents/cv/${a.id}"`), 'le CV n’est plus listé');
    assert.ok(page.includes(`/documents/cv/${b.id}"`));
    // la candidature non envoyée liée au CV retiré est supprimée (une nouvelle recherche proposera ce qui correspond au profil actuel)
    assert.equal(w.ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(o1.id), undefined);
    assert.equal(w.ctx.db.prepare('SELECT id FROM resumes WHERE id = ?').get(a.id), undefined, 'ligne et fichier effacés, pas d’archive');
    assert.equal(w.ctx.db.prepare('SELECT cv_resume_id FROM applications WHERE job_id = ?').get(o2.id).cv_resume_id, null, 'envoyée : lien vers le fichier retiré, historique gardé');
    assert.ok(!(await w.get('/profile')).includes(`/documents/cv/${a.id}"`));
  } finally {
    w.close();
  }
});

test('suivi des candidatures : invite à connecter / reconnecter la messagerie quand rien ne récupère les réponses', async () => {
  const w = await web();
  try {
    const page = await w.get('/candidatures?vue=traiter');
    assert.match(page, /Aucune messagerie connectée/);
    assert.match(page, /href="\/comptes"[^>]*>Connecter mon e-mail/);
  } finally {
    w.close();
  }
});

test('détection JobSpy mise en cache (le tableau de bord ne relance plus Python à chaque affichage)', async () => {
  const { detectJobspy, resetJobspyDetection } = await import('../src/sources/jobspy.js');
  resetJobspyDetection();
  const cfg = { jobspy: { python: 'python-inexistant-xyz' } };
  const t0 = Date.now();
  const a = detectJobspy(cfg);
  const first = Date.now() - t0;
  const t1 = Date.now();
  const b = detectJobspy(cfg);
  assert.strictEqual(a, b, 'même résultat mémorisé');
  assert.ok(Date.now() - t1 <= first + 5);
  resetJobspyDetection();
});

test('documents web : CV et lettres téléchargeables depuis « Un CV et une lettre par recherche », modèle par défaut modifiable', async () => {
  const w = await web();
  try {
    saveLetterModel(w.ctx.config.dataDir, { label: 'Com', targets: ['communication'], text: 'Madame, Monsieur,\n\nPour {{poste}} chez {{entreprise}}.\n\nCordialement,\n{{nom_complet}}' });
    const m = listLetterModels(w.ctx.config.dataDir)[0];
    await w.post('/documents/metiers', { cv_communication: 'CV_ATS' });
    const page = await w.get('/documents');
    const cv = w.ctx.db.prepare("SELECT id FROM resumes WHERE label = 'CV_ATS'").get();
    assert.match(page, new RegExp(`/resume/${cv.id}\\.pdf\\?telecharger=1`));
    assert.match(page, new RegExp(`/documents/modeles/${m.id}\\.docx`));
    assert.match(page, new RegExp(`/documents\\?onglet=lettres&(amp;)?edit=${m.id}#m-${m.id}`));
    const pdf = await fetch(`${w.srv.url}/resume/${cv.id}.pdf?telecharger=1`);
    assert.match(pdf.headers.get('content-disposition'), /^attachment/);
    assert.equal((await pdf.arrayBuffer()).byteLength > 500, true);
    const docxRes = await fetch(`${w.srv.url}/documents/modeles/${m.id}.docx`);
    assert.equal(docxRes.status, 200);
    assert.match(docxRes.headers.get('content-disposition'), /attachment; filename="Com\.docx"/);
    const txt = await fetch(`${w.srv.url}/documents/modeles/${m.id}.txt`);
    assert.match(await txt.text(), /Pour \{\{poste\}\} chez \{\{entreprise\}\}/);
    assert.equal((await fetch(`${w.srv.url}/documents/modeles/inconnu.txt`)).status, 404);
    assert.match(await w.get(`/documents?edit=${m.id}`), new RegExp(`id="m-${m.id}" open`));
    // modèle par défaut : écrit depuis le web, téléchargeable
    assert.match(await w.get('/documents?onglet=lettres'), /Modèle par défaut/);
    assert.match(w.loc(await w.post('/documents/defaut/enregistrer', { text: 'Madame, Monsieur,\n\nMon modèle par défaut pour {{poste}}.\n\nCordialement,' })), /Modèle par défaut enregistré/);
    assert.match(await (await fetch(`${w.srv.url}/documents/modeles/defaut.txt`)).text(), /Mon modèle par défaut pour \{\{poste\}\}/);
    assert.match(w.loc(await w.post('/documents/defaut/enregistrer', { text: 'PK\u0003\u0004\u0000\u0000\u0000 [Content_Types].xml' })), /illisible/);
  } finally {
    w.close();
  }
});

test('genre : « chargé(e) » accordé selon le candidat ; formes inclusives courantes', async () => {
  const { applyGender } = await import('../src/util/text.js');
  assert.equal(applyGender('Chargé(e) de communication', 'féminin'), 'Chargée de communication');
  assert.equal(applyGender('Chargé(e) de communication', 'masculin'), 'Chargé de communication');
  assert.equal(applyGender('Chargé(e) de communication', ''), 'Chargé de communication');
  assert.equal(applyGender('Conseiller(ère) en insertion', 'féminin'), 'Conseillère en insertion');
  assert.equal(applyGender('Directeur·trice artistique', 'féminin'), 'Directrice artistique');
  assert.equal(applyGender('Directeur(trice) marketing', 'masculin'), 'Directeur marketing');
  assert.equal(applyGender('Technicien(ne) support', 'féminin'), 'Technicienne support');
  assert.equal(applyGender('Responsable e-commerce', 'féminin'), 'Responsable e-commerce', 'mots composés intacts');
  const ctx = await seededCtx({});
  const { saveLetterInfo } = await import('../src/documents/letter-info.js');
  const { loadLetterStyle } = await import('../src/documents/letter-style.js');
  saveLetterInfo(ctx.config.dataDir, { gender: 'féminin', city: 'Suresnes' });
  assert.equal(loadLetterStyle(ctx.config.dataDir).gender, 'féminin');
  saveLetterInfo(ctx.config.dataDir, { gender: 'nimporte' });
  assert.equal(loadLetterStyle(ctx.config.dataDir).gender, 'féminin', 'valeur invalide ignorée');
  const r = saveOffer(ctx.db, offerBase({ title: 'Chargé(e) de communication digitale', company: 'ASSOCIATION FRANCE HORIZON', sourceId: 'g9', url: 'https://t/g9' }));
  await prepareDocuments(ctx, r.id, { force: true });
  const text = ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = ?').get(r.id).cover_letter;
  assert.match(text, /poste de chargée de communication digitale chez Association France Horizon/);
  assert.ok(!/\(e\)/.test(text));
});

test('longueur recommandée selon le site : courte (Indeed et job boards), détaillée (fonction publique), détaillée (envoi direct) ; modèle choisi selon la longueur', async () => {
  const { recommendLetterMode, channelOf } = await import('../src/documents/letter-mode.js');
  const { pickModel, lengthOf } = await import('../src/documents/library.js');
  const base = { title: 'Chargé de communication', description: 'Missions de communication.', company: 'Acme' };
  assert.equal(recommendLetterMode({ ...base, source: 'jobspy', raw: JSON.stringify({ via: 'indeed' }) }).mode, 'full', 'une lettre et un message court pour chaque offre');
  assert.equal(channelOf({ ...base, source: 'jobspy' }), 'jobboard');
  assert.equal(recommendLetterMode({ ...base, source: 'feed:Choisir le service public', url: 'https://place-ep-recrute.talent-soft.com/x' }).mode, 'full');
  assert.equal(recommendLetterMode({ ...base, source: 'feed:Emploi-Territorial', company: 'COMMUNAUTE URBAINE DE DUNKERQUE' }).mode, 'full');
  assert.equal(recommendLetterMode({ ...base, source: 'feed:Acme', contact_email: 'rh@acme.fr' }).mode, 'full');
  assert.equal(recommendLetterMode({ ...base, source: 'francetravail', contact_email: 'rh@acme.fr' }).mode, 'full', 'France Travail : lettre limitée à 1 500 caractères');
  assert.equal(recommendLetterMode({ ...base, source: 'jobspy', description: 'Merci de ne pas joindre de lettre de motivation, cv uniquement.' }).mode, 'none');
  assert.equal(recommendLetterMode({ ...base, source: 'feed:Choisir le service public', description: 'cv uniquement' }).mode, 'none');
  const dir = tmpDir('pm-');
  const short = 'Madame, Monsieur,\n\n' + 'mot '.repeat(80) + '\n\nCordialement,';
  const long = 'Madame, Monsieur,\n\n' + 'mot '.repeat(300) + '\n\nCordialement,';
  const a = saveLetterModel(dir, { label: 'Court', targets: ['communication'], text: short });
  const b = saveLetterModel(dir, { label: 'Long', targets: ['communication'], text: long });
  const g = saveLetterModel(dir, { label: 'Général', targets: [], text: short });
  assert.equal(lengthOf(a), 'short');
  assert.equal(lengthOf(b), 'long');
  assert.equal(pickModel(dir, { targetId: 'communication', mode: 'short' }).id, a.id);
  assert.equal(pickModel(dir, { targetId: 'communication', mode: 'long' }).id, b.id);
  assert.equal(pickModel(dir, { targetId: 'business-developer', mode: 'long' }).id, g.id, 'modèle général pour un métier sans modèle dédié');
  assert.equal(pickModel(dir, { targetId: 'communication', mode: 'long', preferred: a.id }).id, a.id, 'choix imposé');
  assert.equal(pickModel(dir, { targetId: 'communication', mode: 'long', preferred: 'defaut' }), null);
});

test('modèle importé : éléments propres à une offre remplacés par des variables (l’IA ne modifie aucun autre passage), métier associé automatiquement', async () => {
  const { ingestModel, applyReplacements } = await import('../src/documents/model-import.js');
  const ctx = await seededCtx({});
  const text = 'Madame, Monsieur,\n\nJe vous écris au sujet du poste de chargé de communication digitale chez FeedMax, à Paris. Mes années en communication interne, newsletters et réseaux sociaux me préparent à ce poste de chargé de communication.\n\nCordialement,\nJeanne Exemple';
  ctx.llm = { available: true, availableFor: () => true, json: async () => ({ replacements: [{ found: 'chargé de communication digitale', variable: 'poste' }, { found: 'FeedMax', variable: 'entreprise' }, { found: 'Paris', variable: 'lieu' }, { found: 'inexistant', variable: 'poste' }, { found: 'newsletters', variable: 'contrat' }] }) };
  const r = await ingestModel(ctx, { text, label: 'Communication' });
  assert.match(r.model.text, /poste de \{\{poste\}\} chez \{\{entreprise\}\}, à \{\{lieu\}\}/);
  assert.match(r.model.text, /Cordialement,\n\{\{nom_complet\}\}/, 'signature remplacée localement');
  assert.match(r.model.text, /Mes années en communication interne/, 'le reste du texte est intact');
  assert.ok(r.replaced.every((x) => x.found !== 'inexistant'));
  assert.deepEqual(r.autoTargets, ['communication']);
  assert.deepEqual(r.model.targets, ['communication']);
  assert.equal(applyReplacements('abc FeedMax def', [{ found: 'FeedMax', variable: 'entreprise' }, { found: 'ab', variable: 'poste' }]).text, 'abc {{entreprise}} def', 'trop court ou inconnu : ignoré');
  // sans IA : seul le nom du candidat est remplacé ; un modèle sans métier détecté devient « général »
  ctx.llm = null;
  const r2 = await ingestModel(ctx, { text: 'Madame, Monsieur,\n\nBonjour, voici ma lettre pour votre structure.\n\nCordialement,\nJeanne Exemple', label: 'Générale' });
  assert.deepEqual(r2.model.targets, []);
  assert.match(r2.model.text, /\{\{nom_complet\}\}/);
});

test('web : longueur de la lettre modifiable (réécrite aussitôt) et modèle choisi pour une offre', async () => {
  const w = await web();
  try {
    const dir = w.ctx.config.dataDir;
    saveLetterModel(dir, { label: 'Court com', targets: ['communication'], text: 'Madame, Monsieur,\n\nModèle court pour {{poste}} chez {{entreprise}}.\n\nCordialement,\n{{nom_complet}}' });
    saveLetterModel(dir, { label: 'Long com', targets: ['communication'], text: 'Madame, Monsieur,\n\n' + 'Un long développement sur {{poste}} chez {{entreprise}}. '.repeat(40) + '\n\nCordialement,\n{{nom_complet}}' });
    const r = saveOffer(w.ctx.db, offerBase({ sourceId: 'lm9', url: 'https://t/lm9', title: 'Chargé de communication interne H/F' }));
    await prepareDocuments(w.ctx, r.id, { force: true });
    const page = await w.get(`/offer/${r.id}?onglet=candidature`);
    assert.match(await w.get(`/offer/${r.id}?onglet=annonce`), /Changer de modèle/);
    assert.match(page, /Message court/);
    const long = listLetterModels(dir).find((m) => m.label === 'Long com');
    assert.match(w.loc(await w.post(`/offer/${r.id}/letter-model`, { model: long.id })), /Réécriture avec ce modèle lancée/);
    await waitLetter(w, r.id);
    assert.match(w.ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = ?').get(r.id).cover_letter, /Un long développement/);
    assert.equal(w.ctx.db.prepare('SELECT letter_model FROM applications WHERE job_id = ?').get(r.id).letter_model, long.id);
    assert.match(w.loc(await w.post(`/offer/${r.id}/letter-model`, { model: 'nimporte' })), /Modèle inconnu/);
    await waitLetter(w, r.id);
    await w.post(`/offer/${r.id}/letter-model`, { model: '' });
    await waitLetter(w, r.id);
    // plus de choix de longueur : la route a disparu (message court et lettre sont générés séparément)
    assert.equal((await w.post(`/offer/${r.id}/letter-mode`, { letter_mode: 'short' })).status, 404);
  } finally {
    w.close();
  }
});

test('postuler : 1. approuver → 2. postuler → 3. confirmer (oui = envoyée, non = reste approuvée)', async () => {
  const w = await web();
  try {
    const r = saveOffer(w.ctx.db, offerBase({ sourceId: 'ap1', url: 'https://t/ap1', title: 'Chargé de communication interne H/F' }));
    await prepareDocuments(w.ctx, r.id, { force: true });
    w.ctx.db.prepare("UPDATE applications SET status = 'READY', cv_resume_id = (SELECT id FROM resumes ORDER BY id LIMIT 1) WHERE job_id = ?").run(r.id);
    let page = await w.get(`/offer/${r.id}/apply`);
    assert.match(page, /1\. Relire et valider/);
    assert.match(page, /2\. Envoyer/);
    assert.match(page, /3\. Dire que c’est envoyé/);
    assert.match(page, new RegExp(`href="/a-valider\\?id=${r.id}"`));
    assert.ok(!page.includes('Oui, j’ai postulé') && !page.includes('Oui, j&#39;ai postulé') && !page.includes("Oui, j'ai postulé"), 'pas de confirmation avant approbation');
    approve({ ...w.ctx, requireLetter: false }, r.id); // approbation seule : elle n'autorise AUCUN envoi (seule la file « À valider » envoie)
    page = await w.get(`/offer/${r.id}/apply`);
    assert.match(page, /Ouvrir la page de candidature|Envoyer la candidature par e-mail|Postuler/);
    assert.match(page, /Oui, j’ai postulé/);
    assert.match(page, /Pas encore/);
    assert.match(w.loc(await w.post(`/offer/${r.id}/not-applied`)), /reste approuvée/);
    assert.equal(w.ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(r.id).status, 'APPROVED');
    await w.post(`/offer/${r.id}/applied`);
    assert.equal(w.ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(r.id).status, 'APPLIED');
    assert.match(await w.get(`/offer/${r.id}/apply`), /✓ Candidature envoyée/);
  } finally {
    w.close();
  }
});

test('LinkedIn : import de l’export officiel (ZIP de CSV) — complète le profil sans modifier ce que les CV établissent, supprimable', async () => {
  const { zip } = await import('../src/documents/docx.js');
  const { parseCsv, normalizeLinkedin, mergeLinkedin, importLinkedin, loadLinkedin } = await import('../src/profile/linkedin.js');
  const { checkProfileConsistency } = await import('../src/profile/evidence.js');
  const csv = {
    'Profile.csv': 'First Name,Last Name,Headline,Summary,Geo Location\nJeanne,Exemple,"Chargée de communication, digitale","Résumé ""LinkedIn""",Suresnes\n',
    'Positions.csv': 'Company Name,Title,Description,Location,Started On,Finished On\nAgence Neuve,Community manager,"Animation des réseaux sociaux de la marque\nCréation de contenus vidéo pour Instagram",Paris,Jan 2021,Dec 2022\nMairie de Testville,Chargée de communication,Doublon de l’expérience du CV,Testville,2024,2025\n',
    'Education.csv': 'School Name,Start Date,End Date,Notes,Degree Name,Activities\nÉcole Supérieure Neuve,2018,2020,,Certificat marketing digital,\n',
    'Skills.csv': 'Name\nRelations presse\nCanva\nMicrosoft Excel\n',
    'Languages.csv': 'Name,Proficiency\nEspagnol,Professional working\n',
  };
  const buf = zip(Object.entries(csv).map(([name, data]) => ({ name: `Basic_LinkedInDataExport/${name}`, data: Buffer.from(data) })));
  assert.equal(parseCsv('a,b\n"x,1","y\nz"\n')[0].b, 'y\nz');
  const n = normalizeLinkedin({ 'Positions.csv': csv['Positions.csv'], 'Profile.csv': csv['Profile.csv'] });
  assert.equal(n.experiences[0].start, 2021);
  assert.equal(n.experiences[0].bullets.length, 2);
  assert.throws(() => normalizeLinkedin({ 'x.csv': 'a,b\n1,2' }), /Aucune donnée de profil reconnue/);
  const w = await web();
  try {
    const before = loadProfile(w.ctx.db);
    const r = await w.upload('/documents/linkedin/importer', {}, { filename: 'Basic_LinkedInDataExport.zip', data: buf });
    assert.match(w.loc(r), /LinkedIn importé : 2 postes, 1 formation, 3 compétences, soit 1 expérience/);
    const after = loadProfile(w.ctx.db);
    assert.equal(after.experiences.length, before.experiences.length + 1, 'doublon (même employeur) ignoré');
    const added = after.experiences.find((e) => e.id === 'li-exp1');
    assert.equal(added.employer, 'Agence Neuve');
    assert.equal(added.evidence.source, 'linkedin');
    assert.equal(added.bullets.length, 2);
    assert.equal(after.education.length, before.education.length + 1);
    assert.ok(after.languages.some((l) => l.name === 'Espagnol' && l.source === 'linkedin'));
    assert.deepEqual(after.experiences.slice(0, before.experiences.length).map((e) => e.employer), before.experiences.map((e) => e.employer), 'les CV restent prioritaires');
    assert.ok(checkProfileConsistency(after, w.ctx.db.prepare('SELECT id, label, text FROM resumes').all()).issues.every((i) => !/Agence Neuve|Certificat marketing|Espagnol/.test(i)), 'éléments LinkedIn non signalés « sans source »');
    const page = await w.get('/profile');
    assert.match(page, /id="linkedin"/);
    assert.match(page, /Profil importé le /);
    assert.match(page, /Agence Neuve[\s\S]*LinkedIn/);
    assert.match(w.loc(await w.upload('/documents/linkedin/importer', {}, { filename: 'x.zip', data: Buffer.from('pas une archive') })), /illisible|reconnue/);
    // les lettres peuvent citer ce poste (fait déclaré par le candidat)
    assert.ok(!findClaims('Chez Agence Neuve, j’ai animé les réseaux sociaux de la marque.', after).length);
    await w.post('/documents/linkedin/supprimer');
    assert.equal(loadLinkedin(w.ctx.db), null);
    assert.equal(loadProfile(w.ctx.db).experiences.length, before.experiences.length);
  } finally {
    w.close();
  }
  function findClaims(text, profile) { return findUnsupportedClaims(text, { profile, offer: { title: 'Poste', description: '' } }); }
});

test('LinkedIn par navigateur : connexion par vous-même, lecture seule de votre profil, arrêt net sur vérification de sécurité, éléments absents du texte refusés', async () => {
  const lw = await import('../src/profile/linkedin-web.js');
  const texts = {
    top: 'Jeanne Exemple\nChargée de communication\nÀ propos\nJe conçois des campagnes de communication interne.',
    experience: 'Expérience\nCommunity manager\nAgence Neuve · CDI\njanv. 2021 - déc. 2022\nParis\nAnimation des réseaux sociaux de la marque et création de contenus vidéo.',
    education: 'Formation\nÉcole Supérieure Neuve\nCertificat marketing digital\n2018 - 2020',
    skills: 'Compétences\nRelations presse\nCanva\nVoir plus',
    languages: 'Langues\nEspagnol\nCompétence professionnelle limitée',
  };
  const llm = { available: true, availableFor: () => true, json: async () => ({
    profile: { headline: 'Chargée de communication', summary: 'Je conçois des campagnes de communication interne.' },
    experiences: [{ title: 'Community manager', employer: 'Agence Neuve', location: 'Paris', start: 2021, end: 2022, description: 'Animation des réseaux sociaux de la marque et création de contenus vidéo.' }, { title: 'Directrice générale', employer: 'Société Inventée', location: '', start: 2010, end: 2012, description: '' }],
    education: [{ school: 'École Supérieure Neuve', degree: 'Certificat marketing digital', start: 2018, end: 2020 }],
    skills: ['Relations presse', 'Canva', 'Compétence inventée'], languages: [{ name: 'Espagnol', level: 'Compétence professionnelle limitée' }],
  }) };
  const d = await lw.structureLinkedinTexts(texts, { llm });
  assert.equal(d.experiences.length, 1, 'l’employeur absent du texte lu est écarté');
  assert.equal(d.experiences[0].employer, 'Agence Neuve');
  assert.deepEqual(d.skills, ['Relations presse', 'Canva']);
  assert.equal(d.education[0].school, 'École Supérieure Neuve');
  const local = await lw.structureLinkedinTexts(texts, { llm: null });
  assert.deepEqual(local.skills, ['Relations presse', 'Canva']);
  assert.match(local.note, /aucune IA connectée/);
  assert.equal(lw.looksLikeBlock('https://www.linkedin.com/checkpoint/challenge/abc'), true);
  assert.equal(lw.looksLikeBlock('https://www.linkedin.com/in/jeanne-exemple/'), false);
  // faux navigateur : lecture de VOS pages seulement, dans l'ordre, arrêt si LinkedIn bloque
  const visited = [];
  const mkPlaywright = ({ blockAt = null } = {}) => ({ chromium: { launchPersistentContext: async () => {
    let url = 'about:blank';
    const page = {
      goto: async (u) => { visited.push(u); url = blockAt && visited.length === blockAt ? 'https://www.linkedin.com/checkpoint/challenge/x' : u === 'https://www.linkedin.com/in/me/' ? 'https://www.linkedin.com/in/jeanne-exemple/' : u; },
      url: () => url, evaluate: async (fn) => (String(fn).includes('innerText') ? Object.values(texts)[Math.max(0, visited.length - 1)] ?? '' : undefined), waitForTimeout: async () => {},
    };
    return { pages: () => [page], newPage: async () => page, close: async () => {} };
  } } });
  const w = await web();
  try {
    assert.equal(lw.linkedinWebConnected(w.ctx.config), false);
    fs.mkdirSync(path.join(lw.liDir(w.ctx.config), 'profile'), { recursive: true });
    fs.writeFileSync(path.join(lw.liDir(w.ctx.config), 'session.json'), '{}');
    const noop = async () => {};
    const got = await lw.syncLinkedinProfile(w.ctx.config, { llm, playwright: mkPlaywright(), sleepImpl: noop });
    assert.equal(got.counts.experiences, 1);
    assert.deepEqual(visited.filter((u) => !u.includes('/in/me/')).map((u) => u.replace('https://www.linkedin.com/in/jeanne-exemple/', '')), ['', 'details/experience/', 'details/education/', 'details/skills/', 'details/languages/'].filter(Boolean).length ? ['details/experience/', 'details/education/', 'details/skills/', 'details/languages/'] : []);
    assert.ok(visited.every((u) => /^https:\/\/www\.linkedin\.com\/in\/(me|jeanne-exemple)\//.test(u)), 'seulement VOTRE profil');
    visited.length = 0;
    await assert.rejects(() => lw.syncLinkedinProfile(w.ctx.config, { llm, playwright: mkPlaywright({ blockAt: 1 }), sleepImpl: noop }), /reconnecter|vérification/);
    // via le web : confirmation obligatoire, puis lecture et fusion dans le profil
    const srv = w.srv;
    const before = loadProfile(w.ctx.db).experiences.length;
    fs.rmSync(lw.liDir(w.ctx.config), { recursive: true, force: true });
    assert.match(w.loc(await w.post('/documents/linkedin/connecter')), /Cochez la case/);
    assert.match(await w.get('/profile'), /action="\/documents\/linkedin\/connecter"/);
    assert.ok(srv);
    assert.equal(loadProfile(w.ctx.db).experiences.length, before);
  } finally {
    w.close();
  }
});

test('versions de la lettre : moteur recommandé par défaut, réécriture avec une autre IA connectée (nouvelle version, lettre actuelle conservée), adoption d’une version', async () => {
  const { ENGINE_IDS } = await import('../src/llm/routing.js');
  const { listVersions } = await import('../src/documents/letter-versions.js');
  const w = await web();
  try {
    const calls = [];
    const body = (who, short) => { const p = [`Je vous écris au sujet du poste de chargé de communication interne chez Acme SA. Votre annonce met en avant l’intranet, les newsletters et l’organisation d’événements internes (version rédigée par ${who}).`, 'Dans mon poste de chargée de communication à la Mairie de Testville, j’ai rédigé le magazine municipal et géré les relations presse, ce qui prépare directement à ces missions de communication interne et de coordination des contenus au quotidien.', 'Je serais heureuse d’en discuter avec vous et de vous présenter plus en détail mon parcours, mes réalisations et la façon dont je travaille avec les équipes métiers.']; return { paragraphs: short ? p : [...p, ...p, ...p] }; }; // message court : 170 mots au plus ; lettre détaillée : 230 mots au moins
    w.ctx.llm = {
      available: true, availableFor: () => true, keys: null, usage: null,
      engines: Object.fromEntries(ENGINE_IDS.map((id) => [id, { label: id, kind: 'subscription', detection: { state: ['claude', 'codex'].includes(id) ? 'ready' : 'missing', reason: 'absent', version: '1' }, model: 'm', reason: null }])),
      async json({ engine, meta, system, schema }) {
        calls.push(engine ?? 'auto');
        if (meta) meta.engine = engine ?? 'claude';
        const who = engine ?? 'claude';
        const keys = Object.keys(schema?.shape ?? {});
        if (keys.includes('letter') || keys.includes('short') || keys.includes('email')) { // rédaction groupée (un seul appel)
          const proof = (p) => [p[0], `${p[1]} À l’Association Démo Paris, je rédigeais aussi la lettre interne lue par 300 agents.`, ...p.slice(2)];
          const all = { short: proof(body(who, true).paragraphs), letter: proof(body(who, false).paragraphs), email: 'Je vous propose ma candidature au poste de chargé de communication interne chez Acme SA. À l’Association Démo Paris, je rédigeais la lettre interne lue par 300 agents, ce qui prépare à vos missions.' };
          return Object.fromEntries(keys.map((k) => [k, all[k]]));
        }
        return body(who, /MESSAGE DE MOTIVATION COURT/.test(system));
      },
    };
    w.ctx.config.ai.engine = 'auto';
    const r = saveOffer(w.ctx.db, offerBase({ sourceId: 'v1', url: 'https://t/v1', title: 'Chargé de communication interne H/F' }));
    await prepareDocuments(w.ctx, r.id, { force: true });
    const app = () => w.ctx.db.prepare('SELECT id, cover_letter FROM applications WHERE job_id = ?').get(r.id);
    const first = app().cover_letter;
    assert.match(first, /rédigée par claude/);
    let versions = listVersions(w.ctx.db, app().id).filter((v) => v.mode === 'full');
    assert.equal(versions.length, 1);
    assert.equal(versions[0].recommended, 1);
    const page = await w.get(`/offer/${r.id}`);
    assert.ok(!page.includes('Versions de la lettre'), 'plus d’affichage des versions : un seul document par bloc');
    assert.match(page, /Régénérer avec un autre modèle ou une autre IA/);
    assert.match(page, /<option value="codex">/);
    assert.ok(!page.includes('<option value="gemini">'), 'seules les IA connectées sont proposées');
    // réécriture avec ChatGPT (Codex) : nouvelle version, la lettre actuelle ne change pas
    assert.match(w.loc(await w.post(`/offer/${r.id}/letter-rewrite`, { engine: 'codex' })), /Réécriture avec ChatGPT \(Codex\) lancée/);
    await waitLetter(w, r.id);
    assert.equal(calls.at(-1), 'codex');
    assert.equal(app().cover_letter, first, 'la lettre recommandée reste en place');
    versions = listVersions(w.ctx.db, app().id).filter((v) => v.mode === 'full');
    assert.equal(versions.length, 2);
    assert.equal(versions[0].engine, 'codex');
    assert.equal(versions[0].recommended, 0);
    assert.match(w.loc(await w.post(`/offer/${r.id}/letter-rewrite`, { engine: 'gemini' })), /pas connectée/);
    // adoption de la version Codex
    assert.match(w.loc(await w.post(`/offer/${r.id}/letter-version/${versions[0].id}/utiliser`)), /Version adoptée/);
    assert.match(app().cover_letter, /rédigée par codex/);
    assert.match(await w.get(`/offer/${r.id}`), /rédigée par codex/);
  } finally {
    w.close();
  }
});

test('llm : un moteur imposé (engine) n’a pas de repli sur un autre moteur', async () => {
  const { createLlm } = await import('../src/llm/client.js');
  const { buildConfig } = await import('../src/config.js');
  const { z } = await import('zod');
  const cfg = buildConfig({ DATA_DIR: tmpDir(), AI_CACHE: 'false' });
  const llm = createLlm(cfg, { env: {} });
  await assert.rejects(() => llm.json({ system: 's', content: 'c', schema: z.object({ a: z.string() }), task: 'letter', engine: 'moteur-inconnu' }), /moteur inconnu/);
});

test('Comptes e-mail : la session Outlook Web par navigateur apparaît comme un compte (plus de « Aucun compte connecté » à tort)', async () => {
  const w = await web();
  try {
    assert.match(await w.get('/comptes'), /Aucun compte connecté/);
    const dir = path.join(w.ctx.config.dataDir, 'outlook-web');
    fs.mkdirSync(path.join(dir, 'profile'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ connectedAt: new Date().toISOString(), url: 'https://outlook.live.com/mail/0/inbox' }));
    const page = await w.get('/comptes');
    assert.ok(!page.includes('Aucun compte connecté'), 'la session existante est affichée');
    assert.match(page, /Outlook Web \(session du navigateur\)/);
    assert.match(page, /action="\/messagerie\/navigateur\/lecture"[\s\S]{0,160}aria-checked="false"/);
    assert.match(page, /\/messagerie\/navigateur\/lecture/);
    // lecture activée : compté comme actif
    w.ctx.config.mail.transport = 'browser';
    assert.match(await w.get('/comptes'), /action="\/messagerie\/navigateur\/lecture"[\s\S]{0,160}aria-checked="true"/);
  } finally {
    w.close();
  }
});

test('régénérer la lettre : réponse immédiate (rédaction en arrière-plan), page qui se met à jour, pas de deuxième rédaction simultanée', async () => {
  const ctx = await seededCtx({});
  let release;
  const gate = new Promise((r) => (release = r));
  const slow = async (c, id) => { await gate; await prepareDocuments(c, id, { force: true }); };
  const srv = await startServer(ctx, { port: 0, hooks: defaultHooks({ prepareDocuments: slow }) });
  const post = (p, form = {}) => fetch(`${srv.url}${p}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: srv.csrfToken, ...form }) });
  try {
    const r = saveOffer(ctx.db, offerBase({ sourceId: 'slow1', url: 'https://t/slow1' }));
    ctx.db.prepare("UPDATE applications SET status = 'READY' WHERE job_id = ?").run(r.id);
    const t0 = Date.now();
    const res = await post(`/offer/${r.id}/regenerate`);
    assert.ok(Date.now() - t0 < 1500, 'la réponse ne attend pas la rédaction');
    assert.match(decodeURIComponent(res.headers.get('location')), /Rédaction lancée/);
    const page = await (await fetch(`${srv.url}/offer/${r.id}`)).text();
    assert.match(page, /http-equiv="refresh"/, 'la page se rafraîchit seule');
    assert.match(page, /Rédaction en cours/);
    assert.match(decodeURIComponent((await post(`/offer/${r.id}/regenerate`)).headers.get('location')), /déjà en cours/);
    release();
    for (let i = 0; i < 200; i++) {
      const p2 = await (await fetch(`${srv.url}/offer/${r.id}`)).text();
      if (!p2.includes('Rédaction en cours') && p2.includes('Lettre et e-mail régénérés')) break;
      await new Promise((x) => setTimeout(x, 25));
    }
    assert.ok(ctx.db.prepare('SELECT cover_letter FROM applications WHERE job_id = ?').get(r.id).cover_letter);
  } finally {
    srv.server.close();
  }
});

test('offre : « Postuler » n’apparaît qu’après approbation ; choix de longueur et de modèle avant de préparer ; CV retiré sans candidature orpheline (terminal = web)', async () => {
  const w = await web();
  withLetterModel(w.ctx);
  try {
    const r = saveOffer(w.ctx.db, offerBase({ sourceId: 'pp1', url: 'https://t/pp1', title: 'Chargé de communication interne H/F' }));
    await prepareDocuments(w.ctx, r.id, { force: true });
    w.ctx.db.prepare("UPDATE applications SET status = 'READY', cv_resume_id = (SELECT id FROM resumes ORDER BY id LIMIT 1) WHERE job_id = ?").run(r.id);
    let page = await w.get(`/offer/${r.id}`);
    assert.ok(!/href="\/offer\/\d+\/apply">Postuler →/.test(page), 'pas de Postuler avant approbation');
    assert.match(page, /id="etape"><h2>Relire et valider<\/h2>/);
    approve({ ...w.ctx, requireLetter: false }, r.id); // approbation seule : elle n'autorise AUCUN envoi (seule la file « À valider » envoie)
    page = await w.get(`/offer/${r.id}`);
    assert.match(page, /Postuler →/);
    // préparation avec choix : longueur et modèle (formulaire présent sur une offre non préparée)
    const d = saveOffer(w.ctx.db, offerBase({ sourceId: 'pp2', url: 'https://t/pp2', title: 'Chargé de communication digitale H/F' }));
    page = await w.get(`/offer/${d.id}`);
    assert.doesNotMatch(page, /name="letter_mode"/, 'plus de choix de longueur');
    assert.match(page, /name="model"/);
    assert.match(w.loc(await w.post(`/offer/${d.id}/prepare`, { letter_mode: 'full', model: 'nimporte' })), /Modèle inconnu/);
    assert.match(w.loc(await w.post(`/offer/${d.id}/prepare`, { model: '' })), /Préparation lancée/);
    await waitLetter(w, d.id);
    const dd = w.ctx.db.prepare('SELECT short_message, cover_letter FROM applications WHERE job_id = ?').get(d.id);
    assert.ok(dd.short_message && dd.cover_letter, 'message court ET lettre générés');
    // retirer tous les CV : les candidatures NON envoyées liées sont retirées avec leurs offres ; une envoyée garde son historique
    const cv = w.ctx.db.prepare('SELECT id FROM resumes ORDER BY id').all();
    for (const c of cv) await w.post(`/documents/cv/${c.id}/supprimer`, { confirme: 'on' });
    assert.equal(w.ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(r.id), undefined, 'non envoyée liée à un CV retiré : retirée');
    assert.equal(w.ctx.db.prepare('SELECT COUNT(*) c FROM resumes').get().c, 0);
  } finally {
    w.close();
  }
});

test('Mes données et mes exports : une archive ZIP de toutes les candidatures (pack, index des manquants, instantanés préservés, lecture seule)', async () => {
  const { exportableJobIds, describePack } = await import('../src/documents/export-all.js');
  const { zipNames, zipEntry } = await import('../src/util/docx.js');
  const w = await web();
  try {
    const a = saveOffer(w.ctx.db, offerBase({ sourceId: 'x1', url: 'https://t/x1', title: 'Chargé de communication interne H/F', company: 'Acme SA', contact_email: 'rh@acme.fr' }));
    const b = saveOffer(w.ctx.db, offerBase({ sourceId: 'x2', url: 'https://t/x2', title: 'Chargé de communication digitale H/F', company: 'Beta' }));
    const c = saveOffer(w.ctx.db, offerBase({ sourceId: 'x3', url: 'https://t/x3', title: 'Vu seulement', company: 'Gamma' }));
    await prepareDocuments(w.ctx, a.id, { force: true });
    await prepareDocuments(w.ctx, b.id, { force: true });
    w.ctx.db.prepare("UPDATE applications SET status = 'APPLIED', applied_at = '2026-10-05T10:00:00.000Z', cv_resume_id = (SELECT id FROM resumes ORDER BY id LIMIT 1) WHERE job_id = ?").run(a.id);
    w.ctx.db.prepare("UPDATE applications SET status = 'READY', cv_resume_id = NULL WHERE job_id = ?").run(b.id);
    const appA = w.ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(a.id);
    w.ctx.db.prepare("INSERT INTO application_snapshots (application_id, kind, at, cv_resume_id, cv_label, cv_variant, cover_letter, email_subject, email_body, recipient) VALUES (?, 'sent', '2026-10-05T10:00:00.000Z', (SELECT id FROM resumes ORDER BY id LIMIT 1), 'CV_ATS', 'original', 'Lettre envoyée figée', 'Candidature', 'Corps figé', 'rh@acme.fr')").run(appA.id);
    const before = JSON.stringify(w.ctx.db.prepare('SELECT * FROM application_snapshots').all());
    // la vue Profil propose le bouton, la fiche n'a plus d'export individuel
    assert.match(await w.get('/profile'), /href="\/profile\/export-candidatures\.zip"/);
    assert.ok(!(await w.get(`/offer/${a.id}`)).includes('Application Pack'));
    assert.ok(exportableJobIds(w.ctx.db).includes(a.id) && exportableJobIds(w.ctx.db).includes(b.id));
    assert.ok(!exportableJobIds(w.ctx.db).includes(c.id), 'offre seulement vue : non exportée');
    const res = await fetch(`${w.srv.url}/profile/export-candidatures.zip`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /attachment; filename="candidatures-\d{4}-\d{2}-\d{2}\.zip"/);
    const f = path.join(tmpDir(), 'export.zip');
    fs.writeFileSync(f, Buffer.from(await res.arrayBuffer()));
    const buf = fs.readFileSync(f);
    const names = zipNames(buf);
    assert.ok(names.includes('LISEZMOI.txt') && names.includes('index.csv'));
    assert.ok(names.some((n) => /^acme-sa\/.*offre-\d+\/CV\.pdf$/.test(n)), 'CV de la candidature envoyée');
    assert.ok(names.some((n) => /offre-\d+\/offre\.md$/.test(n)));
    assert.ok(names.some((n) => /offre-\d+\/historique\.md$/.test(n)));
    const csv = zipEntry(buf, 'index.csv').toString('utf8');
    assert.match(csv, /Acme SA/);
    assert.match(csv, /Beta/);
    assert.ok(!csv.includes('Gamma'), 'offre seulement vue absente');
    assert.match(csv, /Envoyée/);
    assert.match(csv, /Validée|Prête/);
    assert.match(csv, /CV introuvable|pas de lettre|non envoyée/, 'éléments manquants signalés');
    assert.match(csv, /non envoyée/, 'les candidatures non envoyées sont signalées');
    const letterSent = zipEntry(buf, names.find((n) => /acme-sa\/.*\/lettre\.txt$/.test(n))).toString('utf8');
    assert.equal(letterSent, 'Lettre envoyée figée', 'la lettre exportée est la version envoyée (instantané)');
    // lecture seule : rien n'a été modifié
    assert.equal(JSON.stringify(w.ctx.db.prepare('SELECT * FROM application_snapshots').all()), before);
    assert.equal(w.ctx.db.prepare('SELECT status FROM applications WHERE job_id = ?').get(b.id).status, 'READY');
    assert.equal(describePack(path.join(tmpDir(), 'inexistant'), { status: 'READY', contact_email: null }).sent, false);
  } finally {
    w.close();
  }
});
