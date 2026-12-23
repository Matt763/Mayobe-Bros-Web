// Account management (Part A, design 2026-12-15; fix round the same day). A person changes their own sign-in name, email and
// authenticator and signs out everywhere; the owner edits a member's details, resets a member's authenticator and deletes a member
// who is already deactivated and has published nothing.
//
//   POST   /v1/me/step-up {otp, purpose?}          fresh authenticator OTP for this session. No purpose: the shared 5-minute window
//                                                  (the vault's mechanism; the sign-in name change uses it). A purpose (email,
//                                                  authreset, delete): a proof for that ONE action, used up by it, good 2 minutes
//   PUT    /v1/me/username {username, key}         shared step-up + password; takes effect at once; other sessions kept
//   POST   /v1/me/email {newEmail, key}             "email" proof + password; an 8-character email OTP goes to the NEW address
//   POST   /v1/me/email/confirm {otp}               the OTP back: the email changes, every other session ends, the OLD address is told
//   POST   /v1/me/authenticator/reset {key, totp|backup}   password + current OTP; returns a NEW pending seed {secret, uri}
//   POST   /v1/me/authenticator/confirm {code}      the new seed's first OTP: it replaces the old seed, new backup OTPs, other sessions end
//   POST   /v1/me/sessions/end-others               every session but this one ends
//   PATCH  /v1/team/:id/identity {name?, username?} or {email}   owner only; name and username: shared step-up, applied at once;
//                                                  email (alone): "email" proof, starts the SAME confirmation as a person's own change
//   POST   /v1/team/:id/email/confirm {otp}         owner only: the owner types the email OTP the member read from the NEW address
//   POST   /v1/team/:id/authenticator/reset         owner only, "authreset" proof: the member's authenticator is turned off, sessions end
//   DELETE /v1/team/:id                             owner only, "delete" proof: a deactivated member with no published work
//
// Every change is audited with the fields that changed (never a password, OTP, key, seed or address). The emails say fixed
// words only. A wrong id is answered like a forbidden one wherever the answer could tell who exists (non-owners get 403 before
// any lookup; for the owner, 404 is their own team). Mail is never unlimited: every notice and every email OTP of this file counts
// against a small per-person budget and a share of the day that leaves the sign-in OTPs their room (see MAIL_BUDGET).
import { json, error, readJson, noContent } from './http.js';
import { randomCode, isKey, normEmail, meOf } from './auth.js';
import { hmacHex, normOtp } from './crypto.js';
import { requireSession, recordEnds } from './session.js';
import { checkCurrent, codesOk } from './login.js';
import { needStepUp, STEP_UP_MS } from './settings.js';
import { startPending, totpConfirmRoute, tidy, nameKey, HIDDEN, holdsTeamWord, mixedScript, squash } from './profile.js';
import { emailOk, owner, member, entry, own, invalid, target } from './team.js';
import { checkUsername } from './username.js';
import { usernameClash } from './username-db.js';
import { limit } from './limits.js';
import { audit } from './audit.js';
import { accountKey, throttle } from './lockout.js';
import { countDaily } from './challenge.js';
import { catalog, postAuthors } from './catalog.js';
import { sendMail, accountNoticeEmail, emailChangeOtpEmail, oneLine } from './mail.js';
import { NOT_LAST_OWNER } from './owner-guard.js';
import { endPasskeys } from './passkey-guard.js';

const SMALL = 4 * 1024; // every body here is a few short fields
const EMAIL_OTP_LEN = 8;
export const EMAIL_OTP_MS = 10 * 60 * 1000;
export const EMAIL_OTP_TRIES = 5;
export const ONCE_MS = 2 * 60 * 1000; // a proof for one action is good this long
export const ONCE_PURPOSES = Object.freeze(['email', 'authreset', 'delete']);
// The mail of this file never drains the day's 200 messages, which the sign-in OTPs share. A notice: 3 an hour and 10 a day for the
// person who caused it; an email OTP: 10 a day for the person who asked; all of them together: 100 a day. Past a limit the action
// still works and the notice is skipped (audited as account.notice_skipped); an email OTP that cannot go out is refused (503).
export const MAIL_BUDGET = Object.freeze({ noticeHour: [3, 3600e3], noticeDay: [10, 86400e3], otpDay: [10, 86400e3], all: [100, 86400e3] });
// Two classes of notice. SECURITY notices tell a person that something that could take over their account was changed (a new sign-in name,
// the email, the owner's edits, the owner's authenticator reset). They are NEVER skipped by the budgets above, which an attacker with a
// stolen session could burn first (with "sign out everywhere" notices): they have their own cap, keyed by the account that is told (never
// by who acted, never shared with the low-risk class), and when that cap or the CMS's daily pool has no room the action is refused
// before it changes anything (503 notice_unavailable), so there is no takeover step without its alert. LOW-RISK notices ("sessions") keep
// the small per-person budget and are skipped and audited. Exception: a member delete sends no notice (the account is gone), so it has no check.
export const CRITICAL_NOTICES = Object.freeze(['username', 'email_old', 'identity', 'email_owner', 'authenticator_owner']);
export const CRITICAL_CAP = Object.freeze([20, 86400e3]);
const POOL_MAX = 200; // the CMS's daily mail total (challenge.js PER_DAY)

