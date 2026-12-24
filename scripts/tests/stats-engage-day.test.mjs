// Stats: one day's engagement figures from the engage Worker's own D1, for the CMS rollup (GET /v1/admin/stats-day).
//   node --no-warnings --test scripts/tests/stats-engage-day.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../worker/src/index.js';
import { makeD1 } from '../lib/d1-shim.mjs';

const ORIGIN = 'https://mayobebros.com';
const ADMIN = 'a-very-long-admin-token-123';
let env;
test.beforeEach(() => { env = { DB: makeD1(), ADMIN_TOKEN: ADMIN, SITE_ORIGIN: ORIGIN, HASH_SALT: 'test-salt' }; });

async function call(path, { auth = ADMIN, ip = '1.1.1.1' } = {}) {
  const headers = { 'CF-Connecting-IP': ip, 'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) Chrome/126 Safari/537.36' };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  const res = await worker.fetch(new Request(`https://api.test${path}`, { method: 'GET', headers }), env, { waitUntil: () => {} });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const T = (iso) => Date.parse(iso);
const run = (sql, ...a) => env.DB.raw.prepare(sql).run(...a);
const comment = (slug, at, { status = 'approved', team = 0, name = 'Asha Juma', email = 'asha@example.com', body = 'Thanks for this article.' } = {}) =>
  run('INSERT INTO comments(slug, parent_id, name, email, body, status, created, ip_hash, cid, team) VALUES(?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?)', slug, name, email, body, status, at, 'cid-' + at, team);
const reaction = (slug, cid, type, at) => run('INSERT INTO reactions(slug, cid, type, created) VALUES(?, ?, ?, ?)', slug, cid, type, at);
const subscriber = (email, { confirmed = null, unsubscribed = null, status = 'active' } = {}) =>
  run('INSERT INTO newsletter_subscribers(email, email_key, status, created, confirmed, unsubscribed) VALUES(?, ?, ?, ?, ?, ?)', email, email, status, T('2026-01-01T00:00:00Z'), confirmed, unsubscribed);
const reads = (slug, day, n, n_pop = 0) => run('INSERT INTO post_reads(slug, day, n, n_pop) VALUES(?, ?, ?, ?)', slug, day, n, n_pop);

test('no token or a wrong token: the same 401 as every admin route', async () => {
  for (const auth of [null, 'wrong-token-wrong-token']) {
    const r = await call('/v1/admin/stats-day?day=2026-12-10', { auth });
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, (await call('/v1/admin/popular', { auth })).json, 'same refusal as /v1/admin/popular');
  }
});

test('the route counts toward the admin ceiling of 600 calls per 10 minutes (70 in a row pass: the old limit of 60 is gone)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 23, 12, 5) }); // inside one 10-minute window
  for (let i = 0; i < 70; i++) assert.equal((await call('/v1/admin/stats-day?day=2026-12-10', { ip: '9.9.9.9' })).status, 200);
  assert.equal(run("UPDATE hits SET n = 600 WHERE k LIKE 'adm:%' AND n = 70").changes, 1, 'the 70 calls are one counter; now as if 600 were made in this window');
  assert.equal((await call('/v1/admin/stats-day?day=2026-12-10', { ip: '9.9.9.9' })).status, 429);
  assert.equal((await call('/v1/admin/stats-day?day=2026-12-10', { ip: '8.8.8.8' })).status, 200, 'another network is not affected');
});

test('a missing, malformed, impossible or future day is a 400', async () => {
  const tomorrow = new Date(Date.now() + 3 * 3600e3 + 86400e3).toISOString().slice(0, 10); // the day after today in Dar es Salaam
  for (const q of ['', '?day=', '?day=2026-1-10', '?day=2026-02-30', '?day=2026-13-01', '?day=20261210', '?day=2026-12-10T00', '?day=abcd-ef-gh', `?day=${tomorrow}`, '?day=2026-12-10&day=2026-12-11']) {
    const r = await call('/v1/admin/stats-day' + q);
    assert.equal(r.status, 400, q);
    assert.equal(typeof r.json.error, 'string');
  }
  const today = new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
  assert.equal((await call('/v1/admin/stats-day?day=' + today)).status, 200, 'today (still running) is allowed');
});

test('a day with no data answers zeros and empty lists, never null', async () => {
  const r = await call('/v1/admin/stats-day?day=2026-12-10');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, {
    source: 'engage', day: '2026-12-10', tz: 'Africa/Dar_es_Salaam',
    comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 },
    reads: { utcDay: '2026-12-10', rows: [] },
  });
});

test('Dar es Salaam day bounds: 20:59 UTC is still the 10th, 21:00 and 21:01 UTC are the 11th; held, spam and team rows are not counted', async () => {
  comment('alpha-post', T('2026-12-09T21:00:00.000Z')); // 00:00 EAT on the 10th: first instant of the 10th
  comment('alpha-post', T('2026-12-10T20:59:00.000Z')); // 23:59 EAT on the 10th
  comment('alpha-post', T('2026-12-10T20:59:59.999Z')); // last instant of the 10th
  comment('alpha-post', T('2026-12-10T21:00:00.000Z')); // 00:00 EAT on the 11th
  comment('alpha-post', T('2026-12-10T21:01:00.000Z'));
  comment('alpha-post', T('2026-12-10T21:30:00.000Z'));
  comment('beta-post', T('2026-12-09T20:59:59.999Z')); // the 9th
  comment('beta-post', T('2026-12-10T10:00:00.000Z'));
  comment('beta-post', T('2026-12-10T11:00:00.000Z'), { status: 'pending' });
  comment('beta-post', T('2026-12-10T11:00:00.000Z'), { status: 'spam' });
  comment('beta-post', T('2026-12-10T11:00:00.000Z'), { status: 'deleted' });
  comment('beta-post', T('2026-12-10T12:00:00.000Z'), { team: 1, name: 'Mayobe Bros Team', email: null });

  const d10 = (await call('/v1/admin/stats-day?day=2026-12-10')).json;
  assert.deepEqual(d10.comments, [{ slug: 'alpha-post', n: 3 }, { slug: 'beta-post', n: 1 }]);
  const d11 = (await call('/v1/admin/stats-day?day=2026-12-11')).json;
  assert.deepEqual(d11.comments, [{ slug: 'alpha-post', n: 3 }]);
  const d9 = (await call('/v1/admin/stats-day?day=2026-12-09')).json;
  assert.deepEqual(d9.comments, [{ slug: 'beta-post', n: 1 }]);
});

