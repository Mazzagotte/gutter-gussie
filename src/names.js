// Name matching shared by every import (standings upload, champions/Hall of Fame import,
// 200-game lists) and the "Scores without a bowler" cleanup queue.
//
// Every bowler gets a score for how well she fits a name from a list, with plain-English reasons.
// The best one is then:
//   sure   - real name match (exact, previous/maiden name, or a known nickname), clearly ahead of anyone else
//   likely - close (sound-alike spelling, one-letter typo, GG# with a different name...) and clearly ahead: linked, but flagged to check
//   none   - nobody fits well enough, or two people fit about equally: left for the manager to pick, best guesses first
//
// Pure functions only (no database) so it can be tested with `node --test`.

const NICK_GROUPS = [
  'barbara barb barbie', 'deborah deb debbie debra debi', 'katherine kathy kathryn kate katie cathy catherine kathleen kathi kat',
  'susan sue suzanne susie suzie suzy', 'patricia pat patty patti tricia trish', 'cynthia cindy', 'elizabeth liz beth betty betsy lisa eliza',
  'jennifer jen jenny jenn', 'christine chris christina chrissy kristine kris kristina', 'valerie val', 'victoria vicki vicky vickie tori',
  'teresa terri terry theresa teri tess', 'margaret peggy peg maggie marge margie meg', 'judith judy judi', 'sandra sandy',
  'constance connie', 'beverly bev', 'caroline carol carolyn carrie', 'joanne jo joann joan joanna', 'pamela pam', 'rebecca becky becca',
  'samantha sam sammie', 'jacqueline jackie', 'kimberly kim', 'melissa missy mel', 'michelle shelly shelley', 'dorothy dot dottie',
  'abigail abbie abby', 'alexandra alex lexi', 'angela angie', 'amanda mandy', 'stephanie steph', 'rosemary rose rosie',
  'virginia ginny ginger', 'geraldine gerri geri', 'frances fran francie', 'lorraine lori lorie', 'tamara tamera tammy tami',
  'annette ann anne annie anna', 'roberta bobbie bobbi', 'gwendolyn gwen', 'sharon shari sherry',
  'jessica jess jessie', 'nicole nikki nicki niki', 'danielle dani', 'gabrielle gabby', 'kristen kristin kristi kristy krista',
  'josephine josie jo', 'lucille lucy', 'eleanor ellie elly', 'evelyn evie', 'mildred millie', 'charlotte char',
  'cheryl sheryl cheri sherri sheri', 'janet jan', 'janice jan', 'loretta retta', 'roxanne roxy', 'rhonda ronda',
  'dolores delores dee', 'donna donnie', 'vanessa nessa', 'ashley ash', 'courtney court', 'madison maddie', 'mackenzie kenzie',
  'jillian jill', 'leanne lee', 'marilyn mari', 'linda lindy', 'jeanette jeanie jean', 'wilma willie', 'lavonne vonnie',
  'shannon shan', 'brittany britt', 'allison ally allie alison', 'kaitlyn katelyn caitlin kaitlin', 'tiffany tiff',
];
const NICK = new Map();
for (const g of NICK_GROUPS) {
  const names = g.split(' ');
  for (const n of names) {
    if (!NICK.has(n)) NICK.set(n, new Set());
    for (const m of names) NICK.get(n).add(m);
  }
}
const SUFFIX = new Set(['jr', 'sr', 'ii', 'iii', 'iv']);

// lower case, accents removed, only letters, spaces and hyphens
export function normName(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[’'`.]/g, '').replace(/[^a-z\s-]/g, ' ').replace(/\s+/g, ' ').trim();
}

// A rough "sounds like" key: Kelsey / Kelsie / Kelsee / Kelsi all give the same key, as do Sharon / Sharron,
// Cheryl / Sheryl, Christine / Kristine, Phillips / Philips.
export function soundKey(word) {
  let w = normName(word).replace(/[\s-]/g, '');
  if (!w) return '';
  w = w.replace(/^chr/, 'kr').replace(/^kn/, 'n').replace(/^wr/, 'r').replace(/^ps/, 's')
    .replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/ch/g, 'sh').replace(/c(?=[eiy])/g, 's').replace(/c/g, 'k')
    .replace(/q/g, 'k').replace(/x/g, 'ks').replace(/z/g, 's').replace(/th/g, 't').replace(/wh/g, 'w')
    .replace(/([^aeiouy])h/g, '$1')
    .replace(/(ie|ee|ey|ea|ei|i|y)$/, 'I');
  const head = w[0];
  const rest = w.slice(1).replace(/[aeiouy]+/g, 'a').replace(/(.)\1+/g, '$1');
  return (head + rest).replace(/(.)\1+/g, '$1');
}

