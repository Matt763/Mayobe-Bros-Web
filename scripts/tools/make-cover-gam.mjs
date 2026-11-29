#!/usr/bin/env node
// Draws nine covers with scripts/tools/cover-gam-art.html (headless Chromium) and writes assets/posts/<slug>.webp
// (1400 x 788, under 250 KB). Everything is drawn in code: no photograph, no game artwork, no logo, no crest, no real person.
//   node scripts/tools/make-cover-gam.mjs                 every scene
//   node scripts/tools/make-cover-gam.mjs <slug> [<slug>]  only these
//   --png-only   leave the PNG previews in ~/.cache/mb-cover-preview/ and write no WebP
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, renderPng } from '../lib/share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ART = path.join(ROOT, 'scripts', 'tools', 'cover-gam-art.html');
const PREVIEW = path.join(os.homedir(), '.cache', 'mb-cover-preview');
const SLUGS = [
  'gta-3-worth-playing-today',
  'gta-vice-city-worth-playing-today',
  'gta-4-worth-playing-today',
  'gta-5-worth-playing-today',
  'fifa-17-worth-playing-today',
  'fifa-club-world-cup-history-winners-and-format',
  'nelson-mandela-quotes-what-he-really-said',
  'remove-photo-background-free-tools',
  'windows-pc-wifi-hotspot-how-to',
];
const args = process.argv.slice(2);
const pngOnly = args.includes('--png-only');
const want = args.filter((a) => !a.startsWith('--'));
const slugs = want.length ? want : SLUGS;
for (const s of slugs) if (!SLUGS.includes(s)) { console.error(`unknown scene: ${s}`); process.exit(2); }

const chrome = findChrome();
if (!chrome) { console.error('no Chromium found (set CHROME_BIN)'); process.exit(1); }
fs.mkdirSync(PREVIEW, { recursive: true });
for (const slug of slugs) {
  const png = path.join(PREVIEW, `gam-${slug}.png`);
  const url = pathToFileURL(ART).href + `?scene=${encodeURIComponent(slug)}`;
  renderPng({ chrome, url, w: 1400, h: 788, png });
  if (pngOnly) { console.log(`${slug}: preview ${png}`); continue; }
  const out = path.join(ROOT, 'assets', 'posts', `${slug}.webp`);
  let q = 84;
  for (; q >= 52; q -= 6) {
    execFileSync('cwebp', ['-quiet', '-q', String(q), '-m', '6', png, '-o', out], { stdio: 'pipe' });
    if (fs.statSync(out).size <= 240 * 1024) break;
  }
  console.log(`${slug}: ${out} (${Math.round(fs.statSync(out).size / 1024)} KB, quality ${q})`);
}
