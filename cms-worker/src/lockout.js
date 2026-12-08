// The sign-in lockout, shared by sign-in, invite acceptance (its emailed code) and the checks of a signed-in user.
//
// Lockout: every try is counted against two keys, the account (`acct:<email>`, also for emails nobody has) and
// the network (`net:<IPv4>` or `net:<IPv6 /64>`), BEFORE any password or code work, in one atomic statement per
// key (reserveOne). So at most 5 tries per key per window are ever checked, even when they arrive in parallel; the
// rest answer 429. A window starts at the first try; 15 minutes without a lock restart it. A failed 5th try locks the
// key for 900 s x 2^locks (capped at 24 hours). A locked key answers 429, even for the right key. A right key clears
// the account's count and lock (its `locks` kept, so a repeat offender keeps doubling; forgotten a day after the
// key's last window start or lock end) and gives the network its try back; `code_needed` gives both tries back. A wrong emailed, phone or recovery code is a
// failed try like a wrong key (never given back), and a new emailed code never resets the count.
import { json, error } from './http.js';
import { audit } from './audit.js';

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const LOCK_BASE_MS = 900 * 1000;
const LOCK_MAX_MS = 24 * 3600 * 1000;
const LOCKS_FORGET_MS = 24 * 3600 * 1000;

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

export const lockKeys = (request, email) => [`acct:${email.trim().toLowerCase()}`, netKey(request.headers.get('cf-connecting-ip'))];
export const lockedAnswer = (seconds) => json({ error: 'locked', retryAfter: seconds }, 429);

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

export const refund = (env, key) => env.DB.prepare('UPDATE login_fails SET n = MAX(n - 1, 0) WHERE key = ?').bind(key).run();
const clearAccount = (env, key) => env.DB.prepare('UPDATE login_fails SET n = 0, until = NULL WHERE key = ?').bind(key).run();

// Reserves a try on the account key, then the network key. If either refuses, every try taken here is given back
// and { wait } says how long; otherwise { slots: [{key, n}] } for fail() and the refunds.
export async function reserve(env, keys, now) {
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
// `until IS NULL`). Audits; returns { res: 401 <code> (sign_in_failed unless given), locked: whether this try locked the ACCOUNT key }.
export async function fail(env, slots, now, userId, reason, code = 'sign_in_failed') {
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
  return { res: error(401, code), locked };
}

// The key was right: the account's count and lock are cleared (its `locks` kept), the network gets its try back.
export async function succeeded(env, slots) {
  await clearAccount(env, slots[0].key);
  await refund(env, slots[1].key);
}