// Damerau edit distance, capped (returns cap+1 when further apart)
export function editDistance(a, b, cap = 2) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > cap) return cap + 1;
  }
  return d[a.length][b.length];
}
// how many typos a name of this length may have and still count as "close"
const typoAllowance = (w) => (w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0);
const closeSpelling = (a, b) => {
  const cap = Math.min(typoAllowance(a), typoAllowance(b));
  return cap > 0 && editDistance(a, b, cap) <= cap;
};

const pieces = (name) => {
  const n = normName(name);
  const out = new Set();
  if (n) { out.add(n); out.add(n.replace(/-/g, ' ')); }
  for (const p of n.split(/[\s-]+/)) if (p.length > 1 && !SUFFIX.has(p)) out.add(p);
  return out;
};

// A name as written on a list: "Kelsey Strand", "STRAND, KELSEY", "K. Strand", "Barbara (Barb) Smith",
// "Amy Eggleston (McDonald)", "Mary Ann Smith-Jones Jr."
export function parseListName(raw) {
  let s = String(raw || '').trim();
  const alts = [];
  s = s.replace(/\(([^)]*)\)|"([^"]*)"|“([^”]*)”/g, (_, a, b, c) => { alts.push(a || b || c || ''); return ' '; });
  const comma = s.split(',');
  if (comma.length === 2 && !SUFFIX.has(normName(comma[1]))) s = `${comma[1]} ${comma[0]}`;
  else if (comma.length > 2) s = comma.join(' ');
  const words = normName(s).split(' ').filter((w) => w && w !== '-' && !SUFFIX.has(w));
  const altWords = new Set(alts.flatMap((a) => normName(a).split(' ')).filter((w) => w.length > 1));
  if (words.length === 0) return { raw: String(raw || ''), first: '', firsts: new Set(), lasts: new Set(), altWords, initial: false, key: '' };
  if (words.length === 1) return { raw: String(raw || ''), first: '', firsts: new Set(), lasts: pieces(words[0]), altWords, initial: false, key: '' };
  const first = words[0];
  const firsts = new Set([first]);
  const lasts = new Set();
  for (const p of pieces(words.slice(1).join(' '))) lasts.add(p);
  if (words.length >= 3) firsts.add(`${words[0]} ${words[1]}`); // "Mary Ann"
  const key = first.length > 1 ? `${first} ${words.slice(1).join(' ')}` : '';
  return { raw: String(raw || ''), first, firsts, lasts, altWords, initial: first.length === 1, key };
}
// the key a remembered name is stored under: "STRAND, KELSEY" and "Kelsey Strand" share one
export const aliasKey = (raw) => parseListName(raw).key;

const yearOf = (d) => { const m = String(d || '').match(/(\d{4})/); return m ? Number(m[1]) : null; };
export const clubKey = (c) => normName(c).replace(/\b(co|county|lanes|bowl|bowling|club)\b/g, '').replace(/\s+/g, ' ').trim();

