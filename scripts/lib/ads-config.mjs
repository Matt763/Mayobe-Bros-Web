// The ads manager's rules, shared by both websites, the CMS server and the admin app. No dependencies and no Node-only APIs.
//
// The same file lives in the Mayobe Bros site (scripts/lib/ads-config.mjs) and in Wildlife Universe (src/lib/ads-config.mjs).
// The two copies must stay byte-identical: each site's tests pin this file's SHA-256, so change both together.
//
// What is stored is the key "ads" of a site's settings file: only fields, never HTML (see adsDefaults() for the whole shape).
// A network's tag is pasted once, parseTag() turns it into fields, checkAds() refuses anything that is not exactly such fields,
// and the page later runs the network's own tag again from them (js/ads.js). AdSense is a separate, older setting ("adsense").

/* ------------------------------------------------------------------ the closed lists */
// The fixed banner sizes of each network (none is responsive). Adsterra's help page lists these six; Adcash's are the display
// sizes its panel offers (it has no 320x50: its phone strip is 300x100).
export const AD_SIZES = {
  adsterra: ['160x300', '160x600', '300x250', '320x50', '468x60', '728x90'],
  adcash: ['120x600', '160x600', '250x250', '300x100', '300x250', '336x280', '468x60', '728x90'],
};
// Another platform ("other"): any size one of the places below can take.
export const OTHER_SIZES = [...new Set([...AD_SIZES.adsterra, ...AD_SIZES.adcash])].sort((a, b) => parseInt(a, 10) - parseInt(b, 10) || parseInt(a.split('x')[1], 10) - parseInt(b.split('x')[1], 10));
const sizesOf = (network) => (network === 'other' ? OTHER_SIZES : AD_SIZES[network]);

// The kinds of page that can carry ads, each with its own switch in "pages". Search, 404, status, maintenance and app pages have none.
// The exam results pages have none either, on purpose: they show pupils' numbers and results, and a network's script can read the page
// it runs in. "papers" is the past papers part of the first website (nothing personal on it).
export const PAGE_KINDS = ['post', 'home', 'listing', 'page', 'papers', 'legal'];
// The page kinds each kind of website has.
export const SITE_PAGES = { mayobe: PAGE_KINDS, wildlife: PAGE_KINDS.filter((k) => k !== 'papers') };

// Every place an ad can stand. `page` is the switch that governs it; `phone` and `desktop` are the banner sizes that fit there, the
// best one first (the automatic layout takes them in this order; an empty list: nothing may be set for that screen; a unit must also be
// one of its own network's sizes); `native` says whether a native banner (no fixed size) may stand there. Nothing wider than 300 px
// goes on a phone, except the 320x50 strip.
const TOP = { phone: ['320x50', '300x100'], desktop: ['728x90', '468x60'], native: false };
const END = { phone: ['300x250', '250x250', '300x100', '320x50'], desktop: ['300x250', '336x280', '728x90', '250x250', '468x60'], native: true };
// Beside a post. On a phone the side column lies under the post, so its ads stand one below the other between the column's own boxes.
const SIDE = { page: 'post', phone: ['300x250', '250x250', '300x100', '320x50'], desktop: ['300x250', '160x600', '250x250', '120x600', '160x300'], native: false };
export const PLACEMENTS = {
  postTop: { page: 'post', ...TOP },
  postText: { page: 'post', phone: ['300x250', '250x250', '300x100', '320x50'], desktop: ['300x250', '336x280', '250x250', '468x60'], native: false },
  postEnd: { page: 'post', ...END },
  sideTop: { ...SIDE, side: 'top' },
  sideMiddle: { ...SIDE, side: 'middle' },
  sideLow: { ...SIDE, side: 'low', desktop: ['160x600', '300x250', '120x600', '250x250', '160x300'] },
  // this one stays in view while the post is read: nothing taller than 300 px
  sideEnd: { ...SIDE, side: 'end', desktop: ['300x250', '250x250', '160x300'] },
  homeTop: { page: 'home', ...TOP },
  homeMid: { page: 'home', ...END },
  listTop: { page: 'listing', ...TOP },
  listEnd: { page: 'listing', ...END },
  pageEnd: { page: 'page', ...END },
  papersTop: { page: 'papers', ...TOP },
  papersEnd: { page: 'papers', ...END },
  legalEnd: { page: 'legal', ...END },
};
// The spots of the side column, from its top to its foot, the place each one is, and the order in which "how many" fills them.
export const SIDE_SPOTS = ['top', 'middle', 'low', 'end'];
export const SIDE_PLACES = { top: 'sideTop', middle: 'sideMiddle', low: 'sideLow', end: 'sideEnd' };
export const SIDE_ORDER = { desktop: ['top', 'end', 'middle', 'low'], phone: ['middle', 'end', 'top', 'low'] };

// How the ads are placed: "auto" gives each place the best unit of the pool; "manual" uses the unit chosen for each place.
export const LAYOUTS = ['auto', 'manual'];
// How many. `places` are the ones the automatic layout fills (the side column has its own lists, "side"); `text` are the ads between
// the paragraphs: none under `from` words, one for each `each` words up to `upTo`, then one more for each `then` words, `most` at most,
// always `apart` words from the one before; `homeMid` is how many stand between the sections of the home page.
const QUIET = ['postText', 'postEnd', 'homeMid', 'listEnd', 'pageEnd', 'papersEnd', 'legalEnd'];
const EVERY = [...QUIET, 'postTop', 'homeTop', 'listTop', 'papersTop'];
export const AMOUNTS = {
  light: { places: QUIET, text: { from: 400, each: 700, upTo: 2, then: 2000, most: 3, apart: 300 }, homeMid: 1 },
  balanced: { places: EVERY, text: { from: 250, each: 300, upTo: 4, then: 1000, most: 6, apart: 200 }, homeMid: 2 },
  more: { places: EVERY, text: { from: 200, each: 200, upTo: 5, then: 500, most: 8, apart: 120 }, homeMid: 3 },
};
// How many ads an article of that many words carries between its paragraphs.
export function inTextCount(words, amount = 'balanced') {
  const t = (AMOUNTS[amount] || AMOUNTS.balanced).text;
  if (!(words >= t.from)) return 0;
  if (words < t.each * t.upTo) return Math.max(1, Math.floor(words / t.each));
  return Math.min(t.most, t.upTo + Math.floor((words - t.each * t.upTo) / t.then));
}

// The automatic formats and the tags each accepts ("other": a page-wide tag of another platform).
export const AUTO_SLOTS = {
  socialBar: ['adsterra:socialbar', 'adcash:inpagepush'],
  popunder: ['adsterra:popunder', 'adcash:pop'],
  autotag: ['adcash:autotag'],
  other: ['other:page'],
};

export const ADCASH_LIB_HOST = 'acscdn.com';

