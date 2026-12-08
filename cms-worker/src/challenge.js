// Emailed sign-in codes (owner's decision 2026-12-09): every sign-in and every invite acceptance also needs a code
// sent to the person's own address. NIST SP 800-63B-4 does not count email as an authenticator, so the code is an
// EXTRA check next to the password and the phone code, never the only second step.
//
// A challenge is one code: 5 characters from the invite alphabet (31 symbols, no 0/O, 1/I/L), made without modulo
// bias, valid 10 minutes, bound to the person, the purpose ('login' or 'accept') and the device (SHA-256 of the app's
// device id). Only HMAC-SHA-256(PEPPER, challengeId + code) is stored (a plain hash of so few codes could be reversed).
// A try is counted on the challenge BEFORE comparing, in one statement that refuses a 6th (takeTry); the challenge is
// marked used by the statement that accepts it (claim), so two requests can never both use one code.
// Sending is limited per person (one email a minute: the open challenge is answered again instead; 5 an hour) and for
// the whole CMS (200 a day), all counted before the email goes out. A failed send deletes the challenge and answers
// 503 mail_unavailable; a transient failure is remembered for 10 minutes (a phone code + recovery code may then sign in
// without the email; see opensHatch).
import { json, error } from './http.js';
import { hmacHex, safeEqual, randomToken } from './crypto.js';
import { randomCode } from './auth.js';
import { sendMail, codeEmail } from './mail.js';
import { audit } from './audit.js';

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
export const CODE_TTL_MS = 10 * MIN;
export const MAX_TRIES = 5;
const RESEND_MS = MIN;
const PER_HOUR = 5;
const PER_DAY = 200;
export const FAIL_GRACE_MS = 10 * MIN;
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;

// The app's device id: 32 random bytes, base64url (43 characters). Only its SHA-256 is ever stored.
export const isDeviceId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
// A challenge id as made below: 16 random bytes, base64url (22 characters).
export const isChallengeId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(s);

const codeHash = (env, id, code) => hmacHex(env.PEPPER, id + code);
const today = (now) => new Date(now).toISOString().slice(0, 10);
const wait = (retryAfter) => json({ error: 'code_wait', retryAfter: Math.max(1, Math.ceil(retryAfter / 1000)) }, 429);
const needed = (id, need, resendMs) => json({ error: 'code_needed', challenge: id, need, resendIn: Math.max(1, Math.ceil(resendMs / 1000)) }, 401);

// What the final step must carry: the email code always; the phone code when the person's TOTP is on (sign-in only).
export const needOf = (u, purpose) => ({ totp: purpose === 'login' && u.totp_on === 1, email: true });

// Only transient send failures let the phone + recovery code stand in for the email (an ALLOW-list): Cloudflare's rate
// or daily limit (E_RATE_LIMIT_EXCEEDED, E_DAILY_LIMIT_EXCEEDED) and E_UNKNOWN (what sendMail records when the thrown
// error had no code: a network error). Every other code (an unverified address, the plan, the sender or domain, a
// missing binding or MAIL_FROM, a malformed message, the CMS's own daily cap, any code not listed) opens nothing: the
// owner fixes the setup.
const TRANSIENT = new Set(['E_RATE_LIMIT_EXCEEDED', 'E_DAILY_LIMIT_EXCEEDED', 'E_UNKNOWN']);
export const opensHatch = (code) => TRANSIENT.has(code);

// A failed send: audited with the error code only (never the address); remembered for 10 minutes (the phone code +
// a recovery code may then stand in for the email) only when the failure is transient.
export async function mailFailed(env, userId, code, now) {
  if (opensHatch(code)) await env.DB.prepare("INSERT INTO mail_log (user_id, kind, at) VALUES (?, 'fail', ?)").bind(userId, now).run();
  await audit(env, userId, 'mail.fail', userId == null ? null : `user:${userId}`, { code });
}

// True when a send to this person failed in the last 10 minutes with a transient error.
export async function mailFailedRecently(env, userId, now) {
  const row = await env.DB.prepare("SELECT 1 AS x FROM mail_log WHERE user_id = ? AND kind = 'fail' AND at > ? LIMIT 1")
    .bind(userId, now - FAIL_GRACE_MS).first();
  return row != null;
}

// Counts one email against the CMS's daily total, before it is sent. False when the day's 200 are used.
export async function countDaily(env, now) {
  const row = await env.DB.prepare(
    'INSERT INTO mail_daily (day, n) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET n = n + 1 WHERE n < ? RETURNING n',
  ).bind(today(now), PER_DAY).first();
  return row != null;
}

