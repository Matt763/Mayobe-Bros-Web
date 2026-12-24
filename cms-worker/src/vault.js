// The key vault: the managed keys and settings the owner changes from the app (Settings > Connections), kept in D1 instead of
// only as `wrangler secret`s (design 2026-12-15, Part K). A change reaches every app and every job at once, because the apps
// never hold a key: they talk to this one Worker.
//
//   - A closed list of names. SECRET_NAMES are sealed in `vault` (AES-256-GCM, key = HKDF(TOTP_KEY, "vault-v1"), the NAME and the
//     row's VERSION as additional data, so a ciphertext copied to another row, or put back to an older version, opens nothing). PLAIN_NAMES are ordinary settings in
//     `app_settings`. NEVER are the root of trust (PEPPER, TOTP_KEY, the GitHub App values): refused with a clear 400.
//   - getSecret(env, name) / getSetting(env, name): the vault's value when there is one, else env[name] (the Cloudflare secret
//     or variable keeps working; deleting the row goes back to it). withVault(env) is the same for every name at once: an env
//     object whose managed names hold the resolved values, for the code that reads `env.X` (the stats jobs and routes).
//   - One D1 read per miss: a single statement reads every row, and the isolate keeps the result for 30 seconds (CACHE_MS),
//     keyed by each row's version and iv, so a value is decrypted again only when its row changed. The cache is one per isolate
//     (module level, keyed by env.VAULT_CACHE_KEY, 'd1' when unset: the Worker has one database, and a fresh binding object
//     per request cannot make it miss; the tests give every test database its own key). A write in THIS isolate drops the cache
//     at once; another isolate sees it within 30 seconds. The read goes through env.DB, so the stats cron's budget (cf.js
//     countedDb) counts it. A table that does not exist yet (the migration is not applied) or a failed read
//     is the same as an empty vault: the Worker's own values are used and nothing breaks.
//   - A value is NEVER returned by any function that reaches a route, written to an audit row, an error or a log. The only
//     place a value leaves is getSecret / withVault, for the jobs that need it.
//   - The AI tools (2026-12-24): the keys of Claude (Anthropic), OpenAI and Gemini (Google) and the Red List key are secrets
//     like the others; which model each writer uses and who may use the tools are plain settings that have a DEFAULT
//     (AI_DEFAULTS), read with aiSetting(env, name): the saved one, else the Worker's own when it is a valid one, else the default.
//   - The database has a closed CHECK of its own behind these lists (migrations 0019 and 0025): a new name here needs a new
//     migration, and a test keeps the two equal.
import { seal, unseal, hkdfKey, hmacHex } from './crypto.js';

// The app keeps a copy of these three lists (src/shared/vault.ts) and a test of the app reads them from this file: keep each
// one a single Object.freeze([...]) of quoted names.
export const SECRET_NAMES = Object.freeze([
  'RESEND_API_KEY', 'CF_API_TOKEN', 'ENGAGE_ADMIN_TOKEN', 'GOOGLE_SA_KEY', 'GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH',
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN',
]);
export const PLAIN_NAMES = Object.freeze(['CF_ACCOUNT_ID', 'CWA_SITE_TAG', 'GSC_PROPERTY', 'MAIL_FROM', 'AI_CLAUDE_MODEL', 'AI_OPENAI_MODEL', 'AI_IMAGE_MODEL', 'AI_ACCESS']);
// The root of trust: never managed here, never changeable from the app (a stolen session could otherwise take the server over).
export const NEVER = Object.freeze(['PEPPER', 'TOTP_KEY', 'GH_APP_ID', 'GH_APP_KEY', 'GH_INSTALLATION_ID']);

