// CMS Worker (cms-worker/): usernames, the owner's first run, temporary passwords and the CEO's reset
// (design 2026-12-14, docs/superpowers/specs/2026-12-14-first-run-and-password-policy-design.md).
// Every password and key here is MADE UP. The real initial password is never written anywhere in the repository.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, acceptInvite, signIn, DEVICE_ID, ageMail } from '../../cms-worker/test/helpers.mjs';
import { spyDb } from '../../cms-worker/test/db-spy.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { createInvite } from '../../cms-worker/src/auth.js';
import { anonKey, purgeLoginFails } from '../../cms-worker/src/lockout.js';
import { hmacHex } from '../../cms-worker/src/crypto.js';
import { checkUsername, RESERVED } from '../../cms-worker/src/username.js';
import { newTempPassword, meetsPolicy, TEMP_LEN } from '../../cms-worker/src/temp-password.js';
import { tempPasswordEmail } from '../../cms-worker/src/mail.js';
import * as script from '../../cms-worker/scripts/owner-invite.mjs';

const SCRIPT = fileURLToPath(new URL('../../cms-worker/scripts/owner-invite.mjs', import.meta.url));
const MIGRATIONS = new URL('../../cms-worker/migrations/', import.meta.url);
const KDF = { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 };
const FIRST_PASSWORD = '24681357'; // made up
const FIRST_KEY = Buffer.alloc(32, 5).toString('base64url'); // stands for the Argon2id key of the made-up initial password
const NEW_KEY = Buffer.alloc(32, 6).toString('base64url'); // the key of the password the owner creates
const WRONG_KEY = Buffer.alloc(32, 8).toString('base64url');
const KEY = Buffer.alloc(32, 7).toString('base64url');
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const SUBJECT = 'Your Mayobe Bros Admin temporary password';
const B64URL22 = /^[A-Za-z0-9_-]{22}$/;

const login = (env, body, ip = '203.0.113.7') => call(env, 'POST', '/v1/auth/login', { body: { deviceId: DEVICE_ID, ...body }, ip });
const accept = (env, body, ip = '203.0.113.9') => call(env, 'POST', '/v1/temp-password/accept', { body: { identifier: 'mclean.mbaga', key: NEW_KEY, ...body }, ip });
const failRow = (env, key) => env.DB.prepare('SELECT * FROM login_fails WHERE key = ?').bind(key).first();
const fails = async (env, key) => (await failRow(env, key))?.n ?? 0;
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const userRow = (env, email) => env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(email).first();
const inviteRow = (env, id) => env.DB.prepare('SELECT * FROM invites WHERE user_id = ?').bind(id).first();
const tempMails = (env) => env.MAILBOX.sent.filter((m) => m.subject === SUBJECT);
const tempOf = (msg) => /^([^\s]{12})$/m.exec(msg?.text || '')?.[1] ?? null;
const ip = (i) => `198.51.100.${i}`;

// An environment whose site catalog (authors, categories) can be read: the team's invite route needs it.
const pair = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
function catalogEnv() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', author: 'Test Owner', authors: [{ name: 'Test Owner', slug: 'test-owner', role: 'Writer', email: 'someone@example.com', bio: 'x'.repeat(200) }] })],
    ['data/search.json', '[]'],
  ]);
  return makeEnv({ GITHUB: new FakeGitHub({ files }), GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
}

// The owner's first run, made with the script's own SQL (the made-up key stands in for Argon2id: the Worker only ever
// sees the key). Returns the user's id and what the script made.
async function firstRunOwner(env, { email = 'owner@example.com', username = 'mclean.mbaga', now = Date.now(), key = FIRST_KEY } = {}) {
  const out = await script.ownerFirstRunSql({ email, name: 'Test Owner', username, pepper: env.PEPPER, password: FIRST_PASSWORD, now, derive: async () => key });
  for (const s of out.sql) env.DB.raw.exec(s);
  return { ...out, id: (await userRow(env, email)).id, email, username };
}
const trigger = (env, body = {}, at) => login(env, { identifier: 'mclean.mbaga', key: FIRST_KEY, ...body }, at);

// A publisher WITH a username (ana.writer) who has accepted the invitation and has the password KEY. Her email reaches nobody.
async function usernameAccount(env, { email = 'ana@example.com', username = 'ana.writer' } = {}) {
  const code = await createInvite(env, { email, name: 'Ana', role: 'publisher' }, { username });
  const r = await acceptInvite(env, { identifier: username, mailTo: email, code, key: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { code, id: r.json.me.id };
}

// Frees the first-run mail slots (so a test can ask again at once) without touching anything else.
const ageTempMail = async (env, ms = 6 * MIN) => {
  await env.DB.prepare('UPDATE temp_mail_log SET at = at - ?').bind(ms).run();
  await env.DB.prepare("UPDATE invites SET expires_at = ? WHERE kind = 'temp'").bind(Date.now() - 1).run(); // a valid pending one is not replaced
};
// Only the mail slots (the temporary password stays valid and pending).
const ageMailSlots = (env, ms = 6 * MIN) => env.DB.prepare('UPDATE temp_mail_log SET at = at - ?').bind(ms).run();
const anonRow = async (env, name) => failRow(env, await anonKey(env, name));

// Every table of the database as one text, for "this secret is stored nowhere".
function dumpDb(env) {
  const tables = env.DB.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((t) => t.name);
  return tables.map((t) => JSON.stringify(env.DB.raw.prepare(`SELECT * FROM "${t}"`).all())).join('\n');
}

// Every console line written while fn runs.
async function withConsole(fn) {
  const lines = [];
  const saved = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) {
    saved[k] = console[k];
    console[k] = (...a) => lines.push(a.map(String).join(' '));
  }
  try { await fn(); } finally { Object.assign(console, saved); }
  return lines;
}

// A fresh database up to (and including) migration `upto`.
function dbUpTo(upto) {
  const db = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql')).sort()) {
    if (f.slice(0, 4) <= upto) db.exec(fs.readFileSync(new URL(f, MIGRATIONS), 'utf8'));
  }
  return db;
}
const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

// ---------- migration 0018 ----------

test('migration 0018: a fresh database has the new columns, the unique username index and the mail log', () => {
  const db = dbUpTo('0018');
  for (const c of ['username', 'bootstrap_hash', 'bootstrap_expires_at']) assert.ok(columns(db, 'users').includes(c), `users.${c}`);
  for (const c of ['kind', 'tries', 'created_at']) assert.ok(columns(db, 'invites').includes(c), `invites.${c}`);
  assert.deepEqual(columns(db, 'temp_mail_log'), ['id', 'user_id', 'at']);
  const idx = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users_username'").get();
  assert.match(idx.sql, /UNIQUE INDEX users_username ON users\(lower\(username\)\) WHERE username IS NOT NULL/);
});

test('migration 0018: applies over the real 0017 schema, keeps every row, and cannot be run twice', () => {
  const db = dbUpTo('0017');
  const now = Date.now();
  db.prepare("INSERT INTO users (email, name, role, salt, pw_hash, created_at) VALUES ('o@example.com', 'O', 'owner', 'salt', 'hash', ?)").run(now);
  db.prepare("INSERT INTO users (email, name, role, salt, created_at) VALUES ('p@example.com', 'P', 'publisher', 'salt2', ?)").run(now);
  db.prepare('INSERT INTO invites (user_id, code_hash, expires_at) VALUES (2, ?, ?)').run('a'.repeat(64), now + DAY);
  db.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (1, 'code', ?)").run(now);
  db.exec(fs.readFileSync(new URL('0018_username_first_run.sql', MIGRATIONS), 'utf8'));
  assert.deepEqual(db.prepare('SELECT email, pw_hash, username, bootstrap_hash, bootstrap_expires_at FROM users ORDER BY id').all().map((u) => ({ ...u })),
    [{ email: 'o@example.com', pw_hash: 'hash', username: null, bootstrap_hash: null, bootstrap_expires_at: null },
      { email: 'p@example.com', pw_hash: null, username: null, bootstrap_hash: null, bootstrap_expires_at: null }]);
  const inv = db.prepare('SELECT user_id, code_hash, kind, tries, created_at FROM invites').get();
  assert.deepEqual({ ...inv }, { user_id: 2, code_hash: 'a'.repeat(64), kind: 'invite', tries: 0, created_at: null });
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_log').get().n, 1);
  assert.throws(() => db.exec(fs.readFileSync(new URL('0018_username_first_run.sql', MIGRATIONS), 'utf8')), /duplicate column name|already exists/);
});

test('migration 0018: the database itself refuses a bad or repeated username and a bad invite kind', () => {
  const db = dbUpTo('0018');
  const add = (email, username) => db.prepare("INSERT INTO users (email, name, role, salt, username, created_at) VALUES (?, 'N', 'publisher', 's', ?, 1)").run(email, username);
  add('a@example.com', 'ok.name_1-x');
  add('b@example.com', null);
  add('c@example.com', null); // many people may have no username
  // a username can never look like an email (an "@" is refused): that is what keeps the two kinds of name apart
  for (const bad of ['ab', 'a'.repeat(31), 'Upper.case', 'with space', 'at@sign', 'a@b.co', '@@@', 'tab\tname', 'caféx']) {
    assert.throws(() => add(`${Math.random()}@example.com`, bad), /CHECK constraint/, JSON.stringify(bad));
  }
  assert.match(fs.readFileSync(new URL('0018_username_first_run.sql', MIGRATIONS), 'utf8'), /instr\(username, '@'\) = 0/);
  add('d@example.com', 'abc');
  add('e@example.com', 'a'.repeat(30));
  assert.throws(() => add('f@example.com', 'ok.name_1-x'), /UNIQUE constraint/);
  assert.throws(() => db.prepare("INSERT INTO invites (user_id, code_hash, expires_at, kind) VALUES (1, 'x', 1, 'other')").run(), /CHECK constraint/);
});

// ---------- usernames ----------

test('username rules: 3 to 30 of a-z 0-9 . _ -, case folded, reserved words refused', () => {
  const ok = (s) => checkUsername(s);
  assert.deepEqual(ok('mclean.mbaga'), { ok: true, username: 'mclean.mbaga' });
  assert.deepEqual(ok('  Ana_W-1  '), { ok: true, username: 'ana_w-1' });
  assert.equal(ok('abc').ok, true);
  assert.equal(ok('a'.repeat(30)).ok, true);
  for (const bad of ['ab', 'a'.repeat(31), '', 'two words', 'caféx', 'a@b.co', 'a/b', 'a​bc', 'x\ny', 5, null, undefined, {}]) {
    assert.deepEqual(ok(bad), { ok: false, reason: 'shape' }, JSON.stringify(bad));
  }
  for (const w of ['admin', 'owner', 'root', 'system', 'support', 'mayobe', 'ceo', 'Administrator', 'ad.min', 'may-obe', 'mayobe.bros', 'no_reply']) {
    assert.deepEqual(ok(w), { ok: false, reason: 'reserved' }, w);
  }
  for (const w of ['admin', 'owner', 'root', 'system', 'support', 'mayobe', 'ceo']) assert.ok(RESERVED.has(w), w);
  assert.equal(ok('mclean.mbaga').ok, true);
});

// ---------- the temporary password ----------

test('temporary password: 12 characters, 10,000 samples all meet the policy, never a look-alike, uniform enough', () => {
  const count = (s, re) => (s.match(re) || []).length;
  const seen = { digits3: 0, symbols1: 0, upper2: 0, lower2: 0 };
  const chars = new Map();
  for (let i = 0; i < 10000; i++) {
    const p = newTempPassword();
    assert.equal(p.length, TEMP_LEN);
    assert.equal(TEMP_LEN, 12);
    assert.doesNotMatch(p, /[0O1lI]/, p);
    assert.ok(count(p, /[A-Z]/g) >= 2 && count(p, /[a-z]/g) >= 2 && count(p, /[0-9]/g) >= 3 && count(p, /[^A-Za-z0-9]/g) >= 1, p);
    assert.match(p, /^[A-HJ-NP-Za-km-z2-9!#$%&*+=?@_-]{12}$/, p);
    assert.ok(meetsPolicy(p));
    if (count(p, /[0-9]/g) === 3) seen.digits3++;
    if (count(p, /[^A-Za-z0-9]/g) === 1) seen.symbols1++;
    if (count(p, /[A-Z]/g) === 2) seen.upper2++;
    if (count(p, /[a-z]/g) === 2) seen.lower2++;
    for (const c of p) chars.set(c, (chars.get(c) || 0) + 1);
  }
  // the minimum counts are really reachable (a generator that asked for more than the policy would never show them)
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 0, `no sample with exactly the minimum (${k})`);
  assert.ok(chars.size >= 60, `only ${chars.size} different characters seen`);
  const unique = new Set(Array.from({ length: 200 }, () => newTempPassword()));
  assert.equal(unique.size, 200);
});

test('the password policy function: 2 upper, 2 lower, 3 digits, 1 symbol, at least 10', () => {
  assert.ok(meetsPolicy('AAbb123!!!'));
  assert.ok(meetsPolicy('AAbb123!!!'.padEnd(128, '!')));
  // one short of each rule in turn (the filler is a symbol, which no rule limits)
  for (const bad of ['Abbb123!!!', 'AAb1234!!!', 'AAbbb12!!!', 'AAbb123456', 'AAbb123!', '', 5, null]) assert.ok(!meetsPolicy(bad), String(bad));
  assert.ok(!meetsPolicy('AAbb123!'.padEnd(129, 'x')));
});

// ---------- the salt lookup by username ----------

test('salt: the real salt answers only the name that reaches the account; every other name gets a made-up one', async () => {
  const env = makeEnv();
  await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' }, { username: 'ana.writer' });
  await createInvite(env, { email: 'bo@example.com', name: 'Bo', role: 'publisher' }); // no username: reached by email
  const real = (await userRow(env, 'ana@example.com')).salt;
  const boReal = (await userRow(env, 'bo@example.com')).salt;
  for (const body of [{ identifier: 'ana.writer' }, { identifier: ' ANA.Writer ' }]) {
    const r = await call(env, 'POST', '/v1/auth/salt', { body });
    assert.equal(r.status, 200, JSON.stringify(body));
    assert.deepEqual(r.json, { salt: real, kdf: KDF });
  }
  for (const body of [{ identifier: 'bo@example.com' }, { email: 'Bo@Example.com' }, { identifier: ' BO@example.com ', email: ' BO@example.com ' }]) {
    assert.deepEqual((await call(env, 'POST', '/v1/auth/salt', { body })).json, { salt: boReal, kdf: KDF }, JSON.stringify(body));
  }
  // the email of an account that HAS a username is an unknown name: a made-up, stable salt, never the real one
  for (const body of [{ identifier: 'ana@example.com' }, { email: 'Ana@Example.com' }]) {
    const r = await call(env, 'POST', '/v1/auth/salt', { body });
    assert.equal(r.status, 200);
    assert.notEqual(r.json.salt, real, 'the real salt must not answer the email of a username account');
    assert.match(r.json.salt, B64URL22);
  }
  const a = await call(env, 'POST', '/v1/auth/salt', { body: { identifier: 'nobody.here' } });
  const b = await call(env, 'POST', '/v1/auth/salt', { body: { identifier: 'Nobody.Here' } });
  assert.deepEqual(Object.keys(a.json).sort(), ['kdf', 'salt']);
  assert.match(a.json.salt, B64URL22);
  assert.equal(a.json.salt, b.json.salt);
  assert.notEqual(a.json.salt, real);
  assert.notEqual(a.json.salt, boReal);
  // the made-up salt of the email is the one an environment where nobody has that email would answer
  const empty = makeEnv();
  const viaEmail = await call(env, 'POST', '/v1/auth/salt', { body: { identifier: 'ana@example.com' } });
  assert.equal(viaEmail.json.salt, (await call(empty, 'POST', '/v1/auth/salt', { body: { identifier: 'ana@example.com' } })).json.salt);
  for (const body of [{}, { identifier: 5 }, { identifier: null }, { identifier: 'a', email: 'b@example.com' }]) {
    assert.equal((await call(env, 'POST', '/v1/auth/salt', { body })).status, 400, JSON.stringify(body));
  }
});

// ---------- signing in by username or email ----------

test('sign-in: an account with a username signs in by it (any case, spaces); its email reaches nobody; one without signs in by email', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' }, { username: 'ana.writer' });
  // the person accepts as her username (the email of a username account is an unknown name there too)
  const viaEmail = await acceptInvite(env, { email: 'ana@example.com', code, key: KEY });
  assert.deepEqual([viaEmail.status, viaEmail.json], [400, { error: 'invite_invalid' }]);
  const acc = await acceptInvite(env, { identifier: 'ana.writer', mailTo: 'ana@example.com', code, key: KEY });
  assert.equal(acc.status, 200, JSON.stringify(acc.json));
  assert.equal(acc.json.me.username, 'ana.writer');
  for (const body of [{ identifier: 'ana.writer' }, { identifier: ' Ana.Writer ' }, { identifier: 'ANA.WRITER' }]) {
    await ageMail(env);
    const r = await signIn(env, { ...body, key: KEY, mailTo: 'ana@example.com' });
    assert.equal(r.status, 200, `${JSON.stringify(body)} ${JSON.stringify(r.json)}`);
    assert.equal(r.json.me.id, acc.json.me.id);
    assert.equal(r.json.me.username, 'ana.writer');
  }
  assert.equal((await call(env, 'GET', '/v1/me', { token: acc.json.token })).json.username, 'ana.writer');
  // her email, in any form, with the RIGHT key: refused like an unknown name
  for (const [i, body] of [{ identifier: 'ana@example.com' }, { identifier: 'ANA@Example.com' }, { email: 'ana@example.com' }, { identifier: 'ana@example.com', email: 'ana@example.com' }].entries()) {
    const r = await login(env, { ...body, key: KEY }, ip(10 + i));
    assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }], JSON.stringify(body));
  }
  const w = await login(env, { identifier: 'ana.writer', key: WRONG_KEY }, ip(20));
  assert.deepEqual([w.status, w.json], [401, { error: 'sign_in_failed' }]);
  // a person invited without a username signs in by email only
  const boCode = await createInvite(env, { email: 'bo@example.com', name: 'Bo', role: 'publisher' });
  const bo = await acceptInvite(env, { email: 'bo@example.com', code: boCode, key: KEY });
  assert.equal(bo.status, 200);
  assert.equal(bo.json.me.username, null);
  await ageMail(env);
  assert.equal((await signIn(env, { identifier: 'bo@example.com', key: KEY })).status, 200);
  assert.equal((await login(env, { identifier: 'bo', key: KEY }, ip(1))).status, 401);
});

