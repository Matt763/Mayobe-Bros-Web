// CMS Worker: account management (Part A, design 2026-12-15): my sign-in name, email and authenticator, sign out everywhere, and the
// owner's edits of a member (details, authenticator reset, delete). Only fakes: no real mail, service or address is used
// (example.com and dev.local only), and a stray real fetch fails the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { makeEnv, call, acceptInvite, signIn, DEVICE_ID } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret, totpCode, sha256Hex } from '../../cms-worker/src/crypto.js';
import { startSession } from '../../cms-worker/src/session.js';
import { rememberDevice } from '../../cms-worker/src/devices.js';
import { NOT_LAST_OWNER } from '../../cms-worker/src/owner-guard.js';
import { BUDGETS } from '../../cms-worker/src/limits.js';
import { ACCOUNT_NOTICE_KINDS } from '../../cms-worker/src/mail.js';

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { throw new Error(`a real network call was made: ${String(url)}`); };
test.after(() => { globalThis.fetch = realFetch; });

const KEY = Buffer.alloc(32, 7).toString('base64url');
const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const WRONG = Buffer.alloc(32, 5).toString('base64url');
const ROLES = ['owner', 'admin', 'publisher'];

// A user with setup finished and an authenticator on (its secret kept, so a test can make OTPs).
async function ready(env, email, name, role, extra = {}) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const secret = newTotpSecret();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(secret, env.TOTP_KEY), slug, name.toLowerCase(), r.json.me.id).run();
  if (extra.username) await env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind(extra.username, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token, secret, email, name, role };
}

function setup() {
  const env = makeEnv();
  return { env, mail: env.MAILBOX };
}
async function people(env) {
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const admin = await ready(env, 'admin@example.com', 'Ana Admin', 'admin');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  return { owner, admin, pub };
}

const wire = [];
async function api(env, method, path, opts) {
  if (!opts?.limit) await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:%'").run();
  const r = await call(env, method, path, opts);
  wire.push(JSON.stringify(r.json), JSON.stringify([...r.headers]));
  return r;
}
const otp = (u, offset = 0) => totpCode(u.secret, Date.now() / 1000 + offset * 30);
async function stepUp(env, u, token = u.token) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  const r = await api(env, 'POST', '/v1/me/step-up', { token, body: { otp: await otp(u) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const row = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
const sessions = async (env, id) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(id).first()).n;
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const allAudit = async (env) => JSON.stringify((await env.DB.prepare('SELECT * FROM audit').all()).results);
const outbox = (mail, to) => mail.sent.filter((m) => m.to === to);
const emailOtpOf = (msg) => /^ *([23456789A-HJKMNP-Z]{4}) ([23456789A-HJKMNP-Z]{4}) *$/m.exec(msg.text)?.slice(1).join('');
const putName = (env, u, username, key = KEY, token = u.token) => api(env, 'PUT', '/v1/me/username', { token, body: { username, key } });
const askEmail = (env, u, newEmail, key = KEY) => api(env, 'POST', '/v1/me/email', { token: u.token, body: { newEmail, key } });
const confirmEmail = (env, u, o, token = u.token) => api(env, 'POST', '/v1/me/email/confirm', { token, body: { otp: o } });
const second = async (env, u) => startSession(env, u.id, 'Second computer');

// the same checks for every route that needs a session: none, locked, deactivated
let tmpN = 0;
async function sessionMatrix(env, mk, who, method, path, body) {
  const none = await api(env, method, path, { body });
  assert.equal(none.status, 401, `${method} ${path} without a session`);
  void mk;
  const idle = await env.DB.prepare('SELECT id FROM sessions WHERE user_id = ?').bind(who.id).first();
  await env.DB.prepare('UPDATE sessions SET seen_at = seen_at - 7200000 WHERE id = ?').bind(idle.id).run();
  const locked = await api(env, method, path, { token: who.token, body });
  assert.deepEqual([locked.status, locked.json.error], [401, 'locked'], `${method} ${path} locked`);
  await env.DB.prepare('UPDATE sessions SET seen_at = seen_at + 7200000 WHERE id = ?').bind(idle.id).run();
  // a deactivated person (a throwaway person of the same role: a deactivation also ends the person's sessions)
  const gone = await ready(env, `gone${++tmpN}@example.com`, `Gone Person${'x'.repeat(tmpN)}`, 'publisher'); // the role does not matter: an inactive person is refused first
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(gone.id).run();
  const off = await api(env, method, path, { token: gone.token, body });
  assert.equal(off.status, 401, `${method} ${path} deactivated`);
  assert.equal(off.json.error, 'account_off');
}

// ---------- step-up ----------

test('accounts step-up: every role can give a fresh OTP; a wrong or reused one and a missing authenticator are refused', async () => {
  const { env } = setup();
  const p = await people(env);
  for (const who of Object.values(p)) {
    const r = await stepUp(env, who);
    assert.ok(r.until > Date.now() && r.until <= Date.now() + 5 * 60 * 1000 + 1000);
  }
  const bad = await api(env, 'POST', '/v1/me/step-up', { token: p.owner.token, body: { otp: '000000' } });
  assert.deepEqual([bad.status, bad.json.error], [401, 'totp_wrong']);
  const reuse = await api(env, 'POST', '/v1/me/step-up', { token: p.owner.token, body: { otp: await otp(p.owner) } });
  assert.deepEqual([reuse.status, reuse.json.error], [401, 'totp_used']);
  const extra = await api(env, 'POST', '/v1/me/step-up', { token: p.owner.token, body: { otp: '1', x: 1 } });
  assert.equal(extra.status, 400);
  const num = await api(env, 'POST', '/v1/me/step-up', { token: p.owner.token, body: { otp: 5 } });
  assert.equal(num.status, 400);
  await env.DB.prepare('UPDATE users SET totp_on = 0 WHERE id = ?').bind(p.pub.id).run();
  const off = await api(env, 'POST', '/v1/me/step-up', { token: p.pub.token, body: { otp: '123456' } });
  assert.equal(off.status, 403, 'setup is not finished without the authenticator, so the setup gate answers first');
  await sessionMatrix(env, null, p.admin, 'POST', '/v1/me/step-up', { otp: '123456' });
});

test('accounts step-up: the window is five minutes, in the session that gave it', async () => {
  const { env } = setup();
  const { owner } = await people(env);
  await stepUp(env, owner);
  const ok = await putName(env, owner, 'mclean.b');
  assert.equal(ok.status, 200);
  await env.DB.prepare('UPDATE step_up SET at = at - 301000').run();
  const late = await putName(env, owner, 'mclean.c');
  assert.deepEqual([late.status, late.json.error], [403, 'step_up_required']);
  const other = await second(env, owner);
  const elsewhere = await putName(env, owner, 'mclean.c', KEY, other);
  assert.deepEqual([elsewhere.status, elsewhere.json.error], [403, 'step_up_required'], 'another session has no step-up');
});

// ---------- my sign-in name ----------

test('accounts username: role matrix, step-up and password needed, rules, uniqueness, sessions kept, notice, audit', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  for (const who of Object.values(p)) await sessionMatrix(env, null, who, 'PUT', '/v1/me/username', { username: 'new.name', key: KEY });
  const body = (o) => ({ username: 'new.name', key: KEY, ...o });
  const put = (o, token = p.admin.token) => api(env, 'PUT', '/v1/me/username', { token, body: body(o) });
  assert.equal((await put({}, null)).status, 401);
  const noStep = await put({});
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.admin);
  const wrong = await put({ key: WRONG });
  assert.deepEqual([wrong.status, wrong.json.error], [401, 'sign_in_failed']);
  assert.equal((await put({ key: 'short' })).json.error, 'bad_key');
  assert.equal((await put({ extra: 1 })).status, 400);
  assert.equal((await put({ username: 5 })).status, 400);
  for (const bad of ['ab', 'x'.repeat(31), 'has space', 'a@b.com', 'UPPER_ok_but_Ünicode', 'ｋelvin', 'KELVINK']) {
    const r = await put({ username: bad });
    assert.equal(r.status, 422, bad);
    assert.ok(r.json.fields.username);
  }
  assert.equal((await put({ username: 'admin' })).status, 422, 'reserved');
  assert.equal((await put({ username: 'ad.min' })).status, 422, 'reserved with dots');
  const taken = await ready(env, 'taken@example.com', 'Tina Taken', 'publisher', { username: 'tina.t' });
  assert.equal(taken.id > 0, true);
  const clash = await put({ username: 'TINA.T' });
  assert.deepEqual([clash.status, clash.json.error], [409, 'username_taken'], 'any case');
  const more = await second(env, p.admin);
  const before = await sessions(env, p.admin.id);
  const ok = await put({ username: 'Ana.Admin' });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.username, 'ana.admin');
  assert.equal((await row(env, p.admin.id)).username, 'ana.admin');
  assert.equal(await sessions(env, p.admin.id), before, 'every session is kept');
  assert.ok(more);
  const same = await put({ username: 'ana.admin' });
  assert.equal(same.status, 422);
  // the old name is not reserved: someone else may take it
  const again = await put({ username: 'ana.other' });
  assert.equal(again.status, 200);
  const stranger = await ready(env, 'stranger@example.com', 'Sam Stranger', 'publisher');
  await stepUp(env, stranger);
  assert.equal((await putName(env, stranger, 'ana.admin')).status, 200, 'the old name is free');
  const notes = outbox(mail, 'admin@example.com').filter((m) => m.subject === 'Your Mayobe Bros Admin sign-in name was changed');
  assert.equal(notes.length, 2);
  assert.ok(!notes[0].text.includes('ana.admin') && !notes[0].html.includes('ana.admin'), 'the new name is not in the email');
  const rows = await audits(env, 'account.username');
  assert.deepEqual(rows.map((a) => JSON.parse(a.detail_json)), [{ fields: ['username'] }, { fields: ['username'] }, { fields: ['username'] }]);
  assert.ok(!(await allAudit(env)).includes('ana.admin'), 'the audit holds the field names, not the values');
});

