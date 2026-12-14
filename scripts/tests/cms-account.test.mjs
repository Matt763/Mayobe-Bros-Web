// CMS Worker: why a session ended (session_ends, migration 0010) and new recovery codes from the Account screen
// (POST /v1/me/recovery). Task 15.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite, signIn, ageMail } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, totpCode, newTotpSecret, sha256Hex, hmacHex } from '../../cms-worker/src/crypto.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const WRONG = Buffer.alloc(32, 8).toString('base64url');
const LAPTOP = Buffer.alloc(32, 11).toString('base64url');
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;
const DAY = 24 * 3600 * 1000;

const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const row = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
const fails = async (env, email) => (await env.DB.prepare('SELECT n FROM login_fails WHERE key = ?').bind(`acct:${email}`).first())?.n ?? 0;

// A user with setup finished (password from the invite, TOTP and profile in the database).
async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY, deviceName: `${name} PC` });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const id = r.json.me.id;
  const secret = newTotpSecret();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(secret, env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, email, secret, token: r.json.token };
}

async function team(env) {
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  return { owner, pub };
}

async function signInOn(env, who, deviceId, device = 'Laptop') {
  await ageMail(env);
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(who.id).run();
  const r = await signIn(env, { email: who.email, key: KEY, deviceId, deviceName: device, totp: await totpCode(who.secret, Date.now() / 1000) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.token;
}

const freshTotp = async (env, who) => {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(who.id).run();
  return totpCode(who.secret, Date.now() / 1000);
};

test('cms session ends: a deactivated person\'s token answers account_off; after a reset only signed_out', async () => {
  const env = makeEnv();
  const { owner, pub } = await team(env);
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } })).status, 200);
  let r = await call(env, 'GET', '/v1/posts', { token: pub.token });
  assert.deepEqual([r.status, r.json], [401, { error: 'account_off' }]);
  r = await call(env, 'GET', '/v1/me', { token: pub.token });
  assert.deepEqual([r.status, r.json], [401, { error: 'account_off' }]);
  // the reason is kept by token hash only (no user id, no token)
  const ends = (await env.DB.prepare('SELECT * FROM session_ends').all()).results;
  assert.equal(ends.length, 1);
  assert.deepEqual(Object.keys(ends[0]).sort(), ['at', 'reason', 'token_hash']);
  assert.equal(ends[0].token_hash, await sha256Hex(pub.token));
  assert.equal(ends[0].reason, 'deactivated');

  // reset: the person must set up again, the old token is only signed_out
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: true } })).status, 200);
  const t2 = await signInOn(env, pub, LAPTOP);
  assert.equal((await call(env, 'POST', `/v1/team/${pub.id}/reset`, { token: owner.token })).status, 200);
  r = await call(env, 'GET', '/v1/me', { token: t2 });
  assert.deepEqual([r.status, r.json], [401, { error: 'signed_out' }]);
  assert.equal((await env.DB.prepare("SELECT reason FROM session_ends WHERE token_hash = ?").bind(await sha256Hex(t2)).first()).reason, 'reset');

  // an unknown token is signed_out as before
  r = await call(env, 'GET', '/v1/me', { token: 'A'.repeat(43) });
  assert.deepEqual([r.status, r.json], [401, { error: 'signed_out' }]);
});

test('cms session ends: a removed device answers device_removed (own removal and the owner\'s)', async () => {
  const env = makeEnv();
  const { owner, pub } = await team(env);
  const laptop = await signInOn(env, pub, LAPTOP, 'Laptop');
  const devs = (await call(env, 'GET', '/v1/me/devices', { token: pub.token })).json.devices;
  const lap = devs.find((d) => d.name === 'Laptop');
  assert.equal((await call(env, 'DELETE', `/v1/team/${pub.id}/devices/${lap.id}`, { token: owner.token })).status, 204);
  let r = await call(env, 'GET', '/v1/me', { token: laptop });
  assert.deepEqual([r.status, r.json], [401, { error: 'device_removed' }]);
  // the other device still works; removing it from itself ends this very session with the same reason
  const first = devs.find((d) => d.current);
  assert.equal((await call(env, 'DELETE', `/v1/me/devices/${first.id}`, { token: pub.token })).status, 204);
  r = await call(env, 'GET', '/v1/me/sessions', { token: pub.token });
  assert.deepEqual([r.status, r.json], [401, { error: 'device_removed' }]);
  // a refused removal (not theirs) records nothing
  const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM session_ends').first()).n;
  const ownerDev = (await call(env, 'GET', '/v1/me/devices', { token: owner.token })).json.devices[0];
  const pub2 = await signInOn(env, pub, LAPTOP, 'Laptop');
  assert.equal((await call(env, 'DELETE', `/v1/me/devices/${ownerDev.id}`, { token: pub2 })).status, 403);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM session_ends').first()).n, before);
});

