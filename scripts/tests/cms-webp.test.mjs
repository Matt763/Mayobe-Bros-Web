// CMS Worker: the WebP header reader (cms-worker/src/webp.js). Samples are built as bytes (test/webp-samples.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { webpSize } from '../../cms-worker/src/webp.js';
import { riff, vp8, vp8l, vp8x } from '../../cms-worker/test/webp-samples.mjs';

const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

test('cms webp: VP8 (lossy) size', () => {
  assert.deepEqual(webpSize(vp8(400, 400)), { width: 400, height: 400, animated: false });
  assert.deepEqual(webpSize(vp8(1024, 300)), { width: 1024, height: 300, animated: false });
  // the two scale bits above the 14-bit size are ignored
  const b = vp8(512, 512);
  b[27] |= 0xc0;
  assert.deepEqual(webpSize(b), { width: 512, height: 512, animated: false });
});

test('cms webp: VP8L (lossless) size', () => {
  assert.deepEqual(webpSize(vp8l(256, 256)), { width: 256, height: 256, animated: false });
  assert.deepEqual(webpSize(vp8l(16384, 1)), { width: 16384, height: 1, animated: false });
  const bad = vp8l(256, 256);
  bad[20] = 0x2e; // wrong signature byte
  assert.equal(webpSize(bad), null);
});

test('cms webp: VP8X (extended) canvas size and the animation flag', () => {
  assert.deepEqual(webpSize(vp8x(800, 800)), { width: 800, height: 800, animated: false });
  assert.deepEqual(webpSize(vp8x(70000, 3)), { width: 70000, height: 3, animated: false });
  assert.deepEqual(webpSize(vp8x(300, 300, 0x02)), { width: 300, height: 300, animated: true });
});

test('cms webp: anything else is null', () => {
  assert.equal(webpSize(new Uint8Array(0)), null);
  assert.equal(webpSize(Uint8Array.from(ascii('GIF89a').concat(Array(40).fill(0)))), null);
  const png = new Uint8Array(64);
  png.set([0x89, 0x50, 0x4e, 0x47]);
  assert.equal(webpSize(png), null);
  const notWebp = vp8(400, 400);
  notWebp.set(ascii('WAVE'), 8);
  assert.equal(webpSize(notWebp), null);
  const noStart = vp8(400, 400);
  noStart[23] = 0; // VP8 start code 9d 01 2a broken
  assert.equal(webpSize(noStart), null);
  const interframe = vp8(400, 400);
  interframe[20] |= 1; // not a key frame
  assert.equal(webpSize(interframe), null);
  assert.equal(webpSize(vp8(400, 400).slice(0, 25)), null); // cut short
  assert.equal(webpSize(riff([['ALPH', [1, 2, 3, 4]]])), null); // unknown first chunk
  const lying = vp8(400, 400);
  lying.set(le32(9999), 16); // chunk size larger than the file
  assert.equal(webpSize(lying), null);
  assert.equal(webpSize('RIFF'), null);
  assert.equal(webpSize(null), null);
  assert.equal(webpSize(vp8(0, 0)), null); // zero size
});
