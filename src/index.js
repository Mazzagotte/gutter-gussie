// Idaho Gutter Gussie Club: Director Portal.
// The public site in public/ is served straight from assets. The Worker handles /api/* and
// guards /manage/* (the portal) so only signed-in people can open it.
//
// Sign-in works like the Ada County USBC portal: a manager creates each account with a temporary
// password, the person must change it at first sign-in, sessions live in an HttpOnly cookie
// (only a hash of the token is stored), and repeated failed sign-ins lock that name out for 15 minutes.

const PAGE_SIZE = 50;

const BOWLER_FIELDS = {
  gg_number: 'int', first_name: 'text', last_name: 'text', previous_names: 'text', club_id: 'int',
  address: 'text', city: 'text', state: 'text', zip: 'text', phone: 'text', email: 'text',
  usbc_number: 'text', qualified_date: 'text', original_member: 'bool', qualifying_score: 'int',
  status: 'text', status_note: 'text', legacy_years_bowled: 'int', usbc_average: 'int',
  usbc_average_season: 'text', games_200: 'int', notes: 'text', review_note: 'text',
};
const FIELD_LABELS = {
  gg_number: 'GG#', first_name: 'first name', last_name: 'last name', previous_names: 'previous names', club_id: 'club',
  address: 'address', city: 'city', state: 'state', zip: 'ZIP', phone: 'phone', email: 'email', usbc_number: 'USBC #',
  qualified_date: 'qualified date', original_member: 'Original Member', qualifying_score: 'qualifying score',
  status: 'status', status_note: 'status note', legacy_years_bowled: 'old-sheet years count', usbc_average: 'USBC average',
  usbc_average_season: 'USBC average season', games_200: '200 games', notes: 'notes', review_note: 'to-check note',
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
  if (a === 'clubs' && !b && method === 'GET') return json(await clubs(db));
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
    db.prepare("SELECT count(*) AS n FROM applications WHERE status = 'new'"),
  ]);
  const latest = r[4].results[0].y;
  const bowledLatest = latest
    ? (await db.prepare('SELECT count(*) AS n FROM bowler_years WHERE year = ?').bind(latest).first()).n
    : 0;
  return {
    bowlers: r[0].results[0].n, gg_conflicts: r[1].results[0].n, needs_review: r[2].results[0].n,
    unmatched_results: r[3].results[0].n, latest_year: latest, bowled_latest_year: bowledLatest,
    new_applications: r[5].results[0].n,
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

async function saveTournament(db, year, data, ctx) {
  const v = (k) => String(data[k] ?? '').trim();
  await db.prepare(
    `INSERT INTO tournaments (year, location, dates, events, divisions, notes) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(year) DO UPDATE SET location = excluded.location, dates = excluded.dates, events = excluded.events,
       divisions = excluded.divisions, notes = excluded.notes`
  ).bind(year, v('location'), v('dates'), v('events') || 'Event 1, Event 2, Event 3', v('divisions'), v('notes')).run();
  if (ctx) await log(db, ctx, 'tournament.update', 'tournament', year, `Updated ${year} details${v('location') ? `: ${v('location')}` : ''}`);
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
async function addResults(db, year, data, ctx, opts = {}) {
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
    'UPDATE results SET event1 = ?, event2 = ?, event3 = ?, total = ?, placing = ?, award = ? WHERE id = ?'
  ).bind(...vals, id).run();
  const names = ['Event 1', 'Event 2', 'Event 3', 'total', 'placing', 'award'];
  const cols = ['event1', 'event2', 'event3', 'total', 'placing', 'award'];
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
  if (ctx) await log(db, ctx, 'scores.match', 'bowler', bowlerId,
    `Gave the ${u.year} score for “${u.name}” (total ${u.total ?? '—'}) to ${b.first_name} ${b.last_name}${b.gg_number ? ` #${b.gg_number}` : ''}`);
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
            b.status, b.status_note, b.notes, b.review_note, b.usbc_number, b.city, b.legacy_years_bowled, c.name AS club,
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
    let ids = JSON.parse(u.candidates || '[]');
    // also look again by last name, in case new bowlers were added since the upload
    const last = norm(u.name).split(' ').pop();
    if (last) {
      const { results } = await db.prepare('SELECT id FROM bowlers WHERE last_name LIKE ? OR previous_names LIKE ? LIMIT 15')
        .bind(`%${last}%`, `%${last}%`).all();
      ids = [...new Set([...ids, ...results.map((r) => r.id)])];
    }
    const people = await bowlerCards(db, ids.slice(0, 15));
    const first = norm(u.name).split(' ')[0];
    // best guesses first: same first name, then bowled that year
    people.sort((x, y) => (firstForms(y.first_name).has(first) - firstForms(x.first_name).has(first))
      || (y.years.includes(u.year) - x.years.includes(u.year)));
    return { type, cursor: u.id, item: u, people, left: left.n };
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
    if (['notes', 'review_note', 'previous_names', 'legacy_years_bowled', 'games_200', 'original_member'].includes(field)) continue;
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
  const leg = [k.legacy_years_bowled, r.legacy_years_bowled].filter((x) => x != null);
  set.legacy_years_bowled = leg.length ? Math.max(...leg) : null;
  set.games_200 = Math.max(k.games_200 || 0, r.games_200 || 0);
  set.original_member = k.original_member || r.original_member ? 1 : 0;

  const keys = Object.keys(set);
  await db.batch([
    db.prepare(`UPDATE bowlers SET ${keys.map((x) => `${x} = ?`).join(', ')}, updated_at = datetime('now') WHERE id = ?`)
      .bind(...keys.map((x) => set[x]), keep),
    db.prepare('INSERT OR IGNORE INTO bowler_years (bowler_id, year, uncertain) SELECT ?, year, uncertain FROM bowler_years WHERE bowler_id = ?').bind(keep, remove),
    db.prepare('UPDATE OR IGNORE results SET bowler_id = ? WHERE bowler_id = ?').bind(keep, remove),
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
  const words = app.full_name.trim().split(/\s+/);
  const first = norm(words[0] || ''), last = norm(words[words.length - 1] || '');
  const [files, hist, maybe, bowler] = await db.batch([
    db.prepare('SELECT id, name, type, size, created_at FROM application_files WHERE application_id = ? ORDER BY id').bind(id),
    db.prepare("SELECT * FROM activity WHERE target_type = 'application' AND target_id = ? ORDER BY id DESC").bind(id),
    // possible existing records: returning members, or someone already entered by hand
    db.prepare(
      `SELECT b.id, b.gg_number, b.first_name, b.last_name, b.previous_names, b.city, b.email, b.status, b.qualified_date, c.name AS club
       FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id
       WHERE (lower(b.last_name) = ? OR lower(b.previous_names) LIKE ?) OR (b.email <> '' AND lower(b.email) = ?)
       ORDER BY b.last_name LIMIT 40`
    ).bind(last, `%${last}%`, app.email.toLowerCase()),
    app.bowler_id ? db.prepare('SELECT b.id, b.gg_number, b.first_name, b.last_name, c.name AS club FROM bowlers b LEFT JOIN clubs c ON c.id = b.club_id WHERE b.id = ?').bind(app.bowler_id)
      : db.prepare('SELECT NULL'),
  ]);
  const matches = maybe.results
    .filter((b) => (app.email && b.email && b.email.toLowerCase() === app.email.toLowerCase()) || firstForms(b.first_name).has(first) || norm(b.first_name).startsWith(first))
    .slice(0, 8);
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
