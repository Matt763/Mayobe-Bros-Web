// Sign-in basics: password salts, invites and accepting an invite.
// The desktop app derives key = Argon2id(password, salt) and sends it base64url; the server never sees the password
// and stores only pw_hash = HMAC(PEPPER, key).
import { json, error, readJson } from './http.js';
import { sha256Hex, hmacHex, safeEqual, normOtp, inviteHash } from './crypto.js';
import { startSession, SESSION_MS } from './session.js';
import { audit } from './audit.js';
import { reserve, fail, succeeded, refundAll, accountKey, requestNet, lockedAnswer, throttle, saltKey } from './lockout.js';
import { openChallenge, openRow, issueEmail, takeTry, codeMatches, claim, isDeviceId, isChallengeId } from './challenge.js';
import { rememberDevice, forgetNewDevice, newDeviceAlerts } from './devices.js';
import { deviceOf } from './login.js';
import { normUsername } from './username.js';
import { DEFAULT_SITE, maySite } from './sites.js';

const JSON_LIMIT = 64 * 1024; // same as JSON_LIMIT in index.js (not imported: index.js imports this file)
export const KDF = { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 };
export const ROLES = ['owner', 'admin', 'publisher'];
export const INVITE_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 31 characters, no 0/O, 1/I/L
export const INVITE_LEN = 16; // about 79 bits (owner's decision 2026-12-09)
const NO_HASH = '0'.repeat(64); // compared against when there is no invite, so every refusal does the same work

export const normEmail = (e) => e.trim().toLowerCase();

const IDENT_MAX = 254;

// The account a request names, as typed: `identifier` (a username or an email) or the older `email` field, trimmed and
// lower case. null when it is missing, not a string, empty, longer than an email can be, or when both fields are given
// and differ (a request that names two accounts names none).
export function identOf(body) {
  const { identifier, email } = body;
  if (identifier !== undefined && email !== undefined && identifier !== email) return null;
  const v = identifier !== undefined ? identifier : email;
  if (typeof v !== 'string') return null;
  const ident = normUsername(v); // ASCII letters only: the Kelvin sign must not fold into a "k"
  return ident && ident.length <= IDENT_MAX ? ident : null;
}

// Who a name reaches (owner's decision 2026-12-14, a security review): an account WITH a username is reached ONLY by that
// username; an account without one (older rows) is reached by its email. The email of an account that has a username finds
// nobody, exactly like an unknown name, so nobody can pair a username with an email by asking (the salt, the sign-in and the
// temporary-password routes all answer a found and a not found name alike). A username never holds an "@" (users.username
// CHECK, username.js), so the two kinds of name cannot collide. `ident` is trimmed and lower case (identOf).
export const REACH = 'lower(username) = ?1 OR (username IS NULL AND email = ?1)';
export const resolveUser = (env, ident) => env.DB.prepare(`SELECT * FROM users WHERE ${REACH}`).bind(ident).first();

function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const hexBytes = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));

// A fresh 16-byte password salt (base64url, 22 characters).
export const newSalt = () => b64url(crypto.getRandomValues(new Uint8Array(16)));

// The salt answered for an email with no user: stable, and shaped like a real one.
async function fakeSalt(env, email) {
  return b64url(hexBytes((await hmacHex(env.PEPPER, `salt:${email}`)).slice(0, 32)));
}

// `len` characters from the unambiguous alphabet, without modulo bias (bytes 248..255 are skipped; 248 = 8 * 31).
export function randomCode(len) {
  let out = '';
  while (out.length < len) {
    for (const b of crypto.getRandomValues(new Uint8Array(16))) {
      if (b < 248 && out.length < len) out += CODE_ALPHABET[b % 31];
    }
  }
  return out;
}

// An invitation key: 16 characters from the unambiguous alphabet. Stored only as inviteHash (keyed with the PEPPER).
export const newInviteCode = () => randomCode(INVITE_LEN);

// True when s is canonical base64url (no padding) of exactly 32 bytes: 43 characters, the last one carrying 2 zero bits.
export function isKey(s) {
  return typeof s === 'string' && /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(s);
}

// The saved profile: an object from profile_json (the column defaults to '{}', "not set"), or null.
export function parseProfile(text) {
  if (typeof text !== 'string') return null;
  try {
    const p = JSON.parse(text);
    return p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length ? p : null;
  } catch {
    return null;
  }
}

// A profile counts as done when it has every required field (PUT /v1/me/profile saves only checked, complete ones).
const PROFILE_REQUIRED = ['name', 'slug', 'roleLine', 'bio'];
const profileDone = (p) => p != null && PROFILE_REQUIRED.every((k) => typeof p[k] === 'string' && p[k].length > 0);

