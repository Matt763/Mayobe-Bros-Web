// CMS Worker (cms-worker/): the emailed sign-in code on every sign-in and invite acceptance, phone codes for every role
// (owner's decisions 2026-12-09). The Email Service binding is a fake that records messages (cms-worker/test/helpers.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, codeOf, lastCodeMail, DEVICE_ID, acceptInvite, ageMail } from '../../cms-worker/test/helpers.mjs';
import { createInvite, randomCode, meOf } from '../../cms-worker/src/auth.js';
import { sha256Hex, seal, totpCode, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { codeEmail, alertEmail, sendMail, oneLine } from '../../cms-worker/src/mail.js';
import { opensHatch } from '../../cms-worker/src/challenge.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const OTHER_DEVICE = Buffer.alloc(32, 5).toString('base64url');
const MIN = 60 * 1000;
const ALPHABET = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;

const login = (env, body, ip = '203.0.113.7') => call(env, 'POST', '/v1/auth/login', { body: { deviceId: DEVICE_ID, ...body }, ip });
const accept = (env, body, ip = '203.0.113.7') => call(env, 'POST', '/v1/setup/accept', { body: { deviceId: DEVICE_ID, ...body }, ip });
const fails = async (env, key) => (await env.DB.prepare('SELECT n FROM login_fails WHERE key = ?').bind(key).first())?.n ?? 0;
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const codeMails = (env) => env.EMAIL.sent.filter((m) => codeOf(m));
const clearLocks = (env) => env.DB.prepare('DELETE FROM login_fails').run();

// A user with a password (invite accepted with the email step) and, unless totp is false, a phone code and a profile.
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
  env.EMAIL.sent.length = 0;
  return { id, secret };
}

// A TOTP code that has not been used yet (the replay guard is reset first).
async function phone(env, id, secret) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(id).run();
  return totpCode(secret, Date.now() / 1000);
}

// Step 1: the right key and no codes. Returns { r, code } with the code from the newest email to the user.
async function start(env, email = 'ana@example.com', body = {}, ip) {
  const r = await login(env, { email, key: KEY, ...body }, ip);
  return { r, code: codeOf(lastCodeMail(env, email)) };
}

test('cms mail code: the right key alone sends exactly one email to the user and answers code_needed with a challenge', async () => {
  const env = makeEnv();
  await member(env);
  const r = await login(env, { email: 'ANA@example.com ', key: KEY, device: 'Office laptop' });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'code_needed');
  assert.match(r.json.challenge, /^[A-Za-z0-9_-]{22}$/);
  assert.deepEqual(r.json.need, { totp: true, email: true });
  assert.equal(r.json.resendIn, 60);
  assert.equal(env.EMAIL.sent.length, 1);
  const m = env.EMAIL.sent[0];
  assert.equal(m.to, 'ana@example.com');
  assert.deepEqual(m.from, { email: 'admin@example.com', name: 'Mayobe Bros Admin' });
  assert.equal(m.subject, 'Your Mayobe Bros Admin sign-in code');
  assert.match(codeOf(m), ALPHABET);
  assert.match(m.text, /It works for 10 minutes\./);
  assert.match(m.text, /Office laptop/);
  assert.match(m.text, /UTC/);
  assert.match(m.text, /East Africa Time/);
  assert.match(m.text, /If this was not you, change your password and tell the owner\./);
  assert.match(m.html, new RegExp(codeOf(m).slice(0, 3)));
  for (const part of [m.text, m.html, m.subject]) {
    assert.doesNotMatch(part, /http/i);
    assert.doesNotMatch(part, /<img|<a\s|src=/i);
  }
  // only a hash of the code is stored, never the code
  const row = await env.DB.prepare('SELECT * FROM login_challenges WHERE id = ?').bind(r.json.challenge).first();
  assert.equal(row.purpose, 'login');
  assert.equal(row.device_hash, await sha256Hex(DEVICE_ID));
  assert.equal(row.expires_at - row.sent_at, 10 * MIN);
  assert.equal(row.tries, 0);
  assert.notEqual(row.code_hash, codeOf(m));
  assert.notEqual(row.code_hash, await sha256Hex(codeOf(m)));
  assert.equal(JSON.stringify(row).includes(codeOf(m)), false);
  // code_needed counts no try
  assert.equal(await fails(env, 'acct:ana@example.com'), 0);
  assert.equal(await fails(env, 'net:203.0.113.7'), 0);
  // the code is made from the 31-character alphabet without bias (every symbol shows up over many codes)
  const seen = new Set();
  for (let i = 0; i < 400; i++) for (const ch of randomCode(5)) seen.add(ch);
  assert.equal(seen.size, 31);
});

