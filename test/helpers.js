import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import PDFDocument from 'pdfkit';
import { openDb } from '../src/db/index.js';
import { buildConfig } from '../src/config.js';
import { createLogger } from '../src/logger.js';
import { createMailer } from '../src/mail/index.js';

export const FAKE_CV_LINES = `Jeanne Exemple
Chargée de communication
jeanne.exemple@example.org
06 00 00 00 00
Suresnes
COMPÉTENCES CLÉS
• Communication corporate
• Relations presse
• Réseaux sociaux & KPI
COMPÉTENCES INFORMATIQUES
Canva
WordPress, Drupal
LANGUES
Français
Langue maternelle
Anglais
B2
CENTRES D'INTÉRÊTS
Communication RSE
À PROPOS DE MOI
Professionnelle de la communication, j'interviens en communication interne et externe avec une expertise en rédaction éditoriale.
EXPÉRIENCES PROFESSIONNELLES
Mairie de Testville 2024 - 2025
Chargée de communication
• Animation du compte LinkedIn de la mairie (+1 200 abonnés)
• Rédaction du magazine municipal et gestion des relations presse
Association Démo Paris
Chargée de communication interne 2022 - 2023
• Rédaction de la lettre interne mensuelle auprès de 300 agents
• Organisation d'événements internes (accueil des nouveaux arrivants)
FORMATIONS
Master en communication (Bac +5) 2020 - 2022
Master 1 (Université A) et Master 2 (École B)
Licence information-communication (Bac +3) 2017 - 2020
Université C`.split('\n');

export function makeCvPdf(file, lines = FAKE_CV_LINES) {
  return new Promise((resolve) => {
    const doc = new PDFDocument({ size: 'A4', margin: 40 });
    const out = fs.createWriteStream(file);
    doc.pipe(out);
    doc.fontSize(10);
    for (const l of lines) doc.text(l);
    doc.end();
    out.on('finish', resolve);
  });
}


export function tmpDir(prefix = 'cand-') {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function makeCtx({ llm, env = {}, mailer: mailerOverride } = {}) {
  const dir = tmpDir();
  const config = buildConfig({ DATA_DIR: dir, CANDIDATE_EMAIL: 'jeanne.exemple@example.org', ...env });
  config.search.sources = { ...config.search.sources, feeds: [] }; // pas de lecture réseau des flux par défaut dans les tests (ils déclarent les leurs)
  for (const d of [config.cvDir, config.outDir, config.outboxDir, config.logDir]) fs.mkdirSync(d, { recursive: true });
  const db = openDb(':memory:');
  const logger = createLogger(db, { logDir: config.logDir, echo: false });
  const mailer = mailerOverride ?? createMailer(config);
  return { config, db, logger, llm: llm ?? { available: false, model: 'none', json: async () => { throw new Error('no llm'); } }, mailer, dir };
}

import { importResumes, loadProfile } from '../src/profile/build.js';

/** Contexte avec profil synthétique déjà importé (2 CV : un linéaire « ATS », un second identique). */
export async function seededCtx(opts = {}) {
  const ctx = makeCtx(opts);
  const a = path.join(ctx.dir, 'cv', 'CV_ATS.pdf');
  const b = path.join(ctx.dir, 'cv', 'CV_visuel.pdf');
  await makeCvPdf(a);
  await makeCvPdf(b, [...FAKE_CV_LINES, ' ']);
  await importResumes(ctx, [a, b]);
  ctx.profile = loadProfile(ctx.db);
  return ctx;
}

export const offerBase = (o = {}) => ({
  source: 'test', sourceId: String(Math.random()), url: `https://t.example/${Math.random()}`, title: 'Chargé de communication interne H/F', company: 'Acme SA', location: '92 - SURESNES',
  contractType: 'CDI', description: 'Vous animez la communication interne (intranet, newsletters) et organisez des événements internes. Maîtrise de WordPress et Canva.', ...o,
});

/** Modèle de lettre personnel (obligatoire pour la rédaction automatique) : écrit dans les données de test. */
export function withLetterModel(ctx) {
  fs.writeFileSync(path.join(ctx.config.dataDir, 'letter-template.txt'), 'Madame, Monsieur,\n\nJe vous écris au sujet du poste de {{poste}} chez {{entreprise}}. Mon parcours en communication correspond à ce poste.\n\nCordialement,\n{{nom_complet}}\n');
  return ctx;
}

/** Un interlocuteur connu pour la candidature : la relance est alors proposée automatiquement (règle v0.17.1). */
export function knownContact(ctx, jobId, email = 'recruteur@example.test') {
  const app = ctx.db.prepare('SELECT id FROM applications WHERE job_id = ?').get(jobId);
  ctx.db.prepare('INSERT INTO contacts (application_id, name, email, created_at) VALUES (?,?,?,?)').run(app.id, 'Recruteur', email, new Date().toISOString());
}

/** Adresse d'une redirection, lue comme le navigateur : sans le « /. » de tête (voir src/web/redirect.js). */
export const locationOf = (r) => r.headers.get('location')?.replace(/^\/\.(?=\/)/, '') ?? null;