// person: { id, gg_number, first_name, last_name, previous_names, club, status, deceased_date, qualified_date, years: [..] }
export function profile(p) {
  const firstRaw = String(p.first_name || '');
  const inside = [...firstRaw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  const firstWords = normName(firstRaw.replace(/\([^)]*\)/g, ' ')).split(' ').filter((w) => w.length > 1);
  const firstMain = firstWords[0] || normName(firstRaw).slice(0, 1);
  const firsts = new Set(firstWords.slice(0, 1));
  if (firstWords.length > 1) firsts.add(firstWords.join(' '));
  for (const i of inside) for (const w of normName(i).split(' ')) if (w.length > 1) firsts.add(w);
  const nick = new Set();
  for (const f of firsts) for (const n of NICK.get(f) || []) if (!firsts.has(n)) nick.add(n);

  const lastRaw = String(p.last_name || '');
  const lastInside = [...lastRaw.matchAll(/\(([^)]*)\)/g)].map((m) => m[1]);
  const current = pieces(lastRaw.replace(/\([^)]*\)/g, ' '));
  const previous = new Set();
  for (const n of [...lastInside, ...String(p.previous_names || '').split(/[,;/]/)]) for (const w of pieces(n)) if (!current.has(w)) previous.add(w);
  return {
    ...p, firstMain, firsts, nick, current, previous,
    firstSounds: new Set([...firsts].map(soundKey)),
    surnameSounds: new Map([...current, ...previous].filter((w) => w.length >= 3).map((w) => [soundKey(w), w])),
    clubKey: clubKey(p.club),
    yearsSet: new Set((p.years || []).map(Number)),
    lastYear: (p.years || []).length ? Math.max(...p.years.map(Number)) : null,
    results: p.results || {}, // { 2024: { event1, event2, event3, total } }
    statusWord: String(p.status || '').toLowerCase(),
    qualifiedYear: yearOf(p.qualified_date),
    deceasedYear: yearOf(p.deceased_date),
  };
}

// Build once per request: all members, indexed so a name only gets scored against plausible people.
// aliases: [{ alias_key, bowler_id, alias }] names a person linked by hand before
export function buildIndex(people, aliases = []) {
  const all = people.map(profile);
  const byId = new Map(all.map((p) => [p.id, p]));
  const remembered = new Map();
  for (const a of aliases) {
    if (!a.alias_key || !byId.has(a.bowler_id)) continue;
    if (!remembered.has(a.alias_key)) remembered.set(a.alias_key, new Map());
    remembered.get(a.alias_key).set(a.bowler_id, a.alias || a.alias_key);
  }
  const bySurname = new Map(), bySound = new Map(), byGg = new Map(), byLen = new Map();
  const add = (m, k, p) => { if (!k) return; if (!m.has(k)) m.set(k, new Set()); m.get(k).add(p); };
  for (const p of all) {
    for (const s of [...p.current, ...p.previous]) {
      add(bySurname, s, p);
      add(byLen, s.length, s);
    }
    for (const k of p.surnameSounds.keys()) add(bySound, k, p);
    if (p.gg_number != null) add(byGg, Number(p.gg_number), p);
  }
  return { all, byId, bySurname, bySound, byGg, byLen, remembered };
}

function lookup(index, q, gg) {
  const out = new Set();
  const take = (set) => { for (const p of set || []) out.add(p); };
  for (const l of [...q.lasts, ...q.altWords]) {
    take(index.bySurname.get(l));
    if (l.length >= 3) take(index.bySound.get(soundKey(l)));
    const cap = typoAllowance(l);
    if (cap) {
      for (let len = l.length - cap; len <= l.length + cap; len++) {
        for (const s of index.byLen.get(len) || []) if (s !== l && s[0] === l[0] && editDistance(l, s, cap) <= cap) take(index.bySurname.get(s));
      }
    }
  }
  if (gg != null) take(index.byGg.get(Number(gg)));
  for (const id of (q.key && index.remembered.get(q.key)?.keys()) || []) out.add(index.byId.get(id));
  return [...out];
}

function scoreLast(q, p) {
  let best = { pts: 0, kind: '', text: '' };
  const better = (pts, kind, text) => { if (pts > best.pts) best = { pts, kind, text }; };
  for (const l of q.lasts) {
    if (p.current.has(l)) better(l.includes(' ') || l === normName(p.last_name) ? 45 : 38, 'exact', 'Last name matches');
    if (p.previous.has(l)) better(40, 'exact', `Previous name ${cap(l)}`);
    for (const s of [...p.current, ...p.previous]) {
      if (s.length >= 3 && l.length >= 3 && soundKey(s) === soundKey(l) && s !== l) better(30, 'fuzzy', `Last name sounds alike (${cap(l)} / ${cap(s)})`);
      else if (s !== l && s[0] === l[0] && closeSpelling(s, l)) better(27, 'fuzzy', `Last name spelled close (${cap(l)} / ${cap(s)})`);
    }
  }
  for (const a of q.altWords) {
    if (p.current.has(a) || p.previous.has(a)) better(40, 'exact', `Name in brackets matches (${cap(a)})`);
  }
  return best;
}

