// CMS Worker: AdSense readiness facts (GET /v1/readiness), read from the repository at its head: site.config.json,
// the policy pages in content/pages/ (exists, and whether the site's footer lists them) and ads.txt.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache } from '../../cms-worker/src/github.js';
import { POLICY_PAGES, footerLists } from '../../cms-worker/src/readiness.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;
const BIO = 'Peter writes practical study guides for secondary school students in Tanzania and checks every fact against official sources before an article goes live.';

const page = (front) => `---\n${Object.entries(front).map(([k, v]) => `${k}: ${v}`).join('\n')}\n---\n<p>Text.</p>\n`;

function siteFiles({ config = {}, adsTxt = 'google.com, pub-1, DIRECT, f08c47fec0942fa0\n', pages } = {}) {
  const files = new Map([
    ['content/categories.json', '[]'],
    ['site.config.json', JSON.stringify({
      showEmptyTopics: false,
      adsense: { client: 'ca-pub-1', autoAds: false, sidebarSlot: '' },
      authors: [{ name: 'Mclean Mbaga', bio: 'A bio.' }, { name: 'Neema', bio: '', photo: 'assets/img/authors/neema.webp' }],
      ...config,
    })],
  ]);
  if (adsTxt !== null) files.set('ads.txt', adsTxt);
  const all = pages ?? Object.fromEntries(POLICY_PAGES.map((s) => [s, page({ title: s, kind: ['about', 'contact'].includes(s) ? 'wide' : 'legal' })]));
  for (const [name, text] of Object.entries(all)) files.set(`content/pages/${name.includes('.') ? name : `${name}.html`}`, text);
  return files;
}

function setup(opts) {
  resetTokenCache();
  resetCatalogCache();
  const fake = new FakeGitHub({ files: siteFiles(opts) });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}

async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const p = { name, slug, roleLine: 'Writer', bio: BIO };
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify(p), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}

const get = (env, who) => call(env, 'GET', '/v1/readiness', { token: who.token });

test('cms readiness: owner and admin get the facts; a publisher is refused', async () => {
  const { env, fake } = setup();
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const admin = await ready(env, 'admin@example.com', 'Amani Admin', 'admin');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');

  for (const who of [owner, admin]) {
    const before = fake.requests.length;
    const r = await get(env, who);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.deepEqual(r.json.config, { showEmptyTopics: false, autoAds: false, adsApproved: null });
    assert.deepEqual(r.json.policyPages.map((p) => p.slug), POLICY_PAGES);
    for (const p of r.json.policyPages) assert.deepEqual(p, { slug: p.slug, exists: true, inFooter: true });
    assert.equal(r.json.adsTxt, true);
    assert.deepEqual(r.json.authors, [{ name: 'Mclean Mbaga', bio: true, photo: false }, { name: 'Neema', bio: false, photo: true }]);
    assert.deepEqual(Object.keys(r.json).sort(), ['adsTxt', 'authors', 'config', 'policyPages']);
    assert.ok(fake.requests.length - before <= 6, `subrequests: ${fake.requests.length - before}`);
  }
  const r = await get(env, pub);
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'forbidden');
  assert.equal((await call(env, 'GET', '/v1/readiness')).status, 401);
});

