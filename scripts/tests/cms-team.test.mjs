// CMS Worker: team management (invite, role, deactivate, reset, sessions) and the activity log. Owner only.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite, signIn } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { audit } from '../../cms-worker/src/audit.js';
import { startSession } from '../../cms-worker/src/session.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/;

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const OWNER_AUTHOR = { name: 'Mclean Mbaga', slug: 'mclean-mbaga', role: 'Writer', email: 'mclean@mayobebros.com', bio: 'x'.repeat(200) };
const SITE_ONLY = { name: 'Old Writer', slug: 'old-writer', role: 'Writer', bio: 'y'.repeat(200) };

function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', author: 'Mclean Mbaga', authors: [OWNER_AUTHOR, SITE_ONLY] })],
    ['data/search.json', '[]'],
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}

const row = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
const sessionCount = async (env, id) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(id).first()).n;
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);

// A user with setup finished (password from the invite, profile and TOTP set in the database). Returns { id, token }.
async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}

async function team(env) {
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const admin = await ready(env, 'admin@example.com', 'Ana Admin', 'admin');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  return { owner, admin, pub };
}

test('cms team: admin and publisher get 403 on every team and audit route', async () => {
  const { env } = setup();
  const { admin, pub } = await team(env);
  const routes = [
    ['GET', '/v1/team'],
    ['POST', '/v1/team/invite', { email: 'new@example.com', name: 'New Person', role: 'publisher' }],
    ['PATCH', `/v1/team/${pub.id}`, { active: false }],
    ['POST', `/v1/team/${pub.id}/reset`],
    ['GET', `/v1/team/${pub.id}/sessions`],
    ['DELETE', `/v1/team/${pub.id}/sessions`],
    ['GET', '/v1/audit'],
  ];
  for (const who of [admin, pub]) {
    for (const [method, path, body] of routes) {
      const r = await call(env, method, path, { token: who.token, body });
      assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }], `${method} ${path}`);
    }
  }
  for (const [method, path, body] of routes) {
    const r = await call(env, method, path, { body });
    assert.equal(r.status, 401, `${method} ${path} without a token`);
  }
  assert.equal(await sessionCount(env, pub.id), 1);
  assert.equal((await row(env, pub.id)).active, 1);
  assert.equal((await audits(env, 'team.invite')).length, 0);
});

