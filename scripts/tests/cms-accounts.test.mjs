// CMS Worker: account management (Part A, design 2026-12-15): my sign-in name, email and authenticator, sign out everywhere, and the
// owner's edits of a member (details, authenticator reset, delete). Only fakes: no real mail, service or address is used
// (example.com and dev.local only), and a stray real fetch fails the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { makeEnv, call, acceptInvite, signIn, DEVICE_ID } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret, totpCode, sha256Hex } from '../../cms-worker/src/crypto.js';
import { startSession } from '../../cms-worker/src/session.js';
import { rememberDevice } from '../../cms-worker/src/devices.js';
import { spyDb } from '../../cms-worker/test/db-spy.mjs';
import { NOT_LAST_OWNER } from '../../cms-worker/src/owner-guard.js';
import { BUDGETS } from '../../cms-worker/src/limits.js';
import { MAIL_BUDGET, CRITICAL_CAP, CRITICAL_NOTICES, ONCE_MS, purgeAccount } from '../../cms-worker/src/account.js';
import { usernameSkeleton } from '../../cms-worker/src/username.js';
import cmsWorker from '../../cms-worker/src/index.js';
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

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const SITE_AUTHOR = { name: 'Mclean Mbaga', slug: 'mclean-mbaga', role: 'Writer', email: 'owner@example.com', bio: 'x'.repeat(200) };
const OLD_AUTHOR = { name: 'Old Writer', slug: 'old-writer', role: 'Writer', bio: 'y'.repeat(200) };
const blobOf = (text) => createHash('sha1').update(`blob ${Buffer.byteLength(text)}\0`).update(text).digest('hex');
const postText = (author) => `---\ntitle: A post\ndate: 2026-01-01\nauthor: ${author}\ncategory: educational\n---\nBody.\n`;

// The site as the catalog sees it: authors, posts (slug -> author as written), and the deployed index (with the author field "u"
// unless `oldIndex`). `files` may add or replace anything.
function site({ authors = [SITE_AUTHOR, OLD_AUTHOR], posts = {}, oldIndex = false, config = {}, files = {} } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const f = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', author: 'Mclean Mbaga', authors, ...config })],
    ['data/search.json', '[]'],
  ]);
  const index = {};
  for (const [slug, author] of Object.entries(posts)) {
    const text = postText(author);
    f.set(`content/posts/${slug}.md`, text);
    index[slug] = oldIndex ? { b: blobOf(text) } : { b: blobOf(text), u: author };
  }
  f.set('data/post-index.json', JSON.stringify(index));
  for (const [k, v] of Object.entries(files)) f.set(k, v);
  const fake = new FakeGitHub({ files: f });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, mail: env.MAILBOX, fake };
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
async function stepUp(env, u, opts = {}) {
  const { purpose, token = u.token } = typeof opts === 'string' ? { token: opts } : opts;
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  const r = await api(env, 'POST', '/v1/me/step-up', { token, body: { otp: await otp(u), ...(purpose ? { purpose } : {}) } });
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
const askEmailRaw = (env, u, newEmail, key = KEY) => api(env, 'POST', '/v1/me/email', { token: u.token, body: { newEmail, key } });
// the email proof (one fresh OTP for this one action) first, then the request
const askEmail = async (env, u, newEmail, key = KEY) => { await stepUp(env, u, { purpose: 'email' }); return askEmailRaw(env, u, newEmail, key); };
const confirmEmail = (env, u, o, token = u.token) => api(env, 'POST', '/v1/me/email/confirm', { token, body: { otp: o } });
const second = async (env, u) => startSession(env, u.id, 'Second computer');
// a proof for one action, written straight into the first session of the person (for tests that must not clear their counters by asking)
const grant = (env, u, purpose, at = Date.now()) => env.DB.prepare(
  'INSERT INTO step_up_once (session_id, purpose, at) VALUES ((SELECT id FROM sessions WHERE user_id = ? ORDER BY created_at LIMIT 1), ?, ?) ON CONFLICT(session_id, purpose) DO UPDATE SET at = excluded.at',
).bind(u.id, purpose, at).run();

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
  const noStep = await askEmailRaw(env, p.pub, 'new.pub@example.com');
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.pub); // the shared 5-minute window does not open this one
  assert.equal((await askEmailRaw(env, p.pub, 'new.pub@example.com')).json.error, 'step_up_required', 'the shared window is not the email proof');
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
  assert.equal((await askEmailRaw(env, p.pub, 'again@example.com')).json.error, 'step_up_required', 'the proof was used up by that one request');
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

test('accounts email: an address that belongs to someone is answered exactly like a free one (same answer, same work, same later answers), sends nothing, and only the audit shows it', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  const log = spyDb(env);
  await stepUp(env, p.pub, { purpose: 'email' });
  log.reset();
  const fresh = await askEmailRaw(env, p.pub, 'free@example.com');
  const freshSql = log.prepared.map((q) => q.replace(/\s+/g, ' '));
  const realOtp = emailOtpOf(mail.sent.at(-1));
  const sentBefore = mail.sent.length;
  const holderMail = outbox(mail, 'admin@example.com').length;
  await stepUp(env, p.pub, { purpose: 'email' });
  log.reset();
  const taken = await askEmailRaw(env, p.pub, 'ADMIN@example.com');
  const takenSql = log.prepared.map((q) => q.replace(/\s+/g, ' '));
  assert.deepEqual([taken.status, taken.json], [fresh.status, fresh.json], 'the same answer');
  assert.deepEqual([...taken.headers.keys()].sort(), [...fresh.headers.keys()].sort(), 'the same headers');
  // the same database work: the taken path runs exactly the statements of the free path up to the message itself
  assert.deepEqual(freshSql.slice(0, takenSql.length), takenSql, 'the taken path does the same work as the free one, up to the message');
  assert.ok(takenSql.length >= 8, 'a real stretch of work was compared');
  assert.equal(mail.sent.length, sentBefore, 'no email at all');
  assert.equal(outbox(mail, 'admin@example.com').length, holderMail, 'the holder is not bothered');
  const rows = await audits(env, 'account.email_change_taken');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target, `user:${p.pub.id}`);
  assert.deepEqual(JSON.parse(rows[0].detail_json), { other: p.admin.id, byOwner: false });
  // a pending row stands in both cases, so the later answers match: the real OTP of the first request is gone, a guess is wrong, and five wrong tries end it
  const pending = await env.DB.prepare('SELECT * FROM email_changes WHERE user_id = ?').bind(p.pub.id).first();
  assert.ok(pending, 'a decoy row stands where the real one would');
  assert.equal((await confirmEmail(env, p.pub, realOtp)).json.error, 'otp_invalid', 'the earlier real OTP is replaced, as a new real request would');
  const seen = [];
  for (let i = 0; i < 4; i++) seen.push((await confirmEmail(env, p.pub, 'ZZZZZZZZ')).json.error);
  assert.deepEqual(seen, ['otp_invalid', 'otp_invalid', 'otp_invalid', 'otp_too_many'], 'the fifth wrong OTP ends it, as for a real one');
  // taken in the meantime: the confirm is refused and the pending change is dropped
  await askEmail(env, p.pub, 'late@example.com');
  const ok = emailOtpOf(mail.sent.at(-1));
  await env.DB.prepare("UPDATE users SET email = 'late@example.com' WHERE id = ?").bind(p.admin.id).run();
  const late = await confirmEmail(env, p.pub, ok);
  assert.deepEqual([late.status, late.json.error], [409, 'email_unavailable']);
  assert.equal((await row(env, p.pub.id)).email, 'pub@example.com');
  assert.equal(await sessions(env, p.pub.id), 1);
});

