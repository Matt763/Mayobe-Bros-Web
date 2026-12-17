// CMS Worker (cms-worker/): remembered devices, new-device alerts, removing a device (owner's decisions 2026-12-09).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { devMail } from '../../cms-worker/dev.mjs';
import { DatabaseSync } from 'node:sqlite';
import { makeEnv, call, codeOf, DEVICE_ID, acceptInvite, signIn, ageMail } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { sha256Hex, seal, totpCode, newTotpSecret } from '../../cms-worker/src/crypto.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const LAPTOP = Buffer.alloc(32, 11).toString('base64url');
const PHONE = Buffer.alloc(32, 12).toString('base64url');
const MIGRATIONS = new URL('../../cms-worker/migrations/', import.meta.url);
const ALERT = 'New sign-in to Mayobe Bros Admin';

const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const LOGO = 'https://mayobebros.com/assets/email/logo.png';
const alerts = (env) => env.MAILBOX.sent.filter((m) => m.subject === ALERT);

// A user with setup finished (password from the invite, TOTP and profile in the database).
async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY, deviceName: `${name} first PC` });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const id = r.json.me.id;
  const secret = newTotpSecret();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(secret, env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, email, secret, token: r.json.token };
}

async function signInOn(env, who, deviceId, device = 'Laptop') {
  await ageMail(env);
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(who.id).run();
  const r = await signIn(env, { email: who.email, key: KEY, deviceId, deviceName: device, totp: await totpCode(who.secret, Date.now() / 1000) });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json.token;
}

async function team(env) {
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  const admin = await ready(env, 'admin@example.com', 'Ana Admin', 'admin');
  env.MAILBOX.sent.length = 0;
  return { owner, pub, admin };
}

test('cms devices: every migration applies in order on a fresh database', () => {
  const db = new DatabaseSync(':memory:');
  const names = fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort();
  assert.ok(names.includes('0013_login_update.sql'));
  names.forEach((n, i) => assert.ok(n.startsWith(String(i + 1).padStart(4, '0')), n));
  for (const n of names) db.exec(fs.readFileSync(new URL(n, MIGRATIONS), 'utf8'));
  const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.deepEqual(cols('login_challenges'), ['id', 'user_id', 'purpose', 'code_hash', 'device_hash', 'sent_at', 'expires_at', 'tries', 'used_at', 'stage', 'factor']);
  assert.deepEqual(cols('devices'), ['id', 'user_id', 'id_hash', 'name', 'first_at', 'last_at', 'removed_at', 'email_ok_at']);
  assert.ok(cols('sessions').includes('device_id'));
  for (const c of ['full_at', 'unlock_fails']) assert.ok(cols('sessions').includes(c), c);
  assert.throws(() => db.exec("INSERT INTO users (email, name, role, created_at) VALUES ('s@x.co', 'S', 'publisher', 1); INSERT INTO login_challenges (id, user_id, purpose, code_hash, device_hash, sent_at, expires_at, stage) VALUES ('s', 1, 'login', '', 'd', 1, 2, 'phone')"));
  db.exec("INSERT INTO users (email, name, role, created_at) VALUES ('a@x.co', 'A', 'publisher', 1)");
  assert.throws(() => db.exec("INSERT INTO login_challenges (id, user_id, purpose, code_hash, device_hash, sent_at, expires_at) VALUES ('c', 1, 'other', 'h', 'd', 1, 2)"));
  db.exec("INSERT INTO devices (user_id, id_hash, name, first_at, last_at) VALUES (1, 'h', 'n', 1, 1)");
  assert.throws(() => db.exec("INSERT INTO devices (user_id, id_hash, name, first_at, last_at) VALUES (1, 'h', 'n', 2, 2)"));
});