/** The plain name of each, as the owner reads it (also in the notice email). Never a value. */
export const LABELS = Object.freeze({
  RESEND_API_KEY: 'Email sending (Resend)',
  CF_API_TOKEN: 'Cloudflare statistics token',
  ENGAGE_ADMIN_TOKEN: 'Comments and reads server token',
  GOOGLE_SA_KEY: 'Google Search Console key',
  GOOGLE_GSC_CLIENT: 'Google sign-in: client',
  GOOGLE_GSC_SECRET: 'Google sign-in: secret',
  GOOGLE_GSC_REFRESH: 'Google sign-in: refresh',
  CF_ACCOUNT_ID: 'Cloudflare account',
  CWA_SITE_TAG: 'Web Analytics site tag',
  GSC_PROPERTY: 'Search Console property',
  MAIL_FROM: 'Email sender',
  ANTHROPIC_API_KEY: 'Claude key (Anthropic)',
  OPENAI_API_KEY: 'OpenAI key',
  GEMINI_API_KEY: 'Gemini key (Google)',
  IUCN_API_TOKEN: 'IUCN Red List key',
  AI_CLAUDE_MODEL: 'Claude model',
  AI_OPENAI_MODEL: 'OpenAI model',
  AI_IMAGE_MODEL: 'Gemini picture model',
  AI_ACCESS: 'Who can use the AI tools',
});

// The AI tools. Claude writes with one of these models and no other (a closed list, so a typing mistake is refused at once);
// the OpenAI and Gemini model names are only checked for their shape, because those lists change without this Worker knowing.
export const AI_CLAUDE_MODELS = Object.freeze(['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5', 'claude-fable-5-2']);
/** Who may use the AI tools: the owner alone, the owner and the admins, or everyone on the team. */
export const AI_ACCESS_VALUES = Object.freeze(['owner', 'admins', 'team']);
/** What each AI setting is when nothing is saved in the app and the Worker has no valid value of its own. */
export const AI_DEFAULTS = Object.freeze({ AI_CLAUDE_MODEL: 'claude-opus-5-6', AI_OPENAI_MODEL: 'gpt-6.2-sol', AI_IMAGE_MODEL: 'gemini-nano-banana-3', AI_ACCESS: 'team' });

export const CACHE_MS = 30_000;
export const HINT_MIN = 24;
const VAULT_LABEL = 'vault-v1';

/** 'secret' | 'plain' | 'never' | null for a name. */
export function kindOf(name) {
  if (SECRET_NAMES.includes(name)) return 'secret';
  if (PLAIN_NAMES.includes(name)) return 'plain';
  if (NEVER.includes(name)) return 'never';
  return null;
}

// ---------------- value rules ----------------

// Per name: single-line tokens are printable ASCII with no space (a pasted key never has one; a stray space or line break is a
// paste mistake), 16 characters at least; the hint (the last 4) is shown only for a value of 24 or more, so it is never a quarter
// of the key; the key file is JSON and has no hint.
const RULES = {
  RESEND_API_KEY: { kind: 'line', min: 16, max: 256 },
  CF_API_TOKEN: { kind: 'line', min: 16, max: 256 },
  ENGAGE_ADMIN_TOKEN: { kind: 'line', min: 16, max: 256 },
  GOOGLE_GSC_CLIENT: { kind: 'line', min: 16, max: 512 },
  GOOGLE_GSC_SECRET: { kind: 'line', min: 16, max: 512 },
  GOOGLE_GSC_REFRESH: { kind: 'line', min: 16, max: 2048 },
  GOOGLE_SA_KEY: { kind: 'json', min: 100, max: 8192 },
  ANTHROPIC_API_KEY: { kind: 'line', min: 16, max: 512 },
  OPENAI_API_KEY: { kind: 'line', min: 16, max: 512 },
  GEMINI_API_KEY: { kind: 'line', min: 16, max: 512 },
  IUCN_API_TOKEN: { kind: 'line', min: 16, max: 512 },
};
/** The longest value each secret may hold. */
export const MAX_LEN = Object.freeze(Object.fromEntries(Object.entries(RULES).map(([n, r]) => [n, r.max])));

const WORDS = Object.freeze({
  bad_value: 'The value is missing.',
  value_required: 'Enter the key.',
  value_spaces: 'The key has a space or a line break in it. Paste it again.',
  value_characters: 'The key has characters that a key never has. Paste it again.',
  value_short: 'That is too short to be a key.',
  value_long: 'That is too long to be a key.',
  not_key_file: 'That is not a Google service account key file.',
  bad_setting: 'That is not a valid value for this setting.',
});
const bad = (error) => ({ ok: false, error, message: WORDS[error] });