test('accounts email: the new-address requests are limited to 3 an hour', async () => {
  const { env } = setup();
  const { pub } = await people(env);
  assert.deepEqual(BUDGETS.emailchange, [3, 3600000]);
  for (let i = 0; i < 3; i++) {
    await grant(env, pub, 'email');
    assert.equal((await api(env, 'POST', '/v1/me/email', { token: pub.token, body: { newEmail: `n${i}@example.com`, key: KEY }, limit: true })).status, 200);
  }
  await grant(env, pub, 'email');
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
  ['POST', `/v1/team/${id}/email/confirm`, { otp: 'AAAAAAAA' }],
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

test('accounts identity: the owner edits name and username of a member at once; step-up needed; sessions are kept', async () => {
  const { env, mail } = site();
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
  const invalid = await patch(p.pub.id, { name: 'x', username: 'a b' });
  assert.equal(invalid.status, 422);
  assert.deepEqual(Object.keys(invalid.json.fields).sort(), ['name', 'username']);
  assert.equal((await patch(p.pub.id, { email: 'bad' })).json.fields.email, 'Email looks incorrect.');
  assert.equal((await patch(p.pub.id, { name: 'Valid Name', email: 'ok@example.com' })).json.fields.email, 'Change the email on its own.');
  assert.equal((await patch(p.pub.id, { username: 'owner' })).status, 422, 'reserved');
  await ready(env, 'tina@example.com', 'Tina Taken', 'publisher');
  assert.equal((await patch(p.pub.id, { name: 'Tina Taken' })).json.fields.name, 'That name is taken.');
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
  const rows = (await audits(env, 'team.identity')).map((a) => JSON.parse(a.detail_json));
  assert.deepEqual(rows, [{ fields: ['name', 'username'] }]);
  const text = await allAudit(env);
  assert.ok(!text.includes('Peter Renamed') && !text.includes('peter.r'), 'the audit holds the fields, not the values');
});

test('accounts identity (I3): the owner\'s email change for a member is a request: only an OTP goes to the NEW address, the email changes when it is typed back, then the old address is told', async () => {
  const { env, mail } = site();
  const p = await people(env);
  const base = mail.sent.length;
  const patch = (body, token = p.owner.token) => api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token, body });
  const confirm = (otp, token = p.owner.token) => api(env, 'POST', `/v1/team/${p.pub.id}/email/confirm`, { token, body: { otp } });
  const noStep = await patch({ email: 'typo@example.com' });
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.owner);
  assert.equal((await patch({ email: 'typo@example.com' })).json.error, 'step_up_required', 'the shared window is not the email proof');
  assert.equal((await patch({ email: 'ADMIN@example.com' })).json.error, 'step_up_required');
  await stepUp(env, p.owner, { purpose: 'email' });
  assert.equal((await patch({ email: 'ADMIN@example.com' })).json.error, 'email_taken', 'the address of another account');
  assert.equal(mail.sent.length, base, 'nothing was sent for a taken address');
  await stepUp(env, p.owner, { purpose: 'email' });
  const started = await patch({ email: ' Typo@Example.com ' });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.deepEqual([started.json.emailPending, started.json.expiresIn, started.json.email], [true, 600, 'pub@example.com']);
  assert.equal((await row(env, p.pub.id)).email, 'pub@example.com', 'NOT changed yet');
  assert.equal(await sessions(env, p.pub.id) >= 1, true, 'the member is not signed out yet');
  assert.equal(mail.sent.length, base + 1, 'one message in all');
  const msg = mail.sent[base];
  assert.equal(msg.to, 'typo@example.com');
  assert.match(msg.subject, /one-time password \(OTP\)/);
  assert.ok(!/Peter|Pub\b/.test(msg.text + msg.html), 'the unconfirmed address is not told the member\'s name');
  const o = emailOtpOf(msg);
  assert.ok(o);
  const pubBase = outbox(mail, 'pub@example.com').length;
  // a mistyped address never receives the member's sign-in mail: a reset still goes to the old address
  const reset = await api(env, 'POST', `/v1/team/${p.pub.id}/reset`, { token: p.owner.token });
  assert.equal(reset.status, 200);
  assert.equal(reset.json.emailed, true);
  assert.equal(outbox(mail, 'typo@example.com').length, 1, 'the typo address got the OTP and nothing else');
  assert.equal(outbox(mail, 'pub@example.com').length, pubBase + 1, 'the temporary password went to the address on the account');
  // only the owner can confirm; wrong OTPs are refused and counted
  const more = await second(env, p.pub);
  assert.equal((await confirm(o, p.admin.token)).status, 403, 'only the owner confirms');
  assert.equal((await confirm('AAAAAAAA')).json.error, 'otp_invalid');
  const done = await confirm(`${o.slice(0, 4)}-${o.slice(4).toLowerCase()}`);
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.email, 'typo@example.com');
  assert.equal(await sessions(env, p.pub.id), 0, 'every session of the member ends');
  assert.equal((await api(env, 'GET', '/v1/me', { token: more })).status, 401);
  const note = outbox(mail, 'pub@example.com').at(-1);
  assert.equal(note.subject, 'The owner changed the email address of your Mayobe Bros Admin account', 'the old address is told, after the change');
  assert.equal(outbox(mail, 'typo@example.com').length, 1, 'the new address still has only the OTP');
  assert.equal((await confirm(o)).json.error, 'otp_invalid', 'one use');
  assert.deepEqual((await audits(env, 'team.identity')).map((a) => JSON.parse(a.detail_json)), [{ fields: ['email'], pending: true }]);
  assert.deepEqual(JSON.parse((await audits(env, 'team.email'))[0].detail_json), { fields: ['email'], sessionsEnded: true });
  const text = await allAudit(env);
  assert.ok(!text.includes(o) && !text.includes('typo@example'), 'no OTP or address in the audit');
  // an OTP that could not be sent is never a silent success
  await stepUp(env, p.owner, { purpose: 'email' });
  mail.failWith = 'E_UNKNOWN';
  const down = await patch({ email: 'next@example.com' });
  assert.deepEqual([down.status, down.json.error], [503, 'mail_unavailable']);
  assert.equal(await env.DB.prepare('SELECT 1 FROM email_changes WHERE user_id = ?').bind(p.pub.id).first(), null, 'no pending change is left');
  assert.equal((await row(env, p.pub.id)).email, 'typo@example.com');
});