test('sign-in: the request must name one account in a string; both fields must agree', async () => {
  const env = makeEnv();
  await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' }, { username: 'ana.writer' });
  for (const body of [{ key: KEY }, { identifier: 5, key: KEY }, { identifier: 'ana.writer', email: 'ana@example.com', key: KEY }, { identifier: 'a'.repeat(300), key: KEY }, { identifier: '', key: KEY }]) {
    const r = await login(env, body);
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], JSON.stringify(body).slice(0, 80));
  }
  assert.equal((await login(env, { identifier: 'ana.writer', key: 'short' })).json.error, 'bad_key');
});

test('lockout: the username counts on the account; its email counts as an unknown name, apart, and they never touch each other', async () => {
  const env = makeEnv();
  await usernameAccount(env);
  for (let i = 0; i < 10; i++) { // each try from its own network
    const r = await login(env, { identifier: 'ana.writer', key: WRONG_KEY }, ip(i));
    assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }], `try ${i + 1}`);
  }
  assert.equal(await fails(env, 'acct:ana@example.com'), 10);
  assert.equal(await failRow(env, 'acct:ana.writer'), null);
  assert.equal(await anonRow(env, 'ana.writer'), null);
  assert.equal(await anonRow(env, 'ana@example.com'), null);
  // the username is locked: refused even with the right key
  const locked = await login(env, { identifier: 'ana.writer', key: KEY }, ip(50));
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error, 'locked');
  // her email is NOT locked by that (nothing links the two): an ordinary refusal, on its own budget
  const viaEmail = await login(env, { identifier: 'ana@example.com', key: KEY }, ip(51));
  assert.deepEqual([viaEmail.status, viaEmail.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await anonRow(env, 'ana@example.com')).n, 1);
  assert.equal(await fails(env, 'acct:ana@example.com'), 10, 'the email form never counts on the account');
  // the owner's Unlock (keyed by the account's email) frees the username
  await env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind('acct:ana@example.com').run();
  assert.equal((await signIn(env, { identifier: 'ana.writer', key: KEY, mailTo: 'ana@example.com' })).status, 200);
});

test('lockout: the email of a username account and an unknown email get the same answers, the same counts and the same locks', async () => {
  const env = makeEnv();
  await usernameAccount(env);
  const seq = async (id) => {
    const out = [];
    for (let i = 0; i < 12; i++) {
      const r = await login(env, { identifier: id, key: i === 3 ? KEY : WRONG_KEY }, ip(100 + i)); // one try uses the account's REAL key
      out.push([r.status, r.json.error, r.json.retryAfter !== undefined]);
    }
    return out;
  };
  const real = await seq('ana@example.com'); // the email of a username account
  const unknown = await seq('zed@example.com'); // an email nobody has
  assert.deepEqual(real, unknown);
  assert.deepEqual(real.slice(0, 10).map((x) => x[0]), Array(10).fill(401));
  assert.deepEqual(real.slice(10).map((x) => x[1]), ['locked', 'locked']);
  const row = (k) => failRow(env, k).then((r) => r && { n: r.n, locks: r.locks, locked: r.until != null });
  assert.deepEqual(await row(await anonKey(env, 'ana@example.com')), await row(await anonKey(env, 'zed@example.com')));
  assert.equal(await fails(env, 'acct:ana@example.com'), 0, 'not a try on the account');
  // and the account itself, reached by its username, is untouched by all of it
  assert.equal((await signIn(env, { identifier: 'ana.writer', key: KEY, mailTo: 'ana@example.com' }, { ip: '192.0.2.200' })).status, 200);
});

test('lockout: an unknown username gets the same budget behaviour as a known one (nothing says which exists)', async () => {
  const env = makeEnv();
  await usernameAccount(env);
  const seq = async (id) => {
    const out = [];
    for (let i = 0; i < 11; i++) { const r = await login(env, { identifier: id, key: WRONG_KEY }, ip(100 + i)); out.push([r.status, r.json.error, r.json.retryAfter]); }
    return out;
  };
  assert.deepEqual(await seq('ana.writer'), await seq('nobody.here'));
});

// ---------- an account with a username is reached only by it ----------

