// check-live: confirms a deployed site serves every sitemap page and no source files.
// Uses only a fake fetch; never contacts the network.
//   node --no-warnings --test scripts/tests/check-live.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLive, parseArgs } from '../check-live.mjs';

const BASE = 'https://example.test';
const SITE = 'https://mayobebros.com';

function site(overrides = {}) {
  const map = {
    '/sitemap.xml': [200, `<?xml version="1.0"?><sitemapindex>
      <sitemap><loc>${SITE}/pages-sitemap1.xml</loc></sitemap>
      <sitemap><loc>${SITE}/posts-sitemap1.xml</loc></sitemap></sitemapindex>`],
    '/pages-sitemap1.xml': [200, `<urlset><url><loc>${SITE}/</loc></url><url><loc>${SITE}/post/</loc></url><url><loc>${SITE}/about/</loc></url></urlset>`],
    '/post/': [200, 'all articles'],
    '/posts-sitemap1.xml': [200, `<urlset>
      <url><loc>${SITE}/post/educational/study-tips/how-to-revise/</loc></url>
      <url><loc>${SITE}/post/business/ideas/small-shop/</loc></url></urlset>`],
    '/about/': [200, 'ok'],
    '/post/educational/study-tips/how-to-revise/': [200, 'ok'],
    '/post/business/ideas/small-shop/': [200, 'ok'],
    '/': [200, 'home'],
    '/css/style.css': [200, ''],
    '/robots.txt': [200, ''],
    '/feed.xml': [200, ''],
    '/data/search.json': [200, '[]'],
    '/results-shell.html': [200, ''],
    '/build.json': [200, JSON.stringify({ commit: 'abc1234', builtAt: '2026-12-08T10:00:00Z' })],
    ...overrides,
  };
  const asked = [];
  const fetchImpl = async (url, init) => {
    asked.push(url);
    assert.ok(init && init.signal, `no timeout signal for ${url}`);
    assert.ok(url.startsWith(BASE + '/'), `fetched outside base: ${url}`);
    const hit = map[url.slice(BASE.length)];
    const [status, body] = hit || [404, 'not found'];
    return { status, text: async () => body };
  };
  return { fetchImpl, asked };
}

const opts = (fetchImpl) => ({ base: BASE, sample: 10, fetchImpl, random: () => 0 });

test('all good: ok, no problems, commit reported', async () => {
  const { fetchImpl, asked } = site();
  const r = await checkLive(opts(fetchImpl));
  assert.deepEqual(r.problems, []);
  assert.equal(r.ok, true);
  assert.equal(r.commit, 'abc1234');
  for (const p of ['/', '/css/style.css', '/robots.txt', '/feed.xml', '/data/search.json', '/results-shell.html',
    '/build.json', '/about/', '/post/business/ideas/small-shop/', '/scripts/build.mjs', '/CLAUDE.md']) {
    assert.ok(asked.includes(BASE + p), `did not ask for ${p}`);
  }
  assert.ok(asked.some((u) => /\/content\/posts\/[a-z0-9-]+\.md$/.test(u)), 'no /content/posts/<slug>.md check');
});

test('the .md check uses a slug from a real article, never the /post/ listing', async () => {
  const { fetchImpl, asked } = site();
  await checkLive(opts(fetchImpl));
  assert.ok(!asked.includes(BASE + '/content/posts/post.md'), 'asked for /content/posts/post.md');
  assert.ok(asked.includes(BASE + '/content/posts/how-to-revise.md') || asked.includes(BASE + '/content/posts/small-shop.md'));
});

test('the .md check also accepts an article without a label (/post/<cat>/<slug>/)', async () => {
  const { fetchImpl, asked } = site({
    '/posts-sitemap1.xml': [200, `<urlset><url><loc>${SITE}/post/world-histories/mandela-quotes/</loc></url></urlset>`],
    '/post/world-histories/mandela-quotes/': [200, 'ok'],
  });
  const r = await checkLive(opts(fetchImpl));
  assert.deepEqual(r.problems, []);
  assert.ok(asked.includes(BASE + '/content/posts/mandela-quotes.md'));
});

test('a sitemap body that cannot be read is a problem, not a crash', async () => {
  const { fetchImpl: good } = site();
  const fetchImpl = async (url, init) => (url.endsWith('/posts-sitemap1.xml')
    ? { status: 200, text: () => Promise.reject(new Error('cut off')) }
    : good(url, init));
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.startsWith('unreadable /posts-sitemap1.xml')), r.problems.join('\n'));
});

test('a request that hangs times out and is a problem', async () => {
  const { fetchImpl: good } = site();
  const fetchImpl = (url, init) => (url.endsWith('/feed.xml')
    ? new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
    : good(url, init));
  const r = await checkLive({ ...opts(fetchImpl), timeoutMs: 20 });
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes('timeout /feed.xml'), r.problems.join('\n'));
});

test('a sitemap that lists no pages is a problem', async () => {
  const { fetchImpl } = site({ '/sitemap.xml': [200, '<sitemapindex></sitemapindex>'] });
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes('sitemap lists no pages'), r.problems.join('\n'));
});

test('base is required', async () => {
  await assert.rejects(() => checkLive({ sample: 1, fetchImpl: async () => ({ status: 200, text: async () => '' }) }), /base/);
});

test('command line: --base URL, --base=URL, http(s) only', () => {
  assert.deepEqual(parseArgs([]), { base: 'https://mayobebros.com', sample: 40 });
  assert.deepEqual(parseArgs(['--base', 'http://127.0.0.1:8000', '--sample', '5']), { base: 'http://127.0.0.1:8000', sample: 5 });
  assert.deepEqual(parseArgs(['--base=https://example.test', '--sample=3']), { base: 'https://example.test', sample: 3 });
  assert.throws(() => parseArgs(['--base', 'ftp://example.test']), /http/);
  assert.throws(() => parseArgs(['--base=file:///etc']), /http/);
  assert.throws(() => parseArgs(['--sample', '-1']), /sample/);
});

test('a sitemap page returning 404 is a problem', async () => {
  const { fetchImpl } = site({ '/post/business/ideas/small-shop/': [404, 'gone'] });
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes('404 /post/business/ideas/small-shop/'), r.problems.join('\n'));
});

test('a source file still served is a problem', async () => {
  const { fetchImpl } = site({ '/CLAUDE.md': [200, '# notes'] });
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes('source file still served: /CLAUDE.md'), r.problems.join('\n'));
});

test('sample limits the number of sitemap pages fetched', async () => {
  const { fetchImpl, asked } = site();
  await checkLive({ base: BASE, sample: 1, fetchImpl, random: () => 0 });
  const pages = ['/about/', '/post/', '/post/educational/study-tips/how-to-revise/', '/post/business/ideas/small-shop/']
    .filter((p) => asked.includes(BASE + p));
  assert.equal(pages.length, 1);
});

test('a missing sitemap or build.json is reported', async () => {
  const { fetchImpl } = site({ '/sitemap.xml': [500, ''], '/build.json': [404, ''] });
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.includes('500 /sitemap.xml'), r.problems.join('\n'));
  assert.ok(r.problems.includes('404 /build.json'), r.problems.join('\n'));
});

test('a network error is a problem, not a crash', async () => {
  const { fetchImpl: good } = site();
  const fetchImpl = async (url, init) => (url.endsWith('/feed.xml') ? Promise.reject(new Error('reset')) : good(url, init));
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.startsWith('no answer /feed.xml')), r.problems.join('\n'));
});
