// The ads manager's rules: what a pasted network tag becomes (parseTag) and what may be stored (checkAds).
//   node --no-warnings --test scripts/tests/ads-config.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { AD_SIZES, PLACEMENTS, PAGE_KINDS, AUTO_SLOTS, MAX_TAG_LENGTH, adsDefaults, checkAds, checkUnit, checkAutoTag, checkHost, checkKey, checkPath, checkVideoTag, parseTag, VIDEO_LIMITS } from '../lib/ads-config.mjs';
import { REAL } from './fixtures/ads-setting.mjs';

const KEY = '0123456789abcdef0123456789abcdef';
const HOST = 'www.highperformanceformat.com';
const P = `${KEY}/invoke.js`; // the older documented script path; the dashboard now gives "22/<key>"
const banner = (w = 300, h = 250, key = KEY, host = HOST) => `<script type="text/javascript">
	atOptions = {
		'key' : '${key}',
		'format' : 'iframe',
		'height' : ${h},
		'width' : ${w},
		'params' : {}
	};
</script>
<script type="text/javascript" src="//${host}/${key}/invoke.js"></script>`;
const native = (key = KEY, host = 'pl123.effectivegatecpm.com') => `<script async="async" data-cfasync="false" src="//${host}/${key}/invoke.js"></script>\n<div id="container-${key}"></div>`;
const pop = (host = 'pl123.effectivegatecpm.com') => `<script type='text/javascript' src='//${host}/ab/cd/ef/${KEY}.js'></script>`;
const LIB = '<script id="aclib" type="text/javascript" src="//acscdn.com/script/aclib.js"></script>';

const good = (r, tag) => { assert.equal(r.ok, true, r.error); assert.deepEqual(r.tag, tag); };
const refused = (text, as) => { const r = parseTag(text, as); assert.equal(r.ok, false, `accepted: ${String(text).slice(0, 90)}`); assert.equal(typeof r.error, 'string'); assert.ok(r.error.length > 5); assert.equal('tag' in r, false); return r.error; };

test('the closed lists: each network\'s banner sizes, the places, the page kinds, the automatic formats', () => {
  assert.deepEqual(AD_SIZES, { adsterra: ['160x300', '160x600', '300x250', '320x50', '468x60', '728x90'], adcash: ['120x600', '160x600', '250x250', '300x100', '300x250', '336x280', '468x60', '728x90'] });
  const ALL = [...AD_SIZES.adsterra, ...AD_SIZES.adcash];
  assert.deepEqual(Object.keys(PLACEMENTS), ['postTop', 'postText', 'postEnd', 'sideTop', 'sideMiddle', 'sideLow', 'sideEnd', 'homeTop', 'homeMid', 'listTop', 'listEnd', 'pageEnd', 'papersTop', 'papersEnd', 'legalEnd']);
  assert.deepEqual(PAGE_KINDS, ['post', 'home', 'listing', 'page', 'papers', 'legal']);
  assert.deepEqual(Object.keys(AUTO_SLOTS), ['socialBar', 'popunder', 'autotag', 'other']);
  for (const [name, p] of Object.entries(PLACEMENTS)) {
    assert.ok(PAGE_KINDS.includes(p.page), name);
    for (const s of [...p.phone, ...p.desktop]) assert.ok(ALL.includes(s), `${name} ${s}`);
    for (const s of p.phone) assert.ok(Number(s.split('x')[0]) <= 300 || s === '320x50', `${name}: nothing wider than 300 px on a phone, except 320x50`);
  }
  assert.deepEqual(PLACEMENTS.postTop.phone, ['320x50', '300x100'], 'the phone strip: Adsterra 320x50 or Adcash 300x100');
  assert.ok(PLACEMENTS.postTop.desktop.includes('728x90'));
  assert.ok(PLACEMENTS.postText.phone.includes('300x250') && PLACEMENTS.postText.desktop.includes('300x250'));
});

test('the defaults: everything off, every placement listed, valid, no < or >, a fresh object each time', () => {
  const d = adsDefaults();
  assert.equal(d.on, false);
  assert.deepEqual(d.pages, { post: false, home: false, listing: false, page: false, papers: false, legal: false });
  assert.deepEqual(Object.keys(d.units), Object.keys(PLACEMENTS));
  for (const u of Object.values(d.units)) assert.deepEqual(u, { phone: null, desktop: null });
  assert.deepEqual(d.auto, { socialBar: { on: false, tag: null }, popunder: { on: false, tag: null }, autotag: { on: false, tag: null }, other: { on: false, tag: null } });
  assert.deepEqual(checkAds(d), { ok: true, errors: {} });
  assert.doesNotMatch(JSON.stringify(d), /[<>]/);
  assert.notEqual(adsDefaults(), d);
  d.units.postTop.phone = 1;
  assert.equal(adsDefaults().units.postTop.phone, null);
});

/* ------------------------------------------------------------------ parseTag: the shapes the networks hand out */
test('Adsterra banner: every size, with or without type attributes, // or https://', () => {
  for (const s of AD_SIZES.adsterra) {
    const [w, h] = s.split('x').map(Number);
    good(parseTag(banner(w, h)), { network: 'adsterra', format: 'banner', key: KEY, host: HOST, path: P, width: w, height: h });
  }
  good(parseTag(`<script>atOptions = { 'key' : '${KEY}', 'format' : 'iframe', 'height' : 250, 'width' : 300, 'params' : {} };</script><script src="//${HOST}/${KEY}/invoke.js"></script>`), { network: 'adsterra', format: 'banner', key: KEY, host: HOST, path: P, width: 300, height: 250 });
  good(parseTag(banner().replace(`"//${HOST}`, `"https://${HOST}`)), { network: 'adsterra', format: 'banner', key: KEY, host: HOST, path: P, width: 300, height: 250 });
  good(parseTag(`\n\n  ${banner(728, 90)}  \n`), { network: 'adsterra', format: 'banner', key: KEY, host: HOST, path: P, width: 728, height: 90 });
});

