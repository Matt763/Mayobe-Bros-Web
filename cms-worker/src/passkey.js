// Passkeys (WebAuthn) verifier, Part P of docs/superpowers/specs/2026-12-15-keys-accounts-updates-design.md.
// Pure functions, no dependency, WebCrypto only; the database and the routes live in passkey-routes.js.
//
// Written from the W3C WebAuthn Level 3 relying-party operations (7.1 registering, 7.2 verifying an assertion). Deliberately
// MINIMAL, so there is little to get wrong:
//   - one algorithm: ES256 (COSE alg -7, ECDSA with P-256 and SHA-256). Every other key type or algorithm is refused;
//   - attestation format "none" only (no attestation chain is ever trusted, read or stored);
//   - user presence AND user verification are both required, in registration and in every assertion (a touch alone is refused);
//   - the client data must be same-origin: `crossOrigin` true or a `topOrigin` is refused;
//   - the CBOR reader accepts only definite lengths, no tags, no floats, a bounded size and depth, and refuses repeated map keys.
// The signature counter and the suspect rule are applied by the caller (counterVerdict) because they need the stored row.
import { safeEqual } from './crypto.js';

const enc = new TextEncoder();
const utf8 = new TextDecoder('utf-8', { fatal: true });

export const CRED_ID_MAX = 512; // bytes; the specification allows 1023, no real authenticator needs more than 128
const AUTH_DATA_MAX = 4096;
const CDJ_MAX = 4096;
const CBOR_MAX = 8192;
const FLAG = { UP: 0x01, UV: 0x04, BE: 0x08, BS: 0x10, AT: 0x40, ED: 0x80 };

export class PasskeyError extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}
const refuse = (reason) => { throw new PasskeyError(reason); };

// ---------- base64url ----------

export function b64url(bytes) {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function unb64url(s, max = 8192) {
  if (typeof s !== 'string' || s.length > max * 2 || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) refuse('bad_base64');
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4));
  const out = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (out.length > max) refuse('too_long');
  return out;
}

// ---------- CBOR (RFC 8949, the subset WebAuthn uses) ----------

// Decodes ONE item at bytes[at]. Returns [value, nextOffset]. Maps become Map objects (keys: integers or text). THROWS PasskeyError.
function item(b, at, depth) {
  if (depth > 6 || at >= b.length) refuse('cbor');
  const ib = b[at];
  const major = ib >> 5;
  const ai = ib & 31;
  let p = at + 1;
  let arg;
  if (ai < 24) arg = ai;
  else if (ai === 24) { if (p + 1 > b.length) refuse('cbor'); arg = b[p]; p += 1; }
  else if (ai === 25) { if (p + 2 > b.length) refuse('cbor'); arg = (b[p] << 8) | b[p + 1]; p += 2; }
  else if (ai === 26) { if (p + 4 > b.length) refuse('cbor'); arg = ((b[p] * 2 ** 24) + (b[p + 1] << 16) + (b[p + 2] << 8) + b[p + 3]); p += 4; }
  else if (ai === 27) {
    if (p + 8 > b.length) refuse('cbor');
    if (b[p] || b[p + 1] || b[p + 2] || b[p + 3] || b[p + 4] & 0xe0) refuse('cbor'); // far beyond anything in a WebAuthn object
    arg = ((b[p + 4] & 0x1f) * 2 ** 24) + (b[p + 5] << 16) + (b[p + 6] << 8) + b[p + 7];
    p += 8;
  } else refuse('cbor'); // 28 to 30 reserved, 31 indefinite length
  if (major === 0) return [arg, p];
  if (major === 1) return [-1 - arg, p];
  if (major === 2 || major === 3) {
    if (arg > 4096 || p + arg > b.length) refuse('cbor');
    const slice = b.slice(p, p + arg);
    if (major === 2) return [slice, p + arg];
    try { return [utf8.decode(slice), p + arg]; } catch { return refuse('cbor'); }
  }
  if (major === 4) {
    if (arg > 64) refuse('cbor');
    const out = [];
    for (let i = 0; i < arg; i++) { const [v, np] = item(b, p, depth + 1); out.push(v); p = np; }
    return [out, p];
  }
  if (major === 5) {
    if (arg > 32) refuse('cbor');
    const out = new Map();
    for (let i = 0; i < arg; i++) {
      const [k, p1] = item(b, p, depth + 1);
      if (typeof k !== 'number' && typeof k !== 'string') refuse('cbor');
      if (out.has(k)) refuse('cbor'); // a repeated key is how a parser difference becomes a bypass
      const [v, p2] = item(b, p1, depth + 1);
      out.set(k, v);
      p = p2;
    }
    return [out, p];
  }
  if (major === 7) {
    if (ai === 20) return [false, p];
    if (ai === 21) return [true, p];
    if (ai === 22) return [null, p];
  }
  return refuse('cbor'); // tags (6), floats, simple values, undefined
}