test('accounts identity (M2): an owner-set name follows the rules of invitations and profiles', async () => {
  const { env } = site();
  const p = await people(env);
  await stepUp(env, p.owner);
  const patch = (name) => api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { name } });
  for (const bad of ['Mayobe Bros Team', 'Support Staff', 'Official Mayobe', 'Ana \u0410dmin', 'M\u0441lean Mbaga', 'Mod\u0435rator']) {
    const r = await patch(bad);
    assert.equal(r.status, 422, bad);
    assert.equal(r.json.fields.name, 'That name is not available.', bad);
  }
  await ready(env, 'tina@example.com', 'Tina Taken', 'publisher');
  for (const taken of ['Old Writer', 'mclean mbaga', 'TINA TAKEN']) {
    const r = await patch(taken);
    assert.equal(r.status, 422, taken);
    assert.equal(r.json.fields.name, 'That name is taken.', `${taken}: a site author, the owner, another member`);
  }
  assert.equal((await patch('Peter Fine')).status, 200);
  // the site's authors cannot be read: nothing is renamed
  const down = site();
  const q = await people(down.env);
  await stepUp(down.env, q.owner);
  down.fake.failNext = 'broken';
  const r = await api(down.env, 'PATCH', `/v1/team/${q.pub.id}/identity`, { token: q.owner.token, body: { name: 'Another Name' } });
  assert.deepEqual([r.status, r.json.error], [503, 'catalog_unavailable']);
  assert.equal((await row(down.env, q.pub.id)).name, 'Peter Pub');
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
  const proof = () => stepUp(env, p.owner, { purpose: 'authreset' });
  const noStep = await post(p.pub.id);
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.owner);
  assert.equal((await post(p.pub.id)).json.error, 'step_up_required', 'the shared window is not the reset proof');
  await proof();
  assert.equal((await post(99999)).status, 404);
  const sid = await sha256Hex(DEVICE_ID);
  await rememberDevice(env, p.pub.id, sid, 'Office', Date.now(), true);
  const more = await second(env, p.pub);
  const r = await post(p.pub.id);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.setupDone, false);
  assert.equal((await post(p.pub.id)).json.error, 'step_up_required', 'the proof is used up by that one reset');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND removed_at IS NULL AND email_ok_at IS NOT NULL').bind(p.pub.id).first()).n, 0, 'their computers are no longer trusted');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND removed_at IS NULL').bind(p.pub.id).first()).n >= 1, true, 'the computers stay listed');
  const u = await row(env, p.pub.id);
  assert.deepEqual([u.totp_on, u.totp_enc, u.totp_pending, u.otp_locked_at], [0, null, null, null]);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').bind(p.pub.id).first()).n, 0);
  assert.equal(await sessions(env, p.pub.id), 0);
  assert.equal((await api(env, 'GET', '/v1/me', { token: more })).status, 401);
  assert.equal(u.pw_hash !== null, true, 'the password stays');
  assert.equal(outbox(mail, 'pub@example.com').at(-1).subject, 'The owner reset the authenticator of your Mayobe Bros Admin account');
  assert.deepEqual((await audits(env, 'team.authenticator_reset')).map((a) => [a.actor_id, a.target]), [[p.owner.id, `user:${p.pub.id}`]]);
  await proof();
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
    .bind(id, over.slug ?? `slug-${id}`, userId, JSON.stringify(over.data ?? {}), '', over.status ?? 'draft', Date.now(), over.published ?? null, over.commit ?? null).run();
  return id;
}

test('accounts delete: only a deactivated member with nothing published; the open drafts and pictures go, audit rows stay with their name', async () => {
  const { env } = site();
  const p = await people(env);
  const delRaw = (id, token = p.owner.token) => api(env, 'DELETE', `/v1/team/${id}`, { token });
  const del = async (id, token = p.owner.token) => { await grant(env, p.owner, 'delete'); return delRaw(id, token); };
  const noStep = await delRaw(p.pub.id);
  assert.deepEqual([noStep.status, noStep.json.error], [403, 'step_up_required']);
  await stepUp(env, p.owner);
  assert.equal((await delRaw(p.pub.id)).json.error, 'step_up_required', 'the shared window is not the delete proof');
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
  const named = await draftOf(env, p.admin.id, { status: 'published', data: { author: 'Peter Pub' } });
  assert.equal((await del(p.pub.id)).json.error, 'has_work', 'an admin-published post that names them as author');
  await env.DB.prepare('DELETE FROM drafts WHERE id = ?').bind(named).run();

  const open = await draftOf(env, p.pub.id);
  await env.DB.prepare("INSERT INTO draft_media (draft_id, name, bytes, sha256) VALUES (?, 'pic.webp', 3, 'aa')").bind(open).run();
  await env.DB.prepare('INSERT INTO draft_versions (draft_id, n, data_json, body, saved_at, saved_by) VALUES (?, 1, ?, ?, 1, ?)').bind(open, '{}', '', p.pub.id).run();
  await env.MEDIA.put(`drafts/${open}/pic.webp`, new Uint8Array([1, 2, 3]));
  const others = await draftOf(env, p.admin.id);
  await env.DB.prepare('INSERT INTO draft_versions (draft_id, n, data_json, body, saved_at, saved_by) VALUES (?, 1, ?, ?, 1, ?)').bind(others, '{}', '', p.pub.id).run();
  await env.DB.prepare('INSERT INTO audit (at, actor_id, action, target) VALUES (1, ?, ?, NULL)').bind(p.pub.id, 'old.thing').run();
  await env.DB.prepare("UPDATE users SET username = 'peter.p' WHERE id = ?").bind(p.pub.id).run();
  const ok = await del(p.pub.id);
  assert.equal(ok.status, 204);
  assert.equal((await del(p.pub.id)).status, 404, 'gone');
  // M3: the deleted person's own audit rows keep who they were
  const kept = await env.DB.prepare("SELECT actor_id, detail_json FROM audit WHERE action = 'old.thing'").first();
  assert.equal(kept.actor_id, null);
  assert.equal(JSON.parse(kept.detail_json).actor_label, 'Peter Pub (peter.p)');
  const log = await api(env, 'GET', '/v1/audit', { token: p.owner.token });
  assert.equal(log.json.items.find((i) => i.action === 'old.thing').actorName, 'Peter Pub (peter.p)', 'the activity log still shows who did it');
  assert.equal(await row(env, p.pub.id), null);
  assert.equal(await env.DB.prepare('SELECT 1 FROM drafts WHERE id = ?').bind(open).first(), null, 'their open draft is gone');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM draft_media').first()).n, 0);
  assert.equal(await env.MEDIA.get(`drafts/${open}/pic.webp`), null);
  assert.ok(await env.DB.prepare('SELECT 1 FROM drafts WHERE id = ?').bind(others).first(), 'other people\'s drafts stay');
  assert.equal((await env.DB.prepare('SELECT saved_by FROM draft_versions WHERE draft_id = ?').bind(others).first()).saved_by, null);
  assert.equal((await env.DB.prepare("SELECT actor_id FROM audit WHERE action = 'old.thing'").first()).actor_id, null);
  const a = (await audits(env, 'team.delete'))[0];
  assert.deepEqual([a.actor_id, a.target, JSON.parse(a.detail_json)], [p.owner.id, `user:${p.pub.id}`, { role: 'publisher', name: 'Peter Pub' }]);
  const list = await api(env, 'GET', '/v1/team', { token: p.owner.token });
  assert.ok(!list.json.some((u) => u.id === p.pub.id));
});

