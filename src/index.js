// Idaho Gutter Gussie Club: Director Portal.
// The public site in public/ is served straight from assets. The Worker handles /api/* and
// guards /manage/* (the portal) so only signed-in people can open it.
//
// Sign-in works like the Ada County USBC portal: a manager creates each account with a temporary
// password, the person must change it at first sign-in, sessions live in an HttpOnly cookie
// (only a hash of the token is stored), and repeated failed sign-ins lock that name out for 15 minutes.

import { buildIndex, matchName, matchList, explain, aliasKey, parseListName, profile } from './names.js';

const PAGE_SIZE = 50;

const BOWLER_FIELDS = {
  gg_number: 'int', first_name: 'text', last_name: 'text', previous_names: 'text', club_id: 'int',
  address: 'text', city: 'text', state: 'text', zip: 'text', phone: 'text', email: 'text',
  usbc_number: 'text', qualified_date: 'text', original_member: 'bool', qualifying_score: 'int',
  status: 'text', status_note: 'text', usbc_average: 'int',
  usbc_average_season: 'text', notes: 'text', review_note: 'text', deceased_date: 'text',
};
const FIELD_LABELS = {
  gg_number: 'GG#', first_name: 'first name', last_name: 'last name', previous_names: 'previous names', club_id: 'club',
  address: 'address', city: 'city', state: 'state', zip: 'ZIP', phone: 'phone', email: 'email', usbc_number: 'USBC #',
  qualified_date: 'qualified date', original_member: 'Original Member', qualifying_score: 'qualifying score',
  status: 'status', status_note: 'status note', usbc_average: 'USBC average',
  usbc_average_season: 'USBC average season', notes: 'notes', review_note: 'to-check note',
  deceased_date: 'date of passing',
};
const STATUSES = ['', 'active', 'inactive', 'moved', 'deceased'];

// ---------- roles ----------
// view: see everything · edit: change bowlers, tournaments, scores, applications
// merge: combine two bowler records into one (can't be undone) · people: manage accounts
const ROLES = {
  manager: { label: 'Manager', can: ['view', 'edit', 'merge', 'people'], about: 'Everything, including merging records, adding people, changing roles and resetting passwords.' },
  editor: { label: 'Editor', can: ['view', 'edit'], about: 'Sees everything and can change bowlers, tournaments, scores, applications and cleanup, but can’t merge records.' },
  director: { label: 'Director', can: ['view'], about: 'Sees everything but can’t change anything.' },
};

const SESSION_COOKIE = 'gg_portal_session';
const SESSION_MS = 12 * 3600e3;
const REMEMBER_MS = 30 * 24 * 3600e3;
const MIN_PASSWORD = 12;
const LOGIN_LIMITS = { username: 5, address: 20, windowMs: 15 * 60e3, lockMs: 15 * 60e3 };
const PBKDF2_ITERATIONS = 100000; // the most Workers allows

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    try {
      if (url.pathname.startsWith('/api/')) return await route(request, env, url);
      if (url.pathname === '/manage' || url.pathname.startsWith('/manage/')) return await guardPortal(request, env, url);
      return env.ASSETS.fetch(request);
    } catch (err) {
      if (err instanceof HttpError) return json({ error: err.message, ...(err.extra || {}) }, err.status, err.headers);
      console.error(err);
      return json({ error: 'Something went wrong on the server.' }, 500);
    }
  },
  // Daily (see "triggers" in wrangler.jsonc): clear applications that were started but never sent,
  // expired sign-in sessions and old sign-in failures.
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const removed = await cleanupAbandoned(env);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM portal_sessions WHERE expires_at < ?').bind(Date.now()),
        env.DB.prepare('DELETE FROM portal_login_attempts WHERE window_start < ? AND locked_until < ?').bind(Date.now() - 86400e3, Date.now()),
      ]);
      console.log(`cleanup: ${removed} unfinished application(s) removed`);
    })());
  },
};

class HttpError extends Error {
  constructor(status, message, headers) { super(message); this.status = status; this.headers = headers; }
}

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

async function body(request) {
  try { return await request.json(); } catch { throw new HttpError(400, 'Request body must be JSON.'); }
}

// ---------- passwords, sessions ----------

const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64url = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function derive(password, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: PBKDF2_ITERATIONS }, key, 256);
}
function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < MIN_PASSWORD || pw.length > 1024) throw new HttpError(400, `Passwords need at least ${MIN_PASSWORD} characters.`);
}
async function hashPassword(pw) {
  checkPassword(pw);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { salt: b64url(salt), hash: b64url(await derive(pw, salt)) };
}
async function verifyPassword(pw, saltText, hashText) {
  let salt, expected;
  try { salt = fromB64url(saltText); expected = fromB64url(hashText); } catch { return false; }
  const actual = new Uint8Array(await derive(String(pw), salt));
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}
async function sha256(text) { return b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))); }

function getCookie(request, name) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? m[1] : null;
}
function sessionCookie(token, expiresAt, persistent) {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict${persistent ? `; Expires=${new Date(expiresAt).toUTCString()}` : ''}`;
}
const clearCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;

async function currentUser(request, db) {
  const token = getCookie(request, SESSION_COOKIE);
  if (!token) return null;
  const row = await db.prepare(
    `SELECT u.* FROM portal_sessions s JOIN portal_users u ON u.id = s.user_id
     WHERE s.token_hash = ? AND s.expires_at > ? AND u.disabled = 0`
  ).bind(await sha256(token), Date.now()).first();
  return row || null;
}

function sameOrigin(request, url) {
  const origin = request.headers.get('origin');
  if (!origin) return false;
  try { return new URL(origin).host === url.host; } catch { return false; }
}

// Lock a username (or address) for 15 minutes after too many failed sign-ins.
function throttleKeys(username, ip) {
  const keys = [{ key: `user:${String(username).trim().toLowerCase().slice(0, 128)}`, limit: LOGIN_LIMITS.username }];
  if (ip) keys.push({ key: `ip:${ip.slice(0, 64)}`, limit: LOGIN_LIMITS.address });
  return keys;
}
async function lockedFor(db, keys) {
  const list = keys.map((k) => k.key);
  const { results } = await db.prepare(`SELECT locked_until FROM portal_login_attempts WHERE key IN (${list.map(() => '?').join(',')})`).bind(...list).all();
  return Math.max(0, ...results.map((r) => r.locked_until - Date.now()));
}
async function recordFailure(db, keys) {
  const now = Date.now(), windowStart = now - LOGIN_LIMITS.windowMs, lockUntil = now + LOGIN_LIMITS.lockMs;
  await db.batch([
    ...keys.map(({ key, limit }) => db.prepare(
      `INSERT INTO portal_login_attempts (key, failures, window_start, locked_until) VALUES (?, 1, ?, CASE WHEN 1 >= ? THEN ? ELSE 0 END)
       ON CONFLICT(key) DO UPDATE SET
         failures = CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END,
         locked_until = CASE WHEN (CASE WHEN window_start < ? THEN 1 ELSE failures + 1 END) >= ? THEN ? ELSE locked_until END,
         window_start = CASE WHEN window_start < ? THEN ? ELSE window_start END`
    ).bind(key, now, limit, lockUntil, windowStart, windowStart, limit, lockUntil, windowStart, now)),
    db.prepare('DELETE FROM portal_login_attempts WHERE window_start < ? AND locked_until < ?').bind(now - 86400e3, now),
  ]);
}

async function login(request, db) {
  const data = await body(request);
  const username = String(data.username || '').trim().toLowerCase();
  const password = String(data.password || '');
  const keys = throttleKeys(username, request.headers.get('cf-connecting-ip'));
  const wait = await lockedFor(db, keys);
  if (wait > 0) throw new HttpError(429, `Too many tries. Wait ${Math.ceil(wait / 60000)} minute${wait > 60000 ? 's' : ''} and try again.`);
  const user = username ? await db.prepare('SELECT * FROM portal_users WHERE username = ?').bind(username).first() : null;
  let ok = false;
  if (user && !user.disabled) ok = await verifyPassword(password, user.password_salt, user.password_hash);
  else await derive(password, new Uint8Array(16)); // same time taken whether or not the name exists
  if (!ok) {
    await recordFailure(db, keys);
    throw new HttpError(401, 'That username and password don’t match.');
  }
  await db.prepare('DELETE FROM portal_login_attempts WHERE key = ?').bind(keys[0].key).run();
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const remember = !!data.remember;
  const expiresAt = Date.now() + (remember ? REMEMBER_MS : SESSION_MS);
  await db.batch([
    db.prepare('INSERT INTO portal_sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)').bind(await sha256(token), user.id, expiresAt, Date.now()),
    db.prepare("UPDATE portal_users SET last_login_at = datetime('now') WHERE id = ?").bind(user.id),
    db.prepare('DELETE FROM portal_sessions WHERE expires_at < ?').bind(Date.now()),
  ]);
  return json({ ok: true, must_change_password: !!user.must_change_password }, 200, { 'set-cookie': sessionCookie(token, expiresAt, remember) });
}

async function logout(request, db) {
  const token = getCookie(request, SESSION_COOKIE);
  if (token) await db.prepare('DELETE FROM portal_sessions WHERE token_hash = ?').bind(await sha256(token)).run();
  return json({ ok: true }, 200, { 'set-cookie': clearCookie });
}

async function changeOwnPassword(request, db, user) {
  const data = await body(request);
  const current = String(data.current || ''), next = String(data.password || '');
  if (!(await verifyPassword(current, user.password_salt, user.password_hash))) throw new HttpError(400, 'Your current password isn’t right.');
  if (current === next) throw new HttpError(400, 'Choose a new password, different from the current one.');
  const { salt, hash } = await hashPassword(next);
  // sign out everywhere else, keep this browser signed in
  const keep = await sha256(getCookie(request, SESSION_COOKIE) || '');
  await db.batch([
    db.prepare('UPDATE portal_users SET password_salt = ?, password_hash = ?, must_change_password = 0 WHERE id = ?').bind(salt, hash, user.id),
    db.prepare('DELETE FROM portal_sessions WHERE user_id = ? AND token_hash <> ?').bind(user.id, keep),
  ]);
  return json({ ok: true });
}

// The portal pages themselves: signed-in people only.
async function guardPortal(request, env, url) {
  // styles, scripts and images hold no club data (that all comes from /api), and the sign-in page uses the styles
  if (/\.(css|js|png|svg|ico|woff2)$/.test(url.pathname)) return env.ASSETS.fetch(request);
  const user = await currentUser(request, env.DB);
  if (!user) {
    const next = url.pathname + url.search;
    return Response.redirect(`${url.origin}/login/?next=${encodeURIComponent(next)}`, 302);
  }
  const res = await env.ASSETS.fetch(request);
  const out = new Response(res.body, res);
  out.headers.set('cache-control', 'no-store');
  out.headers.set('x-robots-tag', 'noindex');
  return out;
}

// Which permission each change needs. Reading anything needs 'view'.
function needed(method, a) {
  if (method === 'GET' || a === 'match') return 'view';
  if (a === 'people') return 'people';
  if (a === 'merge') return 'merge';
  if (a === 'applications' && method === 'DELETE') return 'people'; // deleting an application (and its files): managers
  return 'edit';
}

async function log(db, ctx, action, targetType, targetId, summary) {
  await db.prepare('INSERT INTO activity (user_id, user_name, action, target_type, target_id, summary) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(ctx.user ? ctx.user.id : null, ctx.name || 'Unknown', action, targetType || '', targetId ?? null, String(summary || '').slice(0, 500)).run();
}

const personName = (u) => `${u.first_name || ''} ${u.last_name || ''}`.trim() || u.username;

async function route(request, env, url) {
  const db = env.DB;
  const parts = url.pathname.replace(/^\/api\//, '').split('/').filter(Boolean);
  const method = request.method;
  const [a, b, c] = parts;

  // changes must come from the portal page itself (blocks other sites posting with your cookie)
  if (method !== 'GET' && !sameOrigin(request, url)) throw new HttpError(403, 'Request blocked.');

  if (a === 'login' && method === 'POST') return login(request, db);
  if (a === 'logout' && method === 'POST') return logout(request, db);

  // the public Join form (no sign-in)
  if (a === 'join') {
    if (b === 'config' && method === 'GET') return json({ turnstile_site_key: env.TURNSTILE_SITE_KEY || '', uploads: !!env.PROOFS });
    if (!b && method === 'POST') return createApplication(request, env);
    if (b && c === 'files' && method === 'PUT') return uploadApplicationFile(request, env, toId(b));
    if (b && c === 'complete' && method === 'POST') return completeApplication(request, env, toId(b));
    throw new HttpError(404, 'Not found.');
  }

  // the public website's Host sites, "Next up" and results headings (no sign-in; towns and years only)
  if (a === 'public' && b === 'hosts' && method === 'GET') return publicHosts(db);
  // the home page's "By the numbers" strip (no sign-in; counts only, nothing about any one member)
  if (a === 'public' && b === 'stats' && method === 'GET') return publicStats(db);

  const user = await currentUser(request, db);
  if (!user) throw new HttpError(401, 'Please sign in.');
  const perms = ROLES[user.role]?.can || [];
  const ctx = { user, name: personName(user), can: (p) => perms.includes(p) };

  if (a === 'me' && method === 'GET') return json(me(user));
  if (a === 'account' && b === 'password' && method === 'POST') return changeOwnPassword(request, db, user);
  if (user.must_change_password) throw new HttpError(403, 'Change your temporary password first.');

  const need = needed(method, a);
  if (!ctx.can(need)) throw new HttpError(403, `${ROLES[user.role]?.label || 'Your role'} accounts can’t make changes. Ask the manager.`);

  if (a === 'people') {
    if (!ctx.can('people')) throw new HttpError(403, 'Only a manager can see accounts.');
    if (!b && method === 'GET') return json(await listPeople(db));
    if (!b && method === 'POST') return json(await addPerson(db, ctx, await body(request)), 201);
    if (b && !c && method === 'PUT') return json(await updatePerson(db, ctx, toId(b), await body(request)));
    if (b && c === 'password' && method === 'POST') return json(await resetPassword(db, ctx, toId(b), await body(request)));
  }
  if (a === 'activity' && method === 'GET') return json(await listActivity(db, url.searchParams));

  if (a === 'applications') {
    if (!b && method === 'GET') return json(await listApplications(db, url.searchParams));
    if (b === 'files' && c && method === 'GET') return applicationFile(env, toId(c), url.searchParams.get('download') === '1');
    const id = toId(b);
    if (!c && method === 'GET') return json(await getApplication(db, id));
    if (!c && method === 'PUT') return json(await updateApplication(db, ctx, id, await body(request)));
    if (c === 'approve' && method === 'POST') return json(await approveApplication(db, ctx, id, await body(request)));
    if (!c && method === 'DELETE') {
      const app = await db.prepare('SELECT ref, full_name FROM applications WHERE id = ?').bind(id).first();
      if (!app) throw new HttpError(404, 'Application not found.');
      await deleteApplicationData(env, id);
      await log(db, ctx, 'application.delete', 'application', id, `Deleted application ${app.ref} from ${app.full_name}, with its proof files`);
      return json({ ok: true });
    }
  }

  if (a === 'summary' && method === 'GET') return json(await summary(db));
  if (a === 'overview' && method === 'GET') return json(await overview(db));
  if (a === 'clubs' && !b && method === 'GET') return json(await clubs(db));
  if (a === 'clubs' && b && method === 'PUT') return json(await updateClub(db, ctx, toId(b), await body(request)));
  if (a === 'settings' && method === 'GET') return json(barSettings((await db.prepare('SELECT key, value FROM settings').all()).results));
  if (a === 'settings' && method === 'PUT') return json(await saveSettings(db, ctx, await body(request)));
  if (a === 'bars' && !b && method === 'GET') return json(await barsOverview(db, url.searchParams));
  if (a === 'bars' && b === 'give' && method === 'POST') return json(await giveBars(db, ctx, await body(request)));
  if (a === 'bars' && b === 'owe' && method === 'POST') return json(await oweBar(db, ctx, await body(request)));
  if (a === 'honors') {
    if (b === 'import' && method === 'POST') {
      if (!ctx.can('people')) throw new HttpError(403, 'Only a manager can import.');
      return json(await importPublicHonors(env, ctx));
    }
    if (!b && method === 'GET') return json(await listHonors(db, url.searchParams));
    if (!b && method === 'POST') return json(await saveHonor(db, ctx, null, await body(request)), 201);
    if (b && method === 'PUT') return json(await saveHonor(db, ctx, toId(b), await body(request)));
    if (b && method === 'DELETE') return json(await deleteHonor(db, ctx, toId(b)));
  }
  if (a === 'games200') {
    if (b === 'import' && method === 'POST') {
      if (!ctx.can('people')) throw new HttpError(403, 'Only a manager can import the 200-game lists.');
      if (c === 'finish') return json(await finishImport200(db, ctx, await body(request)));
      return json(await import200(db, ctx, await body(request), url.searchParams.get('dry') === '1'));
    }
    if (b === 'needs' && method === 'GET') return json(await listNeeds(db, url.searchParams));
    if (!b && method === 'GET') return json(await overview200(db));
    if (!b && method === 'POST') return json(await add200(db, ctx, await body(request)), 201);
    if (b && method === 'PUT') return json(await update200(db, ctx, toId(b), await body(request)));
    if (b && method === 'DELETE') return json(await delete200(db, ctx, toId(b)));
  }
  if (a === 'lists' && method === 'GET') return json(await mailingList(db, url.searchParams));
  if (a === 'memoriam' && method === 'GET') return json(await memoriam(db));
  if (a === 'report' && method === 'GET') return json(await annualReport(db, intOrNull(url.searchParams.get('year'))));
  if (a === 'clubs' && !b && method === 'POST') {
    const club = await addClub(db, await body(request));
    await log(db, ctx, 'club.add', 'club', club.id, `Added club ${club.name}`);
    return json(club);
  }

  if (a === 'bowlers') {
    if (!b && method === 'GET') return json(await listBowlers(db, url.searchParams));
    if (!b && method === 'POST') return json(await saveBowler(db, null, await body(request), ctx), 201);
    const id = toId(b);
    if (!c && method === 'GET') return json(await getBowler(db, id));
    if (!c && method === 'PUT') return json(await saveBowler(db, id, await body(request), ctx));
    if (c === 'previous-name' && method === 'POST') return json(await addPreviousName(db, ctx, id, await body(request)));
  }

  if (a === 'tournaments') {
    if (!b && method === 'GET') return json(await listTournaments(db));
    const year = toYear(b);
    if (!c && method === 'GET') return json(await getTournament(db, year));
    if (!c && method === 'PUT') return json(await saveTournament(db, year, await body(request), ctx));
    if (c === 'results' && method === 'POST') return json(await addResults(db, year, await body(request), ctx));
  }

  if (a === 'results' && b) {
    const id = toId(b);
    if (method === 'PUT') return json(await updateResult(db, id, await body(request), ctx));
    if (method === 'DELETE') return json(await deleteResult(db, id, ctx));
  }

  if (a === 'unmatched' && b) {
    const id = toId(b);
    if (c === 'resolve' && method === 'POST') return json(await resolveUnmatched(db, id, await body(request), ctx));
    if (c === 'new-bowler' && method === 'POST') return json(await unmatchedToNewBowler(db, id, await body(request), ctx));
    if (!c && method === 'DELETE') {
      const u = await db.prepare('SELECT year, name, total FROM unmatched_results WHERE id = ?').bind(id).first();
      await db.prepare('DELETE FROM unmatched_results WHERE id = ?').bind(id).run();
      if (u) await log(db, ctx, 'scores.remove_unmatched', 'tournament', u.year, `Removed unmatched ${u.year} score for “${u.name}” (total ${u.total ?? '—'})`);
      return json({ ok: true });
    }
  }

  if (a === 'cleanup') {
    if (b === 'summary' && method === 'GET') return json(await cleanupSummary(db));
    if (b === 'next' && method === 'GET') return json(await cleanupNext(db, url.searchParams));
    if (b === 'next-gg' && method === 'GET') return json(await nextFreeGg(db));
    if (b === 'not-duplicates' && method === 'POST') return json(await markNotDuplicates(db, await body(request), ctx));
  }
  if (a === 'merge' && method === 'POST') return json(await mergeBowlers(db, await body(request), ctx));

  if (a === 'match' && method === 'POST') return json(await matchNames(db, await body(request)));
  if (a === 'averages' && method === 'GET') return json(await averagesList(db));
  if (a === 'setup' && b === 'seed' && method === 'POST') {
    if (!ctx.can('people')) throw new HttpError(403, 'Only a manager can load the old spreadsheets.');
    return json(await seed(db, await body(request)));
  }

  throw new HttpError(404, 'Not found.');
}

// ---------- people (manager only) ----------

function me(user) {
  return {
    user: { id: user.id, username: user.username, name: personName(user), first_name: user.first_name, last_name: user.last_name,
      email: user.email, title: user.title, role: user.role, must_change_password: !!user.must_change_password },
    can: ROLES[user.role]?.can || [],
    roles: ROLES,
    min_password: MIN_PASSWORD,
  };
}

async function listPeople(db) {
  const { results } = await db.prepare(
    `SELECT id, username, first_name, last_name, email, title, role, must_change_password, disabled, created_at, last_login_at,
            (SELECT count(*) FROM activity a WHERE a.user_id = p.id) AS changes
     FROM portal_users p ORDER BY p.disabled, p.first_name COLLATE NOCASE, p.last_name COLLATE NOCASE`
  ).all();
  return results;
}

function personFields(data) {
  const out = {
    first_name: String(data.first_name ?? '').trim().slice(0, 80),
    last_name: String(data.last_name ?? '').trim().slice(0, 80),
    email: String(data.email ?? '').trim().toLowerCase().slice(0, 200),
    title: String(data.title ?? '').trim().slice(0, 100),
    role: String(data.role ?? ''),
  };
  if (!out.first_name) throw new HttpError(400, 'Enter their first name.');
  if (out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) throw new HttpError(400, 'That email address doesn’t look right.');
  if (!ROLES[out.role]) throw new HttpError(400, 'Pick a role.');
  return out;
}

async function addPerson(db, ctx, data) {
  const f = personFields(data);
  const username = String(data.username ?? '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,63}$/.test(username)) throw new HttpError(400, 'Usernames are 3–64 letters, numbers, dots, dashes or underscores (no spaces).');
  const taken = await db.prepare('SELECT id FROM portal_users WHERE username = ?').bind(username).first();
  if (taken) throw new HttpError(409, `The username “${username}” is already taken.`);
  const { salt, hash } = await hashPassword(String(data.password ?? ''));
  const row = await db.prepare(
    `INSERT INTO portal_users (username, first_name, last_name, email, title, role, password_salt, password_hash, must_change_password)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1) RETURNING id`
  ).bind(username, f.first_name, f.last_name, f.email, f.title, f.role, salt, hash).first();
  await log(db, ctx, 'person.add', 'person', row.id, `Added ${f.first_name} ${f.last_name} (${username}) as ${ROLES[f.role].label}${f.title ? `, ${f.title}` : ''}`);
  return db.prepare('SELECT id, username, first_name, last_name, email, title, role, disabled FROM portal_users WHERE id = ?').bind(row.id).first();
}

async function updatePerson(db, ctx, id, data) {
  const before = await db.prepare('SELECT * FROM portal_users WHERE id = ?').bind(id).first();
  if (!before) throw new HttpError(404, 'Account not found.');
  const f = personFields(data);
  const disabled = data.disabled ? 1 : 0;
  if (id === ctx.user.id && (disabled || f.role !== 'manager')) throw new HttpError(400, 'You can’t turn off or demote your own account. Ask another manager.');
  if (before.role === 'manager' && !before.disabled && (f.role !== 'manager' || disabled)) {
    const managers = (await db.prepare("SELECT count(*) AS n FROM portal_users WHERE role = 'manager' AND disabled = 0").first()).n;
    if (managers <= 1) throw new HttpError(409, 'This is the only manager. Make someone else a manager first.');
  }
  const accessChanged = before.role !== f.role || before.disabled !== disabled;
  await db.batch([
    db.prepare('UPDATE portal_users SET first_name = ?, last_name = ?, email = ?, title = ?, role = ?, disabled = ? WHERE id = ?')
      .bind(f.first_name, f.last_name, f.email, f.title, f.role, disabled, id),
    // a changed role or turned-off account signs them out everywhere
    ...(accessChanged ? [db.prepare('DELETE FROM portal_sessions WHERE user_id = ?').bind(id)] : []),
  ]);
  const ch = [];
  if (personName(before) !== `${f.first_name} ${f.last_name}`.trim()) ch.push(`name to ${f.first_name} ${f.last_name}`.trim());
  if (before.email !== f.email) ch.push('email');
  if (before.title !== f.title) ch.push(`title to “${f.title}”`);
  if (before.role !== f.role) ch.push(`role ${ROLES[before.role]?.label} → ${ROLES[f.role].label}`);
  if (before.disabled !== disabled) ch.push(disabled ? 'turned off sign-in' : 'turned sign-in back on');
  if (ch.length) await log(db, ctx, 'person.update', 'person', id, `${personName(before)}: ${ch.join(', ')}`);
  return { ok: true };
}

async function resetPassword(db, ctx, id, data) {
  const target = await db.prepare('SELECT * FROM portal_users WHERE id = ?').bind(id).first();
  if (!target) throw new HttpError(404, 'Account not found.');
  if (id === ctx.user.id) throw new HttpError(400, 'Use “Change password” in your account menu for your own password.');
  const pw = String(data.password ?? '');
  if (await verifyPassword(pw, target.password_salt, target.password_hash)) throw new HttpError(400, 'Choose a temporary password different from their current one.');
  const { salt, hash } = await hashPassword(pw);
  await db.batch([
    db.prepare('UPDATE portal_users SET password_salt = ?, password_hash = ?, must_change_password = 1 WHERE id = ?').bind(salt, hash, id),
    db.prepare('DELETE FROM portal_sessions WHERE user_id = ?').bind(id),
  ]);
  await log(db, ctx, 'person.password_reset', 'person', id, `Set a temporary password for ${personName(target)}`);
  return { ok: true };
}

async function listActivity(db, params) {
  const where = [];
  const binds = [];
  const type = params.get('type');
  const target = intOrNull(params.get('target'));
  if (type) { where.push('target_type = ?'); binds.push(type); }
  if (target != null) { where.push('target_id = ?'); binds.push(target); }
  const user = intOrNull(params.get('user'));
  if (user) { where.push('user_id = ?'); binds.push(user); }
  const before = intOrNull(params.get('before'));
  if (before) { where.push('id < ?'); binds.push(before); }
  const limit = Math.min(200, Math.max(1, intOrNull(params.get('limit')) || 50));
  const { results } = await db.prepare(
    `SELECT * FROM activity ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`
  ).bind(...binds, limit + 1).all();
  return { items: results.slice(0, limit), more: results.length > limit };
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
  const yearsBowled = years.length;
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
    `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.usbc_average,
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
    db.prepare("SELECT count(*) AS n FROM applications WHERE status = 'new'"),
    db.prepare("SELECT count(*) AS n FROM game_200s WHERE needs_data <> ''"),
  ]);
  const latest = r[4].results[0].y;
  const bowledLatest = latest
    ? (await db.prepare('SELECT count(*) AS n FROM bowler_years WHERE year = ?').bind(latest).first()).n
    : 0;
  return {
    bowlers: r[0].results[0].n, gg_conflicts: r[1].results[0].n, needs_review: r[2].results[0].n,
    unmatched_results: r[3].results[0].n, latest_year: latest, bowled_latest_year: bowledLatest,
    new_applications: r[5].results[0].n, needs_data: r[6].results[0].n,
  };
}