test('cms mail code: a second try within 60 s sends nothing and answers the same challenge; after 60 s a new code replaces it', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  const a = await start(env);
  const b = await start(env);
  assert.equal(b.r.status, 401);
  assert.equal(b.r.json.challenge, a.r.json.challenge);
  assert.ok(b.r.json.resendIn >= 1 && b.r.json.resendIn <= 60);
  assert.equal(codeMails(env).length, 1);
  // another device within the minute: no email, a wait
  const c = await login(env, { email: 'ana@example.com', key: KEY, deviceId: OTHER_DEVICE });
  assert.equal(c.status, 429);
  assert.equal(c.json.error, 'code_wait');
  assert.ok(c.json.retryAfter >= 1 && c.json.retryAfter <= 60);
  assert.equal(codeMails(env).length, 1);
  // a minute later a new code; the old challenge no longer works
  await env.DB.prepare('UPDATE mail_log SET at = at - ?').bind(61000).run();
  await env.DB.prepare('UPDATE login_challenges SET sent_at = sent_at - ?').bind(61000).run();
  const d = await start(env);
  assert.notEqual(d.r.json.challenge, a.r.json.challenge);
  assert.equal(codeMails(env).length, 2);
  const old = await login(env, { email: 'ana@example.com', key: KEY, challenge: a.r.json.challenge, emailCode: a.code, totp: await phone(env, id, secret) });
  assert.deepEqual([old.status, old.json], [401, { error: 'code_expired' }]);
});

test('cms mail code: the 6th code email in an hour is refused before sending; the overall daily limit answers mail_unavailable', async () => {
  const env = makeEnv();
  await member(env);
  for (let i = 0; i < 5; i++) {
    const { r } = await start(env);
    assert.equal(r.status, 401, `email ${i + 1}`);
    await env.DB.prepare('UPDATE mail_log SET at = at - ?').bind(61000).run();
    await env.DB.prepare('UPDATE login_challenges SET sent_at = sent_at - ?').bind(61000).run();
  }
  assert.equal(codeMails(env).length, 5);
  const r = await login(env, { email: 'ana@example.com', key: KEY });
  assert.equal(r.status, 429);
  assert.equal(r.json.error, 'code_wait');
  assert.ok(r.json.retryAfter > 60 && r.json.retryAfter <= 3600, String(r.json.retryAfter));
  assert.equal(codeMails(env).length, 5);

  // the daily limit for the whole team: 200 emails, counted before sending
  const env2 = makeEnv();
  await member(env2);
  const day = new Date().toISOString().slice(0, 10);
  await env2.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200) ON CONFLICT(day) DO UPDATE SET n = 200').bind(day).run();
  const full = await login(env2, { email: 'ana@example.com', key: KEY });
  assert.deepEqual([full.status, full.json], [503, { error: 'mail_unavailable' }]);
  assert.equal(env2.EMAIL.sent.length, 0);
  assert.equal((await env2.DB.prepare('SELECT COUNT(*) AS n FROM login_challenges WHERE used_at IS NULL').first()).n, 0);
});

test('cms mail code: a code works once, with the phone code, and gives a token', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  const { r, code } = await start(env);
  const ok = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code, totp: await phone(env, id, secret) });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.match(ok.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(ok.json.me.id, id);
  assert.ok((await env.DB.prepare('SELECT used_at FROM login_challenges WHERE id = ?').bind(r.json.challenge).first()).used_at > 0);
  const again = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code, totp: await phone(env, id, secret) });
  assert.deepEqual([again.status, again.json], [401, { error: 'code_expired' }]);
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'totp+email' }));
});

