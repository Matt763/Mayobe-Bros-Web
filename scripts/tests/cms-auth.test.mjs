// CMS Worker (cms-worker/): salts, invites, the owner's first invite, accepting an invite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, acceptInvite, signIn, codeOf, DEVICE_ID, ageMail } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { sha256Hex, hmacHex, seal, totpCode, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { netKey } from '../../cms-worker/src/login.js';
import { anonKey } from '../../cms-worker/src/lockout.js';
import { ownerInviteSql, ownerResetSql, ownerUnlockSql } from '../../cms-worker/scripts/owner-invite.mjs';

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

test('cms auth: invitation key is 16 characters from the safe alphabet, stored only keyed with the PEPPER', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'pub@example.com', name: 'Pub', role: 'publisher' });
  assert.match(code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/);
  const u = await user(env, 'pub@example.com');
  assert.equal(u.role, 'publisher');
  assert.equal(u.pw_hash, null);
  assert.match(u.salt, B64URL16);
  const inv = await env.DB.prepare('SELECT * FROM invites WHERE user_id = ?').bind(u.id).first();
  assert.equal(inv.code_hash, await hmacHex(env.PEPPER, `inv:${code}`));
  assert.notEqual(inv.code_hash, await sha256Hex(code));
  const week = 7 * 24 * 3600 * 1000;
  assert.ok(Math.abs(inv.expires_at - (Date.now() + week)) < 60000);
  // a second invite replaces the first, the user row is kept
  const code2 = await createInvite(env, { email: 'pub@example.com', name: 'Pub', role: 'publisher' });
  const all = await env.DB.prepare('SELECT * FROM invites').all();
  assert.equal(all.results.length, 1);
  assert.equal(all.results[0].code_hash, await hmacHex(env.PEPPER, `inv:${code2}`));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n, 1);
  await assert.rejects(createInvite(env, { email: 'x@example.com', name: 'X', role: 'boss' }));
});

test('cms auth: accept with the right code returns a token and me; sets pw_hash, deletes the invite, starts a session, audits', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'admin' });
  // the code may be typed in lower case with spaces
  const typed = code.toLowerCase().replace(/(.{5})/, '$1 ');
  const r = await acceptInvite(env, { email: 'ANA@example.com ', code: typed, key: KEY });
  assert.equal(r.status, 200);
  assert.match(r.json.token, /^[A-Za-z0-9_-]{43}$/);
  const u = await user(env, 'ana@example.com');
  assert.deepEqual(r.json.me, {
    id: u.id, email: 'ana@example.com', username: null, name: 'Ana', role: 'admin',
    setup: { password: true, totp: false, totpRequired: true, recoveryAcked: true, profile: false },
    profile: null,
  });
  const text = JSON.stringify(r.json);
  for (const secret of [u.salt, u.pw_hash, KEY]) assert.ok(!text.includes(secret));
  assert.equal(u.pw_hash, await hmacHex(env.PEPPER, KEY));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites').first()).n, 0);
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE user_id = ?').bind(u.id).first();
  assert.equal(s.token_hash, await sha256Hex(r.json.token));
  // the session ends 24 hours after this full sign-in (invite + email OTP)
  assert.equal(s.full_at, s.created_at);
  assert.equal(s.expires_at - s.full_at, 24 * 3600 * 1000);
  assert.equal(r.json.fullUntil, s.expires_at);
  const a = await env.DB.prepare("SELECT * FROM audit WHERE action = 'invite.accepted'").first();
  assert.equal(a.actor_id, u.id);
});

test('cms auth: reused, wrong, expired code and unknown email all get 400 invite_invalid', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  const bad = { error: 'invite_invalid' };
  const accept = (body) => acceptInvite(env, { email: 'ana@example.com', key: KEY, ...body });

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
    const r = await acceptInvite(env, body);
    assert.equal(r.status, 400); assert.deepEqual(r.json, { error: 'bad_request' });
  }
  for (const key of ['short', Buffer.alloc(31).toString('base64url'), Buffer.alloc(33).toString('base64url'), KEY.slice(0, 42) + '+', KEY + '=']) {
    const r = await acceptInvite(env, { email: 'ana@example.com', code, key });
    assert.equal(r.status, 400); assert.deepEqual(r.json, { error: 'bad_key' });
  }
  // the invite is still usable after the refusals
  const ok = await acceptInvite(env, { email: 'ana@example.com', code, key: KEY });
  assert.equal(ok.status, 200);
});

