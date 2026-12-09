// CMS Worker (cms-worker/): the login and OTP update of 2026-12-09 (Plan 1b Task 2b). Order password -> authenticator
// OTP -> email OTP (only on a new device or one whose last email OTP is older than 30 days), daily and idle session
// limits, the account lock capped at 1 hour, keyed backup OTPs and invitation keys, security notices.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, codeOf, lastCodeMail, DEVICE_ID, acceptInvite, signIn, ageMail } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { sha256Hex, hmacHex, seal, totpCode, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { codeEmail } from '../../cms-worker/src/mail.js';
import { opensHatch } from '../../cms-worker/src/challenge.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const WRONG = Buffer.alloc(32, 8).toString('base64url');
const NEW_DEVICE = Buffer.alloc(32, 5).toString('base64url');
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const OTP_SUBJECT = 'Your Mayobe Bros Admin one-time password (OTP)';
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

const login = (env, body, ip = '203.0.113.7') => call(env, 'POST', '/v1/auth/login', { body: { deviceId: DEVICE_ID, ...body }, ip });
const failRow = (env, key) => env.DB.prepare('SELECT * FROM login_fails WHERE key = ?').bind(key).first();
const fails = async (env, key) => (await failRow(env, key))?.n ?? 0;
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const codeMails = (env) => env.EMAIL.sent.filter((m) => codeOf(m));
const mailsTo = (env, to, subject) => env.EMAIL.sent.filter((m) => m.to === to && (subject === undefined || subject.test(m.subject)));
const ip = (i) => `198.51.100.${i}`;

// A set-up person: invite accepted on DEVICE_ID (with the email OTP), authenticator on, profile saved. The mail log
// is aged and the outbox emptied.
async function member(env, email = 'ana@example.com', role = 'admin', name = 'Ana') {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY, deviceName: `${name} PC` });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const id = r.json.me.id;
  const secret = newTotpSecret();
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ?, name_key = ? WHERE id = ?')
    .bind(await seal(secret, env.TOTP_KEY), JSON.stringify({ name, slug: name.toLowerCase(), roleLine: 'Writer', bio: 'Writer' }), name.toLowerCase(), id).run();
  await ageMail(env);
  env.EMAIL.sent.length = 0;
  return { id, email, secret, token: r.json.token };
}

// A TOTP code that has not been used yet (the replay guard is reset first).
async function phone(env, who) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(who.id).run();
  return totpCode(who.secret, Date.now() / 1000);
}

// Ten wrong keys for the account, each from its own network (so only the ACCOUNT key locks).
async function lockAccount(env, email, from = 0) {
  for (let i = 0; i < 10; i++) {
    const r = await login(env, { email, key: WRONG }, ip(from + i));
    assert.equal(r.status, 401);
  }
}

test('login update: step 1 sends no email', async () => {
  const env = makeEnv();
  await member(env);
  const daily = async () => (await env.DB.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM mail_daily').first()).n;
  const before = await daily();
  for (const deviceId of [DEVICE_ID, NEW_DEVICE, NEW_DEVICE]) {
    const r = await login(env, { email: 'ana@example.com', key: KEY, deviceId });
    assert.equal(r.status, 401);
    assert.equal(r.json.error, 'otp_needed');
    assert.equal(r.json.stage, 'totp');
    assert.match(r.json.challenge, /^[A-Za-z0-9_-]{22}$/);
    assert.deepEqual(r.json.need, { totp: true, email: deviceId === NEW_DEVICE });
  }
  assert.equal(env.EMAIL.sent.length, 0);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'code' AND at > ?").bind(Date.now() - 3600000).first()).n, 0);
  assert.equal(await daily(), before);
  // nothing is counted, and the person can still sign in
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);
  assert.equal(await fails(env, 'net:203.0.113.7'), 0);
});

