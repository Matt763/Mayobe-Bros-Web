// The pages under /past-papers/ (subject hubs, subject-year pages, redirect stubs), their sitemap and robots rules, and the QR codes of the stamped papers:
// every QR must open the page where that paper is. Run after `node scripts/build.mjs`:   node --no-warnings --test scripts/tests/papers-pages.test.mjs
// The QR test reads the stamper's record (data/stamped.json in PAPERS_SITE, default ~/papers-site/devrun or ~/papers-site) and is skipped when there is none.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPaperPages, subjectYearMeta, subjectHubMeta, isRich, factCount } from '../lib/papers-pages.mjs';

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

test('every subject-year and every subject hub in the manifest is built, and nothing else is under /past-papers/ except the stubs', () => {
  for (const pg of built.pages) assert.ok(exists(file(pg.path)), pg.path);
  for (const h of built.hubs) assert.ok(exists(file(h.path)), h.path);
  assert.equal(built.pages.length, 1276, 'the retyped set today: 1,276 subject-year pages (update when papers are added)');
  assert.equal(built.hubs.length, 137);
  const want = new Set([...built.pages.map((p) => p.path), ...built.hubs.map((h) => h.path), '/past-papers/', ...new Set(built.hubs.map((h) => `/past-papers/${h.exam}/`))]);
  const onDisk = [];
  const walk = (d) => { for (const f of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) { if (f.isDirectory()) walk(`${d}/${f.name}`); else if (f.name === 'index.html') onDisk.push(`/${d}/`); } };
  walk('past-papers');
  assert.deepEqual(onDisk.sort(), [...want].sort());
});

test('a subject-year page: one h1, its own canonical, title and description in range, a View button per paper, the paper facts, no solutions, no PDF link', () => {
  for (const pg of sample(built.pages, 60)) {
    const html = read(file(pg.path));
    const meta = subjectYearMeta(pg, { indexFrom });
    assert.equal((html.match(/<h1\b/g) || []).length, 1, pg.path);
    assert.equal(tag(html, /<link rel="canonical" href="([^"]+)"/), `https://mayobebros.com${pg.path}`);
    const desc = tag(html, /<meta name="description" content="([^"]*)"/);
    assert.ok(desc.length >= 70 && desc.length <= 160, `${pg.path} description ${desc.length}`);
    assert.ok(!/answers? (are|is) included|with (answers|solutions|marking)/i.test(desc), 'never claims answers');
    assert.equal((html.match(/data-act="open"/g) || []).length, pg.papers.length, `${pg.path}: View buttons`);
    for (const p of pg.papers) assert.ok(html.includes(`data-p="${p.file}"`) && (!p.view || html.includes('data-v="1"')), `${pg.path}: ${p.id}`);
    assert.match(html, /<ol>.*Past papers.*<\/ol>/s, 'visible breadcrumb');
    assert.ok(!/View solution|Original scan|data-kind=/i.test(html));
    assert.ok(!/href="[^"]*\.pdf/i.test(html) && !/\sstyle="/.test(html));
    assert.equal(/<meta name="robots" content="noindex/.test(html), !meta.indexable, `${pg.path}: robots follows the facts rule`);
    const ids = [...html.matchAll(/\sid="([^"]+)"/g)].map((x) => x[1]);
    assert.equal(new Set(ids).size, ids.length, `${pg.path} ids unique`);
    assert.match(html, /"@type":"BreadcrumbList"/);
    assert.ok(!/"@type":"(FAQPage|Quiz|Course|LearningResource|Dataset|SearchAction)"/.test(html), 'only the structured data Google supports for this');
  }
});

test('indexable titles and descriptions are unique across all subject-year pages and hubs', () => {
  const titles = new Map(), descs = new Map();
  for (const pg of built.pages) { const m = subjectYearMeta(pg, { indexFrom }); if (!m.indexable) continue; (titles.get(m.title) || titles.set(m.title, []).get(m.title)).push(pg.path); (descs.get(m.description) || descs.set(m.description, []).get(m.description)).push(pg.path); }
  for (const h of built.hubs) { const m = subjectHubMeta(h); if (!m.indexable) continue; (titles.get(m.title) || titles.set(m.title, []).get(m.title)).push(h.path); (descs.get(m.description) || descs.set(m.description, []).get(m.description)).push(h.path); }
  const dupT = [...titles].filter(([, v]) => v.length > 1), dupD = [...descs].filter(([, v]) => v.length > 1);
  assert.deepEqual(dupT.slice(0, 5), [], `duplicate titles: ${dupT.length}`);
  assert.deepEqual(dupD.slice(0, 5), [], `duplicate descriptions: ${dupD.length}`);
});

test('a subject hub lists every year it has, each with a View button, and is indexable from three years', () => {
  for (const h of sample(built.hubs, 25)) {
    const html = read(file(h.path));
    assert.equal((html.match(/class="pp-card"/g) || []).length, h.years.length, h.path);
    assert.equal((html.match(/data-act="open"/g) || []).length, h.papers, `${h.path} View buttons`);
    for (const y of h.years) assert.ok(html.includes(`href="${y.path}"`), `${h.path} links ${y.year}`);
    assert.equal(/<meta name="robots" content="noindex/.test(html), h.years.length < 3);
    assert.ok(!/View solution|Original scan/i.test(html));
  }
});

test('the sitemaps list exactly the indexable pages under /past-papers/ and never a PDF; robots.txt keeps /pdf/, /view/ and /past-papers/ open', () => {
  const files = fs.readdirSync(ROOT).filter((f) => /^papers-sitemap\d+\.xml$/.test(f));
  assert.ok(files.length >= 1);
  const locs = files.flatMap((f) => [...read(f).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]));
  const want = [...built.pages.filter((p) => subjectYearMeta(p, { indexFrom }).indexable).map((p) => p.path), ...built.hubs.filter((h) => subjectHubMeta(h).indexable).map((h) => h.path)].map((p) => `https://mayobebros.com${p}`);
  assert.deepEqual([...locs].sort(), want.sort());
  assert.ok(!locs.some((l) => /\.pdf|\/pdf\/|\/view\//.test(l)));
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
});

test('QR codes: every stamped paper\'s QR address is the page where that paper is, and that page lists the paper', (t) => {
  const roots = [process.env.PAPERS_SITE, path.join(os.homedir(), 'papers-site'), path.join(os.homedir(), 'papers-site/devrun')].filter(Boolean);
  const stampedFile = roots.map((r) => path.join(r, 'data/stamped.json')).find((f) => fs.existsSync(f));
  if (!stampedFile) return t.skip('no stamped.json (set PAPERS_SITE)');
  const stamped = JSON.parse(fs.readFileSync(stampedFile, 'utf8')).docs;
  const ids = new Map();
  for (const [key, entry] of Object.entries(manifest.years)) for (const s of entry.subjects) for (const p of s.papers) ids.set(p.id, { key, slug: s.slug, file: p.file });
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
    assert.ok(read(file(u.pathname)).includes(`data-p="${rec.file}"`), `${id}: the page offers exactly this stamped file`);
    assert.equal(rec.file, m.file);
    assert.ok(rec.url.length <= 100, 'short enough for a large, easy QR');
    checked++;
  }
  assert.equal(checked, ids.size, 'every published paper has a QR record');
});
