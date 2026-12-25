// js/ads.js in a small stand-in for the browser: nothing loads before Accept, one unit per screen, one banner at a time,
// the network's own tag, empty slots removed, no start while prerendered, and the cookie notice of a site that has none.
//   node --no-warnings --test scripts/tests/ads-client.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// the same test file serves both sites: Mayobe Bros keeps the script in js/, Wildlife Universe in src/js/
const FILE = [path.resolve(HERE, '..', '..', 'js', 'ads.js'), path.resolve(HERE, '..', '..', 'src', 'js', 'ads.js')].find((f) => fs.existsSync(f));
const SRC = fs.readFileSync(FILE, 'utf8');

const K1 = '0123456789abcdef0123456789abcdef', K2 = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', K3 = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
const HOST = 'www.highperformanceformat.com';
// the older documented address is //HOST/KEY/invoke.js; what the dashboard hands out now is https://HOST/22/KEY
const AB = (key, size, host = HOST, path = `${key}/invoke.js`) => `adsterra:banner:${host}:${path}:${key}:${size}`;
const AN = (key, path = `${key}/invoke.js`) => `adsterra:native:native.example.com:${path}:${key}`;
const CB = (zone, size) => `adcash:banner:${zone}:${size}`;
const CONSENT_KEY = 'site-cookie-consent';

function browser({ stored = {}, wide = false, screen = 390, prerendering = false, visibility = 'visible', attrs = {}, storageBlocked = false } = {}) {
  const timers = [];
  let now = 0;
  const state = { prerendering, visibility };
  class El {
    constructor(tag) { this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.parentNode = null; this.style = {}; this.hidden = false; this.listeners = {}; this.classes = new Set(); this.clientWidth = 0; this.textContent = ''; this.id = ''; }
    get classList() { const c = this.classes; return { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x) }; }
    set className(v) { this.classes = new Set(String(v).split(/\s+/).filter(Boolean)); }
    get className() { return [...this.classes].join(' '); }
    setAttribute(k, v) { this.attrs[k] = String(v); if (k === 'id') this.id = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    appendChild(c) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; this.children.push(c); if (c.tagName === 'SCRIPT') scripts.push(c); return c; }
    insertBefore(c, ref) { if (c.parentNode) c.parentNode.removeChild(c); c.parentNode = this; const i = ref ? this.children.indexOf(ref) : -1; if (i < 0) this.children.push(c); else this.children.splice(i, 0, c); return c; }
    get firstChild() { return this.children[0] || null; }
    removeChild(c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
    get lastElementChild() { return this.children[this.children.length - 1] || null; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    click() { for (const f of this.listeners.click || []) f({ target: this, preventDefault() {} }); }
    closest(sel) { const a = /^\[([a-z-]+)\]$/.exec(sel)[1]; for (let n = this; n; n = n.parentNode) if (n.hasAttribute && n.hasAttribute(a)) return n; return null; }
    focus() { this.focused = true; }
    get offsetHeight() { return this.hidden ? 0 : (this.tall || 0); }
    getBoundingClientRect() { return this.rect || { left: 0, right: 0, height: 0 }; }
    querySelectorAll(sel) { const a = /^\[([a-z-]+)\]$/.exec(sel)[1]; const out = []; walk(this, (n) => { if (n.hasAttribute(a)) out.push(n); }); return out; }
    get inPage() { for (let n = this; n; n = n.parentNode) if (n === body || n === head) return true; return false; }
  }
  const scripts = [];
  const head = new El('head'), body = new El('body');
  const walk = (root, fn) => { for (const c of root.children) { if (c instanceof El) { fn(c); walk(c, fn); } } };
  const me = new El('script');
  me.attrs = { 'data-consent-key': CONSENT_KEY, 'data-consent-event': 'mb:consent', 'data-content-event': 'mb:content', ...attrs };
  for (const k of Object.keys(me.attrs)) if (me.attrs[k] === null) delete me.attrs[k];
  const docListeners = {};
  const document = {
    currentScript: me, head, body, documentElement: { clientWidth: screen },
    get prerendering() { return state.prerendering; },
    get visibilityState() { return state.visibility; },
    createElement: (t) => new El(t),
    createTextNode: (text) => ({ nodeType: 3, text }),
    getElementById: (id) => { let hit = null; for (const r of [head, body]) walk(r, (n) => { if (!hit && n.id === id) hit = n; }); return hit; },
    querySelectorAll: (sel) => { assert.equal(sel, '[data-ads-slot]'); const out = []; walk(body, (n) => { if (n.hasAttribute('data-ads-slot')) out.push(n); }); return out; },
    querySelector: (sel) => { let hit = null; walk(body, (n) => { if (!hit && `#${n.id}` === sel) hit = n; }); return hit; },
    addEventListener: (t, f) => { (docListeners[t] = docListeners[t] || []).push(f); },
    removeEventListener: (t, f) => { docListeners[t] = (docListeners[t] || []).filter((x) => x !== f); },
  };
  const fire = (t, e = {}) => { for (const f of [...(docListeners[t] || [])]) f(e); };
  const store = { ...stored };
  const observed = new Set();
  // the browser has an IntersectionObserver, and the script must not use it: no slot waits for the reader to come near
  class IO { constructor() { throw new Error('ads.js must not watch for the viewport'); } observe(el) { observed.add(el); } unobserve(el) { observed.delete(el); } }
  const window = {
    localStorage: {
      getItem: (k) => { if (storageBlocked) throw new Error('blocked'); return k in store ? store[k] : null; },
      setItem: (k, v) => { if (storageBlocked) throw new Error('blocked'); store[k] = String(v); },
      removeItem: (k) => { if (storageBlocked) throw new Error('blocked'); delete store[k]; },
    },
    matchMedia: (q) => { assert.equal(q, '(min-width: 800px)'); return { matches: wide }; },
  };
  window.IntersectionObserver = IO;
  window.atob = atob;
  const setTimeoutFake = (fn, ms) => { timers.push({ at: now + (ms || 0), fn }); };
  const tick = (ms) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers.splice(timers.indexOf(due), 1);
      now = due.at;
      due.fn();
    }
    now = end;
  };
  const slot = (name, { phone, desktop, room = 0, parent = body } = {}) => {
    const s = new El('div');
    s.className = `ad-slot ad-slot--${name}`;
    s.setAttribute('data-ads-slot', name);
    if (phone) s.setAttribute('data-phone', phone);
    if (desktop) s.setAttribute('data-desktop', desktop);
    s.hidden = true;
    const label = new El('span'); label.className = 'ad-slot__label';
    const box = new El('div'); box.className = 'ad-slot__box';
    s.children.push(label, box); label.parentNode = s; box.parentNode = s;
    const holder = new El('div'); holder.clientWidth = room; parent.appendChild(holder);
    holder.appendChild(s);
    s.box = box;
    return s;
  };
  const run = () => { vm.runInNewContext(SRC, { window, document, setTimeout: setTimeoutFake }, { filename: FILE }); };
  // what a network script does when it arrives: Adsterra's invoke.js reads atOptions, deletes it, and puts a frame beside itself
  const arrive = (script, { fill = true } = {}) => {
    if (script.parentNode !== head && script.parentNode !== body && script.attrs.id !== 'aclib' && !script.attrs.async) { script.saw = { ...window.atOptions }; delete window.atOptions; }
    if (fill && script.parentNode && script.parentNode !== head && script.parentNode !== body) {
      const container = script.parentNode.children.find((c) => /^container-/.test(c.id));
      (container || script.parentNode).appendChild(new El(container ? 'a' : 'iframe'));
    }
    if (script.onload) script.onload();
  };
  return { window, document, head, body, me, store, scripts, observed, slot, run, tick, fire, arrive, state, El, timers };
}
const srcs = (b) => b.scripts.map((s) => s.src);

