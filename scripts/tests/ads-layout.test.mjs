// The automatic layout, the sidebar, the amounts, tags of other platforms and the site check lines (scripts/lib/ads-config.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AMOUNTS, OTHER_SIZES, PAGE_KINDS, PLACEMENTS, POOL_MAX, SIDE_ORDER, SIDE_PLACES, SIDE_SPOTS, SITE_PAGES, adsDefaults, checkAds, checkForSite, checkParts, checkPlatformName, checkUnit, checkVerify, inTextCount, layoutOf, parseOther, parseTag, parseVerify, unitFor, unitId } from '../lib/ads-config.mjs';
import { AB, AN, CB, OTHER, REAL, KEY } from './fixtures/ads-setting.mjs';

const EXO = `<script async type="application/javascript" src="https://a.magsrv.com/ad-provider.js"></script>`;
const withPool = (pool, change = {}) => { const s = { ...adsDefaults(), on: true, pool, ...change }; assert.deepEqual(checkAds(s).errors, {}); return s; };

test('the lists agree with each other: every place has a page kind, sizes some network has, and a spot of its own beside a post', () => {
  for (const [name, w] of Object.entries(PLACEMENTS)) {
    assert.ok(PAGE_KINDS.includes(w.page), name);
    for (const d of ['phone', 'desktop']) for (const size of w[d]) assert.ok(OTHER_SIZES.includes(size), `${name} ${size}`);
    for (const size of w.phone) assert.ok(size === '320x50' || parseInt(size, 10) <= 300, `${name}: ${size} is too wide for a phone`);
  }
  for (const a of Object.values(AMOUNTS)) for (const n of a.places) assert.ok(PLACEMENTS[n] && !PLACEMENTS[n].side, n);
  assert.deepEqual(SIDE_SPOTS.map((x) => PLACEMENTS[SIDE_PLACES[x]].side), SIDE_SPOTS);
  for (const d of ['phone', 'desktop']) assert.deepEqual([...SIDE_ORDER[d]].sort(), [...SIDE_SPOTS].sort());
  for (const size of PLACEMENTS.sideEnd.desktop) assert.ok(Number(size.split('x')[1]) <= 300, 'the ad that stays in view is never tall');
  assert.deepEqual(SITE_PAGES.wildlife, PAGE_KINDS.filter((k) => k !== 'papers'));
  assert.ok(!PAGE_KINDS.some((k) => /result/.test(k)), 'the exam results pages carry no ads');
});

test('defaults: automatic layout, balanced, two beside a post on a large display and one on a phone, everything off', () => {
  const d = adsDefaults();
  assert.equal(d.on, false); assert.equal(d.layout, 'auto'); assert.equal(d.amount, 'balanced');
  assert.deepEqual(d.side, { phone: ['middle'], desktop: ['top', 'end'] });
  assert.deepEqual([d.pool, d.verify], [[], []]);
  assert.equal(checkAds(d).ok, true);
});

test('automatic: each place takes the size it likes best of what the pool has; nothing fits, nothing is shown', () => {
  const s = withPool([AB(728, 90), AB(300, 250), AB(320, 50), AB(160, 600)]);
  assert.equal(unitId(unitFor(s, 'postTop', 'phone')), unitId(AB(320, 50)));
  assert.equal(unitId(unitFor(s, 'postTop', 'desktop')), unitId(AB(728, 90)));
  assert.equal(unitId(unitFor(s, 'postText', 'phone')), unitId(AB(300, 250)));
  assert.equal(unitId(unitFor(s, 'sideEnd', 'desktop')), unitId(AB(300, 250)), 'never the tall one where the ad stays in view');
  const strip = withPool([AB(728, 90)]);
  assert.equal(unitFor(strip, 'postText', 'phone'), null);
  assert.equal(unitFor(strip, 'postText', 'desktop'), null);
  assert.equal(unitFor(withPool([]), 'postTop', 'phone'), null);
});

test('automatic: two networks with the same size take turns down the page', () => {
  const s = withPool([AB(300, 250), CB(300, 250)]);
  const nets = [0, 1, 2, 3].map((i) => unitFor(s, 'postText', 'phone', i).network);
  assert.equal(new Set(nets).size, 2);
  for (let i = 1; i < nets.length; i++) assert.notEqual(nets[i], nets[i - 1]);
  const three = withPool([AB(300, 250), CB(300, 250), OTHER()]);
  assert.equal(new Set([0, 1, 2].map((i) => unitFor(three, 'postText', 'phone', i).network)).size, 3);
});

