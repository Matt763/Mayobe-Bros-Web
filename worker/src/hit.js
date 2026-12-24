// Stats counter: POST /v1/hit. One page view (or one named event) per call, written as ONE Workers Analytics Engine (AE) data point.
// No D1 write per hit: the only D1 use is the salt of the day (one read per isolate per day; one write per day for the whole site).
//
// Request (sent by js/stats.js with navigator.sendBeacon as text/plain JSON, at most BODY_MAX characters):
//   { k: 'v'|'e', p: path, r: referrer, w: innerWidth, u: { s, m, c, t } (utm source, medium, campaign, content), n: rate denominator
//     (only 1, 2 or 4 are taken, the guard's published values; anything else counts as 1), d: ignored (Do Not Track and Global Privacy
//     Control are read from the request headers, see below), f: 1 on the 404 page, l: 1 when landing, ev: event kind,
//     ek: event key, c: 'a' when consent mode is accept }
// Answer: always 204 with no body for a request from our own origin (the visitor never learns whether it counted). Another origin is
// refused by the Origin check in index.js (403) before this code runs, and is not written anywhere.
//
// ---- The AE data point (the contract the CMS rollup reads; never reorder, only use the spare blob) ----
//   indexes: [kind]               'v' view, 'e' event, 'x' set aside (the reason is in b17)
//   blobs (b1..b20; JS index = bN - 1):
//     b1  day          Dar es Salaam day YYYY-MM-DD (eatDay)                       always
//     b2  path         cleanPath(p): pathname only, no query or fragment            v, e; x when the path was clean, else ''
//     b3  refHost      refHost(r): host only, '(self)', '(app) <package>' or ''     v, e
//     b4  channel      channel({ ref, utmSource, utmMedium })                       v, e
//     b5  utmSource    utm(u.s)                                                     v, e
//     b6  utmMedium    utm(u.m)                                                     v, e
//     b7  utmCampaign  utm(u.c)                                                     v, e
//     b8  utmContent   utm(u.t)                                                     v, e
//     b9  screen       screenClass(w): phone, tablet, laptop, wide, unknown         v, e
//     b10 browser      uaFamily(ua).browser                                         v, e
//     b11 os           uaFamily(ua).os                                              v, e
//     b12 country      request.cf.country, '' when absent (max 64 chars, control characters removed; same for b13, b14)
//     b13 region       request.cf.region
//     b14 city         request.cf.city
//     b15 visitorHash  sha(day|net|os-browser|salt).slice(0,16); '' when the request carries DNT: 1 or Sec-GPC: 1, when the salt could
//                      not be had, and on every x point
//     b16 groupHash    sha('g'|day|net|os-browser|salt).slice(0,12); '' in the same cases as b15 (it is an identity of the same reach)
//     b17 event        e: the event kind (stats.js EVENTS; 'alive' = a person is on the page); x: the reason bot_ua | flood | bad_body | unknown_event; v: ''
//     b18 eventKey     e: eventKey(ev, ek); otherwise ''
//     b19 flags        comma list in this order of: 404 (f=1), land (l=1), dnt (header DNT: 1 or Sec-GPC: 1), ca (c='a'), nosalt (the salt store failed:
//                      the view still counts, with no hashes); '' when none. On x points: ''.
//     b20 spare        ''
//   doubles: [d1 rate, d2 hour]   rate = n when n is 1, 2 or 4, else 1 (the hit stands for that many views); on an x point 1, or AUTOMATED_SAMPLE on a 'bot_ua' or 'flood' point (one in that many is written); hour = Dar es Salaam hour 0-23 (eatHour)
//   On an x point only b1, b2 (when clean), b17 and the doubles are filled; every other blob is ''.
//   net = visitorNet(CF-Connecting-IP) (an IPv6 /64 is one network); os-browser = browserClass(ua) from reads.js.
//
// Set aside (kind x, so the data-quality panel can count them): bot_ua (isAutomated: crawler names, headless tools, bare scripts,
// Cloudflare-verified crawlers, server-rental networks; sampled), flood
// (one network + browser kind sent more than FLOOD_MAX hits within FLOOD_WINDOW_MS to this isolate; sampled), bad_body (over BODY_MAX, not a JSON
// object, unknown k, unclean path, u not an object), unknown_event (k='e' with an unknown kind or an unacceptable key).
//
// Do Not Track / Global Privacy Control: decided by the SERVER from the request headers (DNT: 1 or Sec-GPC: 1), never from a body field,
// so a script cannot claim it to drop its group hash. Such a view is counted with no visitor hash and no group hash (privacy first), which
// puts DNT/GPC views OUTSIDE the rollup's 200-views-a-day cap per path + network + browser kind (ruling 3): they are limited only by the
// flood brake below and by the WAF rule named next.
//
// Abuse limits, stated plainly:
//   (a) The Origin check in index.js stops only browsers on other sites. A script can send any Origin header it likes.
//   (b) The flood brake is soft: it counts per isolate (one Cloudflare location can run many) and per network + browser kind, so many
//       locations, rotating browser kinds or many IPv6 /64s multiply it.
//   (c) Nothing in this code protects the account's 100,000 Worker requests a day (shared with comments, results and papers): every hit,
//       counted, set aside or bad, uses one request and writes one AE point. The only hard protection is a Cloudflare WAF rate-limiting
//       rule on /v1/hit that the OWNER creates in the dashboard. The Free plan allows 1 such rule, matching on Path only (no method),
//       counting by IP, period 10 s, block for 10 s (https://developers.cloudflare.com/waf/rate-limiting-rules/, checked 2026-12-13):
//         (http.request.uri.path eq "/v1/hit")     40 requests per 10 seconds per IP -> Block 10 s (the rule made on 2026-12-13; 20 was tight for carrier NAT)
//       A blocked beacon only goes uncounted (no page is blocked); readers behind one carrier address on a results day may be
//       under-counted, which is the price of a hard cap.
//
// Workers Analytics Engine limits and free allowance, checked 2026-12-13 on
//   https://developers.cloudflare.com/analytics/analytics-engine/pricing/  (Workers Free: 100,000 data points written a day,
//     10,000 read queries a day; "Currently, you will not be billed for your use of Workers Analytics Engine.")
//   https://developers.cloudflare.com/analytics/analytics-engine/limits/   (20 blobs, 20 doubles, 1 index of at most 96 bytes, blobs at
//     most 16 KB per data point, 250 data points per invocation, data kept three months)
import { readJson, sha, siteOrigin, visitorNet } from './util.js';
import { browserClass } from './reads.js';
import { eatDay, eatHour, cleanPath, refHost, utm, channel, screenClass, uaFamily, isAutomated, eventKey, EVENTS } from './stats.js';

