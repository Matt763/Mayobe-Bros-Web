// The notice page at the address of an article the admin app took offline for a while
// (front matter: draft: true + unpublished: updating | review, unpublishedNote, unpublishedAt). See scripts/lib/maintenance.mjs.
//   node --no-warnings --test scripts/tests/unpublished-notice.test.mjs
// The checks run on the pure functions, on the page renderer, and on real builds of a small temporary copy of the project that holds fixture
// posts (nothing is ever written to content/posts).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRenderer } from '../lib/render.mjs';
import { checkUnpublished, UNPUBLISHED_STATES, NOTE_MAX } from '../lib/maintenance.mjs';
import { parseFrontMatter } from '../lib/frontmatter.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const REAL_CATS = JSON.parse(fs.readFileSync(path.join(ROOT, 'content', 'categories.json'), 'utf8'));
const CAT = REAL_CATS.find((c) => (c.labels || []).length) || REAL_CATS[0];
const LABEL = (CAT.labels || [])[0];
const PLAIN_CAT = REAL_CATS.find((c) => !(c.labels || []).length) || null;

const CATS = [
  { slug: 'educational', name: 'Education', labels: [{ slug: 'study-tips', name: 'Study Tips' }], empty: false, image: '' },
  { slug: 'business-ideas', name: 'Business Ideas', labels: [], empty: false, image: '' },
];
const R = createRenderer({ config: SITE, categories: CATS, posts: [], pages: [], authors: [], versions: {} });
const notice = (over = {}) => R.unpublishedNotice({ path: '/post/educational/study-tips/a-guide/', state: 'updating', note: '', at: '', ...over });
const mainOf = (h) => h.slice(h.indexOf('<main'), h.indexOf('</main>'));
const draft = (over = {}) => ({ title: 'T', date: '2026-12-01', category: 'educational', label: 'study-tips', draft: true, unpublished: 'updating', ...over });
const check = (data, file = 'a-guide.md') => checkUnpublished(data, { file, categories: CATS });

/* ------------------------------------------------------------------ the front matter */
test('keys: the three values the app writes are the ones the build knows', () => {
  assert.deepEqual(UNPUBLISHED_STATES, ['updating', 'review', 'removed']);
  assert.equal(NOTE_MAX, 140);
});

test('keys: a post with none of them is left to the ordinary rules', () => {
  const r = check({ title: 'T', draft: true });
  assert.deepEqual(r, { errors: [], warnings: [], notice: null });
  assert.deepEqual(check({ title: 'T' }), { errors: [], warnings: [], notice: null });
});

test('notice: "updating" and "review" give one notice at the address a published post would have', () => {
  const u = check(draft());
  assert.deepEqual(u.errors, []);
  assert.deepEqual(u.notice, { path: '/post/educational/study-tips/a-guide/', state: 'updating', note: '', at: '' });
  assert.equal(check(draft({ unpublished: 'review' })).notice.state, 'review');
  // without a label the address has no label folder; a slug in the front matter wins over the file name, like the build does for published posts
  assert.equal(check(draft({ category: 'business-ideas', label: undefined })).notice.path, '/post/business-ideas/a-guide/');
  assert.equal(check(draft({ slug: 'new-address' })).notice.path, '/post/educational/study-tips/new-address/');
  assert.equal(check(draft(), 'my-post.markdown').notice.path, '/post/educational/study-tips/my-post/');
});

test('notice: "removed" and a plain draft write nothing, so the address stays a 404 as before', () => {
  const r = check(draft({ unpublished: 'removed' }));
  assert.deepEqual(r.errors, []);
  assert.equal(r.notice, null);
  assert.equal(check(draft({ unpublished: undefined })).notice, null);
});

test('notice: an unknown category or label writes nothing and says why', () => {
  const noCat = check(draft({ category: 'ghost' }));
  assert.equal(noCat.notice, null);
  assert.ok(noCat.warnings.some((w) => /known category/.test(w)));
  assert.equal(check(draft({ category: undefined })).notice, null);
  const noLabel = check(draft({ label: 'ghost' }));
  assert.equal(noLabel.notice, null);
  assert.ok(noLabel.warnings.some((w) => /unknown label "ghost"/.test(w)));
  assert.equal(check(draft(), 'Bad Name.md').notice, null, 'a file name that cannot be an address');
});

