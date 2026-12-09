// CMS Worker: phone code (TOTP) setup, recovery codes, password change with a code, the author profile and photo.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite, signIn } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8, vp8l, vp8x, padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { totpCode, sha256Hex, hmacHex, unseal } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { authorEntry } from '../../cms-worker/src/profile.js';
import { checkAuthor } from '../../scripts/lib/validate.mjs';
import worker from '../../cms-worker/src/index.js';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const KEY2 = Buffer.alloc(32, 9).toString('base64url');
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;
const bk = (env, id, c) => hmacHex(env.PEPPER, `rk:${id}:${c.replaceAll('-', '')}`); // how a backup OTP is stored
const BIO = 'Ana writes about study plans, exams and money for students in Tanzania. Every article is checked against official sources and corrected openly when needed.';

const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const OWNER_AUTHOR = {
  name: 'Mclean Mbaga', slug: 'mclean-mbaga', gender: 'male', role: 'Writer and editor, Mayobe Bros',
  email: 'mclean@mayobebros.com', bio: 'x'.repeat(200),
};
const SITE_ONLY = { name: 'Old Writer', slug: 'old-writer', role: 'Writer', bio: 'y'.repeat(200) };

function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', JSON.stringify({ name: 'Mayobe Bros', author: 'Mclean Mbaga', authors: [OWNER_AUTHOR, SITE_ONLY] })],
    ['data/search.json', '[]'],
  ]);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}

async function member(env, email, name, role, ip) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip });
  assert.equal(r.status, 200);
  return { id: r.json.me.id, token: r.json.token, email };
}
const row = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();
const audits = async (env, action) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM audit WHERE action = ?').bind(action).first()).n;
const login = (env, body) => signIn(env, body);
const now = () => Date.now() / 1000;
const profile = (over = {}) => ({ name: 'Ana Juma', slug: 'ana-juma', roleLine: 'Writer, Mayobe Bros', bio: BIO, ...over });

// Turns TOTP on through the API. Returns { secret, codes }.
async function enrol(env, token, { ack = true } = {}) {
  const s = await call(env, 'POST', '/v1/me/totp/start', { token, body: {} });
  assert.equal(s.status, 200);
  const c = await call(env, 'POST', '/v1/me/totp/confirm', { token, body: { code: await totpCode(s.json.secret, now()) } });
  assert.equal(c.status, 200);
  if (ack) assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token })).status, 200);
  return { secret: s.json.secret, codes: c.json.recoveryCodes };
}

async function putPhoto(env, token, bytes, type = 'image/webp') {
  const res = await worker.fetch(new Request('https://cms.test/v1/me/photo', {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': type, 'CF-Connecting-IP': '203.0.113.7' }, body: bytes,
  }), env, { waitUntil() {} });
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null };
}

// ---------- phone codes ----------

test('cms totp: start gives a secret and an otpauth uri; a wrong code is 400 and TOTP stays off', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const s = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token });
  assert.equal(s.status, 200);
  assert.match(s.json.secret, /^[A-Z2-7]{32}$/);
  assert.equal(s.json.uri, `otpauth://totp/Mayobe%20Bros%20Admin:ana@example.com?secret=${s.json.secret}&issuer=Mayobe%20Bros%20Admin`);
  let u = await row(env, ana.id);
  assert.equal(u.totp_on, 0);
  assert.equal(u.totp_enc, null);
  assert.equal(await unseal(u.totp_pending, env.TOTP_KEY), s.json.secret); // pending, sealed

  const good = await totpCode(s.json.secret, now());
  const wrong = String((Number(good) + 1) % 1e6).padStart(6, '0');
  let r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: wrong } });
  assert.deepEqual([r.status, r.json.error], [400, 'code_invalid']);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: 123456 } });
  assert.equal(r.status, 400);
  u = await row(env, ana.id);
  assert.equal(u.totp_on, 0);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).json.setup.totp, false);
  assert.equal((await login(env, { email: 'ana@example.com', key: KEY })).status, 200); // no code needed yet

  // a second start replaces the pending secret; a code of the first one no longer confirms
  const s2 = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: {} });
  assert.notEqual(s2.json.secret, s.json.secret);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: good } });
  assert.equal(r.status, 400);
  // confirm with nothing pending
  const bob = await member(env, 'bob@example.com', 'Bob', 'publisher');
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: bob.token, body: { code: good } });
  assert.equal(r.status, 400);
});

