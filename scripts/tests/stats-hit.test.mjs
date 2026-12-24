// Stats counter: POST /v1/hit, the one-day salt and the Analytics Engine data point (worker/src/hit.js).
//   node --no-warnings --test scripts/tests/stats-hit.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../worker/src/index.js';
import { makeD1 } from '../lib/d1-shim.mjs';
import { hitRoute, daySalt, purgeSalts, FLOOD_MAX, FLOOD_KEYS, BODY_MAX, RATES, _resetHitMemory, _floodSize } from '../../worker/src/hit.js';
import { eatDay, eatHour } from '../../worker/src/stats.js';

const ORIGIN = 'https://mayobebros.com';
const PHONE = 'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 Chrome/126 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1';
const fakeAE = () => ({ points: [], writeDataPoint(p) { this.points.push(p); } });
let env;
test.beforeEach(() => {
  _resetHitMemory();
  env = { DB: makeD1(), SITE_ORIGIN: ORIGIN, STATS: fakeAE() };
});

const VIEW = { k: 'v', p: '/post/guides/alpha-post/', r: 'https://www.google.com/', w: 390, n: 1 };

function req(body, { origin = ORIGIN, ip = '41.59.1.2', ua = PHONE, cf, raw, extra = {} } = {}) {
  const headers = { 'CF-Connecting-IP': ip, 'User-Agent': ua, 'Content-Type': 'text/plain;charset=UTF-8', ...extra };
  if (origin) headers.Origin = origin;
  const r = new Request('https://api.test/v1/hit', { method: 'POST', headers, body: raw !== undefined ? raw : JSON.stringify(body) });
  if (cf) Object.defineProperty(r, 'cf', { value: cf });
  return r;
}
async function call(body, opts) {
  const res = await worker.fetch(req(body, opts), env, { waitUntil: () => {} });
  return { status: res.status, text: await res.text(), res };
}
const pts = () => env.STATS.points;
const last = () => pts()[pts().length - 1];