test('reach: unknown username, unknown email, the email of a username account and a wrong password get byte-for-byte the same answer on every route', async () => {
  const env = makeEnv();
  await usernameAccount(env);
  // sign-in
  const logins = {
    unknownUsername: { identifier: 'nobody.here', key: WRONG_KEY },
    unknownEmail: { identifier: 'nobody@example.com', key: WRONG_KEY },
    emailOfUsernameAccount: { identifier: 'ana@example.com', key: KEY }, // even the RIGHT key does not reach her by email
    emailOfUsernameAccountWrongKey: { identifier: 'ana@example.com', key: WRONG_KEY },
    wrongPasswordOnUsername: { identifier: 'ana.writer', key: WRONG_KEY },
  };
  const seen = new Set();
  let i = 0;
  for (const [name, body] of Object.entries(logins)) {
    const r = await login(env, body, ip(60 + i++));
    assert.equal(r.status, 401, name);
    seen.add(JSON.stringify([r.status, r.json]));
  }
  assert.equal(seen.size, 1, [...seen].join(' | '));
  // the temporary-password route
  const temps = new Set();
  for (const identifier of ['nobody.here', 'nobody@example.com', 'ana@example.com', 'ana.writer']) {
    const r = await accept(env, { identifier, tempPassword: 'AAbb234!xyzK' }, ip(80 + i++));
    temps.add(JSON.stringify([r.status, r.json]));
  }
  assert.deepEqual([...temps], [JSON.stringify([401, { error: 'temp_password_invalid' }])]);
  // the invitation-accept route (a made-up key)
  const accepts = new Set();
  for (const identifier of ['nobody.here', 'nobody@example.com', 'ana@example.com', 'ana.writer']) {
    const r = await call(env, 'POST', '/v1/setup/accept', { body: { identifier, code: 'ABCDEFGHJKMNPQRS', key: KEY, deviceId: DEVICE_ID }, ip: ip(120 + i++) });
    accepts.add(JSON.stringify([r.status, r.json]));
  }
  assert.deepEqual([...accepts], [JSON.stringify([400, { error: 'invite_invalid' }])]);
  // the salt route: the same shape and status for every name, and never the real salt for the email of a username account
  const real = (await userRow(env, 'ana@example.com')).salt;
  const shapes = new Set();
  for (const identifier of ['nobody.here', 'nobody@example.com', 'ana@example.com', 'ana.writer']) {
    const r = await call(env, 'POST', '/v1/auth/salt', { body: { identifier } });
    assert.match(r.json.salt, B64URL22, identifier);
    shapes.add(JSON.stringify([r.status, Object.keys(r.json), r.json.salt.length, r.json.kdf]));
    assert.equal(r.json.salt === real, identifier === 'ana.writer', identifier);
  }
  assert.equal(shapes.size, 1);
});

test('reach: the email of a username account runs the same statements and the same PEPPER work as an unknown name', async () => {
  const env = makeEnv();
  await usernameAccount(env);
  const reads = { n: 0 };
  const pepper = env.PEPPER;
  Object.defineProperty(env, 'PEPPER', { get() { reads.n++; return pepper; } });
  const log = spyDb(env);
  const probe = async (path, body, at) => {
    log.reset();
    reads.n = 0;
    const r = await call(env, 'POST', path, { body, ip: at });
    return { status: r.status, sql: log.prepared.join('\n'), reads: reads.n };
  };
  for (const [path, mk] of [
    ['/v1/auth/login', (identifier) => ({ identifier, key: WRONG_KEY, deviceId: DEVICE_ID })],
    ['/v1/auth/salt', (identifier) => ({ identifier })],
    ['/v1/temp-password/accept', (identifier) => ({ identifier, tempPassword: 'AAbb234!xyzK', key: NEW_KEY })],
    ['/v1/setup/accept', (identifier) => ({ identifier, code: 'ABCDEFGHJKMNPQRS', key: KEY, deviceId: DEVICE_ID })],
  ]) {
    const runs = {};
    let k = 0;
    for (const identifier of ['nobody.here', 'nobody@example.com', 'ana@example.com']) runs[identifier] = await probe(path, mk(identifier), ip(150 + k++));
    const first = runs['nobody.here'];
    for (const [name, r] of Object.entries(runs)) {
      assert.equal(r.status, first.status, `${path} ${name}`);
      assert.equal(r.sql, first.sql, `${path} ${name}: another statement sequence`);
      assert.equal(r.reads, first.reads, `${path} ${name}: another amount of PEPPER work`);
    }
    assert.ok(first.sql.length > 0);
  }
});

test('reach: a username can never look like an email, and a person without one is still reached by email', async () => {
  assert.deepEqual(checkUsername('ana@writer'), { ok: false, reason: 'shape' });
  assert.deepEqual(checkUsername('a@b.co'), { ok: false, reason: 'shape' });
  const env = catalogEnv();
  const { owner } = await ownerAndMember(env);
  const r = await call(env, 'POST', '/v1/team/invite', { token: owner.token, body: { name: 'New Person', role: 'publisher', email: 'n@example.com', username: 'ana@example.com' } });
  assert.deepEqual([r.status, r.json.error, Object.keys(r.json.fields)], [422, 'invalid', ['username']]);
  assert.equal(await userRow(env, 'n@example.com'), null);
  // an invitation without a username: the person is reached by email, for the salt and for sign-in
  const code = await createInvite(env, { email: 'plain@example.com', name: 'Plain', role: 'publisher' });
  const salt = (await call(env, 'POST', '/v1/auth/salt', { body: { identifier: 'plain@example.com' } })).json.salt;
  assert.equal(salt, (await userRow(env, 'plain@example.com')).salt);
  assert.equal((await acceptInvite(env, { email: 'plain@example.com', code, key: KEY })).status, 200);
});

test('salt: made-up and real salts look alike (same length and alphabet), and the made-up one is stable per name', async () => {
  const env = makeEnv();
  const reals = [];
  for (let i = 0; i < 20; i++) {
    await createInvite(env, { email: `p${i}@example.com`, name: 'P', role: 'publisher' }, { username: `person.${i}x` });
    reals.push((await userRow(env, `p${i}@example.com`)).salt);
  }
  const fakes = [];
  for (let i = 0; i < 20; i++) {
    const asked = `ghost.${i}x`;
    fakes.push((await call(env, 'POST', '/v1/auth/salt', { body: { identifier: asked }, ip: ip(i) })).json.salt);
    assert.equal(fakes[i], (await call(env, 'POST', '/v1/auth/salt', { body: { identifier: asked }, ip: ip(i) })).json.salt);
  }
  for (const x of [...reals, ...fakes]) assert.match(x, B64URL22);
  assert.equal(new Set(fakes).size, 20, 'a different made-up salt for every name');
  assert.equal(new Set(reals).size, 20);
  assert.equal(new Set([...reals, ...fakes]).size, 40);
});

test('salt: 30 asks in 10 minutes per network, then 429 locked with retryAfter; another network and the window are free', async () => {
  const env = makeEnv();
  await usernameAccount(env);
  const ask = (identifier, at) => call(env, 'POST', '/v1/auth/salt', { body: { identifier }, ip: at });
  for (let i = 0; i < 30; i++) {
    const r = await ask(i % 2 ? 'ana.writer' : `ghost.${i}x`, '203.0.113.50');
    assert.equal(r.status, 200, `ask ${i + 1}`);
  }
  for (const identifier of ['ana.writer', 'ghost.1x', 'ana@example.com']) { // known, unknown and email: all refused alike
    const r = await ask(identifier, '203.0.113.50');
    assert.equal(r.status, 429, identifier);
    assert.equal(r.json.error, 'locked');
    assert.ok(r.json.retryAfter >= 1 && r.json.retryAfter <= 600, JSON.stringify(r.json));
  }
  assert.equal((await ask('ana.writer', '203.0.113.51')).status, 200, 'another network is not affected');
  // the sign-in lockout and the salt budget are separate: asking for salts costs no sign-in try
  assert.equal(await failRow(env, 'net:203.0.113.50'), null);
  assert.equal((await login(env, { identifier: 'ana.writer', key: WRONG_KEY }, '203.0.113.50')).status, 401);
  // ten minutes later the network may ask again
  await env.DB.prepare("UPDATE login_fails SET first_at = first_at - ? WHERE key LIKE 'salt:%'").bind(10 * MIN + 1000).run();
  assert.equal((await ask('ana.writer', '203.0.113.50')).status, 200);
  // the budget is per network, as the sign-in's is (an IPv6 visitor counts per /64)
  for (let i = 0; i < 30; i++) await ask('x.y.z', '2001:db8:1:2:aaaa::1');
  assert.equal((await ask('x.y.z', '2001:db8:1:2:bbbb::9')).status, 429);
  assert.equal((await ask('x.y.z', '2001:db8:1:3::1')).status, 200);
});

// ---------- the first run ----------

test('first run: the initial password makes the Worker email a temporary password to the account address, and nowhere else', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  const t0 = Date.now();
  const r = await trigger(env);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json, { stage: 'temp_password', maskedEmail: 'o•••@e•••.com', expiresIn: 900, resendIn: 300 });
  assert.equal(env.MAILBOX.sent.length, 1);
  const m = env.MAILBOX.sent[0];
  assert.equal(m.to, 'owner@example.com');
  assert.equal(m.subject, SUBJECT);
  const temp = tempOf(m);
  assert.ok(temp && meetsPolicy(temp), `password line in the text: ${temp}`);
  assert.ok(!m.subject.includes(temp));
  assert.ok(m.html.includes(temp.replace(/&/g, '&amp;')), 'the password is in the HTML (escaped)');
  assert.match(m.text, /15 minutes/);
  assert.match(m.text, /Never share/i);
  // stored: only the keyed hash, as a temporary-password row with 15 minutes and no tries
  const inv = await inviteRow(env, o.id);
  assert.equal(inv.kind, 'temp');
  assert.equal(inv.code_hash, await hmacHex(env.PEPPER, `tmp:${temp}`));
  assert.ok(Math.abs(inv.expires_at - (t0 + 15 * MIN)) < 5000);
  assert.equal(inv.tries, 0);
  assert.ok(!dumpDb(env).includes(temp));
  // the person still has no password and the first run is still open until the new password exists
  const u = await userRow(env, 'owner@example.com');
  assert.equal(u.pw_hash, null);
  assert.ok(u.bootstrap_hash);
  const [a] = await audits(env, 'auth.first_run_mail');
  assert.equal(a.target, `user:${o.id}`);
  assert.equal(a.detail_json, '{}');
  // a match gives its try back: the lockout count is not used up by the owner's own sign-in
  assert.equal(await fails(env, 'acct:owner@example.com'), 0);
});

test('first run: the email address is always the account\'s own, whatever the request names', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  for (const [i, identifier] of ['mclean.mbaga', ' MCLEAN.Mbaga ', 'Mclean.MBAGA'].entries()) {
    // fields a request might use to name another address are ignored: the email goes to the account's own address
    const r = await trigger(env, { identifier, to: 'attacker@example.com', notify: 'attacker@example.com', cc: 'attacker@example.com', replyTo: 'attacker@example.com' }, ip(i));
    assert.equal(r.status, 200, identifier);
    await ageTempMail(env);
  }
  assert.equal(tempMails(env).length, 3);
  for (const m of env.MAILBOX.sent) assert.equal(m.to, 'owner@example.com');
  // the owner's email is not a way in: it is an unknown name (the owner has a username), and nothing is sent
  await ageTempMail(env);
  const viaEmail = await trigger(env, { identifier: ' OWNER@Example.com ' }, ip(9));
  assert.deepEqual([viaEmail.status, viaEmail.json], [401, { error: 'sign_in_failed' }]);
  assert.equal(tempMails(env).length, 3);
});

test('first run: unknown name, wrong password, expired, used and "no first run" all answer the same 401 and send nothing', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const answers = {};
  // a member with no password and no first run
  await createInvite(env, { email: 'wait@example.com', name: 'Wait', role: 'publisher' }, { username: 'wait.member' });
  answers.unknown = await trigger(env, { identifier: 'nobody.here' }, ip(1));
  answers.wrongKey = await trigger(env, { key: WRONG_KEY }, ip(2));
  answers.noBootstrapMember = await trigger(env, { identifier: 'wait.member' }, ip(3));
  await env.DB.prepare('UPDATE users SET bootstrap_expires_at = ? WHERE username = ?').bind(Date.now() - 1, 'mclean.mbaga').run();
  answers.expired = await trigger(env, {}, ip(4));
  await env.DB.prepare('UPDATE users SET bootstrap_hash = NULL, bootstrap_expires_at = NULL WHERE username = ?').bind('mclean.mbaga').run();
  answers.used = await trigger(env, {}, ip(5));
  for (const [name, r] of Object.entries(answers)) assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }], name);
  const bodies = new Set(Object.values(answers).map((r) => JSON.stringify([r.status, r.json])));
  assert.equal(bodies.size, 1);
  assert.equal(env.MAILBOX.sent.length, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM invites WHERE kind = ?').bind('temp').first()).n, 0);
  assert.equal(await fails(env, 'acct:owner@example.com'), 3); // wrongKey, expired, used: counted like wrong passwords
});

