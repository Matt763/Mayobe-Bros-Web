// CMS Worker: the keys and settings of the AI tools in the key vault (Settings > Connections): the keys of Claude (Anthropic),
// OpenAI and Gemini (Google), the Red List key, which model each writer uses and who may use the tools. The names, their rules,
// the test of each key before it is saved, the readers (aiSetting, the Red List check) and migration 0025. The AI routes
// themselves are not here. Only fakes: a stray real fetch fails the test, and every key below is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { wrapD1 } from '../lib/d1-shim.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret, totpCode } from '../../cms-worker/src/crypto.js';
import * as vault from '../../cms-worker/src/vault.js';
import { testSecret, AI_KEY_CHECKS, AI_KEY_CHECKED, IUCN_TEST_SPECIES } from '../../cms-worker/src/vault-check.js';
import { failureText } from '../../cms-worker/src/stats/cron.js';

// no test may reach a real service; what was asked of the real fetch is kept for the one test that is about it
const realFetch = globalThis.fetch;
const strays = [];
globalThis.fetch = async (url, init) => { strays.push({ url: String(url), init }); throw new Error(`a real network call was made: ${String(url)}`); };
test.after(() => { globalThis.fetch = realFetch; });

const KEY = Buffer.alloc(32, 7).toString('base64url');
const AI_KEYS = ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY'];
const NEW_SECRETS = [...AI_KEYS, 'IUCN_API_TOKEN'];
const NEW_PLAINS = ['AI_CLAUDE_MODEL', 'AI_OPENAI_MODEL', 'AI_IMAGE_MODEL', 'AI_ACCESS'];
const OLD_PLAINS = ['CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM'];
const DEFAULTS = { AI_CLAUDE_MODEL: 'claude-opus-5-6', AI_OPENAI_MODEL: 'gpt-6.2-sol', AI_IMAGE_MODEL: 'gemini-nano-banana-3', AI_ACCESS: 'team' };
const NOTE = 'Credit is not checked here: the first use shows it';
// a made-up, recognisable value per name (never a real key): looked for in every answer, address, audit row, email and table
const canary = (name, n = 1) => `CANARY-${name.toLowerCase().replaceAll('_', '-')}-${n}-9f3k2m7x4p1q8-zX9Q`;
const TAIL = 'zX9Q';

// ---------- fakes ----------

const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// env.AI_FETCH: the one way out for Anthropic, OpenAI and Gemini. `answer(url, init)` decides (it may throw, or never answer).
function makeAi(answer = () => reply(200, { data: [] })) {
  const ai = { calls: [], answer, fetch: async (url, init = {}) => { ai.calls.push({ url, init }); return ai.answer(String(url), init); } };
  return ai;
}
// env.IUCN: the Red List. It knows the lion.
const LION = { taxon: { sis_id: 15951, scientific_name: 'Panthera leo' }, assessments: [{ year_published: '2023', latest: true, url: 'https://www.iucnredlist.org/species/15951/231696234', red_list_category_code: 'VU', scopes: [{ code: '1' }] }] };
function makeRedList(answer = () => reply(200, LION)) {
  const list = { asked: [], answer, fetch: async (url, init = {}) => { list.asked.push({ url: String(url), init }); return list.answer(String(url), init); } };
  return list;
}

function setup(over = {}) {
  const ai = makeAi();
  const redList = makeRedList();
  const env = makeEnv({ AI_FETCH: ai.fetch, IUCN: redList, ...over });
  return { env, ai, redList, mail: env.MAILBOX };
}

// A user with setup finished and an authenticator on (its secret kept, so a test can make OTPs).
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
// One call; the screen's own budgets (30 calls, 5 tests in 10 minutes) are cleared first, they are not what this file is about.
async function api(env, method, path, opts) {
  await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:vault%'").run();
  const r = await call(env, method, path, opts);
  wire.push(JSON.stringify(r.json), JSON.stringify([...r.headers]));
  return r;
}
async function stepUp(env, u) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  const r = await api(env, 'POST', '/v1/settings/step-up', { token: u.token, body: { otp: await totpCode(u.secret, Date.now() / 1000) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
const S = (name, tail = '') => `/v1/settings/secrets/${name}${tail}`;
const P = (name) => `/v1/settings/plain/${name}`;
const put = (env, u, name, value, mode) => api(env, 'PUT', S(name), { token: u.token, body: { value, ...(mode ? { test: mode } : {}) } });
const entry = (answer, name) => [...answer.secrets, ...answer.settings].find((e) => e.name === name);
const rowOf = (env, name) => env.DB.prepare('SELECT * FROM vault WHERE name = ?').bind(name).first();
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);
const notices = (mail) => mail.sent.filter((m) => m.subject === 'A connection key was changed in Mayobe Bros Admin');
const asText = (v) => JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? String(x) : x instanceof Uint8Array ? Buffer.from(x).toString('latin1') : x));
async function dumpDb(env) {
  const tables = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all()).results.map((t) => t.name);
  const out = {};
  for (const t of tables) out[t] = (await env.DB.prepare(`SELECT * FROM ${t}`).all()).results;
  return out;
}

// ---------- the names ----------

test('AI vault: the eight new names are in the closed lists after the old ones, each with its label and nothing in the root of trust', () => {
  assert.deepEqual(vault.SECRET_NAMES.slice(-4), NEW_SECRETS);
  assert.deepEqual(vault.PLAIN_NAMES.slice(-4), NEW_PLAINS);
  assert.deepEqual(vault.PLAIN_NAMES.slice(0, 4), OLD_PLAINS, 'the settings that were there keep their place');
  assert.equal(vault.SECRET_NAMES.length, 11);
  assert.ok(Object.isFrozen(vault.SECRET_NAMES) && Object.isFrozen(vault.PLAIN_NAMES));
  assert.deepEqual(Object.fromEntries([...NEW_SECRETS, ...NEW_PLAINS].map((n) => [n, vault.LABELS[n]])), {
    ANTHROPIC_API_KEY: 'Claude key (Anthropic)',
    OPENAI_API_KEY: 'OpenAI key',
    GEMINI_API_KEY: 'Gemini key (Google)',
    IUCN_API_TOKEN: 'IUCN Red List key',
    AI_CLAUDE_MODEL: 'Claude model',
    AI_OPENAI_MODEL: 'OpenAI model',
    AI_IMAGE_MODEL: 'Gemini picture model',
    AI_ACCESS: 'Who can use the AI tools',
  });
  for (const n of [...vault.SECRET_NAMES, ...vault.PLAIN_NAMES]) assert.ok(vault.LABELS[n], `${n} has a label`);
  for (const n of NEW_SECRETS) assert.deepEqual([vault.kindOf(n), vault.MAX_LEN[n]], ['secret', 512], n);
  for (const n of NEW_PLAINS) assert.equal(vault.kindOf(n), 'plain', n);
  for (const n of [...NEW_SECRETS, ...NEW_PLAINS]) assert.ok(!vault.NEVER.includes(n));
  assert.deepEqual(Object.keys(vault.MAX_LEN).sort(), [...vault.SECRET_NAMES].sort(), 'every secret has a longest length, and nothing else has');
});

// ---------- the rules of a value ----------

test('AI vault rules: each new key is one line of 16 to 512 printable characters with no space; nothing is echoed back', () => {
  const real = { ANTHROPIC_API_KEY: 'sk-ant-api03-made-up-0000-not-a-real-key_AbCd', OPENAI_API_KEY: 'sk-proj-made-up-0000-not-a-real-key-EfGh', GEMINI_API_KEY: 'AIzaSy-made-up-0000-not-a-real-key_IjKl', IUCN_API_TOKEN: 'madeUp0000notARealRedListTokenMnOp' };
  for (const name of NEW_SECRETS) {
    const ok = vault.normalizeSecret(name, `  ${real[name]}\n`);
    assert.deepEqual(ok, { ok: true, value: real[name], hint: real[name].slice(-4) }, name);
    assert.deepEqual([vault.normalizeSecret(name, 'k'.repeat(16)).ok, vault.normalizeSecret(name, 'k'.repeat(16)).hint], [true, ''], `${name}: 16 is long enough, and too short for a hint`);
    assert.equal(vault.normalizeSecret(name, 'k'.repeat(512)).ok, true, `${name}: 512 is the cap`);
    const cases = [
      ['k'.repeat(15), 'value_short'], ['k'.repeat(513), 'value_long'], [`${canary(name)} with a space`, 'value_spaces'], [`${canary(name)}\tx`, 'value_spaces'],
      [`${canary(name)}\nsecond-line`, 'value_spaces'], [`${canary(name)}\u00e9`, 'value_characters'], [`${canary(name)}\u200Bzero`, 'value_characters'],
      [`${canary(name)}\u202Ereversed`, 'value_characters'], ['', 'value_required'], ['   ', 'value_required'],
    ];
    for (const [raw, error] of cases) {
      const r = vault.normalizeSecret(name, raw);
      assert.deepEqual([r.ok, r.error], [false, error], `${name} ${JSON.stringify(raw).slice(0, 60)}`);
      assert.ok(!JSON.stringify(r).includes('CANARY'), 'the answer never holds the value');
    }
    for (const bad of [undefined, null, 5, {}, ['x'.repeat(20)]]) assert.equal(vault.normalizeSecret(name, bad).ok, false);
  }
});

