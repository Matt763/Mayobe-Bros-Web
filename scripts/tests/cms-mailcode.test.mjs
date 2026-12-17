// CMS Worker (cms-worker/): the email one-time password (OTP) and the order of a sign-in (owner's decisions
// 2026-12-09, updated after the login audit): password, then the authenticator OTP (or a backup OTP), then the email
// OTP only on a new device; every invite acceptance needs the email OTP. The Resend fetch (env.MAIL_FETCH) is a fake that
// records messages (cms-worker/test/helpers.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, makeMail, call, codeOf, lastCodeMail, DEVICE_ID, acceptInvite, ageMail } from '../../cms-worker/test/helpers.mjs';
import { createInvite, randomCode, meOf } from '../../cms-worker/src/auth.js';
import { sha256Hex, hmacHex, seal, totpCode, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { codeEmail, alertEmail, sendMail, oneLine } from '../../cms-worker/src/mail.js';
import { opensHatch } from '../../cms-worker/src/challenge.js';

const LOGO = 'https://mayobebros.com/assets/email/logo.png';
const KEY = Buffer.alloc(32, 7).toString('base64url');
const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const NEW_DEVICE = Buffer.alloc(32, 6).toString('base64url'); // never seen: it needs the email OTP
const OTHER_DEVICE = Buffer.alloc(32, 5).toString('base64url');
const MIN = 60 * 1000;
const ALPHABET = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;
const SUBJECT = 'Your Mayobe Bros Admin one-time password (OTP)';

const login = (env, body, ip = '203.0.113.7') => call(env, 'POST', '/v1/auth/login', { body: { deviceId: NEW_DEVICE, ...body }, ip });
const accept = (env, body, ip = '203.0.113.7') => call(env, 'POST', '/v1/setup/accept', { body: { deviceId: DEVICE_ID, ...body }, ip });
const fails = async (env, key) => (await env.DB.prepare('SELECT n FROM login_fails WHERE key = ?').bind(key).first())?.n ?? 0;
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const codeMails = (env) => env.MAILBOX.sent.filter((m) => codeOf(m));
const clearLocks = (env) => env.DB.prepare('DELETE FROM login_fails').run();
const chRow = (env, id) => env.DB.prepare('SELECT * FROM login_challenges WHERE id = ?').bind(id).first();
const bk = (env, id, c) => hmacHex(env.PEPPER, `rk:${id}:${c.replaceAll('-', '').toUpperCase()}`);
const addBackups = async (env, id, list) => { for (const c of list) await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await bk(env, id, c)).run(); };
const backupUsed = async (env, id, c) => (await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ? AND code_hash = ?').bind(id, await bk(env, id, c)).first()).used_at;
const usedBackups = async (env, id) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NOT NULL').bind(id).first()).n;

// A user with a password (invite accepted with the email OTP on DEVICE_ID) and, unless totp is false, an authenticator
// and a profile. The secret is kept on env.SECRETS for start().
async function member(env, email = 'ana@example.com', role = 'admin', { totp = true, name = 'Ana' } = {}) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const id = r.json.me.id;
  let secret = null;
  if (totp) {
    secret = newTotpSecret();
    await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1 WHERE id = ?').bind(await seal(secret, env.TOTP_KEY), id).run();
  }
  await env.DB.prepare('UPDATE users SET profile_json = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug: name.toLowerCase(), roleLine: 'Writer', bio: 'Writer' }), id).run();
  await ageMail(env);
  env.MAILBOX.sent.length = 0;
  env.SECRETS = { ...(env.SECRETS || {}), [email]: { id, secret } };
  return { id, secret };
}

// An authenticator OTP that has not been used yet (the replay guard is reset first).
async function phone(env, id, secret) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(id).run();
  return totpCode(secret, Date.now() / 1000);
}

// Up to the email stage on a device that needs the email OTP: the password, then (authenticator on) a fresh
// authenticator OTP or the backup OTP given. Returns { r (the answer that sent the email or refused to), ch (the
// challenge id), code (the OTP of the newest email to the user), base (the body every later step repeats) }.
async function start(env, email = 'ana@example.com', { ip, deviceId = NEW_DEVICE, deviceName, backup } = {}) {
  const base = { email, key: KEY, deviceId, ...(deviceName ? { deviceName } : {}) };
  let r = await login(env, base, ip);
  const ch = r.json.challenge;
  if (r.json.stage === 'totp') {
    const { id, secret } = env.SECRETS[email];
    r = await login(env, { ...base, challenge: ch, ...(backup ? { backup } : { totp: await phone(env, id, secret) }) }, ip);
  } else if (r.json.stage === 'email' && r.json.maskedEmail === undefined) {
    // no authenticator yet: step 1 only announced the email OTP; the challenge alone sends it
    r = await login(env, { ...base, challenge: ch }, ip);
  }
  return { r, ch, code: codeOf(lastCodeMail(env, email)), base };
}

