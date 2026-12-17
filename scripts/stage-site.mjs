// Copies only the public website into a deploy folder (the GitHub Actions workflow uploads that folder).
//   node scripts/stage-site.mjs <outDir>
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { stageSite } from './lib/public-files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIMIT = 950 * 1024 * 1024; // GitHub Pages allows 1 GB

const outDir = process.argv[2];
if (!outDir) {
  console.error('Usage: node scripts/stage-site.mjs <outDir>');
  process.exit(1);
}

let commit = process.env.GITHUB_SHA || '';
if (!commit) {
  try {
    commit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
  } catch {
    commit = 'unknown';
  }
}

const { files, bytes } = stageSite(ROOT, path.resolve(outDir), { commit, builtAt: new Date().toISOString() });
const mb = (bytes / 1024 / 1024).toFixed(1);
console.log(`Staged ${files} files (${mb} MB) in ${outDir}`);
if (bytes > LIMIT) {
  console.error(`Too big for GitHub Pages: ${mb} MB (the limit used here is 950 MB).`);
  process.exit(1);
}
