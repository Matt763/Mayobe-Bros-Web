// The search bar under the hero of Examination Past Papers: its logic (js/papers-core.js, shared with the build), the index the build writes from the v2 manifest
// (retyped papers only: no solutions, no original scans), the markup of the bar, and the rules its script keeps.
//   node --no-warnings --test scripts/tests/papers-search.test.mjs
// The logic and markup tests run on a manifest built inside this file and, when content/papers-manifest.json is already the v2 manifest, on that one too.
// The tests of the built pages (label page, exam sections, the index file on disk) run only when `node scripts/build.mjs` has made them from a v2 manifest.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import * as C from '../../js/papers-core.js';
import { papersSearchHtml } from '../lib/papers-search.mjs';
import { EXAMS, GROUPS, SEARCH_ORDER } from '../lib/papers-app.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const ORDER = SEARCH_ORDER; // psle, ftna, csee, qt, acsee, gatce, dsee, dtee
const WHO = Object.fromEntries(Object.entries(EXAMS).map(([id, x]) => [id, x.who]));
const GROUP_OF = Object.fromEntries(Object.entries(EXAMS).map(([id, x]) => [id, x.group]));
const TEACHERS = ['gatce', 'dsee', 'dtee'];
const SECTION_EXAMS = { csee: ['csee'], acsee: ['acsee'], psle: ['psle'], ftna: ['ftna'], qt: ['qt'], 'teachers-education': TEACHERS };
const LABEL = 'category/educational/examination-past-papers';
const makeIndex = (m) => C.buildIndex(m, ORDER, WHO, GROUP_OF, GROUPS);

/* ------------------------------------------------------------------ a small v2 manifest, and a big one for the size budget */
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 16);
function fixture() {
  const years = {};
  const add = (exam, year, slug, name, chips, view = 1) => {
    (years[`${exam}-${year}`] ||= { subjects: [] }).subjects.push({
      slug, name,
      papers: chips.map((chip, n) => ({ id: `${exam}-${year}-${slug}-${n}`, chip, file: sha(`${exam}/${year}/${slug}/${chip}`), pages: 3 + n, bytes: 90000, view })),
    });
  };
  for (const y of [2019, 2020, 2021]) {
    add('csee', y, 'physics', 'Physics', ['Paper 1', 'Paper 2']);
    add('csee', y, 'chemistry', 'Chemistry', ['Paper 1', 'Practical 2A']);
    add('csee', y, 'biology', 'Biology', ['Paper 1']);
    add('csee', y, 'basic-mathematics', 'Basic Mathematics', ['Paper']);
    add('csee', y, 'civic-and-moral-education', 'Civic and Moral Education / Uraia na Maadili', ['Paper']);
    add('csee', y, 'kiswahili', 'Kiswahili', ['Paper']);
  }
  for (const y of [2019, 2020]) {
    add('acsee', y, 'physics', 'Physics', ['Paper 1', 'Paper 2', 'Practical 3A']);
    add('acsee', y, 'chemistry', 'Chemistry', ['Paper 1']);
    add('acsee', y, 'basic-applied-mathematics', 'Basic Applied Mathematics', ['Paper']);
    add('psle', y, 'mathematics', 'Mathematics', ['Paper']);
    add('psle', y, 'kiswahili', 'Kiswahili', ['Paper']);
    add('psle', y, 'english-language', 'English Language', ['Paper']);
  }
  add('ftna', 2020, 'physics', 'Physics', ['Paper']);
  add('qt', 2013, 'qualifying-test', 'Qualifying Test', ['Paper'], 0); // a paper without a view patch
  add('gatce', 2005, 'biology', 'Biology', ['Paper']);
  for (const y of [2005, 2006, 2007]) add('dsee', y, 'biology', 'Biology', ['Paper']);
  add('dtee', 2019, 'brickwork-and-blockwork', 'Brickwork and Blockwork', ['Paper']);
  return { v: 2, subjects: {}, years };
}
// about the size of the real set (1,760 papers over 209 exam-years, 100 subjects), with random file names (the one part that does not compress)
function bigFixture() {
  let seed = 7;
  const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const subjects = Array.from({ length: 100 }, (_, i) => [`Subject ${String.fromCharCode(65 + (i % 26))}${i} / Somo ${i}`, `subject-${String.fromCharCode(97 + (i % 26))}${i}`]);
  const years = {};
  let n = 0;
  for (const exam of ORDER) {
    for (let y = 1986; y <= 2025 && n < 1760; y++) {
      if (rnd() < 0.55) continue;
      const subs = [];
      const take = 1 + Math.floor(rnd() * 14);
      const used = new Set();
      for (let k = 0; k < take; k++) {
        const [name, slug] = subjects[Math.floor(rnd() * subjects.length)];
        if (used.has(slug)) continue; used.add(slug);
        const chips = rnd() < 0.5 ? ['Paper'] : rnd() < 0.5 ? ['Paper 1', 'Paper 2'] : ['Paper 1', 'Paper 2', 'Practical 3A'];
        subs.push({ slug, name, papers: chips.map((chip, j) => ({ id: `${exam}-${y}-${slug}-${j}`, chip, file: crypto.randomBytes(8).toString('hex'), pages: 2 + Math.floor(rnd() * 12), bytes: 100000, view: 1 })) });
        n += chips.length;
      }
      if (subs.length) years[`${exam}-${y}`] = { subjects: subs };
    }
  }
  return { v: 2, subjects: {}, years };
}
const onDisk = exists('content/papers-manifest.json') ? JSON.parse(read('content/papers-manifest.json')) : null;
const real = onDisk && onDisk.v === 2 ? onDisk : null;
// PAPERS_MANIFEST=/path/to/manifest.json tries another v2 manifest (for example one made with `node scripts/papers-manifest.mjs --out`) without touching content/
const other = process.env.PAPERS_MANIFEST ? JSON.parse(fs.readFileSync(path.resolve(process.env.PAPERS_MANIFEST), 'utf8')) : null;
const DATASETS = [{ name: 'fixture', manifest: fixture() }, ...(real ? [{ name: 'content/papers-manifest.json', manifest: real }] : []), ...(other && other.v === 2 ? [{ name: 'PAPERS_MANIFEST', manifest: other }] : [])];
for (const d of DATASETS) { d.index = makeIndex(d.manifest); d.decoded = C.decodeIndex(d.index); }
const FIX = DATASETS[0];
const papersOf = (manifest) => Object.entries(manifest.years).flatMap(([key, e]) => e.subjects.flatMap((s) => s.papers.map((p) => ({ exam: key.split('-')[0], year: Number(key.split('-')[1]), slug: s.slug, name: s.name, ...p }))));

