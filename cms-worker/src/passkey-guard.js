// Passkeys and account recovery (Part P). Small and free of imports from team.js / account.js, so those files can use it.
//
// RULE: a passkey must not outlive a compromise recovery. Whenever the OWNER resets a member's password or authenticator, changes a
// member's email or username, or deactivates the account, every active passkey of that person ends and every pairing in progress for
// them dies, IN THE SAME atomic batch as the change (endPasskeys). A delete cascades through the foreign keys. When a person changes
// THEIR OWN password or authenticator their passkeys stay (they proved the old password and the authenticator themselves), but they
// are told by a critical notice that the passkeys remain and where to remove them (passkeysRemain); the change is refused with
// 503 notice_unavailable when that notice could not go out (fail closed, like Part A).
import { error } from './http.js';
import { throttle } from './lockout.js';
import { countDaily } from './challenge.js';
import { sendMail, accountNoticeEmail } from './mail.js';
import { audit } from './audit.js';

// The critical-notice class of account.js (CRITICAL_CAP there; a test keeps the two equal): one cap per person, never the per-actor budget.
export const NOTICE_CAP = Object.freeze([20, 86400e3]);
const POOL_MAX = 200; // the CMS's daily mail total (challenge.js PER_DAY)
const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

/** Statements for a batch: the person's open pairings die, then every active passkey is revoked. */
export function endPasskeys(env, userId, now = Date.now()) {
  return [
    env.DB.prepare(
      "UPDATE passkey_pairings SET state = 'dead' WHERE state IN ('wait', 'ready') AND (user_id = ?1 OR approved_credential IN (SELECT id FROM passkeys WHERE user_id = ?1))",
    ).bind(userId),
    env.DB.prepare('UPDATE passkeys SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL').bind(now, userId),
  ];
}

/** Does the person hold an active passkey? */
export async function hasPasskeys(env, userId) {
  const r = await env.DB.prepare('SELECT 1 AS x FROM passkeys WHERE user_id = ? AND revoked_at IS NULL').bind(userId).first().catch(() => null);
  return Boolean(r);
}

// Who is told about a passkey change of user `userId`: the person and, for a member, the owner (the owner's removal of a member's
// passkey tells the member only). Returns { user, to } or null.
async function recipientsOf(env, userId, kind) {
  const u = await env.DB.prepare('SELECT id, email, name, role FROM users WHERE id = ?').bind(userId).first();
  if (!u) return null;
  const to = [u.email];
  if (u.role !== 'owner' && kind !== 'passkey_removed_owner') {
    const o = await env.DB.prepare("SELECT email FROM users WHERE role = 'owner' AND active = 1").first();
    if (o?.email && o.email !== u.email) to.push(o.email);
  }
  return { user: u, to };
}

// Is there room for ALL the copies of one notice (the person's own and the owner's) in the person's critical-notice cap and in the
// CMS's daily pool? A notice is never sent when only part of it would fit (review N-3: the person's copy went out at counter 19 and
// the owner's was skipped while the change went ahead).
async function roomFor(env, userId, count) {
  const now = Date.now();
  const row = await env.DB.prepare('SELECT n, first_at FROM login_fails WHERE key = ?').bind(`nc:${userId}`).first();
  const used = row && row.first_at > now - NOTICE_CAP[1] ? row.n : 0;
  const day = await env.DB.prepare('SELECT n FROM mail_daily WHERE day = ?').bind(dayOf(now)).first();
  return used + count <= NOTICE_CAP[0] && (day?.n ?? 0) + count <= POOL_MAX;
}

// Is there room for the security notice of a passkey change? (nothing is counted here)
export async function needNoticeRoom(env, userId, kind = 'passkey_added') {
  const r = await recipientsOf(env, userId, kind);
  if (!(await roomFor(env, userId, r ? r.to.length : 1))) throw error(503, 'notice_unavailable', 'The notice email could not be sent, so nothing was changed. Try again later.');
}

// A fixed-text notice about user `userId` to the person and, when it is not the owner, to the owner. After the answer when ctx
// allows. Never throws, never changes the answer; a failed send is audited with its error code only.
// Sends the notice(s) now. Answers whether the PERSON's own notice went out. Never throws.
async function deliver(env, userId, kind) {
  let own = false;
  try {
    const r0 = await recipientsOf(env, userId, kind);
    if (!r0) return false;
    const { user: u, to } = r0;
    if (!(await roomFor(env, userId, to.length))) {
      // all copies or none: a half-sent notice (the owner's copy skipped) is the case this refuses
      await audit(env, userId, 'passkey.notice_skipped', `user:${userId}`, { kind });
      return false;
    }
    for (const [i, address] of to.entries()) {
      const now = Date.now();
      if (!(await throttle(env, `nc:${userId}`, NOTICE_CAP[0], NOTICE_CAP[1], now)).ok) {
        await audit(env, userId, 'passkey.notice_skipped', `user:${userId}`, { kind });
        return own;
      }
      const r = (await countDaily(env, now)) ? await sendMail(env, { to: address, ...accountNoticeEmail({ kind, name: u.name, at: now }) }) : { ok: false, code: 'E_DAILY_LIMIT_CMS' };
      if (!r.ok) await audit(env, userId, 'mail.fail', `user:${userId}`, { code: r.code });
      else if (i === 0) own = true;
    }
  } catch {
    // a notice never turns into an error
  }
  return own;
}

// After the answer when ctx allows (for the reactions that must not wait: a counter that went backwards).
export async function notify(env, ctx, userId, kind) {
  const send = () => deliver(env, userId, kind);
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(send());
  else await send();
}

// BEFORE a change is committed: the notice is sent first and the change is made only when the person's own notice went out (fail
// closed: 503 notice_unavailable and nothing changed). If the change then fails, the caller audits that a notice went out for nothing.
export async function notifyFirst(env, userId, kind) {
  await needNoticeRoom(env, userId, kind);
  if (!(await deliver(env, userId, kind))) throw error(503, 'notice_unavailable', 'The security alert could not be sent, so nothing was changed. Try again later.');
}

/** BEFORE a person's own password or authenticator change: when they hold passkeys, there must be room to tell them they remain
 * (throws 503 notice_unavailable and nothing changes). Answers whether the notice is due after the change. */
export async function passkeysRemainCheck(env, userId) {
  if (!(await hasPasskeys(env, userId))) return false;
  await needNoticeRoom(env, userId, 'passkeys_remain');
  return true;
}
/** AFTER that change: the notice (the person only, fixed text). */
export const passkeysRemainNotice = (env, ctx, userId) => notify(env, ctx, userId, 'passkeys_remain');