test('nothing of a network is requested before the reader accepted: no choice yet, or "rejected"', () => {
  for (const stored of [{}, { [CONSENT_KEY]: 'rejected' }, { [CONSENT_KEY]: 'yes' }, { 'another-key': 'accepted' }]) {
    const b = browser({ stored, attrs: { 'data-auto-popunder': `adsterra:popunder:pop.example.com:ab/cd/ef/${K1}.js`, 'data-auto-autotag': 'adcash:autotag:abc1defg23' } });
    const s1 = b.slot('postTop', { phone: AB(K1, '320x50') }), s2 = b.slot('postText', { phone: CB('1234567', '300x250') });
    b.run();
    b.tick(60000);
    assert.deepEqual(b.scripts, [], JSON.stringify(stored));
    assert.equal(b.window.atOptions, undefined);
    assert.equal(s1.hidden && s2.hidden, true, 'the slots stay hidden');
    assert.ok(s1.inPage && s2.inPage);
    assert.equal(b.observed.size, 0);
    assert.equal(b.head.children.length + b.body.children.filter((c) => c.tagName === 'SCRIPT').length, 0);
  }
});

test('accepted: every slot of the page loads at page load, in the order of the page, wherever it stands; none waits for the reader', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const s1 = b.slot('postTop', { phone: AB(K1, '320x50'), desktop: AB(K2, '728x90') });
  const s2 = b.slot('postText', { phone: AB(K2, '300x250') });
  const s3 = b.slot('postEnd', { phone: AB(K3, '300x250') });
  b.run();
  assert.deepEqual(srcs(b), [`https://${HOST}/${K1}/invoke.js`]);
  assert.deepEqual(JSON.parse(JSON.stringify(b.window.atOptions)), { key: K1, format: 'iframe', height: 50, width: 320, params: {} });
  const sc = b.scripts[0];
  assert.equal(sc.parentNode, s1.box, 'the script stands inside the slot, where the tag would be pasted');
  assert.equal(sc.type, undefined, 'the tag has no type');
  assert.deepEqual(sc.attrs, { 'data-cfasync': 'false' }, 'the one attribute the tag has');
  assert.equal(s1.hidden, false);
  assert.deepEqual([s1.box.style.width, s1.box.style.minHeight], ['320px', '50px'], 'the banner\'s own size is reserved, so the page moves once');
  assert.equal(s1.classList.contains('is-filled'), false, 'the label waits for the ad');
  for (const s of [s2, s3]) { assert.equal(s.hidden, true, 'hidden until its turn in the queue'); assert.equal(s.box.children.length, 0); assert.equal(s.className.includes('is-armed'), false); }
  assert.equal(b.observed.size, 0, 'nothing is watched: Adsterra asks that its codes are not loaded lazily');
  b.arrive(sc);
  b.tick(600);
  assert.ok(s1.classList.contains('is-filled'));
  assert.deepEqual(JSON.parse(JSON.stringify(sc.saw)), { key: K1, format: 'iframe', height: 50, width: 320, params: {} });
  // the reader has not moved: the second and the third load all the same, one after the other
  assert.equal(b.scripts.length, 2);
  assert.equal(b.scripts[1].parentNode, s2.box);
  b.arrive(b.scripts[1]);
  b.tick(100);
  assert.equal(b.scripts.length, 3);
  assert.equal(b.scripts[2].parentNode, s3.box);
  b.arrive(b.scripts[2]);
  b.tick(20000);
  for (const s of [s1, s2, s3]) assert.ok(s.inPage && !s.hidden && s.classList.contains('is-filled'));
  assert.doesNotMatch(fs.readFileSync(FILE, 'utf8'), /IntersectionObserver|is-armed|rootMargin/);
});

test('banners load strictly one after another: the next atOptions is set only after the previous script answered', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const s1 = b.slot('postTop', { phone: AB(K1, '320x50') }), s2 = b.slot('postText', { phone: AB(K2, '300x250') }), s3 = b.slot('postText', { phone: AB(K3, '300x250') });
  b.run();
  assert.equal(b.scripts.length, 1, 'the second waits for the first');
  assert.equal(b.window.atOptions.key, K1);
  assert.equal(b.observed.size, 0);
  b.tick(1000);
  assert.equal(b.scripts.length, 1);
  b.arrive(b.scripts[0]);
  assert.equal(b.scripts.length, 1, 'not in the same breath');
  b.tick(60);
  assert.equal(b.scripts.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(b.window.atOptions)), { key: K2, format: 'iframe', height: 250, width: 300, params: {} });
  assert.equal(b.scripts[1].parentNode, s2.box);
  b.arrive(b.scripts[1]);
  b.tick(60);
  assert.equal(b.scripts.length, 3);
  assert.equal(b.window.atOptions.key, K3);
  b.arrive(b.scripts[2]);
  assert.deepEqual(b.scripts.map((s) => s.saw.key), [K1, K2, K3], 'each script read its own options');
  b.tick(20000);
  for (const s of [s1, s2, s3]) assert.ok(s.inPage && s.classList.contains('is-filled'));
});

