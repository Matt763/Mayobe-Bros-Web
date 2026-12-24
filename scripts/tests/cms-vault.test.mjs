// CMS Worker: the key vault (Settings > Connections), design 2026-12-15 Part K. Only fakes: no real Resend, Cloudflare, Google
// or engage server is ever called (a stray real fetch fails the test), and every address is example.com or dev.local.
// The AI keys, the Red List key and the AI settings (2026-12-24) are in the lists here, so every "all names" test covers them;
// their own rules, tests and readers are in cms-vault-ai.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, unseal, hkdfKey, newTotpSecret, totpCode, hmacHex } from '../../cms-worker/src/crypto.js';
import * as vault from '../../cms-worker/src/vault.js';
import { runCron } from '../../cms-worker/src/stats/cron.js';
import { countedDb } from '../../cms-worker/src/stats/cf.js';
import { spyDb } from '../../cms-worker/test/db-spy.mjs';
import { startSession } from '../../cms-worker/src/session.js';
import { needStepUp } from '../../cms-worker/src/settings.js';
import { BUDGETS } from '../../cms-worker/src/limits.js';

// no test may reach a real service
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { throw new Error(`a real network call was made: ${String(url)}`); };
test.after(() => { globalThis.fetch = realFetch; });

const KEY = Buffer.alloc(32, 7).toString('base64url');
const ACCOUNT = 'a1b2c3d4e5f60718293a4b5c6d7e8f90';
const SITE_TAG = '0123456789abcdef0123456789abcdef';
const ORIGIN = 'https://engage.example.com';
const SECRETS = ['RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN'];
const PLAINS = ['CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM', 'AI_CLAUDE_MODEL', 'AI_OPENAI_MODEL', 'AI_IMAGE_MODEL', 'AI_ACCESS'];
const NEVER = ['PEPPER', 'TOTP_KEY', 'GH_APP_ID', 'GH_APP_KEY', 'GH_INSTALLATION_ID'];

// a service account key file (a real RSA key, so the token request can be signed) and a recognisable single-line value per name
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const SA_FILE = JSON.stringify({ type: 'service_account', project_id: 'demo', client_email: 'svc@demo.iam.example.com', private_key: PEM });
const PEM_CANARY = pkcs8.slice(20, 70); // part of the private key: must never leave the vault
const canary = (name, n = 1) => `CANARY-${name.toLowerCase().replaceAll('_', '-')}-${n}-9f3k2m7x4p1q8-zX9Q`;
const TAIL = 'zX9Q';
const valueOf = (name, n = 1) => (name === 'GOOGLE_SA_KEY' ? SA_FILE : canary(name, n));
const FRAG = (name, n = 1) => (name === 'GOOGLE_SA_KEY' ? PEM_CANARY : canary(name, n));

// ---------- fakes ----------

const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// Cloudflare (token verify, GraphQL) and the comments server's admin route, through env.CLOUDFLARE like the stats jobs
function makeCf() {
  const cf = {
    calls: [],
    accept: () => true, // (token) -> true when the fake accepts it
    graphql: 'ok', // 'ok' | 'denied' | 'throw'
    down: false, // every call fails like a lost connection
    engageOdd: false,
    async fetch(url, init = {}) {
      const u = String(url);
      const token = String(init.headers?.Authorization ?? '').replace(/^Bearer /, '');
      cf.calls.push({ url: u, method: init.method || 'GET', token, redirect: init.redirect });
      if (cf.down) throw new TypeError('fetch failed');
      if (/\/tokens\/verify$/.test(u)) {
        return cf.accept(token) ? reply(200, { success: true, result: { status: 'active', id: 'x' } }) : reply(401, { success: false, errors: [{ code: 1000, message: 'Invalid API Token' }] });
      }
      if (u === 'https://api.cloudflare.com/client/v4/graphql') {
        if (cf.graphql === 'throw') throw new TypeError('fetch failed');
        if (!cf.accept(token)) return reply(403, { errors: [{ message: 'forbidden' }] });
        if (cf.graphql === 'denied') return reply(200, { data: null, errors: [{ message: 'not authorized' }] });
        return reply(200, { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 3 } }] }] } } });
      }
      if (u.startsWith(`${ORIGIN}/v1/admin/stats-day`)) {
        if (!cf.accept(token)) return reply(401, { error: 'unauthorized' });
        if (cf.engageOdd) return reply(200, { hello: 'world' });
        const day = new URL(u).searchParams.get('day');
        return reply(200, { source: 'engage', day, tz: 'Africa/Dar_es_Salaam', comments: [], reactions: [], signups: { confirmed: 0, unsubscribed: 0 }, reads: { utcDay: day, rows: [] } });
      }
      return reply(404, { error: 'not found' });
    },
  };
  return cf;
}

// Google's token address, through env.GOOGLE
function makeGoogle() {
  const g = {
    calls: [],
    accept: () => true, // (URLSearchParams form) -> true when the fake accepts it
    async fetch(url, init = {}) {
      const form = new URLSearchParams(String(init.body ?? ''));
      g.calls.push({ redirect: init.redirect, url: String(url), grant: form.get('grant_type'), secret: form.get('client_secret'), refresh: form.get('refresh_token'), assertion: form.get('assertion') });
      return g.accept(form) ? reply(200, { access_token: 'tok-example', expires_in: 3600 }) : reply(400, { error: 'invalid_grant' });
    },
  };
  return g;
}

// The AI services (Anthropic, OpenAI, Gemini) through env.AI_FETCH, and the Red List through env.IUCN: both say yes here
// (cms-vault-ai.test.mjs makes them refuse). Every request is kept, so a test can look for a key in an address.
function makeAi() {
  const ai = { calls: [], fetch: async (url, init = {}) => { ai.calls.push({ url: String(url), init }); return reply(200, { data: [] }); } };
  return ai;
}
function makeRedList() {
  const list = { asked: [], fetch: async (url) => { list.asked.push(String(url)); return reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: [] }); } };
  return list;
}

function setup(over = {}) {
  const cf = makeCf();
  const google = makeGoogle();
  const ai = makeAi();
  const redList = makeRedList();
  const env = makeEnv({ CLOUDFLARE: cf, GOOGLE: google, ENGAGE_ORIGIN: ORIGIN, AI_FETCH: ai.fetch, IUCN: redList, ...over });
  return { env, cf, google, mail: env.MAILBOX, ai, redList };
}

// A user with setup finished and an authenticator on (its secret kept, so a test can make OTPs). Returns { id, token, secret, email }.
async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const secret = newTotpSecret();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(secret, env.TOTP_KEY), slug, name.toLowerCase(), r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token, secret, email };
}
const makeOwner = (env) => ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');

const wire = []; // every answer the Worker gave in this file, as text: scanned for values
// One call. The screen's rate limit (30 calls in 10 minutes) is cleared before each call unless the test is about it ({ limit: true }).
async function api(env, method, path, opts) {
  if (!opts?.limit) await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:vault%'").run();
  const r = await call(env, method, path, opts);
  wire.push(JSON.stringify(r.json), JSON.stringify([...r.headers]));
  return r;
}

const otp = (u, offset = 0) => totpCode(u.secret, Date.now() / 1000 + offset * 30);
// a fresh authenticator OTP in this session (the used step is cleared first, so one test can step up many times)
async function stepUp(env, u, token = u.token) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  const r = await api(env, 'POST', '/v1/settings/step-up', { token, body: { otp: await otp(u) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const S = (name, tail = '') => `/v1/settings/secrets/${name}${tail}`;
const P = (name) => `/v1/settings/plain/${name}`;
const put = (env, u, name, value, test) => api(env, 'PUT', S(name), { token: u.token, body: { value, ...(test ? { test } : {}) } });
const list = async (env, u) => (await api(env, 'GET', '/v1/settings/connections', { token: u.token })).json;
const entry = (answer, name) => [...answer.secrets, ...answer.settings].find((e) => e.name === name);
const rowOf = (env, name) => env.DB.prepare('SELECT * FROM vault WHERE name = ?').bind(name).first();
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const notices = (mail) => mail.sent.filter((m) => m.subject === 'A connection key was changed in Mayobe Bros Admin');

async function dumpDb(env) {
  const tables = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results.map((t) => t.name);
  const out = {};
  for (const t of tables) out[t] = (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results;
  return out;
}
const asText = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : x instanceof Uint8Array ? Buffer.from(x).toString('latin1') : x));

// ---------- crypto: HKDF key and the name as additional data ----------

test('vault crypto: HKDF gives a different key per label and per secret, and the value round-trips only with its own name', async () => {
  const k1 = await hkdfKey('top-secret-material-0123456789abcdef', 'vault-v1');
  const k2 = await hkdfKey('top-secret-material-0123456789abcdef', 'other-label');
  const k3 = await hkdfKey('another-secret-material-0123456789abcdef', 'vault-v1');
  assert.equal(await hkdfKey('top-secret-material-0123456789abcdef', 'vault-v1'), k1);
  assert.notEqual(k1, k2);
  assert.notEqual(k1, k3);
  assert.notEqual(k1, 'top-secret-material-0123456789abcdef');
  assert.match(k1, /^[A-Za-z0-9_-]{43}$/);
  const sealed = await seal('plain text value', k1, 'RESEND_API_KEY');
  assert.equal(await unseal(sealed, k1, 'RESEND_API_KEY'), 'plain text value');
  await assert.rejects(unseal(sealed, k1, 'CF_API_TOKEN'), 'moved to another name');
  await assert.rejects(unseal(sealed, k1, ''), 'no name');
  await assert.rejects(unseal(sealed, k2, 'RESEND_API_KEY'), 'another label');
  // sealed without a name still opens only without one (everything sealed before names existed keeps opening)
  const old = await seal('older value', k1);
  assert.equal(await unseal(old, k1), 'older value');
  await assert.rejects(unseal(old, k1, 'RESEND_API_KEY'));
  assert.notEqual(sealed, await seal('plain text value', k1, 'RESEND_API_KEY'), 'a new IV every time');
});

test('vault crypto: the key is derived from TOTP_KEY, and a short or missing TOTP_KEY is refused', async () => {
  const { env } = setup();
  const k = await vault.vaultKey(env);
  assert.equal(k, await hkdfKey(env.TOTP_KEY, 'vault-v1'));
  await assert.rejects(vault.vaultKey({ TOTP_KEY: 'short' }));
  await assert.rejects(vault.vaultKey({}));
});

// ---------- storage ----------

test('vault storage: the closed lists, the CHECK constraints and a database dump without any plaintext', async () => {
  assert.deepEqual([...vault.SECRET_NAMES], SECRETS);
  assert.deepEqual([...vault.PLAIN_NAMES], PLAINS);
  assert.deepEqual([...vault.NEVER], NEVER);
  const { env } = setup();
  // the database itself refuses a name outside the list, and a hint longer than 4 characters
  const bad = (sql, ...a) => env.DB.prepare(sql).bind(...a).run();
  await assert.rejects(bad("INSERT INTO vault (name, ciphertext, iv, updated_at) VALUES ('PEPPER', 'a', 'b', 1)"));
  await assert.rejects(bad("INSERT INTO vault (name, ciphertext, iv, updated_at) VALUES ('TOTP_KEY', 'a', 'b', 1)"));
  await assert.rejects(bad("INSERT INTO app_settings (name, value, updated_at) VALUES ('PEPPER', 'x', 1)"));
  await assert.rejects(bad("INSERT INTO vault (name, ciphertext, iv, hint, updated_at) VALUES ('RESEND_API_KEY', 'a', 'b', 'abcde', 1)"));
  for (const name of SECRETS) {
    const v = vault.normalizeSecret(name, valueOf(name));
    assert.equal(v.ok, true, name);
    await vault.putSecret(env, name, v.value, v.hint, { by: null });
  }
  const dump = asText(await dumpDb(env));
  for (const name of SECRETS) assert.ok(!dump.includes(FRAG(name)), `${name} is in the database as plain text`);
  assert.ok(!dump.includes('svc@demo.iam.example.com'), 'the key file is sealed whole, also its e-mail');
  for (const name of SECRETS) assert.equal(await vault.getSecret(env, name), name === 'GOOGLE_SA_KEY' ? JSON.stringify({ client_email: 'svc@demo.iam.example.com', private_key: PEM }) : canary(name));
});

test('vault storage: a ciphertext copied to another name opens nothing (the name is bound), and the screen says it cannot be opened', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-own-token-0123456789' });
  await vault.putSecret(env, 'RESEND_API_KEY', canary('RESEND_API_KEY'), TAIL, { by: null });
  const r = await rowOf(env, 'RESEND_API_KEY');
  await env.DB.prepare("INSERT INTO vault (name, ciphertext, iv, version, hint, updated_at) VALUES ('CF_API_TOKEN', ?, ?, 1, ?, 1)").bind(r.ciphertext, r.iv, TAIL).run();
  vault.invalidate(env);
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), 'server-own-token-0123456789', 'falls back to the server value, never to the moved one');
  const meta = (await vault.listConnections(env)).secrets.find((s) => s.name === 'CF_API_TOKEN');
  assert.equal(meta.unreadable, true);
  assert.equal(meta.source, 'vault');
});

