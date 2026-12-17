// Sessions: a random bearer token for the desktop app. Only its SHA-256 is stored.
// Limits (owner's decision 2026-12-09): a session ends 24 hours after the full sign-in that started it (full_at;
// 401 session_ended, reason daily: only a full sign-in helps). After 1 hour without use it is LOCKED: every route
// answers 401 locked, except unlock and logout, until the password is given again (POST /v1/auth/unlock); the session
// itself is kept. (The app also locks itself after 15 minutes idle.)
import { json, error, noContent } from './http.js';
import { randomToken, sha256Hex } from './crypto.js';
import { meOf } from './auth.js';

const DAY = 24 * 3600 * 1000;
export const SESSION_MS = DAY;
export const IDLE_MS = 3600 * 1000;
const SEEN_EVERY_MS = 5 * 60 * 1000; // seen_at is written at most this often (one D1 write per 5 minutes, not per request)
const TOKEN_RE = /^Bearer ([A-Za-z0-9_-]{43})$/;
// Routes that answer before first-login setup is finished. Everything else is 403 setup_required until then.
const SETUP_PATHS = /^\/v1\/(me(\/.*)?|auth\/.*|setup\/.*)$/;
// session_ends (migration 0010): why sessions were ended by someone else, kept this long, answered as these errors.
export const ENDS_KEEP_MS = 30 * DAY;
const END_ERRORS = { deactivated: 'account_off', device_removed: 'device_removed', reset: 'signed_out' };

// Two statements for a batch, placed BEFORE the DELETE FROM sessions they explain: rows older than 30 days go, then
// every session matched by `where` (a condition on sessions, with `binds`) is recorded with `reason`.
export function recordEnds(env, reason, where, binds, now = Date.now()) {
  return [
    env.DB.prepare('DELETE FROM session_ends WHERE at < ?').bind(now - ENDS_KEEP_MS),
    env.DB.prepare(
      `INSERT INTO session_ends (token_hash, reason, at) SELECT token_hash, ?, ? FROM sessions WHERE ${where}
       ON CONFLICT(token_hash) DO UPDATE SET reason = excluded.reason, at = excluded.at`,
    ).bind(reason, now, ...binds),
  ];
}

// The error for a token with no session: account_off, device_removed or signed_out (also for an unknown token).
async function endedAs(env, tokenHash, now) {
  const r = await env.DB.prepare('SELECT reason FROM session_ends WHERE token_hash = ? AND at >= ?').bind(tokenHash, now - ENDS_KEEP_MS).first();
  return END_ERRORS[r?.reason] || 'signed_out';
}

// Starts a session for userId and returns the plain token (given to the app once), or null when the user is not
// active or has no password at that moment (a reset or deactivation that landed after the caller's check), or, when
// pwHash is given, no longer has that password. The check and the insert are one statement. deviceId: the devices row
// the session runs on (removing that device ends the session). now: the time of the full sign-in (full_at); the
// session ends at now + 24 h (fullUntil, answered to the app).
// `guard`: { sql, binds }, extra conditions of the SAME insert (a passkey sign-in: the passkey still active and the pairing still
// the one used), so what the caller read earlier cannot have changed between the read and the session (review N-7).
export async function startSession(env, userId, device = '', { pwHash = null, deviceId = null, now = Date.now(), guard = null } = {}) {
  const token = randomToken(32);
  const r = await env.DB.prepare(
    'INSERT INTO sessions (id, user_id, token_hash, device, created_at, seen_at, expires_at, device_id, full_at) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND active = 1 AND pw_hash IS NOT NULL AND (? IS NULL OR pw_hash = ?))' + (guard ? ` AND (${guard.sql})` : ''),
  ).bind(randomToken(16), userId, await sha256Hex(token), String(device || '').slice(0, 80), now, now, now + SESSION_MS, deviceId, now, userId, pwHash, pwHash, ...(guard ? guard.binds : []))
    .run();
  return r.meta?.changes ? token : null;
}

