import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildIndex, matchName, soundKey, parseListName } from '../src/names.js';

const people = [
  { id: 1, gg_number: 14163, first_name: 'Kelsey', last_name: 'Strand', club: 'Ada County', qualified_date: '2024-04-07', years: [2024, 2025, 2026] },
  { id: 2, gg_number: 9001, first_name: 'Karen', last_name: 'Strand', club: 'Pocatello', qualified_date: '1990-01-01', years: [1995] },
  { id: 3, gg_number: 500, first_name: 'Barbara', last_name: 'Smith', club: 'Nampa', years: [2022] },
  { id: 4, gg_number: 501, first_name: 'Amy', last_name: 'Eggleston', previous_names: 'McDonald', club: 'Ada County', years: [2023] },
  { id: 5, gg_number: 502, first_name: 'Adra', last_name: 'Jones', club: 'Emmett', years: [2021] },
  { id: 6, gg_number: 8362, first_name: 'Linda', last_name: 'Seelhoff', club: 'Jerome', years: [2010] },
  { id: 7, gg_number: 600, first_name: 'Mary', last_name: 'Miller', club: 'Buhl', years: [2024] },
  { id: 8, gg_number: 601, first_name: 'Mary', last_name: 'Miller', club: 'Malad', years: [2001] },
  { id: 9, gg_number: 700, first_name: 'Sue', last_name: 'Hall', club: 'Salmon', qualified_date: '2026-01-10', years: [2026] },
  { id: 10, gg_number: 701, first_name: 'Cheryl', last_name: 'Lee', club: 'Malad', years: [2019] },
  { id: 11, gg_number: 702, first_name: 'Deanna', last_name: 'Morton', club: 'Ada County', years: [2024] },
  { id: 12, gg_number: 703, first_name: 'Jo Ann', last_name: 'Smith-Jones', club: 'Filer', years: [2012] },
];
const index = buildIndex(people);
const m = (name, ctx) => matchName(index, name, ctx);

test('sound keys line up spellings that sound the same', () => {
  assert.equal(soundKey('Kelsey'), soundKey('Kelsie'));
  assert.equal(soundKey('Kelsey'), soundKey('Kelsee'));
  assert.equal(soundKey('Cheryl'), soundKey('Sheryl'));
  assert.equal(soundKey('Christine'), soundKey('Kristine'));
  assert.notEqual(soundKey('Kelsey'), soundKey('Karen'));
});

test('parses list formats', () => {
  const p = parseListName('STRAND, KELSEY');
  assert.equal(p.first, 'kelsey');
  assert.ok(p.lasts.has('strand'));
  assert.ok(parseListName('Amy Eggleston (McDonald)').altWords.has('mcdonald'));
  assert.ok(parseListName('Mary Miller Jr.').lasts.has('miller'));
});

test('exact name is sure', () => {
  const r = m('Kelsey Strand');
  assert.equal(r.match_id, 1);
  assert.equal(r.confidence, 'sure');
});

test('"Last, First" and capitals', () => assert.equal(m('STRAND, KELSEY').match_id, 1));

test('initial needs the club to pick between two K. Strands', () => {
  assert.equal(m('K. Strand').confidence, 'none');
  const r = m('K. Strand', { club: 'Ada County' });
  assert.equal(r.match_id, 1);
  assert.equal(r.confidence, 'sure');
});

test('sound-alike first name links but is flagged', () => {
  const r = m('Kelsie Strand');
  assert.equal(r.match_id, 1);
  assert.equal(r.confidence, 'likely');
  assert.match(r.reasons.join(' '), /sounds alike/);
});

test('nickname is sure', () => {
  const r = m('Barb Smith');
  assert.equal(r.match_id, 3);
  assert.equal(r.confidence, 'sure');
});

test('previous (maiden) name finds her', () => {
  const r = m('Amy McDonald');
  assert.equal(r.match_id, 4);
  assert.equal(r.confidence, 'sure');
  assert.equal(m('Amy Eggleston (McDonald)').match_id, 4);
});

test('one-letter typo in first name is likely', () => {
  const r = m('Abra Jones');
  assert.equal(r.match_id, 5);
  assert.equal(r.confidence, 'likely');
});

test('typo in last name is likely', () => {
  const r = m('Linda Seeloff');
  assert.equal(r.match_id, 6);
  assert.equal(r.confidence, 'likely');
});

