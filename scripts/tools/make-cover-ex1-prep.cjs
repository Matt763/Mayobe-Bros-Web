#!/usr/bin/env node
// One-off preparation for the covers of make-cover-ex1.mjs that need a raster step (uses sharp from ~/design-tools; the site repo has no dependencies).
//   node scripts/tools/make-cover-ex1-prep.cjs
// 1. data/cover-ex1/job-hook-front.png: the fish hook of job-fishhook.webp cut out (dark hook on a bright, blurred background, so a luminance matte is
//    clean), so the designed envelope can sit INSIDE the hook's bend, behind its metal. Same 1400 px base as the photograph, transparent elsewhere.
// 2. data/cover-ex1/tza-dots.js: the outline of Tanzania (Natural Earth 1:50m, public domain) turned into a regular dot grid for cover-ex1-map.html.
const path = require('path'), fs = require('fs');
const sharp = require(path.join(process.env.HOME, 'design-tools', 'node_modules', 'sharp'));
const DATA = path.join(__dirname, 'data', 'cover-ex1');

async function hookFront() {
  const src = path.join(DATA, 'job-fishhook.webp');
  const W = 1400;
  const rgb = await sharp(src).resize(W).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height } = rgb.info;
  const lum = new Uint8Array(width * height);
  for (let i = 0; i < width * height; i++) lum[i] = Math.round(0.2126 * rgb.data[i * 3] + 0.7152 * rgb.data[i * 3 + 1] + 0.0722 * rgb.data[i * 3 + 2]);
  // dark core of the hook (the background is never darker than about 60 near the bend)
  const dark = Buffer.alloc(width * height);
  for (let i = 0; i < dark.length; i++) dark[i] = lum[i] < 55 ? 255 : 0;
  // grow it a little (takes the bright edge highlights in), then feather the edge
  const grown = await sharp(dark, { raw: { width, height, channels: 1 } }).blur(2.0).threshold(64).blur(0.8).extractChannel(0).raw().toBuffer();
  const out = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    // only the hook itself: below the barb's tip region and inside a box around it (the eye and thread at the top are not needed)
    const inBox = x > 620 && x < 1040 && y > 470;
    const a = inBox ? grown[i] : 0;
    let r = rgb.data[i * 3], g = rgb.data[i * 3 + 1], b = rgb.data[i * 3 + 2];
    const L = lum[i];
    // the thin ring of blurred background around the hook becomes metal-dark, so no green halo shows on a gold envelope
    if (L > 60 && L < 190) { r = 18; g = 24; b = 28; }
    out[i * 4] = r; out[i * 4 + 1] = g; out[i * 4 + 2] = b; out[i * 4 + 3] = a;
  }
  await sharp(out, { raw: { width, height, channels: 4 } }).png({ compressionLevel: 9 }).toFile(path.join(DATA, 'job-hook-front.png'));
  console.log('job-hook-front.png', width + 'x' + height);
}

function tanzaniaDots() {
  const geo = JSON.parse(fs.readFileSync(path.join(DATA, 'tza.json'), 'utf8'));
  const polys = geo.type === 'Polygon' ? [geo.coordinates] : geo.coordinates;
  const inside = (x, y) => polys.some((p) => {
    let c = false; const ring = p[0];
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  });
  const STEP = 0.19; // degrees between dots (about 21 km)
  const dots = [];
  for (let lat = -0.9; lat > -11.9; lat -= STEP) for (let lon = 29.2; lon < 40.6; lon += STEP) {
    // equirectangular is fine at the equator; stagger every other row for a softer look
    const row = Math.round((-0.9 - lat) / STEP);
    const lx = lon + (row % 2 ? STEP / 2 : 0);
    if (inside(lx, lat)) dots.push([+lx.toFixed(3), +lat.toFixed(3)]);
  }
  fs.writeFileSync(path.join(DATA, 'tza-dots.js'), 'window.TZA_DOTS = ' + JSON.stringify(dots) + ';\nwindow.TZA_STEP = ' + STEP + ';\n');
  console.log('tza-dots.js', dots.length, 'dots');
}

(async () => { await hookFront(); tanzaniaDots(); })();