test('cms mail code: refused after 10 minutes, after 5 wrong tries, for another user, another device or another purpose', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  const ben = await member(env, 'ben@example.com', 'admin', { name: 'Ben' });
  const final = (extra) => login(env, { email: 'ana@example.com', key: KEY, totp: '000000', ...extra });

  // 10 minutes
  let { r, code } = await start(env);
  await env.DB.prepare('UPDATE login_challenges SET expires_at = ? WHERE id = ?').bind(Date.now() - 1, r.json.challenge).run();
  let x = await final({ challenge: r.json.challenge, emailCode: code, totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_expired' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1); // counted

  // 5 wrong tries kill the code (the lockout is cleared in between so only the code's own count shows)
  await clearLocks(env);
  await ageMail(env);
  ({ r, code } = await start(env));
  const wrong = code[0] === '2' ? '33333' : '22222';
  for (let i = 0; i < 5; i++) {
    x = await final({ challenge: r.json.challenge, emailCode: wrong });
    assert.deepEqual([x.status, x.json], [401, { error: 'code_wrong' }], `try ${i + 1}`);
    await clearLocks(env);
  }
  x = await final({ challenge: r.json.challenge, emailCode: code, totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_expired' }]);
  assert.equal((await env.DB.prepare('SELECT tries FROM login_challenges WHERE id = ?').bind(r.json.challenge).first()).tries, 5);

  // another user's challenge (Ben's code with Ana's password)
  await clearLocks(env);
  await ageMail(env);
  const b = await start(env, 'ben@example.com');
  x = await final({ challenge: b.r.json.challenge, emailCode: b.code, totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_expired' }]);
  // and it still works for Ben
  x = await login(env, { email: 'ben@example.com', key: KEY, challenge: b.r.json.challenge, emailCode: b.code, totp: await phone(env, ben.id, ben.secret) });
  assert.equal(x.status, 200);

  // another device
  await clearLocks(env);
  await ageMail(env);
  ({ r, code } = await start(env));
  x = await final({ challenge: r.json.challenge, emailCode: code, deviceId: OTHER_DEVICE, totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_expired' }]);

  // another purpose: an invite-acceptance challenge is no sign-in challenge
  await env.DB.prepare("UPDATE login_challenges SET purpose = 'accept' WHERE id = ?").bind(r.json.challenge).run();
  x = await final({ challenge: r.json.challenge, emailCode: code, totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_expired' }]);
});

test('cms mail code: lower case and k7p-3m forms are accepted; a character outside the alphabet is code_wrong and counted', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  let { r, code } = await start(env);
  let x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: `${code.slice(0, 3).toLowerCase()}-${code.slice(3).toLowerCase()}`, totp: await phone(env, id, secret) });
  assert.equal(x.status, 200);
  await ageMail(env);
  ({ r, code } = await start(env));
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: ` ${code.slice(0, 3)} ${code.slice(3)} `, totp: await phone(env, id, secret) });
  assert.equal(x.status, 200);
  await ageMail(env);
  ({ r, code } = await start(env));
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: 'O0I1L', totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_wrong' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
  assert.equal(await fails(env, 'net:203.0.113.7'), 1);
  assert.equal((await env.DB.prepare('SELECT tries FROM login_challenges WHERE id = ?').bind(r.json.challenge).first()).tries, 1);
});

test('cms mail code: every wrong code goes through the lockout and a new code never resets it', async () => {
  const env = makeEnv();
  await member(env);
  for (let i = 0; i < 4; i++) {
    await ageMail(env);
    const { r, code } = await start(env, 'ana@example.com', {}, `192.0.2.${i + 1}`);
    const wrong = code[0] === '2' ? '33333' : '22222';
    const x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: wrong, totp: '000000' }, `192.0.2.${i + 1}`);
    assert.equal(x.json.error, 'code_wrong');
  }
  assert.equal(await fails(env, 'acct:ana@example.com'), 4);
  await ageMail(env);
  const { r } = await start(env, 'ana@example.com', {}, '192.0.2.9');
  assert.equal(await fails(env, 'acct:ana@example.com'), 4); // a new code did not reset the count
  await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: '22222', totp: '000000' }, '192.0.2.9');
  const locked = await login(env, { email: 'ana@example.com', key: KEY }, '192.0.2.10');
  assert.deepEqual([locked.status, locked.json], [429, { error: 'locked', retryAfter: 900 }]);
  assert.equal((await audits(env, 'auth.locked')).length, 1);
});

