// Structural similarity (SSIM, Wang et al. 2004) of two pictures of the same size, on luma, with no dependency. It is the
// quality bar of Phase D: the app tells the person how close the converted picture is to the original (resized to the same
// size) and the tests hold it at 0.985 or more, the same gate scripts/tools used for the papers.
// Windows are 8 x 8 (uniform), moved 4 pixels at a time; means and variances come from summed-area tables, so a 1920 x 1080
// picture takes a few milliseconds.

import { SSIM_GATE } from '../../shared/media';
export { SSIM_GATE };

/** Luma (Rec. 601) of RGBA pixels as 0 to 255 numbers. */
export function lumaOf(rgba: Uint8Array | Uint8ClampedArray, width: number, height: number): Float64Array {
  const n = width * height;
  const out = new Float64Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) out[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  return out;
}

const C1 = (0.01 * 255) ** 2;
const C2 = (0.03 * 255) ** 2;

/** Summed-area table of f(x), (w + 1) x (h + 1). */
function table(w: number, h: number, f: (i: number) => number): Float64Array {
  const t = new Float64Array((w + 1) * (h + 1));
  for (let y = 1; y <= h; y++) {
    let row = 0;
    for (let x = 1; x <= w; x++) {
      row += f((y - 1) * w + (x - 1));
      t[y * (w + 1) + x] = t[(y - 1) * (w + 1) + x] + row;
    }
  }
  return t;
}

/** Mean SSIM of two luma arrays of w x h. 1 means identical. Pictures smaller than one window are compared as one window. */
export function ssim(a: Float64Array, b: Float64Array, w: number, h: number, win = 8, stride = 4): number {
  if (a.length !== w * h || b.length !== w * h) throw new Error('ssim: sizes differ');
  const win2 = Math.min(win, w, h);
  const W = w + 1;
  const sa = table(w, h, (i) => a[i]);
  const sb = table(w, h, (i) => b[i]);
  const saa = table(w, h, (i) => a[i] * a[i]);
  const sbb = table(w, h, (i) => b[i] * b[i]);
  const sab = table(w, h, (i) => a[i] * b[i]);
  const area = win2 * win2;
  const sum = (t: Float64Array, x: number, y: number) => t[(y + win2) * W + x + win2] - t[y * W + x + win2] - t[(y + win2) * W + x] + t[y * W + x];
  let total = 0;
  let count = 0;
  for (let y = 0; y + win2 <= h; y += stride) {
    for (let x = 0; x + win2 <= w; x += stride) {
      const ma = sum(sa, x, y) / area;
      const mb = sum(sb, x, y) / area;
      const va = Math.max(0, sum(saa, x, y) / area - ma * ma);
      const vb = Math.max(0, sum(sbb, x, y) / area - mb * mb);
      const cov = sum(sab, x, y) / area - ma * mb;
      total += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      count++;
    }
  }
  return count ? total / count : 1;
}

/** SSIM of two RGBA pictures of the same size. */
export function ssimRgba(a: Uint8Array | Uint8ClampedArray, b: Uint8Array | Uint8ClampedArray, w: number, h: number): number {
  return ssim(lumaOf(a, w, h), lumaOf(b, w, h), w, h);
}
