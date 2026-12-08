// Signing in: login with password key (+ TOTP or a recovery code), lockouts, unlock, logout and password change.
// Kept apart from auth.js (salts and invites) so neither file grows too long.
//
// Lockout: every try is counted against two keys, the account (`acct:<email>`, also for emails nobody has) and
// the network (`net:<IPv4>` or `net:<IPv6 /64>`), BEFORE any password or code work, in one atomic statement per
// key (reserveOne). So at most 5 tries per key per window are ever checked, even when they arrive in parallel; the
// rest answer 429. A window starts at the first try; 15 minutes without a lock restart it. A failed 5th try locks the
// key for 900 s x 2^locks (capped at 24 hours). A locked key answers 429, even for the right key. A right key clears
// the account's count and lock (its `locks` kept, so a repeat offender keeps doubling; forgotten a day after the
// key's last window start or lock end) and gives the network its try back; `code_needed` gives both tries back.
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
const EMAIL_MAX = 254;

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

const lockMs = (locks) => Math.min(LOCK_BASE_MS * 2 ** Math.min(locks, 7), LOCK_MAX_MS);

// Takes one try on one key in ONE atomic statement, before any password or code work (so parallel requests cannot
// all pass a check made earlier). A locked key is left as it is. Otherwise the window is restarted when it is
// 15 minutes old or its lock has run out (`locks` is forgotten a day after the last window start or lock end),
// and n goes up by one. Returns { ok, counted, n, wait }: ok when the key is not locked and n <= 5.
async function reserveOne(env, key, now) {
  const row = await env.DB.prepare(
    `INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?1, 1, ?2, NULL, 0)
     ON CONFLICT(key) DO UPDATE SET
       locks = CASE WHEN until > ?2 THEN locks WHEN ?2 - MAX(first_at, COALESCE(until, 0)) > ?4 THEN 0 ELSE locks END,
       n = CASE WHEN until > ?2 THEN n WHEN first_at <= ?2 - ?3 OR until IS NOT NULL THEN 1 ELSE n + 1 END,
       first_at = CASE WHEN until > ?2 THEN first_at WHEN first_at <= ?2 - ?3 OR until IS NOT NULL THEN ?2 ELSE first_at END,
       until = CASE WHEN until > ?2 THEN until ELSE NULL END
     RETURNING n, until, locks`,
  ).bind(key, now, WINDOW_MS, LOCKS_FORGET_MS).first();
  if (row.until != null) return { ok: false, counted: false, n: row.n, wait: Math.ceil((row.until - now) / 1000) };
  // n > 5 without a lock: the 5th try of this window is still being checked; refuse with the lock it would start.
  if (row.n > MAX_FAILS) return { ok: false, counted: true, n: row.n, wait: lockMs(row.locks) / 1000 };
  return { ok: true, counted: true, n: row.n, wait: 0 };
}

const refund = (env, key) => env.DB.prepare('UPDATE login_fails SET n = MAX(n - 1, 0) WHERE key = ?').bind(key).run();
const clearAccount = (env, key) => env.DB.prepare('UPDATE login_fails SET n = 0, until = NULL WHERE key = ?').bind(key).run();

// Reserves a try on the account key, then the network key. If either refuses, every try taken here is given back
// and { wait } says how long; otherwise { slots: [{key, n}] } for fail() and the refunds.
async function reserve(env, keys, now) {
  const slots = [];
  for (const key of keys) {
    const r = await reserveOne(env, key, now);
    if (!r.ok) {
      if (r.counted) await refund(env, key);
      for (const s of slots) await refund(env, s.key);
      return { wait: Math.max(1, r.wait), account: key === keys[0] }; // account: the ACCOUNT key refused
    }
    slots.push({ key, n: r.n });
  }
  return { wait: 0, slots };
}

// The try failed and stays counted. The try that was the 5th of its window starts the lock (only once:
// `until IS NULL`). Audits; returns { res: 401 sign_in_failed, locked: whether this try locked the ACCOUNT key }.
async function fail(env, slots, now, userId, reason) {
  let locked = false;
  const account = slots[0].key;
  for (const s of slots) {
    if (s.n < MAX_FAILS) continue;
    const row = await env.DB.prepare(
      `UPDATE login_fails SET until = ?1 + MIN(?2 * (1 << MIN(locks, 7)), ?3), locks = locks + 1
       WHERE key = ?4 AND until IS NULL RETURNING locks`,
    ).bind(now, LOCK_BASE_MS, LOCK_MAX_MS, s.key).first();
    if (row) {
      if (s.key === account) locked = true;
      await audit(env, null, 'auth.locked', s.key, { locks: row.locks });
    }
  }
  await audit(env, null, 'auth.login_failed', userId ? `user:${userId}` : null, { reason });
  return { res: error(401, 'sign_in_failed'), locked };
}

