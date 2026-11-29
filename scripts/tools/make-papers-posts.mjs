#!/usr/bin/env node
// Makes the "Examination Past Papers" posts (front matter only, `app: papers`) and one unique luxe cover for every exam + year that is in
// content/papers-manifest.json (made by scripts/papers-manifest.mjs).
//   node scripts/tools/make-papers-posts.mjs [csee acsee psle ftna gatce dsee dtee] [--dry] [--force-covers]
// Needs: headless Chromium (CHROME_BIN or ~/.cache/ms-playwright), cwebp, and
//   python3 -m http.server 8011 --bind 127.0.0.1 --directory scripts/tools     running.
// Cover: scripts/tools/papers-post-art.html. Palette, layout, pattern and the five objects are chosen from the exam and the year so that no two
// covers are the same and neighbouring years never look alike; the alt text is written from what was actually drawn.
// Never overwrites an existing post. Covers are redrawn only when missing (or with --force-covers). The post body stays empty: the page is the app.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const argv = process.argv.slice(2);
const dry = argv.includes('--dry'), force = argv.includes('--force-covers');
const only = argv.filter((a) => !a.startsWith('--'));
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/papers-manifest.json'), 'utf8'));

const EXAMS = {
  csee: { abbr: 'CSEE', who: 'Form Four (CSEE)', off: 0, pool: ['pencil', 'ruler', 'calc', 'flask', 'compass', 'watch', 'lens', 'globe', 'books', 'pen', 'stamp', 'cap', 'eraser', 'clip', 'square'] },
  acsee: { abbr: 'ACSEE', who: 'Form Six (ACSEE)', off: 4, pool: ['pencil', 'calc', 'atom', 'flask', 'books', 'lens', 'watch', 'cap', 'pen', 'globe', 'stamp', 'ruler', 'compass', 'clip'] },
  psle: { abbr: 'PSLE', who: 'Standard Seven (PSLE)', off: 9, pool: ['pencil', 'ruler', 'eraser', 'abacus', 'watch', 'books', 'clip', 'lens', 'globe', 'cap', 'stamp', 'pen'] },
  ftna: { abbr: 'FTNA', who: 'Form Two (FTNA)', off: 2, pool: ['pencil', 'ruler', 'calc', 'compass', 'square', 'watch', 'lens', 'books', 'globe', 'pen', 'eraser', 'clip', 'stamp'] },
  qt: { abbr: 'QT', who: 'Qualifying Test (QT, private candidates)', off: 5, pool: ['pencil', 'stamp', 'books', 'pen', 'clip', 'watch', 'lens', 'ruler', 'cap', 'globe', 'eraser', 'compass'] },
  // Teachers Education: all three live in one section ("teachers-education") and one search group
  gatce: { abbr: 'GATCE', who: 'Teachers Education (GATCE)', section: 'teachers-education', off: 6, pool: ['books', 'cap', 'pen', 'pencil', 'globe', 'stamp', 'clip', 'watch', 'lens', 'ruler', 'eraser', 'compass'] },
  dsee: { abbr: 'DSEE', who: 'Teachers Education (DSEE)', section: 'teachers-education', off: 11, pool: ['cap', 'books', 'lens', 'pen', 'atom', 'flask', 'globe', 'stamp', 'pencil', 'watch', 'clip', 'ruler'] },
  dtee: { abbr: 'DTEE', who: 'Teachers Education (DTEE)', section: 'teachers-education', off: 7, pool: ['ruler', 'compass', 'square', 'calc', 'lens', 'watch', 'pencil', 'pen', 'clip', 'stamp', 'eraser', 'books'] },
};
const PALETTES = {
  'midnight-champagne': ['Deep midnight-blue', 'champagne-gold'], 'emerald-brass': ['Deep emerald-green', 'brass-gold'], 'burgundy-rose-gold': ['Deep burgundy', 'rose-gold'],
  'ink-platinum': ['Deep ink-blue', 'platinum'], 'onyx-copper': ['Near-black', 'copper'], 'teal-pearl': ['Deep teal', 'pearl-gold'], 'aubergine-gold': ['Deep aubergine-purple', 'gold'],
  'sapphire-silver': ['Deep sapphire-blue', 'silver'], 'olive-bronze': ['Dark olive-green', 'bronze'], 'sienna-sand': ['Deep sienna-brown', 'sand-gold'],
  'graphite-gold': ['Graphite-grey', 'gold'], 'indigo-amber': ['Deep indigo', 'amber-gold'], 'mulberry-silver': ['Deep mulberry', 'silver'],
};
const LAYOUTS = {
  left: 'the words on the left and the objects lying on the right',
  right: 'the objects lying on the left and the words on the right',
  centre: 'the words centred at the top and the objects lying along the bottom edge',
  diagonal: 'the words at the lower left and the objects spread out from the upper right',
  frame: 'a thin double gold frame around the words at the left and the objects at the right',
  stage: 'a very large answer sheet at the right with the words at the left',
};
const OBJ = {
  paper: 'an answer sheet with rows of bubbles and a red tick', pencil: 'a pencil', ruler: 'a brass ruler', calc: 'a calculator showing the year', watch: 'a stopwatch',
  lens: 'a magnifying glass', cap: 'a graduation cap', books: 'a stack of books', pen: 'a fountain pen', flask: 'a glass flask', atom: 'an atom model', abacus: 'an abacus',
  globe: 'a globe', compass: 'a drawing compass', square: 'a set square', clip: 'a paper clip', eraser: 'an eraser', stamp: 'a rubber stamp',
};
const PAL = Object.keys(PALETTES), LAY = Object.keys(LAYOUTS), PAT = ['rosette', 'pinstripe', 'dots', 'arcs', 'chevrons'];
const listOf = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}`);

function chrome() {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  const base = path.join(os.homedir(), '.cache/ms-playwright');
  for (const d of fs.existsSync(base) ? fs.readdirSync(base) : []) {
    const f = path.join(base, d, 'chrome-linux64/chrome');
    if (d.startsWith('chromium-') && fs.existsSync(f)) return f;
  }
  throw new Error('No Chromium found; set CHROME_BIN');
}
// 2025 is dated 2026-10-02 and each earlier year one day earlier, so the lists show the newest year first. They are deliberately NOT the newest posts of the site:
// the home page and the feed would fill with them, and the newsletter emails every post dated within the last 7 days.
function dateFor(year) { const d = new Date(Date.UTC(2026, 9, 2)); d.setUTCDate(d.getUTCDate() - Math.max(0, 2025 - year)); return d.toISOString().slice(0, 10); }
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;

const seen = new Map();
const rows = [];
for (const exam of Object.keys(EXAMS)) {
  if (only.length && !only.includes(exam)) continue;
  const ex = EXAMS[exam];
  const years = Object.keys(manifest).filter((k) => k.startsWith(`${exam}-`)).map((k) => Number(k.split('-')[1])).sort((a, b) => a - b);
  years.forEach((year, i) => {
    const palette = PAL[(ex.off * 3 + i * 5) % PAL.length], layout = LAY[(ex.off + i) % LAY.length], pattern = PAT[(ex.off + i * 2) % PAT.length];
    const n = ex.pool.length, start = (i * 3 + ex.off) % n, extra = [];
    const gcd = (a, b) => (b ? gcd(b, a % b) : a), step = [5, 7, 3, 11, 13, 1].find((s) => gcd(s, n) === 1); // a step that visits every object before repeating
    for (let k = 0; extra.length < 4; k++) { const o = ex.pool[(start + k * step) % n]; if (!extra.includes(o)) extra.push(o); }
    const objs = exam === 'psle' && i % 2 === 1 ? ['abacus', 'paper', ...extra.filter((o) => o !== 'abacus')].slice(0, 5) : ['paper', ...extra];
    const sig = `${palette}|${layout}|${pattern}|${objs.join(',')}`;
    if (seen.has(sig)) throw new Error(`two covers would look the same: ${exam}-${year} and ${seen.get(sig)}`);
    seen.set(sig, `${exam}-${year}`);
    rows.push({ exam, year, palette, layout, pattern, objs });
  });
}

let made = 0;
for (const r of rows) {
  const slug = `necta-${r.exam}-past-papers-${r.year}`;
  const file = path.join(ROOT, 'content/posts', `${slug}.md`);
  const cover = path.join(ROOT, 'assets/posts', `${slug}.webp`);
  const m = manifest[`${r.exam}-${r.year}`];
  const items = m.subjects.flatMap((s) => s[1]);
  const papers = items.filter((x) => x[1]).length, sols = items.filter((x) => x[3]).length, subjects = m.subjects.length;
  if (dry) { console.log(`${slug}  ${r.palette} / ${r.layout} / ${r.pattern} / ${r.objs.join(',')}`); continue; }
  if (!fs.existsSync(cover) || force) {
    const png = path.join(os.tmpdir(), `${slug}.png`);
    const url = `http://127.0.0.1:8011/papers-post-art.html?scene=${r.exam}-${r.year}&palette=${r.palette}&layout=${r.layout}&objs=${r.objs.join(',')}&pattern=${r.pattern}`;
    execFileSync(chrome(), ['--headless', '--no-sandbox', '--hide-scrollbars', `--screenshot=${png}`, '--window-size=1400,788', '--virtual-time-budget=4000', url], { stdio: 'ignore' });
    let q = 90;
    for (;;) { // keep every cover under 250 KB
      execFileSync('cwebp', ['-q', String(q), '-m', '6', '-sharp_yuv', '-quiet', png, '-o', cover]);
      if (fs.statSync(cover).size <= 250 * 1024 || q <= 60) break;
      q -= 6;
    }
    fs.unlinkSync(png);
  }
  if (fs.existsSync(file)) { console.log(`kept ${slug} (post exists)`); continue; }
  const [base, metal] = PALETTES[r.palette];
  const alt = `${base} cover with ${metal} lettering: ${LAYOUTS[r.layout]}; ${listOf(r.objs.map((o) => OBJ[o]))} on a patterned background. NECTA ${ex(r)} Past Papers ${r.year}`;
  const front = `---
title: NECTA ${EXAMS[r.exam].abbr} PAST PAPERS ${r.year} | MAYOBE BROS
date: ${dateFor(r.year)}
author: Mclean Mbaga
category: educational
label: examination-past-papers
section: [${EXAMS[r.exam].section || r.exam}]
app: papers
excerpt: ${EXAMS[r.exam].who} past papers for ${r.year}: ${plural(papers, 'paper', 'papers')} in ${plural(subjects, 'subject', 'subjects')}${sols ? `, ${sols} with solutions` : ''}, to read online.
image: assets/posts/${slug}.webp
imageAlt: ${alt}
imageCredit: Cover drawn by Mayobe Bros.
tags: [necta, ${r.exam}, past papers]
---
`;
  fs.writeFileSync(file, front);
  made++;
  console.log(`made ${slug}  ${r.palette} / ${r.layout} / ${r.pattern}`);
}
function ex(r) { return EXAMS[r.exam].abbr; }
if (!dry) console.log(`${made} posts written, ${rows.length} exam years in the plan`);