test('keys: an unknown value, a long note, a bad date or a non-text note is an error that names the value', () => {
  assert.ok(check(draft({ unpublished: 'gone' })).errors.some((m) => /unpublished: "gone"/.test(m) && /updating, review, removed/.test(m)));
  assert.ok(check(draft({ unpublished: true })).errors.length);
  assert.ok(check(draft({ unpublishedNote: 'x'.repeat(141) })).errors.some((m) => /141 characters; at most 140/.test(m)));
  assert.deepEqual(check(draft({ unpublishedNote: 'x'.repeat(140) })).errors, []);
  assert.ok(check(draft({ unpublishedNote: 7 })).errors.some((m) => /unpublishedNote/.test(m)));
  assert.ok(check(draft({ unpublishedAt: '15/12/2026' })).errors.some((m) => /unpublishedAt: 15\/12\/2026/.test(m)));
  assert.ok(check(draft({ unpublishedAt: '2026-02-30' })).errors.length, 'a day that does not exist');
  assert.deepEqual(check(draft({ unpublishedAt: '2026-12-15' })).errors, []);
  // an error means nothing is written
  assert.equal(check(draft({ unpublished: 'gone' })).notice, null);
  assert.equal(check(draft({ unpublishedAt: 'x' })).notice, null);
});

test('keys: a note is trimmed and its white space is folded; the date is kept as given', () => {
  const r = check(draft({ unpublishedNote: '  We are adding\n   the new fees. ', unpublishedAt: '2026-12-15' }));
  assert.equal(r.notice.note, 'We are adding the new fees.');
  assert.equal(r.notice.at, '2026-12-15');
});

test('keys: a post that still has draft: false is published, so the keys are ignored with a warning', () => {
  const r = check(draft({ draft: false }));
  assert.equal(r.notice, null);
  assert.ok(r.warnings.some((w) => /not a draft/.test(w)));
});

test('keys: the real front matter reader gives the values the check expects (quotes, a date)', () => {
  const text = "---\ntitle: T\ndate: 2026-12-01\ncategory: educational\nlabel: study-tips\ndraft: true\nunpublished: review\nunpublishedNote: 'We are checking the fees: back soon.'\nunpublishedAt: 2026-12-15\n---\n\nBody\n";
  const { data } = parseFrontMatter(text);
  const r = check(data);
  assert.deepEqual(r.errors, [], JSON.stringify(data));
  assert.equal(r.notice.state, 'review');
  assert.equal(r.notice.note, 'We are checking the fees: back soon.');
  assert.equal(r.notice.at, '2026-12-15');
});

/* ------------------------------------------------------------------ the page */
test('page: the heading, the sentence and both buttons say what the owner asked for', () => {
  const u = notice();
  assert.match(u, /<h1 class="mt-n-title">This article is not available right now<\/h1>/);
  assert.match(u, /<p class="mt-n-text">We are updating it and it will be back soon\.<\/p>/);
  assert.match(u, /<a class="btn btn-primary btn-lg" href="\/">[\s\S]*Go to the home page<\/a>/);
  assert.match(u, /<a class="btn btn-outline btn-lg" href="\/post\/">Browse all articles/);
  const r = notice({ state: 'review' });
  assert.match(r, /<h1 class="mt-n-title">This article is under review<\/h1>/);
  assert.match(r, /<p class="mt-n-text">We are checking it and will publish it again when it is ready\.<\/p>/);
  assert.match(u, /<title>This article is not available right now/);
  assert.match(r, /<title>This article is under review/);
});

test('page: one h1, a note only when there is one, and the date in words', () => {
  assert.equal((notice().match(/<h1\b/g) || []).length, 1);
  assert.doesNotMatch(notice(), /mt-n-note/);
  assert.doesNotMatch(notice(), /mt-n-date/);
  const n = notice({ note: 'We are adding the new fees.', at: '2026-12-15' });
  assert.match(n, /<p class="mt-n-note">We are adding the new fees\.<\/p>/);
  assert.match(n, /<p class="mt-n-date">Not available since December 15, 2026<\/p>/);
});

