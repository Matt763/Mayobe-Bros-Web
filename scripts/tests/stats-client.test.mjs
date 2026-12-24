// js/stats.js: one beacon per visible page view (and per new address after an in-page swap), opt-out, sampling, privacy signals.
//   node --no-warnings --test scripts/tests/stats-client.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import zlib from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'js', 'stats.js');
const SRC = fs.readFileSync(FILE, 'utf8');
const flush = () => new Promise((r) => setTimeout(r, 0));

async function setup({
  config = { rate: 1, consent: 'none' }, configOk = true, slow = false, consentTag = null, api = 'https://api.test', visibility = 'visible', prerendering = false,
  gpc = false, dnt = null, webdriver = false, userAgent = undefined, stored = {}, beacon = true, beaconReturns = true, random = 0.5, notFound = false,
  pathname = '/post/a/', search = '', hash = '', referrer = '', innerWidth = 390, oddGlobals = false, base = '', framed = false,
} = {}) {
  const sent = [];
  const writes = [];
  const fetches = [];
  const replaced = [];
  const handlers = { doc: {}, win: {} };
  const on = (bag) => (t, f) => { (bag[t] = bag[t] || []).push(f); };
  const fire = (bag, t, e = {}) => { for (const f of bag[t] || []) f(e); };
  const state = { visibility, prerendering, now: 1_000_000, config, configOk };
  const loc = { pathname, search, hash, origin: 'https://mayobebros.com', hostname: 'mayobebros.com', get href() { return this.origin + this.pathname + this.search + this.hash; } };
  const store = { ...stored };
  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { writes.push(['set', k, v]); store[k] = String(v); },
    removeItem: (k) => { writes.push(['remove', k]); delete store[k]; },
    clear: () => writes.push(['clear']),
  };
  const sessionStorage = { getItem: () => null, setItem: (...a) => writes.push(['session', ...a]), removeItem: (...a) => writes.push(['session-remove', ...a]) };
  const stateEls = [{ textContent: '' }, { textContent: '' }];
  const toggles = [];
  const toggle = { addEventListener: (t, f) => { if (t === 'click') toggles.push(f); } };
  const script = { getAttribute: (k) => (k === 'data-api' ? api : k === 'data-404' ? (notFound ? '1' : null) : k === 'data-consent' ? consentTag : null) };
  class FakeBlob { constructor(parts, opts) { this.text = parts.join(''); this.type = opts && opts.type; } }
  const fetchImpl = (url, init) => {
    fetches.push({ url, init });
    if (/\/data\/stats\.json$/.test(url)) {
      if (slow && !state.arrive) return new Promise((r) => { state.arrive = () => r({ ok: true, json: () => Promise.resolve(state.config) }); });
      if (!state.configOk) return Promise.reject(new Error('offline'));
      const c = state.config; return Promise.resolve({ ok: true, json: () => Promise.resolve(c) });
    }
    sent.push({ url, via: 'fetch', init, body: JSON.parse(init.body) });
    return Promise.resolve({});
  };
  const navigator = { globalPrivacyControl: gpc, doNotTrack: dnt, webdriver, userAgent };
  if (beacon) navigator.sendBeacon = function (url, blob) { assert.equal(this, navigator, 'called as a method'); sent.push({ url, via: 'beacon', type: blob.type, body: JSON.parse(blob.text) }); return beaconReturns; };
  const document = {
    documentElement: { getAttribute: (k) => (k === 'data-base' ? base : null) },
    currentScript: script,
    querySelector: (q) => (/stats\.js/.test(q) ? script : null),
    querySelectorAll: (q) => (q === '[data-stats-state]' ? stateEls : q === '[data-stats-toggle]' ? [toggle] : []),
    addEventListener: on(handlers.doc),
    get visibilityState() { return state.visibility; },
    get hidden() { return state.visibility !== 'visible'; },
    get prerendering() { return state.prerendering; },
    referrer,
    set cookie(v) { writes.push(['cookie', v]); },
    get cookie() { return ''; },
  };
  const history = { state: null, replaceState: (s, t, u) => { replaced.push(u); const i = u.indexOf('#'); loc.hash = i === -1 ? '' : u.slice(i); }, pushState() {} };
  const math = Object.create(Math);
  math.random = () => random;
  const timers = [];
  const ctx = {
    document, navigator, location: loc, history, Blob: FakeBlob, JSON, Math: math, Promise, String, Object, Array, RegExp, Date: { now: () => state.now }, encodeURIComponent, decodeURIComponent,
    fetch: fetchImpl, innerWidth,
    localStorage, sessionStorage,
    addEventListener: on(handlers.win),
    setTimeout: (f) => timers.push(f),
  };
  ctx.window = ctx; ctx.top = framed ? {} : ctx;
  if (oddGlobals) { ctx.MBStats = 'taken'; delete ctx.Blob; delete ctx.fetch; navigator.sendBeacon = undefined; Object.defineProperty(ctx, 'localStorage', { get() { throw new Error('denied'); } }); }
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  await flush(); await flush();
  const views = () => sent.filter((s) => s.body.k === 'v');
  return {
    ctx, sent, views, writes, fetches, replaced, stateEls, loc, state, store, configReads: () => fetches.filter((x) => /stats\.json$/.test(x.url)).length,
    async tick(ms) { state.now += ms; await flush(); },
    async show() { state.visibility = 'visible'; fire(handlers.doc, 'visibilitychange'); await flush(); },
    async hide() { state.visibility = 'hidden'; fire(handlers.doc, 'visibilitychange'); await flush(); },
    async endPrerender() { state.prerendering = false; fire(handlers.doc, 'prerenderingchange'); await flush(); },
    async go(p, q = '') { loc.pathname = p; loc.search = q; },
    async view() { fire(handlers.doc, 'mb:view'); await flush(); },
    async consent(v) { fire(handlers.doc, 'mb:consent', { detail: v }); await flush(); },
    async pagehide() { state.visibility = 'hidden'; fire(handlers.win, 'pagehide', { persisted: false }); fire(handlers.doc, 'visibilitychange'); await flush(); },
    async arrive() { state.arrive(); await flush(); await flush(); },
    async pageshow(persisted) { fire(handlers.win, 'pageshow', { persisted }); await flush(); },
    async hashchange(h) { loc.hash = h; fire(handlers.win, 'hashchange'); await flush(); },
    clickToggle() { toggles.forEach((f) => f({ preventDefault() {} })); },
    fireDoc(t) { fire(handlers.doc, t); },
    async use(type = 'touchstart', e) { fire(handlers.doc, type, e); await flush(); },
    async timers() { for (const f of timers.splice(0)) f(); await flush(); },
    alive: () => sent.filter((x) => x.body.ev === 'alive').map((x) => x.body.ek),
  };
}