test('a slow Adsterra banner keeps its own options: other networks go on, the next Adsterra banner waits for its answer', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const s1 = b.slot('postTop', { phone: AB(K1, '320x50') }), s2 = b.slot('postText', { phone: AB(K2, '300x250') }), s3 = b.slot('postText', { phone: CB('1234567', '300x250') }), s4 = b.slot('postEnd', { phone: AB(K3, '300x250') });
  b.run();
  assert.equal(b.scripts.length, 1);
  b.tick(4100);
  assert.equal(b.scripts.length, 2, 'the silent one is passed after four seconds ...');
  assert.equal(b.scripts[1].attrs.id, 'aclib', '... by the other network');
  assert.equal(b.window.atOptions.key, K1, 'its options are untouched');
  b.tick(20000);
  assert.equal(s1.inPage, false, 'nothing came for the first: removed, no gap and no lonely label');
  assert.equal(b.window.atOptions.key, K1, 'and its script may still arrive');
  b.arrive(b.scripts[0], { fill: false });
  assert.equal(b.scripts[0].saw.key, K1);
  b.tick(60);
  assert.equal(b.window.atOptions.key, K2);
  b.scripts[2].onerror();
  assert.equal(s2.inPage, false, 'a script the browser could not load (an ad blocker): the slot goes at once');
  assert.equal(b.scripts.length, 4, 'and the next starts');
  b.arrive(b.scripts[3]);
  assert.equal(b.scripts[3].saw.key, K3);
  b.tick(20000);
  assert.equal(s3.inPage, false);
  assert.ok(s4.inPage && s4.classList.contains('is-filled'));
});

test('a slot that stays empty is removed; one that was filled late is kept', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const empty = b.slot('postTop', { phone: AB(K1, '320x50') }), late = b.slot('postEnd', { phone: AB(K2, '300x250') });
  b.run();
  b.arrive(b.scripts[0], { fill: false });
  b.tick(100);
  b.arrive(b.scripts[1], { fill: false });
  b.tick(5000);
  assert.ok(empty.inPage && late.inPage, 'still within the nine seconds');
  late.box.appendChild(new b.El('iframe'));
  b.tick(5000);
  assert.equal(empty.inPage, false);
  assert.ok(late.inPage && late.classList.contains('is-filled') && !late.classList.contains('is-loading'));
});

test('phone or desktop, never both: the screen decides which unit a slot runs', () => {
  for (const wide of [false, true]) {
    const b = browser({ stored: { [CONSENT_KEY]: 'accepted' }, wide, screen: wide ? 1280 : 390 });
    const both = b.slot('postTop', { phone: AB(K1, '320x50'), desktop: AB(K2, '728x90') });
    const side = b.slot('postSide', { desktop: AB(K3, '160x600') });
    b.run();
    b.arrive(b.scripts[0]); b.tick(100);
    for (const s of b.scripts.slice(1)) { b.arrive(s); b.tick(100); }
    assert.deepEqual(srcs(b), wide ? [`https://${HOST}/${K2}/invoke.js`, `https://${HOST}/${K3}/invoke.js`] : [`https://${HOST}/${K1}/invoke.js`]);
    assert.equal(both.box.style.width, wide ? '728px' : '320px');
    assert.equal(side.inPage, wide, 'a sidebar slot has nothing for phones: it is removed there');
    assert.equal(b.scripts.filter((s) => s.parentNode === both.box).length, 1);
  }
});

test('a fixed banner never overflows: 320 px fits a 320 px screen through the gutters; a desktop unit too wide for its column gives way to the phone unit', () => {
  const phone = browser({ stored: { [CONSENT_KEY]: 'accepted' }, screen: 320 });
  const a = phone.slot('postTop', { phone: AB(K1, '320x50'), room: 288 }), t = phone.slot('postText', { phone: AB(K2, '300x250'), room: 288 });
  phone.run();
  assert.ok(a.inPage && t.inPage);
  assert.equal(a.box.style.width, '320px');
  const tiny = browser({ stored: { [CONSENT_KEY]: 'accepted' }, screen: 280 });
  const gone = tiny.slot('postTop', { phone: AB(K1, '320x50'), room: 248 });
  tiny.run();
  assert.equal(gone.inPage, false, 'narrower than the banner: nothing rather than a sideways scroll');
  assert.deepEqual(tiny.scripts, []);
  const tablet = browser({ stored: { [CONSENT_KEY]: 'accepted' }, wide: true, screen: 820 });
  const narrowCol = tablet.slot('postText', { phone: AB(K1, '300x250'), desktop: AB(K2, '468x60'), room: 400 });
  const noPhone = tablet.slot('postSide', { desktop: AB(K3, '300x250'), room: 200 });
  tablet.run();
  assert.deepEqual(srcs(tablet), [`https://${HOST}/${K1}/invoke.js`]);
  assert.equal(narrowCol.box.style.width, '300px');
  assert.equal(noPhone.inPage, false);
});

test('Adsterra native banner: its script with async and data-cfasync, then its container; the same unit only once a page', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const n1 = b.slot('postEnd', { phone: AN(K1) }), n2 = b.slot('pageEnd', { phone: AN(K1) });
  b.run();
  const sc = b.scripts[0];
  assert.equal(sc.src, `https://native.example.com/${K1}/invoke.js`);
  assert.deepEqual(sc.attrs, { async: 'async', fetchpriority: 'high', 'data-cfasync': 'false' });
  assert.deepEqual(n1.box.children.map((c) => [c.tagName, c.id]), [['SCRIPT', ''], ['DIV', `container-${K1}`]]);
  assert.equal(b.window.atOptions, undefined, 'a native banner has no atOptions');
  assert.equal(n1.box.style.width, undefined, 'it takes the width of its column');
  b.arrive(sc);
  b.tick(100);
  assert.equal(n2.inPage, false, 'two containers with one id would break the page');
  assert.equal(b.scripts.length, 1);
  b.tick(20000);
  assert.ok(n1.inPage && n1.classList.contains('is-filled'));
});