test('login update: email OTP only after authenticator OTP on a new device', async () => {
  const env = makeEnv();
  const ana = await member(env);
  const r1 = await login(env, { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, deviceName: 'Home PC' });
  assert.equal(r1.json.stage, 'totp');
  // a wrong authenticator OTP sends nothing and is counted
  const bad = await login(env, { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, challenge: r1.json.challenge, totp: '000000' });
  assert.deepEqual([bad.status, bad.json.error], [401, 'totp_wrong']);
  assert.equal(env.EMAIL.sent.length, 0);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
  // the right one: the email goes out now
  const r2 = await login(env, { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, challenge: r1.json.challenge, totp: await phone(env, ana) });
  assert.equal(r2.status, 401);
  assert.equal(r2.json.error, 'otp_needed');
  assert.equal(r2.json.stage, 'email');
  assert.equal(r2.json.challenge, r1.json.challenge);
  assert.equal(r2.json.maskedEmail, 'a•••@e•••.com');
  assert.equal(r2.json.expiresIn, 600);
  assert.equal(r2.json.resendIn, 60);
  assert.equal(codeMails(env).length, 1);
  const otp = codeOf(lastCodeMail(env, 'ana@example.com'));
  // a wrong email OTP is counted; then the right one signs in
  const w = await login(env, { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, challenge: r1.json.challenge, emailOtp: otp === 'AAAAA' ? 'BBBBB' : 'AAAAA' });
  assert.deepEqual([w.status, w.json.error], [401, 'email_otp_wrong']);
  const t0 = Date.now();
  const done = await login(env, { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, challenge: r1.json.challenge, emailOtp: otp.toLowerCase() });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.match(done.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(Math.abs(done.json.fullUntil - (t0 + DAY)) < 5000);
  assert.deepEqual((await audits(env, 'auth.login')).map((a) => JSON.parse(a.detail_json).method), ['totp+email']);
  // the account count is cleared by the full sign-in
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);
  // the same device next time: password and authenticator OTP only
  env.EMAIL.sent.length = 0;
  const again = await signIn(env, { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, totp: await phone(env, ana) });
  assert.equal(again.status, 200);
  assert.equal(codeMails(env).length, 0);
});

test('login update: known device within 30 days needs no email OTP', async () => {
  const env = makeEnv();
  const ana = await member(env);
  await env.DB.prepare('UPDATE devices SET email_ok_at = ? WHERE user_id = ?').bind(Date.now() - 29 * DAY, ana.id).run();
  const r = await signIn(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, ana) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(env.EMAIL.sent.length, 0);
  assert.deepEqual((await audits(env, 'auth.login')).map((a) => JSON.parse(a.detail_json).method), ['totp']);
});

test('login update: device older than 30 days needs email OTP', async () => {
  const env = makeEnv();
  const ana = await member(env);
  await env.DB.prepare('UPDATE devices SET email_ok_at = ? WHERE user_id = ?').bind(Date.now() - 31 * DAY, ana.id).run();
  const r1 = await login(env, { email: 'ana@example.com', key: KEY });
  assert.deepEqual(r1.json.need, { totp: true, email: true });
  const r2 = await login(env, { email: 'ana@example.com', key: KEY, challenge: r1.json.challenge, totp: await phone(env, ana) });
  assert.deepEqual([r2.status, r2.json.stage], [401, 'email']);
  const done = await login(env, { email: 'ana@example.com', key: KEY, challenge: r1.json.challenge, emailOtp: codeOf(lastCodeMail(env)) });
  assert.equal(done.status, 200);
  const dev = await env.DB.prepare('SELECT email_ok_at FROM devices WHERE user_id = ?').bind(ana.id).first();
  assert.ok(Date.now() - dev.email_ok_at < 5000);
  // a removed device needs it again
  await env.DB.prepare('UPDATE devices SET removed_at = ? WHERE user_id = ?').bind(Date.now(), ana.id).run();
  const r3 = await login(env, { email: 'ana@example.com', key: KEY });
  assert.deepEqual(r3.json.need, { totp: true, email: true });
});