test('cms mail code: a recovery code replaces the phone code OR the email code, never both; a wrong phone code is code_wrong', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  for (const c of ['AAAA2222', 'BBBB3333', 'CCCC4444']) {
    await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await sha256Hex(c)).run();
  }
  // recovery instead of the phone code
  let { r, code } = await start(env);
  let x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code, recovery: 'aaaa-2222' });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'recovery+email' }));
  // recovery instead of the email code: refused while no send failed (counted, the recovery code stays unused)
  await ageMail(env);
  ({ r } = await start(env));
  await clearLocks(env);
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, totp: await phone(env, id, secret), recovery: 'BBBB-3333' });
  assert.equal(x.status, 401);
  assert.equal(x.json.error, 'code_needed');
  assert.equal(x.json.token, undefined);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
  assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE code_hash = ?').bind(await sha256Hex('BBBB3333')).first()).used_at, null);
  // after a real (transient) send failure in the last 10 minutes it is taken
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, totp: await phone(env, id, secret), recovery: 'BBBB-3333' });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'totp+recovery' }));
  await env.DB.prepare("DELETE FROM mail_log WHERE kind = 'fail'").run();
  // only a recovery code: refused, nothing used
  await ageMail(env);
  ({ r, code } = await start(env));
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, recovery: 'CCCC-4444' });
  assert.equal(x.status, 401);
  assert.equal(x.json.error, 'code_needed');
  assert.equal(x.json.token, undefined);
  assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE code_hash = ?').bind(await sha256Hex('CCCC4444')).first()).used_at, null);
  // only the email code with TOTP on: still needs the phone
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code });
  assert.equal(x.json.error, 'code_needed');
  // all three at once: a bad request
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code, totp: '123456', recovery: 'CCCC-4444' });
  assert.deepEqual([x.status, x.json], [400, { error: 'bad_request' }]);
  // a wrong phone code with the right email code
  x = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code, totp: '000000' });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_wrong' }]);
  // a wrong key never reaches the codes
  x = await login(env, { email: 'ana@example.com', key: KEY2, challenge: r.json.challenge, emailCode: code, totp: await phone(env, id, secret) });
  assert.deepEqual([x.status, x.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await env.DB.prepare('SELECT tries FROM login_challenges WHERE id = ?').bind(r.json.challenge).first()).tries, 1);
});

test('cms mail code: every role needs the phone code; a publisher without one signs in with the email code into setup', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'pub@example.com', 'publisher', { totp: false, name: 'Pub' });
  const { r, code } = await start(env, 'pub@example.com');
  assert.deepEqual(r.json.need, { totp: false, email: true });
  const x = await login(env, { email: 'pub@example.com', key: KEY, challenge: r.json.challenge, emailCode: code });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal(x.json.me.id, id);
  assert.equal(x.json.me.setup.totpRequired, true);
  assert.equal(x.json.me.setup.totp, false);
  const gated = await call(env, 'GET', '/v1/audit', { token: x.json.token });
  assert.deepEqual([gated.status, gated.json], [403, { error: 'setup_required' }]);
  for (const role of ['owner', 'admin', 'publisher']) {
    assert.equal(meOf({ role, totp_on: 0 }).setup.totpRequired, true, role);
  }
});

// A user whose sign-in email fails with `failure` (an error code, or a function that throws). Returns the 503 answer.
async function failedSend(failure) {
  const env = makeEnv();
  const m = await member(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(m.id, await sha256Hex('AAAA2222')).run();
  if (typeof failure === 'function') env.EMAIL.send = failure;
  else env.EMAIL.failWith = failure;
  const r = await login(env, { email: 'ana@example.com', key: KEY });
  return { env, ...m, r };
}

test('cms mail code: a transient send failure answers mail_unavailable and lets phone + recovery sign in for 10 minutes', async () => {
  const transient = [['E_RATE_LIMIT_EXCEEDED'], ['E_DAILY_LIMIT_EXCEEDED'], [async () => { throw new Error('network down'); }, 'E_UNKNOWN']];
  for (const [failure, logged = failure] of transient) {
    const { env, id, secret, r } = await failedSend(failure);
    assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable' }], logged);
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM login_challenges WHERE purpose = 'login'").first()).n, 0);
    const a = await audits(env, 'mail.fail');
    assert.equal(a.length, 1);
    assert.deepEqual(JSON.parse(a[0].detail_json), { code: logged });
    assert.equal(JSON.stringify(a).includes('ana@example.com'), false);
    const x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
    assert.equal(x.status, 200, `${logged} ${JSON.stringify(x.json)}`);
    assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'totp+recovery' }));
  }
});