test('Adcash banner: the library once, in the head, then aclib.runBanner with the zone and this slot', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const c1 = b.slot('postText', { phone: CB('1234567', '300x250') }), c2 = b.slot('postEnd', { phone: CB('7654321', '300x100') });
  b.run();
  assert.deepEqual(srcs(b), ['//acscdn.com/script/aclib.js']);
  const lib = b.scripts[0];
  assert.equal(lib.parentNode, b.head);
  assert.equal(lib.id, 'aclib');
  assert.deepEqual(lib.attrs, { id: 'aclib', type: 'text/javascript' }, 'the library line as Adcash gives it');
  const calls = [];
  b.window.aclib = { runBanner: (o) => { calls.push({ ...o }); b.document.getElementById(o.renderIn.slice(1)).appendChild(new b.El('iframe')); } };
  lib.onload();
  b.tick(100);
  assert.deepEqual(calls, [{ zoneId: '1234567', renderIn: '#ad-box-1' }, { zoneId: '7654321', renderIn: '#ad-box-2' }]);
  assert.equal(c1.box.id, 'ad-box-1');
  assert.equal(b.scripts.length, 1, 'the library is asked for once');
  b.tick(20000);
  assert.ok(c1.inPage && c2.inPage && c1.classList.contains('is-filled'));
  // the library never comes: the slots go
  const f = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const x = f.slot('postText', { phone: CB('1234567', '300x250') });
  f.run();
  f.scripts[0].onerror();
  assert.equal(x.inPage, false);
});

test('automatic formats: Popunder in the head, Social Bar at the end of the body, AutoTag through the library; all after Accept', () => {
  const attrs = { 'data-auto-popunder': `adsterra:popunder:pop.example.com:ab/cd/ef/${K1}.js`, 'data-auto-socialbar': `adsterra:socialbar:bar.example.com:12/34/56/${K2}.js`, 'data-auto-autotag': 'adcash:autotag:abc1defg23' };
  const b = browser({ attrs });
  b.slot('postTop', { phone: AB(K3, '320x50') });
  b.run();
  b.tick(5000);
  assert.deepEqual(b.scripts, [], 'nothing before Accept');
  b.store[CONSENT_KEY] = 'accepted';
  b.fire('mb:consent', { detail: 'accepted' });
  const pop = b.scripts.find((s) => /pop\.example/.test(s.src)), bar = b.scripts.find((s) => /bar\.example/.test(s.src)), lib = b.scripts.find((s) => s.id === 'aclib');
  assert.equal(pop.src, `https://pop.example.com/ab/cd/ef/${K1}.js`);
  assert.equal(pop.parentNode, b.head);
  assert.equal(bar.src, `https://bar.example.com/12/34/56/${K2}.js`);
  assert.equal(bar.parentNode, b.body);
  assert.equal(b.body.lastElementChild, bar);
  for (const s of [pop, bar]) { assert.equal(s.type, undefined); assert.deepEqual(s.attrs, { 'data-cfasync': 'false' }); }
  const calls = [];
  b.window.aclib = { runAutoTag: (o) => calls.push(['autotag', { ...o }]) };
  lib.onload();
  assert.deepEqual(calls, [['autotag', { zoneId: 'abc1defg23' }]]);
  assert.equal(b.scripts.filter((s) => /pop\.example|bar\.example/.test(s.src)).length, 2, 'one of each a page');

  const c = browser({ stored: { [CONSENT_KEY]: 'accepted' }, attrs: { 'data-auto-popunder': 'adcash:pop:7654321', 'data-auto-socialbar': 'adcash:inpagepush:7654322:3' } });
  c.run();
  const got = [];
  c.window.aclib = { runPop: (o) => got.push(['pop', { ...o }]), runInPagePush: (o) => got.push(['push', { ...o }]) };
  c.scripts[0].onload();
  assert.deepEqual(got, [['pop', { zoneId: '7654321' }], ['push', { zoneId: '7654322', maxAds: 3 }]]);
  assert.equal(c.scripts.length, 1);
});