// The 5th most recent tournament year with bowlers recorded (up to this year). "Active" = bowled in it or since,
// the same rule as the public site's "Active members". Needs one bound value: this year.
const FIFTH_RECENT_YEAR = 'SELECT min(year) FROM (SELECT DISTINCT year FROM bowler_years WHERE year <= ? ORDER BY year DESC LIMIT 5)';
const denverYear = () => Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', year: 'numeric' }).format(new Date()));

// Director Portal Overview: what's in the database, how complete it is, every tournament year, recent changes.
// A handful of grouped queries, each scanning a table once, so a visit stays light on D1 reads.
async function overview(db) {
  const thisYear = denverYear();
  const r = await db.batch([
    db.prepare(
      `SELECT count(*) AS total, sum(gg_conflict = 1) AS conflicts, sum(review_note <> '') AS review,
              sum(status <> 'deceased') AS living, sum(status <> 'deceased' AND address <> '' AND city <> '') AS with_address,
              sum(status <> 'deceased' AND email <> '') AS with_email
       FROM bowlers`
    ),
    db.prepare(`SELECT coalesce(c.region, '') AS region, count(*) AS n FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id GROUP BY 1`),
    // one row per "years bowled" count: how many bowlers have it, how many of them are active, and of those how many have a USBC average
    db.prepare(
      `WITH yc AS (SELECT bowler_id, count(*) AS n, sum(year BETWEEN (${FIFTH_RECENT_YEAR}) AND ?) AS recent
                   FROM bowler_years GROUP BY bowler_id)
       SELECT yc.n, count(*) AS bowlers, sum(yc.recent > 0) AS active, sum(yc.recent > 0 AND b.usbc_average IS NOT NULL) AS active_usbc
       FROM yc JOIN bowlers b ON b.id = yc.bowler_id GROUP BY yc.n`
    ).bind(thisYear, thisYear),
    db.prepare('SELECT year, count(*) AS n FROM bowler_years GROUP BY year'),
    db.prepare('SELECT year, location, label, to_confirm, cancelled FROM tournaments'),
    db.prepare(
      `SELECT sum(score IS NOT NULL AND needs_data <> 'unclear_entry') AS games,
              sum(score IS NOT NULL AND needs_data <> 'unclear_entry' AND year IS NOT NULL) AS with_year,
              sum(needs_data <> '') AS needs
       FROM game_200s`
    ),
    db.prepare("SELECT kind, count(*) AS n FROM honors WHERE kind <> 'bar' GROUP BY kind"),
    db.prepare("SELECT count(*) AS total, sum(region <> '') AS with_region FROM clubs"),
    db.prepare('SELECT count(*) AS n FROM unmatched_results'),
    db.prepare("SELECT value FROM settings WHERE key = 'bar_milestones'"),
    db.prepare('SELECT id, at, user_name, action, target_type, target_id, summary FROM activity ORDER BY id DESC LIMIT 8'),
  ]);
  const b = r[0].results[0];
  const dist = r[2].results;
  const milestones = String(r[9].results[0]?.value || '5,10,15,20,25,30,35,40,45,50').split(',').map(Number).filter((n) => n > 0);
  const sum = (rows, f) => rows.reduce((t, x) => t + (f(x) || 0), 0);

  const bowledBy = Object.fromEntries(r[3].results.map((x) => [x.year, x.n]));
  const tByYear = Object.fromEntries(r[4].results.map((t) => [t.year, t]));
  const allYears = [...new Set([...Object.keys(bowledBy), ...Object.keys(tByYear)].map(Number))];
  const first = Math.min(...allYears.filter((y) => y >= 1950), thisYear);
  const last = Math.max(...allYears, thisYear);
  const years = [];
  for (let y = first; y <= last; y++) {
    const t = tByYear[y] || {};
    years.push({ year: y, location: t.location || '', label: t.label || '', to_confirm: !!t.to_confirm, cancelled: !!t.cancelled, bowlers: bowledBy[y] || 0 });
  }
  const held = years.filter((y) => !y.cancelled && y.year <= thisYear);
  const latest = years.filter((y) => y.bowlers && y.year <= thisYear).pop() || null;

  return {
    members: {
      total: b.total, living: b.living || 0, active: sum(dist, (x) => x.active),
      regions: r[1].results.map((x) => ({ region: x.region, n: x.n })),
    },
    tournaments: {
      on_record: years.filter((y) => !y.cancelled && (y.bowlers || y.location)).length,
      first: years.find((y) => y.bowlers || y.location)?.year || null,
      latest: latest && { year: latest.year, bowlers: latest.bowlers, location: latest.location },
    },
    games_200: r[5].results[0].games || 0,
    honors: Object.fromEntries(r[6].results.map((x) => [x.kind, x.n])),
    bars_earned: milestones.reduce((t, m) => t + sum(dist.filter((x) => x.n >= m), (x) => x.bowlers), 0),
    milestones,
    complete: {
      games_with_year: { have: r[5].results[0].with_year || 0, of: r[5].results[0].games || 0 },
      usbc_average: { have: sum(dist.filter((x) => x.n < 3), (x) => x.active_usbc), of: sum(dist.filter((x) => x.n < 3), (x) => x.active) },
      address: { have: b.with_address || 0, of: b.living || 0 },
      email: { have: b.with_email || 0, of: b.living || 0 },
      clubs_region: { have: r[7].results[0].with_region || 0, of: r[7].results[0].total || 0 },
      host_confirmed: { have: held.filter((y) => y.location && !y.to_confirm).length, of: held.length },
    },
    to_fix: { gg_conflicts: b.conflicts || 0, needs_review: b.review || 0, unmatched_results: r[8].results[0].n, needs_data: r[5].results[0].needs || 0 },
    years,
    this_year: thisYear,
    recent: r[10].results,
  };
}

async function clubs(db) {
  const since = new Date().getFullYear() - 5;
  const { results } = await db.prepare(
    `SELECT c.id, c.name, c.region, (SELECT count(*) FROM bowlers b WHERE b.club_id = c.id) AS bowlers,
            (SELECT count(DISTINCT y.bowler_id) FROM bowler_years y JOIN bowlers b ON b.id = y.bowler_id WHERE b.club_id = c.id AND y.year >= ?) AS recent
     FROM clubs c ORDER BY c.name COLLATE NOCASE`
  ).bind(since).all();
  return results;
}