const bar = (extra = {}) => papersSearchHtml({
  u: (p) => p, e: (t) => String(t).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'), indexUrl: '/data/papers-index.json', pdfBase: '/pdf', trust: [],
  levels: ORDER.map((id) => ({ id, name: EXAMS[id].abbr, group: EXAMS[id].group || '' })), groups: GROUPS, ...extra,
});

/* ------------------------------------------------------------------ the index */
test('the index decodes back to exactly the manifest\'s papers: one row per paper, newest year first, small', () => {
  for (const { name, manifest, index, decoded } of DATASETS) {
    const want = papersOf(manifest);
    assert.equal(index.v, 2, name);
    assert.equal(index.r.length, want.length, `${name}: one row per published paper`);
    assert.equal(decoded.records.length, want.length, `${name}: every row decodes`);
    const key = (x) => [x.exam, x.year, x.slug, x.chip, x.file, x.pages || 0, x.view ? 1 : 0].join('|');
    assert.deepEqual(decoded.records.map((r) => key({ exam: r.level, year: r.year, slug: r.slug, chip: r.chip, file: r.file, pages: r.pages, view: r.view })).sort(), want.map(key).sort(), `${name}: same papers, same files, same view flags`);
    assert.deepEqual(decoded.levels.map((l) => l.id), ORDER.filter((id) => want.some((w) => w.exam === id)), `${name}: school order, then Teachers Education`);
    for (let i = 1; i < decoded.records.length; i++) assert.ok(decoded.records[i - 1].year >= decoded.records[i].year, `${name}: newest year first`);
    for (const r of decoded.records) assert.match(r.file, /^[0-9a-f]{16}$/, `${name}: file ids are 16 hex characters`);
    for (const r of index.r) assert.equal(r.length, 7, 'a row is [exam, year, subject, chip, file, pages, view]');
    assert.deepEqual(Object.keys(index).sort(), ['c', 'e', 'g', 'r', 's', 'v'].filter((k) => k !== 'g' || index.g).sort(), 'v, e, g (groups), s (subjects), c (chips), r (rows)');
  }
  assert.throws(() => C.decodeIndex({ v: 1, e: [], s: [], r: [] }), /Unsupported/, 'the earlier index (with solutions) is refused');
  assert.throws(() => C.buildIndex({ csee: {} }), /format v2/, 'a v1 manifest stops the build');
  const bad = fixture(); bad.years['csee-2019'].subjects[0].papers[0].file = 'not-a-hash';
  assert.throws(() => makeIndex(bad), /no valid file id/, 'a paper without a real file name stops the build');
});

