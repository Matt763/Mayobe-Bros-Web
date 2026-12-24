// Newsletter Worker routes (subscribe, confirm) against the SQLite-backed D1 shim.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import fs from 'node:fs';
import { canonicalEmail } from '../../worker/src/util.js';
import worker from '../../worker/src/index.js';
import { unsubscribeKit, runNewsletter, BATCHES, GUIDES_SLUG_RE } from '../../worker/src/newsletter.js';
import { cleanSolutions, SOLUTIONS_KEY } from '../../worker/src/solutions.js';
import { takeBudget } from '../../worker/src/mail.js';
import { makeD1 } from '../lib/d1-shim.mjs';

const ORIGIN = 'https://mayobebros.com';
const realFetch = globalThis.fetch;
const FIXTURE = [
  { s: 'old-one', t: 'Old One', u: '/post/old-one/', e: 'Old excerpt', c: 'Educational', d: '2026-01-01', i: '/assets/posts/a.webp', m: '0a0a0a0a', a: 'Alt old' },
  { s: 'new-one', t: 'New One', u: '/post/new-one/', e: 'New excerpt', c: 'Educational', d: '2026-10-30', i: '/assets/posts/b.webp', m: '0b0b0b0b', a: 'Alt new' },
  { s: 'mid-one', t: 'Mid One', u: '/post/mid-one/', e: 'Mid excerpt', c: 'Jobs and Internships', d: '2026-06-01', i: '/assets/posts/c.webp', m: '0c0c0c0c', w: '1c1c1c1c', a: 'Alt mid' },
  { s: 'older-one', t: 'Older One', u: '/post/older-one/', e: 'Older excerpt', c: 'Educational', d: '2026-03-01', i: '/assets/posts/d.webp', m: '0d0d0d0d', a: 'Alt older' },
  { s: 'future-one', t: 'Future One', u: '/post/future-one/', e: 'Future excerpt', c: 'Educational', d: '2999-01-01', i: '/assets/posts/e.webp', m: '0e0e0e0e', a: 'Alt future' },
];
let env;
let sent = [];
let resendMode = 'ok';
let pendingMail = [];
let searchList = FIXTURE; // what /data/search.json answers
let searchMode = 'ok'; // 'ok' | 'fail' (HTTP 500) | 'throw'
let solutionsBody = null; // what /data/solutions.json answers: null = 404, an Error = the site is down, a string as it is, anything else as JSON
let solutionsReads = 0; // how often it was asked for
let solutionsGate = null; // optional function whose promise its answer waits for (makes two calls overlap)
let resendFn = null; // optional (callNumber, body) => Response, or throws; replaces the default 200
let onFetch = null; // optional hook called for every fetch (counts subrequests)
test.before(() => {
  globalThis.fetch = async (u, init) => {
    if (onFetch) onFetch(String(u));
    if (String(u).endsWith('/data/search.json')) {
      if (searchMode === 'throw') throw new Error('site down');
      if (searchMode === 'fail') return new Response('oops', { status: 500 });
      return new Response(JSON.stringify(searchList), { status: 200 });
    }
    if (String(u) === `${ORIGIN}/data/solutions.json`) {
      solutionsReads++;
      if (solutionsGate) await solutionsGate();
      if (solutionsBody instanceof Error) throw solutionsBody;
      if (solutionsBody === null) return new Response('<!DOCTYPE html><title>Page not found</title>', { status: 404 });
      return new Response(typeof solutionsBody === 'string' ? solutionsBody : JSON.stringify(solutionsBody), { status: 200 });
    }
    if (String(u) === 'https://api.resend.com/emails') {
      sent.push({ body: JSON.parse(init.body), headers: init.headers });
      if (resendFn) return resendFn(sent.length, JSON.parse(init.body));
      if (resendMode === 'throw') throw new Error('network down');
      return new Response(JSON.stringify({ id: `msg_${sent.length}` }), { status: 200 });
    }
    return new Response('{}', { status: 404 });
  };
});
test.after(() => { globalThis.fetch = realFetch; });
const flushMail = async () => { while (pendingMail.length) await Promise.all(pendingMail.splice(0)); };
test.afterEach(flushMail);
test.beforeEach(() => { sent = []; resendMode = 'ok'; pendingMail = []; searchList = FIXTURE; searchMode = 'ok'; solutionsBody = null; solutionsReads = 0; solutionsGate = null; resendFn = null; onFetch = null; env = { DB: makeD1(), SITE_ORIGIN: ORIGIN, RESEND_API_KEY: 're_test_key', API_ORIGIN: 'https://worker.test', HOLIDAY_CARD: 'off' }; });

async function call(path, { body, origin = ORIGIN, ip = '1.1.1.1' } = {}) {
  const headers = { 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' };
  if (origin) headers.Origin = origin;
  const res = await worker.fetch(new Request(`https://api.test${path}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) }), env, { waitUntil: (p) => { pendingMail.push(p); } });
  const text = await res.text();
  await flushMail();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}
const sub = (email, over = {}, opts = {}) => call('/v1/newsletter/subscribe', { body: { email, website: '', elapsed: 10000, ...over }, ...opts });
const sha = (s) => createHash('sha256').update(s).digest('hex');
const rows = (sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const tokenFrom = (msg, mark) => new RegExp(`${mark.replace('/', '\\/')}([A-Za-z0-9_-]{32,64})`).exec(msg.body.html)?.[1];

test('subscribe gives the same 200 {ok:true} for a new, pending, active, unsubscribed, suppressed and already-mailed-today address', async () => {
  const out = [];
  const count = () => sent.length;
  let before = count();
  out.push(await sub('new@example.com', {}, { ip: '2.0.0.1' }));
  assert.equal(count() - before, 1, 'new');
  env.DB.raw.exec('DELETE FROM hits');
  before = count();
  out.push(await sub('new@example.com', {}, { ip: '2.0.0.2' }));
  assert.equal(count() - before, 1, 'pending');
  env.DB.raw.exec("UPDATE newsletter_subscribers SET status = 'active', confirmed = 1");
  env.DB.raw.exec('DELETE FROM hits');
  before = count();
  out.push(await sub('new@example.com', {}, { ip: '2.0.0.3' }));
  assert.equal(count() - before, 0, 'active');
  env.DB.raw.exec("UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed = 1");
  env.DB.raw.exec('DELETE FROM hits');
  before = count();
  out.push(await sub('new@example.com', {}, { ip: '2.0.0.4' }));
  assert.equal(count() - before, 1, 'unsubscribed');
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('bounced@example.com', 'bounce', 1)");
  before = count();
  out.push(await sub('bounced@example.com', {}, { ip: '2.0.0.5' }));
  assert.equal(count() - before, 0, 'suppressed');
  before = count();
  out.push(await sub('bounced@example.com', {}, { ip: '2.0.0.6' }));
  out.push(await sub('new@example.com', {}, { ip: '2.0.0.7' })); // mailed already today (per-address key is still set)
  assert.equal(count() - before, 0, 'second the same day');
  for (const r of out) assert.deepEqual(r, { status: 200, json: { ok: true } });
});

test('the confirmation email carries no visitor text and a hashed one-time token', async () => {
  await sub('Reader@Example.com');
  assert.equal(sent.length, 1);
  const m = sent[0].body;
  assert.deepEqual(m.to, ['reader@example.com']);
  assert.equal(m.subject, 'Please confirm your Mayobe Bros subscription');
  assert.match(m.html, /https:\/\/mayobebros\.com\/newsletter\/#c=[A-Za-z0-9_-]{32,64}/);
  assert.match(m.text, /https:\/\/mayobebros\.com\/newsletter\/#c=[A-Za-z0-9_-]{32,64}/);
  const token = tokenFrom(sent[0], 'newsletter/#c=');
  assert.match(token, /^[A-Za-z0-9_-]{32,64}$/);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE hash = ?', token).length, 0, 'the clear token is not stored');
  const row = rows('SELECT * FROM newsletter_tokens WHERE hash = ?', sha(token))[0];
  assert.equal(row.kind, 'confirm');
  assert.equal(row.expires, row.created + 7 * 86400000);
  assert.equal(JSON.stringify(sent[0].body.headers || {}).includes('List-Unsubscribe'), false);
  assert.equal(m.html.includes('Reader'), false, 'the typed address is not echoed into the body');
});

test('Foo.Bar+news@gmail.com and foobar@googlemail.com are one subscriber', async () => {
  await sub('Foo.Bar+news@gmail.com', {}, { ip: '3.0.0.1' });
  await sub('foobar@googlemail.com', {}, { ip: '3.0.0.2' });
  const r = rows('SELECT email, email_key FROM newsletter_subscribers');
  assert.equal(r.length, 1);
  assert.equal(r[0].email_key, 'foobar@gmail.com');
  assert.equal(sent.length, 1);
});

test('a second sign-up for the same inbox key mails the stored address, never the typed variant', async () => {
  await sub('Victim@corp.com', {}, { ip: '2.2.2.2' });
  sent = [];
  env.DB.raw.prepare('DELETE FROM hits').run(); // lift the one-a-day limit so the variant is tried
  await sub('victim+x@corp.com', {}, { ip: '3.3.3.3' });
  assert.ok(sent.every((m) => [].concat(m.body.to).every((a) => a === 'victim@corp.com')), JSON.stringify(sent.map((m) => m.body.to)));
  const r = rows('SELECT email FROM newsletter_subscribers');
  assert.deepEqual(r.map((x) => x.email), ['victim@corp.com']);
});

test('with TURNSTILE_SECRET set, sign-up needs a verified token (fails closed); without it none is needed', async () => {
  env.TURNSTILE_SECRET = 'secret';
  const prev = globalThis.fetch;
  let verdict = true;
  globalThis.fetch = async (u, init) => String(u).includes('turnstile') ? new Response(JSON.stringify({ success: verdict })) : prev(u, init);
  try {
    let r = await sub('a1@example.com');
    assert.equal(r.status, 400); assert.equal(r.json.field, 'check');
    r = await sub('a2@example.com', { tt: 'tok' });
    assert.equal(r.status, 200);
    verdict = false;
    assert.equal((await sub('a3@example.com', { tt: 'tok' })).status, 400);
    assert.equal(rows("SELECT 1 FROM newsletter_subscribers WHERE email LIKE 'a3@%'").length, 0, 'nothing stored when the check fails');
  } finally { globalThis.fetch = prev; delete env.TURNSTILE_SECRET; }
  assert.equal((await sub('a4@example.com')).status, 200);
});

test('4th sign-up from one IP in an hour is 429 and sends nothing', async () => {
  for (let i = 1; i <= 3; i++) assert.equal((await sub(`p${i}@example.com`)).status, 200);
  const before = sent.length;
  const r = await sub('p4@example.com');
  assert.equal(r.status, 429);
  assert.equal(sent.length, before);
  assert.equal(rows("SELECT 1 FROM newsletter_subscribers WHERE email = 'p4@example.com'").length, 0);
});

// `elapsed` is the time the visitor spent on the page (measured by the browser), so a phone clock set wrong does not matter
test('honeypot, or elapsed missing, not a number or under 2500 ms: 200 {ok:true}, no row, no mail', async () => {
  for (const over of [{ website: 'http://bot' }, { elapsed: 500 }, { elapsed: 2499 }, { elapsed: undefined }, { elapsed: 'abc' }, { elapsed: null }, { elapsed: -9000 }, { elapsed: undefined, ts: Date.now() - 10000 }]) {
    const r = await sub('bot@example.com', over);
    assert.deepEqual(r, { status: 200, json: { ok: true } });
  }
  assert.equal(rows('SELECT 1 FROM newsletter_subscribers').length, 0);
  assert.equal(sent.length, 0);
});

test('elapsed of exactly 2500 ms, or a numeric string, is a person', async () => {
  for (const [i, elapsed] of [[1, 2500], [2, '4000']]) {
    const r = await sub(`slow${i}@example.com`, { elapsed });
    assert.deepEqual(r, { status: 200, json: { ok: true } });
    await flushMail();
    assert.equal(rows(`SELECT 1 FROM newsletter_subscribers WHERE email = 'slow${i}@example.com'`).length, 1, String(elapsed));
  }
});

test('bad address: 400 field email', async () => {
  for (const e of ['a@b', `${'x'.repeat(250)}@y.zz`, 'x@y.z\r\nBcc: v@w.x', '', 'no at sign']) {
    const r = await sub(e);
    assert.equal(r.status, 400, JSON.stringify(e));
    assert.equal(r.json.field, 'email');
  }
  assert.equal(sent.length, 0);
});

test('no Origin or a foreign Origin: 403', async () => {
  assert.equal((await sub('a@example.com', {}, { origin: null })).status, 403);
  assert.equal((await sub('a@example.com', {}, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await call('/v1/newsletter/confirm', { body: { token: 'x'.repeat(32) }, origin: null })).status, 403);
});

test('no RESEND_API_KEY: 503 and no row', async () => {
  delete env.RESEND_API_KEY;
  const r = await sub('a@example.com');
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'Could not subscribe. Try again later.');
  assert.equal(rows('SELECT 1 FROM newsletter_subscribers').length, 0);
});

test('9th confirmation of the UTC day (9 different IPs and addresses) is not sent', async () => {
  for (let i = 1; i <= 9; i++) assert.equal((await sub(`d${i}@example.com`, {}, { ip: `4.0.0.${i}` })).status, 200);
  assert.equal(sent.length, 8);
  assert.equal(rows('SELECT 1 FROM newsletter_subscribers').length, 9);
  const ninth = rows("SELECT id FROM newsletter_subscribers WHERE email = 'd9@example.com'")[0].id;
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', ninth).length, 0, 'the 9th row got no confirm token');
});

async function confirmed(email = 'welcome@example.com') {
  await sub(email);
  const token = tokenFrom(sent[0], 'newsletter/#c=');
  sent.length = 0;
  const r = await call('/v1/newsletter/confirm', { body: { token } });
  return { token, r };
}

test('confirm: one press activates, deletes the token and sends one welcome', async () => {
  const { token, r } = await confirmed();
  assert.deepEqual(r, { status: 200, json: { ok: true } });
  const s = rows('SELECT * FROM newsletter_subscribers')[0];
  assert.equal(s.status, 'active');
  assert.ok(s.confirmed > 0);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE hash = ?', sha(token)).length, 0);
  assert.equal(sent.length, 1);
  const m = sent[0].body;
  assert.equal(m.subject, 'Welcome to the Mayobe Bros newsletter');
  assert.deepEqual(m.to, ['welcome@example.com']);
  const titles = ['New One', 'Mid One', 'Older One'];
  const at = titles.map((t) => m.html.indexOf(t));
  assert.ok(at.every((x) => x > 0) && at[0] < at[1] && at[1] < at[2], 'three newest first');
  assert.equal(m.html.includes('Old One'), false);
  assert.equal(m.html.includes('Future One'), false, 'nothing dated after today');
  const u = tokenFrom(sent[0], 'newsletter/#u=');
  assert.match(u, /^[A-Za-z0-9_-]{32,64}$/);
  assert.equal(rows("SELECT kind, expires FROM newsletter_tokens WHERE hash = ?", sha(u))[0].kind, 'unsub');
  assert.equal(m.headers['List-Unsubscribe'], `<https://worker.test/v1/newsletter/one-click?t=${u}>`);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
});

test('confirm: a second press, an expired token (created set 8 days back), a malformed token and an unknown token all give the same 404 body', async () => {
  const { token } = await confirmed();
  const again = await call('/v1/newsletter/confirm', { body: { token } });
  await sub('late@example.com', {}, { ip: '5.0.0.1' });
  const late = tokenFrom(sent.at(-1), 'newsletter/#c=');
  const old = Date.now() - 8 * 86400000;
  env.DB.raw.prepare('UPDATE newsletter_tokens SET created = ?, expires = ? WHERE hash = ?').run(old, old + 7 * 86400000, sha(late));
  const results = [again,
    await call('/v1/newsletter/confirm', { body: { token: late } }),
    await call('/v1/newsletter/confirm', { body: { token: 'short' } }),
    await call('/v1/newsletter/confirm', { body: { token: 'A'.repeat(32) } }),
    await call('/v1/newsletter/confirm', { body: {} })];
  for (const r of results) assert.deepEqual(r, { status: 404, json: { error: 'Link is invalid or expired.' } });
  assert.equal(rows("SELECT status FROM newsletter_subscribers WHERE email = 'late@example.com'")[0].status, 'pending');
});

test('confirm still answers 200 when Resend throws', async () => {
  await sub('boom@example.com');
  const token = tokenFrom(sent[0], 'newsletter/#c=');
  resendMode = 'throw';
  const r = await call('/v1/newsletter/confirm', { body: { token } });
  assert.deepEqual(r, { status: 200, json: { ok: true } });
  assert.equal(rows('SELECT status FROM newsletter_subscribers')[0].status, 'active');
});

test('resubscribing after unsubscribe returns to pending, deletes the old tokens and sends a new confirmation', async () => {
  await confirmed('back@example.com');
  const id = rows('SELECT id FROM newsletter_subscribers')[0].id;
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ? AND kind = ?', id, 'unsub').length, 1);
  env.DB.raw.exec("UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed = 5");
  env.DB.raw.exec('DELETE FROM hits');
  sent.length = 0;
  const r = await sub('back@example.com', {}, { ip: '6.0.0.1' });
  assert.deepEqual(r, { status: 200, json: { ok: true } });
  const s = rows('SELECT * FROM newsletter_subscribers')[0];
  assert.equal(s.status, 'pending');
  assert.equal(s.unsubscribed, null);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ? AND kind = ?', id, 'unsub').length, 0, 'old unsubscribe links are gone');
  assert.equal(rows("SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ? AND kind = 'confirm'", id).length, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.subject, 'Please confirm your Mayobe Bros subscription');
});

// The goodbye email says "If you unsubscribed by mistake, you can subscribe again". Someone who subscribed today (the welcome email carries the
// unsubscribe link) and unsubscribed by mistake has already used today's one confirmation email for their address; the 1-a-day rule used to swallow
// the new one, while the page said "Check your inbox". The unsubscribe was their own act (it needs the link in their mailbox), so the sign-up that
// revives the address may send one new confirmation. It still counts against the day, so pressing Subscribe again once the address is pending sends nothing.
test('subscribing again on the day the address first signed up still sends a new confirmation after the person\'s own unsubscribe, once', async () => {
  // Resend refuses (409) a request that reuses an Idempotency-Key with a different body, and sends nothing: model that, so a second confirmation
  // the same day only counts as delivered when its key is its own
  const seen = new Map();
  const delivered = [];
  resendFn = (n, body) => {
    const key = sent[n - 1].headers['Idempotency-Key'];
    if (seen.has(key) && seen.get(key) !== body.html) return new Response(JSON.stringify({ name: 'invalid_idempotent_request' }), { status: 409 });
    if (!seen.has(key)) { seen.set(key, body.html); delivered.push(body); }
    return new Response(JSON.stringify({ id: `msg_${n}` }), { status: 200 });
  };
  const confirmations = () => delivered.filter((m) => m.subject === 'Please confirm your Mayobe Bros subscription');
  const u = await active('sameday@example.com'); // signed up and confirmed today: today's confirmation for this address is used
  assert.equal(confirmations().length, 1);
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: u } })).status, 200);
  assert.equal(rows('SELECT status FROM newsletter_subscribers')[0].status, 'unsubscribed');
  const r = await sub('sameday@example.com', {}, { ip: '6.1.0.1' });
  assert.deepEqual(r, { status: 200, json: { ok: true } });
  assert.equal(rows('SELECT status FROM newsletter_subscribers')[0].status, 'pending');
  assert.equal(confirmations().length, 2, 'the new confirmation was delivered (its own idempotency key, so Resend does not refuse it)');
  assert.notEqual(confirmations()[0].html, confirmations()[1].html, 'a fresh link');
  assert.match(confirmations()[1].html, /newsletter\/#c=[A-Za-z0-9_-]{32,64}/);
  // the address is pending now: the 1-a-day rule applies again
  await sub('sameday@example.com', {}, { ip: '6.1.0.2' });
  assert.equal(confirmations().length, 2, 'no third confirmation the same day');
});

test('the same-day exception is only for an address that unsubscribed: a pending or active address still gets one confirmation a day', async () => {
  await sub('pend@example.com', {}, { ip: '6.2.0.1' });
  assert.equal(sent.length, 1);
  await sub('pend@example.com', {}, { ip: '6.2.0.2' });
  await sub('pend@example.com', {}, { ip: '6.2.0.3' });
  assert.equal(sent.length, 1, 'pending: still one a day');
  await active('act@example.com');
  sent.length = 0;
  await sub('act@example.com', {}, { ip: '6.2.0.4' });
  assert.equal(sent.length, 0, 'active: nothing is sent');
});

