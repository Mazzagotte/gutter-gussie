// Idaho Gutter Gussie Club: club records API used by the manager page (/manage).
// The public site in public/ is served straight from assets; only /api/* runs here.
//
// NOTE: no login yet (the site isn't live). Anyone who finds /manage can read and edit.
// Put /manage and /api/* behind Cloudflare Access before the site goes public.

const PAGE_SIZE = 50;

const BOWLER_FIELDS = {
  gg_number: 'int', first_name: 'text', last_name: 'text', previous_names: 'text', club_id: 'int',
  address: 'text', city: 'text', state: 'text', zip: 'text', phone: 'text', email: 'text',
  usbc_number: 'text', qualified_date: 'text', original_member: 'bool', qualifying_score: 'int',
  status: 'text', status_note: 'text', legacy_years_bowled: 'int', usbc_average: 'int',
  usbc_average_season: 'text', games_200: 'int', notes: 'text', review_note: 'text',
};
const STATUSES = ['', 'active', 'inactive', 'moved', 'deceased'];

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await route(request, env, url);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message }, err.status);
      console.error(err);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  },
};

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function body(request) {
  try { return await request.json(); } catch { throw new HttpError(400, 'Request body must be JSON.'); }
}

async function route(request, env, url) {
  const db = env.DB;
  const parts = url.pathname.replace(/^\/api\//, '').split('/').filter(Boolean);
  const method = request.method;
  const [a, b, c] = parts;

  if (a === 'summary' && method === 'GET') return json(await summary(db));
  if (a === 'clubs' && !b && method === 'GET') return json(await clubs(db));
  if (a === 'clubs' && !b && method === 'POST') return json(await addClub(db, await body(request)));

  if (a === 'bowlers') {
    if (!b && method === 'GET') return json(await listBowlers(db, url.searchParams));
    if (!b && method === 'POST') return json(await saveBowler(db, null, await body(request)), 201);
    const id = toId(b);
    if (!c && method === 'GET') return json(await getBowler(db, id));
    if (!c && method === 'PUT') return json(await saveBowler(db, id, await body(request)));
  }

  if (a === 'tournaments') {
    if (!b && method === 'GET') return json(await listTournaments(db));
    const year = toYear(b);
    if (!c && method === 'GET') return json(await getTournament(db, year));
    if (!c && method === 'PUT') return json(await saveTournament(db, year, await body(request)));
    if (c === 'results' && method === 'POST') return json(await addResults(db, year, await body(request)));
  }

  if (a === 'results' && b) {
    const id = toId(b);
    if (method === 'PUT') return json(await updateResult(db, id, await body(request)));
    if (method === 'DELETE') return json(await deleteResult(db, id));
  }

  if (a === 'unmatched' && b) {
    const id = toId(b);
    if (c === 'resolve' && method === 'POST') return json(await resolveUnmatched(db, id, await body(request)));
    if (!c && method === 'DELETE') {
      await db.prepare('DELETE FROM unmatched_results WHERE id = ?').bind(id).run();
      return json({ ok: true });
    }
  }

  if (a === 'match' && method === 'POST') return json(await matchNames(db, await body(request)));
  if (a === 'averages' && method === 'GET') return json(await averagesList(db));
  if (a === 'setup' && b === 'seed' && method === 'POST') return json(await seed(db, await body(request)));

  throw new HttpError(404, 'Not found.');
}

function toId(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new HttpError(400, 'Bad id.');
  return n;
}
function toYear(v) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1950 || n > 2100) throw new HttpError(400, 'Bad year.');
  return n;
}
function intOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new HttpError(400, `"${v}" is not a number.`);
  return Math.trunc(n);
}

// ---------- averages ----------