// Format and invisible characters (zero-width, bidirectional, BOM), line and paragraph separators, and C0/C1 controls other than
// tab, line feed and carriage return (a key file is text with line breaks).
// eslint-disable-next-line no-control-regex
const HIDDEN_JSON = /[\p{Cf}\u2028\u2029\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u;
const PEM = /^-----BEGIN PRIVATE KEY-----[A-Za-z0-9+/= \t\r\n]+-----END PRIVATE KEY-----[ \t\r\n]*$/;
// The same hidden characters written as a JSON escape (backslash, u and four hex digits): JSON.parse turns them into the real
// character, so the raw text is read for them too (controls except tab, line feed, carriage return; soft hyphen; format
// characters; line and paragraph separators; the byte order mark).
const ESCAPED_HIDDEN = /\\u(?:00(?:0[0-8bcef]|1[0-9a-f]|7f|8[0-9a-f]|9[0-9a-f]|ad)|061c|180e|200[b-f]|202[a-e]|206[0-9a-f]|2028|2029|feff)/i;
// Every string inside the parsed file (the file is small and shallow: depth 4, 60 values).
function hiddenInside(v, depth = 0, seen = { n: 0 }) {
  if (typeof v === 'string') return HIDDEN_JSON.test(v);
  if (!v || typeof v !== 'object' || depth > 4) return false;
  for (const x of Array.isArray(v) ? v : Object.values(v)) {
    if (++seen.n > 60) return true;
    if (hiddenInside(x, depth + 1, seen)) return true;
  }
  return false;
}

/**
 * A secret as typed or pasted, checked and made ready to store. Returns { ok: true, value, hint } or { ok: false, error, message }
 * (a fixed sentence; the value is never in it). A single-line token is trimmed; a key file is read as JSON and only its
 * client_email and private_key are kept, written on one line. hint: the last 4 characters of a single-line token, '' for a key file.
 */
export function normalizeSecret(name, raw) {
  const rule = RULES[name];
  if (!rule) return bad('bad_value');
  if (typeof raw !== 'string') return bad('bad_value');
  const t = raw.trim();
  if (!t) return bad('value_required');
  if (rule.kind === 'line') {
    if (/\s/u.test(t)) return bad('value_spaces');
    if (!/^[\x21-\x7e]+$/.test(t)) return bad('value_characters');
    if (t.length < rule.min) return bad('value_short');
    if (t.length > rule.max) return bad('value_long');
    return { ok: true, value: t, hint: t.length >= HINT_MIN ? t.slice(-4) : '' };
  }
  if (t.length > rule.max) return bad('value_long');
  if (HIDDEN_JSON.test(t) || ESCAPED_HIDDEN.test(t)) return bad('value_characters');
  if (t.length < rule.min) return bad('not_key_file');
  let k;
  try {
    k = JSON.parse(t);
  } catch {
    return bad('not_key_file');
  }
  if (hiddenInside(k)) return bad('value_characters');
  const email = typeof k?.client_email === 'string' ? k.client_email.trim() : '';
  const pem = typeof k?.private_key === 'string' ? k.private_key : '';
  if (!/^[\x21-\x3f\x41-\x7e]{1,100}@[\x21-\x3f\x41-\x7e]{1,150}$/.test(email) || !PEM.test(pem)) return bad('not_key_file');
  const value = JSON.stringify({ client_email: email, private_key: pem });
  if (value.length > rule.max) return bad('value_long');
  return { ok: true, value, hint: '' };
}

const HEX32 = /^[0-9a-f]{32}$/;
// The same shapes the jobs accept (stats/gsc.js gscProperty, stats/cwa.js cwaSiteTag, stats/cf.js credentials, mail.js fromOf);
// a test keeps them equal.
const PLAIN = {
  CF_ACCOUNT_ID: (v) => (HEX32.test(v.toLowerCase()) ? v.toLowerCase() : null),
  CWA_SITE_TAG: (v) => (HEX32.test(v.toLowerCase()) ? v.toLowerCase() : null),
  GSC_PROPERTY: (v) => (/^sc-domain:[A-Za-z0-9][A-Za-z0-9.-]{0,251}\.[A-Za-z]{2,}$/.test(v) || /^https?:\/\/[A-Za-z0-9][A-Za-z0-9.-]{0,251}\.[A-Za-z]{2,}(?::\d{1,5})?\/?$/.test(v) ? v : null),
  MAIL_FROM: (v) => {
    if (/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff\u2028\u2029]/u.test(v)) return null;
    if (/^[^\s@<>]+@[^\s@<>]+$/.test(v)) return v;
    return /^[^<>@]{1,80}<[^<>\s]+@[^<>\s]+>$/.test(v) ? v : null;
  },
  AI_CLAUDE_MODEL: (v) => (AI_CLAUDE_MODELS.includes(v) ? v : null),
  AI_OPENAI_MODEL: (v) => (/^[a-z0-9][a-z0-9.-]{1,60}$/.test(v) ? v : null),
  AI_IMAGE_MODEL: (v) => (/^[a-z0-9][a-z0-9.-]{1,80}$/.test(v) ? v : null),
  AI_ACCESS: (v) => (AI_ACCESS_VALUES.includes(v) ? v : null),
};