// ---- Task 2: unsubscribe ----
const UNSUB = 'You have unsubscribed from Mayobe Bros';
const farewells = () => sent.filter((m) => m.body.subject === UNSUB);
async function active(email = 'leaver@example.com') {
  await confirmed(email);
  const u = tokenFrom(sent[0], 'newsletter/#u=');
  sent.length = 0;
  return u;
}
async function oneClick(t, { body = 'List-Unsubscribe=One-Click', ip = '1.1.1.1', method = 'POST' } = {}) {
  const res = await worker.fetch(new Request(`https://api.test/v1/newsletter/one-click?t=${t}`, { method, headers: { 'CF-Connecting-IP': ip, 'Content-Type': 'application/x-www-form-urlencoded' }, body: method === 'POST' ? body : undefined, redirect: 'manual' }), env, { waitUntil: (p) => { pendingMail.push(p); } });
  const text = await res.text();
  await flushMail();
  return { status: res.status, location: res.headers.get('Location'), json: text && res.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
}
const statusOf = () => rows('SELECT status, unsubscribed, farewell_sent FROM newsletter_subscribers')[0];

test('the button unsubscribes once and sends one farewell; a second press is 200 with no second farewell', async () => {
  const u = await active();
  const r = await call('/v1/newsletter/unsubscribe', { body: { token: u } });
  assert.deepEqual(r, { status: 200, json: { ok: true } });
  const s = statusOf();
  assert.equal(s.status, 'unsubscribed');
  assert.ok(s.unsubscribed > 0);
  assert.equal(farewells().length, 1);
  assert.deepEqual(farewells()[0].body.to, ['leaver@example.com']);
  assert.match(farewells()[0].body.html, /https:\/\/mayobebros\.com\/newsletter\/"/);
  const again = await call('/v1/newsletter/unsubscribe', { body: { token: u } });
  assert.deepEqual(again, { status: 200, json: { ok: true } });
  assert.equal(farewells().length, 1);
});

test('unknown and malformed tokens give the same 404', async () => {
  await active();
  const bad = [await call('/v1/newsletter/unsubscribe', { body: { token: 'A'.repeat(32) } }), await call('/v1/newsletter/unsubscribe', { body: { token: 'short' } }), await call('/v1/newsletter/unsubscribe', { body: {} }), await call('/v1/newsletter/unsubscribe', { body: { token: 5 } })];
  for (const r of bad) assert.deepEqual(r, { status: 404, json: { error: 'Link is invalid or expired.' } });
  assert.equal(statusOf().status, 'active');
});

test('the unsubscribe button needs the site Origin', async () => {
  const u = await active();
  const r = await call('/v1/newsletter/unsubscribe', { body: { token: u }, origin: 'https://evil.example' });
  assert.equal(r.status, 403);
  assert.equal(statusOf().status, 'active');
});

test('an unsubscribe token from the welcome still works after later emails made new ones', async () => {
  const u = await active();
  const id = rows('SELECT id FROM newsletter_subscribers')[0].id;
  await unsubscribeKit(env, id);
  await unsubscribeKit(env, id);
  assert.equal(rows("SELECT 1 FROM newsletter_tokens WHERE kind = 'unsub'").length, 3);
  assert.deepEqual(await call('/v1/newsletter/unsubscribe', { body: { token: u } }), { status: 200, json: { ok: true } });
  assert.equal(statusOf().status, 'unsubscribed');
});

test('one-click POST without Origin and with the RFC 8058 body unsubscribes and sends no farewell', async () => {
  const u = await active();
  const r = await oneClick(u);
  assert.deepEqual(r, { status: 200, location: null, json: { ok: true } });
  assert.equal(statusOf().status, 'unsubscribed');
  assert.equal(sent.length, 0);
});

test('one-click with a wrong body is 400 and changes nothing; with an unknown token it is 200 and changes nothing', async () => {
  const u = await active();
  for (const body of ['', 'List-Unsubscribe=Other', 'List-Unsubscribe=One-Click&x=1', 'x'.repeat(2000)]) assert.equal((await oneClick(u, { body })).status, 400, body.slice(0, 20));
  assert.equal(statusOf().status, 'active');
  assert.equal((await oneClick('A'.repeat(32))).status, 200);
  assert.equal((await oneClick('short')).status, 200);
  assert.equal(statusOf().status, 'active');
});

test('GET one-click redirects 303 to the page fragment and changes nothing', async () => {
  const u = await active();
  const r = await oneClick(u, { method: 'GET' });
  assert.equal(r.status, 303);
  assert.equal(r.location, `https://mayobebros.com/newsletter/#u=${u}`);
  assert.equal(statusOf().status, 'active');
  const odd = await oneClick('<bad>', { method: 'GET' });
  assert.equal(odd.status, 303);
  assert.equal(odd.location, 'https://mayobebros.com/newsletter/');
  assert.equal(statusOf().status, 'active');
});

const WH_KEY = Buffer.from('test-signing-key-0123456789abcdef');
async function complaint(to, type = 'email.complained') {
  env.RESEND_WEBHOOK_SECRET = `whsec_${WH_KEY.toString('base64')}`;
  const raw = JSON.stringify({ type, data: { to } });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `v1,${createHmac('sha256', WH_KEY).update(`msg_1.${ts}.${raw}`).digest('base64')}`;
  const res = await worker.fetch(new Request('https://api.test/v1/webhooks/resend', { method: 'POST', headers: { 'svix-id': 'msg_1', 'svix-timestamp': ts, 'svix-signature': sig }, body: raw }), env, { waitUntil: (p) => { pendingMail.push(p); } });
  await flushMail();
  return res.status;
}

test('a complained address is suppressed and its subscriber row becomes unsubscribed', async () => {
  await active('Foo.Bar+x@gmail.com');
  assert.equal(await complaint(['foobar@googlemail.com', 'Foo.Bar+x@gmail.com']), 200);
  assert.equal(statusOf().status, 'unsubscribed');
  assert.equal(sent.length, 0, 'no farewell to someone who complained');
  assert.equal(rows('SELECT 1 FROM suppressed WHERE email = ?', 'foo.bar+x@gmail.com').length, 1);
});

test('a bounce suppresses but does not touch the subscriber row', async () => {
  await active('b@example.com');
  assert.equal(await complaint(['b@example.com'], 'email.bounced'), 200);
  assert.equal(statusOf().status, 'active');
});

test('the 31st unsubscribe button call in an hour from one IP is 429', async () => {
  for (let i = 0; i < 30; i++) assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: 'A'.repeat(32) }, ip: '8.0.0.1' })).status, 404);
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: 'A'.repeat(32) }, ip: '8.0.0.1' })).status, 429);
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: 'A'.repeat(32) }, ip: '8.0.0.2' })).status, 404);
});

test('one-click POST is not limited per IP (mail providers share addresses): the 41st from one IP still unsubscribes', async () => {
  const u = await active();
  for (let i = 0; i < 40; i++) assert.equal((await oneClick('A'.repeat(32), { ip: '8.0.0.9' })).status, 200);
  assert.deepEqual(await oneClick(u, { ip: '8.0.0.9' }), { status: 200, location: null, json: { ok: true } });
  assert.equal(statusOf().status, 'unsubscribed');
});

test('a complaint for an owner address leaves the owner subscriber row untouched', async () => {
  env.OWNER_EMAIL = 'info@mayobebros.com';
  env.DB.raw.prepare("INSERT INTO newsletter_subscribers(email, email_key, status, created, confirmed) VALUES('info@mayobebros.com', 'info@mayobebros.com', 'active', 1, 2)").run();
  assert.equal(await complaint(['info@mayobebros.com', 'INFO@mayobebros.com']), 200);
  assert.deepEqual({ ...rows('SELECT status, unsubscribed, confirmed FROM newsletter_subscribers')[0] }, { status: 'active', unsubscribed: null, confirmed: 2 });
  assert.equal(rows('SELECT 1 FROM suppressed').length, 0);
});

test('farewell still not resent after Resend fails the first time', async () => {
  const u = await active();
  resendMode = 'throw';
  assert.deepEqual(await call('/v1/newsletter/unsubscribe', { body: { token: u } }), { status: 200, json: { ok: true } });
  assert.equal(farewells().length, 1);
  assert.equal(statusOf().farewell_sent, 1);
  resendMode = 'ok';
  await call('/v1/newsletter/unsubscribe', { body: { token: u } });
  assert.equal(farewells().length, 1, 'at most once');
});

// ---- Task 3: the daily sender ----
const dayOf = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
const entry = (s, d, over = {}) => ({ s, t: `Title ${s}`, u: `/post/educational/${s}/`, e: `Excerpt for ${s}`, c: 'Educational', d, i: `/assets/posts/${s}.webp`, m: '5eed5eed', a: `Alt for ${s}`, ...over });
const OLD_LIST = [entry('first-post', dayOf(-40)), entry('second-post', dayOf(-3))];
let sleeps = [];
let sleepHook = null;
const recSleep = async (ms) => { sleeps.push(ms); if (sleepHook) await sleepHook(sleeps.length); };
const cronCtx = () => ({ waitUntil: (p) => { pendingMail.push(p); } });
async function run(opts = {}) {
  const r = await runNewsletter(env, cronCtx(), { sleep: recSleep, ...opts });
  await flushMail();
  return r;
}
// Runs again while a run stops at the subrequest ceiling (as the six cron runs of a morning would); returns the last report.
async function runAll(opts = {}) {
  let r;
  for (let i = 0; i < 20; i++) { r = await run(opts); if (r.stopped !== 'subrequests') return r; }
  throw new Error('runAll did not finish');
}
function addSub(email, { status = 'active', confirmed = Date.now() - 86400000, created = Date.now() - 2 * 86400000, unsubscribed = null } = {}) {
  return Number(env.DB.raw.prepare('INSERT INTO newsletter_subscribers(email, email_key, status, created, confirmed, unsubscribed) VALUES(?, ?, ?, ?, ?, ?)')
    .run(email, email, status, created, status === 'pending' ? null : confirmed, unsubscribed).lastInsertRowid);
}
const postMails = () => sent.filter((m) => m.body.subject.startsWith('New article:'));
const to = (m) => m.body.to[0];
async function seeded(list = OLD_LIST) {
  searchList = list;
  const r = await run();
  assert.equal(sent.length, 0);
  return r;
}
const count = (t) => rows(`SELECT COUNT(*) AS n FROM ${t}`)[0].n;
function sendOn() { env.NEWSLETTER_SEND = 'true'; sleeps = []; sleepHook = null; }

test('the first run with an empty newsletter_sent seeds every listed post and sends nothing, even when paused', async () => {
  for (const flag of ['false', 'true', undefined]) {
    env = { DB: makeD1(), SITE_ORIGIN: ORIGIN, RESEND_API_KEY: 're_test_key', API_ORIGIN: 'https://worker.test', HOLIDAY_CARD: 'off', NEWSLETTER_SEND: flag };
    sent = [];
    addSub('a@example.com');
    searchList = [...OLD_LIST, entry('today-post', dayOf(0))];
    const r = await run();
    assert.deepEqual([...r.seeded].sort(), ['first-post', 'second-post', 'today-post'], String(flag));
    assert.equal(sent.length, 0);
    const s = rows('SELECT * FROM newsletter_sent');
    assert.equal(s.length, 3);
    for (const x of s) { assert.equal(x.seeded, 1); assert.ok(x.sent_at > 0); }
    assert.equal(count('newsletter_deliveries'), 0);
    const again = await run(); // the next day: nothing is new
    assert.deepEqual(again.seeded, []);
    assert.equal(sent.length, 0);
  }
});

test('no seed and no write when search.json fails, is not an array or has no valid entry; the next good run seeds', async () => {
  sendOn();
  addSub('a@example.com');
  const cases = [
    ['fail', OLD_LIST], ['throw', OLD_LIST], ['ok', { posts: OLD_LIST }], ['ok', []], ['ok', null],
    ['ok', [entry('Bad Slug', dayOf(-2)), entry('evil', dayOf(-2), { u: 'https://evil.example/x' }), entry('dbl', dayOf(-2), { u: '/post//x/' }), entry('later', dayOf(2)), entry('nodate', '2026-1-1'), null, 7]],
  ];
  for (const [mode, list] of cases) {
    searchMode = mode; searchList = list;
    const r = await run();
    assert.equal(r.stopped, 'no-list', `${mode} ${JSON.stringify(list)?.slice(0, 40)}`);
    assert.equal(count('newsletter_sent'), 0);
    assert.equal(count('newsletter_deliveries'), 0);
    assert.equal(sent.length, 0);
  }
  searchMode = 'ok'; searchList = OLD_LIST;
  const r = await run();
  assert.equal(r.stopped, null);
  assert.deepEqual([...r.seeded].sort(), ['first-post', 'second-post']);
  assert.equal(sent.length, 0);
});

test('after the seed, a new post goes once to each active subscriber confirmed before it was queued', async () => {
  await seeded();
  sendOn();
  const a = addSub('a@example.com');
  addSub('pending@example.com', { status: 'pending' });
  addSub('gone@example.com', { status: 'unsubscribed', unsubscribed: Date.now() - 1000 });
  addSub('late@example.com', { confirmed: Date.now() + 3600000 }); // confirmed after the post was queued
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  const r = await run();
  assert.equal(r.stopped, null);
  assert.deepEqual(postMails().map(to), ['a@example.com']);
  assert.deepEqual(r.posts, [{ slug: 'fresh-post', recipients: 1, sent: 1, skipped: 0, failed: 0 }]);
  const row = rows("SELECT * FROM newsletter_sent WHERE slug = 'fresh-post'")[0];
  assert.equal(row.seeded, 0);
  assert.ok(row.sent_at >= row.queued_at);
  assert.deepEqual(rows('SELECT subscriber_id, status FROM newsletter_deliveries').map((x) => ({ ...x })), [{ subscriber_id: a, status: 'sent' }]);
  await run();
  assert.equal(postMails().length, 1, 'a second run sends nothing');
});

test('each post email has the unsubscribe headers, a visible /newsletter/#u= link in html and text, Idempotency-Key nl-post-<slug>-<id>, and the email picture', async () => {
  await seeded();
  sendOn();
  const id = addSub('reader@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0), { t: 'Fresh & New', e: 'What the reader learns.' })];
  await run();
  assert.equal(sent.length, 1);
  const m = sent[0];
  assert.equal(m.headers['Idempotency-Key'], `nl-post-fresh-post-${id}`);
  assert.equal(m.body.subject, 'New article: Fresh & New');
  assert.deepEqual(m.body.to, ['reader@example.com']);
  const u = tokenFrom(m, 'newsletter/#u=');
  assert.match(u, /^[A-Za-z0-9_-]{32,64}$/);
  assert.ok(m.body.text.includes(`https://mayobebros.com/newsletter/#u=${u}`));
  assert.equal(m.body.headers['List-Unsubscribe'], `<https://worker.test/v1/newsletter/one-click?t=${u}>`);
  assert.equal(m.body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  assert.equal(rows('SELECT subscriber_id, kind FROM newsletter_tokens WHERE hash = ?', sha(u))[0].subscriber_id, id);
  assert.ok(m.body.html.includes('src="https://mayobebros.com/assets/email/post-fresh-post.jpg?v=5eed5eed"'));
  assert.equal(m.body.html.includes('.webp'), false, 'never the WebP cover');
  assert.ok(m.body.html.includes('alt="Alt for fresh-post"'));
  assert.ok(m.body.html.includes('https://mayobebros.com/post/educational/fresh-post/'));
  assert.ok(m.body.html.includes('What the reader learns.'));
});

// every "Unsubscribe" link in the footer of a real newsletter email is the reader's own page link (never the /contact/ the template falls back to),
// it is the same one the header and the plain text carry, and using it really unsubscribes that reader
const unsubAnchors = (html) => [...html.matchAll(/<a href="([^"]*)"[^>]*>Unsubscribe<\/a>/g)].map((m) => m[1]);
test('the footer Unsubscribe link in the welcome and in an article email is the real one and it works', async () => {
  const { r } = await confirmed('real-link@example.com');
  assert.equal(r.status, 200);
  const welcome = sent[0];
  const wu = tokenFrom(welcome, 'newsletter/#u=');
  assert.deepEqual(unsubAnchors(welcome.body.html), [`https://mayobebros.com/newsletter/#u=${wu}`], 'welcome: one Unsubscribe link, the real one');
  assert.ok(welcome.body.text.includes(`Unsubscribe: https://mayobebros.com/newsletter/#u=${wu}`));
  assert.equal(welcome.body.headers['List-Unsubscribe'], `<https://worker.test/v1/newsletter/one-click?t=${wu}>`);
  assert.equal(welcome.body.html.includes('/contact/#u='), false);
  // the token in that link unsubscribes this reader, once
  const out = await call('/v1/newsletter/unsubscribe', { body: { token: wu } });
  assert.equal(out.status, 200);
  assert.equal(rows("SELECT status FROM newsletter_subscribers WHERE email = 'real-link@example.com'")[0].status, 'unsubscribed');
});

test('an article email carries the real Unsubscribe link in the footer and the plain text, and its token belongs to that reader', async () => {
  await seeded();
  sendOn();
  const id = addSub('footer-link@example.com');
  searchList = [...OLD_LIST, entry('footer-post', dayOf(0), { t: 'Footer Post', e: 'Short excerpt.' })];
  await run();
  assert.equal(sent.length, 1);
  const m = sent[0];
  const u = tokenFrom(m, 'newsletter/#u=');
  assert.deepEqual(unsubAnchors(m.body.html), [`https://mayobebros.com/newsletter/#u=${u}`]);
  assert.ok(m.body.text.includes(`Unsubscribe: https://mayobebros.com/newsletter/#u=${u}`));
  assert.equal(rows('SELECT subscriber_id FROM newsletter_tokens WHERE hash = ?', sha(u))[0].subscriber_id, id);
});

test('a post dated tomorrow is ignored; an unknown post dated 8 days ago (a renamed slug) is recorded as seeded and never emailed', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('tomorrow-post', dayOf(1)), entry('renamed-post', dayOf(-8)), entry('week-post', dayOf(-6))];
  const r = await run();
  assert.deepEqual(r.tooOld, ['renamed-post']);
  assert.equal(rows("SELECT seeded FROM newsletter_sent WHERE slug = 'renamed-post'")[0].seeded, 1);
  assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug = 'tomorrow-post'").length, 0);
  assert.deepEqual(postMails().map((m) => m.body.subject), ['New article: Title week-post'], 'only the post from within the last 7 days');
  await run();
  assert.equal(postMails().length, 1);
});

test('40 subscribers: today sends what is left of the 25 article units (35 minus a reserve of 10) and stops with budget; the next UTC day sends the rest exactly once', async () => {
  await seeded();
  sendOn();
  env.MAIL_TEST_DAY = '2030-01-01';
  for (let i = 1; i <= 40; i++) addSub(`s${i}@example.com`);
  for (let i = 0; i < 3; i++) assert.equal(await takeBudget(env, 'news'), true);
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  const r1 = await runAll();
  assert.equal(r1.stopped, 'budget');
  assert.equal(postMails().length, 22);
  assert.equal(rows("SELECT sent_at FROM newsletter_sent WHERE slug = 'fresh-post'")[0].sent_at, null, 'not finished yet');
  assert.equal(rows("SELECT 1 FROM newsletter_deliveries WHERE status = 'claimed'").length, 0, 'the claim of the refused send was released');
  const again = await run(); // the same day: nothing left in the slice
  assert.equal(again.stopped, 'budget');
  assert.equal(postMails().length, 22);
  env.MAIL_TEST_DAY = '2030-01-02';
  const r2 = await runAll();
  assert.equal(r2.stopped, null);
  assert.equal(postMails().length, 40);
  assert.equal(rows("SELECT n FROM mail_budget WHERE day = '2030-01-02' AND kind = 'news'")[0].n, 18);
  assert.equal(new Set(postMails().map(to)).size, 40, 'each subscriber once');
  assert.ok(rows("SELECT sent_at FROM newsletter_sent WHERE slug = 'fresh-post'")[0].sent_at > 0);
});

test('two runs started together send each (post, subscriber) once', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 12; i++) addSub(`t${i}@example.com`);
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0)), entry('other-post', dayOf(-1))];
  await Promise.all([runAll(), runAll(), runAll()]);
  assert.equal(postMails().length, 24);
  assert.equal(new Set(postMails().map((m) => m.headers['Idempotency-Key'])).size, 24);
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_deliveries WHERE status = 'sent'")[0].n, 24);
});

test('a left-over claimed row (crash after send) is not resent; 429 releases the claim and stops; 500 and a thrown fetch mark failed and are not retried', async () => {
  await seeded();
  sendOn();
  const ids = [1, 2, 3, 4].map((i) => addSub(`c${i}@example.com`));
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  // a run that crashed after Resend took the message for c1: the post is queued and c1's claim is left behind
  env.DB.raw.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES('fresh-post', 'x', ?, NULL, 0)").run(Date.now());
  env.DB.raw.prepare("INSERT INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES('fresh-post', ?, 'claimed', 1)").run(ids[0]);
  resendFn = () => new Response('{"message":"slow down"}', { status: 429 });
  const r1 = await run();
  assert.equal(r1.stopped, 'rate');
  assert.deepEqual(sent.map(to), ['c2@example.com']);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id = ?', ids[1]).length, 0, '429 released the claim');
  sent = [];
  resendFn = (n) => { if (n === 1) return new Response('{}', { status: 500 }); if (n === 2) throw new Error('timeout'); return new Response('{"id":"m"}', { status: 200 }); };
  const r2 = await run();
  assert.equal(r2.stopped, null);
  assert.deepEqual(sent.map(to), ['c2@example.com', 'c3@example.com', 'c4@example.com']);
  assert.deepEqual(r2.posts, [{ slug: 'fresh-post', recipients: 3, sent: 1, skipped: 0, failed: 2 }]);
  const st = Object.fromEntries(rows('SELECT subscriber_id, status FROM newsletter_deliveries').map((x) => [x.subscriber_id, x.status]));
  assert.deepEqual(st, { [ids[0]]: 'claimed', [ids[1]]: 'failed', [ids[2]]: 'failed', [ids[3]]: 'sent' });
  sent = [];
  await run();
  assert.equal(sent.length, 0, 'failed sends are never retried and c1 is never resent');
});

test('a suppressed subscriber is marked skipped and not tried again', async () => {
  await seeded();
  sendOn();
  const id = addSub('blocked@example.com');
  addSub('ok@example.com');
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('blocked@example.com', 'bounce', 1)");
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  const r = await run();
  assert.deepEqual(postMails().map(to), ['ok@example.com']);
  assert.equal(r.posts[0].skipped, 1);
  assert.equal(rows('SELECT status FROM newsletter_deliveries WHERE subscriber_id = ?', id)[0].status, 'skipped');
  await run();
  assert.equal(sent.length, 1);
});

test('a subscriber unsubscribed between pages gets nothing', async () => {
  await seeded();
  sendOn();
  const ids = [];
  for (let i = 1; i <= 15; i++) ids.push(addSub(`u${i}@example.com`));
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  sleepHook = (n) => {
    if (n === 2) env.DB.raw.prepare("UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed = ? WHERE id = ?").run(Date.now(), ids[4]); // same page, not yet sent
    if (n === 7) env.DB.raw.prepare("UPDATE newsletter_subscribers SET status = 'unsubscribed', unsubscribed = ? WHERE id = ?").run(Date.now(), ids[12]); // on the second page, read after this
  };
  await runAll();
  const got = postMails().map(to);
  assert.equal(got.length, 13);
  assert.equal(got.includes('u5@example.com'), false);
  assert.equal(got.includes('u13@example.com'), false);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id IN (?, ?)', ids[4], ids[12]).length, 0);
});