// The key was right: the account's count and lock are cleared (its `locks` kept), the network gets its try back.
async function succeeded(env, slots) {
  await clearAccount(env, slots[0].key);
  await refund(env, slots[1].key);
}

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
  if (normEmail(email).length > EMAIL_MAX) return error(400, 'bad_request');

  const now = Date.now();
  // The try is taken BEFORE any password or code work; a locked or used-up key answers 429.
  const { wait, slots } = await reserve(env, lockKeys(request, email), now);
  if (wait) return lockedAnswer(wait);

  const u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(normEmail(email)).first();
  // Unknown email, no password yet, wrong key, inactive user: one path, the same HMAC and compare.
  const match = safeEqual(await hmacHex(env.PEPPER, key), u?.pw_hash ?? NO_HASH);
  if (!(match && u && u.pw_hash != null && u.active === 1)) return (await fail(env, slots, now, u?.id, 'password')).res;

  let method = 'password';
  if (u.totp_on === 1) {
    const secret = await openSecret(env, u);
    if (!secret) return (await fail(env, slots, now, u.id, 'totp_unreadable')).res;
    if (totp === undefined && recovery === undefined) {
      for (const s of slots) await refund(env, s.key); // code_needed counts nothing
      return error(401, 'code_needed');
    }
    method = totp !== undefined ? 'totp' : 'recovery';
    const ok = totp !== undefined ? await useTotp(env, u, secret, totp, now) : await useRecovery(env, u, recovery, now);
    if (!ok) return (await fail(env, slots, now, u.id, method)).res;
  }

  // Only while the password checked is still the user's (a reset or deactivation may have landed since): else the
  // same answer as a wrong password.
  const token = await startSession(env, u.id, device, { pwHash: u.pw_hash });
  if (!token) return (await fail(env, slots, now, u.id, 'password')).res;
  await succeeded(env, slots);
  await audit(env, u.id, 'auth.login', `user:${u.id}`, { method });
  return json({ token, me: meOf(u) });
}

// Checks the signed-in user's current key and/or second factor with the same reservation as login. `key`: checked
// when given. `code`: when true, a TOTP code (`totp`) or an unused recovery code (`recovery`) is also needed; with
// neither it answers 401 code_needed without counting a try. Returns null when right, else { res, locked }: res is the
// answer (429, or 401 counted); locked is true only for the ACCOUNT key (it refused with 429, or this failure locked
// it). A network-only lock (others on a shared network) is not the caller's doing. A wrong key never spends a code.
export async function checkCurrent(env, request, user, { key, code = false, totp, recovery }, reason) {
  if (code && totp === undefined && recovery === undefined) return { res: error(401, 'code_needed'), locked: false };
  const now = Date.now();
  const { wait, slots, account } = await reserve(env, lockKeys(request, user.email), now);
  if (wait) return { res: lockedAnswer(wait), locked: account };
  if (key !== undefined && !safeEqual(await hmacHex(env.PEPPER, key), user.pw_hash ?? NO_HASH)) return fail(env, slots, now, user.id, reason);
  if (code) {
    const secret = await openSecret(env, user);
    const ok = secret != null && (totp !== undefined ? await useTotp(env, user, secret, totp, now) : await useRecovery(env, user, recovery, now));
    if (!ok) return fail(env, slots, now, user.id, `${reason}_code`);
  }
  await succeeded(env, slots);
  return null;
}

// One try counted like a sign-in try for the signed-in user, around any check: `check(now)` runs only after the try is
// reserved and returns true when right. Returns null when right, else { res, locked } as checkCurrent does (429 when
// locked; a wrong answer is counted, may start a lock and answers 401 sign_in_failed, which the caller may reword).
export async function countedTry(env, request, user, reason, check) {
  const now = Date.now();
  const { wait, slots, account } = await reserve(env, lockKeys(request, user.email), now);
  if (wait) return { res: lockedAnswer(wait), locked: account };
  if (!(await check(now))) return fail(env, slots, now, user.id, reason);
  await succeeded(env, slots);
  return null;
}

// The optional totp and recovery fields of a body: strings or absent. False when either has another type.
export const codesOk = (b) => (b.totp === undefined || typeof b.totp === 'string') && (b.recovery === undefined || typeof b.recovery === 'string');

// POST /v1/auth/unlock {key} (signed in) -> 204, or 401 sign_in_failed (counts toward the lockout).
// The lock screen protects the token too: an unlock refused because the ACCOUNT is locked, or one whose failure locks
// the account, ends this session. A network-only lock answers 429 and keeps the session.
export async function unlockRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const { key } = await readJson(request, JSON_LIMIT);
  if (!isKey(key)) return error(400, 'bad_key');
  const refused = await checkCurrent(env, request, user, { key }, 'unlock');
  if (!refused) return noContent();
  if (refused.locked) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
  return refused.res;
}

// POST /v1/auth/logout -> 204, the session deleted.
export async function logoutRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
  await audit(env, user.id, 'auth.logout', `user:${user.id}`);
  return noContent();
}

// POST /v1/me/password {key, newKey, totp?, recovery?} -> 204. With TOTP on, a current code or an unused recovery
// code is needed too (401 code_needed without one; a wrong one counts like a wrong key). The salt stays; every other
// session of the user is ended.
export async function passwordRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const body = await readJson(request, JSON_LIMIT);
  const { key, newKey, totp, recovery } = body;
  if (!codesOk(body)) return error(400, 'bad_request');
  if (!isKey(key) || !isKey(newKey)) return error(400, 'bad_key');
  const refused = await checkCurrent(env, request, user, { key, code: user.totp_on === 1, totp, recovery }, 'password_change');
  if (refused) return refused.res;
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(await hmacHex(env.PEPPER, newKey), user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id),
  ]);
  await audit(env, user.id, 'auth.password_changed', `user:${user.id}`);
  return noContent();
}
