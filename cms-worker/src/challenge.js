// Sign-in challenges and the email one-time password (OTP) (owner's decisions 2026-12-09, updated after the audit).
// NIST SP 800-63B-4 does not count email as an authenticator, so the email OTP is an EXTRA check next to the password
// and the authenticator OTP, asked only on a new device (or one whose last email OTP is older than 30 days) and at
// every invite acceptance.
//
// A challenge is one sign-in in progress, bound to the person, the purpose ('login' or 'accept') and the device
// (SHA-256 of the app's device id), valid 10 minutes. A login challenge is made after the password alone, at stage
// 'totp', with NO email (code_hash ''); once the authenticator OTP or a backup OTP was accepted it moves to stage
// 'email' (factor records which one) when the device needs an email OTP, and only then is the email sent. An accept
// challenge starts at stage 'email'.
// The email OTP: 5 characters from the invite alphabet (31 symbols, no 0/O, 1/I/L), made without modulo bias, valid
// 10 minutes. Only HMAC-SHA-256(PEPPER, challengeId + OTP) is stored. A try is counted on the challenge BEFORE comparing,
// in one statement that refuses a 6th (takeTry); the challenge is marked used by the statement that accepts it (claim),
// so two requests can never both use one OTP.
// Sending is limited per person (one email a minute, 5 an hour) and for the whole CMS (200 a day), all counted before
// the email goes out. A failed send answers 503 mail_unavailable; a transient failure (mail.js TRANSIENT_MAIL) is
// remembered for 10 minutes, and then the other second factor (a backup OTP after the authenticator OTP, or the
// reverse) may stand in for the email OTP (see opensHatch).
import { json, error } from './http.js';
import { hmacHex, safeEqual, randomToken } from './crypto.js';
import { randomCode } from './auth.js';
import { sendMail, codeEmail, TRANSIENT_MAIL } from './mail.js';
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
const MAX_LIFE_MS = 20 * MIN; // no resend keeps a challenge open longer than this after it was made
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;

// The app's device id: 32 random bytes, base64url (43 characters). Only its SHA-256 is ever stored.
export const isDeviceId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{43}$/.test(s);
// A challenge id as made below: 16 random bytes, base64url (22 characters).
export const isChallengeId = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(s);

const codeHash = (env, id, code) => hmacHex(env.PEPPER, id + code);
const today = (now) => new Date(now).toISOString().slice(0, 10);
const secs = (ms) => Math.max(1, Math.ceil(ms / 1000));

// "m•••@g•••.com": the first character of the address and of the domain, and the domain's last part.
export function maskEmail(email) {
  const [local = '', domain = ''] = String(email).split('@');
  const parts = domain.split('.');
  const tld = parts.length > 1 ? `.${parts.at(-1)}` : '';
  return `${local.slice(0, 1)}•••@${domain.slice(0, 1)}•••${tld}`;
}

// Only transient send failures let the other second factor stand in for the email OTP (an ALLOW-list, mail.js
// TRANSIENT_MAIL: Cloudflare's rate or daily limit). Every other code, also E_UNKNOWN (an error without a code), an
// unverified address, the plan, the sender or domain, a missing binding or MAIL_FROM, a malformed message and the
// CMS's own daily cap, opens nothing: the owner fixes the setup.
export const opensHatch = (code) => TRANSIENT_MAIL.includes(code);

// A failed send: audited with the error code only (never the address); remembered for 10 minutes only when the
// failure is transient.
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

// Starts a challenge for the person, purpose and device at `stage` ('totp' or 'email'), with no email OTP yet. The
// earlier open challenge of the SAME device and purpose is closed (so someone with the password elsewhere cannot cancel
// the real person's challenge). Returns its id.
export async function openChallenge(env, userId, purpose, deviceHash, stage, now) {
  const id = randomToken(16);
  await env.DB.batch([
    env.DB.prepare('UPDATE login_challenges SET used_at = ? WHERE user_id = ? AND purpose = ? AND device_hash = ? AND used_at IS NULL')
      .bind(now, userId, purpose, deviceHash),
    env.DB.prepare('DELETE FROM login_challenges WHERE expires_at < ?').bind(now - DAY),
    env.DB.prepare(
      "INSERT INTO login_challenges (id, user_id, purpose, code_hash, device_hash, sent_at, expires_at, tries, stage) VALUES (?, ?, ?, '', ?, ?, ?, 0, ?)",
    ).bind(id, userId, purpose, deviceHash, now, now + CODE_TTL_MS, stage),
  ]);
  return id;
}

