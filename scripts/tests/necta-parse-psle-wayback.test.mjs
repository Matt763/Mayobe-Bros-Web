// Offline tests of the parsers for PSLE 2006 and 2008 as the Internet Archive holds them (scripts/lib/necta-parse-psle-wayback.mjs).
// Nothing here touches the network. The files in fixtures/psle-wayback/ are real snapshots with every candidate name replaced by
// CANDIDATE 1, CANDIDATE 2 ... and trimmed (about 10 candidates per school, 2 to 3 schools per text file). School and district
// names are public. If you keep the full raw snapshots, point PSLE_WAYBACK_RAW at that folder (default ~/.cache/mb-recon/psle-wayback/raw)
// for the extra checks against the real names.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as P from '../lib/necta-parse.mjs';
import * as W from '../lib/necta-parse-psle-wayback.mjs';
import { learnMeta, packCentre, verifyCentre } from '../lib/results-pack.mjs';
import { validateCentre } from '../necta-import.mjs';
import { examDef } from '../lib/necta-exams.mjs';

const FIX = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'psle-wayback');
const html = (f) => P.decodeBuffer(fs.readFileSync(path.join(FIX, f)));
const utf8 = (f) => fs.readFileSync(path.join(FIX, f), 'utf8');
const SUBJECTS = ['Kiswahili', 'English', 'Maarifa', 'Hisabati', 'Science', 'Average Grade'];

