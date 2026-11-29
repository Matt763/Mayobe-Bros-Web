#!/usr/bin/env node
// Makes the pictures of the A-Level combination guides from the real, openly licensed photographs kept untouched in
// scripts/tools/data/combo-photos/ (<code>.webp = the cover photograph, <code>-2.webp and <code>-3.webp = the photographs inside the text),
// with the designs of scripts/tools/combo-cover-art.html (see that file for what each one is for). Writes into assets/posts/:
//   jobs-for-<code>-combination.webp        cover, 1400 x 788   (cards, search, link previews, e-mail, and the first picture in the article)
//   jobs-for-<code>-combination-hero.webp   hero, 1800 x 900    (behind the article's title: `heroImage:` in the front matter; no text on it)
//   jobs-for-<code>-combination-2.webp / -3.webp   inline pictures with a small label, in the photograph's own shape
// Each stays under 250 KB. Nothing is downloaded or sent anywhere.
//   node scripts/tools/make-combo-covers.mjs               every guide, every picture
//   node scripts/tools/make-combo-covers.mjs pcm hgl        only these guides
//   --png-only   write PNG previews to ~/.cache/mb-cover-preview/ and no WebP
//   --qa         also write ~/.cache/mb-cover-preview/qa-<name>.png (same picture with the text hidden): the contrast check
//                (~/design-tools/contrast-qa.cjs, uses sharp) measures the real backdrop behind the text on these
// To add a guide: add its letters to GUIDES in the HTML template, save its photographs in data/combo-photos/, add it to PLAN, make the post
// (image: the cover, heroImage: the hero, an inline picture with a credit line under it), run this.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { findChrome, renderPng } from '../lib/share.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ART = path.join(ROOT, 'scripts', 'tools', 'combo-cover-art.html');
const PHOTOS = path.join(ROOT, 'scripts', 'tools', 'data', 'combo-photos');
const PREVIEW = path.join(os.homedir(), '.cache', 'mb-cover-preview');
// fy/fx: where the photograph is centred (0 to 100). hero: { z, fx, fy } zoom the photograph around that point so the subject sits on the
// title side (left) and the rings on the right stay clear. inline: the label says what the picture shows (honest, short, 2 to 4 words).
const PLAN = {
  // PCM is the engineering combination: a blueprint grid and a gold "Engineering route" tag under the badge (the post says most engineering
  // degrees are built around Physics and Advanced Mathematics); cover = railway photograph, lab photograph inside the text
  pcm: { fy: 50, theme: { tag: 'Engineering route', grid: '1' }, inline: { 2: 'Engineering at work', 3: 'Laboratory practice' } },
  // PGM leads to mining engineering (UDOM accepts Geography in place of Chemistry) and aircraft maintenance engineering (NIT, KIST), besides surveying and mapping
  pgm: { fy: 50, theme: { tag: 'Mining and aircraft engineering', grid: '1' }, inline: { 2: 'Aircraft maintenance', 3: 'Surveying in practice' } },
  cbg: { fy: 40, inline: { 2: 'Agriculture and animal science', 3: 'Environment and conservation' } },
  cbn: { fy: 40, inline: { 2: 'Food and nutrition' } },
  egm: { fy: 50, inline: { 2: 'Markets and trade' } },
  eca: { fy: 50, inline: { 2: 'Trade and small business' } },
  hgl: { fy: 50, inline: { 2: 'Study at university' } },
  hkl: { fy: 40, inline: {} },
  hgk: { fy: 50, inline: { 2: 'Heritage and history' } },
  hge: { fy: 50, inline: { 2: 'Tourism and heritage' } },
};
const args = process.argv.slice(2);
const pngOnly = args.includes('--png-only');
const qa = args.includes('--qa');
const want = args.filter((a) => !a.startsWith('--'));
const codes = want.length ? want : Object.keys(PLAN);
for (const c of codes) if (!PLAN[c]) { console.error(`unknown guide: ${c}`); process.exit(2); }

const chrome = findChrome();
if (!chrome) { console.error('no Chromium found (set CHROME_BIN)'); process.exit(1); }
fs.mkdirSync(PREVIEW, { recursive: true });

function sizeOf(file) {
  const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', file], { encoding: 'utf8' }).trim().split(',').map(Number);
  return { w, h };
}
function make({ name, params, w, h, out }) {
  const url = (extra) => pathToFileURL(ART).href + '?' + new URLSearchParams({ ...params, ...extra }).toString();
  const png = path.join(PREVIEW, `${name}.png`);
  renderPng({ chrome, url: url({}), w, h, png });
  if (qa) renderPng({ chrome, url: url({ qa: '1' }), w, h, png: path.join(PREVIEW, `qa-${name}.png`) });
  if (pngOnly) { console.log(`${name}: preview ${png}`); return; }
  let quality = 84;
  for (; quality >= 52; quality -= 6) {
    execFileSync('cwebp', ['-quiet', '-q', String(quality), '-m', '6', png, '-o', out], { stdio: 'pipe' });
    if (fs.statSync(out).size <= 240 * 1024) break;
  }
  console.log(`${name}: ${path.relative(ROOT, out)} ${w}x${h} (${Math.round(fs.statSync(out).size / 1024)} KB, quality ${quality})`);
}

for (const code of codes) {
  const plan = PLAN[code];
  const photo = path.join(PHOTOS, `${code}.webp`);
  if (!fs.existsSync(photo)) { console.error(`${code}: missing ${photo}`); process.exit(1); }
  const rel = (f) => path.relative(path.dirname(ART), f);
  const base = (suffix) => path.join(ROOT, 'assets', 'posts', `jobs-for-${code}-combination${suffix}.webp`);
  make({ name: `combo-${code}`, params: { mode: 'cover', code, photo: rel(photo), fy: plan.fy, ...(plan.theme || {}) }, w: 1400, h: 788, out: base('') });
  const hp = { fy: plan.fy, ...(plan.hero || {}), ...(plan.theme?.grid ? { grid: plan.theme.grid } : {}) };
  make({ name: `combo-${code}-hero`, params: { mode: 'hero', code, photo: rel(photo), ...Object.fromEntries(Object.entries(hp).map(([k, v]) => [k, String(v)])) }, w: 1800, h: 900, out: base('-hero') });
  for (const [n, label] of Object.entries(plan.inline)) {
    const p = path.join(PHOTOS, `${code}-${n}.webp`);
    if (!fs.existsSync(p)) { console.error(`${code}: missing ${p}`); process.exit(1); }
    const { w, h } = sizeOf(p);
    make({ name: `combo-${code}-${n}`, params: { mode: 'inline', code, photo: rel(p), label, w, h }, w, h, out: base(`-${n}`) });
  }
}