// Answers the first step (the right key, no codes yet): the open challenge of the last minute again (no email), or a
// new challenge and its email. Returns a Response: 401 code_needed {challenge, need, resendIn}, 429 code_wait
// {retryAfter} (a code went to this person in the last minute for another device or purpose, or 5 in the last hour),
// or 503 mail_unavailable (the daily total is used up, or the send failed).
export async function issueCode(env, u, purpose, deviceHash, deviceName, now) {
  const need = needOf(u, purpose);
  const open = await env.DB.prepare(
    `SELECT id, sent_at FROM login_challenges WHERE user_id = ? AND purpose = ? AND device_hash = ? AND used_at IS NULL
       AND expires_at > ? AND tries < ? AND sent_at > ? ORDER BY sent_at DESC LIMIT 1`,
  ).bind(u.id, purpose, deviceHash, now, MAX_TRIES, now - RESEND_MS).first();
  if (open) return needed(open.id, need, open.sent_at + RESEND_MS - now);

  // The person's slot, in one statement: none in the last minute and fewer than 5 in the last hour.
  const slot = await env.DB.prepare(
    `INSERT INTO mail_log (user_id, kind, at) SELECT ?1, 'code', ?2
     WHERE NOT EXISTS (SELECT 1 FROM mail_log WHERE user_id = ?1 AND kind = 'code' AND at > ?2 - ?3)
       AND (SELECT COUNT(*) FROM mail_log WHERE user_id = ?1 AND kind = 'code' AND at > ?2 - ?4) < ?5
     RETURNING id`,
  ).bind(u.id, now, RESEND_MS, HOUR, PER_HOUR).first();
  if (!slot) {
    const { results } = await env.DB.prepare("SELECT at FROM mail_log WHERE user_id = ? AND kind = 'code' AND at > ? ORDER BY at DESC")
      .bind(u.id, now - HOUR).all();
    const ats = results.map((r) => r.at);
    let until = ats.length ? ats[0] + RESEND_MS : now + 1000;
    if (ats.length >= PER_HOUR) until = Math.max(until, ats[PER_HOUR - 1] + HOUR);
    return wait(until - now);
  }
  if (!(await countDaily(env, now))) {
    await mailFailed(env, u.id, 'E_DAILY_LIMIT_CMS', now);
    return error(503, 'mail_unavailable');
  }

  const id = randomToken(16);
  const code = randomCode(5);
  await env.DB.batch([
    // one open code per person, purpose and device: a new one replaces the earlier code of the SAME device only (so
    // someone with the password elsewhere cannot cancel the real person's code; its tries stay in the lockout count)
    env.DB.prepare('UPDATE login_challenges SET used_at = ? WHERE user_id = ? AND purpose = ? AND device_hash = ? AND used_at IS NULL')
      .bind(now, u.id, purpose, deviceHash),
    env.DB.prepare('DELETE FROM login_challenges WHERE expires_at < ?').bind(now - DAY),
    env.DB.prepare('DELETE FROM mail_log WHERE at < ?').bind(now - DAY),
    env.DB.prepare('DELETE FROM mail_daily WHERE day < ?').bind(today(now - DAY)),
    env.DB.prepare(
      'INSERT INTO login_challenges (id, user_id, purpose, code_hash, device_hash, sent_at, expires_at, tries) VALUES (?, ?, ?, ?, ?, ?, ?, 0)',
    ).bind(id, u.id, purpose, await codeHash(env, id, code), deviceHash, now, now + CODE_TTL_MS),
  ]);
  const sent = await sendMail(env, { to: u.email, ...codeEmail({ code, device: deviceName, at: now }) });
  if (!sent.ok) {
    await env.DB.prepare('DELETE FROM login_challenges WHERE id = ?').bind(id).run();
    await mailFailed(env, u.id, sent.code, now);
    return error(503, 'mail_unavailable');
  }
  // the email works again: an open phone + recovery hatch for this person is closed
  await env.DB.prepare("DELETE FROM mail_log WHERE user_id = ? AND kind = 'fail'").bind(u.id).run();
  return needed(id, need, RESEND_MS);
}

// Counts one try on the challenge, in one statement, before any comparison: only an open challenge (not used, not
// expired, fewer than 5 tries) of this person, purpose and device. Returns the row, or null (the caller answers
// code_expired and counts a failed sign-in try).
export function takeTry(env, id, userId, purpose, deviceHash, now) {
  return env.DB.prepare(
    `UPDATE login_challenges SET tries = tries + 1
     WHERE id = ? AND user_id = ? AND purpose = ? AND device_hash = ? AND used_at IS NULL AND expires_at > ? AND tries < ?
     RETURNING id, code_hash`,
  ).bind(id, userId, purpose, deviceHash, now, MAX_TRIES).first();
}

// The typed code (any case, spaces and dashes ignored) against the challenge, in constant time. A character outside
// the alphabet is simply wrong (the try is already counted).
export async function codeMatches(env, ch, typed) {
  if (typeof typed !== 'string') return false;
  const norm = typed.toUpperCase().replace(/[\s-]+/g, '');
  const given = await codeHash(env, ch.id, CODE_RE.test(norm) ? norm : '?????');
  return safeEqual(given, ch.code_hash) && CODE_RE.test(norm);
}

// Marks the challenge used, only if it is still open: of two requests with one code, only one gets true.
export async function claim(env, ch, now) {
  const row = await env.DB.prepare('UPDATE login_challenges SET used_at = ? WHERE id = ? AND code_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING id')
    .bind(now, ch.id, ch.code_hash, now).first();
  return row != null;
}