test('automatic: a native banner stands at the end of a page, once', () => {
  const s = withPool([AB(300, 250), AN]);
  for (const name of ['postEnd', 'listEnd', 'pageEnd', 'papersEnd', 'legalEnd', 'homeMid']) assert.equal(unitFor(s, name, 'phone').format, 'native', name);
  assert.equal(unitFor(s, 'homeMid', 'phone', 1).format, 'banner');
  assert.equal(unitFor(s, 'postText', 'phone').format, 'banner');
});

test('amounts: light leaves the strips out, and the count between the paragraphs grows with the words', () => {
  const pool = [AB(320, 50), AB(728, 90), AB(300, 250)];
  for (const name of ['postTop', 'homeTop', 'listTop', 'papersTop']) {
    assert.equal(unitFor(withPool(pool, { amount: 'light' }), name, 'phone'), null, name);
    assert.ok(unitFor(withPool(pool), name, 'phone'), name);
  }
  assert.deepEqual([300, 399, 400, 1400, 5000].map((w) => inTextCount(w, 'light')), [0, 0, 1, 2, 3]);
  assert.deepEqual([249, 250, 600, 1200, 2200, 9000].map((w) => inTextCount(w, 'balanced')), [0, 1, 2, 4, 5, 6]);
  assert.deepEqual([199, 200, 1000, 1500, 9000].map((w) => inTextCount(w, 'more')), [0, 1, 5, 6, 8]);
  for (const w of [0, 100, 300, 700, 1500, 4000, 20000]) assert.ok(inTextCount(w, 'light') <= inTextCount(w, 'balanced') && inTextCount(w, 'balanced') <= inTextCount(w, 'more'), String(w));
  const mids = (amount) => [0, 1, 2, 3].filter((i) => unitFor(withPool(pool, { amount }), 'homeMid', 'phone', i)).length;
  assert.deepEqual(['light', 'balanced', 'more'].map(mids), [1, 2, 3]);
});

test('sidebar: a spot shows an ad only when it is on for that kind of screen, in both layouts', () => {
  const pool = [AB(300, 250), AB(160, 600)];
  const s = withPool(pool, { side: { phone: ['low'], desktop: [] } });
  assert.ok(unitFor(s, 'sideLow', 'phone'));
  for (const name of Object.values(SIDE_PLACES)) assert.equal(unitFor(s, name, 'desktop'), null, name);
  const units = layoutOf(s);
  const manual = { ...s, layout: 'manual', units };
  assert.deepEqual(checkAds(manual).errors, {});
  assert.equal(unitFor(manual, 'sideTop', 'phone'), null);
  assert.ok(unitFor(manual, 'sideLow', 'phone'));
});

test('manual starts from the automatic layout: the same unit in every place', () => {
  const s = withPool([AB(320, 50), AB(728, 90), AB(300, 250), CB(300, 250), AN], { side: { phone: [...SIDE_SPOTS], desktop: [...SIDE_SPOTS] } });
  const manual = { ...s, layout: 'manual', units: layoutOf(s) };
  assert.deepEqual(checkAds(manual).errors, {});
  for (const name of Object.keys(PLACEMENTS)) for (const d of ['phone', 'desktop']) assert.equal(unitId(unitFor(manual, name, d)), unitId(unitFor(s, name, d)), `${name} ${d}`);
});

test('checkAds: the new parts, each with its own reason', () => {
  const errs = (change) => checkAds({ ...adsDefaults(), ...change }).errors;
  assert.ok(errs({ layout: 'free' }).layout);
  for (const amount of ['lots', 'toString', 3, null]) assert.ok(errs({ amount }).amount, String(amount));
  assert.match(errs({ pool: [AB(), AB()] })['pool.1'], /twice/);
  assert.ok(errs({ pool: [null] })['pool.0']);
  assert.ok(errs({ pool: {} }).pool);
  assert.ok(errs({ pool: Array.from({ length: POOL_MAX + 1 }, (_, i) => ({ ...CB(), zone: String(100000 + i) })) }).pool);
  assert.ok(errs({ side: { phone: ['top', 'top'], desktop: [] } })['side.phone']);
  assert.ok(errs({ side: { phone: [], desktop: ['left'] } })['side.desktop']);
  assert.ok(errs({ side: { phone: [] } })['side.desktop']);
  assert.ok(errs({ side: [] }).side);
  assert.ok(errs({ verify: [{ name: 'robots', content: 'noindex1' }] })['verify.0']);
  assert.match(errs({ verify: [{ name: 'monetag', content: 'abc12345' }, { name: 'monetag', content: 'abc12345' }] })['verify.1'], /twice/);
});

