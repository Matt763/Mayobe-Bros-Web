// Password key derivation (Argon2id, hash-wasm). Runs in main only: the password never reaches the server,
// is never stored or logged, and the derived key goes only to the CMS server.
import { argon2id } from 'hash-wasm';

export interface Kdf {
  alg: 'argon2id';
  m: number; // memory in KiB
  t: number; // iterations
  p: number; // parallelism
  len: number; // output bytes
}

/** The server's parameters (cms-worker/src/auth.js KDF). Anything weaker is refused. */
export const SERVER_KDF: Readonly<Kdf> = Object.freeze({ alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 });
const LIMITS = { mMax: 262144, tMax: 10, pMax: 8 };
const MAX_PASSWORD = 1024; // characters; a guard against absurd input, not a policy

const int = (v: unknown, lo: number, hi: number) => typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

/** The parameters, or THROWS when they are weaker than the server's, absurdly large or not Argon2id with 32 bytes. */
export function checkKdf(k: unknown): Kdf {
  const o = k as Partial<Kdf> | null;
  if (!o || typeof o !== 'object') throw new Error('bad_kdf');
  if (o.alg !== 'argon2id' || o.len !== 32) throw new Error('bad_kdf');
  if (!int(o.m, SERVER_KDF.m, LIMITS.mMax) || !int(o.t, SERVER_KDF.t, LIMITS.tMax) || !int(o.p, SERVER_KDF.p, LIMITS.pMax)) throw new Error('bad_kdf');
  return { alg: 'argon2id', m: o.m!, t: o.t!, p: o.p!, len: 32 };
}

/** Bytes of a canonical base64url salt (no padding) of 16 to 64 bytes, or THROWS. */
export function saltBytes(s: string): Uint8Array {
  if (typeof s !== 'string' || !/^[A-Za-z0-9_-]{22,86}$/.test(s) || s.length % 4 === 1) throw new Error('bad_salt');
  const bytes = new Uint8Array(Buffer.from(s, 'base64url'));
  if (bytes.length < 16 || bytes.length > 64 || Buffer.from(bytes).toString('base64url') !== s) throw new Error('bad_salt');
  return bytes;
}

/**
 * key = base64url(Argon2id(NFC(password), salt bytes)), 43 characters. The salt is the server's base64url string, decoded.
 * The password is NFC-normalised so the same typed text gives the same key on every system.
 */
export async function deriveKey(password: string, saltB64url: string, kdf: Kdf): Promise<string> {
  if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD) throw new Error('bad_password');
  const k = checkKdf(kdf);
  const salt = saltBytes(saltB64url);
  const out = await argon2id({
    password: password.normalize('NFC'),
    salt,
    parallelism: k.p,
    iterations: k.t,
    memorySize: k.m,
    hashLength: k.len,
    outputType: 'binary',
  });
  return Buffer.from(out).toString('base64url');
}
