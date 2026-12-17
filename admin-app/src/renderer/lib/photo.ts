// The author photo, made in the renderer: the picked JPEG, PNG or WebP is cropped to its centre square, drawn at
// 512 x 512 and encoded as WebP, the quality stepped down until it is at most 120 KB.
import { MESSAGES, PHOTO_MAX_BYTES, PHOTO_PX } from './forms';
import { encodeToFit } from './picture';
import { PICTURE_SPECS } from '../../shared/media';

export const MIN_SOURCE_PX = 256;

export type Photo = { bytes: Uint8Array; url: string; size: number; px: number };

const toBlob = (canvas: HTMLCanvasElement, q: number) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('encode'))), 'image/webp', q));

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error('read'));
    r.readAsDataURL(blob);
  });

/** The square crop of a w x h picture: the centre, moved by `shift` (-1 to 1) along the longer side. */
export function centreSquare(w: number, h: number, shift = 0): { sx: number; sy: number; side: number } {
  const side = Math.min(w, h);
  const s = Math.max(-1, Math.min(1, shift));
  const sx = Math.round(((w - side) / 2) * (1 + (w > h ? s : 0)));
  const sy = Math.round(((h - side) / 2) * (1 + (h > w ? s : 0)));
  return { sx, sy, side };
}

export async function makePhoto(bytes: Uint8Array, type: string, shift = 0): Promise<Photo | { error: string }> {
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  } catch {
    return { error: MESSAGES.photoRead };
  }
  try {
    if (Math.min(bmp.width, bmp.height) < MIN_SOURCE_PX) return { error: MESSAGES.photoSmall };
    const { sx, sy, side } = centreSquare(bmp.width, bmp.height, shift);
    // the same ladder as every picture (lib/picture.ts): quality 86 down to 60, then 10% smaller, never under the minimum
    const done = await encodeToFit(PHOTO_PX, PHOTO_PX, PHOTO_MAX_BYTES, (w, h, q) => {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return Promise.reject(new Error('canvas'));
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, sx, sy, side, side, 0, 0, w, h);
      return toBlob(canvas, q);
    }, PICTURE_SPECS.author.minWidth);
    const out = new Uint8Array(await done.blob.arrayBuffer());
    return { bytes: out, url: await dataUrl(done.blob), size: out.byteLength, px: done.width };
  } catch (e) {
    return { error: e instanceof Error && e.message === 'picture_too_small' ? MESSAGES.photoHeavy : MESSAGES.photoRead };
  } finally {
    bmp.close();
  }
}