test('cms mail code: the password and authenticator OTP on a new device send exactly one email; the password alone sends none', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  const first = await login(env, { email: 'ANA@example.com ', key: KEY, deviceName: 'Office laptop' });
  assert.equal(first.status, 401);
  assert.deepEqual([first.json.error, first.json.stage, first.json.need], ['otp_needed', 'totp', { totp: true, email: true }]);
  assert.match(first.json.challenge, /^[A-Za-z0-9_-]{22}$/);
  assert.equal(env.MAILBOX.sent.length, 0);
  const r = await login(env, { email: 'ana@example.com', key: KEY, deviceName: 'Office laptop', challenge: first.json.challenge, totp: await phone(env, id, secret) });
  assert.equal(r.status, 401);
  assert.deepEqual(r.json, { error: 'otp_needed', challenge: first.json.challenge, stage: 'email', maskedEmail: 'a•••@e•••.com', expiresIn: 600, resendIn: 60 });
  assert.equal(env.MAILBOX.sent.length, 1);
  const m = env.MAILBOX.sent[0];
  assert.equal(m.to, 'ana@example.com');
  assert.equal(m.from, 'Mayobe Bros Admin <admin@example.com>');
  assert.equal(m.subject, SUBJECT);
  assert.match(codeOf(m), ALPHABET);
  assert.ok(!m.subject.includes(codeOf(m)));
  assert.match(m.text, /It expires in 10 minutes\./);
  assert.match(m.text, /Device: Office laptop/);
  assert.match(m.text, /UTC/);
  assert.match(m.text, /East Africa Time/);
  assert.match(m.text, /Never share this OTP\./);
  assert.match(m.text, /If this was not you, change your password\./);
  assert.match(m.html, new RegExp(codeOf(m).slice(0, 3)));
  for (const part of [m.text, m.html, m.subject]) {
    assert.doesNotMatch(part.split(LOGO).join(''), /http/i); // the logo picture is the only address
    assert.doesNotMatch(part, /<a\s|<script|<form/i);
    assert.doesNotMatch(part, /\bcode\b/i);
  }
  // only a keyed hash of the OTP is stored, never the OTP
  const row = await chRow(env, r.json.challenge);
  assert.deepEqual([row.purpose, row.stage, row.factor], ['login', 'email', 'totp']);
  assert.equal(row.device_hash, await sha256Hex(NEW_DEVICE));
  assert.ok(row.expires_at - row.sent_at >= 10 * MIN && row.expires_at - row.sent_at <= 20 * MIN, String(row.expires_at - row.sent_at));
  assert.equal(row.tries, 0);
  assert.notEqual(row.code_hash, codeOf(m));
  assert.notEqual(row.code_hash, await sha256Hex(codeOf(m)));
  assert.equal(JSON.stringify(row).includes(codeOf(m)), false);
  // asking for the next OTP counts no try
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);
  assert.equal(await fails(env, 'net:203.0.113.7'), 0);
  // the OTP is made from the 31-character alphabet without bias (every symbol shows up over many OTPs)
  const seen = new Set();
  for (let i = 0; i < 400; i++) for (const ch of randomCode(5)) seen.add(ch);
  assert.equal(seen.size, 31);
});

test('cms mail code: a resend within 60 s sends nothing (otp_wait); after 60 s a new OTP replaces the old one', async () => {
  const env = makeEnv();
  await member(env);
  const a = await start(env);
  const again = await login(env, { ...a.base, challenge: a.ch });
  assert.equal(again.status, 429);
  assert.equal(again.json.error, 'otp_wait');
  assert.equal(again.json.hourly, false);
  assert.ok(again.json.retryAfter >= 1 && again.json.retryAfter <= 60);
  assert.equal(codeMails(env).length, 1);
  // another device within the minute: no email, a wait
  const c = await start(env, 'ana@example.com', { deviceId: OTHER_DEVICE });
  assert.deepEqual([c.r.status, c.r.json.error], [429, 'otp_wait']);
  assert.equal(codeMails(env).length, 1);
  // a minute later the resend sends a new OTP for the same challenge; the old OTP no longer works
  await env.DB.prepare('UPDATE mail_log SET at = at - ?').bind(61000).run();
  const d = await login(env, { ...a.base, challenge: a.ch });
  assert.deepEqual([d.status, d.json.error, d.json.challenge], [401, 'otp_needed', a.ch]);
  assert.equal(codeMails(env).length, 2);
  const fresh = codeOf(lastCodeMail(env, 'ana@example.com'));
  if (fresh !== a.code) {
    const old = await login(env, { ...a.base, challenge: a.ch, emailOtp: a.code });
    assert.deepEqual([old.status, old.json], [401, { error: 'email_otp_wrong' }]);
  }
  assert.equal((await login(env, { ...a.base, challenge: a.ch, emailOtp: fresh })).status, 200);
  // a new step 1 on the same device closes the earlier challenge
  await ageMail(env);
  const e = await start(env);
  await start(env);
  const closed = await login(env, { ...e.base, challenge: e.ch, emailOtp: e.code });
  assert.deepEqual([closed.status, closed.json], [401, { error: 'email_otp_expired' }]);
});