test('first run: every refusal runs the same statements and the same PEPPER work (no branch that shows what exists)', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  await createInvite(env, { email: 'wait@example.com', name: 'Wait', role: 'publisher' }, { username: 'wait.member' });
  const reads = { n: 0 };
  const pepper = env.PEPPER;
  Object.defineProperty(env, 'PEPPER', { get() { reads.n++; return pepper; } });
  const log = spyDb(env);
  const run = async (body, at) => {
    log.reset();
    reads.n = 0;
    const r = await trigger(env, body, at);
    return { status: r.status, body: JSON.stringify(r.json), sql: log.prepared.join('\n'), reads: reads.n };
  };
  const cases = {
    unknown: await run({ identifier: 'nobody.here' }, ip(1)),
    wrongKey: await run({ key: WRONG_KEY }, ip(2)),
    noFirstRun: await run({ identifier: 'wait.member' }, ip(3)),
    unknownEmail: await run({ identifier: 'nobody@example.com' }, ip(4)),
    emailOfUsernameAccount: await run({ identifier: 'owner@example.com' }, ip(7)), // the right first-run key, the wrong name
  };
  await env.DB.prepare('UPDATE users SET bootstrap_expires_at = ? WHERE username = ?').bind(Date.now() - 1, 'mclean.mbaga').run();
  cases.expired = await run({}, ip(5));
  await env.DB.prepare('UPDATE users SET bootstrap_hash = NULL WHERE username = ?').bind('mclean.mbaga').run();
  cases.used = await run({}, ip(6));
  const first = cases.unknown;
  for (const [name, c] of Object.entries(cases)) {
    assert.deepEqual([c.status, c.body], [first.status, first.body], name);
    assert.equal(c.sql, first.sql, `${name}: another statement sequence`);
    assert.equal(c.reads, first.reads, `${name}: another amount of PEPPER work`);
  }
  assert.ok(first.reads >= 2, 'both the password key and the first-run key are hashed on every request');
});

test('first run: the first-run key is also refused after the owner has a password, and as a password', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  assert.equal((await accept(env, { tempPassword: temp })).status, 200);
  env.MAILBOX.sent.length = 0;
  const again = await trigger(env, {}, ip(1));
  assert.deepEqual([again.status, again.json], [401, { error: 'sign_in_failed' }]);
  assert.equal(env.MAILBOX.sent.length, 0);
  // not a sign-in password either: the owner's password is the NEW key
  assert.equal((await signIn(env, { identifier: 'mclean.mbaga', key: FIRST_KEY })).status, 401);
  assert.equal((await userRow(env, 'owner@example.com')).id, o.id);
});

test('first run: only the owner can start one, and a member row with a first-run hash does nothing', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  await createInvite(env, { email: 'wait@example.com', name: 'Wait', role: 'admin' }, { username: 'wait.member' });
  const hash = await hmacHex(env.PEPPER, `boot:${FIRST_KEY}`);
  await env.DB.prepare('UPDATE users SET bootstrap_hash = ?, bootstrap_expires_at = ? WHERE username = ?').bind(hash, Date.now() + DAY, 'wait.member').run();
  const r = await trigger(env, { identifier: 'wait.member' }, ip(1));
  assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }]);
  assert.equal(env.MAILBOX.sent.length, 0);
});

test('first run: with a challenge or an OTP in the request it is an ordinary (refused) sign-in, not a first run', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const r = await trigger(env, { challenge: 'A'.repeat(22) }, ip(1));
  assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }]);
  const r2 = await trigger(env, { challenge: 'A'.repeat(22), totp: '123456' }, ip(2));
  assert.deepEqual([r2.status, r2.json], [401, { error: 'sign_in_failed' }]);
  assert.equal(env.MAILBOX.sent.length, 0);
});

test('first run mail: 1 in 5 minutes and 5 in 24 hours, a further request gets the same answer and sends nothing', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  const answers = [];
  answers.push(await trigger(env, {}, ip(1)));
  answers.push(await trigger(env, {}, ip(2))); // at once: no new email
  assert.equal(env.MAILBOX.sent.length, 1);
  const firstTemp = tempOf(env.MAILBOX.sent[0]);
  await ageTempMail(env);
  for (let i = 3; i <= 6; i++) {
    answers.push(await trigger(env, {}, ip(i)));
    await ageTempMail(env);
  }
  assert.equal(env.MAILBOX.sent.length, 5, 'the 5 of a day');
  answers.push(await trigger(env, {}, ip(7))); // the sixth in a day
  assert.equal(env.MAILBOX.sent.length, 5);
  for (const r of answers) assert.deepEqual([r.status, r.json], [200, answers[0].json]);
  // a new email replaced the earlier temporary password; the sixth request changed nothing
  const last = tempOf(env.MAILBOX.sent[4]);
  assert.notEqual(firstTemp, last);
  assert.equal((await inviteRow(env, o.id)).code_hash, await hmacHex(env.PEPPER, `tmp:${last}`));
  assert.equal((await accept(env, { tempPassword: firstTemp }, ip(60))).status, 401);
  // a day later it is allowed again
  await ageTempMail(env, DAY);
  await trigger(env, {}, ip(8));
  assert.equal(env.MAILBOX.sent.length, 6);
  assert.equal(await fails(env, 'acct:owner@example.com'), 0);
});

test('first run mail: a failed send answers the same, leaves no password behind, audits the code only and lets a retry go at once', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  const ok = await trigger(env, {}, ip(1));
  await env.DB.prepare('DELETE FROM invites').run();
  await env.DB.prepare('DELETE FROM temp_mail_log').run();
  env.MAILBOX.sent.length = 0;
  env.MAILBOX.failWith = 'E_SENDER_NOT_VERIFIED';
  const failed = await trigger(env, {}, ip(2));
  assert.deepEqual([failed.status, failed.json], [ok.status, ok.json]);
  assert.equal(env.MAILBOX.sent.length, 0);
  assert.equal(await inviteRow(env, o.id), null);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 0);
  const [f] = await audits(env, 'mail.fail');
  assert.deepEqual([f.target, JSON.parse(f.detail_json)], [`user:${o.id}`, { code: 'E_SENDER_NOT_VERIFIED' }]);
  env.MAILBOX.failWith = null;
  const retry = await trigger(env, {}, ip(3));
  assert.deepEqual([retry.status, retry.json], [ok.status, ok.json]);
  assert.equal(tempMails(env).length, 1);
});

test('first run mail: the CMS daily total (200) is respected and the answer stays the same', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const ok = await trigger(env, {}, ip(1));
  await ageTempMail(env);
  env.MAILBOX.sent.length = 0;
  await env.DB.prepare('DELETE FROM mail_daily').run();
  await env.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200)').bind(new Date().toISOString().slice(0, 10)).run();
  const r = await trigger(env, {}, ip(2));
  assert.deepEqual([r.status, r.json], [ok.status, ok.json]);
  assert.equal(env.MAILBOX.sent.length, 0);
});

// ---------- creating the new password ----------

test('temporary password accepted: the new password is stored, the first run and every session are gone, the audit has no secret', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  await env.DB.prepare("INSERT INTO sessions (id, user_id, token_hash, device, created_at, seen_at, expires_at) VALUES ('s1', ?, 'h1', 'old', 1, 1, 9999999999999)").bind(o.id).run();
  const r = await accept(env, { tempPassword: temp });
  assert.deepEqual([r.status, r.json], [200, { ok: true, username: 'mclean.mbaga' }]);
  const u = await userRow(env, 'owner@example.com');
  assert.equal(u.pw_hash, await hmacHex(env.PEPPER, NEW_KEY));
  assert.equal(u.bootstrap_hash, null);
  assert.equal(u.bootstrap_expires_at, null);
  assert.equal(await inviteRow(env, o.id), null);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(o.id).first()).n, 0);
  const [a] = await audits(env, 'auth.password_created');
  assert.deepEqual([a.actor_id, a.target, JSON.parse(a.detail_json)], [o.id, `user:${o.id}`, { source: 'first_run' }]);
  const text = dumpDb(env);
  for (const secret of [temp, NEW_KEY, FIRST_KEY, FIRST_PASSWORD]) assert.ok(!text.includes(secret), `a secret is stored: ${secret.slice(0, 4)}...`);
  // now the owner signs in as normal: the email OTP on a new device, then the setup gate
  const s = await signIn(env, { identifier: 'mclean.mbaga', key: NEW_KEY });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  assert.equal(s.json.me.setup.password, true);
  assert.equal(s.json.me.username, 'mclean.mbaga');
  // the temporary password cannot be used a second time, and the first run is closed for good
  assert.deepEqual((await accept(env, { tempPassword: temp }, ip(1))).json, { error: 'temp_password_invalid' });
  assert.equal((await trigger(env, {}, ip(2))).status, 401);
});

test('temporary password: wrong, expired, used and unknown all answer the same 401; the wrong ones are counted', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  const answers = {};
  answers.wrong = await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(1));
  answers.unknownUser = await accept(env, { identifier: 'nobody.here', tempPassword: temp }, ip(2));
  answers.noTempRow = await accept(env, { identifier: 'owner@example.com', tempPassword: temp.toLowerCase() }, ip(3));
  await env.DB.prepare('UPDATE invites SET expires_at = ? WHERE user_id = ?').bind(Date.now() - 1, o.id).run();
  answers.expired = await accept(env, { tempPassword: temp }, ip(4));
  for (const [name, r] of Object.entries(answers)) assert.deepEqual([r.status, r.json], [401, { error: 'temp_password_invalid' }], name);
  assert.equal(new Set(Object.values(answers).map((r) => JSON.stringify(r.json))).size, 1);
  const [f] = await audits(env, 'auth.login_failed');
  assert.ok(f);
  assert.equal((await userRow(env, 'owner@example.com')).pw_hash, null);
  // only the wrong text on a live row was counted: an expired row, an unknown name and the owner's email touch nothing
  assert.equal((await inviteRow(env, o.id)).tries, 1);
});

test('temporary password: five wrong tries start a 5-minute cooldown (never a death); the right text works after it; same answers throughout', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  const wrong = 'Zz9!Zz9!Zz9!';
  const answers = [];
  for (let i = 1; i <= 4; i++) answers.push(await accept(env, { tempPassword: wrong }, ip(i)));
  assert.equal((await inviteRow(env, o.id)).tries, 4);
  assert.equal((await inviteRow(env, o.id)).locked_until, null);
  const t0 = Date.now();
  answers.push(await accept(env, { tempPassword: wrong }, ip(5))); // the 5th wrong one starts the cooldown
  let row = await inviteRow(env, o.id);
  assert.equal(row.tries, 5);
  assert.ok(Math.abs(row.locked_until - (t0 + 5 * MIN)) < 5000, 'cooldown of 5 minutes');
  // in the cooldown even the RIGHT text is refused, with the very same answer; the password is still there and still counts nothing more
  answers.push(await accept(env, { tempPassword: temp }, ip(6)));
  answers.push(await accept(env, { tempPassword: wrong }, ip(7)));
  for (const r of answers) assert.deepEqual([r.status, r.json], [401, { error: 'temp_password_invalid' }]);
  row = await inviteRow(env, o.id);
  assert.equal(row.tries, 5, 'a try in the cooldown is not a new try');
  assert.equal(row.code_hash, await hmacHex(env.PEPPER, `tmp:${temp}`), 'the password was not killed');
  assert.equal((await userRow(env, 'owner@example.com')).pw_hash, null);
  // the cooldown ends: the right text works (the password is valid for 15 minutes)
  await env.DB.prepare('UPDATE invites SET locked_until = ? WHERE user_id = ?').bind(Date.now() - 1, o.id).run();
  const right = await accept(env, { tempPassword: temp }, ip(8));
  assert.deepEqual([right.status, right.json.ok], [200, true]);
});