test('NEWSLETTER_SEND missing or "false": no post emails and no queued rows; API_ORIGIN missing or http://example.com: no sends, stopped no-api-origin', async () => {
  await seeded();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  for (const flag of [undefined, 'false', 'TRUE', '1']) {
    env.NEWSLETTER_SEND = flag;
    const r = await run();
    assert.equal(r.paused, true, String(flag));
    assert.equal(sent.length, 0);
    assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug = 'fresh-post'").length, 0);
  }
  env.NEWSLETTER_SEND = 'true';
  for (const api of [undefined, '', 'http://example.com', 'https://', 'ftp://x.test']) {
    env.API_ORIGIN = api;
    const r = await run();
    assert.equal(r.paused, false);
    assert.equal(r.stopped, 'no-api-origin', String(api));
    assert.equal(sent.length, 0);
    assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug = 'fresh-post'").length, 0);
  }
  env.API_ORIGIN = 'https://worker.test';
  const r = await run({ mode: 'seed' });
  assert.equal(sent.length, 0, 'seed mode never sends');
  assert.equal(r.stopped, null);
  await run();
  assert.equal(postMails().length, 0, 'seed recorded the recent post as handled');
});

test('sleep(200) is awaited between sends and a run makes at most 25 Resend calls (the article share of the news slice)', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 50; i++) addSub(`z${i}@example.com`);
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  let inSleep = false;
  let overlap = 0;
  sleepHook = async () => { inSleep = true; await new Promise((r) => setTimeout(r, 3)); inSleep = false; };
  resendFn = () => { if (inSleep) overlap++; return new Response('{}', { status: 500 }); }; // 500 gives the budget unit back, so only the call cap stops it
  const r = await run({ subrequestLimit: 10000 }); // lift the platform ceiling to reach the per-run call cap
  assert.equal(sent.length, 25);
  assert.equal(r.stopped, 'budget');
  assert.equal(overlap, 0, 'no send while a sleep is still running');
  assert.deepEqual(sleeps, Array(24).fill(200));
});

test('clean-up removes old pending, expired confirm tokens and month-old unsubscribed rows with their tokens and deliveries', async () => {
  await seeded();
  const D = 86400000;
  const t = Date.now();
  const tok = (sid, kind, expires) => env.DB.raw.prepare('INSERT INTO newsletter_tokens(hash, subscriber_id, kind, expires, created) VALUES(?, ?, ?, ?, ?)').run(`h${Math.random()}`, sid, kind, expires, t - 8 * D);
  const del = (slug, sid) => env.DB.raw.prepare("INSERT INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES(?, ?, 'sent', 1)").run(slug, sid);
  const oldPending = addSub('oldpending@example.com', { status: 'pending', created: t - 8 * D });
  tok(oldPending, 'confirm', t - D);
  const revived = addSub('revived@example.com', { status: 'pending', created: t - 60 * D }); // signed up again today: a live confirm token
  tok(revived, 'confirm', t + 6 * D);
  const newPending = addSub('newpending@example.com', { status: 'pending', created: t - D });
  tok(newPending, 'confirm', t - 1000); // expired token on a recent row: only the token goes
  const oldGone = addSub('oldgone@example.com', { status: 'unsubscribed', unsubscribed: t - 31 * D });
  tok(oldGone, 'unsub', null);
  del('first-post', oldGone);
  const recentGone = addSub('recentgone@example.com', { status: 'unsubscribed', unsubscribed: t - 10 * D });
  tok(recentGone, 'unsub', null);
  const keeper = addSub('keeper@example.com');
  tok(keeper, 'unsub', null);
  env.DB.raw.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES('done-long-ago', 'x', ?, ?, 0), ('done-lately', 'y', ?, ?, 0)").run(t - 40 * D, t - 31 * D, t - 6 * D, t - 5 * D);
  del('done-long-ago', keeper);
  del('done-lately', keeper);
  const r = await run(); // paused: clean-up still runs
  assert.equal(r.paused, true);
  const left = rows('SELECT email FROM newsletter_subscribers ORDER BY id').map((x) => x.email);
  assert.deepEqual(left, ['revived@example.com', 'newpending@example.com', 'recentgone@example.com', 'keeper@example.com']);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id IN (?, ?, ?)', oldPending, newPending, oldGone).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id IN (?, ?, ?)', revived, recentGone, keeper).length, 3);
  assert.deepEqual(rows('SELECT slug FROM newsletter_deliveries').map((x) => x.slug), ['done-lately']);
  // rows: 2 subscribers, 3 tokens (old pending, new pending, old unsubscribed), 2 deliveries
  assert.equal(r.purged, 7);
  assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug = 'done-long-ago'").length, 1, 'the per-post record stays, so it is never sent again');
});

test('scheduled() hands the run to ctx.waitUntil and does not throw when D1 throws', async () => {
  const handed = [];
  const broken = { ...env, NEWSLETTER_SEND: 'true', DB: { prepare() { throw new Error('D1 down'); }, batch() { throw new Error('D1 down'); } } };
  const origErr = console.error;
  console.error = () => {};
  try {
    assert.doesNotThrow(() => worker.scheduled({ cron: '0 4 * * *', scheduledTime: Date.now() }, broken, { waitUntil: (p) => handed.push(p) }));
    assert.equal(handed.length, 1);
    const r = await handed[0];
    assert.equal(typeof r, 'object');
    assert.equal(sent.length, 0);
  } finally { console.error = origErr; }
});

test('mode dry writes nothing and calls Resend never, but reports what it would seed or send', async () => {
  sendOn();
  addSub('a@example.com');
  addSub('b@example.com');
  searchList = OLD_LIST;
  const tables = ['newsletter_subscribers', 'newsletter_tokens', 'newsletter_sent', 'newsletter_deliveries'];
  const snap = () => tables.map(count).join(',') + `|${count('mail_budget')}`;
  let before = snap();
  const first = await run({ mode: 'dry' });
  assert.deepEqual([...first.seeded].sort(), ['first-post', 'second-post']);
  assert.equal(snap(), before);
  await run(); // the real seed
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0)), entry('renamed-post', dayOf(-9))];
  addSub('old@example.com', { status: 'pending', created: Date.now() - 30 * 86400000 }); // clean-up would remove it
  before = snap();
  const r = await run({ mode: 'dry' });
  assert.equal(snap(), before);
  assert.equal(sent.length, 0);
  assert.deepEqual(r.tooOld, ['renamed-post']);
  assert.deepEqual(r.posts, [{ slug: 'fresh-post', recipients: 2, sent: 0, skipped: 0, failed: 0 }]);
  assert.deepEqual(sleeps, []);
});

// ---- Task 3 fix round 1: the Free plan's 50 subrequests per invocation ----
// env.DB wrapper that counts D1 calls (each first/all/run, each batch) plus every fetch, and throws like D1 does past `limit`.
function limitedDB(limit, { failAt = null } = {}) {
  const base = env.DB;
  const c = { n: 0, over: false, d1: 0 };
  const tick = () => {
    c.n++; c.d1++;
    if (failAt !== null && c.d1 === failAt) throw new Error('D1_ERROR: injected');
    if (c.n > limit) { c.over = true; throw new Error('Too many API requests by single worker invocation.'); }
  };
  const wrap = (st) => ({ inner: st, bind: (...a) => wrap(st.bind(...a)), first: (...a) => { tick(); return st.first(...a); }, all: (...a) => { tick(); return st.all(...a); }, run: (...a) => { tick(); return st.run(...a); } });
  onFetch = () => { c.n++; if (c.n > limit) { c.over = true; throw new Error('Too many subrequests.'); } };
  return { db: { prepare: (sql) => wrap(base.prepare(sql)), batch: (l) => { tick(); return base.batch(l.map((x) => x.inner || x)); }, raw: base.raw }, c, base };
}
// every row still 'claimed' must belong to a mail Resend was actually given (a crash after the send), never to an unsent one
function noUnsentClaims() {
  const keys = new Set(sent.map((m) => m.headers['Idempotency-Key']));
  for (const r of rows("SELECT slug, subscriber_id FROM newsletter_deliveries WHERE status = 'claimed'")) assert.ok(keys.has(`nl-post-${r.slug}-${r.subscriber_id}`), `claimed but unsent: ${r.slug} ${r.subscriber_id}`);
}

test('under a D1 + fetch wrapper that throws past 50 calls, each run stops cleanly with subrequests, leaves no unsent claim, and later runs finish everyone once', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 30; i++) addSub(`w${i}@example.com`);
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0)), entry('other-post', dayOf(-1))];
  let r;
  let runs = 0;
  do {
    const { db, c, base } = limitedDB(50);
    env.DB = db;
    r = await run();
    env.DB = base; onFetch = null;
    runs++;
    assert.equal(c.over, false, `run ${runs} went over 50 (${c.n})`);
    assert.ok(c.n <= 45, `run ${runs} used ${c.n}`);
    noUnsentClaims();
    assert.ok(r.stopped === 'subrequests' || r.stopped === 'budget' || r.stopped === null, String(r.stopped));
    if (r.stopped === 'subrequests') assert.ok(r.posts.reduce((n, p) => n + p.sent, 0) >= 9, `a full run sends at least 9 (run ${runs}: ${JSON.stringify(r.posts)})`);
  } while (r.stopped === 'subrequests' && runs < 20);
  assert.equal(r.stopped, 'budget', 'the 25 article units end the day');
  assert.ok(runs >= 3 && runs <= 6, `25 sends took ${runs} runs (the cron fires 6 times)`);
  assert.equal(postMails().length, 25);
  assert.equal(new Set(postMails().map((m) => m.headers['Idempotency-Key'])).size, 25, 'nobody gets the same post twice');
  env.MAIL_TEST_DAY = dayOf(1);
  await runAll();
  assert.equal(postMails().length, 50);
  env.MAIL_TEST_DAY = dayOf(2);
  await runAll();
  assert.equal(postMails().length, 60);
  assert.equal(new Set(postMails().map((m) => m.headers['Idempotency-Key'])).size, 60);
  assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE sent_at IS NULL").length, 0);
});

test('a D1 error at any point of a run leaves no claimed-but-unsent row, clean-up still runs, and the next run sends each subscriber once', async () => {
  const origErr = console.error;
  for (let k = 1; k <= 22; k++) {
    env = { DB: makeD1(), SITE_ORIGIN: ORIGIN, RESEND_API_KEY: 're_test_key', API_ORIGIN: 'https://worker.test', HOLIDAY_CARD: 'off' };
    sent = [];
    await seeded();
    sendOn();
    for (let i = 1; i <= 4; i++) addSub(`k${i}@example.com`);
    addSub('stale@example.com', { status: 'pending', created: Date.now() - 9 * 86400000 });
    searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
    const { db, base } = limitedDB(1000, { failAt: k });
    env.DB = db;
    console.error = () => {};
    let r;
    try { r = await run(); } finally { console.error = origErr; env.DB = base; onFetch = null; }
    assert.equal(typeof r, 'object', `k=${k}`);
    noUnsentClaims();
    if (k > 1) assert.equal(rows("SELECT 1 FROM newsletter_subscribers WHERE email = 'stale@example.com'").length, 0, `clean-up ran (k=${k})`);
    await runAll();
    noUnsentClaims();
    const got = postMails().map(to).sort();
    assert.equal(new Set(got).size, got.length, `nobody twice (k=${k})`);
    // a mail whose 'sent' mark failed stays claimed (sent once, never again); everyone else got exactly one
    assert.deepEqual(got, ['k1@example.com', 'k2@example.com', 'k3@example.com', 'k4@example.com'], `k=${k}`);
  }
});

test('a D1 error inside sendMail is reported as a local error, logged as such, and the claim is released', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  const base = env.DB;
  env.DB = { prepare: (sql) => (sql.includes('mail_budget') ? { bind: () => ({ first: async () => { throw new Error('D1_ERROR: budget table'); } }) } : base.prepare(sql)), batch: (l) => base.batch(l), raw: base.raw };
  const logs = [];
  const origErr = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  let r;
  try { r = await run(); } finally { console.error = origErr; env.DB = base; }
  assert.equal(r.stopped, 'error');
  assert.equal(sent.length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries').length, 0, 'the claim was released');
  assert.ok(logs.some((l) => l.includes('local error before sending') && l.includes('budget table')), logs.join('\n'));
  await run();
  assert.equal(postMails().length, 1);
});

test('a queued post that leaves the list is not sent; after 7 days it is closed, and when it reappears nothing is sent', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com', { confirmed: Date.now() - 3 * 86400000 });
  const D = 86400000;
  // queued two hours ago, nothing sent yet (as if the budget ran out), then unpublished
  env.DB.raw.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES('gone-post', 'x', ?, NULL, 0)").run(Date.now() - 2 * 3600000);
  searchList = OLD_LIST;
  await run({ now: Date.now() + 6 * D });
  assert.equal(sent.length, 0);
  assert.equal(rows("SELECT sent_at FROM newsletter_sent WHERE slug = 'gone-post'")[0].sent_at, null, 'still open at +6 days');
  await run({ now: Date.now() + 8 * D });
  assert.ok(rows("SELECT sent_at FROM newsletter_sent WHERE slug = 'gone-post'")[0].sent_at > 0, 'closed at +8 days');
  searchList = [...OLD_LIST, entry('gone-post', dayOf(0))];
  const r = await run();
  assert.equal(sent.length, 0, 'reappearing sends nothing');
  assert.deepEqual(r.posts, []);
});

test('sendMail with suppressionChecked skips its own suppressed query (the caller checked it in the claim)', async () => {
  let suppressedQueries = 0;
  const base = env.DB;
  const db = { prepare: (sql) => { if (sql.includes('FROM suppressed')) suppressedQueries++; return base.prepare(sql); } };
  const { sendMail } = await import('../../worker/src/mail.js');
  const r = await sendMail({ ...env, DB: db }, null, { kind: 'news', to: 'x@example.com', subject: 's', html: 'h', text: 't', key: 'k1', suppressionChecked: true });
  assert.equal(r.ok, true);
  assert.equal(suppressedQueries, 0);
  await sendMail({ ...env, DB: db }, null, { kind: 'news', to: 'x@example.com', subject: 's', html: 'h', text: 't', key: 'k2' });
  assert.equal(suppressedQueries, 1);
});

test('a low ceiling is honoured inside a page too: every run stays under it and the rest go out in later runs', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 12; i++) addSub(`l${i}@example.com`);
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  for (let runs = 0; runs < 20; runs++) {
    const { db, c, base } = limitedDB(20);
    env.DB = db;
    const r = await run({ subrequestLimit: 20 });
    env.DB = base; onFetch = null;
    assert.equal(c.over, false, `went over 20 (${c.n})`);
    noUnsentClaims();
    if (r.stopped !== 'subrequests') break;
  }
  assert.equal(postMails().length, 12);
  assert.equal(new Set(postMails().map(to)).size, 12);
});