test('Adsterra native banner', () => {
  good(parseTag(native()), { network: 'adsterra', format: 'native', key: KEY, host: 'pl123.effectivegatecpm.com', path: P });
  assert.match(refused(native().replace(`container-${KEY}`, `container-${'f'.repeat(32)}`)), /same key as the container/);
  // the harmless attributes may be there or not; their values may not be anything else
  good(parseTag(native().replace(' data-cfasync="false"', '')), { network: 'adsterra', format: 'native', key: KEY, host: 'pl123.effectivegatecpm.com', path: P });
  good(parseTag(native().replace('async="async" ', 'async ')), { network: 'adsterra', format: 'native', key: KEY, host: 'pl123.effectivegatecpm.com', path: P });
  refused(native().replace('data-cfasync="false"', 'data-cfasync="true"'));
  refused(native().replace('async="async"', 'async="defer"'));
  refused(native().replace('async="async"', 'fetchpriority="low"'));
  refused(native().replace('async="async"', 'async="async" async'));
  refused(native().replace('<div id=', '<div onclick="x()" id='));
  refused(native().replace('></div>', '>hello</div>'));
});

test('Adsterra Popunder and Social Bar look the same: the caller says which', () => {
  good(parseTag(pop(), 'popunder'), { network: 'adsterra', format: 'popunder', host: 'pl123.effectivegatecpm.com', path: `ab/cd/ef/${KEY}.js` });
  good(parseTag(pop(), 'socialbar'), { network: 'adsterra', format: 'socialbar', host: 'pl123.effectivegatecpm.com', path: `ab/cd/ef/${KEY}.js` });
  assert.match(refused(pop()), /which one/);
  refused(pop(), 'banner');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/${KEY}.css'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/ab/cd/ef/notakey.js'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/1/${KEY}/more'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/a/b/c/d/e/${KEY}'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/AB/${KEY}'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/a%2f/${KEY}'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/ab/cd/ef/${KEY}.js?x=1'></script>`, 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/ab/../ef/${KEY}.js'></script>`, 'popunder');
});

test('Adcash: banner, AutoTag, pop and in-page push; bare call, in a script, with the library line, banner inside a div', () => {
  const b = { network: 'adcash', format: 'banner', zone: '1234567' };
  good(parseTag("aclib.runBanner({ zoneId: '1234567' })"), b);
  good(parseTag("aclib.runBanner({ zoneId: '1234567', renderIn: '#element' });"), b);
  good(parseTag('aclib.runBanner({ zoneId: 1234567 })'), b);
  good(parseTag(`<script type="text/javascript">\n    aclib.runBanner({\n        zoneId: '1234567',\n    });\n</script>`), b);
  good(parseTag(`<div>\n    <script type="text/javascript">\n        aclib.runBanner({\n            zoneId: '1234567',\n        });\n    </script>\n</div>`), b);
  good(parseTag(`${LIB}\n<script type="text/javascript">aclib.runAutoTag({ zoneId: 'abc1defg23' });</script>`), { network: 'adcash', format: 'autotag', zone: 'abc1defg23' });
  good(parseTag("aclib.runPop({ zoneId: '7654321' })"), { network: 'adcash', format: 'pop', zone: '7654321' });
  good(parseTag("aclib.runInPagePush({ zoneId: '7654321', maxAds: 2 })"), { network: 'adcash', format: 'inpagepush', zone: '7654321', maxAds: 2 });
  good(parseTag("aclib.runInPagePush({ zoneId: '7654321' })"), { network: 'adcash', format: 'inpagepush', zone: '7654321' });
  assert.match(refused(LIB), /only the Adcash library/);
  refused("aclib.runAutoTag({ zoneId: '1234567' })"); // an AutoTag zone is 10 letters and digits
  refused("aclib.runBanner({ zoneId: 'abc1defg23' })"); // a manual zone is numeric
  refused("aclib.runBanner({ zoneId: '123' })");
  refused("aclib.runBanner({ zoneId: '1234567', maxAds: 2 })");
  refused("aclib.runPop({ zoneId: '1234567', renderIn: '#x' })");
  refused("aclib.runInPagePush({ zoneId: '7654321', maxAds: 99 })");
  refused("aclib.runBanner({ zoneId: '1234567', renderIn: 'body' })");
  refused("aclib.runBanner({ zoneId: '1234567' }); alert(1)");
  refused("aclib.runBanner({ zoneId: '1234567', onClick: function(){} })");
  refused('aclib.runSomethingElse({ zoneId: 1234567 })');
  refused(`${LIB}${LIB}<script>aclib.runPop({ zoneId: '7654321' })</script>`);
  refused(`<script>aclib.runPop({ zoneId: '7654321' })</script>${LIB}`, undefined);
  refused(LIB.replace('acscdn.com', 'acscdn.com.evil.example') + "<script>aclib.runPop({ zoneId: '7654321' })</script>");
  refused(LIB.replace('script/aclib.js', 'script/other.js') + "<script>aclib.runPop({ zoneId: '7654321' })</script>");
  refused(`<div><script>aclib.runPop({ zoneId: '7654321' })</script></div>`);
  refused(`<script>aclib.runPop({ zoneId: '7654321' })</script><script>aclib.runPop({ zoneId: '7654322' })</script>`);
});

/* ------------------------------------------------------------------ parseTag: hostile and broken input */
test('nothing extra is ignored: other scripts, handlers, unknown attributes and stray text are refusals', () => {
  refused(`${banner()}<script>alert(1)</script>`);
  refused(`<script>alert(1)</script>${banner()}`);
  refused(`${banner()}<img src=x onerror=alert(1)>`);
  refused(`${banner()} hello`);
  refused(`hello ${banner()}`);
  refused(`<!-- x -->${banner()}`);
  refused(banner().replace('<script type="text/javascript" src=', '<script onload="alert(1)" src='));
  refused(banner().replace('<script type="text/javascript" src=', '<script type="text/javascript" integrity="x" src='));
  refused(banner().replace('<script type="text/javascript" src=', '<script type="module" src='));
  refused(banner().replace("'params' : {}", "'params' : {}, 'extra' : 1"));
  refused(banner().replace("'params' : {}", "'params' : { 'a' : 1 }"));
  refused(banner().replace("'format' : 'iframe'", "'format' : 'js'"));
  refused(banner().replace("'key' :", "'key' : 'x', 'key' :"));
  refused(banner().replace('atOptions = {', 'atOptions = {}; fetch("//evil.example"); x = {'));
  refused(banner().replace('};', '}; document.cookie;'));
  refused(banner().replace('atOptions', 'window.atOptions'));
  refused(banner().replace('</script>\n<script type="text/javascript" src', '</script>\n<script type="text/javascript" src="//a.example/x.js" src'));
  refused(pop().replace("src='//", "src='javascript:alert(1)//"), 'popunder');
  refused("<script src='javascript:alert(1)'></script>", 'popunder');
  refused("<script src='data:text/javascript,alert(1)'></script>", 'popunder');
  refused(`<script type='text/javascript' src='//pl123.effectivegatecpm.com/ab/cd/ef/${KEY}.js'>alert(1)</script>`, 'popunder');
  refused(`<iframe src="//${HOST}/${KEY}/invoke.js"></iframe>`);
  refused(`<a href="javascript:alert(1)">x</a>`);
  refused('');
  refused('   \n ');
  refused(null);
  refused(undefined);
  refused(42);
  refused({ toString: () => banner() });
  refused(['<script></script>']);
});

test('keys: exactly 32 lower-case hex characters, the same in the options and in the address', () => {
  refused(banner(300, 250, KEY.slice(1)));
  refused(banner(300, 250, `${KEY}0`));
  refused(banner(300, 250, KEY.toUpperCase()));
  refused(banner(300, 250, `${KEY.slice(0, 31)}g`));
  refused(banner().replace(`${HOST}/${KEY}`, `${HOST}/${'a'.repeat(32)}`));
  assert.match(refused(banner().replace(`${HOST}/${KEY}`, `${HOST}/22/${'a'.repeat(32)}`)), /same key as atOptions/);
  refused(banner().replace(`${KEY}/invoke.js`, `x${KEY}/invoke.js`));
  assert.equal(checkKey(KEY), '');
  for (const k of ['', KEY.slice(1), `${KEY}a`, KEY.toUpperCase(), 123, null, `${KEY}\n`]) assert.ok(checkKey(k), String(k));
});

test('sizes: only the six Adsterra offers (Adcash\'s own sizes are not Adsterra sizes)', () => {
  for (const [w, h] of [[300, 251], [970, 250], [0, 0], [320, 100], [250, 300], [1, 1], [300, 100], [336, 280], [250, 250], [120, 600]]) refused(banner(w, h));
  refused(banner().replace("'width' : 300", "'width' : '300'"));
  refused(banner().replace("'width' : 300", "'width' : 3e2"));
  refused(banner().replace("'width' : 300", "'width' : -300"));
});

test('hosts: lower-case DNS names over https only; no port, user, IP address, look-alike or odd form', () => {
  const bad = [
    'WWW.HighPerformanceFormat.com', '127.0.0.1', '192.168.1.10', '[::1]', '2130706433', 'localhost', 'example', 'evil.example:8080', 'user@evil.example', 'user:pass@evil.example',
    'evil.example.', '.evil.example', 'evil..example', '-evil.example', 'evil-.example', 'evil_x.example', 'xn--80ak6aa92e.com', 'www.xn--e1awd7f.com', 'еxample.com', 'exa\u200bmple.com',
    'example.c', 'example.123', `${'a'.repeat(64)}.com`, `${'a.'.repeat(130)}com`, 'evil.example/..', 'evil.example\\x', 'evil.example%2fx', 'a b.example',
  ];
  for (const h of bad) {
    assert.ok(checkHost(h), `checkHost accepted ${h}`);
    refused(banner(300, 250, KEY, h));
    refused(pop(h), 'popunder');
  }
  for (const h of ['www.highperformanceformat.com', 'effectivegatecpm.com', 'pl26839177.effectivegatecpm.com', 'a-b.c-d.example']) assert.equal(checkHost(h), '', h);
  for (const h of [null, undefined, 5, {}, ['a.example']]) assert.ok(checkHost(h));
  refused(banner().replace(`"//${HOST}`, `"http://${HOST}`));
  refused(banner().replace(`"//${HOST}`, `"ftp://${HOST}`));
  refused(banner().replace(`"//${HOST}`, `"/${HOST}`));
  refused(banner().replace(`"//${HOST}`, `"///${HOST}`));
  refused(banner().replace(`"//${HOST}`, `"//${HOST}:443`));
  refused(banner().replace('invoke.js"', 'invoke.js#x"'));
});