/** A plain setting as typed, checked: { ok: true, value } or { ok: false, error, message }. */
export function normalizePlain(name, raw) {
  const fn = PLAIN[name];
  if (!fn || typeof raw !== 'string') return bad('bad_value');
  const t = raw.trim();
  if (!t) return bad('value_required');
  const v = fn(t);
  return v === null ? bad('bad_setting') : { ok: true, value: v };
}
/** Whether the Worker's own value of a plain setting is usable (a placeholder such as FILL-IN-... is not). */
export const plainOk = (name, v) => typeof v === 'string' && PLAIN[name] != null && PLAIN[name](v.trim()) !== null;

// ---------------- the key and the cache ----------------

const derived = new Map(); // TOTP_KEY text -> its vault key (a derived key, never logged)
/** The AES key of the vault: HKDF(TOTP_KEY, "vault-v1"). Throws when TOTP_KEY is missing or short. */
export async function vaultKey(env) {
  const k = env?.TOTP_KEY;
  const hit = typeof k === 'string' ? derived.get(k) : undefined;
  if (hit) return hit;
  const out = await hkdfKey(k, VAULT_LABEL);
  derived.set(k, out);
  return out;
}

const views = new Map(); // cache key -> { at, failed?, secrets: Map(name -> { tag, value|null }), plain: Map(name -> value) }
// One cache per isolate: the Worker has one database, so the key is a constant and a new binding object cannot miss the cache.
// A test that makes several databases gives each its own env.VAULT_CACHE_KEY.
const cacheKey = (env) => (typeof env?.VAULT_CACHE_KEY === 'string' && env.VAULT_CACHE_KEY ? env.VAULT_CACHE_KEY : 'd1');
/** Forgets what this isolate kept (after a write here; tests). */
export function invalidate(env) {
  views.delete(cacheKey(env));
}

/** What the sealed value of a row is bound to: its name and its version (a ciphertext put back to an older version opens nothing). */
export const aadOf = (name, version) => `${name}:${version}`;

// One console warning (no value) when the vault could not be read, at most one a minute per isolate: the Worker then runs on the
// values set on the server, and the owner should know.
let lastWarn = 0;
function warnUnreadable(what, now) {
  if (now - lastWarn < 60_000) return;
  lastWarn = now;
  console.warn(`vault_${what}: the keys saved in the app could not be read, the values set on the server are used`);
}

const LOAD_SQL = `SELECT 'secret' AS kind, name, version, iv, ciphertext, '' AS value FROM vault
  UNION ALL SELECT 'plain', name, 0, '', '', value FROM app_settings`;

// After a failed read (no table yet, D1 down): keep what was known (nothing on a first miss) and ask again in 30 seconds.
function failedRead(env, hit, now) {
  const kept = hit ?? { at: now, secrets: new Map(), plain: new Map() };
  kept.at = now;
  kept.failed = true;
  views.set(cacheKey(env), kept);
  warnUnreadable('read_failed', now);
  return kept;
}