test('a website without past papers cannot turn them on or fill their places', () => {
  const s = adsDefaults();
  assert.deepEqual(checkForSite(s, 'wildlife'), {});
  s.pages.papers = true; s.units.papersEnd.phone = AB();
  assert.deepEqual(Object.keys(checkForSite(s, 'wildlife')).sort(), ['pages.papers', 'units.papersEnd.phone']);
  assert.deepEqual(checkForSite(s, 'mayobe'), {});
});

test('another platform: a script, its box and its queue line become parts, and the parts are good to store', () => {
  const r = parseOther(`<!-- zone 1 -->\n${EXO.replace(' type="application/javascript"', '')}\n<ins class="eas6a97888e2" data-zoneid="5000000"></ins>\n<script>(AdProvider = window.AdProvider || []).push({"serve": {}});</script>`);
  assert.equal(r.error, undefined);
  assert.deepEqual(r.parts, [
    { el: 'script', src: 'https://a.magsrv.com/ad-provider.js', attrs: { async: '' } },
    { el: 'ins', attrs: { class: 'eas6a97888e2', 'data-zoneid': '5000000' } },
    { el: 'push', list: 'AdProvider', value: { serve: {} } },
  ]);
  assert.equal(checkUnit({ network: 'other', format: 'banner', name: 'ExoClick', width: 300, height: 250, parts: r.parts }, 'postText', 'phone'), '');
  assert.equal(checkUnit({ network: 'other', format: 'native', name: 'ExoClick', parts: r.parts }, 'postEnd', 'phone'), '');
  assert.notEqual(checkUnit({ network: 'other', format: 'native', name: 'ExoClick', parts: r.parts }, 'postText', 'phone'), '');
});

test('another platform: the type its script line really carries is accepted, and only the two names of JavaScript', () => {
  assert.equal(parseOther(EXO).ok, true);
  assert.equal(parseOther(EXO.replace('application/javascript', 'module')).ok, false);
});

test('another platform: a frame in a box, with its size read from the tag', () => {
  const r = parseOther('<div id="frame" style="width: 300px; margin: auto"><iframe data-aa=\'2300000\' src=\'//ads.example.com/2300000?size=300x250\' style=\'border:0; width:300px; height:250px; overflow:hidden\'></iframe></div>');
  assert.equal(r.error, undefined);
  assert.deepEqual([r.width, r.height], [300, 250]);
  assert.deepEqual(r.parts.map((p) => p.el), ['div', 'iframe']);
  assert.equal(r.parts[1].src, 'https://ads.example.com/2300000?size=300x250');
  assert.ok(!JSON.stringify(r.parts).includes('style'));
});

test('another platform: the two loaders that only add one script line are read as that line', () => {
  const a = parseOther(`<script>(function(d,z,s){s.src='https://'+d+'/401/'+z;try{(document.body||document.documentElement).appendChild(s)}catch(e){}})('ads.example.net',8282828,document.createElement('script'))</script>`);
  assert.deepEqual(a.parts, [{ el: 'script', src: 'https://ads.example.net/401/8282828', attrs: {} }]);
  const b = parseOther(`<script>(function(s){s.dataset.zone='9999999',s.src='https://ads.example.net/tag.min.js'})([document.documentElement, document.body].filter(Boolean).pop().appendChild(document.createElement('script')))</script>`);
  assert.deepEqual(b.parts, [{ el: 'script', src: 'https://ads.example.net/tag.min.js', attrs: { 'data-zone': '9999999' } }]);
});