test('cms mail code: a setup failure (sender, recipient, plan, config, malformed) answers mail_unavailable and opens nothing', async () => {
  const permanent = [['E_RECIPIENT_NOT_ALLOWED'], ['E_RECIPIENT_PLAN_RESTRICTED'], ['E_SENDER_NOT_VERIFIED'], ['E_SENDER_DOMAIN_NOT_AVAILABLE'],
    ['E_VALIDATION_ERROR'], ['E_SOMETHING_NEW'],
    [async () => { throw new TypeError('bad'); }, 'E_BAD_REQUEST']];
  for (const [failure, logged = failure] of permanent) {
    const { env, id, secret, r } = await failedSend(failure);
    assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable' }], logged);
    assert.deepEqual(JSON.parse((await audits(env, 'mail.fail'))[0].detail_json), { code: logged });
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail'").first()).n, 0, logged);
    const x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
    assert.notEqual(x.status, 200, logged);
    assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ?').bind(id).first()).used_at, null, logged);
  }
  // no binding or no MAIL_FROM at all
  for (const over of [{ EMAIL: undefined }, { MAIL_FROM: '' }]) {
    const env = makeEnv(over);
    const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
    const r = await accept(env, { email: 'new@example.com', code, key: KEY });
    assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable' }]);
    assert.deepEqual(JSON.parse((await audits(env, 'mail.fail'))[0].detail_json), { code: 'E_NOT_CONFIGURED' });
    assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail'").first()).n, 0);
  }
});

test('cms mail code: the CMS daily cap answers mail_unavailable, audits, and never opens phone + recovery', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await sha256Hex('AAAA2222')).run();
  const day = new Date().toISOString().slice(0, 10);
  await env.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200) ON CONFLICT(day) DO UPDATE SET n = 200').bind(day).run();
  const r = await login(env, { email: 'ana@example.com', key: KEY });
  assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable' }]);
  assert.deepEqual(JSON.parse((await audits(env, 'mail.fail')).at(-1).detail_json), { code: 'E_DAILY_LIMIT_CMS' });
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail'").first()).n, 0);
  const x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
  assert.notEqual(x.status, 200);
  assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ?').bind(id).first()).used_at, null);
});

test('cms mail code: a new code from another device does not cancel the open code of this device', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  const a = await start(env);
  await env.DB.prepare('UPDATE mail_log SET at = at - ?').bind(61000).run();
  await env.DB.prepare('UPDATE login_challenges SET sent_at = sent_at - ?').bind(61000).run();
  const b = await login(env, { email: 'ana@example.com', key: KEY, deviceId: OTHER_DEVICE });
  assert.equal(b.json.error, 'code_needed');
  assert.notEqual(b.json.challenge, a.r.json.challenge);
  const x = await login(env, { email: 'ana@example.com', key: KEY, challenge: a.r.json.challenge, emailCode: a.code, totp: await phone(env, id, secret) });
  assert.equal(x.status, 200, JSON.stringify(x.json));
});

test('cms mail code: a race loser never spends a recovery code (the email code is claimed first)', async () => {
  const env = makeEnv();
  const { id } = await member(env);
  for (const c of ['AAAA2222', 'BBBB3333']) await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await sha256Hex(c)).run();
  const { r, code } = await start(env);
  const body = (rc) => ({ email: 'ana@example.com', key: KEY, challenge: r.json.challenge, emailCode: code, recovery: rc });
  const rs = await Promise.all([login(env, body('AAAA-2222')), login(env, body('BBBB-3333'))]);
  assert.deepEqual(rs.map((x) => x.status).sort(), [200, 401]);
  const used = (await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NOT NULL').bind(id).first()).n;
  assert.equal(used, 1);
});

test('cms mail code: phone + recovery without a challenge works only within 10 minutes of a failed send', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await sha256Hex('AAAA2222')).run();
  // no failed send: treated as a first step (a code email goes out), the recovery code is not used
  let x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
  assert.equal(x.json.error, 'code_needed');
  assert.equal(codeMails(env).length, 1);
  assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ?').bind(id).first()).used_at, null);
  // a failed send 11 minutes ago is too old
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - 11 * MIN).run();
  await ageMail(env);
  x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
  assert.equal(x.json.error, 'code_needed');
  // a wrong recovery code after a failed send is code_wrong and counted
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  await clearLocks(env);
  x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'ZZZZ-9999' });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_wrong' }]);
  assert.equal(await fails(env, 'acct:ana@example.com'), 1);
});