const REGIONS = ['Eastern', 'Central', 'Western'];
async function updateClub(db, ctx, id, data) {
  const c = await db.prepare('SELECT * FROM clubs WHERE id = ?').bind(id).first();
  if (!c) throw new HttpError(404, 'Club not found.');
  const name = clip(data.name ?? c.name, 100) || c.name;
  const region = data.region === undefined ? c.region : String(data.region);
  if (region && !REGIONS.includes(region)) throw new HttpError(400, 'Pick Eastern, Central or Western.');
  await db.prepare('UPDATE clubs SET name = ?, region = ? WHERE id = ?').bind(name, region, id).run();
  const ch = [c.name !== name && `renamed to ${name}`, c.region !== region && `region ${c.region || '(none)'} → ${region || '(none)'}`].filter(Boolean);
  if (ch.length) await log(db, ctx, 'club.update', 'club', id, `${c.name}: ${ch.join(', ')}`);
  return { ok: true };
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
  const region = params.get('region');
  if (region) { where.push('b.club_id IN (SELECT id FROM clubs WHERE region = ?)'); binds.push(region); }
  const status = params.get('status');
  if (status === 'none') where.push("b.status = ''");
  else if (status && STATUSES.includes(status)) { where.push('b.status = ?'); binds.push(status); }
  const flag = params.get('flag');
  if (flag === 'conflict') where.push('b.gg_conflict = 1');
  if (flag === 'review') where.push("b.review_note <> ''");
  // Gaps the Overview's "How complete the records are" links to.
  if (flag === 'no_usbc') { // active (bowled in the last 5 tournaments), fewer than 3 years bowled, no USBC average
    where.push(`b.usbc_average IS NULL AND (SELECT count(*) FROM bowler_years y WHERE y.bowler_id = b.id) < 3
      AND EXISTS (SELECT 1 FROM bowler_years y WHERE y.bowler_id = b.id AND y.year BETWEEN (${FIFTH_RECENT_YEAR}) AND ?)`);
    binds.push(denverYear(), denverYear());
  }
  if (flag === 'no_address') where.push("b.status <> 'deceased' AND (b.address = '' OR b.city = '')");
  if (flag === 'no_email') where.push("b.status <> 'deceased' AND b.email = ''");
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
              (SELECT count(*) FROM bowler_years y WHERE y.bowler_id = b.id) AS years_bowled,
              (SELECT max(year) FROM bowler_years y WHERE y.bowler_id = b.id) AS last_year
       ${sql} ORDER BY ${order} LIMIT ? OFFSET ?`
    ).bind(...binds, PAGE_SIZE, (page - 1) * PAGE_SIZE),
  ]);
  return { total: count.results[0].n, page, page_size: PAGE_SIZE, bowlers: rows.results };
}

async function getBowler(db, id) {
  const [b, y, r, same] = await db.batch([
    db.prepare('SELECT b.*, c.name AS club FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.id = ?').bind(id),
    db.prepare('SELECT year, uncertain, source FROM bowler_years WHERE bowler_id = ? ORDER BY year').bind(id),
    db.prepare('SELECT id, year, event1, event2, event3, total FROM results WHERE bowler_id = ? ORDER BY year DESC').bind(id),
    db.prepare(
      `SELECT o.id, o.first_name, o.last_name, c.name AS club FROM bowlers o LEFT JOIN clubs c ON c.id = o.club_id
       WHERE o.gg_number = (SELECT gg_number FROM bowlers WHERE id = ?) AND o.id <> ?`
    ).bind(id, id),
  ]);
  const bowler = b.results[0];
  if (!bowler) throw new HttpError(404, 'Bowler not found.');
  const years = y.results.map((x) => x.year);
  const byYear = Object.fromEntries(r.results.map((x) => [x.year, x]));
  const [hon, st, g2] = await db.batch([
    db.prepare('SELECT * FROM honors WHERE bowler_id = ? ORDER BY year IS NULL DESC, year DESC, id DESC').bind(id),
    db.prepare("SELECT key, value FROM settings WHERE key IN ('bar_milestones', 'bars_tracked_from')"),
    db.prepare(`SELECT g.id, g.year, g.year_range, ifnull(nullif(g.site, ''), t.location) AS site, g.score, g.needs_data, g.note, g.source, g.raw, g.list_name
      FROM game_200s g LEFT JOIN tournaments t ON t.year = g.year WHERE g.bowler_id = ? ORDER BY g.year IS NULL, g.year DESC, g.score DESC`).bind(id),
  ]);
  const cfg = barSettings(st.results);
  bowler.games_200 = g2.results.filter((g) => g.score != null && g.needs_data !== 'unclear_entry').length;
  return {
    bowler, years: y.results, results: r.results, same_gg: same.results,
    average: computeAverage(bowler, years, byYear),
    honors: hon.results,
    games200: g2.results, needs_labels: NEEDS_DATA,
    bars: barStatus(years, cfg, hon.results.filter((h) => h.kind === 'bar')),
    bar_settings: cfg,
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
  return out;
}

async function saveBowler(db, id, data, ctx, opts = {}) {
  const fields = cleanBowler(data);
  if (!id && !fields.first_name && !fields.last_name) throw new HttpError(400, 'A name is required.');
  const stmts = [];
  const isNew = !id;
  let before = null, beforeYears = [];
  if (id) {
    before = await db.prepare('SELECT * FROM bowlers WHERE id = ?').bind(id).first();
    if (!before) throw new HttpError(404, 'Bowler not found.');
    beforeYears = (await db.prepare('SELECT year FROM bowler_years WHERE bowler_id = ?').bind(id).all()).results.map((r) => r.year);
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
    const cancelled = await cancelledYears(db);
    const bad = data.years.map((y) => Number(typeof y === 'object' ? y.year : y)).filter((n) => cancelled.has(n));
    if (bad.length) throw new HttpError(400, `There was no tournament in ${bad.join(', ')} (cancelled), so it can’t be a year bowled.`);
    const srcOf = Object.fromEntries((await db.prepare('SELECT year, source FROM bowler_years WHERE bowler_id = ?').bind(id).all()).results.map((r) => [r.year, r.source]));
    stmts.push(db.prepare('DELETE FROM bowler_years WHERE bowler_id = ?').bind(id));
    const seen = new Set();
    for (const y of data.years) {
      const year = typeof y === 'object' ? y.year : y;
      const n = Number(year);
      if (!Number.isInteger(n) || n < 1950 || n > 2100 || seen.has(n)) continue;
      seen.add(n);
      stmts.push(db.prepare('INSERT INTO bowler_years (bowler_id, year, uncertain, source) VALUES (?, ?, ?, ?)')
        .bind(id, n, typeof y === 'object' && y.uncertain ? 1 : 0, srcOf[n] || ''));
    }
  }
  if (stmts.length) await db.batch(stmts);
  await refreshConflicts(db);
  if (ctx && !opts.quiet) {
    const name = `${fields.first_name ?? before?.first_name ?? ''} ${fields.last_name ?? before?.last_name ?? ''}`.trim();
    if (isNew) {
      await log(db, ctx, 'bowler.add', 'bowler', id, `Added ${name}${fields.gg_number ? ` #${fields.gg_number}` : ''}`);
    } else {
      const show = (k, v) => (v === null || v === undefined || v === '' ? '(blank)' : k === 'original_member' ? (v ? 'yes' : 'no') : String(v));
      const parts = [];
      for (const k of Object.keys(fields)) {
        if (String(before[k] ?? '') === String(fields[k] ?? '')) continue;
        if (k === 'review_note' && !fields[k]) { parts.push('marked as checked'); continue; }
        if (['notes', 'address', 'email', 'phone', 'review_note'].includes(k)) parts.push(FIELD_LABELS[k]);
        else if (k === 'club_id') parts.push('club');
        else parts.push(`${FIELD_LABELS[k]} ${show(k, before[k])} → ${show(k, fields[k])}`);
      }
      if (Array.isArray(data.years)) {
        const now = [...new Set(data.years.map((y) => Number(typeof y === 'object' ? y.year : y)))];
        const added = now.filter((y) => !beforeYears.includes(y)).sort();
        const removed = beforeYears.filter((y) => !now.includes(y)).sort();
        if (added.length) parts.push(`years bowled +${added.join(', +')}`);
        if (removed.length) parts.push(`years bowled −${removed.join(', −')}`);
      }
      if (parts.length) await log(db, ctx, 'bowler.update', 'bowler', id, `${name}: ${parts.join('; ')}`);
    }
  }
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

// The website reads tournament years from here, so the host list is kept in one place: Tournaments in the portal.
async function publicHosts(db) {
  const { results } = await db.prepare(
    `SELECT year, label, location AS host, annual, to_confirm, cancelled, notes AS note FROM tournaments
     WHERE location <> '' OR cancelled = 1 OR notes <> '' ORDER BY year`
  ).all();
  return json({ years: results }, 200, { 'cache-control': 'public, max-age=300' });
}

// Counts for the home page's "By the numbers" strip.
// - Active members: different bowlers in the last 5 tournaments that have bowlers recorded
//   (cancelled years never have any, so they're skipped on their own).
// - Annual tournaments: the annual number of the latest tournament with bowlers recorded,
//   so a future year set up in Tournaments doesn't count until it's bowled.
// - 200 games: every game with a real score, linked to a member or not; unclear entries wait until they're read.
// - New Gussies: qualified this calendar year (Mountain time); until the first one is entered, last year's.
async function publicStats(db) {
  const thisYear = Number(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Denver', year: 'numeric' }).format(new Date()));
  const [totals, recent, latest, newRows] = await db.batch([
    db.prepare(
      `SELECT (SELECT count(*) FROM bowlers) AS total_members,
              (SELECT count(*) FROM game_200s WHERE score IS NOT NULL AND needs_data <> 'unclear_entry') AS games_200`
    ),
    db.prepare('SELECT DISTINCT year FROM bowler_years WHERE year <= ? ORDER BY year DESC LIMIT 5').bind(thisYear),
    db.prepare(
      `SELECT t.year, t.annual FROM tournaments t
       WHERE t.cancelled = 0 AND t.annual IS NOT NULL AND t.year <= ? AND EXISTS (SELECT 1 FROM bowler_years y WHERE y.year = t.year)
       ORDER BY t.year DESC LIMIT 1`
    ).bind(thisYear),
    db.prepare(
      `SELECT substr(qualified_date, 1, 4) AS year, count(*) AS n FROM bowlers
       WHERE substr(qualified_date, 1, 4) IN (?, ?) GROUP BY 1`
    ).bind(String(thisYear), String(thisYear - 1)),
  ]);
  const years = recent.results.map((r) => r.year);
  let active = 0;
  if (years.length) {
    const row = await db.prepare(
      `SELECT count(DISTINCT bowler_id) AS n FROM bowler_years WHERE year IN (${years.map(() => '?').join(',')})`
    ).bind(...years).first();
    active = row.n;
  }
  const newBy = Object.fromEntries(newRows.results.map((r) => [Number(r.year), r.n]));
  const newYear = newBy[thisYear] ? thisYear : thisYear - 1;
  const t = totals.results[0], last = latest.results[0] || {};
  return json({
    total_members: t.total_members,
    active_members: active,
    active_from: years.length ? Math.min(...years) : null,
    active_to: years.length ? Math.max(...years) : null,
    annual_tournaments: last.annual ?? null,
    latest_tournament_year: last.year ?? null,
    games_200: t.games_200,
    new_members: newBy[newYear] || 0,
    new_members_year: newYear,
    as_of: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver' }).format(new Date()),
  }, 200, { 'cache-control': 'public, max-age=900' });
}

// A cancelled year (e.g. 2020, COVID-19) had no tournament, so nobody can be listed as bowling it.
async function cancelledYears(db) {
  const { results } = await db.prepare('SELECT year FROM tournaments WHERE cancelled = 1').all();
  return new Set(results.map((r) => r.year));
}
async function refuseCancelled(db, year) {
  if (year != null && (await cancelledYears(db)).has(Number(year))) {
    throw new HttpError(400, `There was no tournament in ${year} (cancelled), so nothing can be recorded for it.`);
  }
}

async function listTournaments(db) {
  const { results } = await db.prepare(
    `WITH yrs AS (SELECT year FROM tournaments UNION SELECT DISTINCT year FROM bowler_years)
     SELECT yrs.year, t.location, t.dates, t.annual, t.label, t.to_confirm, t.cancelled,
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
    info: t.results[0] || { year, location: '', dates: '', notes: '', annual: null, label: '', to_confirm: 0, cancelled: 0 },
    results: r.results,
    unmatched: unmatched.map((x) => ({ ...x, candidates: JSON.parse(x.candidates || '[]').map((id) => cands[id]).filter(Boolean) })),
    bowled_without_scores: nos.results,
  };
}

async function saveTournament(db, year, data, ctx) {
  const v = (k) => clip(String(data[k] ?? '').trim(), k === 'notes' ? 500 : 80);
  const flag = (k) => (data[k] === true || data[k] === 1 || data[k] === '1' || data[k] === 'on' ? 1 : 0);
  const annual = intOrNull(data.annual);
  if (annual != null && (annual < 1 || annual > 500)) throw new HttpError(400, 'The annual number should be 1–500.');
  const cancelled = flag('cancelled');
  if (cancelled) {
    const n = (await db.prepare('SELECT (SELECT count(*) FROM bowler_years WHERE year = ?) + (SELECT count(*) FROM results WHERE year = ?) AS n').bind(year, year).first()).n;
    if (n) throw new HttpError(400, `${n} bowler${n === 1 ? ' is' : 's are'} still listed for ${year}. Remove them first, then mark the year cancelled.`);
  }
  await db.prepare(
    `INSERT INTO tournaments (year, location, dates, notes, annual, label, to_confirm, cancelled) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET location = excluded.location, dates = excluded.dates, notes = excluded.notes,
       annual = excluded.annual, label = excluded.label, to_confirm = excluded.to_confirm, cancelled = excluded.cancelled`
  ).bind(year, v('location'), v('dates'), v('notes'), annual, v('label'), flag('to_confirm'), cancelled).run();
  if (ctx) await log(db, ctx, 'tournament.update', 'tournament', year, `Updated ${year} details${v('location') ? `: ${v('location')}` : ''}`);
  return getTournament(db, year);
}

function resultValues(row) {
  const e1 = intOrNull(row.event1), e2 = intOrNull(row.event2), e3 = intOrNull(row.event3);
  let total = intOrNull(row.total);
  const given = [e1, e2, e3].filter((v) => v != null).length;
  if (given === 3) total = total ?? e1 + e2 + e3;
  else if (given > 0) total = null; // missed an event: not a full 9 games, so it can't count toward the 27-game average
  return [e1, e2, e3, total];
}

// Save standings rows. Each row: { bowler_id, event1, event2, event3, total }
// or { name, ... } with no bowler_id to park it in the unmatched list.
async function addResults(db, year, data, ctx, opts = {}) {
  const rows = Array.isArray(data.rows) ? data.rows : [];
  if (!rows.length) throw new HttpError(400, 'No rows to save.');
  if (rows.length > 2000) throw new HttpError(400, 'Too many rows in one upload.');
  await refuseCancelled(db, year);
  const stmts = [db.prepare('INSERT OR IGNORE INTO tournaments (year) VALUES (?)').bind(year)];
  let saved = 0, parked = 0;
  const remember = [];
  for (const row of rows) {
    const vals = resultValues(row);
    if (row.bowler_id) {
      const id = toId(row.bowler_id);
      stmts.push(db.prepare(
        `INSERT INTO results (bowler_id, year, event1, event2, event3, total) VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(bowler_id, year) DO UPDATE SET event1 = excluded.event1, event2 = excluded.event2,
           event3 = excluded.event3, total = excluded.total`
      ).bind(id, year, ...vals));
      stmts.push(db.prepare('INSERT OR IGNORE INTO bowler_years (bowler_id, year) VALUES (?, ?)').bind(id, year));
      if (row.name && row.picked) remember.push([row.name, id]);
      saved++;
    } else if (row.name) {
      stmts.push(db.prepare(
        'INSERT INTO unmatched_results (year, name, event1, event2, event3, total, candidates) VALUES (?, ?, ?, ?, ?, ?, ?)'
      ).bind(year, String(row.name).trim(), vals[0], vals[1], vals[2], vals[3], JSON.stringify((row.candidates || []).map(Number).filter(Boolean))));
      parked++;
    }
  }
  if (stmts.length > 1) await db.batch(stmts);
  for (const [name, id] of remember.slice(0, 200)) await rememberName(db, name, id, `${year} standings`, ctx);
  if (ctx && !opts.quiet) {
    await log(db, ctx, 'scores.upload', 'tournament', year,
      `Saved ${saved} score${saved === 1 ? '' : 's'} to ${year}${parked ? `; ${parked} left without a bowler` : ''}${data.file ? ` from ${String(data.file).slice(0, 80)}` : ''}`);
  }
  return { saved, parked };
}

async function updateResult(db, id, data, ctx) {
  const vals = resultValues(data);
  const old = await db.prepare(
    'SELECT r.*, b.first_name, b.last_name FROM results r JOIN bowlers b ON b.id = r.bowler_id WHERE r.id = ?'
  ).bind(id).first();
  if (!old) throw new HttpError(404, 'Result not found.');
  await db.prepare(
    'UPDATE results SET event1 = ?, event2 = ?, event3 = ?, total = ? WHERE id = ?'
  ).bind(...vals, id).run();
  const names = ['Event 1', 'Event 2', 'Event 3', 'total'];
  const cols = ['event1', 'event2', 'event3', 'total'];
  const parts = cols.map((c, i) => (String(old[c] ?? '') === String(vals[i] ?? '') ? null : `${names[i]} ${old[c] ?? '(blank)'} → ${vals[i] === '' || vals[i] == null ? '(blank)' : vals[i]}`)).filter(Boolean);
  if (ctx && parts.length) await log(db, ctx, 'scores.update', 'bowler', old.bowler_id, `${old.first_name} ${old.last_name}, ${old.year}: ${parts.join('; ')}`);
  return db.prepare('SELECT * FROM results WHERE id = ?').bind(id).first();
}

