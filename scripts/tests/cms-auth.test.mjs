// CMS Worker (cms-worker/): salts, invites, the owner's first invite, accepting an invite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv, call } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { sha256Hex, hmacHex } from '../../cms-worker/src/crypto.js';
import { ownerInviteSql } from '../../cms-worker/scripts/owner-invite.mjs';

const KEY = Buffer.alloc(32, 7).toString('base64url'); // what the app derives with Argon2id (43 characters)
const B64URL16 = /^[A-Za-z0-9_-]{22}$/;
const KDF = { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 };
const SCRIPT = fileURLToPath(new URL('../../cms-worker/scripts/owner-invite.mjs', import.meta.url));

const user = (env, email) => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();

test('cms auth: salt for a known and an unknown email look alike; the unknown one is stable', async () => {
  const env = makeEnv();
  await createInvite(env, { email: 'Ana@Example.com', name: 'Ana', role: 'admin' });
  const known = await call(env, 'POST', '/v1/auth/salt', { body: { email: ' ana@example.COM ' } });
  assert.equal(known.status, 200);
  assert.deepEqual(Object.keys(known.json).sort(), ['kdf', 'salt']);
  assert.deepEqual(known.json.kdf, KDF);
  assert.match(known.json.salt, B64URL16);
  assert.equal(known.json.salt, (await user(env, 'ana@example.com')).salt);

  const a = await call(env, 'POST', '/v1/auth/salt', { body: { email: 'Nobody@Example.com' } });
  const b = await call(env, 'POST', '/v1/auth/salt', { body: { email: 'nobody@example.com' } });
  assert.equal(a.status, 200);
  assert.deepEqual(Object.keys(a.json).sort(), ['kdf', 'salt']);
  assert.deepEqual(a.json.kdf, KDF);
  assert.match(a.json.salt, B64URL16);
  assert.equal(a.json.salt, b.json.salt);
  const h = await hmacHex(env.PEPPER, 'salt:nobody@example.com');
  assert.equal(a.json.salt, Buffer.from(h.slice(0, 32), 'hex').toString('base64url'));
  assert.notEqual(a.json.salt, known.json.salt);

  for (const body of [{}, { email: 5 }, { email: null }]) {
    const r = await call(env, 'POST', '/v1/auth/salt', { body });
    assert.equal(r.status, 400);
    assert.deepEqual(r.json, { error: 'bad_request' });
  }
});

test('cms auth: invite code is 10 characters from the safe alphabet, stored only as SHA-256', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'pub@example.com', name: 'Pub', role: 'publisher' });
  assert.match(code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);
  const u = await user(env, 'pub@example.com');
  assert.equal(u.role, 'publisher');
  assert.equal(u.pw_hash, null);
  assert.match(u.salt, B64URL16);
  const inv = await env.DB.prepare('SELECT * FROM invites WHERE user_id = ?').bind(u.id).first();
  assert.equal(inv.code_hash, await sha256Hex(code));
  const week = 7 * 24 * 3600 * 1000;
  assert.ok(Math.abs(inv.expires_at - (Date.now() + week)) < 60000);
  // a second invite replaces the first, the user row is kept
  const code2 = await createInvite(env, { email: 'pub@example.com', name: 'Pub', role: 'publisher' });
  const all = await env.DB.prepare('SELECT * FROM invites').all();
  assert.equal(all.results.length, 1);
  assert.equal(all.results[0].code_hash, await sha256Hex(code2));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n, 1);
  await assert.rejects(createInvite(env, { email: 'x@example.com', name: 'X', role: 'boss' }));
});

test('cms auth: accept with the right code returns a token and me; sets pw_hash, deletes the invite, starts a session, audits', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'admin' });
  // the code may be typed in lower case with spaces
  const typed = code.toLowerCase().replace(/(.{5})/, '$1 ');
  const r = await call(env, 'POST', '/v1/setup/accept', { body: { email: 'ANA@example.com ', code: typed, key: KEY } });
  assert.equal(r.status, 200);
  assert.match(r.json.token, /^[A-Za-z0-9_-]{43}$/);
  const u = await user(env, 'ana@example.com');
  assert.deepEqual(r.json.me, {
    id: u.id, email: 'ana@example.com', name: 'Ana', role: 'admin',
    setup: { password: true, totp: false, totpRequired: true, profile: false },
    profile: null,
  });
  const text = JSON.stringify(r.json);
  for (const secret of [u.salt, u.pw_hash, KEY]) assert.ok(!text.includes(secret));
  assert.equal(u.pw_hash, await hmacHex(env.PEPPER, KEY));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites').first()).n, 0);
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE user_id = ?').bind(u.id).first();
  assert.equal(s.token_hash, await sha256Hex(r.json.token));
  assert.ok(Math.abs(s.expires_at - (s.created_at + 30 * 24 * 3600 * 1000)) < 5);
  const a = await env.DB.prepare("SELECT * FROM audit WHERE action = 'invite.accepted'").first();
  assert.equal(a.actor_id, u.id);
});