test('every row has the page of its own subject and year: /past-papers/<exam>/<slug>/<year>/ (what the QR on the paper opens)', () => {
  for (const { name, manifest, decoded } of DATASETS) {
    for (const r of decoded.records) {
      assert.match(r.path, /^\/past-papers\/[a-z]+\/[a-z0-9][a-z0-9-]*\/\d{4}\/$/, `${name}: ${r.path}`);
      assert.equal(r.path, `/past-papers/${r.level}/${r.slug}/${r.year}/`);
      assert.equal(r.path, C.pagePath(r.level, r.slug, r.year));
    }
    // the same pages the manifest has: no page is missing and none is invented
    const fromManifest = new Set(Object.entries(manifest.years).flatMap(([key, e]) => e.subjects.map((s) => `/past-papers/${key.split('-')[0]}/${s.slug}/${key.split('-')[1]}/`)));
    assert.deepEqual(new Set(decoded.records.map((r) => r.path)), fromManifest, `${name}: the pages of the rows are the pages of the manifest`);
    // every paper of one page is listed together, in the order the reader should switch between them
    const by = C.papersByPage(decoded.records);
    assert.equal(by.size, fromManifest.size);
    for (const [p, list] of by) { assert.ok(list.every((r) => r.path === p)); assert.deepEqual(list.map((r) => r.chip), [...list.map((r) => r.chip)].sort(C.cmp), `${name}: ${p} Paper 1 before Paper 2`); }
  }
  const phys = C.papersByPage(FIX.decoded.records).get('/past-papers/acsee/physics/2019/');
  assert.deepEqual(phys.map((r) => r.chip), ['Paper 1', 'Paper 2', 'Practical 3A']);
  assert.equal(C.papersByPage(FIX.decoded.records).get('/past-papers/csee/physics/2019/').length, 2, 'CSEE and ACSEE physics are two pages');
});

test('one name, two slugs: the subject list shows a name once, each exam keeps the slug of its own page', () => {
  const m = fixture();
  m.years['psle-2020'].subjects.push({ slug: 'maths', name: 'Physics', papers: [{ id: 'x', chip: 'Paper', file: sha('x'), pages: 2, view: 1 }] }); // same name as CSEE physics, another slug
  const { records } = C.decodeIndex(makeIndex(m));
  const physics = records.filter((r) => r.subjectName === 'Physics');
  assert.equal(new Set(physics.map((r) => r.subject)).size, 1, 'one subject id for the name');
  assert.ok(physics.some((r) => r.slug === 'maths') && physics.some((r) => r.slug === 'physics'));
  assert.equal(C.facets(records, { level: '', subject: '', year: '', q: '' }).subjects.filter((s) => s.name === 'Physics').length, 1);
});

test('the index stays small: about 1,760 papers fit in well under 90 KB compressed (the earlier index was about 60 KB)', () => {
  const sets = [{ name: 'synthetic 1,760 papers', index: makeIndex(bigFixture()) }, ...DATASETS.filter((d) => d !== FIX)];
  for (const { name, index } of sets) {
    const raw = Buffer.from(JSON.stringify(index));
    const gz = zlib.gzipSync(raw, { level: 9 }).length, br = zlib.brotliCompressSync(raw).length;
    console.log(`# index size, ${name}: ${index.r.length} rows, ${raw.length} bytes, gzip ${gz}, brotli ${br}`);
    assert.ok(gz < 90 * 1024, `${name}: ${gz} bytes gzip`);
    assert.ok(br < 90 * 1024, `${name}: ${br} bytes brotli`);
  }
  assert.ok(makeIndex(bigFixture()).r.length >= 1500, 'the synthetic set is about the size of the real one');
});

test('there is no solution and no original scan anywhere: not in the four files, not in the index', () => {
  for (const f of ['js/papers-core.js', 'scripts/lib/papers-search.mjs', 'js/papers-search.js', 'css/papers-search.css']) assert.doesNotMatch(read(f), /solution|original|\bscan/i, f);
  assert.doesNotMatch(bar(), /solution|original|\bscan|With solutions/i, 'the markup of the bar');
  for (const { name, index, decoded } of DATASETS) {
    assert.doesNotMatch(JSON.stringify(index), /solution|original|\bscan/i, `${name}: the index`);
    for (const r of decoded.records) for (const k of Object.keys(r)) assert.doesNotMatch(k, /solution|solPages|original/i, `${name}: record field ${k}`);
  }
});

/* ------------------------------------------------------------------ matching */
test('matching: exact subject first, prefix next, then words; accents and punctuation do not matter', () => {
  const { records } = FIX.decoded;
  const phys = C.search(records, { q: 'phys' });
  assert.equal(phys.length, 13, "6 CSEE + 6 ACSEE + 1 FTNA physics papers"); assert.ok(phys.every((r) => /phys/i.test(r.subjectName + r.chip)));
  assert.equal(C.search(records, { q: 'physics' })[0].subjectName, 'Physics');
  const y = C.search(records, { q: 'physics 2019' });
  assert.ok(y.length >= 5 && y.every((r) => r.year === 2019 && /physics/i.test(r.title)));
  assert.equal(C.fold('Fízikia / 1'), 'fizikia 1');
  assert.ok(C.search(records, { q: 'necta csee chemistry' }).every((r) => r.level === 'csee'));
  assert.equal(C.search(records, { q: 'zzzz' }).length, 0);
  assert.ok(C.search(records, { q: 'practical' }).every((r) => /practical/i.test(r.chip)), 'a paper name is searchable too');
  for (const { name, decoded } of DATASETS) { // on every dataset: whatever matches really contains the words
    const some = decoded.records[Math.floor(decoded.records.length / 2)];
    const found = C.search(decoded.records, { q: some.subjectName });
    assert.ok(found.length >= 1 && found[0].nameF === C.fold(some.subjectName), `${name}: the exact subject name comes first`);
  }
});

