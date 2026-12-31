// CMS Worker: the notice key of a locked phone (src/notices.js): what it opens, what it never opens, and what ends it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { resetCommentsCache } from '../../cms-worker/src/comments.js';

const HOUR = 3600 * 1000;
function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  resetCommentsCache();
  const GITHUB = new FakeGitHub({ files: new Map([['content/categories.json', '[]'], ['site.config.json', '{"authors":[]}'], ['data/search.json', JSON.stringify([{ s: 'hello-post', t: 'Hello Post', u: '/post/guides/hello-post/' }])]]) });
  const ENGAGE = { async fetch(url) {
    const p = new URL(url).pathname;
    const body = p.endsWith('/comments/feed')
      ? { rows: [{ id: 6, slug: 'hello-post', status: 'pending', reasons: [], at: 1_700_000_000_000, excerpt: 'SECRET WORDS', isReply: false, isQuestion: false, needsReply: false }], latest: 6, more: false, counts: { pending: 1, needsReply: 0 } }
      : { latest: 9, fresh: 2, total: 40 };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  } };
  return makeEnv({ GITHUB, ENGAGE, ENGAGE_ORIGIN: 'https://engage.example.com', ENGAGE_ADMIN_TOKEN: 'engage-admin-token-0123456789', COMMENTS_CACHE_MS: 0 });
}
async function member(env, role) {
  const email = `${role}@example.com`;
  const r = await acceptInvite(env, { email, code: await createInvite(env, { email, name: `Mem ${role}`, role }), key: Buffer.alloc(32, 7).toString('base64url') });
  assert.equal(r.status, 200);
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?')
    .bind(await seal(newTotpSecret(), env.TOTP_KEY), JSON.stringify({ name: 'Mem', slug: `mem-${role}`, roleLine: 'Writer', bio: 'x'.repeat(160) }), r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
const keyOf = async (env, token) => (await call(env, 'POST', '/v1/me/notice-key', { token })).json.key;
const ask = (env, key, kind, q = '') => call(env, 'GET', `/v1/notices/${kind}${q}`, { token: key });

test('the key tells what is new, and no words of a commenter', async () => {
  const env = setup();
  const o = await member(env, 'owner');
  const key = await keyOf(env, o.token);
  assert.match(key, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual((await ask(env, key, 'me')).json, { id: o.id, role: 'owner' });
  const c = await ask(env, key, 'comments', '?site=mayobe&since=5');
  assert.deepEqual(c.json, { rows: [{ id: 6, status: 'pending', postTitle: 'Hello Post' }], latest: 6, more: false, counts: { pending: 1, needsReply: 0 } });
  assert.deepEqual((await ask(env, key, 'subscribers', '?since=5')).json, { latest: 9, fresh: 2, total: 40 });
  assert.deepEqual((await ask(env, key, 'necta')).json, { found: [], run: null, history: [] });
  assert.equal((await ask(env, key, 'comments', '?since=x')).status, 400);
  assert.equal((await ask(env, key, 'comments', '?site=other')).status, 404);
  assert.equal((await env.DB.prepare('SELECT notice_hash AS h FROM sessions').first()).h.includes(key), false, 'only its hash is kept');
});

test('the key opens nothing else, and the session\'s token does not open the notices', async () => {
  const env = setup();
  const o = await member(env, 'owner');
  const key = await keyOf(env, o.token);
  for (const [m, p] of [['GET', '/v1/me'], ['GET', '/v1/posts'], ['GET', '/v1/sites'], ['GET', '/v1/comments/feed'], ['GET', '/v1/comments'], ['POST', '/v1/comments/1/approve'], ['GET', '/v1/subscribers'], ['GET', '/v1/team'], ['GET', '/v1/settings/connections'],
    ['GET', '/v1/necta'], ['POST', '/v1/me/notice-key'], ['POST', '/v1/auth/logout'], ['GET', '/v1/sites/mayobe/comments/feed']]) {
    const r = await call(env, m, p, { token: key, body: m === 'POST' ? {} : undefined });
    assert.equal(r.status, 401, `${m} ${p}`);
  }
  assert.equal((await ask(env, o.token, 'comments')).status, 401);
  assert.equal((await ask(env, undefined, 'comments')).status, 401);
});

test('asking with the key does not keep the session awake: it locks after its hour, and the key goes on', async () => {
  const env = setup();
  const o = await member(env, 'owner');
  const key = await keyOf(env, o.token);
  const before = Date.now() - HOUR - 60_000;
  await env.DB.prepare('UPDATE sessions SET seen_at = ?').bind(before).run();
  assert.equal((await ask(env, key, 'comments')).status, 200);
  assert.equal((await env.DB.prepare('SELECT seen_at AS s FROM sessions').first()).s, before);
  const me = await call(env, 'GET', '/v1/me', { token: o.token });
  assert.deepEqual([me.status, me.json.error], [401, 'locked']);
  assert.equal((await call(env, 'POST', '/v1/me/notice-key', { token: o.token })).status, 401, 'a locked session makes no key');
});

test('it ends with the session: 24 hours, signing out, a removed device, a deactivated account, a newer key', async () => {
  const env = setup();
  const o = await member(env, 'owner');
  const old = await keyOf(env, o.token);
  const key = await keyOf(env, o.token);
  assert.equal((await ask(env, old, 'me')).status, 401);
  await env.DB.prepare('UPDATE users SET active = 0').run();
  assert.equal((await ask(env, key, 'me')).status, 401);
  await env.DB.prepare('UPDATE users SET active = 1').run();
  await env.DB.prepare('UPDATE sessions SET expires_at = ?').bind(Date.now() - 1).run();
  assert.deepEqual((await ask(env, key, 'me')).json, { error: 'session_ended', reason: 'daily' });
  await env.DB.prepare('UPDATE sessions SET expires_at = ?').bind(Date.now() + HOUR).run();
  assert.equal((await ask(env, key, 'me')).status, 200);
  const d = (await call(env, 'GET', '/v1/me/devices', { token: o.token })).json.devices[0];
  assert.equal((await call(env, 'DELETE', `/v1/me/devices/${d.id}`, { token: o.token })).status, 204);
  assert.equal((await ask(env, key, 'me')).status, 401);
  const env2 = setup();
  const p = await member(env2, 'owner');
  const k2 = await keyOf(env2, p.token);
  await call(env2, 'POST', '/v1/auth/logout', { token: p.token });
  assert.equal((await ask(env2, k2, 'me')).status, 401);
});

test('roles stand: an admin hears of comments only, a publisher gets no key', async () => {
  const env = setup();
  const a = await keyOf(env, (await member(env, 'admin')).token);
  assert.equal((await ask(env, a, 'comments')).status, 200);
  assert.equal((await ask(env, a, 'subscribers')).status, 403);
  assert.equal((await ask(env, a, 'necta')).status, 403);
  assert.equal((await call(env, 'POST', '/v1/me/notice-key', { token: (await member(env, 'publisher')).token })).status, 403);
});
