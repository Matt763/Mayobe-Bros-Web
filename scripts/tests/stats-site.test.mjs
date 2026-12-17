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
  // whatever the owner has chosen (on or off, either consent mode, any budget in range): valid, no fixed values pinned
  assert.deepEqual(Object.keys(SITE.stats).sort(), ['budget', 'consent', 'enabled']);
  assert.equal(typeof SITE.stats.enabled, 'boolean');
  assert.ok(['none', 'accept'].includes(SITE.stats.consent));
  assert.ok(Number.isInteger(SITE.stats.budget) && SITE.stats.budget >= 1 && SITE.stats.budget <= 100000);
  assert.deepEqual(statsSetting(SITE.stats, rate).errors, []);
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
// under ~/.cache when there is a home folder (on this machine /tmp is a small RAM disk), else the system temp folder
const TMP_BASE = (() => { try { const d = path.join(os.homedir(), '.cache', 'mb-stats-test'); fs.mkdirSync(d, { recursive: true }); return d; } catch { return os.tmpdir(); } })();
// injected into the temporary copy of the builder only: in --check mode, write a summary of every page the real build made (the stats tags
// on it, whether it is a redirect stub) and data/stats.json, before it exits without writing anything
const DUMP = String.raw`if (process.env.MB_STATS_DUMP) {
  const sum = {};
  for (const [k, v] of out) {
    if (k === 'data/stats.json') sum[k] = v;
    else if (k.endsWith('.html')) sum[k] = { any: (v.match(/js\/stats\.js/g) || []).length, tags: [...v.matchAll(/<script src="[^"]*\/js\/stats\.js(?:\?v=[0-9a-f]+)?" defer data-api="[^"]*"( data-404="1")?><\/script>/g)].map((m) => !!m[1]), stub: /<meta http-equiv="refresh"/.test(v) };
  }
  fs.writeFileSync(process.env.MB_STATS_DUMP, JSON.stringify(sum));
}
if (CHECK_ONLY) {`;
function checkBuild(edit, { dump = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(TMP_BASE, 'mb-stats-build-'));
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
    const env = { ...process.env };
    if (dump) {
      const f = path.join(tmp, 'scripts/build.mjs'), src = fs.readFileSync(f, 'utf8');
      assert.equal(src.split('\nif (CHECK_ONLY) {').length, 2, 'one place to hook the summary into');
      fs.writeFileSync(f, src.replace('\nif (CHECK_ONLY) {', `\n${DUMP}`));
      env.MB_STATS_DUMP = path.join(tmp, 'dump.json');
    }
    const r = spawnSync(process.execPath, ['--no-warnings', path.join(tmp, 'scripts/build.mjs'), '--check'], { encoding: 'utf8', cwd: tmp, timeout: 120000, env });
    if (dump && r.status === 0) r.pages = JSON.parse(fs.readFileSync(env.MB_STATS_DUMP, 'utf8'));
    return r;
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

/* ------------------------------------------------------------ the real build, stats on and off (temporary copies of the config) */
const intendedOn = !!(SITE.commentsApi && SITE.stats && SITE.stats.enabled === true);
function assertBuilt(r, on, label) {
  assert.equal(r.status, 0, `${label}: ${r.stderr}`);
  const rate = JSON.parse(read('content/stats-rate.json')).rate;
  assert.equal(r.pages['data/stats.json'], JSON.stringify({ rate, consent: SITE.stats.consent }), `${label}: data/stats.json is { rate, consent }`);
  let pages = 0, stubs = 0;
  for (const [f, x] of Object.entries(r.pages)) {
    if (f === 'data/stats.json') continue;
    const status = f === 'manage/index.html' || f === 'newsletter/index.html';
    if (x.stub || status) { stubs += x.stub ? 1 : 0; assert.equal(x.any, 0, `${label}: no counter on ${f}`); continue; }
    pages++;
    assert.equal(x.any, on ? 1 : 0, `${label}: ${f}`);
    assert.deepEqual(x.tags, on ? [f === '404.html'] : [], `${label}: one tag, data-404 only on the 404 page: ${f}`);
  }
  assert.ok(pages > 400, `${label}: pages checked: ${pages}`);
  assert.ok(stubs > 0, `${label}: redirect stubs checked: ${stubs}`);
  for (const f of ['index.html', '404.html', 'results-shell.html', 'manage/index.html']) assert.ok(f in r.pages, `${label}: ${f} built`);
}
test('the real build: the committed setting gives the intended pages, and the opposite setting the opposite', { timeout: 300000 }, () => {
  assertBuilt(checkBuild(() => {}, { dump: true }), intendedOn, `committed (stats ${intendedOn ? 'on' : 'off'})`);
  // the other state, from a temporary copy of site.config.json (the real one is never edited)
  const flip = checkBuild((t) => setJson(t, 'site.config.json', (j) => ({ ...j, stats: { ...j.stats, enabled: !intendedOn } })), { dump: true });
  assertBuilt(flip, !intendedOn, `flipped (stats ${intendedOn ? 'off' : 'on'})`);
});

/* ------------------------------------------------------------ in-page changes and events (source) */
// the body of a function as written in the file: from its first line to the first line that closes it at the same indent
function body(src, head) {
  const i = src.indexOf(head);
  assert.ok(i >= 0, head);
  const indent = src.slice(src.lastIndexOf('\n', i) + 1, i);
  const end = src.indexOf(`\n${indent}}`, i);
  return src.slice(i, end + indent.length + 2);
}
test('in-page page changes announce a new view only once the swap worked (a failed swap falls back to a normal load, which counts itself)', () => {
  const pager = read('js/pager.js'), results = read('js/results-app.js');
  assert.equal((pager.match(/new CustomEvent\('mb:view'\)/g) || []).length, 1, 'pager.js: one dispatch');
  assert.equal((results.match(/new CustomEvent\('mb:view'\)/g) || []).length, 1, 'results-app.js: one dispatch');
  // pager.js: inside swap() (click and popstate pass there), after the cards were swapped, before finish()
  const swap = body(pager, 'function swap(next, href, key, push, chip) {');
  const at = (b, s) => { const k = b.indexOf(s); assert.ok(k >= 0, s); return k; };
  assert.ok(at(swap, 'swapPage(cur, n, push, fx)') < at(swap, "new CustomEvent('mb:view')"), 'pager: the view after swapPage/swapSection');
  assert.ok(at(swap, "new CustomEvent('mb:view')") < at(swap, 'finish(moved)'), 'pager: the view before finish');
  assert.ok(at(swap, 'history.pushState') < at(swap, "new CustomEvent('mb:view')"), 'pager: the address is already the new one');
  // results-app.js: inside swapIn() (click and Back/Forward), after the new app started; events raised while it started wait for the view
  const swapIn = body(results, 'function swapIn(page, to, href, push, restoreY) {');
  assert.ok(at(swapIn, 'statHold = []') < at(swapIn, 'app = start(fresh'), 'results: events held while the app starts');
  assert.ok(at(swapIn, 'app = start(fresh') < at(swapIn, "new CustomEvent('mb:view')"), 'results: the view after start()');
  assert.ok(at(swapIn, "new CustomEvent('mb:view')") < at(swapIn, 'of held) count('), 'results: the held events after the view');
  assert.match(swapIn, /finally \{ statHold = null; \}/, 'results: the hold always ends');
});

test('events carry only the agreed keys; never search text from the results app or a candidate number', () => {
  const results = read('js/results-app.js'), site = read('js/site.js'), reader = read('js/papers-reader.js');
  assert.doesNotMatch(results, /MBStats\.event\('search/);
  for (const m of results.matchAll(/stat\('(results_\w+)', ([^)]*)\)/g)) assert.equal(m[2], 'examYear', m[0]);
  assert.match(results, /stat\('results_centre', examYear\)/);
  assert.match(results, /stat\('results_cand', examYear\)/);
  assert.match(reader, /MBStats\.event\('pdf_open', /);
  assert.match(site, /MBStats\.event\(none \? 'search_none' : 'search', /);
});

// every call into the counter, run for real: js/stats.js missing (deferred, not loaded yet) or throwing must never break the page
test('every call into the counter is guarded: no MBStats, or an MBStats.event that throws, never throws into the page', async () => {
  const vmod = await import('node:vm');
  const results = read('js/results-app.js'), site = read('js/site.js'), reader = read('js/papers-reader.js');
  const run = (code, call, MBStats, extra = {}) => {
    const ctx = vmod.createContext({ window: MBStats === undefined ? {} : { MBStats }, URL, setTimeout: (f) => f(), clearTimeout() {}, ...extra });
    vmod.runInContext(code, ctx);
    return vmod.runInContext(call, ctx);
  };
  const cases = [
    ['results-app count()', results.match(/^function count\(kind, key\) \{.*\}$/m)[0], "count('results_centre', 'csee-2025')"],
    ['site.js countSearch()', `var statTimer = 0;\n${body(site, 'function countSearch(q, none) {')}`, "countSearch('maths', false)"],
    ['papers-reader countOpen()', body(reader, 'function countOpen(href) {'), "countOpen('https://mayobebros.com/pdf/0123456789abcdef.pdf')"],
  ];
  for (const [name, code, call] of cases) {
    assert.doesNotThrow(() => run(code, call, undefined), `${name}: no MBStats`);
    assert.doesNotThrow(() => run(code, call, { event() { throw new Error('boom'); } }), `${name}: MBStats.event throws`);
    const got = [];
    run(code, call, { event: (k, v) => got.push([k, v]) });
    assert.equal(got.length, 1, `${name}: one event when MBStats is there`);
  }
});