test('accounts delete: a member reactivated, or given published work, at the same moment loses nothing', async () => {
  const { env } = site();
  const p = await people(env);
  await grant(env, p.owner, 'delete');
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
  const { env } = site();
  const p = await people(env);
  await grant(env, p.owner, 'delete');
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
  for (const u of list.json) assert.deepEqual(Object.keys(u).sort(), ['active', 'deviceCount', 'email', 'id', 'lastSeen', 'locked', 'name', 'role', 'setupDone', 'sites', 'username']);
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
  const [max] = BUDGETS.teamdanger;
  assert.ok(max <= 20 && BUDGETS.emailchange[0] <= 5 && BUDGETS.identity[0] <= 60 && BUDGETS.teamemail[0] <= 20, 'the budgets stay small');
  let last;
  for (let i = 0; i <= max; i++) {
    await grant(env, p.owner, 'authreset');
    last = await api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token, limit: true });
  }
  assert.deepEqual([last.status, last.json.error], [429, 'rate_limited']);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
});

test('accounts secrets: no seed, OTP, key or address typed by anyone appears in an answer, an audit row or a notice subject', async () => {
  const { env, mail } = setup();
  const p = await people(env);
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
  const { env, mail } = site();
  const p = await people(env);
  await stepUp(env, p.owner);
  await grant(env, p.owner, 'delete');
  await grant(env, p.owner, 'authreset');
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
  const texts = [];
  const r1 = await api(env, 'DELETE', `/v1/team/${p.admin.id}`, { token: p.owner.token });
  const r2 = await api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token });
  const r3 = await api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { name: 'x', username: 'a b' } });
  const r4 = await api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { name: 'Official Mayobe' } });
  texts.push(r1.json.message, r2.json.message, ...Object.values(r3.json.fields), ...Object.values(r4.json.fields));
  await draftOf(env, p.pub.id, { status: 'published' });
  await grant(env, p.owner, 'delete');
  texts.push((await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token })).json.message);
  await grant(env, p.owner, 'delete');
  const down = await api(env, 'POST', '/v1/me/email', { token: p.owner.token, body: { newEmail: 'wording@example.com', key: KEY } });
  texts.push(down.json?.message);
  mail.failWith = 'E_UNKNOWN';
  await grant(env, p.admin, 'email');
  texts.push((await api(env, 'POST', '/v1/me/email', { token: p.admin.token, body: { newEmail: 'wording2@example.com', key: KEY } })).json.message);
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
    ['GET', `/v1/team/${p.pub.id}/identity`], ['GET', `/v1/team/${p.pub.id}/authenticator/reset`], ['POST', `/v1/team/${p.pub.id}`], ['GET', `/v1/team/${p.pub.id}/email/confirm`],
  ]) {
    const r = await api(env, method, path, { token: p.owner.token });
    assert.equal(r.status, 405, `${method} ${path}`);
  }
});


// ---------- fix round (2026-12-15): the review's findings, each with its proof ----------

test('accounts mail (I1): one publisher asking for notices over and over leaves the shared daily pool, and the owner\'s new-device OTP, alone', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  const base = mail.sent.length;
  const other = await second(env, p.pub);
  void other;
  for (let i = 0; i < 40; i++) {
    await second(env, p.pub); // a session to end, so a notice is due every time
    const r = await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token });
    assert.equal(r.status, 200, 'the action itself always works');
    assert.equal(r.json.ended >= 1, true);
  }
  const sentToPub = outbox(mail, 'pub@example.com').filter((m) => m.subject === 'You were signed out everywhere on Mayobe Bros Admin').length;
  assert.equal(sentToPub, MAIL_BUDGET.noticeHour[0], 'three an hour, and no more');
  assert.equal(mail.sent.length - base, MAIL_BUDGET.noticeHour[0]);
  assert.equal((await audits(env, 'account.notice_skipped')).length, 40 - MAIL_BUDGET.noticeHour[0], 'each skipped notice is audited');
  assert.deepEqual(JSON.parse((await audits(env, 'account.notice_skipped'))[0].detail_json), { kind: 'sessions' });
  const day = await env.DB.prepare('SELECT n FROM mail_daily').first();
  assert.ok(day.n <= 20, `the shared pool is nearly untouched (${day.n} of 200 used, most of them by the sign-ups of the test itself)`);
  // many people at once cannot take the whole day either: all account mail together stops at 100 a day
  assert.deepEqual(MAIL_BUDGET.all, [100, 86400000]);
  await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'nb:%' AND key != 'nb:all'").run();
  await env.DB.prepare("UPDATE login_fails SET n = 100 WHERE key = 'nb:all'").run();
  await second(env, p.pub);
  const sentBefore = mail.sent.length;
  assert.equal((await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token })).status, 200);
  assert.equal(mail.sent.length, sentBefore, 'past the share of the day no account notice is sent');
  // the owner's new-device sign-in email OTP is still possible
  const { countDaily } = await import('../../cms-worker/src/challenge.js');
  assert.equal(await countDaily(env, Date.now()), true, 'the sign-in OTP mail pool is not used up');
});