// The whole of `bytes` as one item (nothing may follow it).
export function cborDecode(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > CBOR_MAX) refuse('cbor');
  const [v, end] = item(bytes, 0, 0);
  if (end !== bytes.length) refuse('cbor');
  return v;
}

// ---------- the public key ----------

// The COSE key (a CBOR map) of a registered credential as the 65-byte uncompressed P-256 point 0x04 || x || y. ES256 only.
export function coseToPoint(map) {
  if (!(map instanceof Map)) refuse('cose');
  if (map.get(1) !== 2) refuse('cose_alg'); // kty EC2
  if (map.get(3) !== -7) refuse('cose_alg'); // alg ES256
  if (map.get(-1) !== 1) refuse('cose_alg'); // crv P-256
  const x = map.get(-2);
  const y = map.get(-3);
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== 32 || y.length !== 32) refuse('cose');
  const out = new Uint8Array(65);
  out[0] = 4;
  out.set(x, 1);
  out.set(y, 33);
  return out;
}

const importPoint = (point) => crypto.subtle.importKey('raw', point, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);

// ECDSA signatures arrive as ASN.1 DER; WebCrypto wants r || s (32 bytes each). Strict: nothing else is read.
export function derToRaw(sig) {
  if (!(sig instanceof Uint8Array) || sig.length < 8 || sig.length > 72 || sig[0] !== 0x30 || sig[1] !== sig.length - 2) refuse('sig');
  let p = 2;
  const out = new Uint8Array(64);
  for (let part = 0; part < 2; part++) {
    if (sig[p] !== 0x02) refuse('sig');
    const len = sig[p + 1];
    p += 2;
    if (!len || len > 33 || p + len > sig.length) refuse('sig');
    let int = sig.slice(p, p + len);
    p += len;
    if (int[0] & 0x80) refuse('sig'); // negative
    if (int.length > 1 && int[0] === 0 && !(int[1] & 0x80)) refuse('sig'); // not minimal
    if (int[0] === 0 && int.length > 1) int = int.slice(1);
    if (int.length > 32) refuse('sig');
    out.set(int, part * 32 + (32 - int.length));
  }
  if (p !== sig.length) refuse('sig');
  return out;
}

// P-256 group order. A signature (r, s) and (r, n - s) both verify; the low-S form is the one used, so a high-S signature is made
// the same as its twin before it is verified (nothing in this design keys on the signature bytes; refusing high-S would lock out
// authenticators that legitimately make it).
const N = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
function lowS(raw) {
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(raw[i]);
  if (s === 0n || s >= N) refuse('sig');
  if (s > N / 2n) {
    s = N - s;
    for (let i = 63; i >= 32; i--) { raw[i] = Number(s & 0xffn); s >>= 8n; }
  }
  return raw;
}

// ---------- the pieces of a response ----------

async function sha256(bytes) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

function sameBytes(a, b) {
  return a.length === b.length && safeEqual(b64url(a), b64url(b));
}

