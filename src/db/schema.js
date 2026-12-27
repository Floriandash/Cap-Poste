export const STATUSES = ['DISCOVERED', 'REVIEW', 'READY', 'APPROVED', 'APPLIED', 'REJECTED', 'INTERVIEW', 'OFFER', 'CLOSED'];

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS letter_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  engine TEXT,                       -- moteur IA qui a rédigé cette version (NULL = rédaction automatique sans IA)
  recommended INTEGER NOT NULL DEFAULT 0, -- 1 = version produite avec le moteur recommandé (choix automatique)
  mode TEXT,
  by TEXT,
  model_label TEXT,
  text TEXT NOT NULL,
  issues TEXT
);
CREATE INDEX IF NOT EXISTS idx_letter_versions_app ON letter_versions(application_id, id DESC);
CREATE TABLE IF NOT EXISTS linkedin_import (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,                -- données de l'export officiel LinkedIn, normalisées (JSON)
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS profile_manual (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS candidate_profile (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  data TEXT NOT NULL,                -- JSON : profil structuré (voir src/profile)
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resumes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  label TEXT NOT NULL,
  filename TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL UNIQUE,
  text TEXT NOT NULL,                -- texte brut extrait du PDF
  analysis TEXT,                     -- JSON : points forts / orientation du CV
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS job_offers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT NOT NULL,              -- francetravail | manual | careersite:<nom> ...
  source_id TEXT,                    -- identifiant d'offre côté source
  url TEXT,
  url_key TEXT,                      -- URL normalisée (dédoublonnage)
  title TEXT NOT NULL,
  company TEXT,
  location TEXT,
  insee TEXT,
  latitude REAL,
  longitude REAL,
  contract_type TEXT,
  salary TEXT,
  description TEXT,
  skills TEXT,                       -- JSON array
  experience TEXT,
  remote TEXT,
  published_at TEXT,
  contact_email TEXT,                -- uniquement si fourni publiquement par l'offre
  apply_url TEXT,
  fingerprint TEXT NOT NULL,         -- entreprise + titre + lieu normalisés
  content_hash TEXT NOT NULL,        -- empreinte du contenu de l'annonce
  raw TEXT,                          -- JSON brut de la source
  discovered_at TEXT NOT NULL,
  match_score INTEGER,
  score_breakdown TEXT,              -- JSON : sous-scores pondérés
  why_match TEXT,
  vigilance TEXT,
  recommended_resume_id INTEGER REFERENCES resumes(id),
  scored_by TEXT                     -- 'ai' | 'heuristic'
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_job_source ON job_offers(source, source_id) WHERE source_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_job_url ON job_offers(url_key) WHERE url_key IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS ux_job_fingerprint ON job_offers(fingerprint);
CREATE INDEX IF NOT EXISTS ix_job_hash ON job_offers(content_hash);

CREATE TABLE IF NOT EXISTS applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id INTEGER NOT NULL UNIQUE REFERENCES job_offers(id),
  company TEXT,
  job_title TEXT,
  url TEXT,
  status TEXT NOT NULL DEFAULT 'DISCOVERED' CHECK (status IN ('DISCOVERED','REVIEW','READY','APPROVED','APPLIED','REJECTED','INTERVIEW','OFFER','CLOSED')),
  match_score INTEGER,
  cv_used TEXT,                      -- chemin / libellé du CV retenu
  cv_resume_id INTEGER REFERENCES resumes(id),
  cv_variant TEXT NOT NULL DEFAULT 'original',  -- original | adapted (même contenu, réordonné)
  cover_letter TEXT,
  email_subject TEXT,
  email_body TEXT,
  applied_at TEXT,
  response_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_app_status ON applications(status);

CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER REFERENCES applications(id),
  company TEXT,
  name TEXT,
  email TEXT,
  phone TEXT,
  role TEXT,
  source TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER REFERENCES applications(id),
  direction TEXT NOT NULL,           -- in | out
  message_id TEXT,
  from_addr TEXT,
  subject TEXT,
  received_at TEXT,
  category TEXT,                     -- REFUSAL | INTERVIEW | INFO_REQUEST | AVAILABILITY | POSITIVE | AUTO_REPLY | OTHER
  snippet TEXT,
  processed_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_email_msg ON email_events(message_id) WHERE message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS action_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  source TEXT,
  offer TEXT,
  action TEXT NOT NULL,
  result TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                -- offer | applied | reply | digest
  ref_id INTEGER NOT NULL,           -- job_id, application_id, email_event id ou 0
  sent_at TEXT NOT NULL,
  transport TEXT,
  UNIQUE (kind, ref_id)
);

CREATE TABLE IF NOT EXISTS application_revisions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  at TEXT NOT NULL,
  field TEXT NOT NULL,               -- cover_letter | email_subject | email_body | cv_variant | cv_resume_id | letter_mode
  old_value TEXT,
  new_value TEXT,
  actor TEXT NOT NULL DEFAULT 'candidat'   -- candidat | agent
);
CREATE INDEX IF NOT EXISTS ix_rev_app ON application_revisions(application_id);

-- Instantanés de ce qui a été validé (approved) puis réellement envoyé (sent) : base de l'Application Pack.
CREATE TABLE IF NOT EXISTS application_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  kind TEXT NOT NULL CHECK (kind IN ('approved','sent')),
  at TEXT NOT NULL,
  cv_resume_id INTEGER,
  cv_label TEXT,
  cv_sha256 TEXT,                    -- empreinte du PDF d'origine
  cv_variant TEXT,
  cv_arrangement TEXT,               -- JSON : CV adapté exact (réordonnancement), pour le régénérer à l'identique
  letter_mode TEXT,
  cover_letter TEXT,
  email_subject TEXT,
  email_body TEXT,
  recipient TEXT
);
CREATE INDEX IF NOT EXISTS ix_snap_app ON application_snapshots(application_id, kind);