test('cms auth: reused, wrong, expired code and unknown email all get 400 invite_invalid', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  const bad = { error: 'invite_invalid' };
  const accept = (body) => call(env, 'POST', '/v1/setup/accept', { body: { email: 'ana@example.com', key: KEY, ...body } });

  let r = await accept({ code: 'ZZZZZZZZZZ' });
  assert.equal(r.status, 400); assert.deepEqual(r.json, bad);
  r = await accept({ code, email: 'ghost@example.com' });
  assert.equal(r.status, 400); assert.deepEqual(r.json, bad);
  r = await accept({ code });
  assert.equal(r.status, 200);
  r = await accept({ code });
  assert.equal(r.status, 400); assert.deepEqual(r.json, bad);

  const code2 = await createInvite(env, { email: 'old@example.com', name: 'Old', role: 'publisher' });
  await env.DB.prepare('UPDATE invites SET expires_at = ?').bind(Date.now() - 1).run();
  r = await accept({ email: 'old@example.com', code: code2 });
  assert.equal(r.status, 400); assert.deepEqual(r.json, bad);
  assert.equal((await user(env, 'old@example.com')).pw_hash, null);

  const code3 = await createInvite(env, { email: 'off@example.com', name: 'Off', role: 'publisher' });
  await env.DB.prepare("UPDATE users SET active = 0 WHERE email = 'off@example.com'").run();
  r = await accept({ email: 'off@example.com', code: code3 });
  assert.equal(r.status, 400); assert.deepEqual(r.json, bad);
});

test('cms auth: accept checks the body: field types and the key', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  for (const body of [{ email: 'ana@example.com', code }, { email: 1, code, key: KEY }, { email: 'ana@example.com', code: 5, key: KEY }]) {
    const r = await call(env, 'POST', '/v1/setup/accept', { body });
    assert.equal(r.status, 400); assert.deepEqual(r.json, { error: 'bad_request' });
  }
  for (const key of ['short', Buffer.alloc(31).toString('base64url'), Buffer.alloc(33).toString('base64url'), KEY.slice(0, 42) + '+', KEY + '=']) {
    const r = await call(env, 'POST', '/v1/setup/accept', { body: { email: 'ana@example.com', code, key } });
    assert.equal(r.status, 400); assert.deepEqual(r.json, { error: 'bad_key' });
  }
  // the invite is still usable after the refusals
  const ok = await call(env, 'POST', '/v1/setup/accept', { body: { email: 'ana@example.com', code, key: KEY } });
  assert.equal(ok.status, 200);
});

test('cms auth: owner-invite SQL run on the database creates exactly one owner, whose invite can be accepted', async () => {
  const env = makeEnv();
  const out = ownerInviteSql({ email: "O'Brien@Example.com", name: "Mclean O'Brien", now: 1_800_000_000_000 });
  assert.match(out.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}$/);
  assert.equal(out.sql.length, 2);
  for (const s of out.sql) env.DB.raw.exec(s);
  const owners = await env.DB.prepare("SELECT * FROM users WHERE role = 'owner'").all();
  assert.equal(owners.results.length, 1);
  assert.equal(owners.results[0].email, "o'brien@example.com");
  assert.equal(owners.results[0].name, "Mclean O'Brien");
  assert.match(owners.results[0].salt, B64URL16);
  // a second owner is refused by the database
  const again = ownerInviteSql({ email: 'second@example.com', name: 'Second', now: 1_800_000_000_000 });
  assert.throws(() => env.DB.raw.exec(again.sql[0]));
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").first()).n, 1);
  // the commands are printed for the owner to run
  for (const c of out.commands) assert.ok(c.startsWith('npx wrangler d1 execute mayobe-cms --remote --command "'));
  // accept through the API (the fixed `now` is in the future, so the invite is valid)
  const r = await call(env, 'POST', '/v1/setup/accept', { body: { email: "o'brien@example.com", code: out.code, key: KEY } });
  assert.equal(r.status, 200);
  assert.equal(r.json.me.role, 'owner');
  assert.deepEqual(r.json.me.setup, { password: true, totp: false, totpRequired: true, profile: false });
});

test('cms auth: owner-invite validates input and refuses another role', () => {
  assert.throws(() => ownerInviteSql({ email: 'not-an-email', name: 'Ana' }));
  assert.throws(() => ownerInviteSql({ email: `${'a'.repeat(250)}@x.co`, name: 'Ana' }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'A' }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'A'.repeat(61) }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'Ana\nDROP' }));
  let r = spawnSync(process.execPath, [SCRIPT, '--email', 'a@x.co', '--name', 'Ana', '--role', 'admin'], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  r = spawnSync(process.execPath, [SCRIPT, '--email', 'a@x.co', '--name', 'Ana Owner'], { encoding: 'utf8' });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{10}/);
  assert.match(r.stdout, /npx wrangler d1 execute mayobe-cms --remote --command "INSERT INTO users/);
});
