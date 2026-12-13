// The visitor counter wired into the site (Stats phase, Task A5): the js/stats.js tag, data/stats.json, the build checks of
// content/stats-rate.json and the "stats" block of site.config.json, the page policy, and the in-page changes that tell the counter about a
// new view (mb:view) or an event (MBStats.event).
//   node --no-warnings --test scripts/tests/stats-site.test.mjs   (the "built site" tests read the last `node scripts/build.mjs`)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRenderer, statsSetting, STATS_RATES } from '../lib/render.mjs';
import { parseFrontMatter } from '../lib/frontmatter.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SITE = JSON.parse(read('site.config.json'));
const API = 'https://api.example.test';
const TAG = /<script src="[^"]*\/js\/stats\.js(?:\?v=[0-9a-f]+)?" defer data-api="([^"]*)"( data-404="1")?><\/script>/g;
const tags = (h) => [...h.matchAll(TAG)];
const anyStats = (h) => (h.match(/js\/stats\.js/g) || []).length;
const cspOf = (h) => { const m = h.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/); return m ? m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&') : ''; };
const directive = (csp, name) => (csp.split('; ').find((d) => d.startsWith(`${name} `)) || '').split(' ').slice(1);

function pageOf(slug) {
  const { data, body } = parseFrontMatter(read(`content/pages/${slug}.html`));
  return { slug, title: String(data.title), heading: data.heading || '', subtitle: data.subtitle || '', description: String(data.description || ''), kind: data.kind || 'legal', menu: false, order: Number(data.order ?? 50), hero: data.hero || '', updated: null, html: body };
}
function renderer(over = {}) {
  const config = { ...SITE, newsletterAction: 'api', commentsApi: API, stats: { enabled: true, consent: 'none', budget: 50000 }, ...over };
  const pages = ['about', 'privacy-policy', 'manage', 'newsletter', 'contact'].map(pageOf);
  return { R: createRenderer({ config, categories: [], posts: [], pages, authors: [], versions: { 'js/stats.js': 'abcd1234' } }), pages };
}

/* ------------------------------------------------------------ the two source files */
test('content/stats-rate.json and the "stats" block of site.config.json have the agreed shape', () => {
  const rate = JSON.parse(read('content/stats-rate.json'));
  assert.deepEqual(Object.keys(rate).sort(), ['rate', 'reason', 'set']);
  assert.ok(STATS_RATES.includes(rate.rate), 'rate is 0, 1, 2 or 4');
  assert.match(rate.set, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(typeof rate.reason, 'string');
  assert.deepEqual(SITE.stats, { enabled: false, consent: 'none', budget: 50000 });
});

test('statsSetting: only rates 0, 1, 2 and 4 and consent "none" | "accept"; every error names its file', () => {
  const good = { rate: 1, set: '2026-12-09', reason: 'start' };
  assert.deepEqual(statsSetting({ enabled: false, consent: 'none', budget: 50000 }, good), { enabled: false, consent: 'none', budget: 50000, rate: 1, errors: [] });
  for (const r of [0, 1, 2, 4]) assert.equal(statsSetting({ enabled: true, consent: 'accept', budget: 1 }, { ...good, rate: r }).errors.length, 0, String(r));
  for (const r of [65, 8, 3, 64, -1, 1.5, '1', null, undefined]) {
    const { errors } = statsSetting({ enabled: true, consent: 'none', budget: 50000 }, { ...good, rate: r });
    assert.equal(errors.length, 1, String(r));
    assert.equal(errors[0][0], 'content/stats-rate.json');
  }
  assert.equal(statsSetting({}, { ...good, set: '9 Dec' }).errors[0][0], 'content/stats-rate.json');
  assert.equal(statsSetting({}, null).errors[0][0], 'content/stats-rate.json');
  const bad = statsSetting({ enabled: true, consent: 'maybe', budget: 50000 }, good).errors;
  assert.equal(bad.length, 1);
  assert.equal(bad[0][0], 'site.config.json');
  assert.match(bad[0][1], /consent/);
  assert.equal(statsSetting({ enabled: 'yes', consent: 'none', budget: 50000 }, good).errors[0][0], 'site.config.json');
  assert.equal(statsSetting({ enabled: true, consent: 'none', budget: 0 }, good).errors[0][0], 'site.config.json');
  // no "stats" block at all: off, consent none (an older config still builds)
  assert.deepEqual(statsSetting(undefined, good), { enabled: false, consent: 'none', budget: 50000, rate: 1, errors: [] });
});

/* ------------------------------------------------------------ a real build of a temporary copy (--check: nothing written) */
function checkBuild(edit) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-stats-build-'));
  try {
    // the builder, its library and the files a test edits are copied (the builder finds the project from its own place); the rest is linked
    const copied = new Set(['scripts', 'content', 'site.config.json']);
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.cpSync(path.join(ROOT, 'scripts/build.mjs'), path.join(tmp, 'scripts/build.mjs'));
    fs.cpSync(path.join(ROOT, 'scripts/lib'), path.join(tmp, 'scripts/lib'), { recursive: true });
    fs.symlinkSync(path.join(ROOT, 'scripts/tools'), path.join(tmp, 'scripts/tools'));
    fs.cpSync(path.join(ROOT, 'content'), path.join(tmp, 'content'), { recursive: true });
    fs.cpSync(path.join(ROOT, 'site.config.json'), path.join(tmp, 'site.config.json'));
    // everything else is only read by a --check build: a link to the real folder is enough
    for (const name of fs.readdirSync(ROOT)) if (!copied.has(name) && name !== '.git') fs.symlinkSync(path.join(ROOT, name), path.join(tmp, name));
    edit(tmp);
    return spawnSync(process.execPath, ['--no-warnings', path.join(tmp, 'scripts/build.mjs'), '--check'], { encoding: 'utf8', cwd: tmp, timeout: 120000 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
const setJson = (tmp, rel, fn) => { const f = path.join(tmp, rel); fs.writeFileSync(f, JSON.stringify(fn(JSON.parse(fs.readFileSync(f, 'utf8'))), null, 2)); };

test('the build passes with the committed files and stops on a bad rate or consent, naming the file', { timeout: 300000 }, () => {
  const ok = checkBuild(() => {});
  assert.equal(ok.status, 0, ok.stderr);
  const r65 = checkBuild((t) => setJson(t, 'content/stats-rate.json', (j) => ({ ...j, rate: 65 })));
  assert.equal(r65.status, 1);
  assert.match(r65.stderr, /content\/stats-rate\.json: /);
  const r8 = checkBuild((t) => setJson(t, 'content/stats-rate.json', (j) => ({ ...j, rate: 8 })));
  assert.equal(r8.status, 1);
  assert.match(r8.stderr, /content\/stats-rate\.json: /);
  const maybe = checkBuild((t) => setJson(t, 'site.config.json', (j) => ({ ...j, stats: { ...j.stats, consent: 'maybe' } })));
  assert.equal(maybe.status, 1);
  assert.match(maybe.stderr, /site\.config\.json: "stats\.consent"/);
  const gone = checkBuild((t) => fs.rmSync(path.join(t, 'content/stats-rate.json')));
  assert.equal(gone.status, 1);
  assert.match(gone.stderr, /content\/stats-rate\.json/);
});

/* ------------------------------------------------------------ the script tag (renderer) */
test('with stats on: one tag after js/site.js on normal pages, the 404 page (data-404) and the results shell; none on status pages', () => {
  const { R, pages } = renderer();
  const about = R.staticPage(pages.find((p) => p.slug === 'about'));
  const legal = R.staticPage(pages.find((p) => p.slug === 'privacy-policy'));
  const contact = R.staticPage(pages.find((p) => p.slug === 'contact'));
  for (const h of [about, legal, contact]) {
    const t = tags(h);
    assert.equal(t.length, 1);
    assert.equal(anyStats(h), 1);
    assert.equal(t[0][1], API);
    assert.equal(t[0][2], undefined, 'no data-404 on a normal page');
    assert.ok(h.indexOf('js/site.js') < h.indexOf('js/stats.js'), 'after js/site.js');
    assert.match(h, /js\/stats\.js\?v=abcd1234"/);
  }
  const nf = R.notFound();
  assert.equal(tags(nf).length, 1);
  assert.equal(tags(nf)[0][2], ' data-404="1"');
  const shell = R.resultsShell();
  assert.equal(tags(shell).length, 1);
  for (const slug of ['manage', 'newsletter']) assert.equal(anyStats(R.staticPage(pages.find((p) => p.slug === slug))), 0, slug);
  assert.equal(anyStats(R.aliasStub('/post/x/old/', '/post/x/new/', 'New')), 0, 'redirect stub');
});

test('stats off, or no comments API: no tag anywhere', () => {
  for (const over of [{ stats: { enabled: false, consent: 'none', budget: 50000 } }, { commentsApi: '' }, { stats: undefined }]) {
    const { R, pages } = renderer(over);
    for (const pg of pages) assert.equal(anyStats(R.staticPage(pg)), 0, `${pg.slug} ${JSON.stringify(over)}`);
    assert.equal(anyStats(R.notFound()), 0);
    assert.equal(anyStats(R.resultsShell()), 0);
  }
});

test('the page policy: connect-src already holds the API origin, nothing new, no unsafe-inline or unsafe-eval for scripts', () => {
  const on = renderer().R, off = renderer({ stats: { enabled: false, consent: 'none', budget: 50000 } }).R;
  const pg = pageOf('about');
  const cOn = cspOf(on.staticPage(pg)), cOff = cspOf(off.staticPage(pg));
  assert.equal(cOn, cOff, 'switching the counter on changes nothing in the policy');
  assert.ok(directive(cOn, 'connect-src').includes(API));
  assert.ok(directive(cspOf(on.notFound()), 'connect-src').includes(API));
  assert.ok(directive(cspOf(on.resultsShell()), 'connect-src').includes(API));
  for (const c of [cOn, cspOf(on.notFound()), cspOf(on.resultsShell())]) {
    const s = directive(c, 'script-src');
    assert.ok(!s.includes("'unsafe-inline'") && !s.includes("'unsafe-eval'"));
  }
});

/* ------------------------------------------------------------ the built site (last `node scripts/build.mjs`) */
function htmlFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const n of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, n.name);
    if (n.isDirectory()) htmlFiles(f, out); else if (n.name.endsWith('.html')) out.push(f);
  }
  return out;
}
const built = fs.existsSync(path.join(ROOT, 'data/stats.json'));
test('built site: data/stats.json is { rate, consent } from the two source files', { skip: !built && 'run node scripts/build.mjs first' }, () => {
  const rate = JSON.parse(read('content/stats-rate.json')).rate;
  assert.equal(read('data/stats.json'), JSON.stringify({ rate, consent: (SITE.stats || {}).consent || 'none' }));
  assert.equal(read('data/stats.json'), '{"rate":1,"consent":"none"}');
  assert.ok(JSON.parse(read('.build-manifest.json')).files.includes('data/stats.json'), 'a generated file');
});

test('built site: either every page has exactly one tag (status pages and redirect stubs none) or no page has one', { skip: !built && 'run node scripts/build.mjs first' }, () => {
  const home = read('index.html');
  const on = tags(home).length === 1;
  if (SITE.stats && SITE.stats.enabled === false && !process.env.MB_STATS_BUILD_ON) assert.equal(on, false, 'stats.enabled is false in site.config.json');
  const files = [path.join(ROOT, 'index.html'), path.join(ROOT, '404.html'), path.join(ROOT, 'results-shell.html'), ...['post', 'category', 'label', 'tag', 'popular', 'search', 'author', 'about', 'past-papers', 'rss', 'sitemap'].flatMap((d) => htmlFiles(path.join(ROOT, d)))];
  let pagesSeen = 0, stubs = 0;
  for (const f of files) {
    const h = fs.readFileSync(f, 'utf8');
    const stub = /<meta http-equiv="refresh"/.test(h);
    if (stub) { stubs++; assert.equal(anyStats(h), 0, `redirect stub ${f}`); continue; }
    pagesSeen++;
    assert.equal(tags(h).length, on ? 1 : 0, f);
    assert.equal(anyStats(h), on ? 1 : 0, f);
    if (on) assert.equal(!!tags(h)[0][2], f.endsWith(`${path.sep}404.html`), `data-404 only on the 404 page: ${f}`);
  }
  assert.ok(pagesSeen > 400, `pages checked: ${pagesSeen}`);
  for (const f of ['manage/index.html', 'newsletter/index.html']) if (fs.existsSync(path.join(ROOT, f))) assert.equal(anyStats(read(f)), 0, f);
});

/* ------------------------------------------------------------ in-page changes and events (source) */
test('in-page page changes announce a new view; events never carry search text from the results app or a candidate number', () => {
  const pager = read('js/pager.js'), results = read('js/results-app.js'), site = read('js/site.js'), reader = read('js/papers-reader.js');
  assert.equal((pager.match(/new CustomEvent\('mb:view'\)/g) || []).length, 1, 'pager.js: one dispatch, in swap() (push and popstate)');
  assert.equal((results.match(/new CustomEvent\('mb:view'\)/g) || []).length, 1, 'results-app.js: one dispatch, in the switcher swapIn() (click and Back/Forward)');
  assert.doesNotMatch(results, /MBStats\.event\('search/);
  assert.doesNotMatch(results, /replaceQuiet[^;]*mb:view|replaceState[^;]*mb:view/);
  // results_centre and results_cand carry only "<exam>-<year>"
  for (const m of results.matchAll(/stat\('(results_\w+)', ([^)]*)\)/g)) assert.equal(m[2], 'examYear', m[0]);
  assert.match(results, /stat\('results_centre', examYear\)/);
  assert.match(results, /stat\('results_cand', examYear\)/);
  assert.match(reader, /MBStats\.event\('pdf_open', /);
  assert.match(site, /MBStats\.event\(none \? 'search_none' : 'search', /);
  for (const src of [pager, results, site, reader]) assert.doesNotMatch(src, /[^.\w]MBStats\.event\(/, 'every call goes through window.MBStats (the script is deferred)');
});