test('cms mail code: the 6th email OTP in an hour is refused before sending; the overall daily limit answers mail_unavailable', async () => {
  const env = makeEnv();
  await member(env);
  for (let i = 0; i < 5; i++) {
    const { r } = await start(env);
    assert.deepEqual([r.status, r.json.error], [401, 'otp_needed'], `email ${i + 1}`);
    await env.DB.prepare('UPDATE mail_log SET at = at - ?').bind(61000).run();
  }
  assert.equal(codeMails(env).length, 5);
  const { r } = await start(env);
  assert.equal(r.status, 429);
  assert.equal(r.json.error, 'otp_wait');
  assert.equal(r.json.hourly, true);
  assert.ok(r.json.retryAfter > 60 && r.json.retryAfter <= 3600, String(r.json.retryAfter));
  assert.equal(codeMails(env).length, 5);

  // the daily limit for the whole team: 200 emails, counted before sending
  const env2 = makeEnv();
  await member(env2);
  const day = new Date().toISOString().slice(0, 10);
  await env2.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200) ON CONFLICT(day) DO UPDATE SET n = 200').bind(day).run();
  const full = await start(env2);
  assert.deepEqual([full.r.status, full.r.json], [503, { error: 'mail_unavailable', backupAllowed: false }]);
  assert.equal(env2.MAILBOX.sent.length, 0);
  assert.equal((await env2.DB.prepare("SELECT COUNT(*) AS n FROM login_challenges WHERE used_at IS NULL AND code_hash != ''").first()).n, 0);
});

test('cms mail code: an email OTP works once, after the authenticator OTP, and gives a token', async () => {
  const env = makeEnv();
  const { id } = await member(env);
  const { ch, code, base } = await start(env);
  const ok = await login(env, { ...base, challenge: ch, emailOtp: code });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.match(ok.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(ok.json.me.id, id);
  assert.ok(ok.json.fullUntil > Date.now());
  assert.ok((await chRow(env, ch)).used_at > 0);
  const again = await login(env, { ...base, challenge: ch, emailOtp: code });
  assert.deepEqual([again.status, again.json], [401, { error: 'email_otp_expired' }]);
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'totp+email' }));
  // the device is now known for 30 days: the next sign-in needs no email
  const dev = await env.DB.prepare('SELECT email_ok_at FROM devices WHERE id_hash = ?').bind(await sha256Hex(NEW_DEVICE)).first();
  assert.ok(dev.email_ok_at > 0);
});