test('cms team: list shows every user with setupDone and lastSeen, never secrets', async () => {
  const { env } = setup();
  const { owner, pub } = await team(env);
  await createInvite(env, { email: 'wait@example.com', name: 'Waiting One', role: 'publisher' });
  const r = await call(env, 'GET', '/v1/team', { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.length, 4);
  for (const u of r.json) assert.deepEqual(Object.keys(u).sort(), ['active', 'deviceCount', 'email', 'id', 'lastSeen', 'locked', 'name', 'role', 'setupDone', 'sites', 'username']);
  const p = r.json.find((u) => u.id === pub.id);
  assert.deepEqual([p.email, p.role, p.active, p.setupDone], ['pub@example.com', 'publisher', true, true]);
  assert.equal(typeof p.lastSeen, 'number');
  const w = r.json.find((u) => u.email === 'wait@example.com');
  assert.deepEqual([w.setupDone, w.lastSeen, w.active], [false, null, true]);
});

test('cms team: invite gives a code, stores name_key, audits without the code', async () => {
  const { env } = setup();
  const { owner } = await team(env);
  const r = await call(env, 'POST', '/v1/team/invite', { token: owner.token, body: { email: ' New@Example.com ', name: '  New   Person ', role: 'publisher' } });
  assert.equal(r.status, 200);
  assert.match(r.json.code, CODE_RE);
  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind('new@example.com').first();
  assert.deepEqual([u.name, u.name_key, u.role, u.active], ['New Person', 'new person', 'publisher', 1]);
  const [a] = await audits(env, 'team.invite');
  assert.equal(a.actor_id, owner.id);
  assert.equal(a.target, `user:${u.id}`);
  assert.ok(!a.detail_json.includes(r.json.code));
  // the code works
  const acc = await acceptInvite(env, { email: 'new@example.com', code: r.json.code, key: KEY });
  assert.equal(acc.status, 200);
});

test('cms team: invite refuses existing users, taken names, bad values; 503 without the catalog', async () => {
  const { env, fake } = setup();
  const { owner, pub } = await team(env);
  const inv = (body) => call(env, 'POST', '/v1/team/invite', { token: owner.token, body });
  // an existing user (active, deactivated, pending) is 409
  let r = await inv({ email: 'PUB@example.com', name: 'Someone New', role: 'publisher' });
  assert.deepEqual([r.status, r.json], [409, { error: 'user_exists' }]);
  await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } });
  r = await inv({ email: 'pub@example.com', name: 'Someone New', role: 'publisher' });
  assert.deepEqual([r.status, r.json], [409, { error: 'user_exists' }]);
  assert.equal((await inv({ email: 'wait@example.com', name: 'Waiting One', role: 'publisher' })).status, 200);
  r = await inv({ email: 'wait@example.com', name: 'Waiting One', role: 'publisher' });
  assert.deepEqual([r.status, r.json], [409, { error: 'user_exists' }]);
  // taken names: another user (any case, spacing), a site author with another email (authors without one: round 1 tests)
  for (const name of ['peter  PUB', 'mclean mbaga', 'Waiting One']) {
    r = await inv({ email: 'x@example.com', name, role: 'publisher' });
    assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { name: 'That name is taken.' } }], name);
  }
  // bad values
  r = await inv({ email: 'x@example.com', name: 'Zero​Width', role: 'publisher' });
  assert.deepEqual([r.status, r.json.fields], [422, { name: 'Name has hidden characters.' }]);
  r = await inv({ email: 'x@example.com', name: 'X', role: 'publisher' });
  assert.equal(r.json.fields.name, 'Name needs 2 to 60 characters.');
  r = await inv({ email: 'not-an-email', name: 'Good Name', role: 'publisher' });
  assert.deepEqual(r.json.fields, { email: 'Email looks incorrect.' });
  for (const role of ['owner', 'boss']) {
    r = await inv({ email: 'x@example.com', name: 'Good Name', role });
    assert.deepEqual([r.status, r.json.fields], [422, { role: 'Role must be admin or publisher.' }]);
  }
  for (const body of [{}, { email: 1, name: 'A B', role: 'admin' }, { email: 'x@example.com', name: 'Good Name', role: 'admin', extra: 1 }]) {
    r = await inv(body);
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }]);
  }
  // catalog unreadable
  resetCatalogCache();
  fake.failNext = 'Something went wrong.';
  r = await inv({ email: 'x@example.com', name: 'Good Name', role: 'admin' });
  assert.deepEqual([r.status, r.json], [503, { error: 'catalog_unavailable' }]);
  assert.equal(await env.DB.prepare('SELECT 1 FROM users WHERE email = ?').bind('x@example.com').first(), null);
});

test('cms team: deactivating a user ends their sessions and their next request is 401; reactivating makes none', async () => {
  const { env } = setup();
  const { owner, pub } = await team(env);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: pub.token })).status, 200);
  let r = await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } });
  assert.equal(r.status, 200);
  assert.equal(r.json.active, false);
  assert.equal(await sessionCount(env, pub.id), 0);
  r = await call(env, 'GET', '/v1/posts', { token: pub.token });
  assert.deepEqual([r.status, r.json], [401, { error: 'account_off' }]);
  r = await signIn(env, { email: 'pub@example.com', key: KEY });
  assert.notEqual(r.status, 200);
  const [a] = await audits(env, 'team.active');
  assert.deepEqual([a.actor_id, a.target, JSON.parse(a.detail_json)], [owner.id, `user:${pub.id}`, { active: false }]);

  r = await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: true } });
  assert.deepEqual([r.status, r.json.active], [200, true]);
  assert.equal(await sessionCount(env, pub.id), 0);
});

test('cms team: a role change ends the target\'s sessions; the owner can never be targeted or made', async () => {
  const { env } = setup();
  const { owner, admin, pub } = await team(env);
  let r = await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { role: 'admin' } });
  assert.deepEqual([r.status, r.json.role], [200, 'admin']);
  assert.equal(await sessionCount(env, pub.id), 0);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: pub.token })).status, 401);
  const [a] = await audits(env, 'team.role');
  assert.deepEqual(JSON.parse(a.detail_json), { from: 'publisher', to: 'admin' });

  r = await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body: { role: 'owner' } });
  assert.deepEqual([r.status, r.json.fields], [422, { role: 'Role must be admin or publisher.' }]);
  for (const body of [{ active: false }, { role: 'admin' }]) {
    r = await call(env, 'PATCH', `/v1/team/${owner.id}`, { token: owner.token, body });
    assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }]);
  }
  assert.deepEqual([(await row(env, owner.id)).role, (await row(env, owner.id)).active], ['owner', 1]);
  for (const body of [{}, { active: 'no' }, { role: 5 }, { name: 'x' }]) {
    r = await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body });
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], JSON.stringify(body));
  }
  r = await call(env, 'PATCH', '/v1/team/9999', { token: owner.token, body: { active: false } });
  assert.deepEqual([r.status, r.json], [404, { error: 'not_found' }]);
  // the admin was not touched by the refused requests
  assert.equal(await sessionCount(env, admin.id), 1);
});