test('temporary password: after a cooldown 5 more wrong tries are allowed, then another cooldown (at most 60 an hour)', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  for (let i = 1; i <= 5; i++) await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(i));
  assert.ok((await inviteRow(env, o.id)).locked_until > Date.now());
  await env.DB.prepare('UPDATE invites SET locked_until = ? WHERE user_id = ?').bind(Date.now() - 1, o.id).run(); // the cooldown has ended
  await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(10));
  let row = await inviteRow(env, o.id);
  assert.deepEqual([row.tries, row.locked_until], [1, null], 'a fresh set of tries');
  for (let i = 11; i <= 14; i++) await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(i));
  row = await inviteRow(env, o.id);
  assert.equal(row.tries, 5);
  assert.ok(row.locked_until > Date.now(), 'the next cooldown');
});

test('temporary password: a cooldown does not outlast the password, and parallel wrong tries are held to 5', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const rs = await Promise.all(Array.from({ length: 12 }, (_, i) => accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, `203.0.113.${100 + i}`)));
  for (const r of rs) assert.deepEqual([r.status, r.json], [401, { error: 'temp_password_invalid' }]);
  assert.equal((await inviteRow(env, o.id)).tries, 5, 'no race beyond the limit');
  // the password expires while it cools down: the same refusal, and nothing works after the expiry
  await env.DB.prepare('UPDATE invites SET locked_until = ?, expires_at = ? WHERE user_id = ?').bind(Date.now() - 1, Date.now() - 1, o.id).run();
  assert.equal((await accept(env, { tempPassword: tempOf(tempMails(env)[0]) }, ip(40))).status, 401);
});

test('temporary password: a stranger who burns the tries is answered by a new sign-in (the cooling one is replaced), not locked out', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const first = tempOf(tempMails(env)[0]);
  for (let i = 1; i <= 5; i++) await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(i));
  await ageMailSlots(env); // 6 minutes pass: the mail gap is over, the cooldown (5 minutes, kept in the future here) is not
  await env.DB.prepare('UPDATE invites SET locked_until = ? WHERE user_id = ?').bind(Date.now() + 2 * MIN, o.id).run();
  assert.equal((await trigger(env, {}, ip(20))).status, 200);
  assert.equal(tempMails(env).length, 2);
  const second = tempOf(tempMails(env)[1]);
  assert.notEqual(first, second);
  assert.deepEqual([(await inviteRow(env, o.id)).tries, (await inviteRow(env, o.id)).locked_until], [0, null]);
  assert.equal((await accept(env, { tempPassword: second }, ip(21))).status, 200);
});

test('temporary password: the right one within four wrong tries works', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  for (let i = 1; i <= 4; i++) assert.equal((await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(i))).status, 401);
  assert.equal((await accept(env, { tempPassword: ` ${temp}\n` }, ip(5))).status, 200); // spaces around a pasted text do not matter
});

test('temporary password: two requests with the right text, only one wins', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  const rs = await Promise.all([accept(env, { tempPassword: temp }, ip(1)), accept(env, { tempPassword: temp, key: WRONG_KEY }, ip(2))]);
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 401]);
  const won = rs.find((r) => r.status === 200);
  const key = rs[0] === won ? NEW_KEY : WRONG_KEY;
  assert.equal((await userRow(env, 'owner@example.com')).pw_hash, await hmacHex(env.PEPPER, key));
});

test('temporary password: the initial password cannot be kept as the new one, and that does not use the temporary password up', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  const r = await accept(env, { tempPassword: temp, key: FIRST_KEY });
  assert.deepEqual([r.status, r.json], [400, { error: 'password_not_new' }]);
  assert.equal((await userRow(env, 'owner@example.com')).pw_hash, null);
  assert.equal((await inviteRow(env, o.id)).tries, 0);
  assert.equal((await accept(env, { tempPassword: temp }, ip(1))).status, 200);
});

test('temporary password: never opens an account that already has a password, and takes no invitation key', async () => {
  const env = makeEnv();
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' }, { username: 'ana.writer' });
  // an invitation key is not a temporary password
  const viaInvite = await accept(env, { identifier: 'ana.writer', tempPassword: code }, ip(1));
  assert.deepEqual([viaInvite.status, viaInvite.json], [401, { error: 'temp_password_invalid' }]);
  const acc = await acceptInvite(env, { identifier: 'ana.writer', mailTo: 'ana@example.com', code, key: KEY });
  assert.equal(acc.status, 200);
  // a temporary password row on an account WITH a password does nothing
  const ana = await userRow(env, 'ana@example.com');
  const text = 'AAbb234!xyzK';
  await env.DB.prepare("INSERT INTO invites (user_id, code_hash, expires_at, kind) VALUES (?, ?, ?, 'temp')").bind(ana.id, await hmacHex(env.PEPPER, `tmp:${text}`), Date.now() + HOUR).run();
  const r = await accept(env, { identifier: 'ana.writer', tempPassword: text }, ip(2));
  assert.deepEqual([r.status, r.json], [401, { error: 'temp_password_invalid' }]);
  assert.equal((await userRow(env, 'ana@example.com')).pw_hash, ana.pw_hash);
  // and it does not end her sessions either: a failed try changes nothing
  assert.equal((await call(env, 'GET', '/v1/me', { token: acc.json.token })).status, 200);
});

test('temporary password: a temporary password is not an invitation key for the old accept route', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  const r = await acceptInvite(env, { identifier: 'mclean.mbaga', mailTo: 'owner@example.com', code: temp, key: NEW_KEY });
  assert.equal(r.status, 400);
  assert.equal(r.json.error, 'invite_invalid');
  assert.equal((await userRow(env, 'owner@example.com')).pw_hash, null);
});

test('temporary password: bad requests are 400 and cost nothing; the network lockout still applies', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  for (const body of [{ tempPassword: 5 }, { tempPassword: undefined }, { identifier: 5 }, { identifier: undefined }, { tempPassword: 'x'.repeat(200) }]) {
    const r = await accept(env, body, ip(1));
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], JSON.stringify(body).slice(0, 60));
  }
  assert.deepEqual((await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!', key: 'short' }, ip(1))).json, { error: 'bad_key' });
  assert.equal(await fails(env, 'net:198.51.100.1'), 0);
  // five wrong tries from one network lock that network (the same rule as an invitation key)
  for (let i = 0; i < 5; i++) assert.equal((await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(9))).status, 401);
  const locked = await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(9));
  assert.equal(locked.status, 429);
  assert.equal(locked.json.error, 'locked');
});

test('no secret reaches a log, a subject, the audit trail or an answer', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const seen = [];
  const lines = await withConsole(async () => {
    seen.push(await trigger(env, { key: WRONG_KEY }, ip(1)));
    seen.push(await trigger(env, {}, ip(2)));
    const temp = tempOf(tempMails(env)[0]);
    seen.push(await accept(env, { tempPassword: 'Zz9!Zz9!Zz9!' }, ip(3)));
    seen.push(await accept(env, { tempPassword: temp }, ip(4)));
    env.MAILBOX.failWith = 'E_UNKNOWN';
    await ageTempMail(env);
    seen.push(await trigger(env, {}, ip(5)));
  });
  const temp = tempOf(tempMails(env)[0]);
  const secrets = [temp, NEW_KEY, FIRST_KEY, FIRST_PASSWORD, 'Zz9!Zz9!Zz9!'];
  for (const s of secrets) {
    assert.ok(!lines.join('\n').includes(s), 'console');
    for (const m of env.MAILBOX.sent) assert.ok(!m.subject.includes(s), 'subject');
    const trail = (await env.DB.prepare('SELECT action, target, detail_json FROM audit').all()).results;
    assert.ok(!JSON.stringify(trail).includes(s), 'audit');
    assert.ok(!JSON.stringify(seen.map((r) => r.json)).includes(s), 'answers');
  }
  assert.ok(!dumpDb(env).includes(temp));
  assert.equal(lines.length, 0);
});

// ---------- the CEO resets a member ----------

const KEEP = (env) => env.DB.prepare("SELECT COUNT(*) AS n FROM invites").first().then((r) => r.n);

async function ownerAndMember(env, { memberUsername = 'ana.writer' } = {}) {
  const ownerCode = await createInvite(env, { email: 'owner@example.com', name: 'Test Owner', role: 'owner' }, { username: 'mclean.mbaga' });
  const o = await acceptInvite(env, { identifier: 'mclean.mbaga', mailTo: 'owner@example.com', code: ownerCode, key: KEY });
  assert.equal(o.status, 200, JSON.stringify(o.json));
  const seed = async (id) => env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1 WHERE id = ?')
    .bind(JSON.stringify({ name: 'X', slug: `x${id}`, roleLine: 'W', bio: 'W' }), 'v1.a.b', id).run();
  await seed(o.json.me.id);
  const code = await createInvite(env, { email: 'ana@example.com', name: 'Ana', role: 'publisher' }, { username: memberUsername });
  const a = await acceptInvite(env, { identifier: memberUsername, mailTo: 'ana@example.com', code, key: KEY });
  assert.equal(a.status, 200);
  await seed(a.json.me.id);
  env.MAILBOX.sent.length = 0;
  return { owner: { id: o.json.me.id, token: o.json.token }, member: { id: a.json.me.id, token: a.json.token } };
}

test('CEO reset: a temporary password for 24 hours, returned once, emailed to the member, never the invitation key', async () => {
  const env = makeEnv();
  const { owner, member } = await ownerAndMember(env);
  await env.DB.prepare('INSERT INTO recovery_codes (user_id, code_hash) VALUES (?, ?)').bind(member.id, 'a'.repeat(64)).run();
  await env.DB.prepare('UPDATE users SET bootstrap_hash = ?, bootstrap_expires_at = ? WHERE id = ?').bind('b'.repeat(64), Date.now() + HOUR, member.id).run(); // never set by the app: a reset clears it all the same
  const before = await userRow(env, 'ana@example.com');
  const t0 = Date.now();
  const r = await call(env, 'POST', `/v1/team/${member.id}/reset`, { token: owner.token });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(Object.keys(r.json).sort(), ['emailed', 'expiresIn', 'temp']);
  assert.equal(r.json.emailed, true);
  assert.equal(r.json.expiresIn, 86400);
  assert.ok(meetsPolicy(r.json.temp) && r.json.temp.length === 12);
  // emailed to the member's own address, with the same text
  assert.equal(tempMails(env).length, 1);
  assert.equal(tempMails(env)[0].to, 'ana@example.com');
  assert.equal(tempOf(tempMails(env)[0]), r.json.temp);
  assert.match(tempMails(env)[0].text, /24 hours/);
  // what the old reset did is still done
  const u = await userRow(env, 'ana@example.com');
  assert.deepEqual([u.pw_hash, u.totp_enc, u.totp_on, u.bootstrap_hash], [null, null, 0, null]);
  assert.notEqual(u.salt, before.salt);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(member.id).first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ?').bind(member.id).first()).n, 0);
  // one credential: the temporary password replaced any invitation
  const inv = await inviteRow(env, member.id);
  assert.equal(inv.kind, 'temp');
  assert.equal(inv.code_hash, await hmacHex(env.PEPPER, `tmp:${r.json.temp}`));
  assert.ok(Math.abs(inv.expires_at - (t0 + DAY)) < 5000);
  assert.equal(await KEEP(env), 1);
  // audited without the secret
  const [a] = await audits(env, 'team.reset');
  assert.equal(a.target, `user:${member.id}`);
  assert.ok(!a.detail_json.includes(r.json.temp));
  assert.ok(!dumpDb(env).includes(r.json.temp));
});

