-- Membership applications from the website's Join form, reviewed in the Director Portal.
-- Proof files (recap / standing sheets) are kept in the private R2 bucket gutter-gussie-proofs.

CREATE TABLE IF NOT EXISTS applications (
  id             INTEGER PRIMARY KEY,
  ref            TEXT NOT NULL UNIQUE,                 -- shown to the applicant, e.g. GG-7K3QDM
  status         TEXT NOT NULL DEFAULT 'uploading',    -- uploading (files still coming) → new → approved | declined
  full_name      TEXT NOT NULL,
  email          TEXT NOT NULL,
  phone          TEXT NOT NULL,
  street         TEXT NOT NULL,
  address_line2  TEXT NOT NULL DEFAULT '',
  city           TEXT NOT NULL,
  state          TEXT NOT NULL,
  zip            TEXT NOT NULL,
  association    TEXT NOT NULL,                        -- local club or association, as they typed it
  event_name     TEXT NOT NULL,                        -- league or tournament of the qualifying score
  director       TEXT NOT NULL,                        -- its secretary or tournament director
  score_date     TEXT NOT NULL,                        -- YYYY-MM-DD
  score_type     TEXT NOT NULL,                        -- game | series
  score          INTEGER NOT NULL,
  proof_method   TEXT NOT NULL,                        -- upload | mail
  file_count     INTEGER NOT NULL DEFAULT 0,           -- files they said they'd upload
  proof_ok       INTEGER NOT NULL DEFAULT 0,           -- club checked the recap / standing sheet
  fee_paid       INTEGER NOT NULL DEFAULT 0,           -- $20 fee received
  notes          TEXT NOT NULL DEFAULT '',
  bowler_id      INTEGER,                              -- the bowler record made (or matched) on approval
  decided_by     TEXT NOT NULL DEFAULT '',
  decided_at     TEXT,
  upload_token   TEXT,                                 -- hash of the one-time token for sending files; cleared when done
  ip_hash        TEXT NOT NULL DEFAULT '',             -- for the per-connection limit; not the address itself
  created_at     INTEGER NOT NULL,
  submitted_at   INTEGER
);
CREATE INDEX IF NOT EXISTS applications_status ON applications(status, submitted_at);
CREATE INDEX IF NOT EXISTS applications_ip ON applications(ip_hash, created_at);

CREATE TABLE IF NOT EXISTS application_files (
  id              INTEGER PRIMARY KEY,
  application_id  INTEGER NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
  key             TEXT NOT NULL UNIQUE,                -- object key in R2
  name            TEXT NOT NULL,
  type            TEXT NOT NULL,
  size            INTEGER NOT NULL,
  created_at      INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS application_files_app ON application_files(application_id);