const freshView = (env, now) => {
  const hit = views.get(cacheKey(env));
  return hit && now - hit.at < CACHE_MS ? hit : null;
};

async function view(env) {
  if (!env?.DB?.prepare) return null;
  const now = Date.now();
  const kept = freshView(env, now);
  if (kept) return kept;
  let rows;
  try {
    rows = (await env.DB.prepare(LOAD_SQL).all()).results;
  } catch (e) {
    if (e?.message === 'budget') throw e; // a cron run that has no calls left says so: never a silent fallback
    return failedRead(env, views.get(cacheKey(env)), now);
  }
  return build(env, views.get(cacheKey(env)), rows, now);
}

/**
 * For a caller that already makes one D1 call and can carry this read in the same batch (the stats cron's lease): the prepared
 * statement that reads every managed row, or null when this isolate read the vault in the last 30 seconds. Its rows go to
 * absorbRows(env, rows), which fills the cache; absorbRows(env, null) says the read failed.
 */
export function loadStatement(env) {
  if (!env?.DB?.prepare || freshView(env, Date.now())) return null;
  return env.DB.prepare(LOAD_SQL);
}
export async function absorbRows(env, rows) {
  const hit = views.get(cacheKey(env));
  return Array.isArray(rows) ? build(env, hit, rows, Date.now()) : failedRead(env, hit, Date.now());
}

// The cache of one D1 binding after `rows` (the answer of LOAD_SQL), built on `hit` (the earlier cache: the decrypted value of
// every row that did not change, same version and iv, is reused and not opened again).
async function build(env, hit, rows, now) {
  const next = { at: now, secrets: new Map(), plain: new Map() };
  let key = null;
  let keyFailed = false;
  for (const r of rows) {
    if (r.kind === 'plain') {
      next.plain.set(r.name, r.value);
      continue;
    }
    const tag = `${r.version}.${r.iv}`;
    const before = hit?.secrets.get(r.name);
    if (before && before.tag === tag) {
      next.secrets.set(r.name, before);
      continue;
    }
    let value = null;
    if (!keyFailed) {
      try {
        key ??= await vaultKey(env);
        value = await unseal(`v1.${r.iv}.${r.ciphertext}`, key, aadOf(r.name, r.version));
      } catch {
        if (key === null) keyFailed = true;
        value = null; // unreadable (another TOTP_KEY, a moved or damaged row): the Worker's own value is used and the screen says so
      }
    }
    next.secrets.set(r.name, { tag, value });
  }
  views.set(cacheKey(env), next);
  if (keyFailed || [...next.secrets.values()].some((h) => h.value == null)) warnUnreadable('unreadable', now);
  return next;
}

/** The secret `name`: the vault's, else env[name], else ''. */
export async function getSecret(env, name) {
  if (!SECRET_NAMES.includes(name)) throw new Error('unknown_secret');
  const hit = (await view(env))?.secrets.get(name);
  if (hit && hit.value != null) return hit.value;
  const own = env?.[name];
  return typeof own === 'string' ? own : '';
}

/** The plain setting `name`: the saved one, else env[name], else ''. */
export async function getSetting(env, name) {
  if (!PLAIN_NAMES.includes(name)) throw new Error('unknown_setting');
  const saved = (await view(env))?.plain.get(name);
  if (typeof saved === 'string') return saved;
  const own = env?.[name];
  return typeof own === 'string' ? own : '';
}

/**
 * An AI setting in use (a name of AI_DEFAULTS): the one saved in the app, else the Worker's own value when it passes the
 * setting's check (a placeholder or a mistyped variable does not), else the default. Never empty.
 */
export async function aiSetting(env, name) {
  if (!Object.hasOwn(AI_DEFAULTS, name)) throw new Error('unknown_setting');
  const saved = (await view(env))?.plain.get(name);
  if (typeof saved === 'string' && saved) return saved;
  const own = env?.[name];
  return plainOk(name, own) ? own.trim() : AI_DEFAULTS[name];
}

