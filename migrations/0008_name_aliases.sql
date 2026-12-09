-- Names a person linked to a member by hand ("Kym Son" → Kym Lewis), so the same spelling matches by itself next time.
-- alias_key is the name as the matcher reads it (src/names.js aliasKey): "SON, KYM" and "Kym Son" share one key.
CREATE TABLE name_aliases (
  id          INTEGER PRIMARY KEY,
  alias_key   TEXT NOT NULL,
  alias       TEXT NOT NULL DEFAULT '',
  bowler_id   INTEGER NOT NULL REFERENCES bowlers(id) ON DELETE CASCADE,
  source      TEXT NOT NULL DEFAULT '',
  created_by  TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (alias_key, bowler_id)
);
CREATE INDEX name_aliases_bowler ON name_aliases (bowler_id);