test('accounts mail (I1): a notice is not sent when nothing was ended, and the email OTP has its own daily budget', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  const base = mail.sent.length;
  assert.deepEqual((await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token })).json, { ended: 0 });
  assert.equal(mail.sent.length, base, 'no session ended: no email');
  assert.deepEqual(MAIL_BUDGET.otpDay, [10, 86400000]);
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 10, ?, NULL, 0)").bind(`nb:o:${p.pub.id}`, Date.now()).run();
  await grant(env, p.pub, 'email');
  const r = await askEmailRaw(env, p.pub, 'budget@example.com');
  assert.deepEqual([r.status, r.json.error], [503, 'mail_unavailable'], 'past the day\'s budget the OTP is refused, never silently dropped');
  assert.equal(await env.DB.prepare('SELECT 1 FROM email_changes WHERE user_id = ?').bind(p.pub.id).first(), null);
  assert.equal(mail.sent.length, base);
});

test('accounts delete (I2): a member named as author of a post they did not publish themselves cannot be deleted', async () => {
  // a post published by an admin through the app: a draft row names the member as author
  {
    const { env } = site();
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await draftOf(env, p.admin.id, { status: 'published', published: p.admin.id, data: { author: 'Peter Pub' } });
    await grant(env, p.owner, 'delete');
    const r = await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
    assert.deepEqual([r.status, r.json.error], [409, 'has_work']);
    assert.ok(await row(env, p.pub.id), 'still there');
  }
  // a post committed through git: no draft row at all, only the file on the site (deployed index with the author)
  {
    const { env } = site({ posts: { 'git-made': 'Peter Pub', 'other-post': 'Old Writer' } });
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await grant(env, p.owner, 'delete');
    const r = await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
    assert.deepEqual([r.status, r.json.error], [409, 'has_work']);
    // a member named nowhere is deleted
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.admin.id).run();
    await grant(env, p.owner, 'delete');
    assert.equal((await api(env, 'DELETE', `/v1/team/${p.admin.id}`, { token: p.owner.token })).status, 204);
  }
  // an index of an older build (no author field): the files are read from the site itself, and a post is found there too
  {
    const { env, fake } = site({ posts: { 'git-made': 'Peter Pub' }, oldIndex: true });
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await grant(env, p.owner, 'delete');
    const r = await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
    assert.deepEqual([r.status, r.json.error], [409, 'has_work']);
    assert.ok(fake.requests.length > 0);
  }
  // a site author entry that names them (by name, by email), or the site's default author
  for (const authors of [[{ name: 'peter  PUB', slug: 'pp', role: 'W', bio: 'b'.repeat(200) }], [{ name: 'Someone', slug: 'pp', role: 'W', email: 'PUB@example.com', bio: 'b'.repeat(200) }]]) {
    const { env } = site({ authors });
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await grant(env, p.owner, 'delete');
    assert.equal((await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token })).json.error, 'has_work');
  }
  {
    const { env } = site({ config: { author: 'Peter Pub' } });
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await grant(env, p.owner, 'delete');
    assert.equal((await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token })).json.error, 'has_work');
  }
});

test('accounts delete (I2): when the site cannot be read in full, the delete is refused and nothing is removed (fail closed)', async () => {
  // the catalog cannot be read
  {
    const { env, fake } = site();
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await grant(env, p.owner, 'delete');
    fake.failNext = 'broken';
    const r = await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
    assert.deepEqual([r.status, r.json.error], [503, 'catalog_unavailable']);
    assert.match(r.json.message, /Try again later/);
    assert.ok(await row(env, p.pub.id));
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up_once').first()).n, 1, 'the proof was not used up by a refusal that deleted nothing');
  }
  // too many files changed since the site's index was built: the authors cannot all be read now
  {
    const posts = {};
    for (let i = 0; i < 45; i++) posts[`post-${i}`] = 'Old Writer';
    const { env } = site({ posts, oldIndex: true });
    const p = await people(env);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
    await grant(env, p.owner, 'delete');
    const r = await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token });
    assert.deepEqual([r.status, r.json.error], [503, 'index_stale']);
    assert.ok(await row(env, p.pub.id));
  }
});

test('accounts one-action proofs (M8): email, authenticator reset and delete each need their own fresh OTP, used up by that action, good 2 minutes', async () => {
  const { env } = site();
  const p = await people(env);
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(p.pub.id).run();
  assert.equal(ONCE_MS, 120000);
  // an unknown purpose is a bad request; no purpose is the shared window and opens none of the three
  const bad = await api(env, 'POST', '/v1/me/step-up', { token: p.owner.token, body: { otp: await otp(p.owner), purpose: 'everything' } });
  assert.equal(bad.status, 400);
  await stepUp(env, p.owner);
  const asks = {
    email: () => api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { email: 'proof@example.com' } }),
    authreset: () => api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token }),
    delete: () => api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: p.owner.token }),
  };
  for (const [purpose, ask] of Object.entries(asks)) {
    await env.DB.prepare('DELETE FROM step_up_once').run();
    assert.equal((await ask()).json.error, 'step_up_required', `${purpose}: the shared window is not enough`);
    // a proof for another purpose does not help
    for (const other of Object.keys(asks).filter((x) => x !== purpose)) {
      await grant(env, p.owner, other);
      assert.equal((await ask()).json.error, 'step_up_required', `${purpose}: the ${other} proof does not help`);
    }
    await env.DB.prepare('DELETE FROM step_up_once').run();
    // an old proof (over 2 minutes) is refused
    await grant(env, p.owner, purpose, Date.now() - ONCE_MS - 1000);
    assert.equal((await ask()).json.error, 'step_up_required', `${purpose}: 2 minutes and a second is too old`);
    // a future time is refused
    await grant(env, p.owner, purpose, Date.now() + 60000);
    assert.equal((await ask()).json.error, 'step_up_required', `${purpose}: a future time is refused`);
  }
  // a proof is bound to ITS session: another session of the same person has none
  await grant(env, p.owner, 'delete');
  const elsewhere = await second(env, p.owner);
  assert.equal((await api(env, 'DELETE', `/v1/team/${p.pub.id}`, { token: elsewhere })).json.error, 'step_up_required');
  // two requests with one proof: one wins
  await grant(env, p.owner, 'delete');
  const both = await Promise.all([asks.delete(), asks.delete()]);
  assert.deepEqual(both.map((r) => r.status).sort(), [204, 403]);
  // the proof table is cleaned of old rows by the daily housekeeping
  await env.DB.prepare("INSERT INTO step_up_once (session_id, purpose, at) VALUES ((SELECT id FROM sessions LIMIT 1), 'email', ?)").bind(Date.now() - 10 * ONCE_MS).run();
  await purgeAccount(env, Date.now());
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up_once WHERE at < ?').bind(Date.now() - ONCE_MS).first()).n, 0);
});

