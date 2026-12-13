// Splits the site's circle logo into its two halves for the admin app's splash and loaders.
// Usage: node scripts/tools/make-admin-logo-layers.mjs   (needs sharp from ~/design-tools and cwebp; never a repo dependency)
// Reads assets/img/icon-512.png and rewrites the generated top of admin-app/src/renderer/brand/logo.css: two 512 x 512
// webp layers (lossless webp, alpha kept exactly, colours within 1 level) as data URIs on the .mbl-blue and .mbl-green classes. Everything below the
// "hand-written below" line of that file is kept as it is.
//
// How a pixel is given to a half (the logo is never redrawn or recoloured: every pixel goes to exactly one layer, so
// the two layers put back over each other are the original, each channel within 1 level):
// 1. hue first: a clearly coloured pixel (alpha >= 96 and |blue - green| >= 24) is blue when blue > green, else green;
// 2. the large connected areas of those (8-connected, same hue) are the two halves; a small island of one hue inside
//    the other half (the teal shading at the inner tip of the green half) is not trusted;
// 3. every other pixel (islands, the dark anti-aliased rim, the faint shadow, the teal shading) takes the half of the
//    nearest trusted pixel, so a fringe moves with the half it belongs to.
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const sharp = require(join(homedir(), 'design-tools/node_modules/sharp'));
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const SRC = join(root, 'assets/img/icon-512.png');
const CSS = join(root, 'admin-app/src/renderer/brand/logo.css');
const MARK = '/* ---- hand-written below: kept as it is when make-admin-logo-layers.mjs runs again ---- */';

const { data, info } = await sharp(SRC).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
const W = info.width;
const H = info.height;
const N = W * H;
const BLUE = 1;
const GREEN = 2;

// 1. hue of the clearly coloured pixels
const hue = new Uint8Array(N);
let strong = 0;
for (let p = 0; p < N; p++) {
  const i = p * 4;
  const g = data[i + 1];
  const b = data[i + 2];
  if (data[i + 3] >= 96 && Math.abs(b - g) >= 24) {
    hue[p] = b > g ? BLUE : GREEN;
    strong++;
  }
}

// 2. connected areas of one hue; the big ones (at least 2% of the coloured pixels) are trusted
const comp = new Int32Array(N).fill(-1);
const sizes = [];
const stack = new Int32Array(N);
for (let p = 0; p < N; p++) {
  if (!hue[p] || comp[p] >= 0) continue;
  const id = sizes.length;
  let top = 0;
  let size = 0;
  stack[top++] = p;
  comp[p] = id;
  while (top) {
    const q = stack[--top];
    size++;
    const x = q % W;
    const y = (q / W) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const nx = x + dx;
        const ny = y + dy;
        if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const r = ny * W + nx;
        if (comp[r] < 0 && hue[r] === hue[p]) {
          comp[r] = id;
          stack[top++] = r;
        }
      }
    }
  }
  sizes.push({ id, hue: hue[p], size });
}
const trusted = new Set(sizes.filter((c) => c.size >= strong * 0.02).map((c) => c.id));
const big = sizes.filter((c) => trusted.has(c.id));
if (!big.some((c) => c.hue === BLUE) || !big.some((c) => c.hue === GREEN)) throw new Error('could not find both halves');

// 3. every other pixel takes the half of the nearest trusted pixel (breadth-first from all of them at once)
const label = new Uint8Array(N);
const queue = new Int32Array(N);
let head = 0;
let tail = 0;
for (let p = 0; p < N; p++) {
  if (hue[p] && trusted.has(comp[p])) {
    label[p] = hue[p];
    queue[tail++] = p;
  }
}
while (head < tail) {
  const q = queue[head++];
  const x = q % W;
  const y = (q / W) | 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const nx = x + dx;
      const ny = y + dy;
      if ((!dx && !dy) || nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
      const r = ny * W + nx;
      if (!label[r]) {
        label[r] = label[q];
        queue[tail++] = r;
      }
    }
  }
}

