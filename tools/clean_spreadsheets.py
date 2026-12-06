"""
Turn the club's old spreadsheets into seed data for the database.

    python3 tools/clean_spreadsheets.py Membership.xlsx Gutter_Gussie_Averages.xlsx seed/seed.json

Membership.xlsx  -> bowlers, clubs, years bowled (from the list of years in the Status column)
Averages.xlsx    -> tournament results 2021-2025, matched to bowlers by name

Anything that can't be settled automatically is kept and flagged in review_note
(or in the unmatched list for results) so the manager can check it on the site.
"""
import json
import re
import sys
from collections import defaultdict
from datetime import datetime

import openpyxl

THIS_YEAR = 2026

CLUB_FIX = {
    "mini cassia": "Mini-Cassia",
    "power county": "Power Co.",
    "fremont county": "Fremont Co.",
}

STATUS_WORDS = ("deceased", "inactive", "moved")

NICKNAMES = [
    ("barbara", "barb", "barbie"), ("deborah", "deb", "debbie", "debra", "debi"),
    ("katherine", "kathy", "kathryn", "kate", "katie", "cathy", "catherine", "kathleen"),
    ("susan", "sue", "suzanne", "susie", "suzie"), ("patricia", "pat", "patty", "patti", "tricia"),
    ("cynthia", "cindy"), ("elizabeth", "liz", "beth", "betty", "betsy", "lisa", "eliza"),
    ("jennifer", "jen", "jenny", "jenn"), ("christine", "chris", "christina", "chrissy", "kristine", "kris"),
    ("valerie", "val"), ("victoria", "vicki", "vicky", "vickie", "tori"), ("teresa", "terri", "terry", "theresa", "teri"),
    ("margaret", "peggy", "peg", "maggie", "marge", "margie", "meg"), ("judith", "judy", "judi"),
    ("sandra", "sandy"), ("constance", "connie"), ("beverly", "bev"), ("caroline", "carol", "carolyn", "carrie"),
    ("joanne", "jo", "joann", "joan"), ("pamela", "pam"), ("rebecca", "becky", "becca"),
    ("samantha", "sam", "sammie"), ("jacqueline", "jackie", "jacque"), ("kimberly", "kim"),
    ("melissa", "missy", "mel"), ("michelle", "shelly", "shelley", "micki"), ("dorothy", "dot", "dottie"),
    ("donna", "dona"), ("abigail", "abbie", "abby"), ("alexandra", "alex", "lexi"), ("angela", "angie", "angel"),
    ("amanda", "mandy"), ("stephanie", "steph"), ("rosemary", "rose", "rosie"), ("virginia", "ginny", "ginger"),
    ("shirley", "shirl"), ("geraldine", "gerri", "geri"), ("frances", "fran", "frannie"),
    ("lorraine", "lori", "lorie"), ("nancy", "nan"), ("jeanette", "jean", "jeannie"), ("tamara", "tammy", "tami"),
    ("annette", "ann", "anne", "annie", "anna"), ("roberta", "bobbie", "bobbi"), ("gwendolyn", "gwen"),
    ("leanne", "lee", "leann"), ("mary", "mare"), ("sharon", "shari", "sherry"), ("charlotte", "char"),
    ("vernice", "verna"), ("evelyn", "evie"), ("josephine", "jo", "josie"), ("katrina", "trina"),
]
NICK = defaultdict(set)
for group in NICKNAMES:
    for n in group:
        NICK[n].update(group)