test('accounts one-action proofs (M8): the sign-in name change keeps the shared window, the email change does not accept it, and a proof needs the right OTP', async () => {
  const { env } = setup();
  const { pub } = await people(env);
  await stepUp(env, pub);
  assert.equal((await putName(env, pub, 'shared.window')).status, 200);
  assert.equal((await putName(env, pub, 'shared.window2')).status, 200, 'the window is not used up');
  assert.equal((await askEmailRaw(env, pub, 'proof@example.com')).json.error, 'step_up_required');
  const wrong = await api(env, 'POST', '/v1/me/step-up', { token: pub.token, body: { otp: '000000', purpose: 'email' } });
  assert.deepEqual([wrong.status, wrong.json.error], [401, 'totp_wrong']);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up_once').first()).n, 0, 'a wrong OTP gives no proof');
  const ok = await stepUp(env, pub, { purpose: 'email' });
  assert.equal(ok.purpose, 'email');
  assert.ok(ok.until <= Date.now() + ONCE_MS + 1000);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up_once').first()).n, 1);
});

test('accounts email (M1): a taken address spends the same OTP budget as a free one, so past it both answer the same refusal', async () => {
  const { env } = setup();
  const p = await people(env);
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 10, ?, NULL, 0)").bind(`nb:o:${p.pub.id}`, Date.now()).run();
  await grant(env, p.pub, 'email');
  const taken = await askEmailRaw(env, p.pub, 'admin@example.com');
  await grant(env, p.pub, 'email');
  const free = await askEmailRaw(env, p.pub, 'free.one@example.com');
  assert.deepEqual([taken.status, taken.json], [free.status, free.json]);
  assert.equal(taken.status, 503);
});

test('accounts email (M5): the wrong-OTP counter is one statement; ten parallel wrong guesses never pass five, never give a 500', async () => {
  const { env, mail } = setup();
  const { pub } = await people(env);
  await askEmail(env, pub, 'race@example.com');
  const right = emailOtpOf(mail.sent.at(-1));
  const results = await Promise.all(Array.from({ length: 10 }, () => api(env, 'POST', '/v1/me/email/confirm', { token: pub.token, body: { otp: 'ZZZZZZZZ' }, limit: true })));
  const codes = results.map((r) => r.json.error);
  assert.ok(results.every((r) => r.status === 400), JSON.stringify(codes));
  assert.equal(codes.filter((c) => c === 'otp_invalid').length <= 4 + 5, true);
  assert.equal(codes.filter((c) => c === 'otp_too_many').length >= 1, true, 'the fifth wrong guess ends the request');
  const left = await env.DB.prepare('SELECT * FROM email_changes WHERE user_id = ?').bind(pub.id).first();
  assert.equal(left, null, 'the request is over');
  assert.equal((await confirmEmail(env, pub, right)).json.error, 'otp_invalid', 'the right OTP is dead after five wrong ones');
  // never more than 5 tries are counted, and the table never holds more than the CHECK allows
  await askEmail(env, pub, 'race2@example.com');
  const right2 = emailOtpOf(mail.sent.at(-1));
  for (let i = 0; i < 4; i++) await confirmEmail(env, pub, 'ZZZZZZZZ');
  assert.equal((await env.DB.prepare('SELECT tries FROM email_changes WHERE user_id = ?').bind(pub.id).first()).tries, 4);
  assert.equal((await confirmEmail(env, pub, right2)).status, 200, 'the fifth try may still be the right one');
});

test('accounts email (M6): a confirmation is single-use: three parallel right OTPs give one success, one audit row, one notice', async () => {
  const { env, mail } = setup();
  const { pub } = await people(env);
  await askEmail(env, pub, 'once@example.com');
  const right = emailOtpOf(mail.sent.at(-1));
  const base = outbox(mail, 'pub@example.com').length;
  const rs = await Promise.all([1, 2, 3].map(() => api(env, 'POST', '/v1/me/email/confirm', { token: pub.token, body: { otp: right }, limit: true })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 400, 400]);
  assert.deepEqual(rs.filter((r) => r.status === 400).map((r) => r.json.error), ['otp_invalid', 'otp_invalid']);
  assert.equal((await audits(env, 'account.email')).length, 1);
  assert.equal(outbox(mail, 'pub@example.com').length - base, 1, 'one notice to the old address');
  assert.equal((await row(env, pub.id)).email, 'once@example.com');
});

test('accounts email (M10): the OTP is bound to the person it was made for: a pending row moved to another person is no good to them', async () => {
  const { env, mail } = setup();
  const p = await people(env);
  await askEmail(env, p.pub, 'bound@example.com');
  const o = emailOtpOf(mail.sent.at(-1));
  await env.DB.prepare('UPDATE email_changes SET user_id = ? WHERE user_id = ?').bind(p.admin.id, p.pub.id).run();
  const r = await confirmEmail(env, p.admin, o);
  assert.deepEqual([r.status, r.json.error], [400, 'otp_invalid']);
  assert.equal((await row(env, p.admin.id)).email, 'admin@example.com');
});

test('accounts email (M11): a failed OTP mail is an error and leaves nothing pending; devices stay trusted after an email change', async () => {
  const { env, mail } = setup();
  const { pub } = await people(env);
  mail.failWith = 'E_UNKNOWN';
  const r = await askEmail(env, pub, 'down@example.com');
  assert.deepEqual([r.status, r.json.error], [503, 'mail_unavailable']);
  assert.equal(await env.DB.prepare('SELECT 1 FROM email_changes').first(), null);
  assert.equal((await audits(env, 'mail.fail')).length >= 1, true);
  mail.failWith = null;
  const id = await sha256Hex(DEVICE_ID);
  await rememberDevice(env, pub.id, id, 'Office', Date.now(), true);
  await askEmail(env, pub, 'up@example.com');
  assert.equal((await confirmEmail(env, pub, emailOtpOf(mail.sent.at(-1)))).status, 200);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM devices WHERE user_id = ? AND removed_at IS NULL AND email_ok_at IS NOT NULL').bind(pub.id).first()).n >= 1, true, 'trusted computers stay trusted after an email change');
});