test('another platform: programs, handlers, odd addresses, Google and the two known networks are refused with a reason', () => {
  const bad = {
    program: '<script>alert(1)</script>',
    more: '<script>(A1b = window.A1b || []).push({"a": alert(1)})</script>',
    handler: '<iframe src="https://ads.example.com/1" onload="x()"></iframe>',
    srcdoc: '<iframe src="https://ads.example.com/1" srcdoc="x"></iframe>',
    http: '<script src="http://ads.example.com/a.js"></script>',
    ip: '<script src="https://127.0.0.1/a.js"></script>',
    user: '<script src="https://a@ads.example.com/a.js"></script>',
    up: '<script src="https://ads.example.com/../a.js"></script>',
    data: '<iframe src="data:text/html,x"></iframe>',
    js: '<iframe src="javascript:x"></iframe>',
    img: '<img src="https://ads.example.com/a.png">',
    text: 'hello', both: '<script src="https://ads.example.com/a.js">x</script>',
    unclosed: '<div id="a1"><script src="https://ads.example.com/a.js"></script>',
    boxOnly: '<div id="a1"></div>',
    google: '<ins class="adsbygoogle" data-ad-client="ca-pub-1"></ins><script>(adsbygoogle = window.adsbygoogle || []).push({});</script>',
    googleHost: '<script src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js"></script>',
    adcash: REAL.adcashBanner, adsterra: REAL.banner,
    ours: '<div data-ads-slot="x1"></div><script src="https://ads.example.com/a.js"></script>',
    long: `<script src="https://ads.example.com/${'a'.repeat(3000)}"></script>`,
  };
  for (const [name, t] of Object.entries(bad)) { const r = parseOther(t); assert.equal(r.ok, false, name); assert.ok(r.error && !/\bcode\b/i.test(r.error), name); }
});

test('another platform: what is stored is checked again, whatever the app sent', () => {
  const S = { el: 'script', src: 'https://ads.example.com/a.js', attrs: {} };
  assert.equal(checkParts([S]), '');
  for (const p of [[], null, [{ ...S, src: '//ads.example.com/a.js' }], [{ ...S, extra: 1 }], [{ el: 'script', attrs: {} }], [{ el: 'object', attrs: {} }], [{ ...S, attrs: { onload: 'x' } }], [{ ...S, attrs: { 'data-a': '<b>' } }], [{ ...S, attrs: { id: 5 } }],
    [{ el: 'constructor', attrs: {} }], [S, { el: 'push', list: 'dataLayer', value: {} }], [S, { el: 'push', list: 'adsbygoogle', value: {} }], [S, { el: 'push', list: 'Abc', value: { a: { b: { c: { d: 1 } } } } }], [S, { el: 'push', list: 'Abc', value: [1] }], Array(7).fill(S)]) assert.notEqual(checkParts(p), '', JSON.stringify(p));
  for (const n of ['Monetag', 'A-ADS', 'Media.net', 'Hilltop Ads']) assert.equal(checkPlatformName(n), '', n);
  for (const n of ['', 'x', 'Adsterra', 'ADCASH', 'Google AdSense', '<b>', ' Monetag', 'a'.repeat(31), null]) assert.notEqual(checkPlatformName(n), '', String(n));
});

test('site check lines: read from the meta line; names that mean something to a browser or a search engine are refused', () => {
  assert.deepEqual(parseVerify('<meta name="monetag" content="0a1b2c3d4e5f">').verify, { name: 'monetag', content: '0a1b2c3d4e5f' });
  assert.equal(parseVerify("<meta content='6a97888e-site-verification-1' name='6a97888e-site' />").ok, false, 'a name starts with a letter');
  for (const t of ['<meta name="robots" content="noindex1">', '<meta name="viewport" content="width1">', '<meta name="googlebot-news" content="noindex1">', '<meta name="referrer" content="unsafe-url1">', '<meta name="abc" content="onlywords">', '<meta http-equiv="refresh" content="0;url=1">', '<meta name="abc" content="a1b2c3" onload="x">', 'abc', '']) assert.equal(parseVerify(t).ok, false, t);
  assert.notEqual(checkVerify({ name: 'monetag', content: 'a1b2c3', more: 1 }), '');
});

test('the owner\'s real tags still read as they did', () => {
  assert.equal(parseTag(REAL.banner).tag.format, 'banner');
  assert.equal(parseTag(REAL.native).tag.format, 'native');
  assert.equal(parseTag(REAL.adcashBanner).tag.zone, '12594038');
  assert.equal(KEY.length, 32);
});