test('an address suppressed after the page was read is not claimed or sent', async () => {
  await seeded();
  sendOn();
  addSub('first@example.com');
  const id = addSub('bounced-now@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  sleepHook = () => { env.DB.raw.exec("INSERT OR IGNORE INTO suppressed(email, reason, created) VALUES('bounced-now@example.com', 'bounce', 1)"); };
  await run();
  assert.deepEqual(postMails().map(to), ['first@example.com']);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id = ?', id).length, 0);
  await run();
  assert.equal(postMails().length, 1, 'never sent later either');
});

// ---- Task 4: owner tools ----
const ADMIN = 'admin-token-for-tests-1234';
async function admin(path, { method = 'GET', body, token = ADMIN } = {}) {
  env.ADMIN_TOKEN = ADMIN;
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await worker.fetch(new Request(`https://api.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil: (p) => { pendingMail.push(p); } });
  const text = await res.text();
  await flushMail();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

test('admin newsletter routes are 401 without the token', async () => {
  addSub('victim@example.com');
  const snap = () => JSON.stringify(['newsletter_sent', 'newsletter_subscribers', 'newsletter_tokens'].map((t) => rows(`SELECT * FROM ${t}`)));
  const before = snap();
  searchList = OLD_LIST;
  for (const [m, p] of [['GET', '/v1/admin/newsletter'], ['GET', '/v1/admin/newsletter/count'], ['POST', '/v1/admin/newsletter/remove'], ['POST', '/v1/admin/newsletter/run'], ['GET', '/v1/admin/newsletter/announce?what=solutions'], ['POST', '/v1/admin/newsletter/announce']]) {
    solutionsBody = solutionsFile();
    assert.equal((await admin(p, { method: m, body: m === 'POST' ? { email: 'a@b.co', mode: 'seed', what: 'solutions' } : undefined, token: null })).status, 401, p);
    assert.equal((await admin(p, { method: m, body: m === 'POST' ? { email: 'victim@example.com', mode: 'seed', what: 'solutions' } : undefined, token: 'wrong-token-wrong-token' })).status, 401, p);
  }
  assert.equal(solutionsReads, 0, 'a rejected announce does not even read the site');
  assert.equal(snap(), before, 'rejected remove, run and announce changed nothing');
});

test('list never contains hash or token fields and filters by status', async () => {
  addSub('a@example.com'); addSub('b@example.com', { status: 'pending' }); addSub('c@example.com', { status: 'unsubscribed', unsubscribed: Date.now() });
  const firstId = rows('SELECT id FROM newsletter_subscribers ORDER BY id LIMIT 1')[0].id;
  await unsubscribeKit(env, firstId);
  const all = await admin('/v1/admin/newsletter?status=all');
  assert.equal(all.json.subscribers.length, 3);
  for (const s of all.json.subscribers) assert.deepEqual(Object.keys(s).sort(), ['confirmed', 'created', 'email', 'id', 'status', 'unsubscribed']);
  assert.ok(!/hash|token|email_key/i.test(JSON.stringify(all.json)));
  assert.deepEqual((await admin('/v1/admin/newsletter?status=pending')).json.subscribers.map((s) => s.email), ['b@example.com']);
  assert.deepEqual((await admin('/v1/admin/newsletter?status=active&limit=1')).json.subscribers.map((s) => s.email), ['a@example.com']);
});

test('list takes an offset so every row can be reached', async () => {
  for (let i = 0; i < 5; i++) addSub(`o${i}@example.com`);
  const a = (await admin('/v1/admin/newsletter?status=all&limit=2')).json.subscribers;
  const b = (await admin('/v1/admin/newsletter?status=all&limit=2&offset=2')).json.subscribers;
  const c = (await admin('/v1/admin/newsletter?status=all&limit=2&offset=4')).json.subscribers;
  assert.deepEqual([a.length, b.length, c.length], [2, 2, 1]);
  assert.equal(new Set([...a, ...b, ...c].map((x) => x.id)).size, 5);
});

test('remove by a different spelling of the address deletes the row, its tokens and its deliveries', async () => {
  const id = addSub('jo.hn@gmail.com');
  const other = addSub('keep@example.com');
  await unsubscribeKit(env, id); await unsubscribeKit(env, other);
  env.DB.raw.exec(`INSERT INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES('x', ${id}, 'sent', 1), ('x', ${other}, 'sent', 1)`);
  env.DB.raw.prepare('UPDATE newsletter_subscribers SET email_key = ? WHERE id = ?').run(canonicalEmail('jo.hn@gmail.com'), id);
  const r = await admin('/v1/admin/newsletter/remove', { method: 'POST', body: { email: ' John+news@GMAIL.com ' } });
  assert.deepEqual(r.json, { removed: 1 });
  assert.equal(rows('SELECT 1 FROM newsletter_subscribers WHERE id = ?', id).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', id).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id = ?', id).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', other).length, 1, 'others untouched');
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id = ?', other).length, 1);
  assert.deepEqual((await admin('/v1/admin/newsletter/remove', { method: 'POST', body: { email: 'John@gmail.com' } })).json, { removed: 0 });
  assert.equal((await admin('/v1/admin/newsletter/remove', { method: 'POST', body: { email: 'nope' } })).status, 400);
});

test("count reports the queue and today's news units", async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 3; i++) addSub(`q${i}@example.com`);
  addSub('p@example.com', { status: 'pending' });
  let c = (await admin('/v1/admin/newsletter/count')).json;
  assert.deepEqual({ pending: c.pending, active: c.active, unsubscribed: c.unsubscribed, newsToday: c.newsToday, newsCap: c.newsCap, articleCap: c.articleCap, paused: c.paused, queue: c.queue }, { pending: 1, active: 3, unsubscribed: 0, newsToday: 0, newsCap: 35, articleCap: 25, paused: false, queue: [] });
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  await run({ subrequestLimit: 14 }); // a short run: at least one sent, not all
  c = (await admin('/v1/admin/newsletter/count')).json;
  const n = postMails().length;
  assert.ok(n >= 1 && n < 3, `sent ${n}`);
  assert.equal(c.newsToday, n);
  assert.deepEqual(c.queue, [{ slug: 'fresh-post', sent: n, left: 3 - n }]);
  addSub('late@example.com', { confirmed: Date.now() + 3600000 }); // joined after the article was queued: the run never mails them
  c = (await admin('/v1/admin/newsletter/count')).json;
  assert.deepEqual(c.queue, [{ slug: 'fresh-post', sent: n, left: 3 - n }], 'a later subscriber is not counted as still to send');
  env.NEWSLETTER_SEND = 'false';
  assert.equal((await admin('/v1/admin/newsletter/count')).json.paused, true);
});

test('run dry changes no row and calls Resend never; run seed on an empty table seeds', async () => {
  searchList = OLD_LIST;
  addSub('a@example.com');
  const snap = () => JSON.stringify(['newsletter_sent', 'newsletter_deliveries', 'newsletter_subscribers', 'newsletter_tokens', 'mail_budget'].map((t) => rows(`SELECT * FROM ${t}`)));
  const before = snap();
  const d = await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'dry' } });
  assert.equal(d.status, 200);
  assert.deepEqual(d.json.seeded, ['first-post', 'second-post']);
  assert.equal(snap(), before);
  assert.equal(sent.length, 0);
  const s = await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'seed' } });
  assert.deepEqual(s.json.seeded, ['first-post', 'second-post']);
  assert.equal(count('newsletter_sent'), 2);
  assert.equal(sent.length, 0);
  assert.equal((await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'send' } })).status, 400);
});

// ---- final review fixes ----
test('article sends leave 10 news units for confirmations, welcomes and goodbyes; a confirmation can still use the full slice', async () => {
  await seeded();
  sendOn();
  env.MAIL_TEST_DAY = '2030-02-01';
  for (let i = 1; i <= 30; i++) addSub(`r${i}@example.com`);
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  const r = await runAll();
  assert.equal(r.stopped, 'budget');
  assert.equal(postMails().length, 25);
  assert.equal(rows("SELECT n FROM mail_budget WHERE day = '2030-02-01' AND kind = 'news'")[0].n, 25);
  for (let i = 0; i < 9; i++) assert.equal(await takeBudget(env, 'news'), true, `reserve unit ${i + 1}`);
  sent = [];
  await sub('late-signup@example.com', {}, { ip: '9.9.9.9' }); // the 35th unit
  assert.equal(sent.length, 1);
  assert.equal(sent[0].body.subject, 'Please confirm your Mayobe Bros subscription');
  assert.equal(await takeBudget(env, 'news'), false, 'the slice is full at 35');
});

test('seed records every listed post not yet recorded, also those from the last 7 days and while paused', async () => {
  await seeded();
  addSub('a@example.com');
  env.NEWSLETTER_SEND = 'false';
  searchList = [...OLD_LIST, entry('yesterday-post', dayOf(-1)), entry('today-post', dayOf(0)), entry('old-renamed', dayOf(-20)), entry('tomorrow-post', dayOf(1))];
  const r = await run({ mode: 'seed' });
  assert.deepEqual([...r.seeded].sort(), ['today-post', 'yesterday-post']);
  assert.deepEqual(r.tooOld, ['old-renamed']);
  const got = Object.fromEntries(rows('SELECT slug, seeded, sent_at FROM newsletter_sent').map((x) => [x.slug, x.seeded === 1 && x.sent_at > 0]));
  assert.deepEqual(got, { 'first-post': true, 'second-post': true, 'yesterday-post': true, 'today-post': true, 'old-renamed': true });
  sendOn();
  const after = await run();
  assert.equal(sent.length, 0, 'switching sending on after seed sends no earlier article');
  assert.deepEqual(after.posts, []);
});

test('dry run checks the subrequest ceiling before each count', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('p-one', dayOf(0)), entry('p-two', dayOf(-1)), entry('p-three', dayOf(-2))];
  const r = await run({ mode: 'dry', subrequestLimit: 4 }); // list fetch + state read + 2 counts
  assert.equal(r.stopped, 'subrequests');
  assert.equal(r.posts.length, 2);
});

/* ------------------------------------------------------------------ article pictures (email redesign, Task 3) */
const imgSrcs = (html) => [...html.matchAll(/<img\b[^>]*\ssrc="([^"]*)"/g)].map((x) => x[1].replace(/&amp;/g, '&'));
const imgAlts = (html) => [...html.matchAll(/<img\b[^>]*\salt="([^"]*)"/g)].map((x) => x[1]);
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
const LOGO_SRC = 'https://mayobebros.com/assets/email/logo.png';

test('new-post email shows the assets/email picture with the post alt text, never the share card', async () => {
  await seeded();
  sendOn();
  addSub('reader@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0), { m: '0a1b2c3d', a: 'A "desk" & <laptop>' })];
  await run();
  const m = postMails()[0].body;
  assert.deepEqual(imgSrcs(m.html), [LOGO_SRC, 'https://mayobebros.com/assets/email/post-fresh-post.jpg?v=0a1b2c3d']);
  assert.equal(imgAlts(m.html)[1], 'A &quot;desk&quot; &amp; &lt;laptop&gt;');
  assert.equal(m.html.includes('/assets/share/'), false);
  assert.equal(m.text.includes('/assets/share/'), false);
  // the picture links to the article
  assert.match(m.html, /<a\b[^>]*href="https:\/\/mayobebros\.com\/post\/educational\/fresh-post\/"[^>]*>\s*<img\b[^>]*post-fresh-post\.jpg/);
});

test('a video post (w) gets the video picture linked to #video-1; no a gives the title as alt', async () => {
  await seeded();
  sendOn();
  addSub('reader@example.com');
  searchList = [...OLD_LIST, entry('video-post', dayOf(0), { m: '0a1b2c3d', w: 'abcdef01', a: undefined, t: 'Video & Talk' })];
  await run();
  const m = postMails()[0].body;
  assert.deepEqual(imgSrcs(m.html), [LOGO_SRC, 'https://mayobebros.com/assets/email/video-video-post.jpg?v=abcdef01']);
  assert.equal(imgAlts(m.html)[1], 'Watch the video: Video &amp; Talk');
  assert.match(m.html, /<a\b[^>]*href="https:\/\/mayobebros\.com\/post\/educational\/video-post\/#video-1"[^>]*>\s*<img\b/);
  assert.ok(m.text.includes('Watch the video: https://mayobebros.com/post/educational/video-post/#video-1'));
  // without a, the post picture's alt is the title
  sent = [];
  searchList = [...OLD_LIST, entry('plain-post', dayOf(0), { a: undefined, t: 'Plain & Simple' })];
  await run();
  assert.equal(imgAlts(postMails()[0].body.html)[1], 'Plain &amp; Simple');
});

test('malformed m or w (a path, upper case, 9 characters, a number) gives no picture; a hostile a is escaped and cut to 150 characters', async () => {
  await seeded();
  sendOn();
  addSub('reader@example.com');
  const bad = ['../../x', '0A1B2C3D', '0a1b2c3d9', 12345678, '/assets/share/post-x.jpg', '0a1b2c3', '', null, { v: '0a1b2c3d' }];
  searchList = [...OLD_LIST, ...bad.map((v, i) => entry(`bad-${i}`, dayOf(0), { m: v, w: v }))];
  await runAll();
  assert.equal(postMails().length, bad.length);
  for (const x of postMails()) assert.deepEqual(imgSrcs(x.body.html), [LOGO_SRC], x.body.subject);
  // hostile alt text
  sent = [];
  const hostile = '<img src=x onerror=alert(1)> "q" \r\n‮' + 'long '.repeat(80);
  searchList = [...OLD_LIST, entry('alt-post', dayOf(0), { a: hostile })];
  await run();
  const h = postMails()[0].body.html;
  assert.equal(imgSrcs(h).length, 2);
  const alt = imgAlts(h)[1];
  assert.ok(!/[<>"\r\n‮]/.test(alt), alt.slice(0, 60));
  assert.ok(unesc(alt).length <= 150, String(unesc(alt).length));
  assert.ok(unesc(alt).startsWith('<img src=x onerror=alert(1)> "q"'));
  assert.equal(h.includes('<img src=x'), false);
  // an a that is not a string is ignored (the title is used)
  sent = [];
  searchList = [...OLD_LIST, entry('alt-obj', dayOf(0), { a: { toString: () => 'EVIL' } })];
  await run();
  assert.equal(imgAlts(postMails()[0].body.html)[1], 'Title alt-obj');
});

test('welcome uses lead picture and thumbnails from search.json, newest first', async () => {
  await confirmed();
  const m = sent[0].body;
  // new-one (2026-10-30) leads with its large picture; mid-one (a video post) and older-one follow as thumbnails
  assert.deepEqual(imgSrcs(m.html), [LOGO_SRC, 'https://mayobebros.com/assets/email/post-new-one.jpg?v=0b0b0b0b',
    'https://mayobebros.com/assets/email/thumb-mid-one.jpg?v=0c0c0c0c', 'https://mayobebros.com/assets/email/thumb-older-one.jpg?v=0d0d0d0d']);
  assert.deepEqual(imgAlts(m.html).slice(1), ['Alt new', 'Mid One', 'Older One'], 'the lead keeps the cover alt; thumbnails are named by their title');
  assert.match(m.html, /JOBS AND INTERNSHIPS · VIDEO/);
  assert.ok(m.text.includes('Watch the video: https://mayobebros.com/post/mid-one/#video-1'));
  assert.equal(m.html.includes('old-one.jpg'), false);
  assert.equal(m.html.includes('/assets/share/'), false);
});

test('picture addresses are identical for two subscribers and contain no token', async () => {
  await seeded();
  sendOn();
  addSub('one@example.com');
  addSub('two@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0), { w: 'abcdef01' })];
  await run();
  const [a, b] = postMails().map((x) => x.body);
  assert.ok(a && b);
  assert.deepEqual(imgSrcs(a.html), imgSrcs(b.html));
  for (const x of [a, b]) {
    const tok = tokenFrom({ body: x }, 'newsletter/#u=');
    for (const src of imgSrcs(x.html)) {
      assert.ok(!src.includes(tok) && !/one@|two@|example\.com/.test(src), src);
      assert.match(src, /^https:\/\/mayobebros\.com\/assets\/email\/[a-z0-9-]+\.(jpg|png)(\?v=[0-9a-f]{8})?$/);
    }
  }
});

test('with SITE_ORIGIN http://127.0.0.1:8000, links use it and pictures stay on https://mayobebros.com', async () => {
  env.SITE_ORIGIN = 'http://127.0.0.1:8000';
  await seeded();
  sendOn();
  addSub('reader@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0), { w: 'abcdef01' })];
  await run();
  const m = postMails()[0].body;
  for (const src of imgSrcs(m.html)) assert.ok(src.startsWith('https://mayobebros.com/assets/email/'), src);
  assert.ok(m.html.includes('href="http://127.0.0.1:8000/post/educational/fresh-post/"'));
  assert.ok(m.html.includes('href="http://127.0.0.1:8000/post/educational/fresh-post/#video-1"'));
  assert.ok(m.text.includes('http://127.0.0.1:8000/newsletter/#u='));
  // the welcome too
  sent = [];
  searchList = FIXTURE;
  await confirmed('local@example.com');
  const w = sent[0].body;
  for (const src of imgSrcs(w.html)) assert.ok(src.startsWith('https://mayobebros.com/assets/email/'), src);
  assert.ok(w.html.includes('href="http://127.0.0.1:8000/post/new-one/"'));
});

test('image fields cost no subrequest: with subrequestLimit 20 the same number of emails go out with and without m, w and a', async () => {
  const perRun = async (fields) => {
    env = { DB: makeD1(), SITE_ORIGIN: ORIGIN, RESEND_API_KEY: 're_test_key', API_ORIGIN: 'https://worker.test', HOLIDAY_CARD: 'off' };
    sent = [];
    await seeded();
    sendOn();
    for (let i = 1; i <= 12; i++) addSub(`s${i}@example.com`);
    const strip = (e) => { const { m, w, a, ...rest } = e; return rest; };
    searchList = [...OLD_LIST, entry('fresh-post', dayOf(0), fields ? { w: 'abcdef01' } : {})].map((e) => (fields ? e : strip(e)));
    const counts = [];
    for (let runs = 0; runs < 20; runs++) {
      const before = postMails().length;
      const { db, c, base } = limitedDB(20);
      env.DB = db;
      const r = await run({ subrequestLimit: 20 });
      env.DB = base; onFetch = null;
      assert.equal(c.over, false);
      counts.push(postMails().length - before);
      if (r.stopped !== 'subrequests') break;
    }
    return counts;
  };
  const withFields = await perRun(true);
  const without = await perRun(false);
  assert.deepEqual(withFields, without);
  assert.equal(withFields.reduce((a, b) => a + b, 0), 12);
  assert.ok(withFields[0] > 0);
});

// ---- NECTA results pages: one email for the whole batch, never one per page ----
const resultsEntry = (exam, year, d) => entry(`necta-${exam}-results-${year}`, d, { u: `/post/educational/results/necta-${exam}-results-${year}/`, t: `NECTA ${exam.toUpperCase()} RESULTS ${year} | MAYOBE BROS` });
const RESULT_PAGES = ['csee', 'acsee', 'psle'].flatMap((exam) => Array.from({ length: 10 }, (_, i) => resultsEntry(exam, 2016 + i, dayOf(-20 + i))));
const digestMails = () => sent.filter((m) => m.body.subject.startsWith('New on Mayobe Bros:'));
const resultsUrl = (exam, year) => `https://mayobebros.com/post/educational/results/necta-${exam}-results-${year}/`;

test('a batch of results pages goes out as ONE email per subscriber that lists every page and links the Results section; no page is emailed alone', async () => {
  await seeded();
  sendOn();
  const a = addSub('a@example.com');
  const b = addSub('b@example.com');
  addSub('pending@example.com', { status: 'pending' });
  searchList = [...OLD_LIST, ...RESULT_PAGES];
  const r = await run();
  assert.equal(r.stopped, null);
  assert.equal(postMails().length, 0, 'no per-page email');
  assert.equal(sent.length, 2, 'one email each, nothing else');
  assert.deepEqual(digestMails().map(to).sort(), ['a@example.com', 'b@example.com']);
  const m = digestMails()[0].body;
  assert.equal(m.subject, 'New on Mayobe Bros: NECTA results, 2016 to 2025');
  for (const p of RESULT_PAGES) assert.ok(m.html.includes(resultsUrl(p.s.split('-')[1], p.s.slice(-4))) && m.text.includes(resultsUrl(p.s.split('-')[1], p.s.slice(-4))), p.s);
  assert.ok(m.html.includes('https://mayobebros.com/category/educational/results/'), 'links the Results section');
  assert.ok(m.text.includes('We added 30 NECTA results pages'));
  assert.ok(/newsletter\/#u=[A-Za-z0-9_-]{32,64}/.test(m.html), 'the real unsubscribe link');
  assert.equal(digestMails()[0].body.headers['List-Unsubscribe'].startsWith('<https://worker.test/v1/newsletter/one-click?t='), true);
  assert.deepEqual(r.digest, { slug: r.posts[0].slug, posts: 30 });
  assert.deepEqual(r.posts, [{ slug: r.digest.slug, recipients: 2, sent: 2, skipped: 0, failed: 0, posts: 30 }]);
  const del = rows('SELECT slug, subscriber_id, status FROM newsletter_deliveries ORDER BY subscriber_id').map((x) => ({ ...x }));
  assert.deepEqual(del, [{ slug: r.digest.slug, subscriber_id: a, status: 'sent' }, { slug: r.digest.slug, subscriber_id: b, status: 'sent' }]);
  const pages = rows("SELECT sent_at, seeded FROM newsletter_sent WHERE slug LIKE 'necta-%'");
  assert.equal(pages.length, 30);
  assert.ok(pages.every((x) => x.sent_at > 0 && x.seeded === 0), 'every page is closed, none seeded');
  await run();
  assert.equal(sent.length, 2, 'a second run sends nothing');
});

test('an article and a results batch on the same day: one article email and one results email for each reader', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0)), ...RESULT_PAGES.slice(0, 5)];
  await run();
  assert.deepEqual(postMails().map((m) => m.body.subject), ['New article: Title fresh-post']);
  assert.equal(digestMails().length, 1);
  assert.ok(digestMails()[0].body.text.includes('We added 5 NECTA results pages'));
});

test('results pages older than 60 days are recorded, never announced; seed records the others as handled', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  const ancient = resultsEntry('csee', 2003, dayOf(-61));
  searchList = [...OLD_LIST, ancient];
  const r = await run();
  assert.deepEqual(r.tooOld, [ancient.s]);
  assert.equal(sent.length, 0);
  assert.equal(rows(`SELECT seeded FROM newsletter_sent WHERE slug = '${ancient.s}'`)[0].seeded, 1);
  searchList = [...OLD_LIST, ancient, ...RESULT_PAGES];
  const s = await run({ mode: 'seed' });
  assert.equal(sent.length, 0);
  assert.equal(s.seeded.length, 30);
  await run();
  assert.equal(sent.length, 0, 'seeded pages are never announced');
});

test('NEWSLETTER_SEND off: results pages are not queued and nothing is sent; switching it on later announces them once', async () => {
  await seeded();
  addSub('a@example.com');
  env.NEWSLETTER_SEND = 'false';
  searchList = [...OLD_LIST, ...RESULT_PAGES];
  await run();
  assert.equal(sent.length, 0);
  assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug LIKE 'necta-%'").length, 0);
  sendOn();
  await run();
  assert.equal(digestMails().length, 1);
});

test('40 subscribers: the batch goes out over two days under one key; a page added meanwhile joins it; a page added after it is finished starts the next email', async () => {
  await seeded();
  sendOn();
  env.MAIL_TEST_DAY = '2030-01-01';
  for (let i = 1; i <= 40; i++) addSub(`s${i}@example.com`);
  for (let i = 0; i < 3; i++) assert.equal(await takeBudget(env, 'news'), true);
  searchList = [...OLD_LIST, ...RESULT_PAGES.slice(0, 20)];
  const r1 = await runAll();
  assert.equal(r1.stopped, 'budget');
  assert.equal(digestMails().length, 22);
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug LIKE 'necta-%' AND sent_at IS NULL")[0].n, 20, 'still open');
  const key = r1.digest.slug;
  searchList = [...OLD_LIST, ...RESULT_PAGES.slice(0, 25)]; // five more pages while the batch is going out
  env.MAIL_TEST_DAY = '2030-01-02';
  const r2 = await runAll();
  assert.equal(r2.stopped, null);
  assert.equal(r2.digest.slug, key, 'the same key, so nobody is mailed twice');
  assert.equal(digestMails().length, 40);
  assert.equal(new Set(digestMails().map(to)).size, 40, 'each reader once');
  assert.ok(digestMails()[0].body.text.includes('We added 20 NECTA results pages'));
  assert.ok(digestMails()[39].body.text.includes('We added 25 NECTA results pages'), 'readers served on day two see the added pages');
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug LIKE 'necta-%' AND sent_at IS NULL")[0].n, 0);
  searchList = [...OLD_LIST, ...RESULT_PAGES.slice(0, 25), resultsEntry('ftna', 2025, dayOf(0))];
  env.MAIL_TEST_DAY = '2030-01-03';
  const r3 = await runAll();
  assert.notEqual(r3.digest.slug, key, 'a new batch is a new email');
  assert.equal(r3.stopped, 'budget');
  assert.equal(digestMails().length, 65, 'a day sends what is left of the 25 article units');
  env.MAIL_TEST_DAY = '2030-01-04';
  await runAll();
  assert.equal(digestMails().length, 80);
  assert.ok(digestMails()[79].body.text.includes('We added 1 NECTA results page,'));
  assert.equal(new Set(digestMails().slice(40).map(to)).size, 40, 'each reader once for the second email too');
});

test('two runs started together send the results email once per reader', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 4; i++) addSub(`s${i}@example.com`);
  searchList = [...OLD_LIST, ...RESULT_PAGES];
  const ctx = cronCtx();
  await Promise.all([runNewsletter(env, ctx, { sleep: recSleep }), runNewsletter(env, ctx, { sleep: recSleep })]);
  await flushMail();
  assert.equal(digestMails().length, 4);
  assert.equal(new Set(digestMails().map(to)).size, 4);
});

test('a results page that has left the list is not in the email; the others still go', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, ...RESULT_PAGES];
  env.NEWSLETTER_SEND = 'false';
  await run(); // nothing queued while paused
  sendOn();
  searchList = [...OLD_LIST, ...RESULT_PAGES.slice(1)];
  await run();
  assert.equal(digestMails().length, 1);
  assert.equal(digestMails()[0].body.text.includes(resultsUrl('csee', 2016)), false);
  assert.ok(digestMails()[0].body.text.includes('We added 29 NECTA results pages'));
});

test('a dry run reports the results email and its readers and changes no row; count shows the waiting batch as one line', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 3; i++) addSub(`s${i}@example.com`);
  searchList = [...OLD_LIST, ...RESULT_PAGES];
  const before = JSON.stringify(rows('SELECT * FROM newsletter_sent'));
  const d = (await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'dry' } })).json;
  assert.equal(d.digest.posts, 30);
  assert.deepEqual(d.posts.map((p) => [p.recipients, p.posts]), [[3, 30]]);
  assert.equal(JSON.stringify(rows('SELECT * FROM newsletter_sent')), before);
  assert.equal(sent.length, 0);
  await run({ subrequestLimit: 14 }); // a short run: some sent, not all
  const n = digestMails().length;
  assert.ok(n >= 1 && n < 3, `sent ${n}`);
  const c = (await admin('/v1/admin/newsletter/count')).json;
  assert.equal(c.queue.length, 1);
  assert.match(c.queue[0].slug, /^results-digest-\d+$/);
  assert.deepEqual({ posts: c.queue[0].posts, sent: c.queue[0].sent, left: c.queue[0].left }, { posts: 30, sent: n, left: 3 - n });
});

test('the first run ever seeds results pages with everything else and sends nothing', async () => {
  addSub('a@example.com');
  sendOn();
  searchList = [...OLD_LIST, ...RESULT_PAGES];
  const r = await run();
  assert.equal(r.seeded.length, 32);
  assert.equal(sent.length, 0);
  await run();
  assert.equal(sent.length, 0);
});

// ---- A-Level combination guides (jobs-for-<code>-combination): the second batch kind, one email, never one per guide ----
const GUIDE_CODES = ['pcm', 'pcb', 'hgl', 'egm', 'hgk', 'cbg', 'hkl', 'hge', 'pgm', 'cbn'];
const guideEntry = (code, d) => entry(`jobs-for-${code}-combination`, d, { u: `/post/educational/jobs-for-${code}-combination/`, t: `Jobs for ${code.toUpperCase()} combination` });
const GUIDES = GUIDE_CODES.map((c, i) => guideEntry(c, dayOf(-2 + (i > 5 ? 0 : -1))));
const guideMails = () => sent.filter((m) => m.body.subject.includes('combination guide'));
const resultsMails = () => sent.filter((m) => m.body.subject.includes('NECTA results'));