test('a visible page sends one view as a text/plain beacon to /v1/hit, with only what the Worker reads', async () => {
  const s = await setup({ pathname: '/post/educational/x/', innerWidth: 1280 });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].url, 'https://api.test/v1/hit');
  assert.equal(s.sent[0].via, 'beacon');
  assert.equal(s.sent[0].type, 'text/plain');
  assert.deepEqual(s.sent[0].body, { k: 'v', p: '/post/educational/x/', l: 1, n: 1, w: 1280 }, 'no referrer: a direct landing');
  assert.equal(s.fetches[0].url, '/data/stats.json');
  await s.hide(); await s.show();
  assert.equal(s.sent.length, 1, 'hiding and showing the tab is not a new view');
});

test('the config is read under data-base', async () => {
  const s = await setup({ base: '/preview' });
  assert.equal(s.fetches[0].url, '/preview/data/stats.json');
});

test('a hidden page sends nothing until it becomes visible, then exactly one view', async () => {
  const s = await setup({ visibility: 'hidden' });
  assert.equal(s.sent.length, 0);
  await s.show();
  assert.equal(s.views().length, 1);
  await s.hide(); await s.show();
  assert.equal(s.views().length, 1);
});

test('a prerendered page waits for prerenderingchange', async () => {
  const s = await setup({ prerendering: true });
  assert.equal(s.sent.length, 0);
  await s.endPrerender();
  assert.equal(s.views().length, 1);
});

test('mb:view: the same path adds nothing, a new path adds one, Back to an earlier path adds one', async () => {
  const s = await setup({ pathname: '/necta-csee-2025/' });
  await s.view(); await s.view();
  assert.equal(s.views().length, 1, 'two mb:view for the same address');
  await s.go('/necta-csee-2025/', '?centre=S0101');
  await s.view();
  assert.equal(s.views().length, 1, '?centre= is the same address');
  await s.go('/necta-csee-2024/');
  await s.view();
  assert.equal(s.views().length, 2);
  assert.deepEqual(s.views()[1].body, { k: 'v', p: '/necta-csee-2024/', n: 1, w: 390, r: 'https://mayobebros.com/' }, 'an in-page swap is internal');
  await s.go('/necta-csee-2025/');
  await s.view();
  assert.equal(s.views().length, 3, 'Back to the earlier results page');
});