test('unicode look-alikes, control characters and over-long text are refused before anything is read', () => {
  refused(banner().replace('atOptions', 'atОptions')); // a Cyrillic O
  refused(banner().replace('script', 'scr\u0131pt'));
  refused(`${banner()}\u0000`);
  refused(`\ufeff${banner()}`);
  refused(banner().replace('invoke.js', 'invoke.js\u202e'));
  refused(`${banner()}${' '.repeat(MAX_TAG_LENGTH)}`);
  assert.match(refused('x'.repeat(MAX_TAG_LENGTH + 1)), /too long/);
  const t0 = Date.now();
  refused(`<script ${'a="b" '.repeat(300)}>`);
  refused(`atOptions = {${"'a' : 1, ".repeat(200)}`);
  assert.ok(Date.now() - t0 < 500, 'no slow matching on repeated input');
});

test('what parseTag returns can be stored as it is (a banner needs nothing more; an Adcash banner needs its size)', () => {
  const d = adsDefaults();
  d.units.postText = { phone: parseTag(banner()).tag, desktop: parseTag(banner()).tag };
  d.units.postEnd = { phone: parseTag(native()).tag, desktop: parseTag(native()).tag };
  d.auto.popunder = { on: true, tag: parseTag(pop(), 'popunder').tag };
  d.auto.socialBar = { on: true, tag: parseTag(pop(), 'socialbar').tag };
  d.auto.autotag = { on: true, tag: parseTag("aclib.runAutoTag({ zoneId: 'abc1defg23' })").tag };
  assert.deepEqual(checkAds(d), { ok: true, errors: {} });
  d.units.homeMid = { phone: parseTag("aclib.runBanner({ zoneId: '1234567' })").tag, desktop: null };
  assert.match(checkAds(d).errors['units.homeMid.phone'], /width/);
  d.units.homeMid.phone = { ...d.units.homeMid.phone, width: 300, height: 250 };
  assert.deepEqual(checkAds(d), { ok: true, errors: {} });
  assert.doesNotMatch(JSON.stringify(d), /[<>]/);
});

