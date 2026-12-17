// Makes the admin app's icon from the site's circle logo mark: the logo centred on a white circular plate
// (so the white gap inside the logo reads on dark and light launchers), about 10 percent safe margin, no text.
// Usage: node scripts/tools/make-admin-icon.mjs   (needs sharp from ~/design-tools and ffmpeg)
// Writes admin-app/build/icon.png (1024 master), icon-256.png, icon-64.png, icon.ico (16 to 256 in one file)
// and admin-app/build/icons/<N>x<N>.png for the Linux hicolor set (16 to 512; electron-builder `linux.icon: build/icons`).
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
const dir = join(out, 'icons');
mkdirSync(dir, { recursive: true });

const SIZE = 1024;
const PLATE = Math.round(SIZE * 0.94); // the white circular plate (3 percent of room round it for the launcher's shadow)
const MARK = Math.round(SIZE * 0.72); // the logo: 10 percent clear space inside the plate on every side
const mark = await sharp(join(root, 'assets/img/icon-512.png'))
  .resize(MARK, MARK, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toBuffer();
const plate = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}"><circle cx="${SIZE / 2}" cy="${SIZE / 2}" r="${PLATE / 2}" fill="#ffffff"/></svg>`,
);
const icon = await sharp(plate).composite([{ input: mark, gravity: 'centre' }]).png().toBuffer();
writeFileSync(join(out, 'icon.png'), icon);
for (const s of [256, 64]) writeFileSync(join(out, `icon-${s}.png`), await sharp(icon).resize(s, s).png().toBuffer());
for (const s of [16, 24, 32, 48, 64, 96, 128, 192, 256, 512, 1024]) {
  writeFileSync(join(dir, `${s}x${s}.png`), await sharp(icon).resize(s, s, { kernel: 'lanczos3' }).png({ compressionLevel: 9 }).toBuffer());
}

// icon.ico with several sizes: ffmpeg builds it from separate PNGs
const sizes = [256, 128, 64, 48, 32, 24, 16];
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