// Video adverts before the site's own videos (never before a YouTube video: YouTube's rules forbid it). The tag is a VAST address.
// Adcash's in-stream tag is https://youradexchange.com/video/select.php?r=<zone>. Adsterra has no VAST adverts (its support, in
// writing: "We currently do not support VAST ads"), so an Adcash tag is the only one accepted.
export const ADCASH_VAST_HOST = 'youradexchange.com';
export const ADCASH_VAST_PATH = 'video/select.php';
// The numbers of "video", each a whole number within [least, most]; `first` is what a new setting starts with.
//   skipAfter     seconds until "Skip advert" appears (an advert longer than 31 s can always be skipped by 5 s, whatever this says)
//   everyMinutes  at least this long between two adverts for one reader; 0 = no such limit
//   perVisit      at most this many adverts in one visit (one browser tab's session)
//   minSeconds    no advert before a video shorter than this
export const VIDEO_LIMITS = {
  skipAfter: { least: 0, most: 15, first: 5 },
  everyMinutes: { least: 0, most: 1440, first: 10 },
  perVisit: { least: 1, most: 20, first: 3 },
  minSeconds: { least: 0, most: 3600, first: 60 },
};
export const MAX_TAG_LENGTH = 2000;
export const POOL_MAX = 30;
export const VERIFY_MAX = 8;

// The setting with everything off. A new object each time, so no caller can change another's copy.
export function adsDefaults() {
  const units = {};
  for (const name of Object.keys(PLACEMENTS)) units[name] = { phone: null, desktop: null };
  return {
    on: false,
    layout: 'auto',
    amount: 'balanced',
    pages: Object.fromEntries(PAGE_KINDS.map((k) => [k, false])),
    pool: [],
    units,
    side: { phone: SIDE_ORDER.phone.slice(0, 1), desktop: SIDE_ORDER.desktop.slice(0, 2) },
    auto: Object.fromEntries(Object.keys(AUTO_SLOTS).map((k) => [k, { on: false, tag: null }])),
    video: { on: false, tag: null, skipAfter: VIDEO_LIMITS.skipAfter.first, everyMinutes: VIDEO_LIMITS.everyMinutes.first, perVisit: VIDEO_LIMITS.perVisit.first, minSeconds: VIDEO_LIMITS.minSeconds.first },
    verify: [],
  };
}

/* ------------------------------------------------------------------ single values */
const KEY_RE = /^[a-f0-9]{32}$/;
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;
// A script path as the network gave it: one to five parts of lower-case letters, digits, dot and dash, each starting with a letter or digit.
const PATH_RE = /^[a-z0-9][a-z0-9.-]{0,63}(?:\/[a-z0-9][a-z0-9.-]{0,63}){0,4}$/;
export const MAX_PATH_LENGTH = 120;
// the last part of a Popunder or Social Bar address: the unit's key, with or without ".js"
const AUTO_LAST_RE = /^[a-f0-9]{32}(?:\.js)?$/;
const ZONE_NUM_RE = /^[0-9]{4,12}$/;
const ZONE_AUTO_RE = /^[a-z0-9]{10}$/;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// '' when the key is a 32-character lower-case hex key, else the reason.
export function checkKey(key) {
  if (typeof key !== 'string') return 'the key must be text';
  return KEY_RE.test(key) ? '' : 'the key must be 32 characters, only 0-9 and a-f in lower case';
}

// '' when `host` is a plain lower-case DNS name (no scheme, port, user name, path, IP address or international form), else the reason.
export function checkHost(host) {
  if (typeof host !== 'string') return 'the host must be text';
  if (host.length < 4 || host.length > 253) return 'the host must be 4 to 253 characters';
  if (!HOST_RE.test(host)) return 'the host must be a plain lower-case domain name such as www.example.com (no port, user name, path or IP address)';
  if (host.split('.').some((label) => label.startsWith('xn--'))) return 'international (xn--) host names are not accepted';
  return '';
}

// '' when `path` is a script path we are willing to request (what follows the host: "22/<key>", "<key>/invoke.js", "ab/cd/ef/<key>.js"),
// else the reason. No query, no fragment, no "..", no upper case, nothing that needs escaping.
export function checkPath(path) {
  if (typeof path !== 'string') return 'the path must be text';
  if (!path || path.length > MAX_PATH_LENGTH) return `the path must be 1 to ${MAX_PATH_LENGTH} characters`;
  if (path.includes('..')) return 'the path must not contain ".."';
  return PATH_RE.test(path) ? '' : 'the path may only hold lower-case letters, digits, dot and dash, in at most five parts divided by /';
}
// the unit's key must be one whole part of its script path ("22/<key>" or "<key>/invoke.js")
const keyInPath = (key, path) => (path.split('/').includes(key) ? '' : 'the script path must contain the same key as the unit');
const autoPath = (path) => checkPath(path) || (AUTO_LAST_RE.test(path.split('/').pop()) ? '' : 'the path must end in the unit\'s 32-character key (with or without .js)');

const sizeOf = (u) => `${u.width}x${u.height}`;