const fixed = (status, id, message) => error(status, id, message);
const userRow = (env, id) => env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(id).first();

// A body that is an object with only these keys, each a string (a key not in `optional` must be there).
async function strictBody(request, keys, { optional = [] } = {}) {
  const b = await readJson(request, SMALL);
  for (const k of Object.keys(b)) if (!keys.includes(k) && !optional.includes(k)) throw error(400, 'bad_request');
  for (const k of keys) if (typeof b[k] !== 'string') throw error(400, 'bad_request');
  for (const k of optional) if (k in b && typeof b[k] !== 'string') throw error(400, 'bad_request');
  return b;
}

// ---------- mail: budgets, notices and the email OTP ----------

async function mailAllowed(env, actorId, kind, now) {
  const own = kind === 'otp' ? [[`nb:o:${actorId}`, ...MAIL_BUDGET.otpDay]] : [[`nb:h:${actorId}`, ...MAIL_BUDGET.noticeHour], [`nb:d:${actorId}`, ...MAIL_BUDGET.noticeDay]];
  for (const [key, max, ms] of own) if (!(await throttle(env, key, max, ms, now)).ok) return false;
  return (await throttle(env, 'nb:all', MAIL_BUDGET.all[0], MAIL_BUDGET.all[1], now)).ok;
}

// One message: inside this file's budgets, then the CMS's daily total, then Resend. Returns true when it was accepted. A refusal is
// audited (account.notice_skipped for the budgets, mail.fail with the error code for the rest) and never throws.
async function sendOne(env, actorId, to, message, kind, targetId = actorId) {
  try {
    const now = Date.now();
    const critical = CRITICAL_NOTICES.includes(kind);
    const allowed = critical
      ? (await throttle(env, `nc:${targetId}`, CRITICAL_CAP[0], CRITICAL_CAP[1], now)).ok
      : await mailAllowed(env, actorId, kind === 'email_otp' ? 'otp' : 'notice', now);
    if (!allowed) {
      await audit(env, actorId, 'account.notice_skipped', target(actorId), { kind });
      return false;
    }
    const r = (await countDaily(env, now)) ? await sendMail(env, { to, ...message }) : { ok: false, code: 'E_DAILY_LIMIT_CMS' };
    if (!r.ok) await audit(env, actorId, 'mail.fail', target(actorId), { code: r.code });
    return r.ok === true;
  } catch {
    return false; // a notice never turns into an error
  }
}

// A notice, after the answer when the request has a context. It never changes the answer.
async function deliver(env, ctx, actorId, to, message, kind, targetId) {
  const send = () => sendOne(env, actorId, to, message, kind, targetId);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(send());
  else await send();
}
const notice = (env, ctx, actorId, u, to, kind) => deliver(env, ctx, actorId, to, accountNoticeEmail({ kind, name: u.name, at: Date.now() }), kind, u.id);

// Before a change that must be told: is there room for its security notice (the target's own cap and the CMS's daily pool)? Nothing is
// counted here (the notice counts itself when it goes). No room: 503 notice_unavailable and nothing changes.
async function needNoticeRoom(env, targetId) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT n, first_at FROM login_fails WHERE key = ?').bind(`nc:${targetId}`).first();
  const full = row && row.first_at > now - CRITICAL_CAP[1] && row.n >= CRITICAL_CAP[0];
  const day = await env.DB.prepare('SELECT n FROM mail_daily WHERE day = ?').bind(new Date(now).toISOString().slice(0, 10)).first();
  if (full || (day?.n ?? 0) >= POOL_MAX) throw fixed(503, 'notice_unavailable', 'The notice email could not be sent, so nothing was changed. Try again later.');
}

// ---------- the step-up ----------

