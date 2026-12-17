// The sign-in lockout, shared by sign-in, invite acceptance and the checks of a signed-in user (password change, new
// authenticator, new backup OTPs). Unlocking a locked app does NOT go through it (login.js unlockRoute has its own
// count per session), so someone hammering a public address can never sign out an open app.
//
// Every try is counted, BEFORE any password or OTP work, in one atomic statement per key (reserveOne), against:
//   - the account, `acct:<email>` (also for emails nobody has): 10 failed tries per 15-minute window, then a lock of
//     15 minutes x 2^locks, capped at 1 hour (owner's decision 2026-12-09, audit H-1);
//   - the network, `net:<IPv4>` or `net:<IPv6 /64>`: 5 failed tries per window, then 15 minutes x 2^locks, capped at
//     24 hours.
// So at most that many tries per key per window are ever checked, even in parallel; the rest answer 429. A window
// starts at the first try; 15 minutes without a lock restart it. A locked key answers 429, even for the right
// password. `locks` (the doubling) is forgotten a day after the key's last window start or lock end. A successful FULL
// sign-in clears the account's count, lock and doubling; any other success clears the count and the lock (the doubling
// is kept). The network gets its try back on any success. A step that only asks for the next OTP gives every try back.
// When an account lock starts, the person (and the owner, for a team member) is emailed, at most once a day per kind
// (wrong passwords, or the right password with wrong OTPs). Separately, 100 consecutive wrong OTPs after the right
// password lock the account until the owner clears it (NIST SP 800-63B-4 3.2.2; users.otp_fails, otp_locked_at).
import { json, error } from './http.js';
import { audit } from './audit.js';
import { hmacHex } from './crypto.js';
import { securityNotice } from './devices.js';

const WINDOW_MS = 15 * 60 * 1000;
const LOCK_BASE_MS = 900 * 1000;
const LOCKS_FORGET_MS = 24 * 3600 * 1000;
const NOTICE_EVERY_MS = 24 * 3600 * 1000; // at most one "several sign-in attempts failed" email a day per person
const RULES = {
  acct: { max: 10, cap: 3600 * 1000 },
  net: { max: 5, cap: 24 * 3600 * 1000 },
};
// `acct:<email>` is a REAL account (found by the name it signs in with); `anon:<name as typed>` is a name that found nobody,
// which includes the email of an account that has a username (that account is reached only by its username). Both follow
// the account rule, and neither can collide with the other, so the two forms never share a budget and nothing here says
// which names are real (design 2026-12-14, "reachable only by its username").
export const isAccountKey = (key) => key.startsWith('acct:') || key.startsWith('anon:');
const ruleOf = (key) => (isAccountKey(key) ? RULES.acct : RULES.net);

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

export const accountKey = (email) => `acct:${email.trim().toLowerCase()}`;
export const requestNet = (request) => netKey(request.headers.get('cf-connecting-ip'));
export const lockKeys = (request, email) => [accountKey(email), requestNet(request)];
// The key of a name that reaches nobody: `anon:` + HMAC(PEPPER, name as typed), so a fixed size, and what a stranger typed
// (maybe a password) is never stored or audited. Always computed (also for a found account) so every request does the same work.
export const anonKey = async (env, ident) => `anon:${await hmacHex(env.PEPPER, `anon:${String(ident).trim().toLowerCase()}`)}`;
// The keys of a sign-in or accept request: the NETWORK first (a network that is already locked is refused before a row for
// what it typed is made), then the real account's key when the name found one (`u`), else the `anon:` key.
export const lockKeysFor = (request, u, anon) => [requestNet(request), u ? accountKey(u.email) : anon];
export const lockedAnswer = (seconds) => json({ error: 'locked', retryAfter: seconds }, 429);

const lockMs = (key, locks) => Math.min(LOCK_BASE_MS * 2 ** Math.min(locks, 7), ruleOf(key).cap);

// Takes one try on one key in ONE atomic statement, before any password or OTP work (so parallel requests cannot
// all pass a check made earlier). A locked key is left as it is. Otherwise the window is restarted when it is
// 15 minutes old or its lock has run out (`locks` is forgotten a day after the last window start or lock end),
// and n goes up by one. Returns { ok, counted, n, wait }: ok when the key is not locked and n <= its maximum.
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
  // n over the maximum without a lock: the last try of this window is still being checked; refuse with its lock.
  if (row.n > ruleOf(key).max) return { ok: false, counted: true, n: row.n, wait: lockMs(key, row.locks) / 1000 };
  return { ok: true, counted: true, n: row.n, wait: 0 };
}

export const refund = (env, key) => env.DB.prepare('UPDATE login_fails SET n = MAX(n - 1, 0) WHERE key = ?').bind(key).run();

// Reserves a try on each key in order. If one refuses, every try taken here is given back and { wait, account } says
// how long and whether it was an ACCOUNT key; otherwise { slots: [{key, n}] } for fail(), succeeded() and the refunds.
export async function reserve(env, keys, now) {
  const slots = [];
  for (const key of keys) {
    const r = await reserveOne(env, key, now);
    if (!r.ok) {
      if (r.counted) await refund(env, key);
      for (const s of slots) await refund(env, s.key);
      return { wait: Math.max(1, r.wait), account: isAccountKey(key) };
    }
    slots.push({ key, n: r.n });
  }
  return { wait: 0, slots };
}

// Gives every try of these slots back (a step that only asks for the next OTP, or one that is nobody's fault).
export async function refundAll(env, slots) {
  for (const s of slots) await refund(env, s.key);
}

