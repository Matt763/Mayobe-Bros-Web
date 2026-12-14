// The owner's first run and temporary passwords (owner's decisions 2026-12-14; docs/superpowers/specs/2026-12-14-first-run-and-password-policy-design.md).
//
// First run: scripts/owner-invite.mjs --first-run makes the owner's row with users.bootstrap_hash =
// HMAC(PEPPER, "boot:" + key), key = the Argon2id key of the owner's initial password, valid 24 hours. When the owner types
// their username and that password, POST /v1/auth/login (login.js) finds the first-run hash matching and calls
// startFirstRun: a temporary password is made, emailed to the account's own address (never to anything the request named)
// and the answer says so. The sign-in lockout counts every try that does NOT match exactly as it counts a wrong password,
// and a refusal takes the same statements and the same HMAC work as any other refusal, so nothing says which part was wrong
// or whether a first run exists.
//
// A temporary password is a row of `invites` with kind 'temp' (one credential per person): code_hash =
// HMAC(PEPPER, "tmp:" + text), 15 minutes (first run) or 24 hours (reset by the owner), one use. Wrong tries never kill it:
// the 5th starts a 5-minute cooldown in which every try is refused (the same generic answer), then it works again.
// POST /v1/temp-password/accept {identifier, tempPassword, key} checks it and stores the NEW password (the app derived its key
// with the account's salt, POST /v1/auth/salt), clears the temporary password and the first-run hash for good, ends every
// session and answers {ok: true, username}; the person then signs in as usual.
//
// Nothing here writes a password, a key or a temporary password to a log, a subject, the audit trail or an answer.
import { json, error, readJson } from './http.js';
import { hmacHex, safeEqual, tempHash, bootHash } from './crypto.js';
import { identOf, resolveUser, isKey } from './auth.js';
import { reserve, fail, succeeded, refundAll, requestNet, lockedAnswer } from './lockout.js';
import { sendMail, tempPasswordEmail } from './mail.js';
import { countDaily, maskEmail } from './challenge.js';
import { recordEnds } from './session.js';
import { audit } from './audit.js';
import { newTempPassword, TEMP_FIRST_RUN_MS, TEMP_MAX_TRIES, TEMP_COOLDOWN_MS } from './temp-password.js';

const JSON_LIMIT = 64 * 1024; // same as JSON_LIMIT in index.js (not imported: index.js imports this file)
const NO_HASH = '0'.repeat(64); // compared against when there is nothing to compare, so every refusal does the same work
const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
export const MAIL_GAP_MS = 5 * MIN; // first-run emails: at most one in this time ...
export const MAIL_PER_DAY = 5; // ... and this many in 24 hours, per person
const INPUT_MAX = 64; // a longer "temporary password" cannot be one

// The statement that makes (or replaces) a person's temporary password: one credential per person.
export const TEMP_UPSERT = `INSERT INTO invites (user_id, code_hash, expires_at, kind, tries, created_at) VALUES (?1, ?2, ?3, 'temp', 0, ?4)
  ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, kind = 'temp', tries = 0, locked_until = NULL, created_at = excluded.created_at`;

// The first run's version: it never replaces a temporary password that is still valid and not cooling down (a stranger who
// knows the initial password could otherwise churn the owner's pending password). Returns a row when it wrote one.
const FIRST_RUN_UPSERT = `${TEMP_UPSERT}
  WHERE invites.kind = 'invite' OR invites.expires_at <= ?4 OR (invites.locked_until IS NOT NULL AND invites.locked_until > ?4)
  RETURNING user_id`;

// The answer to a first-run request whose key matched: the same body whether an email went out, was held back by the
// limits or failed, so the answer holds no news beyond "check your email".
const waitForMail = (u) => json({ stage: 'temp_password', maskedEmail: maskEmail(u.email), expiresIn: TEMP_FIRST_RUN_MS / 1000, resendIn: MAIL_GAP_MS / 1000 });