async function deleteResult(db, id, ctx) {
  const r = await db.prepare(
    'SELECT r.*, b.first_name, b.last_name FROM results r JOIN bowlers b ON b.id = r.bowler_id WHERE r.id = ?'
  ).bind(id).first();
  if (!r) throw new HttpError(404, 'Result not found.');
  await db.prepare('DELETE FROM results WHERE id = ?').bind(id).run();
  if (ctx) await log(db, ctx, 'scores.delete', 'bowler', r.bowler_id,
    `Deleted ${r.first_name} ${r.last_name}’s ${r.year} scores (${[r.event1, r.event2, r.event3].map((x) => x ?? '—').join(', ')}; total ${r.total ?? '—'})`);
  return { ok: true };
}

async function resolveUnmatched(db, id, data, ctx) {
  const u = await db.prepare('SELECT * FROM unmatched_results WHERE id = ?').bind(id).first();
  if (!u) throw new HttpError(404, 'Already handled.');
  const bowlerId = toId(data.bowler_id);
  const b = await db.prepare('SELECT id, first_name, last_name, gg_number FROM bowlers WHERE id = ?').bind(bowlerId).first();
  if (!b) throw new HttpError(404, 'Bowler not found.');
  await addResults(db, u.year, { rows: [{ bowler_id: bowlerId, event1: u.event1, event2: u.event2, event3: u.event3, total: u.total }] }, ctx, { quiet: true });
  await db.prepare('DELETE FROM unmatched_results WHERE id = ?').bind(id).run();
  const mem = await rememberName(db, u.name, bowlerId, `${u.year} scores`, ctx);
  if (ctx) await log(db, ctx, 'scores.match', 'bowler', bowlerId,
    `Gave the ${u.year} score for “${u.name}” (total ${u.total ?? '—'}) to ${b.first_name} ${b.last_name}${b.gg_number ? ` #${b.gg_number}` : ''}`);
  return { ok: true, suggest_previous: mem.suggest_previous || null };
}

// ---------- name matching (see src/names.js) ----------

// Every member, scored by src/names.js. Loaded once per request.
// Years bowled come from everything that proves she was there: the years list, scores, 200 games and titles.
async function loadNameIndex(db) {
  const [b, y, r, al] = await db.batch([
    db.prepare(`SELECT b.id, b.gg_number, b.first_name, b.last_name, b.previous_names, b.status, b.deceased_date, b.qualified_date,
                       b.email, c.name AS club FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id`),
    db.prepare(`SELECT bowler_id, year FROM bowler_years
                UNION SELECT bowler_id, year FROM results
                UNION SELECT bowler_id, year FROM game_200s WHERE bowler_id IS NOT NULL AND year IS NOT NULL AND score IS NOT NULL
                UNION SELECT bowler_id, year FROM honors WHERE bowler_id IS NOT NULL AND year IS NOT NULL AND kind IN ('champion', 'game', 'series')`),
    db.prepare('SELECT bowler_id, year, event1, event2, event3, total FROM results'),
    db.prepare('SELECT alias_key, bowler_id, alias FROM name_aliases'),
  ]);
  const years = new Map(), results = new Map();
  for (const x of y.results) { if (!years.has(x.bowler_id)) years.set(x.bowler_id, []); years.get(x.bowler_id).push(x.year); }
  for (const x of r.results) { if (!results.has(x.bowler_id)) results.set(x.bowler_id, {}); results.get(x.bowler_id)[x.year] = x; }
  const people = b.results.map((p) => ({ ...p, years: years.get(p.id) || [], results: results.get(p.id) || {} }));
  return buildIndex(people, al.results);
}

// A person linked a list name to a member: remember it, unless it's already just her own name.
// Returns { remembered, suggest_previous } where suggest_previous is a last name from the list that isn't one of hers
// (the screen offers to add it as a previous name).
async function rememberName(db, rawName, bowlerId, source, ctx) {
  const key = aliasKey(rawName);
  if (!key || !bowlerId) return { remembered: false };
  const b = await db.prepare('SELECT id, first_name, last_name, previous_names FROM bowlers WHERE id = ?').bind(bowlerId).first();
  if (!b) return { remembered: false };
  const p = profile(b);
  const q = parseListName(rawName);
  const lastOk = [...q.lasts].some((l) => p.current.has(l) || p.previous.has(l));
  const firstOk = [...q.firsts].some((f) => p.firsts.has(f));
  const lastWord = String(rawName).includes(',') ? String(rawName).split(',')[0] : String(rawName).trim().split(/\s+/).slice(1).join(' ');
  const suggest = !lastOk && lastWord.replace(/\([^)]*\)/g, '').trim() ? lastWord.replace(/\([^)]*\)/g, '').trim() : '';
  if (lastOk && firstOk) return { remembered: false };
  await db.prepare('INSERT OR IGNORE INTO name_aliases (alias_key, alias, bowler_id, source, created_by) VALUES (?, ?, ?, ?, ?)')
    .bind(key, clip(String(rawName).trim(), 120), bowlerId, clip(source, 60), ctx ? ctx.name : '').run();
  return { remembered: true, suggest_previous: suggest ? { bowler_id: b.id, name: `${b.first_name} ${b.last_name}`, previous: suggest } : null };
}