// The client data JSON, checked for the ceremony: type, challenge, origin, and that it was not made by a frame of another site.
function checkClientData(raw, type, challenge, origin) {
  if (raw.length === 0 || raw.length > CDJ_MAX) refuse('client_data');
  let data;
  try { data = JSON.parse(utf8.decode(raw)); } catch { return refuse('client_data'); }
  if (!data || typeof data !== 'object' || Array.isArray(data)) refuse('client_data');
  if (data.type !== type) refuse('type');
  if (typeof data.challenge !== 'string' || !safeEqual(data.challenge, challenge)) refuse('challenge');
  if (typeof data.origin !== 'string' || !safeEqual(data.origin, origin)) refuse('origin');
  if (data.crossOrigin !== undefined && data.crossOrigin !== false) refuse('cross_origin');
  if (data.topOrigin !== undefined) refuse('cross_origin');
}

// The authenticator data: rpIdHash(32) flags(1) counter(4) [attested credential data] [extensions]. Returns the parts.
async function parseAuthData(b, rpId, { attested }) {
  if (!(b instanceof Uint8Array) || b.length < 37 || b.length > AUTH_DATA_MAX) refuse('auth_data');
  if (!sameBytes(b.slice(0, 32), await sha256(enc.encode(rpId)))) refuse('rp_id');
  const flags = b[32];
  if (!(flags & FLAG.UP)) refuse('user_presence');
  if (!(flags & FLAG.UV)) refuse('user_verification');
  if ((flags & FLAG.BS) && !(flags & FLAG.BE)) refuse('flags'); // backed up but not eligible: impossible
  const counter = ((b[33] * 2 ** 24) + (b[34] << 16) + (b[35] << 8) + b[36]);
  const out = { flags, counter, backupEligible: Boolean(flags & FLAG.BE), backedUp: Boolean(flags & FLAG.BS) };
  let p = 37;
  if (attested) {
    if (!(flags & FLAG.AT)) refuse('no_credential');
    if (b.length < p + 18) refuse('auth_data');
    p += 16; // the AAGUID is read by nobody: attestation is "none"
    const idLen = (b[p] << 8) | b[p + 1];
    p += 2;
    if (idLen < 1 || idLen > CRED_ID_MAX || p + idLen > b.length) refuse('credential_id');
    out.credentialId = b.slice(p, p + idLen);
    p += idLen;
    const [cose, end] = item(b, p, 0);
    out.point = coseToPoint(cose);
    p = end;
  } else if (flags & FLAG.AT) refuse('auth_data'); // an assertion carries no new credential
  if (flags & FLAG.ED) {
    const [ext, end] = item(b, p, 0); // extension outputs: read only to be sure the rest is well formed
    if (!(ext instanceof Map)) refuse('auth_data');
    p = end;
  }
  if (p !== b.length) refuse('auth_data'); // nothing may follow
  return out;
}

// ---------- the two ceremonies ----------

// Registration (7.1). `response`: { clientDataJSON, attestationObject } as raw bytes; `expect`: { challenge (base64url as sent),
// origin, rpId }. Returns { credentialId (base64url), publicKey (base64url of the 65-byte point), counter, backedUp, backupEligible }.
// THROWS PasskeyError(reason) for anything that is not exactly right.
export async function verifyRegistration(response, expect) {
  checkClientData(response.clientDataJSON, 'webauthn.create', expect.challenge, expect.origin);
  const att = cborDecode(response.attestationObject);
  if (!(att instanceof Map) || att.get('fmt') !== 'none') refuse('attestation');
  const stmt = att.get('attStmt');
  if (!(stmt instanceof Map) || stmt.size !== 0) refuse('attestation');
  const authData = att.get('authData');
  const a = await parseAuthData(authData, expect.rpId, { attested: true });
  await importPoint(a.point).catch(() => refuse('cose')); // a point that is not on the curve is refused here
  return {
    credentialId: b64url(a.credentialId),
    publicKey: b64url(a.point),
    counter: a.counter,
    backedUp: a.backedUp,
    backupEligible: a.backupEligible,
  };
}

