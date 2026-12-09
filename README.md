# Idaho Gutter Gussie Club — guttergussie.mazzagotte.dev

Mockup of the club website, plus the **Director Portal** at **/manage** (sign in at **/login**).

The public pages are static files. A small Worker handles `/api/*` and guards `/manage/*`. Club records (bowlers, years bowled, tournament scores, 27-game averages) are stored in the `gutter-gussie` D1 database.


## Director Portal sign-in

It works like the Ada County USBC portal:

- **Accounts:** a manager adds each person under **People & access** with a username and a temporary password. The person must choose their own password (at least 12 characters) the first time they sign in.
- **Roles:**
  - **Manager:** everything, including merging records, deleting applications, adding people, changing roles and resetting passwords.
  - **Editor:** can change bowlers, tournaments, scores, applications and cleanup. Can't merge records.
  - **Director:** sees everything but can't change anything.
- **Sessions:** last 12 hours, or 30 days with "Keep me signed in". The browser keeps an HttpOnly cookie, and only a hash of it is stored. Changing someone's role, turning their sign-in off, or resetting their password signs them out everywhere.
- **Lockout:** 5 wrong passwords for one username, or 20 from one address, locks sign-in for 15 minutes.
- **Change history:** every change records who made it and when. It shows on each bowler's History tab and under People & access → Change history.
- **Passwords:** hashed with PBKDF2-SHA256 (100,000 iterations, random salt).

**First manager, or if every manager is locked out:**

```bash
python3 tools/create_manager.py <username> "First Last" > first-manager.sql   # prints the temporary password
npx wrangler d1 execute DB --remote --file first-manager.sql
```

## Club records (Records menu)

- **Year bars:** a bar is earned at each milestone of state tournaments bowled (set under Year bars → How bars work; default 5, 10, 15 … 50). Bars reached before the "track from" year (default 2027) are assumed handed out. The page lists:
  - **Owed now:** reached from then on and not marked given, or marked owed on a member's record. Select bars and mark them given for a year.
  - **Coming up:** one tournament away, recent bowlers first. Downloads as CSV.
  - **Handed out:** bars recorded as given.
- **Honors & awards:** Hall of Fame, champion titles, high games and series, and other honors, each linked to a member's record (her Honors & bars tab). A manager can import the Hall of Fame and past champions from the public site once. Names that don't match exactly one member are kept as "not linked", and you link them by editing. Team titles aren't imported.
- **200 games:** one row per game (table `game_200s`), shown on each member's **200 games** tab and under Records → 200 games (by year, most 200 games). Her 200-game count is always the number of her games, so it's never typed in. Adding a game with a year also adds that year to her years bowled, shown as a purple year (`bowler_years.source = '200 game'`). A zero on the old lists means "no 200 game", never "bowled".
- **Needs data:** old entries a person has to settle, listed under Records → Needs data and counted on the Overview:
  - *Year unknown:* the old "1972–1979" column. Counted in her total; enter the year when it's found.
  - *Unclear entry:* not a plain score on the old list ("DUP PIN", a year typed in). Not counted until it's read.
  - *No bowler matched:* nobody, or more than one person, fits the name/GG#. Not counted until linked.
  - *Check the match:* linked, but the name on the old list differs from her record. Counted; confirm or relink.
- **Loading the old 200-game lists (one time, manager):**
  ```bash
  python3 tools/clean_200_games.py "1979 to 1988.docx" "1989 to 1999.docx" "2000 TO 2013.docx" "200 GAMES Master.xlsx" games200.json
  ```
  Then Records → 200 games → choose `games200.json`, check the preview, and import. Loading it again adds nothing. Never commit `games200.json` (member names).
