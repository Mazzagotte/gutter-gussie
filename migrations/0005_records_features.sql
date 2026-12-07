-- Regions, honors & awards (incl. year bars), memorial dates and portal settings.

-- Each local club belongs to a region (Eastern / Central / Western). Used to group and filter; everyone sees everyone.
ALTER TABLE clubs ADD COLUMN region TEXT NOT NULL DEFAULT '';

-- When she passed, if known: YYYY-MM-DD or YYYY. (The old sheet's wording stays in status_note.)
ALTER TABLE bowlers ADD COLUMN deceased_date TEXT NOT NULL DEFAULT '';

-- Honors & awards. kind: bar | hall_of_fame | champion | game | series | other
--   bar: title "15-year bar", milestone = 15; year = year it was handed out, NULL = owed (not given yet)
--   champion: title e.g. "Singles, Division 1"; score = the winning score
--   game / series: a 200+ game or high series (score, on_date, where in detail)
-- bowler_id is empty when the name couldn't be matched to one record yet (name keeps it until it's linked).
CREATE TABLE IF NOT EXISTS honors (
  id          INTEGER PRIMARY KEY,
  bowler_id   INTEGER REFERENCES bowlers(id) ON DELETE SET NULL,
  name        TEXT NOT NULL DEFAULT '',
  kind        TEXT NOT NULL,
  year        INTEGER,
  title       TEXT NOT NULL DEFAULT '',
  milestone   INTEGER,
  score       INTEGER,
  on_date     TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now')),
  created_by  TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS honors_bowler ON honors(bowler_id);
CREATE INDEX IF NOT EXISTS honors_kind ON honors(kind, year);

CREATE TABLE IF NOT EXISTS settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL DEFAULT ''
);
-- Year bars: the years-bowled counts that earn a bar, and the first tournament the portal tracks bars for.
-- Bars reached before that are assumed to have been handed out already.
INSERT OR IGNORE INTO settings (key, value) VALUES ('bar_milestones', '5,10,15,20,25,30,35,40,45,50');
INSERT OR IGNORE INTO settings (key, value) VALUES ('bars_tracked_from', '2027');

-- First guess at regions from where each club is; change them under Records → Clubs & regions.
UPDATE clubs SET region = 'Eastern' WHERE name IN ('Idaho Falls','Pocatello','Blackfoot','Bear Lake','Malad','Preston','Soda Springs',
  'Rexburg','Rigby','Salmon','Challis','Lost River','Power Co.','Fremont Co.','Teton Valley') AND region = '';
UPDATE clubs SET region = 'Central' WHERE name IN ('Twin Falls','Jerome','Buhl','Filer','Gooding','Mini-Cassia','Lincoln County','Wood River') AND region = '';
UPDATE clubs SET region = 'Western' WHERE name IN ('Ada County','Meridian','Nampa','Caldwell','Emmett','Homedale','Weiser','McCall',
  'Elmore County','Nyssa','Greater Ontario') AND region = '';