// "Add Son as a previous name for Kym Lewis?"
async function addPreviousName(db, ctx, bowlerId, data) {
  const name = clip(String(data.previous || '').trim(), 60);
  if (!name) throw new HttpError(400, 'Enter the previous name.');
  const b = await db.prepare('SELECT id, first_name, last_name, previous_names FROM bowlers WHERE id = ?').bind(bowlerId).first();
  if (!b) throw new HttpError(404, 'Bowler not found.');
  const list = String(b.previous_names || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (list.some((x) => x.toLowerCase() === name.toLowerCase()) || b.last_name.toLowerCase() === name.toLowerCase()) return { ok: true, previous_names: list.join(', ') };
  list.push(name);
  await db.prepare("UPDATE bowlers SET previous_names = ?, updated_at = datetime('now') WHERE id = ?").bind(list.join(', '), bowlerId).run();
  await log(db, ctx, 'bowler.update', 'bowler', bowlerId, `${b.first_name} ${b.last_name}: previous names → ${list.join(', ')}`);
  return { ok: true, previous_names: list.join(', ') };
}

// the fields the review screens show for a bowler
const brief = (p) => (p ? { id: p.id, first_name: p.first_name, last_name: p.last_name, gg_number: p.gg_number, status: p.status, club: p.club } : null);

// Standings upload: one result per name. `match` is filled in when the matcher is sure or it's likely
// (then `check` says why it should be looked at); otherwise `candidates` holds the best guesses first.
async function matchNames(db, data) {
  const names = (Array.isArray(data.names) ? data.names : []).slice(0, 1000).map((n) => String(n || '').trim());
  const ggs = Array.isArray(data.ggs) ? data.ggs.map((g) => intOrNull(g)) : [];
  const clubs = Array.isArray(data.clubs) ? data.clubs.map((c) => String(c || '')) : [];
  const year = intOrNull(data.year);
  const events = Array.isArray(data.events) ? data.events : [];
  const index = await loadNameIndex(db);
  const list = matchList(index, names.map((name, i) => ({ name, ctx: { year, gg: ggs[i] ?? null, club: clubs[i] || '', events: events[i] || null } })));
  return names.map((name, i) => {
    const m = list[i];
    const why = Object.fromEntries(m.candidates.map((c) => [c.id, explain(c)]));
    const match = m.match_id ? { ...brief(index.byId.get(m.match_id)), why: explain(m) } : null;
    return {
      name,
      match,
      confidence: m.confidence,
      check: m.confidence === 'likely' || m.warn.some((w) => /already matched|duplicate row/.test(w)) ? explain(m) : '',
      by: match && m.reasons.includes('GG# matches') ? 'GG#' : undefined,
      candidates: m.candidates.filter((c) => c.id !== m.match_id).map((c) => ({ ...brief(index.byId.get(c.id)), why: why[c.id] })),
    };
  });
}

// ---------- one-time load of the old spreadsheets ----------
// The manager page sends seed.json (made by tools/clean_spreadsheets.py) in chunks.

const SEED_TABLES = {
  bowlers: ['id', 'gg_number', 'gg_conflict', 'first_name', 'last_name', 'previous_names', 'club_id', 'qualified_date',
            'original_member', 'qualifying_score', 'status', 'status_note', 'notes', 'review_note'],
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

// ---------- cleanup queues ----------
// Four queues, each served one item at a time in a fixed order. `after` is the cursor of the
// last item shown, so Skip moves on without fixing anything.

const DUP_KEY = "lower(trim(first_name)) || '|' || lower(trim(last_name)) || '|' || ifnull(club_id, '')";

async function openDuplicateGroups(db) {
  const [groups, dismissed] = await db.batch([
    db.prepare(
      `SELECT ${DUP_KEY} AS k, group_concat(id) AS ids FROM bowlers
       WHERE trim(first_name) <> '' AND trim(last_name) <> ''
       GROUP BY k HAVING count(*) > 1 ORDER BY k`
    ),
    db.prepare('SELECT bowler_a, bowler_b FROM not_duplicates'),
  ]);
  const no = new Set(dismissed.results.map((r) => `${r.bowler_a}-${r.bowler_b}`));
  return groups.results.filter((g) => {
    const ids = g.ids.split(',').map(Number).sort((x, y) => x - y);
    for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) if (!no.has(`${ids[i]}-${ids[j]}`)) return true;
    return false;
  }).map((g) => ({ key: g.k, ids: g.ids.split(',').map(Number) }));
}

async function cleanupSummary(db) {
  const r = await db.batch([
    db.prepare('SELECT count(DISTINCT gg_number) AS n FROM bowlers WHERE gg_conflict = 1'),
    db.prepare("SELECT count(*) AS n FROM bowlers WHERE review_note <> ''"),
    db.prepare('SELECT count(*) AS n FROM unmatched_results'),
  ]);
  const dups = await openDuplicateGroups(db);
  return { conflict: r[0].results[0].n, review: r[1].results[0].n, unmatched: r[2].results[0].n, dups: dups.length };
}

// Card details for showing bowlers side by side.
async function bowlerCards(db, ids) {
  if (!ids.length) return [];
  const marks = ids.map(() => '?').join(',');
  const { results } = await db.prepare(
    `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.previous_names, b.qualified_date, b.original_member,
            b.status, b.status_note, b.notes, b.review_note, b.usbc_number, b.city, c.name AS club,
            (SELECT group_concat(year) FROM (SELECT year FROM bowler_years y WHERE y.bowler_id = b.id ORDER BY year)) AS years,
            (SELECT count(*) FROM results r WHERE r.bowler_id = b.id) AS scores
     FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.id IN (${marks}) ORDER BY b.id`
  ).bind(...ids).all();
  return results.map((r) => ({ ...r, years: r.years ? r.years.split(',').map(Number) : [] }));
}

const dateNum = (d) => {
  const m = String(d || '').match(/^(\d{4})(?:-(\d{2})-(\d{2}))?/);
  return m ? Number(m[1]) + ((Number(m[2] || 7) - 1) * 30.4 + Number(m[3] || 1)) / 365 : null;
};

async function cleanupNext(db, params) {
  const type = params.get('type');
  const after = params.get('after') || '';

  if (type === 'conflict') {
    const row = await db.prepare(
      'SELECT gg_number FROM bowlers WHERE gg_conflict = 1 AND gg_number > ? ORDER BY gg_number LIMIT 1'
    ).bind(Number(after) || 0).first();
    const left = await db.prepare('SELECT count(DISTINCT gg_number) AS n FROM bowlers WHERE gg_conflict = 1').first();
    if (!row) return { done: true, left: left.n };
    const gg = row.gg_number;
    const ids = (await db.prepare('SELECT id FROM bowlers WHERE gg_number = ?').bind(gg).all()).results.map((x) => x.id);
    const people = await bowlerCards(db, ids);
    // Numbers were handed out in order, so the neighbours' qualified dates hint at who really owns this one.
    const { results: near } = await db.prepare(
      `SELECT gg_number, first_name, last_name, qualified_date FROM bowlers
       WHERE gg_number BETWEEN ? AND ? AND gg_number <> ? AND gg_conflict = 0 ORDER BY gg_number`
    ).bind(gg - 3, gg + 3, gg).all();
    const nearDates = near.map((n) => dateNum(n.qualified_date)).filter((x) => x != null);
    let likely = null;
    if (nearDates.length >= 2) {
      const mid = nearDates.reduce((s, x) => s + x, 0) / nearDates.length;
      const scored = people.map((p) => ({ id: p.id, d: dateNum(p.qualified_date) })).filter((p) => p.d != null)
        .map((p) => ({ ...p, off: Math.abs(p.d - mid) })).sort((x, y) => x.off - y.off);
      // only suggest when one clearly fits and another clearly doesn't
      if (scored.length >= 2 && scored[0].off < 1 && scored[1].off - scored[0].off > 0.5) likely = scored[0].id;
    }
    return { type, cursor: gg, gg_number: gg, people, nearby: near, likely_owner: likely, left: left.n, next_free: (await nextFreeGg(db)).gg_number };
  }

  if (type === 'dups') {
    const groups = await openDuplicateGroups(db);
    const g = groups.find((x) => x.key > after);
    if (!g) return { done: true, left: groups.length };
    return { type, cursor: g.key, people: await bowlerCards(db, g.ids), left: groups.length };
  }

  if (type === 'review') {
    const row = await db.prepare("SELECT id FROM bowlers WHERE review_note <> '' AND id > ? ORDER BY id LIMIT 1").bind(Number(after) || 0).first();
    const left = await db.prepare("SELECT count(*) AS n FROM bowlers WHERE review_note <> ''").first();
    return row ? { type, cursor: row.id, id: row.id, left: left.n } : { done: true, left: left.n };
  }

  if (type === 'unmatched') {
    const u = await db.prepare('SELECT * FROM unmatched_results WHERE id > ? ORDER BY id LIMIT 1').bind(Number(after) || 0).first();
    const left = await db.prepare('SELECT count(*) AS n FROM unmatched_results').first();
    if (!u) return { done: true, left: left.n };
    // score everyone again with the current matcher (new bowlers may have been added since the upload),
    // and keep anyone picked as a candidate back then
    const m = matchName(await loadNameIndex(db), u.name, { year: u.year, events: { event1: u.event1, event2: u.event2, event3: u.event3, total: u.total, otherScoresCount: true } });
    const score = new Map(m.candidates.map((c) => [c.id, c]));
    const ids = [...new Set([...m.candidates.map((c) => c.id), ...JSON.parse(u.candidates || '[]')])].slice(0, 15);
    const people = (await bowlerCards(db, ids)).map((p) => {
      const c = score.get(p.id);
      return { ...p, pts: c ? c.pts : -999, why: c ? explain(c) : 'Suggested at upload', best: p.id === m.match_id };
    });
    people.sort((x, y) => y.pts - x.pts);
    return { type, cursor: u.id, item: u, people, confidence: m.confidence, left: left.n };
  }

  throw new HttpError(400, 'Unknown cleanup queue.');
}

async function nextFreeGg(db) {
  const r = await db.prepare('SELECT max(gg_number) AS m FROM bowlers').first();
  return { gg_number: (r.m || 0) + 1 };
}

async function markNotDuplicates(db, data, ctx) {
  const ids = [...new Set((data.ids || []).map(Number).filter((n) => Number.isInteger(n) && n > 0))].sort((x, y) => x - y);
  if (ids.length < 2) throw new HttpError(400, 'Pick at least two bowlers.');
  const stmts = [];
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    stmts.push(db.prepare('INSERT OR IGNORE INTO not_duplicates (bowler_a, bowler_b) VALUES (?, ?)').bind(ids[i], ids[j]));
  }
  await db.batch(stmts);
  if (ctx) {
    const { results: ppl } = await db.prepare(`SELECT id, first_name, last_name, gg_number FROM bowlers WHERE id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
    await log(db, ctx, 'bowler.not_duplicate', 'bowler', ids[0], `Marked as different people: ${ppl.map((p) => `${p.first_name} ${p.last_name} #${p.gg_number ?? '?'}`).join(', ')}`);
  }
  return { ok: true };
}

// Combine two records for the same person. `keep` stays; `remove` is folded into it and deleted.
// Blank fields on the kept record are filled from the other; years and scores are combined
// (where both have scores for the same year, the kept record's scores win).
async function mergeBowlers(db, data, ctx) {
  const keep = toId(data.keep), remove = toId(data.remove);
  if (keep === remove) throw new HttpError(400, 'Pick two different bowlers.');
  const [kr, rr] = await db.batch([
    db.prepare('SELECT * FROM bowlers WHERE id = ?').bind(keep),
    db.prepare('SELECT * FROM bowlers WHERE id = ?').bind(remove),
  ]);
  const k = kr.results[0], r = rr.results[0];
  if (!k || !r) throw new HttpError(404, 'Bowler not found.');

  const set = {};
  for (const [field, type] of Object.entries(BOWLER_FIELDS)) {
    if (['notes', 'review_note', 'previous_names', 'original_member'].includes(field)) continue;
    const empty = type === 'text' ? !String(k[field] ?? '').trim() : k[field] == null;
    if (empty && r[field] != null && String(r[field]).trim() !== '') set[field] = r[field];
  }
  const names = [...String(k.previous_names || '').split(','), ...String(r.previous_names || '').split(','),
    r.last_name !== k.last_name ? r.last_name : ''].map((s) => s.trim()).filter((s) => s && s !== k.last_name);
  set.previous_names = [...new Set(names)].join(', ');
  const joinText = (a, b) => [a, b].map((s) => String(s || '').trim()).filter(Boolean).join('; ');
  set.notes = joinText(k.notes, r.notes);
  if (r.gg_number != null && k.gg_number != null && r.gg_number !== k.gg_number) {
    set.notes = joinText(set.notes, `Merged with a record that had GG# ${r.gg_number}`);
  }
  set.review_note = String(k.review_note || '').trim();
  set.original_member = k.original_member || r.original_member ? 1 : 0;

  const keys = Object.keys(set);
  await db.batch([
    db.prepare(`UPDATE bowlers SET ${keys.map((x) => `${x} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .bind(...keys.map((x) => set[x]), keep),
    db.prepare('INSERT OR IGNORE INTO bowler_years (bowler_id, year, uncertain, source) SELECT ?, year, uncertain, source FROM bowler_years WHERE bowler_id = ?').bind(keep, remove),
    db.prepare('UPDATE game_200s SET bowler_id = ? WHERE bowler_id = ?').bind(keep, remove),
    db.prepare('UPDATE OR IGNORE results SET bowler_id = ? WHERE bowler_id = ?').bind(keep, remove),
    db.prepare('UPDATE honors SET bowler_id = ? WHERE bowler_id = ?').bind(keep, remove),
    db.prepare('UPDATE OR IGNORE name_aliases SET bowler_id = ? WHERE bowler_id = ?').bind(keep, remove),
    db.prepare('DELETE FROM results WHERE bowler_id = ?').bind(remove),
    db.prepare('DELETE FROM bowler_years WHERE bowler_id = ?').bind(remove),
    db.prepare('DELETE FROM not_duplicates WHERE bowler_a = ? OR bowler_b = ?').bind(remove, remove),
    db.prepare('DELETE FROM bowlers WHERE id = ?').bind(remove),
  ]);
  // point any waiting unmatched scores at the kept record instead
  const { results: waiting } = await db.prepare('SELECT id, candidates FROM unmatched_results WHERE candidates LIKE ?').bind(`%${remove}%`).all();
  const fix = waiting.map((u) => {
    const c = JSON.parse(u.candidates || '[]').map((x) => (x === remove ? keep : x));
    return db.prepare('UPDATE unmatched_results SET candidates = ? WHERE id = ?').bind(JSON.stringify([...new Set(c)]), u.id);
  });
  if (fix.length) await db.batch(fix);
  await recount200(db, [keep]);
  await refreshConflicts(db);
  if (ctx) await log(db, ctx, 'bowler.merge', 'bowler', keep,
    `Merged ${r.first_name} ${r.last_name} #${r.gg_number ?? '?'} (${r.id}) into ${k.first_name} ${k.last_name} #${k.gg_number ?? '?'}`);
  return getBowler(db, keep);
}

// A score whose bowler isn't in the records yet: create her and attach the score.
async function unmatchedToNewBowler(db, id, data, ctx) {
  const u = await db.prepare('SELECT * FROM unmatched_results WHERE id = ?').bind(id).first();
  if (!u) throw new HttpError(404, 'Already handled.');
  const words = String(u.name).trim().split(/\s+/);
  const fields = {
    first_name: String(data.first_name ?? words[0] ?? '').trim(),
    last_name: String(data.last_name ?? words.slice(1).join(' ')).trim(),
    gg_number: intOrNull(data.gg_number),
    club_id: intOrNull(data.club_id),
    status: 'active',
  };
  const created = await saveBowler(db, null, fields, ctx);
  await resolveUnmatched(db, id, { bowler_id: created.bowler.id }, ctx);
  return { bowler_id: created.bowler.id };
}

// ---------- membership applications ----------
// Public (no sign-in): the website's Join form creates an application, uploads proof files one at a time
// with a one-time token, then marks it complete. Every check the form makes in the browser is made again here.
// Portal (signed in): list, review proof, mark proof/fee, approve (creates or links the bowler record) or decline.

const APP_MAX_FILES = 5;
const APP_MAX_FILE_BYTES = 25 * 1024 * 1024;
const APP_MIN_FILL_MS = 10000;      // people take longer than this to fill in three steps
const APP_PER_IP_HOUR = 5;
const APP_PER_IP_DAY = 15;
const APP_FILE_EXT = /\.(pdf|docx?|png|jpe?g|webp|heic|xlsx?|csv)$/i;
const APP_TEXT = ['fullName', 'street', 'addressLine2', 'city', 'state', 'association', 'eventName', 'director'];
const APP_LINK = /(https?:\/\/|www\.|\.(com|net|org|ru|xyz|info|top)\b|<\s*\/?[a-z]|\[url)/i;
const APP_FIELDS = [ // name, form step, max length, required
  ['fullName', 0, 150, true], ['email', 0, 254, true], ['phone', 0, 40, true], ['street', 0, 200, true],
  ['addressLine2', 0, 150, false], ['city', 0, 100, true], ['state', 0, 60, true], ['zip', 0, 10, true],
  ['association', 0, 200, true], ['eventName', 1, 200, true], ['director', 1, 150, true], ['scoreDate', 1, 10, true],
  ['scoreType', 1, 10, true],
];
const REF_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ'; // no 0/O/1/I
const makeRef = () => 'GG-' + [...crypto.getRandomValues(new Uint8Array(6))].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
const fieldError = (field, step, message) => Object.assign(new HttpError(400, message), { extra: { field, step } });
const todayDenver = (at = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Denver', year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
const dayNumber = (d) => { const [y, m, dd] = d.split('-').map(Number); return Date.UTC(y, m - 1, dd) / 86400e3; };
const clip = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

function validateApplication(b) {
  const d = {};
  for (const [name, step, max, required] of APP_FIELDS) {
    const v = typeof b[name] === 'string' ? b[name].trim() : '';
    if (v.length > max) throw fieldError(name, step, 'That’s too long.');
    if (required && !v) throw fieldError(name, step, 'Please complete this field.');
    if (APP_TEXT.includes(name) && APP_LINK.test(v)) throw fieldError(name, step, 'Links and code aren’t allowed here.');
    d[name] = v;
  }
  if (!/^[\p{L}][\p{L} .,'’-]*$/u.test(d.fullName)) throw fieldError('fullName', 0, 'Enter your name using letters only.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) throw fieldError('email', 0, 'Enter a valid email address.');
  const digits = d.phone.replace(/\D/g, '');
  if (!/^1?\d{10}$/.test(digits)) throw fieldError('phone', 0, 'Enter a 10-digit phone number.');
  const ten = digits.length === 11 ? digits.slice(1) : digits;
  d.phone = `(${ten.slice(0, 3)}) ${ten.slice(3, 6)}-${ten.slice(6)}`;
  if (!/^[0-9]{5}(-[0-9]{4})?$/.test(d.zip)) throw fieldError('zip', 0, 'Enter a 5-digit ZIP code or ZIP+4.');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.scoreDate)) throw fieldError('scoreDate', 1, 'Choose the date of your score.');
  const age = dayNumber(todayDenver()) - dayNumber(d.scoreDate);
  if (age < -1 || age > 366) throw fieldError('scoreDate', 1, 'Choose a date within the past 365 days, not a future date.');
  if (!['game', 'series'].includes(d.scoreType)) throw fieldError('scoreType', 1, 'Choose a score type.');
  const score = Number(b.score);
  const [min, max] = d.scoreType === 'game' ? [225, 300] : [550, 900];
  if (!Number.isInteger(score) || score < min || score > max) throw fieldError('score', 1, `Enter a score from ${min} to ${max}.`);
  d.score = score;
  d.proofMethod = b.proofMethod === 'mail' ? 'mail' : 'upload';
  const n = Number(b.fileCount);
  if (d.proofMethod === 'upload' && (!Number.isInteger(n) || n < 1 || n > APP_MAX_FILES)) throw fieldError('score-proof', 2, 'Choose at least one proof file, or select Mail proof.');
  d.fileCount = d.proofMethod === 'upload' ? n : 0;
  if (b.acknowledged !== true) throw fieldError('acknowledged', 2, 'Please acknowledge the fee and proof requirement.');
  return d;
}

async function verifyTurnstile(env, token, ip) {
  if (!env.TURNSTILE_SECRET) return true; // human check not switched on
  if (!token || typeof token !== 'string' || token.length > 2048) return false;
  const form = new FormData();
  form.append('secret', env.TURNSTILE_SECRET);
  form.append('response', token);
  if (ip) form.append('remoteip', ip);
  const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: form });
  const out = res.ok ? await res.json().catch(() => ({})) : {};
  return out.success === true;
}

async function createApplication(request, env) {
  const db = env.DB;
  const b = await body(request);
  if (clip(b.website, 200)) throw new HttpError(400, 'Something went wrong. Please try again.'); // hidden bot trap
  if (!(Number(b.elapsedMs) >= APP_MIN_FILL_MS)) throw fieldError('acknowledged', 2, 'Please take a moment to look over your application, then send it again.');
  const d = validateApplication(b);
  const ip = request.headers.get('cf-connecting-ip') || '';
  const ipHash = ip ? (await sha256('gg-ip:' + ip)).slice(0, 32) : '';
  if (ipHash) {
    const now = Date.now();
    const row = await db.prepare('SELECT SUM(created_at > ?) AS hour, COUNT(*) AS day FROM applications WHERE ip_hash = ? AND created_at > ?')
      .bind(now - 3600e3, ipHash, now - 86400e3).first();
    if ((row?.hour || 0) >= APP_PER_IP_HOUR || (row?.day || 0) >= APP_PER_IP_DAY) {
      throw new HttpError(429, 'Too many applications from this connection. Please try again later or email the club.');
    }
  }
  if (!(await verifyTurnstile(env, b.turnstileToken, ip))) throw fieldError('turnstile', 2, 'The human check didn’t go through. Please try it again.');
  const token = b64url(crypto.getRandomValues(new Uint8Array(32)));
  let ref = makeRef();
  for (let i = 0; i < 3 && (await db.prepare('SELECT 1 FROM applications WHERE ref = ?').bind(ref).first()); i++) ref = makeRef();
  const row = await db.prepare(
    `INSERT INTO applications (ref, status, full_name, email, phone, street, address_line2, city, state, zip, association, event_name,
       director, score_date, score_type, score, proof_method, file_count, upload_token, ip_hash, created_at)
     VALUES (?, 'uploading', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`
  ).bind(ref, d.fullName, d.email.toLowerCase(), d.phone, d.street, d.addressLine2, d.city, d.state, d.zip, d.association, d.eventName,
    d.director, d.scoreDate, d.scoreType, d.score, d.proofMethod, d.fileCount, await sha256(token), ipHash, Date.now()).first();
  return json({ id: row.id, ref, uploadToken: token }, 201);
}

async function pendingApplication(request, db, id) {
  const token = request.headers.get('x-upload-token') || '';
  const app = await db.prepare('SELECT * FROM applications WHERE id = ?').bind(id).first();
  const gone = new HttpError(404, 'This application can’t take files anymore. Please start again.');
  if (!app || app.status !== 'uploading' || !app.upload_token || !token) throw gone;
  if ((await sha256(token)) !== app.upload_token) throw gone;
  if (Date.now() - app.created_at > 6 * 3600e3) throw new HttpError(410, 'This application expired. Please start again.');
  return app;
}

async function uploadApplicationFile(request, env, id) {
  if (!env.PROOFS) throw new HttpError(503, 'File uploads aren’t set up yet. Choose “Mail proof” instead.');
  const app = await pendingApplication(request, env.DB, id);
  if (app.proof_method !== 'upload') throw new HttpError(400, 'This application is set to mail proof.');
  let name = '';
  try { name = decodeURIComponent(request.headers.get('x-file-name') || ''); } catch { /* bad encoding */ }
  name = name.replace(/[\u0000-\u001f\\/]/g, '_').trim().slice(-120);
  if (!name || !APP_FILE_EXT.test(name)) throw new HttpError(400, 'Choose a PDF, document, image or spreadsheet.');
  const size = Number(request.headers.get('content-length') || 0);
  if (!size || !request.body) throw new HttpError(411, `“${name}” is empty.`);
  if (size > APP_MAX_FILE_BYTES) throw new HttpError(413, `“${name}” is larger than 25 MB.`);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM application_files WHERE application_id = ?').bind(id).first();
  if (n >= Math.min(app.file_count, APP_MAX_FILES)) throw new HttpError(400, `You can attach up to ${app.file_count} file${app.file_count === 1 ? '' : 's'}.`);
  const type = (request.headers.get('content-type') || 'application/octet-stream').split(';')[0].slice(0, 100);
  const key = `${app.ref}/${crypto.randomUUID()}-${name.replace(/[^\w.\- ]+/g, '_')}`;
  const obj = await env.PROOFS.put(key, request.body, { httpMetadata: { contentType: type }, customMetadata: { name, application: app.ref } });
  if (!obj) throw new HttpError(500, `“${name}” didn’t upload.`);
  await env.DB.prepare('INSERT INTO application_files (application_id, key, name, type, size, created_at) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(id, key, name, type, obj.size ?? size, Date.now()).run();
  return json({ ok: true }, 201);
}

async function completeApplication(request, env, id) {
  const app = await pendingApplication(request, env.DB, id);
  const { n } = await env.DB.prepare('SELECT COUNT(*) AS n FROM application_files WHERE application_id = ?').bind(id).first();
  if (app.proof_method === 'upload' && n < 1) throw new HttpError(400, 'Your proof files didn’t arrive. Please send again.');
  await env.DB.prepare("UPDATE applications SET status = 'new', upload_token = NULL, submitted_at = ? WHERE id = ?").bind(Date.now(), id).run();
  await log(env.DB, { user: null, name: app.full_name + ' (applicant)' }, 'application.received', 'application', id,
    `Application ${app.ref} received from ${app.full_name}: ${app.score} ${app.score_type}, ${app.proof_method === 'mail' ? 'proof by mail' : `${n} proof file${n === 1 ? '' : 's'}`}`);
  return json({ ok: true, ref: app.ref });
}

async function deleteApplicationData(env, id) {
  const { results } = await env.DB.prepare('SELECT key FROM application_files WHERE application_id = ?').bind(id).all();
  if (results.length && env.PROOFS) await env.PROOFS.delete(results.map((r) => r.key));
  await env.DB.batch([
    env.DB.prepare('DELETE FROM application_files WHERE application_id = ?').bind(id),
    env.DB.prepare('DELETE FROM applications WHERE id = ?').bind(id),
  ]);
}

// Daily: remove applications that were started but never finished (and their files).
async function cleanupAbandoned(env) {
  const { results } = await env.DB.prepare("SELECT id FROM applications WHERE status = 'uploading' AND created_at < ? LIMIT 200")
    .bind(Date.now() - 2 * 86400e3).all();
  for (const { id } of results) await deleteApplicationData(env, id);
  return results.length;
}

// --- portal side ---

async function listApplications(db, params) {
  const status = params.get('status') || 'new';
  const where = ["a.status <> 'uploading'"];
  const binds = [];
  if (['new', 'approved', 'declined'].includes(status)) { where.push('a.status = ?'); binds.push(status); }
  const q = clip(params.get('q'), 100).toLowerCase().replace(/[%_]/g, '');
  if (q) {
    where.push('(lower(a.full_name) LIKE ? OR lower(a.email) LIKE ? OR lower(a.ref) LIKE ? OR lower(a.city) LIKE ? OR lower(a.association) LIKE ?)');
    binds.push(...Array(5).fill(`%${q}%`));
  }
  const [list, counts] = await db.batch([
    db.prepare(
      `SELECT a.id, a.ref, a.status, a.full_name, a.email, a.phone, a.street, a.address_line2, a.city, a.state, a.zip, a.association,
              a.event_name, a.director, a.score_date, a.score_type, a.score, a.proof_method, a.proof_ok, a.fee_paid, a.bowler_id,
              a.submitted_at, a.decided_by, a.decided_at, b.gg_number,
              (SELECT count(*) FROM application_files f WHERE f.application_id = a.id) AS files
       FROM applications a LEFT JOIN bowlers b ON b.id = a.bowler_id
       WHERE ${where.join(' AND ')} ORDER BY a.submitted_at ${status === 'new' ? 'ASC' : 'DESC'} LIMIT 500`
    ).bind(...binds),
    db.prepare("SELECT status, count(*) AS n FROM applications WHERE status <> 'uploading' GROUP BY status"),
  ]);
  const c = { new: 0, approved: 0, declined: 0 };
  for (const r of counts.results) c[r.status] = r.n;
  c.all = c.new + c.approved + c.declined;
  return { applications: list.results, counts: c };
}

async function getApplication(db, id) {
  const app = await db.prepare("SELECT * FROM applications WHERE id = ? AND status <> 'uploading'").bind(id).first();
  if (!app) throw new HttpError(404, 'Application not found.');
  delete app.upload_token;
  delete app.ip_hash;
  const [files, hist, bowler] = await db.batch([
    db.prepare('SELECT id, name, type, size, created_at FROM application_files WHERE application_id = ? ORDER BY id').bind(id),
    db.prepare("SELECT * FROM activity WHERE target_type = 'application' AND target_id = ? ORDER BY id DESC").bind(id),
    app.bowler_id ? db.prepare('SELECT b.id, b.gg_number, b.first_name, b.last_name, c.name AS club FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.id = ?').bind(app.bowler_id)
      : db.prepare('SELECT NULL'),
  ]);
  // possible existing records: returning members, or someone already entered by hand.
  // Same email first, then the name matcher's suggestions (only ones whose first name fits too).
  const index = await loadNameIndex(db);
  const m = matchName(index, app.full_name, { club: app.association });
  const email = String(app.email || '').toLowerCase();
  const byEmail = email ? index.all.filter((b) => b.email && b.email.toLowerCase() === email) : [];
  const seen = new Set();
  const matches = [
    ...byEmail.map((b) => ({ b, why: 'Same email' })),
    ...m.candidates.filter((c) => !c.warn.some((w) => w.startsWith('Different first name'))).map((c) => ({ b: index.byId.get(c.id), why: explain(c) })),
  ].filter(({ b }) => b && !seen.has(b.id) && seen.add(b.id)).slice(0, 8).map(({ b, why }) => ({
    id: b.id, gg_number: b.gg_number, first_name: b.first_name, last_name: b.last_name, previous_names: b.previous_names,
    email: b.email, status: b.status, qualified_date: b.qualified_date, club: b.club, why,
  }));
  return {
    application: app, files: files.results, history: hist.results, matches,
    bowler: app.bowler_id ? bowler.results[0] || null : null,
    next_gg: (await nextFreeGg(db)).gg_number,
  };
}

async function updateApplication(db, ctx, id, data) {
  const app = await db.prepare("SELECT * FROM applications WHERE id = ? AND status <> 'uploading'").bind(id).first();
  if (!app) throw new HttpError(404, 'Application not found.');
  const sets = [], binds = [], notes = [];
  for (const [k, on, off] of [['proof_ok', 'proof checked', 'proof unchecked'], ['fee_paid', '$20 fee received', 'fee unmarked']]) {
    if (k in data) { const v = data[k] ? 1 : 0; if (v !== app[k]) { sets.push(`${k} = ?`); binds.push(v); notes.push(v ? on : off); } }
  }
  if ('notes' in data) { const v = clip(data.notes, 4000); if (v !== app.notes) { sets.push('notes = ?'); binds.push(v); notes.push('notes'); } }
  if ('status' in data && data.status !== app.status) {
    if (!['new', 'declined'].includes(data.status)) throw new HttpError(400, 'Use Approve to approve an application.');
    if (app.status === 'approved') throw new HttpError(409, 'This application is already approved and has a bowler record.');
    sets.push('status = ?', 'decided_by = ?', 'decided_at = ?');
    binds.push(data.status, data.status === 'declined' ? ctx.name : '', data.status === 'declined' ? new Date().toISOString() : null);
    notes.push(data.status === 'declined' ? 'declined' : 'moved back to New');
  }
  if (sets.length) {
    await db.prepare(`UPDATE applications SET ${sets.join(', ')} WHERE id = ?`).bind(...binds, id).run();
    await log(db, ctx, 'application.update', 'application', id, `${app.ref} ${app.full_name}: ${notes.join(', ')}`);
  }
  return getApplication(db, id);
}

// Approve: make the bowler record (or attach to an existing one) and mark the application approved.
async function approveApplication(db, ctx, id, data) {
  const app = await db.prepare("SELECT * FROM applications WHERE id = ? AND status <> 'uploading'").bind(id).first();
  if (!app) throw new HttpError(404, 'Application not found.');
  if (app.status === 'approved') throw new HttpError(409, 'Already approved.');
  const joinNote = `Joined through website application ${app.ref}: ${app.score} scratch ${app.score_type} on ${app.score_date} (${app.event_name}).`;
  let bowlerId;
  if (data.bowler_id) {
    bowlerId = toId(data.bowler_id);
    const b = await db.prepare('SELECT * FROM bowlers WHERE id = ?').bind(bowlerId).first();
    if (!b) throw new HttpError(404, 'Bowler not found.');
    // fill in anything the record is missing from the application; never overwrite what's there
    const fill = { address: [app.street, app.address_line2].filter(Boolean).join(', '), city: app.city, state: app.state, zip: app.zip, phone: app.phone, email: app.email };
    const upd = { status: 'active' };
    for (const [k, v] of Object.entries(fill)) if (!String(b[k] || '').trim() && v) upd[k] = v;
    upd.notes = [b.notes, joinNote].filter((x) => String(x || '').trim()).join('; ');
    await saveBowler(db, bowlerId, upd, ctx);
  } else {
    const gg = intOrNull(data.gg_number);
    if (gg != null) {
      const taken = await db.prepare('SELECT first_name, last_name FROM bowlers WHERE gg_number = ?').bind(gg).first();
      if (taken) throw new HttpError(409, `GG# ${gg} already belongs to ${taken.first_name} ${taken.last_name}.`);
    }
    const words = app.full_name.trim().split(/\s+/);
    const created = await saveBowler(db, null, {
      first_name: clip(data.first_name, 80) || words.slice(0, -1).join(' ') || words[0],
      last_name: clip(data.last_name, 80) || (words.length > 1 ? words[words.length - 1] : ''),
      gg_number: gg, club_id: intOrNull(data.club_id),
      address: [app.street, app.address_line2].filter(Boolean).join(', '), city: app.city, state: app.state, zip: app.zip,
      phone: app.phone, email: app.email,
      qualified_date: /^\d{4}(-\d{2}-\d{2})?$/.test(clip(data.qualified_date, 10)) ? clip(data.qualified_date, 10) : app.score_date,
      qualifying_score: app.score, status: 'active', notes: joinNote,
    }, ctx);
    bowlerId = created.bowler.id;
  }
  await db.prepare("UPDATE applications SET status = 'approved', bowler_id = ?, decided_by = ?, decided_at = ? WHERE id = ?")
    .bind(bowlerId, ctx.name, new Date().toISOString(), id).run();
  const b = await db.prepare('SELECT first_name, last_name, gg_number FROM bowlers WHERE id = ?').bind(bowlerId).first();
  await log(db, ctx, 'application.approve', 'application', id,
    `Approved ${app.ref} ${app.full_name} → ${data.bowler_id ? 'existing record' : 'new record'} ${b.first_name} ${b.last_name}${b.gg_number ? ` #${b.gg_number}` : ''}`);
  return getApplication(db, id);
}

async function applicationFile(env, fileId, download) {
  const f = await env.DB.prepare(
    "SELECT f.* FROM application_files f JOIN applications a ON a.id = f.application_id WHERE f.id = ? AND a.status <> 'uploading'"
  ).bind(fileId).first();
  if (!f) throw new HttpError(404, 'File not found.');
  const obj = env.PROOFS ? await env.PROOFS.get(f.key) : null;
  if (!obj) throw new HttpError(404, 'That file is missing from storage.');
  const viewable = /^(application\/pdf|image\/(png|jpeg|webp|gif))$/.test(f.type);
  const disposition = download || !viewable ? 'attachment' : 'inline';
  return new Response(obj.body, {
    headers: {
      'content-type': viewable ? f.type : 'application/octet-stream',
      'content-disposition': `${disposition}; filename="${f.name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(f.name)}`,
      'content-length': String(obj.size),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
      // uploaded files are never trusted as active content (Chrome won't show a sandboxed PDF, so PDFs skip it)
      ...(f.type === 'application/pdf' && disposition === 'inline' ? {} : { 'content-security-policy': "sandbox; default-src 'none'; img-src 'self'; style-src 'unsafe-inline'" }),
    },
  });
}

// ---------- settings ----------

function barSettings(rows) {
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  const milestones = String(m.bar_milestones || '5,10,15,20,25,30,35,40,45,50').split(',').map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  return { milestones: [...new Set(milestones)], tracked_from: Number(m.bars_tracked_from) || 2027 };
}

async function saveSettings(db, ctx, data) {
  const stmts = [];
  const ch = [];
  if ('milestones' in data) {
    const list = String(data.milestones).split(/[\s,]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0 && n < 100);
    if (!list.length) throw new HttpError(400, 'Enter the years-bowled counts that earn a bar, like 5, 10, 15.');
    const v = [...new Set(list)].sort((a, b) => a - b).join(',');
    stmts.push(db.prepare("INSERT INTO settings (key, value) VALUES ('bar_milestones', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(v));
    ch.push(`bar milestones ${v}`);
  }
  if ('tracked_from' in data) {
    const y = intOrNull(data.tracked_from);
    if (!y || y < 1957 || y > 2100) throw new HttpError(400, 'Enter a tournament year.');
    stmts.push(db.prepare("INSERT INTO settings (key, value) VALUES ('bars_tracked_from', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").bind(String(y)));
    ch.push(`bars tracked from ${y}`);
  }
  if (stmts.length) { await db.batch(stmts); await log(db, ctx, 'settings.update', 'settings', null, `Year bar settings: ${ch.join(', ')}`); }
  return barSettings((await db.prepare('SELECT key, value FROM settings').all()).results);
}

// ---------- year bars ----------
// A bar is earned at each milestone of tournament years bowled. The year she reached it is her Nth year bowled.
// When the old sheet's count is higher than the list of years (early years never listed), the missing years
// are counted first, so a milestone inside them was reached "before the records" and is assumed given.

function barStatus(years, cfg, barHonors) {
  const ys = [...new Set(years)].sort((a, b) => a - b);
  const count = ys.length;
  const byMilestone = {};
  for (const h of barHonors) if (h.milestone) byMilestone[h.milestone] = h;
  const list = [];
  for (const m of cfg.milestones) {
    const h = byMilestone[m];
    if (m > count) { if (h) list.push({ milestone: m, status: h.year ? 'given' : 'owed', given_year: h.year, honor_id: h.id, reached: null }); continue; }
    const idx = m - 1;
    const reached = idx >= 0 ? ys[idx] : null;
    let status;
    if (h) status = h.year ? 'given' : 'owed';
    else if (reached == null || reached < cfg.tracked_from) status = 'assumed';
    else status = 'due';
    list.push({ milestone: m, reached, status, given_year: h ? h.year : null, honor_id: h ? h.id : null });
  }
  const next = cfg.milestones.find((m) => m > count) || null;
  return { count, list, next, next_in: next ? next - count : null };
}

async function barsOverview(db, params) {
  const cfg = barSettings((await db.prepare('SELECT key, value FROM settings').all()).results);
  const region = params.get('region') || '';
  const club = intOrNull(params.get('club'));
  const [rows, hon, latest] = await db.batch([
    db.prepare(
      `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.status, c.name AS club, c.region,
              (SELECT group_concat(year) FROM bowler_years y WHERE y.bowler_id = b.id) AS years
       FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id
       WHERE b.status <> 'deceased' ${region ? 'AND c.region = ?' : ''} ${club ? 'AND b.club_id = ?' : ''}
         AND EXISTS (SELECT 1 FROM bowler_years y WHERE y.bowler_id = b.id)`
    ).bind(...[region, club].filter(Boolean)),
    db.prepare("SELECT * FROM honors WHERE kind = 'bar' AND bowler_id IS NOT NULL"),
    db.prepare('SELECT max(year) AS y FROM bowler_years'),
  ]);
  const barsBy = {};
  for (const h of hon.results) (barsBy[h.bowler_id] ||= []).push(h);
  const lastYear = latest.results[0].y || new Date().getFullYear();
  const nextYear = lastYear + 1;
  const due = [], upcoming = [];
  for (const r of rows.results) {
    const ys = r.years ? r.years.split(',').map(Number) : [];
    const st = barStatus(ys, cfg, barsBy[r.id] || []);
    const base = { id: r.id, gg_number: r.gg_number, name: `${r.first_name} ${r.last_name}`.trim(), club: r.club, region: r.region,
      years_bowled: st.count, last_year: ys.length ? Math.max(...ys) : null };
    for (const b of st.list) if (b.status === 'due' || b.status === 'owed') due.push({ ...base, milestone: b.milestone, reached: b.reached, owed: b.status === 'owed', honor_id: b.honor_id });
    if (st.next_in === 1) upcoming.push({ ...base, milestone: st.next, recent: !!base.last_year && base.last_year >= lastYear - 2 });
  }
  const sort = (x, y) => x.milestone - y.milestone || x.name.localeCompare(y.name);
  due.sort(sort);
  upcoming.sort((x, y) => (y.recent - x.recent) || sort(x, y));
  const { results: given } = await db.prepare(
    `SELECT h.*, b.first_name, b.last_name, b.gg_number FROM honors h JOIN bowlers b ON b.id = h.bowler_id
     WHERE h.kind = 'bar' AND h.year IS NOT NULL ORDER BY h.year DESC, h.id DESC LIMIT 300`
  ).all();
  return { settings: cfg, last_year: lastYear, next_year: nextYear, due, upcoming, given };
}

async function giveBars(db, ctx, data) {
  const year = intOrNull(data.year);
  if (!year || year < 1957 || year > 2100) throw new HttpError(400, 'Enter the year the bars were handed out.');
  const items = (Array.isArray(data.items) ? data.items : []).slice(0, 1000);
  if (!items.length) throw new HttpError(400, 'Pick at least one bar.');
  const stmts = [];
  for (const it of items) {
    const bid = toId(it.bowler_id), m = intOrNull(it.milestone);
    if (!m) continue;
    stmts.push(db.prepare("DELETE FROM honors WHERE kind = 'bar' AND bowler_id = ? AND milestone = ?").bind(bid, m));
    stmts.push(db.prepare("INSERT INTO honors (bowler_id, kind, year, title, milestone, created_by) VALUES (?, 'bar', ?, ?, ?, ?)")
      .bind(bid, year, `${m}-year bar`, m, ctx.name));
  }
  await db.batch(stmts);
  const counts = {};
  for (const it of items) counts[it.milestone] = (counts[it.milestone] || 0) + 1;
  await log(db, ctx, 'bars.give', 'bars', year, `Marked ${items.length} year bar${items.length === 1 ? '' : 's'} as given in ${year}: ${Object.entries(counts).map(([m, n]) => `${n}× ${m}-year`).join(', ')}`);
  if (items.length === 1) {
    const b = await db.prepare('SELECT first_name, last_name FROM bowlers WHERE id = ?').bind(items[0].bowler_id).first();
    if (b) await log(db, ctx, 'bars.give', 'bowler', items[0].bowler_id, `${b.first_name} ${b.last_name}: ${items[0].milestone}-year bar given in ${year}`);
  }
  return { ok: true, given: items.length };
}

// Mark a bar as owed (e.g. reached before tracking began but never handed out).
async function oweBar(db, ctx, data) {
  const bid = toId(data.bowler_id), m = intOrNull(data.milestone);
  if (!m) throw new HttpError(400, 'Which bar?');
  const b = await db.prepare('SELECT first_name, last_name FROM bowlers WHERE id = ?').bind(bid).first();
  if (!b) throw new HttpError(404, 'Bowler not found.');
  await db.batch([
    db.prepare("DELETE FROM honors WHERE kind = 'bar' AND bowler_id = ? AND milestone = ?").bind(bid, m),
    db.prepare("INSERT INTO honors (bowler_id, kind, year, title, milestone, detail, created_by) VALUES (?, 'bar', NULL, ?, ?, 'owed', ?)").bind(bid, `${m}-year bar`, m, ctx.name),
  ]);
  await log(db, ctx, 'bars.owe', 'bowler', bid, `${b.first_name} ${b.last_name}: ${m}-year bar marked as still owed`);
  return { ok: true };
}

// ---------- honors & awards ----------

// No "High game": 200 games have their own list (Records → 200 games).
const HONOR_KINDS = { hall_of_fame: 'Hall of Fame', champion: 'Champion', series: 'High series', bar: 'Year bar', other: 'Other honor' };

async function listHonors(db, params) {
  const where = [], binds = [];
  const kind = params.get('kind');
  if (kind && HONOR_KINDS[kind]) { where.push('h.kind = ?'); binds.push(kind); } else where.push("h.kind <> 'bar'");
  const year = intOrNull(params.get('year'));
  if (year) { where.push('h.year = ?'); binds.push(year); }
  if (params.get('unlinked') === '1') where.push('h.bowler_id IS NULL');
  if (params.get('check') === '1') where.push("h.match_note <> ''");
  const q = clip(params.get('q'), 80).toLowerCase().replace(/[%_]/g, '');
  if (q) { where.push("(lower(h.name) LIKE ? OR lower(b.first_name || ' ' || b.last_name) LIKE ? OR lower(h.title) LIKE ? OR lower(h.detail) LIKE ?)"); binds.push(...Array(4).fill(`%${q}%`)); }
  const [list, counts] = await db.batch([
    db.prepare(
      `SELECT h.*, b.first_name, b.last_name, b.gg_number, c.name AS club FROM honors h
       LEFT JOIN bowlers b ON b.id = h.bowler_id LEFT JOIN clubs c ON c.id = b.club_id
       WHERE ${where.join(' AND ')} ORDER BY h.year DESC, h.kind, h.title, h.id LIMIT 2000`
    ).bind(...binds),
    db.prepare("SELECT kind, count(*) AS n, sum(bowler_id IS NULL) AS unlinked, sum(match_note <> '') AS to_check FROM honors WHERE kind <> 'bar' GROUP BY kind"),
  ]);
  return { honors: list.results, counts: counts.results, kinds: HONOR_KINDS };
}

async function saveHonor(db, ctx, id, data) {
  const kind = String(data.kind || '');
  if (!HONOR_KINDS[kind]) throw new HttpError(400, 'Pick what kind of honor it is.');
  const bowlerId = data.bowler_id ? toId(data.bowler_id) : null;
  const name = clip(data.name, 120);
  if (!bowlerId && !name) throw new HttpError(400, 'Pick the bowler (or type a name).');
  const year = intOrNull(data.year);
  if (kind !== 'bar' && (!year || year < 1950 || year > 2100)) throw new HttpError(400, 'Enter the year.');
  const v = {
    bowler_id: bowlerId, name: bowlerId ? '' : name, kind, year, title: clip(data.title, 120), milestone: intOrNull(data.milestone),
    score: intOrNull(data.score), on_date: clip(data.on_date, 10), detail: clip(data.detail, 300),
  };
  if (kind === 'series' && v.score != null && (v.score < 1 || v.score > 900)) throw new HttpError(400, 'A series score is 1–900.');
  let before = null;
  if (id) {
    before = await db.prepare('SELECT * FROM honors WHERE id = ?').bind(id).first();
    if (!before) throw new HttpError(404, 'Honor not found.');
    // saving by hand settles any "check this match" note from an import
    await db.prepare("UPDATE honors SET bowler_id = ?, name = ?, kind = ?, year = ?, title = ?, milestone = ?, score = ?, on_date = ?, detail = ?, match_note = '' WHERE id = ?")
      .bind(v.bowler_id, v.name, v.kind, v.year, v.title, v.milestone, v.score, v.on_date, v.detail, id).run();
  } else {
    const row = await db.prepare('INSERT INTO honors (bowler_id, name, kind, year, title, milestone, score, on_date, detail, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
      .bind(v.bowler_id, v.name, v.kind, v.year, v.title, v.milestone, v.score, v.on_date, v.detail, ctx.name).first();
    id = row.id;
  }
  const who = bowlerId ? await db.prepare('SELECT first_name, last_name FROM bowlers WHERE id = ?').bind(bowlerId).first() : null;
  const whoName = who ? `${who.first_name} ${who.last_name}` : name;
  let mem = {};
  if (before && before.name && bowlerId && (before.bowler_id !== bowlerId || before.match_note)) mem = await rememberName(db, before.name, bowlerId, `${v.year || ''} honor`.trim(), ctx);
  const what = [HONOR_KINDS[kind], v.title, v.score != null ? v.score : '', v.year].filter((x) => x !== '' && x != null).join(', ');
  if (bowlerId) await log(db, ctx, before ? 'honor.update' : 'honor.add', 'bowler', bowlerId, `${whoName}: ${before ? (before.bowler_id ? 'updated' : 'linked') : 'added'} honor (${what})`);
  else await log(db, ctx, before ? 'honor.update' : 'honor.add', 'honor', id, `${before ? 'Updated' : 'Added'} honor for ${whoName} (${what})`);
  return { ...(await db.prepare('SELECT * FROM honors WHERE id = ?').bind(id).first()), suggest_previous: mem.suggest_previous || null };
}

async function deleteHonor(db, ctx, id) {
  const h = await db.prepare('SELECT h.*, b.first_name, b.last_name FROM honors h LEFT JOIN bowlers b ON b.id = h.bowler_id WHERE h.id = ?').bind(id).first();
  if (!h) throw new HttpError(404, 'Honor not found.');
  await db.prepare('DELETE FROM honors WHERE id = ?').bind(id).run();
  const whoName = h.bowler_id ? `${h.first_name} ${h.last_name}` : h.name;
  await log(db, ctx, 'honor.delete', h.bowler_id ? 'bowler' : 'honor', h.bowler_id || id,
    `${whoName}: removed ${HONOR_KINDS[h.kind] || h.kind}${h.title ? ` (${h.title})` : ''}${h.year ? `, ${h.year}` : h.kind === 'bar' ? ' (owed)' : ''}`);
  return { ok: true };
}

// ---------- mailing lists ----------

async function mailingList(db, params) {
  const where = ["b.status <> 'deceased'"], binds = [];
  if (params.get('who') === 'active') where.push("b.status = 'active'");
  if (params.get('who') === 'not_moved') where.push("b.status NOT IN ('moved', 'inactive')");
  const since = intOrNull(params.get('since'));
  if (since) { where.push('b.id IN (SELECT bowler_id FROM bowler_years WHERE year >= ?)'); binds.push(since); }
  const region = params.get('region');
  if (region) { where.push('c.region = ?'); binds.push(region); }
  const club = intOrNull(params.get('club'));
  if (club) { where.push('b.club_id = ?'); binds.push(club); }
  const need = params.get('need');
  const { results } = await db.prepare(
    `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.address, b.city, b.state, b.zip, b.email, b.phone, b.status,
            c.name AS club, c.region, (SELECT max(year) FROM bowler_years y WHERE y.bowler_id = b.id) AS last_year
     FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id
     WHERE ${where.join(' AND ')} ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE LIMIT 20000`
  ).bind(...binds).all();
  const hasAddr = (r) => !!(r.address && r.city && r.zip);
  const out = need === 'address' ? results.filter(hasAddr) : need === 'email' ? results.filter((r) => r.email) : results;
  return {
    rows: out, total: results.length,
    with_address: results.filter(hasAddr).length, with_email: results.filter((r) => r.email).length,
  };
}

// ---------- in memoriam ----------

function deathYear(b) {
  const d = String(b.deceased_date || '').match(/^(\d{4})/);
  if (d) return Number(d[1]);
  // only read a date written after the word "deceased" ("1998, deceased" is a year bowled, not the year she passed)
  const raw = String(b.status_note || '');
  const at = raw.toLowerCase().indexOf('deceas');
  const t = at >= 0 ? raw.slice(at) : raw;
  const two = (yy) => { const n = Number(yy); return n <= new Date().getFullYear() % 100 ? 2000 + n : 1900 + n; };
  let m = t.match(/\b(19[5-9]\d|20\d\d)\b/);
  if (m) return Number(m[1]);
  m = t.match(/\b\d{1,2}[/.-]\d{1,2}[/.-](\d{2})\b/);
  if (m) return two(m[1]);
  m = t.match(/\b\d{1,2}[/.-](\d{2})\b/);
  if (m) return two(m[1]);
  return null;
}

async function memoriam(db) {
  const { results } = await db.prepare(
    `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.previous_names, b.deceased_date, b.status_note, b.qualified_date,
            b.original_member, c.name AS club, c.region,
            (SELECT count(*) FROM bowler_years y WHERE y.bowler_id = b.id) AS listed_years
     FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.status = 'deceased'
     ORDER BY b.last_name COLLATE NOCASE, b.first_name COLLATE NOCASE`
  ).all();
  return results.map((r) => ({ ...r, year: deathYear(r), years_bowled: r.listed_years }));
}

// ---------- annual report ----------

async function annualReport(db, year) {
  const latest = (await db.prepare('SELECT max(year) AS y FROM bowler_years').first()).y || new Date().getFullYear();
  const Y = year || latest;
  const cfg = barSettings((await db.prepare('SELECT key, value FROM settings').all()).results);
  const [trend, bowled, newMembers, apps, honorsY, top, regions, barsGiven] = await db.batch([
    db.prepare('SELECT year, count(*) AS n FROM bowler_years WHERE year BETWEEN ? AND ? GROUP BY year ORDER BY year').bind(Y - 11, Y),
    db.prepare(
      `SELECT b.id, b.gg_number, b.first_name, b.last_name, c.name AS club, c.region,
              (SELECT group_concat(year) FROM bowler_years y2 WHERE y2.bowler_id = b.id) AS years
       FROM bowler_years y JOIN bowlers b ON b.id = y.bowler_id LEFT JOIN clubs c ON c.id = b.club_id WHERE y.year = ?`
    ).bind(Y),
    db.prepare(
      `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.qualified_date, b.qualifying_score, c.name AS club, c.region
       FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE substr(b.qualified_date, 1, 4) = ? ORDER BY b.qualified_date`
    ).bind(String(Y)),
    db.prepare("SELECT status, count(*) AS n FROM applications WHERE status <> 'uploading' AND substr(datetime(submitted_at / 1000, 'unixepoch'), 1, 4) = ? GROUP BY status").bind(String(Y)),
    db.prepare(
      `SELECT h.*, b.first_name, b.last_name, c.name AS club FROM honors h LEFT JOIN bowlers b ON b.id = h.bowler_id
       LEFT JOIN clubs c ON c.id = b.club_id WHERE h.year = ? AND h.kind <> 'bar' ORDER BY h.kind, h.title`
    ).bind(Y),
    db.prepare(
      `SELECT r.total, r.event1, r.event2, r.event3, b.id, b.first_name, b.last_name, c.name AS club FROM results r
       JOIN bowlers b ON b.id = r.bowler_id LEFT JOIN clubs c ON c.id = b.club_id
       WHERE r.year = ? AND r.total IS NOT NULL ORDER BY r.total DESC LIMIT 10`
    ).bind(Y),
    db.prepare(
      `SELECT ifnull(nullif(c.region, ''), 'No region') AS region, count(*) AS n FROM bowler_years y JOIN bowlers b ON b.id = y.bowler_id
       LEFT JOIN clubs c ON c.id = b.club_id WHERE y.year = ? GROUP BY 1 ORDER BY 2 DESC`
    ).bind(Y),
    db.prepare("SELECT milestone, count(*) AS n FROM honors WHERE kind = 'bar' AND year = ? GROUP BY milestone ORDER BY milestone").bind(Y),
  ]);
  const bowlers = bowled.results.map((r) => {
    const ys = r.years ? r.years.split(',').map(Number).sort((a, b) => a - b) : [];
    const count = ys.length;
    const missingEarly = false;
    const nth = ys.indexOf(Y) + 1; // which year this was for her
    return { id: r.id, gg_number: r.gg_number, name: `${r.first_name} ${r.last_name}`.trim(), club: r.club, region: r.region,
      years_bowled: count, nth, first_time: !missingEarly && ys[0] === Y };
  });
  const earned = {};
  for (const b of bowlers) if (cfg.milestones.includes(b.nth)) (earned[b.nth] ||= []).push(b.name);
  const lost = (await memoriam(db)).filter((m) => m.year === Y);
  const prev = trend.results.find((t) => t.year === Y - 1);
  return {
    year: Y, latest_year: latest,
    tournament: {
      bowled: bowlers.length, previous: prev ? prev.n : null, trend: trend.results, by_region: regions.results,
      first_timers: bowlers.filter((b) => b.first_time).sort((a, b) => a.name.localeCompare(b.name)),
      longest: [...bowlers].sort((a, b) => b.years_bowled - a.years_bowled || a.name.localeCompare(b.name)).slice(0, 10),
      top_totals: top.results,
    },
    members: { new_members: newMembers.results, applications: apps.results, lost },
    bars: { earned: Object.entries(earned).map(([m, names]) => ({ milestone: Number(m), count: names.length, names: names.sort() })).sort((a, b) => a.milestone - b.milestone), given: barsGiven.results },
    honors: honorsY.results,
  };
}


// One-time: bring the Hall of Fame and past champions that are typed into the public site into Honors,
// linked to member records where the name matches exactly one person (the club helps break ties).
// Team titles aren't imported (no individual names); doubles winners listed by initial link only when
// initial + last name + club match exactly one member.
async function importPublicHonors(env, ctx) {
  const db = env.DB;
  const existing = (await db.prepare("SELECT count(*) AS n FROM honors WHERE kind IN ('hall_of_fame', 'champion')").first()).n;
  if (existing) throw new HttpError(409, 'Hall of Fame or champion honors are already in the portal, so the import was not run again.');
  const asset = async (path) => (await env.ASSETS.fetch(new Request(`https://assets.local${path}`))).text();

  // champions-data.js: window.GUSSIE_CHAMPIONS={ years:[...], titles:[...] };
  let champ = { titles: [] };
  try {
    const src = await asset('/champions-data.js');
    const obj = src.slice(src.indexOf('{', src.indexOf('GUSSIE_CHAMPIONS')), src.lastIndexOf('}') + 1)
      .replace(/([{,]\s*)(years|titles)\s*:/g, '$1"$2":').replace(/,\s*([\]}])/g, '$1');
    champ = JSON.parse(obj);
  } catch (e) { console.log('champions parse failed', e && e.message); }

  // Hall of Fame list on index.html
  const html = await asset('/index.html');
  const hof = [];
  for (const g of html.matchAll(/data-hof-year="(\d{4})"[\s\S]*?<\/section>/g)) {
    for (const li of g[0].matchAll(/<li[^>]*><strong>([^<]+)<\/strong><span>([^<]*)<\/span><\/li>/g)) hof.push({ year: Number(g[1]), name: li[1].trim(), community: li[2].trim() });
  }

  // names go through the shared matcher (src/names.js). Champions also use the year: she should have been a
  // member then, and having bowled that year helps. Close-but-not-exact matches are linked with a note to check.
  // All Events scores are checked against her scratch total that year; a doubles partner who matched
  // lends her club to the other partner.
  const index = await loadNameIndex(db);
  function match(full, place, year, extra = {}) {
    const m = matchName(index, full, { club: place, year: year || null, ...extra });
    return m.match_id ? { id: m.match_id, sure: m.confidence === 'sure', note: m.confidence === 'likely' ? explain(m) : '' } : { id: null, sure: false, note: '' };
  }

  const EV = { singles: 'Singles', doubles: 'Doubles', ae_scratch: 'All Events Scratch', ae_hdcp: 'All Events Handicap' };
  const rows = [];
  for (const h of hof) {
    const mm = h.name.toLowerCase() === 'members' ? { id: null, note: '' } : match(h.name, h.community);
    rows.push({ bowler_id: mm.id, match_note: mm.note, name: h.name.toLowerCase() === 'members' ? `${h.community} members` : h.name, kind: 'hall_of_fame', year: h.year,
      title: 'Hall of Fame inductee', score: null, detail: h.community });
  }
  let teams = 0;
  for (const t of champ.titles || []) {
    if (t.event === 'team' || !Array.isArray(t.names)) { teams++; continue; }
    const label = `${EV[t.event] || t.event}, Division ${t.div}${t.tie ? ' (tie)' : ''}`;
    const assocOf = (i) => t.assocs && (t.assocs.length === t.names.length ? t.assocs[i] : t.assocs[0]);
    const score = ['ae_scratch', 'ae_hdcp'].includes(t.event) && t.score != null ? { kind: t.event, value: t.score } : null;
    const found = t.names.map((nm, i) => match(nm, assocOf(i), t.year, score ? { score } : {}));
    if (t.event === 'doubles') {
      found.forEach((f, i) => {
        if (f.sure) return;
        const mate = found.find((g, j) => j !== i && g.sure);
        const mateClub = mate && index.byId.get(mate.id)?.club;
        if (mateClub) found[i] = match(t.names[i], assocOf(i), t.year, { partnerClub: mateClub });
      });
    }
    t.names.forEach((nm, i) => {
      const assoc = assocOf(i);
      const partner = t.event === 'doubles' ? t.names.filter((_, j) => j !== i).join(', ') : '';
      const mm = found[i];
      rows.push({ bowler_id: mm.id, match_note: mm.note, name: nm, kind: 'champion', year: t.year, title: label, score: t.score ?? null,
        detail: [assoc, partner && `with ${partner}`].filter(Boolean).join(' · ') });
    });
  }
  const stmts = rows.map((r) => db.prepare('INSERT INTO honors (bowler_id, name, kind, year, title, score, detail, match_note, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(r.bowler_id, r.name, r.kind, r.year, r.title, r.score, r.detail, r.match_note || '', `Import (${ctx.name})`));
  for (let i = 0; i < stmts.length; i += 100) await db.batch(stmts.slice(i, i + 100));
  const linked = rows.filter((r) => r.bowler_id).length;
  const toCheck = rows.filter((r) => r.match_note).length;
  await log(db, ctx, 'honor.import', 'honor', null,
    `Imported ${rows.length} honors from the public site (${hof.length} Hall of Fame, ${rows.length - hof.length} champion titles); ${linked} linked to members (${toCheck} to check), ${rows.length - linked} to link by hand`);
  return { imported: rows.length, linked, to_check: toCheck, unlinked: rows.length - linked, hall_of_fame: hof.length, champions: rows.length - hof.length, teams_skipped: teams };
}

// ---------- 200 games ----------
// One row per game in game_200s. bowlers.games_200 is kept equal to her counted rows (see recount200).
// A score proves she bowled that year, so a settled game adds the year to bowler_years (source '200 game').
// A zero on the old lists only means "no 200 game", never "bowled", so nothing else adds a year.

const NEEDS_DATA = {
  year_unknown: 'Year unknown',
  unclear_entry: 'Unclear entry',
  no_bowler: 'No bowler matched',
  check_match: 'Check the match',
};
// counted toward her 200 games: linked to her and a real score (an unclear entry isn't counted until it's read)
const COUNTED_200 = "bowler_id IS NOT NULL AND score IS NOT NULL AND needs_data <> 'unclear_entry'";
const COUNTED_200_G = "g.bowler_id IS NOT NULL AND g.score IS NOT NULL AND g.needs_data <> 'unclear_entry'";

// Her 200-game count is always counted from her list (game_200s); it isn't stored on her record.
async function recount200() {}

// add the year she bowled a 200, unless it's already listed; returns true when a year was added
async function addYearFrom200(db, bowlerId, year) {
  if (!bowlerId || !year) return false;
  if ((await cancelledYears(db)).has(Number(year))) return false;
  const r = await db.prepare("INSERT OR IGNORE INTO bowler_years (bowler_id, year, uncertain, source) VALUES (?, ?, 0, '200 game')").bind(bowlerId, year).run();
  return (r.meta?.changes || 0) > 0;
}

// --- matching names on the old lists ---
// Shared matcher (src/names.js) with the list's GG#, club and year. Sure → linked; likely → linked but
// flagged "Check the match"; otherwise left for a person with the best guesses first.
async function loadMatcher(db) {
  const index = await loadNameIndex(db);
  return function match(row) {
    const m = matchName(index, row.name, { gg: row.gg ?? null, club: row.club || '', year: row.year || null });
    if (m.confidence === 'sure') return { bowler_id: m.match_id, reason: '', candidates: [] };
    if (m.confidence === 'likely') return { bowler_id: m.match_id, reason: 'check_match', candidates: [] };
    return { bowler_id: null, reason: 'no_bowler', candidates: m.candidates.map((c) => c.id) };
  };
}

function cleanImportRow(r) {
  const int = (v) => (v == null || v === '' ? null : Number.isInteger(Number(v)) ? Number(v) : null);
  const score = int(r.score);
  const year = int(r.year);
  return {
    key: clip(String(r.key ?? ''), 200),
    gg: int(r.gg),
    name: clip(String(r.name ?? ''), 120),
    club: clip(String(r.club ?? ''), 80),
    year: year && year >= 1950 && year <= 2100 ? year : null,
    year_range: clip(String(r.year_range ?? ''), 20),
    site: clip(String(r.site ?? ''), 80),
    score: score != null && score >= 1 && score <= 300 ? score : null,
    raw: clip(String(r.raw ?? ''), 120),
    note: clip(String(r.note ?? ''), 200),
    list: clip(String(r.list ?? ''), 120),
    reason: ['year_unknown', 'unclear_entry'].includes(r.reason) ? r.reason : '',
  };
}

// the most pressing reason wins when a row has more than one
function pickReason(fileReason, matchReason, row) {
  if (matchReason === 'no_bowler') return 'no_bowler';
  if (fileReason === 'unclear_entry' || row.score == null) return 'unclear_entry';
  if (fileReason === 'year_unknown' || row.year == null) return 'year_unknown';
  return matchReason || '';
}

// Preview (dry) or import one chunk of rows made by tools/clean_200_games.py. Loading the same file twice adds nothing.
async function import200(db, ctx, data, dry) {
  const rows = (Array.isArray(data.rows) ? data.rows : []).map(cleanImportRow).filter((r) => r.key && r.name);
  if (!rows.length) throw new HttpError(400, 'No rows in that file.');
  if (!dry && rows.length > 600) throw new HttpError(400, 'Send at most 600 rows at a time.');
  const match = await loadMatcher(db);
  const existing = new Set((await db.prepare('SELECT import_key FROM game_200s WHERE import_key IS NOT NULL').all()).results.map((r) => r.import_key));
  const out = rows.map((r) => {
    const m = match(r);
    return { ...r, bowler_id: m.bowler_id, needs: pickReason(r.reason, m.reason, r), candidates: m.candidates, already: existing.has(r.key) };
  });
  const fresh = out.filter((r) => !r.already);
  if (dry) {
    const yearRows = (await db.prepare('SELECT bowler_id, year FROM bowler_years').all()).results;
    const have = new Set(yearRows.map((y) => `${y.bowler_id}|${y.year}`));
    const newYears = new Set();
    for (const r of fresh) {
      if (r.bowler_id && r.year && r.score != null && !r.needs && !have.has(`${r.bowler_id}|${r.year}`)) newYears.add(`${r.bowler_id}|${r.year}`);
    }
    const by = (k) => fresh.filter((r) => r.needs === k).length;
    const sample = (k) => fresh.filter((r) => r.needs === k).slice(0, 12).map((r) => ({ name: r.name, gg: r.gg, year: r.year || r.year_range, raw: r.raw }));
    return {
      rows: out.length, already: out.length - fresh.length, games: fresh.filter((r) => r.score != null).length,
      bowlers: new Set(fresh.filter((r) => r.bowler_id).map((r) => r.bowler_id)).size,
      settled: by(''), needs: Object.fromEntries(Object.keys(NEEDS_DATA).map((k) => [k, by(k)])),
      new_years: newYears.size, samples: Object.fromEntries(Object.keys(NEEDS_DATA).map((k) => [k, sample(k)])),
    };
  }
  const cols = ['bowler_id', 'year', 'year_range', 'site', 'score', 'needs_data', 'note', 'source', 'import_key', 'list_name', 'list_gg', 'list_club', 'raw', 'candidates', 'created_by'];
  const per = Math.floor(99 / cols.length);
  const stmts = [];
  for (let i = 0; i < fresh.length; i += per) {
    const part = fresh.slice(i, i + per);
    stmts.push(db.prepare(`INSERT OR IGNORE INTO game_200s (${cols.join(', ')}) VALUES ${part.map(() => `(${cols.map(() => '?').join(', ')})`).join(', ')}`)
      .bind(...part.flatMap((r) => [r.bowler_id, r.year, r.year ? '' : r.year_range, r.year ? '' : r.site, r.score, r.needs, r.note, r.list, r.key, r.name, r.gg, r.club, r.raw, JSON.stringify(r.candidates), ctx.name])));
  }
  if (stmts.length) await db.batch(stmts);
  return { imported: fresh.length, skipped: out.length - fresh.length };
}

// After the last chunk: add the years a settled 200 proves, recount everyone, and log it once.
async function finishImport200(db, ctx, data) {
  const before = (await db.prepare("SELECT count(*) AS n FROM bowler_years WHERE source = '200 game'").first()).n;
  await db.prepare(`INSERT OR IGNORE INTO bowler_years (bowler_id, year, uncertain, source)
    SELECT DISTINCT bowler_id, year, 0, '200 game' FROM game_200s
    WHERE bowler_id IS NOT NULL AND year IS NOT NULL AND score IS NOT NULL AND needs_data = '' AND import_key IS NOT NULL
      AND year NOT IN (SELECT year FROM tournaments WHERE cancelled = 1)`).run();
  const after = (await db.prepare("SELECT count(*) AS n FROM bowler_years WHERE source = '200 game'").first()).n;
  const t = await db.prepare(`SELECT count(*) AS rows, sum(${COUNTED_200}) AS counted, sum(needs_data <> '') AS needs FROM game_200s WHERE import_key IS NOT NULL`).first();
  await log(db, ctx, 'games200.import', '', null,
    `Imported the old 200-game lists${data.file ? ` (${clip(String(data.file), 80)})` : ''}: ${t.counted} games counted, ${after - before} years bowled added, ${t.needs} entries need data`);
  return { years_added: after - before, counted: t.counted, needs: t.needs };
}

async function overview200(db) {
  const [tot, years, needs, top, imp] = await db.batch([
    db.prepare(`SELECT count(*) AS rows, sum(${COUNTED_200}) AS counted, count(DISTINCT CASE WHEN ${COUNTED_200} THEN bowler_id END) AS bowlers,
      max(score) AS high, sum(score = 300) AS perfect FROM game_200s`),
    db.prepare(`SELECT g.year, t.location AS site, count(*) AS games FROM game_200s g LEFT JOIN tournaments t ON t.year = g.year WHERE ${COUNTED_200_G} AND g.year IS NOT NULL GROUP BY g.year ORDER BY g.year DESC`),
    db.prepare("SELECT needs_data AS reason, count(*) AS n FROM game_200s WHERE needs_data <> '' GROUP BY needs_data"),
    db.prepare(`SELECT b.id, b.first_name, b.last_name, b.gg_number, c.name AS club, n.games AS games_200
      FROM (SELECT g.bowler_id, count(*) AS games FROM game_200s g WHERE ${COUNTED_200_G} GROUP BY g.bowler_id) n
      JOIN bowlers b ON b.id = n.bowler_id LEFT JOIN clubs c ON c.id = b.club_id
      ORDER BY n.games DESC, b.last_name LIMIT 25`),
    db.prepare("SELECT at, user_name, summary FROM activity WHERE action = 'games200.import' ORDER BY id DESC LIMIT 1"),
  ]);
  const unknown = (await db.prepare(`SELECT count(*) AS n FROM game_200s WHERE ${COUNTED_200} AND year IS NULL`).first()).n;
  return { totals: tot.results[0], by_year: years.results, year_unknown_counted: unknown, needs: needs.results, top: top.results, last_import: imp.results[0] || null, reasons: NEEDS_DATA };
}

async function listNeeds(db, params) {
  const reason = params.get('reason');
  const where = ["g.needs_data <> ''"], binds = [];
  if (reason && NEEDS_DATA[reason]) { where.push('g.needs_data = ?'); binds.push(reason); }
  const q = clip(params.get('q'), 80).toLowerCase().replace(/[%_]/g, '');
  if (q) { where.push("(lower(g.list_name) LIKE ? OR lower(b.first_name || ' ' || b.last_name) LIKE ? OR CAST(g.list_gg AS TEXT) = ?)"); binds.push(`%${q}%`, `%${q}%`, q); }
  const offset = Math.max(0, intOrNull(params.get('offset')) || 0);
  const [list, counts, total] = await db.batch([
    db.prepare(`SELECT g.*, b.first_name, b.last_name, b.gg_number, c.name AS club FROM game_200s g
      LEFT JOIN bowlers b ON b.id = g.bowler_id LEFT JOIN clubs c ON c.id = b.club_id
      WHERE ${where.join(' AND ')} ORDER BY g.list_name COLLATE NOCASE, g.year, g.id LIMIT 100 OFFSET ?`).bind(...binds, offset),
    db.prepare("SELECT needs_data AS reason, count(*) AS n FROM game_200s WHERE needs_data <> '' GROUP BY needs_data"),
    db.prepare(`SELECT count(*) AS n FROM game_200s g LEFT JOIN bowlers b ON b.id = g.bowler_id WHERE ${where.join(' AND ')}`).bind(...binds),
  ]);
  // details for the "might be her" buttons
  const ids = [...new Set(list.results.flatMap((r) => JSON.parse(r.candidates || '[]')))];
  const cands = {};
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const { results } = await db.prepare(`SELECT b.id, b.first_name, b.last_name, b.previous_names, b.gg_number, b.status, c.name AS club,
        (SELECT group_concat(year) FROM (SELECT year FROM bowler_years y WHERE y.bowler_id = b.id ORDER BY year)) AS years
      FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.id IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    for (const r of results) cands[r.id] = r;
  }
  return { rows: list.results, candidates: cands, counts: counts.results, total: total.results[0].n, offset, reasons: NEEDS_DATA };
}

function clean200(data, before = {}) {
  const has = (k) => Object.prototype.hasOwnProperty.call(data, k);
  const v = {
    bowler_id: has('bowler_id') ? (data.bowler_id ? toId(data.bowler_id) : null) : before.bowler_id ?? null,
    year: has('year') ? intOrNull(data.year) : before.year ?? null,
    score: has('score') ? intOrNull(data.score) : before.score ?? null,
    site: has('site') ? clip(String(data.site ?? ''), 80) : before.site || '',
    note: has('note') ? clip(String(data.note ?? ''), 200) : before.note || '',
  };
  if (v.year != null) v.site = ''; // a known year's site is that year's host (Tournaments), not stored on the game
  if (v.year != null && (v.year < 1950 || v.year > 2100)) throw new HttpError(400, 'Enter a 4-digit year.');
  if (v.score != null && (v.score < 200 || v.score > 300)) throw new HttpError(400, 'A 200 game is 200–300.');
  return v;
}

const describe200 = (g) => `${g.score ?? '?'}${g.year ? ` in ${g.year}` : g.year_range ? ` (${g.year_range})` : ''}${g.site ? ` at ${g.site}` : ''}`;
async function bowlerLabel(db, id) {
  if (!id) return '';
  const b = await db.prepare('SELECT first_name, last_name, gg_number FROM bowlers WHERE id = ?').bind(id).first();
  if (!b) throw new HttpError(400, 'That bowler isn’t in the records.');
  return `${b.first_name} ${b.last_name}`.trim();
}

async function add200(db, ctx, data) {
  const v = clean200(data);
  await refuseCancelled(db, v.year);
  if (!v.bowler_id) throw new HttpError(400, 'Pick the bowler.');
  if (v.score == null) throw new HttpError(400, 'Enter the score (200–300).');
  const who = await bowlerLabel(db, v.bowler_id);
  const row = await db.prepare(`INSERT INTO game_200s (bowler_id, year, site, score, needs_data, note, source, created_by)
    VALUES (?, ?, ?, ?, ?, ?, 'Portal', ?) RETURNING *`).bind(v.bowler_id, v.year, v.site, v.score, v.year ? '' : 'year_unknown', v.note, ctx.name).first();
  const yearAdded = v.year ? await addYearFrom200(db, v.bowler_id, v.year) : false;
  await recount200(db, [v.bowler_id]);
  await log(db, ctx, 'games200.add', 'bowler', v.bowler_id, `${who}: added a 200 game (${describe200(row)})${yearAdded ? `; years bowled +${v.year}` : ''}`);
  return row;
}

async function update200(db, ctx, id, data) {
  const before = await db.prepare('SELECT * FROM game_200s WHERE id = ?').bind(id).first();
  if (!before) throw new HttpError(404, 'That 200 game isn’t on record any more.');
  const v = clean200(data, before);
  await refuseCancelled(db, v.year);
  let needs = before.needs_data;
  if (data.settled) {
    if (!v.bowler_id) throw new HttpError(400, 'Pick the bowler before marking it settled.');
    if (v.score == null) throw new HttpError(400, 'Enter the score before marking it settled.');
    if (!v.year) throw new HttpError(400, 'Enter the year before marking it settled.');
    needs = '';
  } else if (!v.bowler_id) needs = 'no_bowler';
  else if (needs === 'no_bowler') needs = 'check_match';
  await db.prepare('UPDATE game_200s SET bowler_id = ?, year = ?, score = ?, site = ?, note = ?, needs_data = ? WHERE id = ?')
    .bind(v.bowler_id, v.year, v.score, v.site, v.note, needs, id).run();
  const yearAdded = !needs ? await addYearFrom200(db, v.bowler_id, v.year) : false;
  await recount200(db, [before.bowler_id, v.bowler_id]);
  const mem = v.bowler_id && before.list_name && (before.bowler_id !== v.bowler_id || before.needs_data === 'check_match')
    ? await rememberName(db, before.list_name, v.bowler_id, '200-game list', ctx) : {};
  const after = { ...before, ...v, needs_data: needs };
  const who = await bowlerLabel(db, v.bowler_id) || before.list_name;
  const parts = [];
  if (before.bowler_id !== v.bowler_id) parts.push(v.bowler_id ? `linked to ${who}` : 'unlinked');
  if (String(before.year ?? '') !== String(v.year ?? '')) parts.push(`year ${before.year || before.year_range || '(blank)'} → ${v.year || '(blank)'}`);
  if (String(before.score ?? '') !== String(v.score ?? '')) parts.push(`score ${before.score ?? '(blank)'} → ${v.score ?? '(blank)'}`);
  if (before.site !== v.site) parts.push('site');
  if (before.note !== v.note) parts.push('note');
  if (before.needs_data && !needs) parts.push(`settled (was “${NEEDS_DATA[before.needs_data]}”)`);
  if (yearAdded) parts.push(`years bowled +${v.year}`);
  const summary = `${who}: 200 game ${describe200(after)}: ${parts.join('; ') || 'saved'}`;
  for (const bid of new Set([before.bowler_id, v.bowler_id].filter(Boolean))) await log(db, ctx, 'games200.update', 'bowler', bid, summary);
  if (!before.bowler_id && !v.bowler_id) await log(db, ctx, 'games200.update', 'game200', id, summary);
  return { ...(await db.prepare('SELECT * FROM game_200s WHERE id = ?').bind(id).first()), suggest_previous: mem.suggest_previous || null };
}

async function delete200(db, ctx, id) {
  const g = await db.prepare('SELECT * FROM game_200s WHERE id = ?').bind(id).first();
  if (!g) throw new HttpError(404, 'Already removed.');
  await db.prepare('DELETE FROM game_200s WHERE id = ?').bind(id).run();
  await recount200(db, [g.bowler_id]);
  const who = (await bowlerLabel(db, g.bowler_id).catch(() => '')) || g.list_name;
  await log(db, ctx, 'games200.remove', g.bowler_id ? 'bowler' : 'game200', g.bowler_id || id,
    `${who}: removed a 200 game (${describe200(g)}${g.raw && String(g.raw) !== String(g.score) ? `, written “${g.raw}”` : ''})`);
  return { ok: true };
}
