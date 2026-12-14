// Reads the size of a WebP picture from its header, without decoding it. No dependencies.
// Layout: "RIFF" <u32 size> "WEBP", then the first chunk: "VP8 " (lossy), "VP8L" (lossless) or "VP8X" (extended,
// which holds the canvas size and an animation flag). Spec: https://developers.google.com/speed/webp/docs/riff_container

const tag = (b, at) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u16 = (b, at) => b[at] | (b[at + 1] << 8);
const u24 = (b, at) => b[at] | (b[at + 1] << 8) | (b[at + 2] << 16);
const u32 = (b, at) => (b[at] | (b[at + 1] << 8) | (b[at + 2] << 16) | (b[at + 3] << 24)) >>> 0;

// { width, height, animated } for a WebP file (Uint8Array), or null when it is not one this reader understands.
export function webpSize(b) {
  if (!(b instanceof Uint8Array) || b.length < 20) return null;
  if (tag(b, 0) !== 'RIFF' || tag(b, 8) !== 'WEBP') return null;
  const kind = tag(b, 12);
  const size = u32(b, 16);
  const d = 20; // first byte of the chunk's data
  if (d + size > b.length) return null;
  let width;
  let height;
  let animated = false;
  if (kind === 'VP8 ') {
    // 3-byte frame tag (bit 0 clear on a key frame), start code 9d 01 2a, then 14-bit width and height (2 scale bits above).
    if (size < 10 || (b[d] & 1) !== 0) return null;
    if (b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null;
    width = u16(b, d + 6) & 0x3fff;
    height = u16(b, d + 8) & 0x3fff;
  } else if (kind === 'VP8L') {
    // signature 0x2f, then 14 bits width - 1 and 14 bits height - 1.
    if (size < 5 || b[d] !== 0x2f) return null;
    const bits = u32(b, d + 1);
    width = (bits & 0x3fff) + 1;
    height = ((bits >>> 14) & 0x3fff) + 1;
  } else if (kind === 'VP8X') {
    // flags (animation = 0x02), 3 reserved bytes, 24 bits canvas width - 1, 24 bits canvas height - 1.
    if (size < 10) return null;
    animated = (b[d] & 0x02) !== 0;
    width = u24(b, d + 4) + 1;
    height = u24(b, d + 7) + 1;
  } else {
    return null;
  }
  if (!width || !height) return null;
  return { width, height, animated };
}

// { width, height } of a WebP file (VP8, VP8L or VP8X header), or null when it is not one.
export function webpInfo(b) {
  const s = webpSize(b);
  return s ? { width: s.width, height: s.height } : null;
}

// The chunks that make a picture more than one still frame, or carry hidden data (a colour profile, camera metadata, XMP).
// A small colour profile (ICCP) is allowed: Chromium's own WebP encoder writes its 456-byte sRGB profile into every picture
// the app makes; a larger one could hide data, so it is capped.
const FORBIDDEN_CHUNKS = new Set(['ANIM', 'ANMF', 'EXIF', 'XMP ']);
const FORBIDDEN_FLAGS = 0x02 | 0x04 | 0x08; // VP8X flags: animation, XMP, EXIF
const ICC_MAX = 2048;

// { width, height } for ONE clean still WebP, else { error }. error 'bad': not a well-formed file (the RIFF size is not
// the file's length minus 8, a chunk runs past the end, or bytes follow the last chunk); error 'not_allowed': animated,
// or it holds an ICC profile, EXIF or XMP chunk.
export function webpStrict(b) {
  const s = webpSize(b);
  if (!s) return { error: 'bad' };
  if (u32(b, 4) !== b.length - 8) return { error: 'bad' };
  let flagged = s.animated;
  let pos = 12;
  while (pos < b.length) {
    if (pos + 8 > b.length) return { error: 'bad' };
    const cc = tag(b, pos);
    const size = u32(b, pos + 4);
    const end = pos + 8 + size + (size & 1);
    if (end > b.length) return { error: 'bad' };
    if (FORBIDDEN_CHUNKS.has(cc) || (cc === 'ICCP' && size > ICC_MAX)) flagged = true;
    if (cc === 'VP8X' && (b[pos + 8] & FORBIDDEN_FLAGS)) flagged = true;
    pos = end;
  }
  if (flagged) return { error: 'not_allowed' };
  return { width: s.width, height: s.height };
}