// Rule: 3+ years bowled -> scratch totals of her last three years bowled / 27 (truncated).
// Fewer than 3 years -> her USBC average.
function computeAverage(bowler, years, resultsByYear) {
  const yearsBowled = Math.max(years.length, bowler.legacy_years_bowled || 0);
  const usbc = bowler.usbc_average
    ? { value: bowler.usbc_average, method: 'USBC', note: bowler.usbc_average_season || '' }
    : { value: null, method: 'USBC', note: 'USBC average needed' };
  if (yearsBowled < 3) return { ...usbc, years_bowled: yearsBowled };
  // Her last three years bowled that have scores on record. If a more recent year she bowled
  // has no scores yet (standings not uploaded), say so: the average will change once they are.
  const allYears = [...new Set([...years, ...Object.keys(resultsByYear).map(Number)])].sort((x, y) => y - x);
  const scored = allYears.filter((y) => resultsByYear[y] && resultsByYear[y].total != null);
  if (scored.length < 3) {
    return { ...usbc, years_bowled: yearsBowled,
      note: `27-game not possible: scores on record for ${scored.length} of her years` + (usbc.value ? '' : '; USBC average needed') };
  }
  const lastThree = scored.slice(0, 3);
  const newerMissing = allYears.filter((y) => y > lastThree[2] && !lastThree.includes(y));
  const sum = lastThree.reduce((s, y) => s + resultsByYear[y].total, 0);
  return {
    value: Math.trunc(sum / 27), method: '27-game', years_bowled: yearsBowled,
    note: lastThree.join(', ') + (newerMissing.length ? ` (no scores yet for ${newerMissing.join(', ')})` : ''),
    missing_years: newerMissing,
  };
}

async function averagesList(db) {
  const since = new Date().getFullYear() - 6;
  const { results: rows } = await db.prepare(
    `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.legacy_years_bowled, b.usbc_average,
            b.usbc_average_season, c.name AS club,
            (SELECT group_concat(year) FROM bowler_years y WHERE y.bowler_id = b.id) AS years,
            (SELECT group_concat(year || ':' || ifnull(total, '')) FROM results r WHERE r.bowler_id = b.id) AS totals
     FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id
     WHERE b.id IN (SELECT bowler_id FROM bowler_years WHERE year >= ?)
     ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE`
  ).bind(since).all();
  return rows.map((r) => {
    const years = r.years ? r.years.split(',').map(Number) : [];
    const byYear = {};
    for (const t of (r.totals || '').split(',').filter(Boolean)) {
      const [y, tot] = t.split(':');
      byYear[y] = { total: tot === '' ? null : Number(tot) };
    }
    const avg = computeAverage(r, years, byYear);
    return {
      id: r.id, gg_number: r.gg_number, name: `${r.first_name} ${r.last_name}`.trim(), club: r.club,
      last_year: years.length ? Math.max(...years) : null, ...avg,
    };
  });
}

// ---------- summary / clubs ----------

async function summary(db) {
  const r = await db.batch([
    db.prepare('SELECT count(*) AS n FROM bowlers'),
    db.prepare("SELECT count(*) AS n FROM bowlers WHERE gg_conflict = 1"),
    db.prepare("SELECT count(*) AS n FROM bowlers WHERE review_note <> ''"),
    db.prepare('SELECT count(*) AS n FROM unmatched_results'),
    db.prepare('SELECT max(year) AS y FROM bowler_years'),
  ]);
  const latest = r[4].results[0].y;
  const bowledLatest = latest
    ? (await db.prepare('SELECT count(*) AS n FROM bowler_years WHERE year = ?').bind(latest).first()).n
    : 0;
  return {
    bowlers: r[0].results[0].n, gg_conflicts: r[1].results[0].n, needs_review: r[2].results[0].n,
    unmatched_results: r[3].results[0].n, latest_year: latest, bowled_latest_year: bowledLatest,
  };
}

async function clubs(db) {
  const { results } = await db.prepare(
    'SELECT c.id, c.name, (SELECT count(*) FROM bowlers b WHERE b.club_id = c.id) AS bowlers FROM clubs c ORDER BY c.name COLLATE NOCASE'
  ).all();
  return results;
}

async function addClub(db, data) {
  const name = String(data.name || '').trim();
  if (!name) throw new HttpError(400, 'Club name is required.');
  await db.prepare('INSERT OR IGNORE INTO clubs (name) VALUES (?)').bind(name).run();
  return db.prepare('SELECT id, name FROM clubs WHERE name = ?').bind(name).first();
}

// ---------- bowlers ----------