test('vault storage: a vault sealed with another TOTP_KEY is unreadable, never an error and never a wrong value', async () => {
  const { env } = setup({ RESEND_API_KEY: 'server-own-resend-0123456789' });
  await vault.putSecret(env, 'RESEND_API_KEY', canary('RESEND_API_KEY'), TAIL, { by: null });
  vault.invalidate(env);
  const other = { ...env, TOTP_KEY: Buffer.alloc(32, 9).toString('base64') };
  assert.equal(await vault.getSecret(other, 'RESEND_API_KEY'), 'server-own-resend-0123456789');
  assert.equal((await vault.listConnections(other)).secrets.find((s) => s.name === 'RESEND_API_KEY').unreadable, true);
  vault.invalidate(env);
  assert.equal(await vault.getSecret(env, 'RESEND_API_KEY'), canary('RESEND_API_KEY'), 'the right key still opens it');
});

test('vault: hint is the last 4 characters of a single-line token and nothing for a key file; never more than 4', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  assert.equal(r.status, 200);
  assert.equal(entry(r.json, 'CF_API_TOKEN').hint, TAIL);
  assert.equal((await rowOf(env, 'CF_API_TOKEN')).hint, TAIL);
  r = await put(env, u, 'GOOGLE_SA_KEY', SA_FILE);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(entry(r.json, 'GOOGLE_SA_KEY').hint, '');
  for (const e of (await list(env, u)).secrets) assert.ok(e.hint.length <= 4, e.name);
});

// ---------- value rules ----------

test('vault rules: single-line tokens are trimmed, 16 to the cap long, printable ASCII with no space; nothing is echoed back', () => {
  const ok = vault.normalizeSecret('RESEND_API_KEY', `  ${canary('RESEND_API_KEY')}\n`);
  assert.deepEqual([ok.ok, ok.value, ok.hint], [true, canary('RESEND_API_KEY'), TAIL]);
  const cases = [
    ['', 'value_required'], ['   ', 'value_required'], ['short', 'value_short'], [`${canary('X')} with a space`, 'value_spaces'],
    [`${canary('X')}\nsecond`, 'value_spaces'], [`${canary('X')}\u202Ereversed`, 'value_characters'], [`${canary('X')}\u200Bzero`, 'value_characters'],
    [`${canary('X')}\u0007bell`, 'value_characters'], ['x'.repeat(300), 'value_long'], [`${canary('X')}\u00e9`, 'value_characters'],
  ];
  for (const [raw, error] of cases) {
    const r = vault.normalizeSecret('CF_API_TOKEN', raw);
    assert.equal(r.ok, false, JSON.stringify(raw));
    assert.equal(r.error, error, JSON.stringify(raw));
    assert.ok(!JSON.stringify(r).includes('CANARY'), 'the answer never holds the value');
  }
  for (const bad of [undefined, null, 5, {}, ['x']]) assert.equal(vault.normalizeSecret('CF_API_TOKEN', bad).ok, false);
  assert.equal(vault.normalizeSecret('NOT_A_NAME', canary('X')).ok, false);
});

test('vault rules: a Google key file must be JSON with a client_email and a private key; only those two fields are kept', () => {
  const r = vault.normalizeSecret('GOOGLE_SA_KEY', SA_FILE);
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(JSON.parse(r.value)), ['client_email', 'private_key']);
  assert.equal(r.hint, '');
  for (const raw of ['not json at all, and long enough to pass the length rule 0123456789 0123456789 0123456789 0123456789',
    JSON.stringify({ client_email: 'a@b.example.com' }), JSON.stringify({ client_email: 'no-at-sign', private_key: PEM }),
    JSON.stringify({ client_email: 'svc@demo.iam.example.com', private_key: 'plain' }), '[]', '{}', 'x'.repeat(8193), `${SA_FILE}\u202E`]) {
    assert.equal(vault.normalizeSecret('GOOGLE_SA_KEY', raw).ok, false, raw.slice(0, 40));
  }
});

test('vault rules: plain settings have the shapes the jobs accept', () => {
  const n = (name, v) => vault.normalizePlain(name, v);
  assert.equal(n('CF_ACCOUNT_ID', ` ${ACCOUNT.toUpperCase()} `).value, ACCOUNT);
  assert.equal(n('CF_ACCOUNT_ID', 'not-an-account').ok, false);
  assert.equal(n('CWA_SITE_TAG', SITE_TAG).value, SITE_TAG);
  assert.equal(n('CWA_SITE_TAG', SITE_TAG.slice(1)).ok, false);
  assert.equal(n('GSC_PROPERTY', 'sc-domain:example.com').ok, true);
  assert.equal(n('GSC_PROPERTY', 'https://www.example.com/').ok, true);
  assert.equal(n('GSC_PROPERTY', 'ftp://example.com').ok, false);
  assert.equal(n('MAIL_FROM', 'Mayobe Bros Admin <admin@dev.local>').ok, true);
  assert.equal(n('MAIL_FROM', 'admin@dev.local').ok, true);
  assert.equal(n('MAIL_FROM', 'Name <a@b>\nBcc: x@y.z').ok, false);
  assert.equal(n('MAIL_FROM', 'not an address').ok, false);
  assert.equal(n('MAIL_FROM', '').ok, false);
  assert.equal(n('PEPPER', 'x').ok, false);
  assert.equal(n('MAIL_FROM', 5).ok, false);
});

// ---------- resolution ----------

test('vault resolution: the app value wins, then the server value; deleting the row goes back to the server value', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef', CF_ACCOUNT_ID: ACCOUNT });
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), 'server-token-0123456789abcdef');
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), '');
  await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN'), TAIL, { by: null });
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN'));
  const o = await vault.withVault(env);
  assert.equal(o.CF_API_TOKEN, canary('CF_API_TOKEN'));
  assert.equal(o.CF_ACCOUNT_ID, ACCOUNT);
  assert.equal(env.CF_API_TOKEN, 'server-token-0123456789abcdef', 'env itself is never changed');
  assert.equal(await vault.deleteSecret(env, 'CF_API_TOKEN'), true);
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), 'server-token-0123456789abcdef');
  assert.equal(await vault.deleteSecret(env, 'CF_API_TOKEN'), false);
  await vault.putPlain(env, 'CF_ACCOUNT_ID', 'b'.repeat(32), { by: null });
  assert.equal(await vault.getSetting(env, 'CF_ACCOUNT_ID'), 'b'.repeat(32));
  assert.equal((await vault.withVault(env)).CF_ACCOUNT_ID, 'b'.repeat(32));
  await vault.deletePlain(env, 'CF_ACCOUNT_ID');
  assert.equal(await vault.getSetting(env, 'CF_ACCOUNT_ID'), ACCOUNT);
  await assert.rejects(vault.getSecret(env, 'PEPPER'));
  await assert.rejects(vault.getSecret(env, 'ANYTHING'));
  await assert.rejects(vault.getSetting(env, 'CF_API_TOKEN'));
});

test('vault resolution: a missing vault table or a failing D1 read is the same as an empty vault', async () => {
  const { env } = setup({ RESEND_API_KEY: 'server-resend-0123456789abcdef' });
  env.DB.raw.exec('DROP TABLE vault');
  assert.equal(await vault.getSecret(env, 'RESEND_API_KEY'), 'server-resend-0123456789abcdef');
  assert.equal((await vault.withVault(env)).RESEND_API_KEY, 'server-resend-0123456789abcdef');
});

test('vault cache: another isolate\'s change shows within 30 seconds (fake clock), not before; a change here shows at once', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef' });
  const realNow = Date.now;
  let t = 1_800_000_000_000;
  Date.now = () => t;
  try {
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), 'server-token-0123456789abcdef'); // read at t0
    // a write made by ANOTHER isolate: straight into the table, this isolate's cache does not know
    const key = await vault.vaultKey(env);
    const [, iv, ct] = (await seal(canary('CF_API_TOKEN', 2), key, vault.aadOf('CF_API_TOKEN', 1))).split('.');
    await env.DB.prepare("INSERT INTO vault (name, ciphertext, iv, version, hint, updated_at) VALUES ('CF_API_TOKEN', ?, ?, 1, ?, ?)").bind(ct, iv, TAIL, t).run();
    t += 29_000;
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), 'server-token-0123456789abcdef', 'still cached at 29 s');
    t += 2_000;
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN', 2), 'new after 30 s');
    // the row is replaced by another one at the SAME version (a delete and a new save elsewhere): the iv tells them apart
    const [, iv2, ct2] = (await seal(canary('CF_API_TOKEN', 3), key, vault.aadOf('CF_API_TOKEN', 1))).split('.');
    await env.DB.prepare("DELETE FROM vault WHERE name = 'CF_API_TOKEN'").run();
    await env.DB.prepare("INSERT INTO vault (name, ciphertext, iv, version, hint, updated_at) VALUES ('CF_API_TOKEN', ?, ?, 1, ?, ?)").bind(ct2, iv2, TAIL, t).run();
    t += 31_000;
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN', 3), 'same version, other ciphertext');
    // a change made here is live at once, with no waiting
    await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN', 4), TAIL, { by: null });
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN', 4));
    await vault.deleteSecret(env, 'CF_API_TOKEN');
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), 'server-token-0123456789abcdef');
    // a restore is live at once too
    await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN', 5), TAIL, { by: null });
    await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN', 6), TAIL, { by: null });
    await vault.restoreSecret(env, 'CF_API_TOKEN', { by: null });
    assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN', 5));
  } finally {
    Date.now = realNow;
  }
});