test('cms totp: confirm turns it on and gives 10 recovery codes once, stored hashed; login then needs a code; each recovery code works once', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const s = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: {} });
  const code = await totpCode(s.json.secret, now());
  const c = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code } });
  assert.equal(c.status, 200);
  assert.deepEqual(Object.keys(c.json), ['recoveryCodes']);
  const codes = c.json.recoveryCodes;
  assert.equal(codes.length, 10);
  assert.equal(new Set(codes).size, 10);
  for (const k of codes) assert.match(k, CODE_RE);
  const u = await row(env, ana.id);
  assert.equal(u.totp_on, 1);
  assert.equal(u.totp_pending, null);
  assert.equal(await unseal(u.totp_enc, env.TOTP_KEY), s.json.secret);
  assert.ok(u.totp_last_step >= Math.floor(Date.now() / 30000) - 1);
  const { results } = await env.DB.prepare('SELECT code_hash, used_at FROM recovery_codes WHERE user_id = ?').bind(ana.id).all();
  assert.equal(results.length, 10);
  const hashes = new Set(results.map((x) => x.code_hash));
  for (const k of codes) assert.ok(hashes.has(await bk(env, ana.id, k))); // only keyed hashes are kept
  for (const k of codes) assert.ok(!hashes.has(await sha256Hex(k.replaceAll('-', '')))); // never a plain SHA-256
  assert.ok(results.every((x) => x.used_at === null));
  assert.equal(await audits(env, 'totp.on'), 1);
  assert.equal(await audits(env, 'recovery.made'), 1);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).json.setup.totp, true);
  // the confirm cannot be sent twice
  assert.equal((await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code } })).status, 400);

  let r = await login(env, { email: 'ana@example.com', key: KEY }); // the password alone is not enough now
  assert.deepEqual([r.status, r.json.error, r.json.stage, r.json.need], [401, 'otp_needed', 'totp', { totp: true, email: false }]);
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: code }); // the OTP used to confirm is spent
  assert.deepEqual([r.status, r.json], [401, { error: 'totp_used' }]);
  r = await login(env, { email: 'ana@example.com', key: KEY, backup: codes[3].toLowerCase() });
  assert.equal(r.status, 200);
  r = await login(env, { email: 'ana@example.com', key: KEY, backup: codes[3] });
  assert.deepEqual([r.status, r.json], [401, { error: 'backup_wrong' }]);
  r = await login(env, { email: 'ana@example.com', key: KEY, totp: await totpCode(s.json.secret, now() + 30) });
  assert.equal(r.status, 200);
});

test('cms totp: starting again while TOTP is on needs the password AND a current code; the old secret stays until confirm, which ends other sessions', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const { secret, codes } = await enrol(env, ana.token);
  const before = await row(env, ana.id);
  const other = (await login(env, { email: 'ana@example.com', key: KEY, totp: await totpCode(secret, now() + 30) })).json.token;
  assert.ok(other);
  const start = (body) => call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body });

  let r = await start({});
  assert.deepEqual([r.status, r.json], [400, { error: 'bad_key' }]);
  r = await start({ totp: '123456' }); // a code alone is not enough
  assert.deepEqual([r.status, r.json], [400, { error: 'bad_key' }]);
  r = await start({ key: KEY });
  assert.deepEqual([r.status, r.json], [401, { error: 'otp_needed' }]);
  r = await start({ key: KEY, totp: 5 });
  assert.equal(r.status, 400);
  r = await start({ key: KEY, totp: '000000' });
  assert.deepEqual([r.status, r.json], [401, { error: 'totp_wrong' }]);
  assert.equal((await env.DB.prepare(`SELECT n FROM login_fails WHERE key = 'acct:ana@example.com'`).first()).n, 1); // counted
  r = await start({ key: KEY2, backup: codes[5] }); // wrong password: counted, the recovery code not spent
  assert.deepEqual([r.status, r.json], [401, { error: 'sign_in_failed' }]);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NOT NULL').first()).n, 0);
  assert.equal((await row(env, ana.id)).totp_pending, null);

  r = await start({ key: KEY, totp: await totpCode(secret, now() + 30) });
  assert.equal(r.status, 401); // the step was used by the login above: replay refused
  r = await start({ key: KEY, backup: codes[1] });
  assert.equal(r.status, 200);
  const fresh = r.json.secret;
  let u = await row(env, ana.id);
  assert.equal(u.totp_enc, before.totp_enc); // still the old one
  assert.equal(u.totp_on, 1);
  assert.equal(await unseal(u.totp_pending, env.TOTP_KEY), fresh);
  assert.equal((await call(env, 'GET', '/v1/me', { token: other })).status, 200); // a start alone ends nothing

  // a second start (recovery code again) replaces the pending secret
  r = await start({ key: KEY, backup: codes[0] });
  assert.equal(r.status, 200);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code: await totpCode(r.json.secret, now() + 30) } });
  assert.equal(r.status, 200);
  u = await row(env, ana.id);
  assert.notEqual(u.totp_enc, before.totp_enc);
  // new recovery codes replace the old ones
  const all = await env.DB.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').bind(ana.id).all();
  assert.equal(all.results.length, 10);
  const fresh2 = new Set(all.results.map((x) => x.code_hash));
  assert.ok(!fresh2.has(await bk(env, ana.id, codes[2])));
  assert.equal(r.json.recoveryCodes.length, 10);
  // the new secret ended every other session; this one stays
  assert.equal((await call(env, 'GET', '/v1/me', { token: other })).status, 401);
  assert.equal((await call(env, 'GET', '/v1/me', { token: ana.token })).status, 200);
});

