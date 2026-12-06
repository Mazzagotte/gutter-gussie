-- Pairs of bowlers someone checked and confirmed are two different people
-- (so the "possible duplicates" cleanup queue stops showing them). bowler_a < bowler_b.
CREATE TABLE IF NOT EXISTS not_duplicates (
  bowler_a  INTEGER NOT NULL,
  bowler_b  INTEGER NOT NULL,
  PRIMARY KEY (bowler_a, bowler_b)
) WITHOUT ROWID;
