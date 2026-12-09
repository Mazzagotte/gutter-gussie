-- 200 games, one row per game, so a member's count can be checked game by game.
-- bowlers.games_200 stays as the count shown everywhere; the Worker keeps it equal to her rows here.
--
-- needs_data says why a row still needs a person (blank when it's settled):
--   year_unknown   a real game, but the year isn't known (the old "1972-1979" column)
--   unclear_entry  the old list has something that isn't a plain score ("DUP PIN", a year typed in)
--   no_bowler      no single bowler matched the name / GG# on the old list
--   check_match    linked by GG# or name, but the name on the list differs from her record
CREATE TABLE IF NOT EXISTS game_200s (
  id          INTEGER PRIMARY KEY,
  bowler_id   INTEGER REFERENCES bowlers(id) ON DELETE SET NULL,
  year        INTEGER,                         -- NULL when not known
  year_range  TEXT NOT NULL DEFAULT '',        -- e.g. 1972-1979 when the year isn't known
  site        TEXT NOT NULL DEFAULT '',        -- host site as listed, e.g. Jerome
  score       INTEGER,                         -- NULL only for an unclear entry
  needs_data  TEXT NOT NULL DEFAULT '',
  note        TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT '',        -- which old list, or "Portal"
  import_key  TEXT UNIQUE,                     -- list|row|column|game, so an import can't be loaded twice
  list_name   TEXT NOT NULL DEFAULT '',        -- as written on the old list
  list_gg     INTEGER,
  list_club   TEXT NOT NULL DEFAULT '',
  raw         TEXT NOT NULL DEFAULT '',        -- the cell exactly as written
  candidates  TEXT NOT NULL DEFAULT '[]',      -- JSON bowler ids that might be her
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  created_by  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS game_200s_bowler ON game_200s(bowler_id);
CREATE INDEX IF NOT EXISTS game_200s_year ON game_200s(year);
CREATE INDEX IF NOT EXISTS game_200s_needs ON game_200s(needs_data);

-- Where a year bowled came from: '' = the old sheets, a tournament or typed in; '200 game' = added because she bowled a 200 that year.
ALTER TABLE bowler_years ADD COLUMN source TEXT NOT NULL DEFAULT '';