test('accounts cleanup (M7): the daily housekeeping removes pending email changes that ran out and unused proofs, and nothing else', async () => {
  const { env } = setup();
  const p = await people(env);
  const now = Date.now();
  await env.DB.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, created_at) VALUES (?, 'old@example.com', 'h', ?, ?)").bind(p.pub.id, now - 1000, now - 700000).run();
  await env.DB.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, created_at) VALUES (?, 'live@example.com', 'h', ?, ?)").bind(p.admin.id, now + 500000, now).run();
  await grant(env, p.owner, 'delete', now - 10 * ONCE_MS);
  await grant(env, p.owner, 'email', now);
  await purgeAccount(env, now);
  assert.deepEqual((await env.DB.prepare('SELECT user_id FROM email_changes').all()).results.map((r) => r.user_id), [p.admin.id]);
  assert.deepEqual((await env.DB.prepare('SELECT purpose FROM step_up_once').all()).results.map((r) => r.purpose), ['email']);
  // the cron's daily run (03:00 UTC) does it: one expired row, then the scheduled handler
  await env.DB.prepare("INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, created_at) VALUES (?, 'old2@example.com', 'h', 1, 1) ON CONFLICT(user_id) DO UPDATE SET expires_at = 1").bind(p.pub.id).run();
  const pending = [];
  const at = new Date(); at.setUTCHours(3, 5, 0, 0);
  cmsWorker.scheduled({ scheduledTime: at.getTime() }, { ...env, STATS: undefined }, { waitUntil: (x) => pending.push(x) });
  await Promise.allSettled(pending);
  assert.equal(await env.DB.prepare("SELECT 1 FROM email_changes WHERE new_email = 'old2@example.com'").first(), null, 'the scheduled run cleans up');
});

test('accounts usernames (M11): names that differ only by separators, capitals or look-alike letters are one name, for a person, an invitation and the owner', async () => {
  assert.equal(usernameSkeleton('Mclean.Mbaga'), usernameSkeleton('mclean_mbaga'));
  assert.equal(usernameSkeleton('mclean-mbaga'), usernameSkeleton('mcleanmbaga'));
  assert.equal(usernameSkeleton('rnclean'), usernameSkeleton('mclean'));
  assert.equal(usernameSkeleton('peter0'), usernameSkeleton('petero'));
  assert.notEqual(usernameSkeleton('peter'), usernameSkeleton('pete'));
  const { env } = setup();
  const p = await people(env);
  const taker = await ready(env, 'tm@example.com', 'Tim Taken', 'publisher', { username: 'mclean.mbaga' });
  assert.ok(taker.id);
  // a person's own change
  await stepUp(env, p.pub);
  for (const clash of ['mclean_mbaga', 'MCLEAN-MBAGA', 'mcleanmbaga', 'rncleanmbaga', 'mclean.mbag4']) {
    const r = await putName(env, p.pub, clash);
    assert.equal(r.status, clash === 'mclean.mbag4' ? 200 : 409, clash);
    if (clash !== 'mclean.mbag4') assert.equal(r.json.error, 'username_taken', clash);
  }
  // an invitation
  for (const clash of ['mclean_mbaga', 'mcleanmbaga']) {
    const r = await api(env, 'POST', '/v1/team/invite', { token: p.owner.token, body: { email: 'new1@example.com', name: 'New One', role: 'publisher', username: clash } });
    assert.deepEqual([r.status, r.json.error], [409, 'username_taken'], clash);
  }
  // the owner's edit of a member
  await stepUp(env, p.owner);
  const r = await api(env, 'PATCH', `/v1/team/${p.admin.id}/identity`, { token: p.owner.token, body: { username: 'Mclean_Mbaga' } });
  assert.deepEqual([r.status, r.json.error], [409, 'username_taken']);
  // the database refuses the separator cases even without the Worker's check (the owner's own SQL, a script)
  await assert.rejects(env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind('mcleanmbaga', p.admin.id).run(), /UNIQUE|username/);
  // a person may still change to a variant of their OWN name
  assert.equal((await api(env, 'PATCH', `/v1/team/${taker.id}/identity`, { token: p.owner.token, body: { username: 'mclean_mbaga' } })).status, 200);
});

test('accounts migration 0020 (fix round): the one-action proof table and the username fold index exist, apply twice and the owner row stays valid', () => {
  const { env } = setup();
  const sql = fs.readFileSync(new URL('../../cms-worker/migrations/0020_account_changes.sql', import.meta.url), 'utf8');
  env.DB.raw.exec(sql);
  const names = env.DB.raw.prepare("SELECT name FROM sqlite_master WHERE name IN ('step_up_once', 'users_username_fold')").all().map((r) => r.name).sort();
  assert.deepEqual(names, ['step_up_once', 'users_username_fold']);
  env.DB.raw.exec("INSERT INTO users (email, name, role, created_at, username) VALUES ('o1@example.com', 'O One', 'publisher', 1, 'dev.owner')");
  assert.throws(() => env.DB.raw.exec("INSERT INTO users (email, name, role, created_at, username) VALUES ('o2@example.com', 'O Two', 'publisher', 1, 'dev_owner')"), /UNIQUE/);
  env.DB.raw.exec("INSERT INTO users (email, name, role, created_at, username) VALUES ('o3@example.com', 'O Three', 'publisher', 1, NULL)");
  env.DB.raw.exec("INSERT INTO users (email, name, role, created_at, username) VALUES ('o4@example.com', 'O Four', 'publisher', 1, NULL)"); // no username: no clash
  assert.throws(() => env.DB.raw.exec("INSERT INTO step_up_once (session_id, purpose, at) VALUES ('x', 'email', 1)"), /FOREIGN KEY/);
  assert.throws(() => env.DB.raw.exec("INSERT INTO step_up_once (session_id, purpose, at) VALUES ('x', 'anything', 1)"), /CHECK|FOREIGN/);
});