test('what the page carries is checked again: a value that is not exactly a unit loads nothing', () => {
  const P = `${K1}/invoke.js`;
  const bad = [
    `adsterra:banner:evil.example/x:${P}:${K1}:300x250`, `adsterra:banner:EVIL.example:${P}:${K1}:300x250`, `adsterra:banner:127.0.0.1:${P}:${K1}:300x250`, `adsterra:banner:${HOST}:${P}:${K1.toUpperCase()}:300x250`,
    `adsterra:banner:${HOST}:${P}:${K1}:301x250`, `adsterra:banner:${HOST}:${P}:${K1}:300x100`, `adsterra:banner:${HOST}:${P}:${K1}:300x250:extra`, `adsterra:banner:${HOST}:${K1}:300x250`, `adsense:banner:${HOST}:${P}:${K1}:300x250`, 'javascript:alert(1)',
    `adsterra:banner:${HOST}:22/${K2}:${K1}:300x250`, `adsterra:banner:${HOST}:../${K1}:${K1}:300x250`, `adsterra:banner:${HOST}:22/${K1}?x=1:${K1}:300x250`, `adsterra:banner:${HOST}:22//${K1}:${K1}:300x250`, `adsterra:banner:${HOST}:a..b/${K1}:${K1}:300x250`,
    `adsterra:banner:${HOST}:22/${K1}/a/b/c/d:${K1}:300x250`, `adsterra:banner:${HOST}:Ab/${K1}:${K1}:300x250`, `adsterra:banner:${HOST}:${'a'.repeat(60)}/${'b'.repeat(60)}/${K1}:${K1}:300x250`,
    `adsterra:native:${HOST}:${P}:${K1}:300x250`, `adsterra:native:${HOST}:21/${K2}:${K1}`, 'adcash:banner:abc:300x250', 'adcash:banner:1234567:9x9', 'adcash:banner:1234567:320x50', `adsterra:popunder:${HOST}:ab/cd/ef/${K1}.js`, '', ':::::',
  ];
  for (const spec of bad) {
    const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
    const s = b.slot('postTop', { phone: spec });
    b.run();
    b.tick(20000);
    assert.deepEqual(b.scripts, [], spec);
    assert.equal(s.inPage, false, `${spec}: removed`);
    assert.equal(b.window.atOptions, undefined);
  }
  const autos = [
    ['data-auto-popunder', `adsterra:socialbar:pop.example.com:ab/cd/ef/${K1}.js`], ['data-auto-popunder', `adsterra:popunder:pop.example.com:../cd/ef/${K1}.js`], ['data-auto-popunder', `adsterra:popunder:pop.example.com:8080:ab/cd/ef/${K1}.js`],
    ['data-auto-socialbar', `adsterra:popunder:pop.example.com:ab/cd/ef/${K1}.js`], ['data-auto-autotag', 'adcash:autotag:ABC1DEFG23'], ['data-auto-autotag', 'adcash:pop:7654321'], ['data-auto-popunder', 'adcash:autotag:abc1defg23'],
    ['data-auto-socialbar', 'adcash:inpagepush:7654321:x'], ['data-auto-popunder', 'https://evil.example/x.js'], ['data-auto-popunder', `adsterra:popunder:pop.example.com:1/${K1}/x`], ['data-auto-socialbar', `adsterra:socialbar:bar.example.com:14/${K1}?a`], ['data-auto-socialbar', `adsterra:socialbar:bar.example.com:14/nokey`],
  ];
  for (const [k, v] of autos) {
    const b = browser({ stored: { [CONSENT_KEY]: 'accepted' }, attrs: { [k]: v } });
    b.run();
    b.tick(20000);
    assert.deepEqual(b.scripts, [], `${k}=${v}`);
  }
});

test('the site\'s cookie notice: Accept starts the ads on the page that is open; a later "no" stops every load that has not begun', () => {
  const b = browser();
  const s1 = b.slot('postTop', { phone: AB(K1, '320x50') }), s2 = b.slot('postText', { phone: AB(K2, '300x250') }), s3 = b.slot('postEnd', { phone: AB(K3, '300x250') });
  b.run();
  b.fire('mb:consent', { detail: 'accepted' });
  assert.deepEqual(b.scripts, [], 'the event alone is not enough: the stored choice must say accepted');
  b.store[CONSENT_KEY] = 'accepted';
  b.fire('mb:consent', { detail: 'accepted' });
  assert.equal(b.scripts.length, 1);
  b.store[CONSENT_KEY] = 'rejected';
  b.fire('mb:consent', { detail: 'rejected' });
  b.arrive(b.scripts[0]);
  b.tick(30000);
  assert.equal(b.scripts.length, 1, 'no new load after the reader said no');
  assert.equal(s2.box.children.length + s3.box.children.length, 0);
  // and the next page reads the stored choice
  const next = browser({ stored: { [CONSENT_KEY]: 'rejected' } });
  next.slot('postTop', { phone: AB(K1, '320x50') });
  next.run();
  next.tick(30000);
  assert.deepEqual(next.scripts, []);
  assert.ok(s1.inPage);
});

test('ads never start in a page that is only prerendered, or in a tab the reader has not opened', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' }, prerendering: true, attrs: { 'data-auto-autotag': 'adcash:autotag:abc1defg23' } });
  const s = b.slot('postTop', { phone: AB(K1, '320x50') });
  b.run();
  b.tick(60000);
  assert.deepEqual(b.scripts, [], 'prerendered by a hover: nothing');
  assert.equal(s.hidden, true);
  b.state.prerendering = false;
  b.fire('prerenderingchange');
  assert.equal(b.scripts.length, 2, 'opened: the first slot and the library start');

  const h = browser({ stored: { [CONSENT_KEY]: 'accepted' }, visibility: 'hidden' });
  h.slot('postTop', { phone: AB(K1, '320x50') });
  h.run();
  h.tick(60000);
  assert.deepEqual(h.scripts, []);
  h.fire('visibilitychange');
  assert.deepEqual(h.scripts, [], 'still hidden');
  h.state.visibility = 'visible';
  h.fire('visibilitychange');
  assert.equal(h.scripts.length, 1);
  h.fire('visibilitychange');
  assert.equal(h.scripts.length, 1, 'once');
});

test('after part of the page was swapped in place, new slots are picked up; before Accept they are not', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  b.slot('listTop', { phone: AB(K1, '320x50') });
  b.run();
  b.arrive(b.scripts[0]);
  b.tick(100);
  const fresh = b.slot('listEnd', { phone: AB(K2, '300x250') });
  b.fire('mb:content', { detail: {} });
  assert.equal(b.scripts.length, 2);
  b.fire('mb:content', {});
  assert.equal(b.scripts.length, 2, 'a slot is handled once');
  const off = browser();
  off.run();
  off.slot('listTop', { phone: AB(K1, '320x50') });
  off.fire('mb:content', {});
  assert.deepEqual(off.scripts, []);
});

