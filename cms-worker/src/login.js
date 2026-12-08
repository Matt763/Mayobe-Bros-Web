// Signing in: login with password key, the emailed code and the phone code (or a recovery code), unlock, logout and
// password change.
// Kept apart from auth.js (salts and invites) so neither file grows too long.
//
// The lockout itself (reserve, fail, succeeded) is in lockout.js.
import { json, error, readJson, noContent } from './http.js';
import { hmacHex, safeEqual, sha256Hex, totpCode, unseal } from './crypto.js';
import { normEmail, isKey, meOf } from './auth.js';
import { startSession, requireSession } from './session.js';
import { audit } from './audit.js';
import { oneLine } from './mail.js';
import { reserve, fail, succeeded, refund, lockKeys, lockedAnswer, netKey } from './lockout.js';
import { issueCode, takeTry, codeMatches, claim, needOf, isDeviceId, isChallengeId, mailFailedRecently } from './challenge.js';
import { rememberDevice, forgetNewDevice, newDeviceAlerts } from './devices.js';

export { netKey };

const JSON_LIMIT = 64 * 1024;
const NO_HASH = '0'.repeat(64); // compared against when there is no password, so every refusal does the same work
const DEVICE_MAX = 80;
const EMAIL_MAX = 254;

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

// '' when absent; for a string of at most 80 characters (trimmed) the name on one line (control characters, line
// breaks, C1 and line separators become spaces); otherwise null (bad request).
function deviceOf(d) {
  if (d === undefined) return '';
  if (typeof d !== 'string') return null;
  const t = d.trim();
  return t.length <= DEVICE_MAX ? oneLine(t, DEVICE_MAX) : null;
}

// POST /v1/auth/login, two steps (owner's decision 2026-12-09). Body {email, key, deviceId, device?, totp?, recovery?,
// emailCode?, challenge?}; deviceId (43 characters base64url) is required.
//   1. The right key and no challenge -> 401 {error: "code_needed", challenge, need: {totp, email: true}, resendIn}
//      and one email with a code (the open challenge of the last minute is answered again with no new email);
//      429 code_wait {retryAfter} when no new code may go out yet; 503 mail_unavailable when it cannot be sent.
//      The try is given back (code_needed counts nothing).
//   2. challenge + the codes -> {token, me}. Checked in this order, each failure a counted try of the lockout
//      (401 code_expired or code_wrong; never given back): the key, the challenge (open, this person's, this device's,
//      purpose login: else code_expired), the emailed code, then the phone code, then (after the challenge is claimed,
//      so a race loser never spends one) a recovery code. With TOTP on, two of the three are needed: emailCode + totp,
//      emailCode + recovery (lost phone), or totp + recovery (no email) ONLY within 10 minutes of a transient send
//      failure for this person (otherwise 401 code_needed, counted); without TOTP (first login, setup follows) the
//      emailCode alone. Too few -> 401 code_needed (not counted); all three, or a phone/recovery code with TOTP off ->
//      400 bad_request.
// totp + recovery WITHOUT a challenge is taken only within 10 minutes of a failed send to this person (the email
// could not go out); otherwise such a request is a first step.
export async function loginRoute(request, _m, env, ctx) {
  const body = await readJson(request, JSON_LIMIT);
  const { email, key, totp, recovery, emailCode, challenge, deviceId } = body;
  const device = deviceOf(body.device);
  if (typeof email !== 'string' || typeof key !== 'string' || device === null) return error(400, 'bad_request');
  for (const v of [totp, recovery, emailCode]) if (v !== undefined && typeof v !== 'string') return error(400, 'bad_request');
  if (!isDeviceId(deviceId) || (challenge !== undefined && !isChallengeId(challenge))) return error(400, 'bad_request');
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

  const totpOn = u.totp_on === 1;
  const secret = totpOn ? await openSecret(env, u) : null;
  if (totpOn && !secret) return (await fail(env, slots, now, u.id, 'totp_unreadable')).res;
  const deviceHash = await sha256Hex(deviceId);
  const giveBack = async () => { for (const s of slots) await refund(env, s.key); };
  const has = { e: emailCode !== undefined, t: totp !== undefined, r: recovery !== undefined };
  const wrong = async (reason, code = 'code_wrong') => (await fail(env, slots, now, u.id, reason, code)).res;

  if (challenge === undefined) {
    // The email could not be sent a moment ago: the phone code and a recovery code together stand in for it.
    if (totpOn && has.t && has.r && !has.e && (await mailFailedRecently(env, u.id, now))) {
      if (!(await useTotp(env, u, secret, totp, now))) return wrong('totp');
      if (!(await useRecovery(env, u, recovery, now))) return wrong('recovery');
      return finish(env, ctx, u, slots, now, { deviceHash, device, method: 'totp+recovery' });
    }
    await giveBack(); // code_needed counts nothing
    return issueCode(env, u, 'login', deviceHash, device, now);
  }

  const count = Number(has.e) + Number(has.t) + Number(has.r);
  if ((totpOn && count > 2) || (!totpOn && (has.t || has.r))) {
    await giveBack();
    return error(400, 'bad_request');
  }
  if ((totpOn && count < 2) || (!totpOn && !has.e)) {
    await giveBack();
    return json({ error: 'code_needed', challenge, need: needOf(u, 'login') }, 401);
  }
  // A recovery code stands in for the email code only after a real (transient) send failure: else counted, refused.
  if (!has.e && !(await mailFailedRecently(env, u.id, now))) {
    await fail(env, slots, now, u.id, 'recovery_for_email');
    return json({ error: 'code_needed', challenge, need: needOf(u, 'login') }, 401);
  }
  const ch = await takeTry(env, challenge, u.id, 'login', deviceHash, now);
  if (!ch) return wrong('email_code', 'code_expired');
  if (has.e && !(await codeMatches(env, ch, emailCode))) return wrong('email_code');
  if (has.t && !(await useTotp(env, u, secret, totp, now))) return wrong('totp');
  if (!(await claim(env, ch, now))) return wrong('email_code', 'code_expired');
  if (has.r && !(await useRecovery(env, u, recovery, now))) return wrong('recovery');
  const method = !totpOn ? 'email' : !has.e ? 'totp+recovery' : has.t ? 'totp+email' : 'recovery+email';
  return finish(env, ctx, u, slots, now, { deviceHash, device, method });
}

// Everything right: the device remembered (a new one alerts after the answer), the session started on it.
async function finish(env, ctx, u, slots, now, { deviceHash, device, method }) {
  const dev = await rememberDevice(env, u.id, deviceHash, device, now);
  // Only while the password checked is still the user's (a reset or deactivation may have landed since): else the
  // same answer as a wrong password.
  const token = await startSession(env, u.id, device, { pwHash: u.pw_hash, deviceId: dev.id });
  if (!token) {
    if (dev.isNew) await forgetNewDevice(env, dev.id, now);
    return (await fail(env, slots, now, u.id, 'password')).res;
  }
  await succeeded(env, slots);
  if (dev.isNew) await newDeviceAlerts(env, ctx, u, device, dev.id, now);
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