function scoreFirst(q, p) {
  if (!q.first) return { pts: 0, kind: 'none', text: '' };
  if (q.initial) {
    return p.firstMain.startsWith(q.first) ? { pts: 12, kind: 'initial', text: `Initial ${q.first.toUpperCase()}.` }
      : { pts: -20, kind: 'wrong', text: `Different first initial (${cap(p.firstMain)})` };
  }
  for (const f of q.firsts) if (p.firsts.has(f)) return { pts: 40, kind: 'exact', text: 'First name matches' };
  for (const a of q.altWords) if (p.firsts.has(a)) return { pts: 36, kind: 'nickname', text: `Name in brackets matches (${cap(a)})` };
  for (const f of q.firsts) if (p.nick.has(f)) return { pts: 34, kind: 'nickname', text: `Nickname (${cap(f)} / ${cap(p.firstMain)})` };
  for (const a of q.altWords) if (p.nick.has(a)) return { pts: 32, kind: 'nickname', text: `Nickname (${cap(a)} / ${cap(p.firstMain)})` };
  const f = q.first, m = p.firstMain;
  if (f.length >= 3 && p.firstSounds.has(soundKey(f))) return { pts: 30, kind: 'fuzzy', text: `First name sounds alike (${cap(f)} / ${cap(m)})` };
  if (m && closeSpelling(f, m)) return { pts: 27, kind: 'fuzzy', text: `First name spelled close (${cap(f)} / ${cap(m)})` };
  if (f.length >= 3 && m.length >= 3 && (m.startsWith(f) || f.startsWith(m))) return { pts: 22, kind: 'fuzzy', text: `Short form (${cap(f)} / ${cap(m)})` };
  return { pts: -15, kind: 'wrong', text: `Different first name (${cap(m)})` };
}

const cap = (s) => String(s).replace(/(^|[\s-])([a-z])/g, (_, a, b) => a + b.toUpperCase());

const fmt = (n) => Number(n).toLocaleString('en-US');
const clubFits = (a, b) => a && b && (a === b || a.includes(b) || b.includes(a));