// True when the user has done everything first login asks for: password, profile, TOTP (every role), and, for
// anyone whose TOTP is on (also an optional or a new phone later), its recovery codes confirmed as saved.
export function setupDone(u) {
  const s = meOf(u).setup;
  return s.password && s.profile && (!s.totpRequired || s.totp) && (!s.totp || s.recoveryAcked);
}

// Checks the Bearer token and returns { user, session }, or THROWS a ready Response:
// 401 signed_out (no, unknown token, or an inactive user, whose sessions are all ended), or for a session ended by
//   someone else (session_ends) 401 account_off (deactivated) or device_removed,
// 401 {error: "session_ended", reason: "daily"} (24 hours after the full sign-in; the row is deleted),
// 401 locked (no use for over 1 hour; the session is kept) unless allowLocked (unlock and logout),
// 403 setup_required (setup not finished; only honoured as skipped when allowSetup is set AND the path is a setup path),
// 403 forbidden (role not in roles).
export async function requireSession(env, request, { roles, allowSetup = false, allowLocked = false } = {}) {
  const m = (request.headers.get('authorization') || '').match(TOKEN_RE);
  if (!m) throw error(401, 'signed_out');
  const hash = await sha256Hex(m[1]);
  const session = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(hash).first();
  const now = Date.now();
  if (!session) throw error(401, await endedAs(env, hash, now));
  if (now >= session.expires_at) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
    throw json({ error: 'session_ended', reason: 'daily' }, 401);
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first();
  if (!user || user.active !== 1) {
    if (user) await env.DB.batch([...recordEnds(env, 'deactivated', 'user_id = ?', [user.id], now), env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id)]);
    else await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(session.user_id).run();
    throw error(401, user ? 'account_off' : 'signed_out');
  }
  // checked after the account (a deactivated person is told so, not asked for the password)
  const idle = now - session.seen_at > IDLE_MS;
  if (idle && !allowLocked) throw error(401, 'locked');
  if (!idle && now - session.seen_at >= SEEN_EVERY_MS) {
    // the device's last use follows the session's, at most every 5 minutes too
    await env.DB.batch([
      env.DB.prepare('UPDATE sessions SET seen_at = ? WHERE id = ?').bind(now, session.id),
      env.DB.prepare('UPDATE devices SET last_at = ? WHERE id = ? AND last_at < ?').bind(now, session.device_id, now),
    ]);
    session.seen_at = now;
  }
  const exempt = allowSetup && SETUP_PATHS.test(new URL(request.url).pathname);
  if (!exempt && !setupDone(user)) throw error(403, 'setup_required');
  if (roles && !roles.includes(user.role)) throw error(403, 'forbidden');
  return { user, session };
}

// GET /v1/me -> me plus backupLeft (how many backup OTPs are still unused).
export async function meRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const left = await env.DB.prepare('SELECT COUNT(*) AS n FROM recovery_codes WHERE user_id = ? AND used_at IS NULL').bind(user.id).first();
  return json({ ...meOf(user), backupLeft: left?.n ?? 0 });
}

// GET /v1/me/sessions -> {sessions: [{id, device, created_at, seen_at, current}]}. Never a token hash.
export async function sessionsRoute(request, _m, env) {
  const { user, session } = await requireSession(env, request, { allowSetup: true });
  const { results } = await env.DB.prepare('SELECT id, device, created_at, seen_at FROM sessions WHERE user_id = ? ORDER BY seen_at DESC')
    .bind(user.id).all();
  return json({ sessions: results.map((s) => ({ ...s, current: s.id === session.id })) });
}

// DELETE /v1/me/sessions/:id -> 204; 404 when it is not one of the caller's own sessions.
export async function endSessionRoute(request, m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  const r = await env.DB.prepare('DELETE FROM sessions WHERE id = ? AND user_id = ?').bind(m[1], user.id).run();
  if (!r.meta?.changes) return error(404, 'not_found');
  return noContent();
}
