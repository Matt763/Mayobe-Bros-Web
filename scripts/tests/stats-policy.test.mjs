// The visit counter in the legal pages (Stats phase, Task D1): the Privacy Policy section "Counting visits", the opt-out button and
// its #stats-off landing, the Cookie Policy row, and the consent-mode sentence. Everything appears only when stats are on.
//   node --no-warnings --test scripts/tests/stats-policy.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRenderer } from '../lib/render.mjs';
import { parseFrontMatter } from '../lib/frontmatter.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');
const SITE = JSON.parse(read('site.config.json'));
const API = 'https://api.example.test';

function pageOf(slug) {
  const { data, body } = parseFrontMatter(read(`content/pages/${slug}.html`));
  return { slug, title: String(data.title), heading: data.heading || '', subtitle: data.subtitle || '', description: String(data.description || ''), kind: data.kind || 'legal', menu: false, order: Number(data.order ?? 50), hero: data.hero || '', updated: data.updated ? new Date(`${data.updated}T00:00:00Z`) : null, html: body };
}
function render(slug, stats, over = {}) {
  const config = { ...SITE, ads: undefined, newsletterAction: 'api', commentsApi: API, stats, ...over };
  const pages = ['about', 'privacy-policy', 'cookie-policy', 'contact'].map(pageOf);
  const R = createRenderer({ config, categories: [], posts: [], pages, authors: [], versions: {} });
  return R.staticPage(pages.find((p) => p.slug === slug));
}
const ON = { enabled: true, consent: 'none', budget: 50000 };
const ACCEPT = { enabled: true, consent: 'accept', budget: 50000 };
const OFF = { enabled: false, consent: 'none', budget: 50000 };
const text = (h) => h.replace(/<[^>]+>/g, ' ').replace(/&#39;|&rsquo;/g, "'").replace(/\s+/g, ' ');

test('stats on: the privacy page has "Counting visits", the retention sentences and exactly one opt-out button', () => {
  const h = render('privacy-policy', ON), t = text(h);
  assert.match(h, /<h3[^>]*>Counting visits<\/h3>/);
  assert.match(t, /Cloudflare deletes the raw records after 3 months/);
  assert.match(t, /deleted after the day ends/);
  assert.equal((h.match(/<button[^>]*data-stats-toggle/g) || []).length, 1);
  assert.equal((h.match(/data-stats-state/g) || []).length, 1);
  assert.match(h, /<p[^>]*data-stats-state[^>]*role="status"/);
  assert.match(h, /<button type="button"[^>]*data-stats-toggle[^>]*>/);
  assert.doesNotMatch(h, /\{\{[#^\/]?[a-z-]+(:[a-z]+)?\}\}/);
});

test('the opt-out heading has its own id (the contents list links there); #stats-off is a separate marker right before the button', () => {
  const h = render('privacy-policy', ON);
  const m = /<h3[^>]*id="stats-opt-out"[^>]*>([\s\S]*?)<\/h3>/.exec(h);
  assert.ok(m, 'a heading with id="stats-opt-out"');
  assert.equal((h.match(/id="stats-off"/g) || []).length, 1);
  const mk = h.indexOf('id="stats-off"');
  assert.ok(mk > h.indexOf('id="stats-opt-out"') && mk < h.indexOf('data-stats-toggle') && h.indexOf('data-stats-toggle') - mk < 80, 'the #stats-off marker sits right before the button, so the landing shows the button and its state');
  assert.ok(h.indexOf('data-stats-toggle') > h.indexOf('id="stats-opt-out"'), 'the button follows the heading');
  assert.match(h, /<a href="#stats-opt-out">/, 'the contents list links to the heading');
  assert.doesNotMatch(h, /<a href="#stats-off">/, 'no page link may be the opt-out command');
  assert.match(h, /js\/stats\.js/);
});

test('the #stats-off command in js/stats.js sets the key and the state text the page shows', () => {
  const src = read('js/stats.js');
  assert.match(src, /h !== '#stats-off' && h !== '#stats-on'/);
  assert.match(src, /setOff\(h === '#stats-off'\)/);
  assert.match(src, /'Visits from this browser are ' \+ \(off\(\) \? 'not ' : ''\) \+ 'counted\.'/);
  assert.match(src, /\[data-stats-toggle\]/);
});

test('stats off: none of it is on the privacy or cookie page, and the old search sentence stays', () => {
  const p = render('privacy-policy', OFF), c = render('cookie-policy', OFF);
  for (const h of [p, c]) assert.doesNotMatch(h, /Counting visits|data-stats-toggle|data-stats-state|stats-off/);
  assert.match(text(p), /The words you search for are not sent to us\./);
  // the built files on disk follow the site's own switch (site.config.json "stats.enabled"): on = the section is there, off = it is not
  const live = SITE.stats && SITE.stats.enabled === true;
  for (const f of ['privacy-policy/index.html', 'cookie-policy/index.html']) {
    if (!fs.existsSync(path.join(ROOT, f))) continue;
    if (live) assert.match(read(f), /Counting visits|mayobebros-stats-off/, f);
    else assert.doesNotMatch(read(f), /Counting visits|mayobebros-stats-off/, f);
  }
});

test('stats on: the old "search words are not sent" sentence is gone and the search words are described', () => {
  const t = text(render('privacy-policy', ON));
  assert.doesNotMatch(t, /The words you search for are not sent to us/);
  assert.match(t, /words you search for/i);
  assert.doesNotMatch(t, /We do not run analytics tools/);
  const noAnalytics = text(render('privacy-policy', ON, { analytics: {} }));
  assert.doesNotMatch(noAnalytics, /We do not run analytics tools/);
  assert.match(text(render('privacy-policy', OFF, { analytics: {} })), /We do not run analytics tools/);
});

test('the cookie page lists mayobebros-stats-off exactly when stats are on', () => {
  const on = render('cookie-policy', ON), off = render('cookie-policy', OFF);
  assert.equal((on.match(/<code>mayobebros-stats-off<\/code>/g) || []).length, 1);
  assert.match(on, /Remembers that you asked us not to count visits from this browser\. Created when you press the button on the Privacy Policy page or open a link that ends in #stats-off\./);
  assert.match(on, /Until you clear it or press the button again/);
  assert.doesNotMatch(off, /mayobebros-stats-off/);
});

test('consent "accept" swaps the sentence: counting starts only after you press Accept', () => {
  const a = text(render('privacy-policy', ACCEPT)), n = text(render('privacy-policy', ON));
  assert.match(a, /counting starts only after you press Accept/i);
  assert.doesNotMatch(n, /counting starts only after you press Accept/i);
  assert.match(n, /counted from your first page, whether or not you press Reject/i);
  assert.doesNotMatch(a, /counted from your first page, whether or not you press Reject/i);
  assert.match(text(render('cookie-policy', ACCEPT)), /counting starts only after you press Accept/i);
  assert.doesNotMatch(text(render('cookie-policy', ON)), /counting starts only after you press Accept/i);
});

test('the policy names every field that is sent or stored, and what is never kept', () => {
  const t = text(render('privacy-policy', ON));
  for (const re of [/page address/, /site that sent you/, /campaign/, /window width/, /size class/, /browser and system/i, /country, region and city/, /daily visitor number/, /secret/, /Cloudflare/, /Do Not Track/, /Global Privacy Control/, /daily totals/i, /never keep your IP address/i, /no cookie/i]) assert.match(t, re, String(re));
});

test('every storage key js/stats.js touches is in the cookie policy when stats are on', () => {
  const src = read('js/stats.js');
  const keys = [...new Set([...src.matchAll(/'(mayobebros-[a-z-]+)'/g)].map((m) => m[1]))];
  assert.ok(keys.includes('mayobebros-stats-off') && keys.includes('mayobebros-cookie-consent'));
  const c = render('cookie-policy', ON);
  for (const k of keys) assert.ok(c.includes(`<code>${k}</code>`), k);
  assert.doesNotMatch(src, /sessionStorage|document\.cookie/);
});

test('the last-updated date moves only when stats are on', () => {
  assert.match(render('privacy-policy', ON), /Last updated: December 14, 2026/);
  assert.match(render('cookie-policy', ON), /Last updated: December 14, 2026/);
  assert.doesNotMatch(render('privacy-policy', OFF), /December 14, 2026/);
  assert.match(render('privacy-policy', OFF), /Last updated: November 9, 2026/);
});

test('the retention list gains the counter lines', () => {
  const h = render('privacy-policy', ON);
  const list = text(h.slice(h.lastIndexOf("6. How long we keep data")));
  assert.match(list, /Visit counts: .*3 months/);
  assert.match(list, /secret.*deleted/);
});

test('the new wording follows the house style', () => {
  const s = text(render('privacy-policy', ACCEPT));
  const sect = s.slice(s.lastIndexOf("Counting visits"), s.lastIndexOf("Technical data"));
  assert.ok(sect.length > 500);
  assert.doesNotMatch(sect, /\bsorry\b|\bplease\b|[a-z]!(\s|$)/i);
});

// ---- the #stats-off landing, run against js/stats.js with a tiny fake page ----
import vm from 'node:vm';
function land({ hash, readyState = 'complete', withEl = true }) {
  const calls = { jumps: 0, store: {}, replaced: [] };
  const state = { textContent: '' };
  const handlers = {};
  const el = { scrollIntoView() { calls.jumps++; } };
  const loc = { pathname: '/privacy-policy/', search: '', hash, origin: 'https://mayobebros.com', hostname: 'mayobebros.com' };
  const doc = {
    readyState, documentElement: { getAttribute: () => null }, currentScript: null, querySelector: () => null,
    querySelectorAll: (q) => (q === '[data-stats-state]' ? [state] : []), addEventListener() {},
    getElementById: (id) => (withEl && id === 'stats-off' ? el : null),
  };
  const ctx = {
    document: doc, navigator: {}, location: loc, JSON, Math, Date, String, Object, Array, RegExp, encodeURIComponent, decodeURIComponent,
    history: { state: null, replaceState: (_s, _t, u) => { calls.replaced.push(u); loc.hash = ''; } },
    localStorage: { getItem: (k) => (k in calls.store ? calls.store[k] : null), setItem: (k, v) => { calls.store[k] = String(v); }, removeItem: (k) => { delete calls.store[k]; } },
    addEventListener: (t, f) => { handlers[t] = f; },
  };
  ctx.window = ctx; ctx.top = ctx;
  vm.createContext(ctx);
  vm.runInContext(read('js/stats.js'), ctx);
  return { calls, state, handlers };
}
test('opening the page with #stats-off sets the key, says "not counted", removes the hash and brings the reader to the heading', () => {
  const r = land({ hash: '#stats-off' });
  assert.equal(r.calls.store['mayobebros-stats-off'], '1');
  assert.equal(r.state.textContent, 'Visits from this browser are not counted.');
  assert.deepEqual(r.calls.replaced, ['/privacy-policy/']);
  assert.equal(r.calls.jumps, 1);
});
test('while the page is still loading the jump waits for the load event; #stats-on turns counting back on and scrolls nowhere', () => {
  const r = land({ hash: '#stats-off', readyState: 'loading' });
  assert.equal(r.calls.jumps, 0);
  r.handlers.load();
  assert.equal(r.calls.jumps, 1);
  const on = land({ hash: '#stats-on' });
  assert.equal(on.calls.store['mayobebros-stats-off'], undefined);
  assert.equal(on.state.textContent, 'Visits from this browser are counted.');
  assert.equal(on.calls.jumps, 0);
});

test('the policy says that opening a link that ends in #stats-off also turns counting off (privacy page and cookie row)', () => {
  assert.match(text(render('privacy-policy', ON)), /Opening a link that ends in #stats-off does the same/);
  assert.match(text(render('cookie-policy', ON)), /open a link that ends in #stats-off/);
});

test('the window width is said to be sent and turned into a class by the server', () => {
  const t = text(render('privacy-policy', ON));
  assert.match(t, /exact window width/);
  assert.match(t, /turns it into a size class/);
  assert.doesNotMatch(t, /not your exact screen size/);
});

test('the pinned sentences: Search points below, DNT, sampling, salt, Reject, bots, per browser, totals, team, search words', () => {
  const t = text(render('privacy-policy', ON));
  assert.match(t, /\(see "Counting visits" below\)/);
  assert.match(t, /still counted as a view, but without the daily visitor number, so it never counts as a visitor/);
  assert.match(t, /only 1 in 2 or 1 in 4 views may be counted/);
  assert.match(text(t.slice(t.lastIndexOf('6. How long we keep data'))), /secret used to make the daily visitor number is deleted the morning after its day/);
  assert.match(t, /Requests that look like automated programs, flood requests and malformed requests are not counted as visits; we keep only a daily count of them for each reason/);
  assert.match(t, /works only in this browser; a private window, another browser, another device or cleared site data counts again/);
  assert.match(t, /daily totals are kept with no end date/);
  assert.match(t, /People on the Mayobe Bros team who use our admin app see these totals/);
  assert.match(t, /These messages also carry the daily visitor number and the place/);
  assert.match(t, /Do not type personal details into search/);
  assert.match(t, /cookie notice may cover the button/);
});

test('Reject: with consent "none" counting goes on; with "accept" Reject stops it (what js/stats.js does)', () => {
  assert.match(text(render('privacy-policy', ON)), /counted from your first page, whether or not you press Reject/i);
  assert.match(text(render('cookie-policy', ON)), /counts whether or not you press Reject/i);
  assert.match(text(render('privacy-policy', ACCEPT)), /if you press Reject ?, your visits are not counted/i);
  { const p = text(render('privacy-policy', ON)); assert.doesNotMatch(p.slice(p.lastIndexOf('Counting visits'), p.lastIndexOf('Technical data')), /because (it|nothing)/i); }
  assert.doesNotMatch(text(render('cookie-policy', ON)), /because it stores nothing/i);
  const src = read('js/stats.js');
  assert.match(src, /!acc \|\| /, 'the consent key is read only when consent is "accept"');
});

test('a click on the contents entry (#stats-opt-out) does NOT opt out; only #stats-off does', () => {
  const toc = land({ hash: '#stats-opt-out' });
  assert.equal(toc.calls.store['mayobebros-stats-off'], undefined);
  assert.equal(toc.calls.replaced.length, 0);
  assert.equal(toc.calls.jumps, 0);
  const cmd = land({ hash: '#stats-off' });
  assert.equal(cmd.calls.store['mayobebros-stats-off'], '1');
});