test('AI vault rules: the Claude model is one of four and no other; the lists and the defaults are frozen and are what was agreed', () => {
  assert.deepEqual([...vault.AI_CLAUDE_MODELS], ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']);
  assert.deepEqual([...vault.AI_ACCESS_VALUES], ['owner', 'admins', 'team']);
  assert.deepEqual({ ...vault.AI_DEFAULTS }, DEFAULTS);
  assert.ok(Object.isFrozen(vault.AI_CLAUDE_MODELS) && Object.isFrozen(vault.AI_ACCESS_VALUES) && Object.isFrozen(vault.AI_DEFAULTS));
  const n = (name, v) => vault.normalizePlain(name, v);
  for (const m of vault.AI_CLAUDE_MODELS) assert.deepEqual(n('AI_CLAUDE_MODEL', m), { ok: true, value: m });
  assert.deepEqual(n('AI_CLAUDE_MODEL', '  claude-sonnet-5-6\n'), { ok: true, value: 'claude-sonnet-5-6' }, 'trimmed');
  for (const bad of ['claude-opus-5', 'claude-opus-5-6-latest', 'Claude-Opus-5-6', 'claude opus 5 6', 'opus', 'gpt-6.2-sol', 'claude-opus-5-6,claude-haiku-5-5', 'x']) {
    assert.deepEqual([n('AI_CLAUDE_MODEL', bad).ok, n('AI_CLAUDE_MODEL', bad).error], [false, 'bad_setting'], bad);
  }
  assert.equal(n('AI_CLAUDE_MODEL', '').error, 'value_required');
  for (const bad of [5, null, undefined, ['claude-opus-5-6']]) assert.equal(n('AI_CLAUDE_MODEL', bad).ok, false);
  // every default is a value its own setting accepts
  for (const [name, value] of Object.entries(DEFAULTS)) assert.deepEqual(n(name, value), { ok: true, value }, name);
});

test('AI vault rules: the OpenAI and Gemini model names are lower-case letters, digits, dots and hyphens; who may use the tools is one of three', () => {
  const n = (name, v) => vault.normalizePlain(name, v);
  for (const good of ['gpt-6.2-sol', 'o5', 'gpt-6', '4o-mini', `a${'b'.repeat(60)}`]) assert.deepEqual(n('AI_OPENAI_MODEL', good), { ok: true, value: good }, good);
  for (const bad of ['GPT-6', 'a', 'gpt 6', '-gpt-6', '.gpt', 'gpt_6', 'gpt/6', 'models/gpt-6', 'gpt-6?x=1', `a${'b'.repeat(61)}`, 'gpt-6\u200b', 'gpté']) {
    assert.deepEqual([n('AI_OPENAI_MODEL', bad).ok, n('AI_OPENAI_MODEL', bad).error], [false, 'bad_setting'], bad);
  }
  for (const good of ['gemini-nano-banana-3', 'imagen-5.0', 'g2', `a${'b'.repeat(80)}`]) assert.deepEqual(n('AI_IMAGE_MODEL', good), { ok: true, value: good }, good);
  for (const bad of ['Gemini-Nano', 'g', 'gemini nano', '-gemini', 'models/gemini-3', 'gemini:generate', `a${'b'.repeat(81)}`]) {
    assert.deepEqual([n('AI_IMAGE_MODEL', bad).ok, n('AI_IMAGE_MODEL', bad).error], [false, 'bad_setting'], bad);
  }
  for (const good of ['owner', 'admins', 'team']) assert.deepEqual(n('AI_ACCESS', good), { ok: true, value: good });
  for (const bad of ['everyone', 'Owner', 'admin', 'publisher', 'owner,team', 'all', '*']) assert.deepEqual([n('AI_ACCESS', bad).ok, n('AI_ACCESS', bad).error], [false, 'bad_setting'], bad);
  // a secret name is not a setting, and a setting is not a secret
  assert.equal(n('ANTHROPIC_API_KEY', 'claude-opus-5-6').ok, false);
  assert.equal(vault.normalizeSecret('AI_CLAUDE_MODEL', 'claude-opus-5-6-and-more').ok, false);
});

// ---------- aiSetting: the saved one, else the Worker's own when it is valid, else the default ----------

test('AI vault aiSetting: nothing anywhere gives the default; a valid value of the Worker wins over it; a placeholder does not', async () => {
  const { env } = setup();
  for (const [name, value] of Object.entries(DEFAULTS)) assert.equal(await vault.aiSetting(env, name), value, name);
  const own = setup({ AI_CLAUDE_MODEL: ' claude-haiku-5-5 ', AI_OPENAI_MODEL: 'gpt-6-mini', AI_IMAGE_MODEL: 'imagen-5.0', AI_ACCESS: 'owner' });
  assert.deepEqual(await Promise.all(NEW_PLAINS.map((n) => vault.aiSetting(own.env, n))), ['claude-haiku-5-5', 'gpt-6-mini', 'imagen-5.0', 'owner']);
  // a value that is there but is not one: a placeholder, a model that is not on the list, the wrong type, an empty text
  const odd = setup({ AI_CLAUDE_MODEL: 'FILL-IN-THE-MODEL', AI_OPENAI_MODEL: 'FILL-IN-OPENAI-MODEL', AI_IMAGE_MODEL: '', AI_ACCESS: 'everyone' });
  assert.deepEqual(await Promise.all(NEW_PLAINS.map((n) => vault.aiSetting(odd.env, n))), Object.values(DEFAULTS));
  const typed = setup({ AI_CLAUDE_MODEL: 5, AI_ACCESS: ['owner'], AI_OPENAI_MODEL: null, AI_IMAGE_MODEL: { model: 'x' } });
  assert.deepEqual(await Promise.all(NEW_PLAINS.map((n) => vault.aiSetting(typed.env, n))), Object.values(DEFAULTS));
});

test('AI vault aiSetting: the value saved in the app wins over the Worker\'s; removing it goes back to the Worker\'s, then to the default', async () => {
  const { env } = setup({ AI_CLAUDE_MODEL: 'claude-haiku-5-5', AI_ACCESS: 'admins' });
  await vault.putPlain(env, 'AI_CLAUDE_MODEL', 'claude-fable-5-2', { by: null });
  await vault.putPlain(env, 'AI_ACCESS', 'owner', { by: null });
  await vault.putPlain(env, 'AI_OPENAI_MODEL', 'gpt-6-mini', { by: null });
  assert.deepEqual(await Promise.all(NEW_PLAINS.map((n) => vault.aiSetting(env, n))), ['claude-fable-5-2', 'gpt-6-mini', DEFAULTS.AI_IMAGE_MODEL, 'owner']);
  assert.equal(await vault.deletePlain(env, 'AI_CLAUDE_MODEL'), true);
  assert.equal(await vault.deletePlain(env, 'AI_ACCESS'), true);
  assert.equal(await vault.deletePlain(env, 'AI_OPENAI_MODEL'), true);
  assert.deepEqual(await Promise.all(NEW_PLAINS.map((n) => vault.aiSetting(env, n))), ['claude-haiku-5-5', DEFAULTS.AI_OPENAI_MODEL, DEFAULTS.AI_IMAGE_MODEL, 'admins']);
  // a saved value shows in another isolate within the 30 seconds of the cache, and at once in this one (the same cache as the keys)
  await vault.putPlain(env, 'AI_ACCESS', 'team', { by: null });
  assert.equal(await vault.aiSetting(env, 'AI_ACCESS'), 'team');
  // only the four AI settings are read this way
  for (const name of ['MAIL_FROM', 'CF_ACCOUNT_ID', 'ANTHROPIC_API_KEY', 'PEPPER', 'AI_NOTHING', 'toString', '__proto__']) await assert.rejects(vault.aiSetting(env, name), /unknown_setting/, name);
});

test('AI vault aiSetting: a vault that cannot be read (no table yet, no database) is the same as an empty one', async () => {
  const { env } = setup({ AI_ACCESS: 'owner' });
  await vault.putPlain(env, 'AI_ACCESS', 'team', { by: null });
  env.DB.raw.exec('DROP TABLE app_settings');
  vault.invalidate(env);
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await vault.aiSetting(env, 'AI_ACCESS'), 'owner', 'the Worker\'s own value');
    assert.equal(await vault.aiSetting(env, 'AI_CLAUDE_MODEL'), DEFAULTS.AI_CLAUDE_MODEL, 'the default');
  } finally {
    console.warn = realWarn;
  }
  assert.equal(await vault.aiSetting({ AI_ACCESS: 'admins' }, 'AI_ACCESS'), 'admins', 'no database at all');
  assert.equal(await vault.aiSetting({}, 'AI_IMAGE_MODEL'), DEFAULTS.AI_IMAGE_MODEL);
  assert.equal(await vault.aiSetting(undefined, 'AI_OPENAI_MODEL'), DEFAULTS.AI_OPENAI_MODEL);
});