test('two people with the same name: bowled that year is only "likely"', () => {
  assert.equal(m('Mary Miller').confidence, 'none');
  const r = m('Mary Miller', { year: 2024 });
  assert.equal(r.match_id, 7);
  assert.equal(r.confidence, 'sure'); // only one Mary Miller bowled 2024
  const c = m('Mary Miller', { year: 2024, club: 'Buhl' });
  assert.equal(c.confidence, 'sure');
});

test('initial: the only one who bowled that year is sure', () => {
  const idx2 = buildIndex([
    { id: 1, first_name: 'Debra', last_name: 'Morton', club: 'Ada County', qualified_date: '1984-11-17', years: [] },
    { id: 2, first_name: 'Deborah', last_name: 'Morton', club: 'Ada County', qualified_date: '2021-12-15', years: [2022, 2023, 2024] },
  ]);
  const r = matchName(idx2, 'D. Morton', { club: 'Ada County', year: 2024 });
  assert.equal(r.match_id, 2);
  assert.equal(r.confidence, 'sure');
  // 2019: Deborah hadn't joined yet (qualified 2021), so it can only be Debra
  assert.equal(matchName(idx2, 'D. Morton', { club: 'Ada County', year: 2019 }).match_id, 1);
});

test('"Deb Morton" in 2024 is the Morton bowling lately, even before 2024 results are in', () => {
  const idx3 = buildIndex([
    { id: 1, first_name: 'Debra', last_name: 'Morton', club: 'Ada County', qualified_date: '1984-11-17', years: [1985, 1986] },
    { id: 2, first_name: 'Deborah', last_name: 'Morton', club: 'Ada County', qualified_date: '2021-12-15', years: [2022, 2023] },
  ]);
  const r = matchName(idx3, 'Deb Morton', { year: 2024 });
  assert.equal(r.match_id, 2);
  assert.equal(r.confidence, 'sure');
  assert.match(r.candidates.find((c) => c.id === 1).warn.join(' '), /Nearest year bowled: 1986/);
  assert.equal(matchName(idx3, 'Deb Morton', { year: 1986 }).match_id, 1);
});

test('joined after the year is never sure', () => {
  const r = m('Sue Hall', { year: 2024 });
  assert.notEqual(r.confidence, 'sure');
  assert.match(r.candidates[0].warn.join(' '), /Joined in 2026/);
});

test('different first name is not matched but is suggested', () => {
  const r = m('Wendy Strand');
  assert.equal(r.confidence, 'none');
  assert.ok(r.candidates.some((c) => c.id === 1));
});

test('GG# with the right name is sure; with a different name it is flagged', () => {
  assert.equal(m('Kelsey Strand', { gg: 14163 }).confidence, 'sure');
  const r = m('Sheryl Lee', { gg: 14163 });
  assert.equal(r.match_id, 1);
  assert.equal(r.confidence, 'likely');
});

test('sound-alike Sheryl/Cheryl, Christine/Kristine style', () => {
  const r = m('Sheryl Lee');
  assert.equal(r.match_id, 10);
});

test('doubles initial with club: D. Morton', () => {
  assert.equal(m('D. Morton', { club: 'Ada County' }).match_id, 11);
});

test('hyphenated last name and two-word first name', () => {
  assert.equal(m('Jo Ann Smith-Jones').confidence, 'sure');
  assert.equal(m('Joann Jones').match_id, 12);
});

test('nobody close', () => assert.equal(m('Zelda Quark').candidates.length, 0));

// ---- remembered names, scores, status, partners, one per list ----
import { matchList, aliasKey } from '../src/names.js';

const town = [
  { id: 21, first_name: 'Kym', last_name: 'Lewis', previous_names: '', club: 'Mini-Cassia', years: [2022] },
  { id: 22, first_name: 'Kim', last_name: 'Lewis', club: 'Mini-Cassia', years: [2022] },
  { id: 23, first_name: 'Mallory', last_name: 'Tobbe', club: 'Ada County', years: [2024], results: { 2024: { event1: 640, event2: 610, event3: 660, total: 1910 } } },
  { id: 24, first_name: 'Mallory', last_name: 'Tobbe', club: 'Nampa', years: [2024], results: { 2024: { event1: 500, event2: 500, event3: 500, total: 1500 } } },
  { id: 25, first_name: 'Ruth', last_name: 'Ames', club: 'Weiser', status: 'deceased', years: [1990, 1995] },
  { id: 26, first_name: 'Ruth', last_name: 'Ames', club: 'Weiser', years: [2023] },
  { id: 27, first_name: 'Ann', last_name: 'Ward', club: 'Buhl', status: 'moved', years: [2001] },
  { id: 28, first_name: 'Shari', last_name: 'Greenwalt', club: 'Caldwell', years: [2024] },
  { id: 29, first_name: 'Sara', last_name: 'Greenwalt', club: 'Nampa', years: [2024] },
];