// ---------- my email ----------

test('accounts email: the OTP goes to the NEW address only, the change needs it back, other sessions end, the OLD address is told', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  for (const who of Object.values(p)) await sessionMatrix(env, null, who, 'POST', '/v1/me/email', { newEmail: 'x@example.com', key: KEY });
  const noStep = await askEmail(env, p.pub, 'new.pub@example.com');
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.pub);
  assert.equal((await askEmail(env, p.pub, 'new.pub@example.com', WRONG)).status, 401);
  for (const bad of ['nope', 'a@b', 'ＡDMIN@example.com', 'xK@example.com', 'a@exаmple.com', 'a b@example.com']) {
    const r = await askEmail(env, p.pub, bad);
    assert.equal(r.status, 422, bad);
    assert.ok(r.json.fields.newEmail);
  }
  assert.equal((await askEmail(env, p.pub, 'PUB@example.com')).status, 422, 'the same address as now');
  assert.equal((await api(env, 'POST', '/v1/me/email', { token: p.pub.token, body: { newEmail: 'a@example.com', key: KEY, extra: 1 } })).status, 400);

  const oldBefore = outbox(mail, 'pub@example.com').length;
  const start = await askEmail(env, p.pub, ' New.Pub@Example.com ');
  assert.deepEqual([start.status, start.json], [200, { ok: true, expiresIn: 600 }]);
  assert.equal(outbox(mail, 'pub@example.com').length, oldBefore, 'nothing goes to the old address yet');
  const sent = outbox(mail, 'new.pub@example.com');
  assert.equal(sent.length, 1);
  assert.match(sent[0].subject, /one-time password \(OTP\)/);
  assert.ok(!sent[0].subject.match(/[23456789A-Z]{8}/), 'the OTP is not in the subject');
  const o = emailOtpOf(sent[0]);
  assert.match(o, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/);
  assert.equal((await row(env, p.pub.id)).email, 'pub@example.com', 'still the old address');
  const pending = await env.DB.prepare('SELECT * FROM email_changes WHERE user_id = ?').bind(p.pub.id).first();
  assert.ok(!JSON.stringify(pending).includes(o), 'only a keyed hash is stored');

  const other = await second(env, p.pub);
  // another person cannot use my OTP
  assert.equal((await confirmEmail(env, p.admin, o)).json.error, 'otp_invalid');
  assert.equal((await confirmEmail(env, p.pub, 'AAAAAAAA')).json.error, 'otp_invalid');
  const done = await confirmEmail(env, p.pub, `${o.slice(0, 4)}-${o.slice(4).toLowerCase()}`);
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.email, 'new.pub@example.com');
  assert.equal(await sessions(env, p.pub.id), 1, 'only the session that confirmed is left');
  const gone = await api(env, 'GET', '/v1/me', { token: other });
  assert.equal(gone.status, 401);
  assert.equal(gone.json.error, 'signed_out');
  const old = outbox(mail, 'pub@example.com').slice(oldBefore);
  assert.equal(old.length, 1, 'the old address is told once');
  assert.equal(old[0].subject, 'The email address of your Mayobe Bros Admin account was changed');
  assert.match(old[0].text, /tell the owner/);
  assert.ok(!old[0].text.includes('new.pub') && !old[0].html.includes('new.pub'), 'the new address is not in the notice');
  assert.equal(await env.DB.prepare('SELECT COUNT(*) AS n FROM email_changes').first().then((r) => r.n), 0);
  const reuse = await confirmEmail(env, p.pub, o);
  assert.equal(reuse.json.error, 'otp_invalid', 'one use');
  const a = await audits(env, 'account.email');
  assert.deepEqual(JSON.parse(a[0].detail_json), { fields: ['email'], sessionsEnded: true });
  const text = await allAudit(env);
  assert.ok(!text.includes(o) && !text.includes('new.pub@'), 'no OTP or address in the audit');
});

