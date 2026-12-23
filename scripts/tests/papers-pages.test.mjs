// The pages under /past-papers/ (subject hubs, subject-year pages, redirect stubs), their sitemap and robots rules, and the QR codes of the stamped papers
// and solutions: every QR must open the page that lists that file. Run after `node scripts/build.mjs`:   node --no-warnings --test scripts/tests/papers-pages.test.mjs
// The QR test reads the stamper's record (data/stamped.json in PAPERS_SITE, default ~/papers-site/devrun or ~/papers-site) and is skipped when there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPaperPages, subjectYearMeta, subjectHubMeta, yearPostMeta, isRich, factCount, yearsText } from '../lib/papers-pages.mjs';
import { SOLUTIONS_LINE } from '../lib/papers-app.mjs';
import { papersDataset } from '../lib/papers-count.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const exists = (rel) => fs.existsSync(path.join(ROOT, rel));
const manifest = JSON.parse(read('content/papers-manifest.json'));
assert.equal(manifest.v, 2);
const built = buildPaperPages(manifest);
const file = (p) => `${p.replace(/^\//, '')}index.html`;
const indexFrom = (JSON.parse(read('site.config.json')).pastPapers || {}).indexFrom;
const tag = (html, re) => (re.exec(html) || [])[1] || '';
const sample = (arr, n) => arr.filter((_, i) => i % Math.ceil(arr.length / n) === 0);
const esc = (t) => t.replace(/&/g, '&amp;');
const filesOf = (papers) => papers.filter((p) => p.file), solsOf = (papers) => papers.filter((p) => p.sol);
// a page of every kind: papers only, every paper solved, some solved, only solutions
const kindOfPage = (pg) => { const f = filesOf(pg.papers), s = solsOf(pg.papers); return !s.length ? 'none' : !f.length ? 'only' : f.every((p) => p.sol) ? 'full' : 'part'; };
const byKind = (list) => { const m = new Map(); for (const x of list) (m.get(kindOfPage(x)) || m.set(kindOfPage(x), []).get(kindOfPage(x))).push(x); return m; };
const pagesByKind = byKind(built.pages);
const mixedSample = [...pagesByKind.values()].flatMap((l) => sample(l, 25));

