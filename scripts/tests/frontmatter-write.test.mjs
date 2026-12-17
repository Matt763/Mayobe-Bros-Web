// The front-matter writer (scripts/lib/frontmatter-write.mjs) must write what the build's parser reads back unchanged.
//   node --no-warnings --test scripts/tests/frontmatter-write.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseFrontMatter } from '../lib/frontmatter.mjs';
import { writeFrontMatter, POST_KEY_ORDER } from '../lib/frontmatter-write.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const POSTS = join(ROOT, 'content', 'posts');

const roundTrip = (data, body = 'Body text.\n') => parseFrontMatter(writeFrontMatter(data, body));

test('writeFrontMatter: every existing post survives a round trip', () => {
  const files = readdirSync(POSTS).filter((f) => f.endsWith('.md'));
  assert.ok(files.length > 0);
  for (const f of files) {
    const { data, body } = parseFrontMatter(readFileSync(join(POSTS, f), 'utf8'));
    assert.deepEqual(parseFrontMatter(writeFrontMatter(data, body)), { data, body }, f);
  }
});

test('writeFrontMatter: tricky values', () => {
  const cases = [
    { title: 'Fees: what # changed' },
    { excerpt: ' leading space' },
    { excerpt: 'trailing space ' },
    { title: 'true' },
    { title: 'false' },
    { title: '2026' },
    { tags: ['a, b', 'c'] },
    { title: 'Matokeo ya Kidato cha Nne 🎓' },
    { title: "'quoted'" },
    { title: '"double"' },
    { title: "It's fine" },
    { title: '[not a list]' },
    { title: '# heading-like' },
    { title: 'back\\slash \\n here' },
    { tags: ["it's", 'say "hi"', ' spaced ', 'true', '[x]'] },
  ];
  for (const data of cases) assert.deepEqual(roundTrip(data).data, data, JSON.stringify(data));
  assert.equal(roundTrip({ title: 'x' }, '\n## Heading\n\nText.\n').body, '\n## Heading\n\nText.\n');
});

test('writeFrontMatter: key order, omitted empties, bare booleans and numbers', () => {
  const out = writeFrontMatter(
    { zeta: 'z', draft: false, tags: ['a', 'b'], title: 'T', featured: true, label: '', aliases: [], updated: undefined, imageFocus: 40 },
    'B',
  );
  assert.equal(out, '---\ntitle: T\nimageFocus: 40\ntags: [a, b]\nfeatured: true\ndraft: false\nzeta: z\n---\nB');
  assert.equal(POST_KEY_ORDER[0], 'title');
  assert.equal(POST_KEY_ORDER.at(-1), 'draft');
  assert.equal(POST_KEY_ORDER.length, 25);
});

test('writeFrontMatter: newline in a value throws', () => {
  assert.throws(() => writeFrontMatter({ excerpt: 'one\ntwo' }, ''), { message: 'multi-line values are not supported: excerpt' });
  assert.throws(() => writeFrontMatter({ tags: ['a', 'b\nc'] }, ''), { message: 'multi-line values are not supported: tags' });
});