test('cascading counts: each list is counted with the other filters applied; subject suggestions start with what was typed', () => {
  const { records } = FIX.decoded;
  const f = C.facets(records, { level: 'psle', subject: '', year: '', q: '' });
  assert.deepEqual([...f.level.keys()].sort(), ORDER.filter((id) => records.some((r) => r.level === id)).sort(), 'the level list still offers the others');
  assert.ok(f.years.every((o) => o.year >= 2019 && o.year <= 2020), 'only PSLE years');
  assert.equal(f.years.reduce((n, o) => n + o.count, 0), records.filter((r) => r.level === 'psle').length);
  const subs = C.facets(records, { level: '', subject: '', year: '', q: '' }).subjects;
  const list = C.filterSubjects(subs, 'phys').map((s) => s.name);
  assert.ok(list[0].toLowerCase().startsWith('phys') && list.includes('Physics'));
  const sug = C.suggestions(records, { level: 'psle', subject: '', year: '1999', q: '' });
  assert.ok(sug.some((s) => s.drop === 'year') && sug.some((s) => s.set === 'year'), 'empty results offer a way back');
});

test('Teachers Education: GATCE, DSEE and DTEE are one group in the Level list; the group and each exam narrow the results', () => {
  for (const { name, decoded } of DATASETS) {
    const { records, levels, groups } = decoded;
    assert.deepEqual(Object.keys(groups), ['primary', 'olevel', 'alevel', 'teachers'].filter((g) => levels.some((l) => l.group === g)), `${name}: Primary, O-Level, A-Level, then Teachers Education`);
    assert.ok(levels.every((l) => l.group), `${name}: every exam sits under a heading`);
    const all = C.search(records, { level: 'teachers' });
    assert.equal(all.length, records.filter((r) => TEACHERS.includes(r.level)).length, `${name}: the group matches every Teachers Education exam and nothing else`);
    assert.equal(all.length, TEACHERS.reduce((n, id) => n + C.search(records, { level: id }).length, 0));
    const f = C.facets(records, { level: '', subject: '', year: '', q: '' });
    assert.equal(f.group.get('teachers') || 0, TEACHERS.reduce((n, id) => n + (f.level.get(id) || 0), 0), `${name}: the group count is the sum of its exams`);
    if (all.length) assert.equal(C.search(records, { q: 'teachers education' }).length, all.length, `${name}: the words "teachers education" find exactly the group`);
    assert.ok(C.search(records, { q: 'csee' }).every((r) => r.level === 'csee'), `${name}: CSEE does not bring Teachers Education or ACSEE papers`);
    assert.equal(C.search(records, { level: 'psle', q: 'dtee' }).length, 0);
  }
  const { records, levels } = FIX.decoded;
  assert.deepEqual(levels.filter((l) => l.group === 'olevel').map((l) => l.id), ['ftna', 'csee', 'qt']);
  assert.deepEqual(levels.filter((l) => l.group === 'teachers').map((l) => l.id), ['gatce', 'dsee', 'dtee']);
  assert.ok(C.search(records, { q: 'dsee biology' }).every((r) => r.level === 'dsee' && /biolog/i.test(r.subjectName)), 'an exam name in the text means that exam');
  assert.ok(C.facets(records, { level: 'teachers', subject: '', year: '', q: '' }).subjects.some((s) => /Brickwork/.test(s.name)), 'Teachers Education subjects only');
});

test('result titles read well: the subject, then the paper; never the same words twice', () => {
  assert.equal(C.titleOf('Physics', 'Paper'), 'Physics');
  assert.equal(C.titleOf('Physics', 'Paper 1'), 'Physics Paper 1');
  assert.equal(C.titleOf('Physics', 'Practical 2A'), 'Physics Practical 2A');
  assert.equal(C.titleOf('English', 'For Private Candidates Only'), 'English – For Private Candidates Only');
  assert.equal(C.titleOf('Mathematics – Vocational Stream', 'Vocational Stream'), 'Mathematics – Vocational Stream');
  assert.equal(C.titleOf('Hisabati / Mathematics', 'Mathematics (English)'), 'Mathematics (English)');
  for (const { decoded } of DATASETS) for (const r of decoded.records) assert.ok(r.title.length >= r.subjectName.length || r.title.length > 3, r.title); // never empty or cut to a stub
});