async function listBowlers(db, params) {
  const where = [];
  const binds = [];
  const q = (params.get('q') || '').trim();
  if (q) {
    if (/^\d+$/.test(q)) {
      where.push('(b.gg_number = ? OR b.usbc_number LIKE ?)');
      binds.push(Number(q), `%${q}%`);
    } else {
      for (const word of q.split(/\s+/).slice(0, 4)) {
        where.push('(b.first_name LIKE ? OR b.last_name LIKE ? OR b.previous_names LIKE ? OR b.usbc_number LIKE ?)');
        const w = `%${word}%`;
        binds.push(w, w, w, w);
      }
    }
  }
  const club = intOrNull(params.get('club'));
  if (club) { where.push('b.club_id = ?'); binds.push(club); }
  const status = params.get('status');
  if (status === 'none') where.push("b.status = ''");
  else if (status && STATUSES.includes(status)) { where.push('b.status = ?'); binds.push(status); }
  const flag = params.get('flag');
  if (flag === 'conflict') where.push('b.gg_conflict = 1');
  if (flag === 'review') where.push("b.review_note <> ''");
  const bowledIn = intOrNull(params.get('year'));
  if (bowledIn) { where.push('b.id IN (SELECT bowler_id FROM bowler_years WHERE year = ?)'); binds.push(bowledIn); }

  const page = Math.max(1, intOrNull(params.get('page')) || 1);
  const sql = `FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
  const order = flag === 'conflict' ? 'b.gg_number, b.id' : 'b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE, b.id';
  const [count, rows] = await db.batch([
    db.prepare(`SELECT count(*) AS n ${sql}`).bind(...binds),
    db.prepare(
      `SELECT b.id, b.gg_number, b.gg_conflict, b.first_name, b.last_name, b.previous_names, b.status,
              b.review_note <> '' AS needs_review, c.name AS club,
              max((SELECT count(*) FROM bowler_years y WHERE y.bowler_id = b.id), ifnull(b.legacy_years_bowled, 0)) AS years_bowled,
              (SELECT max(year) FROM bowler_years y WHERE y.bowler_id = b.id) AS last_year
       ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`
    ).bind(...binds, PAGE_SIZE, (page - 1) * PAGE_SIZE),
  ]);
  return { total: count.results[0].n, page, page_size: PAGE_SIZE, bowlers: rows.results };
}

async function getBowler(db, id) {
  const [b, y, r, same] = await db.batch([
    db.prepare('SELECT b.*, c.name AS club FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.id = ?').bind(id),
    db.prepare('SELECT year, uncertain FROM bowler_years WHERE bowler_id = ? ORDER BY year').bind(id),
    db.prepare('SELECT id, year, event1, event2, event3, total, placing, award FROM results WHERE bowler_id = ? ORDER BY year DESC').bind(id),
    db.prepare(
      `SELECT o.id, o.first_name, o.last_name, c.name AS club FROM bowlers o LEFT JOIN clubs c ON c.id = o.club_id
       WHERE o.gg_number = (SELECT gg_number FROM bowlers WHERE id = ?) AND o.id <> ?`
    ).bind(id, id),
  ]);
  const bowler = b.results[0];
  if (!bowler) throw new HttpError(404, 'Bowler not found.');
  const years = y.results.map((x) => x.year);
  const byYear = Object.fromEntries(r.results.map((x) => [x.year, x]));
  return {
    bowler, years: y.results, results: r.results, same_gg: same.results,
    average: computeAverage(bowler, years, byYear),
  };
}

function cleanBowler(data) {
  const out = {};
  for (const [k, type] of Object.entries(BOWLER_FIELDS)) {
    if (!(k in data)) continue;
    const v = data[k];
    if (type === 'int') out[k] = intOrNull(v);
    else if (type === 'bool') out[k] = v ? 1 : 0;
    else out[k] = String(v ?? '').trim();
  }
  if ('status' in out && !STATUSES.includes(out.status)) throw new HttpError(400, 'Unknown status.');
  if ('games_200' in out && out.games_200 == null) out.games_200 = 0;
  return out;
}

async function saveBowler(db, id, data) {
  const fields = cleanBowler(data);
  if (!id && !fields.first_name && !fields.last_name) throw new HttpError(400, 'A name is required.');
  const stmts = [];
  if (id) {
    const exists = await db.prepare('SELECT id FROM bowlers WHERE id = ?').bind(id).first();
    if (!exists) throw new HttpError(404, 'Bowler not found.');
    const keys = Object.keys(fields);
    if (keys.length) {
      stmts.push(db.prepare(
        `UPDATE bowlers SET ${keys.map((k) => `${k} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`
      ).bind(...keys.map((k) => fields[k]), id));
    }
  } else {
    const keys = Object.keys(fields);
    const row = await db.prepare(
      `INSERT INTO bowlers (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')}) RETURNING id`
    ).bind(...keys.map((k) => fields[k])).first();
    id = row.id;
  }
  if (Array.isArray(data.years)) {
    stmts.push(db.prepare('DELETE FROM bowler_years WHERE bowler_id = ?').bind(id));
    const seen = new Set();
    for (const y of data.years) {
      const year = typeof y === 'object' ? y.year : y;
      const n = Number(year);
      if (!Number.isInteger(n) || n < 1950 || n > 2100 || seen.has(n)) continue;
      seen.add(n);
      stmts.push(db.prepare('INSERT INTO bowler_years (bowler_id, year, uncertain) VALUES (?, ?, ?)')
        .bind(id, n, typeof y === 'object' && y.uncertain ? 1 : 0));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await refreshConflicts(db);
  return getBowler(db, id);
}

// Keep gg_conflict in step with the data after any edit.
async function refreshConflicts(db) {
  await db.batch([
    db.prepare(`UPDATE bowlers SET gg_conflict = 0 WHERE gg_conflict = 1 AND (gg_number IS NULL OR gg_number NOT IN
                  (SELECT gg_number FROM bowlers WHERE gg_number IS NOT NULL GROUP BY gg_number HAVING count(*) > 1))`),
    db.prepare(`UPDATE bowlers SET gg_conflict = 1 WHERE gg_conflict = 0 AND gg_number IN
                  (SELECT gg_number FROM bowlers WHERE gg_number IS NOT NULL GROUP BY gg_number HAVING count(*) > 1)`),
  ]);
}

// ---------- tournaments ----------

async function listTournaments(db) {
  const { results } = await db.prepare(
    `WITH yrs AS (SELECT year FROM tournaments UNION SELECT DISTINCT year FROM bowler_years)
     SELECT yrs.year, t.location, t.dates,
            (SELECT count(*) FROM bowler_years y WHERE y.year = yrs.year) AS bowlers,
            (SELECT count(*) FROM results r WHERE r.year = yrs.year) AS with_scores,
            (SELECT count(*) FROM unmatched_results u WHERE u.year = yrs.year) AS unmatched
     FROM yrs LEFT JOIN tournaments t ON t.year = yrs.year ORDER BY yrs.year DESC`
  ).all();
  return results;
}

async function getTournament(db, year) {
  const [t, r, u, nos] = await db.batch([
    db.prepare('SELECT * FROM tournaments WHERE year = ?').bind(year),
    db.prepare(
      `SELECT r.*, b.first_name, b.last_name, b.gg_number, c.name AS club FROM results r
       JOIN bowlers b ON b.id = r.bowler_id LEFT JOIN clubs c ON c.id = b.club_id
       WHERE r.year = ? ORDER BY r.total DESC NULLS LAST, b.last_name COLLATE NOCASE`
    ).bind(year),
    db.prepare('SELECT * FROM unmatched_results WHERE year = ? ORDER BY name').bind(year),
    db.prepare(
      `SELECT b.id, b.first_name, b.last_name, b.gg_number, c.name AS club FROM bowler_years y
       JOIN bowlers b ON b.id = y.bowler_id LEFT JOIN clubs c ON c.id = b.club_id
       WHERE y.year = ? AND NOT EXISTS (SELECT 1 FROM results r WHERE r.bowler_id = b.id AND r.year = y.year)
       ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE`
    ).bind(year),
  ]);
  const unmatched = u.results;
  const ids = [...new Set(unmatched.flatMap((x) => JSON.parse(x.candidates || '[]')))];
  let cands = {};
  if (ids.length) {
    const { results } = await db.prepare(
      `SELECT b.id, b.first_name, b.last_name, b.gg_number, c.name AS club FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id
       WHERE b.id IN (${ids.map(() => '?').join(',')})`
    ).bind(...ids).all();
    cands = Object.fromEntries(results.map((x) => [x.id, x]));
  }
  return {
    year,
    info: t.results[0] || { year, location: '', dates: '', events: 'Event 1, Event 2, Event 3', divisions: '', notes: '' },
    results: r.results,
    unmatched: unmatched.map((x) => ({ ...x, candidates: JSON.parse(x.candidates || '[]').map((id) => cands[id]).filter(Boolean) })),
    bowled_without_scores: nos.results,
  };
}

async function saveTournament(db, year, data) {
  const v = (k) => String(data[k] ?? '').trim();
  await db.prepare(
    `INSERT INTO tournaments (year, location, dates, events, divisions, notes) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET location = excluded.location, dates = excluded.dates, events = excluded.events,
       divisions = excluded.divisions, notes = excluded.notes`
  ).bind(year, v('location'), v('dates'), v('events') || 'Event 1, Event 2, Event 3', v('divisions'), v('notes')).run();
  return getTournament(db, year);
}

function resultValues(row) {
  const e1 = intOrNull(row.event1), e2 = intOrNull(row.event2), e3 = intOrNull(row.event3);
  let total = intOrNull(row.total);
  const given = [e1, e2, e3].filter((v) => v != null).length;
  if (given === 3) total = total ?? e1 + e2 + e3;
  else if (given > 0) total = null; // missed an event: not a full 9 games, so it can't count toward the 27-game average
  return [e1, e2, e3, total, String(row.placing ?? '').trim(), String(row.award ?? '').trim()];
}

// Save standings rows. Each row: { bowler_id, event1, event2, event3, total, placing, award }
// or { name, ... } with no bowler_id to park it in the unmatched list.
async function addResults(db, year, data) {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) throw new HttpError(400, 'No rows to save.');
  if (rows.length > 2000) throw new HttpError(400, 'Too many rows in one upload.');
  const stmts = [db.prepare('INSERT OR IGNORE INTO tournaments (year) VALUES (?)').bind(year)];
  let saved = 0, parked = 0;
  for (const row of rows) {
    const vals = resultValues(row);
    if (row.bowler_id) {
      const id = toId(row.bowler_id);
      stmts.push(db.prepare(
        `INSERT INTO results (bowler_id, year, event1, event2, event3, total, placing, award) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bowler_id, year) DO UPDATE SET event1 = excluded.event1, event2 = excluded.event2,
           event3 = excluded.event3, total = excluded.total, placing = excluded.placing, award = excluded.award`
      ).bind(id, year, ...vals));
      stmts.push(db.prepare('INSERT OR IGNORE INTO bowler_years (bowler_id, year) VALUES (?, ?)').bind(id, year));
      saved++;
    } else if (row.name) {
      stmts.push(db.prepare(
        'INSERT INTO unmatched_results (year, name, event1, event2, event3, total, candidates) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(year, String(row.name).trim(), vals[0], vals[1], vals[2], vals[3], JSON.stringify((row.candidates || []).map(Number).filter(Boolean))));
      parked++;
    }
  }
  if (stmts.length > 1) await db.batch(stmts);
  return { saved, parked };
}

async function updateResult(db, id, data) {
  const vals = resultValues(data);
  await db.prepare(
    'UPDATE results SET event1 = ?, event2 = ?, event3 = ?, total = ?, placing = ?, award = ? WHERE id = ?'
  ).bind(...vals, id).run();
  return db.prepare('SELECT * FROM results WHERE id = ?').bind(id).first();
}

async function deleteResult(db, id) {
  const r = await db.prepare('SELECT bowler_id, year FROM results WHERE id = ?').bind(id).first();
  if (!r) throw new HttpError(404, 'Result not found.');
  await db.prepare('DELETE FROM results WHERE id = ?').bind(id).run();
  return { ok: true };
}

async function resolveUnmatched(db, id, data) {
  const u = await db.prepare('SELECT * FROM unmatched_results WHERE id = ?').bind(id).first();
  if (!u) throw new HttpError(404, 'Already handled.');
  const bowlerId = toId(data.bowler_id);
  const b = await db.prepare('SELECT id FROM bowlers WHERE id = ?').bind(bowlerId).first();
  if (!b) throw new HttpError(404, 'Bowler not found.');
  await addResults(db, u.year, { rows: [{ bowler_id: bowlerId, event1: u.event1, event2: u.event2, event3: u.event3, total: u.total }] });
  await db.prepare('DELETE FROM unmatched_results WHERE id = ?').bind(id).run();
  return { ok: true };
}

// ---------- name matching for standings uploads ----------

const NICK_GROUPS = [
  'barbara barb barbie', 'deborah deb debbie debra debi', 'katherine kathy kathryn kate katie cathy catherine kathleen',
  'susan sue suzanne susie suzie suzy', 'patricia pat patty patti tricia', 'cynthia cindy', 'elizabeth liz beth betty betsy lisa',
  'jennifer jen jenny jenn', 'christine chris christina chrissy kristine kris', 'valerie val', 'victoria vicki vicky vickie tori',
  'teresa terri terry theresa teri', 'margaret peggy peg maggie marge margie meg', 'judith judy judi', 'sandra sandy',
  'constance connie', 'beverly bev', 'caroline carol carolyn carrie', 'joanne jo joann joan', 'pamela pam', 'rebecca becky becca',
  'samantha sam', 'jacqueline jackie', 'kimberly kim', 'melissa missy', 'michelle shelly shelley', 'dorothy dot dottie',
  'abigail abbie abby', 'alexandra alex lexi', 'angela angie angel', 'amanda mandy', 'stephanie steph', 'rosemary rose rosie',
  'virginia ginny ginger', 'geraldine gerri geri', 'frances fran', 'lorraine lori lorie', 'tamara tammy tami',
  'annette ann anne annie anna', 'roberta bobbie bobbi', 'gwendolyn gwen', 'sharon shari sherry',
];
const NICK = new Map();
for (const g of NICK_GROUPS) { const names = g.split(' '); for (const n of names) NICK.set(n, new Set(names)); }

const norm = (s) => String(s || '').toLowerCase().replace(/\([^)]*\)/g, ' ').replace(/[^a-z\s-]/g, ' ').replace(/\s+/g, ' ').trim();
function firstForms(first) {
  const words = norm(first).split(' ').filter((w) => w.length > 1);
  const out = new Set(words.slice(0, 1));
  const inside = String(first || '').match(/\(([^)]*)\)/);
  if (inside) out.add(norm(inside[1]).split(' ')[0]);
  for (const w of [...out]) for (const n of NICK.get(w) || []) out.add(n);
  return out;
}

