// check-live: confirms a deployed site serves every sitemap page and no source files.
// Uses only a fake fetch; never contacts the network.
//   node --no-warnings --test scripts/tests/check-live.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { checkLive } from '../check-live.mjs';

const BASE = 'https://example.test';
const SITE = 'https://mayobebros.com';

function site(overrides = {}) {
  const map = {
    '/sitemap.xml': [200, `<?xml version="1.0"?><sitemapindex>
      <sitemap><loc>${SITE}/pages-sitemap1.xml</loc></sitemap>
      <sitemap><loc>${SITE}/posts-sitemap1.xml</loc></sitemap></sitemapindex>`],
    '/pages-sitemap1.xml': [200, `<urlset><url><loc>${SITE}/</loc></url><url><loc>${SITE}/about/</loc></url></urlset>`],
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
  const fetchImpl = async (url) => {
    asked.push(url);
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

test('the .md check uses a slug from a sitemap post', async () => {
  const { fetchImpl, asked } = site();
  await checkLive(opts(fetchImpl));
  assert.ok(asked.includes(BASE + '/content/posts/how-to-revise.md') || asked.includes(BASE + '/content/posts/small-shop.md'));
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
  const pages = ['/about/', '/post/educational/study-tips/how-to-revise/', '/post/business/ideas/small-shop/']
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
  const fetchImpl = async (url) => (url.endsWith('/feed.xml') ? Promise.reject(new Error('reset')) : good(url));
  const r = await checkLive(opts(fetchImpl));
  assert.equal(r.ok, false);
  assert.ok(r.problems.some((p) => p.startsWith('no answer /feed.xml')), r.problems.join('\n'));
});
