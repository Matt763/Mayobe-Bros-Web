// Signing in: login with password key (+ TOTP or a recovery code), lockouts, unlock, logout and password change.
// Kept apart from auth.js (salts and invites) so neither file grows too long.
//
// Lockout: every failed try counts against two keys, the account (`acct:<email>`, also for emails nobody has) and
// the network (`net:<IPv4>` or `net:<IPv6 /64>`). A window starts at the first failure; 15 minutes without a lock
// resets the count. The 5th failure in a window locks the key for 900 s x 2^locks (capped at 24 hours). A locked
// key answers 429 before any password work, even for the right key. A successful sign-in clears the account's count
// and lock but keeps `locks`, so a repeat offender keeps doubling; `locks` is forgotten once a day has passed since
// the key's last window start or lock end. `code_needed` counts no failure.
import { json, error, readJson, noContent } from './http.js';
import { hmacHex, safeEqual, sha256Hex, totpCode, unseal } from './crypto.js';
import { normEmail, isKey, meOf } from './auth.js';
import { startSession, requireSession } from './session.js';
import { audit } from './audit.js';

const JSON_LIMIT = 64 * 1024;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_BASE_MS = 900 * 1000;
const LOCK_MAX_MS = 24 * 3600 * 1000;
const LOCKS_FORGET_MS = 24 * 3600 * 1000;
const NO_HASH = '0'.repeat(64); // compared against when there is no password, so every refusal does the same work
const DEVICE_MAX = 80;