test('cms team: reset clears password, TOTP and recovery codes, keeps the profile, and forces setup again', async () => {
  const { env } = setup();
  const { owner, admin } = await team(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(admin.id, 'a'.repeat(64)).run();
  await env.DB.prepare('UPDATE users SET totp_pending = ?, totp_pending_at = ?, totp_last_step = 7 WHERE id = ?').bind('p', Date.now(), admin.id).run();
  const before = await row(env, admin.id);
  const r = await call(env, 'POST', `/v1/team/${admin.id}/reset`, { token: owner.token });
  assert.equal(r.status, 200);
  // the CEO's reset gives a TEMPORARY PASSWORD (24 hours), not an invitation key (design 2026-12-14; cms-first-run.test.mjs)
  assert.equal(r.json.code, undefined);
  assert.match(r.json.temp, /^[A-Za-z0-9!#$%&*+=?@_-]{12}$/);
  const u = await row(env, admin.id);
  assert.deepEqual([u.pw_hash, u.totp_enc, u.totp_on, u.totp_pending, u.totp_pending_at, u.totp_last_step], [null, null, 0, null, null, 0]);
  assert.notEqual(u.salt, before.salt);
  assert.deepEqual([u.profile_json, u.slug, u.name_key, u.role, u.active], [before.profile_json, before.slug, before.name_key, 'admin', 1]);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').bind(admin.id).first()).n, 0);
  assert.equal(await sessionCount(env, admin.id), 0);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: admin.token })).status, 401);
  const [a] = await audits(env, 'team.reset');
  assert.ok(!a.detail_json.includes(r.json.temp));

  // setup again: the temporary password makes a new password; the next sign-in stops at the gate until TOTP is back on
  const made = await call(env, 'POST', '/v1/temp-password/accept', { body: { identifier: 'admin@example.com', tempPassword: r.json.temp, key: KEY } });
  assert.deepEqual([made.status, made.json], [200, { ok: true, username: null }]);
  const acc = await signIn(env, { email: 'admin@example.com', key: KEY });
  assert.equal(acc.status, 200);
  assert.deepEqual(acc.json.me.setup, { password: true, totp: false, totpRequired: true, recoveryAcked: true, profile: true });
  const g = await call(env, 'GET', '/v1/posts', { token: acc.json.token });
  assert.deepEqual([g.status, g.json], [403, { error: 'setup_required' }]);

  const o = await call(env, 'POST', `/v1/team/${owner.id}/reset`, { token: owner.token });
  assert.deepEqual([o.status, o.json], [403, { error: 'forbidden' }]);
  assert.equal((await call(env, 'POST', '/v1/team/9999/reset', { token: owner.token })).status, 404);
});

test('cms team: sessions of a user are listed without token hashes and can all be ended', async () => {
  const { env } = setup();
  const { owner, pub } = await team(env);
  await startSession(env, pub.id, 'Phone');
  let r = await call(env, 'GET', `/v1/team/${pub.id}/sessions`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.sessions.length, 2);
  for (const s of r.json.sessions) {
    assert.deepEqual(Object.keys(s).sort(), ['created_at', 'device', 'expires_at', 'id', 'seen_at']);
  }
  r = await call(env, 'DELETE', `/v1/team/${pub.id}/sessions`, { token: owner.token });
  assert.equal(r.status, 204);
  assert.equal(await sessionCount(env, pub.id), 0);
  const [a] = await audits(env, 'team.sessions_end');
  assert.deepEqual([a.target, JSON.parse(a.detail_json)], [`user:${pub.id}`, { count: 2 }]);
  assert.equal((await call(env, 'GET', '/v1/team/9999/sessions', { token: owner.token })).status, 404);
  assert.equal((await call(env, 'DELETE', '/v1/team/9999/sessions', { token: owner.token })).status, 404);
});