test('vault cache: one D1 read per miss, none while fresh; a counted database counts it', async () => {
  const { env } = setup();
  const log = spyDb(env);
  log.reset();
  await vault.getSecret(env, 'CF_API_TOKEN');
  await vault.getSecret(env, 'RESEND_API_KEY');
  await vault.getSetting(env, 'MAIL_FROM');
  await vault.withVault(env);
  assert.equal(log.prepared.filter((s) => /FROM vault/.test(s)).length, 1, 'one read for all four calls');
  let spent = 0;
  const e2 = { ...env, DB: countedDb(env.DB, (n) => { spent += n; }) };
  await vault.withVault(e2);
  assert.equal(spent, 0, 'fresh: no read, nothing to count');
  vault.invalidate(env);
  await vault.withVault(e2);
  assert.equal(spent, 1, 'a miss through a counted database is one counted call');
});

test('vault concurrency: two saves at once leave one consistent row (version, current and previous value)', async () => {
  const { env } = setup();
  await vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 0), TAIL, { by: null });
  const [v1, v2] = await Promise.all([
    vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 1), TAIL, { by: null }),
    vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 2), TAIL, { by: null }),
  ]);
  assert.deepEqual([v1, v2].sort(), [2, 3]);
  const r = await rowOf(env, 'ENGAGE_ADMIN_TOKEN');
  assert.equal(r.version, 3);
  const key = await vault.vaultKey(env);
  const now = await unseal(`v1.${r.iv}.${r.ciphertext}`, key, vault.aadOf('ENGAGE_ADMIN_TOKEN', r.version));
  const before = await unseal(`v1.${r.prev_iv}.${r.prev_ciphertext}`, key, vault.aadOf('ENGAGE_ADMIN_TOKEN', r.prev_version));
  assert.deepEqual([now, before].sort(), [canary('ENGAGE_ADMIN_TOKEN', 1), canary('ENGAGE_ADMIN_TOKEN', 2)]);
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), now);
});

// ---------- who may call, and the closed lists on the wire ----------

const ROUTES = [
  ['GET', '/v1/settings/connections'],
  ['POST', '/v1/settings/step-up', { otp: '123456' }],
  ['PUT', S('CF_API_TOKEN'), { value: canary('CF_API_TOKEN') }],
  ['POST', S('CF_API_TOKEN', '/test'), {}],
  ['DELETE', S('CF_API_TOKEN')],
  ['POST', S('CF_API_TOKEN', '/restore')],
  ['PUT', P('MAIL_FROM'), { value: 'admin@dev.local' }],
  ['DELETE', P('MAIL_FROM')],
];

test('vault routes: no session is 401, an admin or a publisher is 403 on every route, and nothing is changed', async () => {
  const { env, mail } = setup();
  const admin = await ready(env, 'admin@example.com', 'Ana Admin', 'admin');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  const base = mail.calls.length;
  for (const [method, path, body] of ROUTES) {
    let r = await api(env, method, path, { body });
    assert.deepEqual([r.status, r.json.error], [401, 'signed_out'], `${method} ${path} without a session`);
    for (const who of [admin, pub]) {
      r = await api(env, method, path, { token: who.token, body });
      assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }], `${method} ${path} as ${who.email}`);
    }
  }
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault').first()).n, 0);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM app_settings').first()).n, 0);
  assert.equal(mail.calls.length, base, 'no email, no outside call');
});

test('vault routes: a name outside the lists is 400, the root of trust is refused with its own answer, on every route', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  for (const name of NEVER) {
    for (const [method, path, body] of [['PUT', S(name), { value: 'x'.repeat(40) }], ['POST', S(name, '/test'), {}], ['DELETE', S(name)], ['POST', S(name, '/restore')], ['PUT', P(name), { value: 'x'.repeat(40) }], ['DELETE', P(name)]]) {
      const r = await api(env, method, path, { token: u.token, body });
      assert.deepEqual([r.status, r.json.error], [400, 'kept_on_server'], `${method} ${path}`);
      assert.match(r.json.message, /kept on the server/);
    }
  }
  for (const name of ['NOT_A_KEY', 'resend_api_key', 'RESEND_API_KEY2', 'GH_TOKEN', 'ADMIN_TOKEN']) {
    for (const [method, path, body] of [['PUT', S(name), { value: 'x'.repeat(40) }], ['POST', S(name, '/test'), {}], ['DELETE', S(name)], ['POST', S(name, '/restore')], ['PUT', P(name), { value: 'x'.repeat(40) }], ['DELETE', P(name)]]) {
      const r = await api(env, method, path, { token: u.token, body });
      assert.deepEqual([r.status, r.json.error], [400, 'unknown_name'], `${method} ${path}`);
    }
  }
  // a secret on the plain route, and a plain setting on the secret route
  let r = await api(env, 'PUT', P('CF_API_TOKEN'), { token: u.token, body: { value: 'x'.repeat(40) } });
  assert.deepEqual([r.status, r.json.error], [400, 'unknown_name']);
  r = await api(env, 'PUT', S('MAIL_FROM'), { token: u.token, body: { value: 'admin@dev.local' } });
  assert.deepEqual([r.status, r.json.error], [400, 'unknown_name']);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault').first()).n, 0);
});

test('vault routes: the list holds the names, whether each is set, where it comes from, the hint, who and when: never a value', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef', CF_ACCOUNT_ID: ACCOUNT });
  const u = await makeOwner(env);
  let a = await list(env, u);
  assert.deepEqual(a.secrets.map((s) => s.name), SECRETS);
  assert.deepEqual(a.settings.map((s) => s.name), PLAINS);
  assert.deepEqual(a.kept, NEVER);
  assert.deepEqual([entry(a, 'CF_API_TOKEN').set, entry(a, 'CF_API_TOKEN').source], [true, 'cloudflare']);
  assert.deepEqual([entry(a, 'RESEND_API_KEY').set, entry(a, 'RESEND_API_KEY').source], [true, 'cloudflare']); // makeEnv sets one
  assert.deepEqual([entry(a, 'GOOGLE_SA_KEY').set, entry(a, 'GOOGLE_SA_KEY').source], [false, 'none']);
  assert.deepEqual([entry(a, 'CF_ACCOUNT_ID').set, entry(a, 'CF_ACCOUNT_ID').source, entry(a, 'CF_ACCOUNT_ID').value], [true, 'cloudflare', ACCOUNT]);
  assert.equal(a.stepUp, null);
  assert.equal(a.totpOn, true);
  assert.ok(!JSON.stringify(a).includes('server-token-0123456789abcdef'), 'the server\'s own secret is not shown either');
  assert.ok(!JSON.stringify(a).includes('test-resend-key-not-real'));
  await stepUp(env, u);
  assert.equal((await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN'))).status, 200);
  a = await list(env, u);
  const e = entry(a, 'ENGAGE_ADMIN_TOKEN');
  assert.deepEqual([e.set, e.source, e.hint, e.updatedBy, e.canRestore, e.forced, e.unreadable], [true, 'vault', TAIL, 'Mclean Mbaga', false, false, false]);
  assert.ok(Math.abs(e.updatedAt - Date.now()) < 60_000);
  assert.ok(!JSON.stringify(a).includes(canary('ENGAGE_ADMIN_TOKEN')));
  assert.ok(typeof a.stepUp.until === 'number' && a.stepUp.until > Date.now());
  assert.equal(a.maxLen.GOOGLE_SA_KEY, 8192);
});

// ---------- step-up ----------

test('vault step-up: a write without a fresh authenticator OTP is 403 step_up_required, on every changing route', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  for (const [method, path, body] of [['PUT', S('CF_API_TOKEN'), { value: canary('CF_API_TOKEN') }], ['DELETE', S('CF_API_TOKEN')], ['POST', S('CF_API_TOKEN', '/restore')],
    ['PUT', P('MAIL_FROM'), { value: 'admin@dev.local' }], ['DELETE', P('MAIL_FROM')]]) {
    const r = await api(env, method, path, { token: u.token, body });
    assert.deepEqual([r.status, r.json.error], [403, 'step_up_required'], `${method} ${path}`);
  }
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM vault').first()).n, 0);
  assert.equal((await audits(env, 'vault.put')).length, 0);
});

test('vault step-up: valid for 5 minutes in the session that gave it, then 403 again; another session of the owner does not share it', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  const s = await stepUp(env, u);
  assert.ok(Math.abs(s.until - (Date.now() + 5 * 60_000)) < 5000);
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'))).status, 200);
  assert.equal((await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN'))).status, 200, 'not used up by one change');
  // 5 minutes less a second: still good; 5 minutes: over
  await env.DB.prepare('UPDATE step_up SET at = ?').bind(Date.now() - 299_000).run();
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2))).status, 200);
  await env.DB.prepare('UPDATE step_up SET at = ?').bind(Date.now() - 301_000).run();
  const r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 3));
  assert.deepEqual([r.status, r.json.error], [403, 'step_up_required']);
  assert.equal((await list(env, u)).stepUp, null);
  // a future time is never accepted
  await env.DB.prepare('UPDATE step_up SET at = ?').bind(Date.now() + 3_600_000).run();
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 3))).status, 403);
  // a second session of the same owner has no step-up of its own, even while the first one has
  await stepUp(env, u);
  const second = await startSession(env, u.id, 'second computer');
  assert.ok(second);
  const r2 = await put(env, { token: second }, 'CF_API_TOKEN', canary('CF_API_TOKEN', 4));
  assert.deepEqual([r2.status, r2.json.error], [403, 'step_up_required']);
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 4))).status, 200);
});

test('vault step-up: a wrong OTP is 401, counted by the sign-in lockout, and a locked account or network is 429 even for a right OTP', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  const tries = async () => (await env.DB.prepare("SELECT COALESCE(SUM(n), 0) AS n FROM login_fails WHERE key NOT LIKE 'rl:%'").first()).n;
  const before = await tries();
  let r = await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body: { otp: '000000' } });
  assert.deepEqual([r.status, r.json.error], [401, 'totp_wrong']);
  assert.ok((await tries()) > before, 'the try was counted by the sign-in lockout');
  assert.equal((await list(env, u)).stepUp, null);
  const codes = [];
  for (let i = 0; i < 6; i++) codes.push((await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body: { otp: '111111' } })).status);
  assert.ok(codes.includes(429), `locked after wrong tries: ${codes}`);
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  r = await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body: { otp: await otp(u) } });
  assert.equal(r.status, 429, 'the right OTP does not help while locked');
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'))).status, 403);
  assert.equal((await audits(env, 'vault.step_up')).length, 0);
});

test('vault step-up: the same OTP twice is 401 totp_used; bad bodies are 400; no authenticator is 409 totp_off, also for a write', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body: { otp: await otp(u) } });
  assert.deepEqual([r.status, r.json.error], [401, 'totp_used']);
  for (const body of [{}, { otp: 123456 }, { otp: 'x'.repeat(40) }, { otp: '123456', extra: 1 }, { totp: '123456' }]) {
    r = await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  // without an authenticator the session reaches setup only: the setup gate answers first, nothing is written, no OTP is checked
  await env.DB.prepare('UPDATE users SET totp_on = 0 WHERE id = ?').bind(u.id).run();
  r = await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body: { otp: '123456' } });
  assert.deepEqual([r.status, r.json.error], [403, 'setup_required']);
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  assert.deepEqual([r.status, r.json.error], [403, 'setup_required'], 'no authenticator, no write, even with a step-up row');
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null);
});

test('vault step-up: the check itself refuses a user whose authenticator is off (409 totp_off), whatever else is in place', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const session = await env.DB.prepare('SELECT * FROM sessions').first();
  const row = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(u.id).first();
  await needStepUp(env, row, session); // fresh step-up, authenticator on: passes
  const refused = await needStepUp(env, { ...row, totp_on: 0 }, session).then(() => null, (e) => e);
  assert.ok(refused instanceof Response);
  assert.equal(refused.status, 409);
  assert.equal((await refused.json()).error, 'totp_off');
  await env.DB.prepare('UPDATE step_up SET at = ?').bind(Date.now() - 301_000).run();
  const late = await needStepUp(env, row, session).then(() => null, (e) => e);
  assert.equal((await late.json()).error, 'step_up_required');
});