test('cms devices: a first sign-in on a new device alerts the person and the owner and is audited; the same device again does not', async () => {
  const env = makeEnv();
  const { owner, pub } = await team(env);
  await signInOn(env, pub, LAPTOP, 'Peter <b>laptop</b>');
  const a = alerts(env);
  assert.deepEqual(a.map((m) => m.to).sort(), ['owner@example.com', 'pub@example.com']);
  for (const m of a) {
    assert.match(m.text, /Peter Pub/);
    assert.match(m.text, /Peter <b>laptop<\/b>/);
    assert.match(m.text, /UTC/);
    assert.doesNotMatch(m.html, /<b>laptop/);
    assert.doesNotMatch((m.text + m.html).split(LOGO).join(''), /http/i); // the logo picture is the only address
  }
  const d = await audits(env, 'device.new');
  assert.equal(d.at(-1).actor_id, pub.id);
  assert.equal(JSON.parse(d.at(-1).detail_json).name, 'Peter <b>laptop</b>');
  env.MAILBOX.sent.length = 0;
  await signInOn(env, pub, LAPTOP);
  assert.equal(alerts(env).length, 0);
  // the owner's own new device: one alert, to the owner
  await signInOn(env, owner, PHONE, 'Owner phone');
  assert.deepEqual(alerts(env).map((m) => m.to), ['owner@example.com']);
  // only a hash of the device id is stored, never the id
  const rows = await env.DB.prepare('SELECT * FROM devices').all();
  assert.equal(JSON.stringify(rows.results).includes(LAPTOP), false);
  assert.ok(rows.results.every((r) => /^[0-9a-f]{64}$/.test(r.id_hash)));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND id_hash = ?').bind(pub.id, await sha256Hex(LAPTOP)).first()).n, 1);
  // the session points at its device
  const s = await env.DB.prepare('SELECT device_id FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1').bind(pub.id).first();
  assert.ok(s.device_id > 0);
});

test('cms devices: an alert that cannot be sent never blocks the sign-in and is audited', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  await ageMail(env);
  const body = { email: pub.email, key: KEY, deviceId: LAPTOP };
  const first = await call(env, 'POST', '/v1/auth/login', { body });
  assert.deepEqual([first.json.error, first.json.stage], ['otp_needed', 'totp']);
  const second = await call(env, 'POST', '/v1/auth/login', { body: { ...body, challenge: first.json.challenge, totp: await totpCode(pub.secret, Date.now() / 1000) } });
  assert.deepEqual([second.json.error, second.json.stage], ['otp_needed', 'email']);
  const code = codeOf(env.MAILBOX.sent.at(-1));
  env.MAILBOX.failWith = 'E_RATE_LIMIT_EXCEEDED';
  const r = await call(env, 'POST', '/v1/auth/login', { body: { ...body, challenge: first.json.challenge, emailOtp: code } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const f = await audits(env, 'mail.fail');
  assert.ok(f.length >= 1);
  assert.deepEqual(JSON.parse(f[0].detail_json), { code: 'E_RATE_LIMIT_EXCEEDED' });
  assert.equal(JSON.stringify(f).includes('@'), false);
});

test('cms devices: GET /v1/me/devices lists my devices with the current one marked', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  const token = await signInOn(env, pub, LAPTOP, 'Laptop');
  const r = await call(env, 'GET', '/v1/me/devices', { token });
  assert.equal(r.status, 200);
  assert.equal(r.json.devices.length, 2);
  for (const d of r.json.devices) assert.deepEqual(Object.keys(d).sort(), ['current', 'firstAt', 'id', 'lastAt', 'name']);
  const cur = r.json.devices.find((d) => d.current);
  assert.equal(cur.name, 'Laptop');
  assert.equal(r.json.devices.filter((d) => d.current).length, 1);
  assert.equal(JSON.stringify(r.json).includes('hash'), false);
});

test('cms devices: removing a device ends its sessions; its next sign-in alerts again', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  const laptop = await signInOn(env, pub, LAPTOP, 'Laptop');
  const phone = await signInOn(env, pub, PHONE, 'Phone');
  const list = (await call(env, 'GET', '/v1/me/devices', { token: phone })).json.devices;
  const dev = list.find((d) => d.name === 'Laptop');
  const r = await call(env, 'DELETE', `/v1/me/devices/${dev.id}`, { token: phone });
  assert.equal(r.status, 204);
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token: laptop })).json, { error: 'device_removed' });
  assert.equal((await call(env, 'GET', '/v1/me', { token: phone })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/me/devices', { token: phone })).json.devices.some((d) => d.id === dev.id), false);
  const rm = await audits(env, 'device.remove');
  assert.equal(rm.length, 1);
  assert.equal(rm[0].actor_id, pub.id);
  assert.equal((await call(env, 'DELETE', `/v1/me/devices/${dev.id}`, { token: phone })).status, 404); // already removed
  env.MAILBOX.sent.length = 0;
  const before = (await audits(env, 'device.new')).length;
  await signInOn(env, pub, LAPTOP, 'Laptop');
  assert.equal(alerts(env).length, 2);
  assert.equal((await audits(env, 'device.new')).length, before + 1);
  assert.equal((await call(env, 'GET', '/v1/me/devices', { token: phone })).json.devices.some((d) => d.id === dev.id), true);
});