test('cms mail code: refused after 10 minutes, after 5 wrong tries, for another user, another device or another purpose', async () => {
  const env = makeEnv();
  await member(env);
  const ben = await member(env, 'ben@example.com', 'admin', { name: 'Ben' });

  // 10 minutes (an expired OTP is not counted)
  let { ch, code, base } = await start(env);
  await env.DB.prepare('UPDATE login_challenges SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, ch).run();
  let x = await login(env, { ...base, challenge: ch, emailOtp: code });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_expired' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);

  // 5 wrong tries end the challenge (the lockout is cleared in between so only the challenge's own count shows)
  await ageMail(env);
  ({ ch, code, base } = await start(env));
  const wrong = code[0] === '2' ? '33333' : '22222';
  for (let i = 0; i < 5; i++) {
    x = await login(env, { ...base, challenge: ch, emailOtp: wrong });
    assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_wrong' }], `try ${i + 1}`);
    await clearLocks(env);
  }
  x = await login(env, { ...base, challenge: ch, emailOtp: code });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_expired' }]);
  assert.equal((await chRow(env, ch)).tries, 5);

  // another user's challenge (Ben's OTP with Ana's password)
  await ageMail(env);
  const b = await start(env, 'ben@example.com');
  x = await login(env, { ...base, challenge: b.ch, emailOtp: b.code });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_expired' }]);
  // and it still works for Ben
  x = await login(env, { ...b.base, challenge: b.ch, emailOtp: b.code });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal(x.json.me.id, ben.id);

  // another device
  await ageMail(env);
  ({ ch, code, base } = await start(env));
  x = await login(env, { ...base, deviceId: OTHER_DEVICE, challenge: ch, emailOtp: code });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_expired' }]);

  // another purpose: an invite-acceptance challenge is no sign-in challenge
  await env.DB.prepare("UPDATE login_challenges SET purpose = 'accept' WHERE id = ?").bind(ch).run();
  x = await login(env, { ...base, challenge: ch, emailOtp: code });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_expired' }]);
});

test('cms mail code: lower case and k7p-3m forms are accepted; a character outside the alphabet is email_otp_wrong and counted', async () => {
  const env = makeEnv();
  await member(env);
  let { ch, code, base } = await start(env);
  let x = await login(env, { ...base, challenge: ch, emailOtp: `${code.slice(0, 3).toLowerCase()}-${code.slice(3).toLowerCase()}` });
  assert.equal(x.status, 200);
  await env.DB.prepare('UPDATE devices SET email_ok_at = 1').run(); // its email OTP is old: a new one is needed // a new device again
  await ageMail(env);
  ({ ch, code, base } = await start(env));
  x = await login(env, { ...base, challenge: ch, emailOtp: ` ${code.slice(0, 3)} ${code.slice(3)} ` });
  assert.equal(x.status, 200);
  await env.DB.prepare('UPDATE devices SET email_ok_at = 1').run(); // its email OTP is old: a new one is needed
  await ageMail(env);
  ({ ch, code, base } = await start(env));
  x = await login(env, { ...base, challenge: ch, emailOtp: 'O0I1L' });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_wrong' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
  assert.equal(await fails(env, 'net:203.0.113.7'), 1);
  assert.equal((await chRow(env, ch)).tries, 1);
});

test('cms mail code: every wrong email OTP goes through the lockout and a new OTP never resets it', async () => {
  const env = makeEnv();
  await member(env);
  for (let i = 0; i < 9; i++) {
    await ageMail(env);
    const { ch, code, base } = await start(env, 'ana@example.com', { ip: `192.0.2.${i + 1}` });
    const wrong = code[0] === '2' ? '33333' : '22222';
    const x = await login(env, { ...base, challenge: ch, emailOtp: wrong }, `192.0.2.${i + 1}`);
    assert.equal(x.json.error, 'email_otp_wrong');
  }
  assert.equal(await fails(env, 'acct:ana@example.com'), 9);
  await ageMail(env);
  const { ch, base } = await start(env, 'ana@example.com', { ip: '192.0.2.19' });
  assert.equal(await fails(env, 'acct:ana@example.com'), 9); // a new OTP did not reset the count
  await login(env, { ...base, challenge: ch, emailOtp: '22222' }, '192.0.2.19');
  const locked = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.20');
  assert.deepEqual([locked.status, locked.json], [429, { error: 'locked', retryAfter: 900 }]);
  assert.equal((await audits(env, 'auth.locked')).length, 1);
});

test('cms mail code: a backup OTP replaces the authenticator OTP OR the email OTP, never both; a wrong authenticator OTP is totp_wrong', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  await addBackups(env, id, ['AAAA2222BBBBC', 'CCCC3333DDDDE', 'EEEE4444FFFFG']);
  // a backup OTP instead of the authenticator OTP, then the email OTP
  let s = await start(env, 'ana@example.com', { backup: 'aaaa-2222-bbbbc' });
  assert.deepEqual([s.r.json.error, s.r.json.stage], ['otp_needed', 'email']);
  assert.equal((await chRow(env, s.ch)).factor, 'backup');
  let x = await login(env, { ...s.base, challenge: s.ch, emailOtp: s.code });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'backup+email' }));
  // a backup OTP instead of the email OTP: refused while no send failed (counted, the backup OTP stays unused)
  await env.DB.prepare('UPDATE devices SET email_ok_at = 1').run(); // its email OTP is old: a new one is needed
  await ageMail(env);
  s = await start(env);
  await clearLocks(env);
  x = await login(env, { ...s.base, challenge: s.ch, backup: 'CCCC-3333-DDDDE' });
  assert.equal(x.status, 401);
  assert.deepEqual(x.json, { error: 'otp_needed', challenge: s.ch, stage: 'email' });
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
  assert.equal(await backupUsed(env, id, 'CCCC3333DDDDE'), null);
  // after a real (transient) send failure in the last 10 minutes it is taken
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  x = await login(env, { ...s.base, challenge: s.ch, backup: 'CCCC-3333-DDDDE' });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'totp+backup' }));
  await env.DB.prepare("DELETE FROM mail_log WHERE kind = 'fail'").run();
  // after a backup OTP at the first step, a second backup OTP never stands in for the email OTP
  await env.DB.prepare('UPDATE devices SET email_ok_at = 1').run(); // its email OTP is old: a new one is needed
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  await ageMail(env);
  await addBackups(env, id, ['GGGG5555HHHHJ']);
  s = await start(env, 'ana@example.com', { backup: 'EEEE-4444-FFFFG' });
  x = await login(env, { ...s.base, challenge: s.ch, backup: 'GGGG-5555-HHHHJ' });
  assert.deepEqual([x.status, x.json], [400, { error: 'bad_request' }]);
  assert.equal(await backupUsed(env, id, 'GGGG5555HHHHJ'), null);
  await env.DB.prepare("DELETE FROM mail_log WHERE kind = 'fail'").run();
  // two OTPs at once: a bad request
  x = await login(env, { ...s.base, challenge: s.ch, emailOtp: s.code, totp: '123456' });
  assert.deepEqual([x.status, x.json], [400, { error: 'bad_request' }]);
  // a wrong authenticator OTP at the first step
  const first = await login(env, s.base);
  x = await login(env, { ...s.base, challenge: first.json.challenge, totp: (await phone(env, id, secret)) === '000000' ? '111111' : '000000' });
  assert.deepEqual([x.status, x.json], [401, { error: 'totp_wrong' }]);
  // a wrong key never reaches the OTPs
  await ageMail(env);
  s = await start(env);
  x = await login(env, { ...s.base, key: KEY2, challenge: s.ch, emailOtp: s.code });
  assert.deepEqual([x.status, x.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await chRow(env, s.ch)).tries, 0);
});