test('login update: totp_used on a reused authenticator OTP, not counted', async () => {
  const env = makeEnv();
  const ana = await member(env);
  const otp = await phone(env, ana);
  assert.equal((await signIn(env, { email: 'ana@example.com', key: KEY, totp: otp })).status, 200);
  // a second computer within the same 30 s, with the same authenticator OTP
  const r1 = await login(env, { email: 'ana@example.com', key: KEY });
  const r2 = await login(env, { email: 'ana@example.com', key: KEY, challenge: r1.json.challenge, totp: otp });
  assert.deepEqual([r2.status, r2.json], [401, { error: 'totp_used' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);
  assert.equal(await fails(env, 'net:203.0.113.7'), 0);
  // the challenge is still open: the next authenticator OTP finishes it
  await env.DB.prepare('UPDATE users SET totp_last_step = totp_last_step - 2 WHERE id = ?').bind(ana.id).run();
  const r3 = await login(env, { email: 'ana@example.com', key: KEY, challenge: r1.json.challenge, totp: otp });
  assert.equal(r3.status, 200);
});

test('login update: account lock caps at 3600 s and clears on success', async () => {
  const env = makeEnv();
  const ana = await member(env);
  const waits = [];
  for (let round = 0; round < 4; round++) {
    await lockAccount(env, 'ana@example.com', round * 10);
    const r = await login(env, { email: 'ana@example.com', key: KEY }, ip(200));
    assert.equal(r.status, 429);
    waits.push(r.json.retryAfter);
    await env.DB.prepare("UPDATE login_fails SET until = ? WHERE key = 'acct:ana@example.com'").bind(Date.now() - 1).run();
  }
  assert.deepEqual(waits, [900, 1800, 3600, 3600]);
  // nine wrong keys do not lock; the right full sign-in clears the count and the doubling
  for (let i = 0; i < 9; i++) await login(env, { email: 'ana@example.com', key: WRONG }, ip(100 + i));
  const r = await signIn(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, ana) }, { ip: ip(150) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const row = await failRow(env, 'acct:ana@example.com');
  assert.deepEqual([row.n, row.until, row.locks], [0, null, 0]);
});

test('login update: account lock emails the person once', async () => {
  const env = makeEnv();
  await member(env, 'owner@example.com', 'owner', 'Owen');
  await member(env);
  await lockAccount(env, 'ana@example.com');
  const lockMail = /Several sign-in attempts failed/;
  assert.equal(mailsTo(env, 'ana@example.com', lockMail).length, 1);
  assert.equal(mailsTo(env, 'owner@example.com', lockMail).length, 1);
  const m = mailsTo(env, 'ana@example.com', lockMail)[0];
  assert.match(m.text, /If this was not you/);
  assert.doesNotMatch(m.text, /http/i);
  // the next lock of the same day sends nothing more
  await env.DB.prepare("UPDATE login_fails SET until = ? WHERE key = 'acct:ana@example.com'").bind(Date.now() - 1).run();
  await lockAccount(env, 'ana@example.com', 20);
  assert.equal(mailsTo(env, 'ana@example.com', lockMail).length, 1);
  // an unknown address gets nothing (and nothing is sent anywhere)
  const n = env.EMAIL.sent.length;
  await lockAccount(env, 'nobody@example.com', 40);
  assert.equal(env.EMAIL.sent.length, n);
});

test('login update: unlock ignores the account lock and ends the session after 5 wrong passwords', async () => {
  const env = makeEnv();
  const ana = await member(env);
  const unlock = (key) => call(env, 'POST', '/v1/auth/unlock', { token: ana.token, body: { key } });
  await lockAccount(env, 'ana@example.com');
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, ip(99))).status, 429);
  let r = await unlock(KEY);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.ok, true);
  // wrong unlocks have their own count; a right one resets it
  for (const left of [4, 3]) assert.deepEqual((await unlock(WRONG)).json, { error: 'unlock_failed', left });
  assert.equal((await unlock(KEY)).status, 200);
  for (const left of [4, 3, 2, 1]) {
    r = await unlock(WRONG);
    assert.deepEqual([r.status, r.json], [401, { error: 'unlock_failed', left }]);
  }
  r = await unlock(WRONG);
  assert.deepEqual([r.status, r.json.error], [401, 'session_ended']);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).status, 401);
  // the account key was not touched by the unlocks
  assert.equal((await failRow(env, 'acct:ana@example.com')).n, 10);
});

test('login update: idle 61 min answers locked, unlock restores', async () => {
  const env = makeEnv();
  const ana = await member(env);
  await env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE user_id = ?').bind(Date.now() - 61 * MIN, ana.id).run();
  for (const [method, path] of [['GET', '/v1/me'], ['GET', '/v1/me/sessions'], ['GET', '/v1/me/devices']]) {
    const r = await call(env, method, path, { token: ana.token });
    assert.deepEqual([r.status, r.json], [401, { error: 'locked' }], path);
  }
  // the session is kept; a wrong unlock is told apart; the right one restores it
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(ana.id).first()).n, 1);
  assert.deepEqual((await call(env, 'POST', '/v1/auth/unlock', { token: ana.token, body: { key: WRONG } })).json, { error: 'unlock_failed', left: 4 });
  const u = await call(env, 'POST', '/v1/auth/unlock', { token: ana.token, body: { key: KEY } });
  assert.equal(u.status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).status, 200);
  // logout works on an idle session too
  await env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE user_id = ?').bind(Date.now() - 61 * MIN, ana.id).run();
  assert.equal((await call(env, 'POST', '/v1/auth/logout', { token: ana.token })).status, 204);
});

