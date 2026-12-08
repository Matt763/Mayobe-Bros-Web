// Sign-in basics: password salts, invites and accepting an invite.
// The desktop app derives key = Argon2id(password, salt) and sends it base64url; the server never sees the password
// and stores only pw_hash = HMAC(PEPPER, key).
import { json, error, readJson } from './http.js';
import { sha256Hex, hmacHex, safeEqual } from './crypto.js';
import { startSession } from './session.js';
import { audit } from './audit.js';

const JSON_LIMIT = 64 * 1024; // same as JSON_LIMIT in index.js (not imported: index.js imports this file)
export const KDF = { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 };
export const ROLES = ['owner', 'admin', 'publisher'];
export const INVITE_DAYS = 7;
const DAY = 24 * 3600 * 1000;
const CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 31 characters, no 0/O, 1/I/L
const CODE_LEN = 10;
const NO_HASH = '0'.repeat(64); // compared against when there is no invite, so every refusal does the same work

export const normEmail = (e) => e.trim().toLowerCase();
const normCode = (c) => c.toUpperCase().replace(/\s+/g, '');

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

// An invite code: 10 characters from the unambiguous alphabet.
export const newInviteCode = () => randomCode(CODE_LEN);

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
    name: u.name,
    role: u.role,
    setup: {
      password: u.pw_hash != null,
      totp: u.totp_on === 1,
      totpRequired: u.role === 'owner' || u.role === 'admin',
      // the recovery codes made with TOTP were confirmed as saved (0 only while fresh codes wait, migration 0008)
      recoveryAcked: u.recovery_acked !== 0,
      profile: profileDone(profile),
    },
    profile,
  };
}

function userExists() {
  const err = new Error('user exists');
  err.code = 'user_exists'; // mapped to 409 by the route that invites people
  return err;
}

// Creates the user (if new, with a fresh salt) and a 7-day invite. Returns the plain code (shown once; only its SHA-256 is stored).
// Never takes over an account: a user who has a password is refused, and a pending user (no password yet) is
// re-invited (the earlier invite replaced) only with the same name and role. Password reset is a separate flow.
// Options: nameKey is stored on a new user (UNIQUE: a taken key makes the INSERT throw); onlyNew refuses any existing
// email, pending or not (the team route: re-inviting is done with a reset).
export async function createInvite(env, { email, name, role }, { nameKey = null, onlyNew = false } = {}) {
  if (!ROLES.includes(role)) throw new Error('bad role');
  if (typeof email !== 'string' || typeof name !== 'string') throw new Error('bad invite');
  const e = normEmail(email);
  const n = name.trim();
  const now = Date.now();
  const old = await env.DB.prepare('SELECT id, name, role, pw_hash FROM users WHERE email = ?').bind(e).first();
  if (old && (onlyNew || old.pw_hash != null || old.role !== role || old.name !== n)) throw userExists();
  if (!old) {
    await env.DB.prepare('INSERT INTO users (email, name, name_key, role, salt, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .bind(e, n, nameKey, role, newSalt(), now)
      .run();
  }
  const u = await env.DB.prepare('SELECT id FROM users WHERE email = ? AND pw_hash IS NULL').bind(e).first();
  if (!u) throw userExists();
  const code = newInviteCode();
  await env.DB.prepare(
    'INSERT INTO invites (user_id, code_hash, expires_at) VALUES (?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, expires_at = excluded.expires_at',
  ).bind(u.id, await sha256Hex(code), now + INVITE_DAYS * DAY).run();
  return code;
}

// POST /v1/auth/salt {email} -> {salt, kdf}. A known and an unknown email get answers of the same shape.
export async function saltRoute(request, _m, env) {
  const body = await readJson(request, JSON_LIMIT);
  if (typeof body.email !== 'string') return error(400, 'bad_request');
  const email = normEmail(body.email);
  const fake = await fakeSalt(env, email); // computed for every email, so both paths do the same work
  const u = await env.DB.prepare('SELECT salt FROM users WHERE email = ?').bind(email).first();
  return json({ salt: u?.salt || fake, kdf: KDF });
}

// POST /v1/setup/accept {email, code, key[, device]} -> {token, me}
export async function acceptRoute(request, _m, env) {
  const { email, code, key, device } = await readJson(request, JSON_LIMIT);
  if (typeof email !== 'string' || typeof code !== 'string' || typeof key !== 'string') return error(400, 'bad_request');
  if (device !== undefined && typeof device !== 'string') return error(400, 'bad_request');
  if (!isKey(key)) return error(400, 'bad_key');

  const now = Date.now();
  const row = await env.DB.prepare(
    'SELECT u.id, u.active, i.code_hash AS invite_hash, i.expires_at AS invite_expires FROM users u LEFT JOIN invites i ON i.user_id = u.id WHERE u.email = ?',
  ).bind(normEmail(email)).first();
  // One path for every refusal (unknown email, no invite, wrong, used or expired code, inactive user):
  // the code is always hashed and compared.
  const given = await sha256Hex(normCode(code));
  const match = safeEqual(given, row?.invite_hash ?? NO_HASH);
  if (!(match && row?.invite_hash && row.active === 1 && row.invite_expires > now)) return error(400, 'invite_invalid');

  // The claim is atomic: the UPDATE succeeds only for an active user with no password whose invite is still there and
  // unexpired, in the same batch that deletes the invite. Of two accepts racing with one code, only one gets a row back.
  const pwHash = await hmacHex(env.PEPPER, key);
  const [claimed] = await env.DB.batch([
    env.DB.prepare(
      'UPDATE users SET pw_hash = ? WHERE id = ? AND active = 1 AND pw_hash IS NULL AND EXISTS (SELECT 1 FROM invites WHERE user_id = ? AND code_hash = ? AND expires_at > ?) RETURNING id',
    ).bind(pwHash, row.id, row.id, given, now),
    env.DB.prepare('DELETE FROM invites WHERE user_id = ? AND code_hash = ?').bind(row.id, given),
  ]);
  if (!claimed?.results?.length) return error(400, 'invite_invalid');
  const token = await startSession(env, row.id, device, { pwHash });
  if (!token) return error(400, 'invite_invalid'); // reset or deactivated between the claim and now
  await audit(env, row.id, 'invite.accepted', `user:${row.id}`);
  const u = await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(row.id).first();
  return json({ token, me: meOf(u) });
}