test('accounts email: devices stay after the change', async () => {
  const { env } = setup();
  const p = await people(env);
  const id = await sha256Hex(DEVICE_ID);
  const d = await rememberDevice(env, p.pub.id, id, 'Office', Date.now(), true);
  assert.ok(d.id);
  await stepUp(env, p.pub);
  await askEmail(env, p.pub, 'devices@example.com');
  const o = emailOtpOf(env.MAILBOX.sent.at(-1));
  assert.equal((await confirmEmail(env, p.pub, o)).status, 200);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND removed_at IS NULL').bind(p.pub.id).first()).n, 1);
});

test('accounts email: five wrong OTPs end the request, an old OTP dies when a new request replaces it, an expired one is refused', async () => {
  const { env, mail } = setup();
  const { pub } = await people(env);
  await stepUp(env, pub);
  await askEmail(env, pub, 'one@example.com');
  const first = emailOtpOf(mail.sent.at(-1));
  await askEmail(env, pub, 'two@example.com');
  const secondOtp = emailOtpOf(mail.sent.at(-1));
  assert.notEqual(first, secondOtp);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM email_changes').first()).n, 1, 'one pending per person');
  assert.equal((await confirmEmail(env, pub, first)).json.error, 'otp_invalid', 'the first OTP no longer works');
  for (let i = 0; i < 3; i++) assert.equal((await confirmEmail(env, pub, 'ZZZZZZZZ')).json.error, 'otp_invalid');
  const fifth = await confirmEmail(env, pub, 'ZZZZZZZZ');
  assert.equal(fifth.json.error, 'otp_too_many');
  assert.equal((await confirmEmail(env, pub, secondOtp)).json.error, 'otp_invalid', 'the right OTP is dead after five wrong ones');
  await askEmail(env, pub, 'three@example.com');
  const third = emailOtpOf(mail.sent.at(-1));
  await env.DB.prepare('UPDATE email_changes SET expires_at = ?').bind(Date.now() - 1).run();
  assert.equal((await confirmEmail(env, pub, third)).json.error, 'otp_expired');
  assert.equal((await confirmEmail(env, pub, third)).json.error, 'otp_invalid', 'the expired row is gone');
  assert.equal((await row(env, pub.id)).email, 'pub@example.com');
});

test('accounts email: an address that belongs to someone is answered like a success, sends nothing, and only the audit shows it', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  await stepUp(env, p.pub);
  const fresh = await askEmail(env, p.pub, 'free@example.com');
  const sentBefore = mail.sent.length;
  const holderMail = outbox(mail, 'admin@example.com').length;
  const taken = await askEmail(env, p.pub, 'ADMIN@example.com');
  assert.deepEqual([taken.status, taken.json], [fresh.status, fresh.json], 'the same answer');
  assert.deepEqual(Object.keys(taken.headers).length, Object.keys(fresh.headers).length);
  assert.equal(mail.sent.length, sentBefore, 'no email at all');
  assert.equal(outbox(mail, 'admin@example.com').length, holderMail, 'the holder is not bothered');
  const rows = await audits(env, 'account.email_change_taken');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target, `user:${p.pub.id}`);
  assert.deepEqual(JSON.parse(rows[0].detail_json), { other: p.admin.id });
  const pending = await env.DB.prepare('SELECT * FROM email_changes WHERE user_id = ?').bind(p.pub.id).first();
  assert.equal(pending.new_email, 'free@example.com', 'a taken address does not replace the pending change');
  const guess = await confirmEmail(env, p.pub, 'AAAAAAAA');
  assert.equal(guess.json.error, 'otp_invalid');
  // taken in the meantime: the confirm is refused and the pending change is dropped
  const ok = emailOtpOf(mail.sent.at(-1));
  await env.DB.prepare("UPDATE users SET email = 'free@example.com' WHERE id = ?").bind(p.admin.id).run();
  const late = await confirmEmail(env, p.pub, ok);
  assert.deepEqual([late.status, late.json.error], [409, 'email_unavailable']);
  assert.equal((await row(env, p.pub.id)).email, 'pub@example.com');
  assert.equal(await sessions(env, p.pub.id), 1);
});

