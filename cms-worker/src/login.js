// Signing in (password, authenticator OTP or a backup OTP, and the email OTP when the device needs one), unlock,
// logout and password change. Kept apart from auth.js (salts and invites) so neither file grows too long.
//
// The lockout itself (reserve, fail, succeeded) is in lockout.js, the challenges and the email OTP in challenge.js.
// Error ids keep the internal word "code" nowhere a person reads it; the app turns each id into its own sentence.
import { json, error, readJson, noContent } from './http.js';
import { hmacHex, safeEqual, sha256Hex, totpCode, unseal, normOtp, backupHash, bootHash } from './crypto.js';
import { identOf, resolveUser, isKey, meOf } from './auth.js';
import { startFirstRun } from './first-run.js';
import { startSession, requireSession, SESSION_MS } from './session.js';
import { audit } from './audit.js';
import { oneLine } from './mail.js';
import { reserve, fail, succeeded, refundAll, lockKeys, lockKeysFor, anonKey, lockedAnswer, netKey } from './lockout.js';
import {
  openChallenge, openRow, bumpTry, toEmailStage, claimAt, issueEmail, takeTry, codeMatches, claim, isDeviceId, isChallengeId,
  mailFailedRecently,
} from './challenge.js';
import { passkeysRemainCheck, passkeysRemainNotice } from './passkey-guard.js';
import { rememberDevice, forgetNewDevice, newDeviceAlerts, deviceNeedsEmail, securityNotice } from './devices.js';

export { netKey };

const JSON_LIMIT = 64 * 1024;
const NO_HASH = '0'.repeat(64); // compared against when there is no password, so every refusal does the same work
const DEVICE_MAX = 80;
export const UNLOCK_TRIES = 5; // wrong passwords one session may give to unlock; the 5th ends it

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

// An authenticator OTP (spaces and dashes ignored) for this or a neighbouring 30 s step (RFC 6238, +-1 step), accepted
// only for a step later than the last one used. 'ok' (the step is recorded), 'used' (right, but that step or a later
// one was already used: another computer or a check a moment ago) or 'wrong'.
async function useTotp(env, u, secret, code, now) {
  const c = code.replace(/[\s-]+/g, '');
  if (!secret || !/^[0-9]{6}$/.test(c)) return 'wrong';
  const step = Math.floor(now / 30000);
  let matched = 0;
  for (const s of [step - 1, step, step + 1]) {
    if (safeEqual(await totpCode(secret, s * 30), c)) matched = s; // ascending: the latest matching step wins
  }
  if (!matched) return 'wrong';
  if (matched <= u.totp_last_step) return 'used';
  const row = await env.DB.prepare('UPDATE users SET totp_last_step = ? WHERE id = ? AND totp_last_step < ? RETURNING id')
    .bind(matched, u.id, matched).first();
  return row ? 'ok' : 'used';
}

// A backup OTP (any case, spaces and dashes ignored), used at most once. Compared by its keyed hash.
async function useBackup(env, u, code, now) {
  const norm = normOtp(code);
  if (!norm) return false;
  const row = await env.DB.prepare('UPDATE recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL RETURNING user_id')
    .bind(now, u.id, await backupHash(env.PEPPER, u.id, norm)).first();
  return row != null;
}

// The "a backup OTP was used" notice, with how many are left.
async function backupUsedNotice(env, ctx, u) {
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').bind(u.id).first();
  await securityNotice(env, ctx, u, 'backup_used', { left: r?.n ?? 0 });
}

// '' when absent; for a string of at most 80 characters (trimmed) the name on one line (control characters, line
// breaks, C1 and line separators become spaces); otherwise null (bad request). cut: a longer name is cut to 80 instead
// (the invite acceptance always did that).
export function deviceOf(d, { cut = false } = {}) {
  if (d === undefined) return '';
  if (typeof d !== 'string') return null;
  const t = d.trim();
  return cut || t.length <= DEVICE_MAX ? oneLine(t, DEVICE_MAX) : null;
}

const otpNeededTotp = async (env, id, u, deviceHash, now) => json({
  error: 'otp_needed', challenge: id, stage: 'totp', need: { totp: true, email: await deviceNeedsEmail(env, u.id, deviceHash, now) },
}, 401);