/** Name words of the raw rows that appear in `out` (public words of school, district and region names are not counted). */
function leaks(out, nameWords, publicText) {
  // words the parser itself writes (subject names, fact labels) are not names even when a child shares the word
  const own = [...SUBJECTS, 'WALIOFANYA MTIHANI', 'WASTANI WA SHULE', 'NAFASI YA SHULE KIWILAYA KIMKOA KITAIFA kati ya', 'Deceased'].join(' ');
  const pub = new Set(`${publicText} ${own}`.toUpperCase().split(/[^A-Z']+/));
  const present = new Set(out.toUpperCase().split(/[^A-Z']+/));
  return [...new Set(nameWords)].filter((w) => w.length > 3 && !pub.has(w) && present.has(w));
}

const NAME_SETS = [['ZEBEDAYO QWERTYUIOP NGOWI'], ['ASIAMINA LKJHGFDSA KIMARO'], ['HAMISI MNBVCXZ TEMBA']];

// ---------------------------------------------------------------- 2006
const td = (t) => `<td>${t}</td>`;
function row06(n, name, { ranks = ['8', '2,544', '10,803', '158,288'], result = 'C', marks = '138', grades = ['C', 'D', 'C', 'C', 'B'], extraEmpty = false, tr = '<TR>' } = {}) {
  return `   ${tr}\n     <td>${n}</font></td>\n     <td width="60%" VALIGN="LEFT">${name}\n     </td>\n     ${ranks.map(td).join('')}${td(result)}\n     ${extraEmpty ? '<td>\n</td>\n     ' : ''}${td(marks)}\n     ${grades.map(td).join('')}\n   </TR>\n`;
}
function page06(rowsHtml, { school = 'PS0202001 AMANA PRIMARY', district = 'PS0202 ILALA (M)', region = 'PS02 DAR-ES-SALAAM' } = {}) {
  return `<HTML><BODY>\n  <H2>NATIONAL EXAMINATIONS COUNCIL OF TANZANIA</H2>\n  <P>REGION:${region}      </P>\n  <P>District:${district}      </P>\n  <P>School  :${school}      </P>\n  <HR>\n <TABLE BORDER CELLSPACING = 2 WIDTH=800>\n   <TR>\n      <td>CAND</td><td>CANDIDATE</td><td COLSPAN="4">PERFORMANCE(RANKINGS)</td><td>RESULT</td><td>MARKS</td><td COLSPAN="5">SUBJECT GRADES(E=fail)</td>\n   </TR>\n   <TR>\n      <td>NUMBR</td><td>NAMES</td><td>SKL</td><td>DIST</td><td>REGN</td><td>NATION</td><td>CODE</td><td>/250</td><td>KISW</td><td>ENGL</td><td>M'RIFA</td><td>HISABT</td><td>SAYNS</td>\n   </TR>\n${rowsHtml}`;
}

test('2006 folder listing: school files only, once each, in order', () => {
  const l = W.parsePsle2006Listing(html('listing2006_sample.html'));
  assert.ok(l.length >= 10);
  assert.deepEqual(l[0], { code: 'PS0101000', file: 'P0101000.htm' });
  assert.ok(l.every((x) => /^PS\d{7}$/.test(x.code) && x.file === `P${x.code.slice(2)}.htm`));
  assert.equal(new Set(l.map((x) => x.code)).size, l.length);
  assert.ok(!l.some((x) => /PslRslts|P0201$|P080514/.test(x.file)), 'index pages and folders are not schools');
  assert.deepEqual(W.parsePsle2006Listing('<a href="P0101001.htm">x</a><a href="P0101001.htm">x</a><a href="P01010.htm">x</a>').map((x) => x.code), ['PS0101001']);
  assert.deepEqual(W.parsePsle2006Listing(''), []);
});

const PAGES06 = [
  ['school2006_P0202001.htm', 'P0202001', { name: 'AMANA PRIMARY', region: 'DAR-ES-SALAAM', district: 'ILALA (M)', n: 10 }],
  ['school2006_P0303052.htm', 'P0303052', { name: 'JINJO PRIMARY', region: 'DODOMA', district: 'KONDOA', n: 10 }],
  ['school2006_P1006048.htm', 'P1006048', { name: 'ISANGU PRIMARY', region: 'MBEYA', district: 'MBOZI', n: 8 }],
];
for (const [file, code, want] of PAGES06) {
  test(`2006 ${code}: heading, candidates and shape (no name, marks or rank anywhere)`, () => {
    const h = html(file);
    const r = W.parsePsle2006School(h, code);
    assert.equal(r.code, `PS${code.slice(1)}`);
    assert.equal(r.name, want.name);
    assert.equal(r.region, want.region);
    assert.equal(r.district, want.district);
    assert.deepEqual(r.issues, []);
    assert.deepEqual(Object.keys(r), ['code', 'name', 'facts', 'summary', 'overall', 'candidates', 'issues', 'region', 'district']);
    assert.deepEqual([r.facts, r.summary, r.overall], [[], null, []]);
    assert.equal(r.candidates.length, want.n);
    for (const c of r.candidates) {
      assert.deepEqual(Object.keys(c), ['cno', 'sex', 'subjectsRaw', 'subjects']);
      assert.match(c.cno, new RegExp(`^${r.code}-\\d{4}$`));
      assert.match(c.sex, /^[MF]$/);
      assert.deepEqual(c.subjects.map((s) => s[0]), SUBJECTS);
      assert.ok(c.subjects.every(([, g]) => /^[A-E]$/.test(g)));
      assert.equal(c.subjectsRaw, c.subjects.map(([a, b]) => `${a} - ${b}`).join(', '));
    }
    assert.ok(!/CANDIDATE/.test(JSON.stringify(r)), 'the name column was read');
    assert.ok(/CANDIDATE 1\b/.test(h));
  });
}

test('2006: the RESULT letter is the Average Grade and the five grades keep their column order', () => {
  const r = W.parsePsle2006School(page06(row06('0001', 'M ABC DEF', { result: 'A', grades: ['B', 'C', 'D', 'E', 'A'] })), 'PS0202001');
  assert.deepEqual(r.candidates[0].subjects, [['Kiswahili', 'B'], ['English', 'C'], ['Maarifa', 'D'], ['Hisabati', 'E'], ['Science', 'A'], ['Average Grade', 'A']]);
  assert.equal(r.candidates[0].cno, 'PS0202001-0001');
});

test('2006: a coloured row (<TR BGCOLOR=...>) and a row with one extra empty cell are read; a short row is skipped without cell text', () => {
  const rows = row06('0001', 'M ONE NAME') + row06('0002', 'F TWO NAME', { tr: "<TR BGCOLOR='LIGHTCYAN'>" }) + row06('0003', 'M THREE NAME', { extraEmpty: true })
    + `   <TR>\n     <td>0004</td><td>M FOUR NAME</td><td>1</td><td>2</td>\n   </TR>\n`;
  const r = W.parsePsle2006School(page06(rows), 'PS0202001');
  assert.deepEqual(r.candidates.map((c) => c.cno), ['PS0202001-0001', 'PS0202001-0002', 'PS0202001-0003']);
  assert.deepEqual(r.candidates.map((c) => c.sex), ['M', 'F', 'M']);
  assert.deepEqual(r.issues, ['skipped row 4 (PS0202001-0004)']);
  assert.ok(!/FOUR|THREE|TWO|ONE/.test(JSON.stringify(r)));
});

test('2006 privacy: names (also put back into the real layout) never reach the record, notes or issues', () => {
  const names = ['M ZEBEDAYO QWERTYUIOP NGOWI', 'F ASIAMINA LKJHGFDSA KIMARO', 'M HAMISI MNBVCXZ TEMBA', 'F BROKEN SEX NAMEWORD'];
  const rows = row06('0001', names[0]) + row06('0002', names[1]) + row06('0003', names[2], { grades: ['C', 'D', '-', 'C', 'B'] }) + row06('0004', names[3].replace('F ', 'Q '));
  const r = W.parsePsle2006School(page06(rows), 'PS0202001');
  const out = JSON.stringify(r);
  for (const w of names.flatMap((n) => n.split(' ').slice(1)).concat(['NAMEWORD', 'BROKEN'])) assert.ok(!out.includes(w), `${w} leaked`);
  assert.equal(r.candidates[3].sex, '', 'a sex that is not M or F is not copied');
  assert.deepEqual(r.issues, ['unknown sex in row 4 (PS0202001-0004)']);
  assert.deepEqual(r.candidates[2].subjects, [], 'a grade that is not A to E or X keeps only a note');
  assert.equal(r.candidates[2].subjectsRaw, 'C, D, -, C, B, C');
  const fixture = html('school2006_P0202001.htm').replace(/CANDIDATE (\d+)\b/g, (_m, i) => `ZQ${'XJ'.repeat(+i)} MWAKYUSA${'W'.repeat(+i)}`);
  assert.ok(fixture.includes('MWAKYUSAW'));
  assert.ok(!/ZQ|MWAKYUSA/.test(JSON.stringify(W.parsePsle2006School(fixture, 'PS0202001'))), 'a name leaked');
});

test('2006: wrong school, other district and missing heading are reported, nothing throws', () => {
  const h = html('school2006_P0202001.htm');
  assert.deepEqual(W.parsePsle2006School(h, 'PS0909090').issues, ['heading code PS0202001 != PS0909090']);
  for (const c of ['P0202001', 'ps0202001', 'PS0202001', undefined]) assert.deepEqual(W.parsePsle2006School(h, c).issues, []);
  assert.match(W.parsePsle2006School(page06(row06('0001', 'M A B'), { district: 'PS0303 KONDOA' }), 'PS0202001').issues.join(), /district PS0303 does not match school PS0202001/);
  assert.match(W.parsePsle2006School(page06(row06('0001', 'M A B'), { region: 'PS03 DODOMA' }), 'PS0202001').issues.join(), /region PS03 does not match district PS0202/);
  assert.deepEqual(W.parsePsle2006School('', 'PS0202001').issues, ['no school heading', 'no candidates found']);
  const dup = W.parsePsle2006School(page06(row06('0001', 'M A B') + row06('0001', 'F C D')), 'PS0202001');
  assert.equal(dup.candidates.length, 1);
  assert.deepEqual(dup.issues, ['duplicate candidate PS0202001-0001']);
});

// ---------------------------------------------------------------- 2008
const HEAD08 = (sat = 3, school = "CHING'ANDA PRIMARY SCHOOL", page = 1) => `  \fJanuary 8, 2009                   THE UNITED REPUBLIC OF TANZANIA                         Page : ${page}
                                NATIONAL EXAMINATIONS COUNCIL OF TANZANIA
                                -----------------------------------------

  PSLE-2008 RESULTS                                    Waliofanya Mtihani: ${sat}; Wastani: 105.9880
  MKOA   : MOROGORO                                    Nafasi ya    83 Kati ya   106 Kiwilaya
  WILAYA : KILOMBERO                                   Nafasi ya   318 Kati ya   730 Kimkoa
  SHULE  : ${school}                   Nafasi ya  5880 Kati ya 13948 Kitaifa


   INDEX NUMBER     JINA LA MWANAFUNZI         KISW ENGL M'FA HISB  SCE  RST SCHL DISTR REGION  NATION
  ----------------------------------------------------------------------------------------------------
`;
const ROW08 = (n, sex, name, grades = 'B C C C B C', code = 'PS1101002') => `  ${code}-${String(n).padStart(3, '0')}  ${sex}  ${name.padEnd(28)} ${grades.split(' ').map((g) => `   ${g}`).join(' ')}    25  2452   8322  136450\n`;

test('2008 region list: 21 regions, names and files as published (KILIMANJARO links to KILIMANJARAO.txt)', () => {
  const r = W.parsePsle2008Regions(utf8('mikoa2008.html'));
  assert.equal(r.length, 21);
  assert.deepEqual(r[0], { name: 'ARUSHA', href: 'ARUSHA.txt' });
  assert.deepEqual(r[1], { name: 'DAR ES SALAAM', href: 'DAR ES SALAAM.txt' });
  assert.deepEqual(r.find((x) => x.name === 'KILIMANJARO'), { name: 'KILIMANJARO', href: 'KILIMANJARAO.txt' });
  assert.equal(r.at(-1).name, 'TANGA');
  assert.deepEqual(W.parsePsle2008Regions('<a href="x.html">no</a>'), []);
});

test('2008 region text: schools, facts, district, region, candidates (no name, no per-candidate rank)', () => {
  const t = utf8('region2008_sample.txt');
  const { schools, issues } = W.parsePsle2008RegionText(t, 'MOROGORO');
  assert.deepEqual(issues, []);
  assert.deepEqual(schools.map((s) => s.code), ['PS1101002', 'PS1101010', 'PS1103009']);
  const s = schools[0];
  assert.deepEqual(Object.keys(s), ['code', 'name', 'district', 'region', 'summary', 'overall', 'facts', 'candidates', 'issues']);
  assert.deepEqual([s.name, s.district, s.region, s.summary, s.overall], ["CHING'ANDA PRIMARY SCHOOL", 'KILOMBERO', 'MOROGORO', null, []]);
  assert.deepEqual(s.facts, [['WALIOFANYA MTIHANI', '167'], ['WASTANI WA SHULE', '105.9880'], ['NAFASI YA SHULE KIWILAYA', '83 kati ya 106'], ['NAFASI YA SHULE KIMKOA', '318 kati ya 730'], ['NAFASI YA SHULE KITAIFA', '5880 kati ya 13948']]);
  assert.equal(s.candidates.length, 12, 'the second page of the same school joins the first');
  assert.deepEqual(s.candidates[0], { cno: 'PS1101002-001', sex: 'M', subjectsRaw: 'Kiswahili - B, English - C, Maarifa - C, Hisabati - C, Science - B, Average Grade - C', subjects: [['Kiswahili', 'B'], ['English', 'C'], ['Maarifa', 'C'], ['Hisabati', 'C'], ['Science', 'B'], ['Average Grade', 'C']] });
  for (const c of schools.flatMap((x) => x.candidates)) {
    assert.deepEqual(Object.keys(c), ['cno', 'sex', 'subjectsRaw', 'subjects']);
    assert.ok(c.cno.startsWith(`${c.cno.split('-')[0]}-`));
  }
  const x = s.candidates.find((c) => c.cno === 'PS1101002-032');
  assert.ok(x.subjects.every(([, g]) => g === 'X'), 'all X = did not sit');
  // the header counts the whole school; the fixture holds a few rows only, and the check says so
  assert.deepEqual(s.issues, ['header says 167 sat but 10 rows have grades']);
  assert.ok(!/CANDIDATE/.test(JSON.stringify({ schools, issues })), 'the name column was read');
  assert.ok(/CANDIDATE 1\b/.test(t));
});

test('2008: rows that end with a starred word keep it as the note and have no grades', () => {
  const { schools } = W.parsePsle2008RegionText(utf8('region2008_sample.txt'), 'MOROGORO');
  const dead = schools[1].candidates.find((c) => c.cno === 'PS1101010-103');
  assert.deepEqual([dead.subjects, dead.subjectsRaw, dead.sex], [[], 'Deceased', 'F']);
  const w = schools[2].candidates.find((c) => c.cno === 'PS1103009-037');
  assert.deepEqual([w.subjects, w.subjectsRaw], [[], '*W']);
});

test('2008 privacy: names of 1, 2, 3 and 4 words and with initials are parsed from both ends and never copied', () => {
  const names = ['MWITA', 'ZEBEDAYO NGOWI', 'ASIAMINA LKJHGFDSA KIMARO', 'JOHN PETER QWERTYUIO MNBVCXZA', 'A B CHAMBO', "MARIAM O'NEILL-BRIGHT"];
  const txt = HEAD08(6) + names.map((n, i) => ROW08(i + 1, i % 2 ? 'F' : 'M', n, ['B C C C B C', 'A A A A A A', 'E E D E E E', 'X X X X X X', 'C C C C C C', 'D D D D D D'][i])).join('');
  const { schools, issues } = W.parsePsle2008RegionText(txt, 'MOROGORO');
  assert.deepEqual(issues, []);
  const c = schools[0].candidates;
  assert.equal(c.length, 6);
  assert.deepEqual(c.map((x) => x.subjects.map((s) => s[1]).join('')), ['BCCCBC', 'AAAAAA', 'EEDEEE', 'XXXXXX', 'CCCCCC', 'DDDDDD']);
  assert.deepEqual(c.map((x) => x.sex), ['M', 'F', 'M', 'F', 'M', 'F']);
  const out = JSON.stringify({ schools, issues });
  for (const w of names.flatMap((n) => n.split(' ')).filter((w) => w.length > 2)) assert.ok(!out.includes(w), `${w} leaked`);
  assert.deepEqual(schools[0].issues, ['header says 6 sat but 5 rows have grades'], 'the all-X row is not counted as having sat');
});

test('2008: a header that matches the rows gives no issue; two schools on one page run are kept apart; a repeated page header is merged', () => {
  const a = HEAD08(2) + ROW08(1, 'M', 'A B') + ROW08(2, 'F', 'C D');
  const b = HEAD08(2, 'SECOND PRIMARY SCHOOL', 2).replace('5880', '5881') + ROW08(1, 'F', 'E F', 'B B B B B B', 'PS1101003') + ROW08(2, 'M', 'G H', 'B B B B B B', 'PS1101003');
  const cont = HEAD08(3, "CHING'ANDA PRIMARY SCHOOL", 3) + ROW08(3, 'M', 'I J');
  const r = W.parsePsle2008RegionText(a + b, 'MOROGORO');
  assert.deepEqual(r.schools.map((s) => [s.code, s.candidates.length, s.issues]), [['PS1101002', 2, []], ['PS1101003', 2, []]]);
  const m = W.parsePsle2008RegionText(HEAD08(3) + ROW08(1, 'M', 'A B') + ROW08(2, 'F', 'C D') + cont, 'MOROGORO');
  assert.equal(m.schools.length, 1);
  assert.equal(m.schools[0].candidates.length, 3);
  assert.deepEqual(m.schools[0].issues, []);
});

test('2008: problems are reported (wrong region, repeated number, skipped row, school seen again, empty input), nothing throws', () => {
  const dup = W.parsePsle2008RegionText(HEAD08(2) + ROW08(1, 'M', 'A B') + ROW08(1, 'F', 'C D'), 'MOROGORO').schools[0];
  assert.equal(dup.candidates.length, 1);
  assert.ok(dup.issues.includes('duplicate candidate PS1101002-001'));
  const wrong = W.parsePsle2008RegionText(HEAD08(1) + ROW08(1, 'M', 'A B'), 'ARUSHA').schools[0];
  assert.ok(wrong.issues.includes('header region MOROGORO != ARUSHA'));
  const bad = W.parsePsle2008RegionText(HEAD08(1) + ROW08(1, 'M', 'A B') + '  PS1101002-002  M  TOO FEW COLUMNS HERE    B C\n', 'MOROGORO');
  assert.deepEqual(bad.issues, ['skipped row 2 (PS1101002-002)']);
  assert.ok(!JSON.stringify(bad).includes('TOO FEW'));
  const again = W.parsePsle2008RegionText(HEAD08(1) + ROW08(1, 'M', 'A B') + HEAD08(1, 'OTHER SCHOOL') + ROW08(1, 'M', 'C D', 'B B B B B B', 'PS1101003') + HEAD08(1) + ROW08(2, 'M', 'E F'), 'MOROGORO');
  assert.deepEqual(again.issues, ['school PS1101002 appears again after another school']);
  assert.equal(again.schools.length, 2);
  assert.deepEqual(W.parsePsle2008RegionText('', 'X'), { schools: [], issues: ['no schools found'] });
});

// ---------------------------------------------------------------- the importer and the packer
const examId = { 2006: 'psle-2021', 2008: 'psle-2021' };
function recordsOf(year) {
  if (year === 2006) return PAGES06.map(([file, code]) => W.parsePsle2006School(html(file), code));
  return W.parsePsle2008RegionText(utf8('region2008_sample.txt'), 'MOROGORO').schools;
}
for (const year of [2006, 2008]) {
  test(`PSLE ${year}: validateCentre accepts every school and the packer round-trips them with zero problems`, () => {
    const recs = recordsOf(year).map((r) => ({ kind: 'primary', code: r.code, name: r.name, sourceUrl: `https://web.archive.org/web/20090212155920id_/http://www.necta.go.tz/${r.code.toLowerCase()}.htm`, summary: r.summary, overall: r.overall, facts: r.facts, candidates: r.candidates }));
    for (const r of recordsOf(year)) assert.equal(validateCentre(examDef(examId[year]), r.code, r), null, r.code);
    const meta = learnMeta({ exam: `psle-${year}`, cat: 'psle', year, kind: 'primary', verified: '2026-11-10' }, (fn) => recs.forEach(fn));
    assert.deepEqual(meta.subjects, SUBJECTS);
    for (const rec of recs) assert.deepEqual(verifyCentre(rec, packCentre(rec, meta).text, meta), [], rec.code);
  });
}

// ---------------------------------------------------------------- real snapshots, when somebody keeps them
const RAW = process.env.PSLE_WAYBACK_RAW || path.join(os.homedir(), '.cache', 'mb-recon', 'psle-wayback', 'raw');

test('control: the leak check does fail when a name is leaked on purpose', () => {
  assert.deepEqual(leaks('{"x":"ZEBEDAYO"}', ['ZEBEDAYO', 'TEMBA'], 'AMANA PRIMARY'), ['ZEBEDAYO']);
  assert.deepEqual(leaks('{"x":"AMANA"}', ['AMANA'], 'AMANA PRIMARY'), [], 'public school words are not names');
});

test('raw 2006 pages and listing (if kept): no name word in the output, header numbers agree', () => {
  if (!fs.existsSync(RAW)) return;
  const list = path.join(RAW, 'listing2006.html');
  if (fs.existsSync(list)) assert.equal(W.parsePsle2006Listing(P.decodeBuffer(fs.readFileSync(list))).length, 12926);
  for (const f of fs.readdirSync(RAW).filter((x) => /^P\d{7}\.htm$/i.test(x))) {
    const h = P.decodeBuffer(fs.readFileSync(path.join(RAW, f)));
    const r = W.parsePsle2006School(h, f.slice(0, 8));
    assert.deepEqual(r.issues, [], f);
    const table = P.tables(h).map(P.rows).flat().filter((row) => /^\d{3,4}$/.test(row[0]));
    assert.equal(r.candidates.length, table.length, f);
    const nameWords = table.flatMap((row) => row[1].split(' ').slice(1));
    assert.deepEqual(leaks(JSON.stringify(r), nameWords, `${r.name} ${r.district} ${r.region}`), [], f);
  }
});

test('raw MOROGORO.txt (if kept): 730 schools, every row, no issues, no name word in the output', () => {
  const f = path.join(RAW, 'MOROGORO.txt');
  if (!fs.existsSync(f)) return;
  const t = fs.readFileSync(f, 'utf8');
  const { schools, issues } = W.parsePsle2008RegionText(t, 'MOROGORO');
  assert.deepEqual(issues, []);
  assert.equal(schools.length, 730);
  assert.deepEqual(schools.filter((s) => s.issues.length).map((s) => [s.code, s.issues]), []);
  const rows = t.split('\n').filter((l) => /^\s*PS\d+-\d+\s/.test(l));
  assert.equal(schools.reduce((n, s) => n + s.candidates.length, 0), rows.length);
  const nameWords = rows.flatMap((l) => l.trim().split(/\s+/).slice(2, -10));
  const pub = schools.map((s) => `${s.name} ${s.district} ${s.region}`).join(' ');
  assert.deepEqual(leaks(JSON.stringify(schools), nameWords, pub), []);
  const kimkoa = schools[0].facts.find((x) => x[0] === 'NAFASI YA SHULE KIMKOA')[1];
  assert.equal(kimkoa.split(' ').at(-1), String(schools.length), 'the printed number of schools in the region equals the schools found');
});
