// The pictures and the font of the admin app's download page (cms-worker/src/app-share.js), written as one module the Worker carries:
//   blender -b -P scripts/tools/get-app/laptop.py -- scripts/tools/get-app/screen.webp /tmp/laptop.png 2000 220
//   node scripts/tools/get-app/make.mjs /tmp/laptop.png [preview.png]
// screen.webp: the publisher's Dashboard photographed from the app on its test server (demo names and figures, nobody's real numbers).
// zen-dots.woff2: Zen Dots (The Dots Project Authors), SIL Open Font License 1.1 (OFL.txt), the Latin letters.
// preview.png: the page itself at 1200 x 630, the picture WhatsApp and Telegram show under the link.
// Every name carries the hash of its content, so a browser may keep it for good. `sharp` comes from ~/design-tools (the site has no packages).
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(HERE, '../../../cms-worker/src/app-share-files.js');
const sharp = createRequire(path.join(process.env.HOME, 'design-tools/package.json'))('sharp');
const [render, preview] = process.argv.slice(2);
if (!render) throw new Error('usage: make.mjs <laptop.png> [preview.png]');

const files = {};
const add = (key, ext, body) => { files[key] = { name: `${key}.${createHash('sha256').update(body).digest('hex').slice(0, 8)}.${ext}`, body }; };

const laptop = sharp(render);
const { width, height } = await laptop.metadata();
for (const w of [1600, 1000, 640]) add(`laptop-${w}`, 'avif', await sharp(render).resize(w).avif({ quality: 58, effort: 7 }).toBuffer());
add('laptop', 'webp', await sharp(render).resize(1000).webp({ quality: 80, alphaQuality: 90, effort: 6 }).toBuffer()); // browsers without AVIF
// the shadow is the laptop's own outline, blurred: a separate small picture, so it can breathe while the laptop floats
const SW = 360;
const pad = 60;
const padded = await sharp(render).resize(SW).ensureAlpha().extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
const outline = await sharp(padded).extractChannel('alpha').png().toBuffer();
const mask = await sharp(outline).blur(17).raw().toBuffer({ resolveWithObject: true });
const rgba = Buffer.alloc(mask.info.width * mask.info.height * 4);
for (let i = 0; i < mask.info.width * mask.info.height; i++) { rgba[i * 4] = 9; rgba[i * 4 + 1] = 28; rgba[i * 4 + 2] = 16; rgba[i * 4 + 3] = Math.round(mask.data[i * mask.info.channels] * 0.52); }
add('shadow', 'webp', await sharp(rgba, { raw: { width: mask.info.width, height: mask.info.height, channels: 4 } }).webp({ quality: 60, alphaQuality: 80 }).toBuffer());
add('zen-dots', 'woff2', fs.readFileSync(path.join(HERE, 'zen-dots.woff2')));
if (preview) add('preview', 'jpg', await sharp(preview).resize(1200, 630).jpeg({ quality: 82, mozjpeg: true }).toBuffer());

const types = { avif: 'image/avif', webp: 'image/webp', jpg: 'image/jpeg', woff2: 'font/woff2' };
fs.writeFileSync(OUT, `// Made by scripts/tools/get-app/make.mjs: the pictures and the font of the download page (app-share.js). Do not edit by hand.
export const LAPTOP = { width: ${width}, height: ${height} };
export const FILES = {
${Object.entries(files).map(([k, f]) => `  '${k}': { name: '${f.name}', type: '${types[f.name.split('.').pop()]}', data: '${f.body.toString('base64')}' },`).join('\n')}
};
`);
for (const f of Object.values(files)) console.log(f.name, f.body.length);
console.log('module', fs.statSync(OUT).size);