test('CEO reset: the member creates a new password with the username (her email reaches nobody), then signs in', async () => {
  const env = makeEnv();
  const { owner, member } = await ownerAndMember(env);
  const r = await call(env, 'POST', `/v1/team/${member.id}/reset`, { token: owner.token });
  const acc = await accept(env, { identifier: 'ana.writer', tempPassword: r.json.temp }, ip(1));
  assert.deepEqual([acc.status, acc.json], [200, { ok: true, username: 'ana.writer' }]);
  assert.deepEqual((await audits(env, 'auth.password_created')).map((a) => JSON.parse(a.detail_json)), [{ source: 'reset' }]);
  const s = await signIn(env, { identifier: 'ana.writer', key: NEW_KEY, mailTo: 'ana@example.com' });
  assert.equal(s.status, 200, JSON.stringify(s.json));
  assert.equal(s.json.me.setup.password, true);
  assert.equal(s.json.me.setup.totp, false); // the authenticator is set up again
  // a second reset gives a different temporary password and kills the first
  const r2 = await call(env, 'POST', `/v1/team/${member.id}/reset`, { token: owner.token });
  assert.notEqual(r2.json.temp, r.json.temp);
  assert.equal((await accept(env, { identifier: 'ana.writer', tempPassword: r.json.temp }, ip(2))).status, 401);
  assert.deepEqual((await accept(env, { identifier: 'ana@example.com', tempPassword: r2.json.temp }, ip(3))).json, { error: 'temp_password_invalid' });
  assert.equal((await accept(env, { identifier: 'ana.writer', tempPassword: r2.json.temp }, ip(4))).status, 200);
});

test('CEO reset: when the email cannot be sent the CEO still has the password and is told it was not emailed', async () => {
  const env = makeEnv();
  const { owner, member } = await ownerAndMember(env);
  env.MAILBOX.failWith = 'E_RATE_LIMIT_EXCEEDED';
  const r = await call(env, 'POST', `/v1/team/${member.id}/reset`, { token: owner.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.emailed, false);
  assert.ok(meetsPolicy(r.json.temp));
  assert.equal(env.MAILBOX.sent.length, 0);
  assert.equal((await audits(env, 'mail.fail')).length, 1);
  assert.equal((await accept(env, { identifier: 'ana.writer', tempPassword: r.json.temp }, ip(1))).status, 200);
});

test('CEO reset: owner only; admin and publisher are refused, the owner cannot be reset, a deactivated person is 409', async () => {
  const env = makeEnv();
  const { owner, member } = await ownerAndMember(env);
  const before = await userRow(env, 'ana@example.com');
  // the member (a publisher) tries to reset themself and the owner
  for (const id of [member.id, owner.id]) {
    const r = await call(env, 'POST', `/v1/team/${id}/reset`, { token: member.token });
    assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }], `target ${id}`);
  }
  const adminCode = await createInvite(env, { email: 'adm@example.com', name: 'Adm', role: 'admin' }, { username: 'adm.in' });
  const adm = await acceptInvite(env, { identifier: 'adm.in', mailTo: 'adm@example.com', code: adminCode, key: KEY });
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1 WHERE id = ?').bind(JSON.stringify({ name: 'A', slug: 'a', roleLine: 'W', bio: 'W' }), 'v1.a.b', adm.json.me.id).run();
  const ra = await call(env, 'POST', `/v1/team/${member.id}/reset`, { token: adm.json.token });
  assert.deepEqual([ra.status, ra.json], [403, { error: 'forbidden' }]);
  assert.equal((await call(env, 'POST', `/v1/team/${member.id}/reset`, {})).status, 401);
  assert.equal((await userRow(env, 'ana@example.com')).pw_hash, before.pw_hash);
  assert.equal(await inviteRow(env, member.id), null);
  assert.equal(tempMails(env).length, 0);
  assert.deepEqual((await call(env, 'POST', `/v1/team/${owner.id}/reset`, { token: owner.token })).json, { error: 'forbidden' });
  await call(env, 'PATCH', `/v1/team/${member.id}`, { token: owner.token, body: { active: false } });
  assert.deepEqual((await call(env, 'POST', `/v1/team/${member.id}/reset`, { token: owner.token })).json, { error: 'inactive' });
  assert.equal((await call(env, 'POST', '/v1/team/9999/reset', { token: owner.token })).status, 404);
});

// ---------- inviting with a username ----------

test('team invite: a username is checked, stored, listed and audited without the key', async () => {
  const env = catalogEnv();
  const { owner } = await ownerAndMember(env);
  const inv = (body) => call(env, 'POST', '/v1/team/invite', { token: owner.token, body: { name: 'New Person', role: 'publisher', ...body } });
  let r = await inv({ email: 'new@example.com', username: ' New.Person ' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.code, /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}$/);
  assert.equal((await userRow(env, 'new@example.com')).username, 'new.person');
  const list = await call(env, 'GET', '/v1/team', { token: owner.token });
  assert.equal(list.json.find((u) => u.email === 'new@example.com').username, 'new.person');
  assert.equal(list.json.find((u) => u.email === 'owner@example.com').username, 'mclean.mbaga');
  const [a] = await audits(env, 'team.invite');
  assert.ok(!a.detail_json.includes(r.json.code));
  // without a username the person signs in by email only
  r = await inv({ email: 'plain@example.com', name: 'Plain Person' });
  assert.equal(r.status, 200);
  assert.equal((await userRow(env, 'plain@example.com')).username, null);
});

test('team invite: bad, reserved and taken usernames; the check does not depend on the case', async () => {
  const env = catalogEnv();
  const { owner } = await ownerAndMember(env);
  const inv = (body) => call(env, 'POST', '/v1/team/invite', { token: owner.token, body: { name: 'New Person', role: 'publisher', email: 'n@example.com', ...body } });
  for (const username of ['ab', 'a'.repeat(31), 'two words', 'caféx', 'a@b.co']) {
    const r = await inv({ username });
    assert.deepEqual([r.status, r.json.error, Object.keys(r.json.fields)], [422, 'invalid', ['username']], username);
  }
  for (const username of ['admin', 'Owner', 'ceo', 'mayobe.bros']) {
    const r = await inv({ username });
    assert.deepEqual([r.status, r.json.error, Object.keys(r.json.fields)], [422, 'invalid', ['username']], username);
  }
  assert.equal((await inv({ username: 5 })).status, 400);
  for (const username of ['ana.writer', 'ANA.Writer', ' mclean.mbaga ']) {
    const r = await inv({ username });
    assert.deepEqual([r.status, r.json], [409, { error: 'username_taken' }], username);
  }
  assert.equal(await userRow(env, 'n@example.com'), null);
});

// ---------- the owner's script ----------

const run = (args, env = {}) => spawnSync(process.execPath, [SCRIPT, ...args], {
  encoding: 'utf8',
  env: { PATH: process.env.PATH, CMS_PEPPER: 'test-pepper-0123456789abcdef0123456789abcdef', CMS_FIRST_PASSWORD: FIRST_PASSWORD, ...env },
});
const FIRST = ['--first-run', '--email', 'owner@example.com', '--name', 'Test Owner', '--username', 'mclean.mbaga'];