test('an address change without mb:view (replaceState, typing, Show more) adds nothing, even after hide/show', async () => {
  const s = await setup({ pathname: '/post/' });
  await s.go('/post/page/2/');
  await s.hide(); await s.show();
  assert.equal(s.views().length, 1);
});

test('mb:view while hidden counts once when the page is shown', async () => {
  const s = await setup({ pathname: '/a/' });
  await s.hide();
  await s.go('/b/');
  await s.view();
  assert.equal(s.views().length, 1);
  await s.show();
  assert.equal(s.views().length, 2);
  assert.equal(s.views()[1].body.p, '/b/');
});

test('pageshow with persisted starts a new page show (one more view); a plain pageshow does not', async () => {
  const s = await setup();
  await s.pageshow(false);
  assert.equal(s.views().length, 1);
  await s.pageshow(true);
  assert.equal(s.views().length, 2);
  assert.equal(s.views()[1].body.l, undefined, 'a restore is not a landing');
});

test('the opt-out key stops everything; nothing is fetched', async () => {
  const s = await setup({ stored: { 'mayobebros-stats-off': '1' } });
  assert.equal(s.sent.length, 0);
  assert.equal(s.fetches.length, 0);
  await s.view();
  s.ctx.MBStats.event('search', 'x');
  assert.equal(s.sent.length, 0);
  assert.equal(s.stateEls[0].textContent, 'Visits from this browser are not counted.');
});

test('rate 0 or an unreadable config: nothing is sent', async () => {
  for (const opts of [{ config: { rate: 0, consent: 'none' } }, { config: null }, { config: 'junk' }, { configOk: false }, { api: '' }]) {
    const s = await setup(opts);
    await s.go('/x/'); await s.view();
    s.ctx.MBStats.event('search', 'x');
    assert.equal(s.sent.length, 0, JSON.stringify(opts));
  }
});

test('only the rates the Worker weighs are used: 1, 2, 4; a file that loads with any other value means off (fail safe)', async () => {
  for (const r of [1, 2, 4]) assert.equal((await setup({ config: { rate: r }, random: 0.1 })).sent[0].body.n, r, String(r));
  const bad = [{}, [], { rate: '4' }, { rate: 8 }, { rate: null }, { rate: -1 }, { rate: 1.5 }, { rate: NaN }, { rate: 3 }, { rate: 64 }, { rate: undefined }];
  for (const config of bad) {
    const s = await setup({ config, random: 0 });
    await s.go('/b/'); await s.view();
    s.ctx.MBStats.event('search', 'x');
    assert.equal(s.sent.length, 0, JSON.stringify(config));
  }
});

test('a bad value read later switches a counting page off until the next good read', async () => {
  const s = await setup({ pathname: '/a/', random: 0 });
  s.state.config = { rate: '4' };
  await s.tick(11 * 60000);
  await s.go('/b/'); await s.view();
  assert.equal(s.views().length, 1, 'off');
  s.state.config = { rate: 1 };
  await s.tick(11 * 60000);
  await s.go('/c/'); await s.view();
  assert.equal(s.views().length, 2, 'a good read turns it back on');
});

test('a failed read is tried again after a minute, not on every send', async () => {
  const s = await setup({ pathname: '/a/' });
  s.state.configOk = false;
  await s.tick(11 * 60000);
  await s.go('/b/'); await s.view();
  await s.go('/c/'); await s.view();
  assert.equal(s.configReads(), 2, 'one failed read, then the last rate for a minute');
  assert.equal(s.views().length, 3);
  await s.tick(61000);
  await s.go('/d/'); await s.view();
  assert.equal(s.configReads(), 3);
});

test('the rate is read again once it is 10 minutes old: a page left open follows the guard down to 0', async () => {
  const s = await setup({ pathname: '/a/', random: 0.1 });
  assert.equal(s.configReads(), 1);
  await s.go('/b/'); await s.view();
  assert.equal(s.configReads(), 1, 'a fresh rate is reused');
  assert.equal(s.views().length, 2);
  s.state.config = { rate: 0 };
  await s.tick(9 * 60000);
  await s.go('/c/'); await s.view();
  assert.equal(s.configReads(), 1);
  assert.equal(s.views().length, 3, 'still inside 10 minutes');
  await s.tick(61000);
  await s.go('/d/'); await s.view();
  assert.equal(s.configReads(), 2);
  assert.equal(s.views().length, 3, 'rate 0 now: nothing');
  s.ctx.MBStats.event('search', 'x');
  assert.equal(s.sent.length, 3, 'no event either');
  s.state.config = { rate: 2 };
  await s.tick(11 * 60000);
  await s.go('/e/'); await s.view();
  assert.equal(s.views().length, 4, 'the guard lifted: the page counts again');
  assert.equal(s.views()[3].body.n, 2);
});

