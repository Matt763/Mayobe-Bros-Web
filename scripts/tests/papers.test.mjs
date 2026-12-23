// The Examination Past Papers posts (front matter `app: papers`), their covers, the page they build and the in-site reader.
// Run after `node scripts/build.mjs`:   node --no-warnings --test scripts/tests/papers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { yearPostMeta, solutionsIndex } from '../lib/papers-pages.mjs';
import { SOURCE_LINE, SOLUTIONS_LINE, SEARCH_ORDER } from '../lib/papers-app.mjs';
import { papersDataset } from '../lib/papers-count.mjs';
import { rowFiles } from '../../js/papers-app.js';
import { readerDocs } from '../../js/papers-core.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const manifestFile = JSON.parse(read('content/papers-manifest.json'));
assert.equal(manifestFile.v, 2, 'the manifest is format v2 (node scripts/papers-manifest.mjs)');
const manifest = manifestFile.years;
const keys = Object.keys(manifest);
const fm = (slug) => { const t = read(`content/posts/${slug}.md`); const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(t); const get = (k) => (new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(m[1]) || [])[1] || ''; return { get, body: m[2] }; };
const slugOf = (key) => { const [e, y] = key.split('-'); return `necta-${e}-past-papers-${y}`; };
const rowsOf = (key) => manifest[key].subjects.flatMap((s) => s.papers);
const esc = (t) => t.replace(/&/g, '&amp;');
const pagePath = (key) => `post/educational/examination-past-papers/${slugOf(key)}/index.html`;

test('every exam year in the manifest has its post; a post with neither a paper nor a solution yet is left out of the build', () => {
  const posts = fs.readdirSync(path.join(ROOT, 'content/posts')).filter((f) => /^necta-(csee|acsee|psle|ftna|qt|gatce|dsee|dtee)-past-papers-\d{4}\.md$/.test(f)).map((f) => f.replace(/\.md$/, ''));
  for (const k of keys) assert.ok(posts.includes(slugOf(k)), `post for ${k}`);
  assert.ok(keys.length >= 100);
  for (const slug of posts) { // built exactly when the year has a paper or a solution
    const key = /necta-([a-z]+)-past-papers-(\d{4})/.exec(slug).slice(1, 3).join('-');
    assert.equal(fs.existsSync(path.join(ROOT, pagePath(key))), !!manifest[key], `${slug} is built only with something to read`);
  }
});

test('front matter: title, label, empty body, newest year first, a cover under 250 KB, a different description for each', () => {
  const alts = new Set();
  const dates = {};
  for (const key of keys) {
    const [exam, year] = key.split('-');
    const { get, body } = fm(slugOf(key));
    assert.equal(get('title'), `NECTA ${exam.toUpperCase()} PAST PAPERS ${year} | MAYOBE BROS`, key);
    assert.equal(get('label'), 'examination-past-papers');
    assert.equal(get('category'), 'educational');
    assert.equal(get('app'), 'papers');
    assert.equal(body.trim(), '', `${key} must have no body text`);
    assert.ok(/^.{70,160}$/.test(get('excerpt')), `${key} excerpt length`);
    assert.equal(get('excerpt'), yearPostMeta(exam, Number(year), papersDataset(manifest[key])).excerpt, `${key}: the excerpt in the file is the one the build uses (node scripts/tools/papers-excerpts.mjs)`);
    const solved = rowsOf(key).some((p) => p.sol);
    assert.equal(/solution/i.test(get('excerpt')) && /majibu/i.test(get('excerpt')), solved, `${key}: the excerpt speaks of solutions (and majibu) exactly when the year has them`);
    assert.equal(/no answers/.test(get('excerpt')), !solved, `${key}: a year without solutions still says so`);
    assert.ok(!/original scan/i.test(get('excerpt')));
    const cover = path.join(ROOT, get('image'));
    assert.ok(fs.existsSync(cover), `${key} cover`);
    assert.ok(fs.statSync(cover).size <= 250 * 1024, `${key} cover under 250 KB`);
    const alt = get('imageAlt');
    assert.ok(alt.length > 60 && !alts.has(alt), `${key} has its own literal alt text`);
    alts.add(alt);
    (dates[exam] ||= []).push([Number(year), get('date')]);
  }
  for (const list of Object.values(dates)) { // a newer year is never dated earlier than an older one
    list.sort((a, b) => a[0] - b[0]);
    for (let i = 1; i < list.length; i++) assert.ok(list[i][1] >= list[i - 1][1], `dates follow the years (${list[i][0]})`);
  }
});