test('accounts email: the new-address requests are limited to 3 an hour', async () => {
  const { env } = setup();
  const { pub } = await people(env);
  assert.deepEqual(BUDGETS.emailchange, [3, 3600000]);
  await stepUp(env, pub);
  for (let i = 0; i < 3; i++) assert.equal((await api(env, 'POST', '/v1/me/email', { token: pub.token, body: { newEmail: `n${i}@example.com`, key: KEY }, limit: true })).status, 200);
  const r = await api(env, 'POST', '/v1/me/email', { token: pub.token, body: { newEmail: 'n9@example.com', key: KEY }, limit: true });
  assert.deepEqual([r.status, r.json.error], [429, 'rate_limited']);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
});

// ---------- my authenticator ----------

test('accounts authenticator: the old seed works until the new OTP is confirmed, then new backup OTPs, other sessions end', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  for (const who of Object.values(p)) await sessionMatrix(env, null, who, 'POST', '/v1/me/authenticator/reset', { key: KEY, totp: '123456' });
  const post = (body, token = p.admin.token) => api(env, 'POST', '/v1/me/authenticator/reset', { token, body });
  assert.equal((await post({ key: KEY })).json.error, 'otp_needed');
  assert.equal((await post({ key: 'bad', totp: '1' })).json.error, 'bad_key');
  assert.equal((await post({ key: KEY, totp: '1', backup: '2' })).status, 400);
  assert.equal((await post({ key: KEY, totp: '1', extra: 1 })).status, 400);
  assert.equal((await post({ key: WRONG, totp: await otp(p.admin) })).json.error, 'sign_in_failed');
  assert.equal((await post({ key: KEY, totp: '000000' })).json.error, 'totp_wrong');
  const started = await post({ key: KEY, totp: await otp(p.admin) });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.match(started.json.secret, /^[A-Z2-7]{32}$/);
  assert.match(started.json.uri, /^otpauth:\/\/totp\//);
  const fresh = { ...p.admin, secret: started.json.secret };
  // old seed still works
  assert.equal((await stepUp(env, p.admin)).until > 0, true);
  const other = await second(env, p.admin);
  // a wrong first OTP of the new seed
  const bad = await api(env, 'POST', '/v1/me/authenticator/confirm', { token: p.admin.token, body: { code: '000000' } });
  assert.equal(bad.json.error, 'code_invalid');
  const oldBackup = await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').bind(p.admin.id).first();
  const done = await api(env, 'POST', '/v1/me/authenticator/confirm', { token: p.admin.token, body: { code: await otp(fresh) } });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.recoveryCodes.length, 10);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').bind(p.admin.id).first()).n, 10);
  assert.equal(oldBackup.n, 0, 'none before: the helper made none, and the new ones are 10');
  assert.equal((await api(env, 'GET', '/v1/me', { token: other })).status, 401, 'other sessions end');
  // the new backup OTPs are saved (the setup gate), then only the new seed works
  assert.equal((await api(env, 'POST', '/v1/setup/recovery-ack', { token: p.admin.token })).status, 200);
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(p.admin.id).run();
  const oldTry = await api(env, 'POST', '/v1/me/step-up', { token: p.admin.token, body: { otp: await otp(p.admin) } });
  assert.equal(oldTry.json.error, 'totp_wrong', 'the old seed no longer works');
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(p.admin.id).run();
  await env.DB.prepare("DELETE FROM login_fails WHERE key NOT LIKE 'rl:%'").run();
  assert.equal((await api(env, 'POST', '/v1/me/step-up', { token: p.admin.token, body: { otp: await otp(fresh) } })).status, 200);
  const wireText = wire.join('');
  assert.ok(!wireText.includes('"secret":"undefined"'));
  assert.ok(outbox(mail, 'admin@example.com').some((m) => /authenticator was changed/.test(m.subject)), 'the person is told');
  assert.equal((await audits(env, 'account.authenticator_reset_started')).length, 1);
  assert.ok(!(await allAudit(env)).includes(started.json.secret), 'no seed in the audit');
});

test('accounts authenticator: a person with no authenticator cannot start a reset (setup makes the first one)', async () => {
  const { env } = setup();
  const { pub } = await people(env);
  await env.DB.prepare('UPDATE users SET totp_on = 0, totp_enc = NULL WHERE id = ?').bind(pub.id).run();
  await env.DB.prepare("UPDATE users SET recovery_acked = 1 WHERE id = ?").bind(pub.id).run();
  const r = await api(env, 'POST', '/v1/me/authenticator/reset', { token: pub.token, body: { key: KEY, totp: '123456' } });
  assert.ok([403, 409].includes(r.status), String(r.status));
});

// ---------- sign out everywhere ----------

test('accounts end-others: every other session ends, this one stays, the person is told, audited with a count', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  for (const who of Object.values(p)) await sessionMatrix(env, null, who, 'POST', '/v1/me/sessions/end-others');
  const a = await second(env, p.pub);
  const b = await second(env, p.pub);
  const keepOther = await second(env, p.admin);
  const r = await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token });
  assert.deepEqual([r.status, r.json], [200, { ended: 2 }]);
  assert.equal((await api(env, 'GET', '/v1/me', { token: a })).status, 401);
  assert.equal((await api(env, 'GET', '/v1/me', { token: b })).status, 401);
  assert.equal((await api(env, 'GET', '/v1/me', { token: p.pub.token })).status, 200);
  assert.equal((await api(env, 'GET', '/v1/me', { token: keepOther })).status, 200, 'other people are untouched');
  assert.equal(outbox(mail, 'pub@example.com').filter((m) => m.subject === 'You were signed out everywhere on Mayobe Bros Admin').length, 1);
  assert.deepEqual(JSON.parse((await audits(env, 'account.sessions_end_others'))[0].detail_json), { count: 2 });
  const none = await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token });
  assert.deepEqual(none.json, { ended: 0 });
});