test('vault step-up: the step-up of a session is gone with the session', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up').first()).n, 1);
  await env.DB.prepare('DELETE FROM sessions').run();
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM step_up').first()).n, 0);
});

test('vault routes: 30 calls in 10 minutes, then 429 with Retry-After', async () => {
  assert.deepEqual(BUDGETS.vault, [30, 600_000]);
  const { env } = setup();
  const u = await makeOwner(env);
  for (let i = 0; i < 30; i++) assert.equal((await api(env, 'GET', '/v1/settings/connections', { token: u.token, limit: true })).status, 200, `call ${i + 1}`);
  const r = await api(env, 'GET', '/v1/settings/connections', { token: u.token, limit: true });
  assert.deepEqual([r.status, r.json.error], [429, 'rate_limited']);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  const w = await api(env, 'PUT', S('CF_API_TOKEN'), { token: u.token, body: { value: canary('CF_API_TOKEN') }, limit: true });
  assert.equal(w.status, 429, 'a change is limited by the same budget');
});

// ---------- changing a key ----------

test('vault change: a key is tested, sealed, saved; the answer, the audit row and the notice hold no value', async () => {
  const { env, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([entry(r.json, 'CF_API_TOKEN').source, entry(r.json, 'CF_API_TOKEN').hint], ['vault', TAIL]);
  assert.equal(r.json.test.passed, true);
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN'));
  const [a] = await audits(env, 'vault.put');
  assert.deepEqual([a.actor_id, a.target], [u.id, 'CF_API_TOKEN']);
  assert.deepEqual(JSON.parse(a.detail_json), { by: 'Mclean Mbaga', forced: false, version: 1 });
  const [n] = notices(mail);
  assert.equal(n.to, 'owner@example.com');
  assert.match(n.text, /Cloudflare statistics token/);
  assert.match(n.text, /Mclean Mbaga/);
  for (const part of [n.text, n.html, n.subject]) {
    assert.ok(!part.includes('CANARY') && !part.includes(TAIL), 'the notice has the name of the key only');
  }
  assert.equal(notices(mail).length, 1);
});

test('vault change: the value must pass the rules: 400 with a fixed sentence, nothing saved, nothing echoed', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const poison = `${canary('CF_API_TOKEN')} with spaces`;
  const cases = [
    [{ value: poison }, 'value_spaces'], [{ value: 'tiny' }, 'value_short'], [{ value: '   ' }, 'value_required'], [{ value: 5 }, 'bad_value'], [{}, 'bad_value'],
    [{ value: 'x'.repeat(400) }, 'value_long'], [{ value: canary('CF_API_TOKEN'), test: 'maybe' }, 'bad_request'], [{ value: canary('CF_API_TOKEN'), extra: 1 }, 'bad_request'],
  ];
  for (const [body, error] of cases) {
    const r = await api(env, 'PUT', S('CF_API_TOKEN'), { token: u.token, body });
    assert.deepEqual([r.status, r.json.error], [400, error], JSON.stringify(body));
    assert.ok(!JSON.stringify(r.json).includes('CANARY'), 'the value is never in an answer');
  }
  let r = await api(env, 'PUT', S('CF_API_TOKEN'), { token: u.token, body: 'not json' });
  assert.equal(r.status, 400);
  r = await api(env, 'PUT', S('CF_API_TOKEN'), { token: u.token, body: JSON.stringify({ value: 'x'.repeat(20_000) }) });
  assert.equal(r.status, 413);
  r = await api(env, 'PUT', S('CF_API_TOKEN'), { token: u.token, body: JSON.stringify({ value: canary('CF_API_TOKEN') }), headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 415);
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null);
});

test('vault change: the old value is kept one step; restore swaps current and previous; delete goes back to the server', async () => {
  const { env, mail } = setup({ ENGAGE_ADMIN_TOKEN: 'server-engage-token-0123456789' });
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await api(env, 'POST', S('ENGAGE_ADMIN_TOKEN', '/restore'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [404, 'no_previous'], 'nothing saved yet');
  await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 1));
  r = await api(env, 'POST', S('ENGAGE_ADMIN_TOKEN', '/restore'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [404, 'no_previous'], 'the first save has no previous value in the app');
  r = await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 2));
  assert.equal(entry(r.json, 'ENGAGE_ADMIN_TOKEN').canRestore, true);
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 2));
  r = await api(env, 'POST', S('ENGAGE_ADMIN_TOKEN', '/restore'), { token: u.token });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 1), 'the previous one is back');
  assert.equal((await rowOf(env, 'ENGAGE_ADMIN_TOKEN')).version, 3);
  assert.equal(entry(r.json, 'ENGAGE_ADMIN_TOKEN').hint, TAIL);
  r = await api(env, 'POST', S('ENGAGE_ADMIN_TOKEN', '/restore'), { token: u.token });
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 2), 'a second restore undoes the first');
  assert.equal((await audits(env, 'vault.restore')).length, 2);
  r = await api(env, 'DELETE', S('ENGAGE_ADMIN_TOKEN'), { token: u.token });
  assert.equal(r.status, 200);
  assert.equal(await rowOf(env, 'ENGAGE_ADMIN_TOKEN'), null, 'the row is gone');
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), 'server-engage-token-0123456789');
  assert.deepEqual([entry(r.json, 'ENGAGE_ADMIN_TOKEN').source, entry(r.json, 'ENGAGE_ADMIN_TOKEN').canRestore], ['cloudflare', false]);
  r = await api(env, 'DELETE', S('ENGAGE_ADMIN_TOKEN'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [404, 'not_set']);
  r = await api(env, 'POST', S('ENGAGE_ADMIN_TOKEN', '/restore'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [404, 'no_previous']);
  assert.equal((await audits(env, 'vault.delete')).length, 1);
  assert.equal(notices(mail).length, 5, 'one notice per change: 2 saves, 2 restores, 1 delete');
});

test('vault change: a previous value that cannot be opened is 409 and nothing changes', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 1));
  await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 2));
  await env.DB.prepare("UPDATE vault SET prev_ciphertext = 'AAAA' WHERE name = 'ENGAGE_ADMIN_TOKEN'").run();
  const r = await api(env, 'POST', S('ENGAGE_ADMIN_TOKEN', '/restore'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [409, 'previous_unreadable']);
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 2));
  assert.equal((await rowOf(env, 'ENGAGE_ADMIN_TOKEN')).version, 2);
});

// ---------- test before save ----------

test('vault test-before-save: a key that fails its test is refused with the part that failed in plain words; nothing is saved', async () => {
  const { env, cf, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  cf.accept = () => false;
  const r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  assert.equal(r.status, 422);
  assert.deepEqual([r.json.error, r.json.part, r.json.canSaveAnyway], ['test_failed', 'token', false], 'a refusal is final: no Save anyway');
  assert.match(r.json.message, /Cloudflare refused this token/);
  assert.ok(!JSON.stringify(r.json).includes('CANARY'));
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null);
  assert.equal((await audits(env, 'vault.put')).length, 0);
  assert.equal(notices(mail).length, 0, 'no notice for a change that did not happen');
});

test('vault test-before-save: leaving the test field out still tests (never skipped silently)', async () => {
  const { env, cf } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  cf.accept = () => false;
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'))).status, 422);
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'), 'run')).status, 422);
  assert.ok(cf.calls.length >= 2, 'the fake was asked each time');
});

test('vault test-before-save: "Save anyway" only after a failed test of the same name and value, within 10 minutes; it is recorded as forced', async () => {
  const { env, cf, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  // no failed test yet
  let r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test']);
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null);
  cf.down = true;
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 1));
  assert.deepEqual([r.status, r.json.part, r.json.canSaveAnyway], [422, 'connection', true]);
  // another value, or another name, was not the one that failed
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test']);
  r = await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('CF_API_TOKEN', 1), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test']);
  // the marker is a keyed hash, never the value
  const marker = await env.DB.prepare('SELECT * FROM step_up').first();
  assert.equal(marker.fail_name, 'CF_API_TOKEN');
  assert.equal(marker.fail_hash, await hmacHex(env.PEPPER, `vault-fail:CF_API_TOKEN:${canary('CF_API_TOKEN', 1)}`));
  assert.ok(!asText(marker).includes('CANARY'));
  // too late
  await env.DB.prepare('UPDATE step_up SET fail_at = ?').bind(Date.now() - 601_000).run();
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 1), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test']);
  await env.DB.prepare('UPDATE step_up SET fail_at = ?').bind(Date.now() - 599_000).run();
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 1), 'skip_after_fail');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(entry(r.json, 'CF_API_TOKEN').forced, true);
  assert.equal(r.json.test.forced, true);
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN', 1));
  const [a] = await audits(env, 'vault.put');
  assert.equal(JSON.parse(a.detail_json).forced, true, 'recorded as forced');
  assert.match(notices(mail)[0].text, /saved although its test had failed/);
  // used up: it cannot be used a second time
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 1), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test']);
  // a later normal save is not forced
  cf.down = false;
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 3));
  assert.equal(entry(r.json, 'CF_API_TOKEN').forced, false);
});

test('vault test-before-save: the stand-alone test saves nothing, tests the value given (after a step-up) or the one in use; only a lost connection allows "Save anyway"', async () => {
  const { env, cf } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef', CF_ACCOUNT_ID: ACCOUNT });
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, body: { value: canary('CF_API_TOKEN') } });
  assert.equal(r.status, 200);
  assert.equal(r.json.test.passed, true);
  assert.equal(cf.calls.at(-1).token, canary('CF_API_TOKEN'), 'the given value was tested');
  r = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token });
  assert.equal(r.json.test.passed, true);
  assert.equal(cf.calls.at(-1).token, 'server-token-0123456789abcdef', 'the value in use was tested');
  r = await api(env, 'POST', S('GOOGLE_SA_KEY', '/test'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [400, 'not_set']);
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null);
  // a refusal: nothing to save anyway
  cf.accept = (t) => t === 'server-token-0123456789abcdef';
  r = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, body: { value: canary('CF_API_TOKEN', 2) } });
  assert.deepEqual([r.json.test.passed, r.json.test.part, r.json.test.canSaveAnyway], [false, 'token', false]);
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test'], 'a refused value cannot be forced');
  // a lost connection: allowed, for exactly that value
  cf.accept = () => true;
  cf.down = true;
  r = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, body: { value: canary('CF_API_TOKEN', 3) } });
  assert.deepEqual([r.json.test.passed, r.json.test.part, r.json.test.canSaveAnyway], [false, 'connection', true]);
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 3), 'skip_after_fail');
  assert.equal(r.status, 200, 'the stand-alone test of this value could not reach Cloudflare, so "Save anyway" is allowed');
  r = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, body: { value: 'bad value with space' } });
  assert.equal(r.status, 400);
});