def norm(s):
    s = str(s or "").lower()
    s = re.sub(r"[^a-z\s-]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def split_parens(text):
    """'McDonald (Hill) (Smith)' -> ('McDonald', ['Hill', 'Smith'])"""
    text = str(text or "").strip()
    inside = [p.strip() for p in re.findall(r"\(([^)]*)\)", text) if p.strip()]
    outside = re.sub(r"\([^)]*\)", "", text)
    return re.sub(r"\s+", " ", outside).strip(), inside


def two_digit_year(tok):
    n = int(tok)
    if len(tok) == 4:
        y = n
    elif n <= THIS_YEAR % 100:
        y = 2000 + n
    else:
        y = 1900 + n
    return y if 1950 <= y <= THIS_YEAR else None


def parse_status_cell(v):
    """Status column mixes years bowled, a status word and death dates.
    Returns (years[(year, uncertain)], status, status_note, leftover_note)."""
    if v is None:
        return [], "", "", ""
    if isinstance(v, (int, float)):
        y = two_digit_year(str(int(v)) if v >= 100 else f"{int(v):02d}")
        return ([(y, 0)] if y else []), "", "", ("" if y else str(v))
    text = str(v).strip()
    low = text.lower()
    pos = min([low.find(w) for w in STATUS_WORDS if w in low] or [len(text)])
    years_part, status_part = text[:pos], text[pos:].strip()
    years = []
    leftover = ""
    if re.fullmatch(r"[\d\s,.?;/-]*", years_part):
        for tok, q in re.findall(r"(\d{2,4})(\?)?", years_part):
            y = two_digit_year(tok)
            if y:
                years.append((y, 1 if q else 0))
    else:
        leftover = years_part.strip()
    status = ""
    sl = status_part.lower()
    for w in STATUS_WORDS:
        if w in sl:
            status = w
            break
    if text.strip() in ("??", "?"):
        leftover = text
    # de-duplicate (sheet has "99,99")
    seen = {}
    for y, q in years:
        seen[y] = min(q, seen.get(y, 1))
    return sorted(seen.items()), status, status_part if status else "", leftover


def parse_qualified(v):
    """-> (date_text, original_member, note)"""
    if v is None:
        return "", 0, ""
    if isinstance(v, datetime):
        if v.year > THIS_YEAR:
            return "", 0, f"Qualified date in sheet looks wrong: {v:%m/%d/%Y}"
        return v.strftime("%Y-%m-%d"), 0, ""
    text = str(v).strip()
    om = 1 if text.upper().startswith("OM") else 0
    rest = text[2:].strip() if om else text
    m = re.search(r"(\d{1,2})/(\d{1,2})/(\d{2,4})", rest)
    if m:
        mo, d, y = int(m[1]), int(m[2]), m[3]
        y = int(y) if len(y) == 4 else 1900 + int(y)
        return f"{y:04d}-{mo:02d}-{d:02d}", om, ""
    m = re.search(r"\b(19\d\d|20\d\d)\b", rest)
    if m:
        return m[1], om, ""
    m = re.search(r"Yr\.?\s*(\d\d)", rest)
    if m:
        return str(1900 + int(m[1])), om, f"Qualified: {text}"
    return "", om, ("" if not rest else f"Qualified: {text}")


def text_status(text):
    low = text.lower()
    for w in STATUS_WORDS:
        if w in low:
            return w
    return ""


def load_members(path):
    wb = openpyxl.load_workbook(path, data_only=True)
    ws = wb["Membership"]
    clubs = {}
    bowlers = []
    for r in ws.iter_rows(min_row=2, values_only=True):
        if not any(v is not None and str(v).strip() for v in r):
            continue
        r = list(r) + [None] * 10
        club_raw, last_raw, first_raw, status_raw, gg_raw, qual_raw, gs_raw, yp_raw = r[:8]
        extra = [str(x).strip() for x in r[8:] if x is not None and str(x).strip()]

        review, notes = [], []
        club = re.sub(r"\s+", " ", str(club_raw or "").strip())
        club = CLUB_FIX.get(club.lower(), club)
        if club and club.lower() not in clubs:
            clubs[club.lower()] = club
        club = clubs.get(club.lower(), "")

        last_text = "" if isinstance(last_raw, bool) or last_raw is None else str(last_raw)
        last, prev = split_parens(last_text)
        first = re.sub(r"\s+", " ", str(first_raw or "").strip())
        if not last:
            review.append("Last name missing in old sheet")

        gg = None
        if isinstance(gg_raw, (int, float)):
            gg = int(gg_raw)
        elif gg_raw is not None:
            nums = re.findall(r"\d+", str(gg_raw))
            gg = int(nums[0]) if nums else None
            review.append(f"GG# in sheet was '{gg_raw}'")

        years, status, status_note, leftover = parse_status_cell(status_raw)
        if leftover:
            notes.append(leftover)
        if any(q for _, q in years):
            review.append("Some years bowled had a '?' in the old sheet")
        if status_note and "?" in status_note:
            review.append(f"Status unsure in old sheet: '{status_note}'")

        qdate, om, qnote = parse_qualified(qual_raw)
        if qnote:
            (review if "wrong" in qnote else notes).append(qnote)

        score = None
        if isinstance(gs_raw, (int, float)) and gs_raw >= 100:
            score = int(gs_raw)
        elif isinstance(gs_raw, str) and gs_raw.strip().isdigit():
            score = int(gs_raw.strip())
        elif gs_raw is not None:
            t = gs_raw.strftime("%m/%d/%Y") if isinstance(gs_raw, datetime) else str(gs_raw).strip()
            st = text_status(t)
            if st:
                status = status or st
                status_note = status_note or t
            else:
                notes.append(t)

        legacy = None
        if isinstance(yp_raw, (int, float)):
            legacy = int(yp_raw)
        elif yp_raw is not None and not isinstance(yp_raw, datetime):
            t = str(yp_raw).strip()
            st = text_status(t)
            if st:
                status = status or st
                if not status_note or status_note.lower() == st:
                    status_note = t
            elif t:
                notes.append(f"Years participated: {t}")

        for t in extra:
            st = text_status(t)
            if st and not status:
                status, status_note = st, t
            else:
                notes.append(t)

        if status_note.strip().lower() == status:
            status_note = ""

        bowlers.append({
            "gg": gg, "first": first, "last": last, "prev": ", ".join(prev), "club": club,
            "qdate": qdate, "om": om, "score": score, "status": status, "status_note": status_note,
            "legacy": legacy, "notes": "; ".join(notes), "review": review, "years": years,
        })

    # GG numbers shared by more than one bowler
    by_gg = defaultdict(list)
    for i, b in enumerate(bowlers):
        if b["gg"] is not None:
            by_gg[b["gg"]].append(i)
    for gg, idxs in by_gg.items():
        if len(idxs) > 1:
            for i in idxs:
                others = ", ".join(f"{bowlers[j]['first']} {bowlers[j]['last']}" for j in idxs if j != i)
                bowlers[i]["conflict"] = 1
                bowlers[i]["review"].append(f"GG# {gg} is also on: {others}")
    return sorted(clubs.values()), bowlers


def first_variants(first):
    f, inside = split_parens(first)
    out = set()
    words = [w for w in norm(f).split() if len(w) > 1]  # drop initials like "R."
    if words:
        out.add(words[0])
        out.add(" ".join(words))
    for p in inside:
        w = norm(p).split()
        if w:
            out.add(w[0])
    for w in list(out):
        out |= NICK.get(w, set())
    return out


def last_variants(b):
    out = set()
    for name in [b["last"]] + [p for p in b["prev"].split(", ") if p]:
        n = norm(name)
        if n:
            out.add(n)
            out.add(n.replace("-", " "))
            out.update(p for p in re.split(r"[\s-]", n) if len(p) > 2)
    return out


def edit1(a, b):
    if abs(len(a) - len(b)) > 1 or a == b:
        return a == b
    if len(a) == len(b):
        return sum(x != y for x, y in zip(a, b)) == 1
    if len(a) > len(b):
        a, b = b, a
    return any(b[:i] + b[i + 1:] == a for i in range(len(b)))


def load_results(path, bowlers):
    by_last = defaultdict(set)
    firsts = []
    for i, b in enumerate(bowlers):
        for l in last_variants(b):
            by_last[l].add(i)
        firsts.append(first_variants(b["first"]))

    wb = openpyxl.load_workbook(path, data_only=True)
    results, unmatched = [], []
    stats = defaultdict(int)
    for ws in wb.worksheets:
        if not re.fullmatch(r"\d{4}", ws.title):
            continue
        year = int(ws.title)
        for r in ws.iter_rows(values_only=True):
            name = r[0]
            if not name or str(name).strip().lower() == "name":
                continue
            vals = [int(x) if isinstance(x, (int, float)) else None for x in r[1:5]]
            e1, e2, e3, total = vals
            given = sum(x is not None for x in (e1, e2, e3))
            if given == 3 and total is None:
                total = e1 + e2 + e3
            elif 0 < given < 3:
                total = None  # missed an event: not a full 9 games, doesn't count toward the 27-game average
            words = norm(name).split()
            if len(words) < 2:
                continue
            fn, ln = words[0], " ".join(words[1:])
            lasts = set()
            for key in {ln, ln.replace("-", " "), words[-1]}:
                lasts |= by_last.get(key, set())
            exact = [i for i in lasts if fn in firsts[i]]
            if len(exact) > 1:
                bowled = [i for i in exact if any(y == year for y, _ in bowlers[i]["years"])]
                if len(bowled) >= 1:
                    exact = bowled
                if len(exact) > 1:
                    alive = [i for i in exact if bowlers[i]["status"] != "deceased"]
                    exact = alive or exact
            if len(exact) == 1:
                results.append([exact[0], year, e1, e2, e3, total])
                stats["matched"] += 1
                continue
            cands = exact
            if not cands:
                cands = [i for i in lasts if any(edit1(fn, f) for f in firsts[i])]
            if not cands:
                cands = [i for i, f in enumerate(firsts) if fn in f and any(edit1(ln, l) for l in last_variants(bowlers[i]))]
            stats["several" if len(exact) > 1 else "none"] += 1
            unmatched.append({"year": year, "name": str(name).strip(), "e1": e1, "e2": e2, "e3": e3,
                              "total": total, "candidates": cands[:8]})
    return results, unmatched, dict(stats)


def main(members_path, averages_path, out_path):
    clubs, bowlers = load_members(members_path)
    results, unmatched, stats = load_results(averages_path, bowlers)
    # a matched result means she bowled that year
    for bi, year, *_ in results:
        if year not in {y for y, _ in bowlers[bi]["years"]}:
            bowlers[bi]["years"].append((year, 0))
    club_ids = {c: i + 1 for i, c in enumerate(clubs)}
    out = {
        "clubs": clubs,
        # id = position + 1
        "bowler_fields": ["gg_number", "gg_conflict", "first_name", "last_name", "previous_names", "club_id",
                          "qualified_date", "original_member", "qualifying_score", "status", "status_note",
                          "legacy_years_bowled", "notes", "review_note"],
        "bowlers": [[b["gg"], b.get("conflict", 0), b["first"], b["last"], b["prev"], club_ids.get(b["club"]),
                     b["qdate"], b["om"], b["score"], b["status"], b["status_note"], b["legacy"], b["notes"],
                     "; ".join(b["review"])] for b in bowlers],
        "years": [[i + 1, y, q] for i, b in enumerate(bowlers) for y, q in sorted(b["years"])],
        "results": [[bi + 1, year, e1, e2, e3, total] for bi, year, e1, e2, e3, total in results],
        "unmatched": [[u["year"], u["name"], u["e1"], u["e2"], u["e3"], u["total"],
                       json.dumps([c + 1 for c in u["candidates"]])] for u in unmatched],
    }
    with open(out_path, "w") as f:
        json.dump(out, f, separators=(",", ":"))
    print(f"clubs {len(clubs)}, bowlers {len(bowlers)}, years {len(out['years'])}, "
          f"results {len(results)}, unmatched {len(unmatched)} {stats}, "
          f"gg conflicts {sum(1 for b in bowlers if b.get('conflict'))}, "
          f"flagged {sum(1 for b in bowlers if b['review'])}")


if __name__ == "__main__":
    main(*sys.argv[1:4])