// The network a request comes from: the IPv4 address, or the /64 prefix of an IPv6 address.
export function netKey(ip) {
  if (typeof ip !== 'string' || !ip.trim()) return 'net:unknown';
  const a = ip.trim().toLowerCase().replace(/%.*$/, '');
  if (!a.includes(':')) return `net:${a.slice(0, 64)}`;
  const mapped = a.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (mapped) return `net:${mapped[1]}`;
  const raw = `net:${a.slice(0, 64)}`;
  const halves = a.split('::');
  if (halves.length > 2) return raw;
  const part = (s) => (s ? s.split(':') : []).flatMap((g) => (g.includes('.') ? ['0', '0'] : [g]));
  const head = part(halves[0]);
  let groups = head;
  if (halves.length === 2) {
    const tail = part(halves[1]);
    const fill = 8 - head.length - tail.length;
    if (fill < 1) return raw;
    groups = [...head, ...Array(fill).fill('0'), ...tail];
  }
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return raw;
  return `net:${groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

const lockKeys = (request, email) => [`acct:${normEmail(email)}`, netKey(request.headers.get('cf-connecting-ip'))];
const lockedAnswer = (seconds) => json({ error: 'locked', retryAfter: seconds }, 429);

// Seconds until the later of the two keys' locks ends; 0 when neither is locked.
async function lockedFor(env, keys, now) {
  const { results } = await env.DB.prepare('SELECT until FROM login_fails WHERE key IN (?, ?) AND until > ?').bind(keys[0], keys[1], now).all();
  if (!results.length) return 0;
  return Math.ceil((Math.max(...results.map((r) => r.until)) - now) / 1000);
}

// One failure against one key. Both statements are atomic on their own; of two racing 5th failures only one starts the lock.
async function countFail(env, key, now) {
  const row = await env.DB.prepare(
    `INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?1, 1, ?2, NULL, 0)
     ON CONFLICT(key) DO UPDATE SET
       locks = CASE WHEN ?2 - MAX(first_at, COALESCE(until, 0)) > ?4 THEN 0 ELSE locks END,
       n = CASE WHEN first_at <= ?2 - ?3 OR (until IS NOT NULL AND until <= ?2) THEN 1 ELSE n + 1 END,
       first_at = CASE WHEN first_at <= ?2 - ?3 OR (until IS NOT NULL AND until <= ?2) THEN ?2 ELSE first_at END,
       until = CASE WHEN until IS NOT NULL AND until <= ?2 THEN NULL ELSE until END
     RETURNING n`,
  ).bind(key, now, WINDOW_MS, LOCKS_FORGET_MS).first();
  if (!row || row.n < MAX_FAILS) return;
  const locked = await env.DB.prepare(
    `UPDATE login_fails SET until = ?1 + MIN(?2 * (1 << MIN(locks, 7)), ?3), locks = locks + 1
     WHERE key = ?4 AND n >= ?5 AND until IS NULL RETURNING locks`,
  ).bind(now, LOCK_BASE_MS, LOCK_MAX_MS, key, MAX_FAILS).first();
  if (locked) await audit(env, null, 'auth.locked', key, { locks: locked.locks });
}

// Counts the failure on both keys, audits it and answers 401 sign_in_failed.
async function fail(env, keys, now, userId, reason) {
  for (const k of keys) await countFail(env, k, now);
  await audit(env, null, 'auth.login_failed', userId ? `user:${userId}` : null, { reason });
  return error(401, 'sign_in_failed');
}

const clearAccount = (env, key) => env.DB.prepare('UPDATE login_fails SET n = 0, until = NULL WHERE key = ?').bind(key).run();

// The stored TOTP secret, or null when it is missing or cannot be opened (sign-in then fails closed).
async function openSecret(env, u) {
  if (!u.totp_enc) return null;
  try {
    const s = await unseal(u.totp_enc, env.TOTP_KEY);
    await totpCode(s, 0); // throws on a secret that is not usable
    return s;
  } catch {
    return null;
  }
}

// A TOTP code for this or a neighbouring 30 s step, accepted only for a step later than the last one used.
async function useTotp(env, u, secret, code, now) {
  const c = code.trim();
  if (!/^[0-9]{6}$/.test(c)) return false;
  const step = Math.floor(now / 30000);
  let matched = 0;
  for (const s of [step - 1, step, step + 1]) {
    if (safeEqual(await totpCode(secret, s * 30), c)) matched = s; // ascending: the latest matching step wins
  }
  if (!matched || matched <= u.totp_last_step) return false;
  const row = await env.DB.prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ? RETURNING id')
    .bind(matched, u.id, matched).first();
  return row != null;
}

// A recovery code (upper case, spaces and dashes removed), used at most once.
async function useRecovery(env, u, code, now) {
  const norm = code.toUpperCase().replace(/[\s-]+/g, '');
  if (!norm) return false;
  const row = await env.DB.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL RETURNING user_id')
    .bind(now, u.id, await sha256Hex(norm)).first();
  return row != null;
}

// '' when absent, the trimmed name when it is a string of at most 80 characters, otherwise null (bad request).
function deviceOf(d) {
  if (d === undefined) return '';
  if (typeof d !== 'string') return null;
  const t = d.trim();
  return t.length <= DEVICE_MAX ? t : null;
}

// POST /v1/auth/login {email, key, totp?, recovery?, device?} -> {token, me}
export async function loginRoute(request, _m, env) {
  const body = await readJson(request, JSON_LIMIT);
  const { email, key, totp, recovery } = body;
  const device = deviceOf(body.device);
  if (typeof email !== 'string' || typeof key !== 'string' || device === null) return error(400, 'bad_request');
  if ((totp !== undefined && typeof totp !== 'string') || (recovery !== undefined && typeof recovery !== 'string')) return error(400, 'bad_request');
  if (!isKey(key)) return error(400, 'bad_key');

  const now = Date.now();
  const keys = lockKeys(request, email);
  const wait = await lockedFor(env, keys, now);
  if (wait) return lockedAnswer(wait);

  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(normEmail(email)).first();
  // Unknown email, no password yet, wrong key, inactive user: one path, the same HMAC and compare.
  const match = safeEqual(await hmacHex(env.PEPPER, key), u?.pw_hash ?? NO_HASH);
  if (!(match && u && u.pw_hash != null && u.active === 1)) return fail(env, keys, now, u?.id, 'password');

  let method = 'password';
  if (u.totp_on === 1) {
    const secret = await openSecret(env, u);
    if (!secret) return fail(env, keys, now, u.id, 'totp_unreadable');
    if (totp === undefined && recovery === undefined) return error(401, 'code_needed');
    method = totp !== undefined ? 'totp' : 'recovery';
    const ok = totp !== undefined ? await useTotp(env, u, secret, totp, now) : await useRecovery(env, u, recovery, now);
    if (!ok) return fail(env, keys, now, u.id, method);
  }

  await clearAccount(env, keys[0]);
  const token = await startSession(env, u.id, device);
  await audit(env, u.id, 'auth.login', `user:${u.id}`, { method });
  return json({ token, me: meOf(u) });
}

// Checks the signed-in user's current key. Returns null when right, else the answer to send (429 or 401, counted).
async function checkCurrentKey(env, request, user, key, reason) {
  const now = Date.now();
  const keys = lockKeys(request, user.email);
  const wait = await lockedFor(env, keys, now);
  if (wait) return lockedAnswer(wait);
  if (!safeEqual(await hmacHex(env.PEPPER, key), user.pw_hash ?? NO_HASH)) return fail(env, keys, now, user.id, reason);
  await clearAccount(env, keys[0]);
  return null;
}

// POST /v1/auth/unlock {key} (signed in) -> 204, or 401 sign_in_failed (counts toward the lockout).
export async function unlockRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const { key } = await readJson(request, JSON_LIMIT);
  if (!isKey(key)) return error(400, 'bad_key');
  return (await checkCurrentKey(env, request, user, key, 'unlock')) || noContent();
}

// POST /v1/auth/logout -> 204, the session deleted.
export async function logoutRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
  await audit(env, user.id, 'auth.logout', `user:${user.id}`);
  return noContent();
}

// POST /v1/me/password {key, newKey} -> 204. The salt stays; every other session of the user is ended.
export async function passwordRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const { key, newKey } = await readJson(request, JSON_LIMIT);
  if (!isKey(key) || !isKey(newKey)) return error(400, 'bad_key');
  const refused = await checkCurrentKey(env, request, user, key, 'password_change');
  if (refused) return refused;
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(await hmacHex(env.PEPPER, newKey), user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id),
  ]);
  await audit(env, user.id, 'auth.password_changed', `user:${user.id}`);
  return noContent();
}