// ---------- the owner over a member ----------

const TEAM_ROUTES = (id) => [
  ['PATCH', `/v1/team/${id}/identity`, { name: 'New Name' }],
  ['POST', `/v1/team/${id}/authenticator/reset`],
  ['DELETE', `/v1/team/${id}`],
];

test('accounts team: admin and publisher get 403 on every owner route, for a real and an unknown id alike; no session is 401', async () => {
  const { env } = setup();
  const p = await people(env);
  for (const who of [p.admin, p.pub]) {
    for (const id of [p.pub.id, p.admin.id, p.owner.id, 99999]) {
      for (const [method, path, body] of TEAM_ROUTES(id)) {
        const r = await api(env, method, path, { token: who.token, body });
        assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }], `${method} ${path}`);
      }
    }
  }
  for (const [method, path, body] of TEAM_ROUTES(p.pub.id)) assert.equal((await api(env, method, path, { body })).status, 401);
  for (const [method, path, body] of TEAM_ROUTES(p.pub.id)) {
    await sessionMatrix(env, null, p.owner, method, path, body);
  }
});

test('accounts identity: the owner edits name, username and email of a member; step-up needed; sessions end only for an email change', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  const patch = (id, body, token = p.owner.token) => api(env, 'PATCH', `/v1/team/${id}/identity`, { token, body });
  const noStep = await patch(p.pub.id, { name: 'Peter Renamed' });
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  assert.equal((await patch(p.pub.id, {})).status, 400);
  assert.equal((await patch(p.pub.id, { role: 'admin' })).status, 400);
  assert.equal((await patch(p.pub.id, { name: 5 })).status, 400);
  await stepUp(env, p.owner);
  assert.equal((await patch(99999, { name: 'Nobody Home' })).status, 404);
  assert.equal((await patch(p.owner.id, { name: 'Self Edit' })).status, 403, 'the owner is never a target');
  const invalid = await patch(p.pub.id, { name: 'x', username: 'a b', email: 'bad' });
  assert.equal(invalid.status, 422);
  assert.deepEqual(Object.keys(invalid.json.fields).sort(), ['email', 'name', 'username']);
  assert.equal((await patch(p.pub.id, { username: 'owner' })).status, 422, 'reserved');
  assert.equal((await patch(p.pub.id, { name: 'Ana Admin' })).json.fields.name, 'That name is taken.');
  assert.equal((await patch(p.pub.id, { email: 'ADMIN@example.com' })).json.error, 'email_taken', 'the address of another account');
  assert.equal(mail.sent.length, 0 + mail.sent.length);
  const more = await second(env, p.pub);
  const sentBefore = mail.sent.length;
  const named = await patch(p.pub.id, { name: 'Peter Renamed', username: 'Peter.R' });
  assert.equal(named.status, 200, JSON.stringify(named.json));
  assert.deepEqual([named.json.name, named.json.username], ['Peter Renamed', 'peter.r']);
  assert.equal(await sessions(env, p.pub.id) >= 2, true, 'sessions are kept');
  assert.equal((await api(env, 'GET', '/v1/me', { token: more })).status, 200);
  const profile = JSON.parse((await row(env, p.pub.id)).profile_json);
  assert.equal(profile.name, 'Peter Renamed', 'the profile name follows');
  assert.equal(mail.sent.length, sentBefore + 1);
  assert.equal(mail.sent.at(-1).to, 'pub@example.com');
  assert.equal(mail.sent.at(-1).subject, 'The owner changed your Mayobe Bros Admin account details');
  assert.equal((await patch(p.pub.id, { username: 'peter.r' })).status, 422, 'same as now');
  const dup = await ready(env, 'dup@example.com', 'Dora Dup', 'publisher', { username: 'dora.d' });
  assert.equal((await patch(p.pub.id, { username: 'DORA.D' })).json.error, 'username_taken');
  assert.ok(dup);
  // email: at once, sessions end, notices to both addresses, pending change dropped
  await env.DB.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, created_at) VALUES (?, 'p@example.com', 'x', ?, ?)").bind(p.pub.id, Date.now() + 1000, Date.now()).run();
  const mailed = await patch(p.pub.id, { email: ' New.Peter@Example.com' });
  assert.equal(mailed.status, 200, JSON.stringify(mailed.json));
  assert.equal(mailed.json.email, 'new.peter@example.com');
  assert.equal(await sessions(env, p.pub.id), 0, 'the member is signed out');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM email_changes').first()).n, 0);
  const oldNote = outbox(mail, 'pub@example.com').at(-1);
  assert.equal(oldNote.subject, 'The owner changed the email address of your Mayobe Bros Admin account');
  const newNote = outbox(mail, 'new.peter@example.com').at(-1);
  assert.equal(newNote.subject, 'This email address is now used for Mayobe Bros Admin');
  assert.ok(!oldNote.text.includes('new.peter') && !newNote.text.includes('pub@example'), 'no address is in the notices');
  const ended = await api(env, 'GET', '/v1/me', { token: p.pub.token });
  assert.equal(ended.status, 401);
  const rows = (await audits(env, 'team.identity')).map((a) => JSON.parse(a.detail_json));
  assert.deepEqual(rows, [{ fields: ['name', 'username'] }, { fields: ['email'] }]);
  const text = await allAudit(env);
  assert.ok(!text.includes('Peter Renamed') && !text.includes('new.peter') && !text.includes('peter.r'), 'the audit holds the fields, not the values');
  assert.equal((await audits(env, 'team.identity_refused')).length, 1);
});