test('cms totp: any confirm ends the other sessions; a publisher goes through the phone and codes step too', async () => {
  const { env } = setup();
  const pub = await member(env, 'pub@example.com', 'Pub Lisher', 'publisher');
  const other = (await login(env, { email: 'pub@example.com', key: KEY })).json.token;
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: pub.token, body: profile({ name: 'Pub Lisher', slug: 'pub' }) })).status, 200);
  // every role needs TOTP (2026-12-09): with the profile saved the gate is still shut, and the first start needs no key
  assert.deepEqual((await call(env, 'GET', '/v1/posts', { token: pub.token })).json, { error: 'setup_required' });
  let r = await call(env, 'POST', '/v1/me/totp/start', { token: pub.token, body: {} });
  assert.equal(r.status, 200);
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: pub.token, body: { code: await totpCode(r.json.secret, now()) } });
  assert.equal(r.status, 200);
  const first = r.json.recoveryCodes;
  // a session started before the confirm (it never gave a phone code) is ended: it can call nothing, not even regenerate
  assert.deepEqual((await call(env, 'GET', '/v1/me', { token: other })).json, { error: 'signed_out' });
  assert.equal((await call(env, 'GET', '/v1/me', { token: other })).status, 401);
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-regenerate', { token: other })).status, 401);
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: other })).status, 401);
  // TOTP on with the codes not confirmed as saved: the gate stays shut
  const me = (await call(env, 'GET', '/v1/me', { token: pub.token })).json;
  assert.deepEqual([me.setup.totp, me.setup.recoveryAcked, me.setup.totpRequired], [true, false, true]);
  assert.deepEqual((await call(env, 'GET', '/v1/posts', { token: pub.token })).json, { error: 'setup_required' });
  // the confirming session may make the codes again (the app closed), then "I saved them" opens the gate
  r = await call(env, 'POST', '/v1/setup/recovery-regenerate', { token: pub.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.recoveryCodes.length, 10);
  assert.equal(r.json.recoveryCodes.some((c) => first.includes(c)), false);
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: pub.token })).status, 200);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: pub.token })).status, 200);
  r = await call(env, 'POST', '/v1/setup/recovery-regenerate', { token: pub.token });
  assert.deepEqual([r.status, r.json], [409, { error: 'not_allowed' }]);
});

test('cms totp: confirm is counted by the lockout (6th wrong is 429) and a pending secret expires after 15 minutes', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const s = await call(env, 'POST', '/v1/me/totp/start', { token: ana.token, body: {} });
  const good = await totpCode(s.json.secret, now());
  let wrong = '000000';
  const near = new Set([await totpCode(s.json.secret, now() - 30), good, await totpCode(s.json.secret, now() + 30)]);
  while (near.has(wrong)) wrong = String(Number(wrong) + 1).padStart(6, '0');
  const confirm = (code) => call(env, 'POST', '/v1/me/totp/confirm', { token: ana.token, body: { code } });
  for (let i = 0; i < 5; i++) assert.deepEqual((await confirm(wrong)).json, { error: 'code_invalid' });
  let r = await confirm(good);
  assert.equal(r.status, 429);
  assert.equal(r.json.error, 'locked');
  assert.equal((await row(env, ana.id)).totp_on, 0);
  assert.equal(await audits(env, 'auth.login_failed'), 5);

  // expiry: a fresh user, the pending secret dated 16 minutes back
  const bob = await member(env, 'bob@example.com', 'Bob', 'admin', '198.51.100.9'); // ana's network is locked now
  const s2 = await call(env, 'POST', '/v1/me/totp/start', { token: bob.token, body: {} });
  assert.ok((await row(env, bob.id)).totp_pending_at > 0);
  await env.DB.prepare('UPDATE users SET totp_pending_at = ? WHERE id = ?').bind(Date.now() - 16 * 60 * 1000, bob.id).run();
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: bob.token, body: { code: await totpCode(s2.json.secret, now()) }, ip: '198.51.100.9' }); // ana's network is locked now
  assert.deepEqual([r.status, r.json], [400, { error: 'code_expired' }]);
  const b = await row(env, bob.id);
  assert.equal(b.totp_pending, null);
  assert.equal(b.totp_on, 0);
  // 14 minutes is still fine
  const s3 = await call(env, 'POST', '/v1/me/totp/start', { token: bob.token, body: {} });
  await env.DB.prepare('UPDATE users SET totp_pending_at = ? WHERE id = ?').bind(Date.now() - 14 * 60 * 1000, bob.id).run();
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: bob.token, body: { code: await totpCode(s3.json.secret, now()) }, ip: '198.51.100.9' });
  assert.equal(r.status, 200);
});

