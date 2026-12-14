// Post pictures made to the site's rules in the renderer, before upload (CLAUDE.md "Publishing a post" and
// "Pictures"; spec 7.4 and 7.8): WebP, longest side at most 1400 px, at most 250 KB. Canvas, not sharp: there is no
// native module to ship on two systems. Also the pure helpers of the picker: file names, the Markdown of an inline
// picture with its credit line, and the words shown.
// Only type imports: e2e/picture.spec.ts bundles this file alone and runs toWebp in Electron.
import { isReservedName } from '../../shared/reserved';
import type { CallResult } from '../../shared/ipc';
import { serverErrorText } from './serverErrors';

export const MAX_SIDE = 1400;
export const MAX_BYTES = 250_000;
export const MIN_WIDTH = 600;
/** Quality 0.86, then 0.06 lower each step, down to 0.5. */
export const QUALITIES: readonly number[] = Object.freeze([86, 80, 74, 68, 62, 56, 50].map((q) => q / 100));
/** The site's link-preview focus when a post sets none (scripts/lib/validate.mjs). */
export const DEFAULT_FOCUS = 40;

export type Converted = { blob: Blob; width: number; height: number; quality: number };
export type PictureKind = 'cover' | 'hero' | 'email' | 'inline';

export const PICTURE_TEXT = Object.freeze({
  tooSmall: 'Picture is too small. Use one at least 600 px wide.',
  unreadable: 'The picture could not be read.',
  tooHeavy: 'The picture cannot be made small enough. Try a simpler one.',
  fileTooBig: 'Picture must be 10 MB or smaller.',
  tooManyPx: 'Picture is too large. Use one of at most 8000 pixels a side.',
  notImage: 'Picture must be a JPEG, PNG or WebP file.',
  altHint: 'Describe what the picture shows.',
  altRequired: 'Alt text is required.',
  creditRequired: 'Credit is required unless you made the picture.',
  slugFirst: 'Give the post a slug first.',
  noDraft: 'The draft could not be saved yet. Try again.',
  inUse: (title: string) => `This picture is already used on ${title}.`,
  onSite: 'This picture is already on the site.',
  otherDraft: 'This picture is already used on another draft.',
  nameTaken: 'A different picture already has this name.',
  notOpen: 'This draft is no longer open.',
  uploadFailed: 'The picture could not be uploaded.',
  removeFailed: 'The picture could not be removed. Try again.',
});

/** The size that fits the longest side into maxSide (never larger than the picture). */
export function fitSize(w: number, h: number, maxSide: number): { width: number; height: number } {
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** Encodes at each quality of the ladder until one fits maxBytes; then 10% smaller sides, the ladder again. The width
 * of what comes out is never under MIN_WIDTH: a picture that would be narrower (a tall portrait fitted into 1400 px,
 * or one shrunk that far) throws picture_too_small; picture_unreadable when the encoder gives no WebP. */
export async function encodeToFit(
  width: number,
  height: number,
  maxBytes: number,
  encode: (w: number, h: number, q: number) => Promise<Blob>,
): Promise<Converted> {
  if (width < MIN_WIDTH) throw new Error('picture_too_small');
  let w = width;
  let h = height;
  for (;;) {
    for (const quality of QUALITIES) {
      const blob = await encode(w, h, quality);
      if (blob.type !== 'image/webp') throw new Error('picture_unreadable');
      if (blob.size <= maxBytes) return { blob, width: w, height: h, quality };
    }
    const nw = Math.round(w * 0.9);
    const nh = Math.round(h * 0.9);
    if (nw < MIN_WIDTH) throw new Error('picture_too_small');
    w = nw;
    h = nh;
  }
}

/** The picked file as a site picture. Throws Error('picture_too_small') when it is, or would end, under MIN_WIDTH px
 * wide (also when only a narrower picture fits maxBytes), 'picture_unreadable' when it cannot be decoded. */
export async function toWebp(file: Blob, { maxSide = MAX_SIDE, maxBytes = MAX_BYTES }: { maxSide?: number; maxBytes?: number } = {}): Promise<Converted> {
  let probe: ImageBitmap;
  try {
    probe = await createImageBitmap(file);
  } catch {
    throw new Error('picture_unreadable');
  }
  const sw = probe.width;
  const sh = probe.height;
  probe.close();
  if (sw < MIN_WIDTH) throw new Error('picture_too_small');
  const first = fitSize(sw, sh, maxSide);
  let drawn: { w: number; h: number; canvas: OffscreenCanvas } | null = null;
  return encodeToFit(first.width, first.height, maxBytes, async (w, h, quality) => {
    if (!drawn || drawn.w !== w || drawn.h !== h) {
      // the browser's own high-quality resize at decode time, then one plain draw
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(file, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      } catch {
        throw new Error('picture_unreadable');
      }
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bmp.close();
        throw new Error('picture_unreadable');
      }
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      drawn = { w, h, canvas };
    }
    return drawn.canvas.convertToBlob({ type: 'image/webp', quality });
  });
}

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
const NAME_MAX = 80;

/** A free file name for a picture of this post: cover <slug>.webp, inline <slug>-2.webp, -3, ..., hero <slug>-hero.webp,
 * email <slug>-email.webp (then -2, -3, ...). `own` (a name this draft already holds for the same place) is kept, so
 * replacing a draft picture overwrites it. Null without a usable slug. */
