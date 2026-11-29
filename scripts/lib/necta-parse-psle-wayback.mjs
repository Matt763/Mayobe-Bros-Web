// Parsers for NECTA's PSLE (Standard Seven) results of 2006 and 2008, as the Internet Archive (Wayback Machine) holds them.
// Neither year is on NECTA's site or on the Maktaba mirror any more. Layouts checked on 2026-11-10 against the snapshots
// (raw bytes through `.../web/<timestamp>id_/<url>`):
//
// 2006  http://necta.go.tz/Exam2006/PSLE2006/            Apache folder listing, one file per school: P<RRDDSSS>.htm (RR region, DD district, SSS school)
//       P0202001.htm                                     one HTML table per school, rows written like
//                                                        <td>0001</td><td>M NAME NAME</td> SKL DIST REGN NATION (four rank cells) RESULT (letter) MARKS (/250) KISW ENGL M'RIFA HISABT SAYNS (five grades)
//       The heading has three lines (REGION:PS02 name, District:PS0202 name, School :PS0202001 name). No school facts, no summary and no counts
//       are printed, and the table has no closing tag in the archived copies. Some rows are written <TR BGCOLOR='LIGHTCYAN'> and a few carry
//       one extra empty cell before the marks.
// 2008  http://www.necta.go.tz/PSLE2008/mikoa.html       list of the 21 regions (link text and file name can differ: KILIMANJARO -> KILIMANJARAO.txt)
//       <REGION>.txt                                     one plain-text report for the whole region, a page header (with form feed) before every page, repeated when a school
//                                                        goes over a page. The header has registered/sat and average, and three "Nafasi ya N Kati ya M" rank lines.
//                                                        Rows: `PS1101002-001  M  NAME WORDS  B C C C B C  25 2452 8322 136450` (number, sex, name of 1 to 4+ words,
//                                                        six grades KISW ENGL M'FA HISB SCE RST, four ranks SCHL DISTR REGION NATION). All X = did not sit;
//                                                        five rows end with *Deceased (3) or *W (2) instead of grades and ranks (kept as the note, no grades).
//
// How the pages map into the record shape of parsePsleSchool / parsePsleOldSchool ({ code, name, facts, summary, overall, candidates, issues }):
//  - code: PS<digits>. 2006 prints it in the heading (PS0202001). In 2008 the header has no code, so a school is the group of rows with the
//    same candidate-number prefix (PS1101002), and a new prefix starts a new school.
//  - cno: 2008 as published (PS1101002-001). 2006 prints only the number inside the school (0001), so cno = <school code>-<number as published>
//    (PS0202001-0001, four digits). No digit is added or guessed.
//  - subjects: [[name, grade]] in the same names the 2013+ pages use: Kiswahili, English, Maarifa, Hisabati, Science, Average Grade.
//    2006: the five subject grades plus the RESULT letter as "Average Grade" (NECTA's own overall letter A to E; not computed here).
//    2008: the six grades as printed, RST being the overall letter ("Average Grade"). X = not sat, as in the other years.
//  - DROPPED on purpose, because the candidate record has no place for them and nothing may be computed or invented: marks out of 250
//    (2006), the per-candidate ranks (school, district, region, nation; both years), and the NAME. The school-level ranks of 2008 are kept
//    as facts in the wording the 2013 to 2015 pages use (NAFASI YA SHULE KIWILAYA ... "83 kati ya 106").
//  - 2006 pages have no facts, no summary, no counts: facts = [], summary = null. Region and district names (as printed, codes removed)
//    come back as `region` and `district` next to the record.
//
// Privacy (owner's decision): the candidate NAME is never read into any returned value, note or message. 2006: the name cell is looked at
// only for its first letter when that letter is M or F followed by a space (the sex). 2008: the line is split into words; the number and
// sex are taken from the left, the ten tail words (six grades, four ranks) from the right, and the words in between are never copied.
// The output is plain data, never markup. Problems go into `issues`; nothing throws.
import { rows, tables, text } from './necta-parse.mjs';

