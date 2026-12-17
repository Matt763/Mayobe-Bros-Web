// Crypto for the CMS Worker: random tokens, SHA-256, HMAC, constant-time compare, TOTP (RFC 6238) and sealed secrets.
// WebCrypto only (crypto.subtle, crypto.getRandomValues): global in Workers and in Node 22+. No dependencies.
// Anything that uses crypto.subtle is async and returns a Promise.

const enc = new TextEncoder();
const dec = new TextDecoder();
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; // RFC 4648

const MIN_KEY = 16; // shortest key string accepted: a missing env secret must never become a key
const MIN_TOTP_BYTES = 10; // RFC 4226 minimum secret length

function needKey(keyString) {
  if (typeof keyString !== 'string' || keyString.length < MIN_KEY) throw new Error('missing or short key');
  return keyString;
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function unb64url(s) {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s)) throw new Error('bad base64url');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Base32 without padding.
export function base32Encode(bytes) {
  let out = '';
  let bits = 0;
  let value = 0;
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

// Accepts lowercase, spaces and '=' padding; throws on any other character, a non-string or empty input.
export function base32Decode(s) {
  if (typeof s !== 'string') throw new Error('bad base32');
  const clean = s.toUpperCase().replace(/[\s=]/g, '');
  if (!clean) throw new Error('bad base32');
  const out = [];
  let bits = 0;
  let value = 0;
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) throw new Error('bad base32');
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Uint8Array.from(out);
}

// `bytes` random bytes as base64url (32 bytes = 43 characters).
export function randomToken(bytes = 32) {
  return b64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256Hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
}

// HMAC-SHA-256 of msg under keyString (e.g. the server PEPPER), as hex.
export async function hmacHex(keyString, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(needKey(keyString)), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}

// A typed one-time secret (backup OTP, invitation key, email OTP) as compared: upper case, spaces and dashes removed.
export const normOtp = (s) => String(s ?? '').toUpperCase().replace(/[\s-]+/g, '');

// The stored form of a backup OTP: keyed with the PEPPER and bound to its user, so a database leak alone gives nothing
// to try offline and one guess never covers two users. `norm` is the normalised OTP (normOtp).
export const backupHash = (pepper, userId, norm) => hmacHex(pepper, `rk:${userId}:${norm}`);

// The stored form of an invitation key (normalised with normOtp), keyed with the PEPPER.
export const inviteHash = (pepper, norm) => hmacHex(pepper, `inv:${norm}`);

// The stored form of a temporary password (its text as emailed, never changed), keyed with the PEPPER. The "tmp:" label
// keeps it apart from an invitation key's "inv:" and from the first run's "boot:".
export const tempHash = (pepper, text) => hmacHex(pepper, `tmp:${text}`);

// The stored form of the owner's first-run password: the Argon2id KEY the app derives from it (43 characters), keyed with
// the PEPPER. The script scripts/owner-invite.mjs writes it, the Worker compares it at sign-in.
export const bootHash = (pepper, key) => hmacHex(pepper, `boot:${key}`);

// Constant-time string compare: always walks the longer length, folds the length difference into the result.
// Anything that is not a string is never equal (no coercion: null must not equal "null").
export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = a;
  const y = b;
  const n = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < n; i++) diff |= (x.charCodeAt(i) | 0) ^ (y.charCodeAt(i) | 0);
  return diff === 0;
}

// 20 random bytes as base32 (32 characters), for an authenticator app.
export function newTotpSecret() {
  return base32Encode(crypto.getRandomValues(new Uint8Array(20)));
}

// HMAC-SHA-1 key for TOTP. Throws on a non-string, empty, invalid or short (< 10 bytes) secret.
async function totpKey(secretBase32) {
  const raw = base32Decode(secretBase32);
  if (raw.length < MIN_TOTP_BYTES) throw new Error('short totp secret');
  return crypto.subtle.importKey('raw', raw, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
}

async function codeAt(key, unixSeconds) {
  const counter = Math.floor(unixSeconds / 30);
  const msg = new Uint8Array(8);
  const view = new DataView(msg.buffer);
  view.setUint32(0, Math.floor(counter / 2 ** 32));
  view.setUint32(4, counter >>> 0);
  const h = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const o = h[h.length - 1] & 15;
  const bin = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(bin % 1e6).padStart(6, '0');
}

const finite = (t) => typeof t === 'number' && Number.isFinite(t);

// RFC 6238 TOTP: HMAC-SHA-1, 30 s step, 6 digits with leading zeros. Throws on a bad secret or a non-finite time.
export async function totpCode(secretBase32, unixSeconds) {
  if (!finite(unixSeconds)) throw new Error('bad time');
  return codeAt(await totpKey(secretBase32), unixSeconds);
}

// True when code (exactly 6 ASCII digits after trimming) matches the step of unixSeconds or one step either side.
// Never throws: a bad secret, code or time is simply false.
export async function verifyTotp(secretBase32, code, unixSeconds) {
  if (typeof code !== 'string') return false;
  const c = code.trim();
  if (!/^[0-9]{6}$/.test(c) || !finite(unixSeconds)) return false;
  let key;
  try {
    key = await totpKey(secretBase32);
  } catch {
    return false;
  }
  let ok = false;
  for (const d of [-1, 0, 1]) {
    if (safeEqual(await codeAt(key, unixSeconds + d * 30), c)) ok = true;
  }
  return ok;
}

// AES-GCM key from a high-entropy secret (e.g. TOTP_KEY): SHA-256 of the string, 256 bits.
async function aesKey(keyString) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode(needKey(keyString)));
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

// A key for one purpose, derived from a high-entropy secret with HKDF-SHA-256 (RFC 5869): the same secret gives a different,
// unrelated key for every label, so the key that seals the vault (label "vault-v1") is not the key that seals authenticator
// secrets. Returns the key as a base64url string (43 characters), which seal() and unseal() take as their key string.
export async function hkdfKey(keyString, label) {
  const base = await crypto.subtle.importKey('raw', enc.encode(needKey(keyString)), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('mayobe-cms'), info: enc.encode(String(label)) }, base, 256);
  return b64url(new Uint8Array(bits));
}

// AES-GCM parameters: the additional data (aad) is authenticated but not stored; opening needs the same text. Left out when
// empty, so every value sealed before aad existed still opens.
const gcm = (iv, aad) => (aad ? { name: 'AES-GCM', iv, additionalData: enc.encode(String(aad)) } : { name: 'AES-GCM', iv });

// Encrypts text for storage: "v1.<base64url iv>.<base64url ciphertext+tag>", a random 12-byte IV each time. aad: text the
// ciphertext is bound to (the vault passes the key's NAME, so a ciphertext moved to another row cannot be opened).
export async function seal(text, keyString, aad = '') {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(gcm(iv, aad), await aesKey(keyString), enc.encode(text));
  return `v1.${b64url(iv)}.${b64url(new Uint8Array(ct))}`;
}

// Opens a sealed string. Throws on a wrong version, a wrong key, a different aad or any changed byte.
export async function unseal(sealed, keyString, aad = '') {
  const parts = String(sealed).split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') throw new Error('bad sealed value');
  const iv = unb64url(parts[1]);
  if (iv.length !== 12) throw new Error('bad sealed value');
  const pt = await crypto.subtle.decrypt(gcm(iv, aad), await aesKey(keyString), unb64url(parts[2]));
  return dec.decode(pt);
}
