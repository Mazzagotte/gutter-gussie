-- When an import links an honor to a member by a close (not exact) name match, it says why here,
-- e.g. "First name sounds alike (Kelsie / Kelsey) · Same club (Ada County)". Blank once a person saves the honor.
ALTER TABLE honors ADD COLUMN match_note TEXT NOT NULL DEFAULT '';