test('cms profile: look-alike names (spaces, hidden characters, NFKC variants) are refused or taken; two saves at once cannot both win', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const bob = await member(env, 'bob@example.com', 'Bob', 'publisher');
  const put = (token, body) => call(env, 'PUT', '/v1/me/profile', { token, body });
  let r = await put(ana.token, profile({ name: '  Ana   Juma ', roleLine: ' Writer,  Mayobe  Bros ' }));
  assert.equal(r.status, 200);
  assert.equal(r.json.profile.name, 'Ana Juma');
  assert.equal(r.json.profile.roleLine, 'Writer, Mayobe Bros');
  assert.equal((await row(env, ana.id)).name_key, 'ana juma');

  r = await put(bob.token, profile({ name: 'Ana  Juma', slug: 'bob' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.' } });
  r = await put(bob.token, profile({ name: 'Ａna Juma', slug: 'bob' })); // fullwidth A: NFKC gives "Ana Juma"
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.' } });
  r = await put(bob.token, profile({ name: 'Ana​ Juma', slug: 'bob', roleLine: 'Writer‮', bio: `${BIO}‍` }));
  assert.deepEqual(r.json, { error: 'invalid', fields: {
    name: 'Name has hidden characters.', roleLine: 'Role line has hidden characters.', bio: 'Bio has hidden characters.',
  } });
  r = await put(bob.token, profile({ name: 'Mclean Mbaga', slug: 'bob' })); // a site author's name with a no-break space
  assert.deepEqual(r.json.fields, { name: 'That name is taken.' });

  // two people saving the same new name at the same moment: one wins, the other is told it is taken
  const cy = await member(env, 'cy@example.com', 'Cy', 'publisher');
  const [x, y] = await Promise.all([put(bob.token, profile({ name: 'Same Name', slug: 'bob' })), put(cy.token, profile({ name: 'same name', slug: 'cy' }))]);
  assert.deepEqual([x.status, y.status].sort(), [200, 422]);
  assert.deepEqual((x.status === 422 ? x : y).json.fields, { name: 'That name is taken.' });
});

test('cms profile: a bio may have line breaks and tabs (tidied); name and role line may not hold them inside', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const put = (body) => call(env, 'PUT', '/v1/me/profile', { token: ana.token, body });
  const half = BIO.slice(0, 70);
  let r = await put(profile({ name: '\tAna Juma\n', roleLine: 'Writer, Mayobe Bros\r\n', bio: `\r\n${half}\r\n\r\n\r\n\r\n\t${BIO}\n\n` }));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.profile.name, 'Ana Juma');
  assert.equal(r.json.profile.roleLine, 'Writer, Mayobe Bros');
  assert.equal(r.json.profile.bio, `${half}\n\n\t${BIO}`); // \r\n -> \n, 3+ newlines -> 2, trimmed
  r = await put(profile({ name: 'Ana\tJuma', roleLine: 'Writer\nMayobe' }));
  assert.deepEqual(r.json.fields, { name: 'Name has hidden characters.', roleLine: 'Role line has hidden characters.' });
  for (const bad of ['\u0007', '​', '‮', '\u0000', '\u000b']) {
    r = await put(profile({ bio: `${BIO}${bad} more` }));
    assert.deepEqual(r.json.fields, { bio: 'Bio has hidden characters.' }, JSON.stringify(bad));
  }
});

test('cms profile: an author page linked by a save at the same moment is "That author page is already linked."', async () => {
  const { env } = setup();
  const one = await member(env, 'one@example.com', 'Old Writer', 'publisher');
  const two = await member(env, 'two@example.com', 'Old Writer', 'publisher');
  let r = await call(env, 'PUT', '/v1/me/profile', { token: one.token, body: profile({ name: 'First Writer', slug: 'old-writer' }) });
  assert.equal(r.status, 200);
  assert.equal((await row(env, one.id)).author_slug, 'old-writer');
  // the second save's "is it held by someone else?" read happens before the first save lands (simulated): the UNIQUE
  // index refuses the link and the form says so
  const prepare = env.DB.prepare;
  env.DB.prepare = (sql) => {
    const st = prepare(sql);
    if (!/SELECT 1 FROM users WHERE author_slug = \?/.test(sql)) return st;
    return { bind: () => ({ first: async () => null }) };
  };
  r = await call(env, 'PUT', '/v1/me/profile', { token: two.token, body: profile({ name: 'Second Writer', slug: 'second' }) });
  assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { slug: 'That author page is already linked.' } }]);
  assert.equal((await row(env, two.id)).profile_json, '{}');
  // without the race the second user simply is not linked
  env.DB.prepare = prepare;
  r = await call(env, 'PUT', '/v1/me/profile', { token: two.token, body: profile({ name: 'Second Writer', slug: 'second' }) });
  assert.equal(r.status, 200);
  assert.equal((await row(env, two.id)).author_slug, null);
});

test('cms profile: an author with an email links only by that email, never by name', async () => {
  const { env } = setup();
  const fake = await member(env, 'other@example.com', 'Mclean Mbaga', 'publisher');
  let r = await call(env, 'PUT', '/v1/me/profile', { token: fake.token, body: profile({ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }) });
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.', slug: 'That slug is taken.' } });
  r = await call(env, 'PUT', '/v1/me/profile', { token: fake.token, body: profile({ name: 'Someone Else', slug: 'someone' }) });
  assert.equal(r.status, 200);
  assert.equal((await row(env, fake.id)).author_slug, null);
  // the real owner still links by email
  const owner = await member(env, 'Mclean@MayobeBros.com', 'M. Mbaga', 'owner');
  r = await call(env, 'PUT', '/v1/me/profile', { token: owner.token, body: profile({ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }) });
  assert.equal(r.status, 200);
  assert.equal((await row(env, owner.id)).author_slug, 'mclean-mbaga');
});

test('cms password: with TOTP on the change also needs a code or a recovery code; a wrong code counts', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'admin');
  const { secret, codes } = await enrol(env, ana.token);
  let r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2 } });
  assert.deepEqual([r.status, r.json], [401, { error: 'otp_needed' }]);
  assert.equal((await env.DB.prepare(`SELECT n FROM login_fails WHERE key = 'acct:ana@example.com'`).first())?.n ?? 0, 0); // nothing counted
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, totp: 123456 } });
  assert.equal(r.status, 400);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, totp: '000000' } });
  assert.deepEqual([r.status, r.json], [401, { error: 'totp_wrong' }]);
  assert.equal((await env.DB.prepare(`SELECT n FROM login_fails WHERE key = 'acct:ana@example.com'`).first()).n, 1);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, backup: 'AAAA-AAAA-AAAAA' } });
  assert.deepEqual([r.status, r.json], [401, { error: 'backup_wrong' }]);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY2, newKey: KEY2, backup: codes[0] } });
  assert.equal(r.status, 401); // wrong key: the recovery code is not spent
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE used_at IS NOT NULL').first()).n, 0);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY, newKey: KEY2, backup: codes[0] } });
  assert.equal(r.status, 204);
  r = await call(env, 'POST', '/v1/me/password', { token: ana.token, body: { key: KEY2, newKey: KEY, totp: await totpCode(secret, now() + 30) } });
  assert.equal(r.status, 204);
});

