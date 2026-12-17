// Line endings: every checkout (Windows included) must get LF text files, so the build's hashes match.
// Captured NECTA pages under scripts/tests/fixtures/ are kept byte-identical (marked -text), so they are skipped here.
//   node --no-warnings --test scripts/tests/gitattributes.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURES = 'scripts/tests/fixtures/';

test('gitattributes: text files are LF and pictures are binary', () => {
  const file = path.join(ROOT, '.gitattributes');
  assert.ok(fs.existsSync(file), '.gitattributes is missing');
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim());
  assert.ok(lines.includes('* text=auto eol=lf'), 'missing "* text=auto eol=lf"');
  assert.ok(lines.includes('scripts/tests/fixtures/** -text'), 'missing "scripts/tests/fixtures/** -text"');
  for (const pattern of ['*.webp', '*.jpg', '*.jpeg', '*.png', '*.ico', '*.pdf', '*.mp4', '*.webm', '*.woff2', '*.wasm']) {
    assert.ok(lines.includes(`${pattern} binary`), `missing "${pattern} binary"`);
  }
});

test('git ls-files --eol: no tracked text file outside the fixtures is stored with CRLF', () => {
  const out = execFileSync('git', ['ls-files', '--eol'], { cwd: ROOT, encoding: 'utf8' });
  const crlf = out
    .split('\n')
    .filter((line) => /^i\/crlf\b/.test(line))
    .filter((line) => !line.includes(`\t${FIXTURES}`));
  assert.deepEqual(crlf, [], 'tracked files stored with CRLF:\n' + crlf.join('\n'));
});
