// What the site accepts as media (Phase D of docs/superpowers/specs/2026-12-15-site-sync-design.md): the paths a commit may
// add, the size ceiling of each kind and the check of the file's own bytes. Pure (no Worker imports), so guards.js (the last
// line of defence before a commit), drafts.js (draft uploads) and site-pictures.js read the same rules. The desktop app has
// its own copy of the numbers (admin-app/src/shared/media.ts); a test keeps the two equal.
//
// The ceilings are in bytes: 250 KB = 250,000. A file is judged by its bytes (magic numbers, a WebP's own header), never by
// its name or the type the sender claims.
import { webpStrict } from './webp.js';

export const SLUG = '[a-z0-9]+(?:-[a-z0-9]+)*';
export const MEDIA_KINDS = Object.freeze({
  // site pictures, WebP: dir, ceiling, longest side
  hero: { dir: 'assets/img/heroes', ext: 'webp', max: 250_000, maxSide: 1920, minWidth: 1280 },
  page: { dir: 'assets/img/pages', ext: 'webp', max: 250_000, maxSide: 1920, minWidth: 1280 },
  // video of a post
  mp4: { dir: 'assets/video', ext: 'mp4', max: 8_000_000 },
  webm: { dir: 'assets/video', ext: 'webm', max: 8_000_000 },
  vtt: { dir: 'assets/video', ext: 'vtt', max: 100_000 },
});
/** A hero or page picture must be a banner: wider than tall, between these ratios (width / height). */
export const BANNER_RATIO = Object.freeze({ min: 1.3, max: 2.4 });

export const HERO_PATH_RE = new RegExp(`^assets/img/(?:heroes|pages)/${SLUG}\\.webp$`);
export const VIDEO_PATH_RE = new RegExp(`^assets/video/${SLUG}\\.(?:mp4|webm|vtt)$`);
export const VIDEO_NAME_RE = new RegExp(`^${SLUG}\\.(?:mp4|webm|vtt)$`);

const ascii = (b, at, s) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** The kind of a path a commit may add, or null. */
export function kindOfPath(path) {
  if (typeof path !== 'string') return null;
  if (new RegExp(`^assets/img/heroes/${SLUG}\\.webp$`).test(path)) return 'hero';
  if (new RegExp(`^assets/img/pages/${SLUG}\\.webp$`).test(path)) return 'page';
  const v = new RegExp(`^assets/video/${SLUG}\\.(mp4|webm|vtt)$`).exec(path);
  return v ? v[1] : null;
}

// ISO base media file: a box "ftyp" at byte 4 whose brand is one an MP4 player takes.
const MP4_BRANDS = new Set(['isom', 'iso2', 'iso4', 'iso5', 'iso6', 'mp41', 'mp42', 'avc1', 'M4V ', 'dash']);
function mp4Ok(b) {
  if (b.length < 16 || !ascii(b, 4, 'ftyp')) return false;
  const size = ((b[0] << 24) | (b[1] << 16) | (b[2] << 8) | b[3]) >>> 0;
  if (size < 16 || size > b.length || size > 4096) return false;
  return MP4_BRANDS.has(String.fromCharCode(b[8], b[9], b[10], b[11]));
}
// Matroska / WebM: the EBML magic 1A 45 DF A3, and the DocType "webm" in the header.
function webmOk(b) {
  if (b.length < 32 || b[0] !== 0x1a || b[1] !== 0x45 || b[2] !== 0xdf || b[3] !== 0xa3) return false;
  const head = b.subarray(0, Math.min(b.length, 64));
  for (let i = 0; i + 4 <= head.length; i++) if (ascii(head, i, 'webm')) return true;
  return false;
}
// WebVTT: UTF-8 text starting with WEBVTT (a BOM is allowed), no NUL, no HTML-looking script.
function vttOk(b) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return false;
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (!/^WEBVTT(?:[ \t\n\r]|$)/.test(text) || text.includes('\0')) return false;
  return !/<\s*(?:script|iframe|object|embed)\b/i.test(text);
}

/** Checks the bytes of a file for its kind. Returns { ok: true, width?, height? } or { ok: false, error } where error is
 * 'too_large', 'bad_file' (not what the name says), 'not_allowed' (animated or holds metadata), 'too_wide' (a picture over
 * its longest side), 'too_small' (a picture under its minimum width) or 'bad_shape' (a banner that is not wide). */
export function checkMedia(kind, bytes) {
  const spec = MEDIA_KINDS[kind];
  if (!spec || !(bytes instanceof Uint8Array)) return { ok: false, error: 'bad_file' };
  if (bytes.byteLength === 0) return { ok: false, error: 'bad_file' };
  if (bytes.byteLength > spec.max) return { ok: false, error: 'too_large' };
  if (spec.ext === 'webp') {
    const info = webpStrict(bytes);
    if (info.error === 'bad') return { ok: false, error: 'bad_file' };
    if (info.error) return { ok: false, error: 'not_allowed' };
    if (Math.max(info.width, info.height) > spec.maxSide) return { ok: false, error: 'too_wide' };
    if (info.width < spec.minWidth) return { ok: false, error: 'too_small' };
    if (kind === 'hero' || kind === 'page') {
      const r = info.width / info.height;
      if (r < BANNER_RATIO.min || r > BANNER_RATIO.max) return { ok: false, error: 'bad_shape' };
    }
    return { ok: true, width: info.width, height: info.height };
  }
  const ok = spec.ext === 'mp4' ? mp4Ok(bytes) : spec.ext === 'webm' ? webmOk(bytes) : vttOk(bytes);
  return ok ? { ok: true } : { ok: false, error: 'bad_file' };
}