test('cms auth: owner-invite SQL run on the database creates exactly one owner, whose invite can be accepted', async () => {
  const env = makeEnv();
  const out = ownerInviteSql({ email: "O'Brien@Example.com", name: "Mclean O'Brien", pepper: env.PEPPER, now: 1_800_000_000_000 });
  assert.match(out.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/);
  // the invitation key is stored keyed, the same way the Worker checks it
  assert.ok(out.sql[1].includes(await hmacHex(env.PEPPER, `inv:${out.code}`)));
  assert.ok(!out.sql[1].includes(await sha256Hex(out.code)));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'Ana' }), /CMS_PEPPER/);
  assert.equal(out.sql.length, 2);
  for (const s of out.sql) env.DB.raw.exec(s);
  const owners = await env.DB.prepare("SELECT * FROM users WHERE role = 'owner'").all();
  assert.equal(owners.results.length, 1);
  assert.equal(owners.results[0].email, "o'brien@example.com");
  assert.equal(owners.results[0].name, "Mclean O'Brien");
  assert.match(owners.results[0].salt, B64URL16);
  // a second owner is refused by the database
  const again = ownerInviteSql({ email: 'second@example.com', name: 'Second', pepper: env.PEPPER, now: 1_800_000_000_000 });
  assert.throws(() => env.DB.raw.exec(again.sql[0]));
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").first()).n, 1);
  // the commands are printed for the owner to run
  for (const c of out.commands) assert.ok(c.startsWith('npx wrangler d1 execute mayobe-cms --remote --command "'));
  // accept through the API (the fixed `now` is in the future, so the invite is valid)
  const r = await acceptInvite(env, { email: "o'brien@example.com", code: out.code, key: KEY });
  assert.equal(r.status, 200);
  assert.equal(r.json.me.role, 'owner');
  assert.deepEqual(r.json.me.setup, { password: true, totp: false, totpRequired: true, recoveryAcked: true, profile: false });
});

test('cms auth: owner-invite validates input and refuses another role', () => {
  const pepper = 'test-pepper-0123456789abcdef0123456789abcdef';
  assert.throws(() => ownerInviteSql({ email: 'not-an-email', name: 'Ana', pepper }));
  assert.throws(() => ownerInviteSql({ email: `${'a'.repeat(250)}@x.co`, name: 'Ana', pepper }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'A', pepper }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'A'.repeat(61), pepper }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'Ana\nDROP', pepper }));
  assert.throws(() => ownerInviteSql({ email: 'a@x.co', name: 'Ana', pepper: 'short' }), /CMS_PEPPER/);
  const env = { ...process.env, CMS_PEPPER: pepper };
  let r = spawnSync(process.execPath, [SCRIPT, '--email', 'a@x.co', '--name', 'Ana', '--role', 'admin'], { encoding: 'utf8', env });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  // without CMS_PEPPER nothing is printed
  const bare = { ...process.env };
  delete bare.CMS_PEPPER;
  r = spawnSync(process.execPath, [SCRIPT, '--email', 'a@x.co', '--name', 'Ana Owner'], { encoding: 'utf8', env: bare });
  assert.equal(r.status, 1);
  assert.equal(r.stdout, '');
  r = spawnSync(process.execPath, [SCRIPT, '--email', 'a@x.co', '--name', 'Ana Owner'], { encoding: 'utf8', env });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}/);
  assert.match(r.stdout, /npx wrangler d1 execute mayobe-cms --remote --command "INSERT INTO users/);
  assert.doesNotMatch(r.stdout, /\bcodes?\b/i);
  assert.ok(!r.stdout.includes(pepper));
});

test('cms auth: two accepts of the same code at once: exactly one wins', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  const first = await call(env, 'POST', '/v1/setup/accept', { body: { email: 'ana@example.com', code, key: KEY, deviceId: DEVICE_ID } });
  assert.equal(first.json.error, 'otp_needed');
  assert.equal(first.json.stage, 'email');
  const body = { email: 'ana@example.com', code, key: KEY, deviceId: DEVICE_ID, challenge: first.json.challenge, emailOtp: codeOf(env.MAILBOX.sent[0]) };
  const rs = await Promise.all([1, 2].map(() => call(env, 'POST', '/v1/setup/accept', { body })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 401]);
  assert.deepEqual(rs.find((r) => r.status === 401).json, { error: 'email_otp_expired' }); // the OTP was used by the other
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 1);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE action = 'invite.accepted'").first()).n, 1);
});

test('cms auth: createInvite never takes over an existing account', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  assert.equal((await acceptInvite(env, { email: 'ana@example.com', code, key: KEY })).status, 200);
  const before = await user(env, 'ana@example.com');
  // a user with a password is refused
  await assert.rejects(createInvite(env, { email: 'ANA@example.com', name: 'Ana', role: 'publisher' }), (e) => e.code === 'user_exists');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites').first()).n, 0);
  // a pending user may be re-invited with the same name and role only
  await createInvite(env, { email: 'bo@example.com', name: 'Bo', role: 'publisher' });
  await assert.rejects(createInvite(env, { email: 'bo@example.com', name: 'Bo', role: 'admin' }), (e) => e.code === 'user_exists');
  await assert.rejects(createInvite(env, { email: 'bo@example.com', name: 'Someone Else', role: 'publisher' }), (e) => e.code === 'user_exists');
  const again = await createInvite(env, { email: 'bo@example.com', name: ' Bo ', role: 'publisher' });
  assert.match(again, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/);
  assert.equal((await user(env, 'bo@example.com')).role, 'publisher');
  assert.deepEqual(await user(env, 'ana@example.com'), before);
});