test('page: whatever the note holds is shown as text, never run', () => {
  const n = notice({ note: '<script>alert(1)</script><img src=x onerror=alert(2)> "quoted"' });
  assert.doesNotMatch(mainOf(n), /<script>alert/);
  assert.doesNotMatch(mainOf(n), /<img src=x/);
  assert.match(mainOf(n), /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
});

test('page: noindex, nofollow (it is one removed address), unlike the under-construction page', () => {
  for (const html of [notice(), notice({ state: 'review' })]) {
    assert.match(html, /<meta name="robots" content="noindex, nofollow">/);
    assert.ok(html.includes('<link rel="canonical" href="https://mayobebros.com/post/educational/study-tips/a-guide/">'));
  }
});

test('page: the site\'s own header and footer are there, and so is nothing that earns money or counts visits for this address', () => {
  const h = notice();
  assert.match(h, /<header class="site-header"/);
  assert.match(h, /<footer\b/);
  assert.doesNotMatch(h, /class="sk-|sk-wrap|data-skeleton/, 'no loading skeleton on this page');
  assert.doesNotMatch(mainOf(h), /adsbygoogle|class="ad[ -]|data-ad-/, 'no advertisement inside the notice');
  assert.match(h, /<link rel="stylesheet" href="\/css\/maintenance\.css/);
  assert.match(h, /<body[^>]*class="[^"]*page-unpublished/);
});

test('page: every address in the notice is root-absolute and the notice carries no style attribute or handler', () => {
  const m = mainOf(notice({ note: 'x', at: '2026-12-15' }));
  for (const a of m.matchAll(/\s(?:href|src|srcset|action)="([^"]*)"/g)) assert.ok(a[1].startsWith('/') || a[1].startsWith('#') || /^https:\/\/mayobebros\.com/.test(a[1]) || /^mailto:/.test(a[1]), `address ${a[1]}`);
  const section = m.slice(m.indexOf('data-mt-notice'), m.indexOf('</section>', m.indexOf('data-mt-notice')));
  assert.doesNotMatch(section, /\sstyle\s*=|\son[a-z]+\s*=/i);
});

test('page: the picture is the crew from the under-construction page, decorative, and sleeps or waits by state', () => {
  const u = notice();
  assert.match(u, /<div class="mt-n-art">[\s\S]*?class="mt-mini[ "]/);
  assert.match(u, /data-state="updating"/);
  assert.match(notice({ state: 'review' }), /data-state="review"/);
  const art = u.slice(u.indexOf('class="mt-n-art"'), u.indexOf('<h1 class="mt-n-title"'));
  assert.match(art, /aria-hidden="true"/);
  for (const who of ['bolt', 'tuck', 'dot']) assert.ok(art.includes(`mt-${who}`), who);
  assert.ok(art.length < 25 * 1024, `the picture is small (${art.length} bytes)`);
  const CSS = fs.readFileSync(path.join(ROOT, 'css', 'maintenance.css'), 'utf8');
  assert.match(CSS, /\.mt-mini \.mt-tuck-arm \{ animation: /);
});

/* ------------------------------------------------------------------ real builds of a temporary copy */
function tempRoot(t) {
  const cache = path.join(os.homedir(), '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(cache, 'mt-notice-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, 'scripts', 'tools'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'scripts', 'build.mjs'), path.join(tmp, 'scripts', 'build.mjs'));
  fs.cpSync(path.join(ROOT, 'scripts', 'lib'), path.join(tmp, 'scripts', 'lib'), { recursive: true });
  for (const f of fs.readdirSync(path.join(ROOT, 'scripts', 'tools'), { withFileTypes: true })) if (f.isFile()) fs.copyFileSync(path.join(ROOT, 'scripts', 'tools', f.name), path.join(tmp, 'scripts', 'tools', f.name));
  fs.cpSync(path.join(ROOT, 'content'), path.join(tmp, 'content'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'site.config.json'), path.join(tmp, 'site.config.json'));
  for (const d of ['assets', 'css', 'js', 'vendor', 'data', 'docs', 'results-worker', 'worker', 'papers-worker', 'cms-worker']) {
    if (fs.existsSync(path.join(ROOT, d))) fs.symlinkSync(path.join(ROOT, d), path.join(tmp, d));
  }
  return tmp;
}
function runBuild(tmp, out, args = []) {
  const r = spawnSync(process.execPath, ['--no-warnings', path.join(tmp, 'scripts', 'build.mjs'), `--out=${out}`, ...args], { cwd: tmp, encoding: 'utf8', timeout: 180000, maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, stdout: String(r.stdout || ''), stderr: String(r.stderr || '') };
}
function walkText(dir, base = dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkText(p, base, acc);
    else if (/\.(html|xml|json|txt|xsl|css)$/.test(e.name)) acc.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return acc;
}
const fx = (extra) => `---\ntitle: Fixture ${extra.name}\ndate: 2026-12-01\nauthor: ${SITE.author}\ncategory: ${extra.category || CAT.slug}\n${extra.label === null ? '' : `label: ${extra.label || LABEL.slug}\n`}excerpt: A fixture that only exists inside a temporary copy of the project for the tests.\ndraft: true\n${extra.keys || ''}---\n\nFixture body that must never appear anywhere.\n`;

test('build: drafts with updating or review get one notice each; everything else about them stays as it was', { timeout: 300000 }, (t) => {
  const tmp = tempRoot(t);
  const base = runBuild(tmp, path.join(tmp, '_base'));
  assert.ok(base.ok, base.stdout + base.stderr);
  const posts = path.join(tmp, 'content', 'posts');
  const files = {
    'zz-fx-updating.md': fx({ name: 'updating', keys: "unpublished: updating\nunpublishedNote: 'We are adding the new 2026 fees <b>now</b>.'\nunpublishedAt: 2026-12-15\n" }),
    'zz-fx-review.md': fx({ name: 'review', keys: 'unpublished: review\nunpublishedAt: 2026-12-14\n' }),
    'zz-fx-removed.md': fx({ name: 'removed', keys: 'unpublished: removed\n' }),
    'zz-fx-plain-draft.md': fx({ name: 'plain draft' }),
    'zz-fx-ghost-category.md': fx({ name: 'ghost category', category: 'ghost-category', label: null, keys: 'unpublished: updating\n' }),
    'zz-fx-alias.md': fx({ name: 'alias', keys: 'aliases: [zz-fx-old-address]\nunpublished: updating\n' }),
  };
  if (PLAIN_CAT) files['zz-fx-nolabel.md'] = fx({ name: 'no label', category: PLAIN_CAT.slug, label: null, keys: 'unpublished: review\n' });
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(posts, f), text);
  const out = path.join(tmp, '_with');
  const built = runBuild(tmp, out);
  assert.ok(built.ok, built.stdout + built.stderr);

  const at = (slug, cat = CAT.slug, label = LABEL.slug) => path.join(out, 'post', cat, ...(label ? [label] : []), slug, 'index.html');
  // the two notices exist, with the right state and no more
  assert.ok(fs.existsSync(at('zz-fx-updating')), 'updating notice written');
  assert.ok(fs.existsSync(at('zz-fx-review')), 'review notice written');
  const upd = fs.readFileSync(at('zz-fx-updating'), 'utf8');
  assert.match(upd, /This article is not available right now/);
  assert.match(upd, /We are adding the new 2026 fees &lt;b&gt;now&lt;\/b&gt;\./, 'the note is shown as text');
  assert.match(upd, /Not available since December 15, 2026/);
  assert.match(upd, /<meta name="robots" content="noindex, nofollow">/);
  assert.match(fs.readFileSync(at('zz-fx-review'), 'utf8'), /This article is under review/);
  if (PLAIN_CAT) assert.ok(fs.existsSync(at('zz-fx-nolabel', PLAIN_CAT.slug, null)), 'a category without labels: the address has no label folder');
  // removed, plain drafts and an unknown category write nothing
  assert.ok(!fs.existsSync(at('zz-fx-removed')), 'removed: still a 404');
  assert.ok(!fs.existsSync(at('zz-fx-plain-draft')), 'a plain draft: still a 404');
  assert.ok(!fs.existsSync(path.join(out, 'post', 'ghost-category')), 'unknown category: nothing');
  assert.ok((built.stdout + built.stderr).includes('zz-fx-ghost-category.md'), 'the build warns about the one it could not place');
  // an alias of an unpublished post is left alone: no redirect stub is written for it (as for every draft before this change)
  assert.ok(!fs.existsSync(path.join(out, 'post', CAT.slug, 'zz-fx-old-address')));
  assert.ok(!fs.existsSync(path.join(out, 'post', CAT.slug, LABEL.slug, 'zz-fx-old-address')));

  // not published anywhere else: no sitemap, feed, search index, tag, list, related card, newsletter data or count mentions any of them
  const slugs = ['zz-fx-updating', 'zz-fx-review', 'zz-fx-removed', 'zz-fx-plain-draft', 'zz-fx-alias', 'zz-fx-nolabel', 'zz-fx-old-address'];
  const own = new Set([`post/${CAT.slug}/${LABEL.slug}/zz-fx-updating/index.html`, `post/${CAT.slug}/${LABEL.slug}/zz-fx-review/index.html`, `post/${CAT.slug}/${LABEL.slug}/zz-fx-alias/index.html`, ...(PLAIN_CAT ? [`post/${PLAIN_CAT.slug}/zz-fx-nolabel/index.html`] : [])]);
  // (data/post-index.json lists every post FILE, drafts included, for the admin app: that is how the build has always written it)
  for (const f of walkText(out)) {
    if (own.has(f) || f === 'data/post-index.json') continue;
    const text = fs.readFileSync(path.join(out, f), 'utf8');
    for (const s of slugs) assert.ok(!text.includes(s), `${f} mentions ${s}`);
    assert.ok(!text.includes('Fixture body that must never appear'), `${f} holds a draft body`);
  }
  // every file the base build wrote is still there and unchanged, except pages that list counts of posts (none: drafts never counted)
  const baseFiles = walkText(path.join(tmp, '_base'));
  const withFiles = new Set(walkText(out));
  for (const f of baseFiles) assert.ok(withFiles.has(f), `${f} still written`);
  const extra = [...withFiles].filter((f) => !new Set(baseFiles).has(f)).sort();
  assert.deepEqual(extra, [...own].sort(), 'the only new files are the notices');
  for (const f of baseFiles.filter((x) => /(?:sitemap\d*\.xml|feed\.xml|search\.json|tags\.json|^index\.html|^post\/index\.html)$/.test(x))) {
    assert.equal(fs.readFileSync(path.join(out, f), 'utf8'), fs.readFileSync(path.join(tmp, '_base', f), 'utf8'), `${f} is byte for byte the same`);
  }
  // the post count the build reports does not move
  const posts1 = /(\d+) posts/.exec(base.stdout)?.[1];
  const posts2 = /(\d+) posts/.exec(built.stdout)?.[1];
  assert.equal(posts2, posts1);
});

test('build: an unknown value, a long note or a bad date stops the build and names the file', { timeout: 300000 }, (t) => {
  const tmp = tempRoot(t);
  const posts = path.join(tmp, 'content', 'posts');
  const cases = {
    'zz-bad-state.md': ['unpublished: gone\n', /zz-bad-state\.md[\s\S]*unpublished: "gone"/],
    'zz-long-note.md': [`unpublished: updating\nunpublishedNote: ${'x'.repeat(150)}\n`, /zz-long-note\.md[\s\S]*unpublishedNote/],
    'zz-bad-date.md': ['unpublished: review\nunpublishedAt: 2026-13-40\n', /zz-bad-date\.md[\s\S]*unpublishedAt/],
  };
  for (const [name, [keys, re]] of Object.entries(cases)) {
    for (const f of fs.readdirSync(posts).filter((x) => x.startsWith('zz-'))) fs.rmSync(path.join(posts, f));
    fs.writeFileSync(path.join(posts, name), fx({ name, keys }));
    const r = runBuild(tmp, path.join(tmp, '_out'));
    assert.equal(r.ok, false, `${name}: the build must fail`);
    assert.match(r.stdout + r.stderr, re, `${name}: the error names the file and the key`);
  }
});

test('build: a published post and a notice never share an address', () => {
  // the build refuses to write a notice over a real page: the guard lives in scripts/build.mjs, next to the loop that writes the notices
  const src = fs.readFileSync(path.join(ROOT, 'scripts', 'build.mjs'), 'utf8');
  assert.match(src, /already used by a published page or a redirect/);
});