/* ------------------------------------------------------------------ another platform's tag */
// Such a tag is kept as `parts`, in the order the platform gave them. Text of a program is never stored; there are four kinds of part:
//   { el: 'script', src, attrs }         a script by its https address
//   { el: 'iframe', src, attrs }         a frame by its https address
//   { el: 'div' | 'ins', attrs }         an empty box the script fills
//   { el: 'push', list, value }          (window.LIST = window.LIST || []).push(VALUE): the one line some platforms add after the box
export const PARTS_MAX = 6;
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9 .&-]{1,29}$/;
const SRC_RE = /^https:\/\/([^/?#\s]+)(\/[A-Za-z0-9._~\/-]{0,300})?(\?[A-Za-z0-9._~=&%+,:@\/-]{0,300})?$/;
const LIST_RE = /^(?!(?:adsbygoogle|dataLayer|googletag)$)[A-Za-z][A-Za-z0-9_]{2,39}$/; // not Google's own lists
const VALUE_RE = /^[A-Za-z0-9 _.,:;#%/=+@?&|()*-]{0,300}$/;
const PLAIN_WORD = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const FLAG = (v) => v === '' || v === 'true' || v === 'async' || v === 'defer';
const PIXELS = (v) => /^[0-9]{1,4}(?:px|%)?$/.test(v);
const PART_ATTRS = {
  script: { async: FLAG, defer: FLAG, type: (v) => v === 'text/javascript' || v === 'application/javascript', charset: (v) => /^utf-8$/i.test(v), crossorigin: (v) => v === '' || v === 'anonymous', referrerpolicy: (v) => /^[a-z-]{1,40}$/.test(v), fetchpriority: (v) => v === 'high' || v === 'low' },
  iframe: { width: PIXELS, height: PIXELS, scrolling: (v) => /^(?:no|yes|auto)$/i.test(v), frameborder: (v) => /^[01]$/.test(v), marginwidth: PIXELS, marginheight: PIXELS, title: () => true, name: (v) => /^[A-Za-z0-9_-]{1,64}$/.test(v), referrerpolicy: (v) => /^[a-z-]{1,40}$/.test(v), loading: (v) => v === 'lazy' || v === 'eager' },
  div: {}, ins: {},
};
// '' when the platform's name can be shown and printed on the legal pages, else the reason.
export function checkPlatformName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name) || name !== name.trim()) return 'the platform name must be 2 to 30 letters, digits, spaces, dots, dashes or &';
  if (/^(?:adsterra|adcash)$/i.test(name)) return 'Adsterra and Adcash tags are read by themselves, without a name';
  if (/ad\s*sense/i.test(name)) return 'AdSense has a setting of its own and is not part of the ads manager';
  return '';
}
function checkSrc(src) {
  const m = typeof src === 'string' ? SRC_RE.exec(src) : null;
  if (!m) return 'an address in the tag must start with https:// and hold only plain letters, digits and the usual address signs';
  if (src.includes('..')) return 'an address in the tag must not contain ".."';
  const bad = checkHost(m[1]);
  if (bad) return bad;
  if (/(?:^|\.)(?:googlesyndication\.com|doubleclick\.net|googletagservices\.com|googleadservices\.com)$/.test(m[1])) return 'this is a Google ad tag: AdSense has a setting of its own and is not part of the ads manager';
  return '';
}
function checkPushValue(v, depth = 0) {
  if (!isObject(v) || depth > 2) return false;
  const keys = Object.keys(v);
  return keys.length <= 10 && keys.every((k) => PLAIN_WORD.test(k) && (typeof v[k] === 'boolean' || (typeof v[k] === 'number' && Number.isSafeInteger(v[k])) || (typeof v[k] === 'string' && VALUE_RE.test(v[k])) || checkPushValue(v[k], depth + 1)));
}
// '' when the parts are exactly what the website may run, else the reason.
export function checkParts(parts) {
  if (!Array.isArray(parts) || !parts.length) return 'the tag has no parts';
  if (parts.length > PARTS_MAX) return `the tag has more than ${PARTS_MAX} parts`;
  for (const p of parts) {
    if (!isObject(p)) return 'a part of the tag must be an object';
    if (p.el === 'push') {
      const bad = onlyKeys(p, ['el', 'list', 'value']) || missingKey(p, ['list', 'value']);
      if (bad) return bad;
      if (typeof p.list !== 'string' || !LIST_RE.test(p.list) || !checkPushValue(p.value)) return 'the last line of the tag is not one we know';
      continue;
    }
    if (typeof p.el !== 'string' || !Object.prototype.hasOwnProperty.call(PART_ATTRS, p.el)) return 'a part of the tag must be a script, a frame, a box or the line that starts it';
    const loads = p.el === 'script' || p.el === 'iframe';
    const bad = onlyKeys(p, loads ? ['el', 'src', 'attrs'] : ['el', 'attrs']) || missingKey(p, loads ? ['src', 'attrs'] : ['attrs']) || (loads ? checkSrc(p.src) : '');
    if (bad) return bad;
    if (!isObject(p.attrs) || Object.keys(p.attrs).length > 20) return 'the attributes of a part must be an object with at most 20 entries';
    for (const [k, v] of Object.entries(p.attrs)) {
      const own = Object.prototype.hasOwnProperty.call(PART_ATTRS[p.el], k) ? PART_ATTRS[p.el][k] : null;
      const known = k === 'id' ? /^[A-Za-z][A-Za-z0-9_:.-]{0,79}$/.test(v) : k === 'class' ? /^[A-Za-z0-9 _-]{1,120}$/.test(v) : /^data-[a-z0-9][a-z0-9-]{0,40}$/.test(k) ? true : own ? own(v) : false;
      if (typeof v !== 'string' || !known || !VALUE_RE.test(v)) return `the attribute "${String(k).slice(0, 30)}" is not one we accept here`;
      if (/^data-(?:ads-slot|phone|desktop|ads-)/.test(k)) return `the attribute "${k}" is used by the website itself`;
    }
  }
  if (!parts.some((p) => p.el === 'script' || p.el === 'iframe')) return 'the tag loads nothing: it has no script or frame address';
  return '';
}
const onlyKeys = (obj, keys) => { const extra = Object.keys(obj).filter((k) => !keys.includes(k)); return extra.length ? `unknown field "${extra[0]}"` : ''; };
const missingKey = (obj, keys) => { const m = keys.find((k) => !(k in obj)); return m ? `"${m}" is missing` : ''; };

// One banner or native unit, as stored. '' when it is good, else the reason. With a placement and a screen it must also fit there.
export function checkUnit(u, placement = '', device = '') {
  if (!isObject(u)) return 'a unit must be an object or null';
  const where = placement ? PLACEMENTS[placement] : null;
  if (placement && !where) return `unknown placement "${placement}"`;
  if (device && device !== 'phone' && device !== 'desktop') return `unknown screen "${device}"`;
  const fits = (size) => {
    const own = sizesOf(u.network);
    if (!own.includes(size)) return `the size must be one of ${own.join(', ')}`;
    if (where && device && !where[device].includes(size)) {
      const can = where[device].filter((x) => own.includes(x));
      return can.length ? `${size} does not fit here; use ${can.join(' or ')}` : `nothing of this network can be shown here on a ${device}`;
    }
    return '';
  };
  const whole = (n) => Number.isInteger(n) && n > 0;
  if (u.network === 'adsterra' && u.format === 'banner') {
    const bad = onlyKeys(u, ['network', 'format', 'key', 'host', 'path', 'width', 'height']) || missingKey(u, ['key', 'host', 'path', 'width', 'height']) || checkKey(u.key) || checkHost(u.host) || checkPath(u.path) || keyInPath(u.key, u.path);
    if (bad) return bad;
    if (!whole(u.width) || !whole(u.height)) return 'width and height must be whole numbers';
    return fits(sizeOf(u));
  }
  if (u.network === 'adsterra' && u.format === 'native') {
    const bad = onlyKeys(u, ['network', 'format', 'key', 'host', 'path']) || missingKey(u, ['key', 'host', 'path']) || checkKey(u.key) || checkHost(u.host) || checkPath(u.path) || keyInPath(u.key, u.path);
    if (bad) return bad;
    if (where && !where.native) return 'a native banner does not fit here';
    if (where && device && !where[device].length) return `nothing can be shown here on a ${device}`;
    return '';
  }
  if (u.network === 'adcash' && u.format === 'banner') {
    const bad = onlyKeys(u, ['network', 'format', 'zone', 'width', 'height']) || missingKey(u, ['zone', 'width', 'height']);
    if (bad) return bad;
    if (typeof u.zone !== 'string' || !ZONE_NUM_RE.test(u.zone)) return 'the zone id must be 4 to 12 digits, as text';
    if (!whole(u.width) || !whole(u.height)) return 'width and height must be whole numbers';
    return fits(sizeOf(u));
  }
  if (u.network === 'other' && (u.format === 'banner' || u.format === 'native')) {
    const fixed = u.format === 'banner' ? ['width', 'height'] : [];
    const bad = onlyKeys(u, ['network', 'format', 'name', 'parts', ...fixed]) || missingKey(u, ['name', 'parts', ...fixed]) || checkPlatformName(u.name) || checkParts(u.parts);
    if (bad) return bad;
    if (u.format === 'native') {
      if (where && !where.native) return 'an ad without a fixed size does not fit here';
      if (where && device && !where[device].length) return `nothing can be shown here on a ${device}`;
      return '';
    }
    if (!whole(u.width) || !whole(u.height)) return 'width and height must be whole numbers';
    return fits(sizeOf(u));
  }
  return 'a unit must be an Adsterra banner, an Adsterra native banner, an Adcash banner or a named platform\'s ad';
}