test('cms audit: newest first, pages with before, limit checked, detail parsed', async () => {
  const { env } = setup();
  const { owner } = await team(env);
  await env.DB.prepare('DELETE FROM audit').run();
  for (let i = 1; i <= 7; i++) await audit(env, owner.id, 'test.step', `t:${i}`, { i });
  let r = await call(env, 'GET', '/v1/audit?limit=3', { token: owner.token });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.items.map((x) => x.detail.i), [7, 6, 5]);
  assert.deepEqual(Object.keys(r.json.items[0]).sort(), ['action', 'actorId', 'actorName', 'at', 'detail', 'id', 'target']);
  assert.equal(r.json.items[0].actorName, 'Mclean Mbaga');
  assert.equal(r.json.next, r.json.items[2].id);
  r = await call(env, 'GET', `/v1/audit?limit=3&before=${r.json.next}`, { token: owner.token });
  assert.deepEqual(r.json.items.map((x) => x.detail.i), [4, 3, 2]);
  r = await call(env, 'GET', `/v1/audit?limit=3&before=${r.json.next}`, { token: owner.token });
  assert.deepEqual([r.json.items.map((x) => x.detail.i), r.json.next], [[1], null]);
  // default 50
  for (let i = 8; i <= 60; i++) await audit(env, null, 'test.step', null, { i });
  r = await call(env, 'GET', '/v1/audit', { token: owner.token });
  assert.equal(r.json.items.length, 50);
  assert.equal(r.json.items[0].detail.i, 60);
  assert.equal(r.json.items[0].actorId, null);
  assert.notEqual(r.json.next, null);
  r = await call(env, 'GET', '/v1/audit?limit=100', { token: owner.token });
  assert.deepEqual([r.json.items.length, r.json.next], [60, null]);
  for (const q of ['limit=101', 'limit=0', 'limit=abc', 'limit=2.5', 'before=x', 'before=-1', 'before=0']) {
    r = await call(env, 'GET', `/v1/audit?${q}`, { token: owner.token });
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], q);
  }
});

// ---------- round 1 ----------

const AUTHOR_MAIL = { name: 'Mail Writer', slug: 'mail-writer', role: 'Writer', email: 'mail@example.com', bio: 'z'.repeat(200) };

function setupAuthors() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', author: 'Mclean Mbaga', authors: [OWNER_AUTHOR, SITE_ONLY, AUTHOR_MAIL] })],
    ['data/search.json', '[]'],
  ]);
  return makeEnv({ GITHUB: new FakeGitHub({ files }), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
}

test('cms team: invite may use the name of an author without email, or of the author with the invited email; linksTo says so', async () => {
  const env = setupAuthors();
  const { owner } = await team(env);
  const inv = (body) => call(env, 'POST', '/v1/team/invite', { token: owner.token, body });
  // an author with another email: refused
  let r = await inv({ email: 'x@example.com', name: 'Mail Writer', role: 'publisher' });
  assert.deepEqual([r.status, r.json.fields], [422, { name: 'That name is taken.' }]);
  // the author with the invited email: allowed, linked by email
  r = await inv({ email: 'MAIL@example.com', name: 'mail  writer', role: 'publisher' });
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json).sort(), ['code', 'linksTo']);
  assert.equal(r.json.linksTo, 'mail-writer');
  // an author without email: allowed by name, linked
  r = await inv({ email: 'old@example.com', name: 'OLD writer', role: 'publisher' });
  assert.deepEqual([r.status, r.json.linksTo], [200, 'old-writer']);
  const acc = await acceptInvite(env, { email: 'old@example.com', code: r.json.code, key: KEY });
  assert.equal(acc.status, 200);
  // now a user holds that name
  r = await inv({ email: 'old2@example.com', name: 'Old Writer', role: 'publisher' });
  assert.deepEqual([r.status, r.json.fields], [422, { name: 'That name is taken.' }]);
  // an ordinary invite has no linksTo
  r = await inv({ email: 'plain@example.com', name: 'Plain Person', role: 'publisher' });
  assert.deepEqual([r.status, Object.keys(r.json)], [200, ['code']]);
});