// ---------- profile ----------

test('cms profile: field errors are 422 invalid with short messages', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const put = (body) => call(env, 'PUT', '/v1/me/profile', { token: ana.token, body });
  let r = await put(profile({ bio: 'b'.repeat(149) }));
  assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { bio: 'Bio needs at least 150 characters.' } }]);
  r = await put(profile({ bio: 'b'.repeat(701) }));
  assert.deepEqual(r.json.fields, { bio: 'Bio can have at most 700 characters.' });
  r = await put(profile({ roleLine: 'Ed' }));
  assert.deepEqual(r.json.fields, { roleLine: 'Role line needs 3 to 80 characters.' });
  r = await put(profile({ social: { facebook: 'http://facebook.com/ana' } }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { 'social.facebook': 'Link must start with https://.' } });
  r = await put(profile({ social: { facebook: 'https://evil.example/facebook.com', twitter: 'https://twitter.com.evil.example/ana', linkedin: `https://linkedin.com/${'a'.repeat(200)}` } }));
  assert.equal(r.status, 422);
  assert.deepEqual(Object.keys(r.json.fields).sort(), ['social.facebook', 'social.linkedin', 'social.twitter']);
  r = await put({ name: '', slug: 'Bad Slug', roleLine: 'x', bio: 'b'.repeat(701) });
  assert.deepEqual(r.json.fields, {
    name: 'Name is required.',
    slug: 'Slug can use only a to z, 0 to 9 and hyphens.',
    roleLine: 'Role line needs 3 to 80 characters.',
    bio: 'Bio can have at most 700 characters.',
  });
  // the edges are allowed
  r = await put(profile({ roleLine: 'Edi', bio: 'b'.repeat(700) }));
  assert.equal(r.status, 200);
  r = await put(profile({ bio: 'b'.repeat(150) }));
  assert.equal(r.status, 200);
  r = await put(profile({ name: 'A', slug: 'a', photoAlt: 'p'.repeat(141) }));
  assert.deepEqual(Object.keys(r.json.fields).sort(), ['name', 'photoAlt', 'slug']);
  for (const msg of Object.values(r.json.fields)) assert.doesNotMatch(msg, /sorry|please|!/i);
  // good social links on each host, www. allowed
  r = await put(profile({ social: { facebook: 'https://www.facebook.com/ana', twitter: 'https://x.com/ana', instagram: 'https://instagram.com/ana', linkedin: 'https://www.linkedin.com/in/ana' } }));
  assert.equal(r.status, 200);
  assert.equal((await row(env, ana.id)).profile_json.includes('"twitter":"https://x.com/ana"'), true);
  r = await put(profile({ social: { twitter: 'https://X.com' } }));
  assert.deepEqual(r.json.profile.social, { twitter: 'https://x.com/' }); // the parsed address is stored
  // unknown keys, prototype keys and wrong types are bad requests
  for (const body of [
    { ...profile(), extra: 1 },
    JSON.stringify({ ...profile(), __proto__x: 1 }).replace('__proto__x', '__proto__'),
    { ...profile(), social: { myspace: 'https://myspace.com/a' } },
    JSON.stringify({ ...profile(), social: { constructor: 'https://x.com/a' } }),
    { ...profile(), name: 5 },
    { ...profile(), social: ['https://x.com/a'] },
    { ...profile(), social: { twitter: 7 } },
  ]) {
    r = await put(body);
    assert.deepEqual([r.status, r.json], [400, { error: 'bad_request' }], JSON.stringify(body));
  }
});

