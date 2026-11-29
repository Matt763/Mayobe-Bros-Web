#!/usr/bin/env node
// Makes the covers of fifteen educational posts that had no `image:` (they showed the Education category photograph) with the scenes of
// scripts/tools/cover-edu-art.html, drawn in code (one scene each; the UDSM one is a real, openly licensed photograph with a designed element).
// Writes assets/posts/<post-slug>.webp, 1400 x 788, each under 250 KB. Nothing is downloaded or sent anywhere.
//   node scripts/tools/make-cover-edu.mjs                 every cover
//   node scripts/tools/make-cover-edu.mjs physics chemistry   only these scenes (names below)
//   --png-only   write PNG previews to ~/.cache/mb-cover-preview/edu-<scene>.png and no WebP
//   --qa         also write ~/.cache/mb-cover-preview/qa-edu-<scene>.png (same picture with every glyph hidden): the contrast check reads these
// The untouched source photograph of the UDSM cover is in scripts/tools/data/cover-edu/ (never in assets/).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, renderPng } from '../lib/share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ART = path.join(ROOT, 'scripts', 'tools', 'cover-edu-art.html');
const DATA = path.join(ROOT, 'scripts', 'tools', 'data', 'cover-edu');
const PREVIEW = path.join(os.homedir(), '.cache', 'mb-cover-preview');

// scene -> post slug (the file name is the slug) and optional photo
const PLAN = {
  physics: { slug: 'a-level-physics-topics-tanzania' },
  chemistry: { slug: 'a-level-chemistry-topics-tanzania' },
  maths: { slug: 'a-level-advanced-mathematics-topics-tanzania' },
  biology: { slug: 'a-level-biology-topics-tanzania' },
  geography: { slug: 'a-level-geography-topics-tanzania' },
  history: { slug: 'a-level-history-topics-tanzania' },
  kiswahili: { slug: 'a-level-kiswahili-topics-tanzania' },
  english: { slug: 'a-level-english-language-topics-tanzania' },
  general: { slug: 'a-level-general-studies-topics-tanzania' },
  accountancy: { slug: 'a-level-accountancy-topics-tanzania' },
  overview: { slug: 'a-level-tanzania-subjects-combinations-and-syllabus-guide' },
  selection: { slug: 'form-five-selection-tanzania-how-to-check-and-join' },
  udsm: { slug: 'how-to-apply-university-of-dar-es-salaam-udsm', photo: 'udsm-nkrumah-hall.webp' },
  cv: { slug: 'how-to-describe-yourself-cv-interview-tanzania' },
  science: { slug: 'why-study-science-subjects-tanzania' },
};

const args = process.argv.slice(2);
const pngOnly = args.includes('--png-only');
const qa = args.includes('--qa');
const want = args.filter((a) => !a.startsWith('--'));
const scenes = want.length ? want : Object.keys(PLAN);
for (const s of scenes) if (!PLAN[s]) { console.error(`unknown scene: ${s} (known: ${Object.keys(PLAN).join(', ')})`); process.exit(2); }

const chrome = findChrome();
if (!chrome) { console.error('no Chromium found (set CHROME_BIN)'); process.exit(1); }
fs.mkdirSync(PREVIEW, { recursive: true });

for (const scene of scenes) {
  const plan = PLAN[scene];
  const params = { scene };
  if (plan.photo) {
    const p = path.join(DATA, plan.photo);
    if (!fs.existsSync(p)) { console.error(`${scene}: missing photograph ${p}`); process.exit(1); }
    params.photo = path.relative(path.dirname(ART), p);
  }
  const url = (extra) => pathToFileURL(ART).href + '?' + new URLSearchParams({ ...params, ...extra }).toString();
  const png = path.join(PREVIEW, `edu-${scene}.png`);
  renderPng({ chrome, url: url({}), w: 1400, h: 788, png });
  if (qa) renderPng({ chrome, url: url({ qa: '1' }), w: 1400, h: 788, png: path.join(PREVIEW, `qa-edu-${scene}.png`) });
  if (pngOnly) { console.log(`${scene}: preview ${png}`); continue; }
  const out = path.join(ROOT, 'assets', 'posts', `${plan.slug}.webp`);
  let quality = 86;
  for (; quality >= 50; quality -= 6) {
    execFileSync('cwebp', ['-quiet', '-q', String(quality), '-m', '6', png, '-o', out], { stdio: 'pipe' });
    if (fs.statSync(out).size <= 240 * 1024) break;
  }
  console.log(`${scene}: ${path.relative(ROOT, out)} (${Math.round(fs.statSync(out).size / 1024)} KB, quality ${quality})`);
}