test('owner script --first-run: prints SQL with the first-run hash, 24 hours, and no password, key or pepper', async () => {
  const r = run(FIRST);
  assert.equal(r.status, 0, r.stderr);
  const out = r.stdout + r.stderr;
  for (const secret of [FIRST_PASSWORD, 'test-pepper-0123456789abcdef0123456789abcdef']) assert.ok(!out.includes(secret), `printed ${secret.slice(0, 6)}...`);
  assert.ok(!r.stderr.includes(FIRST_PASSWORD) && /^Warning:/.test(r.stderr), 'only the weak-password warning');
  assert.match(out, /INSERT INTO users \(email, name, username, role, salt, created_at, bootstrap_hash, bootstrap_expires_at\)/);
  assert.match(out, /npx wrangler d1 execute mayobe-cms --remote --command "INSERT INTO users/);
  assert.equal((out.match(/npx wrangler d1 execute/g) || []).length, 3, 'two commands and the check');
  assert.doesNotMatch(out, /Invitation key/);
  // the SQL runs on the real schema; the row is a pending owner with a hash and a 24-hour first run
  const db = dbUpTo('0018');
  for (const line of out.split('\n').filter((l) => /^ {2}(INSERT|UPDATE)/.test(l))) db.exec(line.trim());
  const u = db.prepare("SELECT * FROM users WHERE role = 'owner'").get();
  assert.deepEqual([u.email, u.name, u.username, u.pw_hash], ['owner@example.com', 'Test Owner', 'mclean.mbaga', null]);
  assert.match(u.bootstrap_hash, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(u.bootstrap_expires_at - (Date.now() + DAY)) < 60000);
  assert.match(u.salt, B64URL22);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM invites').get().n, 0);
  assert.equal(db.prepare("SELECT action FROM audit WHERE action = 'owner.first_run_prepared'").all().length, 1);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM audit').all()).includes(u.bootstrap_hash));
  // running the first command a second time is refused by the database: a first run happens once
  assert.throws(() => db.exec(out.split('\n').find((l) => /^ {2}INSERT INTO users/.test(l)).trim()), /UNIQUE constraint/);
});

test('owner script --first-run: the hash is what the Worker checks, with a real Argon2id key (the whole chain)', async () => {
  const env = makeEnv();
  const r = run(FIRST);
  assert.equal(r.status, 0, r.stderr);
  for (const line of r.stdout.split('\n').filter((l) => /^ {2}(INSERT|UPDATE)/.test(l))) env.DB.raw.exec(line.trim());
  const s = await call(env, 'POST', '/v1/auth/salt', { body: { identifier: 'mclean.mbaga' } });
  const key = await script.deriveFirstKey(FIRST_PASSWORD, s.json.salt);
  const t = await login(env, { identifier: 'mclean.mbaga', key });
  assert.equal(t.status, 200, JSON.stringify(t.json));
  assert.equal(t.json.stage, 'temp_password');
  assert.equal(tempMails(env).length, 1);
  const bad = await login(env, { identifier: 'mclean.mbaga', key: await script.deriveFirstKey('0700000001', s.json.salt) }, ip(1));
  assert.equal(bad.status, 401);
});

test('owner script: the key is the one the admin app derives, byte for byte, on both engines', async (t) => {
  let app;
  try {
    app = await import('../../admin-app/src/main/kdf.ts');
  } catch (e) {
    t.skip(`the app's KDF cannot be loaded here (run npm ci in admin-app/): ${e.message}`);
    return;
  }
  const salts = [Buffer.alloc(16, 9).toString('base64url'), Buffer.from('0123456789abcdef0123456789abcdef', 'utf8').toString('base64url'), Buffer.from(Array.from({ length: 16 }, (_, i) => i * 13 + 1)).toString('base64url')];
  const passwords = [FIRST_PASSWORD, 'correct horse battery', 'éclair-éclair', 'a'.repeat(300), 'مرحبا-1', 'p@ss w0rd!'];
  const engines = ['node'];
  if (script.hasWasmEngine()) engines.push('wasm');
  assert.ok(engines.length >= 1);
  for (const password of passwords) {
    for (const salt of salts.slice(0, password === FIRST_PASSWORD ? 3 : 1)) {
      const expected = await app.deriveKey(password, salt, app.SERVER_KDF);
      for (const engine of engines) assert.equal(await script.deriveFirstKey(password, salt, { engine }), expected, `${engine} ${JSON.stringify(password).slice(0, 12)}`);
    }
  }
  assert.deepEqual(script.FIRST_RUN_KDF, app.SERVER_KDF);
  assert.deepEqual(script.FIRST_RUN_KDF, KDF);
  assert.ok(engines.includes('node') || engines.includes('wasm'));
});

test('owner script --first-run: refuses a missing or short password and pepper, and any way to pass the password as an argument', () => {
  const secretFree = (r) => ![FIRST_PASSWORD, 'test-pepper-0123456789abcdef0123456789abcdef'].some((s) => (r.stdout + r.stderr).includes(s));
  let r = run(FIRST, { CMS_FIRST_PASSWORD: '' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /CMS_FIRST_PASSWORD/);
  r = run(FIRST, { CMS_FIRST_PASSWORD: '1234567' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /CMS_FIRST_PASSWORD/);
  r = run(FIRST, { CMS_PEPPER: '' });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /CMS_PEPPER/);
  assert.equal(r.stdout, '');
  r = run(FIRST, { CMS_PEPPER: 'short' });
  assert.equal(r.status, 1);
  const attempts = [
    ['--first-password', FIRST_PASSWORD], ['--password', FIRST_PASSWORD], [`--password=${FIRST_PASSWORD}`], ['--cms-first-password', FIRST_PASSWORD],
    [`CMS_FIRST_PASSWORD=${FIRST_PASSWORD}`], [FIRST_PASSWORD], ['--secret', FIRST_PASSWORD], ['--pepper', 'test-pepper-0123456789abcdef0123456789abcdef'],
  ];
  for (const extra of attempts) {
    r = run([...FIRST, ...extra]);
    assert.equal(r.status, 1, extra.join(' '));
    assert.equal(r.stdout, '', extra.join(' '));
    assert.ok(secretFree(r), `the secret was echoed for ${extra[0]}`);
    assert.match(r.stderr, /environment variable/i);
  }
  // the password hidden inside another option's value
  r = run(['--first-run', '--email', 'owner@example.com', '--name', FIRST_PASSWORD, '--username', 'mclean.mbaga']);
  assert.equal(r.status, 1);
  assert.ok(secretFree(r));
});

test('owner script --first-run: needs a good username, email and name; cannot be mixed with the other modes', () => {
  assert.equal(run(['--first-run', '--email', 'owner@example.com', '--name', 'Test Owner']).status, 1); // no username
  for (const username of ['ab', 'Two Words', 'admin', 'a@b.co']) {
    const r = run(['--first-run', '--email', 'owner@example.com', '--name', 'Test Owner', '--username', username]);
    assert.equal(r.status, 1, username);
    assert.match(r.stderr, /Username/);
  }
  assert.equal(run(['--first-run', '--email', 'not-an-email', '--name', 'Test Owner', '--username', 'mclean.mbaga']).status, 1);
  assert.equal(run([...FIRST, '--reset']).status, 1);
  assert.equal(run([...FIRST, '--unlock']).status, 1);
  assert.equal(run([...FIRST, '--renew-first-run']).status, 1);
  const help = run(['--help']);
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--first-run/);
  assert.match(help.stdout, /--renew-first-run/);
  assert.match(help.stdout, /CMS_FIRST_PASSWORD/);
});

test('owner script: the old owner invitation, --reset and --unlock are unchanged (and --reset also closes a first run)', async () => {
  const old = run(['--email', 'owner@example.com', '--name', 'Test Owner'], { CMS_FIRST_PASSWORD: '' });
  assert.equal(old.status, 0, old.stderr);
  assert.match(old.stdout, /Invitation key \(shown once, valid 7 days\): [23456789ABCDEFGHJKMNPQRSTUVWXYZ]{16}/);
  const env = makeEnv();
  await firstRunOwner(env);
  await trigger(env); // a live temporary password for the pending owner
  const reset = script.ownerResetSql({ email: 'owner@example.com', pepper: env.PEPPER });
  for (const s of reset.sql) env.DB.raw.exec(s);
  const u = await userRow(env, 'owner@example.com');
  assert.deepEqual([u.bootstrap_hash, u.bootstrap_expires_at], [null, null]);
  const inv = await inviteRow(env, u.id);
  assert.deepEqual([inv.kind, inv.tries], ['invite', 0]);
  const acc = await acceptInvite(env, { identifier: 'mclean.mbaga', mailTo: 'owner@example.com', code: reset.code, key: KEY });
  assert.equal(acc.status, 200, JSON.stringify(acc.json));
});

test('owner script --renew-first-run: a new 24 hours for the owner who still has no password, nothing for one who has', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env, { now: Date.now() - 2 * DAY });
  assert.equal((await trigger(env, {}, ip(1))).status, 401, 'expired');
  await trigger(env, { key: WRONG_KEY }, ip(2));
  const oldSalt = (await userRow(env, 'owner@example.com')).salt;
  const now = Date.now();
  const r = await script.ownerRenewFirstRunSql({ email: 'OWNER@example.com', pepper: env.PEPPER, password: FIRST_PASSWORD, now, derive: async () => FIRST_KEY });
  assert.equal(r.sql.length, 4);
  assert.ok(r.commands.every((c) => c.startsWith('npx wrangler d1 execute mayobe-cms --remote --command "')));
  for (const s of r.sql) env.DB.raw.exec(s);
  const u = await userRow(env, 'owner@example.com');
  assert.notEqual(u.salt, oldSalt);
  assert.equal(u.bootstrap_expires_at, now + DAY);
  assert.equal(u.username, 'mclean.mbaga');
  assert.equal(await failRow(env, 'acct:owner@example.com'), null);
  assert.equal(u.id, o.id);
  assert.equal((await trigger(env, {}, ip(3))).status, 200);
  // the owner now creates the password; a renewal after that changes nothing
  assert.equal((await accept(env, { tempPassword: tempOf(tempMails(env)[0]) }, ip(4))).status, 200);
  const done = await userRow(env, 'owner@example.com');
  for (const s of (await script.ownerRenewFirstRunSql({ email: 'owner@example.com', pepper: env.PEPPER, password: FIRST_PASSWORD, now, derive: async () => FIRST_KEY })).sql) env.DB.raw.exec(s);
  const after = await userRow(env, 'owner@example.com');
  assert.deepEqual([after.salt, after.bootstrap_hash, after.pw_hash], [done.salt, null, done.pw_hash]);
  // through the command line: the same rules, still no secret printed
  const cli = run(['--renew-first-run', '--email', 'owner@example.com']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.ok(!(cli.stdout + cli.stderr).includes(FIRST_PASSWORD));
  assert.match(cli.stdout, /UPDATE users SET email = 'owner@example\.com', salt = /);
  assert.equal(run(['--renew-first-run', '--email', 'owner@example.com', '--password', FIRST_PASSWORD]).status, 1);
});

// ---------- a pending temporary password is not churned (I2) ----------

test('first run: a still-valid temporary password is never replaced and costs no email slot, whoever asks and however often', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  const ok = await trigger(env, {}, ip(1));
  const before = await inviteRow(env, o.id);
  const temp = tempOf(tempMails(env)[0]);
  for (let i = 2; i <= 12; i++) { // a stranger who knows the initial password asks again and again, the mail gap long over
    await ageMailSlots(env);
    const r = await trigger(env, {}, ip(i));
    assert.deepEqual([r.status, r.json], [ok.status, ok.json], `ask ${i}`);
  }
  assert.equal(tempMails(env).length, 1, 'no further email');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 1, 'no further slot of the day spent');
  const after = await inviteRow(env, o.id);
  assert.equal(after.code_hash, before.code_hash);
  assert.equal(after.created_at, before.created_at);
  assert.equal((await accept(env, { tempPassword: temp }, ip(30))).status, 200, 'the owner\'s own password still works');
});

test('first run: an expired or cooling temporary password is replaced (and takes a slot); an invitation key row is replaced too', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  await ageMailSlots(env);
  await env.DB.prepare('UPDATE invites SET expires_at = ? WHERE user_id = ?').bind(Date.now() - 1, o.id).run();
  assert.equal((await trigger(env, {}, ip(2))).status, 200);
  assert.equal(tempMails(env).length, 2, 'expired: replaced');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 2);
});

test('first run mail: the 5-minute gap holds even when the earlier temporary password has lapsed', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env, {}, ip(1));
  await env.DB.prepare("UPDATE invites SET expires_at = ? WHERE user_id = ?").bind(Date.now() - 1, o.id).run(); // lapsed, not pending
  const again = await trigger(env, {}, ip(2));
  assert.equal(again.status, 200);
  assert.equal(tempMails(env).length, 1, 'the gap of 5 minutes still holds');
});

test('owner script: a weak initial password (all digits or under 12) prints a plain warning and goes on; a strong one prints none', () => {
  const weak = run(FIRST);
  assert.equal(weak.status, 0, weak.stderr);
  assert.match(weak.stderr, /Warning: the initial password is all digits and shorter than 12 characters\./);
  assert.match(weak.stderr, /Anyone who knows the username and this value can make the server email you a temporary password; they cannot read it\. Valid 24 hours\./);
  assert.ok(!(weak.stdout + weak.stderr).includes(FIRST_PASSWORD));
  assert.match(weak.stdout, /INSERT INTO users/, 'it goes on');
  const digits12 = run(FIRST, { CMS_FIRST_PASSWORD: '123456789012' });
  assert.match(digits12.stderr, /all digits/);
  const short = run(FIRST, { CMS_FIRST_PASSWORD: 'abcdefgh' });
  assert.match(short.stderr, /is short\./);
  assert.equal(short.status, 0);
  const strong = run(FIRST, { CMS_FIRST_PASSWORD: 'a long Pass phrase 99' });
  assert.equal(strong.stderr, '');
  assert.equal(script.weakPasswordWarning('Longer-than-12-with-letters'), null);
  assert.ok(script.weakPasswordWarning('13572468'));
});

// ---------- recovery from the owner's own mistakes (I3) ----------

test('owner script --first-run: says which address the temporary password goes to, and prints the check that reads the row back', () => {
  const r = run(FIRST);
  assert.match(r.stdout, /The temporary password will be emailed to: owner@example\.com/);
  assert.match(r.stdout, /Check this is YOUR address before you run the commands/);
  assert.match(r.stdout, /--command "SELECT email, username, bootstrap_expires_at FROM users WHERE role = 'owner' AND pw_hash IS NULL AND email = 'owner@example\.com';"/);
  assert.match(r.stdout, /If it shows no row, the email did not match and nothing was changed/);
  assert.doesNotMatch(r.stdout + r.stderr, /\bexport\b/);
});

test('owner script --renew-first-run: clears the burned first-run emails, says if the email matched, and --new-email corrects a typo', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env, { email: 'typo@example.com' });
  await trigger(env, {}, ip(1));
  for (let i = 0; i < 4; i++) await env.DB.prepare('INSERT INTO temp_mail_log (user_id, at) VALUES (?, ?)').bind(o.id, Date.now()).run();
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 5, 'all five of the day burned');
  const mk = (extra) => script.ownerRenewFirstRunSql({ pepper: env.PEPPER, password: FIRST_PASSWORD, now: Date.now(), derive: async () => FIRST_KEY, ...extra });
  // an email that matches nobody: nothing changes, and the check shows no row
  const none = await mk({ email: 'nobody@example.com' });
  for (const q of none.sql) env.DB.raw.exec(q);
  assert.equal(env.DB.raw.prepare(none.check).all().length, 0, 'the check shows no row: the email did not match');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 5, 'nothing was changed');
  assert.ok(await inviteRow(env, o.id));
  // the typo is corrected, the mail log and the temporary password are cleared
  const fix = await mk({ email: 'typo@example.com', newEmail: 'Right@Example.com' });
  for (const q of fix.sql) env.DB.raw.exec(q);
  assert.deepEqual(env.DB.raw.prepare(fix.check).all().map((r) => ({ ...r }).email), ['right@example.com']);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM temp_mail_log').first()).n, 0, 'burned mails are not burned any more');
  assert.equal(await inviteRow(env, o.id), null);
  assert.equal((await userRow(env, 'right@example.com')).id, o.id);
  assert.equal(await userRow(env, 'typo@example.com'), null);
  // and the owner can ask for a new temporary password at once, at the right address
  env.MAILBOX.sent.length = 0;
  assert.equal((await trigger(env, {}, ip(2))).status, 200);
  assert.equal(tempMails(env)[0].to, 'right@example.com');
  // an owner who has a password is not touched
  const done = await accept(env, { tempPassword: tempOf(tempMails(env)[0]) }, ip(3));
  assert.equal(done.status, 200);
  const keep = await mk({ email: 'right@example.com', newEmail: 'other@example.com' });
  for (const q of keep.sql) env.DB.raw.exec(q);
  assert.equal((await userRow(env, 'right@example.com')).id, o.id);
  assert.equal(env.DB.raw.prepare(keep.check).all().length, 0);
  // the command line
  const cli = run(['--renew-first-run', '--email', 'typo@example.com', '--new-email', 'right@example.com']);
  assert.equal(cli.status, 0, cli.stderr);
  assert.match(cli.stdout, /emailed to: right@example\.com/);
  assert.match(cli.stdout, /If it shows no row, the email did not match and nothing was changed\./);
  assert.equal(run(['--first-run', '--email', 'a@example.com', '--name', 'Test Owner', '--username', 'mclean.mbaga', '--new-email', 'b@example.com']).status, 1);
  assert.equal(run(['--renew-first-run', '--email', 'a@example.com', '--new-email', 'not-an-email']).status, 1);
});