test('cms profile: name and slug are unique among users and site authors; the owner keeps mclean-mbaga', async () => {
  const { env } = setup();
  const owner = await member(env, 'mclean@mayobebros.com', 'Mclean Mbaga', 'owner');
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const put = (token, body) => call(env, 'PUT', '/v1/me/profile', { token, body });

  // the owner is linked to the site author by email and may keep its name and slug
  let r = await put(owner.token, profile({ name: 'Mclean Mbaga', slug: 'mclean-mbaga' }));
  assert.equal(r.status, 200);
  assert.equal(r.json.profile.slug, 'mclean-mbaga');
  assert.equal(r.json.setup.profile, true);
  assert.equal((await row(env, owner.id)).author_slug, 'mclean-mbaga');
  assert.equal(await audits(env, 'profile.saved'), 1);

  // others may not take a site author's or another user's name or slug
  r = await put(ana.token, profile({ slug: 'mclean-mbaga' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { slug: 'That slug is taken.' } });
  r = await put(ana.token, profile({ name: 'mclean MBAGA' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.' } });
  r = await put(ana.token, profile({ slug: 'old-writer', name: 'Old Writer' }));
  assert.deepEqual(r.json.fields, { name: 'That name is taken.', slug: 'That slug is taken.' });
  r = await put(ana.token, profile());
  assert.equal(r.status, 200);
  const bob = await member(env, 'bob@example.com', 'Bob', 'publisher');
  r = await put(bob.token, profile({ name: 'Bob', slug: 'ana-juma' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { slug: 'That slug is taken.' } });
  r = await put(bob.token, profile({ name: 'ANA JUMA', slug: 'bob' }));
  assert.deepEqual(r.json, { error: 'invalid', fields: { name: 'That name is taken.' } });
  // a user may save their own name and slug again
  assert.equal((await put(ana.token, profile({ roleLine: 'Editor' }))).status, 200);
  assert.equal((await row(env, ana.id)).name, 'Ana Juma');
  assert.equal((await row(env, ana.id)).author_slug, null);
});

test('cms profile: linked by name when no author has the email; a catalog error is 503 and saves nothing', async () => {
  const { env, fake } = setup();
  const old = await member(env, 'old@example.com', 'Old Writer', 'publisher');
  let r = await call(env, 'PUT', '/v1/me/profile', { token: old.token, body: profile({ name: 'Old Writer', slug: 'old-writer' }) });
  assert.equal(r.status, 200);
  assert.equal((await row(env, old.id)).author_slug, 'old-writer');

  resetCatalogCache();
  fake.failNext = 'Something went wrong.';
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  r = await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile() });
  assert.deepEqual([r.status, r.json], [503, { error: 'catalog_unavailable' }]);
  assert.equal((await row(env, ana.id)).profile_json, '{}');
  assert.equal(await audits(env, 'profile.saved'), 1);
});

test('cms gate: an admin gets through only after profile AND TOTP', async () => {
  const { env } = setup();
  const adm = await member(env, 'adm@example.com', 'Adm', 'admin');
  const posts = () => call(env, 'GET', '/v1/posts', { token: adm.token });
  assert.equal((await posts()).status, 403);
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: adm.token, body: profile({ name: 'Adm', slug: 'adm' }) })).status, 200);
  assert.deepEqual((await posts()).json, { error: 'setup_required' });
  await enrol(env, adm.token, { ack: false });
  // TOTP on but the recovery codes not yet confirmed as saved: still closed
  assert.deepEqual((await posts()).json, { error: 'setup_required' });
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: adm.token })).status, 200);
  assert.equal((await posts()).status, 200);
  assert.ok(Array.isArray((await posts()).json));
  // an incomplete profile (only some fields) does not open the gate
  const pub = await member(env, 'pub@example.com', 'Pub', 'publisher');
  await env.DB.prepare(`UPDATE users SET profile_json = '{"bio":"Writer"}' WHERE id = ?`).bind(pub.id).run();
  assert.equal((await call(env, 'GET', '/v1/posts', { token: pub.token })).status, 403);
});

test('cms profile: authorEntry is what site.config.json authors expects and passes the build check', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  const social = { twitter: 'https://x.com/ana' };
  await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile({ social }) });
  let entry = authorEntry(await row(env, ana.id));
  assert.deepEqual(entry, { name: 'Ana Juma', slug: 'ana-juma', role: 'Writer, Mayobe Bros', bio: BIO, social });
  assert.equal(checkAuthor(entry.name, { authors: [entry] }), null);
  assert.ok(entry.name && entry.bio);

  assert.equal((await putPhoto(env, ana.token, vp8l(400, 400))).status, 204);
  // with a photo, alt text is required
  let r = await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile() });
  assert.deepEqual(r.json, { error: 'invalid', fields: { photoAlt: 'Alt text is required.' } });
  r = await call(env, 'PUT', '/v1/me/profile', { token: ana.token, body: profile({ photoAlt: 'Ana Juma smiling in a blue shirt' }) });
  assert.equal(r.status, 200);
  entry = authorEntry(await row(env, ana.id));
  assert.deepEqual(entry, {
    name: 'Ana Juma', slug: 'ana-juma', role: 'Writer, Mayobe Bros', bio: BIO,
    photo: 'assets/img/authors/ana-juma.webp', photoAlt: 'Ana Juma smiling in a blue shirt',
  });
  assert.equal(checkAuthor(entry.name, { authors: [entry] }), null);
});

// ---------- photo ----------

test('cms photo: square WebP 256 to 1024 px up to 120 KB is stored in R2 and served back', async () => {
  const { env } = setup();
  const ana = await member(env, 'ana@example.com', 'Ana Juma', 'publisher');
  let r = await call(env, 'GET', '/v1/me/photo', { token: ana.token });
  assert.deepEqual([r.status, r.json], [404, { error: 'not_found' }]);

  r = await putPhoto(env, ana.token, new Uint8Array(64).fill(1));
  assert.deepEqual([r.status, r.json], [422, { error: 'invalid', fields: { photo: 'Photo must be a WebP picture.' } }]);
  r = await putPhoto(env, ana.token, vp8(400, 300));
  assert.deepEqual(r.json.fields, { photo: 'Photo must be square.' });
  r = await putPhoto(env, ana.token, vp8(200, 200));
  assert.deepEqual(r.json.fields, { photo: 'Photo must be 256 to 1024 pixels wide.' });
  r = await putPhoto(env, ana.token, vp8x(2048, 2048));
  assert.equal(r.status, 422);
  r = await putPhoto(env, ana.token, vp8x(400, 400, 0x02));
  assert.deepEqual(r.json.fields, { photo: 'Photo must be a still picture.' });
  r = await putPhoto(env, ana.token, vp8(400, 400), 'image/png');
  assert.deepEqual([r.status, r.json], [415, { error: 'unsupported_type' }]);
  r = await putPhoto(env, ana.token, padded(400, 130 * 1024));
  assert.deepEqual([r.status, r.json], [413, { error: 'too_large' }]);
  assert.equal((await env.MEDIA.list({ prefix: 'photos/' })).objects.length, 0);

  const good = padded(512, 100 * 1024);
  r = await putPhoto(env, ana.token, good);
  assert.equal(r.status, 204);
  assert.equal((await row(env, ana.id)).photo_key, `photos/${ana.id}.webp`);
  assert.equal(await audits(env, 'photo.saved'), 1);
  const res = await worker.fetch(new Request('https://cms.test/v1/me/photo', { headers: { Authorization: `Bearer ${ana.token}` } }), env, {});
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'image/webp');
  assert.deepEqual(new Uint8Array(await res.arrayBuffer()), good);
  // without a session: signed_out
  assert.equal((await call(env, 'GET', '/v1/me/photo')).status, 401);
});