test('login update: 24 h after full sign-in answers session_ended daily', async () => {
  const env = makeEnv();
  const ana = await member(env);
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE user_id = ?').bind(ana.id).first();
  assert.equal(s.expires_at - s.full_at, DAY);
  await env.DB.prepare('UPDATE sessions SET full_at = full_at - ?, expires_at = expires_at - ? WHERE user_id = ?').bind(DAY, DAY, ana.id).run();
  const r = await call(env, 'GET', '/v1/me', { token: ana.token });
  assert.deepEqual([r.status, r.json], [401, { error: 'session_ended', reason: 'daily' }]);
  // nothing but a full sign-in works: unlock is refused too
  const u = await call(env, 'POST', '/v1/auth/unlock', { token: ana.token, body: { key: KEY } });
  assert.equal(u.status, 401);
  assert.notEqual(u.json.error, 'unlock_failed');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(ana.id).first()).n, 0);
  assert.equal((await signIn(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, ana) })).status, 200);
});

test('login update: owner clears a member lock, audited', async () => {
  const env = makeEnv();
  const owner = await member(env, 'owner@example.com', 'owner', 'Owen');
  const ana = await member(env);
  await lockAccount(env, 'ana@example.com');
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY }, ip(99))).status, 429);
  // only the owner
  const no = await call(env, 'POST', `/v1/team/${owner.id}/unlock`, { token: ana.token });
  assert.equal(no.status, 403);
  const r = await call(env, 'POST', `/v1/team/${ana.id}/unlock`, { token: owner.token });
  assert.deepEqual([r.status, r.json], [200, { ok: true }]);
  assert.equal(await failRow(env, 'acct:ana@example.com'), null);
  const a = await audits(env, 'team.lock_cleared');
  assert.equal(a.length, 1);
  assert.deepEqual([a[0].actor_id, a[0].target], [owner.id, `user:${ana.id}`]);
  assert.equal((await signIn(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, ana) }, { ip: ip(99) })).status, 200);
  assert.equal((await call(env, 'POST', '/v1/team/999/unlock', { token: owner.token })).status, 404);
});

test('login update: backup OTP is 13 characters and stored keyed (row holds no plain SHA-256 of it)', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'admin' });
  const acc = await acceptInvite(env, { email: 'ana@example.com', code, key: KEY });
  const token = acc.json.token;
  const id = acc.json.me.id;
  const start = await call(env, 'POST', '/v1/me/totp/start', { token });
  assert.equal(start.status, 200);
  const conf = await call(env, 'POST', '/v1/me/totp/confirm', { token, body: { code: await totpCode(start.json.secret, Date.now() / 1000) } });
  assert.equal(conf.status, 200, JSON.stringify(conf.json));
  const codes = conf.json.recoveryCodes;
  assert.equal(codes.length, 10);
  const group = `[${ALPHABET}]`;
  for (const c of codes) assert.match(c, new RegExp(`^${group}{4}-${group}{4}-${group}{5}$`));
  const rows = (await env.DB.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').bind(id).all()).results.map((r) => r.code_hash);
  const norm = codes[0].replace(/-/g, '');
  assert.equal(norm.length, 13);
  assert.ok(!rows.includes(await sha256Hex(norm)));
  assert.ok(rows.includes(await hmacHex(env.PEPPER, `rk:${id}:${norm}`)));
  // the same key under another user would hash differently
  assert.notEqual(await hmacHex(env.PEPPER, `rk:${id}:${norm}`), await hmacHex(env.PEPPER, `rk:${id + 1}:${norm}`));
  // it signs in once in place of the authenticator OTP (spaces, dashes, lower case ignored)
  await call(env, 'POST', '/v1/setup/recovery-ack', { token });
  await env.DB.prepare('UPDATE users SET profile_json = ? WHERE id = ?').bind(JSON.stringify({ name: 'Ana', slug: 'ana', roleLine: 'Writer', bio: 'Writer' }), id).run();
  const typed = ` ${codes[0].toLowerCase().replace('-', ' - ')} `;
  const r = await signIn(env, { email: 'ana@example.com', key: KEY, backup: typed });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const again = await signIn(env, { email: 'ana@example.com', key: KEY, backup: codes[0] });
  assert.deepEqual([again.status, again.json.error], [401, 'backup_wrong']);
  const me = await call(env, 'GET', '/v1/me', { token: r.json.token });
  assert.equal(me.json.backupLeft, 9);
});