// POST /v1/me/step-up {otp, purpose?} -> {until, purpose?}. The same lockout counters as the vault's step-up (settings.js), for any
// signed-in person. Without a purpose: the shared window (table step_up, 5 minutes). With one of ONCE_PURPOSES: a proof for that one
// action (table step_up_once, 2 minutes, used up by the action; it does not open the shared window). 400 bad_request, 409
// totp_off, 401 totp_wrong (counted) / totp_used, 429 locked, 403 account_locked.
export async function meStepUpRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'account');
  const b = await strictBody(request, ['otp'], { optional: ['purpose'] });
  if (b.otp.length > 32) return error(400, 'bad_request');
  if (b.purpose !== undefined && !ONCE_PURPOSES.includes(b.purpose)) return error(400, 'bad_request');
  if (user.totp_on !== 1) return fixed(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const refused = await checkCurrent(env, request, user, { code: true, totp: b.otp }, 'step_up', ctx);
  if (refused) return refused.res;
  const now = Date.now();
  if (b.purpose) {
    await env.DB.prepare('INSERT INTO step_up_once (session_id, purpose, at) VALUES (?1, ?2, ?3) ON CONFLICT(session_id, purpose) DO UPDATE SET at = excluded.at')
      .bind(session.id, b.purpose, now).run();
    await audit(env, user.id, 'account.step_up', target(user.id), { purpose: b.purpose });
    return json({ until: now + ONCE_MS, purpose: b.purpose });
  }
  await env.DB.prepare('INSERT INTO step_up (session_id, at) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET at = excluded.at')
    .bind(session.id, now).run();
  await audit(env, user.id, 'account.step_up', target(user.id), {});
  return json({ until: now + STEP_UP_MS });
}

const freshSql = 'SELECT at FROM step_up_once WHERE session_id = ? AND purpose = ?';
// THROWS 409 totp_off or 403 step_up_required when this session has no unused proof for `purpose`. Does not use it up.
async function peekOnce(env, user, session, purpose) {
  if (user.totp_on !== 1) throw fixed(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const row = await env.DB.prepare(freshSql).bind(session.id, purpose).first();
  const now = Date.now();
  if (!row || !(row.at > 0) || row.at > now || now - row.at >= ONCE_MS) throw fixed(403, 'step_up_required');
}
// Uses the proof up, atomically (two requests with one proof: one wins). THROWS 403 step_up_required when there is none.
async function takeOnce(env, user, session, purpose) {
  await peekOnce(env, user, session, purpose);
  const now = Date.now();
  const got = await env.DB.prepare('DELETE FROM step_up_once WHERE session_id = ? AND purpose = ? AND at > ? AND at <= ? RETURNING at')
    .bind(session.id, purpose, now - ONCE_MS, now).first();
  if (!got) throw fixed(403, 'step_up_required');
}

// ---------- my sign-in name ----------

const USERNAME_FIELD = (c) => (c.reason === 'reserved' ? 'That username is not available.' : 'Username needs 3 to 30 letters, digits, dots, underscores or hyphens.');

// PUT /v1/me/username {username, key} -> me. 400 bad_request / bad_key, 422 fields (shape, reserved, same as now), 403
// step_up_required, 401 sign_in_failed (a wrong password, counted), 409 username_taken (any case, any dots, underscores or
// hyphens, any look-alike letters), 429. Takes effect at once; every session is kept; the old name is not reserved (anyone may take
// it). The person is told by email.
export async function myUsernameRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'account');
  const b = await strictBody(request, ['username', 'key']);
  if (!isKey(b.key)) return error(400, 'bad_key');
  const c = checkUsername(b.username);
  if (!c.ok) return invalid({ username: USERNAME_FIELD(c) });
  if (c.username === (user.username ?? '').toLowerCase()) return invalid({ username: 'That is already your sign-in name.' });
  await needStepUp(env, user, session);
  const refused = await checkCurrent(env, request, user, { key: b.key }, 'username_change', ctx);
  if (refused) return refused.res;
  if (await usernameClash(env, c.username, user.id)) return error(409, 'username_taken');
  await needNoticeRoom(env, user.id);
  try {
    await env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind(c.username, user.id).run();
  } catch (e) {
    if (/username|UNIQUE/i.test(String(e?.message))) return error(409, 'username_taken'); // the same name at the same moment
    throw e;
  }
  await audit(env, user.id, 'account.username', target(user.id), { fields: ['username'] });
  await notice(env, ctx, user.id, user, user.email, 'username');
  return json(meOf(await userRow(env, user.id)));
}

// ---------- the email change (a person's own, and the owner's for a member: the same confirmation) ----------

const emailHash = (env, userId, otp) => hmacHex(env.PEPPER, `ec:${userId}:${otp}`);
const upsertPending = (env, userId, email, hash, now) => env.DB.prepare(
  `INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, tries, created_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)
   ON CONFLICT(user_id) DO UPDATE SET new_email = excluded.new_email, otp_hash = excluded.otp_hash, expires_at = excluded.expires_at, tries = 0, created_at = excluded.created_at`,
).bind(userId, email, hash, now + EMAIL_OTP_MS, now).run();
const mailDown = () => fixed(503, 'mail_unavailable', 'The email OTP could not be sent now. Try again later.');