test('levelChoices: a heading is a choice, a single-exam group is one line, counts follow the facets, an exam with nothing is left out unless chosen', () => {
  const { records, levels, groups } = FIX.decoded;
  const plain = C.levelChoices(levels, groups, null);
  assert.deepEqual(plain.map((c) => c.label), ['All levels', 'Primary Level · PSLE (Standard 7)', 'O-Level', 'FTNA (Form 2)', 'CSEE (Form 4)', 'QT (Private)', 'A-Level · ACSEE (Form 6)', 'Teachers Education', 'GATCE', 'DSEE', 'DTEE']);
  assert.ok(plain.every((c) => c.count === null), 'no counts at build time');
  assert.deepEqual(plain.filter((c) => c.cls === 'head').map((c) => c.value), ['psle', 'olevel', 'acsee', 'teachers']);
  const f = C.facets(records, { level: '', subject: '', year: '2020', q: '' });
  const counted = C.levelChoices(levels, groups, f);
  assert.equal(counted.find((c) => c.value === 'olevel').count, ['ftna', 'csee', 'qt'].reduce((n, id) => n + (f.level.get(id) || 0), 0), 'the heading counts all of its exams');
  assert.ok(!counted.some((c) => c.value === 'csee' && f.level.get('csee') === 0), 'an exam with nothing for the chosen year is not offered');
  assert.ok(C.levelChoices(levels, groups, f, 'dtee').some((c) => c.value === 'dtee'), 'but a chosen one stays so the button can say what is chosen');
});

/* ------------------------------------------------------------------ what View paper hands to the reader */
test('View paper gives the reader every paper of the subject and year, starting at the one pressed; a patch only where one exists', () => {
  const { records } = FIX.decoded;
  const by = C.papersByPage(records);
  const list = by.get('/past-papers/acsee/physics/2020/');
  const second = list[1];
  const { docs, index } = C.readerDocs(second, list, '/pdf', '/view');
  assert.equal(docs.length, 3);
  assert.equal(index, 1, 'the paper pressed is the one shown first');
  assert.deepEqual(docs.map((d) => d.label), ['Paper 1', 'Paper 2', 'Practical 3A']);
  for (const [i, d] of docs.entries()) {
    assert.equal(d.url, `/pdf/${list[i].file}.pdf`);
    assert.equal(d.patchUrl, `/view/${list[i].file}.mbv`);
    assert.deepEqual(Object.keys(d).sort(), ['label', 'patchUrl', 'url'], 'exactly what the reader asks for');
  }
  const qt = records.find((r) => r.level === 'qt');
  const one = C.readerDocs(qt, by.get(qt.path), 'https://files.example/pdf', 'https://files.example/view');
  assert.equal(one.docs.length, 1);
  assert.ok(!('patchUrl' in one.docs[0]), 'no patch address when the paper has no view patch (the reader then shows the published file)');
  assert.equal(one.docs[0].url, `https://files.example/pdf/${qt.file}.pdf`);
  assert.equal(C.readerDocs(second, null, '/pdf', '/view').index, 0, 'a paper alone');
});