// Score one person. ctx:
//   year, club, gg                 from the list
//   partnerClub                    club of a doubles partner who is already matched
//   score: { kind, value }         a champion score: 'ae_scratch' must equal her scratch total that year;
//                                  'ae_hdcp' must be her scratch total + 9 × a handicap
//   events: { event1, event2, event3, total, otherScoresCount }  scores from a standings row
//   remembered: Map(id → alias)    people this exact name was linked to by hand before
export function scorePerson(q, p, ctx = {}) {
  const reasons = [];
  const warn = [];
  let pts = 0;
  let proof = false; // scores or a remembered link: strong enough to settle a close spelling
  const ggMatch = ctx.gg != null && p.gg_number != null && Number(ctx.gg) === Number(p.gg_number);
  if (ggMatch) { pts += 100; reasons.push('GG# matches'); }
  else if (ctx.gg != null && p.gg_number != null) { pts -= 15; warn.push(`Different GG# (#${p.gg_number})`); }
  const remembered = ctx.remembered && ctx.remembered.get(p.id);
  if (remembered) { pts += 50; proof = true; reasons.push(`Linked to her by hand before (“${remembered}”)`); }
  const last = scoreLast(q, p);
  const first = scoreFirst(q, p);
  pts += last.pts + first.pts;
  if (last.text) reasons.push(last.text);
  if (first.kind === 'wrong') { if (first.text) warn.push(first.text); } else if (first.text) reasons.push(first.text);
  const club = clubKey(ctx.club);
  if (club && p.clubKey) {
    if (clubFits(p.clubKey, club)) { pts += 12; reasons.push(`Same club (${p.club})`); }
    else { pts -= 6; warn.push(`Different club (${p.club})`); }
  }
  const partner = clubKey(ctx.partnerClub);
  if (partner && p.clubKey && clubFits(p.clubKey, partner) && !clubFits(p.clubKey, club)) { pts += 10; reasons.push(`Same club as her doubles partner (${p.club})`); }
  let hard = false;
  const year = Number(ctx.year) || null;
  if (year) {
    if (p.yearsSet.has(year)) { pts += 10; reasons.push(`Bowled ${year}`); }
    else if (p.yearsSet.size) {
      // not that year, but how close? Bowling around then makes her likely; not for decades makes her unlikely.
      // (Only from years on record: no years at all says nothing, since older years are patchy.)
      const near = [...p.yearsSet].reduce((b, y) => (Math.abs(y - year) < Math.abs(b - year) ? y : b));
      if (Math.abs(near - year) <= 2) { pts += 6; reasons.push(`Bowled ${near}`); }
      else if (Math.abs(near - year) > 10) { pts -= 8; warn.push(`Nearest year bowled: ${near}`); }
    }
    if (p.qualifiedYear && p.qualifiedYear > year) { pts -= 30; hard = true; warn.push(`Joined in ${p.qualifiedYear}, after ${year}`); }
    if (p.deceasedYear && p.deceasedYear < year) { pts -= 50; hard = true; warn.push(`Died in ${p.deceasedYear}`); }
    // status words (no date): only count for years after the last one she's on record for
    const after = !p.lastYear || year > p.lastYear;
    const since = p.lastYear ? ` (last on record ${p.lastYear})` : '';
    if (!p.deceasedYear && p.statusWord.includes('deceased') && after) {
      if (p.lastYear) { pts -= 40; hard = true; } else pts -= 20;
      warn.push(`Marked deceased${since}`);
    } else if (p.statusWord.includes('moved') && after) { pts -= 6; warn.push(`Marked moved${since}`); }
    else if (p.statusWord.includes('inactive') && after) { pts -= 4; warn.push(`Marked inactive${since}`); }

    // scores as a fingerprint
    const r = p.results[year];
    if (ctx.score && ctx.score.value != null && r && r.total != null) {
      const v = Number(ctx.score.value);
      if (ctx.score.kind === 'ae_scratch') {
        if (v === r.total) { pts += 40; proof = true; reasons.push(`Scratch total ${fmt(v)} matches her ${year} scores`); }
        else { pts -= 25; warn.push(`Her ${year} scratch total is ${fmt(r.total)}, not ${fmt(v)}`); }
      } else if (ctx.score.kind === 'ae_hdcp') {
        const diff = v - r.total;
        if (diff >= 0 && diff % 9 === 0 && diff / 9 <= 120) { pts += 12; reasons.push(`Fits her ${year} scratch total (${fmt(r.total)} + ${diff / 9} handicap a game)`); }
        else { pts -= 15; warn.push(`Doesn’t fit her ${year} scratch total (${fmt(r.total)})`); }
      }
    }
    const e = ctx.events;
    if (e && r) {
      const same = ['event1', 'event2', 'event3'].every((k) => (e[k] ?? null) === (r[k] ?? null)) && [e.event1, e.event2, e.event3].some((x) => x != null);
      if (same) { pts += 40; proof = true; reasons.push(`Same scores already on her ${year} record`); }
      else if (e.otherScoresCount) { pts -= 20; warn.push(`Already has other ${year} scores (total ${r.total ?? '—'})`); }
    }
  }
  return { id: p.id, person: p, pts, last, first, ggMatch, hard, proof, reasons, warn };
}