// Starts the confirmation of `email` for person `subject` (a row of users). The 8-character email OTP goes to the NEW address only,
// with fixed words (no name). An address that belongs to someone else is answered exactly like a success: a decoy row with an OTP
// that was never sent, the same work and the same later answers (only the audit shows it, to the owner). THROWS 503 mail_unavailable
// when the OTP could not be sent (the pending row is removed: a failure is never a silent success).
async function startEmailChange(env, actor, subject, email, asOwner) {
  const holder = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND id != ?').bind(email, subject.id).first();
  const otp = randomCode(EMAIL_OTP_LEN);
  const now = Date.now();
  await upsertPending(env, subject.id, email, await emailHash(env, subject.id, otp), now);
  if (holder) {
    await audit(env, actor.id, 'account.email_change_taken', target(subject.id), { other: holder.id, byOwner: asOwner });
    // nothing is sent, but the budget is spent exactly as a real send spends it, so a person at the limit sees the same refusal
    if (!(await mailAllowed(env, actor.id, 'otp', Date.now()))) {
      await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(subject.id).run();
      throw mailDown();
    }
    return;
  }
  await audit(env, actor.id, 'account.email_change_started', target(subject.id), { fields: ['email'], byOwner: asOwner });
  if (!(await sendOne(env, actor.id, email, emailChangeOtpEmail({ otp, at: now }), 'email_otp'))) {
    await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(subject.id).run();
    throw mailDown();
  }
}

// The confirmation of a pending change, ONE atomic claim: bounded counting of tries first (one statement: never past 5, never an
// error), then a DELETE ... RETURNING that only the request with the right OTP can win (three parallel right OTPs: one claim).
// Returns { row } (the claimed pending change) or { err } ('otp_invalid' | 'otp_expired' | 'otp_too_many').
async function claimPending(env, userId, text) {
  const now = Date.now();
  const pending = await env.DB.prepare('SELECT expires_at FROM email_changes WHERE user_id = ?').bind(userId).first();
  if (!pending) return { err: 'otp_invalid' };
  if (now >= pending.expires_at) {
    await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(userId).run();
    return { err: 'otp_expired' };
  }
  const t = await env.DB.prepare('UPDATE email_changes SET tries = tries + 1 WHERE user_id = ? AND tries < ? RETURNING tries').bind(userId, EMAIL_OTP_TRIES).first();
  if (!t) {
    const spent = await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ? AND tries >= ? RETURNING user_id').bind(userId, EMAIL_OTP_TRIES).first();
    return { err: spent ? 'otp_too_many' : 'otp_invalid' };
  }
  const won = await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ? AND otp_hash = ? AND expires_at > ? RETURNING new_email')
    .bind(userId, await emailHash(env, userId, normOtp(text)), now).first();
  if (won) return { row: won };
  if (t.tries >= EMAIL_OTP_TRIES) {
    await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(userId).run();
    return { err: 'otp_too_many' };
  }
  return { err: 'otp_invalid' };
}