// One automatic tag, as stored, for one of the automatic formats. '' when it is good, else the reason.
export function checkAutoTag(t, slot) {
  const accepts = AUTO_SLOTS[slot];
  if (!accepts) return `unknown automatic format "${slot}"`;
  if (!isObject(t)) return 'a tag must be an object or null';
  const kind = `${t.network}:${t.format}`;
  if (typeof t.network !== 'string' || typeof t.format !== 'string' || !accepts.includes(kind)) return `this place takes ${accepts.join(' or ')}`;
  if (t.network === 'other') return onlyKeys(t, ['network', 'format', 'name', 'parts']) || missingKey(t, ['name', 'parts']) || checkPlatformName(t.name) || checkParts(t.parts);
  if (t.network === 'adsterra') {
    const bad = onlyKeys(t, ['network', 'format', 'host', 'path']) || missingKey(t, ['host', 'path']) || checkHost(t.host);
    if (bad) return bad;
    return autoPath(t.path);
  }
  if (t.format === 'autotag') {
    const bad = onlyKeys(t, ['network', 'format', 'zone']) || missingKey(t, ['zone']);
    if (bad) return bad;
    return typeof t.zone === 'string' && ZONE_AUTO_RE.test(t.zone) ? '' : 'the AutoTag zone id must be 10 lower-case letters and digits';
  }
  const keys = t.format === 'inpagepush' ? ['network', 'format', 'zone', 'maxAds'] : ['network', 'format', 'zone'];
  const bad = onlyKeys(t, keys) || missingKey(t, ['zone']);
  if (bad) return bad;
  if (typeof t.zone !== 'string' || !ZONE_NUM_RE.test(t.zone)) return 'the zone id must be 4 to 12 digits, as text';
  if ('maxAds' in t && !(Number.isInteger(t.maxAds) && t.maxAds >= 1 && t.maxAds <= 20)) return 'maxAds must be a whole number from 1 to 20';
  return '';
}

// The VAST tag of the video adverts, as stored. '' when it is good, else the reason.
export function checkVideoTag(t) {
  if (!isObject(t)) return 'a tag must be an object or null';
  if (t.format !== 'vast' || t.network !== 'adcash') return 'the video tag must be an Adcash VAST tag';
  const bad = onlyKeys(t, ['network', 'format', 'zone']) || missingKey(t, ['zone']);
  if (bad) return bad;
  return typeof t.zone === 'string' && ZONE_NUM_RE.test(t.zone) ? '' : 'the zone id must be 4 to 12 digits, as text';
}

// A platform's site check: <meta name="NAME" content="CONTENT">, printed in every page's head so the platform can see who owns the
// website. A name that means something to browsers or search engines is refused, and so is a value without a digit (a word such as
// "noindex" is never a site check). '' when it is good, else the reason.
const META_NAME_RE = /^[A-Za-z][A-Za-z0-9._-]{2,59}$/;
const META_CONTENT_RE = /^[A-Za-z0-9_=+\/.-]{6,200}$/;
const META_TAKEN = /^(?:application-name|author|color-scheme|copyright|creator|description|format-detection|generator|google|googlebot.*|bingbot.*|yandex|yandexbot|slurp|keywords|language|mobile-web-app-.*|msapplication-.*|apple-.*|publisher|rating|referrer|revisit-after|robots|theme-color|twitter.*|viewport)$/i;
export function checkVerify(v) {
  if (!isObject(v)) return 'a site check must be an object';
  const bad = onlyKeys(v, ['name', 'content']) || missingKey(v, ['name', 'content']);
  if (bad) return bad;
  if (typeof v.name !== 'string' || !META_NAME_RE.test(v.name) || META_TAKEN.test(v.name)) return 'this name cannot be used for a site check';
  if (typeof v.content !== 'string' || !META_CONTENT_RE.test(v.content) || !/[0-9]/.test(v.content)) return 'the value of a site check is 6 to 200 letters, digits and _ = + / . - with at least one digit';
  return '';
}

/* ------------------------------------------------------------------ the whole setting */
const PARTS_OF_ADS = ['on', 'layout', 'amount', 'pages', 'pool', 'units', 'side', 'auto', 'video', 'verify'];
// One text for a unit, so the same one is recognised wherever it stands (its size included; the order of its fields does not matter).
export function unitId(u) {
  if (!isObject(u)) return '';
  const size = 'width' in u ? `:${u.width}x${u.height}` : '';
  if (u.network === 'other') return `other:${u.format}:${u.name}:${JSON.stringify(u.parts)}${size}`;
  return `${u.network}:${u.format}:${u.key ? `${u.key}:${u.host}:${u.path}` : u.zone}${size}`;
}
// Strict: unknown fields, wrong types and bad values are refused, each with its own reason, keyed by where it is
// ("units.postTop.phone", "auto.popunder.tag", ...). Returns { ok, errors }.
export function checkAds(value) {
  const errors = {};
  const bad = (where, reason) => { if (reason && !(where in errors)) errors[where] = reason; };
  if (!isObject(value)) return { ok: false, errors: { ads: 'the ads setting must be an object' } };
  let json = '';
  try { json = JSON.stringify(value); } catch { json = ''; }
  if (!json) return { ok: false, errors: { ads: 'the ads setting cannot be saved as JSON' } };
  if (/[<>]/.test(json)) bad('ads', 'the ads setting must not contain < or >');
  bad('ads', onlyKeys(value, PARTS_OF_ADS));
  for (const k of PARTS_OF_ADS) if (!(k in value)) bad(k, 'missing');

  if ('on' in value && typeof value.on !== 'boolean') bad('on', 'must be true or false');
  if ('layout' in value && !LAYOUTS.includes(value.layout)) bad('layout', `must be one of ${LAYOUTS.join(', ')}`);
  if ('amount' in value && !(typeof value.amount === 'string' && Object.prototype.hasOwnProperty.call(AMOUNTS, value.amount))) bad('amount', `must be one of ${Object.keys(AMOUNTS).join(', ')}`);

  if ('pool' in value) {
    if (!Array.isArray(value.pool)) bad('pool', 'must be a list');
    else if (value.pool.length > POOL_MAX) bad('pool', `at most ${POOL_MAX} ads`);
    else {
      const seen = new Set();
      value.pool.forEach((u, i) => {
        const why = checkUnit(u);
        bad(`pool.${i}`, why || (seen.has(unitId(u)) ? 'this ad is in the list twice' : ''));
        seen.add(unitId(u));
      });
    }
  }

  if ('side' in value) {
    if (!isObject(value.side)) bad('side', 'must be an object with "phone" and "desktop"');
    else {
      bad('side', onlyKeys(value.side, ['phone', 'desktop']));
      for (const device of ['phone', 'desktop']) {
        const list = value.side[device];
        if (!Array.isArray(list)) bad(`side.${device}`, 'must be a list of spots');
        else if (list.some((x) => !SIDE_SPOTS.includes(x)) || new Set(list).size !== list.length) bad(`side.${device}`, `each spot may be named once, out of ${SIDE_SPOTS.join(', ')}`);
      }
    }
  }

  if ('verify' in value) {
    if (!Array.isArray(value.verify)) bad('verify', 'must be a list');
    else if (value.verify.length > VERIFY_MAX) bad('verify', `at most ${VERIFY_MAX} site checks`);
    else value.verify.forEach((v, i) => bad(`verify.${i}`, checkVerify(v) || (value.verify.findIndex((x) => isObject(x) && x.name === v.name && x.content === v.content) !== i ? 'this site check is in the list twice' : '')));
  }

  if ('pages' in value) {
    if (!isObject(value.pages)) bad('pages', 'must be an object');
    else {
      bad('pages', onlyKeys(value.pages, PAGE_KINDS));
      for (const k of PAGE_KINDS) {
        if (!(k in value.pages)) bad(`pages.${k}`, 'missing');
        else if (typeof value.pages[k] !== 'boolean') bad(`pages.${k}`, 'must be true or false');
      }
    }
  }

  if ('units' in value) {
    if (!isObject(value.units)) bad('units', 'must be an object');
    else {
      for (const [name, pair] of Object.entries(value.units)) {
        const at = `units.${name}`;
        if (!Object.prototype.hasOwnProperty.call(PLACEMENTS, name)) { bad(at, 'unknown placement'); continue; }
        if (!isObject(pair)) { bad(at, 'must be an object with "phone" and "desktop"'); continue; }
        bad(at, onlyKeys(pair, ['phone', 'desktop']));
        for (const device of ['phone', 'desktop']) {
          if (!(device in pair)) bad(`${at}.${device}`, 'missing (use null for nothing)');
          else if (pair[device] !== null) bad(`${at}.${device}`, checkUnit(pair[device], name, device));
        }
      }
    }
  }

  if ('auto' in value) {
    if (!isObject(value.auto)) bad('auto', 'must be an object');
    else {
      bad('auto', onlyKeys(value.auto, Object.keys(AUTO_SLOTS)));
      for (const slot of Object.keys(AUTO_SLOTS)) {
        const at = `auto.${slot}`;
        const a = value.auto[slot];
        if (!(slot in value.auto)) { bad(at, 'missing'); continue; }
        if (!isObject(a)) { bad(at, 'must be an object with "on" and "tag"'); continue; }
        bad(at, onlyKeys(a, ['on', 'tag']));
        if (typeof a.on !== 'boolean') bad(`${at}.on`, 'must be true or false');
        if (!('tag' in a)) bad(`${at}.tag`, 'missing (use null for nothing)');
        else if (a.tag !== null) bad(`${at}.tag`, checkAutoTag(a.tag, slot));
        else if (a.on === true) bad(`${at}.tag`, 'it is switched on but has no tag');
      }
    }
  }

  if ('video' in value) {
    const v = value.video;
    if (!isObject(v)) bad('video', 'must be an object');
    else {
      bad('video', onlyKeys(v, ['on', 'tag', ...Object.keys(VIDEO_LIMITS)]));
      if (typeof v.on !== 'boolean') bad('video.on', 'must be true or false');
      if (!('tag' in v)) bad('video.tag', 'missing (use null for nothing)');
      else if (v.tag !== null) bad('video.tag', checkVideoTag(v.tag));
      else if (v.on === true) bad('video.tag', 'it is switched on but has no tag');
      for (const [k, lim] of Object.entries(VIDEO_LIMITS)) {
        if (!(k in v)) bad(`video.${k}`, 'missing');
        else if (!Number.isInteger(v[k]) || v[k] < lim.least || v[k] > lim.most) bad(`video.${k}`, `must be a whole number from ${lim.least} to ${lim.most}`);
      }
    }
  }
  return { ok: Object.keys(errors).length === 0, errors };
}