test('a valid view writes exactly one point with the documented layout, and the answer is 204 with no body', async () => {
  const before = Date.now();
  const r = await call({ ...VIEW, p: '/post/guides/alpha-post/?utm_source=x#top', u: { s: 'WhatsApp', m: 'social', c: 'exam-2025', t: 'btn' }, n: 4, l: 1, c: 'a' }, { cf: { country: 'TZ', region: 'Dar es Salaam', city: 'Dar es Salaam' } });
  assert.equal(r.status, 204);
  assert.equal(r.text, '');
  assert.equal(r.res.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(pts().length, 1);
  const p = pts()[0];
  assert.deepEqual(Object.keys(p).sort(), ['blobs', 'doubles', 'indexes']);
  assert.deepEqual(p.indexes, ['v']);
  assert.equal(p.blobs.length, 20);
  assert.equal(p.doubles.length, 2);
  const [day, path, ref, chan, us, um, uc, ut, scr, br, os, country, region, city, vh, gh, ev, ek, flags, spare] = p.blobs;
  assert.equal(day, eatDay(before));
  assert.equal(path, '/post/guides/alpha-post/');
  assert.equal(ref, 'www.google.com');
  assert.equal(chan, 'whatsapp', 'UTM source wins over the referrer');
  assert.deepEqual([us, um, uc, ut], ['whatsapp', 'social', 'exam-2025', 'btn']);
  assert.equal(scr, 'phone');
  assert.deepEqual([br, os], ['chrome', 'android']);
  assert.deepEqual([country, region, city], ['TZ', 'Dar es Salaam', 'Dar es Salaam']);
  assert.match(vh, /^[0-9a-f]{16}$/);
  assert.match(gh, /^[0-9a-f]{12}$/);
  assert.notEqual(vh.slice(0, 12), gh);
  assert.deepEqual([ev, ek], ['', '']);
  assert.equal(flags, 'land,ca');
  assert.equal(spare, '');
  assert.deepEqual(p.doubles, [4, eatHour(before)]);
});

test('missing referrer, screen and place give empty or unknown values, never undefined', async () => {
  await call({ k: 'v', p: '/' });
  const b = last().blobs;
  assert.deepEqual([b[1], b[2], b[3], b[8], b[11], b[12], b[13]], ['/', '', 'direct', 'unknown', '', '', '']);
  assert.equal(last().doubles[0], 1, 'no rate sent = 1');
  assert.ok(b.every((x) => typeof x === 'string'));
});

test('the visitor hash: same network + browser kind + day = same hash; another network differs; a new day salt differs', async () => {
  await call(VIEW);
  await call({ ...VIEW, p: '/about/' });
  await call(VIEW, { ua: PHONE.replace('Chrome/126', 'Chrome/127') });
  const [a, b, c] = pts().map((p) => p.blobs[14]);
  assert.equal(a, b, 'the visitor hash does not depend on the page');
  assert.equal(a, c, 'a changed version of the same kind of browser is the same visitor');
  await call(VIEW, { ip: '41.59.9.9' });
  assert.notEqual(last().blobs[14], a, 'another network is another visitor');
  await call(VIEW, { ua: IPHONE });
  assert.notEqual(last().blobs[14], a, 'another kind of browser is another visitor');
  env.DB.raw.prepare('DELETE FROM stats_salt').run();
  _resetHitMemory(); // a new isolate (the salt row is gone, as after the cron)
  await call(VIEW);
  assert.notEqual(last().blobs[14], a, 'a new salt gives a new hash');
});

test('an IPv6 visitor and another address in the same /64 are the same visitor; another /64 is not', async () => {
  await call(VIEW, { ip: '2c0f:fe38:2101:4a00::1' });
  await call(VIEW, { ip: '2c0f:fe38:2101:4a00:dead:beef:1:2' });
  await call(VIEW, { ip: '2c0f:fe38:2101:4a01::1' });
  const [a, b, c] = pts().map((p) => p.blobs[14]);
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('the day salt: made once per Dar es Salaam day, kept in memory, read from D1 by a second isolate', async () => {
  const at = Date.parse('2026-12-13T10:00:00Z');
  const day = eatDay(at);
  const s1 = await daySalt(env, day);
  assert.match(s1, /^[A-Za-z0-9_-]{43}$/, '32 random bytes as base64url');
  let reads = 0;
  const realPrepare = env.DB.prepare;
  env.DB.prepare = (sql) => { reads++; return realPrepare(sql); };
  assert.equal(await daySalt(env, day), s1);
  assert.equal(reads, 0, 'a cached salt costs no D1 call');
  _resetHitMemory();
  assert.equal(await daySalt(env, day), s1, 'a second isolate gets the same salt from D1');
  env.DB.prepare = realPrepare;
  const rows = env.DB.raw.prepare('SELECT day FROM stats_salt').all();
  assert.deepEqual(rows.map((r) => r.day), [day]);
  const next = await daySalt(env, eatDay(at + 86400000));
  assert.notEqual(next, s1, 'each day its own salt');
});

test('two first calls at once in one isolate agree on one salt', async () => {
  const [a, b] = await Promise.all([daySalt(env, '2026-12-13'), daySalt(env, '2026-12-13')]);
  assert.equal(a, b);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM stats_salt').get().n, 1);
});

test('two isolates racing on the first hit of the day converge on the one row that won', async () => {
  const day = '2026-12-13';
  const realPrepare = env.DB.prepare;
  let raced = false;
  // isolate B writes its own salt between isolate A's first SELECT (no row) and A's INSERT OR IGNORE
  env.DB.prepare = (sql) => {
    if (!raced && /^INSERT OR IGNORE INTO stats_salt/.test(sql)) {
      raced = true;
      env.DB.raw.prepare('INSERT INTO stats_salt(day, salt) VALUES(?, ?)').run(day, 'salt-of-isolate-b');
    }
    return realPrepare(sql);
  };
  assert.equal(await daySalt(env, day), 'salt-of-isolate-b');
  assert.ok(raced);
  env.DB.prepare = realPrepare;
  _resetHitMemory();
  assert.equal(await daySalt(env, day), 'salt-of-isolate-b', 'and isolate B (fresh memory) reads the same');
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM stats_salt').get().n, 1);
});

test('purgeSalts removes every finished Dar es Salaam day and keeps today', async () => {
  // the cron runs 04:00-04:50 UTC = 07:00-07:50 in Dar es Salaam
  const cron = Date.parse('2026-12-13T04:00:00Z');
  await daySalt(env, '2026-12-11');
  await daySalt(env, '2026-12-12');
  const today = await daySalt(env, '2026-12-13');
  await purgeSalts(env, cron);
  assert.deepEqual(env.DB.raw.prepare('SELECT day FROM stats_salt').all().map((r) => r.day), ['2026-12-13']);
  _resetHitMemory();
  assert.equal(await daySalt(env, '2026-12-13'), today);
  const brokenEnv = { DB: { prepare() { throw new Error('d1 down'); } } };
  await purgeSalts(brokenEnv, cron); // never throws
});

test('the day turns at 21:00 UTC (midnight in Dar es Salaam)', async () => {
  const a = Date.parse('2026-12-12T20:59:59Z');
  const b = Date.parse('2026-12-12T21:00:00Z');
  await hitRoute(req(VIEW), env, {}, a);
  await hitRoute(req(VIEW), env, {}, b);
  assert.deepEqual(pts().map((p) => p.blobs[0]), ['2026-12-12', '2026-12-13']);
  assert.deepEqual(pts().map((p) => p.doubles[1]), [23, 0]);
  assert.notEqual(pts()[0].blobs[14], pts()[1].blobs[14], 'a new day, a new salt, a new hash');
});

test('Do Not Track / GPC comes from the request headers: no visitor or group hash and the dnt flag', async () => {
  for (const extra of [{ DNT: '1' }, { 'Sec-GPC': '1' }, { DNT: '1', 'Sec-GPC': '1' }]) {
    await call({ ...VIEW, f: 1 }, { extra });
    const b = last().blobs;
    assert.deepEqual(last().indexes, ['v']);
    assert.equal(b[14], '');
    assert.equal(b[15], '', 'the group hash is an identity too, so it is not kept either');
    assert.equal(b[18], '404,dnt');
  }
});

test('a body field d=1 alone changes nothing (a script cannot claim DNT to drop its group hash); header and field together = DNT', async () => {
  await call({ ...VIEW, d: 1 });
  assert.match(last().blobs[14], /^[0-9a-f]{16}$/);
  assert.match(last().blobs[15], /^[0-9a-f]{12}$/);
  assert.equal(last().blobs[18], '');
  await call({ ...VIEW, d: 1 }, { extra: { 'Sec-GPC': '1' } });
  assert.deepEqual([last().blobs[14], last().blobs[15], last().blobs[18]], ['', '', 'dnt']);
  await call(VIEW, { extra: { DNT: '0', 'Sec-GPC': '0' } });
  assert.match(last().blobs[14], /^[0-9a-f]{16}$/, 'DNT: 0 is not a request to be left out');
});

test('the rate: only 1, 2 or 4 are taken; anything else counts as 1 and the view still counts', async () => {
  assert.deepEqual(RATES, [1, 2, 4]);
  for (const n of [1, 2, 4]) { await call({ ...VIEW, n }); assert.deepEqual([last().indexes[0], last().doubles[0]], ['v', n]); }
  for (const n of [64, 0, 3, '4', NaN, -1, 1.5, 1e9, null, true, [4], { n: 4 }]) {
    await call({ ...VIEW, n });
    assert.deepEqual([last().indexes[0], last().doubles[0]], ['v', 1], `n=${JSON.stringify(n)}`);
  }
  await call(VIEW, { raw: '{"k":"v","p":"/","n":NaN}' });
  assert.equal(last().blobs[16], 'bad_body', 'NaN is not JSON at all');
  assert.equal(last().doubles[0], 1);
});

// automated requests are written one in 50 at random: the tests that look at their point make the draw succeed
async function drawn(run) {
  const real = Math.random;
  Math.random = () => 0;
  try { return await run(); } finally { Math.random = real; }
}

test('set-aside points never carry the client\'s rate', async () => {
  await drawn(() => call({ ...VIEW, n: 4 }, { ua: 'curl/8.5.0' }));
  await call({ k: 'e', p: '/', ev: 'nope', n: 4 });
  await call({ k: 'z', p: '/', n: 4 });
  assert.deepEqual(pts().map((p) => [p.indexes[0], p.doubles[0]]), [['x', 50], ['x', 1], ['x', 1]]);
  const at = Date.parse('2026-12-13T10:00:00Z');
  for (let i = 0; i <= FLOOD_MAX; i++) await drawn(() => hitRoute(req({ ...VIEW, n: 4 }), env, {}, at + i));
  assert.deepEqual([last().blobs[16], last().doubles[0]], ['flood', 50]);
});

test('bots and bare scripts are set aside as x/bot_ua and still answered 204', async () => {
  for (const ua of ['Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)', 'curl/8.5.0', '', 'Mozilla/5.0 HeadlessChrome/126.0 Safari/537.36']) {
    const r = await drawn(() => call(VIEW, { ua }));
    assert.equal(r.status, 204);
    assert.equal(r.text, '');
  }
  assert.equal(pts().length, 4);
  for (const p of pts()) {
    assert.deepEqual(p.indexes, ['x']);
    assert.equal(p.blobs[16], 'bot_ua');
    assert.equal(p.blobs[14], '');
    assert.equal(p.blobs[15], '');
  }
});

test('programs are not counted: a verified crawler, a server network posing as Chrome, and only one in 50 is written', async () => {
  const chrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36';
  const programs = [
    { ua: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ShapBot/0.1.0', cf: { verifiedBotCategory: 'AI Search', asn: 396982, country: 'US' } },
    { ua: 'Mozilla/5.0 (compatible; ExaSearchBot/1.0; +https://crawler.exa.ai/)', cf: { verifiedBotCategory: 'Search Engine Crawler', asn: 16509 } },
    { ua: chrome, cf: { asn: 132203, country: 'SG' } },
  ];
  for (const p of programs) await drawn(() => call(VIEW, p));
  assert.deepEqual(pts().map((p) => [p.indexes[0], p.blobs[16], p.doubles[0]]), [['x', 'bot_ua', 50], ['x', 'bot_ua', 50], ['x', 'bot_ua', 50]]);
  const real = Math.random;
  Math.random = () => 0.5; // not drawn: nothing is written, so the day's allowance is not used up
  try { for (const p of programs) assert.equal((await call(VIEW, p)).status, 204); } finally { Math.random = real; }
  assert.equal(pts().length, 3);
  // a phone on a Tanzanian mobile network and a reader behind iCloud Private Relay (Cloudflare's network) are people
  await call(VIEW, { cf: { asn: 36908, country: 'TZ' } });
  await call(VIEW, { ip: '104.28.1.1', cf: { asn: 13335, country: 'TZ' } });
  assert.deepEqual(pts().slice(3).map((p) => p.indexes[0]), ['v', 'v']);
});

test('the person signal: event alive with key 1 or 2, nothing else', async () => {
  for (const ek of ['1', '2']) {
    await call({ k: 'e', p: '/', ev: 'alive', ek, n: 1 });
    assert.deepEqual([last().indexes[0], last().blobs[16], last().blobs[17]], ['e', 'alive', ek]);
    assert.ok(last().blobs[14], 'a visitor hash, so people can be counted once');
  }
  await call({ k: 'e', p: '/', ev: 'alive', ek: '3', n: 1 });
  assert.equal(last().blobs[16], 'unknown_event');
});

test('bad bodies are set aside as x/bad_body: too long, not JSON, not an object, wrong kind, bad path, bad rate', async () => {
  const long = JSON.stringify({ ...VIEW, pad: 'a'.repeat(BODY_MAX) }).slice(0, BODY_MAX + 1);
  assert.equal(long.length, 1001);
  const bodies = [
    { raw: long }, { raw: 'not json' }, { raw: '[1,2]' }, { raw: 'null' }, { raw: '"text"' }, { raw: '' },
    { body: { ...VIEW, k: 'z' } }, { body: { ...VIEW, p: 'https://evil.example/' } }, { body: { ...VIEW, p: '//evil.example/x' } },
    { body: { ...VIEW, p: 12 } }, { body: { ...VIEW, u: 'x' } },
    { raw: '{"k":"v","p":"/","__proto__":{"polluted":1}}' },
  ];
  for (const b of bodies) {
    const r = await call(b.body, { raw: b.raw });
    assert.equal(r.status, 204, JSON.stringify(b).slice(0, 80));
  }
  assert.equal(({}).polluted, undefined);
  assert.equal(pts().length, bodies.length, 'every body leaves one point');
  for (const p of pts().slice(0, -1)) {
    assert.deepEqual(p.indexes, ['x']);
    assert.equal(p.blobs[16], 'bad_body');
  }
  assert.deepEqual(last().indexes, ['v']);
});

test('a body announcing more than 4x the limit is set aside without being read', async () => {
  let read = false;
  const r = { headers: new Headers({ Origin: ORIGIN, 'User-Agent': PHONE, 'Content-Length': '5000' }), text: async () => { read = true; return 'x'; } };
  const res = await hitRoute(r, env, {});
  assert.equal(res.status, 204);
  assert.equal(read, false);
  assert.equal(last().blobs[16], 'bad_body');
});

test('events: a known kind with a good key is kind e; anything else is x/unknown_event', async () => {
  await call({ k: 'e', p: '/post/x/', ev: 'pdf_open', ek: 'ABCDEF0123456789' });
  await call({ k: 'e', p: '/search/', ev: 'search', ek: '  NECTA   Results ' });
  await call({ k: 'e', p: '/post/x/', ev: 'results_cand', ek: 'csee-2025' });
  assert.deepEqual(pts().map((p) => [p.indexes[0], p.blobs[16], p.blobs[17]]), [
    ['e', 'pdf_open', 'abcdef0123456789'], ['e', 'search', 'necta results'], ['e', 'results_cand', 'csee-2025'],
  ]);
  await call({ k: 'e', p: '/post/x/', ev: 'download_all', ek: 'x' });
  await call({ k: 'e', p: '/post/x/', ev: 'results_cand', ek: 'S0101/0045' });
  await call({ k: 'e', p: '/post/x/' });
  for (const p of pts().slice(3)) {
    assert.deepEqual(p.indexes, ['x']);
    assert.equal(p.blobs[16], 'unknown_event');
    assert.equal(p.blobs[17], '', 'the refused value is never kept');
  }
  await call({ k: 'e', p: '/search/', ev: 'search', ek: 'S0101/0045/2025' });
  assert.equal(last().blobs[17], '(number or address removed)');
  await call({ ...VIEW, ev: 'search', ek: 'ignored on a view' });
  assert.deepEqual([last().indexes[0], last().blobs[16], last().blobs[17]], ['v', '', '']);
});

test('flood brake: the 61st hit in a minute from one network + browser kind is x/flood; another network is unaffected', async () => {
  const at = Date.parse('2026-12-13T10:00:00Z');
  for (let i = 0; i < FLOOD_MAX + 1; i++) await drawn(() => hitRoute(req(VIEW), env, {}, at + i * 100));
  assert.equal(FLOOD_MAX, 60);
  assert.equal(pts().length, 61);
  assert.ok(pts().slice(0, 60).every((p) => p.indexes[0] === 'v'));
  assert.deepEqual([last().indexes[0], last().blobs[16], last().blobs[14]], ['x', 'flood', '']);
  await hitRoute(req(VIEW, { ip: '41.59.7.7' }), env, {}, at + 7000);
  assert.equal(last().indexes[0], 'v');
  await hitRoute(req(VIEW), env, {}, at + 61000);
  assert.equal(last().indexes[0], 'v', 'a new minute starts again');
  // DNT hits are braked too (in memory only)
  _resetHitMemory();
  for (let i = 0; i < FLOOD_MAX + 1; i++) await drawn(() => hitRoute(req({ ...VIEW, d: 1 }), env, {}, at + i));
  assert.equal(last().blobs[16], 'flood');
});

test('the flood map never holds more than 5,000 networks', async () => {
  const at = Date.parse('2026-12-13T10:00:00Z');
  for (let i = 0; i < FLOOD_KEYS + 300; i++) await hitRoute(req(VIEW, { ip: `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` }), env, {}, at);
  assert.ok(_floodSize() <= FLOOD_KEYS, `size ${_floodSize()}`);
});

test('another origin gets 403 and writes nothing; no Origin too', async () => {
  assert.equal((await call(VIEW, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call(VIEW, { origin: null })).status, 403);
  assert.equal(pts().length, 0);
});

test('no STATS binding: 204 and nothing written, not even a salt', async () => {
  delete env.STATS;
  const r = await call(VIEW);
  assert.equal(r.status, 204);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM stats_salt').get().n, 0);
});

test('a failing writeDataPoint or salt store never fails the request', async () => {
  env.STATS = { writeDataPoint() { throw new Error('AE down'); } };
  assert.equal((await call(VIEW)).status, 204);
  env.STATS = fakeAE();
  _resetHitMemory();
  env.DB = { prepare() { throw new Error('d1 down'); } };
  const r = await call(VIEW);
  assert.equal(r.status, 204);
  assert.deepEqual([last().indexes[0], last().blobs[14], last().blobs[15], last().blobs[18]], ['v', '', '', 'nosalt'], 'the view still counts, with no hash');
});

test('no blob holds the IP address, the User-Agent, a query string or a fragment', async () => {
  const ip = '41.59.123.45';
  await call({ ...VIEW, p: '/post/a/?cand=S0101-0001#x', r: 'https://www.google.com/search?q=secret#frag', u: { s: 'a?b', m: 'c#d' } }, { ip, cf: { country: 'TZ' } });
  await call({ k: 'e', p: '/search/?q=hi', ev: 'search', ek: 'hello' }, { ip });
  await call(VIEW, { ip, ua: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' });
  await call({ ...VIEW, p: '/x/?a=1' }, { ip, raw: '{"k":"v","p":"/x/?a=1","n":0}' });
  assert.equal(last().blobs[1], '/x/', 'a set-aside point keeps the clean path only');
  // (a search term is the reader's own words, cleaned by cleanTerm in stats.js; a "?" typed in it is not a query string)
  for (const p of pts()) for (const b of p.blobs) {
    assert.ok(!b.includes(ip) && !b.includes('41.59'), b);
    assert.ok(!b.includes('Mozilla') && !b.includes('Android 14'), b);
    assert.ok(!b.includes('?') && !b.includes('#'), b);
  }
});

test('blobs stay small: total under the 16 KB data-point limit, place names cut and cleaned', async () => {
  await call(VIEW, { cf: { country: 'TZ', region: 'R'.repeat(500), city: 'C\u0000ity' } });
  const b = last().blobs;
  assert.ok(b[12].length <= 64);
  assert.equal(b[13], 'City');
  assert.ok(new TextEncoder().encode(b.join('')).length < 16 * 1024);
  assert.ok(new TextEncoder().encode(last().indexes[0]).length <= 96);
});

test('CPU: 1,000 hits through the route average under 2 ms each in Node', async () => {
  const at = Date.parse('2026-12-13T10:00:00Z');
  await hitRoute(req(VIEW), env, {}, at); // the salt is made once
  const reqs = Array.from({ length: 1000 }, (_, i) => req({ ...VIEW, p: `/post/guides/p-${i}/` }, { ip: `41.60.${(i >> 8) & 255}.${i & 255}` }));
  const t0 = performance.now();
  for (const r of reqs) await hitRoute(r, env, {}, at);
  const avg = (performance.now() - t0) / 1000;
  assert.ok(avg < 2, `average ${avg.toFixed(3)} ms`);
  console.log(`# hit route average ${avg.toFixed(3)} ms over 1,000 calls`);
});

test('a flood is written one time in 50 with weight 50, so a script cannot fill the day\'s allowance', async () => {
  const at = Date.parse('2026-12-13T10:00:00Z');
  for (let i = 0; i < FLOOD_MAX; i++) await hitRoute(req(VIEW), env, {}, { at: at + i });
  assert.equal(pts().length, FLOOD_MAX);
  await hitRoute(req(VIEW), env, {}, { at: at + 100, random: () => 0.5 });
  assert.equal(pts().length, FLOOD_MAX, 'not drawn: nothing written');
  await hitRoute(req(VIEW), env, {}, { at: at + 101, random: () => 0.001 });
  assert.deepEqual([last().indexes[0], last().blobs[16], last().doubles[0]], ['x', 'flood', 50]);
});
