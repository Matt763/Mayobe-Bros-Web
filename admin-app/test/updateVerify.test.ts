// The signature check on a downloaded update (src/main/updateVerify.ts) against the signing side (scripts/lib/update-sign.mjs).
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash, sign } from 'node:crypto';
import { SIG_PREFIX, fileDigest, parseSignature, publicKeyFrom, sameDigest, signedMessage, verifyDigest, verifyFile } from '../src/main/updateVerify';
import { UPDATE_PUBLIC_KEY, UPDATE_TEST_PUBLIC_KEY, UPDATE_KEY_IS_TEST } from '../src/shared/updateKey';
import { digestOfFile, newKeyPair, privateKeyFromSeed, signDigest, signFile, PREFIX } from '../scripts/lib/update-sign.mjs';

const TEST = JSON.parse(readFileSync(new URL('../scripts/update-test-key.json', import.meta.url), 'utf8')) as { privateSeed: string; publicKey: string };

let dir = '';
const body = (n: number, fill = 7) => Buffer.alloc(n, fill);
beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'upd-verify-'));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, data: Buffer) => {
  const p = join(dir, name);
  writeFileSync(p, data);
  return p;
};

describe('the built-in key', () => {
  it('the test key is the committed test pair, 32 bytes of base64', () => {
    expect(UPDATE_TEST_PUBLIC_KEY).toBe(TEST.publicKey);
    expect(publicKeyFrom(UPDATE_TEST_PUBLIC_KEY)).not.toBeNull();
    expect(Buffer.from(UPDATE_TEST_PUBLIC_KEY, 'base64')).toHaveLength(32);
  });
  it('the shipped key is the owner\'s real key: valid, 32 bytes, marked real and never the committed test key', () => {
    expect(UPDATE_KEY_IS_TEST).toBe(false);
    expect(publicKeyFrom(UPDATE_PUBLIC_KEY)).not.toBeNull();
    expect(Buffer.from(UPDATE_PUBLIC_KEY, 'base64')).toHaveLength(32);
    expect(UPDATE_PUBLIC_KEY).not.toBe(UPDATE_TEST_PUBLIC_KEY);
    expect(UPDATE_PUBLIC_KEY).not.toBe(TEST.publicKey);
  });
  it('a file signed with the public test key is refused by the shipped key', async () => {
    const p = put('signed-by-test.bin', body(2000));
    const sig = await signFile(TEST.privateSeed, p);
    expect((await verifyFile(p, sig, UPDATE_TEST_PUBLIC_KEY)).ok).toBe(true);
    expect(await verifyFile(p, sig, UPDATE_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
  });
  it('the committed private seed belongs to the committed public key', async () => {
    const p = put('a.bin', body(1000));
    expect(verifyDigest(await fileDigest(p), await signFile(TEST.privateSeed, p), UPDATE_TEST_PUBLIC_KEY).ok).toBe(true);
  });
  it('refuses keys that are not exactly 32 bytes of base64', () => {
    for (const k of ['', 'abc', UPDATE_TEST_PUBLIC_KEY.slice(0, -2), `${UPDATE_TEST_PUBLIC_KEY}A`, Buffer.alloc(31).toString('base64'), Buffer.alloc(33).toString('base64')]) {
      expect(publicKeyFrom(k)).toBeNull();
      expect(verifyDigest(Buffer.alloc(64), 'x'.repeat(86) + '==', k)).toEqual({ ok: false, reason: 'bad_key' });
    }
  });
});

describe('the signed bytes', () => {
  it('start with the fixed domain prefix, then the SHA-512 digest', async () => {
    expect(SIG_PREFIX.toString('latin1')).toBe('mayobe-admin-update-v1\0');
    expect(Buffer.compare(SIG_PREFIX, PREFIX)).toBe(0);
    const d = createHash('sha512').update('x').digest();
    expect(signedMessage(d).subarray(0, SIG_PREFIX.length).equals(SIG_PREFIX)).toBe(true);
    expect(signedMessage(d).subarray(SIG_PREFIX.length).equals(d)).toBe(true);
    const p = put('d.bin', Buffer.from('x'));
    expect((await fileDigest(p)).equals(d)).toBe(true);
    expect((await digestOfFile(p)).equals(d)).toBe(true);
  });
  it('a signature over the bare digest (no prefix) does not verify', async () => {
    const p = put('np.bin', body(500, 3));
    const d = await fileDigest(p);
    const bare = sign(null, d, privateKeyFromSeed(TEST.privateSeed)).toString('base64');
    expect(verifyDigest(d, bare, UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
  });
  it('sameDigest compares by value', () => {
    expect(sameDigest(Buffer.from([1, 2]), Buffer.from([1, 2]))).toBe(true);
    expect(sameDigest(Buffer.from([1, 2]), Buffer.from([1, 3]))).toBe(false);
    expect(sameDigest(Buffer.from([1, 2]), Buffer.from([1, 2, 3]))).toBe(false);
  });
});

describe('verifyFile', () => {
  it('accepts a good signature, with or without a trailing line ending', async () => {
    const p = put('good.bin', body(300_000));
    const sig = await signFile(TEST.privateSeed, p);
    expect(sig).toHaveLength(88);
    for (const text of [sig, `${sig}\n`, `${sig}\r\n`, Buffer.from(sig)]) {
      const r = await verifyFile(p, text, UPDATE_TEST_PUBLIC_KEY);
      expect(r.ok).toBe(true);
    }
  });

  it('refuses a file with one bit flipped', async () => {
    const data = body(4096, 9);
    const p = put('orig.bin', data);
    const sig = await signFile(TEST.privateSeed, p);
    const flipped = Buffer.from(data);
    flipped[2000] ^= 0x01;
    const q = put('flipped.bin', flipped);
    expect(await verifyFile(q, sig, UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('refuses a signature made with another key', async () => {
    const p = put('wk.bin', body(2048, 4));
    const other = newKeyPair();
    const sig = await signFile(other.privateSeed, p);
    expect(await verifyFile(p, sig, UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
    // and the same signature is good for its own key
    expect((await verifyFile(p, sig, other.publicKey)).ok).toBe(true);
  });

  it('refuses a truncated or garbled .sig file', async () => {
    const p = put('tr.bin', body(2048, 5));
    const sig = await signFile(TEST.privateSeed, p);
    const bad: (string | Buffer)[] = [
      sig.slice(0, 80),
      sig.slice(0, 87),
      `${sig}A`,
      `${sig}${sig}`,
      sig.replace(/.$/, '!'),
      `${sig.slice(0, 40)} ${sig.slice(40)}`,
      ` ${sig}`,
      `${sig}\n\n`,
      Buffer.from(sig).subarray(0, 60),
      Buffer.alloc(64, 0),
      Buffer.alloc(64, 0).toString('base64').replace(/=+$/, ''),
      Buffer.alloc(63).toString('base64'),
      Buffer.alloc(65).toString('base64'),
      '<html>Not Found</html>',
      sig.toLowerCase() === sig ? sig.toUpperCase() : sig.toLowerCase(),
    ];
    for (const t of bad) {
      const r = await verifyFile(p, t, UPDATE_TEST_PUBLIC_KEY);
      expect(r.ok, String(t).slice(0, 30)).toBe(false);
    }
  });

  it('an empty file: its own signature verifies, any other file\'s does not, and an empty .sig is refused', async () => {
    const e = put('empty.bin', Buffer.alloc(0));
    const own = await signFile(TEST.privateSeed, e);
    expect((await verifyFile(e, own, UPDATE_TEST_PUBLIC_KEY)).ok).toBe(true);
    const full = put('full.bin', body(100));
    const other = await signFile(TEST.privateSeed, full);
    expect(await verifyFile(e, other, UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
    expect(await verifyFile(e, '', UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'bad_signature' });
    expect(await verifyFile(e, Buffer.alloc(0), UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'bad_signature' });
  });

  it('a signature made for another version does not verify this one', async () => {
    const v1 = put('v1.bin', Buffer.concat([body(5000, 1), Buffer.from('0.2.1')]));
    const v2 = put('v2.bin', Buffer.concat([body(5000, 1), Buffer.from('0.3.0')]));
    const sig1 = await signFile(TEST.privateSeed, v1);
    expect((await verifyFile(v1, sig1, UPDATE_TEST_PUBLIC_KEY)).ok).toBe(true);
    expect(await verifyFile(v2, sig1, UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
  });

  it('a file that cannot be read is a mismatch, not a crash', async () => {
    expect(await verifyFile(join(dir, 'nope.bin'), 'x'.repeat(86) + '==', UPDATE_TEST_PUBLIC_KEY)).toEqual({ ok: false, reason: 'mismatch' });
  });
});

describe('parseSignature', () => {
  it('takes only canonical base64 of 64 bytes', () => {
    const good = Buffer.alloc(64, 1).toString('base64');
    expect(parseSignature(good)).toHaveLength(64);
    expect(parseSignature(`${good}\n`)).toHaveLength(64);
    expect(parseSignature(good.replace(/==$/, 'A='))).toBeNull(); // not canonical (non-zero padding bits)
    expect(parseSignature(good.replace(/==$/, ''))).toBeNull();
    expect(parseSignature('')).toBeNull();
  });
  it('the signing script and the app agree on the signature for the same digest', () => {
    const d = createHash('sha512').update('same').digest();
    expect(verifyDigest(d, signDigest(TEST.privateSeed, d), UPDATE_TEST_PUBLIC_KEY).ok).toBe(true);
  });
});