// What a kind of website cannot take although the setting is good: a page kind it does not have ({} when all is well).
export function checkForSite(value, siteKind) {
  const errors = {};
  const has = SITE_PAGES[siteKind] || PAGE_KINDS;
  for (const k of PAGE_KINDS) if (!has.includes(k) && value.pages[k] === true) errors[`pages.${k}`] = 'this website has no such pages';
  for (const [name, where] of Object.entries(PLACEMENTS)) {
    if (has.includes(where.page) || !value.units[name]) continue;
    for (const device of ['phone', 'desktop']) if (value.units[name][device]) errors[`units.${name}.${device}`] = 'this website has no such place';
  }
  return errors;
}

/* ------------------------------------------------------------------ which unit stands where */
// The unit of one place on one screen, or null. The website's build and the app's drawing both ask here, so the drawing is what the
// website does. `i` is which one of a place that repeats (the 1st, 2nd, ... between the paragraphs or the home page's sections).
//   manual   the unit chosen for the place
//   auto     a native banner at the end places when the pool has one (its first appearance on the page only); else, of the units that
//            fit, those of the size the place likes best, taking turns down the page, so two networks share the places
// A side spot must also be on in "side"; the automatic layout fills only the places of the chosen amount.
const TURN = Object.fromEntries(Object.keys(PLACEMENTS).map((name) => [name, Object.values(PLACEMENTS).slice(0, Object.keys(PLACEMENTS).indexOf(name)).filter((w) => w.page === PLACEMENTS[name].page).length]));
export function unitFor(setting, name, device, i = 0) {
  const where = PLACEMENTS[name];
  if (!where || !where[device] || !where[device].length) return null;
  if (where.side && !setting.side[device].includes(where.side)) return null;
  if (name === 'homeMid' && i >= AMOUNTS[setting.amount].homeMid) return null;
  if (setting.layout === 'manual') {
    const own = (setting.units[name] && setting.units[name][device]) || null;
    return own && own.format === 'native' && i > 0 ? null : own; // a native banner may stand on a page only once
  }
  if (!where.side && !AMOUNTS[setting.amount].places.includes(name)) return null;
  const fit = setting.pool.filter((u) => checkUnit(u, name, device) === '');
  const turn = TURN[name] + i;
  const natives = fit.filter((u) => u.format === 'native');
  if (natives.length && i === 0) return natives[turn % natives.length];
  const banners = fit.filter((u) => u.format === 'banner');
  const best = where[device].find((size) => banners.some((u) => sizeOf(u) === size));
  const same = banners.filter((u) => sizeOf(u) === best);
  return same.length ? same[turn % same.length] : null;
}
// The automatic layout written out place by place: what "manual" starts from.
export function layoutOf(setting) {
  const auto = { ...setting, layout: 'auto', side: { phone: SIDE_SPOTS, desktop: SIDE_SPOTS } };
  return Object.fromEntries(Object.keys(PLACEMENTS).map((name) => [name, { phone: unitFor(auto, name, 'phone'), desktop: unitFor(auto, name, 'desktop') }]));
}

/* ------------------------------------------------------------------ a pasted tag -> fields */
const no = (error) => ({ ok: false, error });
const yes = (tag) => ({ ok: true, tag });

// <script ...>...</script> and <div ...>...</div>, one after another with only white space between. Anything else is not a tag we know.
function elementsOf(text) {
  const out = [];
  let rest = text.trim();
  while (rest) {
    const m = /^<(script|div)((?:\s+[a-zA-Z][a-zA-Z-]*(?:\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))?)*)\s*>([^<]*)<\/\1\s*>/.exec(rest);
    if (!m) return null;
    const attrs = {};
    const re = /\s+([a-zA-Z][a-zA-Z-]*)(?:\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'))?/g;
    let a;
    while ((a = re.exec(m[2]))) {
      const name = a[1].toLowerCase();
      if (name in attrs) return null; // the same attribute twice
      attrs[name] = a[2] ?? a[3] ?? '';
    }
    out.push({ tag: m[1], attrs, body: m[3].trim() });
    rest = rest.slice(m[0].length).trim();
  }
  return out;
}