test('a batch of combination guides goes out as ONE email per subscriber that lists every guide; none is emailed alone', async () => {
  await seeded();
  sendOn();
  const a = addSub('a@example.com');
  const b = addSub('b@example.com');
  searchList = [...OLD_LIST, ...GUIDES];
  const r = await run();
  assert.equal(r.stopped, null);
  assert.equal(postMails().length, 0, 'no per-guide email');
  assert.equal(sent.length, 2);
  assert.deepEqual(guideMails().map(to).sort(), ['a@example.com', 'b@example.com']);
  const m = guideMails()[0].body;
  assert.equal(m.subject, 'New on Mayobe Bros: 10 combination guides for Form Four and Form Six leavers');
  for (const g of GUIDES) assert.ok(m.html.includes(`https://mayobebros.com${g.u}`) && m.text.includes(`https://mayobebros.com${g.u}`), g.s);
  assert.ok(m.html.includes('/assets/email/thumb-jobs-for-pcm-combination.jpg?v=5eed5eed'), 'thumbnails come from the search.json entry');
  assert.ok(m.html.includes('https://mayobebros.com/post/educational/combination-na-aina-ya-kazi-utakayofanya/'));
  assert.ok(/newsletter\/#u=[A-Za-z0-9_-]{32,64}/.test(m.html), 'the real unsubscribe link');
  assert.match(r.guidesDigest.slug, /^guides-digest-\d+$/);
  assert.deepEqual(r.guidesDigest, { slug: r.posts[0].slug, posts: 10 });
  assert.equal(r.digest, undefined, 'no results batch in this run');
  const del = rows('SELECT slug, subscriber_id, status FROM newsletter_deliveries ORDER BY subscriber_id').map((x) => ({ ...x }));
  assert.deepEqual(del, [{ slug: r.guidesDigest.slug, subscriber_id: a, status: 'sent' }, { slug: r.guidesDigest.slug, subscriber_id: b, status: 'sent' }]);
  const rowsLeft = rows("SELECT sent_at, seeded FROM newsletter_sent WHERE slug GLOB 'jobs-for-*-combination'");
  assert.equal(rowsLeft.length, 10);
  assert.ok(rowsLeft.every((x) => x.sent_at > 0 && x.seeded === 0), 'every guide is closed, none seeded');
  const key = r.guidesDigest.slug;
  await run();
  assert.equal(sent.length, 2, 'a second run sends nothing');
  assert.equal(rows('SELECT DISTINCT slug FROM newsletter_deliveries')[0].slug, key, 'the key is stable');
});

test('a guide added while the batch is still going out joins it; one added after it finished starts the next email', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 3; i++) addSub(`s${i}@example.com`);
  searchList = [...OLD_LIST, ...GUIDES.slice(0, 5)];
  await run({ subrequestLimit: 14 });
  const n = guideMails().length;
  assert.ok(n >= 1 && n < 3, `sent ${n}`);
  searchList = [...OLD_LIST, ...GUIDES.slice(0, 8)];
  await run();
  assert.equal(guideMails().length, 3, 'still one email each');
  assert.ok(guideMails().at(-1).body.text.includes('We added 8 guides'), 'readers served later see the added guides');
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug GLOB 'jobs-for-*-combination' AND sent_at IS NULL")[0].n, 0);
  searchList = [...OLD_LIST, ...GUIDES.slice(0, 8), guideEntry('zzz', dayOf(0))];
  await run();
  assert.equal(guideMails().length, 6, 'the later guide is a new email to everyone');
  assert.ok(guideMails().at(-1).body.text.includes('We added 1 guide.'));
  assert.equal(new Set(rows('SELECT slug FROM newsletter_deliveries').map((x) => x.slug)).size, 2);
});

test('results batch and guides batch in the same run send two separate emails and never touch each other', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0)), ...RESULT_PAGES.slice(0, 5), ...GUIDES];
  const r = await run();
  assert.equal(postMails().length, 1);
  assert.equal(resultsMails().length, 1);
  assert.equal(guideMails().length, 1);
  assert.equal(sent.length, 3);
  assert.equal(r.digest.posts, 5);
  assert.equal(r.guidesDigest.posts, 10);
  assert.match(r.digest.slug, /^results-digest-/);
  assert.match(r.guidesDigest.slug, /^guides-digest-/);
  assert.ok(!resultsMails()[0].body.text.includes('jobs-for-') && !guideMails()[0].body.text.includes('necta-'));
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE sent_at IS NULL AND seeded = 0")[0].n, 0, 'every row closed');
});

test('only one kind pending: closing one batch leaves the other open', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, ...RESULT_PAGES.slice(0, 5), ...GUIDES.slice(0, 3)];
  await run({ subrequestLimit: 8 }); // too short for everything
  const open = rows('SELECT slug FROM newsletter_sent WHERE sent_at IS NULL AND seeded = 0').map((x) => x.slug);
  const done = rows('SELECT slug FROM newsletter_sent WHERE sent_at IS NOT NULL AND seeded = 0').map((x) => x.slug);
  assert.ok(open.length + done.length === 8);
  for (const kind of [/^necta-/, /^jobs-for-/]) {
    const states = new Set([...open.filter((s) => kind.test(s)).map(() => 'open'), ...done.filter((s) => kind.test(s)).map(() => 'done')]);
    assert.equal(states.size, 1, `one kind is never half closed: ${kind}`);
  }
  await run();
  assert.equal(sent.length, 2);
});

test('a guide older than 14 days is recorded, never emailed; a younger one is; other posts keep the 7-day rule', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, guideEntry('pcm', dayOf(-15)), guideEntry('hgl', dayOf(-13)), entry('week-old-post', dayOf(-10))];
  const r = await run();
  assert.deepEqual(r.tooOld.sort(), ['jobs-for-pcm-combination', 'week-old-post']);
  assert.equal(guideMails().length, 1);
  assert.ok(guideMails()[0].body.subject.includes('1 combination guide for'));
  assert.ok(!guideMails()[0].body.text.includes('jobs-for-pcm-combination'));
  assert.equal(postMails().length, 0);
});

test('a slug that only looks like a guide (hyphen in the code) is an ordinary post, emailed alone', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('jobs-for-a-b-combination', dayOf(0))];
  await run();
  assert.equal(postMails().length, 1);
  assert.equal(guideMails().length, 0);
});

test('ordinary posts are still emailed one by one next to a guides batch', async () => {
  await seeded();
  sendOn();
  addSub('a@example.com');
  searchList = [...OLD_LIST, entry('news-a', dayOf(-1)), entry('news-b', dayOf(0)), ...GUIDES.slice(0, 4)];
  await run();
  assert.equal(postMails().length, 2);
  assert.equal(guideMails().length, 1);
});

test('a dry run reports the guides email and changes no row; count shows the waiting guides as one line', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 3; i++) addSub(`s${i}@example.com`);
  searchList = [...OLD_LIST, ...GUIDES];
  const before = JSON.stringify(rows('SELECT * FROM newsletter_sent'));
  const d = (await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'dry' } })).json;
  assert.equal(d.guidesDigest.posts, 10);
  assert.deepEqual(d.posts.map((p) => [p.recipients, p.posts]), [[3, 10]]);
  assert.equal(JSON.stringify(rows('SELECT * FROM newsletter_sent')), before);
  assert.equal(sent.length, 0);
  await run({ subrequestLimit: 14 });
  const n = guideMails().length;
  assert.ok(n >= 1 && n < 3, `sent ${n}`);
  const c = (await admin('/v1/admin/newsletter/count')).json;
  assert.equal(c.queue.length, 1);
  assert.match(c.queue[0].slug, /^guides-digest-\d+$/);
  assert.deepEqual({ posts: c.queue[0].posts, sent: c.queue[0].sent, left: c.queue[0].left }, { posts: 10, sent: n, left: 3 - n });
});

// ---- Past papers (necta-<exam>-past-papers-<year>): the third batch kind, ONE announcement, once, exempt from seed ----
const PAPER_EXAMS = ['csee', 'acsee', 'psle', 'ftna'];
// dated months ago on purpose (the owner dates them Sep-Oct so listings show the newest year first)
const PAPERS = PAPER_EXAMS.flatMap((x) => [2025, 2024, 2023].map((y, i) => entry(`necta-${x}-past-papers-${y}`, dayOf(-60 - i), { u: `/post/educational/examination-past-papers/necta-${x}-past-papers-${y}/` })));
const paperMails = () => sent.filter((m) => m.body.subject.startsWith('Past papers are now on Mayobe Bros'));

test('past papers: seed does not swallow them; the next run sends ONE announcement per subscriber, even though the posts are months old', async () => {
  await seeded();
  const a = addSub('a@example.com');
  const b = addSub('b@example.com');
  searchList = [...OLD_LIST, ...PAPERS, entry('some-fresh-post', dayOf(-1))];
  const s = await run({ mode: 'seed' });
  assert.deepEqual(s.seeded, ['some-fresh-post'], 'only the ordinary post is seeded');
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug GLOB 'necta-*-past-papers-*'")[0].n, 0, 'no papers row written by seed');
  sendOn();
  const d = (await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'dry' } })).json;
  assert.deepEqual(d.posts.map((p) => [p.slug, p.recipients, p.posts]), [['papers-digest-announcement', 2, 12]]);
  const r = await run();
  assert.equal(r.stopped, null);
  assert.equal(postMails().length, 0, 'no per-post email');
  assert.equal(sent.length, 2);
  assert.deepEqual(paperMails().map(to).sort(), ['a@example.com', 'b@example.com']);
  const m = paperMails()[0].body;
  assert.equal(m.subject, 'Past papers are now on Mayobe Bros: CSEE, ACSEE, FTNA, PSLE and more');
  assert.ok(m.subject.length <= 70);
  assert.ok(m.html.includes('/post/educational/examination-past-papers/necta-csee-past-papers-2025/'));
  assert.ok(m.text.includes('Copyright NECTA.') && /newsletter\/#u=[A-Za-z0-9_-]{32,64}/.test(m.html));
  assert.deepEqual(r.papersDigest, { slug: 'papers-digest-announcement', posts: 12 });
  const del = rows('SELECT slug, subscriber_id, status FROM newsletter_deliveries ORDER BY subscriber_id').map((x) => ({ ...x }));
  assert.deepEqual(del, [{ slug: 'papers-digest-announcement', subscriber_id: a, status: 'sent' }, { slug: 'papers-digest-announcement', subscriber_id: b, status: 'sent' }]);
  const sentinel = rows("SELECT sent_at, seeded FROM newsletter_sent WHERE slug = 'papers-digest-announcement'")[0];
  assert.ok(sentinel.sent_at > 0 && sentinel.seeded === 1, 'the one-time sentinel is written');
  await run();
  assert.equal(sent.length, 2, 'a second run sends nothing');
});

test('past papers: a year added after the announcement never triggers a second email, not even for a new subscriber', async () => {
  await seeded();
  addSub('a@example.com');
  searchList = [...OLD_LIST, ...PAPERS];
  sendOn();
  await run();
  assert.equal(paperMails().length, 1);
  addSub('late@example.com');
  searchList = [...OLD_LIST, ...PAPERS, entry('necta-csee-past-papers-2022', dayOf(-1), { u: '/post/educational/examination-past-papers/necta-csee-past-papers-2022/' })];
  const r = await run();
  assert.equal(paperMails().length, 1, 'no second email');
  assert.deepEqual(r.tooOld, ['necta-csee-past-papers-2022'], 'recorded as already handled');
  assert.equal(r.papersDigest, undefined);
  await run();
  assert.equal(sent.length, 1);
});

test('past papers: a run cut short keeps the announcement open; count shows one line; the guarantee is the delivery key', async () => {
  await seeded();
  for (let i = 1; i <= 3; i++) addSub(`s${i}@example.com`);
  searchList = [...OLD_LIST, ...PAPERS];
  sendOn();
  await run({ subrequestLimit: 14 });
  const n = paperMails().length;
  assert.ok(n >= 1 && n < 3, `sent ${n}`);
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug = 'papers-digest-announcement'")[0].n, 0, 'not finished: no sentinel yet');
  const c = (await admin('/v1/admin/newsletter/count')).json;
  assert.equal(c.queue.length, 1);
  assert.deepEqual({ slug: c.queue[0].slug, posts: c.queue[0].posts, sent: c.queue[0].sent, left: c.queue[0].left }, { slug: 'papers-digest-announcement', posts: 12, sent: n, left: 3 - n });
  await run();
  assert.equal(paperMails().length, 3, 'everyone got exactly one');
  assert.equal(rows('SELECT COUNT(*) AS n FROM newsletter_deliveries')[0].n, 3);
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug = 'papers-digest-announcement' AND sent_at > 0")[0].n, 1);
});

// The state of the live database since the papers announcement went out: its sentinel row exists. Six more papers posts then appear on the
// site (dsee 2021 to 2024, gatce 2023 and 2024: years that have a solution but no retyped paper).
test('past papers: once the announcement is finished, the six pages that appear with the solutions are recorded and never emailed', async () => {
  await seeded();
  env.DB.raw.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES('papers-digest-announcement', 'Past papers are now on Mayobe Bros', ?, ?, 1)").run(Date.now() - 20 * 86400000, Date.now() - 18 * 86400000);
  addSub('a@example.com');
  sendOn();
  const six = [['dsee', 2021], ['dsee', 2022], ['dsee', 2023], ['dsee', 2024], ['gatce', 2023], ['gatce', 2024]]
    .map(([x, y]) => entry(`necta-${x}-past-papers-${y}`, dayOf(0), { u: `/post/educational/examination-past-papers/necta-${x}-past-papers-${y}/` }));
  searchList = [...OLD_LIST, ...six];
  const slugs = six.map((p) => p.s).sort();
  const d = (await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'dry' } })).json;
  assert.deepEqual([d.posts, [...d.tooOld].sort()], [[], slugs]);
  const r = await run();
  assert.deepEqual([...r.tooOld].sort(), slugs);
  assert.equal(r.papersDigest, undefined);
  for (const row of rows("SELECT slug, sent_at, seeded FROM newsletter_sent WHERE slug GLOB 'necta-*-past-papers-*'")) assert.ok(row.sent_at > 0 && row.seeded === 1, row.slug);
  for (const day of [0, 1, 40, 200]) await run({ now: Date.now() + day * 86400000 });
  assert.equal(sent.length, 0);
  assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug = 'papers-digest-announcement'").length, 1, 'the sentinel is never cleaned away');
});

// ---- D1's own limit: a LIKE or GLOB pattern of more than 50 bytes is refused ("LIKE or GLOB pattern too complex") ----
test('no LIKE or GLOB pattern of the Worker is longer than the 50 bytes D1 accepts', () => {
  const bytes = (x) => Buffer.byteLength(x);
  for (const b of BATCHES) for (const g of b.globs) assert.ok(bytes(g) <= 50, `${b.key}: ${bytes(g)} bytes: ${g}`);
  const dir = new URL('../../worker/src/', import.meta.url);
  let literals = 0;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/\b(?:LIKE|GLOB)\s*(.{0,120})/g)) {
      const lit = /^'((?:[^']|'')*)'/.exec(m[1]);
      if (lit && !lit[1].includes('${')) { literals++; assert.ok(bytes(lit[1]) <= 50, `${f}: ${lit[1]}`); continue; }
      // anything that is not a plain literal must be the one place that writes the batch patterns checked above; a bound or built pattern
      // would need its own check here
      if (/^['`?$]/.test(m[1])) assert.ok(f === 'newsletter.js' && m[1].startsWith("'${g}'"), `${f}: a LIKE or GLOB pattern this test cannot measure: ${m[0]}`);
    }
  }
  assert.ok(literals >= 0);
  assert.equal(env.DB.raw.limits.likePatternLength, 50, 'the test database refuses what D1 refuses');
});

test('combination guides: the slug rule and the SQL patterns accept exactly the same codes', () => {
  const kind = BATCHES.find((b) => b.key === 'guidesDigest');
  const slugs = ['', 'a', 'pc', 'pcm', 'pcmb', 'pcmbg', 'pcmbgh', 'pcmbghi', 'PCM', 'p1m', 'a-b', 'p-m'].map((c) => `jobs-for-${c}-combination`).concat(['jobs-for-pcm-combinations', 'xjobs-for-pcm-combination']);
  for (const slug of slugs) {
    const sql = rows(`SELECT (${kind.globs.map((g) => `?1 GLOB '${g}'`).join(' OR ')}) AS hit`, slug)[0].hit === 1;
    assert.equal(sql, GUIDES_SLUG_RE.test(slug), slug);
  }
  assert.ok(GUIDES_SLUG_RE.test('jobs-for-pcm-combination') && !GUIDES_SLUG_RE.test('jobs-for-pcmbgh-combination'));
});

test('count answers 200 while ordinary posts, results pages, guides and papers all wait (it answered 500 on D1)', async () => {
  await seeded();
  const t = Date.now();
  for (const s of ['some-post', 'necta-csee-results-2030', 'jobs-for-pcm-combination', 'necta-csee-past-papers-2030']) env.DB.raw.prepare('INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES(?, ?, ?, NULL, 0)').run(s, s, t);
  const c = await admin('/v1/admin/newsletter/count');
  assert.equal(c.status, 200);
  assert.deepEqual(c.json.queue.map((q) => q.slug), ['some-post', `results-digest-${t}`, `guides-digest-${t}`, 'papers-digest-announcement']);
});

// ---- The solutions announcement: ONE email, once, only after the owner queued it, only with the live /data/solutions.json ----
const ANNOUNCE = '/v1/admin/newsletter/announce';
const DAY = 86400000;
const solUrl = (exam, year) => `/post/educational/examination-past-papers/necta-${exam}-past-papers-${year}/`;
// data/solutions.json as scripts/build.mjs writes it, from { exam: { year: count } }
function solutionsFile(by = { psle: { 2024: 2 }, csee: { 2025: 3, 2024: 4 }, gatce: { 2020: 1 } }) {
  const exams = Object.entries(by).map(([exam, y]) => {
    const years = Object.entries(y).map(([year, n]) => ({ year: Number(year), solutions: n, url: solUrl(exam, year) })).sort((a, b) => b.year - a.year);
    return { exam, solutions: years.reduce((n, x) => n + x.solutions, 0), years };
  });
  return { v: 1, updated: '2026-12-23', total: exams.reduce((n, x) => n + x.solutions, 0), exams };
}
const solutionMails = () => sent.filter((m) => m.body.subject.startsWith('Solutions to NECTA past papers'));
const annRow = () => { const r = rows('SELECT slug, queued_at, sent_at, seeded FROM newsletter_sent WHERE slug = ?', SOLUTIONS_KEY)[0]; return r ? { ...r } : null; };
const queueSolutions = () => admin(ANNOUNCE, { method: 'POST', body: { what: 'solutions' } });
const previewSolutions = () => admin(`${ANNOUNCE}?what=solutions`);
const everything = () => JSON.stringify(['newsletter_sent', 'newsletter_deliveries', 'newsletter_subscribers', 'newsletter_tokens', 'mail_budget'].map((t) => rows(`SELECT * FROM ${t}`)));
async function readyToAnnounce(subs = 3) {
  await seeded();
  for (let i = 1; i <= subs; i++) addSub(`r${i}@example.com`);
  solutionsBody = solutionsFile();
  sendOn();
}
// what must be refused, by name: every way the file can be wrong
const BAD_FILES = {
  'missing (404)': null,
  'site down': new Error('site down'),
  'not JSON': '<!DOCTYPE html><title>Hello</title>',
  'cut short': JSON.stringify(solutionsFile()).slice(0, -20),
  'an array': [],
  null: 'null',
  'another version': { ...solutionsFile(), v: 2 },
  'no date': { ...solutionsFile(), updated: 'soon' },
  'nothing listed': { v: 1, updated: '2026-12-23', total: 0, exams: [] },
  'a total that is not the sum': { ...solutionsFile(), total: 11 },
  'a total as text': { ...solutionsFile(), total: '10' },
  'an exam sum that is wrong': (() => { const f = solutionsFile(); f.exams[1].solutions = 8; return f; })(),
  'an unknown exam': solutionsFile({ kcse: { 2025: 3 } }),
  'an exam listed twice': (() => { const f = solutionsFile({ csee: { 2025: 3 } }); f.exams.push(f.exams[0]); f.total = 6; return f; })(),
  'a year listed twice': (() => { const f = solutionsFile({ csee: { 2025: 3 } }); f.exams[0].years.push(f.exams[0].years[0]); f.exams[0].solutions = 6; f.total = 6; return f; })(),
  'an impossible year': solutionsFile({ csee: { 1825: 3 } }),
  'a year as text': (() => { const f = solutionsFile({ csee: { 2025: 3 } }); f.exams[0].years[0].year = '2025'; return f; })(),
  'a count of zero': (() => { const f = solutionsFile({ csee: { 2025: 3, 2024: 1 } }); f.exams[0].years[1].solutions = 0; f.exams[0].solutions = 3; f.total = 3; return f; })(),
  'a broken count': (() => { const f = solutionsFile({ csee: { 2025: 3 } }); f.exams[0].years[0].solutions = 2.5; f.exams[0].solutions = 2.5; f.total = 2.5; return f; })(),
  'an exam without years': (() => { const f = solutionsFile(); f.exams[0].years = []; return f; })(),
  ...Object.fromEntries(['https://evil.example/post/necta-csee-past-papers-2025/', '//evil.example/post/necta-csee-past-papers-2025/', 'https://mayobebros.com/post/necta-csee-past-papers-2025/', '/category/necta-csee-past-papers-2025/', '/post/../x/necta-csee-past-papers-2025/', '/post//necta-csee-past-papers-2025/', '/post/educational/necta-csee-past-papers-2024/', 'javascript:alert(1)', ''].map((u) => [`the address ${u || '(empty)'}`, (() => { const f = solutionsFile({ csee: { 2025: 3 } }); f.exams[0].years[0].url = u; return f; })()])),
};