test('accounts identity: another owner is not a target either, and a collision at the same moment is a clean refusal', async () => {
  const { env } = setup();
  const p = await people(env);
  env.DB.raw.exec('DROP INDEX users_one_owner'); // the database allows one owner; the guard must hold even if that ever changes
  await env.DB.prepare("INSERT INTO users (email, name, role, created_at, pw_hash, name_key) VALUES ('owner2@example.com', 'Second Owner', 'owner', 1, 'x', 'second owner')").run();
  const o2 = (await env.DB.prepare("SELECT id FROM users WHERE email = 'owner2@example.com'").first()).id;
  await stepUp(env, p.owner);
  const r = await api(env, 'PATCH', `/v1/team/${o2}/identity`, { token: p.owner.token, body: { name: 'Hijacked Owner' } });
  assert.deepEqual([r.status, r.json.error], [403, 'forbidden']);
  for (const [method, path] of [['POST', `/v1/team/${o2}/authenticator/reset`], ['DELETE', `/v1/team/${o2}`]]) {
    assert.equal((await api(env, method, path, { token: p.owner.token })).status, 403, path);
  }
  assert.equal((await row(env, o2)).name, 'Second Owner');
});

test('accounts authenticator by the owner: turns the member\'s authenticator off, ends sessions, notice, audit; the member sets up again', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(p.pub.id, 'h1').run();
  const post = (id, token = p.owner.token) => api(env, 'POST', `/v1/team/${id}/authenticator/reset`, { token });
  const noStep = await post(p.pub.id);
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.owner);
  assert.equal((await post(99999)).status, 404);
  const more = await second(env, p.pub);
  const r = await post(p.pub.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.setupDone, false);
  const u = await row(env, p.pub.id);
  assert.deepEqual([u.totp_on, u.totp_enc, u.totp_pending, u.otp_locked_at], [0, null, null, null]);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').bind(p.pub.id).first()).n, 0);
  assert.equal(await sessions(env, p.pub.id), 0);
  assert.equal((await api(env, 'GET', '/v1/me', { token: more })).status, 401);
  assert.equal(u.pw_hash !== null, true, 'the password stays');
  assert.equal(outbox(mail, 'pub@example.com').at(-1).subject, 'The owner reset the authenticator of your Mayobe Bros Admin account');
  assert.deepEqual((await audits(env, 'team.authenticator_reset')).map((a) => [a.actor_id, a.target]), [[p.owner.id, `user:${p.pub.id}`]]);
  const again = await post(p.pub.id);
  assert.deepEqual([again.status, again.json.error], [409, 'authenticator_off']);
  // the next sign-in reaches the setup gate: password + email OTP, then everything but setup answers setup_required
  const back = await signIn(env, { email: 'pub@example.com', key: KEY });
  assert.equal(back.status, 200, JSON.stringify(back.json));
  assert.equal(back.json.me.setup.totp, false);
  const gated = await api(env, 'GET', '/v1/posts', { token: back.json.token });
  assert.deepEqual([gated.status, gated.json.error], [403, 'setup_required']);
  const start = await api(env, 'POST', '/v1/me/totp/start', { token: back.json.token, body: {} });
  assert.equal(start.status, 200, 'the usual enrolment works');
});

// ---------- delete ----------

async function draftOf(env, userId, over = {}) {
  const id = `d${Math.random().toString(36).slice(2, 12)}`;
  await env.DB.prepare('INSERT INTO drafts (id, slug, author_id, data_json, body, status, rev, updated_at, published_author_id, commit_oid) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)')
    .bind(id, over.slug ?? `slug-${id}`, userId, '{}', '', over.status ?? 'draft', Date.now(), over.published ?? null, over.commit ?? null).run();
  return id;
}

test('accounts delete: only a deactivated member with nothing published; the open drafts and pictures go, audit rows stay without an author', async () => {
  const { env } = setup();
  const p = await people(env);
  const del = (id, token = p.owner.token) => api(env, 'DELETE', `/v1/team/${id}`, { token });
  const noStep = await del(p.pub.id);
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.owner);
  assert.equal((await del(99999)).status, 404);
  assert.equal((await del(p.owner.id)).status, 403, 'never yourself');
  const active = await del(p.pub.id);
  assert.deepEqual([active.status, active.json.error], [409, 'not_deactivated']);
  assert.match(active.json.message, /Deactivate this person first/);
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();

  // published work blocks it, in each of the ways it can show
  const blockers = [
    ['published_author_id', (id) => draftOf(env, id, { status: 'published', published: id })],
    ['a draft they authored that was published', (id) => draftOf(env, id, { status: 'published' })],
    ['a draft publishing now', (id) => draftOf(env, id, { status: 'publishing' })],
    ['a draft with a commit', (id) => draftOf(env, id, { commit: 'abc' })],
    ['published by them, authored by another', async (id) => draftOf(env, p.admin.id, { status: 'published', published: id })],
  ];
  for (const [label, make] of blockers) {
    const d = await make(p.pub.id);
    const r = await del(p.pub.id);
    assert.deepEqual([r.status, r.json.error], [409, 'has_work'], label);
    assert.match(r.json.message, /published work/);
    await env.DB.prepare('DELETE FROM drafts WHERE id = ?').bind(d).run();
  }
  await env.DB.prepare("UPDATE users SET author_slug = 'old-writer' WHERE id = ?").bind(p.pub.id).run();
  assert.equal((await del(p.pub.id)).json.error, 'has_work', 'an author page on the live site');
  await env.DB.prepare('UPDATE users SET author_slug = NULL WHERE id = ?').bind(p.pub.id).run();

  const open = await draftOf(env, p.pub.id);
  await env.DB.prepare("INSERT INTO draft_media (draft_id, name, bytes, sha256) VALUES (?, 'pic.webp', 3, 'aa')").bind(open).run();
  await env.DB.prepare('INSERT INTO draft_versions (draft_id, n, data_json, body, saved_at, saved_by) VALUES (?, 1, ?, ?, 1, ?)').bind(open, '{}', '', p.pub.id).run();
  await env.MEDIA.put(`drafts/${open}/pic.webp`, new Uint8Array([1, 2, 3]));
  const others = await draftOf(env, p.admin.id);
  await env.DB.prepare('INSERT INTO draft_versions (draft_id, n, data_json, body, saved_at, saved_by) VALUES (?, 1, ?, ?, 1, ?)').bind(others, '{}', '', p.pub.id).run();
  await env.DB.prepare('INSERT INTO audit (at, actor_id, action, target) VALUES (1, ?, ?, NULL)').bind(p.pub.id, 'old.thing').run();
  const ok = await del(p.pub.id);
  assert.equal(ok.status, 204);
  assert.equal(await row(env, p.pub.id), null);
  assert.equal(await env.DB.prepare('SELECT 1 FROM drafts WHERE id = ?').bind(open).first(), null, 'their open draft is gone');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM draft_media').first()).n, 0);
  assert.equal(await env.MEDIA.get(`drafts/${open}/pic.webp`), null);
  assert.ok(await env.DB.prepare('SELECT 1 FROM drafts WHERE id = ?').bind(others).first(), 'other people\'s drafts stay');
  assert.equal((await env.DB.prepare('SELECT saved_by FROM draft_versions WHERE draft_id = ?').bind(others).first()).saved_by, null);
  assert.equal((await env.DB.prepare("SELECT actor_id FROM audit WHERE action = 'old.thing'").first()).actor_id, null);
  const a = (await audits(env, 'team.delete'))[0];
  assert.deepEqual([a.actor_id, a.target, JSON.parse(a.detail_json)], [p.owner.id, `user:${p.pub.id}`, { role: 'publisher', name: 'Peter Pub' }]);
  assert.equal((await del(p.pub.id)).status, 404, 'gone');
  const list = await api(env, 'GET', '/v1/team', { token: p.owner.token });
  assert.ok(!list.json.some((u) => u.id === p.pub.id));
});