test('vault stand-alone test: a body left out may be empty bytes with any type (a Node request), but a real body is still checked', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef', CF_ACCOUNT_ID: ACCOUNT });
  const u = await makeOwner(env);
  const path = S('CF_API_TOKEN', '/test');
  let r = await api(env, 'POST', path, { token: u.token, body: '', headers: { 'Content-Type': 'text/plain' } });
  assert.deepEqual([r.status, r.json.test?.passed], [200, true], 'empty bytes with another type is "no body"');
  r = await api(env, 'POST', path, { token: u.token, body: '', headers: { 'Content-Type': 'application/json' } });
  assert.deepEqual([r.status, r.json.test?.passed], [200, true], 'empty bytes with the JSON type is "no body"');
  r = await api(env, 'POST', path, { token: u.token, body: '{"value": 1}', headers: { 'Content-Type': 'text/plain' } });
  assert.equal(r.status, 415, 'a real body must still be JSON');
  r = await api(env, 'POST', path, { token: u.token, body: '[]' });
  assert.deepEqual([r.status, r.json.error], [400, 'bad_json']);
  r = await api(env, 'POST', path, { token: u.token, body: '{not json' });
  assert.deepEqual([r.status, r.json.error], [400, 'bad_json']);
  r = await api(env, 'POST', path, { token: u.token, body: JSON.stringify({ value: 'x'.repeat(17000) }) });
  assert.equal(r.status, 413, 'the size limit still holds');
});

// ---------- the per-key checks ----------

test('vault test Resend: GET /domains, then one real message to the owner with the NEW key; the new key is used and the old one is not', async () => {
  const { env, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const first = mail.calls.length;
  const r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY'));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const mine = mail.calls.slice(first);
  assert.equal(mine.length, 3, 'GET /domains, the test message, the notice');
  assert.equal(mine[0].url, 'https://api.resend.com/domains');
  assert.equal(mine[0].init.method, 'GET');
  const test = mail.sent.find((m) => m.subject === 'Test message from Mayobe Bros Admin');
  assert.equal(test.to, 'owner@example.com');
  assert.match(test.text, /new email key/);
  // the test is made with the NEW key before it is saved, and the notice after the save goes out with it too: the old key is not used again
  assert.ok(mine.every((c) => c.init.headers.Authorization === `Bearer ${canary('RESEND_API_KEY')}`));
  assert.equal(notices(mail).length, 1);
});

test('vault test Resend: a key that Resend refuses, a restricted sending key, a refused sender and a missing sender', async () => {
  const { env, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const base = mail.sent.length;
  mail.getWith = () => reply(401, { name: 'invalid_api_key', message: 'API key is invalid' });
  let r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY'));
  assert.deepEqual([r.status, r.json.part], [422, 'key']);
  assert.match(r.json.message, /Resend refused this key/);
  assert.equal(mail.sent.length, base, 'no message is sent with a key that failed the first check');
  mail.getWith = () => reply(401, { name: 'restricted_api_key', message: 'This API key is restricted to only send emails' });
  r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY'));
  assert.equal(r.status, 200, 'a key that may only send is real: the real send is the test');
  mail.getWith = null;
  mail.failWith = 'E_SENDER_NOT_VERIFIED';
  r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY', 2));
  assert.deepEqual([r.status, r.json.part], [422, 'sender']);
  assert.match(r.json.message, /domain is verified/);
  mail.failWith = 'E_NOT_CONFIGURED';
  r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY', 3));
  assert.deepEqual([r.status, r.json.part], [422, 'key']);
  mail.failWith = null;
  mail.getWith = () => reply(429, { name: 'rate_limit_exceeded' });
  r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY', 4));
  assert.equal(r.status, 422);
  assert.match(r.json.message, /too many requests/);
  mail.getWith = () => { throw new TypeError('fetch failed'); };
  r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY', 5));
  assert.deepEqual([r.status, r.json.part], [422, 'connection']);
  mail.getWith = null;
  const noSender = setup();
  const u2 = await makeOwner(noSender.env);
  noSender.env.MAIL_FROM = '';
  vault.invalidate(noSender.env);
  await stepUp(noSender.env, u2);
  r = await put(noSender.env, u2, 'RESEND_API_KEY', canary('RESEND_API_KEY'));
  assert.deepEqual([r.status, r.json.part], [422, 'sender']);
  for (const x of wire) assert.ok(!x.includes('CANARY'));
});

test('vault test Cloudflare: token verify, then one statistics read; a token without the permission or without an account is told so', async () => {
  const { env, cf } = setup({ CF_ACCOUNT_ID: ACCOUNT });
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.test.checked, ['Cloudflare says the token is active', 'The token can read statistics']);
  assert.match(cf.calls[0].url, /\/user\/tokens\/verify$/);
  assert.equal(cf.calls[1].url, 'https://api.cloudflare.com/client/v4/graphql');
  cf.graphql = 'denied';
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2));
  assert.deepEqual([r.status, r.json.part], [422, 'statistics']);
  assert.match(r.json.message, /Account Analytics: Read/);
  cf.graphql = 'throw';
  r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 3));
  assert.deepEqual([r.status, r.json.part], [422, 'connection']);
  const none = setup();
  const u2 = await makeOwner(none.env);
  await stepUp(none.env, u2);
  r = await put(none.env, u2, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  assert.equal(r.status, 200);
  assert.match(r.json.test.pending, /once the Cloudflare account is set/);
});

test('vault test engage token: the admin route must accept it and answer what the rollup expects', async () => {
  const { env, cf } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN'));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(cf.calls.at(-1).url, /^https:\/\/engage\.example\.com\/v1\/admin\/stats-day\?day=\d{4}-\d{2}-\d{2}$/);
  cf.accept = () => false;
  r = await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 2));
  assert.deepEqual([r.status, r.json.part], [422, 'token']);
  cf.accept = () => true;
  cf.engageOdd = true;
  r = await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 3));
  assert.deepEqual([r.status, r.json.part], [422, 'connection']);
  const nowhere = setup({ ENGAGE_ORIGIN: '' });
  const u2 = await makeOwner(nowhere.env);
  await stepUp(nowhere.env, u2);
  r = await put(nowhere.env, u2, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN'));
  assert.deepEqual([r.status, r.json.part], [422, 'setup']);
});

test('vault test Google: a key file signs a token request; a refused key, a damaged key and a wrong file are told apart', async () => {
  const { env, google } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await put(env, u, 'GOOGLE_SA_KEY', SA_FILE);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(google.calls.at(-1).grant, 'urn:ietf:params:oauth:grant-type:jwt-bearer');
  assert.ok(google.calls.at(-1).assertion.split('.').length === 3, 'a signed token request');
  google.accept = () => false;
  r = await put(env, u, 'GOOGLE_SA_KEY', SA_FILE);
  assert.deepEqual([r.status, r.json.part], [422, 'google']);
  assert.match(r.json.message, /Google refused this key/);
  google.accept = () => true;
  const damaged = JSON.stringify({ client_email: 'svc@demo.iam.example.com', private_key: '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n' });
  r = await put(env, u, 'GOOGLE_SA_KEY', damaged);
  assert.deepEqual([r.status, r.json.part], [422, 'file']);
  r = await put(env, u, 'GOOGLE_SA_KEY', 'this is long enough to look like something 0123456789 0123456789 0123456789 0123456789 0123456789');
  assert.deepEqual([r.status, r.json.error], [400, 'not_key_file']);
  for (const x of wire) assert.ok(!x.includes(PEM_CANARY), 'the private key is in no answer');
});

test('vault test Google sign-in: one value alone cannot be tested; with all three the refresh is exchanged; a wrong one is refused', async () => {
  const { env, google } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await put(env, u, 'GOOGLE_GSC_CLIENT', canary('GOOGLE_GSC_CLIENT'));
  assert.equal(r.status, 200);
  assert.match(r.json.test.pending, /once all three Google sign-in values are set/);
  assert.equal(google.calls.length, 0, 'nothing was asked of Google yet');
  r = await put(env, u, 'GOOGLE_GSC_SECRET', canary('GOOGLE_GSC_SECRET'));
  assert.equal(r.status, 200);
  assert.equal(google.calls.length, 0);
  r = await put(env, u, 'GOOGLE_GSC_REFRESH', canary('GOOGLE_GSC_REFRESH'));
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([google.calls.at(-1).grant, google.calls.at(-1).secret, google.calls.at(-1).refresh], ['refresh_token', canary('GOOGLE_GSC_SECRET'), canary('GOOGLE_GSC_REFRESH')]);
  google.accept = (f) => f.get('client_secret') === canary('GOOGLE_GSC_SECRET') && f.get('refresh_token') === canary('GOOGLE_GSC_REFRESH');
  r = await put(env, u, 'GOOGLE_GSC_REFRESH', canary('GOOGLE_GSC_REFRESH', 2));
  assert.deepEqual([r.status, r.json.part], [422, 'google']);
  assert.match(r.json.message, /Google refused these sign-in values/);
  r = await put(env, u, 'GOOGLE_GSC_SECRET', canary('GOOGLE_GSC_SECRET', 2));
  assert.equal(r.status, 422);
  assert.equal(await vault.getSecret(env, 'GOOGLE_GSC_REFRESH'), canary('GOOGLE_GSC_REFRESH'));
});

// ---------- plain settings ----------