test('cms session ends: rows older than 30 days are ignored and pruned', async () => {
  const env = makeEnv();
  const { owner, pub } = await team(env);
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } })).status, 200);
  await env.DB.prepare('UPDATE session_ends SET at = at - ?').bind(31 * DAY).run();
  const r = await call(env, 'GET', '/v1/me', { token: pub.token });
  assert.deepEqual([r.status, r.json], [401, { error: 'signed_out' }]);
  // the next recorded end prunes the old row
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: true } })).status, 200);
  const t = await signInOn(env, pub, LAPTOP);
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } })).status, 200);
  const rows = (await env.DB.prepare('SELECT token_hash FROM session_ends').all()).results;
  assert.deepEqual(rows.map((x) => x.token_hash), [await sha256Hex(t)]);
});

test('cms team: a role change keeps setupDone true (TOTP is needed by every role)', async () => {
  const env = makeEnv();
  const { owner, pub } = await team(env);
  for (const role of ['admin', 'publisher']) {
    const r = await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { role } });
    assert.deepEqual([r.status, r.json.role, r.json.setupDone], [200, role, true]);
  }
  const t = await signInOn(env, pub, LAPTOP);
  // past the setup gate (a publisher's 403 is the role check, not setup_required)
  assert.deepEqual((await call(env, 'GET', '/v1/audit', { token: t })).json, { error: 'forbidden' });
});

test('cms account: POST /v1/me/recovery needs the password key and a current phone code; gives 10 new codes', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(pub.id, await sha256Hex('OLDCODE1')).run();
  const r = await call(env, 'POST', '/v1/me/recovery', { token: pub.token, body: { key: KEY, totp: await freshTotp(env, pub) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.recoveryCodes.length, 10);
  for (const c of r.json.recoveryCodes) assert.match(c, CODE_RE);
  const stored = (await env.DB.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').bind(pub.id).all()).results.map((x) => x.code_hash);
  assert.equal(stored.length, 10);
  assert.ok(!stored.includes(await sha256Hex('OLDCODE1')));
  assert.ok(stored.includes(await hmacHex(env.PEPPER, `rk:${pub.id}:${r.json.recoveryCodes[0].replaceAll('-', '')}`)));
  assert.ok(!stored.includes(await sha256Hex(r.json.recoveryCodes[0].replaceAll('-', ''))));
  // the person is told (the owner too)
  assert.deepEqual(env.MAILBOX.sent.filter((m) => /New backup one-time passwords/.test(m.subject)).map((m) => m.to).sort(), ['owner@example.com', 'pub@example.com']);
  // the gate waits for "I saved them"; then everything opens again
  assert.equal((await row(env, pub.id)).recovery_acked, 0);
  let g = await call(env, 'GET', '/v1/audit', { token: pub.token });
  assert.deepEqual([g.status, g.json], [403, { error: 'setup_required' }]);
  assert.equal((await call(env, 'GET', '/v1/me', { token: pub.token })).json.setup.recoveryAcked, false);
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: pub.token })).status, 200);
  g = await call(env, 'GET', '/v1/audit', { token: pub.token });
  assert.deepEqual([g.status, g.json], [403, { error: 'forbidden' }]); // the role check: the gate is open again
  const [a] = await audits(env, 'recovery.regenerate');
  assert.equal(a.actor_id, pub.id);
  assert.ok(!r.json.recoveryCodes.some((c) => a.detail_json.includes(c)));
});