export const BODY_MAX = 1000;
export const RATES = Object.freeze([1, 2, 4]); // the only rates the budget guard (content/stats-rate.json) ever publishes
export const FLOOD_MAX = 60; // hits a window from one network + browser kind, in one isolate
export const FLOOD_WINDOW_MS = 60000;
export const FLOOD_KEYS = 5000; // the brake's memory never holds more networks than this
const PLACE_MAX = 64;
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

// ---- The salt of the day (module memory: one day at a time) ----
let saltDay = '';
let saltPromise = null;

function newSalt() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// The salt of a Dar es Salaam day. Memory first; then D1 (SELECT; only when the row is missing, INSERT OR IGNORE and SELECT again, so two
// isolates racing on the first hit of the day still agree on the one row that won). A failure is not remembered: the next hit tries again.
// This relies on the SELECT after the INSERT reading the primary: if D1 read replication (the Sessions API) is ever switched on for this
// database, run these two statements in one session that starts with the primary, or the SELECT could miss the winning row.
export function daySalt(env, day) {
  if (saltPromise && saltDay === day) return saltPromise;
  const p = (async () => {
    const get = () => env.DB.prepare('SELECT salt FROM stats_salt WHERE day = ?').bind(day).first();
    let row = await get();
    if (!row) {
      await env.DB.prepare('INSERT OR IGNORE INTO stats_salt(day, salt) VALUES(?, ?)').bind(day, newSalt()).run();
      row = await get();
    }
    if (!row || typeof row.salt !== 'string' || !row.salt) throw new Error('stats salt missing');
    return row.salt;
  })();
  saltDay = day;
  saltPromise = p;
  p.catch(() => { if (saltPromise === p) { saltPromise = null; saltDay = ''; } });
  return p;
}

// Called by the engage cron (04:00-04:50 UTC = 07:00-07:50 Dar es Salaam): every finished day's salt goes, so a day's salt lives at most
// 7 h 50 min after the day ends. Never throws.
export async function purgeSalts(env, at = Date.now()) {
  try {
    await env.DB.prepare('DELETE FROM stats_salt WHERE day < ?').bind(eatDay(at)).run();
  } catch (err) {
    console.error('stats salt purge failed', err && err.message ? err.message : err);
  }
  if (saltDay && saltDay < eatDay(at)) { saltPromise = null; saltDay = ''; }
}

// ---- Flood brake (module memory, per isolate) ----
const flood = new Map();
function flooded(key, at) {
  let e = flood.get(key);
  if (!e || at - e.t >= FLOOD_WINDOW_MS) {
    if (e) flood.delete(key);
    else if (flood.size >= FLOOD_KEYS) pruneFlood(at);
    e = { t: at, n: 0 };
    flood.set(key, e);
  }
  e.n += 1;
  return e.n > FLOOD_MAX;
}
// Expired windows first; if still full, the oldest keys until 90% (so the scan runs once per 500 new networks, not on every hit).
function pruneFlood(at) {
  for (const [k, e] of flood) if (at - e.t >= FLOOD_WINDOW_MS) flood.delete(k);
  let over = flood.size - Math.floor(FLOOD_KEYS * 0.9);
  if (over <= 0) return;
  for (const k of flood.keys()) {
    flood.delete(k);
    if (--over <= 0) break;
  }
}