test('solutions.json: the file the build writes is read whole; a wrong one is refused whole', () => {
  const good = cleanSolutions(solutionsFile());
  assert.equal(good.error, undefined);
  assert.equal(good.total, 10);
  assert.deepEqual(good.years.slice(0, 2), [{ exam: 'psle', year: 2024, solutions: 2, path: solUrl('psle', 2024) }, { exam: 'csee', year: 2025, solutions: 3, path: solUrl('csee', 2025) }]);
  for (const [name, f] of Object.entries(BAD_FILES)) if (f && typeof f === 'object' && !(f instanceof Error)) assert.equal(typeof cleanSolutions(f).error, 'string', name);
  for (const f of [undefined, null, 5, 'x', { v: 1 }, { v: 1, updated: '2026-12-23', total: 1, exams: 'csee' }, { v: 1, updated: '2026-12-23', total: 1, exams: [null] }]) assert.equal(typeof cleanSolutions(f).error, 'string');
});

test('announce: the preview says what the email would hold and who would get it, and writes nothing', async () => {
  await readyToAnnounce(3);
  addSub('pending@example.com', { status: 'pending' });
  addSub('gone@example.com', { status: 'unsubscribed', unsubscribed: Date.now() });
  addSub('bounced@example.com');
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('bounced@example.com', 'bounce', 1)");
  const before = everything();
  const r = await previewSolutions();
  assert.equal(r.status, 200);
  assert.deepEqual({ ...r.json, exams: r.json.exams.map((x) => [x.exam, x.solutions, x.years]) }, {
    slug: SOLUTIONS_KEY, state: 'none', queuedAt: null, sentAt: null, problem: null, subject: 'Solutions to NECTA past papers are now on Mayobe Bros',
    total: 10, updated: '2026-12-23', exams: [['psle', 2, { 2024: 2 }], ['csee', 7, { 2025: 3, 2024: 4 }], ['gatce', 1, { 2020: 1 }]],
    readers: 3, sent: 0, paused: false, articleCap: 25,
  });
  assert.equal(everything(), before);
  assert.equal(sent.length, 0);
  // with a bad file the preview says why and still writes nothing
  solutionsBody = null;
  const bad = await previewSolutions();
  assert.equal(bad.status, 200);
  assert.match(bad.json.problem, /404/);
  assert.equal(bad.json.total, 0);
  assert.equal(everything(), before);
});

test('announce: only "solutions" can be announced, and only with POST', async () => {
  await readyToAnnounce();
  const before = everything();
  for (const what of ['papers', '', undefined, 'SOLUTIONS', ['solutions'], { a: 1 }]) assert.equal((await admin(ANNOUNCE, { method: 'POST', body: { what } })).status, 400, String(what));
  assert.equal((await admin(ANNOUNCE)).status, 400);
  assert.equal((await admin(`${ANNOUNCE}?what=solutions&yes=1&confirm=true`)).status, 200);
  assert.equal(everything(), before, 'a GET never queues');
});

test('announce: queueing is refused while the live site has no good solutions list, and nothing is written', async () => {
  await readyToAnnounce();
  const before = everything();
  for (const [name, f] of Object.entries(BAD_FILES)) {
    solutionsBody = f;
    const r = await queueSolutions();
    assert.equal(r.status, 409, name);
    assert.match(r.json.error, /Nothing was queued\.$/, name);
    assert.equal(everything(), before, name);
  }
  await run();
  assert.equal(sent.length, 0);
  assert.equal(annRow(), null);
});

test('announce: queueing is refused when nobody would get it (the one chance would be spent on an empty list)', async () => {
  await seeded();
  solutionsBody = solutionsFile();
  addSub('pending@example.com', { status: 'pending' });
  const r = await queueSolutions();
  assert.equal(r.status, 409);
  assert.equal(annRow(), null);
});

test('announce: queued once, refused after that, also when two calls race; nothing goes out by the call itself', async () => {
  await readyToAnnounce(2);
  // both calls have found no row and are reading the site's file before either may write
  solutionsGate = async () => { for (let i = 0; i < 500 && solutionsReads < 2; i++) await new Promise((ok) => setTimeout(ok, 2)); };
  const two = await Promise.all([queueSolutions(), queueSolutions()]);
  assert.equal(solutionsReads, 2, 'the two calls really overlapped');
  assert.deepEqual(two.map((r) => r.status).sort(), [200, 409]);
  const ok = two.find((r) => r.status === 200).json;
  assert.deepEqual([ok.queued, ok.slug, ok.total, ok.readers], [true, SOLUTIONS_KEY, 10, 2]);
  assert.match(two.find((r) => r.status === 409).json.error, /^Already queued on \d{4}-\d{2}-\d{2}\./);
  assert.equal(rows('SELECT COUNT(*) AS n FROM newsletter_sent WHERE slug = ?', SOLUTIONS_KEY)[0].n, 1);
  assert.deepEqual([annRow().sent_at, annRow().seeded], [null, 0]);
  assert.equal(sent.length, 0);
  const first = annRow();
  const again = await queueSolutions();
  assert.equal(again.status, 409);
  assert.match(again.json.error, /^Already queued on /);
  assert.deepEqual(annRow(), first, 'the first row stays as it was');
  assert.equal((await previewSolutions()).json.state, 'queued');
});

test('solutions announcement: one email per reader, from the live data, with a working unsubscribe; then it is finished for good', async () => {
  await readyToAnnounce(3);
  assert.equal((await queueSolutions()).status, 200);
  env.DB.raw.prepare('UPDATE newsletter_sent SET queued_at = queued_at - 7200000 WHERE slug = ?').run(SOLUTIONS_KEY); // queued two hours ago
  addSub('late@example.com', { confirmed: Date.now() - 3600000 }); // confirmed after it was queued, before this run
  solutionsBody = solutionsFile({ csee: { 2025: 5, 2024: 4 } }); // the site was built again since
  const r = await run();
  assert.equal(r.stopped, null);
  assert.deepEqual(r.announcement, { slug: SOLUTIONS_KEY, solutions: 9 });
  assert.deepEqual(r.posts, [{ slug: SOLUTIONS_KEY, recipients: 3, sent: 3, skipped: 0, failed: 0, solutions: 9 }]);
  assert.deepEqual(sent.map(to).sort(), ['r1@example.com', 'r2@example.com', 'r3@example.com']);
  const m = solutionMails()[0].body;
  assert.equal(m.subject, 'Solutions to NECTA past papers are now on Mayobe Bros');
  assert.ok(m.text.includes('There are 9 ') && !m.text.includes('PSLE'), 'the figures are the ones on the site now');
  assert.ok(m.html.includes(`https://mayobebros.com${solUrl('csee', 2025)}`));
  assert.equal(new Set(solutionMails().map((x) => x.headers['Idempotency-Key'])).size, 3);
  // the unsubscribe link and header of the email work
  const h = m.headers['List-Unsubscribe'];
  assert.match(h, /^<https:\/\/worker\.test\/v1\/newsletter\/one-click\?t=[A-Za-z0-9_-]{32,64}>/);
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  const token = tokenFrom({ body: m }, 'newsletter/#u=');
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token } })).status, 200);
  sent = [];
  assert.ok(annRow().sent_at > 0);
  await run(); await run({ now: Date.now() + DAY });
  assert.equal(solutionMails().length, 0);
  const no = await queueSolutions();
  assert.equal(no.status, 409);
  assert.match(no.json.error, /^Already finished on \d{4}-\d{2}-\d{2}\./);
  assert.equal((await previewSolutions()).json.state, 'sent');
});

test('solutions announcement: overlapping runs send each reader one email', async () => {
  await readyToAnnounce(12);
  await queueSolutions();
  sleepHook = () => new Promise((ok) => setTimeout(ok, 1));
  await Promise.all([run(), run(), run()]);
  await runAll();
  assert.equal(solutionMails().length, 12);
  assert.equal(new Set(solutionMails().map(to)).size, 12);
  assert.ok(annRow().sent_at > 0);
});

test('solutions announcement: a list longer than a day of budget is finished over days (also more than a week), each reader once', async () => {
  await readyToAnnounce(60);
  await queueSolutions();
  const totals = [];
  for (const [i, day] of [0, 6, 12].entries()) { // the runs are paused or fail in between: the 7-day rule of ordinary posts must not close it
    env.MAIL_TEST_DAY = dayOf(day);
    const r = await runAll({ now: Date.now() + day * DAY });
    totals.push(solutionMails().length);
    if (i < 2) { assert.equal(r.stopped, 'budget'); assert.equal(annRow().sent_at, null, `still open on day ${day}`); }
  }
  assert.deepEqual(totals, [25, 50, 60]);
  assert.equal(new Set(solutionMails().map(to)).size, 60);
  assert.ok(annRow().sent_at > 0);
});

test('solutions announcement: never again after it is finished, also after its send records were cleaned away', async () => {
  await readyToAnnounce(2);
  await queueSolutions();
  await run();
  assert.equal(solutionMails().length, 2);
  for (const day of [31, 45, 90, 400]) {
    env.MAIL_TEST_DAY = dayOf(day);
    await run({ now: Date.now() + day * DAY });
  }
  assert.equal(count('newsletter_deliveries'), 0, 'the send records are gone');
  assert.ok(annRow().sent_at > 0, 'the finished row stays');
  assert.match((await queueSolutions()).json.error, /^Already finished on /);
  await run({ mode: 'seed' });
  await run();
  assert.equal(solutionMails().length, 2);
});

test('solutions announcement: seed neither sends nor closes it, and a dry run only reports it', async () => {
  await readyToAnnounce(2);
  await queueSolutions();
  const open = annRow();
  searchList = [...OLD_LIST, entry('brand-new-post', dayOf(0))];
  const s = await run({ mode: 'seed' });
  assert.deepEqual(s.seeded, ['brand-new-post']);
  assert.deepEqual(annRow(), open);
  const before = everything();
  const d = (await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'dry' } })).json;
  assert.deepEqual(d.posts, [{ slug: SOLUTIONS_KEY, recipients: 2, sent: 0, skipped: 0, failed: 0, solutions: 10 }]);
  assert.equal(everything(), before);
  assert.equal(sent.length, 0);
  const c = (await admin('/v1/admin/newsletter/count')).json;
  assert.deepEqual(c.queue, [{ slug: SOLUTIONS_KEY, sent: 0, left: 2 }]);
  await run();
  assert.equal(solutionMails().length, 2);
});

test('solutions announcement: paused sends nothing, asks for nothing and keeps it queued; switching on sends it', async () => {
  await readyToAnnounce(2);
  env.NEWSLETTER_SEND = 'false';
  const p = (await previewSolutions()).json;
  assert.equal(p.paused, true);
  assert.equal((await queueSolutions()).status, 200);
  solutionsReads = 0;
  await run(); await run({ now: Date.now() + 20 * DAY });
  assert.equal(sent.length, 0);
  assert.equal(solutionsReads, 0);
  assert.equal(annRow().sent_at, null);
  env.NEWSLETTER_SEND = 'true';
  await run();
  assert.equal(solutionMails().length, 2);
});

test('solutions announcement: unsubscribed, pending and suppressed readers get nothing', async () => {
  await readyToAnnounce(1);
  addSub('gone@example.com', { status: 'unsubscribed', unsubscribed: Date.now() });
  addSub('pending@example.com', { status: 'pending' });
  addSub('bounced@example.com');
  await queueSolutions();
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('bounced@example.com', 'bounce', 1)");
  const r = await run();
  assert.deepEqual(sent.map(to), ['r1@example.com']);
  assert.deepEqual([r.posts[0].sent, r.posts[0].skipped], [1, 1]);
  assert.ok(annRow().sent_at > 0);
});

test('solutions announcement: a file that is missing or wrong at send time stops only this email, says why, and keeps it queued', async () => {
  for (const name of ['missing (404)', 'site down', 'not JSON', 'nothing listed', 'a total that is not the sum', 'the address https://evil.example/post/necta-csee-past-papers-2025/', 'the address //evil.example/post/necta-csee-past-papers-2025/']) {
    env.DB = makeD1(); sent = [];
    await readyToAnnounce(1);
    await queueSolutions();
    searchList = [...OLD_LIST, entry('brand-new-post', dayOf(0))];
    solutionsBody = BAD_FILES[name];
    const origErr = console.error; const said = [];
    console.error = (...a) => said.push(a.join(' '));
    let r;
    try { r = await run(); } finally { console.error = origErr; }
    assert.equal(solutionMails().length, 0, name);
    assert.equal(postMails().length, 1, `${name}: the ordinary article still goes out`);
    assert.equal(r.announcement.slug, SOLUTIONS_KEY);
    assert.ok(r.announcement.waiting.length > 5, name);
    assert.ok(said.some((x) => x.includes('solutions announcement')), `${name}: logged`);
    assert.equal(annRow().sent_at, null, `${name}: still queued`);
    assert.equal(count('newsletter_deliveries'), 1, `${name}: nobody was claimed for it`);
    solutionsBody = solutionsFile();
    await run();
    assert.equal(solutionMails().length, 1, `${name}: sent once the file is right again`);
  }
});

test('solutions announcement: queued but without a readable list for 60 days it is closed, so an old email cannot surprise anybody', async () => {
  await readyToAnnounce(2);
  await queueSolutions();
  solutionsBody = null;
  await run({ now: Date.now() + 59 * DAY });
  assert.equal(annRow().sent_at, null);
  await run({ now: Date.now() + 61 * DAY });
  assert.ok(annRow().sent_at > 0);
  solutionsBody = solutionsFile();
  await run({ now: Date.now() + 62 * DAY });
  assert.equal(sent.length, 0);
});

test('solutions.json is never asked for while no announcement is open: before it is queued, and after it is finished', async () => {
  await readyToAnnounce(1);
  searchList = [...OLD_LIST, entry('news-a', dayOf(0))];
  await run(); await run({ mode: 'dry' }); await run({ mode: 'seed' }); await admin('/v1/admin/newsletter/count');
  assert.equal(solutionsReads, 0);
  await queueSolutions();
  await run();
  assert.equal(solutionMails().length, 1);
  solutionsReads = 0;
  await run(); await run({ now: Date.now() + DAY }); await run({ mode: 'dry' });
  assert.equal(solutionsReads, 0);
});

test('solutions announcement: a post or a list entry can never start it, and a seeded-looking slug on the site is ignored', async () => {
  await readyToAnnounce(2);
  searchList = [...OLD_LIST, entry(SOLUTIONS_KEY, dayOf(0)), entry('papers-digest-announcement', dayOf(0))];
  await run(); await run({ mode: 'seed' });
  assert.equal(sent.length, 0);
  assert.equal(annRow(), null);
  assert.equal(rows("SELECT 1 FROM newsletter_sent WHERE slug = 'papers-digest-announcement'").length, 0);
});

test('solutions announcement: queued on a database with no article record yet, the first run still seeds every article and mails none', async () => {
  addSub('a@example.com');
  solutionsBody = solutionsFile();
  sendOn();
  searchList = [...OLD_LIST, entry('brand-new-post', dayOf(0))];
  assert.equal((await queueSolutions()).status, 200);
  const r = await run();
  assert.equal(r.seeded.length, 3);
  assert.equal(sent.length, 0);
  await run();
  assert.equal(postMails().length, 0);
  assert.equal(solutionMails().length, 1);
});

test('solutions announcement: with real limits (50 D1 calls and fetches a run) every run stays under its ceiling and all readers are served once, next to an article and a results email', async () => {
  await readyToAnnounce(20);
  env.MAIL_TEST_DAY = dayOf(0);
  await queueSolutions();
  let runs = 0, r;
  const log = console.log;
  for (const day of [0, 1, 2]) {
    env.MAIL_TEST_DAY = dayOf(day);
    if (day === 1) searchList = [...OLD_LIST, entry('news-a', dayOf(1)), RESULT_PAGES[0]];
    do {
      const { db, c, base } = limitedDB(50);
      env.DB = db;
      let counted = null;
      console.log = (x) => { counted = Number(/"subrequests":(\d+)/.exec(String(x))?.[1]); };
      try { r = await run({ now: Date.now() + day * DAY }); } finally { console.log = log; }
      env.DB = base; onFetch = null;
      runs++;
      // every database call and every fetch is counted, the solutions file included (the Resend call is counted before the day's budget refuses it)
      assert.equal(counted, c.n + (r.stopped === 'budget' ? 1 : 0));
      assert.equal(c.over, false);
      assert.ok(c.n <= 45, `run ${runs} used ${c.n}`);
      noUnsentClaims();
    } while (r.stopped === 'subrequests' && runs < 30);
  }
  assert.equal(solutionMails().length, 20);
  assert.equal(new Set(solutionMails().map(to)).size, 20);
  const keys = sent.map((m) => m.headers['Idempotency-Key']);
  assert.equal(new Set(keys).size, keys.length);
});

// ---- subscriber routes for the admin app (2026-12-23): people, feed, add, people/:id ----
const SUBSCRIBED = 'You are subscribed to Mayobe Bros';
const SUBSCRIBED_LINES = ['You are subscribed to the Mayobe Bros newsletter and will receive updates by email.', 'The Mayobe Bros team added this address to the list.',
  'You can stop at any time with the unsubscribe link at the bottom of every email.'];
const NOON = Date.UTC(2026, 11, 23, 12, 5); // a fixed time for the tests that pin the clock
const subRow = (email) => rows('SELECT * FROM newsletter_subscribers WHERE email = ?', email)[0];
const add = (emails, over = {}) => admin('/v1/admin/newsletter/add', { method: 'POST', body: { emails, welcome: false, source: 'manual', ...over } });
const person = (id, action) => admin(`/v1/admin/newsletter/people/${id}`, { method: 'POST', body: { action } });
const nlSnap = () => JSON.stringify(['newsletter_subscribers', 'newsletter_tokens', 'newsletter_deliveries', 'mail_budget'].map((t) => rows(`SELECT * FROM ${t}`)));
const setSource = (id, source) => env.DB.raw.prepare('UPDATE newsletter_subscribers SET source = ? WHERE id = ?').run(source, id);
// env.DB with a count of D1 calls (each first/all/run, each batch) and the most values bound to one statement (D1 allows 100)
function watchedDB() {
  const base = env.DB;
  const seen = { calls: 0, maxParams: 0 };
  const wrap = (st) => ({
    inner: st,
    bind: (...a) => { seen.maxParams = Math.max(seen.maxParams, a.length); return wrap(st.bind(...a)); },
    first: (...a) => { seen.calls++; return st.first(...a); },
    all: (...a) => { seen.calls++; return st.all(...a); },
    run: (...a) => { seen.calls++; return st.run(...a); },
  });
  return { db: { prepare: (sql) => wrap(base.prepare(sql)), batch: (l) => { seen.calls++; return base.batch(l.map((x) => x.inner || x)); }, raw: base.raw }, seen, base };
}

test('the admin app routes are 401 without the token and change nothing', async () => {
  const id = addSub('victim@example.com');
  const before = nlSnap();
  const routes = [['GET', '/v1/admin/newsletter/people'], ['GET', '/v1/admin/newsletter/feed'],
    ['POST', '/v1/admin/newsletter/add', { emails: ['new@example.com'], welcome: true, source: 'manual' }], ['POST', `/v1/admin/newsletter/people/${id}`, { action: 'remove' }]];
  for (const [method, p, body] of routes) {
    for (const token of [null, 'wrong-token-wrong-token']) assert.deepEqual(await admin(p, { method, body, token }), { status: 401, json: { error: 'Unauthorized.' } }, p);
  }
  assert.equal(nlSnap(), before);
  assert.equal(sent.length, 0);
});

test('people: newest first, seven fields a row and nothing else, the view filter, and the counts of the whole list', async () => {
  const t = Date.now();
  const a = addSub('a@example.com', { created: t - 5000, confirmed: t - 4000 });
  const p = addSub('p@example.com', { status: 'pending', created: t - 3000 });
  const u = addSub('u@example.com', { status: 'unsubscribed', created: t - 9000, confirmed: t - 8000, unsubscribed: t - 1000 });
  const m = addSub('m@example.com', { created: t - 500, confirmed: t - 500 });
  setSource(m, 'manual');
  await unsubscribeKit(env, a);
  const counts = { active: 2, pending: 1, unsubscribed: 1 };
  const all = await admin('/v1/admin/newsletter/people?view=all');
  assert.equal(all.status, 200);
  assert.deepEqual(all.json, { view: 'all', rows: [
    { id: m, email: 'm@example.com', status: 'active', source: 'manual', at: t - 500, confirmedAt: t - 500, unsubscribedAt: null },
    { id: u, email: 'u@example.com', status: 'unsubscribed', source: 'site', at: t - 9000, confirmedAt: t - 8000, unsubscribedAt: t - 1000 },
    { id: p, email: 'p@example.com', status: 'pending', source: 'site', at: t - 3000, confirmedAt: null, unsubscribedAt: null },
    { id: a, email: 'a@example.com', status: 'active', source: 'site', at: t - 5000, confirmedAt: t - 4000, unsubscribedAt: null },
  ], next: null, counts });
  assert.ok(!/hash|token|email_key/i.test(JSON.stringify(all.json)));
  const list = async (query) => { const r = (await admin(`/v1/admin/newsletter/people${query}`)).json; return [r.view, r.rows.map((x) => x.email), r.counts]; };
  const actives = ['m@example.com', 'a@example.com'];
  assert.deepEqual(await list(''), ['active', actives, counts], 'no view is the active list');
  assert.deepEqual(await list('?view=active'), ['active', actives, counts]);
  assert.deepEqual(await list('?view=pending'), ['pending', ['p@example.com'], counts]);
  assert.deepEqual(await list('?view=unsubscribed'), ['unsubscribed', ['u@example.com'], counts]);
  assert.deepEqual(await list('?view=deleted'), ['active', actives, counts], 'an unknown view answers as active');
});