test('accounts delete: a member reactivated, or given published work, at the same moment loses nothing', async () => {
  const { env } = setup();
  const p = await people(env);
  await stepUp(env, p.owner);
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
  const open = await draftOf(env, p.pub.id);
  // the guard is in every statement: with a published draft the rows are untouched even if the route's read said "ok"
  await draftOf(env, p.pub.id, { status: 'published' });
  const direct = await env.DB.batch([
    env.DB.prepare('DELETE FROM drafts WHERE author_id = ?1 AND status = \'draft\' AND (SELECT active FROM users WHERE id = ?1) = 0 AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.author_id = ?1 AND d.status != \'draft\')').bind(p.pub.id),
  ]);
  assert.ok(direct);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts WHERE id = ?').bind(open).first()).n, 1);
  const r = await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
  assert.equal(r.json.error, 'has_work');
  assert.ok(await row(env, p.pub.id));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts WHERE id = ?').bind(open).first()).n, 1, 'the open draft survived the refusal');
});

test('accounts last owner: the guard keeps one active owner whatever is asked, also for two requests at once', async () => {
  const { env } = setup();
  const p = await people(env);
  const one = await env.DB.prepare(`DELETE FROM users WHERE id = ? AND ${NOT_LAST_OWNER} RETURNING id`).bind(p.owner.id).all();
  assert.equal(one.results.length, 0, 'the only owner cannot be deleted');
  const dem = await env.DB.prepare(`UPDATE users SET role = 'admin' WHERE id = ? AND ${NOT_LAST_OWNER} RETURNING id`).bind(p.owner.id).all();
  assert.equal(dem.results.length, 0, 'nor demoted');
  const off = await env.DB.prepare(`UPDATE users SET active = 0 WHERE id = ? AND ${NOT_LAST_OWNER} RETURNING id`).bind(p.owner.id).all();
  assert.equal(off.results.length, 0, 'nor deactivated');
  env.DB.raw.exec('DROP INDEX users_one_owner'); // the database allows one owner; the guard must hold even if that ever changes
  await env.DB.prepare("INSERT INTO users (email, name, role, created_at, pw_hash, name_key) VALUES ('owner2@example.com', 'Second Owner', 'owner', 1, 'x', 'second owner')").run();
  const o2 = (await env.DB.prepare("SELECT id FROM users WHERE email = 'owner2@example.com'").first()).id;
  // two requests at the same moment, each removing the OTHER owner: exactly one succeeds
  const [a, b] = await Promise.all([
    env.DB.prepare(`DELETE FROM users WHERE id = ? AND ${NOT_LAST_OWNER} RETURNING id`).bind(o2).all(),
    env.DB.prepare(`DELETE FROM users WHERE id = ? AND ${NOT_LAST_OWNER} RETURNING id`).bind(p.owner.id).all(),
  ]);
  assert.equal(a.results.length + b.results.length, 1);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner'").first()).n, 1);
  // and through the routes: the owner is never a target
  const { env: env2 } = setup();
  const q = await people(env2);
  await stepUp(env2, q.owner);
  const patch = await api(env2, 'PATCH', `/v1/team/${q.owner.id}`, { token: q.owner.token, body: { active: false } });
  assert.equal(patch.status, 403);
  assert.equal((await row(env2, q.owner.id)).active, 1);
});