// The challenge `id` when it is open (not used, not expired, fewer than 5 tries) and belongs to this person, purpose
// and device; else null. Counts nothing.
export function openRow(env, id, userId, purpose, deviceHash, now) {
  return env.DB.prepare(
    `SELECT id, stage, factor, code_hash FROM login_challenges
     WHERE id = ? AND user_id = ? AND purpose = ? AND device_hash = ? AND used_at IS NULL AND expires_at > ? AND tries < ?`,
  ).bind(id, userId, purpose, deviceHash, now, MAX_TRIES).first();
}

// One wrong second factor at stage 'totp': counted on the challenge (5 end it).
export const bumpTry = (env, id) => env.DB.prepare('UPDATE login_challenges SET tries = tries + 1 WHERE id = ?').bind(id).run();

// Stage 'totp' passed with `factor` ('totp' or 'backup'): moves to stage 'email', whose email OTP has its own 5 tries. False when it is no longer open.
export async function toEmailStage(env, id, factor, now) {
  const row = await env.DB.prepare(
    "UPDATE login_challenges SET stage = 'email', factor = ?, tries = 0 WHERE id = ? AND stage = 'totp' AND used_at IS NULL AND expires_at > ? RETURNING id",
  ).bind(factor, id, now).first();
  return row != null;
}

// Marks the challenge used at `stage`, only if it is still open there: of two requests, only one gets true.
export async function claimAt(env, id, stage, now) {
  const row = await env.DB.prepare('UPDATE login_challenges SET used_at = ? WHERE id = ? AND stage = ? AND used_at IS NULL AND expires_at > ? RETURNING id')
    .bind(now, id, stage, now).first();
  return row != null;
}

// When the person may get the next email OTP: { ok: true } after taking the slot (one statement: none in the last
// minute and fewer than 5 in the last hour), else { retryAfter (ms), hourly (the hourly limit is what holds it) }.
async function takeSlot(env, userId, now) {
  const slot = await env.DB.prepare(
    `INSERT INTO mail_log (user_id, kind, at) SELECT ?1, 'code', ?2
     WHERE NOT EXISTS (SELECT 1 FROM mail_log WHERE user_id = ?1 AND kind = 'code' AND at > ?2 - ?3)
       AND (SELECT COUNT(*) FROM mail_log WHERE user_id = ?1 AND kind = 'code' AND at > ?2 - ?4) < ?5
     RETURNING id`,
  ).bind(userId, now, RESEND_MS, HOUR, PER_HOUR).first();
  if (slot) return { ok: true };
  const { results } = await env.DB.prepare("SELECT at FROM mail_log WHERE user_id = ? AND kind = 'code' AND at > ? ORDER BY at DESC")
    .bind(userId, now - HOUR).all();
  const ats = results.map((r) => r.at);
  const minute = ats.length ? ats[0] + RESEND_MS : now + 1000;
  const hour = ats.length >= PER_HOUR ? ats[PER_HOUR - 1] + HOUR : 0;
  return { ok: false, retryAfter: Math.max(minute, hour) - now, hourly: hour > minute };
}