test('people: pages joined by `next` and `before` reach every row once; limit is 50 unless given and stops at 100', async () => {
  const ids = [];
  for (let i = 0; i < 120; i++) ids.push(addSub(`r${i}@example.com`));
  const get = async (query = '') => (await admin(`/v1/admin/newsletter/people${query}`)).json;
  const first = await get();
  assert.equal(first.rows.length, 50);
  assert.equal(first.next, first.rows.at(-1).id);
  assert.equal((await get('?limit=1000')).rows.length, 100);
  assert.equal((await get('?limit=0')).rows.length, 1);
  assert.equal((await get('?limit=abc')).rows.length, 50);
  assert.deepEqual((await get('?before=abc&limit=2')).rows.map((x) => x.id), [ids[119], ids[118]], 'a before that is not a number is ignored');
  const seen = [];
  let before = null;
  let pages = 0;
  do {
    const r = await get(`?limit=25${before ? `&before=${before}` : ''}`);
    seen.push(...r.rows.map((x) => x.id));
    before = r.next;
    pages++;
  } while (before !== null && pages < 20);
  assert.equal(pages, 5);
  assert.deepEqual(seen, [...ids].reverse());
  const p1 = await get('?limit=60');
  const p2 = await get(`?limit=60&before=${p1.next}`);
  assert.deepEqual([p1.rows.length, p2.rows.length, p2.next], [60, 60, null], 'a last page that is exactly full has no next');
});

test('people: q finds a part of the address in any letter case, takes % and _ as plain characters, and is refused over 100 characters', async () => {
  for (const e of ['asha.juma@example.com', 'juma_k@example.org', 'jumak@example.org', 'jumaxk@example.org', '100%sure@example.com', 'other@example.net']) addSub(e);
  addSub('juma.waiting@example.com', { status: 'pending' });
  const find = async (q, more = '') => (await admin(`/v1/admin/newsletter/people?q=${encodeURIComponent(q)}${more}`)).json.rows.map((x) => x.email).sort();
  assert.deepEqual(await find('JUMA'), ['asha.juma@example.com', 'juma_k@example.org', 'jumak@example.org', 'jumaxk@example.org']);
  assert.deepEqual(await find('juma', '&view=all'), ['asha.juma@example.com', 'juma.waiting@example.com', 'juma_k@example.org', 'jumak@example.org', 'jumaxk@example.org']);
  assert.deepEqual(await find('juma', '&view=pending'), ['juma.waiting@example.com']);
  assert.deepEqual(await find('juma_k'), ['juma_k@example.org'], '_ is not "any one character"');
  assert.deepEqual(await find('%'), ['100%sure@example.com'], '% is not "anything"');
  assert.deepEqual(await find('0%s'), ['100%sure@example.com']);
  assert.deepEqual(await find('a%m'), []);
  assert.deepEqual(await find('@example.org'), ['juma_k@example.org', 'jumak@example.org', 'jumaxk@example.org']);
  assert.deepEqual(await find('  Example.NET '), ['other@example.net'], 'spaces around the text are dropped');
  for (const none of ['nobody', "' OR 1=1 --", '\\', '\\%', '*']) assert.deepEqual(await find(none), [], none);
  assert.deepEqual(await find(''), (await find('', '&view=active')), 'an empty q filters nothing');
  const r = await admin('/v1/admin/newsletter/people?q=juma&limit=1');
  assert.deepEqual([r.json.rows.length, typeof r.json.next, r.json.counts], [1, 'number', { active: 6, pending: 1, unsubscribed: 0 }], 'q pages like any list; the counts are those of the whole list');
  assert.equal((await admin(`/v1/admin/newsletter/people?q=${'a'.repeat(100)}`)).status, 200);
  const long = await admin(`/v1/admin/newsletter/people?q=${'a'.repeat(101)}`);
  assert.equal(long.status, 400);
  assert.equal(typeof long.json.error, 'string');
});

test('feed: no since is a baseline; with since it counts the readers who confirmed on the site after it, up to 10 seconds ago', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOON });
  addSub('old@example.com', { confirmed: NOON - 60000 });
  addSub('new1@example.com', { confirmed: NOON - 30000 });
  addSub('new2@example.com', { confirmed: NOON - 10000 }); // exactly 10 seconds ago: counted
  addSub('justnow@example.com', { confirmed: NOON - 9999 }); // inside the last 10 seconds: left for the next call
  addSub('waiting@example.com', { status: 'pending' });
  addSub('gone@example.com', { status: 'unsubscribed', confirmed: NOON - 20000, unsubscribed: NOON - 15000 });
  setSource(addSub('byhand@example.com', { confirmed: NOON - 20000 }), 'manual');
  setSource(addSub('imported@example.com', { confirmed: NOON - 20000 }), 'import');
  const counts = { active: 6, pending: 1, unsubscribed: 1 };
  assert.deepEqual(await admin('/v1/admin/newsletter/feed'), { status: 200, json: { latest: NOON - 10000, fresh: 0, total: 6, counts } });
  const r = await admin(`/v1/admin/newsletter/feed?since=${NOON - 45000}`);
  assert.deepEqual(r, { status: 200, json: { latest: NOON - 10000, fresh: 2, total: 6, counts } }, 'not the pending, unsubscribed, hand-added or imported rows');
  assert.equal((await admin(`/v1/admin/newsletter/feed?since=${NOON - 30000}`)).json.fresh, 1, 'a reader confirmed exactly at since was counted by the call before');
  assert.equal((await admin(`/v1/admin/newsletter/feed?since=${r.json.latest}`)).json.fresh, 0);
  assert.equal((await admin('/v1/admin/newsletter/feed?since=0')).json.fresh, 3);
  t.mock.timers.setTime(NOON + 5000);
  const later = await admin(`/v1/admin/newsletter/feed?since=${r.json.latest}`);
  assert.deepEqual([later.json.latest, later.json.fresh], [NOON - 5000, 1], 'the reader of the last 10 seconds is counted by the next call, once');
  assert.equal((await admin(`/v1/admin/newsletter/feed?since=${later.json.latest}`)).json.fresh, 0);
});

test('feed: a since that is not a whole number from 0 to Number.MAX_SAFE_INTEGER is a 400', async () => {
  addSub('a@example.com');
  for (const bad of ['', 'abc', '-1', '1.5', '1e3', ' 5', '+5', '0x10', '9007199254740992', '99999999999999999999', 'null', 'undefined']) {
    const r = await admin(`/v1/admin/newsletter/feed?since=${encodeURIComponent(bad)}`);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(typeof r.json.error, 'string');
  }
  assert.equal((await admin('/v1/admin/newsletter/feed?since=1&since=2')).status, 400, 'two values');
  for (const ok of ['0', '7', String(Number.MAX_SAFE_INTEGER)]) assert.equal((await admin(`/v1/admin/newsletter/feed?since=${ok}`)).status, 200, ok);
});

test('add: a new address is active at once, with confirmed = created = now and the source given; no mail unless asked', async () => {
  const t0 = Date.now();
  const r = await add(['  Reader@Example.COM '], { source: 'import' });
  const t1 = Date.now();
  assert.deepEqual(r, { status: 200, json: { results: [{ email: 'reader@example.com', outcome: 'added', mail: 'none' }], mailed: 0, notMailed: 0 } });
  const s = subRow('reader@example.com');
  assert.deepEqual([s.status, s.source, s.email_key, s.unsubscribed, s.farewell_sent], ['active', 'import', 'reader@example.com', null, 0]);
  assert.equal(s.created, s.confirmed);
  assert.ok(s.confirmed >= t0 && s.confirmed <= t1, `${t0} <= ${s.confirmed} <= ${t1}`);
  assert.equal(sent.length, 0);
  assert.equal(count('newsletter_tokens'), 0);
  assert.equal(count('mail_budget'), 0);
  assert.equal(subRow((await add(['typed@example.com'], { source: 'manual' })).json.results[0].email).source, 'manual');
  await sub('formreader@example.com');
  assert.equal(subRow('formreader@example.com').source, 'site', 'the public form keeps the default');
});

test('add: every address is cleaned like the public form; an invalid one and a repeat of the same inbox are reported and not stored', async () => {
  const long = `${'x'.repeat(300)}@example.com`;
  const r = await add(['Foo.Bar+news@gmail.com', 'foobar@googlemail.com', 'not an address', '', long, 'ok@example.com', 'OK@example.com ', 'bad\u0007@example.com']);
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.results, [
    { email: 'foo.bar+news@gmail.com', outcome: 'added', mail: 'none' },
    { email: 'foobar@googlemail.com', outcome: 'already', mail: 'none' },
    { email: 'not an address', outcome: 'invalid', mail: 'none' },
    { email: '', outcome: 'invalid', mail: 'none' },
    { email: long.slice(0, 254), outcome: 'invalid', mail: 'none' },
    { email: 'ok@example.com', outcome: 'added', mail: 'none' },
    { email: 'ok@example.com', outcome: 'already', mail: 'none' },
    { email: 'bad\u0007@example.com', outcome: 'invalid', mail: 'none' },
  ]);
  assert.deepEqual(rows('SELECT email, email_key FROM newsletter_subscribers ORDER BY id').map((x) => [x.email, x.email_key]), [['foo.bar+news@gmail.com', 'foobar@gmail.com'], ['ok@example.com', 'ok@example.com']]);
  const none = await add(['nope', 'still nope']);
  assert.deepEqual(none.json.results.map((x) => x.outcome), ['invalid', 'invalid'], 'a request with no usable address is answered, not refused');
  assert.equal(count('newsletter_subscribers'), 2);
});

test('add: an address on the do-not-email list is refused, also when it is the stored address of a row; nothing is stored or changed', async () => {
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('bounced@example.com', 'bounce', 1), ('held@example.com', 'complaint', 1)");
  addSub('held@example.com', { status: 'pending' });
  const before = nlSnap();
  const refused = await add(['Bounced@example.com', 'held+x@example.com'], { welcome: true, again: true });
  assert.deepEqual(refused.json, { results: [{ email: 'bounced@example.com', outcome: 'suppressed', mail: 'none' }, { email: 'held+x@example.com', outcome: 'suppressed', mail: 'none' }], mailed: 0, notMailed: 0 });
  assert.equal(nlSnap(), before);
  assert.equal(sent.length, 0);
  const mixed = await add(['bounced@example.com', 'fine@example.com'], { welcome: true });
  assert.deepEqual(mixed.json.results.map((x) => [x.email, x.outcome, x.mail]), [['bounced@example.com', 'suppressed', 'none'], ['fine@example.com', 'added', 'sent']]);
  assert.deepEqual(sent.map(to), ['fine@example.com']);
  assert.equal(subRow('held@example.com').status, 'pending');
});

test('add: a pending address becomes active (confirmed now, source kept) and its emailed confirm link is dead', async () => {
  await sub('waiting@example.com');
  const token = tokenFrom(sent[0], 'newsletter/#c=');
  sent.length = 0;
  const was = subRow('waiting@example.com');
  const t0 = Date.now();
  const r = await add(['Waiting@example.com'], { source: 'manual' });
  assert.deepEqual(r.json, { results: [{ email: 'waiting@example.com', outcome: 'confirmed', mail: 'none' }], mailed: 0, notMailed: 0 });
  const s = subRow('waiting@example.com');
  assert.deepEqual([s.id, s.status, s.source, s.created], [was.id, 'active', 'site', was.created]);
  assert.ok(s.confirmed >= t0 && s.confirmed <= Date.now());
  assert.equal(count('newsletter_tokens'), 0, 'the confirm token is deleted');
  assert.deepEqual(await call('/v1/newsletter/confirm', { body: { token } }), { status: 404, json: { error: 'Link is invalid or expired.' } });
  assert.equal(sent.length, 0, 'and the dead link sends no welcome');
});

test('add: an address already on the list is left exactly as it is, with no mail', async () => {
  const id = addSub('here@example.com');
  await unsubscribeKit(env, id);
  const before = nlSnap();
  const r = await add(['here@example.com', 'HERE+tag@example.com'], { welcome: true, source: 'import', again: true });
  assert.deepEqual(r.json, { results: [{ email: 'here@example.com', outcome: 'already', mail: 'none' }, { email: 'here+tag@example.com', outcome: 'already', mail: 'none' }], mailed: 0, notMailed: 0 });
  assert.deepEqual((await add(['here+other@example.com'], { welcome: true })).json.results, [{ email: 'here+other@example.com', outcome: 'already', mail: 'none' }], 'another spelling of the same inbox');
  assert.equal(nlSnap(), before);
  assert.equal(sent.length, 0);
});

test('add: an unsubscribed address stays unsubscribed unless again is exactly true; then it is active again and its old tokens are gone', async () => {
  const t = Date.now();
  const id = addSub('left@example.com', { status: 'unsubscribed', confirmed: t - 9000, unsubscribed: t - 5000 });
  env.DB.raw.prepare('UPDATE newsletter_subscribers SET farewell_sent = 1 WHERE id = ?').run(id);
  await unsubscribeKit(env, id); // the unsubscribe link of an earlier email
  env.DB.raw.exec(`INSERT INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES('old-post', ${id}, 'sent', 1)`);
  const before = nlSnap();
  for (const over of [{}, { again: false }, { welcome: true }, { welcome: true, again: false, source: 'import' }]) {
    assert.deepEqual((await add(['left@example.com'], over)).json, { results: [{ email: 'left@example.com', outcome: 'unsubscribed', mail: 'none' }], mailed: 0, notMailed: 0 }, JSON.stringify(over));
  }
  for (const again of ['true', 1, null, 'yes']) assert.equal((await add(['left@example.com'], { again })).status, 400, `again: ${JSON.stringify(again)}`);
  assert.equal(nlSnap(), before, 'nothing changed');
  assert.equal(sent.length, 0);
  const t0 = Date.now();
  const r = await add(['left@example.com'], { again: true, source: 'import' });
  assert.deepEqual(r.json, { results: [{ email: 'left@example.com', outcome: 'resubscribed', mail: 'none' }], mailed: 0, notMailed: 0 });
  const s = subRow('left@example.com');
  assert.deepEqual([s.id, s.status, s.unsubscribed, s.farewell_sent, s.source], [id, 'active', null, 0, 'import']);
  assert.ok(s.confirmed >= t0 && s.confirmed <= Date.now());
  assert.equal(count('newsletter_tokens'), 0, 'the old tokens are deleted');
  assert.equal(count('newsletter_deliveries'), 1, 'what was sent before stays recorded, so no article goes out twice');
});

test('add with welcome: each added or confirmed address gets one "you are subscribed" email with its own unsubscribe link; the others get none', async () => {
  addSub('waiting@example.com', { status: 'pending' });
  addSub('here@example.com');
  addSub('left@example.com', { status: 'unsubscribed', unsubscribed: Date.now() - 1000 });
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('bounced@example.com', 'bounce', 1)");
  const r = await add(['new@example.com', 'waiting+x@example.com', 'here@example.com', 'left@example.com', 'bounced@example.com'], { welcome: true });
  assert.deepEqual(r.json, { results: [
    { email: 'new@example.com', outcome: 'added', mail: 'sent' },
    { email: 'waiting+x@example.com', outcome: 'confirmed', mail: 'sent' },
    { email: 'here@example.com', outcome: 'already', mail: 'none' },
    { email: 'left@example.com', outcome: 'unsubscribed', mail: 'none' },
    { email: 'bounced@example.com', outcome: 'suppressed', mail: 'none' },
  ], mailed: 2, notMailed: 0 });
  assert.deepEqual(sent.map(to), ['new@example.com', 'waiting@example.com'], 'the mail goes to the address on the row, never to a typed variant');
  for (const m of sent) {
    assert.equal(m.body.subject, SUBSCRIBED);
    for (const line of SUBSCRIBED_LINES) assert.ok(m.body.text.includes(line) && m.body.html.includes(line), line);
    const owner = subRow(to(m));
    const u = tokenFrom(m, 'newsletter/#u=');
    assert.equal(rows("SELECT subscriber_id FROM newsletter_tokens WHERE hash = ? AND kind = 'unsub'", sha(u))[0].subscriber_id, owner.id);
    assert.deepEqual(unsubAnchors(m.body.html), [`https://mayobebros.com/newsletter/#u=${u}`]);
    assert.ok(m.body.text.includes(`Unsubscribe: https://mayobebros.com/newsletter/#u=${u}`));
    assert.equal(m.body.headers['List-Unsubscribe'], `<https://worker.test/v1/newsletter/one-click?t=${u}>`);
    assert.equal(m.body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.match(m.headers['Idempotency-Key'], new RegExp(`^nl-added-${owner.id}-\\d+$`));
    assert.ok(!/\+x|waiting|new@/.test(m.body.html + m.body.text), 'no address and nothing typed is in the mail');
  }
  assert.equal(new Set(sent.map((m) => m.headers['Idempotency-Key'])).size, 2);
  assert.equal(rows("SELECT n FROM mail_budget WHERE kind = 'news'")[0].n, 2, 'they use the news slice');
  // the link in the mail really unsubscribes that reader
  const u = tokenFrom(sent[0], 'newsletter/#u=');
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: u } })).status, 200);
  assert.equal(subRow('new@example.com').status, 'unsubscribed');
});

test('add with welcome and again: a reader who was added, left and is added back gets the email again under a new key', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOON });
  assert.deepEqual((await add(['back@example.com'], { welcome: true })).json.results, [{ email: 'back@example.com', outcome: 'added', mail: 'sent' }]);
  const id = subRow('back@example.com').id;
  t.mock.timers.setTime(NOON + 60000);
  assert.equal((await person(id, 'unsubscribe')).status, 200);
  t.mock.timers.setTime(NOON + 120000);
  assert.deepEqual((await add(['back@example.com'], { welcome: true, again: true })).json, { results: [{ email: 'back@example.com', outcome: 'resubscribed', mail: 'sent' }], mailed: 1, notMailed: 0 });
  assert.deepEqual(sent.map((m) => [m.body.subject, to(m), m.headers['Idempotency-Key']]), [[SUBSCRIBED, 'back@example.com', `nl-added-${id}-${NOON}`], [SUBSCRIBED, 'back@example.com', `nl-added-${id}-${NOON + 120000}`]]);
  assert.equal(subRow('back@example.com').confirmed, NOON + 120000);
});

test('add with welcome: a full news slice, a Resend failure or no mail key still adds the address and says the mail was skipped; it is not retried', async () => {
  env.MAIL_TEST_DAY = '2030-03-01';
  for (let i = 0; i < 34; i++) assert.equal(await takeBudget(env, 'news'), true);
  let r = await add(['one@example.com', 'two@example.com'], { welcome: true }); // one unit is left
  assert.deepEqual(r.json, { results: [{ email: 'one@example.com', outcome: 'added', mail: 'sent' }, { email: 'two@example.com', outcome: 'added', mail: 'skipped' }], mailed: 1, notMailed: 1 });
  assert.equal(subRow('two@example.com').status, 'active');
  env.MAIL_TEST_DAY = '2030-03-02';
  resendFn = () => new Response('{"message":"boom"}', { status: 500 });
  r = await add(['three@example.com'], { welcome: true });
  assert.deepEqual(r.json, { results: [{ email: 'three@example.com', outcome: 'added', mail: 'skipped' }], mailed: 0, notMailed: 1 });
  resendFn = () => { throw new Error('network down'); };
  r = await add(['four@example.com'], { welcome: true });
  assert.deepEqual(r.json.results, [{ email: 'four@example.com', outcome: 'added', mail: 'skipped' }]);
  assert.equal(rows("SELECT n FROM mail_budget WHERE day = '2030-03-02' AND kind = 'news'")[0].n, 0, 'a send Resend did not take gives its unit back');
  resendFn = null;
  delete env.RESEND_API_KEY;
  const before = sent.length;
  r = await add(['five@example.com'], { welcome: true });
  assert.deepEqual(r.json, { results: [{ email: 'five@example.com', outcome: 'added', mail: 'skipped' }], mailed: 0, notMailed: 1 });
  assert.equal(sent.length, before);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', subRow('five@example.com').id).length, 0, 'no link is made for a mail that cannot go');
  env.RESEND_API_KEY = 're_test_key';
  r = await add(['two@example.com', 'five@example.com'], { welcome: true });
  assert.deepEqual(r.json, { results: [{ email: 'two@example.com', outcome: 'already', mail: 'none' }, { email: 'five@example.com', outcome: 'already', mail: 'none' }], mailed: 0, notMailed: 0 });
  assert.equal(sent.length, before);
});

test('add: more than 5 addresses with welcome on, more than 50 in all, or a malformed body is a 400 and stores nothing; 5 with welcome is allowed', async () => {
  const six = Array.from({ length: 6 }, (_, i) => `w${i}@example.com`);
  const one = ['a@example.com'];
  const bad = [
    { emails: six, welcome: true, source: 'manual' },
    { emails: Array.from({ length: 51 }, (_, i) => `m${i}@example.com`), welcome: false, source: 'import' },
    { emails: [], welcome: false, source: 'manual' },
    { emails: 'a@example.com', welcome: false, source: 'manual' },
    { emails: { 0: 'a@example.com', length: 1 }, welcome: false, source: 'manual' },
    { emails: ['a@example.com', 5], welcome: false, source: 'manual' },
    { emails: ['a@example.com', null], welcome: false, source: 'manual' },
    { emails: ['a@example.com', ['b@example.com']], welcome: false, source: 'manual' },
    { emails: [`${'x'.repeat(309)}@example.com`], welcome: false, source: 'manual' }, // 321 characters
    { welcome: false, source: 'manual' },
    { emails: one, welcome: false },
    { emails: one, welcome: false, source: 'site' },
    { emails: one, welcome: false, source: 'MANUAL' },
    { emails: one, welcome: false, source: ['manual'] },
    { emails: one, source: 'manual' },
    { emails: one, welcome: 'true', source: 'manual' },
    { emails: one, welcome: 1, source: 'manual' },
    { emails: one, welcome: null, source: 'manual' },
    [{ emails: one, welcome: false, source: 'manual' }],
  ];
  for (const body of bad) {
    const r = await admin('/v1/admin/newsletter/add', { method: 'POST', body });
    assert.equal(r.status, 400, JSON.stringify(body).slice(0, 90));
    assert.equal(typeof r.json.error, 'string');
  }
  assert.equal(count('newsletter_subscribers'), 0);
  assert.equal(sent.length, 0);
  assert.equal((await add([`${'x'.repeat(308)}@example.com`])).json.results[0].outcome, 'invalid', '320 characters is read (and is not an address)');
  const five = await add(six.slice(0, 5), { welcome: true });
  assert.deepEqual([five.status, five.json.mailed, five.json.notMailed, sent.length], [200, 5, 0, 5]);
});