test('cms auth: an invite for a user who already has a password is invite_invalid', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  assert.equal((await acceptInvite(env, { email: 'ana@example.com', code, key: KEY })).status, 200);
  const u = await user(env, 'ana@example.com');
  const code2 = 'ABCDEFGHJKMNPQRS';
  await env.DB.prepare('INSERT INTO invites (user_id, code_hash, expires_at) VALUES (?, ?, ?)').bind(u.id, await hmacHex(env.PEPPER, `inv:${code2}`), Date.now() + 3600000).run();
  const other = Buffer.alloc(32, 9).toString('base64url');
  const r = await acceptInvite(env, { email: 'ana@example.com', code: code2, key: other });
  assert.equal(r.status, 400);
  assert.deepEqual(r.json, { error: 'invite_invalid' });
  assert.equal((await user(env, 'ana@example.com')).pw_hash, u.pw_hash);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 1);
});

test('cms auth: owner-invite SQL run again after the owner set a password adds no invite', async () => {
  const env = makeEnv();
  const now = Date.now();
  const out = ownerInviteSql({ email: 'own@example.com', name: 'Owner', pepper: env.PEPPER, now });
  for (const s of out.sql) env.DB.raw.exec(s);
  assert.equal((await acceptInvite(env, { email: 'own@example.com', code: out.code, key: KEY })).status, 200);
  const again = ownerInviteSql({ email: 'own@example.com', name: 'Owner', pepper: env.PEPPER, now });
  assert.throws(() => env.DB.raw.exec(again.sql[0])); // the user exists
  env.DB.raw.exec(again.sql[1]); // runs, but inserts nothing
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites').first()).n, 0);
  const help = spawnSync(process.execPath, [SCRIPT, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /the first owner/);
  assert.match(help.stdout, /--reset/);
});

test('cms auth: owner-invite --reset gives the locked-out owner a new invitation and clears the lock; --unlock clears only the lock', async () => {
  const env = makeEnv();
  const out = ownerInviteSql({ email: 'own@example.com', name: 'Owner', pepper: env.PEPPER });
  for (const s of out.sql) env.DB.raw.exec(s);
  const acc = await acceptInvite(env, { email: 'own@example.com', code: out.code, key: KEY });
  assert.equal(acc.status, 200);
  const id = acc.json.me.id;
  await withTotp(env, id);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, 'x').run();
  // the owner is locked out
  for (let i = 0; i < 10; i++) await call(env, 'POST', '/v1/auth/login', { body: { email: 'own@example.com', key: KEY2, deviceId: DEVICE_ID }, ip: `198.51.100.${i}` });
  assert.ok((await fails(env, 'acct:own@example.com')).until > Date.now());
  // and locked after 100 wrong OTPs in a row
  await env.DB.prepare('UPDATE users SET otp_fails = 100, otp_locked_at = ? WHERE id = ?').bind(Date.now(), id).run();
  // --unlock: the account lock and the OTP lock, nothing else
  const un = ownerUnlockSql({ email: 'OWN@example.com' });
  assert.deepEqual(un.sql, ["DELETE FROM login_fails WHERE key = 'acct:own@example.com';",
    "UPDATE users SET otp_fails = 0, otp_locked_at = NULL WHERE email = 'own@example.com' AND role = 'owner';"]);
  // --reset: run every statement
  const reset = ownerResetSql({ email: 'own@example.com', pepper: env.PEPPER });
  assert.match(reset.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/);
  for (const c of reset.commands) assert.ok(c.startsWith('npx wrangler d1 execute mayobe-cms --remote --command "'));
  for (const s of reset.sql) env.DB.raw.exec(s);
  const u = await user(env, 'own@example.com');
  assert.deepEqual([u.pw_hash, u.totp_on, u.totp_enc, u.otp_fails, u.otp_locked_at], [null, 0, null, 0, null]);
  assert.equal(await fails(env, 'acct:own@example.com'), null);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE removed_at IS NULL').first()).n, 0);
  assert.equal((await call(env, 'GET', '/v1/me', { token: acc.json.token })).status, 401);
  // the new invitation works (with the email OTP, the device was forgotten)
  const again = await acceptInvite(env, { email: 'own@example.com', code: reset.code, key: KEY2 });
  assert.equal(again.status, 200, JSON.stringify(again.json));
  assert.equal(again.json.me.role, 'owner');
  // a member's address changes nothing
  await createInvite(env, { email: 'pub@example.com', name: 'Pub', role: 'publisher' });
  for (const s of ownerResetSql({ email: 'pub@example.com', pepper: env.PEPPER }).sql) env.DB.raw.exec(s);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites').first()).n, 1);
  // the script prints them
  const r = spawnSync(process.execPath, [SCRIPT, '--email', 'own@example.com', '--reset'], { encoding: 'utf8', env: { ...process.env, CMS_PEPPER: env.PEPPER } });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /Invitation key \(shown once, valid 7 days\): [23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}/);
  assert.match(r.stdout, /DELETE FROM login_fails WHERE key = 'acct:own@example.com'/);
  const r2 = spawnSync(process.execPath, [SCRIPT, '--email', 'own@example.com', '--unlock'], { encoding: 'utf8', env: { ...process.env, CMS_PEPPER: '' } });
  assert.equal(r2.status, 0);
  assert.doesNotMatch(r2.stdout, /Invitation key/);
});