async function matchNames(db, data) {
  const names = (Array.isArray(data.names) ? data.names : []).slice(0, 1000).map((n) => String(n || '').trim());
  const ggs = Array.isArray(data.ggs) ? data.ggs.map((g) => intOrNull(g)) : [];
  const year = intOrNull(data.year);
  // GG# given in the standings: use it when exactly one bowler has that number
  const ggMatch = {};
  const ggList = [...new Set(ggs.filter(Boolean))];
  for (let i = 0; i < ggList.length; i += 80) {
    const chunk = ggList.slice(i, i + 80);
    const { results } = await db.prepare(
      `SELECT b.id, b.first_name, b.last_name, b.gg_number, b.status, c.name AS club FROM bowlers b
       LEFT JOIN clubs c ON c.id = b.club_id WHERE b.gg_number IN (${chunk.map(() => '?').join(',')})`
    ).bind(...chunk).all();
    for (const r of results) (ggMatch[r.gg_number] ||= []).push(r);
  }
  const lasts = new Set();
  const parsed = names.map((name) => {
    let words = norm(name.includes(',') ? name.split(',').slice(1).join(' ') + ' ' + name.split(',')[0] : name).split(' ');
    words = words.filter(Boolean);
    const last = words.length > 1 ? words[words.length - 1] : '';
    const first = words[0] || '';
    if (last) lasts.add(last);
    return { name, first, last, full_last: words.slice(1).join(' ') };
  });
  const lastList = [...lasts];
  const pool = [];
  const seenIds = new Set();
  for (let i = 0; i < lastList.length; i += 40) {
    const chunk = lastList.slice(i, i + 40);
    const { results } = await db.prepare(
      `SELECT b.id, b.first_name, b.last_name, b.previous_names, b.gg_number, b.status, c.name AS club,
              ${year ? '(SELECT 1 FROM bowler_years y WHERE y.bowler_id = b.id AND y.year = ' + year + ')' : 'NULL'} AS bowled_year
       FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id
       WHERE ${chunk.map(() => '(b.last_name LIKE ? OR b.previous_names LIKE ?)').join(' OR ')}`
    ).bind(...chunk.flatMap((l) => [`%${l}%`, `%${l}%`])).all();
    for (const r of results) if (!seenIds.has(r.id)) { seenIds.add(r.id); pool.push(r); }
  }
  return parsed.map((p, i) => {
    const byGg = ggs[i] ? ggMatch[ggs[i]] || [] : [];
    if (byGg.length === 1) return { name: p.name, match: byGg[0], candidates: [], by: 'GG#' };
    if (!p.last) return { name: p.name, match: null, candidates: byGg };
    const sameLast = pool.filter((b) => {
      const ls = [b.last_name, ...String(b.previous_names || '').split(',')].map(norm).filter(Boolean);
      return ls.some((l) => l === p.last || l === p.full_last || l.split(/[\s-]/).includes(p.last));
    });
    let exact = sameLast.filter((b) => firstForms(b.first_name).has(p.first));
    if (exact.length > 1 && year) { const yb = exact.filter((b) => b.bowled_year); if (yb.length) exact = yb; }
    if (exact.length > 1) { const alive = exact.filter((b) => b.status !== 'deceased'); if (alive.length) exact = alive; }
    const strip = ({ previous_names, bowled_year, ...rest }) => rest;
    if (exact.length === 1) return { name: p.name, match: strip(exact[0]), candidates: [] };
    const cands = (exact.length ? exact : sameLast).slice(0, 10).map(strip);
    return { name: p.name, match: null, candidates: cands };
  });
}