- **Disclaimer:** historical records are a work in progress, so a notice shows on bowler records, Records, 200 games, Needs data and the annual report, and on the public site's Tournament, Our Story and Hall of Fame pages.
- **Mailing lists:** filter by living, active, bowled recently, region and club. Export as a CSV, Avery 5160/8160 mailing labels (print at actual size), or a copied email list for BCC. Deceased members are never included.
- **In memoriam:** deceased members by year of passing (from "Date of passing" on her record, or the old sheet's note).
- **Annual report:** a printable page per tournament year: turnout and its 12-year trend, regions, top totals, first-timers, new members, members lost, bars earned and given, honors.
- **Clubs & regions:** each club's region (Eastern, Central or Western), used for grouping and filters. Everyone can see every member.

## Home page "By the numbers"

The strip under the home page hero reads `/api/public/stats` (no sign-in, counts only, cached 15 minutes). Nothing is typed into the page:

- **Gussies since 1957:** every member record. Shown rounded down (e.g. 13,600+) while duplicates are being cleaned up.
- **Active members:** different bowlers in the last 5 tournaments with bowlers recorded.
- **Annual tournaments:** the annual number of the latest tournament with bowlers recorded. The heading ("Seventy tournaments of Gussies.") follows it.
- **200 games bowled:** every game with a real score, linked to a member or not; unclear entries wait. Shown rounded down.
- **New Gussies:** qualified this calendar year (Mountain time); last year's count until the first new member is entered.

If the call fails, the strip hides itself. To stop rounding a total, change `roundDown` in `public/stats.js`.

## Membership applications

The Join form on the public site sends applications to the portal (**Applications** in the menu).

1. **The applicant sends the form.** It goes in three steps: create the application, upload each proof file, then mark it complete. Proof files go to the private R2 bucket `gutter-gussie-proofs`, and only signed-in portal users can open them.
2. **The server checks everything the form checks**, plus a hidden bot field, a minimum fill time, and a limit of 5 applications per connection per hour (15 per day).
3. **Optional human check:** set `TURNSTILE_SITE_KEY` (text) and `TURNSTILE_SECRET` (secret) in the Worker's dashboard settings to turn on Cloudflare Turnstile. The form shows the check automatically.
4. **In the portal, a director:**
   - opens the proof files
   - ticks **Proof checked** and **$20 fee received**
   - clicks **Approve**, which makes a new bowler record (the next unused GG#, club, address, phone, email and qualifying score come from the application) or adds the application to an existing record for a returning member

   Declined applications can be moved back to New. Only managers can delete an application, which also deletes its files.
5. **Daily cleanup:** a scheduled job (10:15 UTC) removes applications that were started but never finished, along with expired sign-in sessions.

## Files

| What | Where |
| --- | --- |
| Page markup (all six public pages) | `public/index.html` |
| Styles | `public/styles.css` |
| Menu, page switching, form preview, Hall of Fame search | `public/site.js` |
| Tournament results PDFs (one folder per year) | `public/documents/results/` |
| Past champions, titles by association, host sites | `public/champions.js`, `public/champions-data.js` |
| Home page "By the numbers" strip (counts from `/api/public/stats`) | `public/stats.js` |
| Director Portal page | `public/manage/` |
| Sign-in page | `public/login/` |
| Portal API, sign-in, roles (Worker) | `src/index.js` |
| Name matching for every import (tests: `npm test`) | `src/names.js`, `test/names.test.js` |
| First manager account | `tools/create_manager.py` |
| Database tables | `migrations/` (200 games: `0006_games_200.sql`; honor match notes: `0007_honor_match_note.sql`; remembered names: `0008_name_aliases.sql`) |
| Old spreadsheet → seed file converter | `tools/clean_spreadsheets.py` |
| Old 200-game lists → import file | `tools/clean_200_games.py` |

## Name matching

Standings uploads, the champions / Hall of Fame import, the 200-game import, the “Scores without a bowler” queue and membership applications all use `src/names.js`. It scores every member against a name from a list and explains why:

- **Name:** exact, previous (maiden) name, a name in brackets (“Valeria (Ranae)”), a known nickname (Barb / Barbara), a sound-alike spelling (Kelsey / Kelsie / Kelsee, Cheryl / Sheryl), a one-letter typo (Abra / Adra), “Last, First” order, initials, Jr./Sr. An exact spelling beats a nickname (Deborah over Debra).
- **Remembered names:** every name a person links by hand (unmatched scores, standings picks, honors, 200 games) is saved in `name_aliases`, so the same spelling matches by itself next time. When the list's last name isn't one of hers, the portal offers to add it as a previous name.
- **Years bowled:** from everything that proves she was there: the years list, scores, 200 games and titles. Bowled that year counts most; within two years helps; nothing for more than ten years counts against her. If only one of the people who could fit was bowling then, that settles it (“Deb Morton” in 2024 is Deborah, bowling 2022–2025, not Debra).
- **Scores:** an All Events Scratch title must equal her scratch total that year; All Events Handicap must be her scratch total plus 9 × a handicap; standings scores already on her record settle a match; in the cleanup queue, someone who already has other scores that year is unlikely.
- **Doubles partners:** once one partner matches, her club helps find the other.
- **One person per list:** on a standings sheet each member can only be matched once; later rows are matched again without her and flagged (and the same name twice is flagged as a possible duplicate row).
- **Status:** joined after the year, died before it, or marked deceased (with no date) after her last year rules her out; moved / inactive count a little against later years. GG# and club count too.

Results: **sure** is linked; **likely** is linked but flagged to check, with the reason; otherwise nobody is linked and the best guesses are listed first. To add a nickname, add it to `NICK_GROUPS` in `src/names.js` and run `npm test`.

## Tournament results (public site)

The Tournament page's **Results** tab lists every year's PDFs from `public/documents/results/<year>/`. The site links to no outside files.

To add a year:
1. Put its PDFs in `public/documents/results/<year>/`, named `<year>-team.pdf`, `<year>-doubles.pdf`, `<year>-singles.pdf`, `<year>-all-events-handicap.pdf`, `<year>-all-events-scratch.pdf`, and `<year>-prize-list.pdf` if there is one.
2. In `public/index.html` (`#tourney-results`), add a year button at the front of `.results-years` and a matching `.results-list` block. The first button is the one shown first.

## Club records

- **Bowlers:** search by name, previous name, GG# or USBC #; edit every field; years bowled; 200 games; USBC average.
- **Tournaments:** one page per year with location/dates/notes, scores, and **Upload standings** (Excel/CSV with Name, Event 1–3, Total, optional GG#). Every match is shown for checking before saving. Names that don't match one bowler wait under "Scores without a bowler".
- **27-game averages:** 3+ years bowled with scores → last three years' scratch totals ÷ 27 (truncated). Otherwise the USBC average. A year where an event was missed doesn't count. Downloadable as CSV.

### Loading the old spreadsheets (one time)

Member data is never committed (this repo is public). To rebuild the seed file:

```bash
python3 tools/clean_spreadsheets.py Membership.xlsx Gutter_Gussie_Averages.xlsx seed.json
```

Then sign in as a manager, open `/manage` while the database is empty, and choose `seed.json`. It refuses to load a second time once bowlers exist.

## Cloudflare setup

Workers & Pages → `gutter-gussie` (imported from `Mazzagotte/gutter-gussie`). Deploy command: `npx wrangler deploy`. Every push to `main` redeploys.

Database tables are created by `migrations/`. For a new migration run `npx wrangler d1 migrations apply DB --remote` (or change the deploy command to `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`).

## Local preview

```bash
npm install
npx wrangler d1 migrations apply DB --local
python3 tools/create_manager.py test.manager "Test Manager" > /tmp/m.sql && npx wrangler d1 execute DB --local --file /tmp/m.sql
npm run dev   # http://localhost:8787  ·  portal: http://localhost:8787/login/
```
