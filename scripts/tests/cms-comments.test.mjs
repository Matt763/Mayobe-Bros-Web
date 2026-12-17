// CMS Worker: comments from the website for the admin app (src/comments.js). Owner and admin only; a proxy of the engage Worker's admin
// routes (faked here); every action audited with ids only; the token never in an answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetCommentsCache, checkReply } from '../../cms-worker/src/comments.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const TOKEN = 'engage-admin-token-0123456789';
const ORIGIN = 'https://engage.example.com';

const row = (id, over = {}) => ({ id, slug: 'hello-post', status: 'pending', reasons: ['shouting'], at: 1_700_000_000_000 + id, excerpt: `Comment ${id}`, isReply: false, isQuestion: false, needsReply: false, ...over });

function setup(over = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetCommentsCache();
  const fake = new FakeGitHub({ files: new Map([
    ['content/categories.json', '[]'],
    ['site.config.json', '{"authors":[]}'],
    ['data/search.json', JSON.stringify([{ s: 'hello-post', t: 'Hello Post Title', u: '/post/guides/hello-post/' }, { s: 'evil', t: 'x', u: 'https://evil.example/' }])],
  ]) });
  const engage = {
    calls: [],
    answers: new Map(), // "METHOD /path" -> () => Response | [status, body]
    async fetch(url, init = {}) {
      const u = new URL(url);
      engage.calls.push({ method: init.method || 'GET', path: u.pathname + u.search, auth: init.headers?.Authorization, body: init.body ? JSON.parse(init.body) : null });
      const make = engage.answers.get(`${init.method || 'GET'} ${u.pathname}`);
      if (!make) return new Response('{}', { status: 404 });
      const a = make();
      if (a instanceof Response) return a;
      return new Response(JSON.stringify(a[1]), { status: a[0], headers: { 'content-type': 'application/json' } });
    },
  };
  const env = makeEnv({ GITHUB: fake, ENGAGE: engage, ENGAGE_ORIGIN: ORIGIN, ENGAGE_ADMIN_TOKEN: TOKEN, COMMENTS_CACHE_MS: 0, ...over });
  return { env, engage, fake };
}
async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
const audits = async (env, like) => (await env.DB.prepare('SELECT action, target, detail_json FROM audit WHERE action LIKE ? ORDER BY id').bind(like).all()).results;