// POST /v1/auth/login (owner's decisions 2026-12-09, 2026-12-14). Body {identifier, key, deviceId, deviceName?, challenge?,
// totp?, backup?, emailOtp?}; identifier is a username or an email (any case; the older field name `email` is still
// accepted, and when both are given they must be equal); deviceId (43 characters base64url) is required; at most one of
// totp, backup, emailOtp. Every request carries the key, checked first through the lockout (wrong key or unknown account:
// 401 sign_in_failed). The lockout belongs to the ACCOUNT, whichever name was typed: a username and its email share one
// budget (keyed by the account's email; an unknown name is keyed as typed).
//   0. The owner's first run: a person with no password yet whose first-run hash (users.bootstrap_hash, 24 hours, made by
//      scripts/owner-invite.mjs --first-run) matches the key, and no challenge or OTP in the request: 200 {stage:
//      "temp_password", maskedEmail, expiresIn: 900, resendIn: 300}; a temporary password was emailed to the account's own
//      address (first-run.js; the same answer when the email limits held it back or the send failed). Any other
//      request with a wrong, expired or used first-run key is an ordinary refusal: 401 sign_in_failed, counted.
//   1. No challenge: a new challenge. With the authenticator on: 401 {error: "otp_needed", challenge, stage: "totp",
//      need: {totp: true, email: <this device needs an email OTP>}}; NOTHING is emailed. Without it (first-login
//      setup follows): every device, known or new, gets 401 {error: "otp_needed", challenge, stage: "email",
//      need: {totp: false, email: true}}, still with no email: the next call with the challenge alone sends it (as
//      in 3).
//   A correct password on an account locked after 100 wrong OTPs in a row answers 403 account_locked (nothing checked
//   or sent; the owner clears it).
//   2. Stage "totp" + totp (or backup): checked (401 totp_wrong or backup_wrong, counted; 401 totp_used when that
//      authenticator OTP was already used, not counted). Then, when the device needs no email OTP, 200; else the email
//      OTP is sent now: 401 {error: "otp_needed", challenge, stage: "email", maskedEmail, expiresIn: 600, resendIn},
//      429 otp_wait {retryAfter, hourly}, or 503 mail_unavailable {backupAllowed}.
//   3. Stage "email" + emailOtp: 200, or 401 email_otp_wrong (counted) or email_otp_expired (not counted). With no OTP
//      at all the email OTP is sent again (the resend; same answers as in 2). Within 10 minutes of a transient send
//      failure the OTHER second factor (backup after totp, totp after backup) stands in for the email OTP; otherwise
//      such a try is counted and answers otp_needed.
// 200 {token, me, fullUntil}: fullUntil (ms) is when the session ends (the full sign-in + 24 hours). A step that only
// asks for the next OTP gives the lockout tries back; the full sign-in clears the account's count.
export async function loginRoute(request, _m, env, ctx) {
  const body = await readJson(request, JSON_LIMIT);
  const { key, totp, backup, emailOtp, challenge, deviceId } = body;
  const ident = identOf(body);
  const device = deviceOf(body.deviceName);
  if (!ident || typeof key !== 'string' || device === null) return error(400, 'bad_request');
  const given = [totp, backup, emailOtp].filter((v) => v !== undefined);
  if (given.some((v) => typeof v !== 'string') || given.length > 1) return error(400, 'bad_request');
  if (!isDeviceId(deviceId) || (challenge !== undefined && !isChallengeId(challenge))) return error(400, 'bad_request');
  if (challenge === undefined && given.length) return error(400, 'bad_request');
  if (!isKey(key)) return error(400, 'bad_key');

  const now = Date.now();
  const u = await resolveUser(env, ident);
  // The try is taken BEFORE any password or OTP work; a locked or used-up key answers 429. The account key is `acct:<email>` of
  // the account the name reaches (an account with a username is reached only by it, see REACH in auth.js); a name that
  // reaches nobody, including the email of a username account, is keyed `anon:<name as typed>`, so the two forms of one
  // account never share a budget and nothing here shows which names are real.
  const anon = await anonKey(env, ident); // always made, so a found and an unknown name do the same work
  const { wait, slots } = await reserve(env, lockKeysFor(request, u, anon), now);
  if (wait) return lockedAnswer(wait);

  // Unknown account, no password yet, wrong key, inactive user: one path, the same two HMACs and compares (the password's
  // and the owner's first run's), whatever exists.
  const match = safeEqual(await hmacHex(env.PEPPER, key), u?.pw_hash ?? NO_HASH);
  const firstRun = safeEqual(await bootHash(env.PEPPER, key), u?.bootstrap_hash ?? NO_HASH);
  if (!(match && u && u.pw_hash != null && u.active === 1)) {
    if (firstRun && u && u.role === 'owner' && u.active === 1 && u.pw_hash == null && u.bootstrap_hash != null && u.bootstrap_expires_at > now
      && challenge === undefined && !given.length) {
      return startFirstRun(env, u, slots, now);
    }
    return (await fail(env, slots, now, u?.id, 'password', undefined, ctx)).res;
  }
  // 100 wrong OTPs in a row locked the account until the owner clears it: nothing more is checked or sent.
  if (u.otp_locked_at != null) { await refundAll(env, slots); return error(403, 'account_locked'); }

  const totpOn = u.totp_on === 1;
  const secret = totpOn ? await openSecret(env, u) : null;
  if (totpOn && !secret) return (await fail(env, slots, now, u.id, 'totp_unreadable')).res;
  const deviceHash = await sha256Hex(deviceId);
  const giveBack = () => refundAll(env, slots);
  const wrong = async (reason, code) => (await fail(env, slots, now, u.id, reason, code, ctx)).res;
  const notCounted = async (status, code) => { await giveBack(); return error(status, code); };
  const done = (method, emailOk = false) => finish(env, ctx, u, slots, now, { deviceHash, device, method, emailOk });

  if (challenge === undefined) {
    await giveBack();
    if (!totpOn) {
      // Before first-login setup: no authenticator yet, so the email OTP is the second step on EVERY device (the
      // 30-day device rule applies only once the authenticator is on: no session from the password alone). Step 1
      // only announces it; NOTHING is sent until the next call (the challenge alone).
      const id = await openChallenge(env, u.id, 'login', deviceHash, 'email', now);
      return json({ error: 'otp_needed', challenge: id, stage: 'email', need: { totp: false, email: true } }, 401);
    }
    return otpNeededTotp(env, await openChallenge(env, u.id, 'login', deviceHash, 'totp', now), u, deviceHash, now);
  }

  const ch = await openRow(env, challenge, u.id, 'login', deviceHash, now);
  if (!ch || (ch.stage === 'email' && totpOn && !ch.factor)) return notCounted(401, emailOtp !== undefined ? 'email_otp_expired' : 'challenge_expired');

  if (ch.stage === 'totp') {
    if (emailOtp !== undefined) return notCounted(400, 'bad_request');
    if (!given.length) {
      await giveBack();
      return otpNeededTotp(env, ch.id, u, deviceHash, now);
    }
    let factor = 'totp';
    if (totp !== undefined) {
      const t = await useTotp(env, u, secret, totp, now);
      if (t === 'used') return notCounted(401, 'totp_used');
      if (t === 'wrong') {
        await bumpTry(env, ch.id);
        return wrong('totp', 'totp_wrong');
      }
    } else {
      if (!(await useBackup(env, u, backup, now))) {
        await bumpTry(env, ch.id);
        return wrong('backup', 'backup_wrong');
      }
      factor = 'backup';
      await backupUsedNotice(env, ctx, u);
    }
    if (!(await deviceNeedsEmail(env, u.id, deviceHash, now))) {
      if (!(await claimAt(env, ch.id, 'totp', now))) return notCounted(401, 'challenge_expired');
      return done(factor);
    }
    if (!(await toEmailStage(env, ch.id, factor, now))) return notCounted(401, 'challenge_expired');
    await giveBack();
    return issueEmail(env, u, ch.id, 'login', device, now);
  }

  // stage 'email'
  if (!given.length) {
    await giveBack(); // the resend
    return issueEmail(env, u, ch.id, 'login', device, now);
  }
  if (emailOtp === undefined) {
    // The other second factor in place of the email OTP: only after a real, transient send failure.
    const other = ch.factor === 'totp' ? backup : ch.factor === 'backup' ? totp : undefined;
    if (other === undefined) return notCounted(400, 'bad_request');
    if (!(await mailFailedRecently(env, u.id, now))) {
      await fail(env, slots, now, u.id, 'backup_for_email', undefined, ctx);
      return json({ error: 'otp_needed', challenge: ch.id, stage: 'email' }, 401);
    }
    if (ch.factor === 'backup') {
      const t = await useTotp(env, u, secret, totp, now);
      if (t === 'used') return notCounted(401, 'totp_used');
      if (t === 'wrong') {
        await bumpTry(env, ch.id);
        return wrong('totp', 'totp_wrong');
      }
      if (!(await claimAt(env, ch.id, 'email', now))) return notCounted(401, 'email_otp_expired');
    } else {
      // claimed first, so a request that loses a race never spends a backup OTP
      if (!(await claimAt(env, ch.id, 'email', now))) return notCounted(401, 'email_otp_expired');
      if (!(await useBackup(env, u, backup, now))) return wrong('backup', 'backup_wrong');
      await backupUsedNotice(env, ctx, u);
    }
    return done('totp+backup');
  }
  const t = await takeTry(env, ch.id, u.id, 'login', deviceHash, now);
  if (!t) return notCounted(401, 'email_otp_expired');
  if (!(await codeMatches(env, t, emailOtp))) return wrong('email_otp', 'email_otp_wrong');
  if (!(await claim(env, t, now))) return notCounted(401, 'email_otp_expired');
  return done(t.factor ? `${t.factor}+email` : 'email', true);
}