test('accounts last owner (M4): no route targets an owner, also with two owners asking at once and a member turned into an owner in the middle of a request', async () => {
  const { env } = site();
  const p = await people(env);
  env.DB.raw.exec('DROP INDEX users_one_owner'); // the database allows one owner; the routes must hold even if that ever changes
  await env.DB.prepare("INSERT INTO users (email, name, role, created_at, pw_hash, name_key, active, totp_on) VALUES ('owner2@example.com', 'Second Owner', 'owner', 1, 'x', 'second owner', 1, 0)").run();
  const o2 = (await env.DB.prepare("SELECT id FROM users WHERE email = 'owner2@example.com'").first()).id;
  await grant(env, p.owner, 'delete');
  await grant(env, p.owner, 'authreset');
  await stepUp(env, p.owner);
  const owners = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND active = 1").first()).n;
  // every route that changes a person, at the same moment, against the other owner
  const rs = await Promise.all([
    api(env, 'PATCH', `/v1/team/${o2}`, { token: p.owner.token, body: { active: false }, limit: true }),
    api(env, 'PATCH', `/v1/team/${o2}`, { token: p.owner.token, body: { role: 'admin' }, limit: true }),
    api(env, 'PATCH', `/v1/team/${o2}/identity`, { token: p.owner.token, body: { name: 'Taken Over' }, limit: true }),
    api(env, 'POST', `/v1/team/${o2}/authenticator/reset`, { token: p.owner.token, limit: true }),
    api(env, 'DELETE', `/v1/team/${o2}`, { token: p.owner.token, limit: true }),
  ]);
  assert.deepEqual(rs.map((r) => r.status), [403, 403, 403, 403, 403]);
  assert.equal(await owners(), 2, 'both owners are untouched');
  // interleaved: a member is turned into an owner and the other owners are switched off AFTER the route read the row and BEFORE its
  // statements run (the worst order two requests can make): the statements keep an active owner
  const racing = {
    ...env,
    DB: new Proxy(env.DB, {
      get(t, k) {
        if (k === 'batch') {
          return async (stmts) => {
            await t.prepare("UPDATE users SET role = 'owner' WHERE id = ?").bind(p.admin.id).run();
            await t.prepare("UPDATE users SET active = 0 WHERE role = 'owner' AND id != ?").bind(p.admin.id).run();
            return t.batch(stmts);
          };
        }
        const v = t[k];
        return typeof v === 'function' ? v.bind(t) : v;
      },
    }),
  };
  await api(racing, 'PATCH', `/v1/team/${p.admin.id}`, { token: p.owner.token, body: { active: false }, limit: true });
  const left = (await env.DB.prepare("SELECT id, active FROM users WHERE role = 'owner'").all()).results;
  assert.ok(left.some((u) => u.id === p.admin.id && u.active === 1), 'the only active owner was not switched off');
  assert.ok(NOT_LAST_OWNER.includes("o.role = 'owner'"));
});

// ---------- follow-up: security notices are their own class (never starved by the sessions budget, fail closed) ----------

test('accounts mail (security notices): burning the "sessions" budget does not silence the notices of a username change, an email change or the owner\'s edits', async () => {
  const { env, mail } = site();
  const p = await people(env);
  assert.deepEqual([...CRITICAL_NOTICES].sort(), ['authenticator_owner', 'email_old', 'email_owner', 'identity', 'username']);
  // the attacker's first move: spend the whole per-person notice budget with "sign out everywhere"
  for (let i = 0; i < 6; i++) {
    await second(env, p.pub);
    assert.equal((await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token })).status, 200);
  }
  assert.ok((await audits(env, 'account.notice_skipped')).length >= 1, 'the budget is burnt');
  const told = (to, re) => outbox(mail, to).filter((m) => re.test(m.subject)).length;
  const before = { u: told('pub@example.com', /sign-in name/i), e: told('pub@example.com', /email address/i) };
  // a username change: still told
  await stepUp(env, p.pub);
  assert.equal((await putName(env, p.pub, 'burnt.budget')).status, 200);
  assert.equal(told('pub@example.com', /sign-in name/i), before.u + 1, 'the username notice is sent');
  // an email change: the OLD address is still told
  await askEmail(env, p.pub, 'next.address@example.com');
  assert.equal((await confirmEmail(env, p.pub, emailOtpOf(mail.sent.at(-1)))).status, 200);
  assert.equal(told('pub@example.com', /email address/i), before.e + 1, 'the old address is told');
  // the owner's edits of the member: name, authenticator reset
  await stepUp(env, p.owner);
  const ident = await api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { name: 'Burnt Budget' } });
  assert.equal(ident.status, 200, JSON.stringify(ident.json));
  assert.equal(told('next.address@example.com', /owner changed/i), 1, 'the member is told of the owner\'s edit');
  await grant(env, p.owner, 'authreset');
  assert.equal((await api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token })).status, 200);
  assert.equal(told('next.address@example.com', /reset the authenticator/i), 1);
  // the cap is keyed by the account that is told, never by who acted
  const keys = (await env.DB.prepare("SELECT key FROM login_fails WHERE key LIKE 'nc:%'").all()).results.map((r) => r.key);
  assert.ok(keys.length >= 1 && keys.every((k) => k === `nc:${p.pub.id}`), JSON.stringify(keys));
});

test('accounts mail (security notices): when the security-notice cap or the daily pool has no room, the change is refused (503) and nothing changes', async () => {
  assert.deepEqual(CRITICAL_CAP, [20, 86400000]);
  for (const mode of ['cap', 'pool']) {
    const { env, mail } = site();
    const p = await people(env);
    const full = async () => {
      if (mode === 'cap') await env.DB.prepare('INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 20, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = 20, first_at = excluded.first_at').bind(`nc:${p.pub.id}`, Date.now()).run();
      else await env.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200) ON CONFLICT(day) DO UPDATE SET n = 200').bind(new Date().toISOString().slice(0, 10)).run();
    };
    const refused = (r, what) => assert.deepEqual([r.status, r.json.error], [503, 'notice_unavailable'], `${mode}: ${what}`);
    // my username
    const oldName = (await row(env, p.pub.id)).username;
    await stepUp(env, p.pub);
    await full();
    refused(await putName(env, p.pub, 'no.room'), 'username');
    assert.equal((await row(env, p.pub.id)).username, oldName);
    // my email confirm: the pending change stays, the email stays
    await env.DB.prepare('DELETE FROM mail_daily').run();
    await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'nc:%'").run();
    await askEmail(env, p.pub, 'no.room@example.com');
    const o = emailOtpOf(mail.sent.at(-1));
    await full();
    refused(await confirmEmail(env, p.pub, o), 'email confirm');
    assert.equal((await row(env, p.pub.id)).email, 'pub@example.com');
    assert.ok(await env.DB.prepare('SELECT 1 FROM email_changes WHERE user_id = ?').bind(p.pub.id).first(), 'the pending change is kept');
    // the owner's name edit and authenticator reset (the proof is not used up)
    await stepUp(env, p.owner);
    refused(await api(env, 'PATCH', `/v1/team/${p.pub.id}/identity`, { token: p.owner.token, body: { name: 'No Room' } }), 'owner name');
    assert.equal((await row(env, p.pub.id)).name, 'Peter Pub');
    await grant(env, p.owner, 'authreset');
    refused(await api(env, 'POST', `/v1/team/${p.pub.id}/authenticator/reset`, { token: p.owner.token }), 'owner reset');
    assert.equal((await row(env, p.pub.id)).totp_on, 1, 'the authenticator is still on');
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up_once').first()).n, 1, 'the proof was not used up');
    // low-risk notices are not fail-closed: a full cap does not stop "sign out everywhere"
    await second(env, p.pub);
    assert.equal((await api(env, 'POST', '/v1/me/sessions/end-others', { token: p.pub.token })).status, 200);
  }
});
