#!/usr/bin/env node
// Writes <site>/dist/registry.json: { "<hash16>": "/past-papers/<exam>/<subject>/<year>/" } for every published paper and solution, read from content/papers-manifest.json (v2).
// The PDF host (papers-worker/) reads it to name downloads and to send the `Link: <page>; rel="canonical"` header of each PDF. Upload it LAST
// (scripts/tools/r2-upload-papers.mjs does). <site> = PAPERS_SITE, else ~/papers-site.
//   node scripts/tools/papers-registry.mjs [--dry]
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = process.env.PAPERS_SITE || path.join(os.homedir(), 'papers-site');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'content/papers-manifest.json'), 'utf8'));
if (manifest.v !== 2) { console.error('content/papers-manifest.json is not format v2'); process.exit(1); }
const reg = {};
for (const [key, entry] of Object.entries(manifest.years)) {
  const [exam, year] = key.split('-');
  for (const s of entry.subjects) for (const p of s.papers) for (const d of [p.file && p, p.sol].filter(Boolean)) { // the paper, its solution, or both: one page
    if (!/^[0-9a-f]{16}$/.test(d.file)) throw new Error(`bad file id ${d.file}`);
    if (reg[d.file]) throw new Error(`two documents share the file ${d.file}: ${d.id}`);
    reg[d.file] = `/past-papers/${exam}/${s.slug}/${year}/`;
  }
}
const dist = [path.join(SITE, 'dist'), SITE].find((d) => fs.existsSync(path.join(d, 'pdf'))) || path.join(SITE, 'dist');
const missing = Object.keys(reg).filter((h) => !fs.existsSync(path.join(dist, 'pdf', `${h}.pdf`)));
console.log(`${Object.keys(reg).length} files in the registry${missing.length ? `, ${missing.length} without a file in ${dist}/pdf (first: ${missing[0]})` : ''}`);
if (process.argv.includes('--dry')) process.exit(0);
const out = path.join(dist, 'registry.json');
fs.writeFileSync(out, `${JSON.stringify(reg, null, 0)}\n`);
console.log(`wrote ${out} (${Math.round(fs.statSync(out).size / 1024)} KB)`);