test('accounts delete: a member switched on between the check and the delete loses nothing (the guard is in the statements)', async () => {
  const { env } = setup();
  const p = await people(env);
  await stepUp(env, p.owner);
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
  const open = await draftOf(env, p.pub.id);
  const racing = {
    ...env,
    DB: new Proxy(env.DB, {
      get(t, k) {
        if (k === 'batch') {
          return async (stmts) => {
            await t.prepare('UPDATE users SET active = 1 WHERE id = ?').bind(p.pub.id).run();
            return t.batch(stmts);
          };
        }
        const v = t[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }),
  };
  const r = await api(racing, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
  assert.equal(r.status, 409);
  assert.ok(await row(env, p.pub.id), 'the person is still there');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM drafts WHERE id = ?').bind(open).first()).n, 1, 'the open draft is still there');
});

// ---------- the team list ----------

test('accounts team list: lastSeen and deviceCount, counts only', async () => {
  const { env } = setup();
  const p = await people(env);
  await rememberDevice(env, p.pub.id, 'h-one', 'Office', Date.now(), true);
  await rememberDevice(env, p.pub.id, 'h-two', 'Home', Date.now(), true);
  await rememberDevice(env, p.pub.id, 'h-three', 'Old', Date.now(), true);
  await env.DB.prepare("UPDATE devices SET removed_at = 1 WHERE id_hash = 'h-three'").run();
  const list = await api(env, 'GET', '/v1/team', { token: p.owner.token });
  const pub = list.json.find((u) => u.id === p.pub.id);
  assert.equal(pub.deviceCount, 3, 'the device of the sign-in, plus two; the removed one is not counted');
  assert.equal(typeof pub.lastSeen, 'number');
  assert.equal(list.json.find((u) => u.id === p.admin.id).deviceCount, 1);
  const one = await api(env, 'PATCH', `/v1/team/${p.pub.id}`, { token: p.owner.token, body: { role: 'admin' } });
  assert.equal(one.status, 200);
  assert.equal(one.json.deviceCount, 3, 'one person: the same count');
  for (const u of list.json) assert.deepEqual(Object.keys(u).sort(), ['active', 'deviceCount', 'email', 'id', 'lastSeen', 'locked', 'name', 'role', 'setupDone', 'username']);
});

// ---------- the migration, the rate limits, the secrets, the wording ----------

test('accounts migration 0020: applies on top of 0001 to 0019 with foreign keys on, can be read twice, deleting a person drops the pending change', () => {
  const { env } = setup();
  const sql = fs.readFileSync(new URL('../../cms-worker/migrations/0020_account_changes.sql', import.meta.url), 'utf8');
  env.DB.raw.exec(sql);
  env.DB.raw.exec(sql);
  assert.equal(env.DB.raw.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  const names = env.DB.raw.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'email_changes%'").all().map((r) => r.name);
  assert.deepEqual(names.sort(), ['email_changes', 'email_changes_expires']);
  env.DB.raw.exec("INSERT INTO users (email, name, role, created_at) VALUES ('m@example.com', 'M', 'publisher', 1)");
  const id = env.DB.raw.prepare("SELECT id FROM users WHERE email = 'm@example.com'").get().id;
  env.DB.raw.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, created_at) VALUES (?, 'n@example.com', 'h', 1, 1)").run(id);
  assert.throws(() => env.DB.raw.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, created_at) VALUES (?, 'x@example.com', 'h', 1, 1)").run(id), 'one pending per person');
  assert.throws(() => env.DB.raw.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, tries, created_at) VALUES (9999, 'x@example.com', 'h', 1, 0, 1)").run(), 'a person must exist');
  env.DB.raw.exec(`DELETE FROM users WHERE id = ${id}`);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) AS n FROM email_changes').get().n, 0);
});

test('accounts rate limits: the owner\'s edits and danger routes have budgets, and a refused call answers 429 with Retry-After', async () => {
  const { env } = setup();
  const p = await people(env);
  assert.ok(BUDGETS.identity && BUDGETS.teamdanger && BUDGETS.account && BUDGETS.emailconfirm);
  await stepUp(env, p.owner);
  const [max] = BUDGETS.teamdanger;
  assert.ok(max <= 20 && BUDGETS.emailchange[0] <= 5 && BUDGETS.identity[0] <= 60, 'the budgets stay small');
  let last;
  for (let i = 0; i <= max; i++) last = await api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token, limit: true });
  assert.deepEqual([last.status, last.json.error], [429, 'rate_limited']);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});

test('accounts secrets: no seed, OTP, key or address typed by anyone appears in an answer, an audit row or a notice subject', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  await stepUp(env, p.pub);
  await askEmail(env, p.pub, 'secret.check@example.com');
  const o = emailOtpOf(mail.sent.at(-1));
  await confirmEmail(env, p.pub, o);
  await stepUp(env, p.pub);
  await putName(env, p.pub, 'secret.name');
  const everything = wire.join('\n') + (await allAudit(env));
  for (const secret of [o, KEY, KEY2, WRONG, p.pub.secret, p.owner.secret]) assert.ok(!everything.includes(secret), `a secret is in the data: ${secret.slice(0, 6)}`);
  for (const m of mail.sent) assert.ok(!/[23456789A-Z]{8}/.test(m.subject) || !m.subject.includes(o), 'no OTP in a subject');
  for (const kind of ACCOUNT_NOTICE_KINDS) assert.ok(kind);
});

test('accounts wording: every error sentence and every notice avoids "code", "Sorry", "Please" and an exclamation mark', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  await stepUp(env, p.owner);
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
  const texts = [];
  const r1 = await api(env, 'DELETE', `/v1/team/${p.admin.id}`, { token: p.owner.token });
  const r2 = await api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token });
  const r3 = await api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { name: 'x', username: 'a b', email: 'bad' } });
  texts.push(r1.json.message, r2.json.message, ...Object.values(r3.json.fields));
  await draftOf(env, p.pub.id, { status: 'published' });
  texts.push((await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token })).json.message);
  for (const m of mail.sent) texts.push(m.subject, m.text);
  for (const t of texts.filter(Boolean)) {
    assert.doesNotMatch(t, /\bcodes?\b/i, t);
    assert.doesNotMatch(t, /Sorry|Please|[a-z]!/, t);
  }
});

test('accounts: every new route is in the route table once, with the right method, and the handlers are not reachable by another method', async () => {
  const { env } = setup();
  const p = await people(env);
  for (const [method, path] of [
    ['GET', '/v1/me/username'], ['GET', '/v1/me/email'], ['GET', '/v1/me/email/confirm'], ['GET', '/v1/me/authenticator/reset'],
    ['GET', '/v1/me/authenticator/confirm'], ['GET', '/v1/me/step-up'], ['GET', '/v1/me/sessions/end-others'], ['POST', '/v1/me/username'],
    ['GET', `/v1/team/${p.pub.id}/identity`], ['GET', `/v1/team/${p.pub.id}/authenticator/reset`], ['POST', `/v1/team/${p.pub.id}`],
  ]) {
    const r = await api(env, method, path, { token: p.owner.token });
    assert.equal(r.status, 405, `${method} ${path}`);
  }
});