// The second-step failures that count toward the NIST SP 800-63B-4 3.2.2 ceiling (the password was right).
const SECOND_STEP = new Set(['totp_wrong', 'backup_wrong', 'email_otp_wrong']);
export const OTP_FAIL_MAX = 100;

// Runs the job after the answer when ctx is given (so the answer time does not depend on it), else now. Never throws.
function later(ctx, job) {
  const safe = job().catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(safe);
  else return safe;
  return undefined;
}

// Emails about a new account lock of user userId, unless the same kind went out in the last day: "lock_otp" when the
// right password was used with wrong OTPs since the last full sign-in (otp_fails > 0), else "lock" (wrong passwords).
async function lockNotice(env, userId, minutes, now) {
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first();
  if (!u || u.active !== 1) return;
  const kind = u.otp_fails > 0 ? 'lock_otp' : 'lock';
  const recent = await env.DB.prepare('SELECT 1 AS x FROM audit WHERE action = ? AND target = ? AND at > ? LIMIT 1')
    .bind(`notice.${kind}`, `user:${u.id}`, now - NOTICE_EVERY_MS).first();
  if (!recent) await securityNotice(env, null, u, kind, { minutes }); // already after the answer: sent right here
}

// One more consecutive second-step failure of user userId; the 100th locks the account until the owner clears it
// (audited auth.otp_locked, the person and the owner are emailed).
async function secondStepFailed(env, ctx, userId, now) {
  const row = await env.DB.prepare(
    `UPDATE users SET otp_fails = otp_fails + 1,
       otp_locked_at = CASE WHEN otp_locked_at IS NULL AND otp_fails + 1 >= ?2 THEN ?3 ELSE otp_locked_at END
     WHERE id = ?1 RETURNING *`,
  ).bind(userId, OTP_FAIL_MAX, now).first();
  if (row && row.otp_locked_at === now && row.otp_fails >= OTP_FAIL_MAX) {
    await audit(env, null, 'auth.otp_locked', `user:${userId}`, { fails: row.otp_fails });
    await securityNotice(env, ctx, row, 'otp_locked');
  }
}

// The try failed and stays counted. The try that was the last allowed of its window starts the lock (only once:
// `until IS NULL`). Audits (the reason only, never what was typed); a new ACCOUNT lock of a real user emails them.
// A wrong authenticator, backup or email OTP (code totp_wrong, backup_wrong, email_otp_wrong) also counts toward the
// 100-failure ceiling first. Emails go out after the answer when ctx is given.
// Returns { res: 401 <code> (sign_in_failed unless given), locked: whether this try locked an ACCOUNT key }.
export async function fail(env, slots, now, userId, reason, code = 'sign_in_failed', ctx = null) {
  let locked = false;
  if (userId && SECOND_STEP.has(code)) await secondStepFailed(env, ctx, userId, now);
  for (const s of slots) {
    const rule = ruleOf(s.key);
    if (s.n < rule.max) continue;
    const row = await env.DB.prepare(
      `UPDATE login_fails SET until = ?1 + MIN(?2 * (1 << MIN(locks, 7)), ?3), locks = locks + 1
       WHERE key = ?4 AND until IS NULL RETURNING locks, until`,
    ).bind(now, LOCK_BASE_MS, rule.cap, s.key).first();
    if (row) {
      await audit(env, null, 'auth.locked', s.key, { locks: row.locks });
      if (isAccountKey(s.key)) {
        locked = true;
        if (userId) await later(ctx, () => lockNotice(env, userId, Math.round((row.until - now) / 60000), now));
      }
    }
  }
  await audit(env, null, 'auth.login_failed', userId ? `user:${userId}` : null, { reason });
  return { res: error(401, code), locked };
}

// The check passed: every ACCOUNT key's count and lock are cleared (with full: also its doubling, after a full
// sign-in), every network key gets its try back.
export async function succeeded(env, slots, { full = false } = {}) {
  for (const s of slots) {
    if (isAccountKey(s.key)) {
      await env.DB.prepare(`UPDATE login_fails SET n = 0, until = NULL${full ? ', locks = 0' : ''} WHERE key = ?`).bind(s.key).run();
    } else {
      await refund(env, s.key);
    }
  }
}

// A plain per-network counter for a public lookup that is not a sign-in try (the salt route): `max` calls per `windowMs` per key,
// then refused until the window has passed (no doubling, no email, nothing refunded). One atomic statement, in the same
// table as the lockout (its keys start with "salt:"), so nothing else touches them. Returns { ok, wait } (wait in seconds).
export async function throttle(env, key, max, windowMs, now) {
  const row = await env.DB.prepare(
    `INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?1, 1, ?2, NULL, 0)
     ON CONFLICT(key) DO UPDATE SET
       n = CASE WHEN first_at <= ?2 - ?3 THEN 1 ELSE n + 1 END,
       first_at = CASE WHEN first_at <= ?2 - ?3 THEN ?2 ELSE first_at END
     RETURNING n, first_at`,
  ).bind(key, now, windowMs).first();
  return row.n <= max ? { ok: true, wait: 0 } : { ok: false, wait: Math.max(1, Math.ceil((row.first_at + windowMs - now) / 1000)) };
}
// Old rows: nothing needs them after two days without a try (a lock that is still running is kept). Run daily by the cron.
export const purgeLoginFails = (env, now) => env.DB.prepare(
  'DELETE FROM login_fails WHERE first_at < ?1 AND (until IS NULL OR until < ?2)',
).bind(now - 2 * 24 * 3600 * 1000, now).run();
export const saltKey = (request) => `salt:${requestNet(request)}`;