test('cms mail code: every role needs the authenticator; without one every device needs the email OTP (never sent at step 1), into setup', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'pub@example.com', 'publisher', { totp: false, name: 'Pub' });
  const { r, ch, code, base } = await start(env, 'pub@example.com');
  assert.deepEqual([r.json.error, r.json.stage, r.json.challenge], ['otp_needed', 'email', ch]);
  const x = await login(env, { ...base, challenge: ch, emailOtp: code });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal(x.json.me.id, id);
  assert.equal(x.json.me.setup.totpRequired, true);
  assert.equal(x.json.me.setup.totp, false);
  const gated = await call(env, 'GET', '/v1/audit', { token: x.json.token });
  assert.deepEqual([gated.status, gated.json], [403, { error: 'setup_required' }]);
  // the device that accepted the invite (known, email OTP within 30 days) still needs the email OTP while the
  // authenticator is off (the 30-day device rule applies only once it is on)
  await ageMail(env);
  env.MAILBOX.sent.length = 0;
  const known = await login(env, { email: 'pub@example.com', key: KEY, deviceId: DEVICE_ID });
  assert.deepEqual([known.status, known.json.stage, known.json.token], [401, 'email', undefined]);
  assert.equal(env.MAILBOX.sent.length, 0);
  for (const role of ['owner', 'admin', 'publisher']) {
    assert.equal(meOf({ role, totp_on: 0 }).setup.totpRequired, true, role);
  }
});

// A user whose email OTP fails with `failure` (an error code, or a function that throws), reached with the
// authenticator OTP on a new device. Returns the 503 answer as start() does.
async function failedSend(failure, backups = ['AAAA2222BBBBC']) {
  const env = makeEnv();
  const m = await member(env);
  await addBackups(env, m.id, backups);
  if (typeof failure === 'function') env.MAILBOX.fetchWith = failure;
  else env.MAILBOX.failWith = failure;
  return { env, ...m, ...(await start(env)) };
}

test('cms mail code: a transient send failure answers mail_unavailable {backupAllowed: true} and a backup OTP then stands in for 10 minutes', async () => {
  for (const failure of ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED']) {
    const { env, r, ch, base } = await failedSend(failure);
    assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable', backupAllowed: true }], failure);
    const row = await chRow(env, ch);
    assert.deepEqual([row.stage, row.factor, row.code_hash, row.used_at], ['email', 'totp', '', null]); // nothing to type
    const a = await audits(env, 'mail.fail');
    assert.equal(a.length, 1);
    assert.deepEqual(JSON.parse(a[0].detail_json), { code: failure });
    assert.equal(JSON.stringify(a).includes('ana@example.com'), false);
    const x = await login(env, { ...base, challenge: ch, backup: 'AAAA-2222-BBBBC' });
    assert.equal(x.status, 200, `${failure} ${JSON.stringify(x.json)}`);
    assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'totp+backup' }));
  }
});

test('cms mail code: E_UNKNOWN and setup failures answer mail_unavailable {backupAllowed: false} and open nothing', async () => {
  const permanent = [['E_SENDER_NOT_VERIFIED'], ['E_VALIDATION_ERROR'], ['E_NOT_CONFIGURED'], ['E_UNKNOWN'],
    [async () => { throw new Error('network down'); }, 'E_UNKNOWN'],
    [async () => { throw new TypeError('fetch failed'); }, 'E_UNKNOWN'],
    [async () => new Response('<html>bad gateway</html>', { status: 502 }), 'E_UNKNOWN'],
    ];
  for (const [failure, logged = failure] of permanent) {
    const { env, id, r, ch, base } = await failedSend(failure);
    assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable', backupAllowed: false }], logged);
    assert.deepEqual(JSON.parse((await audits(env, 'mail.fail'))[0].detail_json), { code: logged });
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail'").first()).n, 0, logged);
    const x = await login(env, { ...base, challenge: ch, backup: 'AAAA-2222-BBBBC' });
    assert.deepEqual([x.status, x.json.error], [401, 'otp_needed'], logged);
    assert.equal(await usedBackups(env, id), 0, logged);
  }
  // no binding or no MAIL_FROM at all
  for (const over of [{ RESEND_API_KEY: '' }, { MAIL_FROM: '' }]) {
    const env = makeEnv(over);
    const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
    const r = await accept(env, { email: 'new@example.com', code, key: KEY });
    assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable', backupAllowed: false }]);
    assert.deepEqual(JSON.parse((await audits(env, 'mail.fail'))[0].detail_json), { code: 'E_NOT_CONFIGURED' });
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail'").first()).n, 0);
  }
});