test('roles: owner and admin may read, a publisher and a signed-out caller may not', async () => {
  const { env, engage } = setup();
  engage.answers.set('GET /v1/admin/comments/feed', () => [200, { rows: [], latest: 5, more: false, counts: { pending: 0, needsReply: 0 } }]);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  assert.equal((await call(env, 'GET', '/v1/comments/feed', { token: owner.token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/comments/feed', { token: admin.token })).status, 200);
  for (const [m, p, body] of [['GET', '/v1/comments/feed'], ['GET', '/v1/comments'], ['POST', '/v1/comments/1/approve', {}], ['POST', '/v1/comments/1/spam', {}], ['POST', '/v1/comments/1/delete', {}], ['POST', '/v1/comments/1/reply', { body: 'Thanks for asking.' }]]) {
    const r = await call(env, m, p, { token: pub.token, body });
    assert.equal(r.status, 403, `${m} ${p}`);
    assert.equal(r.json.error, 'forbidden');
    assert.equal((await call(env, m, p, { body })).status, 401, 'signed out');
  }
  assert.equal(engage.calls.length, 2, 'a refused caller never reaches the engage Worker');
});

test('feed: a baseline has no since; rows are rebuilt with the post title and path, and nothing extra gets through', async () => {
  const { env, engage } = setup();
  engage.answers.set('GET /v1/admin/comments/feed', () => [200, {
    rows: [row(7, { status: 'pending', reasons: ['link', 'shouting'] }), row(8, { slug: 'evil', status: 'approved', reasons: [], isQuestion: true, needsReply: true }), { id: 'x' }, row(9, { slug: 'Bad_Slug' })],
    latest: 9, more: true, counts: { pending: 1, needsReply: 1 }, email: 'leak@example.com', name: 'Leaky',
  }]);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  let r = await call(env, 'GET', '/v1/comments/feed', { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(engage.calls[0].path, '/v1/admin/comments/feed', 'no since: the baseline');
  assert.equal(engage.calls[0].auth, `Bearer ${TOKEN}`);
  assert.deepEqual(r.json.rows.map((x) => x.id), [7, 8], 'a bad row and a bad slug are dropped');
  assert.equal(r.json.rows[0].postTitle, 'Hello Post Title');
  assert.equal(r.json.rows[0].postPath, '/post/guides/hello-post/');
  assert.equal(r.json.rows[1].postPath, '', 'an address that is not on the site is never passed on');
  assert.deepEqual(r.json.rows[0].reasons, ['link', 'shouting']);
  assert.equal(r.json.latest, 9);
  assert.equal(r.json.more, true);
  assert.deepEqual(r.json.counts, { pending: 1, needsReply: 1 });
  assert.ok(!JSON.stringify(r.json).includes('leak@example.com') && !JSON.stringify(r.json).includes('Leaky'));
  assert.ok(!JSON.stringify(r.json).includes(TOKEN), 'the token never reaches the app');
  r = await call(env, 'GET', '/v1/comments/feed?since=7', { token: owner.token });
  assert.equal(engage.calls[1].path, '/v1/admin/comments/feed?since=7&limit=50');
  assert.equal((await call(env, 'GET', '/v1/comments/feed?since=abc', { token: owner.token })).status, 400);
  assert.equal(engage.calls.length, 2);
});

test('feed: answers are shared for a short time, an action empties the cache', async () => {
  const { env, engage } = setup({ COMMENTS_CACHE_MS: 60_000 });
  engage.answers.set('GET /v1/admin/comments/feed', () => [200, { rows: [], latest: 1, more: false, counts: { pending: 0, needsReply: 0 } }]);
  engage.answers.set('POST /v1/admin/comments/3', () => [200, { ok: true }]);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  await call(env, 'GET', '/v1/comments/feed?since=1', { token: owner.token });
  await call(env, 'GET', '/v1/comments/feed?since=1', { token: owner.token });
  assert.equal(engage.calls.length, 1, 'the second ask is answered from memory');
  await call(env, 'POST', '/v1/comments/3/approve', { token: owner.token, body: {} });
  await call(env, 'GET', '/v1/comments/feed?since=1', { token: owner.token });
  assert.equal(engage.calls.length, 3);
});

test('list: status maps to the engage view, the cursor to before, and next comes back', async () => {
  const { env, engage } = setup();
  engage.answers.set('GET /v1/admin/comments/inbox', () => [200, { view: 'needs_reply', rows: [row(4, { status: 'approved', isQuestion: true, needsReply: true })], next: 4, counts: { pending: 2, needsReply: 3 } }]);
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const r = await call(env, 'GET', '/v1/comments?status=needs_reply&cursor=10', { token: admin.token });
  assert.equal(r.status, 200);
  assert.equal(engage.calls[0].path, '/v1/admin/comments/inbox?view=needs_reply&limit=30&before=10');
  assert.equal(r.json.view, 'needs_reply');
  assert.equal(r.json.next, 4);
  assert.deepEqual(r.json.counts, { pending: 2, needsReply: 3 });
  assert.equal(r.json.rows[0].postTitle, 'Hello Post Title');
  await call(env, 'GET', '/v1/comments', { token: admin.token });
  assert.match(engage.calls[1].path, /view=pending&limit=30$/, 'pending is the default');
  for (const q of ['?status=bogus', '?cursor=-1', '?status=all&cursor=x']) assert.equal((await call(env, 'GET', `/v1/comments${q}`, { token: admin.token })).status, 400, q);
});

test('actions: approve, spam and delete call the engage Worker and write an audit row with ids only', async () => {
  const { env, engage } = setup();
  engage.answers.set('POST /v1/admin/comments/12', () => [200, { ok: true, stats: { c: 1 } }]);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  for (const [verb, action] of [['approve', 'comment.approved'], ['spam', 'comment.spam'], ['delete', 'comment.deleted']]) {
    const r = await call(env, 'POST', `/v1/comments/12/${verb}`, { token: owner.token, body: { slug: 'hello-post' } });
    assert.equal(r.status, 200, verb);
    assert.deepEqual(r.json, { ok: true });
    assert.deepEqual(engage.calls.at(-1).body, { action: verb });
    const [a] = await audits(env, action);
    assert.equal(a.target, 'comment:12');
    assert.deepEqual(JSON.parse(a.detail_json), { id: 12, slug: 'hello-post' });
  }
  const r = await call(env, 'POST', '/v1/comments/12/approve', { token: owner.token }); // no body at all is fine
  assert.equal(r.status, 200);
});

test('actions: a missing or deleted comment is a plain answer, an unreachable engage Worker is 502, and nothing is audited', async () => {
  const { env, engage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  engage.answers.set('POST /v1/admin/comments/5', () => [404, { error: 'No such comment.' }]);
  engage.answers.set('POST /v1/admin/comments/6', () => [409, { error: 'deleted by author' }]);
  engage.answers.set('POST /v1/admin/comments/7', () => [401, { error: 'Unauthorized.' }]);
  engage.answers.set('POST /v1/admin/comments/8', () => { throw new TypeError('fetch failed'); });
  const asks = async (id) => call(env, 'POST', `/v1/comments/${id}/spam`, { token: owner.token, body: {} });
  assert.equal((await asks(5)).status, 404);
  assert.equal((await asks(6)).json.error, 'comment_deleted');
  let r = await asks(7);
  assert.equal(r.status, 502, 'a refused engage token is the server\'s problem, never a 401 that would sign the person out');
  assert.equal(r.json.error, 'comments_unavailable');
  r = await asks(8);
  assert.equal(r.status, 502);
  assert.deepEqual(await audits(env, 'comment.%'), []);
});

test('reply: sent as the Team with the parent id, checked first, audited with the name and no text', async () => {
  const { env, engage } = setup();
  engage.answers.set('POST /v1/admin/reply', () => [201, { ok: true, comment: { id: 99, name: 'Mayobe Bros Team', body: 'x', team: true } }]);
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const text = 'Apply on the official portal before the deadline.';
  const r = await call(env, 'POST', '/v1/comments/12/reply', { token: admin.token, body: { body: `  ${text}  ` } });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json, { ok: true, replyId: 99 });
  assert.deepEqual(engage.calls[0].body, { parent: 12, body: text }, 'no display name is sent: the Team badge is the engage Worker\'s own');
  const [a] = await audits(env, 'comment.replied');
  assert.equal(a.target, 'comment:12');
  assert.deepEqual(JSON.parse(a.detail_json), { id: 12, replyId: 99, by: 'Ada Admin' });
  assert.ok(!a.detail_json.includes('Apply on the official'), 'the reply text is never in the audit');

  const bad = ['x', 'y'.repeat(1501), 'hello' + String.fromCharCode(0x202e) + 'world', 'zero' + String.fromCharCode(0x200b) + 'width', 'bell\u0007', '', 5];
  for (const body of bad) {
    const e = await call(env, 'POST', '/v1/comments/12/reply', { token: admin.token, body: { body } });
    assert.equal(e.status, 422, JSON.stringify(body).slice(0, 20));
    assert.ok(e.json.fields.body);
  }
  assert.equal(engage.calls.length, 1, 'a refused reply never reaches the engage Worker');
  assert.equal((await call(env, 'POST', '/v1/comments/12/reply', { token: admin.token, body: { body: 'line one\n\nline two ok' } })).status, 200, 'line breaks are fine');
  engage.answers.set('POST /v1/admin/reply', () => [400, { error: 'You can only reply to a published comment.' }]);
  const c = await call(env, 'POST', '/v1/comments/13/reply', { token: admin.token, body: { body: 'A fair reply.' } });
  assert.equal(c.status, 409);
  assert.equal(c.json.error, 'cannot_reply');
});

test('checkReply counts characters, not bytes', () => {
  assert.equal(checkReply('ab').text, 'ab');
  assert.ok(checkReply('a').error);
  assert.equal(checkReply('\u{1F600}'.repeat(2)).text.length, 4);
  assert.ok(!checkReply('é'.repeat(1500)).error);
  assert.ok(checkReply('é'.repeat(1501)).error);
});

test('off and unavailable: no address or token is 503 comments_off, a broken answer is 502', async () => {
  for (const over of [{ ENGAGE_ORIGIN: '' }, { ENGAGE_ADMIN_TOKEN: '' }, { ENGAGE_ORIGIN: 'http://engage.example.com' }, { ENGAGE_ORIGIN: 'https://engage.example.com/path' }]) {
    const { env, engage } = setup(over);
    const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
    const r = await call(env, 'GET', '/v1/comments/feed', { token: owner.token });
    assert.equal(r.status, 503, JSON.stringify(over));
    assert.equal(r.json.error, 'comments_off');
    assert.equal(engage.calls.length, 0);
  }
  const { env, engage } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  for (const answer of [() => [200, 'not an object'], () => [200, { rows: 'x' }], () => [500, {}], () => new Response('<html>', { status: 200 }), () => [200, { rows: new Array(51).fill(row(1)) }]]) {
    engage.answers.set('GET /v1/admin/comments/inbox', answer);
    const r = await call(env, 'GET', '/v1/comments', { token: owner.token });
    assert.equal(r.status, 502);
    assert.equal(r.json.error, 'comments_unavailable');
  }
});

test('the vault\'s token wins over the Worker\'s own', async () => {
  const { env, engage } = setup({ ENGAGE_ADMIN_TOKEN: 'worker-own-token-0123456789' });
  engage.answers.set('GET /v1/admin/comments/feed', () => [200, { rows: [], latest: 1, more: false, counts: { pending: 0, needsReply: 0 } }]);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  await call(env, 'GET', '/v1/comments/feed', { token: owner.token });
  assert.equal(engage.calls[0].auth, 'Bearer worker-own-token-0123456789');
});

test('limits: reading and acting have their own budgets, and a refused call says 429 with Retry-After', async () => {
  const { env, engage } = setup();
  engage.answers.set('POST /v1/admin/comments/1', () => [200, { ok: true }]);
  engage.answers.set('GET /v1/admin/comments/feed', () => [200, { rows: [], latest: 1, more: false, counts: { pending: 0, needsReply: 0 } }]);
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  for (let i = 0; i < 60; i++) assert.equal((await call(env, 'POST', '/v1/comments/1/approve', { token: owner.token, body: {} })).status, 200);
  const r = await call(env, 'POST', '/v1/comments/1/approve', { token: owner.token, body: {} });
  assert.equal(r.status, 429);
  assert.equal(r.json.error, 'rate_limited');
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  assert.equal((await call(env, 'GET', '/v1/comments/feed', { token: owner.token })).status, 200, 'reading is a separate budget');
});

test('a source check: the routes name no token, and the audit never has comment text', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../../cms-worker/src/comments.js', import.meta.url), 'utf8');
  assert.ok(!/console\./.test(src), 'nothing is logged');
  assert.ok(!/audit\([^)]*excerpt|audit\([^)]*body/.test(src));
});