// Assertion (7.2). `response`: { clientDataJSON, authenticatorData, signature } as raw bytes; `expect`: { challenge, origin, rpId };
// `publicKey`: the stored 65-byte point (base64url). Returns { counter, backedUp, backupEligible }. THROWS PasskeyError.
export async function verifyAssertion(response, expect, publicKey) {
  checkClientData(response.clientDataJSON, 'webauthn.get', expect.challenge, expect.origin);
  const a = await parseAuthData(response.authenticatorData, expect.rpId, { attested: false });
  const raw = lowS(derToRaw(response.signature));
  const key = await importPoint(unb64url(publicKey, 65)).catch(() => refuse('key'));
  const hash = await sha256(response.clientDataJSON);
  const data = new Uint8Array(response.authenticatorData.length + 32);
  data.set(response.authenticatorData, 0);
  data.set(hash, response.authenticatorData.length);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, raw, data).catch(() => false);
  if (!ok) refuse('signature');
  // L3 7.2: the BE flag is a permanent property of a credential. A change means another kind of authenticator, an emulator or
  // tampering; BS (backed up) may change, e.g. when a passkey starts syncing.
  if (typeof expect.eligible === 'boolean' && a.backupEligible !== expect.eligible) refuse('flags');
  return { counter: a.counter, backedUp: a.backedUp, backupEligible: a.backupEligible };
}

// The signature counter rule (7.2 step 21): when the stored or the new value is not zero, the new one must be larger, else the
// credential may have been cloned. Zero stays allowed (synced passkeys keep it at 0). 'ok' or 'suspect'.
export const counterVerdict = (stored, next) => ((stored !== 0 || next !== 0) && next <= stored ? 'suspect' : 'ok');

// ---------- the configuration ----------

// A parent every site of which shares: a passkey for one of these would be valid for strangers. A small built-in list, not the whole
// public suffix list (the owner uses one exact host, README "Passkeys").
export const PUBLIC_SUFFIXES = new Set([
  'workers.dev', 'pages.dev', 'github.io', 'vercel.app', 'netlify.app', 'herokuapp.com', 'azurewebsites.net', 'web.app', 'firebaseapp.com',
  'co.uk', 'org.uk', 'com.au', 'co.tz', 'or.tz', 'go.tz', 'ac.tz', 'ne.tz', 'sc.tz', 'co.ke', 'co.za', 'co.in', 'com.br',
]);

const HOST_RE = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

// The relying party the Worker is set up for: { rpId, origin }, null when passkeys are off (a variable is empty), or
// { error: 'misconfigured' } when both are set but disagree. The origin must be https with no path, and its host must be the RP ID
// or a subdomain of it. `PASSKEY_ALLOW_LOCALHOST` ("1", set only by the local development server) also accepts http://localhost.
export function passkeyConfig(env) {
  const rpId = String(env.PASSKEY_RP_ID ?? '').trim().toLowerCase();
  const originRaw = String(env.PASSKEY_ORIGIN ?? '').trim();
  if (!rpId && !originRaw) return null;
  if (!rpId || !originRaw) return { error: 'misconfigured' };
  let url;
  try { url = new URL(originRaw); } catch { return { error: 'misconfigured' }; }
  const dev = env.PASSKEY_ALLOW_LOCALHOST === '1' && rpId === 'localhost' && url.hostname === 'localhost' && url.protocol === 'http:';
  if (!dev) {
    if (url.protocol !== 'https:' || !HOST_RE.test(rpId) || /^[0-9.]+$/.test(rpId) || PUBLIC_SUFFIXES.has(rpId)) return { error: 'misconfigured' };
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return { error: 'misconfigured' };
  if (!dev && url.port) return { error: 'misconfigured' };
  const host = url.hostname;
  if (!(host === rpId || host.endsWith(`.${rpId}`))) return { error: 'misconfigured' };
  if (originRaw.replace(/\/$/, '') !== url.origin) return { error: 'misconfigured' };
  return { rpId, origin: url.origin };
}