test('cms mail code: two final steps with one code at once: exactly one signs in', async () => {
  const env = makeEnv();
  const { id } = await member(env, 'pub@example.com', 'publisher', { totp: false, name: 'Pub' });
  const { r, code } = await start(env, 'pub@example.com');
  const body = { email: 'pub@example.com', key: KEY, challenge: r.json.challenge, emailCode: code };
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
    const b = await login(env, { email: 'ana@example.com', key: KEY, challenge, emailCode: '22222', totp: '000000' });
    assert.deepEqual([b.status, b.json], [400, { error: 'bad_request' }], String(challenge));
  }
  const c = await login(env, { email: 'ana@example.com', key: KEY, emailCode: 5 });
  assert.equal(c.status, 400);
  assert.equal(env.EMAIL.sent.length, 0);
});

test('cms accept: invite code and key first, then the email code; the password is set only after the code', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
  // a wrong invite code: unchanged answer, no email
  let r = await accept(env, { email: 'new@example.com', code: 'ABCDEFGHJK', key: KEY });
  assert.deepEqual([r.status, r.json], [400, { error: 'invite_invalid' }]);
  assert.equal(env.EMAIL.sent.length, 0);
  // the right invite code: an email, no password, no session
  r = await accept(env, { email: 'new@example.com', code, key: KEY, device: 'Home PC' });
  assert.equal(r.status, 401);
  assert.equal(r.json.error, 'code_needed');
  assert.deepEqual(r.json.need, { totp: false, email: true });
  assert.equal(env.EMAIL.sent.length, 1);
  assert.equal(env.EMAIL.sent[0].to, 'new@example.com');
  assert.match(env.EMAIL.sent[0].text, /Home PC/);
  const emailCode = codeOf(env.EMAIL.sent[0]);
  const user = () => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind('new@example.com').first();
  assert.equal((await user()).pw_hash, null);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 0);
  const ch = await env.DB.prepare('SELECT purpose FROM login_challenges WHERE id = ?').bind(r.json.challenge).first();
  assert.equal(ch.purpose, 'accept');
  // a sign-in challenge is no use here, a wrong code is counted and sets nothing
  const wrong = emailCode[0] === '2' ? '33333' : '22222';
  let x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge, emailCode: wrong });
  assert.deepEqual([x.status, x.json], [401, { error: 'code_wrong' }]);
  assert.equal(await fails(env, 'acct:new@example.com'), 1);
  assert.equal((await user()).pw_hash, null);
  // no code: still code_needed
  x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge });
  assert.equal(x.json.error, 'code_needed');
  assert.equal((await user()).pw_hash, null);
  // a wrong invite code with the right email code: invite_invalid
  x = await accept(env, { email: 'new@example.com', code: 'ABCDEFGHJK', key: KEY, challenge: r.json.challenge, emailCode });
  assert.deepEqual([x.status, x.json], [400, { error: 'invite_invalid' }]);
  // the right code: password set, session started
  x = await accept(env, { email: 'new@example.com', code, key: KEY, challenge: r.json.challenge, emailCode });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.match(x.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.ok((await user()).pw_hash);
  assert.equal((await audits(env, 'invite.accepted')).length, 1);
  assert.equal(await fails(env, 'acct:new@example.com'), 0);
});

test('cms accept: two final steps with one code at once: exactly one wins', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' });
  const r = await accept(env, { email: 'ana@example.com', code, key: KEY });
  const body = { email: 'ana@example.com', code, key: KEY, challenge: r.json.challenge, emailCode: codeOf(env.EMAIL.sent[0]) };
  const rs = await Promise.all([accept(env, body), accept(env, body)]);
  assert.equal(rs.filter((x) => x.status === 200).length, 1);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first()).n, 1);
  assert.equal((await audits(env, 'invite.accepted')).length, 1);
});

test('cms accept: cannot go on without mail', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
  env.EMAIL.failWith = 'E_RECIPIENT_NOT_ALLOWED';
  const r = await accept(env, { email: 'new@example.com', code, key: KEY });
  assert.deepEqual([r.status, r.json], [503, { error: 'mail_unavailable' }]);
  assert.equal((await env.DB.prepare('SELECT pw_hash FROM users WHERE email = ?').bind('new@example.com').first()).pw_hash, null);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM login_challenges').first()).n, 0);
  // no recovery or phone code form for an invite
  const x = await accept(env, { email: 'new@example.com', code, key: KEY, recovery: 'AAAA-2222', totp: '123456' });
  assert.equal(x.status, 400);
});