// Takes one first-run email slot (none in the last 5 minutes and fewer than 5 in 24 hours) in ONE statement, so two
// requests at once cannot both pass. Returns the slot's id, or null.
async function takeSlot(env, userId, now) {
  await env.DB.prepare('DELETE FROM temp_mail_log WHERE at < ?').bind(now - DAY).run();
  const row = await env.DB.prepare(
    `INSERT INTO temp_mail_log (user_id, at) SELECT ?1, ?2
     WHERE NOT EXISTS (SELECT 1 FROM temp_mail_log WHERE user_id = ?1 AND at > ?2 - ?3)
       AND (SELECT COUNT(*) FROM temp_mail_log WHERE user_id = ?1 AND at > ?2 - ?4) < ?5
     RETURNING id`,
  ).bind(userId, now, MAIL_GAP_MS, DAY, MAIL_PER_DAY).first();
  return row?.id ?? null;
}

const giveSlotBack = (env, id) => env.DB.prepare('DELETE FROM temp_mail_log WHERE id = ?').bind(id).run();

// The first-run key matched for owner `u` (login.js checked the expiry, the missing password and the role). The matching
// try is given back (the right key is not a failed try). A temporary password is made and emailed to u.email, within
// the limits; every outcome answers the same 200 {stage: 'temp_password', maskedEmail, expiresIn, resendIn}.
// A failed or held-back email leaves no temporary password and no slot behind (so a retry can go at once) and is
// audited with the error code only.
export async function startFirstRun(env, u, slots, now) {
  await refundAll(env, slots);
  // A temporary password that is still valid and not cooling down is not replaced and costs no email slot: the same answer.
  const pending = await env.DB.prepare(
    "SELECT 1 AS x FROM invites WHERE user_id = ?1 AND kind = 'temp' AND expires_at > ?2 AND (locked_until IS NULL OR locked_until <= ?2)",
  ).bind(u.id, now).first();
  if (pending) return waitForMail(u);
  const slot = await takeSlot(env, u.id, now);
  if (slot == null) return waitForMail(u);
  if (!(await countDaily(env, now))) {
    await giveSlotBack(env, slot);
    await audit(env, u.id, 'mail.fail', `user:${u.id}`, { code: 'E_DAILY_LIMIT_CMS' });
    return waitForMail(u);
  }
  const text = newTempPassword();
  const hash = await tempHash(env.PEPPER, text);
  const wrote = await env.DB.prepare(FIRST_RUN_UPSERT).bind(u.id, hash, now + TEMP_FIRST_RUN_MS, now).first();
  if (!wrote) { // another request made one a moment ago
    await giveSlotBack(env, slot);
    return waitForMail(u);
  }
  const sent = await sendMail(env, { to: u.email, ...tempPasswordEmail({ password: text, purpose: 'first_run', at: now }) });
  if (!sent.ok) {
    await env.DB.batch([
      env.DB.prepare("DELETE FROM invites WHERE user_id = ? AND code_hash = ? AND kind = 'temp'").bind(u.id, hash),
      env.DB.prepare('DELETE FROM temp_mail_log WHERE id = ?').bind(slot),
    ]);
    await audit(env, u.id, 'mail.fail', `user:${u.id}`, { code: sent.code });
    return waitForMail(u);
  }
  await audit(env, u.id, 'auth.first_run_mail', `user:${u.id}`, {});
  return waitForMail(u);
}