// Everything right: the device remembered (emailOk: an email OTP was accepted on it now; a new one alerts after the
// answer), the session started on it, the account's lockout count and doubling cleared.
export async function finish(env, ctx, u, slots, now, { deviceHash, device, method, emailOk, guard = null }) {
  const dev = await rememberDevice(env, u.id, deviceHash, device, now, emailOk);
  // Only while the password checked is still the user's (a reset or deactivation may have landed since): else the
  // same answer as a wrong password.
  const token = await startSession(env, u.id, device, { pwHash: u.pw_hash, deviceId: dev.id, now, guard });
  if (!token) {
    if (dev.isNew) await forgetNewDevice(env, dev.id, now);
    return (await fail(env, slots, now, u.id, guard ? 'passkey' : 'password', undefined, ctx)).res;
  }
  await succeeded(env, slots, { full: true });
  await env.DB.prepare('UPDATE users SET otp_fails = 0 WHERE id = ? AND otp_fails != 0').bind(u.id).run();
  if (dev.isNew) await newDeviceAlerts(env, ctx, u, device, dev.id, now);
  await audit(env, u.id, 'auth.login', `user:${u.id}`, { method });
  return json({ token, me: meOf(u), fullUntil: now + SESSION_MS });
}

// Checks the signed-in user's current key and/or second factor with the same reservation as login. `key`: checked
// when given. `code`: when true, an authenticator OTP (`totp`) or an unused backup OTP (`backup`) is also needed; with
// neither it answers 401 otp_needed without counting a try. Returns null when right, else { res, locked }: res is the
// answer (429; 401 sign_in_failed, totp_wrong or backup_wrong, counted; 401 totp_used, not counted); locked is true
// only for the ACCOUNT key. A wrong key never spends an OTP. A backup OTP used here sends the "backup OTP used" notice.
export async function checkCurrent(env, request, user, { key, code = false, totp, backup }, reason, ctx = null) {
  if (code && totp === undefined && backup === undefined) return { res: error(401, 'otp_needed'), locked: false };
  if (code && totp !== undefined && backup !== undefined) return { res: error(400, 'bad_request'), locked: false };
  const now = Date.now();
  const { wait, slots, account } = await reserve(env, lockKeys(request, user.email), now);
  if (wait) return { res: lockedAnswer(wait), locked: account };
  if (key !== undefined && !safeEqual(await hmacHex(env.PEPPER, key), user.pw_hash ?? NO_HASH)) return fail(env, slots, now, user.id, reason, undefined, ctx);
  if (code && user.otp_locked_at != null) {
    await refundAll(env, slots);
    return { res: error(403, 'account_locked'), locked: false };
  }
  let usedBackup = false;
  if (code) {
    const secret = await openSecret(env, user);
    if (totp !== undefined) {
      const t = await useTotp(env, user, secret, totp, now);
      if (t === 'used') {
        await refundAll(env, slots);
        return { res: error(401, 'totp_used'), locked: false };
      }
      if (t === 'wrong') return fail(env, slots, now, user.id, `${reason}_totp`, 'totp_wrong', ctx);
    } else {
      if (secret == null || !(await useBackup(env, user, backup, now))) return fail(env, slots, now, user.id, `${reason}_backup`, 'backup_wrong', ctx);
      usedBackup = true;
    }
  }
  await succeeded(env, slots);
  if (usedBackup) await backupUsedNotice(env, ctx, user);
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

// The optional totp and backup fields of a body: strings or absent. False when either has another type.
export const codesOk = (b) => (b.totp === undefined || typeof b.totp === 'string') && (b.backup === undefined || typeof b.backup === 'string');

// POST /v1/auth/unlock {key} (signed in, also while the session is locked by the 1-hour idle limit) -> 200 {ok: true,
// fullUntil}, or 401 {error: "unlock_failed", left}. The account lockout does NOT apply (someone hammering the address
// must not sign out an open app): each session has its own count, a right password resets it, and the 5th wrong one
// ends the session (401 {error: "session_ended", reason: "unlock"}). After the daily limit only a full sign-in helps
// (requireSession answers session_ended daily).
export async function unlockRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true, allowLocked: true });
  const { key } = await readJson(request, JSON_LIMIT);
  if (!isKey(key)) return error(400, 'bad_key');
  const now = Date.now();
  if (safeEqual(await hmacHex(env.PEPPER, key), user.pw_hash ?? NO_HASH)) {
    await env.DB.batch([
      env.DB.prepare('UPDATE sessions SET unlock_fails = 0, seen_at = ? WHERE id = ?').bind(now, session.id),
      env.DB.prepare('UPDATE devices SET last_at = ? WHERE id = ? AND last_at < ?').bind(now, session.device_id, now),
    ]);
    return json({ ok: true, fullUntil: session.expires_at });
  }
  const row = await env.DB.prepare('UPDATE sessions SET unlock_fails = unlock_fails + 1 WHERE id = ? RETURNING unlock_fails').bind(session.id).first();
  const left = UNLOCK_TRIES - (row?.unlock_fails ?? UNLOCK_TRIES);
  await audit(env, user.id, 'auth.unlock_failed', `user:${user.id}`, { left: Math.max(left, 0) });
  if (left > 0) return json({ error: 'unlock_failed', left }, 401);
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
  await audit(env, user.id, 'auth.unlock_ended', `user:${user.id}`, {});
  return json({ error: 'session_ended', reason: 'unlock' }, 401);
}