/* ------------------------------------------------------------------ checkAds */
const AB = (w = 300, h = 250) => ({ network: 'adsterra', format: 'banner', key: KEY, host: HOST, path: P, width: w, height: h });
const AN = { network: 'adsterra', format: 'native', key: KEY, host: HOST, path: P };
const CB = (w = 300, h = 250) => ({ network: 'adcash', format: 'banner', zone: '1234567', width: w, height: h });
const errorsOf = (change) => { const d = adsDefaults(); change(d); const r = checkAds(d); assert.equal(r.ok, Object.keys(r.errors).length === 0); return r.errors; };

test('checkAds: wrong types and unknown keys, each with its own reason', () => {
  for (const v of [null, undefined, 'x', 5, [], true]) assert.equal(checkAds(v).ok, false);
  assert.match(errorsOf((d) => { d.extra = 1; }).ads, /unknown field "extra"/);
  assert.match(errorsOf((d) => { delete d.pages; }).pages, /missing/);
  assert.match(errorsOf((d) => { d.on = 'true'; }).on, /true or false/);
  assert.match(errorsOf((d) => { d.on = 1; }).on, /true or false/);
  assert.match(errorsOf((d) => { d.pages.post = 'yes'; })['pages.post'], /true or false/);
  assert.match(errorsOf((d) => { delete d.pages.legal; })['pages.legal'], /missing/);
  assert.match(errorsOf((d) => { d.pages.search = true; }).pages, /unknown field "search"/);
  assert.match(errorsOf((d) => { d.pages = []; }).pages, /object/);
  assert.match(errorsOf((d) => { d.units.sidebar = { phone: null, desktop: null }; })['units.sidebar'], /unknown placement/);
  assert.match(errorsOf((d) => { d.units.__proto__ = { phone: null, desktop: null }; d.units.constructor = { phone: null, desktop: null }; })['units.constructor'], /unknown placement/);
  assert.match(errorsOf((d) => { d.units.postTop = null; })['units.postTop'], /object/);
  assert.match(errorsOf((d) => { d.units.postTop = { phone: null }; })['units.postTop.desktop'], /missing/);
  assert.match(errorsOf((d) => { d.units.postTop.tablet = null; })['units.postTop'], /unknown field "tablet"/);
  assert.match(errorsOf((d) => { d.units.postTop.phone = '<script>'; })['units.postTop.phone'], /object or null/);
  assert.match(errorsOf((d) => { d.auto.banner = { on: false, tag: null }; }).auto, /unknown field "banner"/);
  assert.match(errorsOf((d) => { delete d.auto.autotag; })['auto.autotag'], /missing/);
  assert.match(errorsOf((d) => { d.auto.popunder.on = 'on'; })['auto.popunder.on'], /true or false/);
  assert.match(errorsOf((d) => { d.auto.popunder.on = true; })['auto.popunder.tag'], /no tag/);
  assert.match(errorsOf((d) => { d.auto.popunder.html = '<script>'; })['auto.popunder'], /unknown field "html"/);
  const many = errorsOf((d) => { d.on = 2; d.pages.home = 0; d.units.postTop.phone = 7; });
  assert.deepEqual(Object.keys(many).sort(), ['on', 'pages.home', 'units.postTop.phone'], 'one reason per field, all at once');
});

test('checkAds: no < or > anywhere, and a missing placement is simply empty', () => {
  assert.match(errorsOf((d) => { d.units.postTop.desktop = { ...AB(728, 90), host: '<b>.example' }; }).ads, /< or >/);
  const d = adsDefaults();
  delete d.units.homeMid;
  assert.equal(checkAds(d).ok, true);
});

