# Idaho Gutter Gussie Club — guttergussie.mazzagotte.dev

Mockup of the club website, plus the club records manager at **/manage**.

The public pages are static files. A small Worker handles `/api/*` for the club records (bowlers, years bowled, tournament scores, 27-game averages), stored in the `gutter-gussie` D1 database.

The older membership-application backend is on the `membership-backend` branch for later.

> **No login yet.** `/manage` and `/api/*` are open to anyone who finds them. Before the site goes public, put both behind Cloudflare Access (Zero Trust → Access → Applications → add `guttergussie.mazzagotte.dev/manage*` and `/api/*`), or add a login.

## Files

| What | Where |
| --- | --- |
| Page markup (all six public pages) | `public/index.html` |
| Styles | `public/styles.css` |
| Menu, page switching, form preview, Hall of Fame search | `public/site.js` |
| Past champions, titles by association, host sites | `public/champions.js`, `public/champions-data.js` |
| Club records manager page | `public/manage/` |
| Club records API (Worker) | `src/index.js` |
| Database tables | `migrations/0001_club_records.sql` |
| Old spreadsheet → seed file converter | `tools/clean_spreadsheets.py` |

## Club records

- **Bowlers:** search by name, previous name, GG# or USBC #; edit every field; years bowled; 200 games; USBC average.
- **Tournaments:** one page per year with location/dates/notes, scores, and **Upload standings** (Excel/CSV with Name, Event 1–3, Total, optional GG#). Every match is shown for checking before saving. Names that don't match one bowler wait under "Scores without a bowler".
- **27-game averages:** 3+ years bowled with scores → last three years' scratch totals ÷ 27 (truncated). Otherwise the USBC average. A year where an event was missed doesn't count. Downloadable as CSV.

### Loading the old spreadsheets (one time)

Member data is never committed (this repo is public). To rebuild the seed file:

```bash
python3 tools/clean_spreadsheets.py Membership.xlsx Gutter_Gussie_Averages.xlsx seed.json
```

Then open `/manage` while the database is empty and choose `seed.json`. It refuses to load a second time once bowlers exist.

## Cloudflare setup

Workers & Pages → `gutter-gussie` (imported from `Mazzagotte/gutter-gussie`). Deploy command: `npx wrangler deploy`. Every push to `main` redeploys.

Database tables are created by `migrations/`. For a new migration run `npx wrangler d1 migrations apply DB --remote` (or change the deploy command to `npx wrangler d1 migrations apply DB --remote && npx wrangler deploy`).

## Local preview

```bash
npm install
npx wrangler d1 migrations apply DB --local
npm run dev   # http://localhost:8787  ·  manager: http://localhost:8787/manage/
```
