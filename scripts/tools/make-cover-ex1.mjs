#!/usr/bin/env node
// Makes eleven post covers that used to be shared (one picture under several titles). Templates: scripts/tools/cover-ex1-<id>.html (drawn in code,
// rendered by headless Chromium like the other cover tools). Three of them start from real, openly licensed photographs kept untouched in
// scripts/tools/data/cover-ex1/ (never in assets/); the design on top (lens, tag, waveform) is added by Mayobe Bros.
//   node scripts/tools/make-cover-ex1.mjs                 every cover
//   node scripts/tools/make-cover-ex1.mjs followers loan  only these
//   --png-only   write PNG previews to ~/.cache/mb-cover-preview/ex1-<id>.png and no WebP
//   --qa         also write ex1-<id>-qa.png (same picture with the text hidden): used to measure the real backdrop behind any text
// Writes assets/posts/<post-slug>.webp (1400 x 788, under 250 KB; the same file name the post already used, so no other post's file is touched).
// Two templates need a file made once by `node scripts/tools/make-cover-ex1-prep.cjs` (sharp from ~/design-tools): data/cover-ex1/job-hook-front.png (the hook cut out of the
// photograph) and data/cover-ex1/tza-dots.js (Tanzania as dots, from tza.json, Natural Earth, public domain). Both are already in data/cover-ex1/.
// Nothing is downloaded or sent anywhere.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, renderPng } from '../lib/share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOLS = path.join(ROOT, 'scripts', 'tools');
const PREVIEW = path.join(os.homedir(), '.cache', 'mb-cover-preview');
// id -> post slug (the cover is assets/posts/<slug>.webp) and the template's query
const PLAN = {
  followers: { slug: 'fake-followers-and-guaranteed-sales-scams' },
  loan: { slug: 'fake-loan-apps-tanzania-how-to-check', photo: 'data/cover-ex1/loan-contract.webp' },
  data: { slug: 'save-mobile-data-when-studying-online' },
  job: { slug: 'fake-job-offers-tanzania-warning-signs-never-pay', photo: 'data/cover-ex1/job-fishhook.webp' },
  pin: { slug: 'protect-whatsapp-account-two-step-verification' },
  chat: { slug: 'what-not-to-paste-into-ai-chatbots' },
  voice: { slug: 'ai-voice-and-video-scams-how-to-check', photo: 'data/cover-ex1/voice-microphone.webp' },
  map: { slug: 'studying-at-the-open-university-of-tanzania' },
  gpa: { slug: 'university-gpa-classification-first-class-pass-tanzania' },
  sheet: { slug: 'excel-formulas-for-beginners-budget-and-marks' },
  storage: { slug: 'phone-storage-full-how-to-free-up-space' },
};
const args = process.argv.slice(2);
const pngOnly = args.includes('--png-only');
const qa = args.includes('--qa');
const want = args.filter((a) => !a.startsWith('--'));
const ids = want.length ? want : Object.keys(PLAN);
for (const id of ids) if (!PLAN[id]) { console.error(`unknown cover: ${id}`); process.exit(2); }
const chrome = findChrome();
if (!chrome) { console.error('no Chromium found (set CHROME_BIN)'); process.exit(1); }
fs.mkdirSync(PREVIEW, { recursive: true });

for (const id of ids) {
  const plan = PLAN[id];
  const html = path.join(TOOLS, `cover-ex1-${id}.html`);
  if (!fs.existsSync(html)) { console.error(`${id}: missing ${html}`); process.exit(1); }
  const url = (extra) => pathToFileURL(html).href + '?' + new URLSearchParams({ ...(plan.photo ? { photo: plan.photo } : {}), ...extra }).toString();
  const png = path.join(PREVIEW, `ex1-${id}.png`);
  renderPng({ chrome, url: url({}), w: 1400, h: 788, png });
  if (qa) renderPng({ chrome, url: url({ qa: '1' }), w: 1400, h: 788, png: path.join(PREVIEW, `ex1-${id}-qa.png`) });
  if (pngOnly) { console.log(`${id}: preview ${png}`); continue; }
  const out = path.join(ROOT, 'assets', 'posts', `${plan.slug}.webp`);
  let quality = 86;
  for (; quality >= 52; quality -= 6) {
    execFileSync('cwebp', ['-quiet', '-q', String(quality), '-m', '6', png, '-o', out], { stdio: 'pipe' });
    if (fs.statSync(out).size <= 240 * 1024) break;
  }
  console.log(`${id}: ${path.relative(ROOT, out)} 1400x788 (${Math.round(fs.statSync(out).size / 1024)} KB, quality ${quality})`);
}