export function pictureName(kind: PictureKind, slug: string, taken: Set<string>, own?: string | null): string | null {
  if (own && NAME_RE.test(own)) return own;
  if (!SLUG_RE.test(slug) || isReservedName(slug)) return null;
  const stem = kind === 'hero' ? `${slug}-hero` : kind === 'email' ? `${slug}-email` : slug;
  const ok = (n: string) => n.length <= NAME_MAX && !taken.has(n);
  if (kind !== 'inline' && ok(`${stem}.webp`)) return `${stem}.webp`;
  for (let i = 2; i < 1000; i++) {
    const n = `${stem}-${i}.webp`;
    if (ok(n)) return n;
  }
  return null;
}

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

/** The Markdown of an inline picture: the picture line, then the credit as an italic line (the site's credit style,
 * css/style.css "Picture credit in an article"). */
export function pictureBlock(alt: string, name: string, credit: string): string {
  const a = oneLine(alt).replace(/\[/g, '(').replace(/\]/g, ')');
  const c = oneLine(credit).replace(/[*_]/g, '');
  const line = `![${a}](assets/posts/${name})`;
  return c ? `${line}\n\n*${c}*` : line;
}

/** The change that puts `block` at `pos` as a paragraph of its own (blank lines before and after). */
export function insertAt(doc: string, pos: number, block: string): { from: number; to: number; insert: string } {
  const before = doc.slice(0, pos);
  const after = doc.slice(pos);
  const lead = before === '' || before.endsWith('\n\n') ? '' : before.endsWith('\n') ? '\n' : '\n\n';
  const tail = after.startsWith('\n\n') ? '' : after.startsWith('\n') ? '\n' : '\n\n';
  return { from: pos, to: pos, insert: `${lead}${block}${tail}` };
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The body without the picture line of `name` and the credit line right under it. */
export function removePicture(body: string, name: string): string {
  const re = new RegExp(`(^|\\n)!\\[[^\\]\\n]*\\]\\(/?assets/posts/${esc(name)}\\)[ \\t]*(?:\\n\\n\\*[^\\n]*\\*[ \\t]*)?(?=\\n|$)\\n*`, '');
  return body.replace(re, (_m, lead: string) => lead).replace(/\n{3,}/g, '\n\n');
}

/** The assets/posts pictures a body shows, in order, without repeats. */
export function picturesInBody(body: string): string[] {
  const out = new Set<string>();
  for (const m of body.matchAll(/!\[[^\]\n]*\]\(\/?assets\/posts\/([a-z0-9]+(?:-[a-z0-9]+)*\.webp)\)/g)) out.add(m[1]);
  return [...out];
}

/** The credit of a picture the author made (the site writes "Photo: <name>"). */
export const ownCredit = (name: string) => `Photo: ${oneLine(name)}.`;

/** The focus point as a number 0 to 100 (DEFAULT_FOCUS when unset or out of range). */
export function focusOf(v: unknown): number {
  if (v === undefined || v === null || v === '') return DEFAULT_FOCUS;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 && n <= 100 ? Math.round(n) : DEFAULT_FOCUS;
}

/** The message for a conversion error (toWebp's Error message). */
export function convertError(code: string): string {
  if (code === 'picture_too_small') return PICTURE_TEXT.tooSmall;
  if (code === 'picture_too_heavy') return PICTURE_TEXT.tooHeavy;
  return PICTURE_TEXT.unreadable;
}

/** The message for a failed upload (the server's answer to PUT /v1/drafts/:id/media/:name). */
export function uploadError(r: Extract<CallResult, { ok: false }>): string {
  if (r.error === 'picture_in_use') {
    if (typeof r.title === 'string' && r.title) return PICTURE_TEXT.inUse(r.title);
    return r.place === 'draft' ? PICTURE_TEXT.otherDraft : PICTURE_TEXT.onSite;
  }
  if (r.error === 'picture_exists') return PICTURE_TEXT.nameTaken;
  if (r.error === 'not_open') return PICTURE_TEXT.notOpen;
  return serverErrorText(r) ?? PICTURE_TEXT.uploadFailed;
}

/** Uploads under the first free name; a name the server says is held by a different picture (picture_exists: another
 * open draft, or a site picture added since the app looked) is counted as taken and the next free name is tried, up to
 * 5 more times. Answers the name used, or the message to show. */
export async function putFreeName(
  kind: PictureKind,
  slug: string,
  taken: Set<string>,
  own: string | null,
  put: (name: string) => Promise<CallResult>,
): Promise<{ ok: true; name: string } | { ok: false; error: string }> {
  const tried = new Set(taken);
  let name = pictureName(kind, slug, tried, own);
  for (let i = 0; i <= 5 && name; i++) {
    const r = await put(name);
    if (r.ok) return { ok: true, name };
    if (r.error !== 'picture_exists') return { ok: false, error: uploadError(r) };
    tried.add(name);
    name = pictureName(kind, slug, tried, null);
  }
  return { ok: false, error: name ? PICTURE_TEXT.nameTaken : PICTURE_TEXT.slugFirst };
}

/** A data: URL of a blob (the renderer's policy allows data: pictures, not blob:). */
export function dataUrlOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read'));
    r.readAsDataURL(blob);
  });
}
