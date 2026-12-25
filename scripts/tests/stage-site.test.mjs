// Checks on the deploy staging step: only the served site goes into _site/, never sources or secrets.
//   node --no-warnings --test scripts/tests/stage-site.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isPublic, stageSite } from '../lib/public-files.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

test('isPublic: keeps the served site', () => {
  for (const p of [
    'index.html', 'post/educational/study-tips/x/index.html', 'css/style.css', 'js/site.js',
    'assets/posts/a.webp', 'vendor/plyr/plyr.js', 'data/search.json', 'CNAME', 'ads.txt',
    'robots.txt', 'license.xml', 'favicon.ico', 'yandex_66d6f591f2987283.html',
    'f2e092d4489603c02141ac4e4ae1fe91.txt', 'results-shell.html', 'sitemap.xml',
    '.well-known/security.txt',
  ]) assert.equal(isPublic(p), true, p);
});

test('isPublic: hides sources and secrets', () => {
  for (const p of [
    'content/posts/a.md', 'scripts/build.mjs', 'worker/src/index.js', 'CLAUDE.md', 'package.json',
    '.admin-token', '.github/workflows/deploy.yml', 'admin-app/package.json', 'docs/writing-guide.md',
    'results-data/csee-2025/meta.json', 'cms-worker/src/index.js', 'results-worker/src/index.js',
    'papers-worker/src/index.js', 'node_modules/x/index.js', '.claude/settings.json', '.wrangler/state',
    'README.md', 'DEPLOY.md', 'package-lock.json', '.build-manifest.json', '.share-cards.json',
    '.email-images.json', '.gitattributes', '.gitignore', 'assets/video/home/.hero-video.json',
    'worker/.dev.vars', '.env', '.well-known', 'site.config.json',
  ]) assert.equal(isPublic(p), false, p);
});

test('isPublic: a source folder name deeper in the tree is not a source folder', () => {
  assert.equal(isPublic('assets/content/x.webp'), true);
  assert.equal(isPublic('post/scripts/index.html'), true);
});

test('stageSite: nothing served today is lost', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' }).split('\0').filter(Boolean);
  assert.ok(tracked.length > 1000, 'git ls-files returned the tracked files');
  // Written out by hand (not derived from the rules), so a too-wide rule makes this test fail.
  const expectedFolders = ['content/', 'scripts/', 'worker/', 'results-worker/', 'papers-worker/', 'cms-worker/', 'necta-worker/', 'admin-app/', 'docs/', '.github/', '.superpowers/'];
  const expectedFiles = [
    '.build-manifest.json', '.email-images.json', '.gitattributes', '.gitignore', '.nojekyll', '.share-cards.json',
    'CLAUDE.md', 'DEPLOY.md', 'README.md', 'package.json', 'package-lock.json', 'site.config.json',
    'assets/video/home/.hero-video.json',
  ];
  const expected = (p) => expectedFolders.some((x) => p.startsWith(x)) || expectedFiles.includes(p);
  const lost = tracked.filter((p) => !isPublic(p) && !expected(p));
  assert.deepEqual(lost, [], 'tracked files that would no longer be served');
  // every file named above really is kept out
  for (const p of tracked.filter(expected)) assert.equal(isPublic(p), false, p);
  // the served core is really in the public set
  for (const p of ['index.html', 'robots.txt', 'results-shell.html', 'css/style.css', 'js/site.js', 'sitemap.xml']) {
    if (tracked.includes(p)) assert.equal(isPublic(p), true, p);
  }
});

test('stageSite: writes build.json and copies only public files', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mb-stage-'));
  try {
    const root = path.join(tmp, 'root');
    const files = {
      'index.html': '<p>home</p>', 'css/style.css': 'a{}', 'post/x/index.html': 'x',
      'content/posts/a.md': '# a', 'scripts/build.mjs': '//', 'CLAUDE.md': 'x', '.admin-token': 'secret',
      '.well-known/security.txt': 'Contact: x', 'assets/.hidden.json': '{}', 'results-data/a/b.txt': 'big',
    };
    for (const [p, body] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
      fs.writeFileSync(path.join(root, p), body);
    }
    fs.symlinkSync(path.join(root, 'CLAUDE.md'), path.join(root, 'link.html'));
    const out = path.join(tmp, 'out');
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, 'stale.html'), 'old');
    const res = stageSite(root, out, { commit: 'abc123', builtAt: '2026-12-08T10:00:00.000Z' });
    const got = [];
    (function walk(d, rel) {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        const r = rel ? `${rel}/${e.name}` : e.name;
        if (e.isDirectory()) walk(path.join(d, e.name), r); else got.push(r);
      }
    })(out, '');
    assert.deepEqual(got.sort(), ['.well-known/security.txt', 'build.json', 'css/style.css', 'index.html', 'post/x/index.html']);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(out, 'build.json'), 'utf8')), { commit: 'abc123', builtAt: '2026-12-08T10:00:00.000Z' });
    assert.equal(res.files, 4);
    assert.equal(res.bytes, '<p>home</p>'.length + 'a{}'.length + 'x'.length + 'Contact: x'.length);
    // the output may never be the source tree or hold it
    assert.throws(() => stageSite(root, root, { commit: 'a', builtAt: 'b' }));
    assert.throws(() => stageSite(root, tmp, { commit: 'a', builtAt: 'b' }));
    assert.ok(fs.existsSync(path.join(root, 'index.html')), 'a refused stage deletes nothing');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