test('cms devices: only the owner lists or removes other people\'s devices', async () => {
  const env = makeEnv();
  const { owner, pub, admin } = await team(env);
  const pubLaptop = await signInOn(env, pub, LAPTOP, 'Laptop');
  const devs = (await call(env, 'GET', '/v1/me/devices', { token: pubLaptop })).json.devices;
  const laptop = devs.find((d) => d.name === 'Laptop');
  for (const who of [admin, pub]) {
    assert.deepEqual((await call(env, 'GET', `/v1/team/${owner.id}/devices`, { token: who.token })).json, { error: 'forbidden' });
    const x = await call(env, 'DELETE', `/v1/team/${pub.id}/devices/${laptop.id}`, { token: who.token });
    assert.deepEqual([x.status, x.json], [403, { error: 'forbidden' }]);
  }
  const y = await call(env, 'DELETE', `/v1/me/devices/${laptop.id}`, { token: admin.token });
  assert.deepEqual([y.status, y.json], [403, { error: 'forbidden' }]);
  assert.equal((await call(env, 'GET', '/v1/me', { token: pubLaptop })).status, 200);
  // the owner sees and removes them
  const l = await call(env, 'GET', `/v1/team/${pub.id}/devices`, { token: owner.token });
  assert.equal(l.status, 200);
  assert.equal(l.json.devices.length, 2);
  assert.equal(l.json.devices.every((d) => d.current === false), true);
  assert.equal((await call(env, 'GET', `/v1/team/${owner.id}/devices`, { token: owner.token })).status, 200);
  assert.equal((await call(env, 'DELETE', `/v1/team/${admin.id}/devices/${laptop.id}`, { token: owner.token })).status, 404); // not admin's
  assert.equal((await call(env, 'DELETE', `/v1/team/${pub.id}/devices/999999`, { token: owner.token })).status, 404);
  const z = await call(env, 'DELETE', `/v1/team/${pub.id}/devices/${laptop.id}`, { token: owner.token });
  assert.equal(z.status, 204);
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token: pubLaptop })).json, { error: 'device_removed' });
  assert.equal((await call(env, 'GET', '/v1/me', { token: pub.token })).status, 200);
  const rm = await audits(env, 'device.remove');
  assert.equal(rm.at(-1).actor_id, owner.id);
  assert.equal(rm.at(-1).target, `user:${pub.id}`);
});

test('cms devices: last use is written at most every 5 minutes', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  const token = await signInOn(env, pub, LAPTOP, 'Laptop');
  const hash = await sha256Hex(token);
  const row = () => env.DB.prepare('SELECT d.last_at FROM devices d JOIN sessions s ON s.device_id = d.id WHERE s.token_hash = ?').bind(hash).first();
  const old = Date.now() - 4 * 60 * 1000;
  await env.DB.prepare('UPDATE devices SET last_at = ?').bind(old).run();
  await env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').bind(old, hash).run();
  await call(env, 'GET', '/v1/me', { token });
  assert.equal((await row()).last_at, old);
  const older = Date.now() - 6 * 60 * 1000;
  await env.DB.prepare('UPDATE devices SET last_at = ?').bind(older).run();
  await env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE token_hash = ?').bind(older, hash).run();
  await call(env, 'GET', '/v1/me', { token });
  assert.ok((await row()).last_at > older);
});

test('cms devices: the invite acceptance remembers its device too', async () => {
  const env = makeEnv();
  await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  env.MAILBOX.sent.length = 0;
  const code = await createInvite(env, { email: 'new@example.com', name: 'New One', role: 'publisher' });
  const r = await acceptInvite(env, { email: 'new@example.com', code, key: KEY, deviceId: DEVICE_ID, deviceName: 'New PC' });
  assert.equal(r.status, 200);
  const d = await call(env, 'GET', '/v1/me/devices', { token: r.json.token });
  assert.deepEqual(d.json.devices.map((x) => [x.name, x.current]), [['New PC', true]]);
  assert.deepEqual(alerts(env).map((m) => m.to).sort(), ['new@example.com', 'owner@example.com']);
});