// POST /v1/temp-password/accept {identifier, tempPassword, key} (identifier: a username or an email; key: the Argon2id key
// of the NEW password, derived with the account's salt) -> 200 {ok: true, username}.
//   400 bad_request (missing or wrong types), 400 bad_key, 400 password_not_new (the new password's key equals the
//   owner's initial password's: checked only after the temporary password was right, and it does not use the try up);
//   401 temp_password_invalid for a wrong, expired, used or unknown temporary password, or an unknown person (one answer,
//   the same work for each); 429 locked (the network's lockout: 5 wrong tries per window per network).
// Each try is taken on the temporary password BEFORE it is compared, in one statement; the 5th wrong one starts a cooldown (5
// minutes) in which every try is refused, whatever it holds; then 5 more are allowed. At most 60 wrong tries an hour per password.
// A person who already has a password cannot be reached this way. On success: the new password is stored; the temporary
// password, the first-run hash and every session of the person are gone (all in one batch); audited auth.password_created
// (source first_run or reset, nothing secret).
export async function tempAcceptRoute(request, _m, env, ctx) {
  const body = await readJson(request, JSON_LIMIT);
  const ident = identOf(body);
  const { tempPassword, key } = body;
  if (!ident || typeof tempPassword !== 'string' || tempPassword.length > INPUT_MAX || typeof key !== 'string') return error(400, 'bad_request');
  if (!isKey(key)) return error(400, 'bad_key');

  const now = Date.now();
  // Every try costs a try of the NETWORK's lockout first (never the account's: guesses must not lock the person out).
  const net = await reserve(env, [requestNet(request)], now);
  if (net.wait) return lockedAnswer(net.wait);
  const u = await resolveUser(env, ident);
  const given = await tempHash(env.PEPPER, tempPassword.trim());
  // The try is counted before the comparison; an unknown person takes the same statement (user id 0 has no row).
  const row = await env.DB.prepare(
    `UPDATE invites SET
       tries = CASE WHEN locked_until IS NOT NULL THEN 1 ELSE tries + 1 END,
       locked_until = CASE WHEN locked_until IS NOT NULL THEN NULL WHEN tries + 1 >= ?3 THEN ?2 + ?4 ELSE NULL END
     WHERE user_id = ?1 AND kind = 'temp' AND expires_at > ?2 AND (locked_until IS NULL OR locked_until <= ?2) RETURNING code_hash`,
  ).bind(u?.id ?? 0, now, TEMP_MAX_TRIES, TEMP_COOLDOWN_MS).first();
  const match = safeEqual(given, row?.code_hash ?? NO_HASH);
  if (!(match && row && u && u.active === 1 && u.pw_hash == null)) {
    return (await fail(env, net.slots, now, u?.id, 'temp_password', 'temp_password_invalid', ctx)).res;
  }

  // The initial password must not stay as the password: its key is known to whoever typed it for the owner. The
  // temporary password stays valid for the next, better attempt.
  if (u.bootstrap_hash && safeEqual(await bootHash(env.PEPPER, key), u.bootstrap_hash)) {
    await env.DB.prepare('UPDATE invites SET tries = MAX(tries - 1, 0), locked_until = NULL WHERE user_id = ? AND code_hash = ?').bind(u.id, given).run();
    await refundAll(env, net.slots);
    return error(400, 'password_not_new');
  }

  // One batch: the statements that end sessions and set the password run only while the temporary password is still
  // there (of two requests with one text, only one gets a row back), and the last statement removes it.
  const live = "EXISTS (SELECT 1 FROM invites WHERE user_id = ? AND code_hash = ? AND kind = 'temp' AND expires_at > ?)";
  const out = await env.DB.batch([
    ...recordEnds(env, 'reset', `user_id = ? AND ${live}`, [u.id, u.id, given, now], now),
    env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND ${live}`).bind(u.id, u.id, given, now),
    env.DB.prepare(
      `UPDATE users SET pw_hash = ?, bootstrap_hash = NULL, bootstrap_expires_at = NULL, otp_fails = 0
       WHERE id = ? AND active = 1 AND pw_hash IS NULL AND ${live} RETURNING id`,
    ).bind(await hmacHex(env.PEPPER, key), u.id, u.id, given, now),
    env.DB.prepare("DELETE FROM invites WHERE user_id = ? AND code_hash = ? AND kind = 'temp'").bind(u.id, given),
    env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(`acct:${u.email}`),
  ]);
  if (!out[3]?.results?.length) return (await fail(env, net.slots, now, u.id, 'temp_password', 'temp_password_invalid', ctx)).res;
  await succeeded(env, net.slots);
  await audit(env, u.id, 'auth.password_created', `user:${u.id}`, { source: u.bootstrap_hash ? 'first_run' : 'reset' });
  return json({ ok: true, username: u.username ?? null });
}