test('cms mail code: the CMS daily cap answers mail_unavailable, audits, and never lets a backup OTP stand in', async () => {
  const env = makeEnv();
  const { id } = await member(env);
  await addBackups(env, id, ['AAAA2222BBBBC']);
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200) ON CONFLICT(day) DO UPDATE SET n = 200').bind(day).run();
  const { r, ch, base } = await start(env);
  assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable', backupAllowed: false }]);
  assert.deepEqual(JSON.parse((await audits(env, 'mail.fail')).at(-1).detail_json), { code: 'E_DAILY_LIMIT_CMS' });
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail'").first()).n, 0);
  const x = await login(env, { ...base, challenge: ch, backup: 'AAAA-2222-BBBBC' });
  assert.notEqual(x.status, 200);
  assert.equal(await usedBackups(env, id), 0);
});

test('cms mail code: a new challenge from another device does not cancel the open challenge of this device', async () => {
  const env = makeEnv();
  await member(env);
  const a = await start(env);
  await env.DB.prepare('UPDATE mail_log SET at = at - ?').bind(61000).run();
  const b = await start(env, 'ana@example.com', { deviceId: OTHER_DEVICE });
  assert.equal(b.r.json.error, 'otp_needed');
  assert.notEqual(b.ch, a.ch);
  const x = await login(env, { ...a.base, challenge: a.ch, emailOtp: a.code });
  assert.equal(x.status, 200, JSON.stringify(x.json));
});

test('cms mail code: a race loser never spends a backup OTP (the challenge is claimed first)', async () => {
  const { env, id, ch, base } = await failedSend('E_RATE_LIMIT_EXCEEDED', ['AAAA2222BBBBC', 'CCCC3333DDDDE']);
  const rs = await Promise.all([login(env, { ...base, challenge: ch, backup: 'AAAA-2222-BBBBC' }), login(env, { ...base, challenge: ch, backup: 'CCCC-3333-DDDDE' })]);
  assert.deepEqual(rs.map((x) => x.status).sort(), [200, 401]);
  assert.equal(await usedBackups(env, id), 1);
});

test('cms mail code: a backup OTP stands in for the email OTP only within 10 minutes of a failed send, and never without a challenge', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  await addBackups(env, id, ['AAAA2222BBBBC']);
  // no challenge: a bad request, nothing used
  let x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), backup: 'AAAA-2222-BBBBC' });
  assert.equal(x.status, 400);
  const s = await start(env);
  // a failed send 11 minutes ago is too old
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - 11 * MIN).run();
  x = await login(env, { ...s.base, challenge: s.ch, backup: 'AAAA-2222-BBBBC' });
  assert.equal(x.json.error, 'otp_needed');
  assert.equal(await usedBackups(env, id), 0);
  // a wrong backup OTP after a failed send is backup_wrong and counted
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  await clearLocks(env);
  x = await login(env, { ...s.base, challenge: s.ch, backup: 'ZZZZ-9999-ZZZZZ' });
  assert.deepEqual([x.status, x.json], [401, { error: 'backup_wrong' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
});

test('cms mail code: two final steps with one OTP at once: exactly one signs in', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'pub@example.com', 'publisher', { totp: false, name: 'Pub' });
  const { ch, code, base } = await start(env, 'pub@example.com');
  const body = { ...base, challenge: ch, emailOtp: code };
  const rs = await Promise.all([login(env, body), login(env, body)]);
  assert.deepEqual(rs.map((x) => x.status).sort(), [200, 401]);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(id).first()).n, 2); // the accept's and one more
});

test('cms mail code: deviceId is required on login and accept', async () => {
  const env = makeEnv();
  await member(env);
  for (const deviceId of [undefined, '', 'short', 5, `${DEVICE_ID}x`, `${DEVICE_ID.slice(0, 42)}+`]) {
    const r = await call(env, 'POST', '/v1/auth/login', { body: { email: 'ana@example.com', key: KEY, deviceId } });
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], String(deviceId));
  }
  const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
  const r = await call(env, 'POST', '/v1/setup/accept', { body: { email: 'new@example.com', code, key: KEY } });
  assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }]);
  for (const challenge of [5, 'x', 'a'.repeat(23)]) {
    const b = await login(env, { email: 'ana@example.com', key: KEY, challenge, emailOtp: '22222' });
    assert.deepEqual([b.status, b.json], [400, { error: 'bad_request' }], String(challenge));
  }
  const c = await login(env, { email: 'ana@example.com', key: KEY, challenge: 'a'.repeat(22), emailOtp: 5 });
  assert.equal(c.status, 400);
  assert.equal(env.MAILBOX.sent.length, 0);
});