/* ------------------------------------------------------------------ the markup of the bar */
function checkBar(html, where) {
  const esc = (t) => t.replace(/[()]/g, '\\$&');
  const choice = (value, label, cls) => new RegExp(`<li id="pps-level-list-\\d+" role="option" class="pps-option pps-lv pps-lv--${cls}" data-v="${value}" aria-selected="false"><span>${esc(label)}</span></li>`);
  // Level is the site's own list: a button and a listbox, not the browser's picker; a group heading is a choice itself, so nothing says "All O-Level"
  assert.match(html, /<button type="button" class="pps-control pps-selbtn" id="pps-level"/, `${where}: the Level list is a button that opens a listbox`);
  assert.ok(!/<select|<optgroup/.test(html), `${where}: no native select in the search bar`);
  assert.ok(!/All (O-Level|A-Level|Primary Level|Teachers Education)/.test(html), `${where}: a heading is chosen itself, there is no "All ..." line`);
  for (const [v, l, c] of [['olevel', 'O-Level', 'head'], ['ftna', 'FTNA (Form 2)', 'item'], ['csee', 'CSEE (Form 4)', 'item'], ['qt', 'QT (Private)', 'item'], ['psle', 'Primary Level · PSLE (Standard 7)', 'head'], ['acsee', 'A-Level · ACSEE (Form 6)', 'head'],
    ['teachers', 'Teachers Education', 'head'], ['gatce', 'GATCE', 'item'], ['dsee', 'DSEE', 'item'], ['dtee', 'DTEE', 'item']]) assert.match(html, choice(v, l, c), `${where}: ${l}`);
  assert.ok(html.indexOf('data-v="olevel"') < html.indexOf('data-v="ftna"') && html.indexOf('data-v="qt"') < html.indexOf('data-v="acsee"'), `${where}: O-Level, its exams, then A-Level`);
  assert.ok(!/\sstyle="/.test(html), `${where}: no style attribute in the search bar`);
  assert.ok(!/<[^>]+\son\w+=/i.test(html), `${where}: no inline handlers`);
  assert.match(html, /data-pdf-base="[^"]+" data-view-base="[^"]+" data-page="[^"]*\/past-papers\/\{exam\}\/\{slug\}\/\{year\}\/"/, `${where}: where the papers, the view patches and the pages are`);
  assert.ok(!/data-post=/.test(html), `${where}: a result links to its own page, not to the year's post`);
}

test('the bar: Level | Year | Subject | Clear, the three addresses it needs, and nothing about solutions', () => {
  checkBar(bar(), 'papersSearchHtml');
  assert.match(bar(), /data-pdf-base="\/pdf" data-view-base="\/view" data-page="\/past-papers\/\{exam\}\/\{slug\}\/\{year\}\/"/, 'the view patches are found next to the PDFs');
  assert.match(bar({ pdfBase: 'https://files.example/pdf' }), /data-view-base="https:\/\/files\.example\/view"/, 'also on a file host');
  assert.match(bar({ viewBase: 'https://v.example/p' }), /data-view-base="https:\/\/v\.example\/p"/, 'or told directly');
  assert.match(bar({ u: (p) => `/site${p}` }), /data-page="\/site\/past-papers\/\{exam\}\/\{slug\}\/\{year\}\/"/, 'under a base path');
  assert.match(bar({ postPath: '/post/x/' }), /<section class="pps"/, 'the earlier postPath option is simply ignored');
});

const labelBuilt = exists(`${LABEL}/index.html`) ? read(`${LABEL}/index.html`) : '';
const fresh = real && labelBuilt.includes('data-page="') && exists('data/papers-index.json') && JSON.parse(read('data/papers-index.json')).v === 2;
const SKIP = 'run node scripts/build.mjs from the v2 manifest first';

test('the built index file is what the build makes from the manifest, and is small', { skip: !fresh && SKIP }, () => {
  const index = JSON.parse(read('data/papers-index.json'));
  assert.deepEqual(index, makeIndex(real), 'the file on disk is what the build makes from the manifest');
  assert.ok(fs.statSync(path.join(ROOT, 'data/papers-index.json')).size < 200 * 1024);
});

test('the label page: the search bar is right under the hero, before the sub-menu and the cards, on every page of the label and of each exam', { skip: !fresh && SKIP }, () => {
  const pages = [`${LABEL}/index.html`, `${LABEL}/page/2/index.html`, ...['csee', 'acsee', 'psle', 'ftna', 'qt', 'teachers-education'].map((s) => `${LABEL}/${s}/index.html`)].filter(exists);
  for (const f of pages) {
    const html = read(f);
    assert.equal((html.match(/<section class="pps" data-pps /g) || []).length, 1, `${f}: one search bar`);
    const at = (re) => html.search(re);
    assert.ok(at(/class="hero /) < at(/data-pps /) && at(/data-pps /) < at(/class="subnav"/) && at(/class="subnav"/) < at(/class="grid/), `${f}: hero, search, sub-menu, cards`);
    checkBar(/<section class="pps"[\s\S]*?<\/section>/.exec(html)[0], f);
    const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1].replace(/&#39;/g, "'");
    assert.match(csp, /script-src [^;]*'wasm-unsafe-eval'/, `${f}: pdf.js may decode the papers`);
    assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp) && !/'unsafe-eval'/.test(csp), `${f}: no inline or eval scripts`);
    assert.match(html, /css\/papers-search\.css/); assert.match(html, /js\/papers-search\.js/);
  }
  assert.ok(!/data-pps/.test(read('category/educational/results/index.html')), 'other labels have no search bar');
  assert.ok(!/wasm-unsafe-eval/.test(read('category/educational/results/index.html')), 'and no pdf.js policy');
});

