// js/ads-video.js with a stand-in for the browser, the player and the network: when an advert may play before a video of the
// site's own, what is read from a VAST answer, what is reported, and that the reader's video always follows.
//   node --no-warnings --test scripts/tests/ads-video.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// the same test file serves both sites: Mayobe Bros keeps the script in js/, Wildlife Universe in src/js/
const FILE = [path.resolve(HERE, '..', '..', 'js', 'ads-video.js'), path.resolve(HERE, '..', '..', 'src', 'js', 'ads-video.js')].find((f) => fs.existsSync(f));
const SRC = fs.readFileSync(FILE, 'utf8');

const CONSENT = 'site-cookie-consent', VISIT = 'site-ad-video-visit', LAST = 'site-ad-video-last';
const TAG = 'https://youradexchange.com/video/select.php?r=12594734';
const NOW = Date.UTC(2026, 11, 24, 10, 0, 0);

/* ------------------------------------------------------------------ a very small XML reader, standing in for DOMParser */
function parseXml(text) {
  const mk = (nodeName, attrs = {}) => {
    const n = { nodeName, attrs, children: [], parentNode: null, text: '' };
    n.getAttribute = (k) => (k in attrs ? attrs[k] : null);
    n.getElementsByTagName = (name) => { const out = []; const walk = (x) => { for (const c of x.children) { if (c.nodeName === name) out.push(c); walk(c); } }; walk(n); return out; };
    Object.defineProperty(n, 'textContent', { get: () => n.text + n.children.map((c) => c.textContent).join('') });
    return n;
  };
  const docNode = mk('#document');
  const bad = () => { const d = mk('#document'); const e = mk('parsererror'); d.children.push(e); d.documentElement = e; return d; };
  const stack = [docNode];
  const re = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\/([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  let m, last = 0;
  const unesc = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
  while ((m = re.exec(text))) {
    if (m.index !== last) return bad();
    last = re.lastIndex;
    const top = stack[stack.length - 1];
    if (m[1] !== undefined) top.text += m[1];
    else if (m[2]) { if (stack.length < 2 || top.nodeName !== m[2]) return bad(); stack.pop(); }
    else if (m[3]) {
      const attrs = {};
      for (const a of m[4].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]] = unesc(a[2] ?? a[3]);
      const n = mk(m[3], attrs); n.parentNode = top; top.children.push(n);
      if (!m[5]) stack.push(n);
    } else if (m[6] !== undefined && m[6].trim()) { if (stack.length < 2) return bad(); top.text += unesc(m[6]); }
  }
  if (last !== text.length || stack.length !== 1 || docNode.children.length !== 1) return bad();
  docNode.documentElement = docNode.children[0];
  return docNode;
}

/* ------------------------------------------------------------------ VAST answers, written for these tests */
const media = (url, { w = 640, h = 360, type = 'video/mp4', delivery = 'progressive', bitrate = 800, api = '' } = {}) => `<MediaFile delivery="${delivery}" type="${type}" width="${w}" height="${h}" bitrate="${bitrate}"${api ? ` apiFramework="${api}"` : ''}><![CDATA[${url}]]></MediaFile>`;
const AD_FILE = 'https://cdn.adv.example/ad-640.mp4';
function inline({ files = media(AD_FILE), duration = '00:00:20', skip = '', extra = '', click = 'https://advertiser.example/landing?x=1&amp;y=2', version = '4.0', name = 'in' } = {}) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<VAST version="${version}">
  <Ad id="1"><InLine>
    <AdSystem>Test</AdSystem><AdTitle>An advert</AdTitle>
    <Error><![CDATA[https://t.example/${name}/error?c=[ERRORCODE]]]></Error>
    <Impression id="a"><![CDATA[https://t.example/${name}/imp?cb=[CACHEBUSTING]&ts=[TIMESTAMP]&u=[ASSETURI]]]></Impression>
    <Impression><![CDATA[https://t2.example/${name}/imp]]></Impression>
    <AdVerifications><Verification vendor="x"><JavaScriptResource apiFramework="omid"><![CDATA[https://verify.example/omid.js]]></JavaScriptResource></Verification></AdVerifications>
    <Creatives>
      <Creative><CompanionAds><Companion width="300" height="250"><StaticResource creativeType="image/png"><![CDATA[https://cdn.adv.example/c.png]]></StaticResource></Companion></CompanionAds></Creative>
      <Creative><Linear${skip ? ` skipoffset="${skip}"` : ''}>
        <Duration>${duration}</Duration>
        <TrackingEvents>
          ${['start', 'firstQuartile', 'midpoint', 'thirdQuartile', 'complete', 'skip', 'pause', 'resume', 'mute', 'unmute'].map((e) => `<Tracking event="${e}"><![CDATA[https://t.example/${name}/${e}?t=[ADPLAYHEAD]]]></Tracking>`).join('')}
        </TrackingEvents>
        <VideoClicks><ClickThrough><![CDATA[${click.replace(/&amp;/g, '&')}]]></ClickThrough><ClickTracking><![CDATA[https://t.example/${name}/click]]></ClickTracking></VideoClicks>
        <MediaFiles>${files}${extra}</MediaFiles>
      </Linear></Creative>
    </Creatives>
  </InLine></Ad>
</VAST>`;
}
const wrapper = (next, name) => `<VAST version="3.0"><Ad><Wrapper><AdSystem>W</AdSystem><VASTAdTagURI><![CDATA[${next}]]></VASTAdTagURI>
  <Error><![CDATA[https://t.example/${name}/error?c=[ERRORCODE]]]></Error><Impression><![CDATA[https://t.example/${name}/imp]]></Impression>
  <Creatives><Creative><Linear><TrackingEvents><Tracking event="start"><![CDATA[https://t.example/${name}/start]]></Tracking><Tracking event="complete"><![CDATA[https://t.example/${name}/complete]]></Tracking></TrackingEvents>
  <VideoClicks><ClickTracking><![CDATA[https://t.example/${name}/click]]></ClickTracking></VideoClicks></Linear></Creative></Creatives></Wrapper></Ad></VAST>`;
const EMPTY = '<VAST version="4.0"></VAST>';

/* ------------------------------------------------------------------ the browser */
function browser({ stored = { [CONSENT]: 'accepted' }, session = {}, attrs = {}, answers = {}, saveData = false, onLine = true, selector = '.video-figure video', canPlay = (t) => (t === 'video/mp4' || t === 'video/webm' ? 'maybe' : ''), width = 640, dpr = 1 } = {}) {
  let now = NOW;
  const timers = [];
  const fetches = [], pixels = [], opened = [];
  class Emitter {
    constructor() { this.listeners = {}; }
    addEventListener(t, f) { (this.listeners[t] = this.listeners[t] || []).push(f); }
    removeEventListener(t, f) { this.listeners[t] = (this.listeners[t] || []).filter((x) => x !== f); }
    emit(t, e = {}) { for (const f of [...(this.listeners[t] || [])]) f({ type: t, target: this, ...e }); }
  }
  class El extends Emitter {
    constructor(tag) { super(); this.tagName = String(tag).toUpperCase(); this.children = []; this.attrs = {}; this.parentNode = null; this.hidden = false; this.className = ''; this.textContent = ''; this.clientWidth = 0; this.classes = new Set(); }
    get classList() { const c = this.classes; return { add: (x) => c.add(x), remove: (x) => c.delete(x), contains: (x) => c.has(x) }; }
    setAttribute(k, v) { this.attrs[k] = String(v); }
    getAttribute(k) { return k in this.attrs ? this.attrs[k] : null; }
    hasAttribute(k) { return k in this.attrs; }
    removeAttribute(k) { delete this.attrs[k]; }
    appendChild(c) { c.parentNode = this; this.children.push(c); return c; }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); c.parentNode = null; return c; }
    click() { this.emit('click'); }
    canPlayType(t) { return canPlay(t); }
  }
  const captured = [];
  class Video extends El {
    constructor({ duration = 300, own = true, src = null, tracks = ['showing'] } = {}) {
      super('video');
      this.own = own; this.contentDuration = duration; this.duration = NaN; this.currentTime = 0; this.paused = true; this.muted = false; this.volume = 1; this.loop = false;
      this.playbackRate = 1; this.ended = false; this.seeking = false; this.autoplay = false; this.log = [];
      this.textTracks = tracks.map((mode) => ({ mode }));
      if (src) this.attrs.src = src;
      this.host = new El('div'); this.host.clientWidth = width; this.host.classes.add('plyr'); this.host.appendChild(this);
    }
    matches(sel) { assert.equal(sel, selector); return this.own; }
    closest(sel) { return sel === '.plyr' ? this.host : null; }
    load() { this.log.push(`load:${this.attrs.src ?? '(sources)'}`); this.currentTime = 0; this.duration = NaN; this.ended = false; this.paused = true; }
    play() { this.log.push('play'); this.paused = false; for (const f of captured) f({ type: 'play', target: this }); this.emit('play'); return this.playResult || Promise.resolve(); }
    pause() { if (this.paused) return; this.log.push('pause'); this.paused = true; this.emit('pause'); }
    // what a browser does once the file answers
    meta(d) { this.duration = d ?? this.contentDuration; this.emit('loadedmetadata'); this.emit('durationchange'); }
    at(t) { this.currentTime = t; if (t > 0 && !this.shown) { this.shown = true; this.emit('playing'); } this.emit('timeupdate'); }
    end() { this.currentTime = this.duration; this.ended = true; this.paused = true; this.emit('ended'); }
    get ui() { return this.host.children.find((c) => c.className === 'ad-video') || null; }
    part(cls) { return this.ui ? this.ui.children.find((c) => c.className === cls) : null; }
  }
  const me = new El('script');
  me.attrs = { 'data-consent-key': CONSENT, 'data-videos': selector, 'data-tag': 'adcash:vast:12594734', 'data-visit-key': VISIT, 'data-last-key': LAST, 'data-skip-after': '5', 'data-every-minutes': '10', 'data-per-visit': '3', 'data-min-seconds': '60', ...attrs };
  for (const k of Object.keys(me.attrs)) if (me.attrs[k] === null) delete me.attrs[k];
  const document = {
    currentScript: me,
    createElement: (t) => new El(t),
    addEventListener: (t, f, capture) => { assert.equal(t, 'play'); assert.equal(capture, true, 'media events are caught on their way down'); captured.push(f); },
  };
  const store = (o) => ({ getItem: (k) => (k in o ? o[k] : null), setItem: (k, v) => { o[k] = String(v); }, removeItem: (k) => { delete o[k]; } });
  const local = { ...stored }, sess = { ...session };
  class FakeDate extends Date { constructor(...a) { if (a.length) super(...a); else super(now); } static now() { return now; } }
  const pending = [];
  const window = {
    localStorage: store(local), sessionStorage: store(sess), Promise, AbortController, devicePixelRatio: dpr,
    navigator: { onLine, connection: { saveData } },
    DOMParser: class { parseFromString(text, type) { assert.equal(type, 'text/xml'); return parseXml(text); } },
    Image: class { set src(u) { pixels.push(u); } },
    open: (...a) => { opened.push(a); },
    fetch: (url, opts = {}) => {
      fetches.push({ url, credentials: opts.credentials });
      const list = answers[url];
      const a = Array.isArray(list) ? (list.length > 1 ? list.shift() : list[0]) : list;
      if (a === 'never' || a === undefined && false) return new Promise((_, reject) => { if (opts.signal) opts.signal.addEventListener('abort', () => reject(new Error('aborted'))); pending.push(reject); });
      if (a === 'cors') return opts.credentials === 'include' ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve({ ok: true, text: () => Promise.resolve(answers[`${url}#omit`]) });
      if (a === undefined || a === 'down') return Promise.reject(new TypeError('Failed to fetch'));
      if (typeof a === 'number') return Promise.resolve({ ok: false, status: a, text: () => Promise.resolve('') });
      return Promise.resolve({ ok: true, text: () => Promise.resolve(a) });
    },
  };
  const tick = (ms) => {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= end && !t.off).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.off = true; now = due.at; due.fn();
    }
    now = end;
  };
  const context = { window, document, setTimeout: (fn, ms) => { const t = { at: now + (ms || 0), fn, off: false }; timers.push(t); return t; }, clearTimeout: (t) => { if (t) t.off = true; }, Date: FakeDate };
  const run = () => vm.runInNewContext(SRC, context, { filename: FILE });
  // the reader presses play: the player calls play() on the element at once
  const press = (v) => v.play();
  const flush = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r)); };
  return { window, document, me, local, sess, fetches, pixels, opened, run, press, tick, flush, Video, El };
}
// the usual road to a playing advert: press, the video's length arrives, the tag answers, the advert's file answers
async function toAdvert(b, v, { adDuration = 20 } = {}) {
  b.press(v);
  v.meta();
  await b.flush();
  v.shown = false;
  v.meta(adDuration);
  v.at(0.1);
}
const px = (b, re) => b.pixels.filter((u) => re.test(u));

/* ------------------------------------------------------------------ when no advert plays */
test('nothing is fetched before the press, and nothing without the reader\'s Accept', async () => {
  for (const stored of [{}, { [CONSENT]: 'rejected' }, { [CONSENT]: 'yes' }]) {
    const b = browser({ stored, answers: { [TAG]: inline() } });
    const v = new b.Video();
    b.run();
    b.tick(60000);
    assert.deepEqual(b.fetches, [], 'the page is open, nobody pressed play');
    b.press(v); v.meta();
    await b.flush();
    assert.deepEqual(b.fetches, [], JSON.stringify(stored));
    assert.deepEqual(v.log, ['play'], 'the video simply plays');
    assert.equal(v.ui, null);
    assert.deepEqual([b.pixels, Object.keys(b.sess)], [[], []]);
  }
  const ok = browser({ answers: { [TAG]: inline() } });
  ok.run();
  ok.tick(60000);
  await ok.flush();
  assert.deepEqual(ok.fetches, [], 'accepted, but still nothing before a press');
});

test('no advert on a Save-Data connection, offline, on a video that is not the site\'s own file, a background film, or an autoplaying one', async () => {
  const cases = [
    [{ saveData: true }, {}], [{ onLine: false }, {}], [{}, { own: false }], [{}, { noPlyr: true }], [{}, { autoplay: true }],
    [{ attrs: { 'data-tag': 'adcash:vast:12' } }, {}], [{ attrs: { 'data-tag': 'https://evil.example/vast.xml' } }, {}], [{ attrs: { 'data-tag': 'adsterra:vast:evil.example:../x:0123456789abcdef0123456789abcdef' } }, {}],
    [{ attrs: { 'data-visit-key': null } }, {}], [{ attrs: { 'data-consent-key': null } }, {}],
  ];
  for (const [opts, vid] of cases) {
    const b = browser({ ...opts, answers: { [TAG]: inline() } });
    const v = new b.Video({ own: vid.own !== false });
    if (vid.noPlyr) v.attrs['data-no-plyr'] = '';
    if (vid.autoplay) v.autoplay = true;
    b.run();
    b.press(v); v.meta();
    await b.flush();
    assert.deepEqual(b.fetches, [], JSON.stringify([opts, vid]));
    assert.deepEqual(v.log, ['play']);
  }
});

test('a short video gets no advert; a video whose length never arrives plays after two seconds, with nothing fetched', async () => {
  const b = browser({ answers: { [TAG]: inline() } });
  const short = new b.Video({ duration: 45 });
  b.run();
  b.press(short);
  assert.deepEqual(short.log, ['play', 'pause'], 'held while its length is not known');
  assert.equal(short.part('ad-video__label').textContent, 'Advertisement');
  short.meta();
  await b.flush();
  assert.deepEqual(b.fetches, []);
  assert.deepEqual(short.log, ['play', 'pause', 'play'], 'shorter than 60 seconds: it plays, no request was made');
  assert.equal(short.ui, null);

  const c = browser({ answers: { [TAG]: inline() } });
  const slow = new c.Video();
  c.run();
  c.press(slow);
  c.tick(1900);
  assert.deepEqual(slow.log, ['play', 'pause']);
  c.tick(200);
  await c.flush();
  assert.deepEqual(slow.log, ['play', 'pause', 'play']);
  assert.deepEqual(c.fetches, []);
  slow.meta();
  await c.flush();
  assert.deepEqual(c.fetches, [], 'too late: the reader is watching');

  const d = browser({ attrs: { 'data-min-seconds': '0' }, answers: { [TAG]: inline() } });
  const any = new d.Video({ duration: 8 });
  d.run();
  d.press(any); any.meta();
  await d.flush();
  assert.equal(d.fetches.length, 1, 'with no least length set, any video may get one');
});

test('the limits: one advert a page, so many a visit, and time between two', async () => {
  const b = browser({ answers: { [TAG]: inline() } });
  const first = new b.Video(), second = new b.Video();
  b.run();
  await toAdvert(b, first);
  assert.equal(b.fetches.length, 1);
  assert.deepEqual([b.sess[VISIT], b.local[LAST]], ['1', String(NOW)], 'counted when the advert\'s first picture played');
  first.end();
  b.press(second); second.meta();
  await b.flush();
  assert.equal(b.fetches.length, 1, 'the second video of the page plays at once');
  assert.deepEqual(second.log, ['play']);

  // the first video decides even when it got none
  const c = browser({ answers: { [TAG]: inline() } });
  const tube = new c.Video({ own: true, duration: 20 }), long = new c.Video();
  c.run();
  c.press(tube); tube.meta();
  await c.flush();
  c.press(long); long.meta();
  await c.flush();
  assert.deepEqual(c.fetches, []);

  const table = [
    [{ session: { [VISIT]: '3' } }, 0, 'three this visit already'],
    [{ session: { [VISIT]: '2' } }, 1, 'two so far'],
    [{ stored: { [CONSENT]: 'accepted', [LAST]: String(NOW - 9 * 60000) } }, 0, 'nine minutes ago'],
    [{ stored: { [CONSENT]: 'accepted', [LAST]: String(NOW - 11 * 60000) } }, 1, 'eleven minutes ago'],
    [{ stored: { [CONSENT]: 'accepted', [LAST]: String(NOW - 60000) }, attrs: { 'data-every-minutes': '0' } }, 1, 'no time limit set'],
    [{ stored: { [CONSENT]: 'accepted', [LAST]: 'junk' } }, 1, 'a damaged value is no limit'],
    [{ session: { [VISIT]: '1' }, attrs: { 'data-per-visit': '1' } }, 0, 'one a visit'],
  ];
  for (const [opts, want, why] of table) {
    const x = browser({ ...opts, answers: { [TAG]: inline() } });
    const v = new x.Video();
    x.run();
    x.press(v); v.meta();
    await x.flush();
    assert.equal(x.fetches.length, want, why);
  }
  // storage that throws: neither the choice nor the limits can be known
  const blocked = browser({ answers: { [TAG]: inline() } });
  blocked.window.localStorage.getItem = () => { throw new Error('blocked'); };
  const v = new blocked.Video();
  blocked.run();
  blocked.press(v); v.meta();
  await blocked.flush();
  assert.deepEqual(blocked.fetches, []);
});

/* ------------------------------------------------------------------ the whole road */
test('press, advert, video: the same element plays both, and everything of the video is put back', async () => {
  const b = browser({ answers: { [TAG]: inline() } });
  const v = new b.Video({ tracks: ['showing', 'hidden'] });
  v.playbackRate = 1.5;
  b.run();
  b.press(v);
  assert.deepEqual(v.log, ['play', 'pause'], 'play() ran in the press, then the video waits');
  assert.deepEqual(b.fetches, [], 'its length first');
  b.press(v);
  assert.equal(v.paused, true, 'a second press does not start the video early');
  v.log.length = 0;
  v.meta();
  assert.deepEqual(b.fetches, [{ url: TAG, credentials: 'include' }], 'the tag, exactly, with the reader\'s cookies');
  await b.flush();
  assert.deepEqual(v.log, [`load:${AD_FILE}`, 'play'], 'the advert\'s file in the same element');
  assert.equal(v.attrs.src, AD_FILE);
  assert.deepEqual(v.textTracks.map((t) => t.mode), ['disabled', 'disabled'], 'the video\'s captions do not run over the advert');
  assert.equal(v.playbackRate, 1);
  assert.ok(v.host.classList.contains('has-advert'));
  assert.deepEqual(b.pixels, [], 'nothing is reported before the first picture');
  v.shown = false; v.meta(20); v.at(0.1);
  assert.equal(px(b, /\/in\/imp/).length, 2, 'every Impression');
  const imp = b.pixels.find((u) => u.startsWith('https://t.example/in/imp'));
  assert.match(imp, /^https:\/\/t\.example\/in\/imp\?cb=\d{8}&ts=2026-12-24T10%3A00%3A0\d\.\d{3}Z&u=https%3A%2F%2Fcdn\.adv\.example%2Fad-640\.mp4$/, 'the macros are filled in');
  assert.equal(px(b, /\/in\/start\?t=00%3A00%3A00\.100$/).length, 1);
  assert.equal(v.part('ad-video__label').textContent, 'Advertisement \u00b7 0:20');
  v.at(4.9);
  assert.equal(px(b, /firstQuartile/).length, 0);
  v.at(5.2); v.at(5.4);
  assert.equal(px(b, /firstQuartile/).length, 1, 'once');
  v.at(10.1); v.at(15.3);
  assert.deepEqual(['midpoint', 'thirdQuartile', 'complete'].map((e) => px(b, new RegExp(`/in/${e}`)).length), [1, 1, 0]);
  assert.equal(v.part('ad-video__label').textContent, 'Advertisement \u00b7 0:05');
  v.log.length = 0;
  v.end();
  assert.equal(px(b, /\/in\/complete/).length, 1);
  assert.deepEqual(v.log, ['load:(sources)', 'play'], 'the video starts by itself');
  assert.equal('src' in v.attrs, false, 'it had no address of its own: its <source> lines serve again');
  assert.deepEqual(v.textTracks.map((t) => t.mode), ['showing', 'hidden']);
  assert.equal(v.playbackRate, 1.5);
  assert.equal(v.currentTime, 0, 'from the beginning');
  assert.equal(v.ui, null);
  assert.equal(v.host.classList.contains('has-advert'), false);
  // afterwards the advert's listeners are gone: the video's own events report nothing
  const n = b.pixels.length;
  v.meta(); v.at(100); v.pause(); v.play(); v.end();
  assert.equal(b.pixels.length, n);
  assert.equal(b.fetches.length, 1);
  assert.doesNotMatch(b.pixels.join(' '), /verify\.example|c\.png/, 'verification scripts and companions are not touched');
});

test('a video that had its own address, loop and speed gets them back', async () => {
  const b = browser({ answers: { [TAG]: inline() } });
  const v = new b.Video({ src: '/assets/video/own-720.mp4' });
  v.loop = true; v.playbackRate = 0.75;
  b.run();
  await toAdvert(b, v);
  assert.deepEqual([v.attrs.src, v.loop, v.playbackRate], [AD_FILE, false, 1]);
  v.end();
  assert.deepEqual([v.attrs.src, v.loop, v.playbackRate], ['/assets/video/own-720.mp4', true, 0.75]);
  assert.deepEqual(v.log.slice(-2), ['load:/assets/video/own-720.mp4', 'play']);
});

test('the file: progressive MP4 or WebM the browser plays, nearest to the player, never above 1080p, never VPAID or a stream', async () => {
  const files = [
    media('https://cdn.adv.example/vpaid.js', { type: 'application/javascript', api: 'VPAID' }),
    media('https://cdn.adv.example/vpaid.mp4', { w: 640, api: 'VPAID' }),
    media('https://cdn.adv.example/hls.m3u8', { type: 'application/x-mpegURL', delivery: 'streaming' }),
    media('https://cdn.adv.example/stream.mp4', { w: 640, delivery: 'streaming' }),
    media('https://cdn.adv.example/4k.mp4', { w: 3840, h: 2160 }),
    media('https://cdn.adv.example/1080.mp4', { w: 1920, h: 1080, bitrate: 4000 }),
    media('https://cdn.adv.example/720.webm', { w: 1280, h: 720, type: 'video/webm', bitrate: 1500 }),
    media('https://cdn.adv.example/720.mp4', { w: 1280, h: 720, bitrate: 1500 }),
    media('https://cdn.adv.example/720-heavy.mp4', { w: 1280, h: 720, bitrate: 3000 }),
    media('https://cdn.adv.example/360.mp4', { w: 640, h: 360 }),
    media('http://cdn.adv.example/240.mp4', { w: 426, h: 240 }),
    media('javascript:alert(1)', { w: 640 }),
    media('https://cdn.adv.example/flash.flv', { type: 'video/x-flv' }),
  ].join('');
  const pick = async (opts) => {
    const b = browser({ ...opts, answers: { [TAG]: inline({ files }) } });
    const v = new b.Video();
    b.run();
    b.press(v); v.meta();
    await b.flush();
    return v.attrs.src;
  };
  assert.equal(await pick({ width: 640 }), 'https://cdn.adv.example/360.mp4');
  assert.equal(await pick({ width: 640, dpr: 2 }), 'https://cdn.adv.example/720.mp4', 'a dense screen takes the sharper file; MP4 before WebM, the lighter before the heavier');
  assert.equal(await pick({ width: 1200, dpr: 3 }), 'https://cdn.adv.example/1080.mp4', 'never above 1080p, whatever the screen');
  assert.equal(await pick({ width: 380 }), 'https://cdn.adv.example/240.mp4', 'an http address is asked for over https');
  assert.equal(await pick({ width: 1300, canPlay: (t) => (t === 'video/webm' ? 'probably' : '') }), 'https://cdn.adv.example/720.webm', 'only what this browser plays');
});

/* ------------------------------------------------------------------ what a tag can answer */
const outcome = async (answers, { attrs = {}, wait = 0 } = {}) => {
  const b = browser({ answers, attrs });
  const v = new b.Video();
  b.run();
  b.press(v); v.meta();
  await b.flush();
  if (wait) { b.tick(wait); await b.flush(); }
  return { b, v };
};
const playsContent = (v) => { assert.deepEqual(v.log.slice(-1), ['play']); assert.equal(v.paused, false); assert.equal(v.ui, null); assert.equal('src' in v.attrs, false, 'its address was never changed'); };

test('no advert: an empty answer, an answer without a linear advert, something that is not VAST, a refusal, a dead line', async () => {
  for (const [name, xml] of Object.entries({
    empty: EMPTY, noAd: '<VAST version="2.0"><Error><![CDATA[https://t.example/root/error?c=[ERRORCODE]]]></Error></VAST>', html: '<html><body>Not found</body></html>', broken: '<VAST version="4.0"><Ad><InLine>', text: 'ok',
    nonLinear: '<VAST version="3.0"><Ad><InLine><Creatives><Creative><NonLinearAds><NonLinear width="300" height="50"><StaticResource creativeType="image/png"><![CDATA[https://x.example/a.png]]></StaticResource></NonLinear></NonLinearAds></Creative></Creatives></InLine></Ad></VAST>',
    http500: 500, down: 'down',
  })) {
    const { b, v } = await outcome({ [TAG]: xml });
    playsContent(v);
    assert.deepEqual([b.sess[VISIT], b.local[LAST]], [undefined, undefined], `${name}: an advert that did not play is not counted`);
    assert.deepEqual(b.pixels, name === 'noAd' ? ['https://t.example/root/error?c=303'] : [], name);
  }
});

test('VPAID only, SIMID, and files nobody can play are refused with error 403; the video plays', async () => {
  const cases = {
    vpaid: inline({ files: media('https://cdn.adv.example/vpaid.js', { type: 'application/javascript', api: 'VPAID' }) }),
    vpaidMp4: inline({ files: media('https://cdn.adv.example/a.mp4', { api: 'VPAID' }) }),
    simid: inline({ extra: '<InteractiveCreativeFile type="text/html" apiFramework="SIMID" variableDuration="true"><![CDATA[https://cdn.adv.example/simid.html]]></InteractiveCreativeFile>' }),
    simidOnly: inline({ files: '', extra: '<InteractiveCreativeFile type="text/html" apiFramework="SIMID"><![CDATA[https://cdn.adv.example/simid.html]]></InteractiveCreativeFile>' }),
    stream: inline({ files: media('https://cdn.adv.example/a.m3u8', { type: 'application/x-mpegURL', delivery: 'streaming' }) }),
    tooBig: inline({ files: media('https://cdn.adv.example/4k.mp4', { w: 3840, h: 2160 }) }),
    flash: inline({ files: media('https://cdn.adv.example/a.flv', { type: 'video/x-flv' }) }),
    noUrl: inline({ files: media('', {}) }),
    script: inline({ files: media('javascript:alert(1)', {}) }),
  };
  for (const [name, xml] of Object.entries(cases)) {
    const { b, v } = await outcome({ [TAG]: xml });
    playsContent(v);
    assert.deepEqual(b.pixels, ['https://t.example/in/error?c=403'], name);
    assert.doesNotMatch(v.log.join(' '), /load:/, `${name}: nothing of it was loaded`);
  }
});

test('wrappers: followed up to five deep, trackers of every level are kept; a host that refuses cookies is asked again without', async () => {
  const W = (n) => `https://w${n}.example/vast?id=${n}`;
  const chain = { [TAG]: wrapper(W(1), 'w0'), [W(1)]: 'cors', [`${W(1)}#omit`]: wrapper(W(2), 'w1'), [W(2)]: wrapper(W(3), 'w2'), [W(3)]: wrapper(W(4), 'w3'), [W(4)]: wrapper(W(5), 'w4'), [W(5)]: inline() };
  const b = browser({ answers: chain });
  const v = new b.Video();
  b.run();
  await toAdvert(b, v);
  assert.deepEqual(b.fetches.map((f) => [f.url, f.credentials]), [[TAG, 'include'], [W(1), 'include'], [W(1), 'omit'], [W(2), 'include'], [W(3), 'include'], [W(4), 'include'], [W(5), 'include']]);
  assert.equal(v.attrs.src, AD_FILE);
  for (const lvl of ['w0', 'w1', 'w2', 'w3', 'w4', 'in']) {
    assert.equal(px(b, new RegExp(`/${lvl}/imp`)).length >= 1, true, `${lvl}: impression`);
    assert.equal(px(b, new RegExp(`/${lvl}/start`)).length, 1, `${lvl}: start`);
  }
  v.part('ad-video__visit').click();
  assert.equal(px(b, /\/click$/).length, 6, 'ClickTracking of every level');
  v.end();
  assert.equal(px(b, /\/complete/).length, 6);

  // one more wrapper than allowed: error 302 to every level seen, and the video plays
  const deep = { ...chain, [W(5)]: wrapper(W(6), 'w5'), [W(6)]: inline() };
  const r = await outcome(deep);
  playsContent(r.v);
  assert.equal(r.b.fetches.some((f) => f.url === W(6)), false, 'the sixth is never asked for');
  assert.deepEqual(r.b.pixels.sort(), ['w0', 'w1', 'w2', 'w3', 'w4', 'w5'].map((n) => `https://t.example/${n}/error?c=302`));

  // a wrapper that leads nowhere
  for (const [name, next, code] of [['empty', EMPTY, 303], ['dead', 'down', 301], ['notVast', '<html></html>', 100]]) {
    const e = await outcome({ [TAG]: wrapper(W(1), 'w0'), [W(1)]: next });
    playsContent(e.v);
    assert.deepEqual(e.b.pixels, [`https://t.example/w0/error?c=${code}`], name);
  }
  const bad = await outcome({ [TAG]: wrapper('javascript:alert(1)', 'w0') });
  playsContent(bad.v);
  assert.deepEqual(bad.b.pixels, ['https://t.example/w0/error?c=300']);
  assert.equal(bad.b.fetches.length, 1);
});

test('four seconds for the tag and all its wrappers, then the video; a late answer changes nothing', async () => {
  const b = browser({ answers: { [TAG]: 'never' } });
  const v = new b.Video();
  b.run();
  b.press(v); v.meta();
  await b.flush();
  b.tick(3900);
  await b.flush();
  assert.equal(v.paused, true, 'still within its time');
  b.tick(200);
  await b.flush();
  playsContent(v);

  const W1 = 'https://w1.example/vast';
  const c = browser({ answers: { [TAG]: wrapper(W1, 'w0'), [W1]: 'never' } });
  const u = new c.Video();
  c.run();
  c.press(u); u.meta();
  await c.flush();
  c.tick(4100);
  await c.flush();
  playsContent(u);
  assert.deepEqual(c.pixels, ['https://t.example/w0/error?c=301']);
  assert.deepEqual([c.sess[VISIT], c.local[LAST]], [undefined, undefined]);
});

test('the advert\'s file: eight seconds to its first picture, then the video (402); a file that fails (405); play() refused (405)', async () => {
  const slow = await outcome({ [TAG]: inline() });
  assert.equal(slow.v.attrs.src, AD_FILE);
  slow.b.tick(7900);
  assert.equal(slow.v.attrs.src, AD_FILE);
  slow.b.tick(200);
  assert.deepEqual(slow.b.pixels, ['https://t.example/in/error?c=402']);
  assert.deepEqual(slow.v.log.slice(-2), ['load:(sources)', 'play']);
  assert.equal(slow.v.ui, null);
  assert.equal(slow.b.sess[VISIT], undefined, 'never seen, never counted');

  const broken = await outcome({ [TAG]: inline() });
  broken.v.emit('error');
  assert.deepEqual(broken.b.pixels, ['https://t.example/in/error?c=405']);
  assert.deepEqual(broken.v.log.slice(-2), ['load:(sources)', 'play']);

  const mid = browser({ answers: { [TAG]: inline() } });
  const m = new mid.Video();
  mid.run();
  await toAdvert(mid, m);
  m.at(6);
  m.emit('error');
  assert.equal(px(mid, /error\?c=405$/).length, 1);
  assert.deepEqual(m.log.slice(-2), ['load:(sources)', 'play']);
  assert.equal(px(mid, /complete/).length, 0);

  const b = browser({ answers: { [TAG]: inline() } });
  const v = new b.Video();
  b.run();
  b.press(v); v.meta();
  v.playResult = Promise.reject(new Error('NotAllowedError'));
  await b.flush();
  v.playResult = null;
  await b.flush();
  assert.deepEqual(b.pixels, ['https://t.example/in/error?c=405']);
  assert.equal('src' in v.attrs, false);
});

/* ------------------------------------------------------------------ the advert's controls */
const skipState = async ({ duration, skip = '', after = '5', adDuration }) => {
  const b = browser({ attrs: { 'data-skip-after': after }, answers: { [TAG]: inline({ duration, skip }) } });
  const v = new b.Video();
  b.run();
  await toAdvert(b, v, { adDuration });
  return { b, v, skip: v.part('ad-video__skip'), wait: v.part('ad-video__wait'), live: v.part('ad-video__live') };
};

test('Skip advert: a real button, shown at the earlier of the tag\'s skipoffset and the site\'s setting, and always by 5 s in a long advert', async () => {
  const table = [
    [{ duration: '00:00:20', adDuration: 20, after: '5' }, 5, 'the site\'s setting'],
    [{ duration: '00:00:20', adDuration: 20, after: '10', skip: '00:00:03' }, 3, 'skipoffset as a time'],
    [{ duration: '00:00:20', adDuration: 20, after: '10', skip: '25%' }, 5, 'skipoffset as a share of the advert'],
    [{ duration: '00:00:20', adDuration: 20, after: '4', skip: '00:00:12' }, 4, 'the setting when it is earlier'],
    [{ duration: '00:00:45', adDuration: 45, after: '15' }, 5, 'longer than 31 s: by 5 s whatever is set'],
    [{ duration: '00:00:45', adDuration: 45, after: '15', skip: '00:00:10' }, 5, 'longer than 31 s: by 5 s whatever the tag says'],
    [{ duration: '00:00:31', adDuration: 31, after: '12' }, 12, 'exactly 31 s is not longer'],
    [{ duration: '00:00:30', adDuration: 30, after: '0' }, 0, 'at once when the setting is 0'],
    [{ duration: '00:00:20', adDuration: 20, after: '10', skip: 'soon' }, 10, 'a skipoffset we cannot read is left out'],
  ];
  for (const [opts, at, why] of table) {
    const s = await skipState(opts);
    assert.equal(s.skip.tagName, 'BUTTON');
    assert.equal(s.skip.type, 'button');
    assert.equal(s.skip.textContent, 'Skip advert');
    if (at > 0.1) {
      assert.equal(s.skip.hidden, true, why);
      s.v.at(Math.max(0.1, at - 0.6));
      assert.equal(s.skip.hidden, true, `${why}: not before ${at}`);
      assert.equal(s.wait.hidden, false);
      assert.match(s.wait.textContent, /^Skip in \d+$/);
    }
    s.v.at(at + 0.05);
    assert.equal(s.skip.hidden, false, `${why}: from ${at}`);
    assert.equal(s.wait.hidden, true);
    assert.equal(s.live.textContent, 'You can skip the advert now.', 'said to a screen reader');
    assert.equal(s.live.attrs['aria-live'], 'polite');
  }
  // an advert that ends before the skip moment never shows the button
  const short = await skipState({ duration: '00:00:10', adDuration: 10, after: '12' });
  short.v.at(9.9);
  assert.equal(short.skip.hidden, true);
  assert.equal(short.wait.hidden, true);

  const s = await skipState({ duration: '00:00:20', adDuration: 20 });
  s.v.at(6);
  s.v.log.length = 0;
  s.skip.click();
  assert.equal(px(s.b, /\/in\/skip\?t=00%3A00%3A06\.000$/).length, 1);
  assert.equal(px(s.b, /complete/).length, 0);
  assert.deepEqual(s.v.log, ['load:(sources)', 'play'], 'the video starts at once');
  assert.equal(s.v.ui, null);
});

test('during the advert: no jumping ahead, no faster playing; pause, resume and sound keep working and are reported', async () => {
  const b = browser({ answers: { [TAG]: inline({ duration: '00:00:30' }) } });
  const v = new b.Video();
  b.run();
  await toAdvert(b, v, { adDuration: 30 });
  v.at(4);
  v.seeking = true; v.currentTime = 25; v.emit('seeking');
  assert.equal(v.currentTime, 4, 'put back to where the reader had got to');
  v.currentTime = 2; v.emit('seeking');
  assert.equal(v.currentTime, 2, 'back is allowed');
  v.seeking = false;
  v.at(2.5); v.at(4.5);
  v.playbackRate = 2; v.emit('ratechange');
  assert.equal(v.playbackRate, 1);
  v.pause();
  assert.equal(px(b, /\/in\/pause/).length, 1);
  v.play();
  assert.equal(px(b, /\/in\/resume/).length, 1);
  assert.equal(v.paused, false, 'the advert goes on');
  v.muted = true; v.emit('volumechange'); v.emit('volumechange');
  v.muted = false; v.emit('volumechange');
  v.volume = 0; v.emit('volumechange');
  assert.deepEqual([px(b, /\/in\/mute/).length, px(b, /\/in\/unmute/).length], [2, 1]);
  assert.equal(px(b, /\/in\/start/).length, 1, 'start once');
});

test('Visit advertiser: a labelled link to the ClickThrough in a new tab; a press reports the click and pauses the advert', async () => {
  const b = browser({ answers: { [TAG]: inline() } });
  const v = new b.Video();
  b.run();
  await toAdvert(b, v);
  const link = v.part('ad-video__visit');
  assert.equal(link.tagName, 'A');
  assert.equal(link.textContent, 'Visit advertiser');
  assert.deepEqual(link.attrs, { target: '_blank', rel: 'noopener', href: 'https://advertiser.example/landing?x=1&y=2' });
  assert.equal(link.hidden, false);
  link.click();
  assert.deepEqual(px(b, /\/click$/), ['https://t.example/in/click']);
  assert.equal(v.paused, true);
  assert.equal(v.attrs.src, AD_FILE, 'the advert waits; the reader can come back to it');

  for (const click of ['', 'javascript:alert(1)', 'data:text/html,x']) {
    const c = browser({ answers: { [TAG]: inline({ click }) } });
    const u = new c.Video();
    c.run();
    await toAdvert(c, u);
    assert.equal(u.part('ad-video__visit').hidden, true, `no link for "${click}"`);
    assert.equal('href' in u.part('ad-video__visit').attrs, false);
  }
});

test('only Adcash\'s tag is built: an Adsterra spec (Adsterra has no VAST adverts) or any other loads nothing', async () => {
  const key = '0123456789abcdef0123456789abcdef';
  for (const spec of [`adsterra:vast:www.videosprofitnetwork.com:watch.xml:${key}`, 'adcash:vast:12594734:x', 'adcash:video:12594734', 'vast:12594734', '']) {
    const b = browser({ attrs: { 'data-tag': spec }, answers: { [TAG]: inline(), [`https://www.videosprofitnetwork.com/watch.xml?key=${key}`]: inline() } });
    const v = new b.Video();
    b.run();
    b.press(v); v.meta();
    await b.flush();
    assert.deepEqual(b.fetches, [], spec);
    assert.deepEqual(v.log, ['play'], 'the video simply plays');
  }
  const ok = browser({ attrs: { 'data-tag': 'adcash:vast:12594738' }, answers: { 'https://youradexchange.com/video/select.php?r=12594738': inline() } });
  const v = new ok.Video();
  ok.run();
  ok.press(v); v.meta();
  await ok.flush();
  assert.deepEqual(ok.fetches, [{ url: 'https://youradexchange.com/video/select.php?r=12594738', credentials: 'include' }]);
  assert.doesNotMatch(SRC, /adsterra:vast|\?key=/);
});

test('the script itself: one element, no markup strings, no scripts added, and calm wording', () => {
  const code = SRC.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(|new Function|createElement\('(?:script|iframe|audio|source)'\)|importScripts/);
  assert.equal(code.match(/createElement\('video'\)/g).length, 1, 'one more <video> is made only to ask what the browser can play; it is never put in the page');
  assert.match(code, /probe = doc\.createElement\('video'\)/);
  assert.doesNotMatch(code, /appendChild\(probe\)|probe\.src|probe\.play/);
  assert.doesNotMatch(code, /http:\/\/'/);
  const words = [...code.matchAll(/'([A-Z][^'\n]{3,})'/g)].map((m) => m[1]);
  assert.ok(words.includes('Skip advert') && words.includes('Visit advertiser') && words.includes('Advertisement'));
  for (const w of words) assert.doesNotMatch(w, /Sorry|Please|!|\bcode\b/i, w);
  const b = browser({ answers: { [TAG]: inline() } });
  b.run(); b.run();
  const none = browser();
  none.document.currentScript = null;
  none.run();
  assert.equal(none.window.__adsVideo, undefined);
});

test('an advert that stands still for eight seconds gives way to the video; one the reader paused does not', async () => {
  const b = browser({ answers: { [TAG]: inline() } });
  const v = new b.Video();
  b.run();
  await toAdvert(b, v);
  v.at(2);
  b.tick(5000);
  v.at(3);
  b.tick(7000);
  assert.equal(v.attrs.src, AD_FILE, 'a short wait is no stall');
  b.tick(3000);
  assert.ok(b.pixels.some((p) => /error\?c=402/.test(p)));
  playsContent(v);
  const c = browser({ answers: { [TAG]: inline() } });
  const w = new c.Video();
  c.run();
  await toAdvert(c, w);
  w.at(2);
  w.pause();
  c.tick(60000);
  assert.equal(w.attrs.src, AD_FILE);
});