test('events read a stale rate again before they are sent', async () => {
  const s = await setup();
  s.state.config = { rate: 0 };
  await s.tick(11 * 60000);
  s.ctx.MBStats.event('search', 'x');
  await s.tick(0);
  assert.equal(s.configReads(), 2);
  assert.equal(s.sent.filter((x) => x.body.k === 'e').length, 0);
});

test('a back/forward-cache restore and a tab shown again read the rate again at once', async () => {
  const s = await setup();
  s.state.config = { rate: 0 };
  await s.pageshow(true);
  assert.equal(s.configReads(), 2);
  assert.equal(s.views().length, 1, 'restored under rate 0: not counted');
  const t = await setup({ pathname: '/a/' });
  await t.hide(); await t.show();
  assert.equal(t.configReads(), 1, 'showing alone sends nothing, so nothing is read yet');
  t.state.config = { rate: 0 };
  await t.go('/b/'); await t.view();
  assert.equal(t.configReads(), 2, 'the first send after the tab was hidden reads the rate again');
  assert.equal(t.views().length, 1);
});

test('a failed refresh keeps the last known rate; when that rate is 0 nothing is ever sent', async () => {
  const s = await setup({ pathname: '/a/', config: { rate: 2 }, random: 0.1 });
  s.state.configOk = false;
  await s.tick(11 * 60000);
  await s.go('/b/'); await s.view();
  assert.equal(s.views().length, 2);
  assert.equal(s.views()[1].body.n, 2);
  const z = await setup({ pathname: '/a/', config: { rate: 0 } });
  z.state.configOk = false;
  await z.tick(11 * 60000);
  await z.go('/b/'); await z.view();
  await z.pageshow(true);
  assert.equal(z.sent.length, 0);
  const never = await setup({ configOk: false });
  await never.go('/b/'); await never.view();
  assert.equal(never.sent.length, 0, 'never read: nothing');
});

test('a swap before the config arrives still counts the landing page (with its utm values), then the new address', async () => {
  const s = await setup({ visibility: 'hidden', pathname: '/land/', search: '?utm_source=whatsapp' });
  await s.go('/next/'); await s.view();
  await s.show();
  assert.deepEqual(s.views().map((v) => [v.body.p, v.body.l, v.body.u && v.body.u.s]), [['/land/', 1, 'whatsapp'], ['/next/', undefined, undefined]]);
});

test('www. and http referrers of our own site are not landings; long values are cut so the body stays under 1,000 characters', async () => {
  assert.equal((await setup({ referrer: 'https://www.mayobebros.com/x/' })).sent[0].body.l, undefined);
  assert.equal((await setup({ referrer: 'http://mayobebros.com/' })).sent[0].body.l, undefined);
  const s = await setup({ search: `?utm_campaign=${'%22'.repeat(300)}` });
  assert.equal(s.sent[0].body.u.c.length, 41);
  s.ctx.MBStats.event('search', String.fromCharCode(1).repeat(300));
  assert.equal(s.sent.length, 1, 'an event whose body would be too long is dropped');
});

test('loaded twice: the second copy does nothing; inside another page\'s frame: nothing', async () => {
  const s = await setup();
  vm.runInContext(SRC, s.ctx);
  await flush(); await flush();
  assert.equal(s.views().length, 1);
  const framed = await setup({ framed: true });
  assert.equal(framed.sent.length, 0);
});

test('MBStats.event never throws, whatever it is given', async () => {
  const s = await setup();
  assert.doesNotThrow(() => { s.ctx.MBStats.event(Symbol('x'), Symbol('y')); s.ctx.MBStats.event(); s.ctx.MBStats.event({}, { toString() { throw new Error('x'); } }); });
});

test('sampling: rate 4 with Math.random 0.3 sends nothing, with 0.1 sends with n: 4 (events go with the view)', async () => {
  const out = await setup({ config: { rate: 4, consent: 'none' }, random: 0.3 });
  out.ctx.MBStats.event('search', 'maths');
  await out.go('/b/'); await out.view();
  assert.equal(out.sent.length, 0);
  const s = await setup({ config: { rate: 4, consent: 'none' }, random: 0.1 });
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].body.n, 4);
  s.ctx.MBStats.event('search', 'maths');
  assert.equal(s.sent[1].body.n, 4);
});

