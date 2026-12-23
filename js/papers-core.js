// Past papers: the data logic of the search bar under the "Examination Past Papers" hero. Pure (no DOM, no network), so the build (Node) and the
// browser use the same code and a test can run it. Ported from the owner's papers project (papers-core.js) and shaped for this site's index.
//
// Index (data/papers-index.json, written by scripts/build.mjs from content/papers-manifest.json, format v2, see docs/past-papers-publishing.md):
//   { v: 2, e: [[examId, ABBR, "Form Four", groupId?], ...], g: { groupId: "Group name" }?,
//     s: [[subjectName, subjectSlug], ...], c: [chip, ...],
//     r: [[examIndex, year, subjectIndex, chipIndex, fileId, pages, view, solFileId, solPages, solView], ...] }
// One row is one published (retyped) paper, our own solution to it, or both. `fileId` is the 16-character name of the paper's PDF (/pdf/<id>.pdf); `view` is 1
// when a view patch (/view/<id>.mbv) exists. A missing page count is 0. The last three columns are the same facts of the solution and are left out when there is
// none (7 columns, as before the solutions); `fileId` is '' when only the solution is published. The page of a subject and year is
// /past-papers/<exam>/<slug>/<year>/ (it is what the QR code on the paper and on its solution opens); every file of that subject and year shares it.

export const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const collator = typeof Intl !== 'undefined' ? new Intl.Collator('en', { numeric: true, sensitivity: 'base' }) : { compare: (a, b) => (a < b ? -1 : a > b ? 1 : 0) };
export const cmp = (a, b) => collator.compare(a, b);
// What the Level list adds after an exam's name, so the reader knows who sat it (owner's request 2026-11-12). Only the list: titles and results keep the plain name.
export const LEVEL_NOTE = { psle: 'Standard 7', ftna: 'Form 2', csee: 'Form 4', acsee: 'Form 6', qt: 'Private' };
export const levelLabel = (id, name) => (LEVEL_NOTE[id] ? `${name} (${LEVEL_NOTE[id]})` : name);
// The choices of the Level list, in order: "All levels", then each group as a heading you can choose itself (O-Level) with its exams under it (FTNA, CSEE, QT).
// A group with one exam is one choice ("A-Level · ACSEE (Form 6)"), so nothing is said twice. Used by the build (f = null: no counts) and by the browser
// (f = facets(): counts, and exams with nothing for the other choices are left out unless chosen). Each: { value, label, cls: all | head | item | solo, count }.
export function levelChoices(levels, groups, f, current = '') {
  const cnt = (id) => (f ? f.level.get(id) || 0 : null);
  const show = (l) => !f || cnt(l.id) > 0 || l.id === current;
  const out = [{ value: '', label: 'All levels', cls: 'all', count: f ? [...f.level.values()].reduce((a, b) => a + b, 0) : null }];
  for (const l of levels) if (!l.group && show(l)) out.push({ value: l.id, label: levelLabel(l.id, l.name), cls: 'solo', count: cnt(l.id) });
  for (const g of Object.keys(groups)) {
    const inG = levels.filter((l) => l.group === g && show(l));
    if (!inG.length) continue;
    if (inG.length === 1) { out.push({ value: inG[0].id, label: `${groups[g]} · ${levelLabel(inG[0].id, inG[0].name)}`, cls: 'head', count: cnt(inG[0].id) }); continue; }
    out.push({ value: g, label: groups[g], cls: 'head', count: f ? f.group.get(g) || 0 : null });
    for (const l of inG) out.push({ value: l.id, label: levelLabel(l.id, l.name), cls: 'item', count: cnt(l.id) });
  }
  if (current && !out.some((o) => o.value === current)) out.push({ value: current, label: groups[current] || levels.find((l) => l.id === current)?.name || current, cls: 'solo', count: 0 });
  return out;
}

/** "Physics" + "Paper 1" -> "Physics Paper 1"; "Paper" -> "Physics"; a chip that already names the subject is used alone (and a chip the subject already carries is left out). */
export function titleOf(subject, chip) {
  const c = String(chip || '').trim();
  if (!c || c === 'Paper') return subject;
  const fc = fold(c), fs = fold(subject);
  if (fs.includes(fc)) return subject;
  const names = String(subject).split('/').map(fold).filter((n) => n.length >= 4);
  if (names.some((n) => fc.includes(n))) return c;
  const lead = fc.split(' ')[0];
  if (lead.length >= 5 && names.some((n) => n.split(' ')[0] === lead)) return c;
  return `${subject}${/^(paper|practical|alternative|assessment|theory|oral|checklist|advanced)\b/i.test(c) ? ' ' : ' – '}${c}`;
}

