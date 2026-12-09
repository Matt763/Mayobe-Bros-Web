// The checks a JPEG, PNG or WebP photo must pass, shared by main (the photo picked through the open dialog) and the
// renderer (a picture dropped or pasted onto the cover: its bytes come from File.arrayBuffer, never a path). Pure: no
// Node or DOM, so both sides and the tests run the very same code.
import type { PhotoPick, PhotoType } from './ipc';

export const MAX_PHOTO_PICK = 10 * 1024 * 1024;
/** A picked photo may be at most this many pixels a side and in all (a small file can claim a huge picture). */
export const MAX_PHOTO_SIDE = 8000;
export const MAX_PHOTO_PIXELS = 40_000_000;

export const isWebp = (b: Uint8Array) =>
  b.length >= 12 && String.fromCharCode(...b.subarray(0, 4)) === 'RIFF' && String.fromCharCode(...b.subarray(8, 12)) === 'WEBP';

export const PHOTO_EXT: Record<string, PhotoType> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

/** The type the first bytes say (magic bytes), never the name or the type the sender claims. */
export function sniff(b: Uint8Array): PhotoType | null {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((v, i) => b[i] === v)) return 'image/png';
  if (isWebp(b)) return 'image/webp';
  return null;
}

const u16be = (b: Uint8Array, i: number) => (b[i] << 8) | b[i + 1];
const u32be = (b: Uint8Array, i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
const u16le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8);
const u24le = (b: Uint8Array, i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
const u32le = (b: Uint8Array, i: number) => (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) >>> 0;
const tag = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);

/** The picture's size read from its header only (nothing is decoded), or null when the header cannot be read. */
export function imageSize(b: Uint8Array, type: PhotoType): { width: number; height: number } | null {
  if (type === 'image/png') {
    // signature, then the first chunk must be IHDR: length 13, width and height big-endian
    if (b.length < 24 || u32be(b, 8) !== 13 || tag(b, 12) !== 'IHDR') return null;
    return { width: u32be(b, 16), height: u32be(b, 20) };
  }
  if (type === 'image/jpeg') {
    // walk the marker segments up to a start-of-frame (SOF0 baseline, SOF1 extended, SOF2 progressive, and the
    // other SOFn); each step moves forward by a checked length, so a broken file ends the walk, never loops
    let i = 2;
    while (i + 4 <= b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      if (m === 0xff) { i += 1; continue; } // fill byte
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; } // markers without a length
      if (m === 0xd9 || m === 0xda) return null; // end of image or scan data before any frame header
      const len = u16be(b, i + 2);
      if (len < 2) return null;
      const isSof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
      if (isSof) {
        if (len < 7 || i + 9 > b.length) return null;
        return { width: u16be(b, i + 7), height: u16be(b, i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  // WebP: RIFF....WEBP then the first chunk
  if (b.length < 25 || tag(b, 0) !== 'RIFF' || tag(b, 8) !== 'WEBP') return null;
  const chunk = tag(b, 12);
  const d = 20; // chunk data
  if (chunk === 'VP8X') return b.length < d + 10 ? null : { width: u24le(b, d + 4) + 1, height: u24le(b, d + 7) + 1 };
  if (chunk === 'VP8L') {
    if (b[d] !== 0x2f) return null;
    const bits = u32le(b, d + 1);
    return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
  }
  if (chunk === 'VP8 ') {
    if (b.length < d + 10 || b[d + 3] !== 0x9d || b[d + 4] !== 0x01 || b[d + 5] !== 0x2a) return null;
    return { width: u16le(b, d + 6) & 0x3fff, height: u16le(b, d + 8) & 0x3fff };
  }
  return null;
}

/** The extension of a file name (".jpg"), lowercase; empty when it has none. Never reads a path. */
export const photoExt = (name: string): string => /\.[a-z0-9]+$/i.exec(name)?.[0].toLowerCase() ?? '';

/** The photo rules for bytes already read: a JPEG, PNG or WebP name, at most MAX_PHOTO_PICK bytes, contents that
 * match the extension (magic bytes), a readable header and at most MAX_PHOTO_SIDE px a side and MAX_PHOTO_PIXELS in
 * all. `size` is the full size when the bytes were cut short at the limit (main reads one byte past it). */
export function checkPhoto(name: string, bytes: Uint8Array | null, size = bytes?.length ?? 0): Exclude<PhotoPick, null> {
  const want = PHOTO_EXT[photoExt(name)];
  if (!want) return { error: 'not_image' };
  if (bytes === null || size > MAX_PHOTO_PICK) return { error: 'too_big' };
  if (sniff(bytes) !== want) return { error: 'not_image' };
  const px = imageSize(bytes, want);
  if (!px || px.width < 1 || px.height < 1) return { error: 'not_image' };
  if (px.width > MAX_PHOTO_SIDE || px.height > MAX_PHOTO_SIDE || px.width * px.height > MAX_PHOTO_PIXELS) return { error: 'too_large_px' };
  return { name, type: want, bytes };
}