test('cms auth: the salt route does the fake-salt work for known emails too', async () => {
  const env = makeEnv();
  await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  let reads = 0;
  const spy = makeEnv({ DB: env.DB });
  const pepper = spy.PEPPER;
  Object.defineProperty(spy, 'PEPPER', { get() { reads++; return pepper; } });
  await call(spy, 'POST', '/v1/auth/salt', { body: { email: 'ana@example.com' } });
  const known = reads;
  reads = 0;
  await call(spy, 'POST', '/v1/auth/salt', { body: { email: 'nobody@example.com' } });
  assert.ok(known >= 1);
  assert.equal(known, reads);
});

// ---------- Task 4: sign in, lockout, sessions, the setup gate ----------

const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY_MS = 24 * HOUR;

// A user who accepted an invite (password set). Returns { id, token }.
async function member(env, email = 'ana@example.com', role = 'publisher', ip = '198.51.100.1') {
  const code = await createInvite(env, { email, name: 'Ana', role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip });
  assert.equal(r.status, 200);
  return { id: r.json.me.id, token: r.json.token };
}
const login = (env, body, ip = '203.0.113.7') => signIn(env, body, { ip });
const setProfile = (env, id) => env.DB.prepare(`UPDATE users SET profile_json = '{"name":"Ana","slug":"ana","roleLine":"Writer","bio":"Writer"}' WHERE id = ?`).bind(id).run();
const fails = (env, key) => env.DB.prepare('SELECT * FROM login_fails WHERE key = ?').bind(key).first();
const unlockAll = (env) => env.DB.prepare('UPDATE login_fails SET until = ?').bind(Date.now() - 1).run();
async function withTotp(env, id) {
  const secret = newTotpSecret();
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1 WHERE id = ?').bind(await seal(secret, env.TOTP_KEY), id).run();
  return secret;
}