// the two layers: each pixel in its own layer, fully transparent in the other. Its alpha is kept exactly; each colour
// channel is rounded to the nearest multiple of 3 (so at most 1 level away from the original, the bound the tests
// allow): lossless webp of the exact pixels is about 65 KB a layer, this is about 43 KB, and no eye sees a 1-level step.
const STEP = 3;
const layers = { blue: Buffer.alloc(N * 4), green: Buffer.alloc(N * 4) };
const counts = { blue: 0, green: 0, flipped: 0 };
for (let p = 0; p < N; p++) {
  const i = p * 4;
  if (!data[i + 3]) continue;
  const name = label[p] === BLUE ? 'blue' : 'green';
  for (let c = 0; c < 3; c++) layers[name][i + c] = Math.min(255, Math.round(data[i + c] / STEP) * STEP);
  layers[name][i + 3] = data[i + 3];
  counts[name]++;
  const plain = data[i + 2] > data[i + 1] ? BLUE : GREEN; // the plain hue rule, for the report
  if (plain !== label[p] && data[i + 3] > 8) counts.flipped++;
}

const tmp = mkdtempSync(join(tmpdir(), 'mbl-'));
const webp = {};
try {
  for (const name of ['blue', 'green']) {
    const png = join(tmp, `${name}.png`);
    const out = join(tmp, `${name}.webp`);
    await sharp(layers[name], { raw: { width: W, height: H, channels: 4 } }).png().toFile(png);
    execFileSync('cwebp', ['-quiet', '-lossless', '-exact', '-z', '9', '-alpha_filter', 'best', png, '-o', out]);
    webp[name] = readFileSync(out);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}

// check: decode both, put blue over green, compare with the original (premultiplied, what a screen shows)
const back = {};
for (const name of ['blue', 'green']) back[name] = (await sharp(webp[name]).ensureAlpha().raw().toBuffer({ resolveWithObject: true })).data;
let maxDiff = 0;
let shared = 0;
for (let i = 0; i < N * 4; i += 4) {
  const ab = back.blue[i + 3] / 255;
  const ag = back.green[i + 3] / 255;
  if (back.blue[i + 3] > 8 && back.green[i + 3] > 8) shared++;
  for (let c = 0; c < 3; c++) {
    const outC = back.blue[i + c] * ab + back.green[i + c] * ag * (1 - ab);
    maxDiff = Math.max(maxDiff, Math.abs(outC - data[i + c] * (data[i + 3] / 255)));
  }
  maxDiff = Math.max(maxDiff, Math.abs((ab + ag * (1 - ab)) * 255 - data[i + 3]));
}

const uri = (b) => `url("data:image/webp;base64,${b.toString('base64')}")`;
const generated = `/* The Mayobe Bros circle logo in two layers, its blue half and its green half (512 x 512 webp, transparent), so each
   half can move on its own (the splash at launch, the loaders). Made by scripts/tools/make-admin-logo-layers.mjs from
   assets/img/icon-512.png: do not edit this part by hand, run the script again. Put back over each other the two
   layers are the logo itself (test/logoLayers.test.ts). Keyframes in this file are named mbl-*. The pictures sit on
   the two classes, never in a custom property: one on :root is inherited by every element, and with these values
   the window stopped drawing frames. */
.mbl { position: relative; display: block; aspect-ratio: 1; forced-color-adjust: none; }
.mbl > .mbl-half { position: absolute; inset: 0; display: block; }
.mbl-blue { background: ${uri(webp.blue)} center / contain no-repeat; }
.mbl-green { background: ${uri(webp.green)} center / contain no-repeat; }
`;
const kept = existsSync(CSS) && readFileSync(CSS, 'utf8').includes(MARK) ? readFileSync(CSS, 'utf8').split(MARK)[1] : '\n';
writeFileSync(CSS, `${generated}${MARK}${kept}`);

console.log(`halves: ${big.map((c) => `${c.hue === BLUE ? 'blue' : 'green'} ${c.size} px`).join(', ')}; islands not trusted: ${sizes.length - big.length}`);
console.log(`pixels: blue ${counts.blue}, green ${counts.green}; differ from the plain hue rule (alpha > 8): ${counts.flipped}`);
console.log(`webp: blue ${webp.blue.length} bytes, green ${webp.green.length} bytes`);
console.log(`put back together: max channel difference ${maxDiff.toFixed(3)}, pixels in both layers (alpha > 8): ${shared}`);
console.log(`wrote ${CSS}`);
if (maxDiff > 1 || shared) process.exitCode = 1;