/** env with every managed name resolved (vault value over the Worker's own). The same object when the vault holds nothing. */
export async function withVault(env) {
  const v = await view(env);
  if (!v) return env;
  let out = null;
  for (const [n, h] of v.secrets) if (h.value != null) (out ??= { ...env })[n] = h.value;
  for (const [n, val] of v.plain) (out ??= { ...env })[n] = val;
  return out ?? env;
}

// ---------------- writes ----------------

/** Seals and stores a checked secret under its NEW version (name and version are the additional data). Returns the new version. The previous value is kept one step. */
export async function putSecret(env, name, value, hint, { by = null, forced = false, now = Date.now() } = {}) {
  if (!SECRET_NAMES.includes(name)) throw new Error('unknown_secret');
  const key = await vaultKey(env);
  for (let attempt = 0; attempt < 8; attempt++) {
    const cur = await env.DB.prepare('SELECT version FROM vault WHERE name = ?').bind(name).first();
    const next = (cur?.version ?? 0) + 1;
    const [, iv, ct] = (await seal(value, key, aadOf(name, next))).split('.');
    const row = cur
      ? await env.DB.prepare(
        `UPDATE vault SET
           prev_ciphertext = ciphertext, prev_iv = iv, prev_hint = hint, prev_version = version, prev_forced = forced,
           ciphertext = ?2, iv = ?3, hint = ?4, version = ?5, updated_by = ?6, updated_at = ?7, forced = ?8
         WHERE name = ?1 AND version = ?9 RETURNING version`,
      ).bind(name, ct, iv, hint, next, by, now, forced ? 1 : 0, cur.version).first()
      : await env.DB.prepare(
        `INSERT INTO vault (name, ciphertext, iv, version, hint, updated_by, updated_at, forced) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6, ?7)
         ON CONFLICT(name) DO NOTHING RETURNING version`,
      ).bind(name, ct, iv, hint, by, now, forced ? 1 : 0).first();
    if (row) {
      invalidate(env);
      return row.version;
    }
    // another save got in between the read and the write: the version this was sealed for is gone, so seal again
  }
  throw new Error('changed');
}

/** Removes the saved value, and the previous one with it: the Worker's own is used again. False when there was none. */
export async function deleteSecret(env, name) {
  if (!SECRET_NAMES.includes(name)) throw new Error('unknown_secret');
  const row = await env.DB.prepare('DELETE FROM vault WHERE name = ? RETURNING version').bind(name).first();
  invalidate(env);
  return row != null;
}

/**
 * Puts the previous value back (current and previous swap, so a second restore undoes the first; the value is sealed again under
 * the new version, and each value keeps its own "forced" mark). Returns the new version, or null when there is no previous
 * value; throws Error('unreadable') when the previous value cannot be opened (nothing changes) and Error('changed') when the row
 * moved while this ran.
 */
export async function restoreSecret(env, name, { by = null, now = Date.now() } = {}) {
  if (!SECRET_NAMES.includes(name)) throw new Error('unknown_secret');
  const r = await env.DB.prepare('SELECT version, prev_ciphertext, prev_iv, prev_version FROM vault WHERE name = ?').bind(name).first();
  if (!r || r.prev_ciphertext == null) return null;
  const key = await vaultKey(env);
  let plain;
  try {
    plain = await unseal(`v1.${r.prev_iv}.${r.prev_ciphertext}`, key, aadOf(name, r.prev_version));
  } catch {
    throw new Error('unreadable');
  }
  const next = r.version + 1;
  const [, iv, ct] = (await seal(plain, key, aadOf(name, next))).split('.');
  const row = await env.DB.prepare(
    `UPDATE vault SET
       ciphertext = ?2, iv = ?3, hint = COALESCE(prev_hint, ''), forced = COALESCE(prev_forced, 0),
       prev_ciphertext = ciphertext, prev_iv = iv, prev_hint = hint, prev_version = version, prev_forced = forced,
       version = ?4, updated_by = ?5, updated_at = ?6
     WHERE name = ?1 AND version = ?7 AND prev_ciphertext IS NOT NULL RETURNING version`,
  ).bind(name, ct, iv, next, by, now, r.version).first();
  invalidate(env);
  if (!row) throw new Error('changed');
  return row.version;
}