test('reactions per post and type, sign-ups confirmed and unsubscribed, all on Dar es Salaam days', async () => {
  reaction('alpha-post', 'c1', 'like', T('2026-12-10T05:00:00Z'));
  reaction('alpha-post', 'c2', 'like', T('2026-12-10T20:59:59.999Z'));
  reaction('alpha-post', 'c3', 'sad', T('2026-12-09T21:00:00Z'));
  reaction('alpha-post', 'c4', 'like', T('2026-12-10T21:00:00Z')); // the 11th
  reaction('beta-post', 'c1', 'amazed', T('2026-12-10T08:00:00Z'));
  subscriber('a@example.com', { confirmed: T('2026-12-10T06:00:00Z') });
  subscriber('b@example.com', { confirmed: T('2026-12-10T21:30:00Z') }); // the 11th
  subscriber('c@example.com', { confirmed: T('2026-11-01T06:00:00Z'), unsubscribed: T('2026-12-09T22:00:00Z'), status: 'unsubscribed' }); // 01:00 EAT on the 10th
  subscriber('d@example.com', { confirmed: T('2026-12-10T07:00:00Z'), unsubscribed: T('2026-12-10T08:00:00Z'), status: 'unsubscribed' });
  subscriber('e@example.com', { status: 'pending' });

  const r = (await call('/v1/admin/stats-day?day=2026-12-10')).json;
  assert.deepEqual(r.reactions, [{ slug: 'alpha-post', type: 'like', n: 2 }, { slug: 'alpha-post', type: 'sad', n: 1 }, { slug: 'beta-post', type: 'amazed', n: 1 }]);
  assert.deepEqual(r.signups, { confirmed: 2, unsubscribed: 2 });
  const r11 = (await call('/v1/admin/stats-day?day=2026-12-11')).json;
  assert.deepEqual(r11.reactions, [{ slug: 'alpha-post', type: 'like', n: 1 }]);
  assert.deepEqual(r11.signups, { confirmed: 1, unsubscribed: 0 });
});

test('reads come from post_reads for the same date string, labelled as a UTC day (a read at 21:30 UTC on the 10th stays on the 10th)', async () => {
  // a read at 21:30 UTC on the 10th is written under day "2026-12-10" by countRead (UTC day); the comment made at the same instant is the 11th
  reads('alpha-post', '2026-12-10', 7, 2);
  reads('beta-post', '2026-12-10', 12);
  reads('alpha-post', '2026-12-11', 3);
  comment('alpha-post', T('2026-12-10T21:30:00Z'));
  const r = (await call('/v1/admin/stats-day?day=2026-12-10')).json;
  assert.deepEqual(r.reads, { utcDay: '2026-12-10', rows: [{ slug: 'beta-post', n: 12 }, { slug: 'alpha-post', n: 7 }] });
  assert.deepEqual(r.comments, []);
  const r11 = (await call('/v1/admin/stats-day?day=2026-12-11')).json;
  assert.deepEqual(r11.reads.rows, [{ slug: 'alpha-post', n: 3 }]);
  assert.deepEqual(r11.comments, [{ slug: 'alpha-post', n: 1 }]);
});

test('the answer holds counts and slugs only: no name, email, body, address or visitor key anywhere (deep scan)', async () => {
  comment('alpha-post', T('2026-12-10T10:00:00Z'), { name: 'Secret Name', email: 'secret@example.com', body: 'Secret body text here' });
  reaction('alpha-post', 'cid-secret', 'like', T('2026-12-10T10:00:00Z'));
  subscriber('subscriber-secret@example.com', { confirmed: T('2026-12-10T10:00:00Z') });
  reads('alpha-post', '2026-12-10', 2);
  const r = await call('/v1/admin/stats-day?day=2026-12-10');
  const allowed = new Set(['source', 'day', 'tz', 'comments', 'reactions', 'signups', 'reads', 'slug', 'n', 'type', 'confirmed', 'unsubscribed', 'utcDay', 'rows']);
  const scan = (v, at) => {
    if (Array.isArray(v)) return v.forEach((x, i) => scan(x, `${at}[${i}]`));
    if (v && typeof v === 'object') {
      for (const [k, x] of Object.entries(v)) {
        assert.ok(!/email|name|body|ip|cid|hash|address/i.test(k), `${at}.${k}: no personal key`);
        assert.ok(allowed.has(k), `${at}.${k}: unexpected key`);
        scan(x, `${at}.${k}`);
      }
      return;
    }
    assert.ok(v !== null && v !== undefined, `${at}: never null`);
    if (typeof v === 'string') assert.doesNotMatch(v, /secret|@/i, `${at}: no personal text`);
  };
  scan(r.json, '$');
  assert.doesNotMatch(JSON.stringify(r.json), /Secret|example\.com|cid-secret/);
});
