/**
 * MIGRATIONS VERSIONNÉES (PRAGMA user_version). Chaque migration a un aller (`up`) et un retour (`down`).
 * Avant toute migration d'une base existante, une copie complète est faite (VACUUM INTO) dans le dossier `backups/` voisin.
 * La version 0 correspond au schéma historique (tables créées par schema.js et colonnes ajoutées par ensureColumn).
 */
import fs from 'node:fs';
import path from 'node:path';

const columnsOf = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
const addColumns = (db, table, cols) => { const have = columnsOf(db, table); for (const [name, type] of Object.entries(cols)) if (!have.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${type}`); };
const dropColumns = (db, table, cols) => { const have = columnsOf(db, table); for (const name of Object.keys(cols)) if (have.includes(name)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${name}`); };

/** Colonnes ajoutées à email_events par la version 5. */
const EMAIL_COLUMNS_V5 = {
  confidence: 'REAL',        // confiance du classement (0 à 1)
  match_level: 'TEXT',       // sur | probable | doute | manuel | ignore
  match_reasons: 'TEXT',     // JSON : indices du rattachement, en clair
  candidates: 'TEXT',        // JSON : candidatures possibles quand le rattachement est incertain
  body: 'TEXT',              // texte du message (borné), pour préparer une réponse ; local uniquement
  from_name: 'TEXT',
  in_reply_to: 'TEXT',
};

export const MIGRATIONS = [
  {
    version: 1,
    name: 'mesures (durées et appels IA par candidature)',
    up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      job_id INTEGER,
      kind TEXT NOT NULL,              -- link | prepare | generate | analysis | score
      started_at TEXT NOT NULL,
      ms INTEGER NOT NULL,
      ai_calls INTEGER NOT NULL DEFAULT 0,
      ai_cached INTEGER NOT NULL DEFAULT 0,
      ok INTEGER NOT NULL DEFAULT 1,
      top INTEGER NOT NULL DEFAULT 1,  -- 0 = mesure imbriquée (ses appels sont déjà comptés dans la mesure parente)
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_metrics_job ON metrics(job_id);
    CREATE INDEX IF NOT EXISTS ix_metrics_kind ON metrics(kind, started_at);`),
    down: (db) => db.exec('DROP TABLE IF EXISTS metrics'),
  },
  {
    version: 2,
    name: "analyse d'offre en cache (invalidée quand l'annonce change)",
    up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS offer_analysis (
      job_id INTEGER PRIMARY KEY REFERENCES job_offers(id) ON DELETE CASCADE,
      key TEXT NOT NULL,               -- empreinte du texte analysé
      data TEXT NOT NULL,              -- JSON : missions, compétences, mots-clés, contexte, canal, lettre, contact, date limite, points flous
      by TEXT NOT NULL,                -- regles | regles+ia
      updated_at TEXT NOT NULL
    )`),
    down: (db) => db.exec('DROP TABLE IF EXISTS offer_analysis'),
  },
  {
    version: 3,
    name: 'banque de preuves (réalisations, projets, motivations, préférences) et preuves utilisées par candidature',
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS evidence (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,              -- realisation | projet | anecdote | motivation | preference | disponibilite
        text TEXT NOT NULL,
        detail TEXT,                     -- JSON : employeur, poste, période, lien, chiffre, secteur…
        source TEXT NOT NULL,            -- cv:<libellé> | saisie | informations-lettres | portfolio
        date TEXT,                       -- date de la preuve (année ou AAAA-MM-JJ), si connue
        tags TEXT,                       -- JSON : compétences de la taxonomie détectées dans le texte
        origin_key TEXT UNIQUE,          -- clé de l'élément importé (NULL pour une saisie)
        active INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`);
      const cols = db.prepare('PRAGMA table_info(applications)').all().map((c) => c.name);
      if (!cols.includes('evidence_used')) db.exec('ALTER TABLE applications ADD COLUMN evidence_used TEXT');
    },
    down: (db) => {
      db.exec('DROP TABLE IF EXISTS evidence');
      const cols = db.prepare('PRAGMA table_info(applications)').all().map((c) => c.name);
      if (cols.includes('evidence_used')) db.exec('ALTER TABLE applications DROP COLUMN evidence_used');
    },
  },
  {
    version: 4,
    name: "file d'envoi (validations, envoi différé annulable, journal) et réglages d'envoi (pause, plafond, mode essai)",
    up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS send_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      job_id INTEGER NOT NULL,
      idem_key TEXT NOT NULL UNIQUE,   -- clé d'idempotence (une validation = un envoi, même en cas de double clic)
      channel TEXT NOT NULL,           -- email | portail
      snapshot_id INTEGER,             -- instantané figé au moment de la validation
      fingerprint TEXT NOT NULL,       -- empreinte de ce qui a été relu (CV, lettre, objet, texte, destinataire)
      recipient TEXT,
      trial INTEGER NOT NULL DEFAULT 0,-- mode essai : simulation, rien ne part
      status TEXT NOT NULL,            -- pending | sending | sent | simulated | cancelled | failed | manual | done
      due_at TEXT,                     -- heure d'envoi (validation + délai)
      created_at TEXT NOT NULL,
      done_at TEXT,
      detail TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_send_queue_status ON send_queue(status, due_at);
    CREATE INDEX IF NOT EXISTS ix_send_queue_app ON send_queue(application_id);
    CREATE TABLE IF NOT EXISTS app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);`),
    down: (db) => db.exec('DROP TABLE IF EXISTS send_queue; DROP TABLE IF EXISTS app_settings;'),
  },
  {
    version: 5,
    name: 'réponses reçues : suggestions de statut à confirmer, confiance du rattachement, messages à rattacher',
    up: (db) => {
      addColumns(db, 'email_events', EMAIL_COLUMNS_V5);
      db.exec(`CREATE TABLE IF NOT EXISTS status_suggestions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        application_id INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
        email_event_id INTEGER REFERENCES email_events(id) ON DELETE SET NULL,
        from_status TEXT NOT NULL,       -- statut au moment de la suggestion
        to_status TEXT NOT NULL,         -- statut proposé (jamais appliqué sans accord)
        confidence REAL,
        state TEXT NOT NULL,             -- pending | accepted | refused | obsolete
        created_at TEXT NOT NULL,
        decided_at TEXT
      );
      CREATE INDEX IF NOT EXISTS ix_suggestions_state ON status_suggestions(state, application_id);
      CREATE INDEX IF NOT EXISTS ix_email_events_app ON email_events(application_id, direction);
      CREATE INDEX IF NOT EXISTS ix_applications_status ON applications(status);`);
    },
    down: (db) => {
      db.exec('DROP TABLE IF EXISTS status_suggestions; DROP INDEX IF EXISTS ix_email_events_app; DROP INDEX IF EXISTS ix_applications_status;');
      // les messages non rattachés n'existaient pas avant cette version
      db.exec('DELETE FROM email_events WHERE application_id IS NULL AND match_level IS NOT NULL');
      dropColumns(db, 'email_events', EMAIL_COLUMNS_V5);
    },
  },
  {
    version: 6,
    name: 'réponses aux recruteurs : texte préparé, relu puis déposé dans les brouillons (jamais envoyé)',
    up: (db) => db.exec(`CREATE TABLE IF NOT EXISTS reply_drafts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email_event_id INTEGER UNIQUE REFERENCES email_events(id) ON DELETE CASCADE,
      application_id INTEGER REFERENCES applications(id) ON DELETE CASCADE,
      state TEXT NOT NULL,             -- draft | deposited | dismissed
      tone TEXT,
      availability TEXT,               -- ce que VOUS avez indiqué, seule source des disponibilités
      notes TEXT,
      to_addr TEXT,
      subject TEXT,
      body TEXT,
      origin TEXT,                     -- ai | modele
      engine TEXT,
      issues TEXT,                     -- JSON : points à vérifier
      folder TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      deposited_at TEXT
    );
    CREATE INDEX IF NOT EXISTS ix_reply_drafts_app ON reply_drafts(application_id);`),
    down: (db) => db.exec('DROP TABLE IF EXISTS reply_drafts;'),
  },
  {
    version: 7,
    name: 'offres gardées pour plus tard',
    up: (db) => addColumns(db, 'applications', { kept_at: 'TEXT' }),
    down: (db) => dropColumns(db, 'applications', { kept_at: 'TEXT' }),
  },
];

