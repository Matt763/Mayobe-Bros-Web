// The ONE place a picture is made for the site (Phase D): every upload (a post's cover, an inline picture, a hero or page picture,
// the author photo) goes through convertPicture() / toWebp(), which produce a WebP at the budget of its kind (shared/media.ts
// PICTURE_SPECS): the longest side at most the kind's, quality stepped down from 86 until the file fits, never under 60, then
// 10% smaller sides, never under the kind's minimum width, and a refusal with the numbers when even that cannot fit. Canvas, not
// sharp: there is no native module to ship (docs/media-conversion.md has the measurement against sharp).
// What comes out: no EXIF or other metadata (the canvas has none), the photo's own orientation applied (createImageBitmap reads it),
// sRGB, and never larger than the picture that went in. How close it is to the original is measured (SSIM, lib/ssim.ts).
// Also the pure helpers of the picker: file names, the Markdown of an inline picture with its credit line, and the words shown.
// Only type imports of the renderer: e2e/picture.spec.ts bundles this file alone and runs toWebp in Electron.
import { isReservedName } from '../../shared/reserved';
import type { CallResult } from '../../shared/ipc';
import { PICTURE_SPECS, QUALITY_LADDER, SHRINK_STEP, SSIM_GATE, type ConvertKind } from '../../shared/media';
import { ssimRgba } from './ssim';
import { serverErrorText } from './serverErrors';

export const MAX_SIDE = PICTURE_SPECS.cover.maxSide;
export const MAX_BYTES = PICTURE_SPECS.cover.maxBytes;
export const MIN_WIDTH = PICTURE_SPECS.cover.minWidth;
/** The quality ladder as canvas wants it (0 to 1): 0.86 down to the floor, 0.6. */
export const QUALITIES: readonly number[] = Object.freeze(QUALITY_LADDER.map((q) => q / 100));
/** The site's link-preview focus when a post sets none (scripts/lib/validate.mjs). */
export const DEFAULT_FOCUS = 40;
export { SSIM_GATE };

export type Converted = {
  blob: Blob;
  width: number;
  height: number;
  quality: number;
  /** Structural similarity to the original at the same size, 0 to 1 (undefined when it could not be measured). */
  ssim?: number;
  sourceBytes?: number;
  sourceWidth?: number;
  sourceHeight?: number;
};
/** The kind of a post picture (its file name and place); the conversion kind of the same picture is `kindOf()`. */
export type PictureKind = 'cover' | 'hero' | 'email' | 'inline';
/** A post's hero picture is made as a hero (1920 px); the email picture and the cover as a cover. */
export const convertKindOf = (kind: PictureKind): ConvertKind => (kind === 'hero' ? 'hero' : kind === 'inline' ? 'inline' : 'cover');

