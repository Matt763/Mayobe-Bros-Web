// The post checks shared by the build and the CMS (scripts/lib/validate.mjs).
//   node --no-warnings --test scripts/tests/validate.test.mjs
import test, { before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkPost, checkAuthor, SLUG_RE, bodyFacts, lintable } from '../lib/validate.mjs';
import { parseFrontMatter } from '../lib/frontmatter.mjs';
import { lintPost } from '../lib/lint.mjs';

const categories = [
  {
    name: 'Education',
    slug: 'educational',
    labels: [
      { name: 'Study tips', slug: 'study-tips' },
      { name: 'Results', slug: 'results', sections: [{ name: 'CSEE', slug: 'csee' }] },
      { name: 'Past papers', slug: 'examination-past-papers', sections: [{ name: 'CSEE', slug: 'csee' }] },
    ],
  },
];
const NOW = Date.parse('2026-12-08T00:00:00Z');

function ctx(over = {}) {
  return {
    file: 'a.md',
    categories,
    seen: new Map(),
    exists: () => true,
    now: NOW,
    papersYears: { 'csee-2019': { subjects: [{ papers: [{ pages: 4 }] }] } },
    resultsDataset: () => null,
    config: { author: 'Mayobe Bros', authors: [], resultsData: { datasets: {} } },
    ...over,
  };
}
const good = { title: 'A title', date: '2026-01-02', category: 'educational', excerpt: 'Short.', image: 'assets/posts/x.webp' };

test('SLUG_RE is exported', () => {
  assert.ok(SLUG_RE.test('a-b-1'));
  assert.ok(!SLUG_RE.test('A_b'));
});

test('checkPost: a good post has no errors and returns its facts', () => {
  const r = checkPost(good, 'Body.', ctx());
  assert.deepEqual(r.errors, []);
  assert.equal(r.slug, 'a');
  assert.equal(r.cat.slug, 'educational');
  assert.equal(r.label, null);
  assert.deepEqual(r.sectionSlugs, []);
  assert.equal(r.date.toISOString(), '2026-01-02T00:00:00.000Z');
  assert.equal(r.updated, null);
});

test('checkPost: missing title, date, category are errors', () => {
  const r = checkPost({}, '', ctx());
  assert.ok(r.errors.includes('missing "title"'));
  assert.ok(r.errors.includes('missing "date" (YYYY-MM-DD)'));
  assert.ok(r.errors.includes('missing "category"'));
});

test('checkPost: unknown label lists the known ones', () => {
  const r = checkPost({ ...good, label: 'x' }, '', ctx());
  assert.ok(r.errors.includes('unknown label "x" in category "educational". Known: study-tips, results, examination-past-papers'), r.errors.join('\n'));
  const one = [{ name: 'Education', slug: 'educational', labels: [{ name: 'Study tips', slug: 'study-tips' }] }];
  const r2 = checkPost({ ...good, label: 'x' }, '', ctx({ categories: one }));
  assert.ok(r2.errors.includes('unknown label "x" in category "educational". Known: study-tips'), r2.errors.join('\n'));
});

test('checkPost: a category without labels does not crash', () => {
  const raw = [{ name: 'Education', slug: 'educational' }];
  const r = checkPost({ ...good, label: 'x' }, '', ctx({ categories: raw }));
  assert.ok(r.errors.includes('unknown label "x" in category "educational". Known: (none)'), r.errors.join('\n'));
});

test('checkPost: duplicate slug', () => {
  const seen = new Map();
  assert.deepEqual(checkPost(good, '', ctx({ seen, file: 'a.md' })).errors, []);
  const r = checkPost(good, '', ctx({ seen, file: 'a.html' }));
  assert.ok(r.errors.includes('slug "a" is already used by a.md'), r.errors.join('\n'));
});

test('checkPost: missing cover file', () => {
  const r = checkPost(good, '', ctx({ exists: () => false }));
  assert.ok(r.errors.includes('image file not found: assets/posts/x.webp'), r.errors.join('\n'));
});

test('checkPost: draft and featured must be true or false', () => {
  const r = checkPost({ ...good, draft: 'True' }, '', ctx());
  assert.ok(r.errors.includes('"draft" must be true or false (found "True"); a post with any other value would be published'), r.errors.join('\n'));
  const f = checkPost({ ...good, featured: 'yes' }, '', ctx());
  assert.ok(f.errors.includes('"featured" must be true or false (found "yes"); a post with any other value would be published'), f.errors.join('\n'));
  for (const v of [true, false, undefined]) {
    assert.deepEqual(checkPost({ ...good, draft: v, featured: v }, '', ctx()).errors, [], String(v));
  }
});