test('add: 50 addresses in one request (a body far over 4,000 characters) cost one D1 read and one D1 write, each statement under 100 bound values', async () => {
  addSub('reader003@sub.example.com', { status: 'pending' });
  const left = addSub('reader007@sub.example.com', { status: 'unsubscribed', unsubscribed: Date.now() - 1000 });
  await unsubscribeKit(env, left);
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('reader011@sub.example.com', 'bounce', 1)");
  const emails = Array.from({ length: 50 }, (_, i) => `reader${String(i).padStart(3, '0')}@${i === 3 || i === 7 || i === 11 ? '' : 'a-long-department-name.a-long-faculty-name.a-long-university-name.'}sub.example.com`);
  assert.ok(JSON.stringify({ emails }).length > 4000);
  const { db, seen, base } = watchedDB();
  env.DB = db;
  const r = await add(emails, { source: 'import', again: true });
  env.DB = base;
  assert.equal(r.status, 200);
  const outcomes = r.json.results.map((x) => x.outcome);
  assert.deepEqual([outcomes[3], outcomes[7], outcomes[11]], ['confirmed', 'resubscribed', 'suppressed']);
  assert.equal(outcomes.filter((x) => x === 'added').length, 47);
  assert.deepEqual(r.json.results.map((x) => x.email), emails, 'one answer per address, in the order given');
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_subscribers WHERE status = 'active'")[0].n, 49);
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_subscribers WHERE source = 'import'")[0].n, 48, 'the 47 new rows and the one added back');
  assert.equal(count('newsletter_tokens'), 0);
  // 2 for the admin limits, 1 read, 1 write (hit() adds a clean-up about once in fifty calls)
  assert.ok(seen.calls <= 5, `D1 calls: ${seen.calls}`);
  assert.ok(seen.maxParams <= 100, `bound values in one statement: ${seen.maxParams}`);
});

test('add with welcome on 5 addresses, and each other new route, stays far under the 50 subrequests of one invocation', async () => {
  const id = addSub('someone@example.com');
  let fetches = 0;
  const cost = async (job) => {
    const { db, seen, base } = watchedDB();
    env.DB = db; fetches = 0; onFetch = () => { fetches++; };
    const r = await job();
    env.DB = base; onFetch = null;
    assert.equal(r.status, 200);
    return seen.calls + fetches;
  };
  const five = await cost(() => add(Array.from({ length: 5 }, (_, i) => `n${i}@example.com`), { welcome: true }));
  assert.equal(sent.length, 5);
  assert.ok(five <= 26, `add with 5 mails: ${five}`); // 2 limits + read + write + 5 x (link, do-not-email check, budget, Resend), and a rare clean-up
  for (const [what, job] of [['people', () => admin('/v1/admin/newsletter/people?q=example&view=all')], ['feed', () => admin('/v1/admin/newsletter/feed?since=0')],
    ['unsubscribe', () => person(id, 'unsubscribe')], ['remove', () => person(id, 'remove')]]) {
    const n = await cost(job);
    assert.ok(n <= 4, `${what}: ${n}`); // 2 limits + one batch
  }
});

test('an address added by the team never gets an article announced before it was added, and gets the next one', async () => {
  await seeded();
  sendOn();
  for (let i = 1; i <= 3; i++) addSub(`early${i}@example.com`);
  searchList = [...OLD_LIST, entry('before-post', dayOf(-1))];
  await run({ subrequestLimit: 14, now: Date.now() - 60000 }); // announced a minute ago; a short run, so it is still going out
  const n = postMails().length;
  assert.ok(n >= 1 && n < 3, `sent ${n}`);
  assert.equal(rows("SELECT sent_at FROM newsletter_sent WHERE slug = 'before-post'")[0].sent_at, null, 'still being sent');
  addSub('waiting@example.com', { status: 'pending' });
  addSub('left@example.com', { status: 'unsubscribed', unsubscribed: Date.now() - 3 * 86400000 });
  const r = await add(['late@example.com', 'late2@example.com', 'waiting@example.com', 'left@example.com'], { source: 'import', again: true });
  assert.deepEqual(r.json.results.map((x) => x.outcome), ['added', 'added', 'confirmed', 'resubscribed']);
  assert.deepEqual((await admin('/v1/admin/newsletter/count')).json.queue, [{ slug: 'before-post', sent: n, left: 3 - n }], 'the new addresses are not waiting for it');
  await runAll();
  assert.deepEqual(postMails().map(to).sort(), ['early1@example.com', 'early2@example.com', 'early3@example.com']);
  assert.ok(rows("SELECT sent_at FROM newsletter_sent WHERE slug = 'before-post'")[0].sent_at > 0, 'finished without them');
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_deliveries WHERE slug = 'before-post'")[0].n, 3);
  sent.length = 0;
  searchList = [...searchList, entry('after-post', dayOf(0))];
  await runAll();
  assert.deepEqual(postMails().map((m) => m.body.subject), Array(7).fill('New article: Title after-post'));
  assert.deepEqual(postMails().map(to).sort(), ['early1@example.com', 'early2@example.com', 'early3@example.com', 'late2@example.com', 'late@example.com', 'left@example.com', 'waiting@example.com']);
});

test('people/:id unsubscribe: unsubscribed now with no goodbye email, now or later; a second call is a 200 that keeps the first time', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: NOON });
  const id = addSub('reader@example.com');
  addSub('other@example.com');
  const u = /#u=(.+)$/.exec((await unsubscribeKit(env, id)).pageUrl)[1]; // the link of an email this reader already has
  assert.deepEqual(await person(id, 'unsubscribe'), { status: 200, json: { ok: true } });
  let s = subRow('reader@example.com');
  assert.deepEqual([s.status, s.unsubscribed, s.farewell_sent], ['unsubscribed', NOON, 1]);
  assert.equal(subRow('other@example.com').status, 'active');
  assert.equal(sent.length, 0, 'no goodbye email');
  t.mock.timers.setTime(NOON + 60000);
  assert.deepEqual(await person(id, 'unsubscribe'), { status: 200, json: { ok: true } });
  s = subRow('reader@example.com');
  assert.deepEqual([s.status, s.unsubscribed, s.farewell_sent], ['unsubscribed', NOON, 1], 'the first time stays: the 30 days to deletion count from it');
  // the reader's own link still answers and still sends no goodbye
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: u } })).status, 200);
  assert.equal(sent.length, 0);
  assert.equal(subRow('other@example.com').farewell_sent, 0);
});

test('people/:id unsubscribe: a pending address loses its confirm link, and the daily sender sends an unsubscribed address nothing', async () => {
  await sub('waiting@example.com');
  const token = tokenFrom(sent[0], 'newsletter/#c=');
  sent.length = 0;
  const waiting = subRow('waiting@example.com').id;
  assert.equal((await person(waiting, 'unsubscribe')).status, 200);
  assert.equal(subRow('waiting@example.com').status, 'unsubscribed');
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', waiting).length, 0);
  assert.equal((await call('/v1/newsletter/confirm', { body: { token } })).status, 404);
  await seeded();
  sendOn();
  const gone = addSub('gone@example.com');
  addSub('stay@example.com');
  await unsubscribeKit(env, gone);
  assert.equal((await person(gone, 'unsubscribe')).status, 200);
  assert.equal(rows("SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ? AND kind = 'unsub'", gone).length, 1, 'only confirm links are deleted');
  searchList = [...OLD_LIST, entry('fresh-post', dayOf(0))];
  await runAll();
  assert.deepEqual(sent.map((m) => [m.body.subject, to(m)]), [['New article: Title fresh-post', 'stay@example.com']]);
});

test("people/:id remove erases the row, its tokens and its send record and nobody else's; an unknown id is 404 and a bad action 400", async () => {
  const id = addSub('bye@example.com');
  const other = addSub('keep@example.com');
  await unsubscribeKit(env, id); await unsubscribeKit(env, other);
  env.DB.raw.exec(`INSERT INTO newsletter_deliveries(slug, subscriber_id, status, at) VALUES('x', ${id}, 'sent', 1), ('x', ${other}, 'sent', 1)`);
  const before = nlSnap();
  for (const body of [{}, { action: 'delete' }, { action: 'Remove' }, { action: ['remove'] }, { action: null }]) {
    const r = await admin(`/v1/admin/newsletter/people/${id}`, { method: 'POST', body });
    assert.equal(r.status, 400, JSON.stringify(body));
    assert.equal(typeof r.json.error, 'string');
  }
  for (const missing of [id + 100, 0, '99999999999999999999']) {
    for (const action of ['remove', 'unsubscribe']) assert.deepEqual(await person(missing, action), { status: 404, json: { error: 'No such subscriber.' } }, `${action} ${missing}`);
  }
  for (const odd of ['abc', '-1', `${id}/x`]) assert.equal((await person(odd, 'remove')).status, 404, odd);
  assert.equal((await admin(`/v1/admin/newsletter/people/${id}`)).status, 404, 'there is no GET for one row');
  assert.equal(nlSnap(), before, 'nothing changed so far');
  assert.deepEqual(await person(id, 'remove'), { status: 200, json: { ok: true } });
  assert.equal(rows('SELECT 1 FROM newsletter_subscribers WHERE id = ?', id).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', id).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id = ?', id).length, 0);
  assert.equal(rows('SELECT 1 FROM newsletter_subscribers WHERE id = ?', other).length, 1, 'others untouched');
  assert.equal(rows('SELECT 1 FROM newsletter_tokens WHERE subscriber_id = ?', other).length, 1);
  assert.equal(rows('SELECT 1 FROM newsletter_deliveries WHERE subscriber_id = ?', other).length, 1);
  assert.equal((await person(id, 'remove')).status, 404, 'a second remove finds nothing');
  assert.equal(sent.length, 0);
});

test('the routes the command line uses still answer as before, and its list still has no source field', async () => {
  const id = addSub('cli@example.com');
  setSource(id, 'manual');
  const list = await admin('/v1/admin/newsletter?status=all');
  assert.deepEqual(list.json.subscribers.map((s) => Object.keys(s).sort()), [['confirmed', 'created', 'email', 'id', 'status', 'unsubscribed']]);
  const c = (await admin('/v1/admin/newsletter/count')).json;
  assert.deepEqual([c.active, c.pending, c.unsubscribed], [1, 0, 0]);
  assert.deepEqual((await admin('/v1/admin/newsletter/remove', { method: 'POST', body: { email: 'cli@example.com' } })).json, { removed: 1 });
});
// ---- The holiday card (December 2026): sent at once by the owner, one card per active reader, never twice ----
const CARD = '/v1/admin/newsletter/card';
const cardEnv = (over = {}) => Object.assign(env, { HOLIDAY_CARD: 'on', ADMIN_TOKEN: 'card-admin-token-0123456789', NEWSLETTER_SEND: 'true', MAIL_FROM: 'Mayobe Bros <info@mayobebros.com>', ...over });
async function card(method, body, token = 'card-admin-token-0123456789') {
  const res = await worker.fetch(new Request(`https://api.test${CARD}`, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'CF-Connecting-IP': '9.9.9.9' }, body: method === 'POST' ? JSON.stringify(body ?? { what: 'holidays-2026' }) : undefined }), env, { waitUntil: (p) => { pendingMail.push(p); } });
  return { status: res.status, json: await res.json() };
}
const reader = (email, status = 'active') => env.DB.raw.prepare("INSERT INTO newsletter_subscribers(email, email_key, status, created, confirmed) VALUES(?, ?, ?, 1, ?)").run(email, email, status, status === 'active' ? 1 : null);
const at = async (iso, fn) => { const real = Date.now; const shift = Date.parse(iso) - real(); Date.now = () => real() + shift; try { return await fn(); } finally { Date.now = real; } };
const XMAS = '2026-12-24T12:00:00Z';

test('holiday card: GET changes nothing; POST sends one card to each active reader, from Mclean, with both pictures and a working unsubscribe; a second POST sends nothing', () => at(XMAS, async () => {
  cardEnv();
  for (const e of ['a@example.com', 'b@example.com', 'c@example.com', 'bounced@example.com']) reader(e);
  reader('waiting@example.com', 'pending'); reader('left@example.com', 'unsubscribed');
  env.DB.raw.exec("INSERT INTO suppressed(email, reason, created) VALUES('bounced@example.com', 'bounce', 1)");
  const look = await card('GET');
  assert.deepEqual([look.status, look.json.left, look.json.sentTotal, look.json.problem], [200, 3, 0, null]);
  assert.equal(sent.length, 0);
  assert.equal(rows('SELECT COUNT(*) AS n FROM newsletter_deliveries')[0].n, 0);
  const r = await card('POST');
  assert.deepEqual([r.status, r.json.sent, r.json.left, r.json.stopped], [200, 3, 0, null]);
  assert.deepEqual(sent.map((m) => m.body.to[0]).sort(), ['a@example.com', 'b@example.com', 'c@example.com']);
  const tokens = new Set();
  for (const { body, headers } of sent) {
    assert.equal(body.from, 'Mclean from Mayobe Bros <info@mayobebros.com>');
    assert.equal(body.subject, 'Happy Holidays from the Mayobe Team');
    assert.equal(body.to.length, 1, 'no reader sees another address');
    assert.deepEqual(body.attachments.map((a) => a.content_id), ['holiday-card', 'mclean-photo']);
    for (const a of body.attachments) { assert.ok(body.html.includes(`src="cid:${a.content_id}"`)); assert.equal(Buffer.from(a.content, 'base64').subarray(0, 3).toString('hex'), 'ffd8ff', 'a real JPEG'); }
    assert.match(body.headers['List-Unsubscribe'], /^<https:\/\/worker\.test\/v1\/newsletter\/one-click\?t=/);
    assert.equal(body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.ok(headers['Idempotency-Key']);
    tokens.add(tokenFrom({ body }, '/newsletter/#u='));
  }
  assert.equal(tokens.size, 3, 'each reader has their own unsubscribe link');
  const again = await card('POST');
  assert.deepEqual([again.json.sent, again.json.left, again.json.sentTotal], [0, 0, 3]);
  assert.equal(sent.length, 3, 'never twice');
  assert.equal((await call('/v1/newsletter/unsubscribe', { body: { token: [...tokens][0] } })).status, 200);
  assert.equal(rows("SELECT COUNT(*) AS n FROM newsletter_subscribers WHERE status = 'unsubscribed'")[0].n, 2);
}));

test('holiday card: two calls at once send each reader one card', () => at(XMAS, async () => {
  cardEnv(); reader('a@example.com'); reader('b@example.com');
  await Promise.all([card('POST'), card('POST')]);
  assert.deepEqual(sent.map((m) => m.body.to[0]).sort(), ['a@example.com', 'b@example.com']);
}));

test('holiday card: a refusal by Resend gives the claim back and stops; a 500 is never repeated', () => at(XMAS, async () => {
  cardEnv(); reader('a@example.com'); reader('b@example.com');
  resendFn = () => new Response('{"name":"validation_error"}', { status: 422 });
  let r = await card('POST');
  assert.deepEqual([r.json.sent, r.json.stopped, r.json.left, sent.length], [0, 'resend-422', 2, 1]);
  resendFn = () => new Response('{}', { status: 500 });
  r = await card('POST');
  assert.deepEqual([r.json.sent, r.json.stopped, r.json.left, r.json.unsure], [0, 'resend-500', 1, 1]);
  resendFn = null; sent = [];
  r = await card('POST');
  assert.deepEqual([r.json.sent, r.json.left, sent.map((m) => m.body.to[0])], [1, 0, ['b@example.com']]);
}));

test('holiday card: refused without the token, for another name, while paused, and outside 24 December to 2 January', async () => {
  cardEnv(); reader('a@example.com');
  await at(XMAS, async () => {
    assert.equal((await card('POST', undefined, 'wrong')).status, 401);
    assert.equal((await card('GET', undefined, 'wrong')).status, 401);
    assert.equal((await card('POST', { what: 'something' })).status, 400);
    env.NEWSLETTER_SEND = 'false';
    assert.equal((await card('POST')).status, 409);
    env.NEWSLETTER_SEND = 'true';
  });
  for (const day of ['2026-12-23T20:59:00Z', '2027-01-02T21:00:00Z', '2027-12-24T12:00:00Z']) assert.equal((await at(day, () => card('POST'))).status, 409, day);
  assert.equal(sent.length, 0);
  assert.equal(rows('SELECT COUNT(*) AS n FROM newsletter_deliveries')[0].n, 0);
});

test('holiday card: the morning run neither repeats it nor clears its record', () => at(XMAS, async () => {
  cardEnv(); reader('a@example.com');
  await card('POST');
  env.DB.raw.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) SELECT 'x', 'x', 1, 1, 1").run();
  sent = [];
  await runNewsletter(env, { waitUntil() {} }, { sleep: async () => {}, now: Date.now() + 45 * 86400000 });
  assert.ok(!sent.some((m) => /Happy Holidays/.test(m.body.subject)));
  assert.equal(rows("SELECT status FROM newsletter_deliveries WHERE slug = 'card:holidays-2026'")[0].status, 'sent');
}));

const morning = (iso, opts = {}) => at(iso, () => runNewsletter(env, { waitUntil() {} }, { sleep: async () => {}, now: Date.parse(iso), ...opts }));
const cards = () => sent.filter((m) => /Happy Holidays/.test(m.body.subject));

test('holiday card: the morning run gives it to readers who joined since, once, and stops by itself after 2 January', async () => {
  cardEnv(); reader('old@example.com');
  await at(XMAS, () => card('POST'));
  assert.equal(cards().length, 1);
  reader('new@example.com'); reader('waiting@example.com', 'pending');
  await morning('2026-12-25T04:00:00Z'); await morning('2026-12-25T04:10:00Z'); await morning('2026-12-26T04:00:00Z');
  assert.deepEqual(cards().map((m) => m.body.to[0]), ['old@example.com', 'new@example.com']);
  reader('late@example.com');
  await morning('2027-01-02T04:50:00Z');
  assert.equal(cards().length, 3);
  assert.match(cards()[2].body.html, /As the new year begins/);
  assert.doesNotMatch(cards()[2].body.html, /Merry Christmas|Krismasi|Before the year ends/);
  reader('after@example.com');
  await morning('2027-01-03T04:00:00Z');
  assert.equal(cards().length, 3, 'ended');
});

test('holiday card: a reader removed and added again never gets a second one, also one who had it before the inbox memory', async () => {
  cardEnv(); reader('a@example.com');
  await at(XMAS, () => card('POST'));
  env.DB.raw.exec("DELETE FROM hits WHERE k LIKE 'nlcard:%'"); // as on 24 December
  await morning('2026-12-25T04:00:00Z');
  env.DB.raw.exec('DELETE FROM newsletter_deliveries; DELETE FROM newsletter_subscribers');
  reader('a@example.com');
  await morning('2026-12-26T04:00:00Z');
  assert.equal(cards().length, 1);
});

test('holiday card: the morning run sends none while paused, in a dry run, or past its subrequest limit', async () => {
  cardEnv({ NEWSLETTER_SEND: 'false' }); reader('a@example.com');
  await morning('2026-12-25T04:00:00Z');
  env.NEWSLETTER_SEND = 'true';
  await morning('2026-12-25T04:10:00Z', { mode: 'dry' });
  await morning('2026-12-25T04:20:00Z', { subrequestLimit: 8 });
  assert.equal(cards().length, 0);
  for (let i = 0; i < 9; i++) reader(`r${i}@example.com`);
  const r = await morning('2026-12-25T04:30:00Z');
  assert.ok(r.card.sent >= 1 && r.card.sent < 10, `sent ${r.card.sent}`);
  for (const m of ['04:40', '04:50']) await morning(`2026-12-25T${m}:00Z`);
  for (let d = 26; d < 30; d++) await morning(`2026-12-${d}T04:00:00Z`);
  assert.equal(new Set(cards().map((m) => m.body.to[0])).size, cards().length);
  assert.equal(cards().length, 10);
});

test('holiday card: a new article and the card go out in the same morning, and HOLIDAY_CARD "off" stops the card only', async () => {
  cardEnv(); reader('a@example.com');
  const day = '2026-12-28';
  env.DB.raw.prepare("INSERT INTO newsletter_sent(slug, title, queued_at, sent_at, seeded) VALUES('older-post', 'x', 1, 1, 1)").run();
  searchList = [{ ...FIXTURE[0], d: day }];
  env.HOLIDAY_CARD = 'off';
  await morning(`${day}T04:00:00Z`);
  assert.deepEqual([sent.length, cards().length], [1, 0]);
  env.HOLIDAY_CARD = 'on';
  await morning(`${day}T04:10:00Z`);
  assert.deepEqual([sent.length, cards().length], [2, 1]);
});

test('run send with the confirm word sends the results email now, once; without the word nothing is sent', async () => {
  searchList = OLD_LIST;
  addSub('a@example.com');
  addSub('b@example.com');
  await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'seed' } });
  sendOn();
  searchList = [...OLD_LIST, resultsEntry('ftna', 2026, dayOf(0))];
  for (const body of [{ mode: 'send' }, { mode: 'send', confirm: true }, { mode: 'dry', confirm: 'send-now' }]) await admin('/v1/admin/newsletter/run', { method: 'POST', body });
  assert.equal(sent.length, 0);
  const r = await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'send', confirm: 'send-now' } });
  assert.equal(r.status, 200);
  const digests = () => sent.filter((m) => /NECTA results/i.test(JSON.stringify(m))).length;
  assert.equal(digests(), 2, `one email for each reader: ${JSON.stringify(r.json)}`);
  await admin('/v1/admin/newsletter/run', { method: 'POST', body: { mode: 'send', confirm: 'send-now' } });
  assert.equal(digests(), 2, 'a second run sends nobody a second one');
});