const SUBJECTS = ['Kiswahili', 'English', 'Maarifa', 'Hisabati', 'Science', 'Average Grade'];
const GRADE = /^[A-EX]$/;

/** PS0202001, P0202001 or ps0202001 -> PS0202001 (null for anything else). */
export function psleCode(code) {
  const m = /^PS?(\d{4,9})$/i.exec(String(code == null ? '' : code).trim());
  return m ? `PS${m[1]}` : null;
}

/** Only a candidate number's own text may go into a note. */
const noteOf = (cno, n) => (cno ? `row ${n} (${cno})` : `row ${n}`);

// ------------------------------------------------------------------ 2006

/** The Apache listing of /Exam2006/PSLE2006/ -> [{ code: 'PS0202001', file: 'P0202001.htm' }] (school pages only, in listing order, once each). */
export function parsePsle2006Listing(html) {
  const out = [];
  const seen = new Set();
  const re = /<a\s+href="(P\d{7}\.htm)"/gi;
  let m;
  while ((m = re.exec(String(html)))) {
    const code = psleCode(m[1].slice(0, 8));
    if (!code || seen.has(code)) continue;
    seen.add(code);
    out.push({ code, file: m[1] });
  }
  return out;
}

const headLine = (html, label) => {
  const m = new RegExp(`<P>\\s*${label}\\s*:\\s*([^<]*)</P>`, 'i').exec(html);
  return m ? m[1].replace(/\s+/g, ' ').trim() : '';
};
/** "PS0202001 AMANA PRIMARY" -> ['PS0202001', 'AMANA PRIMARY'] */
const codeAndName = (s) => { const m = /^(PS?)(\d+)\s+(.+)$/i.exec(s); return m ? [`PS${m[2]}`, m[3]] : [null, s]; };

/**
 * One 2006 school page. `expectCode` may be written P0202001 or PS0202001.
 * Candidates carry cno, sex, subjectsRaw, subjects; never a name, marks or a rank.
 */
export function parsePsle2006School(html, expectCode) {
  const issues = [];
  html = String(html);
  let [code, name] = codeAndName(headLine(html, 'School'));
  if (code && !psleCode(code)) code = null; // a school code has 4 to 9 digits; a region code has 2
  const [regCode, region] = codeAndName(headLine(html, 'REGION'));
  const [disCode, district] = codeAndName(headLine(html, 'District'));
  if (!code) issues.push('no school heading');
  else if (expectCode && code !== psleCode(expectCode)) issues.push(`heading code ${code} != ${psleCode(expectCode) || String(expectCode).toUpperCase()}`);
  if (code && disCode && !code.startsWith(disCode)) issues.push(`district ${disCode} does not match school ${code}`);
  if (disCode && regCode && !disCode.startsWith(regCode)) issues.push(`region ${regCode} does not match district ${disCode}`);
  const candidates = [];
  const seen = new Set();
  let n = 0;
  for (const t of tables(html)) {
    const r = rows(t);
    // the candidate rows have a 3 or 4 digit number first; the two header rows (CAND / NUMBR) do not
    for (const row of r) {
      if (!/^\d{3,4}$/.test(row[0] || '')) continue;
      n++;
      const cno = code ? `${code}-${row[0]}` : '';
      // one row carries an extra empty cell; empty cells after the name are not data
      const cells = [row[0], row[1], ...row.slice(2).filter((c) => c !== '')];
      if (cells.length !== 13) { issues.push(`skipped ${noteOf(cno, n)}`); continue; }
      if (seen.has(cno)) { issues.push(`duplicate candidate ${cno}`); continue; }
      seen.add(cno);
      // cells: 0 number, 1 sex+name, 2 to 5 ranks, 6 RESULT, 7 MARKS, 8 to 12 grades. Only the first letter of cell 1 is looked at.
      const sx = /^([MF])(?:\s|$)/.exec(cells[1]);
      if (!sx) issues.push(`unknown sex in ${noteOf(cno, n)}`);
      const grades = [...cells.slice(8, 13), cells[6]];
      const clean = grades.map((g) => g.toUpperCase());
      const ok = clean.every((g) => GRADE.test(g));
      const subjects = ok ? SUBJECTS.map((s, i) => [s, clean[i]]) : [];
      const subjectsRaw = ok ? subjects.map(([a, b]) => `${a} - ${b}`).join(', ') : grades.map((g) => (/^[A-Za-z0-9 .*-]{1,12}$/.test(g) ? g : '?')).join(', ');
      candidates.push({ cno, sex: sx ? sx[1] : '', subjectsRaw: subjectsRaw + ' ' + cells[1], subjects });
    }
  }
  if (!candidates.length) issues.push('no candidates found');
  return { code, name, facts: [], summary: null, overall: [], candidates, issues, region, district };
}

