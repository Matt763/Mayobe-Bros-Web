// WebP samples for the CMS tests, built as bytes: just the RIFF header and the first chunk(s) a reader looks at.
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const le16 = (n) => [n & 255, (n >> 8) & 255];
const le24 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];

// RIFF/WEBP file holding the given chunks ([fourcc, data bytes]); odd chunks are padded as the format asks.
export function riff(chunks) {
  const body = [...ascii('WEBP')];
  for (const [cc, data] of chunks) {
    body.push(...ascii(cc), ...le32(data.length));
    for (const x of data) body.push(x); // no spread: a padded sample is too long for one call
    if (data.length % 2) body.push(0);
  }
  return Uint8Array.from([...ascii('RIFF'), ...le32(body.length)].concat(body));
}
export const vp8 = (w, h) => riff([['VP8 ', [0x50, 0x02, 0x00, 0x9d, 0x01, 0x2a, ...le16(w), ...le16(h), 0, 0]]]);
export const vp8l = (w, h) => riff([['VP8L', [0x2f, ...le32(((w - 1) | ((h - 1) << 14)) >>> 0), 0, 0, 0]]]);
export const vp8x = (w, h, flags = 0) => riff([['VP8X', [flags, 0, 0, 0, ...le24(w - 1), ...le24(h - 1)]], ['VP8L', [0x2f, ...le32(((w - 1) | ((h - 1) << 14)) >>> 0)]]]);
// A square VP8L picture padded with an extra chunk to about `bytes` bytes.
export const padded = (w, bytes) => riff([['VP8L', [0x2f, ...le32(((w - 1) | ((w - 1) << 14)) >>> 0), 0, 0, 0]], ['XPAD', new Array(Math.max(0, bytes - 40)).fill(0)]]);