test('cms login: the right key returns a token and me, starts a session, audits', async () => {
  const env = makeEnv();
  const { id } = await member(env);
  const r = await login(env, { email: ' ANA@example.com', key: KEY, deviceName: '  Laptop  ' });
  assert.equal(r.status, 200);
  assert.match(r.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(r.json.me.id, id);
  assert.equal(r.json.me.setup.password, true);
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(await sha256Hex(r.json.token)).first();
  assert.equal(s.user_id, id);
  assert.equal(s.device, 'Laptop');
  assert.equal(s.expires_at - s.created_at, DAY_MS);
  assert.equal(r.json.fullUntil, s.expires_at);
  const a = await env.DB.prepare(`SELECT * FROM audit WHERE action = 'auth.login'`).first();
  assert.equal(a.actor_id, id);
  // bad bodies (sent as they are; two OTPs at once too)
  for (const body of [{}, { email: 'ana@example.com' }, { email: 1, key: KEY }, { email: 'ana@example.com', key: KEY, deviceName: 5 },
    { email: 'ana@example.com', key: KEY, deviceName: 'x'.repeat(81) },
    { email: 'ana@example.com', key: KEY, challenge: 'A'.repeat(22), totp: 123456 },
    { email: 'ana@example.com', key: KEY, challenge: 'A'.repeat(22), totp: '123456', backup: 'ABCD' }]) {
    const b = await call(env, 'POST', '/v1/auth/login', { body: { deviceId: DEVICE_ID, ...body } });
    assert.equal(b.status, 400, JSON.stringify(body));
  }
});

test('cms login: 10 wrong keys lock the account; the 11th, even right, is 429 with 900 s, the next lock 1800 s, capped at 3600 s', async () => {
  const env = makeEnv();
  await member(env);
  for (let i = 0; i < 10; i++) {
    const r = await login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 1}`); // other networks: only the account counts
    assert.equal(r.status, 401);
    assert.deepEqual(r.json, { error: 'sign_in_failed' });
  }
  let r = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.99');
  assert.equal(r.status, 429);
  assert.deepEqual(r.json, { error: 'locked', retryAfter: 900 });
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'auth.locked'`).first()).n, 1);
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'auth.login_failed'`).first()).n, 10);
  await unlockAll(env);
  for (let i = 0; i < 10; i++) assert.equal((await login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 10}`)).status, 401);
  r = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.98');
  assert.deepEqual([r.status, r.json], [429, { error: 'locked', retryAfter: 1800 }]);
  // the wait is capped at 1 hour
  await env.DB.prepare(`UPDATE login_fails SET locks = 20, until = ? WHERE key = 'acct:ana@example.com'`).bind(Date.now() - 1).run();
  for (let i = 0; i < 10; i++) await login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 30}`);
  r = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.96');
  assert.deepEqual(r.json, { error: 'locked', retryAfter: 3600 });
  // the lock lifts, the full sign-in clears the count AND the doubling
  await unlockAll(env);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.97')).status, 200);
  const f = await fails(env, 'acct:ana@example.com');
  assert.deepEqual([f.n, f.until, f.locks], [0, null, 0]);
  // a network still locks after 5 and doubles up to 24 hours
  await env.DB.prepare(`INSERT INTO login_fails (key, n, first_at, until, locks) VALUES ('net:192.0.2.200', 0, ?, NULL, 20)`).bind(Date.now()).run();
  for (let i = 0; i < 5; i++) await login(env, { email: `n${i}@example.com`, key: KEY2 }, '192.0.2.200');
  r = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.200');
  assert.deepEqual(r.json, { error: 'locked', retryAfter: 86400 });
});

test('cms login: a lock older than a day is forgotten; 15 minutes without a lock resets the count', async () => {
  const env = makeEnv();
  await member(env);
  for (let i = 0; i < 9; i++) await login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 1}`);
  await env.DB.prepare(`UPDATE login_fails SET first_at = ? WHERE key = 'acct:ana@example.com'`).bind(Date.now() - 16 * MIN).run();
  await login(env, { email: 'ana@example.com', key: KEY2 }, '192.0.2.50');
  assert.equal((await fails(env, 'acct:ana@example.com')).n, 1);
  await env.DB.prepare(`UPDATE login_fails SET locks = 3, until = ?, first_at = ? WHERE key = 'acct:ana@example.com'`)
    .bind(Date.now() - 25 * HOUR, Date.now() - 26 * HOUR).run();
  for (let i = 0; i < 10; i++) await login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 60}`);
  const r = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.80');
  assert.deepEqual(r.json, { error: 'locked', retryAfter: 900 });
});

test('cms login: lockout by network across two emails; IPv6 counts per /64', async () => {
  const env = makeEnv();
  await member(env, 'ana@example.com');
  await member(env, 'ben@example.com');
  for (let i = 0; i < 3; i++) await login(env, { email: 'ana@example.com', key: KEY2 }, '203.0.113.50');
  for (let i = 0; i < 2; i++) await login(env, { email: 'ben@example.com', key: KEY2 }, '203.0.113.50');
  let r = await login(env, { email: 'ben@example.com', key: KEY }, '203.0.113.50');
  assert.deepEqual([r.status, r.json], [429, { error: 'locked', retryAfter: 900 }]);
  // the account itself is not locked: another network signs in
  assert.equal((await login(env, { email: 'ben@example.com', key: KEY }, '203.0.113.51')).status, 200);

  assert.equal(netKey('2001:db8:1:2:aaaa::1'), netKey('2001:0db8:0001:0002:ffff:1:2:3'));
  assert.notEqual(netKey('2001:db8:1:2::1'), netKey('2001:db8:1:3::1'));
  assert.equal(netKey('2001:db8::1'), 'net:2001:db8:0:0::/64');
  assert.equal(netKey('::ffff:192.0.2.1'), 'net:192.0.2.1');
  assert.equal(netKey('192.0.2.1'), 'net:192.0.2.1');
  assert.equal(netKey(null), 'net:unknown');
  for (let i = 0; i < 5; i++) await login(env, { email: `x${i}@example.com`, key: KEY2 }, `2001:db8:5:6::${i + 1}`);
  r = await login(env, { email: 'ana@example.com', key: KEY }, '2001:db8:5:6:ffff::9');
  assert.equal(r.status, 429);
});

test('cms login: unknown email and wrong key get the same answer', async () => {
  const env = makeEnv();
  await member(env);
  const a = await login(env, { email: 'nobody@example.com', key: KEY }, '192.0.2.1');
  const b = await login(env, { email: 'ana@example.com', key: KEY2 }, '192.0.2.2');
  assert.deepEqual([a.status, a.json], [b.status, b.json]);
  assert.deepEqual(a.json, { error: 'sign_in_failed' });
  assert.equal((await fails(env, await anonKey(env, 'nobody@example.com'))).n, 1); // unknown names lock too (keyed by a hash of the name as typed)
  // inactive user and a user with no password yet fail the same way
  await env.DB.prepare(`UPDATE users SET active = 0 WHERE email = 'ana@example.com'`).run();
  assert.deepEqual((await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.3')).json, { error: 'sign_in_failed' });
  await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
  assert.deepEqual((await login(env, { email: 'new@example.com', key: KEY }, '192.0.2.4')).json, { error: 'sign_in_failed' });
});

test('cms login: TOTP on: otp_needed counts nothing; an authenticator OTP works once; a backup OTP works once', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'ana@example.com', 'admin');
  const secret = await withTotp(env, id);
  let r = await login(env, { email: 'ana@example.com', key: KEY }); // no authenticator OTP yet
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'otp_needed');
  assert.equal(r.json.stage, 'totp');
  assert.deepEqual(r.json.need, { totp: true, email: false }); // the device accepted the invite with an email OTP
  assert.equal((await fails(env, 'acct:ana@example.com'))?.n ?? 0, 0); // the reserved tries are given back
  assert.equal((await fails(env, 'net:203.0.113.7'))?.n ?? 0, 0);
  r = await login(env, { email: 'ana@example.com', key: KEY2, totp: '000000' });
  assert.deepEqual(r.json, { error: 'sign_in_failed' });
  const code = await totpCode(secret, Date.now() / 1000);
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: code });
  assert.equal(r.status, 200);
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: code }); // replay
  assert.deepEqual([r.status, r.json], [401, { error: 'totp_used' }]);
  const wrong = code === '123456' ? '654321' : '123456';
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: wrong });
  assert.deepEqual([r.status, r.json], [401, { error: 'totp_wrong' }]);

  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await hmacHex(env.PEPPER, `rk:${id}:ABCDE23456789`)).run();
  r = await login(env, { email: 'ana@example.com', key: KEY, backup: 'abcd-e2345-6789' });
  assert.equal(r.status, 200);
  assert.ok((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ?').bind(id).first()).used_at > 0);
  r = await login(env, { email: 'ana@example.com', key: KEY, backup: 'ABCDE 23456789' });
  assert.deepEqual([r.status, r.json], [401, { error: 'backup_wrong' }]);

  // TOTP on but no secret stored: fails closed and counts
  await env.DB.prepare('UPDATE login_fails SET n = 0').run();
  await env.DB.prepare('UPDATE users SET totp_enc = NULL WHERE id = ?').bind(id).run();
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: await totpCode(secret, Date.now() / 1000 + 30) });
  assert.deepEqual(r.json, { error: 'sign_in_failed' });
  assert.equal((await fails(env, 'acct:ana@example.com')).n, 1);
});

test('cms sessions: missing or unknown token is signed_out; idle 1 h is locked; 24 h after the full sign-in is session_ended', async () => {
  const env = makeEnv();
  const { id, token } = await member(env);
  assert.deepEqual((await call(env, 'GET', '/v1/me')).json, { error: 'signed_out' });
  assert.equal((await call(env, 'GET', '/v1/me')).status, 401);
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token: 'A'.repeat(43) })).json, { error: 'signed_out' });
  const me = await call(env, 'GET', '/v1/me', { token });
  assert.equal(me.status, 200);
  assert.equal(me.json.id, id);

  const hash = await sha256Hex(token);
  // 59 minutes idle still works; over an hour is locked (the session is kept)
  await env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').bind(Date.now() - 59 * MIN, hash).run();
  assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200);
  await env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').bind(Date.now() - HOUR - 1000, hash).run();
  let r = await call(env, 'GET', '/v1/me', { token });
  assert.deepEqual([r.status, r.json], [401, { error: 'locked' }]);
  assert.notEqual(await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(hash).first(), null);

  const t2 = (await login(env, { email: 'ana@example.com', key: KEY })).json.token;
  const h2 = await sha256Hex(t2);
  await env.DB.prepare('UPDATE sessions SET created_at = ?, full_at = ?, expires_at = ? WHERE token_hash = ?').bind(Date.now() - DAY_MS - 1000, Date.now() - DAY_MS - 1000, Date.now() - 1000, h2).run();
  r = await call(env, 'GET', '/v1/me', { token: t2 });
  assert.deepEqual([r.status, r.json], [401, { error: 'session_ended', reason: 'daily' }]);
  assert.equal(await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(h2).first(), null);

  // an inactive user is signed out everywhere
  const t3 = (await login(env, { email: 'ana@example.com', key: KEY })).json.token;
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(id).run();
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token: t3 })).json, { error: 'account_off' });
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(id).first()).n, 0);
});

test('cms gate: until setup is done every other route is 403 setup_required; /v1/me works', async () => {
  const env = makeEnv();
  const pub = await member(env, 'pub@example.com', 'publisher');
  let r = await call(env, 'GET', '/v1/posts', { token: pub.token });
  assert.deepEqual([r.status, r.json], [403, { error: 'setup_required' }]);
  assert.equal((await call(env, 'GET', '/v1/me', { token: pub.token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/me/sessions', { token: pub.token })).status, 200);
  await setProfile(env, pub.id);
  r = await call(env, 'GET', '/v1/drafts/no-such-draft', { token: pub.token });
  assert.deepEqual([r.status, r.json], [403, { error: 'setup_required' }]); // a publisher needs TOTP too (2026-12-09)
  await withTotp(env, pub.id);
  r = await call(env, 'GET', '/v1/drafts/no-such-draft', { token: pub.token });
  assert.deepEqual([r.status, r.json], [404, { error: 'not_found' }]); // past the gate

  const adm = await member(env, 'adm@example.com', 'admin');
  await setProfile(env, adm.id);
  assert.deepEqual((await call(env, 'GET', '/v1/posts', { token: adm.token })).json, { error: 'setup_required' }); // admin needs TOTP
  await withTotp(env, adm.id);
  assert.equal((await call(env, 'GET', '/v1/drafts/no-such-draft', { token: adm.token })).status, 404);
});

test('cms sessions: seen_at is written at most every 5 minutes', async () => {
  const env = makeEnv();
  const { token } = await member(env);
  let writes = 0;
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    const s = prepare(sql);
    if (!/^\s*(UPDATE|INSERT|DELETE)/i.test(sql)) return s;
    const wrap = (st) => ({
      ...st,
      bind: (...a) => wrap(st.bind(...a)),
      run: async () => { writes++; return st.run(); },
      first: async () => { writes++; return st.first(); },
      all: async () => { writes++; return st.all(); },
    });
    return wrap(s);
  };
  const batch = env.DB.batch;
  env.DB.batch = async (list) => { writes += list.length; return batch(list); };
  for (let i = 0; i < 3; i++) assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200);
  assert.equal(writes, 0);
  const hash = await sha256Hex(token);
  const old = Date.now() - 6 * MIN;
  await prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').bind(old, hash).run();
  assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200);
  assert.equal(writes, 2); // seen_at and the device's last use, one batch
  assert.ok((await prepare('SELECT seen_at FROM sessions WHERE token_hash = ?').bind(hash).first()).seen_at > old);
  assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200);
  assert.equal(writes, 2);
});

test('cms sessions: list own sessions without hashes; delete only own; logout', async () => {
  const env = makeEnv();
  const ana = await member(env, 'ana@example.com');
  const ben = await member(env, 'ben@example.com');
  const t2 = (await login(env, { email: 'ana@example.com', key: KEY, deviceName: 'Phone' })).json.token;
  const r = await call(env, 'GET', '/v1/me/sessions', { token: t2 });
  assert.equal(r.status, 200);
  assert.equal(r.json.sessions.length, 2);
  for (const s of r.json.sessions) assert.deepEqual(Object.keys(s).sort(), ['created_at', 'current', 'device', 'id', 'seen_at']);
  assert.ok(!JSON.stringify(r.json).includes(await sha256Hex(t2)));
  const cur = r.json.sessions.find((s) => s.current);
  assert.equal(cur.device, 'Phone');
  const other = r.json.sessions.find((s) => !s.current);
  const benSess = (await call(env, 'GET', '/v1/me/sessions', { token: ben.token })).json.sessions[0];
  const d = await call(env, 'DELETE', `/v1/me/sessions/${benSess.id}`, { token: t2 });
  assert.deepEqual([d.status, d.json], [404, { error: 'not_found' }]);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ben.token })).status, 200);
  assert.equal((await call(env, 'DELETE', `/v1/me/sessions/${other.id}`, { token: t2 })).status, 204);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).status, 401);

  assert.equal((await call(env, 'POST', '/v1/auth/logout', { token: t2 })).status, 204);
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token: t2 })).json, { error: 'signed_out' });
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'auth.logout'`).first()).n, 1);
  assert.equal((await call(env, 'POST', '/v1/auth/logout')).status, 401);
});

