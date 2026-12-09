// Remembered devices (owner's decision 2026-12-09). The desktop app makes a random device id on first run and sends it
// with every sign-in and invite acceptance; only its SHA-256 is stored, per person. A sign-in from a device not seen
// before, or one that was removed, emails an alert to the person and, when the person is not the owner, to the owner,
// and is audited (device.new). The alert never holds up the sign-in (sent after the answer with ctx.waitUntil).
// Removing a device ends its sessions in the same batch (device.remove). A person lists and removes only their own
// devices; the owner lists and removes anyone's.
import { json, error, noContent } from './http.js';
import { requireSession, recordEnds } from './session.js';
import { sendMail, alertEmail, noticeEmail } from './mail.js';
import { countDaily } from './challenge.js';
import { audit } from './audit.js';

export const EMAIL_OK_MS = 30 * 24 * 3600 * 1000; // an email OTP accepted on a device is good for this long

// Records a successful sign-in on the device: a new row, a removed one revived (first_at starts again, and its earlier
// email OTP no longer counts), or last use and name updated. emailOk: an email OTP was accepted in this sign-in
// (email_ok_at becomes now). One statement. Returns { id, isNew }.
export async function rememberDevice(env, userId, idHash, name, now, emailOk = false) {
  const row = await env.DB.prepare(
    `INSERT INTO devices (user_id, id_hash, name, first_at, last_at, email_ok_at) VALUES (?1, ?2, ?3, ?4, ?4, ?5)
     ON CONFLICT(user_id, id_hash) DO UPDATE SET
       name = excluded.name,
       last_at = excluded.last_at,
       first_at = CASE WHEN devices.removed_at IS NOT NULL THEN excluded.first_at ELSE devices.first_at END,
       email_ok_at = CASE WHEN excluded.email_ok_at IS NOT NULL THEN excluded.email_ok_at
                          WHEN devices.removed_at IS NOT NULL THEN NULL ELSE devices.email_ok_at END,
       removed_at = NULL
     RETURNING id, first_at`,
  ).bind(userId, idHash, String(name || '').slice(0, 80), now, emailOk ? now : null).first();
  return { id: row.id, isNew: row.first_at === now };
}

// True when a full sign-in on this device must also give an email OTP: the device is new, was removed, or its last
// accepted email OTP is missing or older than 30 days.
export async function deviceNeedsEmail(env, userId, idHash, now) {
  const d = await env.DB.prepare('SELECT email_ok_at FROM devices WHERE user_id = ? AND id_hash = ? AND removed_at IS NULL').bind(userId, idHash).first();
  return !(d?.email_ok_at && d.email_ok_at > now - EMAIL_OK_MS);
}

// Sends one message to the person and, when the person is not the owner, to the active owner, each counted against
// the CMS's daily total. A failed or skipped send is audited (mail.fail, error code only) and never throws. Sent after
// the answer when ctx is given.
async function toPersonAndOwner(env, ctx, u, msg) {
  const send = async () => {
    try {
      const to = [u.email];
      if (u.role !== 'owner') {
        const owner = await env.DB.prepare("SELECT email FROM users WHERE role = 'owner' AND active = 1").first();
        if (owner?.email && owner.email !== u.email) to.push(owner.email);
      }
      for (const address of to) {
        const r = (await countDaily(env, Date.now())) ? await sendMail(env, { to: address, ...msg }) : { ok: false, code: 'E_DAILY_LIMIT_CMS' };
        if (!r.ok) await audit(env, u.id, 'mail.fail', `user:${u.id}`, { code: r.code });
      }
    } catch {
      // never let a notice turn into an error
    }
  };
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(send());
  else await send();
}

// A security notice (mail.js noticeEmail: password, authenticator, backup_renewed, backup_used, lock) about user u
// (a users row), to the person and the owner. extra: { left } or { minutes }. Audited as notice.<kind> (no secrets).
export async function securityNotice(env, ctx, u, kind, extra = {}) {
  await audit(env, u.id, `notice.${kind}`, `user:${u.id}`, {});
  await toPersonAndOwner(env, ctx, u, noticeEmail({ kind, name: u.name, owner: u.role === 'owner', at: Date.now(), ...extra }));
}

