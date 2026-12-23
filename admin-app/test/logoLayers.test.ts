// The splash and the loaders draw the circle logo from two layers (its blue half and its green half) kept as data URIs
// in brand/logo.css (made by scripts/tools/make-admin-logo-layers.mjs). Put back over each other they must be the
// original logo (assets/img/icon-512.png), and no pixel may be in both.
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CSS_FILE = join(ROOT, 'src/renderer/brand/logo.css');
const LOGO = join(ROOT, 'site', 'assets/img/icon-512.png');
const SHARP = join(homedir(), 'design-tools/node_modules/sharp');
// sharp is never a dependency of the repo: the pixel checks run where ~/design-tools has it (the owner's computer)
const sharp = existsSync(SHARP) ? createRequire(import.meta.url)(SHARP) : null;
if (!sharp) console.warn(`logoLayers.test: sharp not found at ${SHARP}; the pixel checks are skipped (the CSS checks still run)`);

const css = () => readFileSync(CSS_FILE, 'utf8');
const layer = (name: 'blue' | 'green'): Buffer => {
  const m = css().match(new RegExp(`\\.mbl-${name}\\s*\\{[^}]*url\\("data:image/webp;base64,([A-Za-z0-9+/=]+)"\\)`));
  if (!m) throw new Error(`no .mbl-${name} data URI`);
  return Buffer.from(m[1], 'base64');
};

type Raw = { data: Buffer; width: number; height: number };
async function raw(input: Buffer | string): Promise<Raw> {
  const { data, info } = await sharp(input).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

describe('brand/logo.css', () => {
  it('has the two layers as webp data URIs and the classes the splash and loaders use', () => {
    const c = css();
    expect(c).toMatch(/\.mbl-blue\s*\{[^}]*url\("data:image\/webp;base64,/);
    expect(c).toMatch(/\.mbl-green\s*\{[^}]*url\("data:image\/webp;base64,/);
    // never in a custom property: one on :root is inherited by every element of the app, and with these two 57 KB
    // values the window stopped drawing frames (measured: the sign-in card's entrance never started)
    expect(c).not.toMatch(/--[\w-]+:\s*url\("data:/);
    expect(c).toMatch(/\.mbl\s*\{[^}]*position:\s*relative/);
    expect(c).toMatch(/\.mbl\s*\{[^}]*aspect-ratio:\s*1/);
    expect(c).toMatch(/\.mbl\s*>\s*\.mbl-half\s*\{[^}]*position:\s*absolute/);
  });

  it('names every keyframe mbl-* (shared by the loaders; the splash keeps its own mbs-* names)', () => {
    const names = [...css().matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1]);
    for (const n of names) expect(n).toMatch(/^mbl-/);
  });

  it('keeps each layer small enough to sit in the stylesheet (at most 60 KB of webp)', () => {
    expect(layer('blue').length).toBeLessThanOrEqual(60 * 1024);
    expect(layer('green').length).toBeLessThanOrEqual(60 * 1024);
  });
});

describe.skipIf(!sharp)('the two layers (pixels, needs sharp)', () => {
  it('are 512 x 512, put back together they are the logo (each channel within 1), and share no pixel', async () => {
    const [blue, green, logo] = await Promise.all([raw(layer('blue')), raw(layer('green')), raw(LOGO)]);
    for (const l of [blue, green]) expect([l.width, l.height]).toEqual([logo.width, logo.height]);
    let maxDiff = 0;
    let shared = 0;
    let blueCount = 0;
    let greenCount = 0;
    for (let i = 0; i < logo.data.length; i += 4) {
      const ab = blue.data[i + 3] / 255;
      const ag = green.data[i + 3] / 255;
      if (blue.data[i + 3] > 8 && green.data[i + 3] > 8) shared++;
      if (blue.data[i + 3] > 0) blueCount++;
      if (green.data[i + 3] > 0) greenCount++;
      // blue over green (Porter-Duff "over"), compared premultiplied: what the screen would show
      const a = ab + ag * (1 - ab);
      for (let c = 0; c < 3; c++) {
        const out = blue.data[i + c] * ab + green.data[i + c] * ag * (1 - ab);
        const want = logo.data[i + c] * (logo.data[i + 3] / 255);
        maxDiff = Math.max(maxDiff, Math.abs(out - want));
      }
      maxDiff = Math.max(maxDiff, Math.abs(a * 255 - logo.data[i + 3]));
    }
    expect(shared).toBe(0);
    expect(maxDiff).toBeLessThanOrEqual(1);
    // both halves are really there (each about half of the mark)
    expect(blueCount).toBeGreaterThan(50_000);
    expect(greenCount).toBeGreaterThan(50_000);
  });

  it('puts the blue half in the blue layer and the green half in the green layer', async () => {
    const [blue, green] = await Promise.all([raw(layer('blue')), raw(layer('green'))]);
    // the mean colour of each layer's opaque pixels
    const mean = (l: Raw) => {
      let r = 0, g = 0, b = 0, n = 0;
      for (let i = 0; i < l.data.length; i += 4) {
        if (l.data[i + 3] < 250) continue;
        r += l.data[i]; g += l.data[i + 1]; b += l.data[i + 2]; n++;
      }
      return { r: r / n, g: g / n, b: b / n };
    };
    const mb = mean(blue);
    const mg = mean(green);
    expect(mb.b).toBeGreaterThan(mb.g + 40);
    expect(mg.g).toBeGreaterThan(mg.b + 30);
  });
});