// Match one name. Returns { match_id, confidence: 'sure'|'likely'|'none', reasons, warn, candidates: [{id, pts, reasons, warn}] }
// ctx.exclude: ids already taken by other rows of the same list (see matchList).
export function matchName(index, rawName, ctx = {}) {
  const q = typeof rawName === 'string' ? parseListName(rawName) : rawName;
  const remembered = (q.key && index.remembered && index.remembered.get(q.key)) || null;
  const pool = lookup(index, q, ctx.gg);
  const all = pool.map((p) => scorePerson(q, p, { ...ctx, remembered }))
    .filter((s) => s.ggMatch || s.last.pts > 0 || s.proof)
    .sort((a, b) => b.pts - a.pts || (a.person.last_name || '').localeCompare(b.person.last_name || ''));
  const exclude = ctx.exclude || new Set();
  const scored = all.filter((s) => !exclude.has(s.id));
  const takenTop = all[0] && exclude.has(all[0].id) ? all[0] : null;
  const top = scored[0];
  // a rival only counts if her first name could also fit (Barbara Wade is no rival for "S. Wade")
  const second = top && scored.slice(1).find((s) => s.first.kind !== 'wrong' || top.first.kind === 'wrong' || s.ggMatch);
  const margin = top ? top.pts - (second ? second.pts : 0) : 0;
  let confidence = 'none';
  if (top && !top.hard) {
    const realName = top.last.kind === 'exact' && ['exact', 'nickname'].includes(top.first.kind);
    const initialInClub = top.last.kind === 'exact' && top.first.kind === 'initial' && top.reasons.some((r) => r.startsWith('Same club'));
    const nameFits = top.last.pts > 0 && top.first.kind !== 'wrong' && top.first.kind !== 'none';
    // the only one who could fit that was bowling then: that year, or within two years of it
    // (e.g. "D. Morton" in 2024: Deborah bowled 2022-2025, Debra hasn't bowled in decades)
    const active = (s) => ctx.year && [...s.person.yearsSet].some((y) => Math.abs(y - ctx.year) <= 2);
    const rivals = scored.slice(1).filter((s) => s.first.kind !== 'wrong' && s.last.pts > 0);
    const onlyOneBowled = active(top) && !rivals.some(active) && top.last.kind === 'exact'
      && ['exact', 'nickname', 'initial'].includes(top.first.kind) && !top.warn.some((w) => w.startsWith('Different club'));
    const onlyRemembered = remembered && remembered.size === 1 && remembered.has(top.id);
    // written exactly as on her record, and the others only fit by nickname (Deborah vs Debra)
    const onlyExact = realName && top.first.kind === 'exact' && !rivals.some((s) => s.first.kind === 'exact' && s.last.kind === 'exact');
    if (top.ggMatch && realName) confidence = 'sure';
    else if (onlyRemembered) confidence = 'sure';
    else if (top.proof && (nameFits || top.ggMatch) && margin >= 15) confidence = 'sure';
    else if ((realName || initialInClub) && margin >= 15) confidence = 'sure';
    else if (onlyExact && margin >= 6) confidence = 'sure';
    else if (onlyOneBowled) confidence = 'sure';
    else if (top.ggMatch && (!second || !second.ggMatch)) confidence = 'likely';
    else if (nameFits && top.pts >= 55 && margin >= 10) confidence = 'likely';
  }
  const extraWarn = [];
  if (takenTop) {
    // her best match is already on another row of this list: never more than "likely", and say so
    if (confidence === 'sure') confidence = 'likely';
    extraWarn.push(`${takenTop.person.first_name} ${takenTop.person.last_name} is already matched to another row of this list`);
  }
  const pick = confidence === 'none' ? null : top;
  return {
    name: q.raw,
    match_id: pick ? pick.id : null,
    confidence,
    pts: pick ? pick.pts : null,
    reasons: pick ? pick.reasons : [],
    warn: [...(pick ? pick.warn : []), ...extraWarn],
    candidates: scored.slice(0, 8).map((s) => ({ id: s.id, pts: s.pts, reasons: s.reasons, warn: s.warn })),
  };
}

// A whole list (one standings sheet): each member can only be on it once. Rows are settled strongest first;
// a later row whose best match is already taken is matched again without her and flagged.
// rows: [{ name, ctx }]  →  results in the same order
export function matchList(index, rows) {
  const rank = { sure: 2, likely: 1, none: 0 };
  const first = rows.map((r, i) => ({ i, m: matchName(index, r.name, r.ctx || {}) }));
  const order = [...first].sort((a, b) => rank[b.m.confidence] - rank[a.m.confidence] || (b.m.pts ?? -1e9) - (a.m.pts ?? -1e9) || a.i - b.i);
  const taken = new Map(); // id → row index
  const out = new Array(rows.length);
  for (const { i, m } of order) {
    let res = m;
    // her match, or the person she was closest to, is already on an earlier-settled row: try again without them
    const hit = [m.match_id, ...m.candidates.map((c) => c.id)].find((id) => id != null && taken.has(id));
    if (hit != null) {
      res = matchName(index, rows[i].name, { ...(rows[i].ctx || {}), exclude: new Set(taken.keys()) });
      const j = taken.get(hit);
      if (aliasKey(rows[j].name) && aliasKey(rows[j].name) === aliasKey(rows[i].name)) res.warn.push(`Same name as row ${j + 1}: a duplicate row?`);
    }
    if (res.match_id != null) taken.set(res.match_id, i);
    out[i] = res;
  }
  return out;
}

// one line for the screen, e.g. "First name sounds alike (Kelsie / Kelsey) · Same club (Ada County)"
export const explain = (m) => [...(m.reasons || []), ...(m.warn || [])].join(' · ');
