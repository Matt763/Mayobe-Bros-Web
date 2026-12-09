// Makes the admin app's icon from the site's circle logo mark.
// Usage: node scripts/tools/make-admin-icon.mjs   (needs sharp from ~/design-tools and ffmpeg)
// Writes admin-app/build/icon.png (1024), icon-256.png, icon-64.png and icon.ico (256, 128, 64, 48, 32, 16 in one file).
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const require = createRequire(import.meta.url);
const sharp = require(join(homedir(), 'design-tools/node_modules/sharp'));
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const out = join(root, 'admin-app', 'build');
mkdirSync(out, { recursive: true });

const SIZE = 1024;
const MARK = Math.round(SIZE * 0.74); // the circle mark fills about three quarters of the tile
const mark = await sharp(join(root, 'assets/img/icon-512.png')).resize(MARK, MARK, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
const tile = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><rect width="${SIZE}" height="${SIZE}" rx="${Math.round(SIZE * 0.225)}" fill="#ffffff"/></svg>`,
);
const icon = await sharp(tile).composite([{ input: mark, gravity: 'centre' }]).png().toBuffer();
writeFileSync(join(out, 'icon.png'), icon);
for (const s of [256, 64]) writeFileSync(join(out, `icon-${s}.png`), await sharp(icon).resize(s, s).png().toBuffer());

// icon.ico with several sizes: ffmpeg builds it from separate PNGs
const sizes = [256, 128, 64, 48, 32, 16];
const tmp = [];
for (const s of sizes) {
  const p = join(out, `.ico-${s}.png`);
  writeFileSync(p, await sharp(icon).resize(s, s).png().toBuffer());
  tmp.push(p);
}
const args = ['-y', '-loglevel', 'error', ...tmp.flatMap((p) => ['-i', p]), ...tmp.flatMap((_, i) => ['-map', String(i)]), join(out, 'icon.ico')];
execFileSync('ffmpeg', args);
for (const p of tmp) execFileSync('rm', ['-f', p]);
console.log('wrote', readFileSync(join(out, 'icon.png')).length, 'bytes icon.png in', out);
