// The comment feed and inbox of the engage Worker (GET /v1/admin/comments/feed and /inbox), read by the CMS Worker for the admin app.
//   node --no-warnings --test scripts/tests/comment-feed.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../worker/src/index.js';
import { makeD1 } from '../lib/d1-shim.mjs';

const ORIGIN = 'https://mayobebros.com';
const ADMIN = 'a-very-long-admin-token-123';
let env;
test.beforeEach(() => { env = { DB: makeD1(), ADMIN_TOKEN: ADMIN, SITE_ORIGIN: ORIGIN, HASH_SALT: 'test-salt' }; });

async function call(path, { auth = ADMIN, ip = '1.1.1.1', method = 'GET', body } = {}) {
  const headers = { 'CF-Connecting-IP': ip };
  if (auth) headers.Authorization = `Bearer ${auth}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await worker.fetch(new Request(`https://api.test${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined }), env, { waitUntil: () => {} });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, text };
}
const run = (sql, ...a) => env.DB.raw.prepare(sql).run(...a);
let n = 0;
const add = (slug, body, { status = 'approved', team = 0, parent = null, flag = null, name = 'Asha Juma', email = 'asha@example.com' } = {}) => {
  n += 1;
  return Number(run('INSERT INTO comments(slug, parent_id, name, email, body, status, created, ip_hash, cid, flag, team) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', slug, parent, name, email, body, status, 1_700_000_000_000 + n * 1000, 'iphash-secret', `cid-${n}`, flag, team).lastInsertRowid);
};

test('no token or a wrong token: the same 401 as every admin route', async () => {
  for (const auth of [null, 'wrong-token-wrong-token']) {
    for (const p of ['/v1/admin/comments/feed?since=0', '/v1/admin/comments/inbox']) {
      const r = await call(p, { auth });
      assert.equal(r.status, 401, p);
      assert.deepEqual(r.json, (await call('/v1/admin/popular', { auth })).json);
    }
  }
});

test('the feed counts toward the admin ceiling of 600 calls per 10 minutes (70 in a row pass: the old limit of 60 is gone)', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 23, 12, 5) }); // inside one 10-minute window
  for (let i = 0; i < 70; i++) assert.equal((await call('/v1/admin/comments/feed?since=0', { ip: '9.9.9.9' })).status, 200);
  assert.equal(run("UPDATE hits SET n = 600 WHERE k LIKE 'adm:%' AND n = 70").changes, 1, 'the 70 calls are one counter; now as if 600 were made in this window');
  assert.equal((await call('/v1/admin/comments/feed?since=0', { ip: '9.9.9.9' })).status, 429);
  assert.equal((await call('/v1/admin/comments/inbox', { ip: '9.9.9.9' })).status, 429, 'the inbox shares the limit');
  assert.equal((await call('/v1/admin/comments/feed?since=0', { ip: '8.8.8.8' })).status, 200, 'another network is not affected');
});

test('no since is a baseline: no rows, the latest id and the counts', async () => {
  add('a-post', 'Nice article.');
  const held = add('a-post', 'Buy now http://spam.example', { status: 'pending', flag: 'link, scam-line' });
  add('a-post', 'How do I apply?');
  const r = await call('/v1/admin/comments/feed');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.rows, []);
  assert.equal(r.json.latest, held + 1);
  assert.deepEqual(r.json.counts, { pending: 1, needsReply: 1 });
  assert.equal(r.json.more, false);
});

test('rows after since, oldest first, with the reasons of a held comment and no personal data', async () => {
  const first = add('a-post', 'Thanks, helpful.');
  const held = add('a-post', 'Call me on 0712345678', { status: 'pending', flag: 'contact-details, shouting' });
  const q = add('b-post', 'How long does it take?\u0007');
  const r = await call(`/v1/admin/comments/feed?since=${first}`);
  assert.deepEqual(r.json.rows.map((x) => x.id), [held, q]);
  const [h, question] = r.json.rows;
  assert.equal(h.status, 'pending');
  assert.deepEqual(h.reasons, ['contact-details', 'shouting']);
  assert.equal(h.isQuestion, false);
  assert.equal(question.isQuestion, true);
  assert.equal(question.needsReply, true);
  assert.equal(question.excerpt, 'How long does it take?', 'control characters are removed');
  assert.deepEqual(Object.keys(h).sort(), ['at', 'excerpt', 'id', 'isQuestion', 'isReply', 'needsReply', 'reasons', 'slug', 'status']);
  for (const secret of ['Asha', 'asha@example.com', 'iphash-secret', 'cid-']) assert.ok(!r.text.includes(secret), `${secret} must never appear`);
});

test('the excerpt is the first 160 characters', async () => {
  add('a-post', 'x'.repeat(400));
  const r = await call('/v1/admin/comments/feed?since=0');
  assert.equal(r.json.rows[0].excerpt.length, 160);
});