test('every subject-year and every subject hub in the manifest is built, and nothing else is under /past-papers/ except the stubs', () => {
  for (const pg of built.pages) assert.ok(exists(file(pg.path)), pg.path);
  for (const h of built.hubs) assert.ok(exists(file(h.path)), h.path);
  const subjectYears = Object.entries(manifest.years).flatMap(([key, y]) => y.subjects.map((x) => ({ hub: `${key.split('-')[0]}/${x.slug}`, paper: x.papers.some((p) => p.file) })));
  assert.equal(built.pages.length, subjectYears.length, 'one page for every subject and year of the manifest');
  assert.equal(built.hubs.length, new Set(subjectYears.map((x) => x.hub)).size, 'one hub for every exam and subject');
  assert.equal(subjectYears.filter((x) => x.paper).length, 1276, 'the retyped set today: 1,276 subject-years with a question paper (update when papers are added; solutions come on top)');
  assert.equal(new Set(subjectYears.filter((x) => x.paper).map((x) => x.hub)).size, 137);
  const want = new Set([...built.pages.map((p) => p.path), ...built.hubs.map((h) => h.path), '/past-papers/', ...new Set(built.hubs.map((h) => `/past-papers/${h.exam}/`))]);
  const onDisk = [];
  const walk = (d) => { for (const f of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { if (f.isDirectory()) walk(`${d}/${f.name}`); else if (f.name === 'index.html') onDisk.push(`/${d}/`); } };
  walk('past-papers');
  assert.deepEqual(onDisk.sort(), [...want].sort());
});

test('a subject-year page: one h1, its own canonical, title and description in range, a button per paper and per solution, the paper facts, no PDF link', () => {
  assert.ok(['none', 'full', 'part', 'only'].every((k) => pagesByKind.has(k)), 'all four kinds exist');
  for (const pg of mixedSample) {
    const html = read(file(pg.path));
    const meta = subjectYearMeta(pg, { indexFrom });
    const kind = kindOfPage(pg), papers = filesOf(pg.papers), sols = solsOf(pg.papers);
    assert.equal((html.match(/<h1\b/g) || []).length, 1, pg.path);
    assert.equal(tag(html, /<link rel="canonical" href="([^"]+)"/), `https://mayobebros.com${pg.path}`);
    const desc = tag(html, /<meta name="description" content="([^"]*)"/).replace(/&amp;/g, '&'); // the length people see
    assert.ok(desc.length >= 70 && desc.length <= 160, `${pg.path} description ${desc.length}`);
    assert.equal((html.match(/data-act="open"/g) || []).length, papers.length, `${pg.path}: View paper buttons`);
    assert.equal((html.match(/data-act="solution"/g) || []).length, sols.length, `${pg.path}: View solution buttons`);
    for (const p of papers) assert.ok(html.includes(` data-p="${p.file}"`) && (!p.view || html.includes(' data-v="1"')), `${pg.path}: ${p.id}`);
    for (const p of sols) assert.ok(html.includes(` data-s="${p.sol.file}"`) && (!p.sol.view || html.includes(' data-sv="1"')), `${pg.path}: ${p.sol.id}`);
    const text = html.slice(html.indexOf('<div class="pp'), html.indexOf('</main>'));
    assert.equal(text.includes(esc(SOLUTIONS_LINE)), sols.length > 0, `${pg.path}: the solutions credit line`);
    assert.match(text, /Copyright NECTA\./, `${pg.path}: the paper credit line`);
    assert.equal(/id="sol"/.test(text), sols.length > 0, `${pg.path}: the block about the solution`);
    if (sols.length) {
      const block = /<section class="pp-block" aria-labelledby="sol">.*?<\/section>/s.exec(text)[0];
      assert.match(block, /question by question and marks each answer/);
      assert.match(block, /href="\/contact\/"/);
      assert.ok(sols.every((p) => block.includes(String(p.sol.pages))), `${pg.path}: the pages of each solution`);
    } else assert.match(text, /This is the question paper only\. Solutions are not published yet\./);
    assert.equal((text.match(/class="pp-only"/g) || []).length, pg.papers.filter((p) => !p.file).length);
    assert.match(html, /<ol>.*Past papers.*<\/ol>/s, 'visible breadcrumb');
    assert.ok(!/Original scan|data-kind=/i.test(html));
    assert.ok(!/href="[^"]*\.pdf/i.test(html) && !/\sstyle="/.test(html));
    assert.equal(/<meta name="robots" content="noindex/.test(html), !meta.indexable, `${pg.path} (${kind}): robots follows the facts rule`);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
    assert.equal(new Set(ids).size, ids.length, `${pg.path} ids unique`);
    assert.match(html, /"@type":"BreadcrumbList"/);
    assert.ok(!/"@type":"(FAQPage|Quiz|Course|LearningResource|Dataset|SearchAction)"/.test(html), 'only the structured data Google supports for this');
  }
});

test('titles, headings and descriptions say "solutions" and "majibu" exactly where there are some, and never more than the page has', () => {
  const says = (t) => /solution/i.test(t);
  for (const pg of built.pages) {
    const m = subjectYearMeta(pg), k = kindOfPage(pg), n = solsOf(pg.papers).length;
    for (const [what, t] of [['title', m.title], ['h1', m.h1], ['description', m.description]]) assert.equal(says(t), k !== 'none', `${pg.path} ${what}: ${t}`);
    assert.ok(m.description.length >= 70 && m.description.length <= 160, `${pg.path}: ${m.description.length} ${m.description}`);
    if (k === 'none') { assert.match(m.description, /Question paper only, no answers\.$/); continue; }
    assert.match(m.h1, /majibu/i); assert.match(m.description, /majibu/i);
    assert.ok(!/no answers/i.test(m.description));
    if (k === 'part') { // some paper has no solution: the number is said, "with solutions" is not
      const count = new RegExp(`\\b${n} solutions?\\b`, 'i');
      for (const t of [m.title, m.h1, m.description]) { assert.match(t, count, pg.path); assert.ok(!/with solutions/i.test(t), `${pg.path}: ${t}`); }
    }
    if (k === 'only') { assert.match(m.h1, /Past Paper Solutions/, pg.path); assert.ok(!/with solutions|papers and/i.test(`${m.title} ${m.h1}`), `${pg.path}: no paper is promised`); }
  }
  for (const h of built.hubs) {
    const m = subjectHubMeta(h), n = h.years.flatMap((y) => solsOf(y.papers)).length;
    for (const t of [m.title, m.h1, m.description]) assert.equal(says(t), n > 0, `${h.path}: ${t}`);
    assert.ok(m.description.length >= 70 && m.description.length <= 160, `${h.path}: ${m.description.length} ${m.description}`);
    if (n) assert.ok(m.description.includes(yearsText(h.years.filter((y) => solsOf(y.papers).length).map((y) => y.year))), `${h.path} says which years: ${m.description}`);
  }
  for (const [key, entry] of Object.entries(manifest.years)) {
    const [exam, year] = key.split('-'), d = papersDataset(entry), m = yearPostMeta(exam, Number(year), d);
    for (const t of [m.title, m.h1, m.description]) assert.equal(says(t), d.solutions > 0, `${key}: ${t}`);
    assert.ok(m.title.length <= 60 && m.description.length >= 70 && m.description.length <= 160, `${key}: ${m.title} / ${m.description}`);
    if (d.solutions) assert.ok(m.description.includes(`${d.solutions} solution`) && (!d.papers || m.description.includes(`${d.papers} NECTA question paper`)), `${key}: ${m.description}`);
  }
});

test('the years of a hub in words: runs are joined, gaps are kept', () => {
  assert.equal(yearsText([2020]), '2020');
  assert.equal(yearsText([2021, 2020]), '2020 and 2021');
  assert.equal(yearsText([2025, 2024, 2023, 2022, 2021, 2020]), '2020 to 2025');
  assert.equal(yearsText([2024, 2022, 2021, 2020]), '2020 to 2022 and 2024');
  assert.equal(yearsText([2025, 2023, 2020]), '2020, 2023 and 2025');
});

test('indexable titles and descriptions are unique across all subject-year pages and hubs', () => {
  const titles = new Map(), descs = new Map();
  for (const pg of built.pages) { const m = subjectYearMeta(pg, { indexFrom }); if (!m.indexable) continue; (titles.get(m.title) || titles.set(m.title, []).get(m.title)).push(pg.path); (descs.get(m.description) || descs.set(m.description, []).get(m.description)).push(pg.path); }
  for (const h of built.hubs) { const m = subjectHubMeta(h); if (!m.indexable) continue; (titles.get(m.title) || titles.set(m.title, []).get(m.title)).push(h.path); (descs.get(m.description) || descs.set(m.description, []).get(m.description)).push(h.path); }
  const dupT = [...titles].filter(([, v]) => v.length > 1), dupD = [...descs].filter(([, v]) => v.length > 1);
  assert.deepEqual(dupT.slice(0, 5), [], `duplicate titles: ${dupT.length}`);
  assert.deepEqual(dupD.slice(0, 5), [], `duplicate descriptions: ${dupD.length}`);
});

test('a subject hub lists every year it has, each with its buttons, says which years have solutions, and is indexable from three years', () => {
  for (const h of sample(built.hubs, 50)) {
    const html = read(file(h.path));
    const rows = h.years.flatMap((y) => y.papers), sols = solsOf(rows);
    assert.equal((html.match(/class="pp-card"/g) || []).length, h.years.length, h.path);
    assert.equal(h.papers, filesOf(rows).length, `${h.path}: papers are the rows with a file`);
    assert.equal((html.match(/data-act="open"/g) || []).length, h.papers, `${h.path} View paper buttons`);
    assert.equal((html.match(/data-act="solution"/g) || []).length, sols.length, `${h.path} View solution buttons`);
    const lead = tag(html, /<p class="pp-lead">([^<]*)</);
    if (sols.length) assert.ok(lead.includes(yearsText(h.years.filter((y) => solsOf(y.papers).length).map((y) => y.year))), `${h.path}: ${lead}`);
    else assert.ok(!/solution/i.test(html.slice(html.indexOf('<div class="pp'), html.indexOf('</main>'))), `${h.path}: no word about solutions`);
    for (const y of h.years) assert.ok(html.includes(`href="${y.path}"`), `${h.path} links ${y.year}`);
    assert.equal(/<meta name="robots" content="noindex/.test(html), h.years.length < 3);
    assert.ok(!/Original scan/i.test(html));
  }
});

test('the sitemaps list exactly the indexable pages under /past-papers/ and never a PDF; robots.txt keeps /pdf/, /view/ and /past-papers/ open', () => {
  const files = fs.readdirSync(ROOT).filter((f) => /^papers-sitemap\d+\.xml$/.test(f));
  assert.ok(files.length >= 1);
  const locs = files.flatMap((f) => [...read(f).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  const want = [...built.pages.filter((p) => subjectYearMeta(p, { indexFrom }).indexable).map((p) => p.path), ...built.hubs.filter((h) => subjectHubMeta(h).indexable).map((h) => h.path)].map((p) => `https://mayobebros.com${p}`);
  assert.deepEqual([...locs].sort(), want.sort());
  assert.ok(!locs.some((l) => /\.pdf|\/pdf\/|\/view\//.test(l)));
  const mods = new Map(files.flatMap((f) => [...read(f).matchAll(/<loc>([^<]+)<\/loc><lastmod>([^<]+)</g)].map((m) => [m[1], m[2]])));
  for (const pg of built.pages.filter((p) => mods.has(`https://mayobebros.com${p.path}`))) {
    const newest = pg.papers.flatMap((p) => [p.date, p.sol?.date]).filter(Boolean).sort().pop();
    if (newest) assert.equal(mods.get(`https://mayobebros.com${pg.path}`).slice(0, 10), newest, `${pg.path}: lastmod is the newest of its papers and solutions`);
  }
  assert.ok(read('sitemap.xml').includes('papers-sitemap1.xml'));
  const robots = read('robots.txt');
  assert.ok(!/Disallow:\s*\/(pdf|view|past-papers)\b/i.test(robots), 'a crawler must be able to read the canonical header of a PDF and the pages');
});

test('/past-papers/ and /past-papers/<exam>/ are stubs to the label and section pages', () => {
  const root = read('past-papers/index.html');
  assert.match(root, /rel="canonical" href="https:\/\/mayobebros\.com\/category\/educational\/examination-past-papers\/"/);
  const csee = read('past-papers/csee/index.html');
  assert.match(csee, /rel="canonical" href="https:\/\/mayobebros\.com\/category\/educational\/examination-past-papers\/csee\/"/);
  assert.match(read('past-papers/dsee/index.html'), /examination-past-papers\/teachers-education\//);
});

test('the index rule: a page needs four facts, one of them the time or the instructions; indexFrom can hold back older years', () => {
  const p = (facts, pages = 3) => ({ year: 2010, papers: [{ pages, facts }] });
  assert.equal(isRich(p({ lang: 'en', time: '3 Hours', code: '031' })), true);
  assert.equal(isRich(p({ lang: 'en', code: '031' })), false, 'no time and no instructions');
  assert.equal(isRich(p({ time: '3 Hours' }, 0)), false, 'three facts');
  assert.equal(isRich(p({ lang: 'en', time: '3 Hours', code: '031' }), 2015), false, 'older than indexFrom');
  assert.equal(factCount({ pages: 4, facts: { lang: 'en', time: '2 Hours', sections: ['A', 'B'], ins: ['Answer all questions.', 'Write clearly on every page.'] } }), 5);
  // a solution is one more fact; the time or the instructions are still needed, whether they were read from the paper or from its solution's own copy
  const sol = { file: 'x', pages: 9 };
  const only = (facts) => ({ year: 2024, papers: [{ pages: 0, sol, ...(facts ? { facts } : {}) }] });
  assert.equal(factCount({ pages: 4, facts: { time: '2 Hours' }, sol }), 3);
  assert.equal(isRich(only()), false, 'a solution alone, with no facts read from it');
  assert.equal(isRich(only({ lang: 'en', time: '3 Hours', code: '031' })), true, 'facts read from the solution count the same way');
  assert.equal(isRich(only({ lang: 'en', code: '031', questions: 14 })), false, 'no time and no instructions');
});

test('QR codes: the address on every stamped paper and solution is the page that lists exactly that file', (t) => {
  const roots = [process.env.PAPERS_SITE, path.join(os.homedir(), 'papers-site'), path.join(os.homedir(), 'papers-site/devrun')].filter(Boolean);
  const stampedFile = roots.map((r) => path.join(r, 'data/stamped.json')).find((f) => fs.existsSync(f));
  if (!stampedFile) return t.skip('no stamped.json (set PAPERS_SITE)');
  const stamped = JSON.parse(fs.readFileSync(stampedFile, 'utf8')).docs;
  const ids = new Map(); // every published file: a paper (data-p) or a solution (data-s)
  for (const [key, entry] of Object.entries(manifest.years)) for (const s of entry.subjects) for (const p of s.papers) {
    if (p.file) ids.set(p.id, { key, slug: s.slug, file: p.file, attr: 'data-p' });
    if (p.sol) ids.set(p.sol.id, { key, slug: s.slug, file: p.sol.file, attr: 'data-s' });
  }
  const isSol = (id) => /-solution$/.test(id);
  assert.ok(![...ids.keys()].some(isSol) || Object.keys(stamped).some((k) => isSol(k.split(':')[0])), 'the manifest has solutions but none is stamped: run scripts/tools/papers-pipeline.sh stamp');
  const pages = new Map();
  const html = (p) => pages.get(p) || pages.set(p, read(file(p))).get(p);
  let checked = 0;
  for (const [k, rec] of Object.entries(stamped)) {
    const id = k.split(':')[0];
    const m = ids.get(id);
    assert.ok(m, `${id} is in the manifest`);
    const u = new URL(rec.url);
    assert.equal(u.origin, 'https://mayobebros.com');
    const [exam, year] = m.key.split('-');
    assert.equal(u.pathname, `/past-papers/${exam}/${m.slug}/${year}/`, `${id}: QR address = its subject-year page`);
    assert.ok(exists(file(u.pathname)), `${id}: the page exists`);
    assert.ok(html(u.pathname).includes(` ${m.attr}="${rec.file}"`), `${id}: the page offers exactly this stamped file`);
    assert.equal(rec.file, m.file);
    assert.ok(rec.url.length <= 100, 'short enough for a large, easy QR');
    checked++;
  }
  assert.equal(checked, ids.size, 'every published paper and solution has a QR record');
});