test('checkPost: a body on a results or papers post is an error', () => {
  const res = { ...good, app: 'results', label: 'results', section: ['csee'] };
  const r = checkPost(res, 'Some text', ctx({ file: 'necta-csee-results-2025.md' }));
  assert.ok(r.errors.includes('a results search post has no body text: the page is made by the app'), r.errors.join('\n'));
  assert.deepEqual(checkPost(res, '  \n', ctx({ file: 'necta-csee-results-2025.md' })).errors, []);
  const pap = { ...good, app: 'papers', label: 'examination-past-papers', section: ['csee'] };
  const p = checkPost(pap, 'Some text', ctx({ file: 'necta-csee-past-papers-2019.md' }));
  assert.ok(p.errors.includes('a past papers post has no body text: the page is made from the papers list'), p.errors.join('\n'));
  assert.deepEqual(checkPost(pap, '', ctx({ file: 'necta-csee-past-papers-2019.md' })).errors, []);
});

test('checkPost: warnings keep their text', () => {
  const r = checkPost({ title: 't', date: '2027-12-01', category: 'educational' }, '', ctx());
  assert.deepEqual(r.warnings, [
    'date 2027-12-01 is in the future; it is still published by this build',
    'no "excerpt"; using the first sentence of the post',
    'no "image"; the category picture is shown instead',
  ]);
});

test('checkAuthor: an author with no entry gets a warning', () => {
  const config = { author: 'Mayobe Bros', authors: [{ name: 'Mclean Mbaga' }] };
  assert.equal(checkAuthor('Mayobe Bros', config), null);
  assert.equal(checkAuthor('Mclean Mbaga', config), null);
  assert.equal(checkAuthor('Someone', config), 'author "Someone" has no entry in site.config.json "authors" (no author page or bio)');
});

// The quality warnings (lintPost) the CMS shows for a draft must be the ones the build prints for the same file.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
// warnings the build prints for a post that do not come from lintPost (front matter and author checks)
const NOT_LINT = /^(no "excerpt"|excerpt is \d|no "image"|heroImage has no|emailImage has no|date .* is in the future|"imageFocus: |author ")/;
let printed = null;
before(() => {
  // the build prints its warnings on stderr
  const run = spawnSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs'), '--check'], { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
  assert.equal(run.status, 0, run.stderr);
  const out = `${run.stdout}\n${run.stderr}`;
  printed = new Map();
  for (const line of out.split('\n')) {
    const m = /^ {2}! content\/posts\/([^:]+): (.*)$/.exec(line);
    if (!m || NOT_LINT.test(m[2])) continue;
    if (!printed.has(m[1])) printed.set(m[1], []);
    printed.get(m[1]).push(m[2]);
  }
});

test('bodyFacts: matches the build for every post', () => {
  const dir = path.join(ROOT, 'content/posts');
  let n = 0;
  for (const file of fs.readdirSync(dir).filter((f) => /\.(md|markdown|html)$/i.test(f)).sort()) {
    const { data, body } = parseFrontMatter(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (data.app !== undefined || data.draft === true) continue;
    const got = lintPost(lintable(data, body, { isHtml: /\.html$/i.test(file) }));
    assert.deepEqual(got, printed.get(file) || [], file);
    n++;
  }
  assert.ok(n > 100, `checked ${n} posts`);
});

test('bodyFacts: html, toc, text and words', () => {
  const f = bodyFacts('# Top\n\nOne two three.\n\n## Part\n\nFour.', false);
  assert.match(f.html, /<h2[^>]*>Top<\/h2>/);
  assert.equal(f.toc.length, 2);
  assert.equal(f.text, 'Top One two three. Part Four.');
  assert.equal(f.words, 6);
  assert.equal(bodyFacts('', false).words, 0);
  assert.equal(bodyFacts('<p>a b</p>', true).words, 2);
  assert.equal(bodyFacts('x', false, (h) => `${h}<p>y</p>`).text, 'x y');
});

test('lintable: carries every field lintPost reads', () => {
  const p = lintable({ title: 'T', image: 'assets/posts/a.webp', imageAlt: 'A cover', tags: 'a, b' }, 'Hello world.');
  assert.equal(p.title, 'T');
  assert.equal(p.image, 'assets/posts/a.webp');
  assert.equal(p.imageAlt, 'A cover');
  assert.deepEqual(p.tags, ['a', 'b']);
  assert.equal(p.excerpt, 'Hello world.');
  assert.equal(p.words, 2);
  assert.equal(typeof p.html, 'string');
  assert.equal(lintable({}, 'x').image, '');
});