test('a name linked by hand before matches again, even when it doesn’t look like her', () => {
  const idx = buildIndex(town, [{ alias_key: aliasKey('Kym Son'), bowler_id: 21, alias: 'Kym Son' }]);
  const r = matchName(idx, 'SON, KYM', { year: 2023 });
  assert.equal(r.match_id, 21);
  assert.equal(r.confidence, 'sure');
  assert.match(r.reasons.join(' '), /Linked to her by hand before/);
});

test('All Events Scratch score picks the bowler whose scores add up', () => {
  const idx = buildIndex(town);
  assert.equal(matchName(idx, 'Mallory Tobbe', { year: 2024 }).confidence, 'none'); // two of her, both bowled
  const r = matchName(idx, 'Mallory Tobbe', { year: 2024, score: { kind: 'ae_scratch', value: 1910 } });
  assert.equal(r.match_id, 23);
  assert.equal(r.confidence, 'sure');
  const h = matchName(idx, 'Mallory Tobbe', { year: 2024, score: { kind: 'ae_hdcp', value: 1910 + 9 * 20 } });
  assert.equal(h.match_id, 23);
});

test('scores fix a misspelled name', () => {
  const idx = buildIndex(town);
  const r = matchName(idx, 'Malory Tobe', { year: 2024, score: { kind: 'ae_scratch', value: 1910 } });
  assert.equal(r.match_id, 23);
  assert.equal(r.confidence, 'sure');
});

test('the same standings scores already on record settle it', () => {
  const idx = buildIndex(town);
  const r = matchName(idx, 'Mallory Tobbe', { year: 2024, events: { event1: 500, event2: 500, event3: 500 } });
  assert.equal(r.match_id, 24);
  assert.equal(r.confidence, 'sure');
});

test('deceased with no date: never for years after her last one', () => {
  const idx = buildIndex(town);
  const r = matchName(idx, 'Ruth Ames', { year: 2024 });
  assert.equal(r.match_id, 26);
  assert.equal(r.confidence, 'sure');
  assert.match(r.candidates.find((c) => c.id === 25).warn.join(' '), /Marked deceased \(last on record 1995\)/);
  assert.equal(matchName(idx, 'Ruth Ames', { year: 1995 }).match_id, 25);
});

test('moved counts a little against later years', () => {
  const idx = buildIndex(town);
  assert.match(matchName(idx, 'Ann Ward', { year: 2024 }).warn.join(' '), /Marked moved/);
});

test('a doubles partner’s club helps', () => {
  const idx = buildIndex(town);
  assert.equal(matchName(idx, 'S. Greenwalt', { year: 2024, club: 'Payette' }).confidence, 'none');
  const r = matchName(idx, 'S. Greenwalt', { year: 2024, club: 'Payette', partnerClub: 'Caldwell' });
  assert.equal(r.match_id, 28);
  assert.match(r.reasons.join(' '), /doubles partner/);
});

test('one person per list: the second row can’t take her too', () => {
  const idx = buildIndex([
    { id: 1, first_name: 'Debra', last_name: 'Morton', club: 'Ada County', years: [2023] },
    { id: 2, first_name: 'Deborah', last_name: 'Morton', club: 'Ada County', years: [2024] },
  ]);
  const out = matchList(idx, [{ name: 'D. Morton', ctx: { year: 2024, club: 'Ada County' } }, { name: 'Deborah Morton', ctx: { year: 2024 } }]);
  assert.equal(out[1].match_id, 2);
  assert.equal(out[1].confidence, 'sure');
  assert.equal(out[0].match_id, 1);
  assert.equal(out[0].confidence, 'likely');
  assert.match(out[0].warn.join(' '), /already matched to another row/);
});

test('one person per list: the same name twice is flagged as a duplicate row', () => {
  const idx = buildIndex([{ id: 1, first_name: 'Ann', last_name: 'Ward', club: 'Buhl', years: [2024] }]);
  const out = matchList(idx, [{ name: 'Ann Ward', ctx: { year: 2024 } }, { name: 'WARD, ANN', ctx: { year: 2024 } }]);
  assert.equal(out[0].match_id, 1);
  assert.equal(out[1].match_id, null);
  assert.match(out[1].warn.join(' '), /duplicate row/);
});