test('the real tags: each unit is requested at exactly the address its dashboard gave, with the attributes the dashboard gives', () => {
  const R = { banner: '47d45d18625ad46ec8c6be073f68eeb2', native: '08f27b7926eb9d15b3bbf7f10b8051c3', bar: 'ece6a49dfc1438335764d75a9b67c3e1', pop: '43145ed464cbf26e18acc56c40cd5238' };
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' }, attrs: { 'data-auto-popunder': `adsterra:popunder:abscloud.org:1/${R.pop}`, 'data-auto-socialbar': `adsterra:socialbar:bauval.org:14/${R.bar}`, 'data-auto-autotag': 'adcash:autotag:a0wqptuneg' } });
  const top = b.slot('postTop', { phone: AB(R.banner, '320x50', 'bauval.org', `22/${R.banner}`) });
  const end = b.slot('postEnd', { phone: `adsterra:native:bauval.org:21/${R.native}:${R.native}` });
  const cash = b.slot('postText', { phone: CB('12594038', '300x100') });
  b.run();
  const by = (re) => b.scripts.find((s) => re.test(s.src));
  const banner = by(/\/22\//);
  assert.equal(banner.src, `https://bauval.org/22/${R.banner}`);
  assert.deepEqual(banner.attrs, { 'data-cfasync': 'false' });
  assert.equal(banner.parentNode, top.box);
  assert.deepEqual(JSON.parse(JSON.stringify(b.window.atOptions)), { key: R.banner, format: 'iframe', height: 50, width: 320, params: {} });
  assert.deepEqual(Object.keys(b.window.atOptions), ['key', 'format', 'height', 'width', 'params'], 'exactly the five fields, in the tag\'s order');
  assert.equal(by(/\/1\//).src, `https://abscloud.org/1/${R.pop}`);
  assert.equal(by(/\/1\//).parentNode, b.head);
  assert.equal(by(/\/14\//).src, `https://bauval.org/14/${R.bar}`);
  assert.equal(by(/\/14\//).parentNode, b.body);
  for (const s of [by(/\/1\//), by(/\/14\//)]) assert.deepEqual(s.attrs, { 'data-cfasync': 'false' });
  b.arrive(banner);
  b.tick(100);
  const native = by(/\/21\//);
  assert.equal(native.src, `https://bauval.org/21/${R.native}`);
  assert.deepEqual(native.attrs, { async: 'async', fetchpriority: 'high', 'data-cfasync': 'false' });
  assert.deepEqual(end.box.children.map((c) => [c.tagName, c.id]), [['SCRIPT', ''], ['DIV', `container-${R.native}`]]);
  b.arrive(native);
  b.tick(100);
  const calls = [];
  b.window.aclib = { runBanner: (o) => calls.push({ ...o }), runAutoTag: (o) => calls.push({ ...o }) };
  b.scripts.find((s) => s.id === 'aclib').onload();
  b.tick(100);
  assert.deepEqual(calls.map((c) => c.zoneId).sort(), ['12594038', 'a0wqptuneg']);
  assert.deepEqual([cash.box.style.width, cash.box.style.minHeight], ['300px', '100px'], 'Adcash\'s phone strip is 300x100');
});

test('the same Adsterra unit in several slots (one unit per size is all the network gives): each slot gets its own options and script, in turn', () => {
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  const unit = AB(K1, '300x250', 'bauval.org', `22/${K1}`);
  const slots = [b.slot('postText', { phone: unit }), b.slot('postText', { phone: unit }), b.slot('postText', { phone: unit }), b.slot('postEnd', { phone: unit })];
  b.run();
  for (let i = 0; i < slots.length; i++) {
    assert.equal(b.scripts.length, i + 1, `slot ${i + 1} starts only after slot ${i} answered`);
    const sc = b.scripts[i];
    assert.equal(sc.src, `https://bauval.org/22/${K1}`);
    assert.equal(sc.parentNode, slots[i].box, 'in its own slot');
    assert.equal(b.window.atOptions.key, K1, 'the options are set again for each one');
    b.arrive(sc);
    assert.equal(b.window.atOptions, undefined, 'the script took them');
    b.tick(60);
  }
  b.tick(20000);
  for (const sl of slots) assert.ok(sl.inPage && sl.classList.contains('is-filled') && sl.box.children.filter((c) => c.tagName === 'IFRAME').length === 1);
  assert.equal(b.scripts.length, 4);
});

/* ------------------------------------------------------------------ the notice this script shows on a site that has none */
const NOTICE = { 'data-consent-event': null, 'data-content-event': null, 'data-notice': '', 'data-cookie-href': '/legal/cookies/', 'data-privacy-href': '/legal/privacy/' };
const noticeOf = (b) => b.document.getElementById('ads-consent');
const textOf = (el) => [el.textContent, ...el.children.map((c) => (c.children ? textOf(c) : c.text || ''))].join('');

test('own notice: shown only when no choice is stored, with Decline, Accept and both policy links; nothing loads while it waits', () => {
  const b = browser({ attrs: NOTICE });
  const s = b.slot('postTop', { phone: AB(K1, '320x50') });
  b.run();
  assert.equal(noticeOf(b), null, 'not in the first second');
  b.tick(1300);
  const n = noticeOf(b);
  assert.ok(n && n.parentNode === b.body);
  assert.equal(n.attrs.role, 'region');
  assert.match(textOf(n), /advertis/i);
  assert.match(textOf(n), /If you decline, no advertising code is loaded/);
  const buttons = [], links = [];
  const walk = (el) => { for (const c of el.children) { if (!c.tagName) continue; if (c.tagName === 'BUTTON') buttons.push(c); if (c.tagName === 'A') links.push(c); walk(c); } };
  walk(n);
  assert.deepEqual(buttons.map((x) => [x.textContent, x.type]), [['Decline', 'button'], ['Accept', 'button']]);
  assert.deepEqual(links.map((x) => [x.textContent, x.attrs.href]), [['Cookie policy', '/legal/cookies/'], ['Privacy policy', '/legal/privacy/']]);
  b.tick(60000);
  assert.deepEqual(b.scripts, []);
  buttons[1].click();
  assert.equal(b.store[CONSENT_KEY], 'accepted');
  assert.equal(noticeOf(b), null);
  assert.equal(b.scripts.length, 1, 'Accept starts the ads on this page');
  assert.equal(s.hidden, false);
});

test('own notice: Decline is remembered and loads nothing; a stored choice shows no notice; the footer link opens it again', () => {
  const b = browser({ attrs: NOTICE });
  b.slot('postTop', { phone: AB(K1, '320x50') });
  const link = new b.El('button'); link.setAttribute('data-cookie-choices', ''); b.body.appendChild(link);
  b.run();
  b.tick(1300);
  const decline = noticeOf(b).children[0].children[2].children[0];
  assert.equal(decline.textContent, 'Decline');
  decline.click();
  assert.equal(b.store[CONSENT_KEY], 'rejected');
  assert.equal(noticeOf(b), null);
  b.tick(60000);
  assert.deepEqual(b.scripts, []);
  // "Cookie choices" in the footer: the choice is cleared and the notice comes back, with focus
  let prevented = false;
  b.fire('click', { target: link, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(CONSENT_KEY in b.store, false);
  assert.ok(noticeOf(b) && noticeOf(b).focused);
  b.fire('click', { target: link, preventDefault() {} });
  assert.equal(b.body.children.filter((c) => c.id === 'ads-consent').length, 1, 'one notice at a time');
  assert.equal(b.body.children[0].id, 'ads-consent', 'first in the page: a keyboard reaches Decline and Accept before the page\'s own links');
  noticeOf(b).children[0].children[2].children[1].click();
  assert.equal(b.scripts.length, 1);
  b.fire('click', { target: b.body, preventDefault() { throw new Error('a click elsewhere is left alone'); } });

  for (const choice of ['accepted', 'rejected']) {
    const again = browser({ attrs: NOTICE, stored: { [CONSENT_KEY]: choice } });
    again.run();
    again.tick(60000);
    assert.equal(noticeOf(again), null, `${choice}: no notice on the next page`);
  }
  const pre = browser({ attrs: NOTICE, prerendering: true });
  pre.run();
  pre.tick(60000);
  assert.equal(noticeOf(pre), null, 'no notice in a prerendered page');
  const mb = browser();
  mb.run();
  mb.tick(60000);
  assert.equal(noticeOf(mb), null, 'a site with its own notice gets none from this script');
});

test('own notice: with storage blocked the choice still holds for the page that is open', () => {
  const b = browser({ attrs: NOTICE, storageBlocked: true });
  b.slot('postTop', { phone: AB(K1, '320x50') });
  b.run();
  b.tick(1300);
  noticeOf(b).children[0].children[2].children[1].click();
  assert.equal(b.scripts.length, 1);
});

test('the script itself: no HTML strings, no document.write, no eval, no frame of ours, one global flag', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|createElement\('iframe'\)|srcdoc/);
  assert.doesNotMatch(code, /http:\/\//);
  assert.deepEqual(code.match(/'(?:https:)?\/\/[^']*'/g), ["'//acscdn.com/script/aclib.js'", "'https://'", "'https://'", "'https://'"], 'the only addresses: Adcash\'s library, and https://HOST/PATH built from the checked fields');
  assert.doesNotMatch(code, /\/\*/, 'no slash-star outside the comments (the Wildlife build strips comments by line)');
  const b = browser({ stored: { [CONSENT_KEY]: 'accepted' } });
  b.slot('postTop', { phone: AB(K1, '320x50') });
  b.run();
  b.run();
  assert.equal(b.scripts.length, 1, 'loaded twice by mistake, it runs once');
  const none = browser();
  none.document.currentScript = null;
  none.run();
  assert.equal(none.window.__adsManager, undefined);
});

/* ------------------------------------------------------------------ another platform's tag */
const pack = (parts) => Buffer.from(JSON.stringify(parts)).toString('base64url');
const OTHER = (parts, size = '300x250') => `other:${size ? 'banner' : 'native'}:${size}:${pack(parts)}`;
const PROVIDER = [{ el: 'script', src: 'https://a.example.net/ad-provider.js', attrs: { async: '' } }, { el: 'ins', attrs: { class: 'eas6a', 'data-zoneid': '5000000' } }, { el: 'push', list: 'AdProvider', value: { serve: {} } }];
const YES = { [CONSENT_KEY]: 'accepted' };

test('another platform: nothing before Accept; then its script, its box and its queue line, in its own order', () => {
  const before = browser();
  before.slot('postEnd', { phone: OTHER(PROVIDER) });
  before.run(); before.tick(20000);
  assert.equal(before.scripts.length, 0);
  assert.equal(before.window.AdProvider, undefined);

  const b = browser({ stored: YES });
  const s = b.slot('postEnd', { phone: OTHER(PROVIDER) });
  b.run();
  assert.deepEqual(srcs(b), ['https://a.example.net/ad-provider.js']);
  assert.deepEqual(s.box.children.map((c) => c.tagName), ['SCRIPT', 'INS']);
  assert.equal(s.box.children[1].getAttribute('data-zoneid'), '5000000');
  assert.equal(JSON.stringify(b.window.AdProvider), '[{"serve":{}}]');
  b.scripts[0].onload();
  b.tick(1000);
  assert.equal(s.classList.contains('is-filled'), false, 'its own empty box is not an ad');
  s.box.children[1].appendChild(new b.El('iframe'));
  b.tick(1000);
  assert.equal(s.classList.contains('is-filled'), true);
});

test('another platform: an unfilled box goes away, a frame counts once it has loaded, a failed script removes the slot', () => {
  const b = browser({ stored: YES });
  const s = b.slot('postEnd', { phone: OTHER(PROVIDER) });
  b.run(); b.scripts[0].onload(); b.tick(12000);
  assert.equal(s.parentNode, null);

  const f = browser({ stored: YES });
  const fs1 = f.slot('postEnd', { phone: OTHER([{ el: 'iframe', src: 'https://ads.example.net/1?size=300x250', attrs: {} }]) });
  f.run();
  const frame = fs1.box.children[0];
  assert.deepEqual([frame.tagName, frame.src, frame.getAttribute('title')], ['IFRAME', 'https://ads.example.net/1?size=300x250', 'Advertisement']);
  frame.onload(); f.tick(1000);
  assert.equal(fs1.classList.contains('is-filled'), true);

  const e = browser({ stored: YES });
  const s2 = e.slot('postEnd', { phone: OTHER(PROVIDER) });
  e.run(); e.scripts[0].onerror();
  assert.equal(s2.parentNode, null);
});

test('another platform: a list the browser already owns is never written over, and a box with an id stands once', () => {
  const b = browser({ stored: YES });
  b.window.history = { length: 1 };
  b.slot('postEnd', { phone: OTHER([PROVIDER[0], { el: 'push', list: 'history', value: { a: 1 } }]) });
  b.run();
  assert.deepEqual(b.window.history, { length: 1 });

  const c = browser({ stored: YES });
  const boxed = OTHER([{ el: 'div', attrs: { id: 'zone-1' } }, { el: 'script', src: 'https://a.example.net/z.js', attrs: {} }]);
  const one = c.slot('postText', { phone: boxed }), two = c.slot('postText', { phone: boxed });
  c.run(); c.scripts[0].onload(); one.box.children[0].appendChild(new c.El('a')); c.tick(5000);
  assert.notEqual(one.parentNode, null);
  assert.equal(two.parentNode, null);
  assert.equal(c.scripts.length, 1);
});

test('another platform: a value that was tampered with loads nothing', () => {
  const S = PROVIDER[0];
  for (const spec of ['other:banner:300x250:%%%', 'other:banner:300x250:', `other:banner:301x250:${pack(PROVIDER)}`, `other:native:300x250:${pack(PROVIDER)}`, OTHER([]), OTHER({ el: 'script' }), OTHER([null]),
    OTHER([{ ...S, src: 'http://a.example.net/x.js' }]), OTHER([{ ...S, src: 'javascript:alert(1)' }]), OTHER([{ ...S, src: 'https://127.0.0.1/x.js' }]), OTHER([{ ...S, attrs: { onload: 'x' } }]), OTHER([{ ...S, attrs: { style: 'x' } }]),
    OTHER([{ el: 'iframe', src: 'https://a.example.net/', attrs: { srcdoc: 'x' } }]), OTHER([{ el: 'object', attrs: {} }]), OTHER([S, { el: 'push', list: '__proto__', value: {} }]), OTHER(Array(7).fill(S))]) {
    const b = browser({ stored: YES });
    const s = b.slot('postEnd', { phone: spec });
    b.run(); b.tick(20000);
    assert.equal(b.scripts.length, 0, spec.slice(0, 40));
    assert.equal(s.parentNode, null, spec.slice(0, 40));
  }
});

test('another platform: its page-wide tag runs once, at the end of the page', () => {
  const b = browser({ stored: YES, attrs: { 'data-auto-other': `other:page::${pack([{ el: 'script', src: 'https://b.example.net/tag.min.js', attrs: { 'data-zone': '9999999' } }])}` } });
  b.run();
  assert.deepEqual(srcs(b), ['https://b.example.net/tag.min.js']);
  assert.equal(b.scripts[0].parentNode, b.body);
  assert.equal(b.scripts[0].getAttribute('data-zone'), '9999999');
});

/* ------------------------------------------------------------------ beside the text */
// a page with the text and a side column; `side` says whether the column stands beside it (large displays) or under it (phones)
function withColumn({ side, textHeight, modules, wide = side }) {
  const b = browser({ stored: YES, wide, screen: side ? 1440 : 390 });
  const text = new b.El('div'); text.id = 'text'; text.rect = { left: 0, right: side ? 700 : 390, height: textHeight }; b.body.appendChild(text);
  const col = new b.El('aside'); col.setAttribute('data-ads-column', '#text'); col.setAttribute('data-ads-items', '[data-mod]');
  col.rect = { left: side ? 740 : 0, right: side ? 1060 : 390, height: 0 }; b.body.appendChild(col);
  for (const h of modules) { const m = new b.El('section'); m.setAttribute('data-mod', ''); m.tall = h; col.appendChild(m); }
  const slot = (name, o) => { const s = b.slot(name, { ...o, room: side ? 320 : 358, parent: col }); s.classList.add('ad-slot--side'); s.tall = 290; return s; };
  return { b, slot };
}

test('beside the text on a large display: the desktop unit, only while the column has room next to the text', () => {
  const long = withColumn({ side: true, textHeight: 4000, modules: [300, 400, 500] });
  const s = long.slot('sideTop', { phone: AB(K1, '320x50'), desktop: AB(K2, '300x250') });
  long.b.run();
  assert.equal(s.hidden, false);
  assert.match(srcs(long.b)[0], new RegExp(K2));

  const short = withColumn({ side: true, textHeight: 1400, modules: [300, 400, 500] });
  const gone = short.slot('sideTop', { desktop: AB(K2, '300x250') });
  short.b.run(); short.b.tick(20000);
  assert.equal(short.b.scripts.length, 0, 'a short article gets no ad beside it');
  assert.equal(gone.parentNode, null);

  // room for one, not for two: the ad that is already there is counted
  const one = withColumn({ side: true, textHeight: 1750, modules: [300, 400, 500] });
  const a = one.slot('sideTop', { desktop: AB(K2, '300x250') }), z = one.slot('sideEnd', { desktop: AB(K3, '300x250') });
  one.b.run(); one.b.arrive(one.b.scripts[0]); one.b.tick(20000);
  assert.notEqual(a.parentNode, null);
  assert.equal(z.parentNode, null);
  assert.equal(one.b.scripts.length, 1);
});

test('the column under the text (phones, tablets): the phone unit, whatever the width of the screen says and however long the text is', () => {
  for (const wide of [false, true]) {
    const p = withColumn({ side: false, wide, textHeight: 500, modules: [300, 400] });
    const s = p.slot('sideMiddle', { phone: AB(K1, '300x250'), desktop: AB(K2, '160x600') });
    const none = p.slot('sideTop', { desktop: AB(K3, '300x250') });
    p.b.run();
    assert.equal(s.hidden, false);
    assert.match(srcs(p.b)[0], new RegExp(K1));
    assert.equal(none.parentNode, null, 'a spot that is only on for large displays');
  }
});

test('the column under the text: an ad less than half a screen below the one before it is left out, and nothing of it is loaded', () => {
  for (const [top, stays] of [[560, false], [900, true]]) {
    const p = withColumn({ side: false, textHeight: 500, modules: [300, 400] });
    p.b.window.innerHeight = 800;
    const a = p.slot('sideTop', { phone: AB(K1, '300x250') }), z = p.slot('sideMiddle', { phone: AB(K2, '300x250') });
    a.rect = { left: 0, right: 390, height: 290, top: 0, bottom: 290 }; z.rect = { left: 0, right: 390, height: 290, top, bottom: top + 290 };
    p.b.run(); p.b.arrive(p.b.scripts[0]); p.b.tick(1000);
    if (stays) p.b.arrive(p.b.scripts[1]);
    p.b.tick(20000);
    assert.notEqual(a.parentNode, null);
    assert.equal(z.parentNode !== null, stays, `${top - 290} px below`);
    assert.equal(p.b.scripts.length, stays ? 2 : 1);
  }
});