test('Global Privacy Control or Do Not Track: counted with d: 1', async () => {
  assert.equal((await setup({ gpc: true })).sent[0].body.d, 1);
  assert.equal((await setup({ dnt: '1' })).sent[0].body.d, 1);
  assert.equal((await setup({ dnt: '0' })).sent[0].body.d, undefined);
});

test('navigator.webdriver: nothing is sent', async () => {
  const s = await setup({ webdriver: true });
  assert.equal(s.sent.length, 0);
});

test('consent accept: waits for mb:consent accepted; rejected sends nothing; c: a is set', async () => {
  const s = await setup({ config: { rate: 1, consent: 'accept' } });
  assert.equal(s.sent.length, 0);
  await s.consent('rejected');
  assert.equal(s.sent.length, 0);
  await s.consent('accepted');
  assert.equal(s.sent.length, 1);
  assert.equal(s.sent[0].body.c, 'a');
  const before = await setup({ config: { rate: 1, consent: 'accept' }, stored: { 'mayobebros-cookie-consent': 'accepted' } });
  assert.equal(before.sent.length, 1, 'an earlier Accept counts at once');
  const none = await setup({ config: { rate: 1, consent: 'none' } });
  assert.equal(none.sent[0].body.c, undefined);
});

test('the body never holds the query string or the fragment; only the utm values and the referrer origin', async () => {
  const s = await setup({ pathname: '/post/a/', search: '?centre=S0101&q=secret&utm_source=WhatsApp&utm_medium=social&utm_campaign=x&utm_content=y', hash: '#frag', referrer: 'https://www.google.com/search?q=private+words' });
  const raw = JSON.stringify(s.sent[0].body);
  for (const bad of ['centre', 'S0101', 'secret', 'frag', 'private', '?', '#']) assert.ok(!raw.includes(bad), bad);
  assert.deepEqual(s.sent[0].body, { k: 'v', p: '/post/a/', n: 1, w: 390, r: 'https://www.google.com/', l: 1, u: { s: 'WhatsApp', m: 'social', c: 'x', t: 'y' } });
  const internal = await setup({ referrer: 'https://mayobebros.com/post/?q=1' });
  assert.equal(internal.sent[0].body.r, 'https://mayobebros.com/');
  assert.equal(internal.sent[0].body.l, undefined, 'from our own site is not a landing');
  const app = await setup({ referrer: 'android-app://com.whatsapp/' });
  assert.equal(app.sent[0].body.r, 'android-app://com.whatsapp/');
});

test('the 404 page marks its view with f: 1', async () => {
  assert.equal((await setup({ notFound: true })).sent[0].body.f, 1);
});

test('events: at most 3 per page view, one per kind+key, unknown kinds dropped; a new view resets the cap', async () => {
  const s = await setup({ pathname: '/post/a/' });
  const ev = s.ctx.MBStats.event;
  ev('search', 'maths'); ev('search', 'maths'); ev('nope', 'x'); ev('pdf_open', 'abcdef0123456789'); ev('results_centre', 'csee-2025'); ev('results_cand', 'csee-2025');
  const events = s.sent.filter((x) => x.body.k === 'e');
  assert.equal(events.length, 3, 'the fourth event is dropped');
  assert.deepEqual(events[0].body, { k: 'e', p: '/post/a/', n: 1, w: 390, ev: 'search', ek: 'maths' });
  await s.go('/post/b/'); await s.view();
  ev('results_cand', 'csee-2025');
  assert.equal(s.sent.filter((x) => x.body.k === 'e').length, 4);
});

test('events raised before the first view is decided wait, then go right after the view, in order and exactly once', async () => {
  const s = await setup({ visibility: 'hidden', pathname: '/necta-csee-2025/' });
  s.ctx.MBStats.event('results_centre', 'csee-2025'); // a shared ?centre= link opens the centre before the config is read
  s.ctx.MBStats.event('results_cand', 'csee-2025');
  s.ctx.MBStats.event('results_centre', 'csee-2025');
  assert.equal(s.sent.length, 0, 'nothing before the view');
  await s.show();
  assert.deepEqual(s.sent.map((x) => [x.body.k, x.body.ev || '', x.body.p]), [['v', '', '/necta-csee-2025/'], ['e', 'results_centre', '/necta-csee-2025/'], ['e', 'results_cand', '/necta-csee-2025/']], 'view first, then the waiting events, a repeat once');
  await s.hide(); await s.show(); await s.view();
  assert.equal(s.sent.length, 3, 'the queue is flushed only once');
  // the same with the config arriving late (no visibility change involved)
  const late = await setup({ configOk: false });
  late.ctx.MBStats.event('pdf_open', 'abcdef0123456789');
  assert.equal(late.sent.length, 0);
});