test('cms accept: invitation key and password first, then the email OTP; the password is set only after the OTP', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
  // a wrong invitation key: unchanged answer, no email
  let r = await accept(env, { email: 'new@example.com', code: 'ABCDEFGHJKMNPQRS', key: KEY });
  assert.deepEqual([r.status, r.json], [400, { error: 'invite_invalid' }]);
  assert.equal(env.MAILBOX.sent.length, 0);
  // the right key: an email, no password, no session
  r = await accept(env, { email: 'new@example.com', code, key: KEY, deviceName: 'Home PC' });
  assert.equal(r.status, 401);
  assert.deepEqual([r.json.error, r.json.stage, r.json.maskedEmail], ['otp_needed', 'email', 'n•••@e•••.com']);
  assert.equal(env.MAILBOX.sent.length, 1);
  assert.equal(env.MAILBOX.sent[0].to, 'new@example.com');
  assert.match(env.MAILBOX.sent[0].text, /to accept your invitation to Mayobe Bros Admin/);
  assert.match(env.MAILBOX.sent[0].text, /Device: Home PC/);
  const emailOtp = codeOf(env.MAILBOX.sent[0]);
  const user = () => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind('new@example.com').first();
  assert.equal((await user()).pw_hash, null);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 0);
  const ch = await chRow(env, r.json.challenge);
  assert.deepEqual([ch.purpose, ch.stage], ['accept', 'email']);
  // a wrong OTP is counted and sets nothing
  const wrong = emailOtp[0] === '2' ? '33333' : '22222';
  let x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge, emailOtp: wrong });
  assert.deepEqual([x.status, x.json], [401, { error: 'email_otp_wrong' }]);
  assert.equal(await fails(env, 'acct:new@example.com'), 1);
  assert.equal((await user()).pw_hash, null);
  // no OTP: the resend, which waits a minute
  x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge });
  assert.equal(x.json.error, 'otp_wait');
  assert.equal(env.MAILBOX.sent.length, 1);
  assert.equal((await user()).pw_hash, null);
  // a wrong invitation key with the right OTP: invite_invalid
  x = await accept(env, { email: 'new@example.com', code: 'ABCDEFGHJKMNPQRS', key: KEY, challenge: r.json.challenge, emailOtp });
  assert.deepEqual([x.status, x.json], [400, { error: 'invite_invalid' }]);
  // the right OTP: password set, session started
  x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge, emailOtp });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.match(x.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.ok((await user()).pw_hash);
  assert.equal((await audits(env, 'invite.accepted')).length, 1);
  assert.equal(await fails(env, 'acct:new@example.com'), 0);
});

test('cms accept: two final steps with one OTP at once: exactly one wins', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  const r = await accept(env, { email: 'ana@example.com', code, key: KEY });
  const body = { email: 'ana@example.com', code, key: KEY, challenge: r.json.challenge, emailOtp: codeOf(env.MAILBOX.sent[0]) };
  const rs = await Promise.all([accept(env, body), accept(env, body)]);
  assert.equal(rs.filter((x) => x.status === 200).length, 1);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 1);
  assert.equal((await audits(env, 'invite.accepted')).length, 1);
});

test('cms accept: cannot go on without mail', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
  env.MAILBOX.failWith = 'E_RATE_LIMIT_EXCEEDED'; // even a transient failure opens nothing here
  const r = await accept(env, { email: 'new@example.com', code, key: KEY });
  assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable', backupAllowed: false }]);
  assert.equal((await env.DB.prepare('SELECT pw_hash FROM users WHERE email = ?').bind('new@example.com').first()).pw_hash, null);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_challenges WHERE code_hash != ''").first()).n, 0);
  // no backup or authenticator OTP form for an invite
  for (const extra of [{ backup: 'AAAA-2222-BBBBC' }, { totp: '123456' }]) {
    const x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge ?? 'a'.repeat(22), ...extra });
    assert.equal(x.status, 400);
  }
});