export const PICTURE_TEXT = Object.freeze({
  tooSmall: 'Picture is too small. Use one at least 600 px wide.',
  tooSmallFor: (min: number) => `Picture is too small. Use one at least ${min} px wide.`,
  unreadable: 'The picture could not be read.',
  tooHeavy: 'The picture cannot be made small enough. Try a simpler one.',
  tooHeavyFor: (bytes: number, width: number, budget: number) =>
    `The picture cannot be made small enough: the smallest version is ${kb(bytes)} at ${width.toLocaleString('en-US')} px wide, and the limit is ${kb(budget)}. Try a simpler picture.`,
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

/** 250,000 bytes as "244 KB" is wrong for a budget written in KB: the site's budgets are decimal, so "250 KB". */
export function kb(bytes: number): string {
  return bytes >= 1_000_000 ? `${(bytes / 1_000_000).toFixed(1)} MB` : `${Math.round(bytes / 1000)} KB`;
}

/** The words for a structural-similarity number: how close the converted picture is to the original. */
export function ssimWords(v: number | undefined): string {
  if (v === undefined) return '';
  if (v >= SSIM_GATE) return 'Looks the same as the original.';
  if (v >= 0.95) return 'Very close to the original.';
  return 'Some fine detail is softer than the original.';
}

/** An error from the conversion: `message` is the code (picture_too_small, picture_unreadable), `detail` the numbers. */
export class PictureError extends Error {
  detail?: { bytes: number; width: number; budget: number; minWidth: number };
  constructor(code: string, detail?: PictureError['detail']) {
    super(code);
    this.detail = detail;
  }
}

/** The size that fits the longest side into maxSide (never larger than the picture). */
export function fitSize(w: number, h: number, maxSide: number): { width: number; height: number } {
  const s = Math.min(1, maxSide / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** Encodes at each quality of the ladder until one fits maxBytes; then 10% smaller sides, the ladder again. The width of what
 * comes out is never under minWidth: a picture that would be narrower (a tall portrait fitted into its longest side, or one
 * shrunk that far) throws picture_too_small, with the numbers of the smallest try in `detail`; picture_unreadable when the
 * encoder gives no WebP. */
export async function encodeToFit(
  width: number,
  height: number,
  maxBytes: number,
  encode: (w: number, h: number, q: number) => Promise<Blob>,
  minWidth = MIN_WIDTH,
): Promise<Converted> {
  if (width < minWidth) throw new PictureError('picture_too_small', { bytes: 0, width, budget: maxBytes, minWidth });
  let w = width;
  let h = height;
  let smallest = 0;
  for (;;) {
    for (const quality of QUALITIES) {
      const blob = await encode(w, h, quality);
      if (blob.type !== 'image/webp') throw new PictureError('picture_unreadable');
      if (blob.size <= maxBytes) return { blob, width: w, height: h, quality };
      smallest = blob.size; // the ladder falls, so the last try of a size is its smallest
    }
    const nw = Math.round(w * SHRINK_STEP);
    const nh = Math.round(h * SHRINK_STEP);
    if (nw < minWidth) throw new PictureError('picture_too_small', { bytes: smallest, width: w, budget: maxBytes, minWidth });
    w = nw;
    h = nh;
  }
}

export type ConvertOpts = { kind?: ConvertKind; maxSide?: number; maxBytes?: number; minWidth?: number };

/** How close the WebP is to what was drawn: SSIM of the luma of the two at w x h, or undefined when it cannot be measured. */
async function similarity(reference: OffscreenCanvas, webp: Blob, w: number, h: number): Promise<number | undefined> {
  try {
    const bmp = await createImageBitmap(webp);
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d');
    const ref = reference.getContext('2d');
    if (!g || !ref) {
      bmp.close();
      return undefined;
    }
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    return ssimRgba(ref.getImageData(0, 0, w, h).data, g.getImageData(0, 0, w, h).data, w, h);
  } catch {
    return undefined;
  }
}

/** The picked file as a site picture of `opts.kind` (default cover). Throws PictureError('picture_too_small') when it is, or would
 * end, under the kind's minimum width (also when only a narrower picture fits the budget; `detail` has the numbers),
 * PictureError('picture_unreadable') when it cannot be decoded. The result carries its SSIM and the source's size. */
export async function toWebp(file: Blob, opts: ConvertOpts = {}): Promise<Converted> {
  const spec = PICTURE_SPECS[opts.kind ?? 'cover'];
  const maxSide = opts.maxSide ?? spec.maxSide;
  const maxBytes = opts.maxBytes ?? spec.maxBytes;
  const minWidth = opts.minWidth ?? spec.minWidth;
  let probe: ImageBitmap;
  try {
    probe = await createImageBitmap(file);
  } catch {
    throw new PictureError('picture_unreadable');
  }
  const sw = probe.width;
  const sh = probe.height;
  probe.close();
  if (sw < minWidth) throw new PictureError('picture_too_small', { bytes: 0, width: sw, budget: maxBytes, minWidth });
  const first = fitSize(sw, sh, maxSide);
  let drawn: { w: number; h: number; canvas: OffscreenCanvas } | null = null;
  const out = await encodeToFit(first.width, first.height, maxBytes, async (w, h, quality) => {
    if (!drawn || drawn.w !== w || drawn.h !== h) {
      // the browser's own high-quality resize at decode time, then one plain draw
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(file, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
      } catch {
        throw new PictureError('picture_unreadable');
      }
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bmp.close();
        throw new PictureError('picture_unreadable');
      }
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      drawn = { w, h, canvas };
    }
    return drawn.canvas.convertToBlob({ type: 'image/webp', quality });
  }, minWidth);
  const ssim = drawn ? await similarity((drawn as { canvas: OffscreenCanvas }).canvas, out.blob, out.width, out.height) : undefined;
  return { ...out, ssim, sourceBytes: file.size, sourceWidth: sw, sourceHeight: sh };
}

/** One entry point by kind: convertPicture(file, 'hero'). */
export const convertPicture = (file: Blob, kind: ConvertKind): Promise<Converted> => toWebp(file, { kind });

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
export function convertError(code: string, detail?: PictureError['detail']): string {
  if (code === 'picture_too_small') {
    if (detail && detail.bytes > 0) return PICTURE_TEXT.tooHeavyFor(detail.bytes, detail.width, detail.budget); // it fit no budget: the numbers
    return detail ? PICTURE_TEXT.tooSmallFor(detail.minWidth) : PICTURE_TEXT.tooSmall;
  }
  if (code === 'picture_too_heavy') return PICTURE_TEXT.tooHeavy;
  return PICTURE_TEXT.unreadable;
}

/** The message for whatever toWebp threw. */
export const convertErrorOf = (e: unknown): string => (e instanceof Error ? convertError(e.message, (e as PictureError).detail) : PICTURE_TEXT.unreadable);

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