// ---------- what the screen is told ----------

const PLAIN_KEYS = ['name', 'kind', 'set', 'source', 'value', 'updatedBy', 'updatedAt'];
const SECRET_KEYS = ['name', 'kind', 'set', 'source', 'hint', 'updatedBy', 'updatedAt', 'canRestore', 'forced', 'unreadable'];

test('AI vault list: an AI setting that nobody set is reported as not set, with its default beside it; the old settings have no such field', async () => {
  const { env } = setup();
  const l = await vault.listConnections(env);
  assert.deepEqual(l.secrets.map((s) => s.name), [...vault.SECRET_NAMES]);
  assert.deepEqual(l.settings.map((s) => s.name), [...vault.PLAIN_NAMES]);
  for (const name of NEW_PLAINS) {
    const row = l.settings.find((s) => s.name === name);
    assert.deepEqual(row, { name, kind: 'plain', set: false, source: 'none', value: '', updatedBy: null, updatedAt: null, default: DEFAULTS[name] }, name);
    assert.deepEqual(Object.keys(row), [...PLAIN_KEYS, 'default'], 'the fields that were there, in their order, then the default');
  }
  for (const name of OLD_PLAINS) {
    const row = l.settings.find((s) => s.name === name);
    assert.deepEqual(Object.keys(row), PLAIN_KEYS, `${name} is told as it always was`);
    assert.ok(!('default' in row));
  }
  for (const name of NEW_SECRETS) {
    assert.deepEqual(l.secrets.find((s) => s.name === name), { name, kind: 'secret', set: false, source: 'none', hint: '', updatedBy: null, updatedAt: null, canRestore: false, forced: false, unreadable: false }, name);
  }
  for (const s of l.secrets) assert.deepEqual(Object.keys(s), SECRET_KEYS, `${s.name}: a key has no default`);
  assert.deepEqual(Object.keys(l), ['secrets', 'settings', 'kept', 'vaultReadable']);
});

test('AI vault list: the value in use is shown where it comes from: the Worker\'s when it is valid, the app\'s when one is saved', async () => {
  const { env } = setup({ AI_CLAUDE_MODEL: ' claude-sonnet-5-6 ', AI_ACCESS: 'everyone', AI_OPENAI_MODEL: 'FILL-IN', GEMINI_API_KEY: 'worker-own-gemini-key-0123456789', IUCN_API_TOKEN: '   ' });
  const u = await makeOwner(env);
  let l = await vault.listConnections(env);
  const row = (name) => [...l.secrets, ...l.settings].find((s) => s.name === name);
  assert.deepEqual(row('AI_CLAUDE_MODEL'), { name: 'AI_CLAUDE_MODEL', kind: 'plain', set: true, source: 'cloudflare', value: 'claude-sonnet-5-6', updatedBy: null, updatedAt: null, default: 'claude-opus-5-6' });
  // a Worker value that is not one is "not set": the default is what is in use, exactly as aiSetting answers
  assert.deepEqual(row('AI_ACCESS'), { name: 'AI_ACCESS', kind: 'plain', set: false, source: 'none', value: '', updatedBy: null, updatedAt: null, default: 'team' });
  assert.deepEqual(row('AI_OPENAI_MODEL'), { name: 'AI_OPENAI_MODEL', kind: 'plain', set: false, source: 'none', value: '', updatedBy: null, updatedAt: null, default: 'gpt-6.2-sol' });
  assert.deepEqual([row('GEMINI_API_KEY').set, row('GEMINI_API_KEY').source, row('GEMINI_API_KEY').hint], [true, 'cloudflare', ''], 'a key of the Worker shows no hint');
  assert.deepEqual([row('IUCN_API_TOKEN').set, row('IUCN_API_TOKEN').source], [false, 'none'], 'blank is not set');
  assert.ok(!JSON.stringify(l).includes('worker-own-gemini-key'), 'the Worker\'s own key is not shown');
  // in every state the value in use is `value` when it is set, else `default`: the same answer aiSetting gives
  for (const name of NEW_PLAINS) assert.equal(row(name).set ? row(name).value : row(name).default, await vault.aiSetting(env, name), name);
  const before = Date.now();
  await vault.putPlain(env, 'AI_ACCESS', 'owner', { by: u.id });
  await vault.putPlain(env, 'AI_CLAUDE_MODEL', 'claude-fable-5-2', { by: u.id });
  l = await vault.listConnections(env);
  for (const [name, value] of [['AI_ACCESS', 'owner'], ['AI_CLAUDE_MODEL', 'claude-fable-5-2']]) {
    const r = row(name);
    assert.ok(r.updatedAt >= before && r.updatedAt <= Date.now(), name);
    assert.deepEqual(r, { name, kind: 'plain', set: true, source: 'vault', value, updatedBy: 'Mclean Mbaga', updatedAt: r.updatedAt, default: DEFAULTS[name] });
  }
  for (const name of NEW_PLAINS) assert.equal(row(name).set ? row(name).value : row(name).default, await vault.aiSetting(env, name), name);
});

// ---------- the test of each AI key before it is saved ----------

