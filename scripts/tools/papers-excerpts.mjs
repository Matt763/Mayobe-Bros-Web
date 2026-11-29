#!/usr/bin/env node
// Rewrites the `excerpt:` line of every necta-<exam>-past-papers-<year> post from content/papers-manifest.json (v2), with the same words the build
// uses (yearPostMeta in scripts/lib/papers-pages.mjs), so the front matter never says "with solutions" or counts papers that are not published.
// The build computes the excerpt itself for these posts; this keeps the files honest for people who read them.
//   node scripts/tools/papers-excerpts.mjs [--dry]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { yearPostMeta } from '../lib/papers-pages.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/papers-manifest.json'), 'utf8'));
if (manifest.v !== 2) { console.error('content/papers-manifest.json is not format v2 (run scripts/papers-manifest.mjs)'); process.exit(1); }
const dry = process.argv.includes('--dry');
const dir = path.join(ROOT, 'content/posts');
let changed = 0, same = 0, skipped = 0;
for (const f of fs.readdirSync(dir)) {
  const m = /^necta-([a-z]+)-past-papers-(\d{4})\.md$/.exec(f);
  if (!m) continue;
  const entry = manifest.years[`${m[1]}-${m[2]}`];
  if (!entry) { skipped++; continue; }
  const flat = entry.subjects.flatMap((s) => s.papers);
  const meta = yearPostMeta(m[1], Number(m[2]), { subjects: entry.subjects, papers: flat.length, nSubjects: entry.subjects.length });
  const file = path.join(dir, f);
  const text = fs.readFileSync(file, 'utf8');
  const next = text.replace(/^excerpt:.*$/m, `excerpt: ${meta.excerpt}`);
  if (next === text) { same++; continue; }
  changed++;
  if (!dry) fs.writeFileSync(file, next);
}
console.log(`${changed} excerpt${changed === 1 ? '' : 's'} ${dry ? 'would change' : 'rewritten'}, ${same} already right, ${skipped} posts have no retyped paper yet (left alone)`);