test('cms mail: texts escape HTML and keep device names on one line (no header injection)', async () => {
  const evil = 'Laptop\r\nBcc: x@evil.test\u0000\u0007 <script>alert(1)</script> "q" & \'s\'\u2028end';
  const c = codeEmail({ code: 'K7P3M', device: evil, at: Date.UTC(2026, 11, 9, 14, 5) });
  assert.equal(c.subject, SUBJECT);
  assert.match(c.text, /^ *K7P 3M *$/m);
  assert.match(c.text, /2026-12-09 14:05 UTC/);
  assert.match(c.text, /17:05 East Africa Time/);
  // a name with characters outside letters, digits, spaces and . - _ ' ( ) is not shown at all in the OTP email
  assert.match(c.text, /^Device: Not named$/m);
  assert.equal(c.text.includes('evil.test'), false);
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/.test(c.text), false);
  assert.equal(c.text.split('\n').some((l) => l.startsWith('Bcc')), false);
  assert.doesNotMatch(c.html, /<script/);
  assert.match(codeEmail({ code: 'K7P3M', device: "Ana's laptop (work)", at: 0 }).text, /^Device: Ana's laptop \(work\)$/m);
  const a = alertEmail({ name: 'Ana\r\nX-Evil: 1', device: evil, at: 0 });
  assert.equal(a.subject, 'New sign-in to Mayobe Bros Admin');
  assert.equal(/[\r\u0000\u2028]/.test(a.text), false);
  assert.equal(a.text.split('\n').some((l) => l.startsWith('X-Evil') || l.startsWith('Bcc')), false);
  assert.doesNotMatch(a.html, /<script/);
  assert.match(a.html, /&lt;script&gt;/);
  assert.match(alertEmail({ name: 'Ana', device: `<b> "q" & 's'`, at: 0 }).html, /&lt;b&gt; &quot;q&quot; &amp; &#39;s&#39;/);
  // the alert cuts a long device name to 40 characters too
  assert.ok(alertEmail({ name: 'Ana', device: 'x'.repeat(200), at: 0 }).text.includes(`Device: ${'x'.repeat(40)}\n`));
  for (const t of [c.text, c.html, a.text, a.html]) assert.doesNotMatch(t.split(LOGO).join(""), /http|<a\s/i); // the logo picture is the only address
  // a long device name is cut to 40 characters in the OTP email
  assert.ok(codeEmail({ code: 'K7P3M', device: 'x'.repeat(200), at: 0 }).text.includes(`Device: ${'x'.repeat(40)}\n`));
  // a subject given to sendMail is cleaned too; sendMail never throws
  const box = makeMail();
  const env = { MAIL_FROM: 'Mayobe Bros Admin <admin@example.com>', RESEND_API_KEY: 'k', MAIL_FETCH: box.fetch };
  assert.deepEqual(await sendMail(env, { to: 'a@example.com', subject: 'Hi\r\nBcc: x@y.z', text: 't', html: 'h' }), { ok: true });
  assert.equal(box.sent[0].subject, 'Hi Bcc: x@y.z');
  assert.deepEqual(await sendMail({}, { to: 'a@example.com', subject: 's', text: 't', html: 'h' }), { ok: false, code: 'E_NOT_CONFIGURED' });
});

test('cms mail: opensHatch is an allow-list of the two transient codes (E_UNKNOWN opens nothing)', () => {
  for (const c of ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED']) assert.equal(opensHatch(c), true, c);
  for (const c of ['E_UNKNOWN', 'E_VALIDATION_ERROR', 'E_NOT_CONFIGURED', 'E_BAD_REQUEST', 'E_DAILY_LIMIT_CMS', 'E_RECIPIENT_NOT_ALLOWED', 'E_SENDER_X', '', 'e_unknown', undefined, null]) {
    assert.equal(opensHatch(c), false, String(c));
  }
});

test('cms mail: oneLine drops unpaired surrogates and bidi/format controls, keeps real characters', () => {
  const ch = (...codes) => String.fromCharCode(...codes);
  const dropped = [0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff];
  for (const c of dropped) assert.equal(oneLine(`a${ch(c)}b`), 'ab', c.toString(16));
  assert.equal(oneLine(`Lap${ch(0xd800)}top${ch(0xdc00)}`), 'Laptop'); // lone high and low surrogates
  const emoji = ch(0xd83d, 0xde00); // a valid pair stays
  assert.equal(oneLine(`PC ${emoji}`), `PC ${emoji}`);
  assert.equal(oneLine('Kompyuta ya Ofisi'), 'Kompyuta ya Ofisi');
  const t = codeEmail({ code: 'K7P3M', device: `Evil${ch(0x202e)}gpj.exe`, at: 0 }).text;
  assert.equal(t.includes(ch(0x202e)), false);
});

test('cms mail code: a successful send closes an open backup hatch', async () => {
  const env = makeEnv();
  const { id } = await member(env);
  await addBackups(env, id, ['AAAA2222BBBBC']);
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  const s = await start(env); // this email goes out
  assert.equal(s.r.json.error, 'otp_needed');
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail' AND user_id = ?").bind(id).first()).n, 0);
  const y = await login(env, { ...s.base, challenge: s.ch, backup: 'AAAA-2222-BBBBC' });
  assert.equal(y.json.error, 'otp_needed');
  assert.equal(await usedBackups(env, id), 0);
});