// what must be sent, written out here on purpose (not read from the Worker's own table)
const SENT = {
  ANTHROPIC_API_KEY: { url: 'https://api.anthropic.com/v1/models?limit=1', headers: (v) => ({ 'x-api-key': v, 'anthropic-version': '2026-10-21' }), who: 'Anthropic', refused: [401, 403], key: 'Anthropic refused this key. Check that it is the right key and that it is still active.' },
  OPENAI_API_KEY: { url: 'https://api.openai.com/v1/models', headers: (v) => ({ Authorization: `Bearer ${v}` }), who: 'OpenAI', refused: [401, 403], key: 'OpenAI refused this key. Check that it is the right key and that it is still active.' },
  GEMINI_API_KEY: { url: 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', headers: (v) => ({ 'x-goog-api-key': v }), who: 'Google', refused: [400, 401, 403], key: 'Google refused this key. Check that it is a Gemini API key and that it is still active.' },
};
const busy = (who) => `${who} says too many requests were made. Try again in a minute.`;
const down = (who) => `${who} could not be reached. Try again in a minute.`;

for (const name of AI_KEYS) {
  const want = SENT[name];

  test(`AI key test ${name}: one free GET with the key in a header and never in the address; 200 means the key is active`, async () => {
    const { env, ai } = setup();
    const value = canary(name);
    const t = await testSecret(env, name, value);
    assert.deepEqual(t, { passed: true, checked: ['The key is active', NOTE] });
    assert.equal(ai.calls.length, 1, 'one request and no more');
    const [{ url, init }] = ai.calls;
    assert.equal(url, want.url);
    assert.equal(init.method, 'GET');
    assert.deepEqual(init.headers, want.headers(value), 'exactly these headers');
    assert.ok(Object.values(init.headers).some((h) => h.includes(value)), 'the key travels in a header');
    assert.ok(!url.includes(value) && !url.includes('CANARY') && !/[?&]key=/.test(url), 'never in the address');
    assert.equal(init.body, undefined, 'a read: nothing is sent with it');
    assert.equal(init.redirect, 'manual', 'a redirect is never followed');
    assert.ok(init.signal instanceof AbortSignal, 'the request can be cut off');
    assert.deepEqual(Object.keys(init).sort(), ['headers', 'method', 'redirect', 'signal']);
    assert.equal(strays.length, 0, 'the real fetch was not used');
  });

  test(`AI key test ${name}: a refusal is "key", too many requests is "limit", anything else is "connection"; the answer's body is never repeated`, async () => {
    const value = canary(name, 2);
    const echo = { error: { message: `Incorrect API key provided: ${value}`, type: 'invalid_request_error' } }; // a service that repeats the key
    const ask = async (answer, over = {}) => {
      const { env, ai } = setup(over);
      ai.answer = answer;
      const t = await testSecret(env, name, value);
      assert.equal(ai.calls.length, 1);
      assert.ok(!JSON.stringify(t).includes('CANARY'), 'the value is never in the answer');
      return t;
    };
    for (const status of want.refused) assert.deepEqual(await ask(() => reply(status, echo)), { passed: false, part: 'key', message: want.key }, String(status));
    assert.deepEqual(await ask(() => reply(429, echo)), { passed: false, part: 'limit', message: busy(want.who) });
    const cannot = { passed: false, part: 'connection', message: down(want.who) };
    for (const status of [500, 502, 503, 404, 418, 204, 201].concat(want.refused.includes(400) ? [] : [400])) assert.deepEqual(await ask(() => reply(status, echo)), cannot, String(status));
    assert.deepEqual(await ask(() => new Response('', { status: 302, headers: { location: 'https://evil.example.com/' } })), cannot, 'a redirect');
    assert.deepEqual(await ask(() => { throw new TypeError(`fetch failed for ${value}`); }), cannot, 'a network failure');
    assert.deepEqual(await ask(() => Promise.reject(new Error('socket hang up'))), cannot, 'a rejected request');
    // no answer in time: the same clock as every other key test (10 s; a test may shorten it)
    const started = Date.now();
    assert.deepEqual(await ask(() => new Promise(() => {}), { CF_TIMEOUT_MS: 40 }), cannot, 'a timeout');
    assert.ok(Date.now() - started < 5000, 'cut off by the clock');
    // a 200 whose body is not what was expected is still only a status to this test: nothing of it is read into the answer
    assert.deepEqual(await ask(() => reply(200, `<html>${value}</html>`)), { passed: true, checked: ['The key is active', NOTE] });
    assert.equal(strays.length, 0);
  });
}

test('AI key test: the Worker\'s own table sends what was agreed, and the three AI keys share ONE way out (env.AI_FETCH, else the real fetch)', async () => {
  assert.deepEqual(Object.keys(AI_KEY_CHECKS), AI_KEYS);
  for (const name of AI_KEYS) {
    assert.equal(AI_KEY_CHECKS[name].url, SENT[name].url);
    assert.deepEqual(AI_KEY_CHECKS[name].headers('abc'), SENT[name].headers('abc'));
    assert.deepEqual(AI_KEY_CHECKS[name].refused, SENT[name].refused);
    assert.ok(new URL(AI_KEY_CHECKS[name].url).protocol === 'https:');
  }
  assert.deepEqual([...AI_KEY_CHECKED], ['The key is active', NOTE]);
  // without env.AI_FETCH (or with something that is not a function) the real fetch is what is asked: here the stand-in that refuses
  for (const AI_FETCH of [undefined, null, 'https://proxy.example.com', { fetch: async () => reply(200, {}) }]) {
    strays.length = 0;
    const { env } = setup({ AI_FETCH });
    for (const name of AI_KEYS) {
      assert.deepEqual(await testSecret(env, name, canary(name, 3)), { passed: false, part: 'connection', message: down(SENT[name].who) }, `${name} ${typeof AI_FETCH}`);
    }
    assert.deepEqual(strays.map((s) => s.url), AI_KEYS.map((n) => SENT[n].url));
    assert.ok(strays.every((s) => s.init.method === 'GET' && s.init.redirect === 'manual'));
  }
  strays.length = 0;
  // the other services are not behind AI_FETCH, and AI_FETCH is not asked for them
  const { env, ai, redList } = setup();
  await testSecret(env, 'IUCN_API_TOKEN', canary('IUCN_API_TOKEN'));
  assert.deepEqual([ai.calls.length, redList.asked.length], [0, 1]);
});

// ---------- the test of the Red List key ----------

test('Red List key test: one lookup of the lion, the editor\'s own question, with the new key in the Authorization header', async () => {
  const { env, redList, ai } = setup({ IUCN_API_TOKEN: 'the-worker-own-token-0123456789' });
  const value = canary('IUCN_API_TOKEN');
  assert.equal(IUCN_TEST_SPECIES, 'Panthera leo');
  assert.deepEqual(await testSecret(env, 'IUCN_API_TOKEN', value), { passed: true, checked: ['The Red List accepted the key'] });
  assert.equal(redList.asked.length, 1);
  const [{ url, init }] = redList.asked;
  assert.equal(url, 'https://api.iucnredlist.org/api/v4/taxa/scientific_name?genus_name=Panthera&species_name=leo');
  assert.equal(init.method, 'GET');
  assert.equal(init.headers.Authorization, `Bearer ${value}`, 'the NEW key, not the one in use');
  assert.equal(init.redirect, 'manual');
  assert.ok(init.signal instanceof AbortSignal);
  assert.ok(!url.includes('CANARY'));
  assert.equal(ai.calls.length, 0);
  assert.equal(strays.length, 0);
});

test('Red List key test: a refused key is final, everything else is "could not be reached"; the answer\'s body is never repeated', async () => {
  const value = canary('IUCN_API_TOKEN', 2);
  const ask = async (answer) => {
    const { env, redList } = setup();
    redList.answer = answer;
    const t = await testSecret(env, 'IUCN_API_TOKEN', value);
    assert.equal(redList.asked.length, 1);
    assert.ok(!JSON.stringify(t).includes('CANARY'));
    return t;
  };
  const refused = { passed: false, part: 'key', message: 'The Red List refused this key.' };
  const cannot = { passed: false, part: 'connection', message: 'The Red List could not be reached. Try again in a minute.' };
  assert.deepEqual(await ask(() => reply(401, { error: `Token ${value} is not valid` })), refused);
  assert.deepEqual(await ask(() => reply(403, { error: 'Forbidden' })), refused);
  assert.deepEqual(await ask(() => reply(429, { error: 'Slow down' })), { passed: false, part: 'limit', message: 'The Red List says too many requests were made. Try again in a minute.' });
  for (const a of [
    () => reply(500, 'Internal error'), () => reply(404, { error: 'Not found' }), () => reply(200, '<html>not json</html>'), () => reply(200, []),
    () => reply(200, { message: 'Token not valid!' }), () => reply(200, { taxon: null, assessments: [] }), () => reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: 'x' }),
    () => new Response('', { status: 302, headers: { location: 'https://evil.example.com/' } }), () => { throw new Error(`network down ${value}`); },
  ]) assert.deepEqual(await ask(a), cannot);
  // a species the Red List knows and has not assessed is still its own answer
  assert.equal((await ask(() => reply(200, { taxon: { scientific_name: 'Panthera leo' }, assessments: [] }))).passed, true);
});