export async function putPlain(env, name, value, { by = null, now = Date.now() } = {}) {
  if (!PLAIN_NAMES.includes(name)) throw new Error('unknown_setting');
  await env.DB.prepare(
    `INSERT INTO app_settings (name, value, updated_by, updated_at) VALUES (?1, ?2, ?3, ?4)
     ON CONFLICT(name) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  ).bind(name, value, by, now).run();
  invalidate(env);
}

export async function deletePlain(env, name) {
  if (!PLAIN_NAMES.includes(name)) throw new Error('unknown_setting');
  const row = await env.DB.prepare('DELETE FROM app_settings WHERE name = ? RETURNING name').bind(name).first();
  invalidate(env);
  return row != null;
}

// ---------------- what the screen may know ----------------

const present = (v) => typeof v === 'string' && v.trim() !== '';

/**
 * The metadata of every managed name for GET /v1/settings/connections. NEVER a value of a secret. A secret: set, source
 * 'vault' | 'cloudflare' | 'none', hint (last 4 of a single-line token), who and when, canRestore, forced (saved after a failed
 * test), unreadable (the saved value cannot be opened: the Worker's own value is used). A plain setting also carries its value.
 * A plain setting that has a default (the AI settings, AI_DEFAULTS) carries one more field, `default`, whatever its state: when
 * nothing is saved and the Worker has no valid value it is reported as not set (set false, source 'none', value '') and the
 * value in use is that default. The settings without a default have no such field.
 */
export async function listConnections(env) {
  invalidate(env);
  const v = await view(env);
  let vrows = [];
  let prows = [];
  let readable = !!v && !v.failed;
  try {
    vrows = (await env.DB.prepare(
      `SELECT v.name, v.version, v.hint, v.updated_at, v.forced, v.prev_ciphertext IS NOT NULL AS can_restore, u.name AS by_name
       FROM vault v LEFT JOIN users u ON u.id = v.updated_by`,
    ).all()).results;
    prows = (await env.DB.prepare(
      'SELECT s.name, s.value, s.updated_at, u.name AS by_name FROM app_settings s LEFT JOIN users u ON u.id = s.updated_by',
    ).all()).results;
  } catch {
    readable = false; // no tables yet, or D1 did not answer: what is shown comes from the Worker, and the screen says so
  }
  const vault = new Map(vrows.map((r) => [r.name, r]));
  const plain = new Map(prows.map((r) => [r.name, r]));
  const secrets = SECRET_NAMES.map((name) => {
    const r = vault.get(name);
    const unreadable = !!r && v?.secrets.get(name)?.value == null;
    if (r) {
      return { name, kind: 'secret', set: true, source: 'vault', hint: r.hint, updatedBy: r.by_name ?? null, updatedAt: r.updated_at, canRestore: !!r.can_restore, forced: r.forced === 1, unreadable };
    }
    const own = present(env?.[name]);
    return { name, kind: 'secret', set: own, source: own ? 'cloudflare' : 'none', hint: '', updatedBy: null, updatedAt: null, canRestore: false, forced: false, unreadable: false };
  });
  const settings = PLAIN_NAMES.map((name) => {
    const r = plain.get(name);
    const fallback = Object.hasOwn(AI_DEFAULTS, name) ? { default: AI_DEFAULTS[name] } : {};
    if (r) return { name, kind: 'plain', set: true, source: 'vault', value: r.value, updatedBy: r.by_name ?? null, updatedAt: r.updated_at, ...fallback };
    const own = plainOk(name, env?.[name]);
    return { name, kind: 'plain', set: own, source: own ? 'cloudflare' : 'none', value: own ? String(env[name]).trim() : '', updatedBy: null, updatedAt: null, ...fallback };
  });
  return { secrets, settings, kept: [...NEVER], vaultReadable: readable };
}

/** The "Save anyway" proof: HMAC(PEPPER, "vault-fail:" + name + ":" + value). Never stores the value. */
export const failHash = (env, name, value) => hmacHex(env.PEPPER, `vault-fail:${name}:${value}`);