CREATE TABLE IF NOT EXISTS interview_preps (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id),
  data TEXT NOT NULL,
  by TEXT NOT NULL,                  -- rules | ai
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS interview_practice (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  analysis TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS refusal_insights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL UNIQUE REFERENCES applications(id),
  reason TEXT,                       -- raison explicite (extrait du message ou saisie)
  skills TEXT,                       -- JSON : ids de compétences citées
  experience_level TEXT,
  profile_type TEXT,
  source TEXT NOT NULL,              -- email | manual
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- résultat de la vérification locale des annonces (en ligne / expirée / fermée / non vérifiable) : jamais de contournement
CREATE TABLE IF NOT EXISTS offer_checks (
  job_id INTEGER PRIMARY KEY REFERENCES job_offers(id),
  status TEXT NOT NULL,
  checked_at TEXT NOT NULL,
  detail TEXT
);

CREATE TABLE IF NOT EXISTS search_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  found INTEGER DEFAULT 0,
  new_offers INTEGER DEFAULT 0,
  duplicates INTEGER DEFAULT 0
);

-- v0.17 : journal fiable des étapes d'une candidature (statuts, appel, entretien, relance, réponse) : alimente la chronologie et les bilans
CREATE TABLE IF NOT EXISTS app_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER NOT NULL REFERENCES applications(id),
  at TEXT NOT NULL,
  kind TEXT NOT NULL,                -- created | status | appel | entretien | relance | reponse
  from_status TEXT,
  to_status TEXT,
  detail TEXT
);
CREATE INDEX IF NOT EXISTS ix_app_events_app ON app_events(application_id, at);
CREATE INDEX IF NOT EXISTS ix_app_events_at ON app_events(kind, at);

-- listes de tâches : par candidature (application_id) ou générales (application_id NULL, rangées par catégorie)
CREATE TABLE IF NOT EXISTS checklists (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  application_id INTEGER REFERENCES applications(id),
  title TEXT NOT NULL,
  category TEXT,                     -- cv | linkedin | candidatures | relances | entretiens | perso (listes générales)
  template_id INTEGER,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_checklists_app ON checklists(application_id);

-- tâches : dans une liste (checklist_id), ou libres et datées (planning) ; liées éventuellement à une candidature
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  checklist_id INTEGER REFERENCES checklists(id),
  application_id INTEGER REFERENCES applications(id),
  title TEXT NOT NULL,
  description TEXT,
  due_on TEXT,                       -- AAAA-MM-JJ
  priority TEXT NOT NULL DEFAULT 'normal',   -- low | normal | high
  done_at TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_tasks_due ON tasks(due_on);
CREATE INDEX IF NOT EXISTS ix_tasks_list ON tasks(checklist_id);
CREATE INDEX IF NOT EXISTS ix_tasks_app ON tasks(application_id);

CREATE TABLE IF NOT EXISTS checklist_templates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  items TEXT NOT NULL,               -- JSON : [{ title, offsetDays? , priority? }]
  builtin INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

-- notes libres : pistes d'entreprises, contacts à approcher, idées ; liées éventuellement à une entreprise ou une candidature
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT,
  body TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'note', -- note | piste | contact | idee
  company TEXT,
  application_id INTEGER REFERENCES applications(id),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_notes_app ON notes(application_id);

-- bilans (hebdomadaire / mensuel) et objectifs de la semaine
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                -- week | month
  period TEXT NOT NULL,              -- 2026-W44 | 2026-10
  went_well TEXT,
  to_improve TEXT,
  goals_next TEXT,
  mood INTEGER,
  network_contacts INTEGER,
  notes TEXT,
  week_goals TEXT,
  week_priorities TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (kind, period)
);

-- préparation d'entretien saisie par l'utilisateur (séparée de interview_preps, régénéré en entier par l'IA)
CREATE TABLE IF NOT EXISTS interview_notes (
  application_id INTEGER PRIMARY KEY REFERENCES applications(id),
  company_knowledge TEXT,
  pitch TEXT,
  achievements TEXT,
  questions TEXT,
  interviewers TEXT,
  format TEXT,
  debrief TEXT,
  updated_at TEXT NOT NULL
);
`;
