#!/usr/bin/env node
// Draws the five hero pictures of the Examination Past Papers sections (assets/img/heroes/papers-<exam>.webp, 1920 x 1080), one per exam, from the same
// drawing code as the post covers (scripts/tools/papers-post-art.html with ?notext=1: no words, the page's own heading sits on top of the picture).
//   python3 -m http.server 8011 --bind 127.0.0.1 --directory scripts/tools     (running)
//   node scripts/tools/make-papers-heroes.mjs [csee acsee psle ftna teachers-education]
// Needs headless Chromium (CHROME_BIN or ~/.cache/ms-playwright) and cwebp. Everything is drawn in code: no photograph, no logo, no text copied from an exam.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const HEROES = {
  csee: { palette: 'midnight-champagne', layout: 'left', objs: 'paper,pencil,ruler,calc', pattern: 'rosette' },
  acsee: { palette: 'emerald-brass', layout: 'left', objs: 'paper,atom,flask,books', pattern: 'arcs' },
  psle: { palette: 'burgundy-rose-gold', layout: 'left', objs: 'abacus,pencil,eraser,books', pattern: 'dots' },
  ftna: { palette: 'teal-pearl', layout: 'left', objs: 'compass,square,ruler,pencil', pattern: 'chevrons' },
  qt: { palette: 'onyx-copper', layout: 'left', objs: 'paper,stamp,pen,clip', pattern: 'pinstripe' },
  'teachers-education': { scene: 'gatce-2025', palette: 'aubergine-gold', layout: 'left', objs: 'paper,cap,books,pen', pattern: 'pinstripe' },
};
const only = process.argv.slice(2).filter((a) => !a.startsWith('--'));
function chrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const base = path.join(os.homedir(), '.cache/ms-playwright');
  for (const d of fs.existsSync(base) ? fs.readdirSync(base) : []) {
    const f = path.join(base, d, 'chrome-linux64/chrome');
    if (d.startsWith('chromium-') && fs.existsSync(f)) return f;
  }
  throw new Error('No Chromium found; set CHROME_BIN');
}
const tmp = fs.mkdtempSync(path.join(os.homedir(), '.cache', 'papers-hero-'));
for (const [exam, o] of Object.entries(HEROES)) {
  if (only.length && !only.includes(exam)) continue;
  const png = path.join(tmp, `${exam}.png`), out = path.join(ROOT, 'assets/img/heroes', `papers-${exam}.webp`);
  const url = `http://127.0.0.1:8011/papers-post-art.html?scene=${o.scene || `${exam}-2025`}&palette=${o.palette}&layout=${o.layout}&objs=${o.objs}&pattern=${o.pattern}&notext=1`;
  execFileSync(chrome(), ['--headless', '--no-sandbox', '--hide-scrollbars', `--screenshot=${png}`, '--window-size=1400,788', `--force-device-scale-factor=${1920 / 1400}`, '--virtual-time-budget=4000', url], { stdio: 'ignore' });
  execFileSync('cwebp', ['-q', '82', '-m', '6', '-sharp_yuv', '-quiet', png, '-o', out]);
  console.log(`${path.relative(ROOT, out)}  ${Math.round(fs.statSync(out).size / 1024)} KB`);
}
fs.rmSync(tmp, { recursive: true, force: true });