// ---------- recovery codes: saved, or made again ----------

test('cms recovery: setup waits for "I saved them"; until then the codes can be made again, after it never', async () => {
  const { env } = setup();
  const adm = await member(env, 'adm@example.com', 'Adm', 'admin');
  const ack = () => call(env, 'POST', '/v1/setup/recovery-ack', { token: adm.token });
  const regen = () => call(env, 'POST', '/v1/setup/recovery-regenerate', { token: adm.token });
  const me = async () => (await call(env, 'GET', '/v1/me', { token: adm.token })).json;

  // nothing to acknowledge or make again before TOTP is on
  assert.deepEqual([(await regen()).status, (await regen()).json], [409, { error: 'not_allowed' }]);
  assert.deepEqual([(await ack()).status, (await ack()).json], [409, { error: 'totp_off' }]);

  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: adm.token, body: profile({ name: 'Adm', slug: 'adm' }) })).status, 200);
  const { codes } = await enrol(env, adm.token, { ack: false });
  assert.equal((await me()).setup.recoveryAcked, false);

  // the app was closed before "I saved them": new codes replace the old ones, which stop working
  let r = await regen();
  assert.equal(r.status, 200);
  assert.deepEqual(Object.keys(r.json), ['recoveryCodes']);
  const fresh = r.json.recoveryCodes;
  assert.equal(fresh.length, 10);
  for (const c of fresh) assert.match(c, CODE_RE);
  assert.equal(fresh.some((c) => codes.includes(c)), false);
  const { results } = await env.DB.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').bind(adm.id).all();
  assert.equal(results.length, 10);
  const hashes = new Set(results.map((x) => x.code_hash));
  assert.equal(hashes.has(await bk(env, adm.id, codes[0])), false);
  assert.equal(hashes.has(await bk(env, adm.id, fresh[0])), true);
  assert.equal(await audits(env, 'recovery.made'), 2);

  // acknowledged once (idempotent: a second ack changes and audits nothing); the gate opens
  r = await ack();
  assert.equal(r.status, 200);
  assert.equal(r.json.setup.recoveryAcked, true);
  assert.equal((await ack()).status, 200);
  assert.equal(await audits(env, 'recovery.acked'), 1);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: adm.token })).status, 200);

  // after the ack the codes can never be made again this way
  assert.deepEqual([(await regen()).status, (await regen()).json], [409, { error: 'not_allowed' }]);
  assert.equal(await audits(env, 'recovery.made'), 2);
  // a login with an old (replaced) code fails, with a fresh one works
  assert.equal((await login(env, { email: 'adm@example.com', key: KEY, backup: codes[1] })).status, 401);
  assert.equal((await login(env, { email: 'adm@example.com', key: KEY, backup: fresh[1] })).status, 200);
});

test('cms recovery: a publisher without TOTP is held (every role needs it); publisher and admin are open once acked', async () => {
  const { env } = setup();
  const pub = await member(env, 'pub@example.com', 'Pub', 'publisher');
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: pub.token, body: profile({ name: 'Pub', slug: 'pub' }) })).status, 200);
  assert.deepEqual((await call(env, 'GET', '/v1/posts', { token: pub.token })).json, { error: 'setup_required' });
  await enrol(env, pub.token);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: pub.token })).status, 200);

  const adm = await member(env, 'adm@example.com', 'Adm', 'admin');
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: adm.token, body: profile({ name: 'Adm', slug: 'adm' }) })).status, 200);
  await enrol(env, adm.token);
  assert.equal((await call(env, 'GET', '/v1/posts', { token: adm.token })).status, 200);
  assert.equal((await row(env, adm.id)).recovery_acked, 1);
});

test('cms recovery: migration 0008 counts users who already had TOTP on as acknowledged', () => {
  const dir = new URL('../../cms-worker/migrations/', import.meta.url);
  const files = fs.readdirSync(dir).filter((n) => n.endsWith('.sql')).sort();
  const at = files.findIndex((n) => n.startsWith('0008_'));
  assert.ok(at > 0, 'migration 0008 exists');
  const db = new DatabaseSync(':memory:');
  for (const f of files.slice(0, at)) db.exec(fs.readFileSync(new URL(f, dir), 'utf8'));
  db.prepare("INSERT INTO users (email, name, role, salt, totp_on, created_at) VALUES ('a@x.tz', 'A', 'admin', 's', 1, 0)").run();
  db.prepare("INSERT INTO users (email, name, role, salt, totp_on, created_at) VALUES ('b@x.tz', 'B', 'publisher', 's2', 0, 0)").run();
  db.exec(fs.readFileSync(new URL(files[at], dir), 'utf8'));
  const rows = db.prepare('SELECT email, recovery_acked FROM users ORDER BY email').all();
  assert.deepEqual(rows.map((r) => [r.email, r.recovery_acked]), [['a@x.tz', 1], ['b@x.tz', 1]]);
});

