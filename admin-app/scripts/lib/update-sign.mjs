// Signing and checking of release files. Plain Node, no dependency. The same rules as src/main/updateVerify.ts
// (test/updateVerify.test.ts proves the two agree):
//   digest   = SHA-512 of the whole file (64 bytes)
//   message  = the ASCII bytes "mayobe-admin-update-v1" + 0x00, then the digest
//   `.sig`   = base64 of the 64-byte Ed25519 signature over the message (one line, 88 characters)
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { createReadStream } from 'node:fs';

export const PREFIX = Buffer.from('mayobe-admin-update-v1\0', 'latin1');
const PKCS8_SEED = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_KEY = Buffer.from('302a300506032b6570032100', 'hex');

export function digestOfFile(path) {
  return new Promise((resolve, reject) => {
    const h = createHash('sha512');
    createReadStream(path).on('data', (c) => h.update(c)).on('error', reject).on('end', () => resolve(h.digest()));
  });
}

export const messageOf = (digest) => Buffer.concat([PREFIX, digest]);

export function privateKeyFromSeed(seedBase64) {
  const seed = Buffer.from(seedBase64, 'base64');
  if (seed.length !== 32) throw new Error('The private key must be 32 bytes in base64.');
  return createPrivateKey({ key: Buffer.concat([PKCS8_SEED, seed]), format: 'der', type: 'pkcs8' });
}

export function publicKeyFromRaw(rawBase64) {
  const raw = Buffer.from(rawBase64, 'base64');
  if (raw.length !== 32) throw new Error('The public key must be 32 bytes in base64.');
  return createPublicKey({ key: Buffer.concat([SPKI_KEY, raw]), format: 'der', type: 'spki' });
}

/** The `.sig` text for a digest. */
export const signDigest = (seedBase64, digest) => sign(null, messageOf(digest), privateKeyFromSeed(seedBase64)).toString('base64');
export const signFile = async (seedBase64, path) => signDigest(seedBase64, await digestOfFile(path));
export const checkDigest = (rawPublicBase64, digest, sigBase64) =>
  verify(null, messageOf(digest), publicKeyFromRaw(rawPublicBase64), Buffer.from(sigBase64, 'base64'));

/** A new key pair: the seed (private) and the raw public key, both base64. */
export function newKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    privateSeed: privateKey.export({ type: 'pkcs8', format: 'der' }).subarray(16).toString('base64'),
    publicKey: publicKey.export({ type: 'spki', format: 'der' }).subarray(12).toString('base64'),
  };
}