test('checkAds: a unit must be one of the three kinds, complete, with nothing added', () => {
  const at = (unit, place = 'postText', device = 'desktop') => errorsOf((d) => { d.units[place][device] = unit; })[`units.${place}.${device}`];
  assert.equal(at(AB()), undefined);
  assert.equal(at(CB()), undefined);
  assert.equal(at(AN, 'postEnd'), undefined);
  assert.match(at({ ...AB(), html: 'x' }), /unknown field "html"/);
  assert.match(at({ ...AB(), key: KEY.toUpperCase() }), /32 characters/);
  assert.match(at({ ...AB(), key: undefined }), /key/);
  assert.match(at({ ...AB(), host: '10.0.0.1' }), /domain name/);
  assert.match(at({ ...AB(), host: `${HOST}:8443` }), /domain name/);
  assert.match(at({ ...AB(), host: `https://${HOST}` }), /domain name/);
  assert.match(at({ ...AB(), width: '300' }), /whole numbers/);
  assert.match(at({ ...AB(), width: 301 }), /size must be one of/);
  assert.match(at({ network: 'adsterra', format: 'banner', key: KEY, host: HOST, path: P }), /"width" is missing/);
  assert.match(at({ network: 'adsterra', format: 'banner', key: KEY, host: HOST, width: 300, height: 250 }), /"path" is missing/);
  assert.match(at({ network: 'adsterra', format: 'native', key: KEY, host: HOST }, 'postEnd'), /"path" is missing/);
  assert.equal(at({ ...AB(), path: `22/${KEY}` }), undefined, 'the address the dashboard gives now');
  assert.match(at({ ...AB(), path: `22/${'a'.repeat(32)}` }), /same key as the unit/);
  assert.match(at({ ...AN, path: `21/${'a'.repeat(32)}` }, 'postEnd'), /same key as the unit/);
  assert.match(at({ ...AB(), path: `../${KEY}` }), /must not contain "\.\."/);
  assert.match(at({ ...AB(), path: `22/${KEY}?x=1` }), /lower-case letters, digits, dot and dash/);
  assert.match(at({ ...AB(), path: `/22/${KEY}` }), /lower-case letters/);
  assert.match(at({ ...AB(), path: `22//${KEY}` }), /lower-case letters/);
  assert.match(at({ ...AB(), path: `22/${KEY}/` }), /lower-case letters/);
  assert.match(at({ ...AB(), path: `a/b/c/d/e/${KEY}` }), /at most five parts/);
  assert.match(at({ ...AB(), path: `${'a'.repeat(60)}/${'b'.repeat(40)}/${KEY}` }), /1 to 120 characters/);
  assert.match(at({ ...AB(), path: 22 }), /must be text/);
  assert.match(at({ ...AB(), path: `22/${KEY}"onload="x` }), /lower-case letters/);
  assert.match(at({ ...AB(), path: `22/${KEY}#x` }), /lower-case letters/);
  assert.match(at({ ...AB(), path: `22/${KEY}\n` }), /lower-case letters/);
  assert.match(at({ ...AB(), path: `//evil.example/${KEY}` }), /lower-case letters/);
  assert.match(at({ ...AN, width: 300 }, 'postEnd'), /unknown field "width"/);
  assert.match(at({ ...CB(), zone: 1234567 }), /as text/);
  assert.match(at({ ...CB(), zone: 'abc' }), /4 to 12 digits/);
  assert.match(at({ ...CB(), key: KEY }), /unknown field "key"/);
  assert.match(at({ network: 'adsense', format: 'banner' }), /must be an Adsterra banner/);
  assert.match(at({ network: 'adsterra', format: 'popunder', host: HOST, path: `a/b/c/${KEY}.js` }), /must be an Adsterra banner/);
  assert.match(at([]), /object or null/);
  assert.match(at('adsterra:banner'), /object or null/);
});

test('checkAds: every placement takes only the sizes that fit it on that screen', () => {
  const at = (unit, place, device) => errorsOf((d) => { d.units[place][device] = unit; })[`units.${place}.${device}`];
  for (const [place, p] of Object.entries(PLACEMENTS)) {
    for (const device of ['phone', 'desktop']) {
      for (const net of ['adsterra', 'adcash']) {
        // every size of both networks is tried for both: a size fits when the network has it and the placement takes it on that screen
        for (const s of new Set([...AD_SIZES.adsterra, ...AD_SIZES.adcash])) {
          const [w, h] = s.split('x').map(Number);
          const ok = p[device].includes(s) && AD_SIZES[net].includes(s);
          assert.equal(at(net === 'adsterra' ? AB(w, h) : CB(w, h), place, device) === undefined, ok, `${place} ${device} ${s} ${net}`);
        }
      }
      assert.equal(at(AN, place, device) === undefined, p.native && p[device].length > 0, `${place} ${device} native`);
    }
  }
  // the owner's choices: a phone top strip is 320x50 from Adsterra or 300x100 from Adcash; in the text 336x280 only on a desktop
  assert.equal(at(CB(300, 100), 'postTop', 'phone'), undefined);
  assert.match(at(CB(320, 50), 'postTop', 'phone'), /size must be one of 120x600/);
  assert.match(at(CB(728, 90), 'postTop', 'phone'), /does not fit here; use 300x100$/);
  assert.match(at(AB(300, 100), 'postTop', 'phone'), /size must be one of 160x300/);
  assert.equal(at(CB(336, 280), 'postText', 'desktop'), undefined);
  assert.match(at(CB(336, 280), 'postText', 'phone'), /does not fit here/);
  assert.equal(at(CB(120, 600), 'sideTop', 'desktop'), undefined);
  assert.equal(at(CB(250, 250), 'postText', 'phone'), undefined);
  assert.match(at(AB(728, 90), 'postTop', 'phone'), /does not fit here; use 320x50$/);
  assert.match(at(AN, 'postTop', 'desktop'), /native banner does not fit/);
  assert.equal(checkUnit(AB(728, 90)), '', 'without a placement only the unit itself is checked');
  assert.match(checkUnit(AB(), 'nowhere', 'phone'), /unknown placement/);
  assert.match(checkUnit(AB(), 'postTop', 'tv'), /unknown screen/);
});

