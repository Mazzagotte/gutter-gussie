-- Field clean-up (Dec 8, 2026): one place for each fact, and no fields nobody uses.
-- Member-specific fixes (dates of passing moved out of the status note, notes on two records) were run
-- directly on the database, not stored here, because this repository is public.

-- Tournaments become the one place for host towns (the website reads them from /api/public/hosts).
--   annual: "71st annual" number when known; label: shown instead of the year when the exact year isn't known ("1970s");
--   to_confirm: host still to be confirmed; cancelled: no tournament that year, so nobody can be listed as bowling it.
ALTER TABLE tournaments ADD COLUMN annual INTEGER;
ALTER TABLE tournaments ADD COLUMN label TEXT NOT NULL DEFAULT '';
ALTER TABLE tournaments ADD COLUMN to_confirm INTEGER NOT NULL DEFAULT 0;
ALTER TABLE tournaments ADD COLUMN cancelled INTEGER NOT NULL DEFAULT 0;

-- Hosts from the website's list. Anything already typed in the portal wins.
INSERT INTO tournaments (year, location, annual, label, to_confirm, cancelled, notes) VALUES
(2028, 'Ada County', 72, '', 0, 0, ''),
(2027, 'Jerome', 71, '', 0, 0, ''),
(2026, 'Malad', 70, '', 0, 0, ''),
(2025, 'Caldwell', 69, '', 0, 0, ''),
(2024, 'Buhl', 68, '', 0, 0, ''),
(2023, 'Blackfoot', 67, '', 0, 0, ''),
(2022, 'Emmett', 66, '', 0, 0, ''),
(2021, 'Grangeville', 65, '', 0, 0, ''),
(2020, '', NULL, '', 0, 1, 'Cancelled due to COVID-19'),
(2019, 'Challis', 64, '', 0, 0, ''),
(2018, 'Salmon', 63, '', 0, 0, ''),
(2017, 'Bear Lake', 62, '', 0, 0, ''),
(2016, 'Blackfoot', 61, '', 0, 0, ''),
(2015, 'Caldwell', 60, '', 0, 0, ''),
(2014, 'Emmett', 59, '', 0, 0, ''),
(2013, 'Buhl', 58, '', 0, 0, ''),
(2012, 'Jerome', 57, '', 0, 0, ''),
(2011, 'Malad', NULL, '', 0, 0, ''),
(2010, 'Preston', NULL, '', 0, 0, ''),
(2009, 'Mountain Home', NULL, '', 0, 0, ''),
(2008, 'Homedale', NULL, '', 0, 0, ''),
(2007, 'Challis', NULL, '', 0, 0, ''),
(2006, 'Buhl', NULL, '', 0, 0, ''),
(2005, 'Blackfoot', NULL, '', 0, 0, ''),
(2004, 'Bear Lake', NULL, '', 0, 0, ''),
(2003, 'Soda Springs', NULL, '', 0, 0, ''),
(2002, 'Wood River', NULL, '', 0, 0, ''),
(2001, 'Weiser', NULL, '', 0, 0, ''),
(2000, 'Salmon', NULL, '', 0, 0, ''),
(1999, 'Preston', NULL, '', 0, 0, ''),
(1998, 'Power County', NULL, '', 0, 0, ''),
(1997, 'Nyssa', NULL, '', 0, 0, 'Nyssa, Oregon'),
(1996, 'Mountain Home', NULL, '', 0, 0, ''),
(1995, 'Lincoln County', NULL, '', 0, 0, ''),
(1994, 'Mini-Cassia', NULL, '', 0, 0, ''),
(1993, 'McCall', NULL, '', 0, 0, ''),
(1992, 'Malad', NULL, '', 0, 0, ''),
(1991, 'Lost River', NULL, '', 0, 0, ''),
(1990, 'Jerome', NULL, '', 0, 0, ''),
(1989, 'Homedale', NULL, '', 0, 0, ''),
(1988, 'Grangeville', NULL, '', 0, 0, ''),
(1987, 'Gooding', NULL, '', 0, 0, ''),
(1986, 'Filer', NULL, '', 0, 0, ''),
(1985, 'Emmett', NULL, '', 0, 0, ''),
(1984, 'Challis', NULL, '', 0, 0, ''),
(1983, 'Buhl', NULL, '', 0, 0, ''),
(1982, 'Blackfoot', NULL, '', 0, 0, ''),
(1981, 'Bear Lake', NULL, '', 0, 0, ''),
(1980, 'Wood River', NULL, '', 0, 0, ''),
(1979, 'Weiser', NULL, '1970s', 1, 0, ''),
(1977, 'Soda Springs', NULL, '', 1, 0, ''),
(1974, 'Power County', NULL, '', 1, 0, ''),
(1973, 'Blackfoot', NULL, '', 1, 0, ''),
(1968, 'Malad', NULL, '', 0, 0, ''),
(1963, 'Homedale', NULL, '', 1, 0, ''),
(1957, '', NULL, '', 0, 0, 'The first club tournament')
ON CONFLICT(year) DO UPDATE SET
  location = CASE WHEN ifnull(tournaments.location, '') = '' THEN excluded.location ELSE tournaments.location END,
  notes = CASE WHEN ifnull(tournaments.notes, '') = '' THEN excluded.notes ELSE tournaments.notes END,
  annual = ifnull(tournaments.annual, excluded.annual), label = excluded.label,
  to_confirm = excluded.to_confirm, cancelled = excluded.cancelled;

-- Never used: events (always the default text) and divisions.
ALTER TABLE tournaments DROP COLUMN events;
ALTER TABLE tournaments DROP COLUMN divisions;

-- 2020 was cancelled (COVID-19): nobody bowled it.
DELETE FROM bowler_years WHERE year = 2020;
DELETE FROM results WHERE year = 2020;
DELETE FROM unmatched_results WHERE year = 2020;

-- Scores: placing and award were never filled; titles live in Honors & awards.
ALTER TABLE results DROP COLUMN placing;
ALTER TABLE results DROP COLUMN award;

-- 200 games: a known year's site is that year's host (Tournaments). Keep a site only when the year is unknown.
UPDATE game_200s SET site = '' WHERE year IS NOT NULL;

-- Bowlers: years bowled is her list of years, and her 200-game count is counted from her 200-game list.
ALTER TABLE bowlers DROP COLUMN legacy_years_bowled;
ALTER TABLE bowlers DROP COLUMN games_200;