test('the waiting list holds at most 3 events and the per-view cap of 3 still applies', async () => {
  const s = await setup({ visibility: 'hidden' });
  const ev = s.ctx.MBStats.event;
  ev('search', 'a'); ev('search', 'b'); ev('search', 'c'); ev('search', 'd'); ev('nope', 'x');
  await s.show();
  assert.deepEqual(s.sent.filter((x) => x.body.k === 'e').map((x) => x.body.ek), ['a', 'b', 'c'], 'the fourth waits nowhere; unknown kinds never queue');
  ev('search', 'e');
  assert.equal(s.sent.filter((x) => x.body.k === 'e').length, 3, 'the queued events used this view\'s 3');
  // the list itself stops at 3 entries, repeats included: a fourth, new term raised meanwhile is not kept
  const r = await setup({ visibility: 'hidden' });
  r.ctx.MBStats.event('search', 'a'); r.ctx.MBStats.event('search', 'a'); r.ctx.MBStats.event('search', 'a'); r.ctx.MBStats.event('search', 'b');
  await r.show();
  assert.deepEqual(r.sent.filter((x) => x.body.k === 'e').map((x) => x.body.ek), ['a']);
});

test('waiting events are dropped, never sent, when counting is off, consent is missing or the view is not sampled', async () => {
  const cases = [
    { name: 'rate 0', opts: { config: { rate: 0, consent: 'none' }, visibility: 'hidden' } },
    { name: 'config unreadable', opts: { configOk: false, visibility: 'hidden' } },
    { name: 'opted out', opts: { stored: { 'mayobebros-stats-off': '1' }, visibility: 'hidden' } },
    { name: 'webdriver', opts: { webdriver: true, visibility: 'hidden' } },
    { name: 'not sampled', opts: { config: { rate: 4, consent: 'none' }, random: 0.9, visibility: 'hidden' } },
  ];
  for (const c of cases) {
    const s = await setup(c.opts);
    s.ctx.MBStats.event('search', 'x');
    await s.show(); await s.tick(700000); await s.view();
    assert.equal(s.sent.filter((x) => x.body.k === 'e').length, 0, c.name);
  }
  // consent mode: an event raised before Accept is dropped; after Accept the view goes alone, and later events count
  const s = await setup({ config: { rate: 1, consent: 'accept' } });
  s.ctx.MBStats.event('search', 'before');
  await s.consent('accepted');
  assert.deepEqual(s.sent.map((x) => x.body.k), ['v'], 'the event raised before Accept is gone');
  s.ctx.MBStats.event('search', 'after');
  assert.deepEqual(s.sent.map((x) => x.body.ek || ''), ['', 'after']);
});

test('#stats-off sets the key and clears the hash; #stats-on removes it; the toggle flips it', async () => {
  const s = await setup({ hash: '#stats-off', pathname: '/privacy-policy/', search: '?a=1' });
  assert.deepEqual(s.writes, [['set', 'mayobebros-stats-off', '1']]);
  assert.deepEqual(s.replaced, ['/privacy-policy/?a=1']);
  assert.equal(s.loc.hash, '');
  assert.equal(s.sent.length, 0, 'an opted-out visit is not counted');
  assert.equal(s.stateEls[1].textContent, 'Visits from this browser are not counted.');
  await s.hashchange('#stats-on');
  assert.deepEqual(s.writes.at(-1), ['remove', 'mayobebros-stats-off']);
  assert.equal(s.stateEls[0].textContent, 'Visits from this browser are counted.');
  s.clickToggle();
  assert.deepEqual(s.writes.at(-1), ['set', 'mayobebros-stats-off', '1']);
  s.clickToggle();
  assert.deepEqual(s.writes.at(-1), ['remove', 'mayobebros-stats-off']);
});

test('no storage is ever written except the opt-out key, and no cookie', async () => {
  const s = await setup({ config: { rate: 1, consent: 'accept' }, stored: { 'mayobebros-cookie-consent': 'accepted' }, gpc: true });
  await s.go('/b/'); await s.view(); await s.pageshow(true);
  s.ctx.MBStats.event('search', 'x');
  assert.ok(s.sent.length >= 3);
  assert.deepEqual(s.writes, []);
});

test('no sendBeacon: falls back to one fetch keepalive no-cors; a refused beacon also falls back once', async () => {
  for (const opts of [{ beacon: false }, { beaconReturns: false }]) {
    const s = await setup(opts);
    const f = s.sent.filter((x) => x.via === 'fetch');
    assert.equal(f.length, 1, JSON.stringify(opts));
    assert.equal(f[0].url, 'https://api.test/v1/hit');
    assert.equal(f[0].init.method, 'POST');
    assert.equal(f[0].init.keepalive, true);
    assert.equal(f[0].init.mode, 'no-cors');
    assert.equal(f[0].init.credentials, 'omit');
  }
});

