// A second reader of NECTA's school pages, written apart from the parsers on purpose: it shares no code with necta-parse*.mjs or the packer, so a
// mistake there cannot hide here. It finds each pupil by the candidate number, takes the cells of that row, and compares them with what the
// packed file says. It also knows the closed list of page layouts the parsers were written for: any other layout stops a run.
// Nothing here ever returns, logs or reports a name, a PREM number or a candidate number.

const clean = (h) => h.replace(/<[^>]*>/g, ' ').replace(/&nbsp;|&#160;|\u00a0/gi, ' ').replace(/&amp;/gi, '&').replace(/\s+/g, ' ').trim();
// letters, digits and the marks a grade may carry; quotes, dashes, commas and spaces are only NECTA's punctuation
const bare = (s) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9+*]/g, '');
const CELL = /<t[dh]\b[^>]*>/i;
const HIDDEN = /<!--(?:(?!-->)[\s\S])*?<t[dh]\b(?:(?!-->)[\s\S])*?-->/i;
const SECRET = /PREM|NAME|JINA /; // columns that are never compared and never copied

const cellsOf = (row) => row.split(CELL).slice(1).map(clean);
/** A comment that holds table cells is opened (FTNA 2026), any other is dropped. */
const open = (html) => html.replace(/<!--([\s\S]*?)-->/g, (_, inner) => (/<t[dh]\b/i.test(inner) ? inner : ''));

/** The header rows of the page's own tables (sex summary, candidate table), as "CNO|SEX|...". */
function heads(html) {
  const out = [];
  for (const r of html.split(/<tr\b[^>]*>/i).slice(1)) {
    const c = cellsOf(r.split(/<\/tr/i)[0]).map((x) => x.toUpperCase());
    if (/^(CNO|CAND\.? ?NO\.?|SEX|JINSI)$/.test(c[0] || '')) out.push(c.join('|'));
  }
  return out;
}

/** { pupils: [{ no, rest }], secret: [...] } of one raw page. `rest` = the row without the candidate number, PREM number and name. */
export function readRaw(page, code) {
  const html = open(page);
  const head = heads(html).filter((h) => /^C/.test(h)).pop();
  const cols = head ? head.split('|') : [];
  const pupils = [], secret = [];
  const re = new RegExp(`(?=<t[dh]\\b[^>]*>(?:\\s|<[^>]*>|&nbsp;)*${code}\\s*[/-]\\s*\\d{3,4}\\b)`, 'gi');
  for (const part of html.split(re).slice(1)) {
    const cells = cellsOf(part.split(/<\/tr|<tr\b|<\/table/i)[0]);
    const keep = [];
    cells.forEach((c, i) => {
      if (i === 0) return;
      if (SECRET.test(cols[i] || '')) { if (c) secret.push(c); } else keep.push(c);
    });
    pupils.push({ no: /(\d{3,4})\D*$/.exec(cells[0])[1], rest: bare(keep.join(' ')) });
  }
  return { pupils, secret };
}

/** Compares the raw page with the decoded pupils of the packed file: every number, sex, points, division and grade, in both directions. */
export function comparePupils(raw, candidates) {
  const mine = new Map(candidates.map((c) => [/(\d{3,4})\D*$/.exec(c.cno)[1], bare([c.sex, c.aggt, c.div, ...(Array.isArray(c.subjects) ? c.subjects.flat() : [c.subjects]), c.note].join(' '))]));
  let wrong = 0, why = '';
  const bad = (w) => { wrong++; why ||= w; };
  const seen = new Set();
  for (const p of raw.pupils) {
    seen.add(p.no);
    if (!mine.has(p.no)) bad('a pupil on the page is missing from the file');
    else if (mine.get(p.no) !== p.rest) bad('a result differs from the page');
  }
  for (const no of mine.keys()) if (!seen.has(no)) bad('a pupil in the file is not on the page');
  if (mine.size !== candidates.length || seen.size !== raw.pupils.length) bad('a pupil is listed twice');
  return { pupils: raw.pupils.length, wrong, why };
}

// ---- layouts ----
const DIV = 'SEX|I|II|III|IV|0', PLAIN = 'CNO|SEX|AGGT|DIV|DETAILED SUBJECTS', PREM = 'CNO|PREM NO|SEX|AGGT|DIV|DETAILED SUBJECTS';
const GPA = 'CNO|SEX|GPA|CLASS|DETAILED SUBJECTS', PRIMARY = 'CAND. NO|PREM NO|SEX|SUBJECTS';
// Read from the saved pages of 2022 to 2026 (2026-12-25). Add a line only together with a parser that was tested on the new layout.
const KNOWN = {
  csee: [DIV, PLAIN], acsee: [DIV, PLAIN], ftna: [DIV, PREM], psle: ['JINSI|A|B|C|D|E', PRIMARY], sfna: ['JINSI|A|B|C|D|REFERRED', PRIMARY],
  dsee: [PLAIN], dpee: [GPA], dppee: [GPA], dspee: [GPA],
};
const HIDES_CELLS = ['ftna']; // 2026: four division columns inside a comment

/** 'known' (pupils in a layout the parsers know), 'blank' (the known table with nobody in it) or 'unknown'. */
export function layoutOf(cat, page, code) {
  const known = KNOWN[cat] || [];
  const h = heads(open(page));
  const table = h.filter((x) => /^C/.test(x));
  if (!table.length || !h.every((x) => known.includes(x)) || (HIDDEN.test(page) && !HIDES_CELLS.includes(cat))) return 'unknown';
  if (readRaw(page, code).pupils.length) return 'known';
  return /\b[A-Z]{1,2}\d{3,9}\s*[/-]\s*\d{3,4}\b/i.test(clean(open(page))) ? 'unknown' : 'blank';
}

/**
 * The structure of pages in an unknown layout, for a developer: tags, tables and headings, never pupil data. A cell's words are shown only when
 * they stand in the same place on at least three different schools' pages (a heading does, a name does not); otherwise only their length.
 */
export function layoutReport(cat, pages) {
  const firstRows = pages.map((page) => open(page).split(/<table\b[^>]*>/i).slice(1, 9).map((t) => {
    const rows = t.split(/<\/table/i)[0].split(/<tr\b[^>]*>/i).slice(1).map((r) => cellsOf(r.split(/<\/tr/i)[0]));
    return { rows: rows.length, first: rows[0] || [] };
  }));
  const page = pages[0], count = {};
  for (const m of page.matchAll(/<([a-z][a-z0-9]*)/gi)) count[m[1].toLowerCase()] = (count[m[1].toLowerCase()] || 0) + 1;
  const lines = [`Exam: ${cat}. ${pages.length} pages in an unknown layout; the first has ${page.length} characters.`, `Tags: ${Object.entries(count).map(([t, n]) => `${t} ${n}`).join(', ')}`, `Table cells inside a comment: ${HIDDEN.test(page) ? 'yes' : 'no'}`, `Known headings: ${(KNOWN[cat] || []).join('   ')}`];
  firstRows[0].forEach((t, i) => {
    const cell = (c, k) => (c && !/\d{3}/.test(c) && firstRows.filter((p) => p[i]?.first[k] === c).length >= 3 ? c.slice(0, 40) : `(${c.length} characters)`);
    lines.push(`Table ${i + 1}: ${t.rows} rows, first row ${t.first.length} cells: ${t.first.map(cell).join(' | ')}`);
  });
  return lines.join('\n');
}