// Sends a new email OTP for the open stage-'email' challenge `id` of user u ({id, email, totp_on}). Returns a
// Response: 401 otp_needed {challenge, stage: 'email', maskedEmail, expiresIn: 600, resendIn}; 429 otp_wait
// {retryAfter, hourly} when no new email OTP may go out yet; 503 mail_unavailable {backupAllowed} when the CMS's daily
// total is used up or the send failed (backupAllowed: a transient failure of a sign-in with the authenticator on, so
// the other second factor may now stand in); 401 email_otp_expired when the challenge closed meanwhile.
// A new email OTP replaces the earlier one of this challenge. The first one gives the challenge 10 minutes from now
// (never past 20 minutes from when it was made); a resend changes neither the end time nor the tries used.
export async function issueEmail(env, u, id, purpose, deviceName, now) {
  const slot = await takeSlot(env, u.id, now);
  if (!slot.ok) return json({ error: 'otp_wait', retryAfter: secs(slot.retryAfter), hourly: slot.hourly }, 429);
  if (!(await countDaily(env, now))) {
    await mailFailed(env, u.id, 'E_DAILY_LIMIT_CMS', now);
    return json({ error: 'mail_unavailable', backupAllowed: false }, 503);
  }
  const code = randomCode(5);
  const [, , , set] = await env.DB.batch([
    env.DB.prepare('DELETE FROM login_challenges WHERE expires_at < ?').bind(now - DAY),
    env.DB.prepare('DELETE FROM mail_log WHERE at < ?').bind(now - DAY),
    env.DB.prepare('DELETE FROM mail_daily WHERE day < ?').bind(today(now - DAY)),
    env.DB.prepare(
      "UPDATE login_challenges SET code_hash = ?, expires_at = CASE WHEN code_hash = '' THEN MIN(?, sent_at + ?) ELSE expires_at END WHERE id = ? AND stage = 'email' AND used_at IS NULL AND expires_at > ? RETURNING id",
    ).bind(await codeHash(env, id, code), now + CODE_TTL_MS, MAX_LIFE_MS, id, now),
  ]);
  if (!set?.results?.length) return error(401, 'email_otp_expired');
  const sent = await sendMail(env, { to: u.email, ...codeEmail({ code, device: deviceName, at: now, purpose }) });
  if (!sent.ok) {
    await env.DB.prepare("UPDATE login_challenges SET code_hash = '' WHERE id = ?").bind(id).run(); // the OTP never arrived
    await mailFailed(env, u.id, sent.code, now);
    return json({ error: 'mail_unavailable', backupAllowed: purpose === 'login' && u.totp_on === 1 && opensHatch(sent.code) }, 503);
  }
  // the email works again: an open hatch for this person is closed
  await env.DB.prepare("DELETE FROM mail_log WHERE user_id = ? AND kind = 'fail'").bind(u.id).run();
  return json({ error: 'otp_needed', challenge: id, stage: 'email', maskedEmail: maskEmail(u.email), expiresIn: CODE_TTL_MS / 1000, resendIn: RESEND_MS / 1000 }, 401);
}

// Counts one try on a stage-'email' challenge, in one statement, before any comparison: only an open challenge (not
// used, not expired, fewer than 5 tries) of this person, purpose and device. Returns the row, or null.
export function takeTry(env, id, userId, purpose, deviceHash, now) {
  return env.DB.prepare(
    `UPDATE login_challenges SET tries = tries + 1
     WHERE id = ? AND user_id = ? AND purpose = ? AND device_hash = ? AND stage = 'email' AND used_at IS NULL AND expires_at > ? AND tries < ?
     RETURNING id, code_hash, factor`,
  ).bind(id, userId, purpose, deviceHash, now, MAX_TRIES).first();
}

// The typed email OTP (any case, spaces and dashes ignored) against the challenge, in constant time. A character
// outside the alphabet is simply wrong (the try is already counted); a challenge whose email never went out ('')
// matches nothing.
export async function codeMatches(env, ch, typed) {
  if (typeof typed !== 'string') return false;
  const norm = typed.toUpperCase().replace(/[\s-]+/g, '');
  const given = await codeHash(env, ch.id, CODE_RE.test(norm) ? norm : '?????');
  return safeEqual(given, ch.code_hash) && CODE_RE.test(norm);
}

// Marks the stage-'email' challenge used, only if it still holds this OTP: of two requests with one OTP, only one
// gets true.
export async function claim(env, ch, now) {
  const row = await env.DB.prepare(
    "UPDATE login_challenges SET used_at = ? WHERE id = ? AND code_hash = ? AND code_hash != '' AND stage = 'email' AND used_at IS NULL AND expires_at > ? RETURNING id",
  ).bind(now, ch.id, ch.code_hash, now).first();
  return row != null;
}
