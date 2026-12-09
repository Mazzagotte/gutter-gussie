/* Home page "By the numbers" strip. The counts come from the Director Portal through /api/public/stats,
   so nothing here is typed in. If the call fails, the strip hides itself rather than showing dashes. */
(async () => {
  const strip = document.getElementById('by-the-numbers');
  if (!strip) return;
  let s;
  try {
    const res = await fetch('/api/public/stats');
    if (!res.ok) throw 0;
    s = await res.json();
  } catch (e) { strip.hidden = true; return; }

  const fmt = (n) => Number(n).toLocaleString('en-US');
  // Totals still being cleaned up (duplicate records, "Needs data") show rounded down, e.g. 13,600+.
  const roundDown = (n) => (n >= 1000 ? fmt(Math.floor(n / 100) * 100) + '+' : fmt(n));
  const shown = {
    total_members: roundDown(s.total_members),
    active_members: fmt(s.active_members),
    annual_tournaments: s.annual_tournaments == null ? '' : fmt(s.annual_tournaments),
    games_200: roundDown(s.games_200),
    new_members: fmt(s.new_members),
  };
  for (const dd of strip.querySelectorAll('[data-stat]')) {
    const v = shown[dd.dataset.stat];
    if (v) dd.textContent = v; else dd.closest('.gg-stat').hidden = true;
  }

  if (s.active_from && s.active_to) {
    document.getElementById('gg-active-note').textContent = `Bowled a tournament, ${s.active_from}–${s.active_to}`;
  }
  document.getElementById('gg-new-label').textContent = `New Gussies in ${s.new_members_year}`;

  // "Seventy tournaments of Gussies." follows the latest annual number.
  const ones = ['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
    'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
  const tens = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
  const words = (n) => (n < 20 ? ones[n] : tens[Math.floor(n / 10)] + (n % 10 ? '-' + ones[n % 10] : ''));
  const n = s.annual_tournaments;
  if (n > 0 && n < 100) {
    const w = words(n);
    document.getElementById('gg-stats-title').textContent = `${w[0].toUpperCase()}${w.slice(1)} tournaments of Gussies.`;
  }

  if (s.as_of) {
    const [y, m, d] = s.as_of.split('-').map(Number);
    const date = new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    document.getElementById('gg-stats-note').textContent = `As of ${date}. Club records are still being rebuilt, so some totals will grow.`;
  }
})();