// Tests only: forget the salt and the brake (what a new isolate starts with).
export function _resetHitMemory() { saltDay = ''; saltPromise = null; flood.clear(); }
export const _floodSize = () => flood.size;

// ---- The route ----
const place = (v) => (typeof v === 'string' ? v.replace(CONTROL, '').trim().slice(0, PLACE_MAX) : '');
const isPlainObject = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

function write(env, point) {
  try { env.STATS.writeDataPoint(point); } catch (err) { console.error('stats write failed', err && err.message ? err.message : err); }
}
// Automated requests and floods are too many to write one by one (they used up the day's allowance and switched the counter off for readers):
// one in AUTOMATED_SAMPLE is written, weighted so the totals stay right.
export const AUTOMATED_SAMPLE = 50;
function setAside(env, day, hour, path, reason, weight = 1) {
  const blobs = new Array(20).fill('');
  blobs[0] = day;
  blobs[1] = path || '';
  blobs[16] = reason;
  write(env, { indexes: ['x'], blobs, doubles: [weight, hour] });
}

// Parses and checks the body. Returns { ok: false, path } or { ok: true, b, path, rate, u }.
async function readBody(request) {
  let b;
  try { b = await readJson(request, BODY_MAX); } catch { return { ok: false, path: '' }; }
  if (!isPlainObject(b)) return { ok: false, path: '' };
  const path = cleanPath(b.p);
  if ((b.k !== 'v' && b.k !== 'e') || !path) return { ok: false, path: path || '' };
  const rate = RATES.includes(b.n) ? b.n : 1; // a number only: '4' or 64 count as 1
  const u = b.u === undefined || b.u === null ? {} : b.u;
  if (!isPlainObject(u)) return { ok: false, path };
  return { ok: true, b, path, rate, u };
}

export async function hitRoute(request, env, ctx, opts = {}) {
  const { at = Date.now(), cors = {}, random = Math.random } = typeof opts === 'number' ? { at: opts } : opts;
  const done = new Response(null, { status: 204, headers: { 'Cache-Control': 'no-store', ...cors } });
  if (!env.STATS || typeof env.STATS.writeDataPoint !== 'function') return done; // no binding: count nothing, make no salt
  const day = eatDay(at);
  const hour = eatHour(at);

  const body = await readBody(request);
  if (!body.ok) { setAside(env, day, hour, body.path, 'bad_body'); return done; }
  const { b, path, rate, u } = body;

  const ua = request.headers.get('User-Agent') || '';
  if (isAutomated(ua, request.cf)) {
    if (random() < 1 / AUTOMATED_SAMPLE) setAside(env, day, hour, path, 'bot_ua', AUTOMATED_SAMPLE);
    return done;
  }

  let ev = '';
  let ek = '';
  if (b.k === 'e') {
    const key = EVENTS.includes(b.ev) ? eventKey(b.ev, b.ek) : null;
    if (key === null) { setAside(env, day, hour, path, 'unknown_event'); return done; }
    ev = b.ev;
    ek = key;
  }

  const net = visitorNet(request.headers.get('CF-Connecting-IP') || request.headers.get('X-Forwarded-For') || 'unknown');
  const kind = browserClass(ua);
  let salt = '';
  try { salt = await daySalt(env, day); } catch (err) { console.error('stats salt failed', err && err.message ? err.message : err); }
  // the brake's key is the group hash (with no salt, an unsalted hash that only lives in this isolate's memory)
  const groupHash = (await sha(`g|${day}|${net}|${kind}|${salt}`)).slice(0, 12);
  if (flooded(groupHash, at)) {
    if (random() < 1 / AUTOMATED_SAMPLE) setAside(env, day, hour, path, 'flood', AUTOMATED_SAMPLE);
    return done;
  }

  const dnt = request.headers.get('DNT') === '1' || request.headers.get('Sec-GPC') === '1';
  const keepIds = !dnt && !!salt;
  const visitorHash = keepIds ? (await sha(`${day}|${net}|${kind}|${salt}`)).slice(0, 16) : '';

  const ref = refHost(b.r, new URL(siteOrigin(env)).hostname);
  const us = utm(u.s);
  const um = utm(u.m);
  const fam = uaFamily(ua);
  const cf = request.cf || {};
  const flags = [];
  if (b.f === 1) flags.push('404');
  if (b.l === 1) flags.push('land');
  if (dnt) flags.push('dnt');
  if (b.c === 'a') flags.push('ca');
  if (!salt) flags.push('nosalt');

  write(env, {
    indexes: [b.k],
    blobs: [
      day, path, ref, channel({ ref, utmSource: us, utmMedium: um }), us, um, utm(u.c), utm(u.t), screenClass(b.w), fam.browser, fam.os,
      place(cf.country), place(cf.region), place(cf.city), visitorHash, keepIds ? groupHash : '', ev, ek, flags.join(','), '',
    ],
    doubles: [rate, hour],
  });
  return done;
}
