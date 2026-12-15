// Account management (Part A, design 2026-12-15). A person changes their own sign-in name, email and authenticator and signs
// out everywhere; the owner edits a member's details, resets a member's authenticator and deletes a member who is already
// deactivated and has published nothing.
//
//   POST   /v1/me/step-up {otp}                    fresh authenticator OTP for this session, 5 minutes (the vault's mechanism)
//   PUT    /v1/me/username {username, key}         step-up + password; takes effect at once; other sessions kept
//   POST   /v1/me/email {newEmail, key}             step-up + password; an 8-character email OTP goes to the NEW address
//   POST   /v1/me/email/confirm {otp}               the OTP back: the email changes, every other session ends, the OLD address is told
//   POST   /v1/me/authenticator/reset {key, totp|backup}   password + current OTP; returns a NEW pending seed {secret, uri}
//   POST   /v1/me/authenticator/confirm {code}      the new seed's first OTP: it replaces the old seed, new backup OTPs, other sessions end
//   POST   /v1/me/sessions/end-others               every session but this one ends
//   PATCH  /v1/team/:id/identity {name?, username?, email?}   owner only, step-up
//   POST   /v1/team/:id/authenticator/reset         owner only, step-up: the member's authenticator is turned off, sessions end
//   DELETE /v1/team/:id                             owner only, step-up: a deactivated member with no published work
//
// Every change is audited with the fields that changed (never a password, OTP, key, seed or address). The emails say fixed
// words only. A wrong id is answered like a forbidden one wherever the answer could tell who exists (non-owners get 403 before
// any lookup; for the owner, 404 is their own team).
import { json, error, readJson, noContent } from './http.js';
import { randomCode, isKey, normEmail, meOf } from './auth.js';
import { hmacHex, safeEqual, normOtp } from './crypto.js';
import { requireSession, recordEnds } from './session.js';
import { checkCurrent, codesOk } from './login.js';
import { needStepUp, STEP_UP_MS } from './settings.js';
import { startPending, totpConfirmRoute, tidy, nameKey, HIDDEN } from './profile.js';
import { emailOk, owner, member, entry, own, invalid, target } from './team.js';
import { checkUsername } from './username.js';
import { limit } from './limits.js';
import { audit } from './audit.js';
import { accountKey } from './lockout.js';
import { countDaily } from './challenge.js';
import { sendMail, accountNoticeEmail, emailChangeOtpEmail, oneLine } from './mail.js';
import { NOT_LAST_OWNER } from './owner-guard.js';

const SMALL = 4 * 1024; // every body here is a few short fields
const EMAIL_OTP_LEN = 8;
export const EMAIL_OTP_MS = 10 * 60 * 1000;
export const EMAIL_OTP_TRIES = 5;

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

// One message, after the answer when the request has a context. A failed or held-back send is audited (error code only) and
// never changes the answer.
async function deliver(env, ctx, userId, to, message) {
  const send = async () => {
    try {
      const now = Date.now();
      const r = (await countDaily(env, now)) ? await sendMail(env, { to, ...message }) : { ok: false, code: 'E_DAILY_LIMIT_CMS' };
      if (!r.ok) await audit(env, userId, 'mail.fail', target(userId), { code: r.code });
    } catch {
      // a notice never turns into an error
    }
  };
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(send());
  else await send();
}
const notice = (env, ctx, u, to, kind) => deliver(env, ctx, u.id, to, accountNoticeEmail({ kind, name: u.name, at: Date.now() }));

// ---------- the step-up for every role ----------

// POST /v1/me/step-up {otp} -> {until}. The same table, window and lockout counters as the vault's step-up (settings.js), for any
// signed-in person. 400 bad_request, 409 totp_off, 401 totp_wrong (counted) / totp_used, 429 locked, 403 account_locked.
export async function meStepUpRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'account');
  const b = await strictBody(request, ['otp']);
  if (b.otp.length > 32) return error(400, 'bad_request');
  if (user.totp_on !== 1) return fixed(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const refused = await checkCurrent(env, request, user, { code: true, totp: b.otp }, 'step_up', ctx);
  if (refused) return refused.res;
  const now = Date.now();
  await env.DB.prepare('INSERT INTO step_up (session_id, at) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET at = excluded.at')
    .bind(session.id, now).run();
  await audit(env, user.id, 'account.step_up', target(user.id), {});
  return json({ until: now + STEP_UP_MS });
}

// ---------- my sign-in name ----------

const USERNAME_FIELD = (c) => (c.reason === 'reserved' ? 'That username is not available.' : 'Username needs 3 to 30 letters, digits, dots, underscores or hyphens.');