test('vault plain settings: change and remove need a step-up, are checked, audited and noticed; the value is shown, being no secret', async () => {
  const { env, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  let r = await api(env, 'PUT', P('MAIL_FROM'), { token: u.token, body: { value: 'Mayobe Bros Admin <admin@dev.local>' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual([entry(r.json, 'MAIL_FROM').source, entry(r.json, 'MAIL_FROM').value], ['vault', 'Mayobe Bros Admin <admin@dev.local>']);
  assert.equal(entry(r.json, 'MAIL_FROM').updatedBy, 'Mclean Mbaga');
  assert.equal((await audits(env, 'vault.plain.put')).length, 1);
  assert.deepEqual(notices(mail).map((m) => m.to), ['owner@example.com']);
  assert.equal(notices(mail)[0].from, 'Mayobe Bros Admin <admin@dev.local>', 'the notice already uses the new sender');
  for (const [name, value] of [['MAIL_FROM', 'not an address'], ['CF_ACCOUNT_ID', 'short'], ['CWA_SITE_TAG', 'zz'], ['GSC_PROPERTY', 'nope'], ['MAIL_FROM', 5]]) {
    r = await api(env, 'PUT', P(name), { token: u.token, body: { value } });
    assert.equal(r.status, 400, `${name} ${value}`);
  }
  r = await api(env, 'PUT', P('CF_ACCOUNT_ID'), { token: u.token, body: { value: ACCOUNT, extra: 1 } });
  assert.equal(r.status, 400);
  r = await api(env, 'DELETE', P('MAIL_FROM'), { token: u.token });
  assert.equal(r.status, 200);
  assert.equal(entry(r.json, 'MAIL_FROM').source, 'cloudflare');
  assert.equal(entry(r.json, 'MAIL_FROM').value, 'Mayobe Bros Admin <admin@example.com>');
  r = await api(env, 'DELETE', P('MAIL_FROM'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [404, 'not_set']);
  assert.equal((await audits(env, 'vault.plain.delete')).length, 1);
});

// ---------- nothing leaks ----------

test('vault: no answer, error, audit row, email, log line or table holds a value; the sealed ciphertext is the only trace', async () => {
  const logs = [];
  const saved = {};
  for (const k of ['log', 'warn', 'error', 'info', 'debug']) { saved[k] = console[k]; console[k] = (...a) => logs.push(a.map(String).join(' ')); }
  try {
    const { env, mail, ai, redList } = setup({ CF_ACCOUNT_ID: ACCOUNT });
    const u = await makeOwner(env);
    await stepUp(env, u);
    for (const name of SECRETS) assert.equal((await put(env, u, name, valueOf(name))).status, 200, name);
    for (const name of SECRETS) await put(env, u, name, valueOf(name, 2));
    for (const name of SECRETS) await api(env, 'POST', S(name, '/restore'), { token: u.token });
    for (const name of SECRETS) await api(env, 'POST', S(name, '/test'), { token: u.token, body: { value: valueOf(name, 3) } });
    await put(env, u, 'CF_API_TOKEN', `${canary('CF_API_TOKEN', 9)} bad`); // a refused value
    await list(env, u);
    await api(env, 'DELETE', S('CF_API_TOKEN'), { token: u.token });
    const everything = [asText(wire), asText(logs), asText(await audits(env, 'vault.put')), asText((await env.DB.prepare('SELECT * FROM audit').all()).results),
      asText(mail.sent), asText((await dumpDb(env))), asText([...mail.calls.map((c) => c.url), ...ai.calls.map((c) => c.url), ...redList.asked])];
    assert.ok(ai.calls.length >= 9 && redList.asked.length >= 3, 'the AI services and the Red List were asked');
    const dumpWithoutVault = asText({ ...(await dumpDb(env)), vault: [] });
    for (const name of SECRETS) {
      for (let n = 1; n <= 3; n++) {
        assert.ok(!asText(wire).includes(FRAG(name, n)), `${name} #${n} is in an answer`);
        assert.ok(!asText(logs).includes(FRAG(name, n)), `${name} #${n} is in a log line`);
        assert.ok(!dumpWithoutVault.includes(FRAG(name, n)), `${name} #${n} is in the database outside the vault`);
        assert.ok(!asText(mail.sent).includes(FRAG(name, n)), `${name} #${n} is in an email`);
        assert.ok(!everything[6].includes(FRAG(name, n)), `${name} #${n} is in an address that was asked`);
        assert.ok(!everything[5].includes(FRAG(name, n)), `${name} #${n} is in the database`);
      }
    }
    assert.ok(!asText(wire).includes('9f3k2m7x4p1q8'));
    assert.ok(logs.every((l) => !l.includes('CANARY')));
  } finally {
    Object.assign(console, saved);
  }
});

// ---------- wiring: every reader goes through the vault ----------

test('vault wiring: sendMail uses the vault\'s key and sender, and the server\'s own when the vault is empty', async () => {
  const { env, mail } = setup();
  const { sendMail } = await import('../../cms-worker/src/mail.js');
  await sendMail(env, { to: 'x@example.com', subject: 's', text: 't', html: '<p>t</p>' });
  assert.equal(mail.calls.at(-1).init.headers.Authorization, 'Bearer test-resend-key-not-real');
  await vault.putSecret(env, 'RESEND_API_KEY', canary('RESEND_API_KEY'), TAIL, { by: null });
  await vault.putPlain(env, 'MAIL_FROM', 'Vault Sender <vault@dev.local>', { by: null });
  await sendMail(env, { to: 'x@example.com', subject: 's', text: 't', html: '<p>t</p>' });
  assert.equal(mail.calls.at(-1).init.headers.Authorization, `Bearer ${canary('RESEND_API_KEY')}`);
  assert.equal(mail.sent.at(-1).from, 'Vault Sender <vault@dev.local>');
  await vault.deleteSecret(env, 'RESEND_API_KEY');
  await sendMail(env, { to: 'x@example.com', subject: 's', text: 't', html: '<p>t</p>' });
  assert.equal(mail.calls.at(-1).init.headers.Authorization, 'Bearer test-resend-key-not-real');
  const bare = setup({ RESEND_API_KEY: '' });
  assert.deepEqual(await sendMail(bare.env, { to: 'x@example.com', subject: 's', text: 't', html: '<p>t</p>' }), { ok: false, code: 'E_NOT_CONFIGURED' });
  await vault.putSecret(bare.env, 'RESEND_API_KEY', canary('RESEND_API_KEY'), TAIL, { by: null });
  assert.deepEqual(await sendMail(bare.env, { to: 'x@example.com', subject: 's', text: 't', html: '<p>t</p>' }), { ok: true });
});

test('vault wiring: the stats routes see the keys and settings saved in the app', async () => {
  const { env } = setup();
  const u = await makeOwner(env);
  assert.equal((await api(env, 'GET', '/v1/stats/speed', { token: u.token })).json.connected, false);
  await stepUp(env, u);
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'))).status, 200);
  assert.equal((await api(env, 'PUT', P('CF_ACCOUNT_ID'), { token: u.token, body: { value: ACCOUNT } })).status, 200);
  assert.equal((await api(env, 'PUT', P('CWA_SITE_TAG'), { token: u.token, body: { value: SITE_TAG } })).status, 200);
  assert.equal((await api(env, 'GET', '/v1/stats/speed', { token: u.token })).json.connected, true, 'connected through values saved in the app');
  await api(env, 'DELETE', P('CWA_SITE_TAG'), { token: u.token });
  assert.equal((await api(env, 'GET', '/v1/stats/speed', { token: u.token })).json.connected, false);
});

test('vault wiring: the stats cron uses the keys saved in the app, falls back to the server\'s, and survives a missing vault', async () => {
  const ctx = { waitUntil() {} };
  const NOW = Date.UTC(2026, 11, 15, 9, 0);
  let seen = null;
  const probe = [{ name: 'probe', cost: 1, record: false, run: async (e) => { seen = { token: e.CF_API_TOKEN, from: e.MAIL_FROM, account: e.CF_ACCOUNT_ID, resend: e.RESEND_API_KEY }; return {}; } }];
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef', CF_ACCOUNT_ID: ACCOUNT });
  let r = await runCron(env, ctx, NOW, probe);
  assert.deepEqual(r.failed, []);
  assert.deepEqual([seen.token, seen.account], ['server-token-0123456789abcdef', ACCOUNT], 'nothing in the vault: the server\'s values');
  await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN'), TAIL, { by: null });
  await vault.putPlain(env, 'CF_ACCOUNT_ID', 'b'.repeat(32), { by: null });
  r = await runCron(env, ctx, NOW + 15 * 60_000, probe);
  assert.deepEqual([seen.token, seen.account], [canary('CF_API_TOKEN'), 'b'.repeat(32)]);
  // a run in an isolate that has never read the vault
  vault.invalidate(env);
  seen = null;
  r = await runCron(env, ctx, NOW + 30 * 60_000, probe);
  assert.equal(seen.token, canary('CF_API_TOKEN'));
  // no vault tables at all (the migration is not applied yet): the run goes on with the server's values
  env.DB.raw.exec('DROP TABLE vault; DROP TABLE app_settings;');
  vault.invalidate(env);
  seen = null;
  r = await runCron(env, ctx, NOW + 45 * 60_000, probe);
  assert.deepEqual(r.failed, []);
  assert.deepEqual([seen.token, seen.account], ['server-token-0123456789abcdef', ACCOUNT]);
});

test('vault wiring: the cron reads the vault in the same D1 call as its lease, so the run costs the calls it always cost; a fresh cache sends the lease alone', async () => {
  const ctx = { waitUntil() {} };
  const NOW = Date.UTC(2026, 11, 15, 9, 0);
  const { env } = setup();
  const log = spyDb(env);
  const cold = await runCron(env, ctx, NOW, []);
  assert.equal(log.batches.length, 1, 'one batch on a cold isolate');
  assert.equal(log.batches[0].length, 2);
  assert.match(log.batches[0][0].sql, /INSERT INTO st_lock/);
  assert.match(log.batches[0][1].sql, /FROM vault/);
  assert.equal(cold.subrequests, 2, 'lease with the vault read (1) + the lease given back (1)');
  log.reset();
  const warm = await runCron(env, ctx, NOW + 15 * 60_000, []);
  assert.equal(log.batches.length, 0);
  assert.ok(!log.prepared.some((s) => /FROM vault/.test(s)), 'a fresh cache: no second read');
  assert.equal(warm.subrequests, 2, 'the same count');
  // another run holds the lease: it is told so, and the vault is not touched
  vault.invalidate(env);
  await env.DB.raw.exec(`INSERT INTO st_lock (name, until) VALUES ('cron', ${NOW + 99 * 60_000}) ON CONFLICT (name) DO UPDATE SET until = excluded.until`);
  const held = await runCron(env, ctx, NOW + 60_000, []);
  assert.equal(held.locked, true);
});

test('vault wiring: the cron\'s call budget still stops at its cap with the vault read in it', async () => {
  const ctx = { waitUntil() {} };
  const { env } = setup();
  const NOW = Date.UTC(2026, 11, 15, 9, 0);
  const jobs = [{ name: 'greedy', cost: 1, record: false, run: async (e) => { for (let i = 0; i < 100; i++) await e.DB.prepare('SELECT 1 AS x').first(); return {}; } }];
  const r = await runCron(env, ctx, NOW, jobs);
  assert.ok(r.subrequests <= 40, String(r.subrequests));
  assert.equal(r.failed.length, 1);
  assert.match(r.failed[0].error, /budget/);
});

test('vault wiring: the cron\'s failure text hides a key that came from the vault', async () => {
  const ctx = { waitUntil() {} };
  const { env } = setup();
  await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN'), TAIL, { by: null });
  const jobs = [{ name: 'leaky', cost: 1, record: false, run: async (e) => { throw new Error(`failed with ${e.CF_API_TOKEN}`); } }];
  const r = await runCron(env, ctx, Date.UTC(2026, 11, 15, 9, 0), jobs);
  assert.equal(r.failed.length, 1);
  assert.ok(!r.failed[0].error.includes('CANARY'), r.failed[0].error);
});

test('vault wiring: the migration holds the three tables and the Worker names no secret in wrangler.jsonc', async () => {
  const fs = await import('node:fs');
  const sql = fs.readFileSync(new URL('../../cms-worker/migrations/0019_vault.sql', import.meta.url), 'utf8');
  for (const t of ['vault', 'app_settings', 'step_up']) assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS ${t}\\b`));
  assert.ok(!/INSERT INTO/i.test(sql.replace(/^--.*$/gm, '')), 'no data in the migration');
  const { env } = setup();
  const cols = (await env.DB.prepare("SELECT name FROM pragma_table_info('vault')").all()).results.map((c) => c.name);
  for (const c of ['name', 'ciphertext', 'iv', 'version', 'hint', 'prev_ciphertext', 'prev_iv', 'prev_version', 'prev_forced', 'updated_by', 'updated_at']) assert.ok(cols.includes(c), c);
});

// ---------- the development server's fakes (what the screen tests run against) ----------

test('vault dev server: its fake Cloudflare, comments server and Google accept a key unless it has "invalid" in it', async () => {
  const { devKeyServices } = await import('../../cms-worker/dev.mjs');
  const env = devKeyServices(makeEnv({ ENGAGE_ORIGIN: 'https://engage.dev.local', CF_ACCOUNT_ID: ACCOUNT, CLOUDFLARE: undefined, GOOGLE: undefined }));
  const u = await makeOwner(env);
  await stepUp(env, u);
  for (const name of ['CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN']) {
    assert.equal((await put(env, u, name, `dev-ok-${name.toLowerCase()}-0123456789`)).status, 200, name);
    const r = await put(env, u, name, `dev-invalid-${name.toLowerCase()}-0123456789`);
    assert.deepEqual([r.status, r.json.error], [422, 'test_failed'], name);
  }
  assert.equal((await put(env, u, 'GOOGLE_SA_KEY', SA_FILE)).status, 200);
  const refused = JSON.stringify({ client_email: 'invalid@demo.iam.example.com', private_key: PEM });
  assert.equal((await put(env, u, 'GOOGLE_SA_KEY', refused)).status, 422);
  // a refusal is final; the word "unreachable" is a lost connection, which may be saved anyway
  let r = await put(env, u, 'CF_API_TOKEN', 'dev-invalid-token-0123456789-abc');
  assert.deepEqual([r.json.part, r.json.canSaveAnyway], ['token', false]);
  r = await put(env, u, 'CF_API_TOKEN', 'dev-unreachable-token-0123456789');
  assert.deepEqual([r.status, r.json.part, r.json.canSaveAnyway], [422, 'connection', true]);
});

// ======================================================================================================================
// Fix round (review of 4c459e5ea): I1 test budget and step-up, I2 Save anyway only after "could not reach", M1 to M12.
// ======================================================================================================================

const BS = String.fromCharCode(92);
const clearVaultBuckets = (env) => env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:vault:%'").run();
const fs = await import('node:fs');
const SRC = (f) => fs.readFileSync(new URL(`../../cms-worker/src/${f}`, import.meta.url), 'utf8');

// ---------- I1 ----------

test('vault I1: a test that carries a value needs a fresh step-up; without one nothing outbound is called', async () => {
  const { env, cf, mail } = setup();
  const u = await makeOwner(env);
  const before = mail.calls.length;
  for (const name of ['CF_API_TOKEN', 'RESEND_API_KEY']) {
    const r = await api(env, 'POST', S(name, '/test'), { token: u.token, body: { value: canary(name) } });
    assert.deepEqual([r.status, r.json.error], [403, 'step_up_required'], name);
  }
  assert.equal(cf.calls.length, 0, 'Cloudflare was not asked');
  assert.equal(mail.calls.length, before, 'Resend was not asked and no message was sent');
  await stepUp(env, u);
  const ok = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, body: { value: canary('CF_API_TOKEN') } });
  assert.equal(ok.status, 200);
});

test('vault I1: the test budget is its own: 5 tests in 10 minutes and 30 a day per owner, 429 with Retry-After', async () => {
  assert.deepEqual(BUDGETS.vaulttest, [5, 600_000]);
  assert.deepEqual(BUDGETS.vaultday, [30, 86_400_000]);
  const { env, cf } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef' });
  const u = await makeOwner(env);
  await stepUp(env, u);
  const stand = (n) => api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, body: { value: canary('CF_API_TOKEN', n) }, limit: true });
  for (let i = 1; i <= 5; i++) { await clearVaultBuckets(env); assert.equal((await stand(i)).status, 200, `test ${i}`); }
  await clearVaultBuckets(env);
  let r = await stand(6);
  assert.deepEqual([r.status, r.json.error], [429, 'rate_limited']);
  assert.ok(Number(r.headers.get('retry-after')) > 0);
  const asked = cf.calls.length;
  // the pre-save test inside PUT draws from the same budget, and a stored-value test too
  await clearVaultBuckets(env);
  r = await api(env, 'PUT', S('CF_API_TOKEN'), { token: u.token, body: { value: canary('CF_API_TOKEN', 7) }, limit: true });
  assert.equal(r.status, 429);
  await clearVaultBuckets(env);
  r = await api(env, 'POST', S('CF_API_TOKEN', '/test'), { token: u.token, limit: true });
  assert.equal(r.status, 429);
  assert.equal(cf.calls.length, asked, 'a refused test makes no outbound call');
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null);
  // the day budget
  await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:vaulttest:%'").run();
  await env.DB.prepare("UPDATE login_fails SET n = 30 WHERE key LIKE 'rl:vaultday:%'").run();
  await clearVaultBuckets(env);
  r = await stand(8);
  assert.deepEqual([r.status, r.json.error], [429, 'rate_limited'], 'the 31st test of the day');
  assert.ok(Number(r.headers.get('retry-after')) > 600, 'the day budget waits longer than the ten minutes');
});

test('vault I1: the attack: 30 Resend tests from one session in one window send at most 5 messages and leave the shared mail budget alone', async () => {
  const { env, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const daily = async () => (await env.DB.prepare('SELECT n FROM mail_daily').first())?.n ?? 0;
  const dailyBefore = await daily();
  const seen = {};
  for (let i = 1; i <= 30; i++) {
    await clearVaultBuckets(env);
    const r = await api(env, 'POST', S('RESEND_API_KEY', '/test'), { token: u.token, body: { value: canary('RESEND_API_KEY', i) }, limit: true });
    seen[r.status] = (seen[r.status] ?? 0) + 1;
    if (r.status === 429) assert.ok(Number(r.headers.get('retry-after')) > 0);
  }
  assert.deepEqual(seen, { 200: 5, 429: 25 });
  assert.equal(mail.sent.filter((m) => m.subject === 'Test message from Mayobe Bros Admin').length, 5);
  assert.equal(await daily(), dailyBefore, 'the shared 200-a-day budget of OTP mail is untouched by tests');
});

test('vault I1: the Resend test does not draw from the shared mail budget, and the step-up comes before the test budget (source)', () => {
  assert.ok(!/countDaily/.test(SRC('vault-check.js')), 'the Resend test does not draw from the shared mail budget');
  const fn = SRC('settings.js').split('export async function testSecretRoute')[1].split('// DELETE')[0];
  assert.ok(fn.indexOf('needStepUp') > 0 && fn.indexOf('needStepUp') < fn.indexOf('testLimit') && fn.indexOf('testLimit') < fn.indexOf('testSecret('), 'step-up, then the test budget, then the outbound call');
});

// ---------- I2 ----------

test('vault I2: Save anyway is offered only for "could not reach", a timeout or a provider rate limit, never for a refusal', async () => {
  const { env, cf, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  const allow = async (name, value, part, forceable) => {
    const r = await put(env, u, name, value);
    assert.equal(r.status, 422, `${name} ${part}`);
    assert.deepEqual([r.json.part, r.json.canSaveAnyway], [part, forceable], `${name} ${part}`);
    const again = await put(env, u, name, value, 'skip_after_fail');
    assert.equal(again.status, forceable ? 200 : 400, `${name} ${part} forced`);
    if (forceable) await api(env, 'DELETE', S(name), { token: u.token });
    else assert.equal(again.json.error, 'no_failed_test');
  };
  // Resend: a refused key and a refused sender are final; a rate limit and a lost connection can be forced
  mail.getWith = () => reply(401, { name: 'invalid_api_key' });
  await allow('RESEND_API_KEY', canary('RESEND_API_KEY', 1), 'key', false);
  mail.getWith = () => reply(429, { name: 'rate_limit_exceeded' });
  await allow('RESEND_API_KEY', canary('RESEND_API_KEY', 2), 'limit', true);
  mail.getWith = () => { throw new TypeError('fetch failed'); };
  await allow('RESEND_API_KEY', canary('RESEND_API_KEY', 3), 'connection', true);
  mail.getWith = null;
  mail.failWith = 'E_SENDER_NOT_VERIFIED';
  await allow('RESEND_API_KEY', canary('RESEND_API_KEY', 4), 'sender', false);
  mail.failWith = null;
  // Cloudflare: a refused token is final, a lost connection is not
  cf.accept = () => false;
  await allow('CF_API_TOKEN', canary('CF_API_TOKEN', 1), 'token', false);
  cf.accept = () => true;
  cf.down = true;
  await allow('CF_API_TOKEN', canary('CF_API_TOKEN', 2), 'connection', true);
  cf.down = false;
  // the comments server: refused is final
  cf.accept = () => false;
  await allow('ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 1), 'token', false);
});

test('vault I2: a refusal clears an earlier "could not reach" marker of the same value', async () => {
  const { env, cf } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  cf.down = true;
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'))).json.canSaveAnyway, true);
  cf.down = false;
  cf.accept = () => false;
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'))).json.canSaveAnyway, false);
  const r = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'), 'skip_after_fail');
  assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test'], 'the later refusal cancels the earlier marker');
});

test('vault I2: the README names the out-of-band recovery of a forced email key and sender, and the checklist mentions it', () => {
  const readme = fs.readFileSync(new URL('../../cms-worker/README.md', import.meta.url), 'utf8');
  assert.match(readme, /DELETE FROM vault WHERE name='RESEND_API_KEY'/);
  assert.match(readme, /DELETE FROM app_settings WHERE name='MAIL_FROM'/);
  const list = fs.readFileSync(new URL('../../docs/superpowers/plans/2026-12-09-owner-go-live-checklist.md', import.meta.url), 'utf8');
  assert.match(list, /DELETE FROM vault WHERE name='RESEND_API_KEY'/);
});

// ---------- M1 ----------

test('vault M1: escaped and raw bidi, format and control characters are refused in every string of a key file', () => {
  const email = (x) => JSON.stringify({ type: 'service_account', client_email: `svc${x}@demo.iam.example.com`, private_key: PEM });
  const bad = [
    email(BS + 'u202e'), email(BS + 'u200b'), email(BS + 'u2066'), email(BS + 'ufeff'), email(BS + 'u0007'), email(BS + 'u2028'),
    email(String.fromCharCode(0x202e)),
    JSON.stringify({ project_id: 'demo', client_email: 'svc@demo.iam.example.com', private_key: PEM }).replace('"demo"', `"demo${BS}u202e"`),
    JSON.stringify({ project_id: 'demo', client_email: 'svc@demo.iam.example.com', private_key: PEM }).replace('"demo"', `"demo${BS}u0600"`), // a format character the escape list does not name: the parsed text is read too
    JSON.stringify({ client_email: 'svc@demo.iam.example.com', private_key: PEM }).replace('KEY-----', `KEY-----${BS}u2028`),
    JSON.stringify({ client_email: 'svc@demo.iam.example.com', private_key: PEM }).replace('svc@', `svc${BS}u00a0@`),
  ];
  for (const raw of bad) {
    const r = vault.normalizeSecret('GOOGLE_SA_KEY', raw);
    assert.equal(r.ok, false, raw.slice(0, 90));
    assert.ok(['value_characters', 'not_key_file'].includes(r.error));
  }
  assert.equal(vault.normalizeSecret('GOOGLE_SA_KEY', SA_FILE).ok, true, 'the real file still passes');
  // an escaped character that is not hidden still passes (the equals sign of a certificate address)
  const fine = JSON.stringify({ client_x509_cert_url: 'https://x.example.com/a=b', client_email: 'svc@demo.iam.example.com', private_key: PEM }).replace('=', BS + 'u003d');
  assert.equal(vault.normalizeSecret('GOOGLE_SA_KEY', fine).ok, true);
});

// ---------- M2, M3 ----------

// a database that lets something else write to the row right after restore's first read
function racing(env, after) {
  const root = env.DB;
  return { ...env, DB: {
    prepare(sql) {
      const st = root.prepare(sql);
      if (!/^SELECT version, /.test(sql)) return st;
      return { bind: (...a) => { const b = st.bind(...a); return { first: async () => { const r = await b.first(); await after(); return r; } }; } };
    },
    batch: (x) => root.batch(x), raw: root.raw,
  } };
}

test('vault M2: a restore that finds the row changed under it is refused (changed) and writes nothing of its own', async () => {
  const { env } = setup();
  await vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 1), TAIL, { by: null });
  await vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 2), TAIL, { by: null });
  const raced = racing(env, () => vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 3), TAIL, { by: null }));
  await assert.rejects(vault.restoreSecret(raced, 'ENGAGE_ADMIN_TOKEN', { by: null }), /changed/);
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 3), 'the other write stands');
  assert.equal((await rowOf(env, 'ENGAGE_ADMIN_TOKEN')).version, 3);
});

test('vault M3: a restore keeps the "forced" mark of the version it brings back; delete drops the previous value with the row', async () => {
  const { env, cf } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 1)); // normal
  cf.down = true;
  await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2));
  assert.equal((await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2), 'skip_after_fail')).status, 200); // forced
  cf.down = false;
  assert.equal(entry(await list(env, u), 'CF_API_TOKEN').forced, true);
  let r = await api(env, 'POST', S('CF_API_TOKEN', '/restore'), { token: u.token });
  assert.equal(entry(r.json, 'CF_API_TOKEN').forced, false, 'the normal version came back as normal');
  r = await api(env, 'POST', S('CF_API_TOKEN', '/restore'), { token: u.token });
  assert.equal(entry(r.json, 'CF_API_TOKEN').forced, true, 'the forced version came back as forced');
  // a forced previous value comes back forced after a normal save over it
  await api(env, 'DELETE', S('CF_API_TOKEN'), { token: u.token });
  cf.down = true;
  await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 5));
  await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 5), 'skip_after_fail');
  cf.down = false;
  await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 6));
  r = await api(env, 'POST', S('CF_API_TOKEN', '/restore'), { token: u.token });
  assert.equal(entry(r.json, 'CF_API_TOKEN').forced, true, 'the forced version that was saved over comes back forced');
  await api(env, 'DELETE', S('CF_API_TOKEN'), { token: u.token });
  assert.equal(await rowOf(env, 'CF_API_TOKEN'), null, 'delete removes the previous value too');
  assert.match(fs.readFileSync(new URL('../../cms-worker/README.md', import.meta.url), 'utf8'), /Removing a key from the app also removes its previous value/);
});

// ---------- M4 ----------

test('vault M4: no test follows a redirect: every outbound test request says redirect manual, and a redirect answer is a failure', async () => {
  const { env, cf, google, mail } = setup({ CF_ACCOUNT_ID: ACCOUNT });
  const u = await makeOwner(env);
  await stepUp(env, u);
  await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN'));
  await put(env, u, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN'));
  await put(env, u, 'GOOGLE_SA_KEY', SA_FILE);
  await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY'));
  assert.ok(cf.calls.length >= 3 && google.calls.length >= 1);
  assert.ok(cf.calls.every((c) => c.redirect === 'manual'), JSON.stringify(cf.calls.map((c) => c.redirect)));
  assert.ok(google.calls.every((c) => c.redirect === 'manual'));
  assert.ok(mail.calls.every((c) => c.init.redirect === 'manual'));
  mail.getWith = () => new Response('', { status: 302, headers: { location: 'https://evil.example.com/' } });
  const r = await put(env, u, 'RESEND_API_KEY', canary('RESEND_API_KEY', 2));
  assert.equal(r.status, 422, 'a redirect is a failed test');
  assert.ok(!mail.calls.some((c) => String(c.url).includes('evil.example.com')));
  // a redirect from Cloudflare is a failed request (could not be checked), not a refusal
  const origFetch = cf.fetch.bind(cf);
  cf.fetch = async (url, init) => (/tokens\/verify$/.test(String(url)) ? new Response('', { status: 302, headers: { location: 'https://evil.example.com/' } }) : origFetch(url, init));
  const c = await put(env, u, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2));
  assert.deepEqual([c.status, c.json.part], [422, 'connection']);
});

// ---------- M5 ----------

test('vault M5: the version is part of what is authenticated, so a row rolled back or renumbered opens nothing', async () => {
  const { env } = setup({ ENGAGE_ADMIN_TOKEN: 'server-engage-token-0123456789' });
  await vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 1), TAIL, { by: null });
  const first = await rowOf(env, 'ENGAGE_ADMIN_TOKEN');
  await vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 2), TAIL, { by: null });
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 2));
  // roll the ciphertext back to the first save, keeping the counter
  await env.DB.prepare("UPDATE vault SET ciphertext = ?, iv = ? WHERE name = 'ENGAGE_ADMIN_TOKEN'").bind(first.ciphertext, first.iv).run();
  vault.invalidate(env);
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), 'server-engage-token-0123456789', 'a rolled-back row is unreadable: the server value is used');
  assert.equal((await vault.listConnections(env)).secrets.find((s) => s.name === 'ENGAGE_ADMIN_TOKEN').unreadable, true);
  // or renumber the current one
  await vault.putSecret(env, 'ENGAGE_ADMIN_TOKEN', canary('ENGAGE_ADMIN_TOKEN', 3), TAIL, { by: null });
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), canary('ENGAGE_ADMIN_TOKEN', 3));
  await env.DB.prepare("UPDATE vault SET version = version + 1 WHERE name = 'ENGAGE_ADMIN_TOKEN'").run();
  vault.invalidate(env);
  assert.equal(await vault.getSecret(env, 'ENGAGE_ADMIN_TOKEN'), 'server-engage-token-0123456789');
  // the AAD is the name and the version, and a restore seals the value again under its new version
  assert.equal(vault.aadOf('CF_API_TOKEN', 4), 'CF_API_TOKEN:4');
  await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN', 1), TAIL, { by: null });
  await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN', 2), TAIL, { by: null });
  await vault.restoreSecret(env, 'CF_API_TOKEN', { by: null });
  const r = await rowOf(env, 'CF_API_TOKEN');
  const key = await vault.vaultKey(env);
  assert.equal(await unseal(`v1.${r.iv}.${r.ciphertext}`, key, vault.aadOf('CF_API_TOKEN', r.version)), canary('CF_API_TOKEN', 1));
  assert.equal(await unseal(`v1.${r.prev_iv}.${r.prev_ciphertext}`, key, vault.aadOf('CF_API_TOKEN', r.prev_version)), canary('CF_API_TOKEN', 2));
  assert.equal(await vault.getSecret(env, 'CF_API_TOKEN'), canary('CF_API_TOKEN', 1));
});

// ---------- M6 ----------

test('vault M6: a failed vault read falls back to the server value with ONE warning a minute (no value), and the screen says it could not read', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef' });
  await vault.putSecret(env, 'CF_API_TOKEN', canary('CF_API_TOKEN'), TAIL, { by: null });
  const broken = { ...env, DB: { prepare: (sql) => { if (/FROM vault|FROM app_settings/.test(sql)) throw new Error(`down ${canary('CF_API_TOKEN')}`); return env.DB.prepare(sql); }, batch: (x) => env.DB.batch(x) } };
  const realNow = Date.now;
  const realWarn = console.warn;
  const warned = [];
  let t = 1_900_000_000_000;
  Date.now = () => t;
  console.warn = (...a) => warned.push(a.map(String).join(' '));
  try {
    vault.invalidate(broken);
    assert.equal(await vault.getSecret(broken, 'CF_API_TOKEN'), 'server-token-0123456789abcdef');
    for (let i = 0; i < 3; i++) { t += 31_000; vault.invalidate(broken); await vault.getSecret(broken, 'CF_API_TOKEN'); }
    assert.equal(warned.length, 2, 'reads inside one minute give one warning; the next minute gives another');
    assert.ok(warned.every((w) => /vault/.test(w) && !w.includes('CANARY')), warned.join('|'));
    const l = await vault.listConnections(broken);
    assert.equal(l.vaultReadable, false);
    // only the cache's own read fails (the listing works): still reported
    const half = { ...env, DB: { prepare: (sql) => { if (/UNION ALL/.test(sql)) throw new Error('down'); return env.DB.prepare(sql); }, batch: (x) => env.DB.batch(x) } };
    vault.invalidate(half);
    assert.equal((await vault.listConnections(half)).vaultReadable, false);
    vault.invalidate(env);
    assert.equal((await vault.listConnections(env)).vaultReadable, true);
  } finally {
    Date.now = realNow;
    console.warn = realWarn;
  }
});

test('vault M6: the README says the old wrangler secret keeps working until it is removed', () => {
  const readme = fs.readFileSync(new URL('../../cms-worker/README.md', import.meta.url), 'utf8');
  assert.match(readme, /old `wrangler secret` stays valid until you delete it/);
});

// ---------- M8 ----------

test('vault M8: a key changed without a test (restore, delete) is used at once: the cached Google token of the old key is dropped', async () => {
  const { env, google } = setup({ GOOGLE_SA_KEY: SA_FILE });
  const { googleToken, resetGoogleTokenCache } = await import('../../cms-worker/src/stats/google.js');
  const u = await makeOwner(env);
  await stepUp(env, u);
  await put(env, u, 'GOOGLE_SA_KEY', SA_FILE);
  await put(env, u, 'GOOGLE_SA_KEY', SA_FILE);
  resetGoogleTokenCache();
  const ask = async () => googleToken(await vault.withVault(env));
  await ask();
  const warm = google.calls.length;
  await ask();
  assert.equal(google.calls.length, warm, 'the token is cached');
  await api(env, 'POST', S('GOOGLE_SA_KEY', '/restore'), { token: u.token });
  await ask();
  assert.equal(google.calls.length, warm + 1, 'after a restore the next job asks Google again');
  await api(env, 'PUT', S('GOOGLE_SA_KEY'), { token: u.token, body: { value: SA_FILE } });
  await ask();
  const hot = google.calls.length;
  await ask();
  assert.equal(google.calls.length, hot, 'cached again');
  const del = await api(env, 'DELETE', S('GOOGLE_SA_KEY'), { token: u.token });
  assert.equal(del.status, 200);
  await ask();
  assert.equal(google.calls.length, hot + 1, 'after a delete the server\'s own key is used with a token of its own');
});

// ---------- M10, M11, M12 ----------

test('vault M10: the Save anyway proof is compared with safeEqual', () => {
  assert.match(SRC('settings.js'), /safeEqual\(row\.fail_hash, /);
  assert.ok(!/row\.fail_hash ===/.test(SRC('settings.js')));
});

test('vault M11: the cache does not depend on the identity of the D1 binding object: two env objects over one database share and invalidate together', async () => {
  const { env } = setup({ CF_API_TOKEN: 'server-token-0123456789abcdef' });
  let reads = 0;
  const wrap = () => ({ prepare: (sql) => { if (/FROM vault/.test(sql)) reads++; return env.DB.prepare(sql); }, batch: (x) => env.DB.batch(x), raw: env.DB.raw });
  const e1 = { ...env, DB: wrap() };
  const e2 = { ...env, DB: wrap() };
  vault.invalidate(e1);
  assert.equal(await vault.getSecret(e1, 'CF_API_TOKEN'), 'server-token-0123456789abcdef');
  assert.equal(await vault.getSecret(e2, 'CF_API_TOKEN'), 'server-token-0123456789abcdef');
  assert.equal(reads, 1, 'the second wrapper used the first one\'s read');
  await vault.putSecret(e2, 'CF_API_TOKEN', canary('CF_API_TOKEN'), TAIL, { by: null });
  assert.equal(await vault.getSecret(e1, 'CF_API_TOKEN'), canary('CF_API_TOKEN'), 'a write through one is seen through the other at once');
  // another database (another test env) is another cache
  const other = setup({ CF_API_TOKEN: 'other-server-token-0123456789' });
  assert.equal(await vault.getSecret(other.env, 'CF_API_TOKEN'), 'other-server-token-0123456789');
});

test('vault M12: the hint shows the last 4 characters only for a token of 24 characters or more', () => {
  const n = (len) => vault.normalizeSecret('CF_API_TOKEN', 'k'.repeat(len - 4) + 'AB12');
  assert.deepEqual([n(16).ok, n(16).hint], [true, '']);
  assert.equal(n(23).hint, '');
  assert.equal(n(24).hint, 'AB12');
  assert.equal(n(40).hint, 'AB12');
  assert.equal(vault.normalizeSecret('GOOGLE_SA_KEY', SA_FILE).hint, '');
});
