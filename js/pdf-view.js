// "View patch" for stamped past papers (docs/past-papers-publishing.md, "Reader contract").
//
// Every stamped paper is ONE public file, /pdf/<hash>.pdf, with the watermark and the QR drawn in. Anyone who copies that address
// (a PDF downloader, curl, the browser's Save As, an extension) gets exactly that watermarked file. Next to it, /view/<hash>.mbv
// is a tiny file (a few hundred bytes) holding a PDF incremental update that replaces the shared watermark content streams with a
// bare "Q". The reader downloads the PDF, appends the patch IN MEMORY and gives pdf.js the result: a reader sees the page and the
// QR without the watermark, while no address on the site ever serves a watermark-free file. Download and Print always use the
// published bytes (js/papers-reader.js), so what leaves the reader still carries the watermark.
//
// .mbv layout: "MBV1" | base length (u32 BE) | CRC-32 of the update (u32 BE) | payload XOR keystream(stem). The payload is the
// update (it ends with "%%EOF\n"). The mask is obfuscation, not secrecy: its only job is that "cat file.pdf file.mbv" does not
// give a clean PDF (the garbage after the first %%EOF is ignored and a viewer recovers the watermarked file). The CRC catches a
// damaged or truncated patch, so a bad patch means "show the watermarked file", never a broken document.
// If the format ever changes: change MAGIC (old patches are then refused) and the directory name, because /view/* is immutable.
//
// Port of the owner's papers project (public/assets/js/pdf-view.js, same format, same keystream). No DOM, no dependencies.

export const MAGIC = 'MBV1';
export const HEADER = 12;
export const VIEW_DIR = '/view/';
export const VIEW_EXT = '.mbv';

/** Path of the patch for a stamped file hash (16 hex). */
export const patchUrl = (file) => `${VIEW_DIR}${file}${VIEW_EXT}`;

/** 16-hex file stem of a /pdf/<stem>.pdf or /view/<stem>.mbv address or path; '' when it is not one. */
export function stemOf(url) {
  const m = /(?:^|\/)([0-9a-f]{16})\.(?:pdf|mbv)(?:[?#].*)?$/i.exec(String(url));
  return m ? m[1].toLowerCase() : '';
}

/** mulberry32 over an FNV-1a hash of the stem: identical integer maths in every JS engine. */
function keystream(stem) {
  let h = 0x811c9dc5;
  const s = `mayobe-view:v1:${stem}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) & 255;
  };
}

/** XOR with the stem's keystream (its own inverse). Returns a new Uint8Array. */
export function mask(bytes, stem) {
  const next = keystream(stem);
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) out[i] = bytes[i] ^ next();
  return out;
}

let CRC_TABLE = null;
/** CRC-32 (IEEE) of a Uint8Array, as an unsigned integer. */
export function crc32(u8) {
  if (!CRC_TABLE) {
    CRC_TABLE = new Uint32Array(256);
    for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC_TABLE[n] = c >>> 0; }
  }
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const ascii = (u8, from, to) => { let s = ''; for (let i = from; i < to; i++) s += String.fromCharCode(u8[i]); return s; };

/** Builds the .mbv bytes for a base PDF of `baseLength` bytes and the update bytes `update` (the site never needs this; the tests do). */
export function pack(update, baseLength, stem) {
  const body = mask(update, stem);
  const out = new Uint8Array(HEADER + body.length);
  for (let i = 0; i < 4; i++) out[i] = MAGIC.charCodeAt(i);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, baseLength >>> 0, false);
  dv.setUint32(8, crc32(update), false);
  out.set(body, HEADER);
  return out;
}

/**
 * base: the bytes of /pdf/<stem>.pdf, patch: the bytes of /view/<stem>.mbv. Returns the PDF without the watermark
 * (a new Uint8Array: base + update), or null when the patch does not belong to this base (wrong magic, length or stem,
 * damaged data). Callers then keep the watermarked file as published. `base` itself is never changed.
 */
export function applyPatch(base, patch, stem) {
  try {
    if (!(base instanceof Uint8Array) || !(patch instanceof Uint8Array) || !/^[0-9a-f]{16}$/.test(stem || '')) return null;
    if (patch.length <= HEADER || ascii(patch, 0, 4) !== MAGIC) return null;
    const dv = new DataView(patch.buffer, patch.byteOffset, patch.byteLength);
    if (dv.getUint32(4, false) !== base.length) return null;
    if (ascii(base, 0, 5) !== '%PDF-') return null;
    const update = mask(patch.subarray(HEADER), stem);
    if (crc32(update) !== dv.getUint32(8, false)) return null;
    if (ascii(update, update.length - 6, update.length) !== '%%EOF\n') return null;
    const out = new Uint8Array(base.length + update.length);
    out.set(base, 0);
    out.set(update, base.length);
    return out;
  } catch { return null; }
}
