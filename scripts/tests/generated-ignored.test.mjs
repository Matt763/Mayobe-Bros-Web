import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// The generated site (pages, sitemaps, search index) is built by GitHub Actions and never committed; every source
// file is. This keeps the ignore rules and the build's own list of files in step.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ignored = (p) => spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: ROOT }).status === 0;

test('gitignore: every file the build writes is ignored', () => {
  const manifestPath = path.join(ROOT, '.build-manifest.json');
  if (!existsSync(manifestPath)) return; // a clean checkout has not built yet; CI builds first
  const files = JSON.parse(readFileSync(manifestPath, 'utf8')).files;
  assert.ok(files.length > 100, 'the manifest lists the built files');
  const missed = files.filter((p) => !ignored(p));
  assert.deepEqual(missed, [], 'built files that git would still track');
});

test('gitignore: no source or kept file is ignored', () => {
  const first = (dir, ext) => execFileSync('git', ['ls-files', '-z', '--', dir], { cwd: ROOT, encoding: 'utf8' })
    .split('\0').filter((p) => p.endsWith(ext))[0];
  const kept = [
    first('content/posts', '.md'), 'scripts/build.mjs', 'css/style.css', 'js/site.js', 'site.config.json',
    first('assets/posts', '.webp'), first('assets/share', '.jpg'), '.share-cards.json', '.email-images.json',
    'content/stats-rate.json', 'content/papers-manifest.json', 'content/categories.json', '.github/workflows/deploy.yml',
    'admin-app/package.json', 'cms-worker/src/index.js', 'CLAUDE.md',
  ].filter(Boolean);
  assert.ok(kept.length >= 14, 'the sample files exist');
  for (const p of kept) assert.equal(ignored(p), false, `${p} must stay in git`);
});

test('gitignore: the list of tracked files holds no built file', () => {
  const manifestPath = path.join(ROOT, '.build-manifest.json');
  if (!existsSync(manifestPath)) return;
  const built = new Set(JSON.parse(readFileSync(manifestPath, 'utf8')).files);
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.deepEqual(tracked.filter((p) => built.has(p)), [], 'built files still tracked: run git rm -r --cached on them');
});
