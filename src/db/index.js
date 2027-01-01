import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { SCHEMA } from './schema.js';
import { backfillEvents } from '../events.js';
import { migrate } from './migrations.js';

/** Ouvre (et migre) la base SQLite. `:memory:` accepté pour les tests. */
export function openDb(dbPath) {
  if (dbPath !== ':memory:') fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  // migrations légères : colonnes ajoutées après la première version du schéma
  ensureColumn(db, 'applications', 'cv_variant', "TEXT NOT NULL DEFAULT 'original'");
  ensureColumn(db, 'applications', 'letter_mode', 'TEXT'); // none | short | full ; NULL = mode recommandé
  ensureColumn(db, 'applications', 'cv_reason', 'TEXT');
  // mode de l'envoi : 'email' = envoi réel confirmé par le transport de messagerie ; 'declared' = vous avez marqué la candidature (non vérifié) ; NULL = pas envoyée
  ensureColumn(db, 'applications', 'submitted_via', 'TEXT');
  ensureColumn(db, 'applications', 'short_message', 'TEXT');
  // suivi par étape (tableau de suivi) : appel, entretien planifié, relance faite
  ensureColumn(db, 'applications', 'call_at', 'TEXT');
  ensureColumn(db, 'applications', 'interview_at', 'TEXT');
  ensureColumn(db, 'applications', 'interview_place', 'TEXT');
  ensureColumn(db, 'applications', 'relance_at', 'TEXT');
  ensureColumn(db, 'applications', 'relance_decision', 'TEXT'); // NULL = non décidé ; relancer | pas_de_relance (choix explicite, annonce par annonce) // message court de présentation (1 par offre, généré avec la lettre)
  ensureColumn(db, 'applications', 'letter_model', 'TEXT'); // identifiant du modèle de lettre choisi pour cette offre ('defaut' ou id) ; NULL = choix automatique
  // fiche candidature : site et adresse de l'entreprise, priorité du dossier
  ensureColumn(db, 'applications', 'company_site', 'TEXT');
  ensureColumn(db, 'applications', 'company_address', 'TEXT');
  ensureColumn(db, 'applications', 'priority', "TEXT NOT NULL DEFAULT 'normal'");
  // suivi des messages unifié : empreinte de contenu (dédoublonnage entre comptes), prochaine action proposée, compte d'origine
  ensureColumn(db, 'email_events', 'fingerprint', 'TEXT');
  ensureColumn(db, 'email_events', 'next_action', 'TEXT');
  ensureColumn(db, 'email_events', 'account_id', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS ix_email_fp ON email_events(fingerprint) WHERE fingerprint IS NOT NULL');
  backfillEvents(db); // une seule fois : dates déjà connues → journal des étapes
  migrate(db, { dbPath }); // migrations versionnées (sauvegarde automatique avant, retour arrière possible)
  return db;
}

export const now = () => new Date().toISOString();

export function ensureColumn(db, table, column, ddl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