const FILE_ID = /^[0-9a-f]{16}$/;
const SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** The page of one exam + subject + year: every paper of it is listed there, and it is what the QR code printed on each paper opens. Root-absolute, never changes once a QR is printed. */
export const pagePath = (exam, slug, year) => `/past-papers/${exam}/${slug}/${year}/`;

/**
 * index.json -> { levels, groups, records }. One record per row: `file` (the paper) and `solFile` (its solution) are file names or ''; at least one of them is real.
 * A row with no valid file at all, or with a bad subject slug, is left out (nothing could be opened).
 */
export function decodeIndex(ix) {
  if (!ix || ix.v !== 2 || !Array.isArray(ix.r) || !Array.isArray(ix.s) || !Array.isArray(ix.c)) throw new Error('Unsupported past-papers index');
  const levels = ix.e.map(([id, name, who, group], order) => ({ id, name, who, group: group || '', order }));
  const groups = ix.g || {};
  // the subject filter lists a NAME once, whatever exam it comes from; the page address needs the slug of that exam, so a record keeps both
  const nameId = new Map();
  const subjectOf = ix.s.map(([name, slug]) => { if (!nameId.has(name)) nameId.set(name, nameId.size); return { name, slug, id: nameId.get(name) }; });
  const records = [];
  ix.r.forEach((row, i) => {
    const [L, year, Si, Ci, fileId, pages, view, solId, solPages, solView] = row;
    const lv = levels[L], sub = subjectOf[Si], chip = ix.c[Ci];
    const file = FILE_ID.test(fileId || '') ? fileId : '', solFile = FILE_ID.test(solId || '') ? solId : '';
    if (!lv || !sub || !(file || solFile) || !SLUG.test(sub.slug || '')) return; // nothing could be opened from this row
    records.push({
      i, level: lv.id, group: lv.group, levelName: lv.name, levelOrder: lv.order, year, subject: sub.id, subjectName: sub.name, slug: sub.slug, chip, title: titleOf(sub.name, chip),
      file, pages: (file && pages) || 0, view: !!file && view === 1, solFile, solPages: (solFile && solPages) || 0, solView: !!solFile && solView === 1, path: pagePath(lv.id, sub.slug, year),
      hay: fold(`necta ${lv.name} ${lv.who} ${year} ${sub.name} ${chip}`), nameF: fold(sub.name),
    });
  });
  return { levels, groups, records };
}

/** Every row of one subject and year, in list order, by page address: what the reader gets to switch between (Paper 1 | Paper 1 solution | Paper 2). */
export function papersByPage(records) {
  const out = new Map();
  for (const r of records) { const l = out.get(r.path); if (l) l.push(r); else out.set(r.path, [r]); }
  return out;
}

/**
 * What View paper and View solution hand to the reader (js/papers-reader.js, openReader): every file of the same exam, subject and year (`list`, the entries of
 * papersByPage), each paper followed by its solution, and the place of the one pressed (`want`: 'paper' or 'solution'; a row that has only the other one opens that).
 * Labels: `Paper` and `Solution` when the page has one row, `<chip>` and `<chip> solution` when it has several. A lone paper with no solution keeps its own chip, so
 * nothing changes on a page that has no solution. A file has a view patch address only when a patch exists (the reader then shows it without the watermark;
 * without one it shows the published file as it is).
 */
export function readerDocs(r, list, base, viewBase, want = 'paper') {
  const rows = list && list.includes(r) ? list : [r], one = rows.length === 1;
  const docs = [];
  let index = 0;
  const add = (label, file, view) => docs.push({ label, url: `${base}/${file}.pdf`, ...(view ? { patchUrl: `${viewBase}/${file}.mbv` } : {}) });
  for (const x of rows) {
    if (x === r) index = docs.length + (x.file && x.solFile && want === 'solution' ? 1 : 0);
    if (x.file) add(one && x.solFile ? 'Paper' : x.chip, x.file, x.view);
    if (x.solFile) add(one ? 'Solution' : `${x.chip} solution`, x.solFile, x.solView);
  }
  return { docs, index };
}

/* "physics solution", "majibu ya physics", "answers biology 2023": these words mean "a row that has a solution". They count from the third letter on (so the list does
   not empty while the word is being typed) and only for rows with a solution; shorter beginnings never do, or "ma" (Mathematics) would bring every row with "majibu".
   The small words people put between them are skipped, but only next to one of these words. */