test('odd globals (no Blob, no fetch, storage that throws, MBStats taken) never throw', async () => {
  await assert.doesNotReject(setup({ oddGlobals: true }));
});

test('ES5 syntax and under 3.5 KB as sent (gzip, as GitHub Pages serves it); the plain file stays small too', () => {
  const gz = zlib.gzipSync(SRC, { level: 9 }).length;
  assert.ok(gz < 3584, `${gz} bytes gzipped`);
  assert.ok(Buffer.byteLength(SRC) < 8704, `${Buffer.byteLength(SRC)} bytes`);
  assert.doesNotThrow(() => new vm.Script(SRC));
  assert.ok(!/=>|\blet\b|\bconst\b|`|\bclass\b/.test(SRC), 'no arrows, let, const, template strings or classes');
});

test('a queued event is dropped when counting turns out to be off, and not sent after a later refresh turns counting on', async () => {
  const s = await setup({ visibility: 'hidden', config: { rate: 0, consent: 'none' } });
  s.ctx.MBStats.event('results_centre', 'csee-2025'); // rate not read yet: kept
  await s.show(); // rate 0: the waiting event is dropped
  assert.equal(s.sent.length, 0);
  s.state.config = { rate: 1, consent: 'none' };
  await s.tick(700000); await s.hide(); await s.show(); // the rate is read again: now 1, the view is counted
  assert.deepEqual(s.sent.map((x) => x.body.k), ['v'], 'the stale event is not sent');
  // the same when consent was missing at first and given later
  const c = await setup({ visibility: 'hidden', config: { rate: 1, consent: 'accept' } });
  c.ctx.MBStats.event('results_centre', 'csee-2025');
  await c.show();
  await c.consent('accepted');
  assert.deepEqual(c.sent.map((x) => x.body.k), ['v'], 'the event raised before Accept is not sent');
});

// js/results-app.js, the in-place switch: its real lines (statHold, count, stat, and the part of swapIn() around start()) run against this
// js/stats.js; an event the new app raises while it starts must be filed under the NEW address, once, after the new view
test('results switch: a centre event raised while the new app starts belongs to the new page, once', async () => {
  const app = fs.readFileSync(path.resolve(path.dirname(FILE), 'results-app.js'), 'utf8');
  const line = (re) => { const m = app.match(re); assert.ok(m, String(re)); return m[0]; };
  const hold = line(/^let statHold = null;$/m);
  const count = line(/^function count\(kind, key\) \{.*\}$/m);
  const stat = line(/^ {2}const stat = \(kind, key\) => .*;$/m).trim();
  const i = app.indexOf('    const held = statHold = [];'), j = app.indexOf('    for (const [kind, key] of held) count(kind, key);');
  assert.ok(i > 0 && j > i);
  const swapPart = app.slice(i, j + '    for (const [kind, key] of held) count(kind, key);'.length);
  const s = await setup({ pathname: '/necta-csee-2025/' });
  assert.equal(s.views().length, 1);
  s.ctx.harness = { fire: (t) => s.fireDoc(t), move: (p) => { s.loc.pathname = p; } };
  vm.runInContext(`${hold}
${count}
var doc = { dispatchEvent: function (e) { harness.fire(e.type); } };
var CustomEvent = function (t) { this.type = t; };
var app = null;
function start() { var examYear = 'csee-2024'; ${stat} stat('results_centre', examYear); return {}; } // a ?centre= entry opens its centre at once
var restoreY = null, fresh = {};
harness.move('/necta-csee-2024/'); // swapIn() pushes the new address before this part
${swapPart}`, s.ctx);
  await new Promise((r) => setTimeout(r, 0));
  const out = s.sent.map((x) => [x.body.k, x.body.ev || '', x.body.p]);
  assert.deepEqual(out, [['v', '', '/necta-csee-2025/'], ['v', '', '/necta-csee-2024/'], ['e', 'results_centre', '/necta-csee-2024/']]);
});

test('opting out in the middle of a visit stops the next view and the next event (allowed() reads the key every time)', async () => {
  const s = await setup({ pathname: '/a/' });
  assert.equal(s.views().length, 1);
  s.clickToggle();
  assert.deepEqual(s.writes.at(-1), ['set', 'mayobebros-stats-off', '1']);
  await s.go('/b/'); await s.view();
  s.ctx.MBStats.event('search', 'necta');
  await flush(); await flush();
  assert.equal(s.sent.length, 1, 'nothing after the opt-out');
  s.clickToggle();
  await s.go('/c/'); await s.view();
  assert.equal(s.views().length, 2, 'counting again after turning it back on');
});

test('loading a page is not a person: no signal without a touch, click, key, wheel or mouse movement', async () => {
  const s = await setup();
  await s.tick(60000); await s.timers();
  await s.use('touchstart', { isTrusted: false }); // made by a script
  assert.deepEqual(s.alive(), []);
  assert.equal(s.views().length, 1);
});

test('a person: one signal after 5 seconds of an open page, then again after 4 minutes of further use, 8 at most', async () => {
  const s = await setup({ pathname: '/post/a/' });
  await s.use('wheel'); // at once: too early
  assert.deepEqual(s.alive(), []);
  await s.tick(5100); await s.timers(); // the page's own 5 second check finds the earlier use
  assert.deepEqual(s.alive(), ['1']);
  assert.deepEqual(s.sent[1].body, { k: 'e', p: '/post/a/', ev: 'alive', ek: '1', n: 1, w: 390 });
  await s.tick(60000); await s.use('keydown');
  assert.deepEqual(s.alive(), ['1'], 'not again within 4 minutes');
  await s.tick(200000); await s.use('mousemove');
  assert.deepEqual(s.alive(), ['1', '2']);
  for (let i = 0; i < 12; i++) { await s.tick(250000); await s.use(); }
  assert.equal(s.alive().length, 8);
  await s.go('/post/b/'); await s.view(); // a new page starts again
  await s.tick(6000); await s.use('pointerdown');
  assert.equal(s.alive().length, 9);
  assert.equal(s.sent[s.sent.length - 1].body.p, '/post/b/');
});

test('no signal for a page that was not counted, and a crawler that names itself sends nothing at all', async () => {
  const out = await setup({ config: { rate: 4, consent: 'none' }, random: 0.9 }); // this view is not drawn
  await out.tick(6000); await out.use();
  assert.equal(out.sent.length, 0);
  for (const userAgent of ['Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)', 'Mozilla/5.0 AppleWebKit/537.36; compatible; ShapBot/0.1.0']) {
    const bot = await setup({ userAgent });
    await bot.tick(6000); await bot.use(); await bot.timers();
    assert.equal(bot.sent.length, 0, userAgent);
    assert.equal(bot.fetches.length, 0, userAgent);
  }
  const phone = await setup({ userAgent: 'Mozilla/5.0 (Linux; Android 13; CUBOT NOTE 30) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36' });
  assert.equal(phone.views().length, 1, 'a Cubot phone is a person');
});

// The rate file takes 0.8 to 3 seconds on a telephone: a reader who left before it came was never counted (found 2026-12-24).
test('a reader who leaves before the rate file has come is counted, once', async () => {
  const s = await setup({ slow: true, pathname: '/post/a/', search: '?utm_source=whatsapp', referrer: 'https://www.google.com/' });
  assert.equal(s.sent.length, 0, 'still waiting');
  await s.pagehide();
  assert.deepEqual(s.views().map((v) => v.body), [{ k: 'v', p: '/post/a/', r: 'https://www.google.com/', l: 1, u: { s: 'whatsapp' }, n: 1, w: 390 }]);
  await s.arrive(); await s.show();
  assert.equal(s.views().length, 1, 'coming back is not a second view');
});

test('hiding the tab while waiting counts the view too; after the rate has come nothing changes', async () => {
  const s = await setup({ slow: true });
  await s.hide();
  assert.equal(s.views().length, 1);
  const t = await setup({});
  await t.pagehide();
  assert.equal(t.views().length, 1);
});

test('leaving early is not counted when the page was never seen, was prerendered, is opted out, or needs a yes first', async () => {
  for (const o of [{ visibility: 'hidden' }, { prerendering: true }, { stored: { 'mayobebros-stats-off': '1' } }, { consentTag: 'accept' }, { webdriver: true }]) {
    const s = await setup({ slow: true, ...o });
    await s.pagehide();
    assert.equal(s.sent.length, 0, JSON.stringify(o));
  }
});

test('leaving early never overrides a rate that is known: off stays off, 1 in 4 stays 1 in 4', async () => {
  for (const o of [{ config: { rate: 0, consent: 'none' } }, { config: { rate: 4, consent: 'none' }, random: 0.5 }]) {
    const s = await setup(o);
    await s.pagehide();
    assert.equal(s.sent.length, 0);
  }
});