test('AI vault words: no sentence the owner reads says "code", "Sorry", "Please" or has an exclamation mark, and none can hold a value', async () => {
  const said = new Set([...AI_KEY_CHECKED, 'The Red List accepted the key', ...[...NEW_SECRETS, ...NEW_PLAINS].map((n) => vault.LABELS[n])]);
  for (const c of Object.values(AI_KEY_CHECKS)) for (const k of ['key', 'busy', 'down']) said.add(c[k]);
  for (const status of [401, 429, 500]) {
    const { env, redList } = setup();
    redList.answer = () => reply(status, {});
    said.add((await testSecret(env, 'IUCN_API_TOKEN', canary('IUCN_API_TOKEN'))).message);
  }
  assert.equal(said.size, 3 + 8 + 9 + 3);
  for (const s of said) {
    assert.equal(typeof s, 'string');
    assert.ok(!/code|sorry|please|!/i.test(s), s);
    assert.ok(s.length >= 10 && s.length <= 120 && !/\$\{|undefined|null|\[object/.test(s), s);
  }
});

// ---------- the routes, end to end ----------

test('AI vault route: PUT /v1/settings/secrets/ANTHROPIC_API_KEY as the owner after a step-up tests, seals and saves; no answer, audit row or email holds the value', async () => {
  const { env, ai, mail } = setup();
  const u = await makeOwner(env);
  const value = canary('ANTHROPIC_API_KEY');
  // no fresh authenticator OTP yet: refused before anything is asked of Anthropic
  let r = await put(env, u, 'ANTHROPIC_API_KEY', value);
  assert.deepEqual([r.status, r.json.error], [403, 'step_up_required']);
  assert.equal(ai.calls.length, 0);
  await stepUp(env, u);
  r = await put(env, u, 'ANTHROPIC_API_KEY', value);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.test, { passed: true, checked: ['The key is active', NOTE] });
  const e = entry(r.json, 'ANTHROPIC_API_KEY');
  assert.ok(Math.abs(e.updatedAt - Date.now()) < 60_000);
  assert.deepEqual(e, { name: 'ANTHROPIC_API_KEY', kind: 'secret', set: true, source: 'vault', hint: TAIL, updatedBy: 'Mclean Mbaga', updatedAt: e.updatedAt, canRestore: false, forced: false, unreadable: false });
  assert.equal(r.json.maxLen.ANTHROPIC_API_KEY, 512);
  assert.deepEqual(NEW_SECRETS.map((n) => r.json.maxLen[n]), [512, 512, 512, 512]);
  assert.equal(entry(r.json, 'AI_CLAUDE_MODEL').default, 'claude-opus-5-6', 'the same answer carries the settings and their defaults');
  // tested with the new value, once, at Anthropic
  assert.deepEqual(ai.calls.map((c) => [c.url, c.init.method, c.init.headers['x-api-key']]), [['https://api.anthropic.com/v1/models?limit=1', 'GET', value]]);
  // sealed: the row holds no plain text, and the value comes back only to the jobs
  const row = await rowOf(env, 'ANTHROPIC_API_KEY');
  assert.deepEqual([row.version, row.hint, row.forced, row.updated_by], [1, TAIL, 0, u.id]);
  assert.ok(!asText(row).includes('CANARY'));
  assert.equal(await vault.getSecret(env, 'ANTHROPIC_API_KEY'), value);
  assert.equal((await vault.withVault(env)).ANTHROPIC_API_KEY, value);
  // the audit row: the name, who, not forced, the version; nothing else
  const rows = await audits(env, 'vault.put');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].actor_id, rows[0].target], [u.id, 'ANTHROPIC_API_KEY']);
  assert.deepEqual(JSON.parse(rows[0].detail_json), { by: 'Mclean Mbaga', forced: false, version: 1 });
  // the notice names the key in plain words
  const [n] = notices(mail);
  assert.equal(n.to, 'owner@example.com');
  assert.match(n.text, /Claude key \(Anthropic\)/);
  assert.equal(notices(mail).length, 1);
  // nowhere: answers, headers, audit, emails, every table but the sealed vault row
  const dump = await dumpDb(env);
  for (const [where, text] of [['an answer', asText(wire)], ['the audit', asText(dump.audit)], ['an email', asText(mail.sent)], ['a table', asText({ ...dump, vault: [] })], ['the vault row', asText(dump.vault)]]) {
    assert.ok(!text.includes(value) && !text.includes('CANARY-anthropic'), `the value is in ${where}`);
  }
  // the list read again holds it no more than the save's answer did
  const again = await api(env, 'GET', '/v1/settings/connections', { token: u.token });
  assert.equal(entry(again.json, 'ANTHROPIC_API_KEY').hint, TAIL);
  assert.ok(!JSON.stringify(again.json).includes('CANARY'));
});

test('AI vault route: a key the service refuses is not saved and cannot be forced; "too many requests" and "could not be reached" can be saved anyway', async () => {
  const { env, ai, mail } = setup();
  const u = await makeOwner(env);
  await stepUp(env, u);
  for (const name of AI_KEYS) {
    ai.answer = () => reply(name === 'GEMINI_API_KEY' ? 400 : 401, { error: { message: `bad key ${canary(name)}` } });
    let r = await put(env, u, name, canary(name));
    assert.equal(r.status, 422, name);
    assert.deepEqual(r.json, { error: 'test_failed', part: 'key', message: SENT[name].key, canSaveAnyway: false }, name);
    r = await put(env, u, name, canary(name), 'skip_after_fail');
    assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test'], `${name}: a refused key cannot be forced`);
    assert.equal(await rowOf(env, name), null);
    // too many requests: the service's own limit, so the same value may be saved anyway, and it is marked
    ai.answer = () => reply(429, {});
    r = await put(env, u, name, canary(name, 2));
    assert.deepEqual(r.json, { error: 'test_failed', part: 'limit', message: busy(SENT[name].who), canSaveAnyway: true }, name);
    r = await put(env, u, name, canary(name, 3), 'skip_after_fail');
    assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test'], 'only the value that failed');
    r = await put(env, u, name, canary(name, 2), 'skip_after_fail');
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual([entry(r.json, name).forced, r.json.test.forced, (await rowOf(env, name)).forced], [true, true, 1], name);
    // could not be reached: the stand-alone test says so and allows it, for that value
    ai.answer = () => { throw new TypeError('fetch failed'); };
    r = await api(env, 'POST', S(name, '/test'), { token: u.token, body: { value: canary(name, 4) } });
    assert.deepEqual([r.status, r.json.test], [200, { passed: false, part: 'connection', message: down(SENT[name].who), canSaveAnyway: true }], name);
    // a later refusal of that value takes the offer back
    ai.answer = () => reply(403, {});
    r = await api(env, 'POST', S(name, '/test'), { token: u.token, body: { value: canary(name, 4) } });
    assert.deepEqual([r.json.test.part, r.json.test.canSaveAnyway], ['key', false], name);
    r = await put(env, u, name, canary(name, 4), 'skip_after_fail');
    assert.deepEqual([r.status, r.json.error], [400, 'no_failed_test']);
    assert.equal(await vault.getSecret(env, name), canary(name, 2), 'the forced one is still what is in use');
  }
  assert.equal((await audits(env, 'vault.put')).length, 3, 'one audit row per save, none for a refused one');
  assert.ok((await audits(env, 'vault.put')).every((a) => JSON.parse(a.detail_json).forced === true));
  assert.equal(notices(mail).length, 3);
  for (const x of wire) assert.ok(!x.includes('CANARY'));
});