// Undoes rememberDevice for a new device whose sign-in did not finish: marked removed, so the next sign-in from it
// still counts as new and alerts.
export const forgetNewDevice = (env, id, now) => env.DB.prepare('UPDATE devices SET removed_at = ? WHERE id = ?').bind(now, id).run();

// Audits device.new and sends the alerts (to the person; also to the owner when the person is not the owner) after
// the answer. A failed or skipped alert is audited (mail.fail, error code only) and never changes the sign-in.
export async function newDeviceAlerts(env, ctx, u, device, deviceId, now) {
  await audit(env, u.id, 'device.new', `user:${u.id}`, { device: deviceId, name: device });
  await toPersonAndOwner(env, ctx, u, alertEmail({ name: u.name, device, at: now }));
}

const listOf = async (env, userId, currentId) => {
  const { results } = await env.DB.prepare('SELECT id, name, first_at, last_at FROM devices WHERE user_id = ? AND removed_at IS NULL ORDER BY last_at DESC')
    .bind(userId).all();
  return results.map((d) => ({ id: d.id, name: d.name, firstAt: d.first_at, lastAt: d.last_at, current: d.id === currentId }));
};

// Removes one device of userId and ends its sessions, in one batch. False when it is not an active device of userId.
async function removeDevice(env, actorId, userId, deviceId) {
  // the app of each ended session is told "this computer was removed" (device_removed), only for an active device
  const active = 'device_id = ? AND user_id = ? AND EXISTS (SELECT 1 FROM devices WHERE id = ? AND user_id = ? AND removed_at IS NULL)';
  const [, , done] = await env.DB.batch([
    ...recordEnds(env, 'device_removed', active, [deviceId, userId, deviceId, userId]),
    env.DB.prepare('UPDATE devices SET removed_at = ? WHERE id = ? AND user_id = ? AND removed_at IS NULL RETURNING id').bind(Date.now(), deviceId, userId),
    env.DB.prepare('DELETE FROM sessions WHERE device_id = ? AND user_id = ?').bind(deviceId, userId),
  ]);
  if (!done?.results?.length) return false;
  await audit(env, actorId, 'device.remove', `user:${userId}`, { device: deviceId });
  return true;
}

// GET /v1/me/devices -> {devices: [{id, name, firstAt, lastAt, current}]} (removed devices are not listed).
export async function myDevicesRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  return json({ devices: await listOf(env, user.id, session.device_id) });
}

// DELETE /v1/me/devices/:id -> 204 (its sessions end, also this one when it is this device); 404 when there is no
// such active device, 403 forbidden when it is someone else's.
export async function removeMyDeviceRoute(request, m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const id = Number(m[1]);
  const d = await env.DB.prepare('SELECT user_id, removed_at FROM devices WHERE id = ?').bind(id).first();
  if (!d) return error(404, 'not_found');
  if (d.user_id !== user.id) return error(403, 'forbidden');
  if (!(await removeDevice(env, user.id, user.id, id))) return error(404, 'not_found');
  return noContent();
}

async function ownerAndMember(env, request, idText) {
  const { user, session } = await requireSession(env, request, { roles: ['owner'] });
  const u = await env.DB.prepare('SELECT id FROM users WHERE id = ?').bind(Number(idText)).first();
  if (!u) throw error(404, 'not_found');
  return { user, session, member: u };
}

// GET /v1/team/:id/devices (owner only) -> {devices: [...]}, as /v1/me/devices for that person.
export async function teamDevicesRoute(request, m, env) {
  const { session, member } = await ownerAndMember(env, request, m[1]);
  return json({ devices: await listOf(env, member.id, session.device_id) });
}

// DELETE /v1/team/:id/devices/:deviceId (owner only) -> 204; 404 when the person has no such active device.
export async function removeTeamDeviceRoute(request, m, env) {
  const { user, member } = await ownerAndMember(env, request, m[1]);
  if (!(await removeDevice(env, user.id, member.id, Number(m[2])))) return error(404, 'not_found');
  return noContent();
}