const SOLUTION_WORDS = ['solutions', 'answers', 'majibu'];
const LINK_WORDS = new Set(['ya', 'za', 'to', 'for', 'of', 'and', 'the', 'with']);
const asksSolution = (t) => t.length >= 3 && SOLUTION_WORDS.some((w) => w.startsWith(t));
/** The search text without the words that ask for a solution; '' when nothing else is left, null when it does not ask for one. */
export function withoutSolutionWords(q) {
  const toks = fold(q).split(' ');
  return toks.some(asksSolution) ? toks.filter((t) => !asksSolution(t) && !LINK_WORDS.has(t)).join(' ') : null;
}

/** 0 exact subject, 1 subject prefix, 2 every word starts a word, 3 every word is somewhere in the text; Infinity = no match. */
const LEVEL_WORDS = new Set(['csee', 'acsee', 'psle', 'ftna', 'gatce', 'dsee', 'dtee']);
export function score(r, q) {
  const f = fold(q);
  if (!f) return 0;
  if (r.nameF === f) return 0;
  if (r.nameF.startsWith(f)) return 1;
  let toks = f.split(' ');
  if (toks.some(asksSolution)) toks = toks.filter((t) => !LINK_WORDS.has(t));
  const sol = (t) => !!r.solFile && asksSolution(t);
  // an exam's own name in the text means that exam ("csee" must not bring ACSEE papers because the letters are inside the word)
  if (toks.some((t) => LEVEL_WORDS.has(t) && t !== r.level)) return Infinity;
  const words = r.hay.split(' ');
  if (toks.every((t) => words.some((w) => w.startsWith(t)) || sol(t))) return 2;
  if (toks.every((t) => r.hay.includes(t) || sol(t))) return 3;
  return Infinity;
}

// st.level is an exam id ("csee") or a group id ("teachers" = every Teachers Education exam); st.sol is true when only rows with a solution are wanted
const keep = (r, st, skip) => (skip === 'level' || !st.level || r.level === st.level || r.group === st.level)
  && (skip === 'subject' || st.subject === '' || st.subject == null || r.subject === Number(st.subject))
  && (skip === 'year' || !st.year || String(r.year) === String(st.year))
  && (skip === 'sol' || !st.sol || !!r.solFile);

export const byDefault = (a, b) => b.year - a.year || a.levelOrder - b.levelOrder || cmp(a.subjectName, b.subjectName) || cmp(a.chip, b.chip);

/** Records that match every filter and the free text, best match first, then newest year. */
export function search(recs, st) {
  const res = [];
  for (const r of recs) {
    if (!keep(r, st)) continue;
    const s = st.q ? score(r, st.q) : 0;
    if (s !== Infinity) res.push([s, r]);
  }
  res.sort((a, b) => a[0] - b[0] || byDefault(a[1], b[1]));
  return res.map((x) => x[1]);
}

/**
 * Cascading options: each list is counted with every OTHER filter applied, so the level, subject and year lists only offer values that still
 * have results, with their counts. `solutions` says how many of the current matches have a solution and how many do not (the "With solutions" button shows when both are there).
 */
export function facets(recs, st) {
  const level = new Map(), group = new Map(), subject = new Map(), year = new Map();
  const solutions = { with: 0, without: 0 };
  const qs = st.q ? new Map() : null;
  const okQ = (r) => { if (!qs) return true; if (!qs.has(r)) qs.set(r, score(r, st.q) !== Infinity); return qs.get(r); };
  for (const r of recs) {
    if (!okQ(r)) continue;
    if (keep(r, st, 'level')) { level.set(r.level, (level.get(r.level) || 0) + 1); if (r.group) group.set(r.group, (group.get(r.group) || 0) + 1); }
    if (keep(r, st, 'subject')) { const e = subject.get(r.subject) || { id: r.subject, name: r.subjectName, count: 0 }; e.count++; subject.set(r.subject, e); }
    if (keep(r, st, 'year')) year.set(r.year, (year.get(r.year) || 0) + 1);
    if (keep(r, st, 'sol')) solutions[r.solFile ? 'with' : 'without']++;
  }
  return {
    level,
    group,
    solutions,
    subjects: [...subject.values()].sort((a, b) => cmp(a.name, b.name)),
    years: [...year].map(([y, count]) => ({ year: y, count })).sort((a, b) => b.year - a.year),
  };
}

/** The subject list under the field: names that start with (or have a word that starts with) the text first, then names that contain it. */
export function filterSubjects(subjects, text) {
  const f = fold(text);
  if (!f) return subjects;
  const pre = [], sub = [];
  for (const s of subjects) {
    const n = fold(s.name);
    if (n.startsWith(f) || n.split(' ').some((w) => w.startsWith(f))) pre.push(s);
    else if (n.includes(f)) sub.push(s);
  }
  return [...pre, ...sub];
}