test('cms readiness: showEmptyTopics true, ads on, approval recorded, ads.txt missing, pages missing or off the footer', async () => {
  const pages = Object.fromEntries(POLICY_PAGES.map((s) => [s, page({ title: s, kind: ['about', 'contact'].includes(s) ? 'wide' : 'legal' })]));
  delete pages['cookie-policy'];
  pages['editorial-policy'] = page({ title: 'Editorial', kind: 'status' }); // a status page is not in the footer
  delete pages['fact-checking-policy'];
  pages['fact-checking-policy.md'] = page({ title: 'Fact-checking' }); // Markdown, kind omitted = legal
  delete pages['ai-use-terms'];
  pages['ai-use-terms.html'] = page({ title: 'AI', slug: 'ai-terms' }); // served at another address: not this one
  pages.contact = page({ title: 'Contact', kind: 'wide', slug: '""' }); // an empty slug: the build falls back to the file name
  const { env } = setup({ config: { showEmptyTopics: true, adsense: { autoAds: true, approved: true } }, adsTxt: null, pages });
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const r = await get(env, owner);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.config, { showEmptyTopics: true, autoAds: true, adsApproved: true });
  assert.equal(r.json.adsTxt, false);
  const by = Object.fromEntries(r.json.policyPages.map((p) => [p.slug, p]));
  assert.deepEqual(by['cookie-policy'], { slug: 'cookie-policy', exists: false, inFooter: false });
  assert.deepEqual(by['editorial-policy'], { slug: 'editorial-policy', exists: true, inFooter: false });
  assert.deepEqual(by['fact-checking-policy'], { slug: 'fact-checking-policy', exists: true, inFooter: true });
  assert.deepEqual(by['ai-use-terms'], { slug: 'ai-use-terms', exists: false, inFooter: false });
  assert.deepEqual(by.about, { slug: 'about', exists: true, inFooter: true });
  assert.deepEqual(by.contact, { slug: 'contact', exists: true, inFooter: true });
});

test('cms readiness: the showEmptyTopics default follows the build (absent = shown)', async () => {
  const { env } = setup({ config: { showEmptyTopics: undefined } });
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const r = await get(env, owner);
  assert.equal(r.json.config.showEmptyTopics, true);
  assert.equal(r.json.config.autoAds, false);
});

test('cms readiness: GitHub unreachable is 503 catalog_unavailable, never a guess', async () => {
  const { env, fake } = setup();
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  fake.failNext = 'boom';
  const r = await get(env, owner);
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'catalog_unavailable');
});

test('cms readiness: the footer rule mirrors scripts/lib/render.mjs footer()', async () => {
  const fs = await import('node:fs');
  const src = fs.readFileSync(new URL('../lib/render.mjs', import.meta.url), 'utf8');
  const foot = src.slice(src.indexOf('function footer()'), src.indexOf('function footer()') + 1200);
  assert.match(foot, /const legal = pages\.filter\(\(p\) => p\.kind === 'legal'\);/);
  const company = [...foot.match(/const company = \[(.+?)\];/)[1].matchAll(/'\/([a-z-]+)\/'/g)].map((m) => m[1]);
  assert.deepEqual(company, ['about', 'contact', 'advertise', 'author']);
  assert.equal(footerLists('about', 'wide'), true);
  assert.equal(footerLists('advertise', 'wide'), true);
  assert.equal(footerLists('privacy-policy', 'legal'), true);
  assert.equal(footerLists('manage', 'status'), false);
  // the build's default kind is legal (scripts/build.mjs: kind: data.kind ? String(data.kind) : 'legal')
  const build = fs.readFileSync(new URL('../build.mjs', import.meta.url), 'utf8');
  assert.match(build, /kind: data\.kind \? String\(data\.kind\) : 'legal'/);
});

test('cms dev server: fail-file makes one post file fail to read until it is cleared', async () => {
  const { devControl, failingGitHub } = await import('../../cms-worker/dev.mjs');
  resetTokenCache();
  resetCatalogCache();
  const files = siteFiles();
  files.set('content/posts/a.md', '---\ntitle: A\n---\nText.\n');
  files.set('content/posts/b.md', '---\ntitle: B\n---\nText.\n');
  const fake = new FakeGitHub({ files });
  const failing = failingGitHub(fake);
  const env = makeEnv({ GITHUB: failing, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  for (const bad of [{ path: 'site.config.json' }, { path: '../x.md' }, { path: 5 }]) {
    assert.equal((await devControl(fake, 'POST', '/__dev/github/fail-file', bad, failing)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await devControl(fake, 'POST', '/__dev/github/fail-file', { path: 'content/posts/a.md' }, failing)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/posts/a', { token: owner.token })).status, 503);
  assert.equal((await call(env, 'GET', '/v1/posts/b', { token: owner.token })).status, 200);
  assert.equal((await devControl(fake, 'POST', '/__dev/github/fail-file', { path: null }, failing)).status, 200);
  assert.equal((await call(env, 'GET', '/v1/posts/a', { token: owner.token })).status, 200);
});
