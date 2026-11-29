#!/usr/bin/env node
// Makes seven post covers that used to share a picture with another post (image audit 2026-11-29), from scripts/tools/cover-ex2-art.html.
// Writes 1400 x 788 WebP files (each under 250 KB) into assets/posts/. Nothing is downloaded or sent anywhere.
//   node scripts/tools/make-cover-ex2.mjs                  all seven
//   node scripts/tools/make-cover-ex2.mjs confirm roll      only these
//   --png-only   write PNG previews to ~/.cache/mb-cover-preview/ and no WebP
//   --qa         also write ~/.cache/mb-cover-preview/qa-ex2-<scene>.png (same picture with the text hidden: the contrast check measures the backdrop on it)
// The one real photograph (shop) is kept untouched in scripts/tools/data/cover-ex2/ (never in assets/); its credit is in the post's front matter.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, renderPng } from '../lib/share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ART = path.join(ROOT, 'scripts', 'tools', 'cover-ex2-art.html');
const PREVIEW = path.join(os.homedir(), '.cache', 'mb-cover-preview');
const PLAN = {
  confirm: { out: 'how-to-confirm-university-admission-tcu-multiple-selection.webp' },
  guidebook: { out: 'how-to-read-tcu-admission-guidebook.webp' },
  points: { out: 'how-to-read-tcu-programme-entry-requirements.webp' },
  cv: { out: 'using-ai-for-cv-and-job-application-emails.webp' },
  suite: { out: 'libreoffice-free-alternative-to-word-and-excel.webp' },
  shop: { out: 'claim-google-business-profile-small-shop.webp', photo: 'data/cover-ex2/shop-zanzibar.webp' },
  roll: { out: 'cover-foldable-phone-2.webp' },
};
const args = process.argv.slice(2);
const pngOnly = args.includes('--png-only');
const qa = args.includes('--qa');
const want = args.filter((a) => !a.startsWith('--'));
const scenes = want.length ? want : Object.keys(PLAN);
for (const s of scenes) if (!PLAN[s]) { console.error(`unknown scene: ${s}`); process.exit(2); }

const chrome = findChrome();
if (!chrome) { console.error('no Chromium found (set CHROME_BIN)'); process.exit(1); }
fs.mkdirSync(PREVIEW, { recursive: true });

for (const scene of scenes) {
  const { out, photo } = PLAN[scene];
  const url = (extra) => pathToFileURL(ART).href + '?' + new URLSearchParams({ scene, ...(photo ? { photo } : {}), ...extra }).toString();
  const png = path.join(PREVIEW, `ex2-${scene}.png`);
  renderPng({ chrome, url: url({}), w: 1400, h: 788, png });
  if (qa) renderPng({ chrome, url: url({ qa: '1' }), w: 1400, h: 788, png: path.join(PREVIEW, `qa-ex2-${scene}.png`) });
  if (pngOnly) { console.log(`${scene}: preview ${png}`); continue; }
  const dest = path.join(ROOT, 'assets', 'posts', out);
  let quality = 84;
  for (; quality >= 52; quality -= 6) {
    execFileSync('cwebp', ['-quiet', '-q', String(quality), '-m', '6', png, '-o', dest], { stdio: 'pipe' });
    if (fs.statSync(dest).size <= 240 * 1024) break;
  }
  console.log(`${scene}: ${path.relative(ROOT, dest)} 1400x788 (${Math.round(fs.statSync(dest).size / 1024)} KB, quality ${quality})`);
}