// POST /v1/auth/logout -> 204, the session deleted (also while it is locked).
export async function logoutRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true, allowLocked: true });
  await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
  await audit(env, user.id, 'auth.logout', `user:${user.id}`);
  return noContent();
}

// POST /v1/me/password {key, newKey, totp?, backup?} -> 204. With the authenticator on, a current authenticator OTP or
// an unused backup OTP is needed too (401 otp_needed without one; a wrong one counts like a wrong key). The salt stays;
// every other session of the user is ended; the person (and the owner) gets the "password changed" notice.
export async function passwordRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const body = await readJson(request, JSON_LIMIT);
  const { key, newKey, totp, backup } = body;
  if (!codesOk(body)) return error(400, 'bad_request');
  if (!isKey(key) || !isKey(newKey)) return error(400, 'bad_key');
  const refused = await checkCurrent(env, request, user, { key, code: user.totp_on === 1, totp, backup }, 'password_change', ctx);
  if (refused) return refused.res;
  const remain = await passkeysRemainCheck(env, user.id); // passkeys stay after a change of one's own password: say so (fail closed)
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pw_hash = ? WHERE id = ?').bind(await hmacHex(env.PEPPER, newKey), user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id),
  ]);
  await audit(env, user.id, 'auth.password_changed', `user:${user.id}`);
  await securityNotice(env, ctx, user, 'password');
  if (remain) await passkeysRemainNotice(env, ctx, user.id);
  return noContent();
}