test('owner-facing text never says "export" for the first-run secrets, and says unset', () => {
  const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
  for (const p of ['cms-worker/README.md', 'docs/superpowers/plans/2026-12-09-owner-go-live-checklist.md', 'cms-worker/scripts/owner-invite.mjs', 'docs/superpowers/specs/2026-12-14-first-run-and-password-policy-design.md', 'CLAUDE.md']) {
    assert.doesNotMatch(read(p), /export\s+CMS_(PEPPER|FIRST_PASSWORD)/, p);
    assert.doesNotMatch(read(p), /(?<!IFS= )read -rs? CMS_/, `${p}: read needs IFS= and bash`);
  }
  const help = run(['--help']).stdout;
  assert.match(help, /IFS= read -rs CMS_PEPPER; IFS= read -rs CMS_FIRST_PASSWORD/);
  assert.match(help, /unset CMS_PEPPER CMS_FIRST_PASSWORD/);
  assert.doesNotMatch(help, /export\s+CMS_/);
  const readme = read('cms-worker/README.md');
  assert.match(readme, /bash/);
  assert.match(readme, /unset CMS_PEPPER CMS_FIRST_PASSWORD/);
  assert.doesNotMatch(read('docs/superpowers/plans/2026-12-09-owner-go-live-checklist.md'), /no spaces/i, 'a space counts as a symbol');
  assert.doesNotMatch(readme, /no spaces/i);
});

// ---------- what a stranger types, and old rows (minor items) ----------

test('lockout: what a stranger typed is never stored or audited; the key is a fixed-size hash', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const typed = 'My-Real-Passw0rd!-typed-in-the-wrong-box';
  for (let i = 0; i < 12; i++) await login(env, { identifier: `${typed}${i}`, key: WRONG_KEY }, '198.51.100.9'); // one network: it locks
  const rows = (await env.DB.prepare("SELECT key FROM login_fails WHERE key LIKE 'anon:%'").all()).results;
  assert.ok(rows.length >= 1);
  for (const r of rows) assert.match(r.key, /^anon:[0-9a-f]{64}$/);
  assert.ok(!dumpDb(env).toLowerCase().includes('passw0rd'), 'what was typed is nowhere in the database');
  // the same name always gives the same key, a different name another one, and it needs the PEPPER
  assert.equal(await anonKey(env, ' Ana.Writer '), await anonKey(env, 'ana.writer'));
  assert.notEqual(await anonKey(env, 'ana.writer'), await anonKey(env, 'ana.writer2'));
  assert.notEqual(await anonKey(env, 'x'), await anonKey({ PEPPER: 'another-pepper-0123456789abcdef' }, 'x'));
});

test('lockout: a network that is already locked makes no row for what it types', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const at = '198.51.100.9';
  for (let i = 0; i < 5; i++) await login(env, { identifier: `name${i}.x`, key: WRONG_KEY }, at);
  const count = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_fails WHERE key LIKE 'anon:%'").first()).n;
  const before = await count();
  assert.equal(before, 5);
  for (let i = 5; i < 25; i++) assert.equal((await login(env, { identifier: `name${i}.x`, key: WRONG_KEY }, at)).status, 429);
  assert.equal(await count(), before, 'refused at the network, before any row for the name');
});

test('housekeeping: old lockout rows are purged daily, a running lock and recent rows are kept; the cron calls it once a day', async () => {
  const env = makeEnv();
  const now = Date.now();
  const add = (key, firstAt, until) => env.DB.prepare('INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 1, ?, ?, 0)').bind(key, firstAt, until).run();
  await add('anon:old', now - 3 * DAY, null);
  await add('salt:old', now - 3 * DAY, null);
  await add('acct:oldlocked@example.com', now - 3 * DAY, now + HOUR);
  await add('acct:oldexpiredlock@example.com', now - 3 * DAY, now - HOUR);
  await add('anon:recent', now - HOUR, null);
  await purgeLoginFails(env, now);
  const keys = (await env.DB.prepare('SELECT key FROM login_fails ORDER BY key').all()).results.map((r) => r.key);
  assert.deepEqual(keys, ['acct:oldlocked@example.com', 'anon:recent']);
  // the scheduled handler runs it in its first 15 minutes after 03:00 UTC and not at other times
  const worker = (await import('../../cms-worker/src/index.js')).default;
  const run1 = async (t) => {
    await env.DB.prepare("DELETE FROM login_fails WHERE key = 'anon:old2'").run();
    await add('anon:old2', now - 4 * DAY, null);
    const pending = [];
    await withConsole(async () => { await worker.scheduled({ scheduledTime: t }, env, { waitUntil: (p) => pending.push(p) }); await Promise.allSettled(pending); });
    return (await env.DB.prepare("SELECT COUNT(*) AS n FROM login_fails WHERE key = 'anon:old2'").first()).n;
  };
  const today = Math.floor(now / DAY) * DAY; // of the day the test runs: the old row's age is counted from the scheduled time
  assert.equal(await run1(today + 12 * HOUR), 1, 'not at noon');
  assert.equal(await run1(today + 3 * HOUR + 20 * 60_000), 1, 'not after the first quarter hour');
  assert.equal(await run1(today + 3 * HOUR + 5 * 60_000), 0, 'at 03:05 UTC');
});

test('migration 0018 rollback: the README block applies on a copy and leaves the 0017 schema', async () => {
  const readme = fs.readFileSync(new URL('../../cms-worker/README.md', import.meta.url), 'utf8');
  const block = readme.split('**Rolling back migration 0018**')[1].split('```')[1];
  const env = makeEnv();
  const sql = block.replace(/DELETE FROM d1_migrations[^;]*;/, ''); // wrangler's own table is not in the test database
  env.DB.raw.exec(sql);
  const cols = (t) => env.DB.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  for (const c of ['username', 'bootstrap_hash', 'bootstrap_expires_at']) assert.ok(!cols('users').includes(c), c);
  for (const c of ['kind', 'tries', 'created_at', 'locked_until']) assert.ok(!cols('invites').includes(c), c);
  assert.equal(env.DB.raw.prepare("SELECT name FROM sqlite_master WHERE name IN ('temp_mail_log','users_username')").all().length, 0);
  assert.ok(cols('users').includes('email') && cols('invites').includes('code_hash'));
});

// ---------- gaps found by mutation (review M9) ----------

test('first run: the exact millisecond of expiry is expired; upper-case name on the invitation accept; the tries of an invitation row are not touched', async () => {
  const env = makeEnv();
  await firstRunOwner(env);
  const T = Date.now();
  const real = Date.now;
  try {
    await env.DB.prepare('UPDATE users SET bootstrap_expires_at = ? WHERE username = ?').bind(T, 'mclean.mbaga').run();
    Date.now = () => T;
    assert.deepEqual((await trigger(env, {}, ip(1))).json, { error: 'sign_in_failed' }, 'at the exact millisecond it has ended');
    Date.now = () => T - 1;
    assert.equal((await trigger(env, {}, ip(2))).status, 200, 'one millisecond before, it works');
  } finally { Date.now = real; }
  // an upper-case name on /v1/setup/accept reaches the account
  const env2 = makeEnv();
  const code = await createInvite(env2, { email: 'ana@example.com', name: 'Ana', role: 'publisher' }, { username: 'ana.writer' });
  const up = await acceptInvite(env2, { identifier: ' ANA.Writer ', mailTo: 'ana@example.com', code, key: KEY });
  assert.equal(up.status, 200, JSON.stringify(up.json));
  // a wrong temporary password on a person who holds an INVITATION key row counts nothing on that row
  const env3 = makeEnv();
  const inv = await createInvite(env3, { email: 'bo@example.com', name: 'Bo', role: 'publisher' }, { username: 'bo.writer' });
  const bo = await userRow(env3, 'bo@example.com');
  for (let i = 1; i <= 3; i++) await accept(env3, { identifier: 'bo.writer', tempPassword: 'Zz9!Zz9!Zz9!' }, ip(i));
  assert.deepEqual([(await inviteRow(env3, bo.id)).tries, (await inviteRow(env3, bo.id)).locked_until, (await inviteRow(env3, bo.id)).kind], [0, null, 'invite']);
  assert.equal((await acceptInvite(env3, { identifier: 'bo.writer', mailTo: 'bo@example.com', code: inv, key: KEY })).status, 200);
});

test('temporary password accepted: the account lockout is cleared, and a password that lapses between the check and the write is refused', async () => {
  const env = makeEnv();
  const o = await firstRunOwner(env);
  await trigger(env);
  const temp = tempOf(tempMails(env)[0]);
  await env.DB.prepare("INSERT OR REPLACE INTO login_fails (key, n, first_at, until, locks) VALUES ('acct:owner@example.com', 4, ?, NULL, 1)").bind(Date.now()).run();
  assert.equal((await accept(env, { tempPassword: temp }, ip(1))).status, 200);
  assert.equal(await failRow(env, 'acct:owner@example.com'), null, 'the account lock is cleared');
  // the in-batch guard: the password lapses right after the try was taken (a clock or a replacement between the two statements)
  const env2 = makeEnv();
  const o2 = await firstRunOwner(env2);
  await trigger(env2);
  const temp2 = tempOf(tempMails(env2)[0]);
  const db = env2.DB;
  env2.DB = {
    ...db,
    prepare(sql) {
      const st = db.prepare(sql);
      if (!/UPDATE invites SET\s+tries/.test(sql)) return st;
      return { ...st, bind: (...a) => { const b = st.bind(...a); return { ...b, first: async (...x) => { const r = await b.first(...x); db.raw.exec("UPDATE invites SET expires_at = 1 WHERE kind = 'temp'"); return r; } }; } };
    },
  };
  const late = await accept(env2, { tempPassword: temp2 }, ip(1));
  assert.deepEqual([late.status, late.json], [401, { error: 'temp_password_invalid' }]);
  assert.equal((await userRow(env2, 'owner@example.com')).pw_hash, null);
  assert.ok(o.id && o2.id);
});

// ---------- the mail ----------

test('the temporary password email: the password in a block, never in the subject, no word "code", fixed wording', () => {
  for (const purpose of ['first_run', 'reset']) {
    const m = tempPasswordEmail({ password: 'Ab3!Ab3&Ab3k', purpose, at: Date.UTC(2026, 11, 14, 9, 30) });
    assert.equal(m.subject, SUBJECT);
    assert.ok(!m.subject.includes('Ab3'));
    assert.ok(m.text.includes('\nAb3!Ab3&Ab3k\n'));
    assert.ok(m.html.includes('Ab3!Ab3&amp;Ab3k'));
    assert.match(m.text, purpose === 'first_run' ? /15 minutes/ : /24 hours/);
    assert.match(m.text, /Never share/);
    assert.match(m.html, /Was this not you\?/);
    assert.match(m.text, /do not use this temporary password/);
    assert.doesNotMatch(`${m.subject} ${m.text} ${m.html.replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ')}`, /\bcodes?\b|Sorry|Please|\w!(\s|$)/i);
    assert.ok(Buffer.byteLength(m.html) < 40000);
    assert.doesNotMatch(m.html, /href=|<a\s/);
    assert.match(m.html, /font-family:Menlo/);
  }
  const hostile = tempPasswordEmail({ password: '<b>x</b>"Ab3!Ab3&', purpose: 'reset', at: 0 });
  assert.ok(!hostile.html.includes('<b>x</b>'));
});

// keep the unused helper from being tree-shaken by a linter
void [B64URL22, KDF, MIN];