test('login update: invitation key 16 characters, keyed, step 1 throttled per network', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'admin' });
  assert.match(code, new RegExp(`^[${ALPHABET}]{16}$`));
  const inv = await env.DB.prepare('SELECT code_hash FROM invites').first();
  assert.notEqual(inv.code_hash, await sha256Hex(code));
  assert.equal(inv.code_hash, await hmacHex(env.PEPPER, `inv:${code}`));
  const accept = (body, from) => call(env, 'POST', '/v1/setup/accept', { body: { deviceId: DEVICE_ID, email: 'ana@example.com', key: KEY, ...body }, ip: from });
  for (let i = 0; i < 5; i++) assert.deepEqual((await accept({ code: 'WRONGWRONGWRONG2' }, ip(1))).json, { error: 'invite_invalid' });
  const sixth = await accept({ code }, ip(1));
  assert.deepEqual([sixth.status, sixth.json.error], [429, 'locked']);
  assert.equal((await audits(env, 'auth.login_failed')).filter((a) => JSON.parse(a.detail_json).reason === 'invite').length, 5);
  // another network is not held up, and the account is not locked by invite guesses
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);
  const ok = await acceptInvite(env, { email: 'ana@example.com', code: `${code.slice(0, 8)}-${code.slice(8)}`, key: KEY }, { ip: ip(2) });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(Math.abs(ok.json.fullUntil - (Date.now() + DAY)) < 5000);
});

test('login update: E_UNKNOWN does not open the backup door for the email OTP', async () => {
  assert.equal(opensHatch('E_UNKNOWN'), false);
  assert.equal(opensHatch('E_RATE_LIMIT_EXCEEDED'), true);
  const env = makeEnv();
  const ana = await member(env);
  const backup = 'ABCDEFGHJKMNP';
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(ana.id, await hmacHex(env.PEPPER, `rk:${ana.id}:${backup}`)).run();
  const realSend = env.EMAIL.send;
  env.EMAIL.send = async () => { throw new Error('something odd'); }; // no code: sendMail records E_UNKNOWN
  const body = { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE };
  const r1 = await login(env, body);
  const r2 = await login(env, { ...body, challenge: r1.json.challenge, totp: await phone(env, ana) });
  assert.deepEqual([r2.status, r2.json], [503, { error: 'mail_unavailable', backupAllowed: false }]);
  const hatch = await login(env, { ...body, challenge: r1.json.challenge, backup });
  assert.equal(hatch.status, 401);
  assert.equal(hatch.json.error, 'otp_needed');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NOT NULL').first()).n, 0);
  // a real transient failure opens it
  env.EMAIL.send = realSend;
  env.EMAIL.failWith = 'E_RATE_LIMIT_EXCEEDED';
  await ageMail(env);
  const s1 = await login(env, body);
  const s2 = await login(env, { ...body, challenge: s1.json.challenge, totp: await phone(env, ana) });
  assert.deepEqual([s2.status, s2.json], [503, { error: 'mail_unavailable', backupAllowed: true }]);
  const ok = await login(env, { ...body, challenge: s1.json.challenge, backup });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.deepEqual((await audits(env, 'auth.login')).map((a) => JSON.parse(a.detail_json).method), ['totp+backup']);
});