test('checkAds: each automatic format takes only its own kinds of tag', () => {
  const P = { network: 'adsterra', format: 'popunder', host: HOST, path: `ab/cd/ef/${KEY}.js` };
  const S = { ...P, format: 'socialbar' };
  const T = { network: 'adcash', format: 'autotag', zone: 'abc1defg23' };
  const at = (slot, tag) => errorsOf((d) => { d.auto[slot] = { on: true, tag }; })[`auto.${slot}.tag`];
  assert.equal(at('popunder', P), undefined);
  assert.equal(at('popunder', { network: 'adcash', format: 'pop', zone: '7654321' }), undefined);
  assert.equal(at('socialBar', S), undefined);
  assert.equal(at('socialBar', { network: 'adcash', format: 'inpagepush', zone: '7654321', maxAds: 2 }), undefined);
  assert.equal(at('autotag', T), undefined);
  assert.match(at('popunder', S), /this place takes/);
  assert.match(at('socialBar', P), /this place takes/);
  assert.match(at('autotag', P), /this place takes/);
  assert.match(at('popunder', T), /this place takes/);
  assert.match(at('popunder', AB()), /this place takes/);
  assert.match(at('popunder', { ...P, path: `../cd/ef/${KEY}.js` }), /must not contain/);
  assert.match(at('popunder', { ...P, path: `ab/cd/ef/${KEY}.js?x` }), /lower-case letters/);
  assert.match(at('popunder', { ...P, path: 'ab/cd/ef/nokey.js' }), /must end in the unit's 32-character key/);
  assert.equal(at('popunder', { ...P, path: `1/${KEY}` }), undefined, 'the address the dashboard gives now');
  assert.equal(at('socialBar', { ...S, path: `14/${KEY}` }), undefined);
  assert.match(at('popunder', { ...P, host: 'evil.example:1' }), /domain name/);
  assert.match(at('popunder', { ...P, extra: 1 }), /unknown field "extra"/);
  assert.match(at('autotag', { ...T, zone: 'ABC1DEFG23' }), /10 lower-case/);
  assert.match(at('autotag', { ...T, maxAds: 1 }), /unknown field "maxAds"/);
  assert.match(at('socialBar', { network: 'adcash', format: 'inpagepush', zone: '7654321', maxAds: 0 }), /1 to 20/);
  assert.match(at('popunder', { network: 'adcash', format: 'pop', zone: '7654321', maxAds: 2 }), /unknown field "maxAds"/);
  assert.match(at('popunder', 'x'), /object or null/);
  assert.match(checkAutoTag(P, 'sticky'), /unknown automatic format/);
});

/* ------------------------------------------------------------------ the owner's real tags, as the dashboards give them */
test('real Adsterra banner tags: read as given, with the address kept exactly', () => {
  good(parseTag(REAL.banner), { network: 'adsterra', format: 'banner', key: '47d45d18625ad46ec8c6be073f68eeb2', host: 'bauval.org', path: '22/47d45d18625ad46ec8c6be073f68eeb2', width: 320, height: 50 });
  for (const [key, w, h] of REAL.others) good(parseTag(REAL.bannerOf(key, w, h)), { network: 'adsterra', format: 'banner', key, host: 'bauval.org', path: `22/${key}`, width: w, height: h });
  good(parseTag(REAL.banner.replace(/\n/g, '\r\n')), parseTag(REAL.banner).tag);
  // the key in the options and the key in the address must be the same unit
  assert.match(refused(REAL.banner.replace('/22/47d45d18625ad46ec8c6be073f68eeb2', '/22/d4eff03597eb2e4279de5f2886ee53be')), /same key as atOptions/);
  refused(REAL.banner.replace('https://', 'http://'));
  refused(REAL.banner.replace('data-cfasync="false"', 'data-cfasync="false" onload="x()"'));
  refused(REAL.banner.replace('data-cfasync="false"', 'data-cfasync="false" integrity="sha256-x"'));
  refused(REAL.banner.replace('data-cfasync="false"', 'data-x="1"'));
  refused(REAL.banner.replace('data-cfasync="false"', 'defer'));
  refused(REAL.banner.replace("'params' : {}", "'params' : { 'x': 1 }"));
  refused(REAL.banner.replace("'params' : {}", "'params' : {},\n    'extra' : 1"));
  refused(REAL.banner.replace('/22/', '/22/../'));
  refused(REAL.banner.replace('bauval.org/22', 'bauval.org:8443/22'));
  refused(REAL.banner.replace('bauval.org/22', 'user@bauval.org/22'));
  refused(`${REAL.banner}\n<script>alert(1)</script>`);
  refused(`${REAL.banner}\n${REAL.socialBar}`);
});

test('real Adsterra native, Social Bar and Popunder tags', () => {
  good(parseTag(REAL.native), { network: 'adsterra', format: 'native', key: '08f27b7926eb9d15b3bbf7f10b8051c3', host: 'bauval.org', path: '21/08f27b7926eb9d15b3bbf7f10b8051c3' });
  assert.match(refused(REAL.native.replace('container-08f2', 'container-18f2')), /same key as the container/);
  refused(REAL.native.replace('fetchpriority="high"', 'fetchpriority="high" crossorigin'));
  good(parseTag(REAL.socialBar, 'socialbar'), { network: 'adsterra', format: 'socialbar', host: 'bauval.org', path: '14/ece6a49dfc1438335764d75a9b67c3e1' });
  good(parseTag(REAL.popunder, 'popunder'), { network: 'adsterra', format: 'popunder', host: 'abscloud.org', path: '1/43145ed464cbf26e18acc56c40cd5238' });
  good(parseTag(REAL.popunderOther, 'popunder'), { network: 'adsterra', format: 'popunder', host: 'abscloud.org', path: '1/2d649846ebbdf63c0097c69ef85a805b' });
  assert.match(refused(REAL.socialBar), /which one/);
  refused(REAL.socialBar.replace('></script>', '>x()</script>'), 'socialbar');
  refused(REAL.popunder.replace('/1/', '/1/X/'), 'popunder');
  refused(REAL.popunder.replace('5238"', '5238/x"'), 'popunder');
  refused(REAL.popunder.replace('5238"', '5238?z=1"'), 'popunder');
});

test('real Adcash tags: the banner in its div, the AutoTag, each alone or pasted together with the library line', () => {
  const banner = { network: 'adcash', format: 'banner', zone: '12594038' }, auto = { network: 'adcash', format: 'autotag', zone: 'a0wqptuneg' };
  good(parseTag(REAL.adcashBanner), banner);
  good(parseTag(REAL.adcashAutoTag), auto);
  good(parseTag(`${REAL.adcashLib}\n${REAL.adcashBanner}`), banner);
  good(parseTag(`${REAL.adcashLib}\n${REAL.adcashAutoTag}`), auto);
  good(parseTag(`${REAL.adcashLib}\r\n\r\n${REAL.adcashBanner.replace(/\n/g, '\r\n')}`), banner);
  assert.match(refused(`${REAL.adcashLib}\n${REAL.adcashBanner}\n${REAL.adcashAutoTag}`), /one Adcash zone at a time/);
  assert.match(refused(`${REAL.adcashBanner}\n${REAL.adcashBanner}`), /one Adcash zone at a time/);
  assert.match(refused(REAL.adcashLib), /only the Adcash library line/);
  refused(`${REAL.adcashBanner}\n${REAL.adcashLib}`);
  refused(REAL.adcashAutoTag.replace('<script type="text/javascript">', '<div>\n<script type="text/javascript">').replace('</script>', '</script>\n</div>'));
  refused(REAL.adcashBanner.replace('<div>', '<div onclick="x()">'));
  refused(REAL.adcashBanner.replace("zoneId: '12594038',", "zoneId: '12594038', onLoad: x,"));
  refused(REAL.adcashLib.replace('acscdn.com', 'acscdn.com.evil.example') + REAL.adcashAutoTag);
});

test('the real tags can be stored as parsed, and the same Adsterra unit may stand in several placements', () => {
  const d = adsDefaults();
  d.on = true;
  const b320 = parseTag(REAL.banner).tag, b300 = parseTag(REAL.bannerOf(...REAL.others[1])).tag, b728 = parseTag(REAL.bannerOf(...REAL.others[0])).tag, b160 = parseTag(REAL.bannerOf(...REAL.others[2])).tag;
  const nat = parseTag(REAL.native).tag;
  // Adsterra gives one unit per size and site: the same key serves every place that size fits
  d.units.postTop = { phone: b320, desktop: b728 };
  d.units.homeTop = { phone: b320, desktop: b728 };
  d.units.listTop = { phone: { ...b320 }, desktop: { ...b728 } };
  d.units.postText = { phone: b300, desktop: b300 };
  d.units.postEnd = { phone: b300, desktop: nat };
  d.units.homeMid = { phone: b300, desktop: b300 };
  d.units.listEnd = { phone: nat, desktop: nat };
  d.units.pageEnd = { phone: b300, desktop: b728 };
  d.units.sideTop = { phone: null, desktop: b160 };
  d.units.legalEnd = { phone: { ...parseTag(REAL.adcashBanner).tag, width: 300, height: 100 }, desktop: { ...parseTag(REAL.adcashBanner).tag, width: 336, height: 280 } };
  d.auto.socialBar = { on: true, tag: parseTag(REAL.socialBar, 'socialbar').tag };
  d.auto.popunder = { on: true, tag: parseTag(REAL.popunder, 'popunder').tag };
  d.auto.autotag = { on: true, tag: parseTag(REAL.adcashAutoTag).tag };
  assert.deepEqual(checkAds(d), { ok: true, errors: {} });
  assert.doesNotMatch(JSON.stringify(d), /[<>]/);
  assert.equal(checkAds(JSON.parse(JSON.stringify(d))).ok, true, 'and again after a trip through JSON');
});

test('checkPath: what a script path may be', () => {
  for (const ok of ['22/47d45d18625ad46ec8c6be073f68eeb2', `${KEY}/invoke.js`, `ab/cd/ef/${KEY}.js`, 'a', 'a-b.c/d']) assert.equal(checkPath(ok), '', ok);
  for (const bad of ['', '/', '/a', 'a/', 'a//b', '..', 'a/../b', 'a..b', './a', '.a', '-a', 'A/b', 'a b', 'a?b', 'a#b', 'a%2fb', 'a\\b', 'a:b', 'a/b/c/d/e/f', 'a'.repeat(65), `${'a'.repeat(60)}/${'b'.repeat(60)}`, 'a"b', "a'b", 'a<b', 'a\nb', null, 5, ['a']]) assert.ok(checkPath(bad), JSON.stringify(bad));
});

/* ------------------------------------------------------------------ video adverts (a VAST tag address) */
// the owner's real Adcash video addresses (Mayobe Bros, Wildlife Universe)
const VAST_CASH = 'https://youradexchange.com/video/select.php?r=12594734';
const VAST_CASH_2 = 'https://youradexchange.com/video/select.php?r=12594738';
// the shape once guessed for Adsterra; Adsterra's support, in writing: "We currently do not support VAST ads."
const VAST_STERRA = `https://www.videosprofitnetwork.com/watch.xml?key=${KEY}`;

test('video tag: only Adcash\'s address, https only, with its one parameter and nothing else', () => {
  good(parseTag(VAST_CASH), { network: 'adcash', format: 'vast', zone: '12594734' });
  good(parseTag(VAST_CASH_2), { network: 'adcash', format: 'vast', zone: '12594738' });
  good(parseTag(`  ${VAST_CASH}\n`), { network: 'adcash', format: 'vast', zone: '12594734' });
  assert.match(refused(VAST_CASH.replace('https:', 'http:')), /must start with https/);
  assert.match(refused(VAST_STERRA), /Adsterra has no video adverts/);
  for (const bad of [
    VAST_CASH.replace('?r=', '?zone='), VAST_CASH.replace('select.php', 'other.php'), `${VAST_CASH}&x=1`, `${VAST_CASH}#x`, VAST_CASH.replace('12594734', 'abc'), VAST_CASH.replace('12594734', '1'),
    VAST_CASH.replace('youradexchange.com', 'youradexchange.com:8443'), VAST_CASH.replace('youradexchange.com', 'user@youradexchange.com'), VAST_CASH.replace('youradexchange.com', 'youradexchange.com.evil.example'),
    VAST_CASH.replace('youradexchange.com', 'YOURADEXCHANGE.com'), VAST_CASH.replace('youradexchange.com', 'www.youradexchange.com'), VAST_CASH.replace('https://', '//'), VAST_CASH.replace('https://', 'javascript://'), VAST_CASH.replace('https://', 'data:text/xml,'),
    VAST_STERRA, VAST_STERRA.replace('?key=', '?r='), `https://bauval.org/22/${KEY}`, `https://evil.example/video/select.php?r=12594734`, `${VAST_CASH} ${VAST_CASH}`, `<script src="${VAST_CASH}"></script>`, `${VAST_CASH}\n<script>x()</script>`,
    'https://youradexchange.com/', 'https://', 'ftp://youradexchange.com/video/select.php?r=12594734', `https://youradexchange.com/video/select.php?r=12594734"onload="x`,
  ]) refused(bad);
});

test('checkAds: the video part is complete, its numbers are whole and within their limits, "on" needs a tag, and the tag is Adcash\'s', () => {
  assert.deepEqual(adsDefaults().video, { on: false, tag: null, skipAfter: 5, everyMinutes: 10, perVisit: 3, minSeconds: 60 });
  assert.deepEqual(VIDEO_LIMITS, { skipAfter: { least: 0, most: 15, first: 5 }, everyMinutes: { least: 0, most: 1440, first: 10 }, perVisit: { least: 1, most: 20, first: 3 }, minSeconds: { least: 0, most: 3600, first: 60 } });
  const at = (change, where) => errorsOf((d) => change(d.video, d))[where];
  const cash = parseTag(VAST_CASH).tag;
  assert.deepEqual(errorsOf((d) => { d.video.on = true; d.video.tag = cash; }), {});
  assert.deepEqual(errorsOf((d) => { d.video.tag = cash; d.video.skipAfter = 0; d.video.everyMinutes = 0; d.video.perVisit = 20; d.video.minSeconds = 3600; }), {});
  assert.match(at((v) => { v.on = true; }, 'video.tag'), /switched on but has no tag/);
  assert.match(at((v) => { v.on = 'yes'; }, 'video.on'), /true or false/);
  assert.match(at((v, d) => { delete d.video; }, 'video'), /missing/);
  assert.match(at((v, d) => { d.video = []; }, 'video'), /must be an object/);
  assert.match(at((v) => { v.extra = 1; }, 'video'), /unknown field "extra"/);
  assert.match(at((v) => { delete v.tag; }, 'video.tag'), /missing/);
  for (const [k, lim] of Object.entries(VIDEO_LIMITS)) {
    for (const bad of [lim.least - 1, lim.most + 1, 2.5, '5', null, NaN, Infinity]) assert.match(at((v) => { v[k] = bad; }, `video.${k}`), new RegExp(`whole number from ${lim.least} to ${lim.most}`), `${k}=${bad}`);
    assert.match(at((v) => { delete v[k]; }, `video.${k}`), /missing/);
    assert.equal(at((v) => { v[k] = lim.least; }, `video.${k}`), undefined);
    assert.equal(at((v) => { v[k] = lim.most; }, `video.${k}`), undefined);
  }
  const tag = (t) => at((v) => { v.tag = t; }, 'video.tag');
  assert.match(tag({ ...cash, zone: 12594734 }), /as text/);
  assert.match(tag({ ...cash, zone: 'a0wqptuneg' }), /4 to 12 digits/);
  assert.match(tag({ ...cash, url: 'https://x.example/' }), /unknown field "url"/);
  assert.match(tag({ ...cash, host: 'evil.example' }), /unknown field "host"/);
  // the Adsterra shape that was once accepted is refused, whatever it holds
  assert.match(tag({ network: 'adsterra', format: 'vast', host: 'www.videosprofitnetwork.com', path: 'watch.xml', key: KEY }), /must be an Adcash VAST tag/);
  assert.match(tag({ network: 'adsterra', format: 'vast', zone: '12594734' }), /must be an Adcash VAST tag/);
  assert.match(tag({ network: 'google', format: 'vast', zone: '1234' }), /must be an Adcash VAST tag/);
  assert.match(tag({ network: 'adcash', format: 'banner', zone: '12594734', width: 300, height: 250 }), /must be an Adcash VAST tag/);
  assert.match(tag('https://youradexchange.com/video/select.php?r=12594734'), /object or null/);
  assert.equal(checkVideoTag(cash), '');
  // a VAST tag is not a unit, and not an automatic format
  assert.match(errorsOf((d) => { d.units.postEnd.phone = cash; })['units.postEnd.phone'], /must be an Adsterra banner/);
  assert.match(errorsOf((d) => { d.auto.autotag = { on: true, tag: cash }; })['auto.autotag.tag'], /this place takes/);
});
