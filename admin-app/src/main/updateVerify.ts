// Our own signature check on a downloaded update (spec section 11). electron-updater already compares the file with the
// sha512 in latest.yml, but that file comes from the same place as the installer; the signature is made with a key that
// only the owner holds, and its public half is built into the app (shared/updateKey.ts).
//   digest  = SHA-512 of the whole file
//   message = "mayobe-admin-update-v1" + 0x00 (ASCII), then the 64 digest bytes
//   `.sig`  = base64 of the 64-byte Ed25519 signature over the message
// Plain Node: no 'electron' import, so the tests run without it. The signing side is scripts/lib/update-sign.mjs.
import { createHash, createPublicKey, timingSafeEqual, verify, type KeyObject } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const SIG_PREFIX = Buffer.from('mayobe-admin-update-v1\0', 'latin1');
const SPKI_ED25519 = Buffer.from('302a300506032b6570032100', 'hex');

/** SHA-512 of a file, read as a stream (installers are large). */
export function fileDigest(path: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha512');
    const s = createReadStream(path);
    s.on('data', (c) => h.update(c));
    s.on('error', reject);
    s.on('end', () => resolve(h.digest()));
  });
}

export const sameDigest = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && timingSafeEqual(a, b);

/** The bytes that are signed: the fixed prefix and the digest. */
export const signedMessage = (digest: Uint8Array): Buffer => Buffer.concat([SIG_PREFIX, digest]);

/** The built-in public key as a key object; null when it is not exactly 32 bytes of base64. */
export function publicKeyFrom(base64: string): KeyObject | null {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(base64)) return null;
  const raw = Buffer.from(base64, 'base64');
  if (raw.length !== 32) return null;
  try {
    return createPublicKey({ key: Buffer.concat([SPKI_ED25519, raw]), format: 'der', type: 'spki' });
  } catch {
    return null;
  }
}

/** The 64 signature bytes of a `.sig` file, or null: only canonical base64 of exactly 64 bytes (one optional line ending). */
export function parseSignature(text: string | Uint8Array): Buffer | null {
  const t = (typeof text === 'string' ? text : Buffer.from(text).toString('latin1')).replace(/\r?\n$/, '');
  if (!/^[A-Za-z0-9+/]{86}==$/.test(t)) return null;
  const raw = Buffer.from(t, 'base64');
  return raw.length === 64 && raw.toString('base64') === t ? raw : null;
}

export type SigCheck = { ok: true } | { ok: false; reason: 'bad_key' | 'bad_signature' | 'mismatch' };

/** Whether `sigText` is a valid signature, by the key `publicKeyBase64`, over this digest. Never throws. */
export function verifyDigest(digest: Uint8Array, sigText: string | Uint8Array, publicKeyBase64: string): SigCheck {
  const key = publicKeyFrom(publicKeyBase64);
  if (!key) return { ok: false, reason: 'bad_key' };
  const sig = parseSignature(sigText);
  if (!sig) return { ok: false, reason: 'bad_signature' };
  if (digest.length !== 64) return { ok: false, reason: 'mismatch' };
  try {
    return verify(null, signedMessage(digest), key, sig) ? { ok: true } : { ok: false, reason: 'mismatch' };
  } catch {
    return { ok: false, reason: 'mismatch' };
  }
}

/** The file's digest, then the check. A file that cannot be read is a mismatch. */
export async function verifyFile(path: string, sigText: string | Uint8Array, publicKeyBase64: string): Promise<SigCheck & { digest?: Buffer }> {
  let digest: Buffer;
  try {
    digest = await fileDigest(path);
  } catch {
    return { ok: false, reason: 'mismatch' };
  }
  const r = verifyDigest(digest, sigText, publicKeyBase64);
  return r.ok ? { ...r, digest } : r;
}