test('paging by since: the limit is respected and `more` says another page exists', async () => {
  const ids = [];
  for (let i = 0; i < 7; i++) ids.push(add('a-post', `Comment number ${i}.`));
  const a = await call('/v1/admin/comments/feed?since=0&limit=3');
  assert.deepEqual(a.json.rows.map((x) => x.id), ids.slice(0, 3));
  assert.equal(a.json.more, true);
  const b = await call(`/v1/admin/comments/feed?since=${ids[2]}&limit=3`);
  assert.deepEqual(b.json.rows.map((x) => x.id), ids.slice(3, 6));
  const c = await call(`/v1/admin/comments/feed?since=${ids[5]}&limit=3`);
  assert.deepEqual(c.json.rows.map((x) => x.id), ids.slice(6));
  assert.equal(c.json.more, false);
  assert.equal((await call('/v1/admin/comments/feed?since=0&limit=9999')).json.rows.length, 7, 'the limit is capped at 50, not rejected');
  assert.equal((await call('/v1/admin/comments/feed?since=abc')).json.rows.length, 7, 'a bad since is read as 0');
});

test('the feed has every status, but not the team\'s own replies or deleted notes', async () => {
  const a = add('a-post', 'Approved one.');
  const p = add('a-post', 'Held one.', { status: 'pending', flag: 'shouting' });
  const s = add('a-post', 'Spam one.', { status: 'spam' });
  add('a-post', 'Team answer.', { team: 1, parent: a });
  run("INSERT INTO comments(slug, parent_id, name, email, body, status, created, team) VALUES('a-post', NULL, '', NULL, '', 'deleted', 5, 0)");
  const r = await call('/v1/admin/comments/feed?since=0');
  assert.deepEqual(r.json.rows.map((x) => x.id), [a, p, s]);
  assert.deepEqual(r.json.rows.map((x) => x.status), ['approved', 'pending', 'spam']);
});

test('needsReply follows the Q&A rule: a published question with no Team reply', async () => {
  const q1 = add('a-post', 'How do I apply?');
  const q2 = add('a-post', 'What is the deadline?');
  add('a-post', 'Thanks!');
  add('a-post', 'The deadline is Friday.', { team: 1, parent: q2 });
  const held = add('a-post', 'Why is this site slow?', { status: 'pending', flag: 'shouting' });
  const reply = add('a-post', 'Is that so?', { parent: q1 }); // a reader's reply is not a question to answer
  const r = await call('/v1/admin/comments/feed?since=0');
  const by = Object.fromEntries(r.json.rows.map((x) => [x.id, x]));
  assert.equal(by[q1].needsReply, true);
  assert.equal(by[q2].needsReply, false, 'answered');
  assert.equal(by[q2].isQuestion, true);
  assert.equal(by[held].isQuestion, true);
  assert.equal(by[held].needsReply, false, 'not published yet');
  assert.equal(by[reply].isReply, true);
  assert.equal(by[reply].needsReply, false);
  assert.deepEqual(r.json.counts, { pending: 1, needsReply: 1 });
});

test('inbox: pending, needs_reply and all, newest first, paged by before', async () => {
  const ok = add('a-post', 'Fine article.');
  const q = add('a-post', 'How do I apply?');
  const p1 = add('a-post', 'Held A', { status: 'pending', flag: 'shouting' });
  const p2 = add('a-post', 'Held B', { status: 'pending', flag: 'link' });
  const sp = add('a-post', 'Spam', { status: 'spam' });
  add('a-post', 'Team answer', { team: 1, parent: ok });
  const ids = async (qs) => (await call(`/v1/admin/comments/inbox${qs}`)).json;
  assert.deepEqual((await ids('')).rows.map((x) => x.id), [p2, p1], 'pending is the default view');
  assert.deepEqual((await ids('?view=needs_reply')).rows.map((x) => x.id), [q]);
  assert.deepEqual((await ids('?view=all')).rows.map((x) => x.id), [sp, p2, p1, q, ok]);
  const page1 = await ids('?view=all&limit=2');
  assert.deepEqual(page1.rows.map((x) => x.id), [sp, p2]);
  assert.equal(page1.next, p2);
  const page2 = await ids(`?view=all&limit=2&before=${page1.next}`);
  assert.deepEqual(page2.rows.map((x) => x.id), [p1, q]);
  const last = await ids(`?view=all&limit=2&before=${q}`);
  assert.deepEqual(last.rows.map((x) => x.id), [ok]);
  assert.equal(last.next, null);
  assert.deepEqual((await ids('?view=bogus')).rows.map((x) => x.id), [p2, p1], 'an unknown view is pending');
  assert.deepEqual((await ids('')).counts, { pending: 2, needsReply: 1 });
});

test('needs_reply pages through many comments that are not questions', async () => {
  const qs = [];
  for (let i = 0; i < 3; i++) { qs.push(add('a-post', `Why does it happen ${i}?`)); for (let j = 0; j < 90; j++) add('a-post', `Thanks ${j}.`); }
  const a = (await call('/v1/admin/comments/inbox?view=needs_reply&limit=2')).json;
  assert.deepEqual(a.rows.map((x) => x.id), [qs[2], qs[1]]);
  assert.ok(a.next);
  const b = (await call(`/v1/admin/comments/inbox?view=needs_reply&limit=2&before=${a.next}`)).json;
  assert.deepEqual(b.rows.map((x) => x.id), [qs[0]]);
  assert.equal(b.next, null);
});

test('existing admin routes still answer', async () => {
  const id = add('a-post', 'Held.', { status: 'pending', flag: 'shouting' });
  assert.equal((await call('/v1/admin/comments?status=pending')).json.comments.length, 1);
  assert.equal((await call(`/v1/admin/comments/${id}`, { method: 'POST', body: { action: 'spam' } })).status, 200);
});