// What the app may know about a user (a users row). Never the salt, hashes or secrets.
export function meOf(u) {
  const profile = parseProfile(u.profile_json);
  return {
    id: u.id,
    email: u.email,
    username: u.username ?? null,
    name: u.name,
    role: u.role,
    setup: {
      password: u.pw_hash != null,
      totp: u.totp_on === 1,
      totpRequired: true, // every role (owner's decision 2026-12-09)
      // the recovery codes made with TOTP were confirmed as saved (0 only while fresh codes wait, migration 0008)
      recoveryAcked: u.recovery_acked !== 0,
      profile: profileDone(profile),
    },
    profile,
    // only for someone who does not work on the first website: they have no author page there (the app words the profile
    // screen without it). Nothing is said about any website.
    ...(maySite(u, DEFAULT_SITE) ? {} : { authorPage: false }),
  };
}

function userExists() {
  const err = new Error('user exists');
  err.code = 'user_exists'; // mapped to 409 by the route that invites people
  return err;
}

// Creates the user (if new, with a fresh salt) and a 7-day invite. Returns the plain invitation key (shown once; only
// HMAC-SHA-256(PEPPER, "inv:" + key) is stored).
// Never takes over an account: a user who has a password is refused, and a pending user (no password yet) is
// re-invited (the earlier invite replaced) only with the same name and role. Password reset is a separate flow.
// Options: nameKey is stored on a new user (UNIQUE: a taken key makes the INSERT throw); onlyNew refuses any existing
// email, pending or not (the team route: re-inviting is done with a reset); username (already checked, see
// username.js) is stored on a new user (UNIQUE: a taken one makes the INSERT throw); a pending person keeps theirs.
export async function createInvite(env, { email, name, role }, { nameKey = null, onlyNew = false, username = null, sites = null } = {}) {
  if (!ROLES.includes(role)) throw new Error('bad role');
  if (typeof email !== 'string' || typeof name !== 'string') throw new Error('bad invite');
  const e = normEmail(email);
  const n = name.trim();
  const now = Date.now();
  const old = await env.DB.prepare('SELECT id, name, role, pw_hash FROM users WHERE email = ?').bind(e).first();
  if (old && (onlyNew || old.pw_hash != null || old.role !== role || old.name !== n)) throw userExists();
  if (!old) {
    // sites: the websites the owner chose (a JSON list, src/sites.js storedSites), null for every website
    await env.DB.prepare('INSERT INTO users (email, name, name_key, username, role, salt, created_at, sites) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .bind(e, n, nameKey, username, role, newSalt(), now, sites)
      .run();
  }
  const u = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND pw_hash IS NULL').bind(e).first();
  if (!u) throw userExists();
  const code = newInviteCode();
  await env.DB.prepare(
    `INSERT INTO invites (user_id, code_hash, expires_at, kind, tries, created_at) VALUES (?1, ?2, ?3, 'invite', 0, ?4)
     ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at, kind = 'invite', tries = 0, locked_until = NULL, created_at = excluded.created_at`,
  ).bind(u.id, await inviteHash(env.PEPPER, code), now + INVITE_DAYS * DAY, now).run();
  return code;
}

// POST /v1/auth/salt {identifier} (a username, or the email of an account that has none; the older {email} still works) ->
// {salt, kdf}. The real salt answers only the name that reaches the account (resolveUser): an account with a username answers
// only to it, and its email gets a made-up salt like any unknown name (stable per name, 22 characters like a real one), so the
// answers cannot be used to pair a username with an email or to tell a real name from a made-up one. One lookup and one HMAC
// for every name. At most 30 asks per 10 minutes per network (429 locked {retryAfter}), so probing cannot be scripted cheaply.
// This one lookup also serves the first run and "create your new password".
export const SALT_MAX = 30;
export const SALT_WINDOW_MS = 10 * 60 * 1000;
export async function saltRoute(request, _m, env) {
  const body = await readJson(request, JSON_LIMIT);
  const ident = identOf(body);
  if (!ident) return error(400, 'bad_request');
  const t = await throttle(env, saltKey(request), SALT_MAX, SALT_WINDOW_MS, Date.now());
  if (!t.ok) return lockedAnswer(t.wait);
  const fake = await fakeSalt(env, ident); // computed for every name, so both paths do the same work
  const u = await env.DB.prepare(`SELECT salt FROM users WHERE ${REACH}`).bind(ident).first();
  return json({ salt: u?.salt || fake, kdf: KDF });
}

// POST /v1/setup/accept, two steps (owner's decisions 2026-12-09):
//   1. {identifier (or email), code, key, deviceId, deviceName?} (identifier: the username, or the email of an account that has
//      none, as for sign-in: resolveUser) -> the invitation key (`code`) is checked, each try counted against
//      the network's lockout (400 invite_invalid, audited; 429 locked); then an email OTP is sent to the invited
//      address: 401 {error: "otp_needed", challenge, stage: "email", maskedEmail, expiresIn, resendIn} (or 429
//      otp_wait {retryAfter, hourly}, 503 mail_unavailable; there is no other way in without mail). Nothing is set yet.
//   2. the same body plus {challenge, emailOtp} -> {token, me, fullUntil}. The email OTP is checked through the
//      sign-in lockout (401 email_otp_wrong, counted; email_otp_expired, not counted; 429 locked); only then is the
//      password set and the session started. The same body plus {challenge} alone sends the email OTP again.
// deviceId: the app's device id (43 characters base64url), required. totp and backup have no place here (400).
export async function acceptRoute(request, _m, env, ctx) {
  const body = await readJson(request, JSON_LIMIT);
  const { code, key, deviceId, challenge, emailOtp } = body;
  const ident = identOf(body);
  const name = deviceOf(body.deviceName, { cut: true });
  if (!ident || typeof code !== 'string' || typeof key !== 'string' || name === null) return error(400, 'bad_request');
  if (!isDeviceId(deviceId) || (challenge !== undefined && !isChallengeId(challenge))) return error(400, 'bad_request');
  if ((emailOtp !== undefined && typeof emailOtp !== 'string') || body.totp !== undefined || body.backup !== undefined) return error(400, 'bad_request');
  if (challenge === undefined && emailOtp !== undefined) return error(400, 'bad_request');
  if (!isKey(key)) return error(400, 'bad_key');

  const now = Date.now();
  // Every try at the invitation key costs a try of the NETWORK's lockout first (never the account's: guesses must
  // not lock the invited person out).
  const net = await reserve(env, [requestNet(request)], now);
  if (net.wait) return lockedAnswer(net.wait);
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.active, u.otp_locked_at, i.code_hash AS invite_hash, i.expires_at AS invite_expires FROM users u LEFT JOIN invites i ON i.user_id = u.id AND i.kind = 'invite' WHERE lower(u.username) = ?1 OR (u.username IS NULL AND u.email = ?1)`,
  ).bind(ident).first();
  // One path for every refusal (unknown email, no invite, wrong, used or expired key, inactive user):
  // the key is always hashed and compared.
  const given = await inviteHash(env.PEPPER, normOtp(code));
  const match = safeEqual(given, row?.invite_hash ?? NO_HASH);
  if (!(match && row?.invite_hash && row.active === 1 && row.invite_expires > now)) {
    await fail(env, net.slots, now, row?.id, 'invite', undefined, ctx);
    return error(400, 'invite_invalid');
  }
  if (row.otp_locked_at != null) { // 100 wrong OTPs in a row: only the owner clears it
    await refundAll(env, net.slots);
    return error(403, 'account_locked');
  }

  // The email OTP: sent first (and again on request), then checked (each check a counted try of the lockout) and used up.
  const deviceHash = await sha256Hex(deviceId);
  const person = { id: row.id, email: row.email, totp_on: 0 };
  if (emailOtp === undefined) {
    await refundAll(env, net.slots);
    if (challenge === undefined) return issueEmail(env, person, await openChallenge(env, row.id, 'accept', deviceHash, 'email', now), 'accept', name, now);
    const open = await openRow(env, challenge, row.id, 'accept', deviceHash, now);
    return open ? issueEmail(env, person, open.id, 'accept', name, now) : error(401, 'challenge_expired');
  }
  const acct = await reserve(env, [accountKey(row.email)], now);
  if (acct.wait) {
    await refundAll(env, net.slots);
    return lockedAnswer(acct.wait);
  }
  const slots = [...acct.slots, ...net.slots];
  const ch = await takeTry(env, challenge, row.id, 'accept', deviceHash, now);
  if (!ch) {
    await refundAll(env, slots);
    return error(401, 'email_otp_expired');
  }
  if (!(await codeMatches(env, ch, emailOtp))) return (await fail(env, slots, now, row.id, 'accept_otp', 'email_otp_wrong', ctx)).res;
  if (!(await claim(env, ch, now))) {
    await refundAll(env, slots);
    return error(401, 'email_otp_expired');
  }
  await succeeded(env, slots, { full: true });

  // The claim is atomic: the UPDATE succeeds only for an active user with no password whose invite is still there and
  // unexpired, in the same batch that deletes the invite. Of two accepts racing with one code, only one gets a row back.
  const pwHash = await hmacHex(env.PEPPER, key);
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      'UPDATE users SET pw_hash = ? WHERE id = ? AND active = 1 AND pw_hash IS NULL AND EXISTS (SELECT 1 FROM invites WHERE user_id = ? AND code_hash = ? AND kind = \'invite\' AND expires_at > ?) RETURNING id',
    ).bind(pwHash, row.id, row.id, given, now),
    env.DB.prepare('UPDATE users SET otp_fails = 0 WHERE id = ? AND pw_hash = ?').bind(row.id, pwHash),
    env.DB.prepare("DELETE FROM invites WHERE user_id = ? AND code_hash = ? AND kind = 'invite'").bind(row.id, given),
  ]);
  if (!claimed?.results?.length) return error(400, 'invite_invalid');
  const dev = await rememberDevice(env, row.id, deviceHash, name, now, true);
  const token = await startSession(env, row.id, name, { pwHash, deviceId: dev.id, now });
  if (!token) { // reset or deactivated between the claim and now
    if (dev.isNew) await forgetNewDevice(env, dev.id, now);
    return error(400, 'invite_invalid');
  }
  await audit(env, row.id, 'invite.accepted', `user:${row.id}`);
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.id).first();
  if (dev.isNew) await newDeviceAlerts(env, ctx, u, name, dev.id, now);
  return json({ token, me: meOf(u), fullUntil: now + SESSION_MS });
}