test('the exam sections: each with its own picture, listing only its own years newest first', { skip: !fresh && SKIP }, () => {
  const cats = JSON.parse(read('content/categories.json')).flatMap((c) => c.labels).find((l) => l.slug === 'examination-past-papers');
  assert.equal(cats.search, 'papers');
  assert.deepEqual(cats.sections.map((s) => s.slug), ['csee', 'acsee', 'psle', 'ftna', 'qt', 'teachers-education']);
  for (const s of cats.sections) assert.ok(exists(s.image), s.image);
  for (const s of cats.sections) {
    const exams = SECTION_EXAMS[s.slug];
    const years = Object.keys(real.years).filter((k) => exams.includes(k.split('-')[0])).map((k) => Number(k.split('-')[1])).sort((a, b) => b - a);
    if (!years.length) continue;
    const first = read(`${LABEL}/${s.slug}/index.html`);
    const slugs = [...first.matchAll(/past-papers-(\d{4})\/"/g)].map((m) => Number(m[1]));
    assert.ok(slugs.length >= Math.min(10, years.length), `${s.slug}: the first page lists its years`);
    assert.equal(slugs[0], years[0], `${s.slug}: newest year first`);
    assert.ok([...first.matchAll(/href="[^"]*necta-(\w+)-past-papers-\d{4}\/"/g)].every((m) => exams.includes(m[1])), `${s.slug}: only its own exams`);
    assert.equal(Number((first.match(/(\d+) articles/) || [])[1]), years.length, `${s.slug}: the count is the number of exam years that have papers`);
  }
});

/* ------------------------------------------------------------------ the script and the styles */
test('the script: five results, one View paper button, an Open page link, nothing stored, no inline handlers, no native smooth scroll', () => {
  const js = read('js/papers-search.js'), css = read('css/papers-search.css'), pager = read('js/pager.js');
  assert.match(js, /LIMIT = 5/);
  assert.ok(!/localStorage|sessionStorage|document\.cookie|indexedDB/.test(js), 'nothing is stored');
  assert.ok(!/behavior:\s*'smooth'|scrollIntoView\(\{[^}]*smooth/.test(js), 'no native smooth scrolling');
  assert.ok(!/location\.assign|location\.href\s*=/.test(js), 'nothing reloads the page');
  assert.ok(!/\.innerHTML\s*=/.test(js.replace(/t\.innerHTML = `<svg[^`]*`;/, '')), 'no HTML written except the fixed icons');
  assert.match(js, /addEventListener\(k\.replace\(\/\^on\/, ''\), v\)/, 'handlers are listeners, not on* attributes');
  assert.match(js, /import\('\.\/papers-reader\.js'\)/, 'rows open the in-site reader');
  // one button and one link per result
  assert.equal((js.match(/'View paper'/g) || []).length, 1, 'one View paper button');
  assert.match(js, /h\('a', \{ class: 'pps-btn pps-btn--line', href: pageOf\(r\) \}[^\n]*'Open page'/, 'a plain link to the page of the paper\'s subject and year');
  assert.match(js, /pps-sr' \}, ` for \$\{r\.subjectName\}, \$\{r\.levelName\} \$\{r\.year\}`/, 'the link\'s name says which paper it is for');
  assert.match(js, /C\.readerDocs\(r, siblings\.get\(r\.path\), base, viewBase\)/, 'the reader gets all the papers of the subject and year');
  assert.match(js, /pps\.dataset\.viewBase/, 'the view patches address comes from data-view-base');
  assert.match(js, /pps\.dataset\.page/, 'the page address comes from data-page');
  assert.match(js, /openReader\(\{ docs, index, title:/);
  assert.match(pager, /keepSearch/, 'pager.js keeps the search bar in place');
  assert.match(pager, /needs its own page load/);
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) assert.match(m[1], /^pps-/);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.ok(!/:focus-visible\s*\{[^}]*box-shadow:[^;}]*(blue|#2f6bff)/i.test(css), 'no blue field ring');
  // motion: only opacity and transform in keyframes, and the results panel's height by script
  for (const m of css.matchAll(/@keyframes\s+[\w-]+\s*\{([\s\S]*?\}\s*)\}/g)) assert.ok(!/(^|[\s{;])(height|width|top|left|margin|padding)\s*:/.test(m[1]), `keyframes move only opacity and transform: ${m[1].slice(0, 60)}`);
});

test('small screens put Level, then Year, then Subject; the subject list is wide and a child of the card; a list in use brings the bar into focus', () => {
  const css = read('css/papers-search.css'), js = read('js/papers-search.js');
  const html = bar();
  // order on small screens (owner's request, 2026-11-12): one column Level, Year, Subject, Clear; two columns Level | Year, Subject, Clear
  assert.match(css, /grid-template-areas: "level" "year" "subject" "go"/, 'phones: one column in the asked order');
  assert.match(css, /grid-template-areas: "level year" "subject subject" "go go"/, 'small tablets: Level beside Year, then Subject');
  assert.match(css, /grid-template-areas: "level year subject go"/, 'wide screens: one row in the same order, Level, Year, Subject');
  // the subject list is not inside the field: it is a child of the card, placed in the subject row and as wide as the card from the field on
  const field = html.slice(html.indexOf('class="pps-combo"'), html.indexOf('data-pps-clearwrap'));
  assert.ok(!/<ul/.test(field), 'no list inside the subject field');
  assert.ok(html.indexOf('data-pps-clearall') < html.indexOf('id="pps-subject-list"'), 'the list is a child of the card, after the fields');
  assert.match(css, /\.pps-card > \.pps-subject-list \{[^}]*grid-column: 1 \/ -1;[^}]*grid-row: subject-start \/ subject-end;/);
  assert.match(css, /\.pps-card > \.pps-subject-list \{ grid-column: subject-start \/ -1; \}/, 'wide screens: from the subject field to the right edge');
  assert.match(css, /max-width: 76rem/, 'the bar is as wide as the cards under it');
  // focus: a scrim in <body> (a container traps fixed children), the bar above it, the header clear, the results dimmed, reduced motion respected
  assert.match(js, /document\.body\.append\(scrim\)/);
  assert.match(js, /classList\.toggle\('is-focus'/);
  assert.match(js, /setProperty\('--pps-room'/, 'every list is as tall as the room on screen');
  assert.match(js, /visualViewport/, 'the keyboard is counted');
  assert.ok(/\.pps\.is-focus \{ z-index: 39; \}/.test(css) && /\.pps-scrim \{[^}]*z-index: 38;/.test(css), 'the bar is above the scrim and both are below the header (40)');
  assert.match(css, /\.pps\.is-focus \.pps-out \{ opacity:/, 'the results dim while a list is open');
  assert.match(css, /prefers-reduced-motion: reduce\) \{[^}]*\.pps-scrim/, 'no scrim fade under reduced motion');
  assert.ok(!/position: fixed/.test(css.replace(/\.pps-scrim \{[^}]*\}/, '')), 'only the scrim is fixed (a fixed child of the container would be trapped)');
});

test('no Search button: a Clear button takes its place, closed until the bar is in use, and Enter still sends the search', () => {
  const css = read('css/papers-search.css'), js = read('js/papers-search.js');
  const html = bar();
  assert.ok(!/type="submit"/.test(html) && !/>Search<\/span>/.test(html), 'no Search button');
  assert.match(html, /<button type="button" class="pps-clearall" data-pps-clearall aria-label="Clear level, year and subject">[\s\S]*?<span>Clear<\/span>/, 'a Clear button, its name begins with its visible word');
  assert.match(html, /aria-label="Clear subject"/, 'the little X in the field is named for what it clears');
  assert.ok(html.indexOf('class="pps-field pps-field--year"') < html.indexOf('pps-field--subject'), 'Year comes before Subject');
  assert.ok(html.indexOf('pps-field--subject') < html.indexOf('data-pps-clearall'), 'Clear comes after Subject: the same place the Search button had');
  assert.match(html, /role="status" aria-live="polite" data-pps-live/, 'a spoken "Search cleared."');
  // hidden (and out of the tab order) until .is-dirty; it takes no room at rest
  assert.match(css, /\.pps-clearwrap \{[^}]*grid-template-rows: 0fr;[^}]*opacity: 0; visibility: hidden;/);
  assert.match(css, /\.pps\.is-dirty \.pps-clearwrap \{[^}]*opacity: 1; visibility: visible;/);
  assert.match(css, /max-width: 0; \}[\s\S]*?\.pps\.is-dirty \.pps-clearwrap \{ max-width: 9rem; \}/, 'wide screens: it grows out of the right edge');
  assert.match(css, /\.pps-card \.pps-field--subject \{ margin-right: calc\(-1 \* var\(--pps-gap\)\)/, 'Subject fills the gap at rest, so the row is as wide as before');
  assert.ok(!/pps-go/.test(css + js), 'the old Search button is gone from the styles and the script');
  // the script: shown for typing, choosing or an open list; Clear resets all three; Enter sends; focus put back quietly (no list, no keyboard on a phone)
  assert.match(js, /classList\.toggle\('is-dirty', hasQuery\(\) \|\| anyOpen\(\)\)/);
  assert.match(js, /function resetAll\(\) \{\s*state = \{ level: '', subject: '', year: '', q: '' \};/);
  assert.match(js, /clearAllBtn\.addEventListener\('click', resetAll\)/);
  assert.match(js, /e\.key === 'Enter'\) \{ e\.preventDefault\(\); submitSearch\(\); \}/, 'Enter sends the search without a button');
  assert.match(js, /quiet = true; \(touchOnly\.matches \? \$\('#pps-level'\) : input\)\.focus/);
  assert.match(js, /if \(quiet\) return;/);
  assert.match(js, /onclick: resetAll/, '"Start again" in the empty state clears the same way');
});

test('a result is one row: the year, the title and paper, then View paper and Open page; they sit beside the title only when the panel is wide', () => {
  const css = read('css/papers-search.css');
  assert.match(css, /@container ppsout \(min-width: 40rem\) \{[^}]*\.pps-item \{ grid-template-columns: auto minmax\(0, 1fr\) auto; \}/, 'two buttons fit beside the title from 40rem');
  assert.match(css, /\.pps-btn \{[^}]*text-decoration: none;/, 'the Open page link is drawn like a button, with no underline');
  assert.match(css, /\.pps-btn--fill \{/); assert.match(css, /\.pps-btn--line \{/);
  assert.ok(!/\.pps-link|\.pps-none|pps-ico--tiny/.test(css), 'the styles of the old year-post link and of the missing-file words are gone');
});