// PUT /v1/me/username {username, key} -> me. 400 bad_request / bad_key, 422 fields (shape, reserved, same as now), 403
// step_up_required, 401 sign_in_failed (a wrong password, counted), 409 username_taken (any case), 429. Takes effect at once; every
// session is kept; the old name is not reserved (anyone may take it). The person is told by email.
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
  if (await env.DB.prepare('SELECT 1 FROM users WHERE lower(username) = ? AND id != ?').bind(c.username, user.id).first()) return error(409, 'username_taken');
  try {
    await env.DB.prepare('UPDATE users SET username = ? WHERE id = ?').bind(c.username, user.id).run();
  } catch (e) {
    if (/username|UNIQUE/i.test(String(e?.message))) return error(409, 'username_taken'); // the same name at the same moment
    throw e;
  }
  await audit(env, user.id, 'account.username', target(user.id), { fields: ['username'] });
  await notice(env, ctx, user, user.email, 'username');
  return json(meOf(await userRow(env, user.id)));
}

// ---------- my email ----------

const emailHash = (env, userId, otp) => hmacHex(env.PEPPER, `ec:${userId}:${otp}`);

// POST /v1/me/email {newEmail, key} -> {ok: true, expiresIn: 600}. 422 fields.newEmail (looks wrong, same as now), 403
// step_up_required, 401 sign_in_failed, 429. One pending change per person (a new request replaces it). The 8-character email OTP
// goes to the NEW address only. An address that belongs to someone else is answered exactly like a success (the OTP just never
// arrives); only the audit shows it, to the owner.
export async function myEmailRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'emailchange');
  const b = await strictBody(request, ['newEmail', 'key']);
  if (!isKey(b.key)) return error(400, 'bad_key');
  const typed = b.newEmail.trim();
  if (!emailOk(typed)) return invalid({ newEmail: 'Email looks incorrect.' });
  const email = normEmail(typed);
  if (email === user.email) return invalid({ newEmail: 'That is already your email.' });
  await needStepUp(env, user, session);
  const refused = await checkCurrent(env, request, user, { key: b.key }, 'email_change', ctx);
  if (refused) return refused.res;
  const answer = () => json({ ok: true, expiresIn: EMAIL_OTP_MS / 1000 });
  const holder = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (holder) {
    await audit(env, user.id, 'account.email_change_taken', target(user.id), { other: holder.id });
    return answer();
  }
  const otp = randomCode(EMAIL_OTP_LEN);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO email_changes (user_id, new_email, otp_hash, expires_at, tries, created_at) VALUES (?1, ?2, ?3, ?4, 0, ?5)
     ON CONFLICT(user_id) DO UPDATE SET new_email = excluded.new_email, otp_hash = excluded.otp_hash, expires_at = excluded.expires_at, tries = 0, created_at = excluded.created_at`,
  ).bind(user.id, email, await emailHash(env, user.id, otp), now + EMAIL_OTP_MS, now).run();
  await audit(env, user.id, 'account.email_change_started', target(user.id), { fields: ['email'] });
  await deliver(env, ctx, user.id, email, emailChangeOtpEmail({ otp, at: now }));
  return answer();
}

// POST /v1/me/email/confirm {otp} -> me. 400 otp_invalid (nothing pending, or wrong; the 5th wrong one ends the request:
// otp_too_many), 400 otp_expired, 409 email_unavailable (the address was taken in the meantime), 429. On success the email
// changes, every OTHER session of the person ends (the app of each is told "signed out"), devices stay, and the OLD address is told.
export async function myEmailConfirmRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'emailconfirm');
  const b = await strictBody(request, ['otp']);
  if (b.otp.length > 40) return error(400, 'bad_request');
  const row = await env.DB.prepare('SELECT * FROM email_changes WHERE user_id = ?').bind(user.id).first();
  if (!row) return error(400, 'otp_invalid');
  const now = Date.now();
  if (now >= row.expires_at) {
    await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(user.id).run();
    return error(400, 'otp_expired');
  }
  if (!safeEqual(await emailHash(env, user.id, normOtp(b.otp)), row.otp_hash)) {
    const t = await env.DB.prepare('UPDATE email_changes SET tries = tries + 1 WHERE user_id = ? AND otp_hash = ? RETURNING tries').bind(user.id, row.otp_hash).first();
    if ((t?.tries ?? EMAIL_OTP_TRIES) >= EMAIL_OTP_TRIES) {
      await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(user.id).run();
      return error(400, 'otp_too_many');
    }
    return error(400, 'otp_invalid');
  }
  const same = 'EXISTS (SELECT 1 FROM users WHERE id = ? AND email = ?)'; // later statements run only if the change went through
  let out;
  try {
    out = await env.DB.batch([
      env.DB.prepare('UPDATE users SET email = ? WHERE id = ? AND NOT EXISTS (SELECT 1 FROM users o WHERE o.email = ? AND o.id != ?) RETURNING id')
        .bind(row.new_email, user.id, row.new_email, user.id),
      ...recordEnds(env, 'reset', `user_id = ? AND id != ? AND ${same}`, [user.id, session.id, user.id, row.new_email], now),
      env.DB.prepare(`DELETE FROM sessions WHERE user_id = ? AND id != ? AND ${same}`).bind(user.id, session.id, user.id, row.new_email),
      env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(user.id),
      env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(accountKey(user.email)),
    ]);
  } catch (e) {
    if (/UNIQUE/i.test(String(e?.message))) return error(409, 'email_unavailable');
    throw e;
  }
  if (!out[0]?.results?.length) {
    await env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(user.id).run();
    return error(409, 'email_unavailable');
  }
  await audit(env, user.id, 'account.email', target(user.id), { fields: ['email'], sessionsEnded: true });
  await notice(env, ctx, user, user.email, 'email_old'); // the OLD address, which user still holds (read before the change)
  return json(meOf(await userRow(env, user.id)));
}

// ---------- my authenticator ----------

// POST /v1/me/authenticator/reset {key, totp | backup} -> {secret, uri} (the NEW seed, pending). The old seed keeps working until
// the new one is confirmed. 409 totp_off (no authenticator to replace: sign-in setup makes the first one), 400 bad_key /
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

// POST /v1/me/sessions/end-others -> {ended: n}. Every session of the person but this one; the person is told by email.
export async function endOthersRoute(request, _m, env, ctx) {
  const { user, session } = await requireSession(env, request);
  await limit(env, user, 'account');
  const n = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id).first()).n;
  await env.DB.batch([
    ...recordEnds(env, 'reset', 'user_id = ? AND id != ?', [user.id, session.id]),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').bind(user.id, session.id),
  ]);
  await audit(env, user.id, 'account.sessions_end_others', target(user.id), { count: n });
  await notice(env, ctx, user, user.email, 'sessions');
  return json({ ended: n });
}

// ---------- the owner over a member ----------

// PATCH /v1/team/:id/identity {name?, username?, email?} -> the team entry. Owner only (403 for anyone else, before any lookup);
// the owner is never a target (403). 403 step_up_required, 422 fields, 409 username_taken / email_taken (the address of ANOTHER
// account cannot be given), 429. A name or username change keeps the sessions; an email change takes effect at once, ends the
// member's sessions and drops a pending change of their own. The old address gets the owner-change notice and the new one a
// welcome-style notice; a name or username change is told to the member. Audited with the fields changed.
export async function teamIdentityRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  await limit(env, user, 'identity');
  const b = await readJson(request, SMALL);
  const keys = Object.keys(b);
  if (!keys.length || !keys.every((k) => ['name', 'username', 'email'].includes(k)) || !keys.every((k) => typeof b[k] === 'string')) return error(400, 'bad_request');
  const u = await member(env, m[1]);
  const fields = {};
  let name = null;
  let username = null;
  let email = null;
  if (own(b, 'name')) {
    name = tidy(b.name);
    if (HIDDEN.test(b.name.trim())) fields.name = 'Name has hidden characters.';
    else if ([...name].length < 2 || [...name].length > 60) fields.name = 'Name needs 2 to 60 characters.';
    else if (name === u.name) fields.name = 'That is already their name.';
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
  if (Object.keys(fields).length) return invalid(fields);
  await needStepUp(env, user, session);

  if (name && (await env.DB.prepare('SELECT 1 FROM users WHERE id != ? AND name_key = ?').bind(u.id, nameKey(name)).first())) return invalid({ name: 'That name is taken.' });
  if (username && (await env.DB.prepare('SELECT 1 FROM users WHERE lower(username) = ? AND id != ?').bind(username, u.id).first())) return error(409, 'username_taken');
  if (email && (await env.DB.prepare('SELECT 1 FROM users WHERE email = ? AND id != ?').bind(email, u.id).first())) {
    await audit(env, user.id, 'team.identity_refused', target(u.id), { reason: 'email_taken' });
    return error(409, 'email_taken');
  }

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
    changed.push('username');
  }
  if (email) {
    const now = Date.now();
    steps.push(env.DB.prepare(`UPDATE users SET email = ?2 WHERE id = ?1 AND ${stillThere}`).bind(u.id, email));
    steps.push(...recordEnds(env, 'reset', 'user_id = ?', [u.id], now));
    steps.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
    steps.push(env.DB.prepare('DELETE FROM email_changes WHERE user_id = ?').bind(u.id));
    steps.push(env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(accountKey(u.email)));
    changed.push('email');
  }
  try {
    await env.DB.batch(steps);
  } catch (e) {
    const msg = String(e?.message);
    if (/name_key/.test(msg)) return invalid({ name: 'That name is taken.' });
    if (/username/.test(msg)) return error(409, 'username_taken');
    if (/email/.test(msg)) return error(409, 'email_taken');
    throw e;
  }
  await audit(env, user.id, 'team.identity', target(u.id), { fields: changed });
  const after = await userRow(env, u.id);
  if (email) {
    await deliver(env, ctx, u.id, u.email, accountNoticeEmail({ kind: 'email_owner', name: after.name, at: Date.now() }));
    await deliver(env, ctx, u.id, email, accountNoticeEmail({ kind: 'email_new', name: after.name, at: Date.now() }));
  } else {
    await deliver(env, ctx, u.id, after.email, accountNoticeEmail({ kind: 'identity', name: after.name, at: Date.now() }));
  }
  return json(await entry(env, u.id));
}

// POST /v1/team/:id/authenticator/reset -> the team entry. Owner only, step-up. Turns the member's authenticator off (seed, pending
// seed, backup OTPs, the lock after wrong OTPs) and ends every session; at the next sign-in they set up a new one with the usual
// setup. 409 authenticator_off when there is none. The member is told by email.
export async function teamAuthenticatorResetRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  await limit(env, user, 'teamdanger');
  const u = await member(env, m[1]);
  await needStepUp(env, user, session);
  if (u.totp_on !== 1 && !u.totp_enc && !u.totp_pending) return fixed(409, 'authenticator_off', 'This person has no authenticator to reset.');
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "UPDATE users SET totp_enc = NULL, totp_on = 0, totp_pending = NULL, totp_pending_at = NULL, totp_last_step = 0, otp_fails = 0, otp_locked_at = NULL WHERE id = ? AND role != 'owner'",
    ).bind(u.id),
    env.DB.prepare('DELETE FROM recovery_codes WHERE user_id = ?').bind(u.id),
    ...recordEnds(env, 'reset', 'user_id = ?', [u.id], now),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id),
  ]);
  await audit(env, user.id, 'team.authenticator_reset', target(u.id), {});
  await notice(env, ctx, u, u.email, 'authenticator_owner');
  return json(await entry(env, u.id));
}

// A member may be deleted only when: not an owner, deactivated, no author page linked to the live site, and nothing of theirs was ever
// published (no draft of theirs or published by them that is anything but an open draft). The SAME condition is in every
// statement of the delete, so a race (reactivated, or a draft published, a moment before) removes nothing at all.
const ELIGIBLE = `((SELECT role FROM users WHERE id = ?1) != 'owner' AND (SELECT active FROM users WHERE id = ?1) = 0
  AND (SELECT author_slug FROM users WHERE id = ?1) IS NULL
  AND NOT EXISTS (SELECT 1 FROM drafts d WHERE (d.author_id = ?1 OR d.published_author_id = ?1)
    AND (d.status != 'draft' OR d.published_author_id IS NOT NULL OR d.commit_oid IS NOT NULL)))`;

// DELETE /v1/team/:id -> 204. Owner only, step-up. 409 not_deactivated (deactivate first), 409 has_work (published work, or an author
// page on the live site: they can only be deactivated). The person's open drafts and pictures go with them; audit rows and
// versions they wrote stay, with no author. The last owner is never deleted (see owner-guard.js).
export async function teamDeleteRoute(request, m, env) {
  const { user, session } = await owner(env, request);
  await limit(env, user, 'teamdanger');
  const u = await member(env, m[1]);
  await needStepUp(env, user, session);
  if (u.active === 1) return fixed(409, 'not_deactivated', 'Deactivate this person first. Only a deactivated person can be deleted.');
  const work = await env.DB.prepare(`SELECT ${ELIGIBLE} AS ok`).bind(u.id).first();
  if (!work?.ok) return fixed(409, 'has_work', 'This person has published work or an author page on the site, so they can only be deactivated.');
  const names = (await env.DB.prepare("SELECT m.draft_id, m.name FROM draft_media m JOIN drafts d ON d.id = m.draft_id WHERE d.author_id = ? AND d.status = 'draft'").bind(u.id).all()).results;
  const out = await env.DB.batch([
    env.DB.prepare(`UPDATE audit SET actor_id = NULL WHERE actor_id = ?1 AND ${ELIGIBLE}`).bind(u.id),
    env.DB.prepare(`UPDATE draft_versions SET saved_by = NULL WHERE saved_by = ?1 AND ${ELIGIBLE}`).bind(u.id),
    env.DB.prepare(`DELETE FROM drafts WHERE author_id = ?1 AND status = 'draft' AND ${ELIGIBLE}`).bind(u.id),
    env.DB.prepare(`DELETE FROM users WHERE id = ?1 AND role != 'owner' AND ${NOT_LAST_OWNER} AND ${ELIGIBLE} RETURNING id`).bind(u.id),
  ]);
  if (!out.at(-1)?.results?.length) return fixed(409, 'has_work', 'This person has published work or an author page on the site, so they can only be deactivated.');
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
