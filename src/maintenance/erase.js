import fs from 'node:fs';
import path from 'node:path';

/**
 * Effacement volontaire des données personnelles, à la demande explicite de l'utilisateur (page Profil, avec confirmation).
 * Efface : CV (et leurs archives), profil construit et saisie, modèles de lettre, lettres enregistrées, clés d'API enregistrées,
 * comptes e-mail connectés et sessions navigateur (Outlook Web, LinkedIn), import LinkedIn, offres trouvées, candidatures,
 * contacts, notifications et fichiers générés (lettres PDF, dossiers d'exportation).
 * Conservé : réglages (.env, search.local.json), journal d'activité, et les fichiers de configuration.
 */
// ordre : d'abord les tables qui RÉFÉRENCENT les candidatures et les offres, puis celles-ci, puis le reste (CV, profil)
const TABLES = [
  'reply_drafts', 'status_suggestions', 'tasks', 'checklists', 'notes', 'reviews', 'checklist_templates', 'interview_notes', 'app_events',
  'contacts', 'email_events', 'interview_practice', 'interview_preps', 'refusal_insights', 'application_revisions', 'application_snapshots',
  'letter_versions', 'offer_checks', 'offer_analysis', 'metrics', 'send_queue', 'applications', 'job_offers', 'notifications', 'resumes', 'candidate_profile', 'profile_manual', 'linkedin_import', 'evidence',
];

export function eraseAllPersonalData(db, config) {
  const dataDir = config.dataDir;
  const removed = { rows: {}, files: [] };
  const exists = (t) => db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  // tout ou rien : une erreur annule l'effacement des tables (aucune suppression partielle silencieuse)
  db.transaction(() => {
    for (const t of TABLES) {
      if (!exists(t)) { removed.rows[t] = 0; continue; } // table absente (base ancienne) : rien à effacer
      removed.rows[t] = db.prepare(`DELETE FROM ${t}`).run().changes;
    }
  })();
  if (exists('app_settings')) db.prepare("DELETE FROM app_settings WHERE key = 'phone_access'").run(); // accès téléphone éteint, appareils déliés
  if (exists('state')) db.prepare("DELETE FROM state WHERE key = 'search_stale'").run();
  const targets = [
    config.cvDir,
    path.join(dataDir, 'letter-models'),
    path.join(dataDir, 'letter-info.json'),
    path.join(dataDir, 'profile-overrides.json'),
    path.join(dataDir, 'portfolio.json'),
    path.join(dataDir, 'ai-vault.json'),
    path.join(dataDir, 'mail-accounts.json'),
    path.join(dataDir, 'outlook-web'),
    path.join(dataDir, 'linkedin-web'),
    path.join(dataDir, 'extension'),
    path.join(dataDir, 'scrape-cache'),
    config.outDir,
    config.packDir,
  ].filter(Boolean);
  for (const p of targets) {
    if (!fs.existsSync(p)) continue;
    fs.rmSync(p, { recursive: true, force: true });
    removed.files.push(path.relative(dataDir, p) || p);
  }
  return removed;
}
