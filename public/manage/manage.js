// Director Portal page. Talks to the Worker API under /api/. Only signed-in people get here.
(() => {
  'use strict';

  const app = document.getElementById('app');
  let clubsCache = null;
  let ME = null; // { user, can, roles, min_password }
  const can = (p) => !!ME && ME.can.includes(p);

  // ---------- helpers ----------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = app) => root.querySelector(sel);
  const $$ = (sel, root = app) => [...root.querySelectorAll(sel)];
  const fmtNum = (n) => (n == null ? '' : Number(n).toLocaleString());
  const fullName = (b) => `${b.first_name || ''} ${b.last_name || ''}`.trim() || '(no name)';
  // Shown wherever historical records appear: they're being rebuilt and aren't complete yet.
  const DISCLAIMER = '<p class="disclaimer"><b>A work in progress.</b> Club records are being rebuilt from decades of handwritten lists and spreadsheets. Some years, scores and names may be missing or incomplete. If something needs correcting, fix it here or let the manager know.</p>';
  const STATUS_LABEL = { '': 'Not recorded', active: 'Active', inactive: 'Inactive', moved: 'Moved', deceased: 'Deceased' };

  async function api(path, opts = {}) {
    const res = await fetch(`/api/${path}`, {
      method: opts.method || 'GET',
      credentials: 'same-origin',
      headers: opts.body ? { 'content-type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (res.status === 401) { // signed out (expired, or the manager changed their access)
      location.replace(`/login/?next=${encodeURIComponent(location.pathname + location.hash)}`);
      throw new Error('Signed out');
    }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  const initials = (name) => name.split(/\s+/).filter(Boolean).map((w) => w[0]).slice(0, 2).join('').toUpperCase() || '?';
  function drawUserMenu() {
    const u = ME.user;
    const box = document.getElementById('usermenu');
    box.innerHTML = `<button type="button" id="umbtn" aria-haspopup="true" aria-expanded="false">
        <span class="avatar" aria-hidden="true">${esc(initials(u.name))}</span>
        <span class="who">${esc(u.name)}<small>${esc(ME.roles[u.role]?.label || u.role)}</small></span></button>
      <div class="menu" id="ummenu" hidden>
        <a href="#/account">Change password</a>
        <a href="#/people" class="need-people">People &amp; access</a>
        <hr><button type="button" id="signout">Sign out</button></div>`;
    const btn = document.getElementById('umbtn'), menu = document.getElementById('ummenu');
    const close = () => { menu.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
    btn.addEventListener('click', (e) => { e.stopPropagation(); menu.hidden = !menu.hidden; btn.setAttribute('aria-expanded', String(!menu.hidden)); });
    document.addEventListener('click', close);
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
    menu.addEventListener('click', close);
    document.getElementById('signout').addEventListener('click', async () => {
      try { await api('logout', { method: 'POST', body: {} }); } catch { /* signed out anyway */ }
      location.replace('/login/');
    });
  }
  async function loadMe() {
    ME = await api('me');
    document.body.classList.toggle('can-edit', can('edit'));
    document.body.classList.toggle('can-people', can('people'));
    drawUserMenu();
  }
  // Directors can look but not change: turn off every input in the given area.
  function lockForViewers(root = app) {
    if (can('edit')) return;
    root.querySelectorAll('input:not([type=search]):not(.keep-on), select:not(.keep-on), textarea').forEach((el) => {
      if (el.closest('.toolbar, .search, #filters, #pwf, #quick, #lf') || el.id === 'ry') return; // filters, pickers and your own password still work
      el.disabled = true;
    });
  }

  let toastTimer;
  // After a hand match where the list used a last name she isn't known by: offer to add it as a previous name,
  // so that name finds her everywhere (search, every import), not just this exact spelling.
  async function offerPrevious(res) {
    const sp = res && res.suggest_previous;
    if (!sp || !sp.previous) return;
    if (!confirm(`The list says “${sp.previous}”. Add ${sp.previous} as a previous name for ${sp.name}?`)) return;
    try { await api(`bowlers/${sp.bowler_id}/previous-name`, { method: 'POST', body: { previous: sp.previous } }); toast(`Added ${sp.previous} as a previous name`); }
    catch (err) { toast(err.message, true); }
  }

  function toast(msg, isError = false) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.className = `show${isError ? ' err' : ''}`;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.className = ''; }, isError ? 5000 : 2500);
  }

  async function getClubs(force = false) {
    if (!clubsCache || force) clubsCache = await api('clubs');
    return clubsCache;
  }

  function clubOptions(selected, blankLabel = '— None —') {
    return `<option value="">${esc(blankLabel)}</option>` + clubsCache
      .map((c) => `<option value="${c.id}"${String(c.id) === String(selected) ? ' selected' : ''}>${esc(c.name)}</option>`).join('');
  }

  const REGIONS = ['Eastern', 'Central', 'Western'];
  function regionOptions(selected, blankLabel = '— None —') {
    return `<option value="">${esc(blankLabel)}</option>` + REGIONS.map((r) => `<option${r === selected ? ' selected' : ''}>${r}</option>`).join('');
  }
  const clubName = (id) => (clubsCache.find((c) => String(c.id) === String(id)) || {}).name || '';

  function statusTag(s) {
    if (!s) return '';
    const cls = s === 'deceased' ? '' : s === 'active' ? 'green' : 'gold';
    return `<span class="tag ${cls}">${esc(STATUS_LABEL[s] || s)}</span>`;
  }

  // Sidebar: a page with its own menu item (data-view, e.g. the Records tools) lights that item;
  // any other page lights its section (data-nav), e.g. a bowler's record lights Bowlers.
  let currentView = '';
  function setNav(name) {
    const links = $$('#sidenav a', document);
    const own = links.filter((a) => a.hasAttribute('data-view') && a.dataset.view === currentView);
    links.forEach((a) => {
      const on = own.length ? own.includes(a) : a.dataset.nav === name;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
  }
  // Tablets and phones: the menu folds into the Menu button and closes again after a page is picked.
  const navToggle = document.getElementById('navtoggle'), sideNav = document.getElementById('sidenav');
  const setMenu = (open) => { sideNav.classList.toggle('open', open); navToggle.setAttribute('aria-expanded', String(open)); };
  navToggle.addEventListener('click', () => setMenu(!sideNav.classList.contains('open')));
  sideNav.addEventListener('click', (e) => { if (e.target.closest('a')) setMenu(false); });

  const ordinal = (n) => n + (['th', 'st', 'nd', 'rd'][(n % 100 - 20) % 10] || ['th', 'st', 'nd', 'rd'][n % 100] || 'th');

  // Tabs: tabsHtml() draws the buttons, panels are <section role="tabpanel" data-tab="key">.
  // The open tab is remembered per page type, so saving or coming back keeps you where you were.
  const tabMemory = {};
  function tabsHtml(group, items, fallback) {
    const active = items.some((t) => t.key === tabMemory[group]) ? tabMemory[group] : fallback || items[0].key;
    tabMemory[group] = active;
    return `<div class="tabs" role="tablist" data-group="${group}">${items.map((t) => `
      <button type="button" role="tab" id="tab-${group}-${t.key}" data-tab="${t.key}" aria-selected="${t.key === active}"
        aria-controls="panel-${group}-${t.key}">${t.label}${t.n != null && t.n !== '' ? ` <span class="n ${t.warn ? 'red' : ''}">${fmtNum(t.n)}</span>` : ''}</button>`).join('')}</div>`;
  }
  function panel(group, key, html) {
    const open = tabMemory[group] === key;
    return `<section role="tabpanel" id="panel-${group}-${key}" data-group="${group}" data-tab="${key}" aria-labelledby="tab-${group}-${key}"${open ? '' : ' hidden'}>${html}</section>`;
  }
  function wireTabs(group, onShow) {
    const bar = $(`.tabs[data-group="${group}"]`);
    if (!bar) return;
    const show = (key) => {
      tabMemory[group] = key;
      $$('[role=tab]', bar).forEach((b) => b.setAttribute('aria-selected', String(b.dataset.tab === key)));
      $$(`[role=tabpanel][data-group="${group}"]`).forEach((p) => { p.hidden = p.dataset.tab !== key; });
      fitBoxes();
      if (onShow) onShow(key);
    };
    bar.addEventListener('click', (e) => { const b = e.target.closest('[role=tab]'); if (b) show(b.dataset.tab); });
    bar.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = $$('[role=tab]', bar);
      const i = tabs.findIndex((t) => t.dataset.tab === tabMemory[group]);
      const next = tabs[(i + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
      next.focus(); show(next.dataset.tab);
    });
    return show;
  }

  // Long tables scroll inside their box, sized to end at the bottom of the window.
  function fitBoxes() {
    const phone = window.innerWidth <= 760;
    $$('.table-wrap.scroll').forEach((el) => {
      if (el.offsetParent === null) return; // hidden tab
      el.style.maxHeight = '';
      const top = el.getBoundingClientRect().top + window.scrollY;
      // room taken by anything below the box (a note, the page's bottom padding)
      const below = (app.getBoundingClientRect().bottom + window.scrollY) - (top + el.offsetHeight);
      el.style.maxHeight = `${Math.max(phone ? 380 : 260, window.innerHeight - top - below - 6)}px`;
    });
  }
  window.addEventListener('resize', fitBoxes);

  // ---------- router ----------
  let lastPath = null;
  async function render() {
    const hash = location.hash.replace(/^#\/?/, '');
    const path = hash.split('?')[0];
    const [view, arg] = path.split('/');
    const query = new URLSearchParams(hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '');
    currentView = view || '';
    try {
      if (!ME) await loadMe();
      if (ME.user.must_change_password && view !== 'account') { location.replace('#/account?first=1'); return; }
      if (view !== 'account') await getClubs(); // nothing else loads until a temporary password is changed
      if (!view) await home();
      else if (view === 'bowlers') await bowlers(query);
      else if (view === 'bowler') await bowler(arg, query);
      else if (view === 'cleanup') {
        if (!can('edit')) app.innerHTML = '<div class="note">Cleanup is for making changes. Your account can view records but not change them.</div>';
        else await (arg ? cleanupQueue(arg, query) : cleanupHome());
      }
      else if (view === 'tournaments') await tournaments();
      else if (view === 'tournament') await tournament(Number(arg));
      else if (view === 'averages') await averages();
      else if (view === 'records') await recordsHub();
      else if (view === 'clubs') await clubsPage();
      else if (view === 'bars') await barsPage(query);
      else if (view === 'honors') await honorsPage(query);
      else if (view === 'games200') await games200Page();
      else if (view === 'needs') await needsPage(query);
      else if (view === 'lists') await listsPage(query);
      else if (view === 'memoriam') await memoriamPage(query);
      else if (view === 'report') await reportPage(query);
      else if (view === 'account') await account(query);
      else if (view === 'applications') await applications(query);
      else if (view === 'application') await application(Number(arg));
      else if (view === 'people') await people(arg);
      else app.innerHTML = '<p>Page not found. <a href="#/">Back to overview</a></p>';
    } catch (err) {
      app.innerHTML = `<div class="note red">${esc(err.message)}</div>`;
    }
    if (path !== lastPath) window.scrollTo(0, 0);
    lastPath = path;
    refreshAppCount();
    lockForViewers();
    fitBoxes();
    // move focus to the page for screen readers, but never steal it from a box someone is typing in
    if (!app.contains(document.activeElement)) app.focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', render);

  // ---------- overview: the front page of the club's record book ----------
  async function home() {
    setNav('home');
    const o = await api('overview');
    if (!o.members.total) return renderSeed();
    const pct = (c) => (c.of ? Math.round((c.have / c.of) * 100) : 100);
    const regionLine = ['Eastern', 'Central', 'Western'].map((r) => {
      const x = o.members.regions.find((g) => g.region === r);
      return `${r} ${fmtNum(x ? x.n : 0)}`;
    }).join(' · ');
    const honors = o.honors || {};
    const honorTotal = Object.values(honors).reduce((t, n) => t + n, 0);
    const L = o.tournaments.latest;

    // 2. what's in the database
    const tiles = [
      ['#/bowlers', 'Members', fmtNum(o.members.total), `${fmtNum(o.members.active)} active · ${regionLine}`],
      ['#/tournaments', 'Tournaments', fmtNum(o.tournaments.on_record), `${o.tournaments.first || ''}–${L ? L.year : ''}${L ? ` · ${fmtNum(L.bowlers)} bowled in ${L.year}` : ''}`],
      ['#/games200', '200 games', fmtNum(o.games_200), 'Every 200 game on record'],
      ['#/honors', 'Honors & awards', fmtNum(honorTotal), `${fmtNum(honors.hall_of_fame || 0)} Hall of Fame · ${fmtNum(honors.champion || 0)} champion title${honors.champion === 1 ? '' : 's'}`],
      ['#/bars', 'Year bars earned', fmtNum(o.bars_earned), `At ${o.milestones.slice(0, 3).join(', ')}… years bowled`],
    ];

    // 3. how complete the records are; each bar links to the records still missing it
    const C = o.complete;
    const rows = [
      ['200 games with a known year', C.games_with_year, '#/needs?reason=year_unknown'],
      ['Active bowlers with a USBC average', C.usbc_average, '#/bowlers?flag=no_usbc', 'Needed by anyone with fewer than 3 years bowled'],
      ['Living members with a mailing address', C.address, '#/bowlers?flag=no_address'],
      ['Living members with an email', C.email, '#/bowlers?flag=no_email'],
      ['Clubs with a region', C.clubs_region, '#/clubs'],
      ['Tournament years with a confirmed host', C.host_confirmed, '#/tournaments'],
    ];
    const F = o.to_fix;
    const fixes = [
      [F.gg_conflicts, 'Bowlers sharing a GG# with someone else', '#/cleanup/conflict', 'red'],
      [F.needs_review, 'Records to check', '#/cleanup/review', 'red'],
      [F.unmatched_results, 'Tournament scores without a bowler', '#/cleanup/unmatched', 'red'],
      [F.needs_data, '200-game entries that need data', '#/needs', 'gold'],
    ].filter((x) => x[0]);

    // 4. every tournament year, by decade
    const decades = {};
    o.years.forEach((y) => { (decades[Math.floor(y.year / 10) * 10] ||= []).push(y); });
    const yearLink = (y) => {
      const upcoming = y.year > o.this_year;
      const cls = y.cancelled ? 'cancelled' : !y.bowlers ? (upcoming ? 'upcoming' : 'empty') : '';
      const tip = y.cancelled ? 'Cancelled' : [y.location || 'Host not recorded', y.to_confirm ? 'to confirm' : '', y.bowlers ? `${y.bowlers} bowled` : upcoming ? 'upcoming' : 'no bowlers recorded'].filter(Boolean).join(' · ');
      return `<a class="yr ${cls}" href="#/tournament/${y.year}" title="${esc(tip)}" aria-label="${y.year}: ${esc(tip)}">${String(y.year).slice(2)}</a>`;
    };

    app.innerHTML = `
      <div class="pagehead"><div class="title"><h1>Overview</h1><span class="muted small">Idaho Gutter Gussie Club records</span></div></div>
      <div class="card">
        <form id="quick" class="find" role="search">
          <div class="field"><label for="quick-q">Search the records</label>
            <input id="quick-q" name="q" type="search" placeholder="Name, previous name, GG#, USBC #, year or town" autocomplete="off" autofocus
              aria-describedby="quick-hint"></div>
          <button class="ghost">Search bowlers</button>
          <a class="btn ghost need-edit" href="#/bowler/new">Add a bowler</a>
        </form>
        <ul class="suggest" id="suggest" hidden></ul>
        <p class="small muted" id="quick-hint" style="margin:8px 0 0">Type a year (1985) or a town (Jerome) to jump to that tournament.</p>
      </div>

      <h2 class="section">What’s in the database</h2>
      <div class="cards five">${tiles.map(([href, label, n, line]) => `
        <a class="stat" href="${href}"><span>${label}</span><b>${n}</b><small>${esc(line)}</small></a>`).join('')}</div>

      <div class="two">
        <section class="card">
          <h2>How complete the records are</h2>
          <p class="small muted">Club records are being rebuilt from decades of handwritten lists. Each bar opens the records still missing it.</p>
          <ul class="complete">${rows.map(([label, c, href, help]) => `
            <li><a href="${href}"><span class="what">${label}${help ? `<small>${help}</small>` : ''}</span>
              <span class="meter" aria-hidden="true"><span style="width:${pct(c)}%"></span></span>
              <span class="howmuch"><b>${pct(c)}%</b><small>${fmtNum(c.have)} of ${fmtNum(c.of)}</small></span></a></li>`).join('')}</ul>
          <div class="need-edit">
            <p class="sub" style="margin-top:18px">Records to fix</p>
            ${fixes.length ? `<ul class="fixes">${fixes.map(([n, label, href, tone]) => `
              <li><span class="dot ${tone}" aria-hidden="true"></span><span>${fmtNum(n)} ${label}</span><a class="btn ghost small" href="${href}">Review</a></li>`).join('')}</ul>`
              : '<p class="small muted" style="margin:0">Nothing to fix right now.</p>'}
          </div>
        </section>
        <section class="card">
          <div class="spread"><h2>Recently changed</h2>${can('people') ? '<a class="small" href="#/people/history">All changes</a>' : ''}</div>
          ${o.recent.length ? `<ul class="recent">${o.recent.map((a) => {
            const link = targetLink(a);
            return `<li>${link ? `<a href="${link}">${esc(a.summary)}</a>` : `<span>${esc(a.summary)}</span>`}
              <small>${esc(a.user_name || 'Unknown')} · <time datetime="${esc(a.at)}">${esc(when(a.at))}</time></small></li>`;
          }).join('')}</ul>` : '<p class="muted small" style="margin:0">No changes yet.</p>'}
        </section>
      </div>

      <section class="card">
        <div class="spread"><h2>Browse by year</h2><span class="small muted">Filled in = bowlers recorded · faded = none recorded yet · dashed = upcoming</span></div>
        <div class="decades">${Object.keys(decades).sort().map((d) => `
          <div class="decade"><span class="dlabel">${d}s</span><div class="yrs">${'<span></span>'.repeat(decades[d][0].year % 10)}${decades[d].map(yearLink).join('')}</div></div>`).join('')}</div>
      </section>`;

    // Suggestions while typing: tournament years and host towns. Enter still searches bowlers (a number could be a GG#).
    const towns = {};
    o.years.forEach((y) => { if (y.location && !y.cancelled) (towns[y.location] ||= []).push(y.year); });
    const box = $('#suggest'), input = $('#quick-q');
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      const items = [];
      if (/^\d{2,4}$/.test(q)) o.years.filter((y) => String(y.year).startsWith(q) || (q.length === 2 && String(y.year).endsWith(q)))
        .slice(0, 4).forEach((y) => items.push(`<li><a href="#/tournament/${y.year}"><b>${y.year} tournament</b> <span class="muted">${esc(y.cancelled ? 'Cancelled' : y.location || 'Host not recorded')}</span></a></li>`));
      if (q.length >= 2 && !/^\d+$/.test(q)) Object.keys(towns).filter((t) => t.toLowerCase().includes(q)).slice(0, 4)
        .forEach((t) => items.push(`<li><span><b>${esc(t)}</b> hosted</span> ${towns[t].map((y) => `<a href="#/tournament/${y}">${y}</a>`).join(' ')}</li>`));
      box.innerHTML = items.join('');
      box.hidden = !items.length;
    });
    $('#quick').addEventListener('submit', (e) => {
      e.preventDefault();
      location.hash = `#/bowlers?q=${encodeURIComponent(e.target.q.value.trim())}`;
    });
  }

  function renderSeed() {
    app.innerHTML = `
      <h1>Load the old spreadsheets</h1>
      <div class="card">
        <p>The database is empty. Choose the <b>seed.json</b> file made from the Membership and Averages spreadsheets to load every bowler,
        the years they bowled, and the 2021–2025 scores. This only runs once; it won't load again after bowlers are in.</p>
        <div class="drop"><input type="file" id="seedfile" accept=".json,application/json"></div>
        <div id="seedprog" hidden><div class="progress"><span></span></div><p class="muted small" id="seedmsg"></p></div>
      </div>`;
    $('#seedfile').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      let data;
      try { data = JSON.parse(await file.text()); } catch { return toast('That file isn’t valid JSON.', true); }
      if (!data.bowlers || !data.clubs) return toast('That doesn’t look like the seed file.', true);
      e.target.disabled = true;
      $('#seedprog').hidden = false;
      const bar = $('#seedprog span');
      const msg = $('#seedmsg');
      const jobs = [['clubs', [data.clubs]]];
      const chunk = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
      jobs.push(['bowlers', chunk(data.bowlers, 600)], ['bowler_years', chunk(data.years, 1500)],
        ['results', chunk(data.results, 1000)], ['unmatched_results', chunk(data.unmatched, 500)]);
      const totalParts = jobs.reduce((s, [, parts]) => s + parts.length, 0);
      let done = 0;
      try {
        for (const [kind, parts] of jobs) {
          let start = 1;
          for (const rows of parts) {
            msg.textContent = `Loading ${kind.replace('_', ' ')}…`;
            await api('setup/seed', { method: 'POST', body: { kind, rows, start_id: start } });
            start += rows.length;
            done++;
            bar.style.width = `${Math.round((done / totalParts) * 100)}%`;
          }
        }
        msg.textContent = 'Done.';
        toast('Old spreadsheets loaded');
        await getClubs(true);
        setTimeout(render, 600);
      } catch (err) {
        msg.textContent = err.message;
        toast(err.message, true);
      }
    });
  }

  // ---------- bowler list ----------
  // The page is drawn once; typing or changing a filter only refreshes the results below,
  // so the search box keeps focus and every keystroke.
  async function bowlers(query) {
    setNav('bowlers');
    const q = query.get('q') || '';
    const club = query.get('club') || '';
    const status = query.get('status') || '';
    const flag = query.get('flag') || '';
    let page = Number(query.get('page') || 1);
    app.innerHTML = `
      <div class="pagehead"><div class="title"><h1>Bowlers</h1></div><a class="btn need-edit" href="#/bowler/new">Add a bowler</a></div>
      <form id="filters" class="search" autocomplete="off">
        <input name="q" type="search" value="${esc(q)}" placeholder="Name, previous name, GG# or USBC #" aria-label="Search bowlers">
        <select name="club" aria-label="Club">${clubOptions(club, 'All clubs')}</select>
        <select name="region" aria-label="Region">${regionOptions(query.get('region') || '', 'All regions')}</select>
        <select name="status" aria-label="Status">
          <option value="">Any status</option>
          ${['active', 'inactive', 'moved', 'deceased'].map((s) => `<option value="${s}"${s === status ? ' selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}
          <option value="none"${status === 'none' ? ' selected' : ''}>Not recorded</option>
        </select>
        <select name="flag" aria-label="Show">
          <option value="">All records</option>
          <option value="conflict"${flag === 'conflict' ? ' selected' : ''}>Shared GG#</option>
          <option value="review"${flag === 'review' ? ' selected' : ''}>Needs checking</option>
          <option value="no_usbc"${flag === 'no_usbc' ? ' selected' : ''}>Needs a USBC average</option>
          <option value="no_address"${flag === 'no_address' ? ' selected' : ''}>No mailing address</option>
          <option value="no_email"${flag === 'no_email' ? ' selected' : ''}>No email</option>
        </select>
      </form>
      <div id="flagnote"></div>
      <div class="spread" style="margin-bottom:6px"><span class="muted small" id="count" aria-live="polite">Searching…</span>
        <div class="pager">
          <button type="button" class="ghost small" id="prev">← Previous</button>
          <span class="muted small" id="pageinfo"></span>
          <button type="button" class="ghost small" id="next">Next →</button>
        </div></div>
      <div class="table-wrap scroll" id="listbox"><table>
        <thead><tr><th class="num">GG#</th><th>Name</th><th class="hide-sm">Club</th><th>Status</th><th class="num">Years</th><th class="num">Last</th><th></th></tr></thead>
        <tbody id="rows"></tbody></table></div>`;

    const f = $('#filters');
    let latest = 0;
    const load = async () => {
      const params = new URLSearchParams({ q: f.q.value.trim(), club: f.club.value, region: f.region.value, status: f.status.value, flag: f.flag.value, page });
      for (const [k, v] of [...params]) if (!v || (k === 'page' && v === '1')) params.delete(k);
      // update the address without redrawing the page (back button still returns to this search)
      history.replaceState(null, '', `#/bowlers${params.toString() ? '?' + params : ''}`);
      const ticket = ++latest;
      let data;
      try {
        data = await api(`bowlers?${params}`);
      } catch (err) {
        if (ticket === latest) $('#count').textContent = err.message;
        return;
      }
      if (ticket !== latest) return; // a newer search has started; ignore this older answer
      const pages = Math.max(1, Math.ceil(data.total / data.page_size));
      const fl = f.flag.value;
      $('#flagnote').innerHTML = fl === 'conflict'
        ? '<div class="note">These bowlers share a GG# with someone else. Open each one and give the person who doesn’t own the number her correct GG#.</div>'
        : fl === 'review' ? '<div class="note">The import couldn’t settle something on these records. Open each one, fix it, then press “Mark as checked”.</div>'
        : fl === 'no_usbc' ? '<div class="note">These bowlers bowled in the last five tournaments but have fewer than 3 years bowled, so their Gussie average comes from their USBC average, and none is on file.</div>'
        : fl === 'no_address' ? '<div class="note">Living members with no street address or city on file. They’re left off mailing labels.</div>'
        : fl === 'no_email' ? '<div class="note">Living members with no email on file.</div>' : '';
      $('#count').textContent = `${fmtNum(data.total)} found`;
      $('#rows').innerHTML = data.bowlers.map((b) => `
          <tr class="click" data-id="${b.id}">
            <td class="num">${esc(b.gg_number ?? '')}${b.gg_conflict ? ' <span class="tag red">shared</span>' : ''}</td>
            <td><a href="#/bowler/${b.id}">${esc(b.last_name)}, ${esc(b.first_name)}</a>${b.previous_names ? ` <span class="muted small">(${esc(b.previous_names)})</span>` : ''}</td>
            <td class="hide-sm">${esc(b.club || '')}</td>
            <td>${statusTag(b.status)}</td>
            <td class="num">${b.years_bowled || ''}</td>
            <td class="num">${b.last_year || ''}</td>
            <td>${b.needs_review ? '<span class="tag gold">check</span>' : ''}</td>
          </tr>`).join('') || '<tr><td colspan="7" class="muted">No bowlers match.</td></tr>';
      $('#pageinfo').textContent = `Page ${page} of ${pages}`;
      $('#prev').disabled = page <= 1;
      $('#next').disabled = page >= pages;
      $('#listbox').scrollTop = 0;
      fitBoxes();
    };

    let timer;
    f.addEventListener('input', (e) => {
      clearTimeout(timer);
      page = 1;
      timer = setTimeout(load, e.target.name === 'q' ? 250 : 0);
    });
    f.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); page = 1; load(); });
    $('#prev').addEventListener('click', () => { page = Math.max(1, page - 1); load(); });
    $('#next').addEventListener('click', () => { page += 1; load(); });
    $('#rows').addEventListener('click', (e) => {
      const tr = e.target.closest('tr.click');
      if (tr && e.target.tagName !== 'A') location.hash = `#/bowler/${tr.dataset.id}`;
    });

    f.q.focus();
    f.q.setSelectionRange(f.q.value.length, f.q.value.length);
    await load();
  }

  // ---------- one bowler ----------
  async function bowler(id, query = new URLSearchParams()) {
    setNav('bowlers');
    const isNew = id === 'new';
    const inQueue = !isNew && query.get('queue') === 'review';
    const data = isNew
      ? { bowler: { status: 'active', games_200: 0 }, years: [], results: [], same_gg: [], average: null }
      : await api(`bowlers/${id}`);
    const b = data.bowler;
    let years = data.years.map((y) => ({ year: y.year, uncertain: y.uncertain, source: y.source || '' }));
    const g200 = data.games200 || [];
    const g200needs = g200.filter((g) => g.needs_data).length;
    const avg = data.average;
    const queueLeft = inQueue ? (await api('cleanup/summary')).review : 0;
    const f = (name, label, opts = {}) => `
      <div class="field ${opts.cls || ''}"><label for="f-${name}">${label}</label>
        <input id="f-${name}" name="${name}" value="${esc(b[name] ?? '')}"${opts.type ? ` type="${opts.type}"` : ''}${opts.ph ? ` placeholder="${esc(opts.ph)}"` : ''}${opts.extra || ''}></div>`;
    const lastYear = years.length ? years[years.length - 1].year : null;
    const yearsBowled = years.length;

    const tabs = [
      { key: 'profile', label: 'Profile' },
      { key: 'bowling', label: 'Years &amp; average', n: yearsBowled || '' },
      ...(isNew ? [] : [{ key: 'honors', label: 'Honors &amp; bars', n: (data.honors || []).filter((h) => h.kind !== 'bar').length || '' },
        { key: 'games200', label: '200 games', n: g200.length || '', warn: g200needs > 0 },
        { key: 'scores', label: 'Scores', n: data.results.length || '' }, { key: 'history', label: 'History' }]),
      ...(isNew || !can('merge') ? [] : [{ key: 'merge', label: 'Merge' }]),
    ];

    app.innerHTML = `
      ${inQueue ? `<div class="queuebar"><span><b>Records to check</b> · ${fmtNum(queueLeft)} left</span>
        <span class="row"><a class="btn ghost small" href="#/cleanup">Stop</a><button type="button" class="ghost small" id="q-skip">Skip →</button></span></div>` : ''}
      <div class="pagehead">
        <div class="title">
          ${inQueue ? '' : '<a class="crumb" href="javascript:history.back()">← Back</a>'}
          <h1>${isNew ? 'Add a bowler' : esc(fullName(b))}</h1>
          ${b.gg_number ? `<span class="gg">#${esc(b.gg_number)}</span>` : ''}
          ${statusTag(b.status)}${b.original_member ? '<span class="tag gold">Original Member</span>' : ''}
        </div>
        <div class="row need-edit"><span class="dirty" id="dirty" hidden>Unsaved changes</span>
          <button form="bf" id="savebtn">${isNew ? 'Add bowler' : inQueue ? 'Save, mark checked &amp; next →' : 'Save'}</button></div>
      </div>
      ${data.same_gg.length ? `<div class="note red">GG# ${esc(b.gg_number)} is also on ${data.same_gg.map((o) => `<a href="#/bowler/${o.id}">${esc(fullName(o))}</a> (${esc(o.club || 'no club')})`).join(', ')}. One of them needs a different number.</div>` : ''}
      ${b.review_note ? `<div class="note"><b>To check:</b> ${esc(b.review_note)}${inQueue ? '' : '<button type="button" class="small ghost need-edit" id="clear-review">Mark as checked</button>'}</div>` : ''}
      ${isNew ? '' : `<div class="facts">
        <div class="big"><span>Average</span><b>${avg && avg.value != null ? avg.value : '—'}</b> ${avg ? `<span class="tag ${avg.method === '27-game' ? 'green' : avg.value == null ? 'red' : 'gold'}">${avg.value == null ? 'USBC needed' : esc(avg.method)}</span>` : ''}</div>
        <div><span>Years bowled</span><b>${yearsBowled || '—'}</b></div>
        <div><span>Last bowled</span><b>${lastYear || '—'}</b></div>
        <div><span>Club</span><b>${esc(b.club || '—')}</b></div>
        <div class="hide-sm"><span>Qualified</span><b>${esc(b.qualified_date || '—')}</b></div>
        <div class="hide-sm"><span>200 games</span><b>${b.games_200 || 0}</b>${g200needs ? ' <span class="tag red">Needs data</span>' : ''}</div>
      </div>${DISCLAIMER}`}
      ${tabsHtml('bowler', tabs, 'profile')}
      <form id="bf" autocomplete="off">
        ${panel('bowler', 'profile', `<div class="card">
          <div class="sub">Name &amp; numbers</div>
          <div class="grid">
            ${f('first_name', 'First name')}${f('last_name', 'Last name')}
            ${f('previous_names', 'Previous names', { ph: 'Maiden or earlier names', cls: 'span2' })}
            ${f('gg_number', 'Gutter Gussie #', { type: 'number' })}${f('usbc_number', 'USBC #', { ph: '1234-56789' })}
            <div class="field"><label for="f-club_id">Club</label><select id="f-club_id" name="club_id">${clubOptions(b.club_id)}</select></div>
            <div class="field"><label for="f-status">Status</label><select id="f-status" name="status">
              ${['', 'active', 'inactive', 'moved', 'deceased'].map((st) => `<option value="${st}"${st === (b.status || '') ? ' selected' : ''}>${STATUS_LABEL[st]}</option>`).join('')}
            </select></div>
            ${f('qualified_date', 'Qualified', { ph: 'YYYY-MM-DD or YYYY' })}${f('qualifying_score', 'Qualifying game / series', { type: 'number' })}
            ${f('status_note', 'Status note', { ph: 'e.g. deceased March 2, 1997' })}
            ${f('deceased_date', 'Date of passing', { ph: 'YYYY-MM-DD, YYYY-MM or YYYY' })}
            <label class="check"><input type="checkbox" name="original_member"${b.original_member ? ' checked' : ''}> Original Member (OM)</label>
          </div>
          <div class="sub">Contact</div>
          <div class="grid">
            ${f('address', 'Street address', { cls: 'span2' })}${f('city', 'City')}
            <div class="grid two-col" style="gap:8px">${f('state', 'State', { ph: 'ID' })}${f('zip', 'ZIP')}</div>
            ${f('phone', 'Phone', { type: 'tel' })}${f('email', 'Email', { type: 'email', cls: 'span2' })}
          </div>
          <div class="sub">Notes</div>
          <textarea id="f-notes" name="notes" aria-label="Notes" rows="2">${esc(b.notes || '')}</textarea>
        </div>`)}
        ${panel('bowler', 'bowling', `<div class="split">
          <div class="card">
            <h3>Average</h3>
            ${avg ? `<p class="small muted" style="margin-top:4px">${avg.value == null ? '' : `<b style="color:var(--ink)">${avg.value}</b> from ${esc(avg.method)}. `}${esc(avg.note || '')}</p>` : ''}
            <div class="grid two-col">
              ${f('usbc_average', 'USBC average', { type: 'number' })}${f('usbc_average_season', 'Season', { ph: '2025-26' })}
            </div>
            <p class="small muted" style="margin:8px 0 0">3+ years bowled with scores: last three years’ totals ÷ 27. Fewer: her USBC average.</p>
          </div>
          <div class="card">
            <h3>Years bowled <span class="muted" id="ycount"></span></h3>
            <div class="years" id="years" style="margin-top:8px"></div>
            <div class="row need-edit"><input id="newyear" type="number" placeholder="Add a year" style="max-width:130px" aria-label="Add a year"><button type="button" class="ghost small" id="addyear">Add</button></div>
            <p class="small muted" style="margin:8px 0 0">Years bowled = the years in this list. Gold years had a “?” in the old sheet. Purple years were added because she bowled a 200 that year.</p>
          </div>
        </div>`)}
      </form>
      ${isNew ? '' : panel('bowler', 'scores', data.results.length ? `<div class="table-wrap"><table>
          <thead><tr><th>Year</th><th class="num">Event 1</th><th class="num">Event 2</th><th class="num">Event 3</th><th class="num">Total</th></tr></thead><tbody>
          ${data.results.map((r) => `<tr><td><a href="#/tournament/${r.year}">${r.year}</a></td><td class="num">${r.event1 ?? ''}</td><td class="num">${r.event2 ?? ''}</td><td class="num">${r.event3 ?? ''}</td><td class="num"><b>${r.total ?? ''}</b></td></tr>`).join('')}
          </tbody></table></div>` : '<div class="card muted">No scores on record yet. Scores come in from a tournament year’s standings.</div>')}
      ${isNew ? '' : panel('bowler', 'honors', `<div id="honorsbox">${bowlerHonorsHtml(data)}</div>`)}
      ${isNew ? '' : panel('bowler', 'games200', `<div id="g200box">${bowler200Html(data)}</div>`)}
      ${isNew ? '' : panel('bowler', 'history', '<div id="hist"><p class="muted small">Loading…</p></div>')}
      ${isNew || !can('merge') ? '' : panel('bowler', 'merge', `<div class="card">
          <h3>Same person as another record?</h3>
          <p class="muted small" style="margin-top:4px">Find the other record and merge it into this one. Years and scores are combined, blank fields here are filled from the other record, and the other record is removed.</p>
          <input id="mergefind" placeholder="Search name or GG#" style="max-width:320px">
          <div id="mergefound" style="margin-top:10px"></div>
        </div>`)}`;

    const loadHistory = async () => {
      const box = $('#hist');
      if (!box || box.dataset.loaded) return;
      box.dataset.loaded = '1';
      try {
        const h = await api(`activity?type=bowler&target=${id}&limit=100`);
        box.innerHTML = feedHtml(h.items, 'No changes recorded yet. Changes made from now on show up here, with who made them.');
      } catch (err) { box.innerHTML = `<div class="note red">${esc(err.message)}</div>`; }
    };
    wireTabs('bowler', (k) => { if (k === 'history') loadHistory(); });
    if (!isNew) { wireBowlerHonors(id, data); wireBowler200(id, data); }
    if (tabMemory.bowler === 'history') loadHistory();

    const drawYears = () => {
      years.sort((x, y) => x.year - y.year);
      $('#years').innerHTML = years.map((y, i) => `<span class="chip ${y.uncertain ? 'unsure' : ''} ${y.source === '200 game' ? 'from200' : ''}" title="${y.uncertain ? 'Marked with ? in the old sheet' : y.source === '200 game' ? 'Added because she bowled a 200 that year' : ''}">${y.year}${y.uncertain ? '?' : ''}<button type="button" class="need-edit" data-i="${i}" aria-label="Remove ${y.year}">×</button></span>`).join('') || '<span class="muted small">None listed</span>';
      $('#ycount').textContent = years.length ? `(${years.length})` : '';
      $$('#years button').forEach((btn) => btn.addEventListener('click', () => { years.splice(Number(btn.dataset.i), 1); markDirty(); drawYears(); }));
    };
    drawYears();
    const addYear = () => {
      const v = Number($('#newyear').value);
      if (!Number.isInteger(v) || v < 1950 || v > 2100) return toast('Enter a 4-digit year', true);
      if (!years.some((y) => y.year === v)) { years.push({ year: v, uncertain: 0 }); markDirty(); }
      $('#newyear').value = '';
      drawYears();
    };
    $('#addyear').addEventListener('click', addYear);
    $('#newyear').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addYear(); } });

    const form = $('#bf');
    function markDirty() { $('#dirty').hidden = false; }
    form.addEventListener('input', (e) => { if (e.target.id !== 'newyear') markDirty(); });
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {};
      for (const el of form.elements) {
        if (!el.name) continue;
        payload[el.name] = el.type === 'checkbox' ? el.checked : el.value;
      }
      payload.years = years;
      if (inQueue) payload.review_note = '';
      $('#savebtn').disabled = true;
      try {
        const saved = await api(isNew ? 'bowlers' : `bowlers/${id}`, { method: isNew ? 'POST' : 'PUT', body: payload });
        toast(inQueue ? 'Saved and marked as checked' : 'Saved');
        if (isNew) location.hash = `#/bowler/${saved.bowler.id}`;
        else if (inQueue) await nextReview(id);
        else render();
      } catch (err) { toast(err.message, true); $('#savebtn').disabled = false; }
    });
    if (inQueue) $('#q-skip').addEventListener('click', () => nextReview(id));
    const clear = $('#clear-review');
    if (clear) clear.addEventListener('click', async () => {
      try { await api(`bowlers/${id}`, { method: 'PUT', body: { review_note: '' } }); toast('Marked as checked'); render(); } catch (err) { toast(err.message, true); }
    });

    const mf = $('#mergefind');
    if (mf) {
      let timer;
      mf.addEventListener('input', () => {
        clearTimeout(timer);
        const q = mf.value.trim();
        if (q.length < 2) { $('#mergefound').innerHTML = ''; return; }
        timer = setTimeout(async () => {
          const res = await api(`bowlers?q=${encodeURIComponent(q)}`);
          const others = res.bowlers.filter((o) => String(o.id) !== String(id)).slice(0, 8);
          $('#mergefound').innerHTML = others.map((o) => `<div class="row" style="margin-bottom:6px">
              <button type="button" class="ghost small" data-m="${o.id}">Merge into this record</button>
              <a href="#/bowler/${o.id}">${esc(fullName(o))}</a><span class="muted small">#${esc(o.gg_number ?? '?')} · ${esc(o.club || 'no club')} · ${o.years_bowled || 0} yrs${o.last_year ? ', last ' + o.last_year : ''}</span></div>`).join('')
            || '<span class="muted small">No other records match.</span>';
          $$('#mergefound [data-m]').forEach((btn) => btn.addEventListener('click', async () => {
            const other = others.find((o) => String(o.id) === btn.dataset.m);
            if (!confirm(`Merge ${fullName(other)} (#${other.gg_number ?? '?'}) into ${fullName(b)} (#${b.gg_number ?? '?'})?\n\nThe other record will be removed. This can't be undone.`)) return;
            try { await api('merge', { method: 'POST', body: { keep: Number(id), remove: other.id } }); toast('Records merged'); render(); } catch (err) { toast(err.message, true); }
          }));
        }, 300);
      });
    }
  }

  // ---------- change history ----------
  const when = (at) => {
    const d = new Date(String(at).replace(' ', 'T') + 'Z');
    return isNaN(d) ? at : d.toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
  };
  const targetLink = (a) => (a.target_type === 'bowler' && a.target_id ? `#/bowler/${a.target_id}`
    : a.target_type === 'tournament' && a.target_id ? `#/tournament/${a.target_id}` : '');
  function feedHtml(items, empty) {
    if (!items.length) return `<div class="card muted">${esc(empty)}</div>`;
    return `<div class="table-wrap scroll"><ul class="feed">${items.map((a) => {
      const link = targetLink(a);
      return `<li><time datetime="${esc(a.at)}">${esc(when(a.at))}</time><span class="by">${esc(a.user_name || 'Unknown')}</span>
        <span>${link ? `<a href="${link}">${esc(a.summary)}</a>` : esc(a.summary)}</span></li>`;
    }).join('')}</ul></div>`;
  }

  // ---------- your account ----------
  async function account(query) {
    setNav('');
    const u = ME.user;
    const first = u.must_change_password;
    app.innerHTML = `
      <div class="pagehead"><div class="title"><h1>${first ? 'Choose your password' : 'Your account'}</h1></div></div>
      ${first ? `<div class="note">Welcome, ${esc(u.first_name || u.name)}! You signed in with a temporary password. Choose your own before using the portal.</div>` : ''}
      <div class="two">
        <form id="pwf" class="card" autocomplete="on">
          <h2 style="margin-bottom:10px">Change password</h2>
          <input type="text" name="username" value="${esc(u.username)}" autocomplete="username" hidden>
          <div class="field" style="margin-bottom:8px"><label for="pw0">${first ? 'Temporary password' : 'Current password'}</label><input id="pw0" type="password" name="current" autocomplete="current-password" required></div>
          <div class="field" style="margin-bottom:8px"><label for="pw1">New password</label><input id="pw1" type="password" name="password" autocomplete="new-password" minlength="${ME.min_password}" required></div>
          <div class="field" style="margin-bottom:12px"><label for="pw2">New password again</label><input id="pw2" type="password" name="again" autocomplete="new-password" required></div>
          <p class="small muted">At least ${ME.min_password} characters. A short sentence you’ll remember works well. Changing it signs you out on your other devices.</p>
          <button>Save new password</button>
        </form>
        <div class="card">
          <h2 style="margin-bottom:10px">Signed in as</h2>
          <div class="person" style="border:0;padding:0;background:none"><dl>
            <dt>Name</dt><dd>${esc(u.name)}</dd>
            <dt>Username</dt><dd>${esc(u.username)}</dd>
            <dt>Role</dt><dd>${esc(ME.roles[u.role]?.label)} <span class="muted small">· ${esc(ME.roles[u.role]?.about)}</span></dd>
            ${u.title ? `<dt>Title</dt><dd>${esc(u.title)}</dd>` : ''}
            ${u.email ? `<dt>Email</dt><dd>${esc(u.email)}</dd>` : ''}
          </dl></div>
          <p class="small muted" style="margin-top:10px">To change your name, role or email, ask the portal manager.</p>
        </div>
      </div>`;
    $('#pwf').addEventListener('submit', async (e) => {
      e.preventDefault();
      const f = e.target;
      if (f.password.value !== f.again.value) return toast('The new passwords don’t match', true);
      if (f.password.value.length < ME.min_password) return toast(`Use at least ${ME.min_password} characters`, true);
      try {
        await api('account/password', { method: 'POST', body: { current: f.current.value, password: f.password.value } });
        toast('Password changed');
        await loadMe();
        location.hash = '#/';
      } catch (err) { toast(err.message, true); }
    });
  }

  // ---------- people & access (managers) ----------
  function tempPassword() {
    const words = ['strike', 'spare', 'pin', 'lane', 'alley', 'gussie', 'hook', 'pocket', 'tenpin', 'split', 'frame', 'gutter', 'turkey', 'double', 'approach', 'arrow'];
    const r = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
    return `${words[r(words.length)]}-${words[r(words.length)]}-${words[r(words.length)]}-${100 + r(900)}`;
  }
  const roleOptions = (sel) => Object.entries(ME.roles).map(([k, v]) => `<option value="${k}"${k === sel ? ' selected' : ''}>${esc(v.label)}</option>`).join('');

  async function people(tab) {
    if (arg === 'history') tabMemory.people = 'activity'; // from the Overview's "All changes" link
    setNav('people');
    if (!can('people')) { app.innerHTML = '<div class="note">Only the portal manager can see accounts.</div>'; return; }
    const list = await api('people');
    const active = list.filter((p) => !p.disabled).length;
    const tabs = [{ key: 'people', label: 'Accounts', n: active }, { key: 'roles', label: 'What each role can do' }, { key: 'activity', label: 'Change history' }];
    if (tab && tabs.some((t) => t.key === tab)) tabMemory.people = tab;
    app.innerHTML = `
      <div class="pagehead"><div class="title"><h1>People &amp; access</h1><span class="muted small">${active} active account${active === 1 ? '' : 's'}</span></div>
        <button type="button" id="addbtn">+ Add a person</button></div>
      <div id="addbox" hidden></div>
      ${tabsHtml('people', tabs, 'people')}
      ${panel('people', 'people', `<div class="table-wrap scroll"><table>
        <thead><tr><th>Name</th><th>Username</th><th>Role</th><th class="hide-sm">Title</th><th class="hide-sm">Last sign-in</th><th class="num hide-sm">Changes</th><th></th></tr></thead>
        <tbody>${list.map((p) => `<tr class="click" data-p="${p.id}">
          <td><b>${esc(fullName(p))}</b>${p.id === ME.user.id ? ' <span class="tag">you</span>' : ''}</td>
          <td>${esc(p.username)}</td>
          <td><span class="tag ${p.role === 'manager' ? 'gold' : p.role === 'editor' ? 'green' : ''}">${esc(ME.roles[p.role]?.label || p.role)}</span></td>
          <td class="hide-sm">${esc(p.title)}</td>
          <td class="hide-sm small">${p.last_login_at ? esc(when(p.last_login_at)) : '<span class="muted">Never</span>'}</td>
          <td class="num hide-sm">${p.changes || ''}</td>
          <td>${p.disabled ? '<span class="tag red">Sign-in off</span>' : p.must_change_password ? '<span class="tag gold">Temporary password</span>' : ''}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="small muted">Click someone to change their role, turn their sign-in off, or set a temporary password. Accounts are turned off rather than deleted, so the change history keeps their name.</p>`)}
      ${panel('people', 'roles', `<div class="table-wrap"><table class="matrix">
        <thead><tr><th>What they can do</th>${Object.values(ME.roles).map((r) => `<th>${esc(r.label)}</th>`).join('')}</tr></thead><tbody>
        ${[['See bowlers, tournaments, scores and averages', 'view'], ['Download lists (CSV)', 'view'], ['Change bowler records, years and averages', 'edit'],
          ['Upload standings and change scores', 'edit'], ['Review and approve membership applications', 'edit'], ['Cleanup: shared GG#s, records to check', 'edit'],
          ['Merge two bowler records into one', 'merge'], ['Add people, change roles, reset passwords', 'people']]
          .map(([what, perm]) => `<tr><td>${what}</td>${Object.values(ME.roles).map((r) => `<td>${r.can.includes(perm) ? '<span class="yes" aria-label="yes">✓</span>' : '<span class="no" aria-label="no">—</span>'}</td>`).join('')}</tr>`).join('')}
        </tbody></table></div>
        <p class="small muted">${Object.values(ME.roles).map((r) => `<b>${esc(r.label)}:</b> ${esc(r.about)}`).join('<br>')}</p>`)}
      ${panel('people', 'activity', `<div class="toolbar"><select id="actwho" aria-label="Whose changes"><option value="">Everyone</option>${list.map((p) => `<option value="${p.id}">${esc(fullName(p))}</option>`).join('')}</select><span class="count" id="actcount"></span></div>
        <div id="actfeed"><p class="muted small">Loading…</p></div><div class="row"><button type="button" class="ghost small" id="actmore" hidden>Show older</button></div>`)}`;

    // --- change history tab ---
    let oldest = null, items = [];
    const loadActivity = async (reset) => {
      if (reset) { oldest = null; items = []; }
      const who = $('#actwho').value;
      const res = await api(`activity?limit=100${who ? `&user=${who}` : ''}${oldest ? `&before=${oldest}` : ''}`);
      items = items.concat(res.items);
      oldest = items.length ? items[items.length - 1].id : null;
      $('#actfeed').innerHTML = feedHtml(items, 'No changes recorded yet.');
      $('#actcount').textContent = `${items.length}${res.more ? '+' : ''} changes`;
      $('#actmore').hidden = !res.more;
      fitBoxes();
    };
    let actLoaded = false;
    const showTab = (k) => { if (k === 'activity' && !actLoaded) { actLoaded = true; loadActivity(true); } };
    wireTabs('people', showTab);
    showTab(tabMemory.people);
    $('#actwho').addEventListener('change', () => loadActivity(true));
    $('#actmore').addEventListener('click', () => loadActivity(false));

    // --- add a person ---
    $('#addbtn').addEventListener('click', () => {
      const box = $('#addbox');
      if (!box.hidden) { box.hidden = true; return; }
      const pw = tempPassword();
      box.hidden = false;
      box.innerHTML = `<form id="addf" class="card" autocomplete="off">
        <div class="spread" style="margin-bottom:8px"><h2>Add a person</h2><button type="button" class="ghost small" id="addcancel">Cancel</button></div>
        <div class="grid">
          <div class="field"><label for="a-first">First name</label><input id="a-first" name="first_name" required maxlength="80"></div>
          <div class="field"><label for="a-last">Last name</label><input id="a-last" name="last_name" maxlength="80"></div>
          <div class="field"><label for="a-user">Username (to sign in)</label><input id="a-user" name="username" required maxlength="64" autocapitalize="none" spellcheck="false" placeholder="e.g. cami.jefferies"></div>
          <div class="field"><label for="a-role">Role</label><select id="a-role" name="role">${roleOptions('director')}</select></div>
          <div class="field"><label for="a-title">Title</label><input id="a-title" name="title" maxlength="100" placeholder="e.g. Tournament Director"></div>
          <div class="field"><label for="a-email">Email</label><input id="a-email" name="email" type="email" maxlength="200"></div>
          <div class="field span2"><label for="a-pw">Temporary password</label>
            <div class="row" style="flex-wrap:nowrap"><input id="a-pw" name="password" value="${esc(pw)}" minlength="${ME.min_password}" required spellcheck="false">
            <button type="button" class="ghost small" id="newpw">New one</button></div></div>
        </div>
        <p class="small muted" style="margin:10px 0">Give them the username and temporary password privately (in person, by phone, or a text). They’ll choose their own password the first time they sign in at <b>${esc(location.origin)}/login</b>.</p>
        <button>Add person</button>
      </form>`;
      const f = $('#addf');
      const userBox = f.username;
      let userTouched = false;
      userBox.addEventListener('input', () => { userTouched = true; });
      const suggest = () => {
        if (userTouched) return;
        userBox.value = [f.first_name.value, f.last_name.value].map((x) => x.trim().toLowerCase().replace(/[^a-z0-9]+/g, '')).filter(Boolean).join('.');
      };
      f.first_name.addEventListener('input', suggest);
      f.last_name.addEventListener('input', suggest);
      $('#newpw').addEventListener('click', () => { f.password.value = tempPassword(); });
      $('#addcancel').addEventListener('click', () => { box.hidden = true; });
      f.first_name.focus();
      f.addEventListener('submit', async (e) => {
        e.preventDefault();
        const body = Object.fromEntries(new FormData(f));
        try {
          const added = await api('people', { method: 'POST', body });
          box.innerHTML = `<div class="card"><h2 style="margin-bottom:8px">${esc(fullName(added))} can now sign in</h2>
            <p>Give them these privately. They’ll be asked to choose their own password the first time:</p>
            <div class="facts" style="display:inline-flex"><div><span>Sign in at</span><b style="font-size:16px">${esc(location.origin)}/login</b></div>
              <div><span>Username</span><b style="font-size:16px">${esc(added.username)}</b></div><div><span>Temporary password</span><b style="font-size:16px">${esc(body.password)}</b></div></div>
            <div class="row"><button type="button" class="ghost small" id="copyinfo">Copy these details</button><button type="button" class="small" id="donebtn">Done</button></div></div>`;
          $('#copyinfo').addEventListener('click', async () => {
            const text = `Gutter Gussie Director Portal\nSign in at: ${location.origin}/login\nUsername: ${added.username}\nTemporary password: ${body.password}\nYou'll choose your own password the first time you sign in.`;
            try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Couldn’t copy. Select the text instead.', true); }
          });
          $('#donebtn').addEventListener('click', () => render());
        } catch (err) { toast(err.message, true); }
      });
    });

    // --- edit someone ---
    $$('tr[data-p]').forEach((tr) => tr.addEventListener('click', (e) => {
      if (e.target.closest('.drawer')) return;
      const open = tr.nextElementSibling && tr.nextElementSibling.classList.contains('drawer');
      $$('tr.drawer').forEach((d) => d.remove());
      if (open) return;
      const p = list.find((x) => String(x.id) === tr.dataset.p);
      const self = p.id === ME.user.id;
      const d = document.createElement('tr');
      d.className = 'drawer';
      d.innerHTML = `<td colspan="7"><form class="pf" autocomplete="off">
        <div class="grid">
          <div class="field"><label>First name</label><input name="first_name" value="${esc(p.first_name)}" required></div>
          <div class="field"><label>Last name</label><input name="last_name" value="${esc(p.last_name)}"></div>
          <div class="field"><label>Role</label><select name="role"${self ? ' disabled' : ''}>${roleOptions(p.role)}</select></div>
          <div class="field"><label>Title</label><input name="title" value="${esc(p.title)}"></div>
          <div class="field span2"><label>Email</label><input name="email" type="email" value="${esc(p.email)}"></div>
          <label class="check"><input type="checkbox" name="disabled"${p.disabled ? ' checked' : ''}${self ? ' disabled' : ''}> Turn off sign-in</label>
        </div>
        <div class="row" style="margin-top:10px"><button>Save</button>
          ${self ? '<span class="small muted">This is you. Another manager has to change your role.</span>' : `<button type="button" class="ghost small resetpw">Set a temporary password…</button>`}
          <span class="small muted" style="margin-left:auto">Username: ${esc(p.username)} · added ${esc(when(p.created_at))}</span></div>
        <div class="pwbox" hidden></div>
      </form></td>`;
      tr.after(d);
      const f = d.querySelector('form');
      f.addEventListener('submit', async (e2) => {
        e2.preventDefault();
        const body = { first_name: f.first_name.value, last_name: f.last_name.value, title: f.title.value, email: f.email.value,
          role: self ? p.role : f.role.value, disabled: self ? false : f.disabled.checked };
        try { await api(`people/${p.id}`, { method: 'PUT', body }); toast('Saved'); render(); } catch (err) { toast(err.message, true); }
      });
      const rb = f.querySelector('.resetpw');
      if (rb) rb.addEventListener('click', () => {
        const box = f.querySelector('.pwbox');
        const pw = tempPassword();
        box.hidden = false;
        box.innerHTML = `<div class="note" style="margin-top:10px">They’ll be signed out everywhere and must choose a new password at their next sign-in.
          <div class="row" style="margin-top:8px"><input class="tmp" value="${esc(pw)}" style="max-width:280px" spellcheck="false" aria-label="Temporary password"><button type="button" class="small setpw">Set this password</button></div></div>`;
        box.querySelector('.setpw').addEventListener('click', async () => {
          const val = box.querySelector('.tmp').value;
          try {
            await api(`people/${p.id}/password`, { method: 'POST', body: { password: val } });
            box.innerHTML = `<div class="note" style="margin-top:10px">Temporary password set for <b>${esc(fullName(p))}</b>: <b>${esc(val)}</b> (username <b>${esc(p.username)}</b>). Give it to them privately.</div>`;
          } catch (err) { toast(err.message, true); }
        });
      });
    }));
  }

  // ---------- membership applications ----------
  let appCountAt = 0;
  async function refreshAppCount(force) {
    if (!ME || ME.user.must_change_password) return;
    if (!force && Date.now() - appCountAt < 60000) return; // at most once a minute
    appCountAt = Date.now();
    try {
      const c = (await api('applications?status=new')).counts.new;
      const el = document.getElementById('appcount');
      el.textContent = c;
      el.hidden = !c;
    } catch { /* not important */ }
  }
  const fmtDay = (ms) => (ms ? new Date(ms).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : '');
  const fmtYmd = (d) => { const m = String(d || '').match(/^(\d{4})-(\d{2})-(\d{2})$/); return m ? new Date(+m[1], m[2] - 1, +m[3]).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' }) : d || ''; };
  const APP_STATUS = { new: ['New', 'gold'], approved: ['Approved', 'green'], declined: ['Declined', 'red'] };
  const appTag = (st) => `<span class="tag ${APP_STATUS[st]?.[1] || ''}">${esc(APP_STATUS[st]?.[0] || st)}</span>`;
  const sizeText = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

  async function applications(query) {
    setNav('applications');
    const status = ['new', 'approved', 'declined', 'all'].includes(query.get('status')) ? query.get('status') : 'new';
    const q = query.get('q') || '';
    const data = await api(`applications?status=${status}&q=${encodeURIComponent(q)}`);
    const c = data.counts;
    const list = data.applications;
    app.innerHTML = `
      <div class="pagehead"><div class="title"><h1>Membership applications</h1><span class="muted small">From the Join form on the website</span></div>
        ${list.length ? '<button type="button" class="ghost small" id="csv">Download this list (CSV)</button>' : ''}</div>
      <div class="tabs" role="tablist">${[['new', 'New'], ['approved', 'Approved'], ['declined', 'Declined'], ['all', 'All']].map(([k, label]) =>
        `<button type="button" role="tab" data-st="${k}" aria-selected="${k === status}">${label} <span class="n ${k === 'new' && c.new ? 'red' : ''}">${fmtNum(c[k])}</span></button>`).join('')}</div>
      <div class="toolbar"><input id="aq" type="search" value="${esc(q)}" placeholder="Search name, email, city, club or GG-reference" aria-label="Search applications"><span class="count">${list.length} shown</span></div>
      ${list.length ? `<div class="table-wrap scroll"><table>
        <thead><tr><th>Received</th><th>Name</th><th class="hide-sm">Club / association</th><th class="num">Score</th><th>Proof</th><th class="hide-sm">Checked</th><th>Status</th></tr></thead>
        <tbody>${list.map((a) => `<tr class="click" data-a="${a.id}">
          <td class="small">${esc(fmtDay(a.submitted_at))}</td>
          <td><a href="#/application/${a.id}"><b>${esc(a.full_name)}</b></a> <span class="muted small">${esc(a.ref)}</span><div class="small muted">${esc(a.city)}, ${esc(a.state)}</div></td>
          <td class="hide-sm">${esc(a.association)}</td>
          <td class="num"><b>${a.score}</b> <span class="small muted">${esc(a.score_type)}</span></td>
          <td class="small">${a.proof_method === 'mail' ? 'By mail' : `${a.files} file${a.files === 1 ? '' : 's'}`}</td>
          <td class="hide-sm">${a.proof_ok ? '<span class="tag green">Proof ✓</span>' : ''}${a.fee_paid ? '<span class="tag green">Fee ✓</span>' : ''}${!a.proof_ok && !a.fee_paid ? '<span class="small muted">—</span>' : ''}</td>
          <td>${appTag(a.status)}${a.status === 'approved' && a.gg_number ? ` <span class="small muted">#${esc(a.gg_number)}</span>` : ''}</td></tr>`).join('')}
        </tbody></table></div>`
        : `<div class="card muted">${q ? 'No applications match that search.' : status === 'new' ? 'No new applications. When someone sends the Join form on the website, it shows up here.' : 'None yet.'}</div>`}`;
    const go = (st, qq) => { location.hash = `#/applications?status=${st}${qq ? `&q=${encodeURIComponent(qq)}` : ''}`; };
    $$('[data-st]').forEach((b) => b.addEventListener('click', () => go(b.dataset.st, $('#aq').value.trim())));
    let timer;
    $('#aq').addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => go(status, $('#aq').value.trim()), 500); });
    if (q) { const el = $('#aq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    $$('tr[data-a]').forEach((tr) => tr.addEventListener('click', (e) => { if (e.target.tagName !== 'A') location.hash = `#/application/${tr.dataset.a}`; }));
    const csv = $('#csv');
    if (csv) csv.addEventListener('click', () => downloadCsv(`gutter-gussie-applications-${status}.csv`, [
      ['Reference', 'Status', 'Received', 'Name', 'Email', 'Phone', 'Street', 'Address line 2', 'City', 'State', 'ZIP', 'Club / association',
        'League or tournament', 'Secretary / director', 'Score date', 'Score type', 'Score', 'Proof', 'Proof checked', 'Fee received', 'GG#'],
      ...list.map((a) => [a.ref, a.status, a.submitted_at ? new Date(a.submitted_at).toISOString().slice(0, 10) : '', a.full_name, a.email, a.phone, a.street,
        a.address_line2, a.city, a.state, a.zip, a.association, a.event_name, a.director, a.score_date, a.score_type, a.score,
        a.proof_method === 'mail' ? 'By mail' : `${a.files} file(s)`, a.proof_ok ? 'Yes' : 'No', a.fee_paid ? 'Yes' : 'No', a.gg_number ?? '']),
    ]));
  }

  // best guess at the club from what they typed ("Boise WBA" → nothing; "Twin Falls" → Twin Falls)
  function guessClub(text) {
    const t = String(text || '').toLowerCase();
    let best = null;
    for (const c of clubsCache) {
      const name = c.name.toLowerCase().replace(/\s+(co\.|county)$/, '');
      if (name.length > 2 && t.includes(name) && (!best || name.length > best.len)) best = { id: c.id, len: name.length };
    }
    return best ? best.id : '';
  }

  async function application(id) {
    setNav('applications');
    const d = await api(`applications/${id}`);
    const a = d.application;
    const open = a.status !== 'approved';
    const words = a.full_name.trim().split(/\s+/);
    const rows = (pairs) => `<div class="person" style="border:0;padding:0;background:none"><dl class="wide-dl">${pairs.filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl></div>`;
    app.innerHTML = `
      <div class="pagehead">
        <div class="title"><a class="crumb" href="#/applications">← Applications</a><h1>${esc(a.full_name)}</h1><span class="gg">${esc(a.ref)}</span>${appTag(a.status)}</div>
        <div class="row need-edit">
          ${a.status === 'new' ? '<button type="button" class="danger small" id="decline">Decline</button>' : ''}
          ${a.status === 'declined' ? '<button type="button" class="ghost small" id="reopen">Move back to New</button>' : ''}
          ${can('people') ? '<button type="button" class="danger small" id="delapp" title="Remove the application and its proof files">Delete</button>' : ''}
        </div>
      </div>
      ${a.status === 'approved' && d.bowler ? `<div class="note green">Approved by ${esc(a.decided_by)}${a.decided_at ? ` on ${esc(fmtDay(Date.parse(a.decided_at)))}` : ''}. Bowler record: <a href="#/bowler/${d.bowler.id}"><b>${esc(fullName(d.bowler))}</b>${d.bowler.gg_number ? ` #${esc(d.bowler.gg_number)}` : ''}</a></div>` : ''}
      ${a.status === 'declined' ? `<div class="note red">Declined by ${esc(a.decided_by)}${a.decided_at ? ` on ${esc(fmtDay(Date.parse(a.decided_at)))}` : ''}.</div>` : ''}
      <div class="facts">
        <div class="big"><span>Qualifying score</span><b>${a.score}</b> <span class="tag">${esc(a.score_type)}</span></div>
        <div><span>Score date</span><b>${esc(fmtYmd(a.score_date))}</b></div>
        <div><span>Received</span><b>${esc(fmtDay(a.submitted_at))}</b></div>
        <div><span>Proof</span><b>${a.proof_method === 'mail' ? 'By mail' : `${d.files.length} file${d.files.length === 1 ? '' : 's'}`}</b></div>
      </div>
      <div class="split">
        <div>
          <div class="card"><h3 style="margin-bottom:8px">Applicant</h3>${rows([
            ['Email', `<a href="mailto:${esc(a.email)}">${esc(a.email)}</a>`], ['Phone', `<a href="tel:${esc(a.phone.replace(/\D/g, ''))}">${esc(a.phone)}</a>`],
            ['Mailing address', esc([a.street, a.address_line2, `${a.city}, ${a.state} ${a.zip}`].filter(Boolean).join('\n')).replace(/\n/g, '<br>')],
            ['Club / association', esc(a.association)]])}</div>
          <div class="card"><h3 style="margin-bottom:8px">Qualifying score</h3>${rows([
            ['League or tournament', esc(a.event_name)], ['Secretary / director', esc(a.director)], ['Date', esc(fmtYmd(a.score_date))],
            ['Score', `${a.score} scratch ${esc(a.score_type)}`]])}</div>
        </div>
        <div>
          <div class="card"><h3 style="margin-bottom:8px">Proof &amp; fee</h3>
            ${a.proof_method === 'mail' ? '<p class="small">They chose to <b>mail</b> a hard copy of their recap or standing sheet with the $20 fee.</p>'
              : `<ul class="files">${d.files.map((f) => `<li><span class="fname" title="${esc(f.name)}">📄 ${esc(f.name)}</span><span class="small muted">${sizeText(f.size)}</span>
                  <a class="btn ghost small" href="/api/applications/files/${f.id}" target="_blank" rel="noopener">View</a>
                  <a class="btn ghost small" href="/api/applications/files/${f.id}?download=1">Download</a></li>`).join('') || '<li class="muted">No files.</li>'}</ul>`}
            <div class="checks">
              <label class="check"><input type="checkbox" id="proof_ok"${a.proof_ok ? ' checked' : ''}> Proof checked</label>
              <label class="check"><input type="checkbox" id="fee_paid"${a.fee_paid ? ' checked' : ''}> $20 fee received</label>
            </div>
            <div class="field" style="margin-top:8px"><label for="notes">Notes for the club</label><textarea id="notes" rows="2">${esc(a.notes)}</textarea></div>
            <div class="row need-edit" style="margin-top:8px"><button type="button" class="ghost small" id="savenotes">Save notes</button></div>
          </div>
          ${open ? `<div class="card need-edit" id="approvebox"><h3 style="margin-bottom:8px">Approve membership</h3>
            ${d.matches.length ? `<p class="small muted" style="margin-bottom:6px">Already in the records? (a returning member, or someone entered by hand)</p>
              ${d.matches.map((m) => `<label class="choice"><input type="radio" name="target" value="${m.id}"><span><b>${esc(fullName(m))}</b>${m.gg_number ? ` #${esc(m.gg_number)}` : ''}
                <span class="small muted">· ${esc(m.club || 'no club')}${m.qualified_date ? ` · qualified ${esc(m.qualified_date)}` : ''}${m.status ? ` · ${esc(m.status)}` : ''}${m.email && m.email.toLowerCase() === a.email.toLowerCase() ? ' · <b>same email</b>' : ''}</span>
                ${m.why ? `<span class="small muted" style="display:block">${esc(m.why)}</span>` : ''}
                <a href="#/bowler/${m.id}" target="_blank" rel="noopener" class="small">open</a></span></label>`).join('')}` : ''}
            <label class="choice on"><input type="radio" name="target" value="new" checked><span><b>Make a new bowler record</b></span></label>
            <div id="newrec" class="grid two-col" style="margin:8px 0">
              <div class="field"><label for="n-first">First name</label><input id="n-first" value="${esc(words.length > 1 ? words.slice(0, -1).join(' ') : words[0])}"></div>
              <div class="field"><label for="n-last">Last name</label><input id="n-last" value="${esc(words.length > 1 ? words[words.length - 1] : '')}"></div>
              <div class="field"><label for="n-gg">Gutter Gussie #</label><input id="n-gg" type="number" value="${d.next_gg}"></div>
              <div class="field"><label for="n-club">Club</label><select id="n-club">${clubOptions(guessClub(a.association + ' ' + a.city), '— Choose —')}</select></div>
              <div class="field"><label for="n-qual">Qualified</label><input id="n-qual" value="${esc(a.score_date)}" placeholder="YYYY-MM-DD"></div>
            </div>
            <p class="small muted">The record gets their address, phone, email and qualifying score from the application. #${d.next_gg} is the next unused GG#.</p>
            <button type="button" id="approve" class="approve">Approve application</button>
          </div>` : ''}
        </div>
      </div>
      <div class="card"><h3 style="margin-bottom:8px">History</h3>${feedHtml(d.history, 'Nothing yet.')}</div>`;

    const save = async (body, msg) => {
      try { await api(`applications/${id}`, { method: 'PUT', body }); toast(msg); refreshAppCount(true); render(); } catch (err) { toast(err.message, true); }
    };
    if (can('edit')) {
      $('#proof_ok').addEventListener('change', (e) => save({ proof_ok: e.target.checked }, e.target.checked ? 'Proof marked as checked' : 'Unmarked'));
      $('#fee_paid').addEventListener('change', (e) => save({ fee_paid: e.target.checked }, e.target.checked ? 'Fee marked as received' : 'Unmarked'));
      $('#savenotes').addEventListener('click', () => save({ notes: $('#notes').value }, 'Notes saved'));
    }
    const dec = $('#decline');
    if (dec) dec.addEventListener('click', () => { if (confirm(`Decline ${a.full_name}'s application?\n\nYou can move it back to New later.`)) save({ status: 'declined' }, 'Declined'); });
    const reo = $('#reopen');
    if (reo) reo.addEventListener('click', () => save({ status: 'new' }, 'Moved back to New'));
    const del = $('#delapp');
    if (del) del.addEventListener('click', async () => {
      if (!confirm(`Delete ${a.full_name}'s application ${a.ref} and its proof files?\n\nThis can't be undone. A bowler record made from it is kept.`)) return;
      try { await api(`applications/${id}`, { method: 'DELETE' }); toast('Application deleted'); refreshAppCount(true); location.hash = '#/applications'; } catch (err) { toast(err.message, true); }
    });
    const box = $('#approvebox');
    if (box) {
      const sync = () => {
        const v = box.querySelector('input[name=target]:checked').value;
        $('#newrec').hidden = v !== 'new';
        box.querySelectorAll('.choice').forEach((c) => c.classList.toggle('on', c.querySelector('input').checked));
        $('#approve').textContent = v === 'new' ? 'Approve and make the bowler record' : 'Approve and add to this record';
      };
      box.querySelectorAll('input[name=target]').forEach((r) => r.addEventListener('change', sync));
      sync();
      $('#approve').addEventListener('click', async () => {
        const v = box.querySelector('input[name=target]:checked').value;
        const missing = [!a.proof_ok && 'proof checked', !a.fee_paid && 'fee received'].filter(Boolean);
        if (missing.length && !confirm(`This application isn’t marked ${missing.join(' or ')} yet. Approve anyway?`)) return;
        const body = v === 'new'
          ? { first_name: $('#n-first').value, last_name: $('#n-last').value, gg_number: $('#n-gg').value, club_id: $('#n-club').value, qualified_date: $('#n-qual').value }
          : { bowler_id: Number(v) };
        if (v === 'new' && !body.club_id && !confirm('No club chosen. Approve without a club?')) return;
        $('#approve').disabled = true;
        try {
          const res = await api(`applications/${id}/approve`, { method: 'POST', body });
          toast(`Approved: ${fullName(res.bowler)}${res.bowler.gg_number ? ` #${res.bowler.gg_number}` : ''}`);
          refreshAppCount(true);
          render();
        } catch (err) { toast(err.message, true); $('#approve').disabled = false; }
      });
    }
  }

  // ---------- records hub ----------
  async function recordsHub() {
    setNav('records');
    const cards = [
      ['#/bars', 'Year bars', 'Who’s owed a bar, who’ll earn one at the next tournament, and bars handed out.'],
      ['#/honors', 'Honors & awards', 'Hall of Fame, champions, high games and series, on each member’s record.'],
      ['#/games200', '200 games', 'Every 200 game on record, by year and by member. Managers load the old 200-game lists here.'],
      ['#/needs', 'Needs data', 'Old entries waiting on a person: unknown years, unclear entries, names that didn’t match.'],
      ['#/lists', 'Mailing lists', 'Pick who to reach, then download a spreadsheet, print mailing labels or copy emails.'],
      ['#/memoriam', 'In memoriam', 'Members who have passed, by year, ready for the program or the annual meeting.'],
      ['#/report', 'Annual report', 'One printable page per tournament year: turnout, new members, bars, honors.'],
      ['#/averages', '27-game averages', 'Everyone’s average for tournament entry, with a CSV download.'],
      ['#/clubs', 'Clubs & regions', 'The local clubs and which region (Eastern, Central, Western) each is in.'],
    ];
    app.innerHTML = `<div class="pagehead"><div class="title"><h1>Club records</h1></div></div>${DISCLAIMER}
      <div class="queues">${cards.map(([href, t, d]) => `<a class="card queue" href="${href}" style="text-decoration:none;color:inherit">
        <h2 style="margin-bottom:6px">${t}</h2><p class="small muted">${d}</p><span class="btn small ghost">Open</span></a>`).join('')}</div>`;
  }
  const printBtn = '<button type="button" class="ghost small" onclick="window.print()">Print</button>';

  // ---------- clubs & regions ----------
  async function clubsPage() {
    setNav('records');
    const list = await getClubs(true);
    const unset = list.filter((c) => !c.region).length;
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>Clubs &amp; regions</h1><span class="muted small">${list.length} clubs${unset ? ` · ${unset} without a region` : ''}</span></div></div>
      ${unset ? '<div class="note">Regions were filled in from where each club is. Please check them, and set the clubs left blank.</div>' : ''}
      <div class="table-wrap scroll"><table><thead><tr><th>Club</th><th>Region</th><th class="num">Members on record</th><th class="num">Bowled in the last 5 years</th></tr></thead><tbody>
        ${list.map((c) => `<tr data-c="${c.id}"><td><a href="#/bowlers?club=${c.id}">${esc(c.name)}</a></td>
          <td><select class="reg" aria-label="Region for ${esc(c.name)}" style="width:auto">${regionOptions(c.region, '— Not set —')}</select></td>
          <td class="num">${fmtNum(c.bowlers)}</td><td class="num">${fmtNum(c.recent)}</td></tr>`).join('')}
      </tbody></table></div>`;
    $$('select.reg').forEach((sel) => sel.addEventListener('change', async () => {
      const id = sel.closest('tr').dataset.c;
      try { await api(`clubs/${id}`, { method: 'PUT', body: { region: sel.value } }); toast('Region saved'); clubsCache = null; } catch (err) { toast(err.message, true); }
    }));
  }

  // ---------- year bars ----------
  async function barsPage(query) {
    setNav('records');
    const region = query.get('region') || '', club = query.get('club') || '';
    const d = await api(`bars?region=${encodeURIComponent(region)}&club=${encodeURIComponent(club)}`);
    const cfg = d.settings;
    const owedN = d.due.filter((x) => x.owed).length;
    const tabs = [
      { key: 'due', label: 'Owed now', n: d.due.length, warn: d.due.length > 0 },
      { key: 'upcoming', label: `Coming up in ${d.next_year}`, n: d.upcoming.length },
      { key: 'given', label: 'Handed out', n: d.given.length || '' },
      { key: 'settings', label: 'How bars work' },
    ];
    const row = (x, check) => `<tr>${check ? `<td><input type="checkbox" class="pick" data-b="${x.id}" data-m="${x.milestone}" aria-label="Select ${esc(x.name)}"></td>` : ''}
      <td><b>${x.milestone}-year</b></td><td><a href="#/bowler/${x.id}">${esc(x.name)}</a> <span class="small muted">#${esc(x.gg_number ?? '?')}</span></td>
      <td class="hide-sm">${esc(x.club || '')}</td><td class="hide-sm">${esc(x.region || '')}</td><td class="num">${x.years_bowled}</td>`;
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>Year bars</h1>
        <span class="muted small">Bars at ${cfg.milestones.join(', ')} years bowled</span></div>${printBtn}</div>
      <div class="toolbar"><select id="breg" aria-label="Region">${regionOptions(region, 'All regions')}</select>
        <select id="bclub" aria-label="Club">${clubOptions(club, 'All clubs')}</select></div>
      ${tabsHtml('bars', tabs, 'due')}
      ${panel('bars', 'due', d.due.length ? `
        <div class="toolbar need-edit"><label class="check" style="margin:0"><input type="checkbox" id="all"> Select all</label>
          <span class="small">Mark selected as handed out in</span><input id="gyear" type="number" value="${d.next_year}" style="width:90px;flex:none">
          <button type="button" class="small" id="give">Mark given</button><span class="count" id="selcount"></span></div>
        <div class="table-wrap scroll"><table><thead><tr><th class="need-edit"></th><th>Bar</th><th>Bowler</th><th class="hide-sm">Club</th><th class="hide-sm">Region</th><th class="num">Years</th><th>Why</th></tr></thead><tbody>
          ${d.due.map((x) => `${row(x, can('edit'))}<td class="small">${x.owed ? '<span class="tag gold">Marked owed</span>' : `Reached in ${x.reached}`}</td></tr>`).join('')}
        </tbody></table></div>
        <p class="small muted">Bars reached at the ${cfg.tracked_from} tournament or later that haven’t been marked as handed out${owedN ? `, plus ${owedN} marked as owed on members’ records` : ''}.</p>`
        : `<div class="card muted">No bars owed. Bars reached at the ${cfg.tracked_from} tournament or later show up here until they’re marked as handed out.</div>`)}
      ${panel('bars', 'upcoming', d.upcoming.length ? `
        <div class="toolbar"><span class="small muted">If they bowl in ${d.next_year}, they reach their next bar. Bowled in the last 3 tournaments first.</span>
          <button type="button" class="ghost small" id="upcsv" style="margin-left:auto">Download CSV</button></div>
        <div class="table-wrap scroll"><table><thead><tr><th>Bar</th><th>Bowler</th><th class="hide-sm">Club</th><th class="hide-sm">Region</th><th class="num">Years now</th><th class="num">Last bowled</th></tr></thead><tbody>
          ${d.upcoming.map((x) => `${row(x, false)}<td class="num">${x.last_year ?? ''}${x.recent ? '' : ' <span class="small muted">(not recently)</span>'}</td></tr>`).join('')}
        </tbody></table></div>` : `<div class="card muted">No one is one year away from a bar.</div>`)}
      ${panel('bars', 'given', d.given.length ? `<div class="table-wrap scroll"><table><thead><tr><th>Year given</th><th>Bar</th><th>Bowler</th><th>Recorded by</th></tr></thead><tbody>
          ${d.given.map((g) => `<tr><td>${g.year}</td><td>${g.milestone}-year</td><td><a href="#/bowler/${g.bowler_id}">${esc(g.first_name)} ${esc(g.last_name)}</a> <span class="small muted">#${esc(g.gg_number ?? '?')}</span></td><td class="small muted">${esc(g.created_by)}</td></tr>`).join('')}
        </tbody></table></div>` : '<div class="card muted">No bars recorded as handed out yet.</div>')}
      ${panel('bars', 'settings', `<div class="card">
        <p class="small">A bar is earned each time a member reaches one of these counts of state tournaments bowled. The year she reached it is her 5th, 10th, … year bowled.
        Bars reached <b>before ${cfg.tracked_from}</b> are assumed to have been handed out, since there’s no record of them. If someone was missed, open her record → Honors and mark that bar as owed.</p>
        <form id="bset" class="grid two-col" style="max-width:520px;margin-top:10px">
          <div class="field"><label for="ms">Bars at (years bowled)</label><input id="ms" value="${esc(cfg.milestones.join(', '))}"></div>
          <div class="field"><label for="tf">Track bars from the tournament in</label><input id="tf" type="number" value="${cfg.tracked_from}"></div>
          <div class="need-edit"><button>Save</button></div>
        </form></div>`)}`;
    wireTabs('bars');
    const go = () => { location.hash = `#/bars?region=${encodeURIComponent($('#breg').value)}&club=${encodeURIComponent($('#bclub').value)}`; };
    $('#breg').addEventListener('change', go);
    $('#bclub').addEventListener('change', go);
    const upcsv = $('#upcsv');
    if (upcsv) upcsv.addEventListener('click', () => downloadCsv(`gutter-gussie-bars-${d.next_year}.csv`,
      [['Bar', 'GG#', 'Name', 'Club', 'Region', 'Years bowled now', 'Last bowled'], ...d.upcoming.map((x) => [`${x.milestone}-year`, x.gg_number, x.name, x.club, x.region, x.years_bowled, x.last_year])]));
    $('#bset').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await api('settings', { method: 'PUT', body: { milestones: $('#ms').value, tracked_from: $('#tf').value } }); toast('Saved'); render(); } catch (err) { toast(err.message, true); }
    });
    const picks = () => $$('input.pick:checked');
    const upd = () => { const n = picks().length; const el = $('#selcount'); if (el) el.textContent = n ? `${n} selected` : ''; };
    $$('input.pick').forEach((c) => c.addEventListener('change', upd));
    const all = $('#all');
    if (all) all.addEventListener('change', () => { $$('input.pick').forEach((c) => { c.checked = all.checked; }); upd(); });
    const give = $('#give');
    if (give) give.addEventListener('click', async () => {
      const items = picks().map((c) => ({ bowler_id: Number(c.dataset.b), milestone: Number(c.dataset.m) }));
      if (!items.length) return toast('Select the bars that were handed out', true);
      try { await api('bars/give', { method: 'POST', body: { year: $('#gyear').value, items } }); toast(`${items.length} bar${items.length === 1 ? '' : 's'} marked as given`); render(); } catch (err) { toast(err.message, true); }
    });
  }

  // ---------- honors ----------
  const HONOR_LABEL = { hall_of_fame: 'Hall of Fame', champion: 'Champion', series: 'High series', other: 'Other', bar: 'Year bar' };
  const honorWho = (h) => (h.bowler_id ? `<a href="#/bowler/${h.bowler_id}">${esc(h.first_name)} ${esc(h.last_name)}</a>${h.gg_number ? ` <span class="small muted">#${esc(h.gg_number)}</span>` : ''}`
    : `${esc(h.name)} <span class="tag gold" title="Not linked to a member record yet">not linked</span>`);

  // a little bowler finder used in forms: returns { input html, wire(fn) }
  function bowlerPicker(id, current) {
    return {
      html: `<div class="field" style="position:relative"><label for="${id}">Bowler</label><input id="${id}" autocomplete="off" placeholder="Search name or GG#" value="${esc(current || '')}">
        <div id="${id}-res" class="card" style="position:absolute;z-index:30;left:0;right:0;top:100%;padding:6px;margin:2px 0 0" hidden></div><input type="hidden" id="${id}-val"></div>`,
      wire(onPick) {
        const inp = $(`#${id}`), res = $(`#${id}-res`), val = $(`#${id}-val`);
        let timer;
        inp.addEventListener('input', () => {
          val.value = '';
          clearTimeout(timer);
          const q = inp.value.trim();
          if (q.length < 2) { res.hidden = true; return; }
          timer = setTimeout(async () => {
            const r = await api(`bowlers?q=${encodeURIComponent(q)}`);
            res.innerHTML = r.bowlers.slice(0, 8).map((b) => `<button type="button" class="ghost small" style="display:block;width:100%;text-align:left;border:0;margin-bottom:2px" data-b="${b.id}">${esc(fullName(b))} <span class="muted">#${esc(b.gg_number ?? '?')} · ${esc(b.club || '')}</span></button>`).join('') || '<span class="small muted">No match. Leave it as a typed name.</span>';
            res.hidden = false;
            res.querySelectorAll('[data-b]').forEach((btn) => btn.addEventListener('click', () => {
              const b = r.bowlers.find((x) => String(x.id) === btn.dataset.b);
              val.value = b.id; inp.value = fullName(b); res.hidden = true;
              if (onPick) onPick(b);
            }));
          }, 300);
        });
      },
      value: () => ({ bowler_id: Number($(`#${id}-val`).value) || null, name: $(`#${id}`).value.trim() }),
    };
  }

  function honorForm(h = {}, fixedBowler) {
    const picker = fixedBowler ? null : bowlerPicker('hb', h.bowler_id ? `${h.first_name} ${h.last_name}` : h.name);
    return {
      picker,
      html: `<form id="hf" class="card" autocomplete="off">
        <div class="spread" style="margin-bottom:8px"><h3>${h.id ? 'Edit honor' : 'Add an honor'}</h3><button type="button" class="ghost small" id="hcancel">Cancel</button></div>
        <div class="grid">
          ${picker ? `<div class="span2">${picker.html}</div>` : ''}
          <div class="field"><label for="hk">Kind</label><select id="hk">${Object.entries(HONOR_LABEL).filter(([k]) => k !== 'bar').map(([k, v]) => `<option value="${k}"${k === (h.kind || 'hall_of_fame') ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
          <div class="field"><label for="hy">Year</label><input id="hy" type="number" value="${esc(h.year ?? new Date().getFullYear())}"></div>
          <div class="field span2"><label for="ht">Title</label><input id="ht" value="${esc(h.title || '')}" placeholder="e.g. Singles, Division 1 · or · Hall of Fame inductee"></div>
          <div class="field"><label for="hs">Score</label><input id="hs" type="number" value="${esc(h.score ?? '')}"></div>
          <div class="field"><label for="hd">Date</label><input id="hd" value="${esc(h.on_date || '')}" placeholder="YYYY-MM-DD"></div>
          <div class="field span2"><label for="hx">Details</label><input id="hx" value="${esc(h.detail || '')}" placeholder="e.g. league and center, or partners"></div>
        </div>
        <div class="row" style="margin-top:10px"><button>${h.id ? 'Save' : 'Add honor'}</button>${h.id ? '<button type="button" class="danger small" id="hdel">Remove this honor</button>' : ''}</div>
      </form>`,
      read: (bowlerId) => ({
        ...(fixedBowler ? { bowler_id: bowlerId } : picker.value()),
        kind: $('#hk').value, year: $('#hy').value, title: $('#ht').value, score: $('#hs').value, on_date: $('#hd').value, detail: $('#hx').value,
      }),
    };
  }

  async function honorsPage(query) {
    setNav('records');
    const kind = query.get('kind') || '', q = query.get('q') || '', unlinked = query.get('unlinked') === '1', check = query.get('check') === '1';
    const d = await api(`honors?kind=${kind}&q=${encodeURIComponent(q)}${unlinked ? '&unlinked=1' : ''}${check ? '&check=1' : ''}`);
    const cnt = Object.fromEntries(d.counts.map((c) => [c.kind, c]));
    const totalUnlinked = d.counts.reduce((s2, c) => s2 + (c.unlinked || 0), 0);
    const totalCheck = d.counts.reduce((s2, c) => s2 + (c.to_check || 0), 0);
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>Honors &amp; awards</h1></div>
        <div class="row"><button type="button" class="ghost small" id="hcsv">Download CSV</button><button type="button" class="need-edit" id="hadd">+ Add an honor</button></div></div>
      ${can('people') && !cnt.hall_of_fame && !cnt.champion ? `<div class="note">The Hall of Fame and past champions are typed into the public website. <button type="button" class="small" id="himport">Import them here</button>
        <span class="small">Each is linked to the member’s record when the name clearly fits one person (nicknames, maiden names, club and year all count). Close spellings are linked but marked “check”; the rest are marked “not linked” for you to link.</span></div>` : ''}
      <div id="hbox"></div>
      <div class="tabs" role="tablist">${[['', 'All'], ['hall_of_fame', 'Hall of Fame'], ['champion', 'Champions'], ['series', 'High series'], ['other', 'Other']]
        .map(([k, l]) => `<button type="button" role="tab" data-k="${k}" aria-selected="${k === kind}">${l}${k && cnt[k] ? ` <span class="n">${fmtNum(cnt[k].n)}</span>` : ''}</button>`).join('')}</div>
      <div class="toolbar"><input id="hq" type="search" value="${esc(q)}" placeholder="Search name, title or details" aria-label="Search honors">
        ${totalUnlinked ? `<label class="check nowrap" style="margin:0;flex:none"><input type="checkbox" id="hun"${unlinked ? ' checked' : ''}> Only not linked to a member (${totalUnlinked})</label>` : ''}
        ${totalCheck ? `<label class="check nowrap" style="margin:0;flex:none"><input type="checkbox" id="hchk"${check ? ' checked' : ''}> Only matches to check (${totalCheck})</label>` : ''}
        <span class="count">${d.honors.length} shown</span></div>
      ${d.honors.length ? `<div class="table-wrap scroll"><table><thead><tr><th>Year</th><th>Honor</th><th>Member</th><th class="hide-sm">Details</th><th class="num">Score</th><th class="need-edit"></th></tr></thead><tbody>
        ${d.honors.map((h) => `<tr data-h="${h.id}"><td>${h.year ?? ''}</td><td><span class="tag ${h.kind === 'hall_of_fame' ? 'gold' : h.kind === 'champion' ? 'green' : ''}">${esc(HONOR_LABEL[h.kind] || h.kind)}</span> ${esc(h.title)}</td>
          <td>${honorWho(h)}${h.match_note ? `<div class="small"><span class="tag gold">Check</span> <span class="muted">${esc(h.match_note)}</span></div>` : ''}</td><td class="hide-sm small">${esc(h.detail)}${h.on_date ? ` <span class="muted">${esc(h.on_date)}</span>` : ''}</td><td class="num">${h.score ?? ''}</td>
          <td class="need-edit"><button type="button" class="ghost small hedit">${h.bowler_id ? 'Edit' : 'Link / edit'}</button></td></tr>`).join('')}
      </tbody></table></div>` : `<div class="card muted">${q || kind ? 'Nothing matches.' : 'No honors recorded yet. Use “Add an honor”.'}</div>`}`;
    const go = (k = kind, qq = $('#hq').value.trim(), un = $('#hun') ? $('#hun').checked : false, ck = $('#hchk') ? $('#hchk').checked : false) => {
      location.hash = `#/honors?kind=${k}${qq ? `&q=${encodeURIComponent(qq)}` : ''}${un ? '&unlinked=1' : ''}${ck ? '&check=1' : ''}`;
    };
    $$('[data-k]').forEach((b) => b.addEventListener('click', () => go(b.dataset.k)));
    let t; $('#hq').addEventListener('input', () => { clearTimeout(t); t = setTimeout(() => go(), 500); });
    if (q) { const el = $('#hq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
    if ($('#hun')) $('#hun').addEventListener('change', () => go());
    if ($('#hchk')) $('#hchk').addEventListener('change', () => go());
    $('#hcsv').addEventListener('click', () => downloadCsv('gutter-gussie-honors.csv', [['Year', 'Kind', 'Title', 'Member', 'GG#', 'Club', 'Score', 'Date', 'Details'],
      ...d.honors.map((h) => [h.year, HONOR_LABEL[h.kind], h.title, h.bowler_id ? `${h.first_name} ${h.last_name}` : h.name, h.gg_number, h.club, h.score, h.on_date, h.detail])]));
    const open = (h) => {
      const f = honorForm(h);
      $('#hbox').innerHTML = f.html;
      f.picker.wire();
      if (h.bowler_id) $('#hb-val').value = h.bowler_id;
      $('#hcancel').addEventListener('click', () => { $('#hbox').innerHTML = ''; });
      $('#hf').addEventListener('submit', async (e) => {
        e.preventDefault();
        try { const res = await api(h.id ? `honors/${h.id}` : 'honors', { method: h.id ? 'PUT' : 'POST', body: f.read() }); toast('Saved'); await offerPrevious(res); render(); } catch (err) { toast(err.message, true); }
      });
      const del = $('#hdel');
      if (del) del.addEventListener('click', async () => { if (!confirm('Remove this honor?')) return; try { await api(`honors/${h.id}`, { method: 'DELETE' }); toast('Removed'); render(); } catch (err) { toast(err.message, true); } });
      window.scrollTo(0, 0);
      $('#hb').focus();
    };
    $('#hadd').addEventListener('click', () => open({}));
    const imp = $('#himport');
    if (imp) imp.addEventListener('click', async () => {
      imp.disabled = true;
      try {
        const r = await api('honors/import', { method: 'POST', body: {} });
        toast(`Imported ${r.imported}: ${r.linked} linked${r.to_check ? ` (${r.to_check} to check)` : ''}, ${r.unlinked} to link`);
        location.hash = r.to_check ? '#/honors?check=1' : r.unlinked ? '#/honors?unlinked=1' : '#/honors';
        render();
      } catch (err) { toast(err.message, true); imp.disabled = false; }
    });
    $$('.hedit').forEach((b) => b.addEventListener('click', () => open(d.honors.find((h) => String(h.id) === b.closest('tr').dataset.h))));
  }

  // bowler page → Honors tab
  function bowlerHonorsHtml(data) {
    const bars = data.bars;
    const labels = { given: (b) => `<span class="tag green">Given ${b.given_year}</span>`, owed: () => '<span class="tag gold">Owed</span>',
      due: () => '<span class="tag red">Owed (not marked given)</span>', assumed: () => '<span class="small muted">Before the portal tracked bars</span>' };
    const others = data.honors.filter((h) => h.kind !== 'bar');
    return `<div class="split">
      <div class="card"><h3 style="margin-bottom:8px">Year bars <span class="muted small">${bars.count} years bowled</span></h3>
        ${bars.list.length ? `<table><tbody>${bars.list.map((b) => `<tr data-m="${b.milestone}"><td><b>${b.milestone}-year</b></td><td class="small">${b.reached ? `Reached ${b.reached}` : b.status === 'assumed' ? 'Reached before the records' : ''}</td>
          <td>${labels[b.status](b)}</td><td class="need-edit" style="white-space:nowrap">
            ${b.status !== 'given' ? `<button type="button" class="ghost small bgive">Mark given…</button>` : ''}
            ${b.status === 'assumed' ? '<button type="button" class="ghost small bowe">Never got it</button>' : ''}
            ${b.honor_id ? `<button type="button" class="ghost small bclear" data-h="${b.honor_id}" title="Remove this record">×</button>` : ''}</td></tr>`).join('')}</tbody></table>`
          : '<p class="small muted">No bars yet.</p>'}
        <p class="small muted" style="margin-top:8px">${bars.next ? `Next: <b>${bars.next}-year bar</b> in ${bars.next_in} more tournament${bars.next_in === 1 ? '' : 's'}.` : ''}</p></div>
      <div class="card"><div class="spread" style="margin-bottom:8px"><h3>Honors</h3><button type="button" class="ghost small need-edit" id="bhadd">+ Add</button></div>
        <div id="bhbox"></div>
        ${others.length ? `<ul class="files">${others.map((h) => `<li data-h="${h.id}"><span class="fname"><span class="tag ${h.kind === 'hall_of_fame' ? 'gold' : h.kind === 'champion' ? 'green' : ''}">${esc(HONOR_LABEL[h.kind])}</span>
          ${esc(h.title)}${h.score != null ? ` · <b>${h.score}</b>` : ''} <span class="muted small">${h.year ?? ''}${h.detail ? ` · ${esc(h.detail)}` : ''}</span></span>
          <button type="button" class="ghost small need-edit bhedit">Edit</button></li>`).join('')}</ul>` : '<p class="small muted">No honors recorded.</p>'}
      </div></div>`;
  }
  function wireBowlerHonors(id, data) {
    const box = $('#honorsbox');
    if (!box) return;
    box.querySelectorAll('.bgive').forEach((btn) => btn.addEventListener('click', async () => {
      const m = Number(btn.closest('tr').dataset.m);
      const y = prompt(`Year the ${m}-year bar was handed out:`, String(new Date().getFullYear()));
      if (!y) return;
      try { await api('bars/give', { method: 'POST', body: { year: y, items: [{ bowler_id: Number(id), milestone: m }] } }); toast('Bar marked as given'); render(); } catch (err) { toast(err.message, true); }
    }));
    box.querySelectorAll('.bowe').forEach((btn) => btn.addEventListener('click', async () => {
      const m = Number(btn.closest('tr').dataset.m);
      try { await api('bars/owe', { method: 'POST', body: { bowler_id: Number(id), milestone: m } }); toast(`${m}-year bar marked as owed`); render(); } catch (err) { toast(err.message, true); }
    }));
    box.querySelectorAll('.bclear').forEach((btn) => btn.addEventListener('click', async () => {
      if (!confirm('Remove this bar record?')) return;
      try { await api(`honors/${btn.dataset.h}`, { method: 'DELETE' }); render(); } catch (err) { toast(err.message, true); }
    }));
    const openForm = (h) => {
      const f = honorForm(h, true);
      $('#bhbox').innerHTML = f.html;
      $('#hcancel').addEventListener('click', () => { $('#bhbox').innerHTML = ''; });
      $('#hf').addEventListener('submit', async (e) => {
        e.preventDefault();
        try { const res = await api(h.id ? `honors/${h.id}` : 'honors', { method: h.id ? 'PUT' : 'POST', body: f.read(Number(id)) }); toast('Saved'); await offerPrevious(res); render(); } catch (err) { toast(err.message, true); }
      });
      const del = $('#hdel');
      if (del) del.addEventListener('click', async () => { if (!confirm('Remove this honor?')) return; try { await api(`honors/${h.id}`, { method: 'DELETE' }); render(); } catch (err) { toast(err.message, true); } });
    };
    const add = $('#bhadd');
    if (add) add.addEventListener('click', () => openForm({}));
    box.querySelectorAll('.bhedit').forEach((btn) => btn.addEventListener('click', () => openForm(data.honors.find((h) => String(h.id) === btn.closest('li').dataset.h))));
  }

  // ---------- 200 games ----------
  const NEEDS_LABEL = { year_unknown: 'Year unknown', unclear_entry: 'Unclear entry', no_bowler: 'No bowler matched', check_match: 'Check the match' };
  const NEEDS_HELP = {
    year_unknown: 'A real 200 game, but the old list only says which span of years (e.g. 1972–1979). Enter the year when it’s found.',
    unclear_entry: 'The old list has something that isn’t a plain score. Read what was written, then enter the score or remove the entry.',
    no_bowler: 'No single bowler matched the name or GG# on the old list. Pick who it is.',
    check_match: 'Linked to a bowler, but the name on the old list is different (often a married or maiden name). Confirm it’s her or pick someone else.',
  };
  const g200When = (g) => (g.year ? String(g.year) : g.year_range ? `${esc(g.year_range)}, year unknown` : 'Year unknown');
  // what the old list said, shown only when it matters (the entry needs a person)
  const g200Raw = (g) => (g.needs_data && g.raw && String(g.raw) !== String(g.score) ? ` <span class="small muted">written “${esc(g.raw)}”</span>` : '');

  function bowler200Html(data) {
    const list = data.games200 || [];
    return `<div class="card">
      <div class="spread" style="margin-bottom:8px"><h3>200 games <span class="muted small">${data.bowler.games_200 || 0} counted</span></h3>
        <button type="button" class="ghost small need-edit" id="g2add">+ Add a 200 game</button></div>
      <div id="g2form"></div>
      ${list.length ? `<div class="table-wrap"><table><thead><tr><th>Year</th><th>Site</th><th class="num">Score</th><th>Notes</th><th></th></tr></thead><tbody>
        ${list.map((g) => `<tr data-g="${g.id}"><td>${g200When(g)}</td><td>${esc(g.site || '')}</td><td class="num"><b>${g.score ?? '—'}</b></td>
          <td class="small">${g.needs_data ? `<a class="tag red" href="#/needs?reason=${g.needs_data}">${esc(NEEDS_LABEL[g.needs_data])}</a> ` : ''}${esc(g.note || '')}${g200Raw(g)}
            <div class="muted">${esc(g.source || '')}</div></td>
          <td class="need-edit" style="white-space:nowrap"><button type="button" class="ghost small g2edit">Edit</button></td></tr>`).join('')}
        </tbody></table></div>` : '<p class="small muted">No 200 games on record.</p>'}
      <p class="small muted" style="margin-top:8px">Her 200-game count is the number of games here (an unclear entry isn’t counted until it’s read). Adding a game with a year also adds that year to her years bowled.</p>
    </div>`;
  }
  function g200FormHtml(g) {
    return `<form id="g2f" class="card" style="background:var(--paper, #faf8ff);margin-bottom:10px">
      ${g.needs_data ? `<div class="note"><b>${esc(NEEDS_LABEL[g.needs_data])}.</b> ${esc(NEEDS_HELP[g.needs_data])}${g.raw ? ` Old list: “${esc(g.raw)}”${g.list_name ? ` for ${esc(g.list_name)}` : ''}.` : ''}</div>` : ''}
      <div class="grid">
        <div class="field"><label for="g2y">Year</label><input id="g2y" name="year" type="number" value="${esc(g.year ?? '')}" placeholder="${esc(g.year_range || 'YYYY')}"></div>
        <div class="field"><label for="g2s">Score</label><input id="g2s" name="score" type="number" min="200" max="300" value="${esc(g.score ?? '')}"></div>
        <div class="field"><label for="g2site">Site</label><input id="g2site" name="site" value="${esc(g.year ? '' : g.site || '')}" placeholder="${esc(g.year ? g.site || 'From the year' : 'Only if the year is unknown')}"></div>
        <div class="field span2"><label for="g2n">Note</label><input id="g2n" name="note" value="${esc(g.note || '')}"></div>
      </div>
      <div class="row"><button>${g.id ? (g.needs_data ? 'Save &amp; mark settled' : 'Save') : 'Add game'}</button>
        ${g.id && g.needs_data ? '<button type="button" class="ghost" id="g2keep">Save, still needs data</button>' : ''}
        <button type="button" class="ghost" id="g2cancel">Cancel</button>
        ${g.id ? '<button type="button" class="ghost danger" id="g2del" style="margin-left:auto">Remove</button>' : ''}</div>
    </form>`;
  }
  function wireBowler200(id, data) {
    const box = $('#g200box');
    if (!box) return;
    const open = (g) => {
      $('#g2form').innerHTML = g200FormHtml(g);
      const read = () => { const f = $('#g2f'); return { bowler_id: Number(id), year: f.year.value, score: f.score.value, site: f.site.value, note: f.note.value }; };
      const save = async (settled) => {
        try {
          if (g.id) await offerPrevious(await api(`games200/${g.id}`, { method: 'PUT', body: { ...read(), settled } }));
          else await api('games200', { method: 'POST', body: read() });
          toast('Saved'); render();
        } catch (err) { toast(err.message, true); }
      };
      $('#g2f').addEventListener('submit', (e) => { e.preventDefault(); save(!!g.needs_data || !g.id ? true : false); });
      $('#g2cancel').addEventListener('click', () => { $('#g2form').innerHTML = ''; });
      const keep = $('#g2keep'); if (keep) keep.addEventListener('click', () => save(false));
      const del = $('#g2del');
      if (del) del.addEventListener('click', async () => {
        if (!confirm('Remove this 200 game from her record?')) return;
        try { await api(`games200/${g.id}`, { method: 'DELETE' }); toast('Removed'); render(); } catch (err) { toast(err.message, true); }
      });
      $('#g2y').focus();
    };
    const add = $('#g2add'); if (add) add.addEventListener('click', () => open({}));
    box.querySelectorAll('.g2edit').forEach((btn) => btn.addEventListener('click', () => open(data.games200.find((g) => String(g.id) === btn.closest('tr').dataset.g))));
  }

  async function games200Page() {
    setNav('records');
    const d = await api('games200');
    const t = d.totals || {};
    const needsBy = Object.fromEntries(d.needs.map((n) => [n.reason, n.n]));
    const needsTotal = d.needs.reduce((a, n) => a + n.n, 0);
    const maxN = Math.max(1, ...d.by_year.map((y) => y.games));
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>200 games</h1></div></div>
      ${DISCLAIMER}
      <div class="facts">
        <div class="big"><span>200 games on record</span><b>${fmtNum(t.counted || 0)}</b></div>
        <div><span>Members with one</span><b>${fmtNum(t.bowlers || 0)}</b></div>
        <div><span>High game</span><b>${t.high ?? '—'}</b></div>
        <div><span>300 games</span><b>${t.perfect || 0}</b></div>
        <div><span>Need data</span><b>${fmtNum(needsTotal)}</b>${needsTotal ? ' <a class="tag red" href="#/needs">Open</a>' : ''}</div>
      </div>
      ${can('people') ? `<div class="card" id="g2import">
        <h2 style="margin-bottom:6px">Load the old 200-game lists</h2>
        <p class="small muted">Choose <b>games200.json</b> (made by <code>tools/clean_200_games.py</code> from the Word lists and the 200 GAMES Master spreadsheet). You’ll see what matches before anything is saved, and loading the same file again adds nothing.</p>
        <div class="drop"><input type="file" id="g2file" accept=".json,application/json" aria-label="Choose games200.json"></div>
        <div id="g2prev"></div>
        ${d.last_import ? `<p class="small muted" style="margin-top:8px">Last import: ${esc(d.last_import.summary)} · ${esc(d.last_import.user_name)}, ${esc(d.last_import.at)} UTC</p>` : ''}
      </div>` : ''}
      <div class="split">
        <div class="card"><h3 style="margin-bottom:8px">By tournament year</h3>
          ${d.by_year.length ? `<div class="table-wrap scroll"><table><tbody>${d.by_year.map((y) => `<tr><td><a href="#/tournament/${y.year}">${y.year}</a></td><td class="small">${esc(y.site || '')}</td>
            <td style="width:40%"><span class="bar" style="display:block;height:8px;border-radius:4px;background:var(--purple, #7b2cbf);width:${Math.round((y.games / maxN) * 100)}%"></span></td><td class="num"><b>${y.games}</b></td></tr>`).join('')}</tbody></table></div>` : '<p class="small muted">None yet.</p>'}
          ${d.year_unknown_counted ? `<p class="small muted" style="margin-top:8px">Plus <b>${fmtNum(d.year_unknown_counted)}</b> games whose year isn’t known (the old 1972–1979 column). They count toward each member’s total and are listed under <a href="#/needs?reason=year_unknown">Needs data</a>.</p>` : ''}
        </div>
        <div class="card"><h3 style="margin-bottom:8px">Most 200 games</h3>
          ${d.top.length ? `<table><tbody>${d.top.map((b, i) => `<tr><td class="muted">${i + 1}</td><td><a href="#/bowler/${b.id}">${esc(b.first_name)} ${esc(b.last_name)}</a> <span class="small muted">#${esc(b.gg_number ?? '?')} · ${esc(b.club || '')}</span></td><td class="num"><b>${b.games_200}</b></td></tr>`).join('')}</tbody></table>` : '<p class="small muted">None yet.</p>'}
        </div>
      </div>`;
    const file = $('#g2file');
    if (!file) return;
    file.addEventListener('change', async () => {
      const box = $('#g2prev');
      const fl = file.files[0];
      if (!fl) return;
      let data;
      try { data = JSON.parse(await fl.text()); } catch { return toast('That file isn’t readable JSON.', true); }
      if (data.kind !== 'games200' || !Array.isArray(data.rows)) return toast('That doesn’t look like games200.json.', true);
      box.innerHTML = '<p class="muted small">Checking every row against the records…</p>';
      let p;
      try { p = await api('games200/import?dry=1', { method: 'POST', body: { rows: data.rows } }); } catch (err) { box.innerHTML = ''; return toast(err.message, true); }
      const sample = (k) => (p.samples[k] || []).map((x) => `${esc(x.name)}${x.gg ? ` #${x.gg}` : ''} · ${esc(x.year ?? '')} · “${esc(x.raw)}”`).join('<br>');
      box.innerHTML = `<div class="card" style="margin-top:10px">
        <h3>Ready to import</h3>
        <table style="margin:8px 0"><tbody>
          <tr><td>Rows in the file</td><td class="num"><b>${fmtNum(p.rows)}</b></td></tr>
          ${p.already ? `<tr><td>Already imported (skipped)</td><td class="num">${fmtNum(p.already)}</td></tr>` : ''}
          <tr><td>200 games</td><td class="num"><b>${fmtNum(p.games)}</b> for ${fmtNum(p.bowlers)} members</td></tr>
          <tr><td>Settled: matched, with a year and score</td><td class="num">${fmtNum(p.settled)}</td></tr>
          <tr><td>Years bowled it will add</td><td class="num">${fmtNum(p.new_years)}</td></tr>
          ${Object.keys(NEEDS_LABEL).map((k) => `<tr><td>Needs data: ${NEEDS_LABEL[k]}${p.needs[k] ? `<details><summary class="small muted">Examples</summary><p class="small">${sample(k)}</p></details>` : ''}</td><td class="num">${fmtNum(p.needs[k])}</td></tr>`).join('')}
        </tbody></table>
        <p class="small muted">Entries that need data are still imported, flagged, and listed under Needs data so none get missed. Only a score adds a year bowled; a zero on the old lists never does.</p>
        ${p.rows - p.already ? '<button type="button" id="g2go">Import</button>' : '<p><b>Everything in this file is already imported.</b></p>'}
        <div id="g2prog" hidden><div class="progress"><span></span></div><p class="muted small" id="g2msg"></p></div>
      </div>`;
      const go = $('#g2go');
      if (!go) return;
      go.addEventListener('click', async () => {
        go.disabled = true;
        $('#g2prog').hidden = false;
        const bar = $('#g2prog span'), msg = $('#g2msg');
        const size = 400;
        try {
          for (let i = 0; i < data.rows.length; i += size) {
            await api('games200/import', { method: 'POST', body: { rows: data.rows.slice(i, i + size) } });
            const done = Math.min(data.rows.length, i + size);
            bar.style.width = `${Math.round((done / data.rows.length) * 100)}%`;
            msg.textContent = `${fmtNum(done)} of ${fmtNum(data.rows.length)} rows…`;
          }
          msg.textContent = 'Adding years bowled and counting…';
          const r = await api('games200/import/finish', { method: 'POST', body: { file: fl.name } });
          toast(`Imported: ${fmtNum(r.counted)} games counted, ${fmtNum(r.years_added)} years added`);
          games200Page();
        } catch (err) { toast(err.message, true); go.disabled = false; }
      });
    });
  }

  async function needsPage(query) {
    setNav('records');
    const reason = NEEDS_LABEL[query.get('reason')] ? query.get('reason') : '';
    const q = query.get('q') || '';
    const offset = Number(query.get('offset')) || 0;
    const d = await api(`games200/needs?${new URLSearchParams({ reason, q, offset })}`);
    const counts = Object.fromEntries(d.counts.map((c) => [c.reason, c.n]));
    const all = d.counts.reduce((a, c) => a + c.n, 0);
    const link = (o) => `#/needs?${new URLSearchParams({ reason, q, ...o })}`;
    const candHtml = (g) => {
      const ids = JSON.parse(g.candidates || '[]').filter((x) => d.candidates[x] && x !== g.bowler_id);
      if (!ids.length) return '';
      return `<div class="small" style="margin-top:6px">Might be: ${ids.map((x) => { const c = d.candidates[x]; return `<button type="button" class="ghost small npick" data-b="${c.id}" title="${esc(c.years ? 'Bowled ' + c.years : 'No years listed')}">${esc(c.first_name)} ${esc(c.last_name)}${c.previous_names ? ` (${esc(c.previous_names)})` : ''} #${esc(c.gg_number ?? '?')} · ${esc(c.club || 'no club')}${c.status === 'deceased' ? ' · deceased' : ''}</button>`; }).join(' ')}</div>`;
    };
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>Needs data</h1><span class="muted small">${fmtNum(all)} entries</span></div></div>
      ${DISCLAIMER}
      <div class="tabs" role="tablist">
        <a role="tab" class="${!reason ? 'on' : ''}" aria-selected="${!reason}" href="#/needs">All <span class="n">${fmtNum(all)}</span></a>
        ${Object.keys(NEEDS_LABEL).map((k) => `<a role="tab" aria-selected="${reason === k}" href="#/needs?reason=${k}">${NEEDS_LABEL[k]} <span class="n ${counts[k] ? 'red' : ''}">${fmtNum(counts[k] || 0)}</span></a>`).join('')}
      </div>
      ${reason ? `<p class="small muted">${esc(NEEDS_HELP[reason])}</p>` : '<p class="small muted">Old 200-game entries that a person needs to settle. Nothing here is lost: games that are linked to a member still count toward her total while they wait.</p>'}
      <form id="nq" class="row" style="margin:8px 0"><input name="q" value="${esc(q)}" placeholder="Name or GG# on the old list" style="max-width:320px" aria-label="Search"><button class="ghost">Search</button></form>
      ${d.rows.length ? `<div class="table-wrap"><table><thead><tr><th>On the old list</th><th>Year</th><th class="num">Score</th><th>Linked to</th><th>Needs</th></tr></thead><tbody>
        ${d.rows.map((g) => `<tr data-g="${g.id}"><td><b>${esc(g.list_name)}</b>${g.list_gg ? ` <span class="small muted">#${g.list_gg}</span>` : ''}<div class="small muted">${esc(g.list_club || '')} · ${esc(g.source)}</div></td>
          <td>${g200When(g)}${g.site ? `<div class="small muted">${esc(g.site)}</div>` : ''}</td>
          <td class="num"><b>${g.score ?? '—'}</b>${g200Raw(g)}</td>
          <td>${g.bowler_id ? `<a href="#/bowler/${g.bowler_id}">${esc(g.first_name)} ${esc(g.last_name)}</a> <span class="small muted">#${esc(g.gg_number ?? '?')} · ${esc(g.club || '')}</span>` : '<span class="muted">Nobody yet</span>'}${candHtml(g)}</td>
          <td><span class="tag ${g.needs_data === 'year_unknown' ? 'gold' : 'red'}">${esc(NEEDS_LABEL[g.needs_data])}</span>
            <div class="need-edit" style="margin-top:6px"><button type="button" class="small nfix">Fix…</button>
            ${g.needs_data === 'check_match' ? '<button type="button" class="ghost small nok">It’s her</button>' : ''}</div></td></tr>
          <tr class="nform" data-for="${g.id}" hidden><td colspan="5"></td></tr>`).join('')}
        </tbody></table></div>
        <div class="row" style="justify-content:space-between;margin-top:8px"><span class="small muted">${fmtNum(offset + 1)}–${fmtNum(offset + d.rows.length)} of ${fmtNum(d.total)}</span>
          <span class="row">${offset > 0 ? `<a class="btn ghost small" href="${link({ offset: Math.max(0, offset - 100) })}">← Previous</a>` : ''}${offset + d.rows.length < d.total ? `<a class="btn ghost small" href="${link({ offset: offset + 100 })}">Next →</a>` : ''}</span></div>`
        : `<div class="card"><h2>All done ✳</h2><p class="muted">Nothing ${reason ? `under ${esc(NEEDS_LABEL[reason])} ` : ''}needs data right now.</p></div>`}`;
    $('#nq').addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/needs?${new URLSearchParams({ reason, q: e.target.q.value.trim() })}`; });
    const rowOf = (el) => d.rows.find((g) => String(g.id) === el.closest('tr').dataset.g);
    const put = async (g, body, msg) => {
      try { const res = await api(`games200/${g.id}`, { method: 'PUT', body }); toast(msg); await offerPrevious(res); render(); } catch (err) { toast(err.message, true); }
    };
    $$('.npick').forEach((btn) => btn.addEventListener('click', () => {
      const g = rowOf(btn);
      if (!g.year || g.score == null) return openFix(g, Number(btn.dataset.b));
      put(g, { bowler_id: Number(btn.dataset.b), settled: true }, 'Linked and settled');
    }));
    $$('.nok').forEach((btn) => btn.addEventListener('click', () => {
      const g = rowOf(btn);
      if (!g.year || g.score == null) return openFix(g, g.bowler_id);
      put(g, { settled: true }, 'Confirmed');
    }));
    $$('.nfix').forEach((btn) => btn.addEventListener('click', () => openFix(rowOf(btn), g0(rowOf(btn)))));
    function g0(g) { return g.bowler_id; }
    function openFix(g, bowlerId) {
      $$('tr.nform').forEach((tr) => { tr.hidden = true; tr.firstElementChild.innerHTML = ''; });
      const tr = $(`tr.nform[data-for="${g.id}"]`);
      tr.hidden = false;
      let chosen = bowlerId || null;
      const cell = tr.firstElementChild;
      cell.innerHTML = `${g200FormHtml(g)}`;
      const form = $('#g2f', cell);
      form.insertAdjacentHTML('afterbegin', `<div class="field" style="max-width:520px"><label for="nwho">Bowler</label>
        <div class="row"><span id="nchosen" class="small"></span><input id="nwho" placeholder="Search name or GG# to change" style="max-width:260px"></div><div id="nfound" class="small" style="margin-top:6px"></div></div>`);
      const showChosen = (label) => { $('#nchosen', cell).innerHTML = chosen ? `<b>${label || 'Bowler #' + chosen}</b>` : '<span class="muted">Nobody picked</span>'; };
      const firstLabel = chosen === g.bowler_id && g.bowler_id ? `${esc(g.first_name)} ${esc(g.last_name)} #${esc(g.gg_number ?? '?')}`
        : chosen && d.candidates[chosen] ? `${esc(d.candidates[chosen].first_name)} ${esc(d.candidates[chosen].last_name)} #${esc(d.candidates[chosen].gg_number ?? '?')}` : '';
      showChosen(firstLabel);
      let timer;
      $('#nwho', cell).addEventListener('input', (e) => {
        clearTimeout(timer);
        const qq = e.target.value.trim();
        if (qq.length < 2) { $('#nfound', cell).innerHTML = ''; return; }
        timer = setTimeout(async () => {
          const res = await api(`bowlers?q=${encodeURIComponent(qq)}`);
          $('#nfound', cell).innerHTML = res.bowlers.slice(0, 8).map((o) => `<button type="button" class="ghost small" data-b="${o.id}">${esc(fullName(o))} #${esc(o.gg_number ?? '?')} · ${esc(o.club || 'no club')}</button>`).join(' ') || '<span class="muted">No match.</span>';
          $$('#nfound [data-b]', cell).forEach((b) => b.addEventListener('click', () => { chosen = Number(b.dataset.b); showChosen(esc(b.textContent)); $('#nfound', cell).innerHTML = ''; $('#nwho', cell).value = ''; }));
        }, 300);
      });
      const read = () => ({ bowler_id: chosen, year: form.year.value, score: form.score.value, site: form.site.value, note: form.note.value });
      form.addEventListener('submit', (e) => { e.preventDefault(); put(g, { ...read(), settled: true }, 'Settled'); });
      const keep = $('#g2keep', cell); if (keep) keep.addEventListener('click', () => put(g, read(), 'Saved'));
      $('#g2cancel', cell).addEventListener('click', () => { tr.hidden = true; cell.innerHTML = ''; });
      const del = $('#g2del', cell);
      if (del) del.addEventListener('click', async () => {
        if (!confirm('Remove this entry? Use this when it isn’t a real 200 game (e.g. a duplicate).')) return;
        try { await api(`games200/${g.id}`, { method: 'DELETE' }); toast('Removed'); render(); } catch (err) { toast(err.message, true); }
      });
    }
  }

  // ---------- mailing lists ----------
  async function listsPage(query) {
    setNav('records');
    const f = { who: query.get('who') || 'living', since: query.get('since') || '', region: query.get('region') || '', club: query.get('club') || '', need: query.get('need') || 'address' };
    const d = await api(`lists?${new URLSearchParams(f)}`);
    const latest = new Date().getFullYear();
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>Mailing lists</h1></div></div>
      <form id="lf" class="card"><div class="grid">
        <div class="field"><label for="lw">Who</label><select id="lw" name="who">
          <option value="living"${f.who === 'living' ? ' selected' : ''}>Everyone living</option>
          <option value="not_moved"${f.who === 'not_moved' ? ' selected' : ''}>Living, not marked moved or inactive</option>
          <option value="active"${f.who === 'active' ? ' selected' : ''}>Marked active</option></select></div>
        <div class="field"><label for="ls">Bowled the tournament</label><select id="ls" name="since"><option value="">Any time (or never)</option>
          ${[1, 3, 5, 10].map((n) => `<option value="${latest - n}"${String(latest - n) === f.since ? ' selected' : ''}>In the last ${n} year${n === 1 ? '' : 's'} (since ${latest - n})</option>`).join('')}</select></div>
        <div class="field"><label for="lr">Region</label><select id="lr" name="region">${regionOptions(f.region, 'All regions')}</select></div>
        <div class="field"><label for="lc">Club</label><select id="lc" name="club">${clubOptions(f.club, 'All clubs')}</select></div>
        <div class="field"><label for="ln">For</label><select id="ln" name="need">
          <option value="address"${f.need === 'address' ? ' selected' : ''}>Mail (has an address)</option>
          <option value="email"${f.need === 'email' ? ' selected' : ''}>Email (has an email)</option>
          <option value="all"${f.need === 'all' ? ' selected' : ''}>Everyone matching</option></select></div>
      </div></form>
      <div class="facts"><div class="big"><span>On this list</span><b>${fmtNum(d.rows.length)}</b></div>
        <div><span>Match the filters</span><b>${fmtNum(d.total)}</b></div><div><span>Have an address</span><b>${fmtNum(d.with_address)}</b></div><div><span>Have an email</span><b>${fmtNum(d.with_email)}</b></div></div>
      ${d.total - d.with_address > 0 && f.need === 'address' ? `<div class="note">${fmtNum(d.total - d.with_address)} matching members have no full mailing address on file, so they aren’t on this list. <a href="#" id="showmissing">Show them</a></div>` : ''}
      <div class="row" style="margin-bottom:10px">
        <button type="button" id="lcsv">Download spreadsheet (CSV)</button>
        ${f.need !== 'email' ? '<button type="button" class="ghost" id="llabels">Print mailing labels</button>' : ''}
        ${f.need !== 'address' ? '<button type="button" class="ghost" id="lemails">Copy email addresses</button>' : ''}
      </div>
      <div class="table-wrap scroll"${d.rows.length ? '' : ' hidden'}><table><thead><tr><th>Name</th><th class="hide-sm">Address</th><th class="hide-sm">Email</th><th>Club</th><th class="num">Last bowled</th></tr></thead><tbody>
        ${d.rows.slice(0, 500).map((r) => `<tr><td><a href="#/bowler/${r.id}">${esc(r.last_name)}, ${esc(r.first_name)}</a></td>
          <td class="hide-sm small">${esc([r.address, [r.city, r.state].filter(Boolean).join(', '), r.zip].filter(Boolean).join(' '))}</td>
          <td class="hide-sm small">${esc(r.email)}</td><td>${esc(r.club || '')}</td><td class="num">${r.last_year ?? ''}</td></tr>`).join('')}
      </tbody></table></div>
      ${d.rows.length ? '' : '<p class="empty-note">No one matches these filters. Try a wider choice above.</p>'}
      ${d.rows.length > 500 ? `<p class="small muted">Showing the first 500 here; downloads and labels include all ${fmtNum(d.rows.length)}.</p>` : ''}`;
    $('#lf').addEventListener('change', () => { location.hash = `#/lists?${new URLSearchParams(Object.fromEntries(new FormData($('#lf'))))}`; });
    const sm = $('#showmissing');
    if (sm) sm.addEventListener('click', (e) => { e.preventDefault(); location.hash = `#/lists?${new URLSearchParams({ ...f, need: 'all' })}`; });
    $('#lcsv').addEventListener('click', () => downloadCsv('gutter-gussie-mailing-list.csv', [['First name', 'Last name', 'Address', 'City', 'State', 'ZIP', 'Email', 'Phone', 'GG#', 'Club', 'Region', 'Last bowled'],
      ...d.rows.map((r) => [r.first_name, r.last_name, r.address, r.city, r.state, r.zip, r.email, r.phone, r.gg_number, r.club, r.region, r.last_year])]));
    const em = $('#lemails');
    if (em) em.addEventListener('click', async () => {
      const list = [...new Set(d.rows.map((r) => r.email).filter(Boolean))].join(', ');
      try { await navigator.clipboard.writeText(list); toast(`${d.rows.filter((r) => r.email).length} addresses copied. Paste them into BCC.`); } catch { prompt('Copy these addresses:', list); }
    });
    const lb = $('#llabels');
    if (lb) lb.addEventListener('click', () => printLabels(d.rows.filter((r) => r.address && r.city && r.zip)));
  }

  // Avery 5160 / 8160: 30 labels per US Letter sheet (3 across, 10 down), 2⅝" × 1"
  function printLabels(rows) {
    if (!rows.length) return toast('No one on this list has a mailing address', true);
    const w = window.open('', '_blank');
    if (!w) return toast('Allow pop-ups for this site to print labels', true);
    const label = (r) => `<div class="l"><div>${esc(`${r.first_name} ${r.last_name}`.trim())}</div><div>${esc(r.address)}</div><div>${esc(`${r.city}, ${r.state} ${r.zip}`)}</div></div>`;
    w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>Mailing labels (${rows.length}) · Avery 5160</title><style>
      @page{size:letter;margin:0}
      body{margin:0;font:11pt/1.2 Arial,sans-serif}
      .sheet{width:8.5in;height:11in;padding:.5in .1875in 0;box-sizing:border-box;display:grid;grid-template-columns:repeat(3,2.625in);grid-auto-rows:1in;column-gap:.125in;page-break-after:always}
      .l{padding:.12in .2in;overflow:hidden;display:flex;flex-direction:column;justify-content:center;white-space:nowrap}
      .tip{font:13px Arial;padding:10px;background:#fff6d6;border-bottom:1px solid #e0c060}
      @media print{.tip{display:none}}
    </style></head><body><div class="tip">${rows.length} labels on ${Math.ceil(rows.length / 30)} sheet(s) of Avery 5160 / 8160. In the print dialog choose <b>Actual size</b> (100%) and <b>no margins/headers</b>. Print one sheet on plain paper first to check the alignment.</div>
    ${Array.from({ length: Math.ceil(rows.length / 30) }, (_, i) => `<div class="sheet">${rows.slice(i * 30, i * 30 + 30).map(label).join('')}</div>`).join('')}
    <script>setTimeout(()=>print(),300)<\/script></body></html>`);
    w.document.close();
  }

  // ---------- in memoriam ----------
  async function memoriamPage(query) {
    setNav('records');
    const all = await api('memoriam');
    const region = query.get('region') || '';
    const list = all.filter((m) => !region || m.region === region);
    const byYear = {};
    for (const m of list) (byYear[m.year || 'Year not recorded'] ||= []).push(m);
    const keys = Object.keys(byYear).sort((a, b) => (Number(b) || 0) - (Number(a) || 0));
    const yearSel = query.get('year') || '';
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>In memoriam</h1><span class="muted small">${fmtNum(list.length)} members</span></div>
        <div class="row">${printBtn}<button type="button" class="ghost small" id="mcsv">Download CSV</button></div></div>
      <div class="toolbar"><select id="mreg" aria-label="Region">${regionOptions(region, 'All regions')}</select>
        <select id="myear" aria-label="Year"><option value="">All years</option>${keys.filter((k) => Number(k)).map((k) => `<option${k === yearSel ? ' selected' : ''}>${k}</option>`).join('')}</select>
        <span class="small muted">The year comes from “Date of passing” on her record, or the old sheet’s note.</span></div>
      <div class="table-wrap scroll" style="padding:4px 16px 12px">${keys.filter((k) => !yearSel || k === yearSel).map((k) => `
        <h2 style="margin:14px 0 6px">${esc(k)} <span class="muted small">${byYear[k].length}</span></h2>
        <div style="columns:280px;column-gap:24px">${byYear[k].map((m) => `<div style="break-inside:avoid;padding:3px 0;font-size:14px">
          <a href="#/bowler/${m.id}"><b>${esc(m.first_name)} ${esc(m.last_name)}</b></a>${m.previous_names ? ` <span class="muted small">(${esc(m.previous_names)})</span>` : ''}
          <div class="small muted">${esc(m.club || '')}${m.gg_number ? ` · #${esc(m.gg_number)}` : ''}${m.years_bowled ? ` · bowled ${m.years_bowled} year${m.years_bowled === 1 ? '' : 's'}` : ''}${m.original_member ? ' · Original Member' : ''}</div></div>`).join('')}</div>`).join('') || '<p class="muted">No one.</p>'}</div>`;
    const go = () => { location.hash = `#/memoriam?region=${encodeURIComponent($('#mreg').value)}&year=${$('#myear').value}`; };
    $('#mreg').addEventListener('change', go);
    $('#myear').addEventListener('change', go);
    $('#mcsv').addEventListener('click', () => downloadCsv('gutter-gussie-in-memoriam.csv', [['Year', 'First name', 'Last name', 'Previous names', 'GG#', 'Club', 'Region', 'Years bowled', 'Original Member', 'Note'],
      ...list.map((m) => [m.year, m.first_name, m.last_name, m.previous_names, m.gg_number, m.club, m.region, m.years_bowled, m.original_member ? 'Yes' : '', m.status_note])]));
  }

  // ---------- annual report ----------
  async function reportPage(query) {
    setNav('records');
    const r = await api(`report?year=${query.get('year') || ''}`);
    const t = r.tournament, m = r.members;
    const maxN = Math.max(1, ...t.trend.map((x) => x.n));
    const change = t.previous != null ? t.bowled - t.previous : null;
    const appsBy = Object.fromEntries(m.applications.map((a) => [a.status, a.n]));
    const people = (arr, fmt) => (arr.length ? arr.map(fmt).join(', ') : '<span class="muted">None</span>');
    app.innerHTML = `
      <div class="pagehead"><div class="title"><a class="crumb" href="#/records">← Records</a><h1>${r.year} annual report</h1></div>
        <div class="row"><label for="ry" class="small" style="margin:0">Tournament year</label><select id="ry" style="width:auto">${Array.from({ length: 30 }, (_, i) => r.latest_year + 1 - i).map((y) => `<option${y === r.year ? ' selected' : ''}>${y}</option>`).join('')}</select>${printBtn}</div></div>
      ${DISCLAIMER}
      <div class="facts">
        <div class="big"><span>Bowled the ${r.year} tournament</span><b>${fmtNum(t.bowled)}</b>${change != null ? ` <span class="tag ${change >= 0 ? 'green' : 'red'}">${change >= 0 ? '+' : ''}${change} vs ${r.year - 1}</span>` : ''}</div>
        <div><span>First-time bowlers</span><b>${t.first_timers.length}</b></div>
        <div><span>New members</span><b>${m.new_members.length}</b></div>
        <div><span>Members lost</span><b>${m.lost.length}</b></div>
        <div><span>Bars earned</span><b>${r.bars.earned.reduce((s2, b) => s2 + b.count, 0)}</b></div>
      </div>
      <div class="two">
        <div class="card"><h3 style="margin-bottom:10px">Tournament turnout</h3>
          <div style="display:flex;align-items:flex-end;gap:6px;height:140px;margin-bottom:6px">${t.trend.map((x) => `<div title="${x.year}: ${x.n}" style="flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%">
            <span class="small">${x.n}</span><div style="width:100%;height:${Math.round((x.n / maxN) * 100)}px;background:${x.year === r.year ? 'var(--purple)' : 'var(--lav)'};border-radius:3px 3px 0 0"></div>
            <span class="small muted">${String(x.year).slice(2)}</span></div>`).join('')}</div>
          <p class="small">${t.by_region.map((x) => `${esc(x.region)}: <b>${x.n}</b>`).join(' · ')}</p></div>
        <div class="card"><h3 style="margin-bottom:8px">Top scratch totals</h3>
          ${t.top_totals.length ? `<table><tbody>${t.top_totals.map((x, i) => `<tr><td class="muted">${i + 1}</td><td><a href="#/bowler/${x.id}">${esc(x.first_name)} ${esc(x.last_name)}</a> <span class="small muted">${esc(x.club || '')}</span></td><td class="num"><b>${x.total}</b></td></tr>`).join('')}</tbody></table>`
            : `<p class="small muted">No ${r.year} scores uploaded yet.</p>`}</div>
      </div>
      <div class="two">
        <div class="card"><h3 style="margin-bottom:8px">Year bars earned at ${r.year}</h3>
          ${r.bars.earned.length ? r.bars.earned.map((b) => `<p class="small"><b>${b.milestone}-year (${b.count}):</b> ${esc(b.names.join(', '))}</p>`).join('') : '<p class="small muted">None.</p>'}
          ${r.bars.given.length ? `<p class="small muted">Recorded as handed out in ${r.year}: ${r.bars.given.map((g) => `${g.n}× ${g.milestone}-year`).join(', ')}</p>` : ''}</div>
        <div class="card"><h3 style="margin-bottom:8px">Honors</h3>
          ${r.honors.length ? r.honors.map((h) => `<p class="small"><span class="tag">${esc(HONOR_LABEL[h.kind])}</span> ${esc(h.title)} · ${h.bowler_id ? `<a href="#/bowler/${h.bowler_id}">${esc(h.first_name)} ${esc(h.last_name)}</a>` : esc(h.name)}${h.score != null ? ` · ${h.score}` : ''}</p>`).join('') : '<p class="small muted">None recorded.</p>'}</div>
      </div>
      <div class="card"><h3 style="margin-bottom:8px">Members</h3>
        <p class="small"><b>New members qualified in ${r.year} (${m.new_members.length}):</b> ${people(m.new_members, (x) => `<a href="#/bowler/${x.id}">${esc(x.first_name)} ${esc(x.last_name)}</a>`)}</p>
        ${m.applications.length ? `<p class="small muted">Website applications received in ${r.year}: ${['approved', 'new', 'declined'].filter((k) => appsBy[k]).map((k) => `${appsBy[k]} ${k}`).join(', ')}</p>` : ''}
        <p class="small"><b>First-time tournament bowlers (${t.first_timers.length}):</b> ${people(t.first_timers, (x) => `<a href="#/bowler/${x.id}">${esc(x.name)}</a>`)}</p>
        <p class="small"><b>Longest-serving bowlers at ${r.year}:</b> ${people(t.longest, (x) => `<a href="#/bowler/${x.id}">${esc(x.name)}</a> (${x.years_bowled})`)}</p>
        <p class="small"><b>In memoriam (${m.lost.length}):</b> ${people(m.lost, (x) => `<a href="#/bowler/${x.id}">${esc(x.first_name)} ${esc(x.last_name)}</a>`)}</p>
      </div>`;
    $('#ry').addEventListener('change', (e) => { location.hash = `#/report?year=${e.target.value}`; });
  }

  // ---------- cleanup queues ----------
  const QUEUES = {
    conflict: { title: 'Shared GG#s', unit: 'numbers', blurb: 'Two people with the same Gutter Gussie number. Decide who owns it and give the other her correct number, or merge them if they’re the same person.' },
    dups: { title: 'Possible duplicates', unit: 'groups', blurb: 'Records with the same name in the same club. Merge them if they’re one person, or mark them as different people.' },
    review: { title: 'Records to check', unit: 'records', blurb: 'Things the import couldn’t settle, like a “?” next to a year or an odd date. Fix the record, then save and move on.' },
    unmatched: { title: 'Scores without a bowler', unit: 'scores', blurb: 'Tournament scores whose name didn’t match exactly one bowler. Pick who it is, or add her as a new bowler.' },
  };

  async function cleanupHome() {
    setNav('cleanup');
    const c = await api('cleanup/summary');
    app.innerHTML = `
      <div class="pagehead"><div class="title"><h1>Cleanup</h1><span class="muted small">One problem at a time. Each fix saves right away; Skip leaves it for later.</span></div></div>
      <div class="queues">${Object.entries(QUEUES).map(([k, q]) => `
        <div class="card queue">
          <div class="spread" style="margin-bottom:4px"><h2>${q.title}</h2><b class="qcount ${c[k] ? 'warn' : 'ok'}">${fmtNum(c[k])}</b></div>
          <p class="muted small">${q.blurb}</p>
          ${c[k] ? `<a class="btn" href="#/cleanup/${k}">Start</a>` : '<span class="tag green">All done</span>'}
        </div>`).join('')}</div>`;
  }

  // move to the next item after `after`; uses replaceState so Back returns to the Cleanup page, not every item
  function goQueue(type, after) {
    history.replaceState(null, '', `#/cleanup/${type}${after !== '' && after != null ? `?after=${encodeURIComponent(after)}` : ''}`);
    render();
  }
  async function nextReview(afterId) { goQueue('review', afterId); }

  function queueBar(type, left, cursor) {
    return `<div class="queuebar"><span><b>${QUEUES[type].title}</b> · ${fmtNum(left)} ${QUEUES[type].unit} left</span>
      <span class="row"><a class="btn ghost small" href="#/cleanup">Stop</a>${cursor !== undefined ? '<button type="button" class="ghost small" id="q-skip">Skip →</button>' : ''}</span></div>`;
  }

  function queueDone(type, data, after) {
    app.innerHTML = `${queueBar(type, data.left)}
      <div class="card center-card">
        ${data.left ? `<h2>End of the list</h2><p>${fmtNum(data.left)} skipped ${QUEUES[type].unit} still need a look.</p>
          <div class="row" style="justify-content:center"><button type="button" id="again">Go through the skipped ones</button><a class="btn ghost" href="#/cleanup">Back to Cleanup</a></div>`
        : `<h2>All done ✳</h2><p>Nothing left in ${QUEUES[type].title.toLowerCase()}.</p><a class="btn" href="#/cleanup">Back to Cleanup</a>`}
      </div>`;
    const again = $('#again');
    if (again) again.addEventListener('click', () => goQueue(type, ''));
  }

  function yearsSummary(p) {
    const n = p.years.length;
    if (!n) return 'No years bowled listed';
    const range = p.years.length ? ` (${p.years[0]}${p.years.length > 1 ? '–' + p.years[p.years.length - 1] : ''})` : '';
    return `${n} year${n === 1 ? '' : 's'} bowled${range}`;
  }

  function personCard(p, extra = '') {
    return `<div class="person" data-p="${p.id}">
      <h3><a href="#/bowler/${p.id}" target="_blank" rel="noopener">${esc(fullName(p))}</a></h3>
      <dl>
        <dt>GG#</dt><dd>${esc(p.gg_number ?? '—')}</dd>
        <dt>Club</dt><dd>${esc(p.club || '—')}</dd>
        <dt>Qualified</dt><dd>${esc(p.qualified_date || '—')}${p.original_member ? ' <span class="tag gold">OM</span>' : ''}</dd>
        <dt>Status</dt><dd>${p.status ? esc(STATUS_LABEL[p.status]) : '—'}${p.status_note ? ` <span class="muted small">${esc(p.status_note)}</span>` : ''}</dd>
        <dt>Bowled</dt><dd>${esc(yearsSummary(p))}${p.scores ? ` · ${p.scores} with scores` : ''}</dd>
        ${p.previous_names ? `<dt>Prev. names</dt><dd>${esc(p.previous_names)}</dd>` : ''}
        ${p.notes ? `<dt>Notes</dt><dd class="small">${esc(p.notes)}</dd>` : ''}
      </dl>${extra}</div>`;
  }

  async function cleanupQueue(type, query) {
    setNav('cleanup');
    if (!QUEUES[type]) { app.innerHTML = '<p>Unknown list. <a href="#/cleanup">Back to Cleanup</a></p>'; return; }
    const after = query.get('after') || '';
    const data = await api(`cleanup/next?type=${type}&after=${encodeURIComponent(after)}`);
    if (data.done) return queueDone(type, data, after);
    if (type === 'review') { history.replaceState(null, '', `#/bowler/${data.id}?queue=review`); return render(); }
    if (type === 'conflict') return conflictView(data);
    if (type === 'dups') return dupsView(data);
    if (type === 'unmatched') return unmatchedView(data);
  }

  async function mergeInto(keep, others, label) {
    if (!confirm(`${label}\n\nThe other record${others.length > 1 ? 's' : ''} will be removed. This can't be undone.`)) return false;
    try {
      for (const o of others) await api('merge', { method: 'POST', body: { keep: keep.id, remove: o.id } });
      toast('Records merged');
      return true;
    } catch (err) { toast(err.message, true); return false; }
  }

  function conflictView(d) {
    const people = d.people;
    app.innerHTML = `${queueBar('conflict', d.left, d.cursor)}
      <h1>GG# ${esc(d.gg_number)} is on ${people.length} records</h1>
      ${d.nearby.length ? `<p class="muted small">Numbers were given out in order. Nearby numbers: ${d.nearby.map((n) => `#${n.gg_number} ${esc(n.first_name)} ${esc(n.last_name)} (${esc(n.qualified_date || 'no date')})`).join(' · ')}</p>` : ''}
      ${d.likely_owner ? `<div class="note">Going by the nearby numbers, <b>${esc(fullName(people.find((p) => p.id === d.likely_owner)))}</b>’s qualified date fits #${esc(d.gg_number)}. The other probably has a different number on her paperwork.</div>` : ''}
      <div class="people">${people.map((p) => personCard(p, `
        ${p.id === d.likely_owner ? '<span class="tag green">Likely owner</span>' : ''}
        <div class="field" style="margin-top:12px"><label>Her correct GG#</label>
          <div class="row"><input type="number" class="ggin" value="${esc(p.gg_number ?? '')}" style="max-width:130px">
          <button type="button" class="ghost small usenext">Next unused (#${esc(d.next_free)})</button></div></div>
        <div class="row"><button type="button" class="small savegg">Save number</button>
          ${can('merge') ? '<button type="button" class="ghost small mergehere">Same person: merge into this one</button>' : ''}</div>`)).join('')}
      </div>
      <p class="muted small">Change the number on whoever doesn’t own #${esc(d.gg_number)}. Once no one else shares it, the next one comes up.${can('merge') ? '' : ' If they’re the same person, Skip and ask a manager to merge them.'}</p>`;
    $('#q-skip').addEventListener('click', () => goQueue('conflict', d.cursor));
    $$('.person').forEach((card) => {
      const p = people.find((x) => String(x.id) === card.dataset.p);
      const inp = card.querySelector('.ggin');
      card.querySelector('.usenext').addEventListener('click', () => { inp.value = d.next_free; inp.focus(); });
      card.querySelector('.savegg').addEventListener('click', async () => {
        const v = inp.value.trim();
        if (!/^\d+$/.test(v)) return toast('Enter a GG# (numbers only)', true);
        try {
          const clash = (await api(`bowlers?q=${v}`)).bowlers.filter((x) => String(x.gg_number) === v && x.id !== p.id);
          if (Number(v) !== d.gg_number && clash.length && !confirm(`#${v} already belongs to ${clash.map(fullName).join(', ')}. Use it anyway?`)) return;
          await api(`bowlers/${p.id}`, { method: 'PUT', body: { gg_number: v } });
          toast(`${fullName(p)} is now #${v}`);
          goQueue('conflict', d.cursor - 1); // show this number again if it's still shared, otherwise the next one
        } catch (err) { toast(err.message, true); }
      });
      if (card.querySelector('.mergehere')) card.querySelector('.mergehere').addEventListener('click', async () => {
        const others = people.filter((x) => x.id !== p.id);
        if (await mergeInto(p, others, `Merge ${others.map(fullName).join(', ')} into ${fullName(p)}?`)) goQueue('conflict', d.cursor - 1);
      });
    });
  }

  function dupsView(d) {
    const people = d.people;
    app.innerHTML = `${queueBar('dups', d.left, d.cursor)}
      <h1>Same person?</h1>
      <p class="muted">${people.length} records named <b>${esc(fullName(people[0]))}</b> in ${esc(people[0].club || 'no club')}.</p>
      <div class="people">${people.map((p) => personCard(p, can('merge') ? `<div class="row" style="margin-top:12px"><button type="button" class="small keep">Keep this one, merge the other${people.length > 2 ? 's' : ''} into it</button></div>` : '')).join('')}</div>
      ${can('merge') ? '' : '<p class="small muted">If these are the same person, Skip and ask a manager to merge them. Only managers can merge records.</p>'}
      <div class="row"><button type="button" class="ghost" id="different">They’re different people</button></div>`;
    $('#q-skip').addEventListener('click', () => goQueue('dups', d.cursor));
    $('#different').addEventListener('click', async () => {
      try { await api('cleanup/not-duplicates', { method: 'POST', body: { ids: people.map((p) => p.id) } }); toast('Marked as different people'); goQueue('dups', d.cursor); } catch (err) { toast(err.message, true); }
    });
    $$('.person').forEach((card) => card.querySelector('.keep') && card.querySelector('.keep').addEventListener('click', async () => {
      const keep = people.find((x) => String(x.id) === card.dataset.p);
      const others = people.filter((x) => x.id !== keep.id);
      if (await mergeInto(keep, others, `Keep ${fullName(keep)} #${keep.gg_number ?? '?'} and merge ${others.length} other record${others.length > 1 ? 's' : ''} into it?`)) goQueue('dups', d.cursor);
    }));
  }

  function unmatchedView(d) {
    const u = d.item;
    const words = u.name.split(/\s+/);
    app.innerHTML = `${queueBar('unmatched', d.left, d.cursor)}
      <div class="spread" style="margin-bottom:8px"><h1>Who is “${esc(u.name)}”?</h1>
        <span class="small"><a href="#/tournament/${u.year}">${u.year}</a> · Event 1 <b>${u.event1 ?? '—'}</b> · Event 2 <b>${u.event2 ?? '—'}</b> · Event 3 <b>${u.event3 ?? '—'}</b> · Total <b>${u.total ?? '—'}</b></span></div>
      <div class="table-wrap scroll"><table>
        <thead><tr><th></th><th>Possible bowler</th><th class="num">GG#</th><th class="hide-sm">Club</th><th class="hide-sm">Qualified</th><th>Bowled</th></tr></thead><tbody>
        ${d.people.map((p) => `<tr data-p="${p.id}">
          <td><button type="button" class="small pickher">This is her</button></td>
          <td><a href="#/bowler/${p.id}" target="_blank" rel="noopener">${esc(fullName(p))}</a>${p.previous_names ? ` <span class="muted small">(${esc(p.previous_names)})</span>` : ''}${p.status === 'deceased' ? ' <span class="tag">Deceased</span>' : ''}${p.best ? ` <span class="tag ${d.confidence === 'sure' ? 'green' : 'gold'}">Best guess</span>` : ''}
            ${p.why ? `<div class="small muted">${esc(p.why)}</div>` : ''}</td>
          <td class="num">${esc(p.gg_number ?? '—')}</td><td class="hide-sm">${esc(p.club || '—')}</td><td class="hide-sm">${esc(p.qualified_date || '—')}</td>
          <td>${p.years.includes(u.year) ? `<span class="tag green">Bowled ${u.year}</span> ` : ''}<span class="small muted">${esc(yearsSummary(p))}</span></td></tr>`).join('')
          || '<tr><td colspan="6" class="muted">No one with a similar name. Search below or add her as a new bowler.</td></tr>'}
      </tbody></table></div>
      <div class="two">
        <div class="card"><h3>Search for someone else</h3>
          <input id="ufind" placeholder="Name, previous name or GG#" style="margin-top:8px" aria-label="Search for someone else"><div id="ufound" style="margin-top:8px"></div></div>
        <div class="card"><h3>Not in the records? Add her</h3>
          <div class="grid" style="margin-top:8px">
            <div class="field"><label>First name</label><input id="nf" value="${esc(words[0] || '')}"></div>
            <div class="field"><label>Last name</label><input id="nl" value="${esc(words.slice(1).join(' '))}"></div>
            <div class="field"><label>GG#</label><input id="ng" type="number"></div>
            <div class="field"><label>Club</label><select id="nc">${clubOptions('')}</select></div>
          </div>
          <div class="row" style="margin-top:10px"><button type="button" id="addnew">Add bowler with this score</button>
            <button type="button" class="danger small" id="drop">Remove this score</button></div></div>
      </div>`;
    const assign = async (bid) => {
      try { const res = await api(`unmatched/${u.id}/resolve`, { method: 'POST', body: { bowler_id: Number(bid) } }); toast('Score added'); await offerPrevious(res); goQueue('unmatched', d.cursor); } catch (err) { toast(err.message, true); }
    };
    $('#q-skip').addEventListener('click', () => goQueue('unmatched', d.cursor));
    $$('tr[data-p] .pickher').forEach((btn) => btn.addEventListener('click', () => assign(btn.closest('tr').dataset.p)));
    let timer;
    $('#ufind').addEventListener('input', (e) => {
      clearTimeout(timer);
      const q = e.target.value.trim();
      if (q.length < 2) { $('#ufound').innerHTML = ''; return; }
      timer = setTimeout(async () => {
        const res = await api(`bowlers?q=${encodeURIComponent(q)}`);
        $('#ufound').innerHTML = res.bowlers.slice(0, 8).map((b) => `<div class="row" style="margin-bottom:6px"><button type="button" class="ghost small" data-b="${b.id}">This is her</button>
          <span>${esc(fullName(b))} <span class="muted small">#${esc(b.gg_number ?? '?')} · ${esc(b.club || '')}${b.last_year ? ' · last ' + b.last_year : ''}</span></span></div>`).join('') || '<span class="muted small">No match</span>';
        $$('#ufound [data-b]').forEach((btn) => btn.addEventListener('click', () => assign(btn.dataset.b)));
      }, 300);
    });
    $('#addnew').addEventListener('click', async () => {
      const body = { first_name: $('#nf').value, last_name: $('#nl').value, gg_number: $('#ng').value, club_id: $('#nc').value };
      if (!body.first_name.trim() || !body.last_name.trim()) return toast('Enter her first and last name', true);
      try { await api(`unmatched/${u.id}/new-bowler`, { method: 'POST', body }); toast('Bowler added with this score'); goQueue('unmatched', d.cursor); } catch (err) { toast(err.message, true); }
    });
    $('#drop').addEventListener('click', async () => {
      if (!confirm(`Remove ${u.name}'s ${u.year} score without giving it to anyone?`)) return;
      try { await api(`unmatched/${u.id}`, { method: 'DELETE' }); toast('Score removed'); goQueue('unmatched', d.cursor); } catch (err) { toast(err.message, true); }
    });
  }

  // ---------- tournaments ----------
  async function tournaments() {
    setNav('tournaments');
    const list = await api('tournaments');
    app.innerHTML = `
      <div class="pagehead">
        <div class="title"><h1>Tournament years</h1><span class="muted small">${list.length} years on record</span></div>
        <form id="newyear" class="row"><input name="year" type="number" placeholder="Year" style="width:100px" required aria-label="Year"><button>Open year</button></form>
      </div>
      <div class="table-wrap scroll"><table>
        <thead><tr><th>Year</th><th>Host</th><th class="hide-sm">Dates</th><th class="num">Bowled</th><th class="num">With scores</th><th></th></tr></thead>
        <tbody>${list.map((t) => `<tr class="click" data-year="${t.year}">
          <td><a href="#/tournament/${t.year}"><b>${esc(t.label || t.year)}</b></a>${t.annual ? ` <span class="muted small">${ordinal(t.annual)}</span>` : ''}</td>
          <td>${t.cancelled ? '<span class="tag">Cancelled</span>' : esc(t.location || '')}${t.to_confirm ? ' <span class="tag gold">To confirm</span>' : ''}</td><td class="hide-sm">${esc(t.dates || '')}</td>
          <td class="num">${fmtNum(t.bowlers)}</td><td class="num">${t.with_scores ? fmtNum(t.with_scores) : ''}</td>
          <td>${t.unmatched ? `<span class="tag red">${t.unmatched} without a bowler</span>` : ''}</td></tr>`).join('')}
        </tbody></table></div>`;
    $('#newyear').addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/tournament/${e.target.year.value}`; });
    $$('tr.click').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/tournament/${tr.dataset.year}`; }));
  }

  async function tournament(year) {
    setNav('tournaments');
    const t = await api(`tournaments/${year}`);
    const info = t.info;
    const inp = (name, label, cls = '') => `<div class="field ${cls}"><label for="t-${name}">${label}</label><input id="t-${name}" name="${name}" value="${esc(info[name] || '')}"></div>`;
    const high = t.results.reduce((m, r) => (r.total != null && (!m || r.total > m.total) ? r : m), null);
    const bowledCount = t.results.length + t.bowled_without_scores.length;
    const tabs = [
      { key: 'scores', label: 'Scores', n: t.results.length },
      { key: 'unmatched', label: 'Without a bowler', n: t.unmatched.length || '', warn: t.unmatched.length > 0 },
      { key: 'noscores', label: 'Bowled, no scores', n: t.bowled_without_scores.length || '' },
      ...(can('edit') ? [{ key: 'upload', label: 'Upload standings' }] : []),
      { key: 'details', label: 'Year details' },
    ];
    app.innerHTML = `
      <div class="pagehead">
        <div class="title"><a class="crumb" href="#/tournaments">← Tournaments</a><h1>${year} tournament</h1>
          <span class="muted small">${esc(info.cancelled ? 'Cancelled' : [info.location, info.dates].filter(Boolean).join(' · '))}</span></div>
        ${t.results.length ? '<button type="button" class="ghost small" id="csv">Download scores (CSV)</button>' : ''}
      </div>
      <div class="facts">
        <div><span>Bowled</span><b>${fmtNum(bowledCount)}</b></div>
        <div><span>With scores</span><b>${fmtNum(t.results.length)}</b></div>
        <div><span>Without a bowler</span><b style="${t.unmatched.length ? 'color:var(--red)' : ''}">${fmtNum(t.unmatched.length)}</b></div>
        ${high ? `<div class="hide-sm"><span>High total</span><b>${fmtNum(high.total)}</b> <span class="small muted">${esc(high.first_name)} ${esc(high.last_name)}</span></div>` : ''}
      </div>
      ${tabsHtml('year', tabs, t.results.length ? 'scores' : 'upload')}

      ${panel('year', 'scores', t.results.length ? `
        <div class="toolbar"><input id="sfilter" type="search" placeholder="Filter by name, GG# or club" aria-label="Filter scores"><span class="count" id="scount">${t.results.length} bowlers</span></div>
        <div class="table-wrap scroll"><table><thead><tr><th class="num">#</th><th>Bowler</th><th class="hide-sm">Club</th><th class="num">Event 1</th><th class="num">Event 2</th><th class="num">Event 3</th><th class="num">Total</th><th></th></tr></thead><tbody>
          ${t.results.map((r, i) => `<tr data-r="${r.id}" data-s="${esc(`${r.first_name} ${r.last_name} ${r.gg_number ?? ''} ${r.club || ''}`.toLowerCase())}"><td class="num muted">${i + 1}</td>
            <td><a href="#/bowler/${r.bowler_id}">${esc(r.last_name)}, ${esc(r.first_name)}</a> <span class="muted small">#${esc(r.gg_number ?? '')}</span></td><td class="hide-sm">${esc(r.club || '')}</td>
            <td class="num">${r.event1 ?? ''}</td><td class="num">${r.event2 ?? ''}</td><td class="num">${r.event3 ?? ''}</td><td class="num"><b>${r.total ?? ''}</b></td>
            <td><button type="button" class="danger small del need-edit" title="Delete this score" aria-label="Delete this score">×</button></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="card muted">No scores yet for this year. Use <b>Upload standings</b>.</div>')}

      ${panel('year', 'unmatched', t.unmatched.length ? `
        <p class="muted small">Names from the standings that didn’t match exactly one bowler. Pick one here, or go through them one at a time in <a href="#/cleanup/unmatched">Cleanup</a>.</p>
        <div class="table-wrap scroll"><table><thead><tr><th>Name in standings</th><th class="num">Total</th><th>Pick the bowler</th><th></th></tr></thead><tbody>
        ${t.unmatched.map((u) => `<tr data-u="${u.id}"><td><b>${esc(u.name)}</b></td><td class="num">${u.total ?? ''}</td>
          <td><div class="row">${u.candidates.map((c) => `<button type="button" class="ghost small pick need-edit" data-b="${c.id}">${esc(fullName(c))} #${esc(c.gg_number ?? '?')} · ${esc(c.club || '')}</button>`).join('')}
            <input class="find need-edit" placeholder="Search name or GG#" style="width:190px" aria-label="Search for the bowler"></div><div class="found row" style="margin-top:4px"></div></td>
          <td><button type="button" class="danger small dismiss need-edit">Remove</button></td></tr>`).join('')}
        </tbody></table></div>` : '<div class="card muted">Every score this year is matched to a bowler.</div>')}

      ${panel('year', 'noscores', t.bowled_without_scores.length ? `
        <p class="muted small">Listed as bowling in ${year} on the old membership sheet, but no scores are on record.</p>
        <div class="table-wrap scroll" style="padding:10px 14px"><div style="columns:220px;column-gap:20px;font-size:14px">
          ${t.bowled_without_scores.map((b) => `<div style="break-inside:avoid;padding:2px 0"><a href="#/bowler/${b.id}">${esc(b.last_name)}, ${esc(b.first_name)}</a> <span class="muted small">#${esc(b.gg_number ?? '')}</span></div>`).join('')}
        </div></div>` : '<div class="card muted">No one is listed as bowling without scores.</div>')}

      ${panel('year', 'upload', `<div class="card">
        <p class="small" style="margin-bottom:8px">Excel or CSV with a <b>Name</b> column (or First / Last), plus <b>Event 1</b>, <b>Event 2</b>, <b>Event 3</b> and <b>Total</b>. A <b>GG#</b> column is used for matching if there is one. You check every match before anything saves.</p>
        <div class="drop"><input type="file" id="standings" accept=".xlsx,.xls,.csv" aria-label="Standings file"></div>
        <div id="preview"></div></div>`)}

      ${panel('year', 'details', `<form id="tf" class="card"><div class="grid">
        ${inp('location', 'Host town')}${inp('dates', 'Dates')}
        <div class="field"><label for="t-annual">Annual number</label><input id="t-annual" name="annual" type="number" min="1" value="${esc(info.annual ?? '')}" placeholder="e.g. 71"></div>
        ${inp('label', 'Year label')}
        <div class="field wide"><label for="t-notes">Note</label><textarea id="t-notes" name="notes" rows="2">${esc(info.notes || '')}</textarea></div>
        <label class="check"><input type="checkbox" name="to_confirm"${info.to_confirm ? ' checked' : ''}> Host still to confirm</label>
        <label class="check"><input type="checkbox" name="cancelled"${info.cancelled ? ' checked' : ''}> Cancelled (no tournament, so nobody bowled)</label>
      </div>
      <p class="small muted" style="margin:10px 0 0">Host town, annual number, note and “to confirm” show on the website’s Host sites. Year label replaces the year there when the exact year isn’t known (e.g. “1970s”).</p><div class="row need-edit" style="margin-top:10px"><button>Save year details</button></div></form>`)}`;

    wireTabs('year');

    $('#tf').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      try { await api(`tournaments/${year}`, { method: 'PUT', body }); toast('Year saved'); render(); } catch (err) { toast(err.message, true); }
    });

    const sf = $('#sfilter');
    if (sf) sf.addEventListener('input', () => {
      const q = sf.value.trim().toLowerCase();
      let n = 0;
      $$('tr[data-r]').forEach((tr) => { const show = !q || tr.dataset.s.includes(q); tr.hidden = !show; if (show) n++; });
      $('#scount').textContent = `${n} of ${t.results.length} bowlers`;
    });

    // Titles and awards live in Honors & awards, not on the score row.
    $$('tr[data-r]').forEach((tr) => {
      const id = tr.dataset.r;
      const r = t.results.find((x) => String(x.id) === id);
      tr.querySelector('.del').addEventListener('click', async () => {
        if (!confirm(`Delete ${r.first_name} ${r.last_name}'s ${year} scores?`)) return;
        try { await api(`results/${id}`, { method: 'DELETE' }); toast('Deleted'); render(); } catch (err) { toast(err.message, true); }
      });
    });

    $$('tr[data-u]').forEach((tr) => {
      const uid = tr.dataset.u;
      const resolve = async (bid) => {
        try { const res = await api(`unmatched/${uid}/resolve`, { method: 'POST', body: { bowler_id: Number(bid) } }); toast('Score added to bowler'); await offerPrevious(res); render(); } catch (err) { toast(err.message, true); }
      };
      tr.querySelectorAll('.pick').forEach((btn) => btn.addEventListener('click', () => resolve(btn.dataset.b)));
      tr.querySelector('.dismiss').addEventListener('click', async () => {
        if (!confirm('Remove this score without assigning it?')) return;
        try { await api(`unmatched/${uid}`, { method: 'DELETE' }); render(); } catch (err) { toast(err.message, true); }
      });
      let timer;
      tr.querySelector('.find').addEventListener('input', (e) => {
        clearTimeout(timer);
        const q = e.target.value.trim();
        const out = tr.querySelector('.found');
        if (q.length < 2) { out.innerHTML = ''; return; }
        timer = setTimeout(async () => {
          const res = await api(`bowlers?q=${encodeURIComponent(q)}`);
          out.innerHTML = res.bowlers.slice(0, 6).map((b) => `<button type="button" class="ghost small" data-b="${b.id}">${esc(fullName(b))} #${esc(b.gg_number ?? '?')}</button>`).join('') || '<span class="muted small">No match</span>';
          out.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', () => resolve(btn.dataset.b)));
        }, 300);
      });
    });

    const csvBtn = $('#csv');
    if (csvBtn) csvBtn.addEventListener('click', () => downloadCsv(`gutter-gussie-${year}-scores.csv`,
      [['GG#', 'Name', 'Club', 'Event 1', 'Event 2', 'Event 3', 'Total'],
        ...t.results.map((r) => [r.gg_number, `${r.first_name} ${r.last_name}`, r.club, r.event1, r.event2, r.event3, r.total])]));

    $('#standings').addEventListener('change', (e) => e.target.files[0] && previewStandings(year, e.target.files[0]));
  }

  // ---------- standings upload ----------
  function loadSheetJs() {
    if (window.XLSX) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      s.onload = resolve;
      s.onerror = () => reject(new Error('Couldn’t load the spreadsheet reader. Check your internet connection.'));
      document.head.appendChild(s);
    });
  }

  function findCol(headers, patterns) {
    const h = headers.map((x) => String(x || '').toLowerCase().replace(/[^a-z0-9#]/g, ''));
    for (const p of patterns) { const i = h.findIndex((x) => p.test(x)); if (i >= 0) return i; }
    return -1;
  }

  async function previewStandings(year, file) {
    const box = $('#preview');
    box.innerHTML = '<p class="muted">Reading the file…</p>';
    try {
      await loadSheetJs();
      const wb = window.XLSX.read(await file.arrayBuffer(), { type: 'array' });
      // use the sheet named for this year if there is one, otherwise the first sheet
      const sheetName = wb.SheetNames.find((n) => n.trim() === String(year)) || wb.SheetNames[0];
      const rows = window.XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, blankrows: false, raw: true });
      const isHeader = (c) => /^(bowler\s*)?name$|^first(\s*name)?$|^last(\s*name)?$|^gg\s*#?$/i.test(String(c ?? '').trim());
      let headerRow = rows.slice(0, 10).findIndex((r) => r.some(isHeader));
      let headers = headerRow >= 0 ? rows[headerRow] : [];
      let body = headerRow >= 0 ? rows.slice(headerRow + 1) : rows;
      let col = {
        name: findCol(headers, [/^name$/, /bowler/, /name/]), first: findCol(headers, [/^first/]), last: findCol(headers, [/^last/]),
        gg: findCol(headers, [/^gg/, /gussie/]), club: findCol(headers, [/^club/, /assoc/, /local/]), e1: findCol(headers, [/event1/, /^e1$/, /game1|series1/]),
        e2: findCol(headers, [/event2/, /^e2$/, /game2|series2/]), e3: findCol(headers, [/event3/, /^e3$/, /game3|series3/]),
        total: findCol(headers, [/total/, /scratch/, /allevents/]),
      };
      if (headerRow < 0) { // no header row: assume Name, Event 1, Event 2, Event 3, Total (like the old Averages sheets)
        col = { name: 0, first: -1, last: -1, gg: -1, club: -1, e1: 1, e2: 2, e3: 3, total: 4 };
      }
      if (col.name < 0 && (col.first < 0 || col.last < 0)) throw new Error('Couldn’t find a Name column (or First and Last columns).');
      const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return v === '' || v == null || !Number.isFinite(n) ? null : Math.trunc(n); };
      const items = body.map((r) => ({
        name: col.name >= 0 ? String(r[col.name] ?? '').trim() : `${r[col.first] ?? ''} ${r[col.last] ?? ''}`.trim(),
        gg: col.gg >= 0 ? num(r[col.gg]) : null,
        club: col.club >= 0 ? String(r[col.club] ?? '').trim() : '',
        event1: col.e1 >= 0 ? num(r[col.e1]) : null, event2: col.e2 >= 0 ? num(r[col.e2]) : null,
        event3: col.e3 >= 0 ? num(r[col.e3]) : null, total: col.total >= 0 ? num(r[col.total]) : null,
      })).filter((x) => x.name && !/^name$/i.test(x.name));
      if (!items.length) throw new Error('No bowlers found in that file.');
      const matches = await api('match', { method: 'POST', body: { year, names: items.map((x) => x.name), ggs: items.map((x) => x.gg), clubs: items.map((x) => x.club),
        events: items.map((x) => ({ event1: x.event1, event2: x.event2, event3: x.event3, total: x.total })) } });
      items.forEach((x, i) => { x.match = matches[i].match; x.candidates = matches[i].candidates; x.by = matches[i].by; x.check = matches[i].check; });
      drawPreview(year, items, sheetName);
    } catch (err) {
      box.innerHTML = `<div class="note red">${esc(err.message)}</div>`;
    }
  }

  function drawPreview(year, items, sheetName) {
    const box = $('#preview');
    const matched = items.filter((x) => x.match).length;
    const toCheck = items.filter((x) => x.match && x.check).length;
    box.innerHTML = `
      <div class="spread" style="margin:12px 0 8px"><h3>Check the matches · sheet “${esc(sheetName)}”</h3>
        <span><span class="tag green">${matched - toCheck} matched</span>${toCheck ? `<span class="tag gold">${toCheck} to double-check</span>` : ''}<span class="tag red">${items.length - matched} need a pick</span></span></div>
      <p class="muted small">Gold rows were matched on a close spelling, nickname-like name or GG# alone: the reason is under the name. Pick someone else if it’s wrong. Rows left without a bowler are kept under “Without a bowler” so they aren’t lost.</p>
      <div class="table-wrap scroll"><table><thead><tr><th>Name in file</th><th class="num">E1</th><th class="num">E2</th><th class="num">E3</th><th class="num">Total</th><th>Bowler</th></tr></thead><tbody>
      ${items.map((x, i) => `<tr${x.match && x.check ? ' style="background:#fdf6e3"' : ''}><td>${esc(x.name)}${x.gg ? ` <span class="muted small">#${x.gg}</span>` : ''}${x.check ? `<div class="small muted">Check: ${esc(x.check)}</div>` : ''}</td>
        <td class="num">${x.event1 ?? ''}</td><td class="num">${x.event2 ?? ''}</td><td class="num">${x.event3 ?? ''}</td><td class="num"><b>${x.total ?? ''}</b></td>
        <td><select data-i="${i}">
          <option value="">— Not matched —</option>
          ${(x.match ? [x.match] : []).concat(x.candidates || []).map((c) => `<option value="${c.id}"${x.match && x.match.id === c.id ? ' selected' : ''}>${esc(fullName(c))} #${esc(c.gg_number ?? '?')} · ${esc(c.club || '')}${c.status === 'deceased' ? ' (deceased)' : ''}${c.why && !(x.match && x.match.id === c.id) ? ` — ${esc(c.why)}` : ''}</option>`).join('')}
        </select></td></tr>`).join('')}
      </tbody></table></div>
      <div class="row"><button type="button" id="savestandings">Save ${items.length} rows to ${year}</button><button type="button" class="ghost" id="cancelstandings">Cancel</button></div>`;
    fitBoxes();
    $$('select[data-i]', box).forEach((sel) => sel.addEventListener('change', () => {
      const x = items[Number(sel.dataset.i)];
      x.chosen = sel.value ? Number(sel.value) : null;
    }));
    $('#cancelstandings').addEventListener('click', () => { box.innerHTML = ''; $('#standings').value = ''; });
    $('#savestandings').addEventListener('click', async (e) => {
      e.target.disabled = true;
      const rows = items.map((x) => {
        const id = x.chosen !== undefined ? x.chosen : x.match && x.match.id;
        const base = { event1: x.event1, event2: x.event2, event3: x.event3, total: x.total };
        // picked: a person chose her, or confirmed a match marked to check, so the name is remembered for next time
        const picked = x.chosen !== undefined || !!x.check;
        return id ? { bowler_id: id, name: x.name, picked, ...base } : { name: x.name, candidates: (x.candidates || []).map((c) => c.id), ...base };
      });
      try {
        const res = await api(`tournaments/${year}/results`, { method: 'POST', body: { rows } });
        toast(`Saved ${res.saved} scores${res.parked ? `, ${res.parked} left to match` : ''}`);
        render();
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });
  }

  // ---------- 27-game average list ----------
  async function averages() {
    setNav('records');
    const list = await api('averages');
    app.innerHTML = `
      <div class="pagehead">
        <div class="title"><a class="crumb" href="#/records">← Records</a><h1>27-game averages</h1><span class="muted small">Bowled in the last six years</span></div>
        <button type="button" class="ghost small" id="csv">Download CSV</button>
      </div>
      <div class="toolbar">
        <input id="aq" type="search" placeholder="Filter by name or GG#" aria-label="Filter by name or GG#" style="flex:2 1 220px">
        <select id="aclub" aria-label="Club">${clubOptions('', 'All clubs')}</select>
        <select id="amethod" aria-label="Average type"><option value="">All averages</option><option value="27-game">27-game</option><option value="USBC">USBC</option><option value="missing">USBC average needed</option></select>
        <span class="count" id="acount"></span>
      </div>
      <div class="table-wrap scroll"><table><thead><tr><th class="num">GG#</th><th>Name</th><th class="hide-sm">Club</th><th class="num">Years</th><th class="num">Last</th><th class="num">Average</th><th>From</th></tr></thead><tbody id="abody"></tbody></table></div>
      <p class="muted small">3+ years bowled with scores: last three years’ scratch totals ÷ 27, dropping the decimal. Otherwise the USBC average.</p>`;
    const clubName = (id) => (clubsCache.find((c) => String(c.id) === String(id)) || {}).name;
    const filtered = () => {
      const q = $('#aq').value.trim().toLowerCase();
      const club = clubName($('#aclub').value);
      const m = $('#amethod').value;
      return list.filter((r) => (!q || r.name.toLowerCase().includes(q) || String(r.gg_number) === q)
        && (!club || r.club === club)
        && (!m || (m === 'missing' ? r.value == null : r.method === m)));
    };
    const draw = () => {
      const rows = filtered();
      $('#acount').textContent = `${fmtNum(rows.length)} bowlers`;
      $('#abody').innerHTML = rows.map((r) => `<tr><td class="num">${esc(r.gg_number ?? '')}</td><td><a href="#/bowler/${r.id}">${esc(r.name)}</a></td><td class="hide-sm">${esc(r.club || '')}</td>
        <td class="num">${r.years_bowled}</td><td class="num">${r.last_year ?? ''}</td><td class="num"><b>${r.value ?? '—'}</b></td>
        <td><span class="tag ${r.method === '27-game' ? 'green' : r.value == null ? 'red' : 'gold'}">${r.value == null ? 'USBC needed' : esc(r.method)}</span> <span class="muted small hide-sm">${esc(r.method === '27-game' ? r.note : '')}</span></td></tr>`).join('')
        || '<tr><td colspan="7" class="muted">No bowlers match.</td></tr>';
    };
    ['#aq', '#aclub', '#amethod'].forEach((sel) => $(sel).addEventListener('input', draw));
    draw();
    $('#csv').addEventListener('click', () => downloadCsv('gutter-gussie-27-game-averages.csv',
      [['GG#', 'Name', 'Club', 'Years bowled', 'Last bowled', 'Average', 'From', 'Years used / note'],
        ...filtered().map((r) => [r.gg_number, r.name, r.club, r.years_bowled, r.last_year, r.value, r.method, r.note])]));
  }

  function downloadCsv(filename, rows) {
    const cell = (v) => { const s = String(v ?? ''); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
    const blob = new Blob([rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  render();
})();
