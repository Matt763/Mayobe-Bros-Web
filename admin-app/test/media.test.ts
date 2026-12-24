// Phase D numbers: the app's copy (src/shared/media.ts) must equal the server's (cms-worker/src/media-spec.js), and the structural
// similarity (SSIM) code that holds converted pictures to the 0.985 gate.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PICTURE_SPECS, BANNER_RATIO, VIDEO_MAX_BYTES, CAPTIONS_MAX_BYTES, QUALITY_LADDER, QUALITY_FLOOR, SSIM_GATE } from '../src/shared/media';
import { ssim, lumaOf } from '../src/renderer/lib/ssim';

const server = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/media-spec.js', import.meta.url)), 'utf8');

describe('the numbers match the server', () => {
  it('hero and page: 250,000 bytes, 1920 px, at least 1280 px wide', () => {
    expect(server).toMatch(/hero: \{[^}]*max: 250_000, maxSide: 1920, minWidth: 1280/);
    expect(server).toMatch(/page: \{[^}]*max: 250_000, maxSide: 1920, minWidth: 1280/);
    for (const k of ['hero', 'page'] as const) expect(PICTURE_SPECS[k]).toMatchObject({ maxBytes: 250_000, maxSide: 1920, minWidth: 1280 });
  });
  it('video 8,000,000 bytes, captions 100,000, the banner ratio', () => {
    expect(server).toMatch(/mp4: \{[^}]*max: 8_000_000/);
    expect(server).toMatch(/webm: \{[^}]*max: 8_000_000/);
    expect(server).toMatch(/vtt: \{[^}]*max: 100_000/);
    expect(server).toMatch(/BANNER_RATIO = Object\.freeze\(\{ min: 1\.3, max: 2\.4 \}\)/);
    expect(VIDEO_MAX_BYTES).toBe(8_000_000);
    expect(CAPTIONS_MAX_BYTES).toBe(100_000);
    expect(BANNER_RATIO).toEqual({ min: 1.3, max: 2.4 });
  });
  it('the owner\'s budgets: cover and inline 1400 px / 250 KB, author 512 px / 120 KiB', () => {
    expect(PICTURE_SPECS.cover).toMatchObject({ maxSide: 1400, maxBytes: 250_000 });
    expect(PICTURE_SPECS.inline).toMatchObject({ maxSide: 1400, maxBytes: 250_000 });
    expect(PICTURE_SPECS.author).toMatchObject({ maxSide: 512, maxBytes: 120 * 1024 });
  });
  it('the quality ladder starts at 86 and its floor is 60', () => {
    expect(QUALITY_LADDER[0]).toBe(86);
    expect(Math.min(...QUALITY_LADDER)).toBe(QUALITY_FLOOR);
    expect(QUALITY_FLOOR).toBe(60);
    expect(SSIM_GATE).toBe(0.985);
  });
});

describe('ssim', () => {
  const W = 64;
  const H = 48;
  const gray = (f: (x: number, y: number) => number): Uint8ClampedArray => {
    const a = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a.fill(f(x, y), (y * W + x) * 4, (y * W + x) * 4 + 3), (a[(y * W + x) * 4 + 3] = 255);
    return a;
  };
  const wave = gray((x, y) => 128 + 100 * Math.sin(x / 5) * Math.cos(y / 7));
  it('is 1 for the same picture', () => {
    const l = lumaOf(wave, W, H);
    expect(ssim(l, l, W, H)).toBeCloseTo(1, 10);
  });
  it('falls with noise, and is far under the gate for an unrelated picture', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) - 0.5;
    const noisy = gray((x, y) => 128 + 100 * Math.sin(x / 5) * Math.cos(y / 7) + rnd() * 80);
    const other = gray((x, y) => (x * 7 + y * 13) % 256);
    const a = lumaOf(wave, W, H);
    const s1 = ssim(a, lumaOf(noisy, W, H), W, H);
    const s2 = ssim(a, lumaOf(other, W, H), W, H);
    expect(s1).toBeLessThan(0.985);
    expect(s1).toBeGreaterThan(s2);
    expect(s2).toBeLessThan(0.5);
  });
  it('a slight brightness shift stays over the gate', () => {
    const a = lumaOf(wave, W, H);
    const b = lumaOf(gray((x, y) => 129 + 100 * Math.sin(x / 5) * Math.cos(y / 7)), W, H);
    expect(ssim(a, b, W, H)).toBeGreaterThan(0.985);
  });
});