/** When nothing matches: which single relaxation brings results back (with its count), and the nearest years that have some. */
export function suggestions(recs, st) {
  const out = [];
  const count = (s) => search(recs, s).length;
  if (st.sol) { const n = count({ ...st, sol: false }); if (n) out.push({ drop: 'sol', count: n }); }
  // "physics solution 1999": the same words without "solution"
  const rest = st.q ? withoutSolutionWords(st.q) : null;
  if (rest) { const n = count({ ...st, q: rest }); if (n) out.push({ set: 'q', value: rest, count: n }); }
  for (const key of ['year', 'subject', 'level', 'q']) {
    if (st[key] === '' || st[key] == null) continue;
    const n = count({ ...st, [key]: '' });
    if (n) out.push({ drop: key, count: n });
  }
  if (st.year) {
    const ys = facets(recs, st).years.map((y) => y.year).sort((a, b) => Math.abs(a - st.year) - Math.abs(b - st.year) || b - a).slice(0, 3);
    for (const y of ys) out.push({ set: 'year', value: String(y), count: count({ ...st, year: String(y) }) });
  }
  return out;
}

/**
 * Build side: the whole manifest of format v2 (content/papers-manifest.json: { v: 2, years: { "csee-2019": { subjects: [{ slug, name, papers: [{ chip, file?, pages, view, sol?: { file, pages, view } }] }] } } })
 * -> the compact index above. Newest year first, so a plain read of the file is already in list order. Throws on a manifest that is not v2, on a bad file id or slug and
 * on a row with neither a paper nor a solution, so a broken manifest stops the build instead of making a search that opens nothing.
 */
export function buildIndex(manifest, order = ['csee', 'acsee', 'psle', 'ftna'], whoOf = {}, groupOf = {}, groupNames = {}) {
  if (!manifest || manifest.v !== 2 || !manifest.years || typeof manifest.years !== 'object') throw new Error('buildIndex needs a past-papers manifest of format v2 (run node scripts/papers-manifest.mjs)');
  const years = manifest.years;
  const exams = order.filter((id) => Object.keys(years).some((k) => k.startsWith(`${id}-`)));
  const subjects = [], subjectIx = new Map(), chips = [], chipIx = new Map();
  const rows = [];
  for (const [key, entry] of Object.entries(years)) {
    const [exam, y] = key.split('-');
    const L = exams.indexOf(exam);
    if (L < 0) continue;
    for (const s of entry.subjects || []) {
      if (!SLUG.test(String(s.slug || ''))) throw new Error(`${key}: bad subject slug "${s.slug}"`);
      const sk = `${s.name}\u0000${s.slug}`;
      if (!subjectIx.has(sk)) { subjectIx.set(sk, subjects.length); subjects.push([s.name, s.slug]); }
      for (const p of s.papers || []) {
        const has = p.file != null && p.file !== '', sol = p.sol || null;
        if (!has && !sol) throw new Error(`${key}/${s.slug}: "${p.id}" has neither a paper nor a solution`);
        if (has && !FILE_ID.test(String(p.file))) throw new Error(`${key}/${s.slug}: "${p.id}" has no valid file id`);
        if (sol && !FILE_ID.test(String(sol.file || ''))) throw new Error(`${key}/${s.slug}: "${sol.id || p.id}" has no valid file id for its solution`);
        const chip = String(p.chip || 'Paper');
        if (!chipIx.has(chip)) { chipIx.set(chip, chips.length); chips.push(chip); }
        rows.push([L, Number(y), subjectIx.get(sk), chipIx.get(chip), ...(has ? [p.file, p.pages || 0, p.view ? 1 : 0] : ['', 0, 0]), ...(sol ? [sol.file, sol.pages || 0, sol.view ? 1 : 0] : [])]);
      }
    }
  }
  rows.sort((a, b) => b[1] - a[1] || a[0] - b[0] || cmp(subjects[a[2]][0], subjects[b[2]][0]) || cmp(subjects[a[2]][1], subjects[b[2]][1]) || cmp(chips[a[3]], chips[b[3]]) || (a[4] < b[4] ? -1 : 1));
  const used = [...new Set(exams.map((id) => groupOf[id]).filter(Boolean))];
  return {
    v: 2,
    e: exams.map((id) => (groupOf[id] ? [id, id.toUpperCase(), whoOf[id] || '', groupOf[id]] : [id, id.toUpperCase(), whoOf[id] || ''])),
    ...(used.length ? { g: Object.fromEntries(used.map((g) => [g, groupNames[g] || g])) } : {}),
    s: subjects,
    c: chips,
    r: rows,
  };
}
