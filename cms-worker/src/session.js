// Sessions: a random bearer token for the desktop app. Only its SHA-256 is stored.
// A session ends after 12 hours without use or 30 days after it started, whichever comes first.
import { json, error, noContent } from './http.js';
import { randomToken, sha256Hex } from './crypto.js';
import { meOf } from './auth.js';

export const SESSION_DAYS = 30;
const DAY = 24 * 3600 * 1000;
export const IDLE_MS = 12 * 3600 * 1000;
const SEEN_EVERY_MS = 5 * 60 * 1000; // seen_at is written at most this often (one D1 write per 5 minutes, not per request)
const TOKEN_RE = /^Bearer ([A-Za-z0-9_-]{43})$/;
// Routes that answer before first-login setup is finished. Everything else is 403 setup_required until then.
const SETUP_PATHS = /^\/v1\/(me(\/.*)?|auth\/.*|setup\/.*)$/;

// Starts a session for userId and returns the plain token (given to the app once), or null when the user is not
// active or has no password at that moment (a reset or deactivation that landed after the caller's check), or, when
// pwHash is given, no longer has that password. The check and the insert are one statement. deviceId: the devices row
// the session runs on (removing that device ends the session).
export async function startSession(env, userId, device = '', { pwHash = null, deviceId = null } = {}) {
  const token = randomToken(32);
  const now = Date.now();
  const r = await env.DB.prepare(
    'INSERT INTO sessions (id, user_id, token_hash, device, created_at, seen_at, expires_at, device_id) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ? AND active = 1 AND pw_hash IS NOT NULL AND (? IS NULL OR pw_hash = ?))',
  ).bind(randomToken(16), userId, await sha256Hex(token), String(device || '').slice(0, 80), now, now, now + SESSION_DAYS * DAY, deviceId, userId, pwHash, pwHash)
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
// 401 signed_out (no, unknown token, or an inactive user, whose sessions are all ended),
// 401 session_expired (idle 12 h or 30 days old; the row is deleted),
// 403 setup_required (setup not finished; only honoured as skipped when allowSetup is set AND the path is a setup path),
// 403 forbidden (role not in roles).
export async function requireSession(env, request, { roles, allowSetup = false } = {}) {
  const m = (request.headers.get('authorization') || '').match(TOKEN_RE);
  if (!m) throw error(401, 'signed_out');
  const session = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(await sha256Hex(m[1])).first();
  if (!session) throw error(401, 'signed_out');
  const now = Date.now();
  if (now - session.seen_at > IDLE_MS || now >= session.expires_at) {
    await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(session.id).run();
    throw error(401, 'session_expired');
  }
  const user = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(session.user_id).first();
  if (!user || user.active !== 1) {
    await env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(session.user_id).run();
    throw error(401, 'signed_out');
  }
  if (now - session.seen_at >= SEEN_EVERY_MS) {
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

// GET /v1/me
export async function meRoute(request, _m, env) {
  const { user } = await requireSession(env, request, { allowSetup: true });
  return json(meOf(user));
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
