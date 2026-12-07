-- Director Portal sign-in (same approach as the Ada County USBC portal) and a record of every change.

CREATE TABLE IF NOT EXISTS portal_users (
  id                    INTEGER PRIMARY KEY,
  username              TEXT NOT NULL UNIQUE COLLATE NOCASE,
  first_name            TEXT NOT NULL DEFAULT '',
  last_name             TEXT NOT NULL DEFAULT '',
  email                 TEXT NOT NULL DEFAULT '',
  title                 TEXT NOT NULL DEFAULT '',   -- e.g. "Tournament Director", "Eastern Director"
  role                  TEXT NOT NULL DEFAULT 'director' CHECK (role IN ('manager', 'editor', 'director')),
  password_salt         TEXT NOT NULL,
  password_hash         TEXT NOT NULL,
  must_change_password  INTEGER NOT NULL DEFAULT 1 CHECK (must_change_password IN (0, 1)),
  disabled              INTEGER NOT NULL DEFAULT 0 CHECK (disabled IN (0, 1)),
  created_at            TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at         TEXT
);

-- Only a hash of each session token is stored; the token itself lives in the browser cookie.
CREATE TABLE IF NOT EXISTS portal_sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     INTEGER NOT NULL REFERENCES portal_users(id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS portal_sessions_user ON portal_sessions(user_id);
CREATE INDEX IF NOT EXISTS portal_sessions_expires ON portal_sessions(expires_at);

-- Failed sign-ins, to lock out password guessing for a while.
CREATE TABLE IF NOT EXISTS portal_login_attempts (
  key           TEXT PRIMARY KEY,
  failures      INTEGER NOT NULL,
  window_start  INTEGER NOT NULL,
  locked_until  INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS activity (
  id           INTEGER PRIMARY KEY,
  at           TEXT NOT NULL DEFAULT (datetime('now')),
  user_id      INTEGER,
  user_name    TEXT NOT NULL DEFAULT '',
  action       TEXT NOT NULL,          -- e.g. bowler.update, scores.upload, bowler.merge
  target_type  TEXT NOT NULL DEFAULT '',
  target_id    INTEGER,
  summary      TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS activity_at ON activity(at);
CREATE INDEX IF NOT EXISTS activity_target ON activity(target_type, target_id);
CREATE INDEX IF NOT EXISTS activity_user ON activity(user_id);