test('AI vault route: every new key goes the whole way (rules, test, save, test of the one in use, restore, remove), and the Red List key too', async () => {
  const { env, ai, redList, mail } = setup({ OPENAI_API_KEY: 'worker-own-openai-key-0123456789' });
  const u = await makeOwner(env);
  await stepUp(env, u);
  // the rules come before the test: nothing is asked of a service for a value that cannot be a key
  for (const name of NEW_SECRETS) {
    for (const [value, error] of [[`${canary(name)} with spaces`, 'value_spaces'], ['tiny', 'value_short'], ['k'.repeat(513), 'value_long'], [5, 'bad_value']]) {
      const r = await api(env, 'PUT', S(name), { token: u.token, body: { value } });
      assert.deepEqual([r.status, r.json.error], [400, error], `${name} ${error}`);
    }
  }
  assert.deepEqual([ai.calls.length, redList.asked.length], [0, 0]);
  // the key in use (the Worker's own) can be tested without typing it; nothing is saved
  let r = await api(env, 'POST', S('OPENAI_API_KEY', '/test'), { token: u.token });
  assert.deepEqual([r.status, r.json.test.passed], [200, true]);
  assert.equal(ai.calls.at(-1).init.headers.Authorization, 'Bearer worker-own-openai-key-0123456789');
  r = await api(env, 'POST', S('ANTHROPIC_API_KEY', '/test'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [400, 'not_set']);
  for (const name of NEW_SECRETS) {
    r = await put(env, u, name, canary(name, 1));
    assert.equal(r.status, 200, `${name} ${JSON.stringify(r.json)}`);
    assert.deepEqual([entry(r.json, name).source, entry(r.json, name).hint, entry(r.json, name).canRestore], ['vault', TAIL, false], name);
    r = await put(env, u, name, canary(name, 2));
    assert.equal(entry(r.json, name).canRestore, true, name);
    r = await api(env, 'POST', S(name, '/restore'), { token: u.token });
    assert.equal(r.status, 200, name);
    assert.equal(await vault.getSecret(env, name), canary(name, 1), `${name}: the earlier one is back`);
    r = await api(env, 'POST', S(name, '/test'), { token: u.token });
    assert.equal(r.json.test.passed, true, `${name}: the saved one is tested`);
    r = await api(env, 'DELETE', S(name), { token: u.token });
    assert.equal(r.status, 200, name);
    assert.equal(await rowOf(env, name), null);
  }
  assert.equal(await vault.getSecret(env, 'OPENAI_API_KEY'), 'worker-own-openai-key-0123456789', 'removed from the app: the Worker\'s own again');
  assert.equal(await vault.getSecret(env, 'GEMINI_API_KEY'), '');
  assert.deepEqual(redList.asked.map((a) => a.init.headers.Authorization), [1, 2, 1].map((n) => `Bearer ${canary('IUCN_API_TOKEN', n)}`));
  assert.deepEqual([(await audits(env, 'vault.put')).length, (await audits(env, 'vault.restore')).length, (await audits(env, 'vault.delete')).length], [8, 4, 4]);
  for (const label of ['Claude key (Anthropic)', 'OpenAI key', 'Gemini key (Google)', 'IUCN Red List key']) assert.ok(notices(mail).some((m) => m.text.includes(label)), label);
  // no key was ever part of an address
  for (const c of [...ai.calls.map((x) => x.url), ...redList.asked.map((x) => x.url)]) assert.ok(!c.includes('CANARY') && !c.includes('worker-own'), c);
  for (const x of wire) assert.ok(!x.includes('CANARY') && !x.includes('worker-own-openai'));
});

test('AI vault route: an admin and a publisher get 403 on every route of the new names, a visitor 401; nothing is asked, saved or sent', async () => {
  const { env, ai, redList, mail } = setup();
  const admin = await ready(env, 'admin@example.com', 'Ana Admin', 'admin');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  const sent = mail.calls.length;
  const routes = [];
  for (const name of NEW_SECRETS) routes.push(['PUT', S(name), { value: canary(name) }], ['POST', S(name, '/test'), { value: canary(name) }], ['POST', S(name, '/test')], ['DELETE', S(name)], ['POST', S(name, '/restore')]);
  for (const name of NEW_PLAINS) routes.push(['PUT', P(name), { value: DEFAULTS[name] }], ['DELETE', P(name)]);
  for (const [method, path, body] of routes) {
    const none = await api(env, method, path, { body });
    assert.deepEqual([none.status, none.json.error], [401, 'signed_out'], `${method} ${path} without a session`);
    for (const who of [admin, pub]) {
      const r = await api(env, method, path, { token: who.token, body });
      assert.deepEqual([r.status, r.json], [403, { error: 'forbidden' }], `${method} ${path} as ${who.email}`);
    }
  }
  const l = await api(env, 'GET', '/v1/settings/connections', { token: admin.token });
  assert.deepEqual([l.status, l.json], [403, { error: 'forbidden' }], 'not even the list');
  assert.deepEqual([ai.calls.length, redList.asked.length, mail.calls.length - sent], [0, 0, 0]);
  assert.equal((await env.DB.prepare('SELECT (SELECT COUNT(*) FROM vault) + (SELECT COUNT(*) FROM app_settings) AS n').first()).n, 0);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE action LIKE 'vault.%'").first()).n, 0);
});

test('AI vault route: the AI settings are changed and removed like the other settings; a value that is not one is refused; the default shows again', async () => {
  const { env, mail } = setup({ AI_OPENAI_MODEL: 'gpt-6-mini' });
  const u = await makeOwner(env);
  let r = await api(env, 'PUT', P('AI_CLAUDE_MODEL'), { token: u.token, body: { value: 'claude-sonnet-5-6' } });
  assert.deepEqual([r.status, r.json.error], [403, 'step_up_required']);
  await stepUp(env, u);
  const good = { AI_CLAUDE_MODEL: 'claude-sonnet-5-6', AI_OPENAI_MODEL: 'gpt-6.5', AI_IMAGE_MODEL: 'imagen-5.0', AI_ACCESS: 'admins' };
  for (const [name, value] of Object.entries(good)) {
    r = await api(env, 'PUT', P(name), { token: u.token, body: { value: ` ${value} ` } });
    assert.equal(r.status, 200, `${name} ${JSON.stringify(r.json)}`);
    const e = entry(r.json, name);
    assert.deepEqual(e, { name, kind: 'plain', set: true, source: 'vault', value, updatedBy: 'Mclean Mbaga', updatedAt: e.updatedAt, default: DEFAULTS[name] });
    assert.equal(await vault.aiSetting(env, name), value);
  }
  assert.deepEqual((await audits(env, 'vault.plain.put')).map((a) => a.target), NEW_PLAINS);
  for (const label of ['Claude model', 'OpenAI model', 'Gemini picture model', 'Who can use the AI tools']) assert.ok(notices(mail).some((m) => m.text.includes(label)), label);
  for (const [name, value] of [['AI_CLAUDE_MODEL', 'claude-opus-4'], ['AI_CLAUDE_MODEL', 'gpt-6.2-sol'], ['AI_OPENAI_MODEL', 'GPT 6'], ['AI_IMAGE_MODEL', 'x'], ['AI_ACCESS', 'everyone'], ['AI_ACCESS', '']]) {
    r = await api(env, 'PUT', P(name), { token: u.token, body: { value } });
    assert.deepEqual([r.status, r.json.error, r.json.message], value ? [400, 'bad_setting', 'That is not a valid value for this setting.'] : [400, 'value_required', 'Enter the key.'], `${name} ${value}`);
  }
  assert.equal(await vault.aiSetting(env, 'AI_ACCESS'), 'admins', 'a refused value changes nothing');
  // a key name on the settings route, and a setting on the keys route
  r = await api(env, 'PUT', P('ANTHROPIC_API_KEY'), { token: u.token, body: { value: 'claude-opus-5-6' } });
  assert.deepEqual([r.status, r.json.error], [400, 'unknown_name']);
  r = await api(env, 'PUT', S('AI_ACCESS'), { token: u.token, body: { value: 'owner-owner-owner-owner' } });
  assert.deepEqual([r.status, r.json.error], [400, 'unknown_name']);
  // removed: the Worker's own value where there is a valid one, else "not set" with the default beside it
  for (const name of NEW_PLAINS) assert.equal((await api(env, 'DELETE', P(name), { token: u.token })).status, 200, name);
  r = await api(env, 'GET', '/v1/settings/connections', { token: u.token });
  assert.deepEqual(entry(r.json, 'AI_OPENAI_MODEL'), { name: 'AI_OPENAI_MODEL', kind: 'plain', set: true, source: 'cloudflare', value: 'gpt-6-mini', updatedBy: null, updatedAt: null, default: 'gpt-6.2-sol' });
  assert.deepEqual(entry(r.json, 'AI_ACCESS'), { name: 'AI_ACCESS', kind: 'plain', set: false, source: 'none', value: '', updatedBy: null, updatedAt: null, default: 'team' });
  assert.deepEqual(await Promise.all(NEW_PLAINS.map((n) => vault.aiSetting(env, n))), ['claude-opus-5-6', 'gpt-6-mini', 'gemini-nano-banana-3', 'team']);
  r = await api(env, 'DELETE', P('AI_ACCESS'), { token: u.token });
  assert.deepEqual([r.status, r.json.error], [404, 'not_set']);
  assert.equal((await audits(env, 'vault.plain.delete')).length, 4);
});

test('AI vault: the stats cron blanks out every managed key in a failure text, the new ones too', async () => {
  const { env } = setup({ OPENAI_API_KEY: 'worker-own-openai-key-0123456789' });
  for (const name of ['ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN']) await vault.putSecret(env, name, canary(name), TAIL, { by: null });
  const seen = await vault.withVault(env); // what a job is given
  for (const name of NEW_SECRETS) {
    const text = failureText(new Error(`upstream said: bad key ${seen[name]} (try again)`), seen);
    assert.equal(text, 'upstream said: bad key [secret] (try again)', name);
  }
  // every secret the vault manages is on the cron's list (a name added to the vault must be added there too)
  for (const name of vault.SECRET_NAMES) {
    const value = `some-value-of-${name.toLowerCase()}-0123456789`;
    assert.ok(!failureText(new Error(`x ${value} y`), { [name]: value }).includes(value), name);
  }
});

// ---------- the Red List check reads the key through the vault ----------

const WILDLIFE = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'Matt763', ghRepo: 'Wildlife-Universe-Static', ghBranch: 'main' };
const verify = (env, token) => call(env, 'POST', '/v1/sites/wildlife/iucn/verify', { token, body: { scientific: 'Panthera leo' } });
const ANSWER = { status: 'VU', year: 2023, url: 'https://www.iucnredlist.org/species/15951/231696234', scientific: 'Panthera leo' };