// ------------------------------------------------------------------ 2008

/** mikoa.html -> [{ name: 'DAR ES SALAAM', href: 'DAR ES SALAAM.txt' }] (href as published; encode it before fetching). */
export function parsePsle2008Regions(html) {
  const out = [];
  const re = /<a\s+href="([^"]+\.txt)"\s*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(String(html)))) {
    const name = text(m[2]);
    if (name) out.push({ name, href: m[1].trim() });
  }
  return out;
}

const RANK_LABELS = { Kiwilaya: 'NAFASI YA SHULE KIWILAYA', Kimkoa: 'NAFASI YA SHULE KIMKOA', Kitaifa: 'NAFASI YA SHULE KITAIFA' };

/**
 * One region text file -> { schools, issues }. Each school: { code, name, district, region, summary: null, overall: [], facts, candidates, issues }.
 * Facts, in this order and only when printed: WALIOFANYA MTIHANI, WASTANI WA SHULE, NAFASI YA SHULE KIWILAYA / KIMKOA / KITAIFA ("83 kati ya 106").
 * The counts printed in the header are checked against the rows; a difference is reported in the school's issues.
 */
export function parsePsle2008RegionText(txt, regionName = '') {
  const schools = [];
  const issues = [];
  const byCode = new Map();
  let head = null; // the header read most recently, waiting for rows
  let cur = null; // the school whose rows are being read
  let lineNo = 0;
  let n = 0;
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  for (const raw of String(txt).replace(/^﻿/, '').split('\n')) {
    lineNo++;
    const line = raw.replace(/[\r\f]/g, ' ');
    if (!line.trim()) continue;

    let m = /PSLE-2008 RESULTS\s+Waliofanya Mtihani:\s*(\d+);\s*Wastani:\s*([\d.]+)/i.exec(line);
    if (m) { head = { facts: [['WALIOFANYA MTIHANI', m[1]], ['WASTANI WA SHULE', m[2]]], name: '', district: '', region: '', used: false }; continue; }
    if (!head) {
      // lines before the first header (title, page number) and the column headings are not data
      if (!/^\s*PS\d+-\d+\s/.test(line)) continue;
    }
    if (head && !head.used) {
      m = /^\s*MKOA\s*:\s*(.*?)\s{2,}Nafasi ya\s+(\d+)\s+Kati ya\s+(\d+)\s+(Kiwilaya|Kimkoa|Kitaifa)\b/i.exec(line)
        || /^\s*(WILAYA)\s*:\s*(.*?)\s{2,}Nafasi ya\s+(\d+)\s+Kati ya\s+(\d+)\s+(Kiwilaya|Kimkoa|Kitaifa)\b/i.exec(line)
        || /^\s*(SHULE)\s*:\s*(.*?)\s{2,}Nafasi ya\s+(\d+)\s+Kati ya\s+(\d+)\s+(Kiwilaya|Kimkoa|Kitaifa)\b/i.exec(line);
      if (m) {
        const key = /^MKOA/i.test(line.trim()) ? 'MKOA' : m[1].toUpperCase();
        const parts = key === 'MKOA' ? [m[1], m[2], m[3], m[4]] : [m[2], m[3], m[4], m[5]];
        const label = RANK_LABELS[parts[3][0].toUpperCase() + parts[3].slice(1).toLowerCase()];
        head.facts.push([label, `${parts[1]} kati ya ${parts[2]}`]);
        const place = parts[0].replace(/\s+/g, ' ').trim();
        if (key === 'MKOA') head.region = place; else if (key === 'WILAYA') head.district = place; else head.name = place;
        if (key === 'SHULE') head.complete = true;
        continue;
      }
    }

    // a candidate row: number and sex from the left, ten tail words from the right, the words between are never read
    const w = line.trim().split(/\s+/);
    if (/^PS\d+-\d+$/i.test(w[0] || '')) {
      n++;
      const cno = w[0].toUpperCase();
      const grades = w.slice(-10, -4).map((g) => g.toUpperCase());
      const ranks = w.slice(-4);
      // a word with a star (*Deceased, three rows; *W, two rows in MOROGORO.txt) closes the line instead of grades and ranks; kept as the note it is
      const last = w[w.length - 1];
      const noted = /^\*[A-Za-z]{1,12}$/.test(last) && w.length >= 4 && /^[MF]$/i.test(w[1]);
      if (!noted && (w.length < 12 || !/^[MF]$/i.test(w[1]) || !grades.every((g) => GRADE.test(g)) || !ranks.every((r) => /^(\d+|X)$/i.test(r)))) {
        issues.push(`skipped ${noteOf(cno, n)}`);
        if (cur) cur.issues.push(`skipped ${noteOf(cno, n)}`);
        continue;
      }
      const code = cno.slice(0, cno.indexOf('-'));
      const note = !noted ? '' : /^\*Deceased$/i.test(last) ? 'Deceased' : last; // *W (two rows) is kept as printed; the file does not say what it means
      if (!cur || cur.code !== code) {
        if (byCode.has(code)) { issues.push(`school ${code} appears again after another school`); cur = byCode.get(code); }
        else {
          if (!head || !head.complete) issues.push(`school ${code} has no complete header`);
          cur = { code, name: head ? head.name : '', district: head ? head.district : '', region: head ? head.region || regionName : regionName, summary: null, overall: [], facts: head ? head.facts : [], candidates: [], issues: [], seen: new Set() };
          if (regionName && cur.region && cur.region !== regionName) cur.issues.push(`header region ${cur.region} != ${regionName}`);
          byCode.set(code, cur);
          schools.push(cur);
        }
        if (head) head.used = true;
      } else if (head && !head.used) {
        // the same school on a following page: its header must say the same
        head.used = true;
        if (!same(head.facts, cur.facts) || head.name !== cur.name) cur.issues.push('page header changed inside a school');
      }
      if (cur.seen.has(cno)) { cur.issues.push(`duplicate candidate ${cno}`); continue; }
      cur.seen.add(cno);
      cur.candidates.push({
        cno, sex: w[1].toUpperCase(),
        subjectsRaw: (noted ? note : SUBJECTS.map((s, i) => `${s} - ${grades[i]}`).join(', ')) + ' ' + w.slice(2, -10).join(' '),
        subjects: noted ? [] : SUBJECTS.map((s, i) => [s, grades[i]]),
      });
    }
  }

  for (const s of schools) {
    delete s.seen;
    if (!s.candidates.length) s.issues.push('no candidates found');
    const sat = s.facts.find((f) => f[0] === 'WALIOFANYA MTIHANI');
    // the header counts the candidates who sat: rows with at least one real grade (all X = did not sit, a note = no grades)
    const sat_ = s.candidates.filter((c) => c.subjects.some(([, g]) => g !== 'X')).length;
    if (sat && Number(sat[1]) !== sat_) s.issues.push(`header says ${sat[1]} sat but ${sat_} rows have grades`);
  }
  if (!schools.length) issues.push('no schools found');
  return { schools, issues };
}