test('cms account: POST /v1/me/recovery refuses a wrong key, a wrong phone code and a recovery code as proof (counted)', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  const recov = 'ABCD-EFGH-JKMNP';
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(pub.id, await hmacHex(env.PEPPER, `rk:${pub.id}:ABCDEFGHJKMNP`)).run();
  const post = (body) => call(env, 'POST', '/v1/me/recovery', { token: pub.token, body });

  let r = await post({ key: WRONG, totp: await freshTotp(env, pub) });
  assert.equal(r.status, 401);
  assert.equal(await fails(env, pub.email), 1);
  const good = await freshTotp(env, pub);
  r = await post({ key: KEY, totp: good === '000000' ? '111111' : '000000' });
  assert.equal(r.status, 401);
  assert.equal(await fails(env, pub.email), 2);
  // a backup OTP is never proof here, and it stays unused
  r = await post({ key: KEY, backup: recov });
  assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }]);
  r = await post({ key: KEY, totp: recov });
  assert.equal(r.status, 401);
  assert.equal(await fails(env, pub.email), 3);
  assert.equal((await env.DB.prepare('SELECT used_at FROM recovery_codes WHERE user_id = ?').bind(pub.id).first()).used_at ?? null, null);
  // shape
  for (const body of [{ key: KEY }, { totp: '123456' }, { key: 'short', totp: '123456' }, { key: KEY, totp: 5 }, { key: KEY, totp: '123456', x: 1 }]) {
    r = await post(body);
    assert.ok([400, 401].includes(r.status), JSON.stringify(body));
  }
  assert.equal((await row(env, pub.id)).recovery_acked, 1);
  assert.equal((await audits(env, 'recovery.regenerate')).length, 0);
  // ten failures lock the account: the right proof then gets 429
  for (let i = 0; i < 7; i++) await post({ key: WRONG, totp: '000000' });
  r = await post({ key: KEY, totp: await freshTotp(env, pub) });
  assert.equal(r.status, 429);
});

test('cms account: POST /v1/me/recovery ends every other session of the user (signed_out); the issuing one can still ack', async () => {
  const env = makeEnv();
  const { owner, pub } = await team(env);
  const laptop = await signInOn(env, pub, LAPTOP);
  const r = await call(env, 'POST', '/v1/me/recovery', { token: pub.token, body: { key: KEY, totp: await freshTotp(env, pub) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  // the other computer's session is gone: no reason recorded, so it is a plain signed_out everywhere
  for (const [m, p] of [['POST', '/v1/setup/recovery-regenerate'], ['POST', '/v1/setup/recovery-ack'], ['GET', '/v1/me']]) {
    const x = await call(env, m, p, { token: laptop });
    assert.deepEqual([x.status, x.json], [401, { error: 'signed_out' }], `${m} ${p}`);
  }
  assert.equal(await env.DB.prepare('SELECT 1 FROM session_ends WHERE token_hash = ?').bind(await sha256Hex(laptop)).first(), null);
  // other users' sessions are untouched
  assert.equal((await call(env, 'GET', '/v1/me', { token: owner.token })).status, 200);
  // the issuing session keeps working and can say the codes are saved
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: pub.token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/me', { token: pub.token })).json.setup.recoveryAcked, true);
});

test('cms account: setup/recovery-regenerate and recovery-ack answer only the issuing session or a later sign-in', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  const r = await call(env, 'POST', '/v1/me/recovery', { token: pub.token, body: { key: KEY, totp: await freshTotp(env, pub) } });
  assert.equal(r.status, 200);
  const u = await row(env, pub.id);
  assert.ok(u.recovery_session && u.recovery_at > 0);
  // a session older than the issue that is not the issuer (as a race could leave one) is refused
  const old = 'B'.repeat(43);
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE user_id = ?').bind(pub.id).first();
  const copy = { ...s, id: 'old-session', token_hash: await sha256Hex(old), created_at: u.recovery_at - 1000 };
  const cols = Object.keys(copy);
  await env.DB.prepare(`INSERT INTO sessions (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).bind(...cols.map((k) => copy[k])).run();
  let x = await call(env, 'POST', '/v1/setup/recovery-regenerate', { token: old });
  assert.deepEqual([x.status, x.json], [409, { error: 'not_allowed' }]);
  x = await call(env, 'POST', '/v1/setup/recovery-ack', { token: old });
  assert.deepEqual([x.status, x.json], [409, { error: 'not_allowed' }]);
  assert.equal((await row(env, pub.id)).recovery_acked, 0);
  // the issuing session may regenerate (the app was closed before "I saved them")
  x = await call(env, 'POST', '/v1/setup/recovery-regenerate', { token: pub.token });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  // a later sign-in (it gave the password and the phone code) may too
  const later = await signInOn(env, pub, LAPTOP);
  x = await call(env, 'POST', '/v1/setup/recovery-regenerate', { token: later });
  assert.equal(x.status, 200, JSON.stringify(x.json));
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: later })).status, 200);
});