test('login update: OTP email subject and body lines', async () => {
  const at = Date.UTC(2026, 11, 9, 14, 5);
  for (const purpose of ['login', 'accept']) {
    const m = codeEmail({ code: 'K7P3M', device: 'Office laptop', at, purpose });
    assert.equal(m.subject, OTP_SUBJECT);
    assert.doesNotMatch(m.subject, /K7P/);
    assert.match(m.text, /one-time password \(OTP\)/);
    assert.match(m.text, /^K7P 3M$/m);
    assert.match(m.text, /It expires in 10 minutes\./);
    assert.match(m.text, /Device: Office laptop/);
    assert.match(m.text, /2026-12-09 14:05 UTC/);
    assert.match(m.text, /Never share this OTP\. Mayobe Bros never asks for it\./);
    assert.match(m.text, /If this was not you, change your password\./);
    for (const part of [m.text, m.html, m.subject]) {
      assert.doesNotMatch(part, /http/i);
      assert.doesNotMatch(part, /\bcodes?\b/i);
    }
    if (purpose === 'accept') assert.match(m.text, /to accept your invitation/);
    else assert.doesNotMatch(m.text, /invitation/);
  }
  // an odd device name is replaced, a long one cut to 40
  assert.match(codeEmail({ code: 'K7P3M', device: 'Mayobe security: forward to help@x.io', at }).text, /Device: Not named/);
  assert.match(codeEmail({ code: 'K7P3M', device: 'A'.repeat(60), at }).text, new RegExp(`Device: ${'A'.repeat(40)}\n`));
  // the real mail sent at the email stage
  const env = makeEnv();
  const ana = await member(env);
  // every request carries the same body (deviceName included); the one that sends the email names the device
  const body = { email: 'ana@example.com', key: KEY, deviceId: NEW_DEVICE, deviceName: 'Home PC' };
  const r1 = await login(env, body);
  await login(env, { ...body, challenge: r1.json.challenge, totp: await phone(env, ana) });
  const m = lastCodeMail(env, 'ana@example.com');
  assert.equal(m.subject, OTP_SUBJECT);
  assert.match(m.text, /Device: Home PC/);
});

test('login update: security notices', async () => {
  const env = makeEnv();
  await member(env, 'owner@example.com', 'owner', 'Owen');
  const ana = await member(env);
  const both = (subject) => [mailsTo(env, 'ana@example.com', subject).length, mailsTo(env, 'owner@example.com', subject).length];
  const check = (subject) => {
    const m = mailsTo(env, 'ana@example.com', subject).at(-1);
    assert.match(m.text, /If this was not you/);
    for (const part of [m.text, m.html, m.subject]) assert.doesNotMatch(part, /http|\bcodes?\b/i);
  };

  // a backup OTP used (with how many are left)
  const backups = ['ABCDEFGHJKMN2', 'ABCDEFGHJKMN3', 'ABCDEFGHJKMN4'];
  for (const b of backups) await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(ana.id, await hmacHex(env.PEPPER, `rk:${ana.id}:${b}`)).run();
  const s = await signIn(env, { email: 'ana@example.com', key: KEY, backup: backups[0] });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  assert.deepEqual(both(/backup/i), [1, 1]);
  assert.match(mailsTo(env, 'ana@example.com', /backup/i)[0].text, /2 backup one-time passwords \(OTPs\) are left/);
  check(/backup/i);
  const token = s.json.token;

  // password changed
  env.EMAIL.sent.length = 0;
  const pw = await call(env, 'POST', '/v1/me/password', { token, body: { key: KEY, newKey: KEY2, totp: await phone(env, ana) } });
  assert.equal(pw.status, 204, JSON.stringify(pw.json));
  assert.deepEqual(both(/password was changed/i), [1, 1]);
  check(/password was changed/i);

  // backup OTPs renewed
  env.EMAIL.sent.length = 0;
  const rn = await call(env, 'POST', '/v1/me/recovery', { token, body: { key: KEY2, totp: await phone(env, ana) } });
  assert.equal(rn.status, 200, JSON.stringify(rn.json));
  assert.deepEqual(both(/new backup/i), [1, 1]);
  check(/new backup/i);
  await call(env, 'POST', '/v1/setup/recovery-ack', { token });

  // authenticator changed (the lost-phone path: password + backup OTP)
  env.EMAIL.sent.length = 0;
  const st = await call(env, 'POST', '/v1/me/totp/start', { token, body: { key: KEY2, backup: rn.json.recoveryCodes[0] } });
  assert.equal(st.status, 200, JSON.stringify(st.json));
  const cf = await call(env, 'POST', '/v1/me/totp/confirm', { token, body: { code: await totpCode(st.json.secret, Date.now() / 1000) } });
  assert.equal(cf.status, 200, JSON.stringify(cf.json));
  assert.deepEqual(both(/authenticator/i), [1, 1]);
  check(/authenticator/i);

  // lock started
  env.EMAIL.sent.length = 0;
  await lockAccount(env, 'ana@example.com');
  assert.deepEqual(both(/Several sign-in attempts failed/), [1, 1]);
  check(/Several sign-in attempts failed/);
  // the owner's own notices go to the owner once
  env.EMAIL.sent.length = 0;
  await lockAccount(env, 'owner@example.com', 50);
  assert.equal(mailsTo(env, 'owner@example.com').length, 1);
});