// The attributes a network's script line may carry besides its address: a closed list, each with the only values we accept.
// None of them changes what is loaded. `allowed` adds the ones that belong to that line ('src', and 'id' for the Adcash library).
const HARMLESS = {
  type: (v) => v === 'text/javascript',
  async: (v) => v === '' || v === 'async',
  'data-cfasync': (v) => v === 'false',
  fetchpriority: (v) => v === 'high',
};
const attrsWithin = (el, allowed) => Object.keys(el.attrs).every((k) => allowed.includes(k) || (k in HARMLESS && HARMLESS[k](el.attrs[k])));

// "//host/path" or "https://host/path" -> { host, path }, or the reason it is refused.
function srcParts(src) {
  if (typeof src !== 'string' || !src) return { error: 'the script has no address' };
  if (/^http:/i.test(src)) return { error: 'the script address must be https, not http' };
  const m = /^(?:https:)?\/\/([^/?#\s]+)\/([^?#\s]+)$/.exec(src);
  if (!m) return { error: 'the script address must look like //host/path (no query, no fragment)' };
  const bad = checkHost(m[1]) || checkPath(m[2]);
  return bad ? { error: bad } : { host: m[1], path: m[2] };
}

// 'key' : 'value' pairs of a small object literal: quoted text, a whole number, or {} ; nothing else.
function pairsOf(body, quotedNames) {
  const out = {};
  let rest = body.trim();
  while (rest) {
    const name = quotedNames ? /^(['"])([a-zA-Z]+)\1\s*:\s*/.exec(rest) : /^(?:(['"])([a-zA-Z]+)\1|([a-zA-Z]+))\s*:\s*/.exec(rest);
    if (!name) return null;
    const key = name[2] || name[3];
    if (key in out) return null;
    rest = rest.slice(name[0].length);
    const val = /^(?:(['"])([^'"<>\\]*)\1|([0-9]{1,12})|(\{\s*\}))\s*(?:,\s*|$)/.exec(rest);
    if (!val) return null;
    out[key] = val[4] ? {} : val[3] !== undefined ? Number(val[3]) : val[2];
    rest = rest.slice(val[0].length);
  }
  return out;
}

function adcashCall(code) {
  const m = /^aclib\.(runBanner|runAutoTag|runPop|runInPagePush)\(\s*\{([^{}]*)\}\s*\)\s*;?$/.exec(code.trim());
  if (!m) return no('this is not an Adcash call we know (aclib.runBanner, runAutoTag, runPop or runInPagePush with one { ... })');
  const p = pairsOf(m[2], false);
  if (!p) return no('the Adcash call may only hold zoneId, renderIn and maxAds, as plain values');
  const format = { runBanner: 'banner', runAutoTag: 'autotag', runPop: 'pop', runInPagePush: 'inpagepush' }[m[1]];
  const allowed = format === 'banner' ? ['zoneId', 'renderIn'] : format === 'inpagepush' ? ['zoneId', 'maxAds'] : ['zoneId'];
  const extra = Object.keys(p).find((k) => !allowed.includes(k));
  if (extra) return no(`aclib.${m[1]} does not take "${extra}" here`);
  if (!('zoneId' in p)) return no('the Adcash call has no zoneId');
  const zone = String(p.zoneId);
  if (typeof p.zoneId === 'object') return no('the zoneId must be text or a number');
  if (format === 'autotag' ? !ZONE_AUTO_RE.test(zone) : !ZONE_NUM_RE.test(zone)) return no(format === 'autotag' ? 'an AutoTag zoneId is 10 lower-case letters and digits' : 'the zoneId must be 4 to 12 digits');
  if ('renderIn' in p && !(typeof p.renderIn === 'string' && /^#[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(p.renderIn))) return no('renderIn must be an element id such as #banner');
  const tag = { network: 'adcash', format, zone };
  if ('maxAds' in p) {
    if (!(Number.isInteger(p.maxAds) && p.maxAds >= 1 && p.maxAds <= 20)) return no('maxAds must be a whole number from 1 to 20');
    tag.maxAds = p.maxAds;
  }
  return yes(tag);
}

// Turns a pasted network tag into fields, or says why not. Only the exact shapes the two networks hand out are accepted:
//   Adsterra banner        <script>atOptions = { 'key', 'format': 'iframe', 'height', 'width', 'params': {} };</script>
//                          <script data-cfasync="false" src="https://HOST/22/KEY"></script>      (older: src="//HOST/KEY/invoke.js")
//   Adsterra native        <script async fetchpriority="high" data-cfasync="false" src="https://HOST/21/KEY"></script><div id="container-KEY"></div>
//   Adsterra Popunder and  <script data-cfasync="false" src="https://HOST/14/KEY"></script>      (older: src='//HOST/a/b/c/KEY.js')
//   Social Bar             the two look the same, so the caller says which one it is: parseTag(text, 'popunder') or parseTag(text, 'socialbar')
//   Adcash                 aclib.runBanner / runAutoTag / runPop / runInPagePush({ zoneId: '...' }), bare or in a <script> (a banner's
//                          script may stand in one plain <div>), with or without the library line
//                          <script id="aclib" type="text/javascript" src="//acscdn.com/script/aclib.js"></script> before it
// The address is kept as given (host and path), so the page later asks for exactly the file the network named. A script line may also
// carry type="text/javascript", async, data-cfasync="false" and fetchpriority="high"; these are dropped, nothing else is tolerated.
//   Video (VAST) address   https://youradexchange.com/video/select.php?r=ZONE (Adcash): the bare address, https only, with that one
//                          parameter and nothing after it. No other video address is accepted (Adsterra has no VAST adverts).
// Anything more (another script, an event handler, an attribute it does not know, other text) is a refusal: nothing is ignored.
// Returns { ok: true, tag } or { ok: false, error }.
export function parseTag(text, as = '') {
  if (typeof text !== 'string') return no('paste the tag as text');
  if (text.length > MAX_TAG_LENGTH) return no(`the tag is too long (more than ${MAX_TAG_LENGTH} characters)`);
  if (/[^\t\n\r\x20-\x7e]/.test(text)) return no('the tag holds characters that are not plain letters, digits or punctuation');
  let t = text.trim();
  if (!t) return no('nothing was pasted');
  if (as && as !== 'popunder' && as !== 'socialbar') return no('the second argument must be "popunder" or "socialbar"');

  if (/^aclib\./.test(t)) return adcashCall(t);

  // ---- a video advert's VAST address (Adcash only)
  if (/^[a-z][a-z0-9+.-]*:/i.test(t)) {
    const shape = `a video tag is Adcash's address https://${ADCASH_VAST_HOST}/${ADCASH_VAST_PATH}?r=<zone id>`;
    if (!/^https:\/\//.test(t)) return no('a video tag address must start with https://');
    const m = /^https:\/\/([^/?#\s]+)\/([^?#\s]+)\?r=([A-Za-z0-9]+)$/.exec(t);
    if (!m || m[1] !== ADCASH_VAST_HOST || m[2] !== ADCASH_VAST_PATH) return no(`${shape}, with nothing after it (Adsterra has no video adverts)`);
    return ZONE_NUM_RE.test(m[3]) ? yes({ network: 'adcash', format: 'vast', zone: m[3] }) : no('the zone id must be 4 to 12 digits');
  }

  // Adcash hands its banner code out inside one plain <div>: the div goes, the script in it stays
  let wrapped = 0;
  t = t.replace(/<div>\s*(<script\b[^<>]*>[^<]*<\/script\s*>)\s*<\/div>/g, (_, inner) => { wrapped += 1; return inner; });
  if (wrapped > 1) return no('paste one Adcash zone at a time');

  const els = elementsOf(t);
  if (!els || !els.length) return no('this is not a tag we know: only the script and div lines the network gives, with nothing added');
  const scripts = els.filter((x) => x.tag === 'script');
  const divs = els.filter((x) => x.tag === 'div');
  if (!scripts.length) return no('the tag has no script line');

  // ---- Adcash: [library] + call
  const isLib = (x) => x.tag === 'script' && x.attrs.id === 'aclib';
  if (scripts.some(isLib) || scripts.some((x) => /^aclib\./.test(x.body))) {
    if (divs.length) return no('an Adcash tag has no div of its own');
    const lib = scripts.filter(isLib);
    const calls = scripts.filter((x) => !isLib(x));
    if (lib.length > 1 || (lib.length && els[0] !== lib[0])) return no('the Adcash library line may appear once, first');
    if (lib.length) {
      const l = lib[0];
      const s = srcParts(l.attrs.src);
      if (!attrsWithin(l, ['id', 'src']) || l.body || s.error || s.host !== ADCASH_LIB_HOST || s.path !== 'script/aclib.js') return no('the Adcash library line must be exactly <script id="aclib" type="text/javascript" src="//acscdn.com/script/aclib.js"></script>');
    }
    if (!calls.length) return no('this is only the Adcash library line; paste the zone tag that comes with it');
    if (calls.length > 1) return no('paste one Adcash zone at a time');
    const c = calls[0];
    if (!attrsWithin(c, [])) return no('the Adcash script line has an attribute we do not know');
    const r = adcashCall(c.body);
    if (r.ok && wrapped && r.tag.format !== 'banner') return no('only an Adcash banner comes inside a div');
    return r;
  }
  if (wrapped) return no('this is not a tag we know');

  // ---- Adsterra banner: options, then invoke.js
  if (els.length === 2 && scripts.length === 2 && /^atOptions\b/.test(scripts[0].body)) {
    const [opt, inv] = scripts;
    if (!attrsWithin(opt, []) || !attrsWithin(inv, ['src'])) return no('the banner tag has an attribute we do not know');
    if (inv.body) return no('the second script line must be empty');
    const m = /^atOptions\s*=\s*\{([\s\S]*)\}\s*;?$/.exec(opt.body);
    const p = m && pairsOf(m[1], true);
    if (!p) return no('the banner options must be exactly atOptions = { key, format, height, width, params }');
    const names = Object.keys(p).sort().join();
    if (names !== 'format,height,key,params,width') return no('the banner options must hold key, format, height, width and params, and nothing else');
    if (p.format !== 'iframe') return no('the banner format must be "iframe"');
    if (typeof p.params !== 'object') return no('"params" must be {}');
    if (typeof p.key !== 'string' || checkKey(p.key)) return no(checkKey(p.key) || 'the key must be text');
    if (!Number.isInteger(p.width) || !Number.isInteger(p.height)) return no('width and height must be whole numbers');
    if (!AD_SIZES.adsterra.includes(`${p.width}x${p.height}`)) return no(`${p.width}x${p.height} is not an Adsterra banner size (${AD_SIZES.adsterra.join(', ')})`);
    const s = srcParts(inv.attrs.src);
    if (s.error) return no(s.error);
    if (keyInPath(p.key, s.path)) return no('the script address must contain the same key as atOptions');
    return yes({ network: 'adsterra', format: 'banner', key: p.key, host: s.host, path: s.path, width: p.width, height: p.height });
  }

  // ---- Adsterra native: invoke.js, then its container
  if (els.length === 2 && scripts.length === 1 && divs.length === 1 && els[0] === scripts[0]) {
    const [inv] = scripts, [box] = divs;
    if (!attrsWithin(inv, ['src']) || inv.body) return no('the native banner tag has an attribute we do not know');
    const s = srcParts(inv.attrs.src);
    if (s.error) return no(s.error);
    const id = /^container-([a-f0-9]{32})$/.exec(box.attrs.id || '');
    if (Object.keys(box.attrs).join() !== 'id' || box.body || !id) return no('the div must be exactly <div id="container-<32 hex characters>"></div>');
    if (keyInPath(id[1], s.path)) return no('the script address must contain the same key as the container');
    return yes({ network: 'adsterra', format: 'native', key: id[1], host: s.host, path: s.path });
  }

  // ---- Adsterra Popunder or Social Bar: one script line
  if (els.length === 1 && scripts.length === 1) {
    const [one] = scripts;
    if (!attrsWithin(one, ['src'])) return no('the tag has an attribute we do not know');
    if (one.body) return no('a script with a program inside is not a tag we know');
    const s = srcParts(one.attrs.src);
    if (s.error) return no(s.error);
    if (autoPath(s.path)) return no('the script address must end in the unit\'s 32-character key, such as https://HOST/14/<key> or //HOST/ab/cd/ef/<key>.js');
    if (!as) return no('a Popunder and a Social Bar tag look the same: say which one this is');
    return yes({ network: 'adsterra', format: as, host: s.host, path: s.path });
  }

  return no('this is not a tag we know: only the script and div lines the network gives, with nothing added');
}

/* ------------------------------------------------------------------ another platform's pasted tag -> parts */
// { "a": 1, b: 'text', c: true, d: {} }: plain values and small objects, at most two deep. null when it is anything else.
function plainObject(text) {
  let i = 0;
  const skip = () => { while (/\s/.test(text[i] || '')) i += 1; };
  const quoted = () => { const m = /^(?:"([^"\\]*)"|'([^'\\]*)')/.exec(text.slice(i)); if (!m) return null; i += m[0].length; return m[1] ?? m[2]; };
  const object = (depth) => {
    if (text[i] !== '{' || depth > 2) return null;
    i += 1;
    const out = {};
    for (skip(); text[i] !== '}'; skip()) {
      let key = quoted();
      if (key === null) { const m = /^[A-Za-z][A-Za-z0-9_]*/.exec(text.slice(i)); if (!m) return null; key = m[0]; i += key.length; }
      if (!PLAIN_WORD.test(key) || key in out) return null;
      skip();
      if (text[i] !== ':') return null;
      i += 1; skip();
      let v = text[i] === '{' ? object(depth + 1) : quoted();
      if (v === null) { const m = /^(?:-?[0-9]{1,15}|true|false)\b/.exec(text.slice(i)); if (!m) return null; v = JSON.parse(m[0].replace(/^(-?)0+(?=[0-9])/, '$1')); i += m[0].length; }
      out[key] = v;
      skip();
      if (text[i] === ',') { i += 1; continue; }
      if (text[i] !== '}') return null;
    }
    i += 1;
    return out;
  };
  skip();
  const out = object(0);
  skip();
  return i === text.length ? out : null;
}
// The text inside a platform's script line, when it is one of the few forms that can be written as parts; null for any other program.
//   (NAME = window.NAME || []).push({ ... })             one queue line, as ExoClick gives after its box
//   window.NAME = window.NAME || []; NAME.push({ ... })
//   (function(d,z,s){ s.src='https://'+d+'/400/'+z; ... })('HOST', ZONE, document.createElement('script'))      two loaders that only
//   (function(s){ s.dataset.zone='ZONE', s.src='https://HOST/tag.min.js' })([ ... ].appendChild( ... ))          add one script line
function programPart(body) {
  let m = /^\(\s*(?:window\.)?([A-Za-z]\w*)\s*=\s*window\.\1\s*\|\|\s*\[\s*\]\s*\)\s*\.push\(([\s\S]*)\)\s*;?$/.exec(body)
    || /^(?:window\.|var\s+)?([A-Za-z]\w*)\s*=\s*window\.\1\s*\|\|\s*\[\s*\]\s*;\s*(?:window\.)?\1\.push\(([\s\S]*)\)\s*;?$/.exec(body);
  if (m) { const value = plainObject(m[2]); return value ? { el: 'push', list: m[1], value } : null; }
  const flat = body.replace(/\s+/g, '').replace(/"/g, "'").replace(/;$/, '');
  m = /^\(function\(d,z,s\)\{s\.src='https:\/\/'\+d\+'\/([0-9]{1,4})\/'\+z;try\{\(document\.body\|\|document\.documentElement\)\.appendChild\(s\)\}catch\(e\)\{\}\}\)\('([a-z0-9.-]+)',([0-9]{4,12}),document\.createElement\('script'\)\)$/.exec(flat);
  if (m) return { el: 'script', src: `https://${m[2]}/${m[1]}/${m[3]}`, attrs: {} };
  m = /^\(function\(s\)\{s\.dataset\.zone='([0-9]{4,12})',s\.src='(https:\/\/[^']+)'\}\)\(\[document\.documentElement,document\.body\]\.filter\(Boolean\)\.pop\(\)\.appendChild\(document\.createElement\('script'\)\)\)$/.exec(flat);
  return m ? { el: 'script', src: m[2], attrs: { 'data-zone': m[1] } } : null;
}
const px = (v) => { const m = /^\s*([0-9]{2,4})(?:px)?\s*$/.exec(v || ''); return m ? Number(m[1]) : 0; };

// Turns another platform's pasted tag into parts, or says why not: { ok: true, parts, width, height } (0 when the tag does not say its
// size) or { ok: false, error }. Comments and "style" are left out (the website places the ad itself); a box around other parts comes
// first and they follow it. Everything else that is not on the lists above is a refusal, and so is any text of a program.
export function parseOther(text) {
  if (typeof text !== 'string' || !text.trim()) return no('nothing was pasted');
  if (text.length > MAX_TAG_LENGTH) return no(`the tag is too long (more than ${MAX_TAG_LENGTH} characters)`);
  let rest = text.replace(/<!--[\s\S]*?-->/g, ' ');
  if (/[^\t\n\r\x20-\x7e]/.test(rest)) return no('the tag holds characters that are not plain letters, digits or punctuation');
  if (/adsbygoogle|googlesyndication|googletag/i.test(rest)) return no('this is a Google ad tag: AdSense has a setting of its own and is not part of the ads manager');
  if (/\baclib\b|\batOptions\b/.test(rest)) return no('this is an Adcash or Adsterra tag: add it as one of theirs');
  const parts = [], open = [];
  let width = 0, height = 0;
  const unknown = 'this is not a tag we can read: only script, div, ins and iframe lines, with nothing added';
  for (rest = rest.trim(); rest; rest = rest.trim()) {
    let m = /^<\/(div|ins)\s*>/i.exec(rest);
    if (m) {
      if (open.pop() !== m[1].toLowerCase()) return no(unknown);
      rest = rest.slice(m[0].length);
      continue;
    }
    m = /^<(script|div|ins|iframe)((?:\s+[a-zA-Z][a-zA-Z0-9-]*(?:\s*=\s*(?:"[^"<>]*"|'[^'<>]*'|[^\s"'<>=`]+))?)*)\s*>/i.exec(rest);
    if (!m) return no(unknown);
    rest = rest.slice(m[0].length);
    const el = m[1].toLowerCase(), attrs = {};
    for (const a of m[2].matchAll(/\s+([a-zA-Z][a-zA-Z0-9-]*)(?:\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)'|([^\s"'<>=`]+)))?/g)) {
      const name = a[1].toLowerCase();
      if (name in attrs) return no('the tag names the same attribute twice');
      attrs[name] = (a[2] ?? a[3] ?? a[4] ?? '').replace(/&amp;/g, '&');
    }
    const style = Object.fromEntries((attrs.style || '').split(';').map((x) => x.split(':').map((y) => y.trim().toLowerCase())));
    delete attrs.style;
    if (el !== 'script' && !width) {
      const w = px(attrs.width) || px(attrs['data-width']) || px(style.width), h = px(attrs.height) || px(attrs['data-height']) || px(style.height);
      if (w && h) { width = w; height = h; }
    }
    if (el === 'div' || el === 'ins') {
      open.push(el);
      if (Object.keys(attrs).length) parts.push({ el, attrs });
      continue;
    }
    const end = new RegExp(`^([^<]*)</${el}\\s*>`, 'i').exec(rest);
    if (!end) return no(unknown);
    rest = rest.slice(end[0].length);
    const body = end[1].trim();
    if ('src' in attrs) {
      if (body) return no('a line with an address must be empty inside');
      if (/^http:/i.test(attrs.src)) return no('an address in the tag starts with http: ask the platform for its https tag');
      const src = attrs.src.replace(/^\/\//, 'https://');
      delete attrs.src;
      parts.push({ el, src, attrs });
      continue;
    }
    const part = el === 'script' ? programPart(body) : null;
    if (!part) return no(el === 'script' ? 'this tag holds a program, and the website only runs scripts by their address. Ask the platform for a tag with a script address, or for its iframe tag' : 'the frame has no address');
    parts.push(part);
  }
  if (open.length) return no(unknown);
  const bad = checkParts(parts);
  return bad ? no(bad) : { ok: true, parts, width, height };
}

// A platform's site check line, <meta name="..." content="...">, as { ok: true, verify: { name, content } } or { ok: false, error }.
export function parseVerify(text) {
  const m = /^<meta((?:\s+[a-zA-Z-]+\s*=\s*(?:"[^"<>]*"|'[^'<>]*'))+)\s*\/?>$/i.exec(typeof text === 'string' ? text.trim() : '');
  if (!m) return no('paste the whole line, such as <meta name="..." content="...">');
  const attrs = {};
  for (const a of m[1].matchAll(/\s+([a-zA-Z-]+)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')/g)) attrs[a[1].toLowerCase()] = a[2] ?? a[3];
  if (Object.keys(attrs).sort().join() !== 'content,name') return no('the line may hold only a name and a content');
  const verify = { name: attrs.name, content: attrs.content };
  const bad = checkVerify(verify);
  return bad ? no(bad) : { ok: true, verify };
}