test('the counts of a year: papers are rows with a file, solutions are rows with a sol', () => {
  const d = papersDataset({ subjects: [{ slug: 'a', name: 'A', papers: [{ file: 'x', pages: 3, date: '2026-11-15', sol: { pages: 9, date: '2026-12-22' } }, { file: 'y', pages: 2 }] }, { slug: 'b', name: 'B', papers: [{ pages: 0, sol: { pages: 4 } }] }] });
  assert.deepEqual([d.nSubjects, d.papers, d.solutions, d.unsolved, d.pages, d.solutionPages, d.updated], [2, 2, 2, 1, 5, 13, '2026-12-22']);
  const none = papersDataset({ subjects: [{ slug: 'a', name: 'A', papers: [{ file: 'x', pages: 3 }] }] });
  assert.deepEqual([none.papers, none.solutions, none.unsolved, none.pages], [1, 0, 1, 3]);
});

test('the built year page: hero, three true numbers, one card per subject linking to its page, one button per paper and one per solution, no link to a PDF', () => {
  for (const key of ['csee-2024', 'csee-2023', 'csee-2021', 'csee-2010', 'acsee-2010', 'acsee-2025', 'psle-2013', 'psle-2024', 'ftna-1992', 'ftna-2024', 'gatce-2022', 'dsee-2018', 'dsee-2024', 'dtee-2020'].filter((k) => manifest[k])) {
    const html = read(pagePath(key));
    const m = manifest[key];
    const rows = rowsOf(key), papers = rows.filter((p) => p.file), sols = rows.filter((p) => p.sol);
    assert.match(html, /<div class="pp" data-pp /);
    assert.equal((html.match(/class="pp-card"/g) || []).length, m.subjects.length, `${key} cards`);
    assert.equal((html.match(/<li class="pp-row\b/g) || []).length, rows.length, `${key} rows`);
    assert.equal((html.match(/data-act="open"/g) || []).length, papers.length, `${key}: one View paper button per paper`);
    assert.equal((html.match(/data-act="solution"/g) || []).length, sols.length, `${key}: one View solution button per solution`);
    assert.equal((html.match(/pp-btn--fill/g) || []).length, rows.length, `${key}: one filled button in every row`);
    for (const p of papers) assert.ok(html.includes(` data-p="${p.file}"`), `${key}: ${p.id}`);
    for (const p of sols) assert.ok(html.includes(` data-s="${p.sol.file}"`), `${key}: ${p.sol.id}`);
    assert.equal((html.match(/ data-v="1"/g) || []).length, papers.filter((p) => p.view).length, `${key}: a patch flag for every paper that has one`);
    assert.equal((html.match(/ data-sv="1"/g) || []).length, sols.filter((p) => p.sol.view).length, `${key}: a patch flag for every solution that has one`);
    assert.equal((html.match(/class="pp-only"/g) || []).length, rows.filter((p) => !p.file).length, `${key}: a row with only a solution says that the paper is not here`);
    const stats = [...html.matchAll(/<div class="pp-stat"><dt>([^<]+)<\/dt><dd>([^<]+)<\/dd>/g)].map((x) => [x[1], x[2]]);
    const pages = (list) => list.reduce((n, p) => n + p.pages, 0).toLocaleString('en-US');
    assert.deepEqual(stats, [['Subjects', String(m.subjects.length)],
      ...(papers.length ? [['Papers', String(papers.length)], sols.length ? ['Solutions', String(sols.length)] : ['Pages', pages(papers)]] : [['Solutions', String(sols.length)], ['Pages', pages(sols.map((p) => p.sol))]])], `${key}: the three numbers`);
    const withSol = m.subjects.filter((s) => s.papers.some((p) => p.sol)).length;
    assert.equal(html.includes('data-pp-filter="sol"'), withSol > 0 && withSol < m.subjects.length, `${key}: the filter is there only when it can change something`);
    assert.equal((html.match(/ data-sol="1"/g) || []).length, withSol, `${key}: cards the filter keeps`);
    assert.equal(html.includes(esc(SOLUTIONS_LINE)), sols.length > 0, `${key}: the solutions credit line`);
    assert.ok(html.includes(esc(SOURCE_LINE)), `${key}: the paper credit line`);
    if (!sols.length) assert.ok(!/solution|majibu/i.test(html.slice(html.indexOf('<div class="pp"'), html.indexOf('</main>'))), `${key}: no word about solutions`);
    for (const s of m.subjects) assert.ok(html.includes(`href="/past-papers/${key.split('-')[0]}/${s.slug}/${key.split('-')[1]}/"`), `${key}: ${s.slug} links to its own page`);
    assert.ok(!/Original scan|data-o="/i.test(html), 'no original-scan button');
    assert.ok(!/href="[^"]*\.pdf/i.test(html), 'no page links straight to a PDF');
    assert.ok(!/\sstyle="/.test(html), 'no style attribute (the page policy)');
    const h1 = /<h1 class="pp-h1"[^>]*>([^<]*)<\/h1>/.exec(html)[1], abbr = key.split('-')[0].toUpperCase(), y = key.split('-')[1];
    if (!papers.length) assert.equal(h1, `${abbr} Past Paper Solutions ${y}`);
    else assert.match(h1, new RegExp(`^NECTA ${abbr} Past Papers ${y}${sols.length ? (papers.every((p) => p.sol) ? ' with Solutions' : ` and ${sols.length} Solutions?`) : ''}$`));
    assert.ok(!/class="[^"]*\brs-hero\b/.test(html) && !/index,nofollow/.test(html));
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  }
});

test('the rows of a page give the reader every file of the subject and year in list order, a paper then its solution, with the labels of the contract', () => {
  const h = (c) => c.repeat(16);
  const open = (sets, i, want) => { const rows = sets.map(rowFiles).filter((r) => r.file || r.solFile); return readerDocs(rows[i], rows, '/pdf', '/view', want); };
  const one = [{ l: 'Paper', p: h('a'), v: '1', s: h('b'), sv: '1' }];
  assert.deepEqual(open(one, 0, 'solution'), { index: 1, docs: [{ label: 'Paper', url: `/pdf/${h('a')}.pdf`, patchUrl: `/view/${h('a')}.mbv` }, { label: 'Solution', url: `/pdf/${h('b')}.pdf`, patchUrl: `/view/${h('b')}.mbv` }] });
  const many = [{ l: 'Paper 1', p: h('a'), s: h('b'), sv: '1' }, { l: 'Paper 2', p: h('c'), v: '1' }, { l: 'Practical 3B', s: h('d') }];
  assert.deepEqual(open(many, 1).docs.map((d) => d.label), ['Paper 1', 'Paper 1 solution', 'Paper 2', 'Practical 3B solution']);
  assert.deepEqual(open(many, 1).docs.map((d) => 'patchUrl' in d), [false, true, true, false], 'a patch address only when the row has the flag');
  assert.deepEqual([open(many, 0, 'paper').index, open(many, 0, 'solution').index, open(many, 1, 'paper').index, open(many, 2, 'solution').index], [0, 1, 2, 3], 'the button pressed decides where the reader starts');
  assert.deepEqual(rowFiles({ l: 'Paper', p: '../x', s: 'https://elsewhere.example/a' }), { chip: 'Paper', file: '', view: false, solFile: '', solView: false }, 'anything but a file name is never asked for');
  const js = read('js/papers-app.js');
  assert.match(js, /\[data-act="solution"\]/);
  assert.match(js, /import\('\.\/papers-core\.js'\)/, 'the shared rule (js/papers-core.js), not a copy');
});

test('data/solutions.json (read by the newsletter Worker) equals the manifest', () => {
  const j = JSON.parse(read('data/solutions.json'));
  const all = keys.flatMap((k) => rowsOf(k).filter((p) => p.sol));
  assert.equal(j.v, 1);
  assert.equal(j.total, all.length);
  assert.equal(j.updated, all.map((p) => p.sol.date || '').sort().pop() || '');
  const want = new Map(keys.map((k) => [k, rowsOf(k).filter((p) => p.sol).length]).filter(([, n]) => n));
  const got = new Map(j.exams.flatMap((x) => x.years.map((y) => [`${x.exam}-${y.year}`, y.solutions])));
  assert.deepEqual([...got].sort(), [...want].sort());
  assert.deepEqual(j.exams.map((x) => x.exam), SEARCH_ORDER.filter((x) => [...want.keys()].some((k) => k.startsWith(`${x}-`))), 'school order');
  for (const x of j.exams) {
    assert.equal(x.solutions, x.years.reduce((n, y) => n + y.solutions, 0));
    assert.deepEqual(x.years.map((y) => y.year), x.years.map((y) => y.year).sort((a, b) => b - a), 'newest first');
    for (const y of x.years) { assert.equal(y.url, `/${pagePath(`${x.exam}-${y.year}`).replace(/index\.html$/, '')}`); assert.ok(fs.existsSync(path.join(ROOT, y.url.slice(1), 'index.html')), y.url); }
  }
  assert.deepEqual(solutionsIndex({ years: {} }, () => ''), { v: 1, updated: '', total: 0, exams: [] });
  assert.equal(solutionsIndex(manifestFile, () => '').total, 0, 'a year with no page is not announced');
});

test('the words: solutions are ours, never NECTA\'s, never "official"; no name of another collection; calm wording', () => {
  const files = [...keys.map(pagePath)];
  const walk = (d) => { for (const f of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { if (f.isDirectory()) walk(`${d}/${f.name}`); else if (f.name === 'index.html') files.push(`${d}/index.html`); } };
  walk('past-papers');
  for (const f of files) {
    const html = read(f), at = html.indexOf('<div class="pp');
    assert.ok(!/TETEA|Maktaba/i.test(html), f);
    if (at < 0) continue; // a redirect stub
    const mine = `${html.slice(0, html.indexOf('</title>'))} ${/<meta name="description" content="([^"]*)"/.exec(html)[1]} ${html.slice(at, html.indexOf('</main>')).replace(/<ol class="pp-ins">.*?<\/ol>/gs, '')}`.split(esc(SOLUTIONS_LINE)).join(' ').replace(/<[^>]+>/g, ' ').replace(/^<!doctype[^>]*/i, '');
    // a solution goes through its paper question by question; it does not always reprint every word of it, so no page may say that it does
    for (const bad of [/repeats? (every|each|all) /i, /question is repeated/i, /marking scheme/i, /\bofficial/i, /NECTA('s|&#39;s)? (solutions?|answers?|majibu)/i, /\bsorry\b/i, /\bplease\b/i, /!/]) assert.ok(!bad.test(mine), `${f}: ${bad} ${(bad.exec(mine) || {}).index}`);
  }
});

test('the page policy lets pdf.js decode scans (WebAssembly) and nothing more', () => {
  const html = read(pagePath('csee-2024'));
  const csp = /http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(html)[1].replace(/&#39;/g, "'");
  assert.match(csp, /script-src [^;]*'wasm-unsafe-eval'/);
  assert.ok(!/unsafe-eval'(?!\s*$)/.test(csp.replace("'wasm-unsafe-eval'", '')), 'no unsafe-eval');
  assert.ok(!/script-src[^;]*'unsafe-inline'/.test(csp));
  const other = read('about/index.html');
  assert.ok(!/wasm-unsafe-eval/.test(other), 'other pages do not get it');
});

test('listings: the label page shows the newest year first', () => {
  const html = read('category/educational/examination-past-papers/index.html');
  const order = [...html.matchAll(/past-papers-(\d{4})\//g)].map((m) => Number(m[1]));
  assert.ok(order.length >= 10);
  assert.equal(order[0], 2025, 'the newest year is first');
});

test('the reader: Download and Print, eased scroll, one small preference, the library is on this site and listed in the Cookie Policy', () => {
  const js = read('js/papers-reader.js'), app = read('js/papers-app.js'), css = read('css/papers-reader.css');
  assert.ok(!/behavior:\s*'smooth'/.test(js + app), 'no native smooth scrolling');
  assert.ok(!/localStorage\.setItem\((?!PREF_KEY)/.test(js), 'one key only');
  assert.match(js, /PREF_KEY = 'mayobebros-reader'/);
  assert.match(read('content/pages/cookie-policy.html'), /mayobebros-reader/);
  assert.match(js, /data-act': 'download'|btn\('download'/, 'a Download button');
  assert.match(js, /btn\('print'/, 'a Print button');
  assert.match(js, /k === 's'\) \{[^}]*this\.download\(\)/, 'Ctrl+S downloads');
  assert.match(js, /k === 'p'\) \{[^}]*this\.togglePrint\(true\)/, 'Ctrl+P opens the print panel');
  assert.match(js, /toDataURL\('image\/jpeg'/, 'print pictures are data: addresses (the page policy has no blob: for pictures)');
  assert.ok(!/canvas\.toBlob|createObjectURL\(blob\)\s*,\s*land/.test(js), 'no blob: picture for the print sheet');
  assert.ok(!/Saving and printing are not available/.test(js), 'the old "not available" notice is gone');
  assert.match(css, /@media print/);
  assert.match(css, /body > \*:not\(\.ppr-print\)/, 'only the print sheet is on the paper');
  for (const f of ['vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/pdfjs/LICENSE', 'vendor/pdfjs/legacy/pdf.min.mjs']) assert.ok(fs.existsSync(path.join(ROOT, f)), f);
  assert.match(css, /prefers-reduced-motion: reduce/);
  assert.ok(!/(^|[^-\w])pdfr/.test(js + css), 'no leftover prefix from the other project');
});

test('no credit text on the papers pages (owner: nothing added for AdSense\' sake)', () => {
  const html = read(pagePath('csee-2024')), label = read('category/educational/examination-past-papers/index.html');
  for (const t of [/TETEA/i, /Maktaba/i, /About these papers/i, /not run or endorsed/i, /pp-credits/]) {
    assert.ok(!t.test(html), `year page: ${t}`);
    assert.ok(!t.test(label), `label page: ${t}`);
    assert.ok(!t.test(read('scripts/lib/papers-app.mjs') + read('scripts/lib/papers-pages.mjs') + read('js/papers-app.js') + read('css/papers.css')), `sources: ${t}`);
  }
});

test('the pages move with transform and opacity only, and every keyframe name starts with pp- or ppr-', () => {
  const css = read('css/papers.css') + read('css/papers-reader.css');
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) assert.match(m[1], /^ppr?-/);
  assert.match(read('css/papers.css'), /prefers-reduced-motion: reduce/);
  assert.ok(!/\b(height|width|top|left)\s*:[^;{}]*;[^}]*}\s*to\b/.test(read('css/papers.css').split('@keyframes')[1] || ''), 'no layout animation in the first keyframes');
});

test('the "With solutions" switch: a pill that moves by transform only, pressed state on the buttons', () => {
  const css = read('css/papers.css'), js = read('js/papers-app.js');
  const pill = /\.pp-seg-pill \{([^}]*)\}/.exec(css)[1];
  assert.match(pill, /transition:\s*transform/);
  assert.ok(!/transition:[^;]*(width|left)/.test(pill), 'no layout property moves');
  assert.match(js, /aria-pressed/);
  assert.ok(!/\.style\.(width|left)/.test(js));
});
