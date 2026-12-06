-- Club records: bowlers, years bowled, tournament years and results.
-- Replaces the Membership and Averages spreadsheets.

CREATE TABLE IF NOT EXISTS clubs (
  id    INTEGER PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE COLLATE NOCASE
);

CREATE TABLE IF NOT EXISTS bowlers (
  id                   INTEGER PRIMARY KEY,
  gg_number            INTEGER,              -- Gutter Gussie #. Not UNIQUE yet: the old sheet has numbers shared by two people (see gg_conflict)
  gg_conflict          INTEGER NOT NULL DEFAULT 0,  -- 1 = another bowler has the same GG#; needs checking
  first_name           TEXT NOT NULL DEFAULT '',
  last_name            TEXT NOT NULL DEFAULT '',
  previous_names       TEXT NOT NULL DEFAULT '', -- maiden / earlier names, comma-separated, searchable
  club_id              INTEGER REFERENCES clubs(id),
  address              TEXT NOT NULL DEFAULT '',
  city                 TEXT NOT NULL DEFAULT '',
  state                TEXT NOT NULL DEFAULT '',
  zip                  TEXT NOT NULL DEFAULT '',
  phone                TEXT NOT NULL DEFAULT '',
  email                TEXT NOT NULL DEFAULT '',
  usbc_number          TEXT NOT NULL DEFAULT '',
  qualified_date       TEXT NOT NULL DEFAULT '', -- YYYY-MM-DD, or YYYY when only the year is known
  original_member      INTEGER NOT NULL DEFAULT 0, -- OM
  qualifying_score     INTEGER,                    -- qualifying game or series
  status               TEXT NOT NULL DEFAULT '',   -- '' (not recorded) | active | inactive | moved | deceased
  status_note          TEXT NOT NULL DEFAULT '',   -- e.g. "deceased March 2, 1997"
  legacy_years_bowled  INTEGER,                    -- "Years Participated" from the old sheet, used when the year list is shorter
  usbc_average         INTEGER,                    -- used when she has fewer than 3 years bowled
  usbc_average_season  TEXT NOT NULL DEFAULT '',
  games_200            INTEGER NOT NULL DEFAULT 0, -- number of 200 games
  notes                TEXT NOT NULL DEFAULT '',
  review_note          TEXT NOT NULL DEFAULT '',   -- things the import couldn't settle; cleared when checked
  created_at           TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at           TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS bowlers_gg    ON bowlers(gg_number);
CREATE INDEX IF NOT EXISTS bowlers_last  ON bowlers(last_name COLLATE NOCASE);
CREATE INDEX IF NOT EXISTS bowlers_club  ON bowlers(club_id);

-- One row per year a bowler bowled the state tournament.
CREATE TABLE IF NOT EXISTS bowler_years (
  bowler_id  INTEGER NOT NULL REFERENCES bowlers(id) ON DELETE CASCADE,
  year       INTEGER NOT NULL,
  uncertain  INTEGER NOT NULL DEFAULT 0,  -- old sheet had a "?" next to this year
  PRIMARY KEY (bowler_id, year)
) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS bowler_years_year ON bowler_years(year);

CREATE TABLE IF NOT EXISTS tournaments (
  year       INTEGER PRIMARY KEY,
  location   TEXT NOT NULL DEFAULT '',
  dates      TEXT NOT NULL DEFAULT '',
  events     TEXT NOT NULL DEFAULT 'Event 1, Event 2, Event 3',
  divisions  TEXT NOT NULL DEFAULT '',
  notes      TEXT NOT NULL DEFAULT ''
);

-- A bowler's scores in one tournament year (3 events x 3 games).
CREATE TABLE IF NOT EXISTS results (
  id         INTEGER PRIMARY KEY,
  bowler_id  INTEGER NOT NULL REFERENCES bowlers(id) ON DELETE CASCADE,
  year       INTEGER NOT NULL,
  event1     INTEGER,
  event2     INTEGER,
  event3     INTEGER,
  total      INTEGER,
  placing    TEXT NOT NULL DEFAULT '',
  award      TEXT NOT NULL DEFAULT '',
  UNIQUE (bowler_id, year)
);
CREATE INDEX IF NOT EXISTS results_year ON results(year);

-- Standings rows that couldn't be matched to one bowler; the manager picks the right bowler.
CREATE TABLE IF NOT EXISTS unmatched_results (
  id          INTEGER PRIMARY KEY,
  year        INTEGER NOT NULL,
  name        TEXT NOT NULL,
  event1      INTEGER,
  event2      INTEGER,
  event3      INTEGER,
  total       INTEGER,
  candidates  TEXT NOT NULL DEFAULT '[]'  -- JSON list of possible bowler ids
);