test('cms team: an author without email already linked to a user is not offered again by name', async () => {
  const env = setupAuthors();
  const { owner, pub } = await team(env);
  await env.DB.prepare("UPDATE users SET author_slug = 'old-writer' WHERE id = ?").bind(pub.id).run();
  const r = await call(env, 'POST', '/v1/team/invite', { token: owner.token, body: { email: 'o@example.com', name: 'Old Writer', role: 'publisher' } });
  assert.deepEqual([r.status, r.json.fields], [422, { name: 'That name is taken.' }]);
});

test('cms team: reset clears the account lockout; a deactivated user cannot be reset', async () => {
  const { env } = setup();
  const { owner, admin, pub } = await team(env);
  await env.DB.prepare('INSERT OR REPLACE INTO login_fails (key, n, first_at, until, locks) VALUES (?, 5, ?, ?, 2)').bind('acct:admin@example.com', Date.now(), Date.now() + 3600000).run();
  await env.DB.prepare('INSERT OR REPLACE INTO login_fails (key, n, first_at) VALUES (?, 1, ?)').bind('acct:pub@example.com', Date.now()).run();
  let r = await call(env, 'POST', `/v1/team/${admin.id}/reset`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(await env.DB.prepare('SELECT 1 FROM login_fails WHERE key = ?').bind('acct:admin@example.com').first(), null);
  assert.notEqual(await env.DB.prepare('SELECT 1 FROM login_fails WHERE key = ?').bind('acct:pub@example.com').first(), null);

  await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } });
  const before = await row(env, pub.id);
  r = await call(env, 'POST', `/v1/team/${pub.id}/reset`, { token: owner.token });
  assert.deepEqual([r.status, r.json], [409, { error: 'inactive' }]);
  assert.equal((await row(env, pub.id)).pw_hash, before.pw_hash);
  assert.equal((await audits(env, 'team.reset')).length, 1);
});

test('cms team: the list says which accounts are locked (account lock running, or the OTP lock), and unlock clears it', async () => {
  const { env } = setup();
  const { owner, admin, pub } = await team(env);
  const now = Date.now();
  await env.DB.prepare('INSERT OR REPLACE INTO login_fails (key, n, first_at, until, locks) VALUES (?, 5, ?, ?, 1)').bind('acct:admin@example.com', now, now + 3600000).run();
  // a lock that has run out is not shown
  await env.DB.prepare('INSERT OR REPLACE INTO login_fails (key, n, first_at, until, locks) VALUES (?, 5, ?, ?, 1)').bind('acct:owner@example.com', now - 7200000, now - 1000).run();
  await env.DB.prepare('UPDATE users SET otp_fails = 100, otp_locked_at = ? WHERE id = ?').bind(now, pub.id).run();
  let r = await call(env, 'GET', '/v1/team', { token: owner.token });
  const locked = Object.fromEntries(r.json.map((u) => [u.id, u.locked]));
  assert.deepEqual([locked[owner.id], locked[admin.id], locked[pub.id]], [false, true, true]);

  r = await call(env, 'PATCH', `/v1/team/${admin.id}`, { token: owner.token, body: { role: 'publisher' } });
  assert.equal(r.status, 200);
  assert.equal(r.json.locked, true);

  for (const u of [admin, pub]) assert.equal((await call(env, 'POST', `/v1/team/${u.id}/unlock`, { token: owner.token })).status, 200);
  r = await call(env, 'GET', '/v1/team', { token: owner.token });
  assert.ok(r.json.every((u) => u.locked === false));
});

test('cms session: no session is made for a user without a password or an inactive user', async () => {
  const { env } = setup();
  const { pub } = await team(env);
  await env.DB.prepare('UPDATE users SET pw_hash = NULL WHERE id = ?').bind(pub.id).run();
  assert.equal(await startSession(env, pub.id, 'x'), null);
  await env.DB.prepare("UPDATE users SET pw_hash = 'h', active = 0 WHERE id = ?").bind(pub.id).run();
  assert.equal(await startSession(env, pub.id, 'x'), null);
  assert.equal(await startSession(env, 9999, 'x'), null);
  assert.equal(await sessionCount(env, pub.id), 1); // only the one from the invite
});

test('cms team: the owner ending their own sessions signs themselves out', async () => {
  const { env } = setup();
  const { owner } = await team(env);
  const r = await call(env, 'DELETE', `/v1/team/${owner.id}/sessions`, { token: owner.token });
  assert.equal(r.status, 204);
  const after = await call(env, 'GET', '/v1/team', { token: owner.token });
  assert.deepEqual([after.status, after.json], [401, { error: 'signed_out' }]);
});
