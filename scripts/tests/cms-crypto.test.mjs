// CMS Worker (cms-worker/src/crypto.js): tokens, hashes, HMAC, TOTP (RFC 6238) and sealed secrets.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  randomToken, sha256Hex, hmacHex, safeEqual, totpCode, verifyTotp, newTotpSecret, seal, unseal,
  base32Encode, base32Decode,
} from '../../cms-worker/src/crypto.js';

// RFC 6238 appendix B, SHA-1 seed: ASCII "12345678901234567890".
const RFC_SECRET = base32Encode(new TextEncoder().encode('12345678901234567890'));
const KEY = 'dGVzdC10b3RwLWtleS0zMi1ieXRlcy0wMTIzNDU2Nzg=';

test('cms crypto: RFC 6238 SHA-1 vectors (6 digits)', async () => {
  assert.equal(RFC_SECRET, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.equal(await totpCode(RFC_SECRET, 59), '287082');
  assert.equal(await totpCode(RFC_SECRET, 1111111109), '081804');
  assert.equal(await totpCode(RFC_SECRET, 2000000000), '279037');
});

test('cms crypto: verifyTotp accepts one step either side, rejects two steps back', async () => {
  const now = 1111111109;
  const prev = await totpCode(RFC_SECRET, now - 30);
  const next = await totpCode(RFC_SECRET, now + 30);
  const twoBack = await totpCode(RFC_SECRET, now - 60);
  assert.equal(await verifyTotp(RFC_SECRET, '081804', now), true);
  assert.equal(await verifyTotp(RFC_SECRET, ' 081804 ', now), true);
  assert.equal(await verifyTotp(RFC_SECRET, prev, now), true);
  assert.equal(await verifyTotp(RFC_SECRET, next, now), true);
  assert.notEqual(twoBack, prev);
  assert.equal(await verifyTotp(RFC_SECRET, twoBack, now), false);
});

test('cms crypto: verifyTotp rejects anything but exactly 6 digits', async () => {
  for (const bad of ['12345', 'abcdef', '1234567', '', '08180' + String.fromCharCode(0xff14), '081 804', null, undefined, 81804]) {
    assert.equal(await verifyTotp(RFC_SECRET, bad, 1111111109), false, String(bad));
  }
});

test('cms crypto: seal and unseal round-trip; any change throws', async () => {
  const sealed = await seal('x', KEY);
  assert.match(sealed, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.equal(await unseal(sealed, KEY), 'x');
  const [v, iv, ct] = sealed.split('.');
  const flip = (s, i) => s.slice(0, i) + (s[i] === 'A' ? 'B' : 'A') + s.slice(i + 1);
  await assert.rejects(unseal(`${v}.${iv}.${flip(ct, 0)}`, KEY));
  await assert.rejects(unseal(`${v}.${flip(iv, 0)}.${ct}`, KEY));
  await assert.rejects(unseal(`v2.${iv}.${ct}`, KEY));
  await assert.rejects(unseal(sealed, KEY + 'x'));
  await assert.rejects(unseal('garbage', KEY));
});

test('cms crypto: two seals of the same text differ (random IV)', async () => {
  const a = await seal('JBSWY3DPEHPK3PXP', KEY);
  const b = await seal('JBSWY3DPEHPK3PXP', KEY);
  assert.notEqual(a, b);
  assert.equal(await unseal(b, KEY), 'JBSWY3DPEHPK3PXP');
});

test('cms crypto: safeEqual', () => {
  assert.equal(safeEqual('a', 'b'), false);
  assert.equal(safeEqual('abc', 'abcd'), false);
  assert.equal(safeEqual('abcd', 'abc'), false);
  assert.equal(safeEqual('', ''), true);
  assert.equal(safeEqual('abc', 'abc'), true);
});

test('cms crypto: base32 round-trip, lowercase, spaces and padding accepted, bad characters throw', () => {
  for (let n = 1; n < 25; n++) { // empty input is refused (see "never fail open")
    const bytes = Uint8Array.from({ length: n }, (_, i) => (i * 37 + n) & 255);
    const enc = base32Encode(bytes);
    assert.doesNotMatch(enc, /=/);
    assert.deepEqual([...base32Decode(enc)], [...bytes]);
  }
  assert.equal(base32Encode(new TextEncoder().encode('foobar')), 'MZXW6YTBOI');
  assert.equal(new TextDecoder().decode(base32Decode('mzxw 6ytb oi======')), 'foobar');
  assert.throws(() => base32Decode('MZXW1'));
  assert.throws(() => base32Decode('MZ!W'));
});

test('cms crypto: newTotpSecret is 32 base32 characters (20 bytes) and random', () => {
  const s = newTotpSecret();
  assert.match(s, /^[A-Z2-7]{32}$/);
  assert.equal(base32Decode(s).length, 20);
  assert.notEqual(newTotpSecret(), s);
});

test('cms crypto: randomToken, sha256Hex, hmacHex', async () => {
  const t = randomToken();
  assert.match(t, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(randomToken(), t);
  assert.match(randomToken(16), /^[A-Za-z0-9_-]{22}$/);
  assert.equal(await sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  // Checked against Node's own HMAC (WebCrypto keys under 16 characters are refused, so no RFC 4231 'Jefe' vector).
  const k = 'test-pepper-0123456789abcdef';
  assert.equal(await hmacHex(k, 'what do ya want for nothing?'), createHmac('sha256', k).update('what do ya want for nothing?').digest('hex'));
});

test('cms crypto: missing or bad secrets never fail open', async () => {
  // String(null) is "NULL" in base32: a missing secret must not verify the code for that text.
  // HOTP by hand (Node crypto) over the bytes of base32 "NULL" (0x6d 0x16), the value the old code accepted.
  const hotp = (keyBytes, t) => {
    const msg = Buffer.alloc(8);
    msg.writeBigUInt64BE(BigInt(Math.floor(t / 30)));
    const h = createHmac('sha1', Buffer.from(keyBytes)).update(msg).digest();
    const o = h[19] & 15;
    return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
  };
  assert.equal(hotp(Buffer.from('12345678901234567890'), 59), '287082'); // the helper itself is right
  const nullCode = hotp([0x6d, 0x16], 1111111109);
  for (const bad of [null, undefined, '', '   ', 'NULL', 42]) {
    assert.equal(await verifyTotp(bad, nullCode, 1111111109), false, String(bad));
  }
  await assert.rejects(totpCode(null, 59));
  await assert.rejects(totpCode('', 59));
  await assert.rejects(totpCode('AAAA', 59)); // under 10 bytes
  assert.throws(() => base32Decode(null));
  assert.throws(() => base32Decode(undefined));
  assert.throws(() => base32Decode(''));
});

test('cms crypto: time must be a finite number', async () => {
  await assert.rejects(totpCode(RFC_SECRET, NaN));
  await assert.rejects(totpCode(RFC_SECRET, Infinity));
  await assert.rejects(totpCode(RFC_SECRET, '59'));
  assert.equal(await verifyTotp(RFC_SECRET, '287082', NaN), false);
  assert.equal(await verifyTotp(RFC_SECRET, '287082', undefined), false);
  assert.equal(await verifyTotp(RFC_SECRET, '287082', 59), true);
});

test('cms crypto: safeEqual refuses non-strings', () => {
  assert.equal(safeEqual(null, 'null'), false);
  assert.equal(safeEqual(undefined, 'undefined'), false);
  assert.equal(safeEqual(1, '1'), false);
  assert.equal(safeEqual(null, null), false);
});

test('cms crypto: a missing or short key is refused by seal, unseal and hmacHex', async () => {
  const sealed = await seal('x', KEY);
  for (const bad of ['', undefined, null, 'short-key-15chr', 1234567890123456789]) {
    await assert.rejects(seal('x', bad), String(bad));
    await assert.rejects(unseal(sealed, bad), String(bad));
    await assert.rejects(hmacHex(bad, 'm'), String(bad));
  }
  assert.equal(await hmacHex('sixteen-chars-ok', 'm'), createHmac('sha256', 'sixteen-chars-ok').update('m').digest('hex'));
});