export const LATEST = MIGRATIONS.at(-1)?.version ?? 0;
const KEEP_BACKUPS = 5;

export const versionOf = (db) => db.pragma('user_version', { simple: true });

/** Copie de sécurité de la base avant migration. @returns {string|null} chemin de la copie */
export function backupBeforeMigration(db, dbPath, { from, to, now = new Date() } = {}) {
  if (!dbPath || dbPath === ':memory:' || !fs.existsSync(dbPath)) return null;
  const dir = path.join(path.dirname(dbPath), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const file = path.join(dir, `${path.basename(dbPath, '.db')}-v${from}-vers-v${to}-${stamp}.db`);
  db.exec(`VACUUM INTO '${file.replace(/'/g, "''")}'`);
  // on garde les copies les plus récentes
  const mine = fs.readdirSync(dir).filter((f) => f.startsWith(`${path.basename(dbPath, '.db')}-v`) && f.endsWith('.db')).sort();
  for (const old of mine.slice(0, Math.max(0, mine.length - KEEP_BACKUPS))) fs.rmSync(path.join(dir, old), { force: true });
  return file;
}

/** Applique les migrations manquantes. Sauvegarde d'abord une base existante qui contient déjà des données. */
export function migrate(db, { dbPath = null, target = LATEST, log = () => {} } = {}) {
  const from = versionOf(db);
  if (from >= target) return { from, to: from, backup: null };
  const hasData = db.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE type = 'table' AND name = 'job_offers'").get().n > 0
    && db.prepare('SELECT COUNT(*) n FROM job_offers').get().n > 0;
  const backup = hasData ? backupBeforeMigration(db, dbPath, { from, to: target }) : null;
  for (const m of MIGRATIONS.filter((x) => x.version > from && x.version <= target)) {
    db.transaction(() => {
      m.up(db);
      db.pragma(`user_version = ${m.version}`);
    })();
    log(`migration ${m.version} appliquée : ${m.name}`);
  }
  return { from, to: target, backup };
}

/** Revient à une version antérieure (migrations « retour » dans l'ordre inverse). */
export function rollback(db, { to = 0, dbPath = null } = {}) {
  const from = versionOf(db);
  if (to >= from) return { from, to: from, backup: null };
  const backup = backupBeforeMigration(db, dbPath, { from, to });
  for (const m of [...MIGRATIONS].reverse().filter((x) => x.version <= from && x.version > to)) {
    db.transaction(() => {
      m.down(db);
      db.pragma(`user_version = ${m.version - 1}`);
    })();
  }
  return { from, to, backup };
}