test('cms recovery: a new phone (password key + code) sends the user back to setup; regenerate only from the confirming or a later session', async () => {
  const { env } = setup();
  const adm = await member(env, 'adm@example.com', 'Adm', 'admin');
  assert.equal((await call(env, 'PUT', '/v1/me/profile', { token: adm.token, body: profile({ name: 'Adm', slug: 'adm' }) })).status, 200);
  const { secret, codes: oldCodes } = await enrol(env, adm.token);
  const regen = (token) => call(env, 'POST', '/v1/setup/recovery-regenerate', { token });
  const posts = (token) => call(env, 'GET', '/v1/posts', { token });

  // setup is done: regenerate is refused and changes nothing
  assert.equal((await posts(adm.token)).status, 200);
  let r = await regen(adm.token);
  assert.deepEqual([r.status, r.json], [409, { error: 'not_allowed' }]);
  const made = await audits(env, 'recovery.made');

  // a second session, signed in (with a recovery code) before the new phone is confirmed
  const before = (await login(env, { email: 'adm@example.com', key: KEY, backup: oldCodes[0] })).json.token;
  assert.ok(before);
  assert.equal((await posts(before)).status, 200);

  // a new phone: the password key and a current code from the old phone, then confirm
  r = await call(env, 'POST', '/v1/me/totp/start', { token: adm.token, body: { key: KEY, totp: await totpCode(secret, now() + 30) } });
  assert.equal(r.status, 200);
  const secret2 = r.json.secret;
  r = await call(env, 'POST', '/v1/me/totp/confirm', { token: adm.token, body: { code: await totpCode(secret2, now()) } });
  assert.equal(r.status, 200);
  const codes = r.json.recoveryCodes;
  assert.equal((await row(env, adm.id)).recovery_acked, 0);
  assert.equal(await audits(env, 'recovery.made'), made + 1);

  // back in setup: the gate is shut until the new codes are confirmed as saved
  assert.deepEqual((await posts(adm.token)).json, { error: 'setup_required' });
  assert.equal((await call(env, 'GET', '/v1/me', { token: adm.token })).json.setup.recoveryAcked, false);
  // the session from before the confirm is gone: it can neither regenerate nor call anything
  assert.equal((await regen(before)).status, 401);
  assert.equal((await call(env, 'GET', '/v1/me', { token: before })).status, 401);
  assert.equal((await posts(before)).status, 401);

  // the confirming session can make the codes again
  r = await regen(adm.token);
  assert.equal(r.status, 200);
  const fresh = r.json.recoveryCodes;
  assert.equal(fresh.length, 10);
  assert.equal(fresh.some((c) => codes.includes(c)), false);
  assert.equal(await audits(env, 'recovery.made'), made + 2);
  const last = await env.DB.prepare("SELECT actor_id, target, detail_json FROM audit WHERE action = 'recovery.made' ORDER BY id DESC LIMIT 1").first();
  assert.equal(last.actor_id, adm.id);
  assert.equal(last.target, `user:${adm.id}`);
  assert.deepEqual(JSON.parse(last.detail_json), { count: 10, regenerated: true });

  // so can a later sign-in, which needed the new phone's code (a minute on: the codes of the last steps were used)
  const realNow = Date.now;
  Date.now = () => realNow() + 90_000;
  let later;
  try {
    later = (await login(env, { email: 'adm@example.com', key: KEY, totp: await totpCode(secret2, now()) })).json.token;
  } finally {
    Date.now = realNow;
  }
  assert.ok(later);
  r = await regen(later);
  assert.equal(r.status, 200);
  const latest = r.json.recoveryCodes;
  assert.equal(await audits(env, 'recovery.made'), made + 3);

  // "I saved them" reopens the gate, once (audited once), and regenerate is closed again
  const acked = await audits(env, 'recovery.acked');
  r = await call(env, 'POST', '/v1/setup/recovery-ack', { token: later });
  assert.equal(r.status, 200);
  assert.equal(r.json.setup.recoveryAcked, true);
  assert.equal((await call(env, 'POST', '/v1/setup/recovery-ack', { token: adm.token })).status, 200);
  assert.equal(await audits(env, 'recovery.acked'), acked + 1);
  const ackRow = await env.DB.prepare("SELECT actor_id, target FROM audit WHERE action = 'recovery.acked' ORDER BY id DESC LIMIT 1").first();
  assert.deepEqual([ackRow.actor_id, ackRow.target], [adm.id, `user:${adm.id}`]);
  assert.equal((await posts(adm.token)).status, 200);
  assert.equal((await posts(later)).status, 200);
  assert.deepEqual([(await regen(adm.token)).status, (await regen(later)).status], [409, 409]);
  assert.equal(await audits(env, 'recovery.made'), made + 3);
  // only the last codes made work
  assert.equal((await login(env, { email: 'adm@example.com', key: KEY, backup: fresh[0] })).status, 401);
  assert.equal((await login(env, { email: 'adm@example.com', key: KEY, backup: latest[0] })).status, 200);
});
