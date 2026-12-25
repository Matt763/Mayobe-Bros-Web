#!/usr/bin/env node
// Makes the hero pictures drawn by scripts/tools/hero-res-art.html (headless Chromium + cwebp, nothing is sent anywhere):
//   assets/img/heroes/results-<section>.webp   1920 x 1080, WebP, under 250 KB  (ftna sfna dsee dpee dppee dspee dte qt)
//   assets/img/topics/classic-games-{1280,2560,3840}.webp and a-level-subjects-{...}.webp   the pictures of the labels "Classic Games" and
//                                    "A-Level Subjects" (sets, like the photographs)
// The other four Results heroes (csee acsee psle guides) come from scripts/tools/results-hero-art.html and are not touched here.
//   node scripts/tools/hero-res-make.mjs                 every scene
//   node scripts/tools/hero-res-make.mjs ftna qt         only these
//   node scripts/tools/hero-res-make.mjs added:gatce     the picture of a label added in the app (NECTA Results): one drawing, colours by the exam's letters
//   --png-only    write PNG previews to $HERO_PREVIEW (default ~/.cache/mb-hero-preview) and no WebP
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome } from '../lib/share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ART = path.join(ROOT, 'scripts', 'tools', 'hero-res-art.html');
const PREVIEW = process.env.HERO_PREVIEW || path.join(os.homedir(), '.cache', 'mb-hero-preview');
const SECTIONS = ['ftna', 'sfna', 'dsee', 'dpee', 'dppee', 'dspee', 'dte', 'qt'];
const SETS = { classic: 'classic-games', alevel: 'a-level-subjects' }; // scene -> name of the topic set
const BUDGET = 250 * 1024, ADDED_BUDGET = 125 * 1024; // scripts/tests/results-sections.test.mjs refuses a label's picture of 130 KB
const args = process.argv.slice(2);
const pngOnly = args.includes('--png-only');
const want = args.filter((a) => !a.startsWith('--'));
const scenes = want.length ? want : [...SECTIONS, ...Object.keys(SETS)];
const added = (s) => /^added:([a-z]{2,8})$/.exec(s)?.[1];
for (const s of scenes) if (!SECTIONS.includes(s) && !SETS[s] && !added(s)) { console.error(`unknown scene: ${s}`); process.exit(2); }

const chrome = findChrome();
if (!chrome) { console.error('no Chromium found (set CHROME_BIN)'); process.exit(1); }
fs.mkdirSync(PREVIEW, { recursive: true });

function render(scene, scale, png) {
  const url = `${pathToFileURL(ART).href}?scene=${added(scene) ? `added&key=${added(scene)}` : scene}`;
  execFileSync(chrome, ['--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', `--force-device-scale-factor=${scale}`, '--window-size=1920,1080', '--virtual-time-budget=6000', `--screenshot=${png}`, url], { stdio: 'pipe', timeout: 120000 });
  const b = fs.readFileSync(png);
  const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
  if (w !== 1920 * scale || h !== 1080 * scale) throw new Error(`${scene}: picture came out ${w}x${h}`);
}
function webp(png, out, q, width) {
  const a = ['-quiet', '-q', String(q), '-m', '6', '-sharp_yuv'];
  if (width) a.push('-resize', String(width), '0');
  execFileSync('cwebp', [...a, png, '-o', out], { stdio: 'pipe' });
}

for (const scene of scenes) {
  const set = SETS[scene];
  const png = path.join(PREVIEW, `${scene.replace(':', '-')}${set ? '@2x' : ''}.png`);
  render(scene, set ? 2 : 1, png);
  if (pngOnly) { console.log(`${scene}: preview ${png}`); continue; }
  if (!set) {
    const out = path.join(ROOT, 'assets', 'img', 'heroes', `results-${added(scene) || scene}.webp`);
    let q = 84;
    for (; q >= 52; q -= 4) { webp(png, out, q); if (fs.statSync(out).size <= (added(scene) ? ADDED_BUDGET : BUDGET)) break; }
    console.log(`${scene}: ${path.relative(ROOT, out)} (${Math.round(fs.statSync(out).size / 1024)} KB, quality ${q})`);
  } else {
    for (const [w, q] of [[1280, 82], [2560, 78], [3840, 74]]) {
      const out = path.join(ROOT, 'assets', 'img', 'topics', `${set}-${w}.webp`);
      webp(png, out, q, w);
      console.log(`${scene}: ${path.relative(ROOT, out)} (${Math.round(fs.statSync(out).size / 1024)} KB, quality ${q})`);
    }
  }
}