test('cms mail: texts escape HTML and keep device names on one line (no header injection)', async () => {
  const evil = 'Laptop\r\nBcc: x@evil.test\u0000\u0007 <script>alert(1)</script> "q" & \'s\'\u2028end';
  const c = codeEmail({ code: 'K7P3M', device: evil, at: Date.UTC(2026, 11, 9, 14, 5) });
  assert.equal(c.subject, 'Your Mayobe Bros Admin sign-in code');
  assert.match(c.text, /^ *K7P 3M *$/m);
  assert.match(c.text, /2026-12-09 14:05 UTC/);
  assert.match(c.text, /17:05 East Africa Time/);
  const line = c.text.split('\n').find((l) => l.includes('Laptop'));
  assert.ok(line.includes('Bcc: x@evil.test'), line); // kept as text, on the same line
  assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f\u2028\u2029]/.test(c.text), false);
  assert.equal(c.text.split('\n').some((l) => l.startsWith('Bcc')), false);
  assert.doesNotMatch(c.html, /<script/);
  assert.match(c.html, /&lt;script&gt;/);
  assert.match(c.html, /&quot;q&quot; &amp; &#39;s&#39;/);
  const a = alertEmail({ name: 'Ana\r\nX-Evil: 1', device: evil, at: 0 });
  assert.equal(a.subject, 'New sign-in to Mayobe Bros Admin');
  assert.equal(/[\r\u0000\u2028]/.test(a.text), false);
  assert.equal(a.text.split('\n').some((l) => l.startsWith('X-Evil') || l.startsWith('Bcc')), false);
  assert.doesNotMatch(a.html, /<script/);
  for (const t of [c.text, c.html, a.text, a.html]) assert.doesNotMatch(t, /http|<a\s|<img/i);
  // a long device name is cut to 80 characters
  assert.ok(codeEmail({ code: 'K7P3M', device: 'x'.repeat(200), at: 0 }).text.includes(`${'x'.repeat(80)}\n`));
  // a subject given to sendMail is cleaned too; sendMail never throws
  const sent = [];
  const env = { MAIL_FROM: 'Mayobe Bros Admin <admin@example.com>', EMAIL: { send: async (m) => { sent.push(m); return {}; } } };
  assert.deepEqual(await sendMail(env, { to: 'a@example.com', subject: 'Hi\r\nBcc: x@y.z', text: 't', html: 'h' }), { ok: true });
  assert.equal(sent[0].subject, 'Hi Bcc: x@y.z');
  assert.deepEqual(await sendMail({}, { to: 'a@example.com', subject: 's', text: 't', html: 'h' }), { ok: false, code: 'E_NOT_CONFIGURED' });
});

test('cms mail: opensHatch is an allow-list of the three transient codes', () => {
  for (const c of ['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED', 'E_UNKNOWN']) assert.equal(opensHatch(c), true, c);
  for (const c of ['E_VALIDATION_ERROR', 'E_NOT_CONFIGURED', 'E_BAD_REQUEST', 'E_DAILY_LIMIT_CMS', 'E_RECIPIENT_NOT_ALLOWED', 'E_SENDER_X', '', 'e_unknown', undefined, null]) {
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

test('cms mail code: a successful send closes an open phone + recovery hatch', async () => {
  const env = makeEnv();
  const { id, secret } = await member(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(id, await sha256Hex('AAAA2222')).run();
  await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(id, Date.now() - MIN).run();
  const { r } = await start(env); // this email goes out
  assert.equal(r.json.error, 'code_needed');
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM mail_log WHERE kind = 'fail' AND user_id = ?").bind(id).first()).n, 0);
  const x = await login(env, { email: 'ana@example.com', key: KEY, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
  assert.notEqual(x.status, 200);
  const y = await login(env, { email: 'ana@example.com', key: KEY, challenge: r.json.challenge, totp: await phone(env, id, secret), recovery: 'AAAA-2222' });
  assert.equal(y.json.error, 'code_needed');
  assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ?').bind(id).first()).used_at, null);
});