// ---------- one-time load of the old spreadsheets ----------
// The manager page sends seed.json (made by tools/clean_spreadsheets.py) in chunks.

const SEED_TABLES = {
  bowlers: ['id', 'gg_number', 'gg_conflict', 'first_name', 'last_name', 'previous_names', 'club_id', 'qualified_date',
            'original_member', 'qualifying_score', 'status', 'status_note', 'legacy_years_bowled', 'notes', 'review_note'],
  bowler_years: ['bowler_id', 'year', 'uncertain'],
  results: ['bowler_id', 'year', 'event1', 'event2', 'event3', 'total'],
  unmatched_results: ['year', 'name', 'event1', 'event2', 'event3', 'total', 'candidates'],
};

async function seed(db, data) {
  const kind = data.kind;
  if (kind === 'clubs') {
    const existing = await db.prepare('SELECT count(*) AS n FROM bowlers').first();
    if (existing.n > 0) throw new HttpError(409, 'The database already has bowlers in it, so the old spreadsheets were not loaded again.');
    const names = (data.rows || []).map(String);
    await db.batch(names.map((n, i) => db.prepare('INSERT OR IGNORE INTO clubs (id, name) VALUES (?, ?)').bind(i + 1, n)));
    return { inserted: names.length };
  }
  const cols = SEED_TABLES[kind];
  if (!cols) throw new HttpError(400, 'Unknown seed kind.');
  const rows = data.rows || [];
  if (rows.length > 2000) throw new HttpError(400, 'Chunk too large.');
  const start = Number(data.start_id) || 1;
  const perStmt = Math.floor(90 / cols.length); // stay under D1's 100 bound-parameter limit
  const stmts = [];
  for (let i = 0; i < rows.length; i += perStmt) {
    const chunk = rows.slice(i, i + perStmt).map((r, j) => (kind === 'bowlers' ? [start + i + j, ...r] : r));
    const binds = chunk.flatMap((r) => cols.map((_, k) => (r[k] === undefined ? null : r[k])));
    stmts.push(db.prepare(
      `INSERT OR IGNORE INTO ${kind} (${cols.join(', ')}) VALUES ${chunk.map(() => `(${cols.map(() => '?').join(',')})`).join(',')}`
    ).bind(...binds));
  }
  await db.batch(stmts);
  return { inserted: rows.length };
}