test('Red List check: the key saved in the app is used first, the Worker\'s own when there is none, and without either it is not set up', async () => {
  const WORKER = 'worker-own-iucn-token-0123456789';
  const { env, redList } = setup({ SITES: JSON.stringify([WILDLIFE]), IUCN_API_TOKEN: WORKER });
  const u = await makeOwner(env);
  const pub = await ready(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const auth = () => redList.asked.at(-1).init.headers.Authorization;
  // nothing in the app: the Worker's own secret, exactly as before
  let r = await verify(env, pub.token);
  assert.deepEqual([r.status, r.json], [200, ANSWER]);
  assert.equal(auth(), `Bearer ${WORKER}`);
  // the owner saves a key in the app: every later check uses it, also a publisher's
  await stepUp(env, u);
  assert.equal((await put(env, u, 'IUCN_API_TOKEN', canary('IUCN_API_TOKEN'))).status, 200);
  r = await verify(env, pub.token);
  assert.deepEqual([r.status, r.json], [200, ANSWER]);
  assert.equal(auth(), `Bearer ${canary('IUCN_API_TOKEN')}`, 'the key saved in the app wins');
  assert.equal(redList.asked.at(-1).url, 'https://api.iucnredlist.org/api/v4/taxa/scientific_name?genus_name=Panthera&species_name=leo');
  assert.ok(!JSON.stringify(r.json).includes('CANARY'));
  // removed from the app: the Worker's own again
  assert.equal((await api(env, 'DELETE', S('IUCN_API_TOKEN'), { token: u.token })).status, 200);
  await verify(env, pub.token);
  assert.equal(auth(), `Bearer ${WORKER}`);
  // a saved key that cannot be opened (another TOTP_KEY sealed it) falls back to the Worker's own, never to a wrong value
  await vault.putSecret(env, 'IUCN_API_TOKEN', canary('IUCN_API_TOKEN', 2), TAIL, { by: null });
  await env.DB.prepare("UPDATE vault SET version = version + 1 WHERE name = 'IUCN_API_TOKEN'").run();
  vault.invalidate(env);
  const realWarn = console.warn;
  console.warn = () => {};
  try {
    await verify(env, pub.token);
  } finally {
    console.warn = realWarn;
  }
  assert.equal(auth(), `Bearer ${WORKER}`);
});

test('Red List check: a key only in the app is enough; no key anywhere answers 503 not_set_up and asks nothing', async () => {
  const { env, redList } = setup({ SITES: JSON.stringify([WILDLIFE]) });
  const u = await makeOwner(env);
  let r = await verify(env, u.token);
  assert.deepEqual([r.status, r.json], [503, { error: 'not_set_up' }]);
  assert.equal(redList.asked.length, 0);
  await vault.putSecret(env, 'IUCN_API_TOKEN', canary('IUCN_API_TOKEN'), TAIL, { by: null });
  r = await verify(env, u.token);
  assert.deepEqual([r.status, r.json], [200, ANSWER]);
  assert.equal(redList.asked.at(-1).init.headers.Authorization, `Bearer ${canary('IUCN_API_TOKEN')}`);
  // the Red List refuses the saved key: the editor gets the same fixed answer as before, and the key is in none of it
  redList.answer = () => reply(401, { error: `Token ${canary('IUCN_API_TOKEN')} is not valid` });
  r = await verify(env, u.token);
  assert.deepEqual([r.status, r.json], [502, { error: 'bad_upstream' }]);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM audit WHERE detail_json LIKE '%CANARY%' OR target LIKE '%CANARY%'").first()).n, 0);
  // the source reads the key through the vault and nowhere straight from the Worker's own
  const src = fs.readFileSync(new URL('../../cms-worker/src/iucn.js', import.meta.url), 'utf8');
  assert.match(src, /getSecret\(env, 'IUCN_API_TOKEN'\)/);
  assert.ok(!/env\.IUCN_API_TOKEN/.test(src), 'no direct read of env.IUCN_API_TOKEN is left');
});

// ---------- the database: migration 0025 ----------

const MIGRATIONS = new URL('../../cms-worker/migrations/', import.meta.url);
const sqlOf = (f) => fs.readFileSync(new URL(f, MIGRATIONS), 'utf8');
const NEW_MIGRATION = '0025_vault_ai.sql';
// a database as it is before the new migration: every earlier file, in order
function dbBefore() {
  const db = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(MIGRATIONS).filter((n) => n.endsWith('.sql') && n < NEW_MIGRATION).sort()) db.exec(sqlOf(f));
  return db;
}
const listIn = (sql, table) => {
  const m = new RegExp(`CREATE TABLE "?${table}"? \\([\\s\\S]*?CHECK \\(name IN \\(([^)]*)\\)\\)`).exec(sql);
  assert.ok(m, `${table} has a closed list`);
  return [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

test('AI vault migration: the closed lists of the database are the Worker\'s lists, name for name', async () => {
  // the database as every migration leaves it (whichever file made the tables last): a name added to the Worker's list without
  // a migration, or the other way round, fails here
  const { env } = setup();
  const made = async (table) => (await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").bind(table).first()).sql;
  assert.deepEqual(listIn(await made('vault'), 'vault'), [...vault.SECRET_NAMES]);
  assert.deepEqual(listIn(await made('app_settings'), 'app_settings'), [...vault.PLAIN_NAMES]);
  // the file itself: the same two lists, the root of trust in neither, and no data of its own
  const sql = sqlOf(NEW_MIGRATION).replace(/^--.*$/gm, '');
  assert.deepEqual(listIn(sql, 'vault'), [...vault.SECRET_NAMES]);
  assert.deepEqual(listIn(sql, 'app_settings'), [...vault.PLAIN_NAMES]);
  for (const n of vault.NEVER) assert.ok(!sql.includes(`'${n}'`), `${n} is in no list of the database`);
  assert.ok(!/INSERT INTO \w+ [^;]*VALUES/i.test(sql), 'no made-up data: rows are only copied');
});

test('AI vault migration: before it the database refuses the new names; after it every row that was there is unchanged and the new names are accepted', async () => {
  const db = dbBefore();
  const env = { DB: wrapD1(db), TOTP_KEY: 'dGVzdC10b3RwLWtleS0zMi1ieXRlcy0wMTIzNDU2Nzg=', VAULT_CACHE_KEY: 'migration-0025-test' };
  db.prepare("INSERT INTO users (id, email, name, role, created_at) VALUES (7, 'owner@example.com', 'Mclean Mbaga', 'owner', 1)").run();
  // keys and settings saved before the migration, one of them with a previous value and a "forced" mark
  await vault.putSecret(env, 'RESEND_API_KEY', canary('RESEND_API_KEY', 1), TAIL, { by: 7, now: 1111 });
  await vault.putSecret(env, 'RESEND_API_KEY', canary('RESEND_API_KEY', 2), 'abcd', { by: 7, forced: true, now: 2222 });
  await vault.putSecret(env, 'GOOGLE_GSC_REFRESH', canary('GOOGLE_GSC_REFRESH'), '', { by: null, now: 3333 });
  await vault.putPlain(env, 'MAIL_FROM', 'Mayobe Bros Admin <admin@dev.local>', { by: 7, now: 4444 });
  await vault.putPlain(env, 'CF_ACCOUNT_ID', 'a'.repeat(32), { by: null, now: 5555 });
  await assert.rejects(vault.putSecret(env, 'ANTHROPIC_API_KEY', canary('ANTHROPIC_API_KEY'), TAIL, { by: 7 }), /CHECK/i, 'the old list refuses a new key');
  await assert.rejects(vault.putPlain(env, 'AI_ACCESS', 'owner', { by: 7 }), /CHECK/i, 'and a new setting');
  const rows = (t) => db.prepare(`SELECT * FROM ${t} ORDER BY name`).all();
  const before = { vault: rows('vault'), app_settings: rows('app_settings') };
  assert.deepEqual([before.vault.length, before.app_settings.length], [2, 2]);

  db.exec(sqlOf(NEW_MIGRATION));
  vault.invalidate(env);
  assert.deepEqual({ vault: rows('vault'), app_settings: rows('app_settings') }, before, 'every row, every column, as it was');
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name LIKE '%\\_old' ESCAPE '\\'").all(), [], 'nothing is left behind');
  // the sealed values still open (the name and the version they are bound to did not change), and restore still works
  assert.equal(await vault.getSecret(env, 'RESEND_API_KEY'), canary('RESEND_API_KEY', 2));
  assert.equal(await vault.getSecret(env, 'GOOGLE_GSC_REFRESH'), canary('GOOGLE_GSC_REFRESH'));
  assert.equal(await vault.getSetting(env, 'MAIL_FROM'), 'Mayobe Bros Admin <admin@dev.local>');
  const l = await vault.listConnections(env);
  const resend = l.secrets.find((s) => s.name === 'RESEND_API_KEY');
  assert.deepEqual([resend.source, resend.hint, resend.updatedBy, resend.updatedAt, resend.canRestore, resend.forced, resend.unreadable], ['vault', 'abcd', 'Mclean Mbaga', 2222, true, true, false]);
  assert.equal(await vault.restoreSecret(env, 'RESEND_API_KEY', { by: 7 }), 3);
  assert.equal(await vault.getSecret(env, 'RESEND_API_KEY'), canary('RESEND_API_KEY', 1));
  // the new names are accepted now
  for (const name of NEW_SECRETS) {
    await vault.putSecret(env, name, canary(name), TAIL, { by: 7 });
    assert.equal(await vault.getSecret(env, name), canary(name), name);
  }
  for (const [name, value] of Object.entries({ AI_CLAUDE_MODEL: 'claude-haiku-5-5', AI_OPENAI_MODEL: 'gpt-6-mini', AI_IMAGE_MODEL: 'imagen-5.0', AI_ACCESS: 'owner' })) {
    await vault.putPlain(env, name, value, { by: 7 });
    assert.equal(await vault.aiSetting(env, name), value, name);
  }
  // and every guard the two tables had is still there
  const bad = (sql) => assert.throws(() => db.exec(sql), /constraint/i, sql);
  bad("INSERT INTO vault (name, ciphertext, iv, updated_at) VALUES ('PEPPER', 'a', 'b', 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, updated_at) VALUES ('AI_ACCESS', 'a', 'b', 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, updated_at) VALUES ('CF_API_TOKEN', NULL, 'b', 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, hint, updated_at) VALUES ('CF_API_TOKEN', 'a', 'b', 'abcde', 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, prev_hint, updated_at) VALUES ('CF_API_TOKEN', 'a', 'b', 'abcde', 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, forced, updated_at) VALUES ('CF_API_TOKEN', 'a', 'b', 2, 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, prev_forced, updated_at) VALUES ('CF_API_TOKEN', 'a', 'b', 2, 1)");
  bad("INSERT INTO vault (name, ciphertext, iv, updated_at) VALUES ('RESEND_API_KEY', 'a', 'b', 1)"); // the name is still the key of the table
  bad("INSERT INTO app_settings (name, value, updated_at) VALUES ('TOTP_KEY', 'x', 1)");
  bad("INSERT INTO app_settings (name, value, updated_at) VALUES ('ANTHROPIC_API_KEY', 'x', 1)");
  bad("INSERT INTO app_settings (name, value, updated_at) VALUES ('GSC_PROPERTY', '', 1)");
  bad(`INSERT INTO app_settings (name, value, updated_at) VALUES ('GSC_PROPERTY', '${'x'.repeat(201)}', 1)`);
  for (const t of ['vault', 'app_settings']) assert.match(db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(t).sql, /WITHOUT ROWID/, t);
  // an owner who is deleted leaves the key in place, with nobody named (the reference to users is still there)
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare('DELETE FROM users WHERE id = 7').run();
  assert.equal(db.prepare("SELECT updated_by FROM vault WHERE name = 'ANTHROPIC_API_KEY'").get().updated_by, null);
  assert.equal(db.prepare("SELECT updated_by FROM app_settings WHERE name = 'AI_ACCESS'").get().updated_by, null);
  // run a second time by hand: the rows are copied again and nothing is lost
  const kept = { vault: rows('vault'), app_settings: rows('app_settings') };
  db.exec(sqlOf(NEW_MIGRATION));
  assert.deepEqual({ vault: rows('vault'), app_settings: rows('app_settings') }, kept);
});

test('AI vault migration: a Worker deployed before it is applied reads everything as it should, and only SAVING a new name fails (500, nothing saved)', async () => {
  const { env, ai } = setup({ DB: wrapD1(dbBefore()), SITES: JSON.stringify([WILDLIFE]), IUCN_API_TOKEN: 'worker-own-iucn-token-0123456789', AI_ACCESS: 'admins' });
  const u = await makeOwner(env);
  await stepUp(env, u);
  // reading: the list, the defaults, the Worker's own values, the Red List check
  let r = await api(env, 'GET', '/v1/settings/connections', { token: u.token });
  assert.equal(r.status, 200);
  assert.equal(r.json.vaultReadable, true);
  assert.deepEqual(r.json.secrets.map((s) => s.name), [...vault.SECRET_NAMES]);
  assert.deepEqual([entry(r.json, 'AI_ACCESS').value, entry(r.json, 'AI_CLAUDE_MODEL').default, entry(r.json, 'IUCN_API_TOKEN').source], ['admins', 'claude-opus-5-6', 'cloudflare']);
  assert.deepEqual([await vault.aiSetting(env, 'AI_ACCESS'), await vault.aiSetting(env, 'AI_CLAUDE_MODEL')], ['admins', 'claude-opus-5-6']);
  assert.deepEqual((await verify(env, u.token)).json, ANSWER);
  // an old name is saved as it always was
  assert.equal((await api(env, 'PUT', P('MAIL_FROM'), { token: u.token, body: { value: 'admin@dev.local' } })).status, 200);
  // a new name: the test runs, the database's old list refuses the row, and the answer is the plain server error
  r = await put(env, u, 'ANTHROPIC_API_KEY', canary('ANTHROPIC_API_KEY'));
  assert.deepEqual([r.status, r.json], [500, { error: 'server_error' }]);
  assert.equal(ai.calls.length, 1);
  r = await api(env, 'PUT', P('AI_ACCESS'), { token: u.token, body: { value: 'owner' } });
  assert.deepEqual([r.status, r.json], [500, { error: 'server_error' }]);
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM vault WHERE name = 'ANTHROPIC_API_KEY'").first()).n, 0);
  assert.equal(await vault.aiSetting(env, 'AI_ACCESS'), 'admins', 'nothing changed');
  assert.equal((await audits(env, 'vault.put')).length, 0, 'and nothing says it did');
  for (const x of wire) assert.ok(!x.includes('CANARY'));
});

// ---------- the development server ----------

test('AI vault dev server: its stand-ins say yes to an AI key and a Red List key unless the value has "invalid", "busy" or "unreachable" in it; nothing leaves the computer', async () => {
  const { devKeyServices } = await import('../../cms-worker/dev.mjs');
  strays.length = 0;
  const env = devKeyServices(makeEnv({ ENGAGE_ORIGIN: 'https://engage.dev.local' }));
  assert.equal(typeof env.AI_FETCH, 'function');
  const u = await makeOwner(env);
  await stepUp(env, u);
  for (const name of NEW_SECRETS) {
    const low = name.toLowerCase().replaceAll('_', '-');
    let r = await put(env, u, name, `dev-ok-${low}-0123456789`);
    assert.equal(r.status, 200, `${name} ${JSON.stringify(r.json)}`);
    r = await put(env, u, name, `dev-invalid-${low}-0123456789`);
    assert.deepEqual([r.status, r.json.part, r.json.canSaveAnyway], [422, 'key', false], name);
    r = await put(env, u, name, `dev-unreachable-${low}-0123456789`);
    assert.deepEqual([r.status, r.json.part, r.json.canSaveAnyway], [422, 'connection', true], name);
  }
  for (const name of AI_KEYS) {
    const r = await put(env, u, name, `dev-busy-${name.toLowerCase()}-0123456789`);
    assert.deepEqual([r.status, r.json.part, r.json.canSaveAnyway], [422, 'limit', true], name);
  }
  // beside the three "list the models" reads only the AI routes' own three calls are answered (dev-ai.mjs; scripts/tests/cms-ai.test.mjs):
  // any other address is a plain 404 here
  const other = await env.AI_FETCH('https://api.anthropic.com/v1/messages/batches', { method: 'POST', headers: { 'x-api-key': 'dev-ok-key-0123456789' }, body: '{}' });
  assert.equal(other.status, 404);
  // a stand-in that is already there (a test's own, the AI routes') is kept
  const mine = async () => reply(200, {});
  assert.equal(devKeyServices(makeEnv({ AI_FETCH: mine })).AI_FETCH, mine);
  assert.equal(strays.length, 0, 'no real request was made');
});