test('cms devices: device names are cleaned (control characters, line breaks, C1, line separators) and cut to 80', async () => {
  const env = makeEnv();
  const { pub } = await team(env);
  const ls = String.fromCharCode(0x2028);
  const c1 = String.fromCharCode(0x85);
  const token = await signInOn(env, pub, LAPTOP, `Work\r\nBcc: x\u0007 ${ls}PC${c1}end`);
  const d = (await call(env, 'GET', '/v1/me/devices', { token })).json.devices.find((x) => x.current);
  assert.equal(d.name, 'Work Bcc: x PC end');
  const s = await env.DB.prepare('SELECT device FROM sessions WHERE device_id = ?').bind(d.id).first();
  assert.equal(s.device, 'Work Bcc: x PC end');
  // the invite acceptance cleans and cuts too
  const code = await createInvite(env, { email: 'new@example.com', name: 'New One', role: 'publisher' });
  const r = await acceptInvite(env, { email: 'new@example.com', code, key: KEY, deviceId: PHONE, deviceName: `A\nB${'x'.repeat(100)}` });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const n = (await call(env, 'GET', '/v1/me/devices', { token: r.json.token })).json.devices[0].name;
  assert.equal(n, `A B${'x'.repeat(77)}`);
});

test('cms devices: owner reset and deactivation mark the person\'s devices removed, so the next sign-in alerts again', async () => {
  const env = makeEnv();
  const { owner, pub, admin } = await team(env);
  await signInOn(env, pub, LAPTOP, 'Laptop');
  await signInOn(env, admin, LAPTOP, 'Laptop');
  const active = async (id) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND removed_at IS NULL').bind(id).first()).n;
  assert.equal(await active(pub.id), 2);
  // deactivate, reactivate: the devices are gone
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } })).status, 200);
  assert.equal(await active(pub.id), 0);
  assert.equal((await call(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: true } })).status, 200);
  env.MAILBOX.sent.length = 0;
  await signInOn(env, pub, LAPTOP, 'Laptop');
  assert.deepEqual(alerts(env).map((m) => m.to).sort(), ['owner@example.com', 'pub@example.com']);
  // reset: the devices are gone too
  assert.equal(await active(admin.id), 2);
  assert.equal((await call(env, 'POST', `/v1/team/${admin.id}/reset`, { token: owner.token })).status, 200);
  assert.equal(await active(admin.id), 0);
  assert.equal(await active(owner.id), 1); // nobody else's
});

test('cms dev mail: the dev server writes emails to outbox.jsonl (mode 600), prints the code, and can be made to fail', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cms-mail-'));
  try {
    const lines = [];
    const env = makeEnv({ MAIL_FETCH: devMail(dir, { log: (l) => lines.push(l), env: {} }) });
    const code = await createInvite(env, { email: 'new@example.com', name: 'New', role: 'publisher' });
    const r = await call(env, 'POST', '/v1/setup/accept', { body: { email: 'new@example.com', code, key: KEY, deviceId: DEVICE_ID } });
    assert.equal(r.json.error, 'otp_needed');
    const file = path.join(dir, 'outbox.jsonl');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const [msg] = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.deepEqual(Object.keys(msg).sort(), ['at', 'subject', 'text', 'to']);
    assert.equal(msg.to, 'new@example.com');
    assert.match(lines[0], /^\[mail\] to=new@example\.com code=[23456789A-HJKMNP-Z]{5}$/);
    assert.equal(lines[0].slice(-5), codeOf(msg));
    const failing = makeEnv({ MAIL_FETCH: devMail(dir, { log: () => {}, env: { MAYOBE_CMS_DEV_MAIL_FAIL: '1' } }) });
    const code2 = await createInvite(failing, { email: 'b@example.com', name: 'B', role: 'publisher' });
    const f = await call(failing, 'POST', '/v1/setup/accept', { body: { email: 'b@example.com', code: code2, key: KEY, deviceId: DEVICE_ID } });
    assert.deepEqual([f.status, f.json], [503, { error: 'mail_unavailable', backupAllowed: false }]);
    assert.deepEqual(JSON.parse((await audits(failing, 'mail.fail'))[0].detail_json), { code: 'E_SENDER_NOT_VERIFIED' });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