test('cms unlock: right key 200, wrong key 401 unlock_failed with its own count (not the account lockout)', async () => {
  const env = makeEnv();
  const { token } = await member(env);
  const ok = await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: KEY } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.fullUntil, (await env.DB.prepare('SELECT expires_at FROM sessions').first()).expires_at);
  const r = await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: KEY2 } });
  assert.deepEqual([r.status, r.json], [401, { error: 'unlock_failed', left: 4 }]);
  assert.equal((await fails(env, 'acct:ana@example.com'))?.n ?? 0, 0);
  assert.equal((await call(env, 'POST', '/v1/auth/unlock', { body: { key: KEY } })).status, 401);
  assert.equal((await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: 'short' } })).status, 400);
});

test('cms password: wrong current key 401 and counts; right one changes it and ends every other session', async () => {
  const env = makeEnv();
  const { id, token } = await member(env);
  const t2 = (await login(env, { email: 'ana@example.com', key: KEY })).json.token;
  let r = await call(env, 'POST', '/v1/me/password', { token, body: { key: KEY2, newKey: KEY2 } });
  assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await fails(env, 'acct:ana@example.com')).n, 1);
  assert.equal((await call(env, 'POST', '/v1/me/password', { token, body: { key: KEY, newKey: 'short' } })).status, 400);
  r = await call(env, 'POST', '/v1/me/password', { token, body: { key: KEY, newKey: KEY2 } });
  assert.equal(r.status, 204);
  assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token: t2 })).status, 401);
  assert.equal((await env.DB.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(id).first()).pw_hash, await hmacHex(env.PEPPER, KEY2));
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'auth.password_changed'`).first()).n, 1);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY })).status, 401);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY2 })).status, 200);
});

// ---------- Task 4 fix round 1: parallel tries, email length, unlock ends the session ----------

const tally = (rs) => rs.reduce((t, r) => { t[`${r.status}:${r.json?.error}`] = (t[`${r.status}:${r.json?.error}`] || 0) + 1; return t; }, {});

test('cms lockout: 20 parallel wrong keys for one account from 20 networks: at most 10 are checked, the rest 429', async () => {
  const env = makeEnv();
  await member(env);
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 1}`)));
  const t = tally(rs);
  assert.equal(t['401:sign_in_failed'], 10, JSON.stringify(t));
  assert.equal(t['429:locked'], 10, JSON.stringify(t));
  for (const r of rs) if (r.status === 429) assert.ok(r.json.retryAfter >= 1 && r.json.retryAfter <= 900);
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'auth.locked'`).first()).n, 1);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.200')).status, 429);
});

test('cms lockout: 20 parallel right keys with wrong authenticator OTPs: at most 10 are checked', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'ana@example.com', 'admin');
  const secret = await withTotp(env, id);
  const now = Date.now() / 1000;
  const good = new Set([await totpCode(secret, now - 30), await totpCode(secret, now), await totpCode(secret, now + 30)]);
  let wrong = 100000;
  while (good.has(String(wrong))) wrong++;
  // one challenge per network (a challenge also ends after 5 wrong tries of its own)
  const bodies = [];
  for (let i = 0; i < 20; i++) {
    const deviceId = Buffer.alloc(32, 40 + i).toString('base64url');
    const first = await call(env, 'POST', '/v1/auth/login', { body: { email: 'ana@example.com', key: KEY, deviceId }, ip: `192.0.2.${i + 1}` });
    assert.equal(first.json.stage, 'totp');
    bodies.push({ email: 'ana@example.com', key: KEY, deviceId, challenge: first.json.challenge, totp: String(wrong) });
  }
  const rs = await Promise.all(bodies.map((body, i) => call(env, 'POST', '/v1/auth/login', { body, ip: `192.0.2.${i + 1}` })));
  const t = tally(rs);
  assert.equal(t['401:totp_wrong'], 10, JSON.stringify(t));
  assert.equal(t['429:locked'], 10, JSON.stringify(t));
  assert.equal(env.MAILBOX.sent.filter((m) => codeOf(m)).length, 1); // only the invite's email OTP: nothing was emailed
});

test('cms lockout: 20 parallel wrong keys from one network across 20 emails: at most 5 are checked', async () => {
  const env = makeEnv();
  await member(env);
  const rs = await Promise.all(Array.from({ length: 20 }, (_, i) => login(env, { email: `u${i}@example.com`, key: KEY2 }, '198.51.100.77')));
  const t = tally(rs);
  assert.equal(t['401:sign_in_failed'], 5, JSON.stringify(t));
  assert.equal(t['429:locked'], 15, JSON.stringify(t));
  // refused tries are given back to the accounts: none of the 15 refused emails is counted
  const counted = (await env.DB.prepare(`SELECT COUNT(*) AS n FROM login_fails WHERE (key LIKE 'acct:%' OR key LIKE 'anon:%') AND n > 0`).first()).n;
  assert.equal(counted, 5);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, '198.51.100.77')).status, 429);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, '198.51.100.78')).status, 200);
});

test('cms lockout: a success and otp_needed give the network its try back', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'adm@example.com', 'admin');
  await withTotp(env, id);
  await member(env, 'pub@example.com');
  for (let i = 0; i < 8; i++) {
    assert.equal((await login(env, { email: 'pub@example.com', key: KEY }, '198.51.100.9')).status, 200);
    assert.equal((await login(env, { email: 'adm@example.com', key: KEY }, '198.51.100.9')).json.error, 'otp_needed');
  }
  assert.equal((await fails(env, 'net:198.51.100.9')).n, 0);
});

test('cms login: an email over 254 characters is 400 before any write', async () => {
  const env = makeEnv();
  const long = `${'a'.repeat(250)}@x.co`;
  const r = await login(env, { email: long, key: KEY2 });
  assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }]);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM login_fails').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM audit').first()).n, 0);
});

test('cms unlock: the 5th wrong unlock ends only the calling session; an account locked by others never ends one', async () => {
  const env = makeEnv();
  const { token } = await member(env);
  const t2 = (await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.40')).json.token;
  for (let i = 0; i < 4; i++) {
    const r = await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: KEY2 }, ip: `192.0.2.${i + 1}` });
    assert.deepEqual([r.status, r.json], [401, { error: 'unlock_failed', left: 4 - i }]);
    assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200); // still signed in
  }
  const r5 = await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: KEY2 }, ip: '192.0.2.5' });
  assert.deepEqual([r5.status, r5.json], [401, { error: 'session_ended', reason: 'unlock' }]);
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token })).json, { error: 'signed_out' });
  assert.equal((await env.DB.prepare(`SELECT COUNT(*) AS n FROM audit WHERE action = 'auth.unlock_ended'`).first()).n, 1);
  // the other session is untouched, and the account was not counted
  assert.equal((await call(env, 'GET', '/v1/me', { token: t2 })).status, 200);
  assert.equal((await fails(env, 'acct:ana@example.com'))?.n ?? 0, 0);
  // others lock the account: a right unlock still works and keeps the session
  for (let i = 0; i < 10; i++) await login(env, { email: 'ana@example.com', key: KEY2 }, `192.0.2.${i + 100}`);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.120')).status, 429);
  const r6 = await call(env, 'POST', '/v1/auth/unlock', { token: t2, body: { key: KEY }, ip: '192.0.2.6' });
  assert.equal(r6.status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token: t2 })).status, 200);
});

test('cms unlock: a lock on the network (others on a shared network) does not stop an unlock or end the session', async () => {
  const env = makeEnv();
  const { token } = await member(env, 'ana@example.com', 'publisher', '198.51.100.20');
  for (let i = 0; i < 5; i++) await login(env, { email: `other${i}@example.com`, key: KEY2 }, '198.51.100.20');
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, '198.51.100.20')).status, 429);
  const r = await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: KEY }, ip: '198.51.100.20' });
  assert.equal(r.status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token, ip: '198.51.100.20' })).status, 200);
  // a wrong key there counts only on the session
  const w = await call(env, 'POST', '/v1/auth/unlock', { token, body: { key: KEY2 }, ip: '198.51.100.20' });
  assert.deepEqual(w.json, { error: 'unlock_failed', left: 4 });
  assert.equal((await call(env, 'GET', '/v1/me', { token })).status, 200);
  assert.equal((await fails(env, 'acct:ana@example.com'))?.n ?? 0, 0);
});
