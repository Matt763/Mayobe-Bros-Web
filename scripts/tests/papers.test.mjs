// The Examination Past Papers posts (front matter `app: papers`), their covers, the page they build and the in-site reader.
// Run after `node scripts/build.mjs`:   node --no-warnings --test scripts/tests/papers.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { yearPostMeta } from '../lib/papers-pages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const manifestFile = JSON.parse(read('content/papers-manifest.json'));
assert.equal(manifestFile.v, 2, 'the manifest is format v2 (node scripts/papers-manifest.mjs)');
const manifest = manifestFile.years;
const keys = Object.keys(manifest);
const fm = (slug) => { const t = read(`content/posts/${slug}.md`); const m = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(t); const get = (k) => (new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(m[1]) || [])[1] || ''; return { get, body: m[2] }; };
const slugOf = (key) => { const [e, y] = key.split('-'); return `necta-${e}-past-papers-${y}`; };
const pagePath = (key) => `post/educational/examination-past-papers/${slugOf(key)}/index.html`;

test('every exam year in the manifest has its post; a post with no retyped paper yet is left out of the build', () => {
  const posts = fs.readdirSync(path.join(ROOT, 'content/posts')).filter((f) => /^necta-(csee|acsee|psle|ftna|qt|gatce|dsee|dtee)-past-papers-\d{4}\.md$/.test(f)).map((f) => f.replace(/\.md$/, ''));
  for (const k of keys) assert.ok(posts.includes(slugOf(k)), `post for ${k}`);
  assert.ok(keys.length >= 100);
  for (const slug of posts) { // built exactly when the year has papers
    const key = /necta-([a-z]+)-past-papers-(\d{4})/.exec(slug).slice(1, 3).join('-');
    assert.equal(fs.existsSync(path.join(ROOT, pagePath(key))), !!manifest[key], `${slug} is built only with papers`);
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
    const flat = manifest[key].subjects.flatMap((x) => x.papers);
    assert.equal(get('excerpt'), yearPostMeta(exam, Number(year), { subjects: manifest[key].subjects, papers: flat.length, nSubjects: manifest[key].subjects.length }).excerpt, `${key}: the excerpt in the file is the one the build uses (node scripts/tools/papers-excerpts.mjs)`);
    assert.ok(!/solution|original scan/i.test(get('excerpt')), `${key} excerpt says nothing about solutions`);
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

test('the built year page: hero, three numbers, one card per subject linking to its page, one View paper button per paper, nothing about solutions, no link to a PDF', () => {
  for (const key of ['csee-2024', 'acsee-2010', 'psle-2013', 'ftna-1992', 'gatce-2022', 'dsee-2018', 'dtee-2010'].filter((k) => manifest[k])) {
    const html = read(pagePath(key));
    const m = manifest[key];
    const papers = m.subjects.flatMap((s) => s.papers);
    assert.match(html, /<div class="pp" data-pp /);
    assert.equal((html.match(/class="pp-card"/g) || []).length, m.subjects.length, `${key} cards`);
    assert.equal((html.match(/<li class="pp-row"/g) || []).length, papers.length, `${key} rows`);
    assert.equal((html.match(/data-act="open"/g) || []).length, papers.length, `${key}: one View paper button per paper`);
    for (const p of papers) assert.ok(html.includes(`data-p="${p.file}"`), `${key}: ${p.id}`);
    assert.equal((html.match(/data-v="1"/g) || []).length, papers.filter((p) => p.view).length, `${key}: a patch flag for every paper that has one`);
    for (const s of m.subjects) assert.ok(html.includes(`href="/past-papers/${key.split('-')[0]}/${s.slug}/${key.split('-')[1]}/"`), `${key}: ${s.slug} links to its own page`);
    assert.ok(!/View solution|data-kind="solution"|Original scan|data-s="|data-o="/i.test(html), 'no solution or original-scan button');
    assert.ok(!/href="[^"]*\.pdf/i.test(html), 'no page links straight to a PDF');
    assert.ok(!/\sstyle="/.test(html), 'no style attribute (the page policy)');
    assert.ok(/<h1 class="pp-h1"[^>]*>NECTA [A-Z]+ Past Papers \d{4}<\/h1>/.test(html));
    assert.ok(!/class="[^"]*\brs-hero\b/.test(html) && !/index,nofollow/.test(html));
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
    assert.equal(new Set(ids).size, ids.length, 'ids are unique');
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
    assert.ok(!t.test(read('scripts/lib/papers-app.mjs') + read('css/papers.css')), `sources: ${t}`);
  }
});

test('the pages move with transform and opacity only, and every keyframe name starts with pp- or ppr-', () => {
  const css = read('css/papers.css') + read('css/papers-reader.css');
  for (const m of css.matchAll(/@keyframes\s+([\w-]+)/g)) assert.match(m[1], /^ppr?-/);
  assert.match(read('css/papers.css'), /prefers-reduced-motion: reduce/);
  assert.ok(!/\b(height|width|top|left)\s*:[^;{}]*;[^}]*}\s*to\b/.test(read('css/papers.css').split('@keyframes')[1] || ''), 'no layout animation in the first keyframes');
});
