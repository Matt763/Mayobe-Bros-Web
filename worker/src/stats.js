// Stats: the pure counting rules. No network, no D1, no Analytics Engine: every function here takes plain values and returns plain values,
// so the hit route (worker/src/hit.js), the CMS rollup and the tests all apply exactly the same rules.
//
// Privacy: nothing here keeps an IP address, a full User-Agent, a query string or a URL fragment. A path keeps its pathname only, a referrer
// keeps its host only, a User-Agent becomes a system + browser family, a screen width becomes a class, a search term is cut down and loses
// anything that looks like a candidate number, a phone number or an email address.
import { BOT_PATTERN, looksTooBare, uaFamily } from './reads.js';

export { uaFamily };

// ---- Days and hours in Dar es Salaam (Africa/Dar_es_Salaam = UTC+3 all year, no daylight saving) ----
const EAT_MS = 3 * 3600e3;
export const eatDay = (ms) => new Date(ms + EAT_MS).toISOString().slice(0, 10);
export const eatHour = (ms) => new Date(ms + EAT_MS).getUTCHours();

// ---- Paths ----
const PATH_MAX = 200;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;
// Pathname only: whatever follows the first ? or # is dropped before anything else is looked at. The path must be site-relative
// ("/..." but not "//host"), at most 200 characters, free of spaces, backslashes and control characters (also when percent-decoded), and
// must percent-decode cleanly. Returned as given (still encoded), so one page always has one key.
export function cleanPath(raw) {
  if (typeof raw !== 'string' || raw.length > 4096) return null;
  const cut = raw.search(/[?#]/);
  const p = cut === -1 ? raw : raw.slice(0, cut);
  if (!p.startsWith('/') || p.startsWith('//') || p.length > PATH_MAX) return null;
  if (/[\s\\]/.test(p) || CONTROL.test(p)) return null;
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return null; }
  if (CONTROL.test(decoded)) return null;
  return p;
}

// ---- Referrers ----
const APP_PACKAGE = /^[a-z0-9_]+(?:\.[a-z0-9_]+)+$/;
const HOST = /^[a-z0-9.-]{1,253}$|^\[[0-9a-f:.]+\]$/;
// The lowercased host of an http(s) referrer; '' when empty or not a web address (javascript:, data:, file: and junk count as no
// referrer); '(self)' for the site itself (bare or www.); '(app) <package>' for an Android app referrer (android-app://com.whatsapp/).
export function refHost(raw, siteHost) {
  if (typeof raw !== 'string') return '';
  const s = raw.trim();
  if (!s || s.length > 4096 || CONTROL.test(s)) return '';
  const app = /^android-app:\/\/([^/?#]*)/i.exec(s);
  if (app) {
    const pkg = app[1].toLowerCase();
    return pkg.length <= 100 && APP_PACKAGE.test(pkg) ? `(app) ${pkg}` : '';
  }
  let u;
  try { u = new URL(s); } catch { return ''; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  if (!host || !HOST.test(host)) return '';
  const site = String(siteHost || '').toLowerCase().replace(/^www\./, '');
  if (site && (host === site || host === `www.${site}`)) return '(self)';
  return host;
}

// ---- UTM values ----
const UTM_RE = /^[a-z0-9._-]{1,40}$/;
// '' when missing or empty, the value when it is a short plain word, otherwise 'other' (so odd values never become their own row).
export function utm(v) {
  if (typeof v !== 'string') return '';
  if (v.length > 400) return 'other';
  const s = v.trim().toLowerCase();
  if (!s) return '';
  return UTM_RE.test(s) ? s : 'other';
}

// ---- Channels ----
export const CHANNELS = Object.freeze(['search', 'whatsapp', 'facebook', 'instagram', 'x', 'youtube', 'tiktok', 'linkedin', 'oldblog', 'email', 'referral', 'internal', 'direct']);
const UTM_SOURCES = {
  whatsapp: 'whatsapp', facebook: 'facebook', fb: 'facebook', instagram: 'instagram', ig: 'instagram', oldblog: 'oldblog', newsletter: 'email', email: 'email',
  x: 'x', twitter: 'x', youtube: 'youtube', tiktok: 'tiktok', linkedin: 'linkedin',
};
const APPS = {
  'com.whatsapp': 'whatsapp', 'com.whatsapp.w4b': 'whatsapp', 'com.google.android.gm': 'email', 'com.facebook.katana': 'facebook', 'com.facebook.lite': 'facebook',
  'com.facebook.orca': 'facebook', 'com.instagram.android': 'instagram', 'com.twitter.android': 'x', 'com.google.android.youtube': 'youtube',
  'com.zhiliaoapp.musically': 'tiktok', 'com.ss.android.ugc.trill': 'tiktok', 'com.linkedin.android': 'linkedin', 'com.google.android.googlequicksearchbox': 'search',
};
const sub = (host, domain) => host === domain || host.endsWith(`.${domain}`);
const SEARCH = [
  (h) => /^(?:www\.)?google\.(?:com?\.)?[a-z]{2,3}$/.test(h),
  (h) => sub(h, 'bing.com'),
  (h) => /^(?:www\.)?yandex\.(?:com?\.)?[a-z]{2,3}$/.test(h),
  (h) => sub(h, 'duckduckgo.com'),
  (h) => sub(h, 'search.yahoo.com'),
  (h) => sub(h, 'ecosia.org'),
  (h) => sub(h, 'baidu.com'),
];
const SOCIAL = [
  ['facebook', (h) => sub(h, 'facebook.com') || sub(h, 'fb.com') || sub(h, 'fb.me')],
  ['instagram', (h) => sub(h, 'instagram.com')],
  ['x', (h) => sub(h, 'x.com') || sub(h, 'twitter.com') || h === 't.co'],
  ['youtube', (h) => sub(h, 'youtube.com') || h === 'youtu.be'],
  ['tiktok', (h) => sub(h, 'tiktok.com')],
  ['linkedin', (h) => sub(h, 'linkedin.com') || h === 'lnkd.in'],
  ['whatsapp', (h) => sub(h, 'whatsapp.com') || h === 'wa.me'],
  ['email', (h) => h === 'mail.google.com' || sub(h, 'mail.yahoo.com') || h === 'outlook.live.com' || h === 'outlook.office.com'],
];
const OLDBLOG = /^mbagamc\.blogspot\.(?:com|(?:co|com)\.[a-z]{2}|[a-z]{2})$/;

// ref is what refHost returned; utmSource and utmMedium are what utm() returned. UTM source first, then the referrer.
export function channel(input) {
  const { ref = '', utmSource = '', utmMedium = '' } = input && typeof input === 'object' ? input : {};
  const src = typeof utmSource === 'string' ? utmSource : '';
  if (Object.prototype.hasOwnProperty.call(UTM_SOURCES, src)) return UTM_SOURCES[src];
  if (utmMedium === 'email') return 'email';
  const r = typeof ref === 'string' ? ref : '';
  if (!r) return 'direct';
  if (r === '(self)') return 'internal';
  if (r.startsWith('(app) ')) {
    const pkg = r.slice(6);
    return Object.prototype.hasOwnProperty.call(APPS, pkg) ? APPS[pkg] : 'referral';
  }
  if (SEARCH.some((f) => f(r))) return 'search';
  if (OLDBLOG.test(r)) return 'oldblog';
  for (const [name, f] of SOCIAL) if (f(r)) return name;
  return 'referral';
}

// ---- Screens ----
// The CSS width of the window: phone < 640, tablet < 1024, laptop < 1440, wide otherwise. Anything that is not a plausible width is unknown.
export function screenClass(w) {
  const n = typeof w === 'number' ? w : typeof w === 'string' && /^\d{1,5}$/.test(w) ? Number(w) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > 20000) return 'unknown';
  return n < 640 ? 'phone' : n < 1024 ? 'tablet' : n < 1440 ? 'laptop' : 'wide';
}

// ---- Bots ----
// Extra names on top of the engaged-reads list (reads.js): headless and prerender tools, speed and uptime testers, AI crawlers, link previews.
const EXTRA_BOTS = /HeadlessChrome|Prerender|Google-InspectionTool|Chrome-Lighthouse|GTmetrix|Pingdom|UptimeRobot|Bytespider|GPTBot|ClaudeBot|PerplexityBot|CCBot|Amazonbot|facebookexternalhit|WhatsApp\//i;
export function isBotUa(ua) {
  const s = typeof ua === 'string' ? ua.slice(0, 1024) : '';
  return looksTooBare(s) || BOT_PATTERN.test(s) || EXTRA_BOTS.test(s);
}

// ---- Search terms ----
export const REMOVED_TERM = '(number or address removed)';
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f­​-‏‪-‮⁠-⁤﻿]/g;
// Candidate numbers (S0101/0045/2025), phone numbers with dashes or dots: 5+ digits joined by nothing or by / . - _ ( ) +
const NUMBERISH = /\d(?:[/.\-_()+]?\d){4,}/;
// Phone numbers written with spaces (0712 345 678, +255 712 345 678): 9+ digits with single spaces between groups
const PHONEISH = /\d(?:\s?\d){8,}/;
// NFKC, lowercase, control and invisible characters out, spaces collapsed, trimmed; 2 to 60 characters, otherwise null. Anything that
// looks like a number of a person (5+ digits in a row, a phone number) or an email address (@) becomes one fixed marker.
export function cleanTerm(raw) {
  if (typeof raw !== 'string' || raw.length > 1000) return null;
  const s = raw.normalize('NFKC').toLowerCase().replace(/[\t\n\r\f\v]/g, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  if (s.includes('@') || NUMBERISH.test(s) || PHONEISH.test(s)) return REMOVED_TERM;
  return s.length >= 2 && s.length <= 60 ? s : null;
}

// ---- Events ----
export const EVENTS = Object.freeze(['pdf_open', 'results_centre', 'results_cand', 'search', 'search_none']);
const PDF_ID = /^[0-9a-f]{16}$/;
const PDF_FILE = /^\/?(assets\/pdf\/[a-z0-9][a-z0-9_-]{0,99}\.pdf)$/;
const EXAM_YEAR = /^[a-z]{2,6}-(?:19|20)\d{2}$/;
// The one key an event is counted under, or null when the value is not acceptable. A results event keeps only <exam>-<year>,
// never a centre or candidate number.
export function eventKey(kind, raw) {
  if (!EVENTS.includes(kind) || typeof raw !== 'string' || raw.length > 300) return null;
  if (kind === 'search' || kind === 'search_none') return cleanTerm(raw);
  const v = raw.trim().toLowerCase();
  if (kind === 'pdf_open') {
    if (PDF_ID.test(v)) return v;
    const m = PDF_FILE.exec(v);
    return m ? m[1] : null;
  }
  return EXAM_YEAR.test(v) ? v : null;
}