// Puts the claimed address on the person and ends their sessions (all of them but `keepSession`), in one batch; the later statements
// run only when the change went through. Devices are kept (a trusted computer stays trusted: the person did not lose it, and the
// new address already proved itself with the OTP). Returns true, or false when another account holds the address meanwhile.
async function applyEmail(env, subject, newEmail, keepSession, now, { endKeys = false } = {}) {
  const same = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)';
  let out;
  try {
    out = await env.DB.batch([
      env.DB.prepare('UPDATE users SET email = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users o WHERE o.email = ? AND o.id != ?) RETURNING id')
        .bind(newEmail, subject.id, newEmail, subject.id),
      ...recordEnds(env, 'reset', `user_id = ? AND id != ? AND ${same}`, [subject.id, keepSession, subject.id, newEmail], now),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND id != ? AND ${same}`).bind(subject.id, keepSession, subject.id, newEmail),
      env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(accountKey(subject.email)),
      // the owner changed the email: that is a recovery, so passkeys end too (only while the change really happened)
      ...(endKeys ? endPasskeys(env, subject.id, now).map((st) => st) : []),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) return false;
    throw e;
  }
  return Boolean(out[0]?.results?.length);
}

// POST /v1/me/email {newEmail, key} -> {ok: true, expiresIn: 600}. 422 fields.newEmail (looks wrong, same as now), 403
// step_up_required (no "email" proof), 401 sign_in_failed, 429, 503 mail_unavailable (the OTP could not be sent). One pending change
// per person (a new request replaces it). The OTP goes to the NEW address only. An address that belongs to someone else is answered
// exactly like a success.
export async function myEmailRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'emailchange');
  const b = await strictBody(request, ['newEmail', 'key']);
  if (!isKey(b.key)) return error(400, 'bad_key');
  const typed = b.newEmail.trim();
  if (!emailOk(typed)) return invalid({ newEmail: 'Email looks incorrect.' });
  const email = normEmail(typed);
  if (email === user.email) return invalid({ newEmail: 'That is already your email.' });
  await peekOnce(env, user, session, 'email');
  const refused = await checkCurrent(env, request, user, { key: b.key }, 'email_change', null);
  if (refused) return refused.res;
  await takeOnce(env, user, session, 'email');
  await startEmailChange(env, user, user, email, false);
  return json({ ok: true, expiresIn: EMAIL_OTP_MS / 1000 });
}

// POST /v1/me/email/confirm {otp} -> me. 400 otp_invalid (nothing pending, or wrong; the 5th wrong one ends the request:
// otp_too_many), 400 otp_expired, 409 email_unavailable (the address was taken in the meantime), 429. On success the email
// changes, every OTHER session of the person ends (the app of each is told "signed out"), devices stay, and the OLD address is told.
export async function myEmailConfirmRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'emailconfirm');
  const b = await strictBody(request, ['otp']);
  if (b.otp.length > 40) return error(400, 'bad_request');
  await needNoticeRoom(env, user.id);
  const got = await claimPending(env, user.id, b.otp);
  if (got.err) return error(400, got.err);
  if (!(await applyEmail(env, user, got.row.new_email, session.id, Date.now()))) return error(409, 'email_unavailable');
  await audit(env, user.id, 'account.email', target(user.id), { fields: ['email'], sessionsEnded: true });
  await notice(env, ctx, user.id, user, user.email, 'email_old'); // the OLD address, which user still holds (read before the change)
  return json(meOf(await userRow(env, user.id)));
}

// ---------- my authenticator ----------

// POST /v1/me/authenticator/reset {key, totp | backup} -> {secret, uri} (the NEW seed, pending). The old seed keeps working until
// the new one is confirmed. The password AND a current authenticator OTP (or a backup OTP) in this very request are its own fresh
// proof (an OTP can be used once). 409 totp_off (no authenticator to replace: sign-in setup makes the first one), 400 bad_key /
// bad_request, 401 otp_needed / sign_in_failed / totp_wrong (counted), 429.
export async function myAuthenticatorResetRoute(request, _m, env, ctx) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'account');
  const b = await readJson(request, SMALL);
  if (!Object.keys(b).every((k) => ['key', 'totp', 'backup'].includes(k)) || !codesOk(b)) return error(400, 'bad_request');
  if (!isKey(b.key)) return error(400, 'bad_key');
  if (user.totp_on !== 1) return fixed(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const refused = await checkCurrent(env, request, user, { key: b.key, code: true, totp: b.totp, backup: b.backup }, 'authenticator_reset', ctx);
  if (refused) return refused.res;
  const seed = await startPending(env, user);
  await audit(env, user.id, 'account.authenticator_reset_started', target(user.id), {});
  return json(seed);
}

// POST /v1/me/authenticator/confirm {code} -> {recoveryCodes}. The same as POST /v1/me/totp/confirm (profile.js): the new
// seed replaces the old only now, with new backup OTPs shown once, every other session ended, and the "authenticator changed" notice.
export async function myAuthenticatorConfirmRoute(request, m, env, ctx) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'account');
  return totpConfirmRoute(request, m, env, ctx);
}

// ---------- sign out everywhere ----------

// POST /v1/me/sessions/end-others -> {ended: n}. Every session of the person but this one; the person is told by email when there was
// one to end (the notice counts against the mail budget above).
export async function endOthersRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'account');
  const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id).first()).n;
  await env.DB.batch([
    ...recordEnds(env, 'reset', 'user_id = ? AND id != ?', [user.id, session.id]),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id),
  ]);
  await audit(env, user.id, 'account.sessions_end_others', target(user.id), { count: n });
  if (n > 0) await notice(env, ctx, user.id, user, user.email, 'sessions');
  return json({ ended: n });
}

// ---------- the owner over a member ----------

// The name of a member as the owner sets it: the same rules as an invitation and as a person's own profile (hidden characters, 2 to
// 60 characters, no team word or mixed alphabets, free among the people and the site's authors). Returns a field message or null.
// THROWS a ready 503 catalog_unavailable when the site's authors cannot be read (nothing is saved).
async function nameProblem(env, u, name) {
  if ([...name].length < 2 || [...name].length > 60) return 'Name needs 2 to 60 characters.';
  if (name === u.name) return 'That is already their name.';
  if (squash(name) !== squash(u.name) && (mixedScript(name) || holdsTeamWord(name))) return 'That name is not available.';
  let c;
  try {
    c = await catalog(env);
  } catch {
    throw error(503, 'catalog_unavailable');
  }
  const key = nameKey(name);
  const taken = new Set();
  for (const a of c.authors) if (a && typeof a === 'object' && typeof a.name === 'string' && a.slug !== u.author_slug) taken.add(nameKey(a.name));
  if (typeof c.config.author === 'string') taken.add(nameKey(c.config.author));
  const { results } = await env.DB.prepare('SELECT id, name, name_key FROM users WHERE id != ?').bind(u.id).all();
  for (const o of results) taken.add(o.name_key || nameKey(o.name));
  return taken.has(key) ? 'That name is taken.' : null;
}

// PATCH /v1/team/:id/identity {name?, username?} or {email} -> the team entry (with emailPending: true, expiresIn when an email change
// was started). Owner only (403 for anyone else, before any lookup); the owner is never a target (403). 403 step_up_required, 422
// fields, 409 username_taken / email_taken (the address of ANOTHER account cannot be given), 429, 503 catalog_unavailable (a name
// change reads the site's authors) / mail_unavailable. A name or username change takes effect at once, keeps the sessions and is told to
// the member. An email change must be sent ALONE and is never applied at once: the member's NEW address gets only the email OTP (fixed
// words, no name), and the email changes when the owner types that OTP (POST /v1/team/:id/email/confirm); then the member's sessions
// end and the OLD address is told. A mistyped address therefore never receives anything but an OTP and never takes over the account.
export async function teamIdentityRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  const b = await readJson(request, SMALL);
  const keys = Object.keys(b);
  if (!keys.length || !keys.every((k) => ['name', 'username', 'email'].includes(k)) || !keys.every((k) => typeof b[k] === 'string')) return error(400, 'bad_request');
  await limit(env, user, own(b, 'email') ? 'teamemail' : 'identity');
  const u = await member(env, m[1]);
  if (own(b, 'email') && keys.length > 1) return invalid({ email: 'Change the email on its own.' });
  const fields = {};
  let name = null;
  let username = null;
  let email = null;
  if (own(b, 'name')) {
    name = tidy(b.name);
    if (HIDDEN.test(b.name.trim())) fields.name = 'Name has hidden characters.';
  }
  if (own(b, 'username')) {
    const c = checkUsername(b.username);
    if (!c.ok) fields.username = USERNAME_FIELD(c);
    else if (c.username === (u.username ?? '').toLowerCase()) fields.username = 'That is already their sign-in name.';
    else username = c.username;
  }
  if (own(b, 'email')) {
    if (!emailOk(b.email.trim())) fields.email = 'Email looks incorrect.';
    else if (normEmail(b.email) === u.email) fields.email = 'That is already their email.';
    else email = normEmail(b.email);
  }
  if (name && !fields.name) fields.name = await nameProblem(env, u, name) ?? undefined;
  if (fields.name === undefined) delete fields.name;
  if (Object.keys(fields).length) return invalid(fields);
  if (email) await peekOnce(env, user, session, 'email');
  else await needStepUp(env, user, session);

  if (username && (await usernameClash(env, username, u.id))) return error(409, 'username_taken');
  if (email && (await env.DB.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').bind(email, u.id).first())) {
    await audit(env, user.id, 'team.identity_refused', target(u.id), { reason: 'email_taken' });
    return error(409, 'email_taken');
  }

  if (email) {
    await takeOnce(env, user, session, 'email');
    await startEmailChange(env, user, u, email, true);
    await audit(env, user.id, 'team.identity', target(u.id), { fields: ['email'], pending: true });
    return json({ ...(await entry(env, u.id)), emailPending: true, expiresIn: EMAIL_OTP_MS / 1000 });
  }

  await needNoticeRoom(env, u.id);
  const steps = [];
  const changed = [];
  const stillThere = "EXISTS (SELECT 1 FROM users WHERE id = ?1 AND role != 'owner')";
  if (name) {
    steps.push(env.DB.prepare(
      `UPDATE users SET name = ?2, name_key = ?3, profile_json = CASE WHEN json_valid(profile_json) AND json_type(profile_json) = 'object' AND json_extract(profile_json, '$.name') IS NOT NULL THEN json_set(profile_json, '$.name', ?2) ELSE profile_json END WHERE id = ?1 AND ${stillThere}`,
    ).bind(u.id, name, nameKey(name)));
    changed.push('name');
  }
  if (username) {
    steps.push(env.DB.prepare(`UPDATE users SET username = ?2 WHERE id = ?1 AND ${stillThere}`).bind(u.id, username));
    steps.push(...endPasskeys(env, u.id)); // the owner changed how they sign in: passkeys end with it
    changed.push('username');
  }
  try {
    await env.DB.batch(steps);
  } catch (e) {
    const msg = String(e?.message);
    if (/name_key/.test(msg)) return invalid({ name: 'That name is taken.' });
    if (/username/.test(msg)) return error(409, 'username_taken');
    throw e;
  }
  await audit(env, user.id, 'team.identity', target(u.id), { fields: changed });
  const after = await userRow(env, u.id);
  await notice(env, ctx, user.id, after, after.email, 'identity');
  return json(await entry(env, u.id));
}

// POST /v1/team/:id/email/confirm {otp} -> the team entry. Owner only. The owner types the email OTP that went to the member's NEW
// address (the member reads it to them). The same claim as a person's own confirmation (5 tries, 10 minutes, once). On success the
// email changes, EVERY session of the member ends, the OLD address is told (and nobody else is mailed). 400 otp_invalid /
// otp_expired / otp_too_many, 409 email_unavailable, 429.
export async function teamEmailConfirmRoute(request, m, env, ctx) {
  const { user } = await owner(env, request);
  await limit(env, user, 'emailconfirm');
  const u = await member(env, m[1]);
  const b = await strictBody(request, ['otp']);
  if (b.otp.length > 40) return error(400, 'bad_request');
  await needNoticeRoom(env, u.id);
  const got = await claimPending(env, u.id, b.otp);
  if (got.err) return error(400, got.err);
  if (!(await applyEmail(env, u, got.row.new_email, '', Date.now(), { endKeys: true }))) return error(409, 'email_unavailable');
  await audit(env, user.id, 'team.email', target(u.id), { fields: ['email'], sessionsEnded: true });
  await notice(env, ctx, user.id, u, u.email, 'email_owner'); // the OLD address, only now that the change is made
  return json(await entry(env, u.id));
}

// POST /v1/team/:id/authenticator/reset -> the team entry. Owner only, "authreset" proof. Turns the member's authenticator off (seed,
// pending seed, backup OTPs, the lock after wrong OTPs) and ends every session; their computers stop being trusted (the next
// sign-in from each needs an email OTP again); at the next sign-in they set up a new authenticator with the usual setup. 409
// authenticator_off when there is none. The member is told by email.
export async function teamAuthenticatorResetRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  await limit(env, user, 'teamdanger');
  const u = await member(env, m[1]);
  await peekOnce(env, user, session, 'authreset');
  if (u.totp_on !== 1 && !u.totp_enc && !u.totp_pending) return fixed(409, 'authenticator_off', 'This person has no authenticator to reset.');
  await needNoticeRoom(env, u.id);
  await takeOnce(env, user, session, 'authreset');
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET totp_enc = NULL, totp_on = 0, totp_pending = NULL, totp_pending_at = NULL, totp_last_step = 0, otp_fails = 0, otp_locked_at = NULL WHERE id = ? AND role != 'owner'",
    ).bind(u.id),
    env.DB.prepare('DELETE FROM recovery_codes WHERE user_id = ?').bind(u.id),
    env.DB.prepare('UPDATE devices SET email_ok_at = NULL WHERE user_id = ?').bind(u.id),
    ...endPasskeys(env, u.id, now), // an owner's reset of the authenticator is a recovery: passkeys end with it
    ...recordEnds(env, 'reset', 'user_id = ?', [u.id], now),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
  ]);
  await audit(env, user.id, 'team.authenticator_reset', target(u.id), {});
  await notice(env, ctx, user.id, u, u.email, 'authenticator_owner');
  return json(await entry(env, u.id));
}

// A member may be deleted only when: not an owner, deactivated, no author page linked to the live site, and nothing of theirs was ever
// published (no draft of theirs or published by them that is anything but an open draft, and no published draft that names them as
// author). The route also looks at the live site (see liveWork). The SAME condition is in every statement of the delete, so a race
// (reactivated, or a draft published, a moment before) removes nothing at all.
// Drafts of the other websites (site_drafts, migration 0023) point at the person too: anyone with one, open or published, or with a
// saved version of one, can only be deactivated (nothing of another website is removed from here).
export const ELIGIBLE = `((SELECT role FROM users WHERE id = ?1) != 'owner' AND (SELECT active FROM users WHERE id = ?1) = 0
  AND NOT EXISTS (SELECT 1 FROM site_drafts s WHERE s.author_id = ?1)
  AND NOT EXISTS (SELECT 1 FROM site_draft_versions v WHERE v.saved_by = ?1)
  AND (SELECT author_slug FROM users WHERE id = ?1) IS NULL
  AND NOT EXISTS (SELECT 1 FROM drafts d WHERE (d.author_id = ?1 OR d.published_author_id = ?1)
    AND (d.status != 'draft' OR d.published_author_id IS NOT NULL OR d.commit_oid IS NOT NULL))
  AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.status != 'draft'
    AND lower(trim(json_extract(d.data_json, '$.author'))) = (SELECT name_key FROM users WHERE id = ?1)))`;

const HAS_WORK = 'This person has published work or an author page on the site, so they can only be deactivated.';

// The live site: is the member named anywhere? A site author entry (by name, email or author page), the site's default author, or any
// post file whose front matter names them as author (posts made in git have no draft row). Returns true when they are, false when
// they are not. THROWS a ready 503 when the site cannot be read completely: a delete that cannot be sure never goes ahead.
async function liveWork(env, u) {
  let c;
  try {
    c = await catalog(env);
  } catch {
    throw fixed(503, 'catalog_unavailable', 'The site could not be checked just now, so nobody can be deleted. Try again later.');
  }
  const key = u.name_key || nameKey(u.name);
  const email = normEmail(u.email);
  const listed = c.authors.some((a) => a && typeof a === 'object' && (
    (typeof a.name === 'string' && nameKey(a.name) === key)
    || (typeof a.email === 'string' && a.email.trim() !== '' && normEmail(a.email) === email)
    || (u.author_slug && a.slug === u.author_slug)));
  if (listed || (typeof c.config.author === 'string' && nameKey(c.config.author) === key)) return true;
  let authors;
  try {
    authors = await postAuthors(env, c);
  } catch (e) {
    throw e instanceof Response ? e : fixed(503, 'catalog_unavailable', 'The site could not be checked just now, so nobody can be deleted. Try again later.');
  }
  return authors.some((a) => nameKey(a) === key);
}

// DELETE /v1/team/:id -> 204. Owner only, "delete" proof. 409 not_deactivated (deactivate first), 409 has_work (published work, a post or
// site author entry that names them, or an author page on the live site: they can only be deactivated), 503 catalog_unavailable /
// index_stale (the site could not be read in full: nothing is deleted). The person's open drafts and pictures go with them; audit rows
// and versions they wrote stay, the audit rows keep their name and username as they were (detail actor_label), and the versions no author.
// The last owner is never deleted (see owner-guard.js).
export async function teamDeleteRoute(request, m, env) {
  const { user, session } = await owner(env, request);
  await limit(env, user, 'teamdanger');
  const u = await member(env, m[1]);
  await peekOnce(env, user, session, 'delete');
  if (u.active === 1) return fixed(409, 'not_deactivated', 'Deactivate this person first. Only a deactivated person can be deleted.');
  const work = await env.DB.prepare(`SELECT ${ELIGIBLE} AS ok`).bind(u.id).first();
  if (!work?.ok || (await liveWork(env, u))) return fixed(409, 'has_work', HAS_WORK);
  await takeOnce(env, user, session, 'delete');
  const names = (await env.DB.prepare("SELECT m.draft_id, m.name FROM draft_media m JOIN drafts d ON d.id = m.draft_id WHERE d.author_id = ? AND d.status = 'draft'").bind(u.id).all()).results;
  const label = `${oneLine(u.name, 60)} (${u.username ?? 'no username'})`;
  const out = await env.DB.batch([
    env.DB.prepare(
      `UPDATE audit SET detail_json = json_set(CASE WHEN json_valid(detail_json) THEN detail_json ELSE '{}' END, '$.actor_label', ?2) WHERE actor_id = ?1 AND ${ELIGIBLE}`,
    ).bind(u.id, label),
    env.DB.prepare(`UPDATE audit SET actor_id = NULL WHERE actor_id = ?1 AND ${ELIGIBLE}`).bind(u.id),
    env.DB.prepare(`UPDATE draft_versions SET saved_by = NULL WHERE saved_by = ?1 AND ${ELIGIBLE}`).bind(u.id),
    env.DB.prepare(`DELETE FROM drafts WHERE author_id = ?1 AND status = 'draft' AND ${ELIGIBLE}`).bind(u.id),
    env.DB.prepare(`DELETE FROM users WHERE id = ?1 AND role != 'owner' AND ${NOT_LAST_OWNER} AND ${ELIGIBLE} RETURNING id`).bind(u.id),
  ]);
  if (!out.at(-1)?.results?.length) return fixed(409, 'has_work', HAS_WORK);
  // pictures: best effort, after the rows are gone (an object left behind is only unused storage)
  try {
    for (const f of names) await env.MEDIA.delete(`drafts/${f.draft_id}/${f.name}`);
    if (u.photo_key) await env.MEDIA.delete(u.photo_key);
  } catch {
    // never turns into an error
  }
  await audit(env, user.id, 'team.delete', target(u.id), { role: u.role, name: oneLine(u.name, 60) });
  return noContent();
}

// The daily housekeeping of this file (the cron, once a day): pending email changes that ran out (they hold a new address nobody
// confirmed) and proofs for one action that nobody used. One batch, so one subrequest. Returns the number of rows removed.
export async function purgeAccount(env, now = Date.now()) {
  const out = await env.DB.batch([
    env.DB.prepare('DELETE FROM email_changes WHERE expires_at < ?').bind(now),
    env.DB.prepare('DELETE FROM step_up_once WHERE at < ?').bind(now - ONCE_MS),
  ]);
  return out.reduce((n, r) => n + (r.meta?.changes ?? 0), 0);
}
