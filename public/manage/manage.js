// Club Records manager page. Talks to the Worker API under /api/.
(() => {
  'use strict';

  const app = document.getElementById('app');
  let clubsCache = null;

  // ---------- helpers ----------
  const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (sel, root = app) => root.querySelector(sel);
  const $$ = (sel, root = app) => [...root.querySelectorAll(sel)];
  const fmtNum = (n) => (n == null ? '' : Number(n).toLocaleString());
  const fullName = (b) => `${b.first_name || ''} ${b.last_name || ''}`.trim() || '(no name)';
  const STATUS_LABEL = { '': 'Not recorded', active: 'Active', inactive: 'Inactive', moved: 'Moved', deceased: 'Deceased' };

  async function api(path, opts = {}) {
    const res = await fetch(`/api/${path}`, {
      method: opts.method || 'GET',
      headers: opts.body ? { 'content-type': 'application/json' } : {},
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    });
    let data = null;
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
    return data;
  }

  let toastTimer;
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

  function statusTag(s) {
    if (!s) return '';
    const cls = s === 'deceased' ? '' : s === 'active' ? 'green' : 'gold';
    return `<span class="tag ${cls}">${esc(STATUS_LABEL[s] || s)}</span>`;
  }

  function setNav(name) {
    $$('[data-nav]', document).forEach((a) => a.classList.toggle('on', a.dataset.nav === name));
  }

  // ---------- router ----------
  async function render() {
    const hash = location.hash.replace(/^#\/?/, '');
    const path = hash.split('?')[0];
    const [view, arg] = path.split('/');
    const query = new URLSearchParams(hash.includes('?') ? hash.slice(hash.indexOf('?') + 1) : '');
    try {
      await getClubs();
      if (!view) await home();
      else if (view === 'bowlers') await bowlers(query);
      else if (view === 'bowler') await bowler(arg, query);
      else if (view === 'cleanup') await (arg ? cleanupQueue(arg, query) : cleanupHome());
      else if (view === 'tournaments') await tournaments();
      else if (view === 'tournament') await tournament(Number(arg));
      else if (view === 'averages') await averages();
      else app.innerHTML = '<p>Page not found. <a href="#/">Back to overview</a></p>';
    } catch (err) {
      app.innerHTML = `<div class="note red">${esc(err.message)}</div>`;
    }
    // move focus to the page for screen readers, but never steal it from a box someone is typing in
    if (!app.contains(document.activeElement)) app.focus({ preventScroll: true });
  }
  window.addEventListener('hashchange', render);

  // ---------- overview ----------
  async function home() {
    setNav('home');
    const s = await api('summary');
    if (!s.bowlers) return renderSeed();
    app.innerHTML = `
      <h1>Overview</h1>
      <div class="cards">
        <a class="stat" href="#/bowlers"><b>${fmtNum(s.bowlers)}</b>Bowlers on record</a>
        ${s.latest_year ? `<a class="stat" href="#/tournament/${s.latest_year}"><b>${fmtNum(s.bowled_latest_year)}</b>Bowled in ${s.latest_year}</a>` : ''}
        <a class="stat ${s.gg_conflicts ? 'warn' : ''}" href="#/cleanup/conflict"><b>${fmtNum(s.gg_conflicts)}</b>Share a GG# with someone else</a>
        <a class="stat ${s.needs_review ? 'warn' : ''}" href="#/cleanup/review"><b>${fmtNum(s.needs_review)}</b>Records to check</a>
        <a class="stat ${s.unmatched_results ? 'warn' : ''}" href="#/cleanup/unmatched"><b>${fmtNum(s.unmatched_results)}</b>Tournament scores without a bowler</a>
      </div>
      <div class="card">
        <h2>Find a bowler</h2>
        <form id="quick" class="row">
          <input name="q" placeholder="Name, GG# or USBC #" style="max-width:420px" autofocus>
          <button>Search</button>
          <a class="btn ghost" href="#/bowler/new">Add a bowler</a>
        </form>
      </div>`;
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
      <div class="spread"><h1>Bowlers</h1><a class="btn" href="#/bowler/new">Add a bowler</a></div>
      <form id="filters" class="search" autocomplete="off">
        <input name="q" type="search" value="${esc(q)}" placeholder="Name, previous name, GG# or USBC #" aria-label="Search bowlers">
        <select name="club" aria-label="Club">${clubOptions(club, 'All clubs')}</select>
        <select name="status" aria-label="Status">
          <option value="">Any status</option>
          ${['active', 'inactive', 'moved', 'deceased'].map((s) => `<option value="${s}"${s === status ? ' selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}
          <option value="none"${status === 'none' ? ' selected' : ''}>Not recorded</option>
        </select>
        <select name="flag" aria-label="Show">
          <option value="">All records</option>
          <option value="conflict"${flag === 'conflict' ? ' selected' : ''}>Shared GG#</option>
          <option value="review"${flag === 'review' ? ' selected' : ''}>Needs checking</option>
        </select>
      </form>
      <div id="flagnote"></div>
      <p class="muted small" id="count" aria-live="polite">Searching…</p>
      <div class="table-wrap"><table>
        <thead><tr><th class="num">GG#</th><th>Name</th><th>Club</th><th>Status</th><th class="num">Years bowled</th><th class="num">Last bowled</th><th></th></tr></thead>
        <tbody id="rows"></tbody></table></div>
      <div class="pager">
        <button type="button" class="ghost small" id="prev">← Previous</button>
        <span class="muted small" id="pageinfo"></span>
        <button type="button" class="ghost small" id="next">Next →</button>
      </div>`;

    const f = $('#filters');
    let latest = 0;
    const load = async () => {
      const params = new URLSearchParams({ q: f.q.value.trim(), club: f.club.value, status: f.status.value, flag: f.flag.value, page });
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
        : fl === 'review' ? '<div class="note">The import couldn’t settle something on these records. Open each one, fix it, then press “Mark as checked”.</div>' : '';
      $('#count').textContent = `${fmtNum(data.total)} found`;
      $('#rows').innerHTML = data.bowlers.map((b) => `
          <tr class="click" data-id="${b.id}">
            <td class="num">${esc(b.gg_number ?? '')}${b.gg_conflict ? ' <span class="tag red">shared</span>' : ''}</td>
            <td><a href="#/bowler/${b.id}">${esc(b.last_name)}, ${esc(b.first_name)}</a>${b.previous_names ? ` <span class="muted small">(${esc(b.previous_names)})</span>` : ''}</td>
            <td>${esc(b.club || '')}</td>
            <td>${statusTag(b.status)}</td>
            <td class="num">${b.years_bowled || ''}</td>
            <td class="num">${b.last_year || ''}</td>
            <td>${b.needs_review ? '<span class="tag gold">check</span>' : ''}</td>
          </tr>`).join('') || '<tr><td colspan="7" class="muted">No bowlers match.</td></tr>';
      $('#pageinfo').textContent = `Page ${page} of ${pages}`;
      $('#prev').disabled = page <= 1;
      $('#next').disabled = page >= pages;
    };

    let timer;
    f.addEventListener('input', (e) => {
      clearTimeout(timer);
      page = 1;
      timer = setTimeout(load, e.target.name === 'q' ? 250 : 0);
    });
    f.addEventListener('submit', (e) => { e.preventDefault(); clearTimeout(timer); page = 1; load(); });
    $('#prev').addEventListener('click', () => { page = Math.max(1, page - 1); load(); window.scrollTo(0, 0); });
    $('#next').addEventListener('click', () => { page += 1; load(); window.scrollTo(0, 0); });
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
    let years = data.years.map((y) => ({ year: y.year, uncertain: y.uncertain }));
    const f = (name, label, opts = {}) => `
      <div class="field ${opts.wide ? 'wide' : ''}"><label for="f-${name}">${label}</label>
        <input id="f-${name}" name="${name}" value="${esc(b[name] ?? '')}" ${opts.type ? `type="${opts.type}"` : ''} ${opts.ph ? `placeholder="${esc(opts.ph)}"` : ''}></div>`;
    const avg = data.average;

    const queueLeft = inQueue ? (await api('cleanup/summary')).review : 0;
    app.innerHTML = `
      ${inQueue ? `<div class="queuebar"><span><b>Records to check</b> · ${fmtNum(queueLeft)} left</span>
        <span class="row"><a class="btn ghost small" href="#/cleanup">Stop</a><button type="button" class="ghost small" id="q-skip">Skip →</button></span></div>`
        : '<p><a href="javascript:history.back()">← Back</a></p>'}
      <div class="spread">
        <h1>${isNew ? 'Add a bowler' : esc(fullName(b))}${b.gg_number ? ` <span class="muted">#${esc(b.gg_number)}</span>` : ''}</h1>
        <div class="row">${statusTag(b.status)}${b.original_member ? '<span class="tag gold">Original Member</span>' : ''}</div>
      </div>
      ${data.same_gg.length ? `<div class="note red">GG# ${esc(b.gg_number)} is also on: ${data.same_gg.map((o) => `<a href="#/bowler/${o.id}">${esc(fullName(o))}</a> (${esc(o.club || 'no club')})`).join(', ')}. One of them needs a different number.</div>` : ''}
      ${b.review_note ? `<div class="note"><b>To check:</b> ${esc(b.review_note)}${inQueue ? '' : ' <button type="button" class="small ghost" id="clear-review" style="margin-left:8px">Mark as checked</button>'}</div>` : ''}
      <form id="bf">
        <div class="two">
          <div>
            <div class="card"><h2>Bowler</h2><div class="grid">
              ${f('first_name', 'First name')}${f('last_name', 'Last name')}
              ${f('previous_names', 'Previous names', { ph: 'Maiden or earlier names' })}
              ${f('gg_number', 'Gutter Gussie #', { type: 'number' })}
              <div class="field"><label for="f-club_id">Club</label><select id="f-club_id" name="club_id">${clubOptions(b.club_id)}</select></div>
              ${f('usbc_number', 'USBC #', { ph: '1234-56789' })}
            </div></div>
            <div class="card"><h2>Contact</h2><div class="grid">
              ${f('address', 'Street address', { wide: true })}${f('city', 'City')}${f('state', 'State', { ph: 'ID' })}${f('zip', 'ZIP')}
              ${f('phone', 'Phone', { type: 'tel' })}${f('email', 'Email', { type: 'email' })}
            </div></div>
            <div class="card"><h2>Membership</h2><div class="grid">
              ${f('qualified_date', 'Qualified (year joined)', { ph: 'YYYY-MM-DD or YYYY' })}
              ${f('qualifying_score', 'Qualifying game / series', { type: 'number' })}
              <div class="field"><label for="f-status">Status</label><select id="f-status" name="status">
                ${['', 'active', 'inactive', 'moved', 'deceased'].map((s) => `<option value="${s}"${s === (b.status || '') ? ' selected' : ''}>${STATUS_LABEL[s]}</option>`).join('')}
              </select></div>
              ${f('status_note', 'Status note', { ph: 'e.g. deceased March 2, 1997' })}
              <label class="check"><input type="checkbox" name="original_member" ${b.original_member ? 'checked' : ''}> Original Member (OM)</label>
              <div class="field wide"><label for="f-notes">Notes</label><textarea id="f-notes" name="notes">${esc(b.notes || '')}</textarea></div>
            </div></div>
          </div>
          <div>
            <div class="card">
              <h2>Average</h2>
              ${avg ? `<div class="avg"><b>${avg.value ?? '—'}</b><span class="tag ${avg.method === '27-game' ? 'green' : 'gold'}">${esc(avg.method)}</span></div>
                <p class="muted small">${esc(avg.note || '')}</p>` : '<p class="muted small">Shown after saving.</p>'}
              <div class="grid" style="grid-template-columns:1fr 1fr">
                ${f('usbc_average', 'USBC average', { type: 'number' })}${f('usbc_average_season', 'Season', { ph: '2025-26' })}
              </div>
              <p class="muted small">27-game average (last three years bowled ÷ 27) is used once she has 3 years bowled with scores; until then her USBC average is used.</p>
            </div>
            <div class="card">
              <h2>Years bowled <span class="muted" id="ycount"></span></h2>
              <div class="years" id="years"></div>
              <div class="row"><input id="newyear" type="number" placeholder="Add a year" style="max-width:140px"><button type="button" class="ghost small" id="addyear">Add</button></div>
              <div class="grid" style="margin-top:12px;grid-template-columns:1fr 1fr">
                ${f('legacy_years_bowled', 'Count from old sheet', { type: 'number' })}
                ${f('games_200', '# of 200 games', { type: 'number' })}
              </div>
              <p class="muted small">Years bowled = the longer of the year list or the old sheet’s count (some early years were never listed).</p>
            </div>
          </div>
        </div>
        <div class="row" style="margin-bottom:24px"><button>${isNew ? 'Add bowler' : inQueue ? 'Save, mark as checked & next →' : 'Save changes'}</button><span class="muted small" id="saved"></span></div>
      </form>
      ${isNew ? '' : `<div class="card"><h2>Tournament scores</h2>
        ${data.results.length ? `<div class="table-wrap"><table><thead><tr><th>Year</th><th class="num">Event 1</th><th class="num">Event 2</th><th class="num">Event 3</th><th class="num">Total</th><th>Placing</th><th>Award</th></tr></thead><tbody>
          ${data.results.map((r) => `<tr><td><a href="#/tournament/${r.year}">${r.year}</a></td><td class="num">${r.event1 ?? ''}</td><td class="num">${r.event2 ?? ''}</td><td class="num">${r.event3 ?? ''}</td><td class="num"><b>${r.total ?? ''}</b></td><td>${esc(r.placing)}</td><td>${esc(r.award)}</td></tr>`).join('')}
          </tbody></table></div>` : '<p class="muted">No scores on record yet. Scores are added from a tournament year’s standings.</p>'}
      </div>
      <div class="card"><h2>Same person as another record?</h2>
        <p class="muted small">Find the other record and merge it into this one. Years bowled and scores are combined, blank fields here are filled from the other record, and the other record is removed.</p>
        <div class="row"><input id="mergefind" placeholder="Search name or GG#" style="max-width:320px"></div>
        <div id="mergefound" style="margin-top:10px"></div>
      </div>`}`;

    const drawYears = () => {
      years.sort((x, y) => x.year - y.year);
      $('#years').innerHTML = years.map((y, i) => `<span class="chip ${y.uncertain ? 'unsure' : ''}" title="${y.uncertain ? 'Marked with ? in the old sheet' : ''}">${y.year}${y.uncertain ? '?' : ''}<button type="button" data-i="${i}" aria-label="Remove ${y.year}">×</button></span>`).join('') || '<span class="muted small">None listed</span>';
      $('#ycount').textContent = years.length ? `(${years.length})` : '';
      $$('#years button').forEach((btn) => btn.addEventListener('click', () => { years.splice(Number(btn.dataset.i), 1); drawYears(); }));
    };
    drawYears();
    const addYear = () => {
      const v = Number($('#newyear').value);
      if (!Number.isInteger(v) || v < 1950 || v > 2100) return toast('Enter a 4-digit year', true);
      if (!years.some((y) => y.year === v)) years.push({ year: v, uncertain: 0 });
      $('#newyear').value = '';
      drawYears();
    };
    $('#addyear').addEventListener('click', addYear);
    $('#newyear').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); addYear(); } });

    const form = $('#bf');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = {};
      for (const el of form.elements) {
        if (!el.name || el.id === 'newyear') continue;
        payload[el.name] = el.type === 'checkbox' ? el.checked : el.value;
      }
      payload.years = years;
      if (inQueue) payload.review_note = '';
      try {
        const saved = await api(isNew ? 'bowlers' : `bowlers/${id}`, { method: isNew ? 'POST' : 'PUT', body: payload });
        toast(inQueue ? 'Saved and marked as checked' : 'Saved');
        if (isNew) location.hash = `#/bowler/${saved.bowler.id}`;
        else if (inQueue) await nextReview(id);
        else render();
      } catch (err) { toast(err.message, true); }
    });
    if (inQueue) $('#q-skip').addEventListener('click', () => nextReview(id));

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
    const clear = $('#clear-review');
    if (clear) clear.addEventListener('click', async () => {
      try { await api(`bowlers/${id}`, { method: 'PUT', body: { review_note: '' } }); toast('Marked as checked'); render(); } catch (err) { toast(err.message, true); }
    });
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
      <h1>Cleanup</h1>
      <p class="muted">Work through one problem at a time. Each fix saves right away; <b>Skip</b> leaves it for later.</p>
      <div class="queues">${Object.entries(QUEUES).map(([k, q]) => `
        <div class="card queue">
          <div class="spread" style="margin-bottom:6px"><h2 style="margin:0">${q.title}</h2><b class="qcount ${c[k] ? 'warn' : 'ok'}">${fmtNum(c[k])}</b></div>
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
    const n = Math.max(p.years.length, p.legacy_years_bowled || 0);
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
          <button type="button" class="ghost small mergehere">Same person: merge into this one</button></div>`)).join('')}
      </div>
      <p class="muted small">Change the number on whoever doesn’t own #${esc(d.gg_number)}. Once no one else shares it, the next one comes up.</p>`;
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
      card.querySelector('.mergehere').addEventListener('click', async () => {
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
      <div class="people">${people.map((p) => personCard(p, `<div class="row" style="margin-top:12px"><button type="button" class="small keep">Keep this one, merge the other${people.length > 2 ? 's' : ''} into it</button></div>`)).join('')}</div>
      <div class="row"><button type="button" class="ghost" id="different">They’re different people</button></div>`;
    $('#q-skip').addEventListener('click', () => goQueue('dups', d.cursor));
    $('#different').addEventListener('click', async () => {
      try { await api('cleanup/not-duplicates', { method: 'POST', body: { ids: people.map((p) => p.id) } }); toast('Marked as different people'); goQueue('dups', d.cursor); } catch (err) { toast(err.message, true); }
    });
    $$('.person').forEach((card) => card.querySelector('.keep').addEventListener('click', async () => {
      const keep = people.find((x) => String(x.id) === card.dataset.p);
      const others = people.filter((x) => x.id !== keep.id);
      if (await mergeInto(keep, others, `Keep ${fullName(keep)} #${keep.gg_number ?? '?'} and merge ${others.length} other record${others.length > 1 ? 's' : ''} into it?`)) goQueue('dups', d.cursor);
    }));
  }

  function unmatchedView(d) {
    const u = d.item;
    const words = u.name.split(/\s+/);
    app.innerHTML = `${queueBar('unmatched', d.left, d.cursor)}
      <h1>Who is “${esc(u.name)}”?</h1>
      <p><a href="#/tournament/${u.year}">${u.year}</a> tournament · Event 1 <b>${u.event1 ?? '—'}</b> · Event 2 <b>${u.event2 ?? '—'}</b> · Event 3 <b>${u.event3 ?? '—'}</b> · Total <b>${u.total ?? '—'}</b></p>
      <h2>Possible bowlers</h2>
      <div class="people">${d.people.map((p) => personCard(p, `
        ${p.years.includes(u.year) ? `<span class="tag green">Listed as bowling in ${u.year}</span>` : ''}
        <div class="row" style="margin-top:12px"><button type="button" class="small pickher">This is her</button></div>`)).join('') || '<p class="muted">No one with a similar name. Search below or add her as a new bowler.</p>'}</div>
      <div class="two">
        <div class="card"><h3>Search for someone else</h3>
          <input id="ufind" placeholder="Name, previous name or GG#"><div id="ufound" style="margin-top:10px"></div></div>
        <div class="card"><h3>Not in the records? Add her</h3>
          <div class="grid" style="grid-template-columns:1fr 1fr">
            <div class="field"><label>First name</label><input id="nf" value="${esc(words[0] || '')}"></div>
            <div class="field"><label>Last name</label><input id="nl" value="${esc(words.slice(1).join(' '))}"></div>
            <div class="field"><label>GG#</label><input id="ng" type="number"></div>
            <div class="field"><label>Club</label><select id="nc">${clubOptions('')}</select></div>
          </div>
          <div class="row"><button type="button" id="addnew">Add bowler with this score</button>
            <button type="button" class="danger small" id="drop">Remove this score</button></div></div>
      </div>`;
    const assign = async (bid) => {
      try { await api(`unmatched/${u.id}/resolve`, { method: 'POST', body: { bowler_id: Number(bid) } }); toast('Score added'); goQueue('unmatched', d.cursor); } catch (err) { toast(err.message, true); }
    };
    $('#q-skip').addEventListener('click', () => goQueue('unmatched', d.cursor));
    $$('.person').forEach((card) => card.querySelector('.pickher').addEventListener('click', () => assign(card.dataset.p)));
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
      <div class="spread"><h1>Tournament years</h1>
        <form id="newyear" class="row"><input name="year" type="number" placeholder="Year" style="max-width:120px" required><button>Open year</button></form></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Year</th><th>Location</th><th>Dates</th><th class="num">Bowled</th><th class="num">With scores</th><th></th></tr></thead>
        <tbody>${list.map((t) => `<tr class="click" data-year="${t.year}">
          <td><a href="#/tournament/${t.year}"><b>${t.year}</b></a></td><td>${esc(t.location || '')}</td><td>${esc(t.dates || '')}</td>
          <td class="num">${fmtNum(t.bowlers)}</td><td class="num">${t.with_scores ? fmtNum(t.with_scores) : ''}</td>
          <td>${t.unmatched ? `<span class="tag red">${t.unmatched} unmatched</span>` : ''}</td></tr>`).join('')}
        </tbody></table></div>`;
    $('#newyear').addEventListener('submit', (e) => { e.preventDefault(); location.hash = `#/tournament/${e.target.year.value}`; });
    $$('tr.click').forEach((tr) => tr.addEventListener('click', () => { location.hash = `#/tournament/${tr.dataset.year}`; }));
  }

  async function tournament(year) {
    setNav('tournaments');
    const t = await api(`tournaments/${year}`);
    const info = t.info;
    const inp = (name, label, wide) => `<div class="field ${wide ? 'wide' : ''}"><label for="t-${name}">${label}</label><input id="t-${name}" name="${name}" value="${esc(info[name] || '')}"></div>`;
    app.innerHTML = `
      <p><a href="#/tournaments">← All years</a></p>
      <h1>${year} Tournament</h1>
      <form id="tf" class="card"><div class="grid">
        ${inp('location', 'Location')}${inp('dates', 'Dates')}${inp('events', 'Events')}${inp('divisions', 'Divisions')}
        <div class="field wide"><label for="t-notes">Notes</label><textarea id="t-notes" name="notes">${esc(info.notes || '')}</textarea></div>
      </div><button>Save year details</button></form>

      <div class="card">
        <h2>Upload standings</h2>
        <p class="muted small">An Excel or CSV file with a <b>Name</b> column (or First / Last), and <b>Event 1</b>, <b>Event 2</b>, <b>Event 3</b> and <b>Total</b> columns. A <b>GG#</b> column is used for matching if there is one. You’ll check every match before anything is saved.</p>
        <div class="drop"><input type="file" id="standings" accept=".xlsx,.xls,.csv"></div>
        <div id="preview"></div>
      </div>

      ${t.unmatched.length ? `<div class="card"><h2>Scores without a bowler (${t.unmatched.length})</h2>
        <p class="muted small">These names from the standings didn’t match exactly one bowler. Pick the right one, or search by name or GG#.</p>
        <div class="table-wrap"><table><thead><tr><th>Name in standings</th><th class="num">Total</th><th>Pick the bowler</th><th></th></tr></thead><tbody>
        ${t.unmatched.map((u) => `<tr data-u="${u.id}"><td><b>${esc(u.name)}</b></td><td class="num">${u.total ?? ''}</td>
          <td>${u.candidates.map((c) => `<button type="button" class="ghost small pick" data-b="${c.id}">${esc(fullName(c))} #${esc(c.gg_number ?? '?')} · ${esc(c.club || '')}</button>`).join(' ')}
            <div class="row" style="margin-top:6px"><input class="find" placeholder="Search name or GG#" style="max-width:220px"><span class="found"></span></div></td>
          <td><button type="button" class="danger small dismiss">Remove</button></td></tr>`).join('')}
        </tbody></table></div></div>` : ''}

      <div class="card">
        <div class="spread"><h2 style="margin:0">Scores (${t.results.length})</h2>${t.results.length ? '<button type="button" class="ghost small" id="csv">Download CSV</button>' : ''}</div>
        ${t.results.length ? `<div class="table-wrap"><table><thead><tr><th class="num">#</th><th>Bowler</th><th>Club</th><th class="num">Event 1</th><th class="num">Event 2</th><th class="num">Event 3</th><th class="num">Total</th><th>Placing</th><th>Award</th><th></th></tr></thead><tbody>
          ${t.results.map((r, i) => `<tr data-r="${r.id}"><td class="num muted">${i + 1}</td><td><a href="#/bowler/${r.bowler_id}">${esc(r.last_name)}, ${esc(r.first_name)}</a> <span class="muted small">#${esc(r.gg_number ?? '')}</span></td><td>${esc(r.club || '')}</td>
            <td class="num">${r.event1 ?? ''}</td><td class="num">${r.event2 ?? ''}</td><td class="num">${r.event3 ?? ''}</td><td class="num"><b>${r.total ?? ''}</b></td>
            <td><input name="placing" value="${esc(r.placing)}" placeholder="—"></td><td><input name="award" value="${esc(r.award)}" placeholder="—"></td>
            <td><button type="button" class="danger small del" title="Delete this score">×</button></td></tr>`).join('')}
          </tbody></table></div>` : '<p class="muted">No scores yet for this year.</p>'}
      </div>
      ${t.bowled_without_scores.length ? `<div class="card"><h2>Bowled, no scores on record (${t.bowled_without_scores.length})</h2>
        <p class="muted small">From the old membership sheet’s list of years.</p>
        <p>${t.bowled_without_scores.map((b) => `<a href="#/bowler/${b.id}">${esc(fullName(b))}</a>`).join(' · ')}</p></div>` : ''}`;

    $('#tf').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      try { await api(`tournaments/${year}`, { method: 'PUT', body }); toast('Year saved'); } catch (err) { toast(err.message, true); }
    });

    // placing / award edit on blur
    $$('tr[data-r]').forEach((tr) => {
      const id = tr.dataset.r;
      const r = t.results.find((x) => String(x.id) === id);
      tr.querySelectorAll('input').forEach((inpEl) => inpEl.addEventListener('change', async () => {
        r[inpEl.name] = inpEl.value;
        try { await api(`results/${id}`, { method: 'PUT', body: r }); toast('Saved'); } catch (err) { toast(err.message, true); }
      }));
      tr.querySelector('.del').addEventListener('click', async () => {
        if (!confirm(`Delete ${r.first_name} ${r.last_name}'s ${year} scores?`)) return;
        try { await api(`results/${id}`, { method: 'DELETE' }); toast('Deleted'); render(); } catch (err) { toast(err.message, true); }
      });
    });

    // unmatched
    $$('tr[data-u]').forEach((tr) => {
      const uid = tr.dataset.u;
      const resolve = async (bid) => {
        try { await api(`unmatched/${uid}/resolve`, { method: 'POST', body: { bowler_id: Number(bid) } }); toast('Score added to bowler'); render(); } catch (err) { toast(err.message, true); }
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
          out.innerHTML = res.bowlers.slice(0, 6).map((b) => `<button type="button" class="ghost small" data-b="${b.id}">${esc(fullName(b))} #${esc(b.gg_number ?? '?')}</button>`).join(' ') || '<span class="muted small">No match</span>';
          out.querySelectorAll('button').forEach((btn) => btn.addEventListener('click', () => resolve(btn.dataset.b)));
        }, 300);
      });
    });

    const csvBtn = $('#csv');
    if (csvBtn) csvBtn.addEventListener('click', () => downloadCsv(`gutter-gussie-${year}-scores.csv`,
      [['GG#', 'Name', 'Club', 'Event 1', 'Event 2', 'Event 3', 'Total', 'Placing', 'Award'],
        ...t.results.map((r) => [r.gg_number, `${r.first_name} ${r.last_name}`, r.club, r.event1, r.event2, r.event3, r.total, r.placing, r.award])]));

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
        gg: findCol(headers, [/^gg/, /gussie/]), e1: findCol(headers, [/event1/, /^e1$/, /game1|series1/]),
        e2: findCol(headers, [/event2/, /^e2$/, /game2|series2/]), e3: findCol(headers, [/event3/, /^e3$/, /game3|series3/]),
        total: findCol(headers, [/total/, /scratch/, /allevents/]),
      };
      if (headerRow < 0) { // no header row: assume Name, Event 1, Event 2, Event 3, Total (like the old Averages sheets)
        col = { name: 0, first: -1, last: -1, gg: -1, e1: 1, e2: 2, e3: 3, total: 4 };
      }
      if (col.name < 0 && (col.first < 0 || col.last < 0)) throw new Error('Couldn’t find a Name column (or First and Last columns).');
      const num = (v) => { const n = Number(String(v ?? '').replace(/,/g, '')); return v === '' || v == null || !Number.isFinite(n) ? null : Math.trunc(n); };
      const items = body.map((r) => ({
        name: col.name >= 0 ? String(r[col.name] ?? '').trim() : `${r[col.first] ?? ''} ${r[col.last] ?? ''}`.trim(),
        gg: col.gg >= 0 ? num(r[col.gg]) : null,
        event1: col.e1 >= 0 ? num(r[col.e1]) : null, event2: col.e2 >= 0 ? num(r[col.e2]) : null,
        event3: col.e3 >= 0 ? num(r[col.e3]) : null, total: col.total >= 0 ? num(r[col.total]) : null,
      })).filter((x) => x.name && !/^name$/i.test(x.name));
      if (!items.length) throw new Error('No bowlers found in that file.');
      const matches = await api('match', { method: 'POST', body: { year, names: items.map((x) => x.name), ggs: items.map((x) => x.gg) } });
      items.forEach((x, i) => { x.match = matches[i].match; x.candidates = matches[i].candidates; x.by = matches[i].by; });
      drawPreview(year, items, sheetName);
    } catch (err) {
      box.innerHTML = `<div class="note red">${esc(err.message)}</div>`;
    }
  }

  function drawPreview(year, items, sheetName) {
    const box = $('#preview');
    const matched = items.filter((x) => x.match).length;
    box.innerHTML = `
      <h3 style="margin-top:16px">Check the matches · sheet “${esc(sheetName)}”</h3>
      <p><span class="tag green">${matched} matched</span><span class="tag red">${items.length - matched} need a pick</span>
        <span class="muted small">Rows left without a bowler are kept in “Scores without a bowler” so they aren’t lost.</span></p>
      <div class="table-wrap"><table><thead><tr><th>Name in file</th><th class="num">E1</th><th class="num">E2</th><th class="num">E3</th><th class="num">Total</th><th>Bowler</th></tr></thead><tbody>
      ${items.map((x, i) => `<tr><td>${esc(x.name)}${x.gg ? ` <span class="muted small">#${x.gg}</span>` : ''}</td>
        <td class="num">${x.event1 ?? ''}</td><td class="num">${x.event2 ?? ''}</td><td class="num">${x.event3 ?? ''}</td><td class="num"><b>${x.total ?? ''}</b></td>
        <td><select data-i="${i}">
          <option value="">— Not matched —</option>
          ${(x.match ? [x.match] : []).concat(x.candidates || []).map((c) => `<option value="${c.id}"${x.match && x.match.id === c.id ? ' selected' : ''}>${esc(fullName(c))} #${esc(c.gg_number ?? '?')} · ${esc(c.club || '')}${c.status === 'deceased' ? ' (deceased)' : ''}</option>`).join('')}
        </select></td></tr>`).join('')}
      </tbody></table></div>
      <div class="row"><button type="button" id="savestandings">Save ${items.length} rows to ${year}</button><button type="button" class="ghost" id="cancelstandings">Cancel</button></div>`;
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
        return id ? { bowler_id: id, ...base } : { name: x.name, candidates: (x.candidates || []).map((c) => c.id), ...base };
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
    setNav('averages');
    const list = await api('averages');
    app.innerHTML = `
      <div class="spread"><h1>27-Game Average List</h1><button type="button" class="ghost" id="csv">Download CSV</button></div>
      <p class="muted small">Bowlers who bowled in the last six years. 3+ years bowled with scores: last three years’ scratch totals ÷ 27. Otherwise their USBC average.</p>
      <div class="search" style="grid-template-columns:2fr 1fr 1fr">
        <input id="aq" placeholder="Filter by name or GG#">
        <select id="aclub">${clubOptions('', 'All clubs')}</select>
        <select id="amethod"><option value="">All</option><option value="27-game">27-game</option><option value="USBC">USBC</option><option value="missing">USBC average needed</option></select>
      </div>
      <p class="muted small" id="acount"></p>
      <div class="table-wrap"><table><thead><tr><th class="num">GG#</th><th>Name</th><th>Club</th><th class="num">Years bowled</th><th class="num">Last bowled</th><th class="num">Average</th><th>From</th></tr></thead><tbody id="abody"></tbody></table></div>`;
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
      $('#acount').textContent = `${rows.length} bowlers`;
      $('#abody').innerHTML = rows.map((r) => `<tr><td class="num">${esc(r.gg_number ?? '')}</td><td><a href="#/bowler/${r.id}">${esc(r.name)}</a></td><td>${esc(r.club || '')}</td>
        <td class="num">${r.years_bowled}</td><td class="num">${r.last_year ?? ''}</td><td class="num"><b>${r.value ?? '—'}</b></td>
        <td><span class="tag ${r.method === '27-game' ? 'green' : r.value == null ? 'red' : 'gold'}">${r.value == null ? 'USBC needed' : esc(r.method)}</span> <span class="muted small">${esc(r.method === '27-game' ? r.note : '')}</span></td></tr>`).join('');
    };
    ['#aq', '#aclub', '#amethod'].forEach((s) => $(s).addEventListener('input', draw));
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
