// The ads manager on the built pages: nothing at all when it is off, the right slots per page kind when it is on, the policy of each page.
//   node --no-warnings --test scripts/tests/ads-pages.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRenderer } from '../lib/render.mjs';
import { bodyFacts } from '../lib/validate.mjs';
import { parseFrontMatter } from '../lib/frontmatter.mjs';
import { adsDefaults, checkAds, parseTag, PAGE_KINDS } from '../lib/ads-config.mjs';
import { fullSetting, OTHER, REAL } from './fixtures/ads-setting.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const KEY = '0123456789abcdef0123456789abcdef';
const HOST = 'www.highperformanceformat.com';

const pagesDir = path.join(ROOT, 'content', 'pages');
const PAGES = fs.readdirSync(pagesDir).filter((f) => f.endsWith('.html')).map((f) => {
  const { data, body } = parseFrontMatter(fs.readFileSync(path.join(pagesDir, f), 'utf8'));
  return { slug: f.replace(/\.html$/, ''), title: String(data.title), heading: data.heading || '', subtitle: data.subtitle || '', description: String(data.description || ''), kind: data.kind || 'legal', menu: false, order: Number(data.order ?? 50), hero: data.hero || '', updated: null, html: body };
});
const CAT = { slug: 'educational', name: 'Education', description: 'Guides for students.', labels: [], empty: false, image: 'assets/posts/a.webp' };
const para = (n, i) => `<p>${Array.from({ length: n }, (_, k) => `word${i}x${k}`).join(' ')}.</p>`;
const LONG = Array.from({ length: 16 }, (_, i) => (i % 5 === 4 ? `<h2 id="s${i}">Section ${i}</h2>\n${para(70, i)}` : para(70, i))).join('\n');
const POSTS = Array.from({ length: 40 }, (_, i) => ({
  slug: `p${i}`, file: `p${i}.md`, title: `Post number ${i}`, excerpt: `Excerpt ${i}`, date: new Date(Date.UTC(2026, 0, 40 - i)), updated: null, author: 'Nobody',
  category: CAT, label: null, path: `/post/educational/p${i}/`, image: '', imageAlt: '', tags: ['loans', 'study'], readingMinutes: 3, text: '',
  html: i === 1 ? '<p>Only a few words here.</p>' : LONG, toc: [{ level: 2, id: 's4', text: 'Section 4' }, { level: 2, id: 's9', text: 'Section 9' }, { level: 2, id: 's14', text: 'Section 14' }], featured: i < 2, videos: [],
}));

const renderer = (over = {}) => createRenderer({ config: { ...SITE, newsletterAction: '', ...over }, categories: [CAT], posts: POSTS, pages: PAGES, authors: [], versions: { 'js/ads.js': 'aaaa1111', 'css/ads.css': 'bbbb2222', 'js/ads-video.js': 'cccc3333' } });
// one page of every kind the site builds
function sample(over) {
  const R = renderer(over);
  const tag = R.tagTopics[0];
  return {
    home: R.home(),
    post: R.post(POSTS[0], 0),
    shortPost: R.post(POSTS[1], 1),
    category: R.category(CAT, null, 1, 3, POSTS.slice(0, 15), POSTS.length),
    category2: R.category(CAT, null, 2, 3, POSTS.slice(15, 30), POSTS.length),
    emptyCategory: R.category({ ...CAT, slug: 'empty', name: 'Empty' }, null, 1, 1, [], 0),
    tag: R.tagPage(tag, tag.list.slice(0, 15), 1, 3, tag.list.length),
    allPosts: R.postsDirectory(1, 3, POSTS.slice(0, 15), POSTS.length),
    popular: R.popular(1, 3, POSTS.slice(0, 15), POSTS.length),
    categories: R.categoriesIndex(),
    labels: R.labelsIndex(),
    tags: R.tagsIndex(),
    about: R.staticPage(PAGES.find((p) => p.slug === 'about')),
    advertise: R.staticPage(PAGES.find((p) => p.slug === 'advertise')),
    contact: R.staticPage(PAGES.find((p) => p.slug === 'contact')),
    manage: R.staticPage(PAGES.find((p) => p.slug === 'manage')),
    privacy: R.staticPage(PAGES.find((p) => p.slug === 'privacy-policy')),
    cookies: R.staticPage(PAGES.find((p) => p.slug === 'cookie-policy')),
    search: R.searchPage(),
    notFound: R.notFound(),
    authors: R.authorsIndex(),
    sitemap: [...R.sitemapHtml().values()].join('\n'),
    rss: R.rssPage(),
  };
}
const LISTINGS = ['category', 'category2', 'emptyCategory', 'tag', 'allPosts', 'popular', 'categories', 'labels', 'tags'];
const KIND = { home: 'home', post: 'post', shortPost: 'post', about: 'page', advertise: 'page', privacy: 'legal', cookies: 'legal', ...Object.fromEntries(LISTINGS.map((k) => [k, 'listing'])) };
const NEVER = ['contact', 'manage', 'search', 'notFound', 'authors', 'sitemap', 'rss'];

const cspOf = (html) => { const m = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]*)">/); return m ? m[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&') : ''; };
const directive = (csp, name) => (csp.split('; ').find((d) => d.startsWith(`${name} `)) || '').split(' ').slice(1);
const slotsOf = (html) => [...html.matchAll(/data-ads-slot="([A-Za-z]+)"/g)].map((m) => m[1]);
const AD_TRACE = /ad-slot|data-ads-slot|js\/ads\.js|css\/ads\.css|data-auto-|highperformanceformat|acscdn|example\.com/;

const OFF = sample({ ads: undefined });
// The two policy pages name the networks by themselves while ads are on. Everything else on them must stay as it was: this takes the
// advertising paragraphs, their lines in the contents list and the date of the text out again.
const quiet = (html) => html
  .replace(/<h3 id="[^"]*">Advertisements from [\s\S]*?(?=<p>Ads do not change what we write)/, '')
  .replace(/\n<h2 id="[^"]*">Advertising cookies \((?!Google)[\s\S]*?(?=\n<h2 id="[^"]*">Other services)/, '')
  .replace(/<li[^>]*><a href="#[^"]*">(?:Advertisements from [^<]*|Advertising cookies \((?!Google)[^<]*)<\/a><\/li>/g, '')
  .replace('<ol></ol>', '') // the contents list of the section that then has no line of its own
  .replace(/<p class="doc-updated">[^<]*<\/p>/, '');
const POLICIES = ['privacy', 'cookies'];

// The owner changes it in the app, so only its validity is fixed here, never what it holds.
test('the committed setting is valid', () => {
  assert.equal(checkAds(SITE.ads).ok, true);
});

test('off: every page is byte for byte what it is without the ads manager, whatever is stored behind the switches', () => {
  const masterOff = fullSetting(); masterOff.on = false;
  const pagesOff = fullSetting(); for (const k of PAGE_KINDS) pagesOff.pages[k] = false;
  const nothingSet = adsDefaults(); nothingSet.on = true; for (const k of PAGE_KINDS) nothingSet.pages[k] = true;
  const invalid = fullSetting(); invalid.units.postTop.phone.host = 'EVIL.example';
  const states = { 'the committed setting, switched off': { ...SITE.ads, on: false }, defaults: adsDefaults(), 'master switch off': masterOff, 'every page switch off': pagesOff, 'switches on, nothing set': nothingSet, 'a setting that fails the check': invalid, 'not an object': 'yes' };
  for (const [name, ads] of Object.entries(states)) {
    const got = sample({ ads });
    for (const k of Object.keys(OFF)) assert.equal(got[k], OFF[k], `${name}: ${k}`);
  }
  for (const [k, html] of Object.entries(OFF)) assert.doesNotMatch(html, AD_TRACE, `${k}: no trace of the ads manager`);
});

test('each page switch turns on its own pages and leaves every other page byte for byte unchanged', () => {
  for (const on of PAGE_KINDS) {
    const ads = fullSetting();
    for (const k of PAGE_KINDS) ads.pages[k] = k === on;
    const got = sample({ ads });
    for (const k of Object.keys(OFF)) {
      if (KIND[k] === on) { assert.notEqual(got[k], OFF[k], `${on}: ${k} carries ads`); assert.match(got[k], /js\/ads\.js/, `${on}: ${k}`); }
      else if (POLICIES.includes(k) && on !== 'papers') assert.equal(quiet(got[k]), quiet(OFF[k]), `${on} on: ${k} only names the networks`);
      else if (!POLICIES.includes(k)) assert.equal(got[k], OFF[k], `${on} on: ${k} is untouched`);
    }
  }
});

const ON = sample({ ads: fullSetting() });

test('on: the pages that never carry ads stay byte for byte the same (search, 404, contact, manage, authors, sitemap, RSS)', () => {
  for (const k of NEVER) assert.equal(ON[k], OFF[k], k);
});

test('on: an ad page differs from the off page only by its slots, one stylesheet, one script and its policy', () => {
  for (const k of Object.keys(KIND)) {
    const stripped = ON[k]
      .replace(/(?:\n *)?<div class="ad-slot[^>]*hidden><span class="ad-slot__label">Advertisements<\/span><div class="ad-slot__box"><\/div><\/div>/g, '')
      .replace(/<div class="rail-hold">([\s\S]*?<\/section>)<\/div>/, '$1')
      .replace(' data-ads-column=".post-main" data-ads-items=".rail-mod"', '')
      .replace('<link rel="stylesheet" href="/css/ads.css?v=bbbb2222" data-extra>\n', '')
      .replace(/\n<script src="\/js\/ads\.js\?v=aaaa1111" defer data-consent-key="mayobebros-cookie-consent" data-consent-event="mb:consent" data-content-event="mb:content"[^>]*><\/script>/, '')
      .replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, '');
    const same = POLICIES.includes(k) ? quiet : (x) => x;
    assert.equal(same(stripped), same(OFF[k].replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, '')), k);
  }
});

test('post: under the breadcrumbs, in the text, after the text and in the sidebar; the article itself is unchanged', () => {
  const h = ON.post;
  const slots = slotsOf(h);
  assert.equal(slots[0], 'postTop');
  assert.deepEqual(slots.slice(-3), ['postEnd', 'sideTop', 'sideEnd']);
  const inText = slots.filter((s) => s === 'postText');
  assert.equal(inText.length, 5, '16 paragraphs of 70 words: five in-text ads');
  assert.match(h, /<\/nav><\/div>\n {2}<div class="ad-slot ad-slot--postTop"[^>]*>.*<\/div>\n {2}<div class="post-layout wrap">/);
  const article = h.slice(h.indexOf('<div class="article-content" id="article">'), h.indexOf('<div class="post-end">'));
  assert.equal((article.match(/data-ads-slot="postText"/g) || []).length, 5, 'the in-text ads are inside the article');
  assert.match(article, /<\/div>\n {6}<div class="ad-slot ad-slot--postEnd"/, 'the end ad follows the article');
  const rail = h.match(/<aside class="post-rail"[\s\S]*?<\/aside>/)[0];
  assert.match(rail, /^<aside class="post-rail" aria-label="[^"]*" data-ads-column="\.post-main" data-ads-items="\.rail-mod">/);
  assert.match(rail, /<div class="rail-hold"><section class="rail-mod rail-stick"[\s\S]*?<\/section><div class="ad-slot ad-slot--sideEnd ad-slot--side"/, 'the last spot shares the place that stays in view with the progress box');
  assert.doesNotMatch(rail, /data-phone/);
  // contents list, JSON-LD and headings are those of the article without ads
  const ld = (x) => [...x.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.deepEqual(ld(h), ld(OFF.post));
  assert.equal(h.match(/<nav class="toc"[\s\S]*?<\/nav>/)[0], OFF.post.match(/<nav class="toc"[\s\S]*?<\/nav>/)[0]);
  // a post too short for an in-text ad still gets the others
  assert.deepEqual(slotsOf(ON.shortPost), ['postTop', 'postEnd', 'sideTop', 'sideEnd']);
});

test('home: one under the hero and the rest between sections, never two together', () => {
  const slots = slotsOf(ON.home);
  assert.deepEqual(slots, ['homeTop', 'homeMid', 'homeMid']); // this sample site has no label sections, so the second "between sections" place is not there
  assert.doesNotMatch(ON.home, /<div class="ad-slot__box"><\/div><\/div>\s*<div class="ad-slot/);
  const calm = sample({ ads: { ...fullSetting(), amount: 'light' } });
  assert.deepEqual(slotsOf(calm.home), ['homeTop', 'homeMid']);
  assert.match(ON.home, /<\/section><div class="ad-slot ad-slot--homeTop"|<\/section>\n<div class="ad-slot ad-slot--homeTop"/);
  assert.ok(ON.home.indexOf('data-ads-slot="homeTop"') < ON.home.indexOf('id="latest"'));
  assert.ok(ON.home.indexOf('data-ads-slot="homeMid"') > ON.home.indexOf('Explore our categories'));
});

test('listings: above the cards and between the cards and the page numbers, both outside the grid the pager swaps', () => {
  for (const k of ['category', 'category2', 'tag', 'allPosts', 'popular']) {
    const h = ON[k];
    assert.deepEqual(slotsOf(h), ['listTop', 'listEnd'], k);
    const wrap = h.slice(h.indexOf('<section class="section"><div class="wrap">'));
    const top = wrap.indexOf('data-ads-slot="listTop"'), grid = wrap.indexOf('<div class="grid'), end = wrap.indexOf('data-ads-slot="listEnd"'), nav = wrap.indexOf('<nav class="pagination"');
    assert.ok(top > 0 && top < grid && grid < end && end < nav, `${k}: top, cards, end, page numbers`);
    const gridHtml = wrap.slice(grid, end);
    assert.doesNotMatch(gridHtml.slice(0, gridHtml.lastIndexOf('</article>')), /ad-slot/, `${k}: no slot among the cards`);
    assert.match(wrap, /<\/article><\/div><div class="ad-slot ad-slot--listEnd"[^>]*><span[^>]*>Advertisements<\/span><div class="ad-slot__box"><\/div><\/div><nav class="pagination"/, `${k}: the slot is the one element between the grid and the page numbers`);
  }
  for (const k of ['emptyCategory', 'categories', 'labels', 'tags']) assert.deepEqual(slotsOf(ON[k]), ['listTop', 'listEnd'], `${k}: a list of one page ends with the slot`);
});

test('js/pager.js looks past the one slot between the cards and the page numbers', () => {
  const src = fs.readFileSync(path.join(ROOT, 'js', 'pager.js'), 'utf8');
  assert.match(src, /if \(before && before\.hasAttribute\('data-ads-slot'\)\) before = before\.previousElementSibling;/);
  assert.match(src, /var grid = before && before\.classList\.contains\('grid'\) \? before : null;/);
});

test('site pages and policies: one slot at the end; policies only with their own switch; never on the pages with a form', () => {
  assert.deepEqual(slotsOf(ON.about), ['pageEnd']);
  assert.deepEqual(slotsOf(ON.advertise), ['pageEnd']);
  assert.deepEqual(slotsOf(ON.privacy), ['legalEnd']);
  assert.match(ON.privacy, /<div class="ad-slot ad-slot--legalEnd"[^>]*>.*<\/div>\n {2}<\/div>\n {2}<aside class="doc-rail"/);
  for (const k of ['contact', 'manage']) assert.deepEqual(slotsOf(ON[k]), []);
  const ads = fullSetting(); ads.pages.legal = false;
  const got = sample({ ads });
  for (const k of POLICIES) assert.equal(quiet(got[k]), quiet(OFF[k]), k);
});

test('the script tag: after every other script, with the consent key, the two events and the automatic formats of that page', () => {
  const tag = (h) => (h.match(/<script src="\/js\/ads\.js[^>]*><\/script>/) || [''])[0];
  const auto = ` data-auto-socialbar="adsterra:socialbar:bar.example.com:ab/cd/ef/${KEY}.js" data-auto-popunder="adsterra:popunder:pop.example.com:ab/cd/ef/${KEY}.js" data-auto-autotag="adcash:autotag:abc1defg23"`;
  for (const k of ['home', 'post', 'category', 'about']) {
    assert.equal(tag(ON[k]), `<script src="/js/ads.js?v=aaaa1111" defer data-consent-key="mayobebros-cookie-consent" data-consent-event="mb:consent" data-content-event="mb:content"${auto}></script>`, k);
    assert.ok(ON[k].indexOf('js/ads.js') > ON[k].lastIndexOf('js/site.js'), `${k}: after js/site.js`);
    assert.match(ON[k], /<script src="\/js\/ads\.js[^>]*><\/script>\n<\/body>/, k);
  }
  assert.doesNotMatch(tag(ON.privacy), /data-auto-/, 'no automatic format on a policy');
  assert.match(tag(ON.privacy), /data-consent-key/);
  // nothing of a network is in the page itself: no network script tag, no inline script, no frame
  for (const [k, h] of Object.entries(ON)) {
    assert.doesNotMatch(h, /<script[^>]+src="(?:https?:)?\/\/(?!static\.cloudflareinsights\.com)[^"]*"/, `${k}: no third-party script tag beyond the analytics beacon`);
    assert.doesNotMatch(h, /atOptions|aclib|<script[^>]+src="(?:https?:)?\/\/[^"]*(?:highperformanceformat|example\.com)/, `${k}: the page only carries the fields`);
  }
});

/* ------------------------------------------------------------------ the policy of each page kind */
test('policy: with ads off, and on every page without a slot, it is today\'s policy byte for byte', () => {
  for (const k of Object.keys(OFF)) assert.equal(cspOf(sample({ ads: adsDefaults() })[k]), cspOf(OFF[k]), k);
  for (const k of NEVER) assert.equal(cspOf(ON[k]), cspOf(OFF[k]), `${k}: never widened`);
  for (const k of ['search', 'notFound']) {
    const csp = cspOf(ON[k]);
    for (const d of ['script-src', 'img-src', 'connect-src', 'frame-src']) assert.ok(!directive(csp, d).includes('https:'), `${k} ${d}`);
    assert.doesNotMatch(csp, /highperformanceformat|acscdn|example\.com/, k);
  }
});

// A network's advert may be a page of its own in a srcdoc or blank frame, and such a frame lives under THIS page's policy: its scripts
// (written in it, or from hosts nobody publishes) run only when the page allows them. A hash beside 'unsafe-inline' would switch it off.
const openedTo = (csp, k) => {
  const s = directive(csp, 'script-src');
  assert.ok(s.includes('https:') && s.includes("'unsafe-inline'"), `${k}: an advert's own scripts may run`);
  assert.ok(!s.some((x) => /^'(sha\d+|nonce)-/.test(x)), `${k}: no hash, which would switch 'unsafe-inline' off`);
  assert.ok(!s.includes("'unsafe-eval'"), k);
};
test('policy: a page with slots names the hosts of its own tags and lets an advert in a frame run; nothing else changes', () => {
  const ads = fullSetting();
  for (const a of Object.values(ads.auto)) { a.on = false; }
  const got = sample({ ads });
  for (const k of Object.keys(KIND)) {
    const before = cspOf(OFF[k]), after = cspOf(got[k]);
    const added = (d) => directive(after, d).filter((x) => !directive(before, d).includes(x));
    const hosts = k === 'home' || KIND[k] === 'page' || KIND[k] === 'legal' ? [`https://${HOST}`] : k === 'shortPost' ? [`https://${HOST}`, 'https://native.example.com'] : KIND[k] === 'post' ? [`https://${HOST}`, 'https://native.example.com', 'https://acscdn.com'] : [`https://${HOST}`, 'https://acscdn.com'];
    assert.deepEqual(added('script-src').sort(), [...hosts, 'https:', "'unsafe-inline'"].sort(), `${k}: script-src`);
    openedTo(after, k);
    for (const d of ['img-src', 'connect-src', 'frame-src', 'media-src']) assert.deepEqual(added(d), ['https:'], `${k} ${d}`);
    for (const d of ['default-src', 'style-src', 'font-src', 'object-src', 'base-uri', 'form-action']) assert.deepEqual(directive(after, d), directive(before, d), `${k} ${d} is unchanged`);
    for (const x of directive(before, 'script-src')) if (!x.startsWith("'sha256-")) assert.ok(directive(after, 'script-src').includes(x), `${k}: keeps ${x}`);
    assert.deepEqual(directive(after, 'object-src'), ["'none'"]);
    assert.deepEqual(directive(after, 'base-uri'), ["'self'"]);
    assert.deepEqual(directive(after, 'form-action'), ["'self'"]);
    assert.doesNotMatch(after, /'unsafe-eval'/, k);
    assert.ok(!/\*\s|\s\*(;|$)/.test(after.replace(/https:\/\/\*\./g, '')), `${k}: no bare wildcard`);
    assert.ok(got[k].indexOf('http-equiv="Content-Security-Policy"') < got[k].indexOf('<script'), `${k}: the policy comes before every script`);
  }
});

test('policy: a page that runs an automatic format names its hosts too; a policy page runs none', () => {
  for (const k of Object.keys(KIND)) {
    const script = directive(cspOf(ON[k]), 'script-src');
    openedTo(cspOf(ON[k]), k);
    if (KIND[k] === 'legal') assert.ok(!script.includes('https://pop.example.com'), k);
    else for (const h of ['https://bar.example.com', 'https://pop.example.com', 'https://acscdn.com']) assert.ok(script.includes(h), `${k}: ${h}`);
  }
  // automatic formats alone (no banner anywhere) still make the page an ad page
  const ads = adsDefaults();
  ads.on = true; ads.pages.post = true;
  ads.auto.autotag = { on: true, tag: { network: 'adcash', format: 'autotag', zone: 'abc1defg23' } };
  const got = sample({ ads });
  assert.deepEqual(slotsOf(got.post), []);
  assert.match(got.post, /<script src="\/js\/ads\.js[^>]* data-auto-autotag="adcash:autotag:abc1defg23"><\/script>/);
  assert.ok(directive(cspOf(got.post), 'script-src').includes('https://acscdn.com'));
  assert.equal(got.home, OFF.home);
});

test('AdSense is a separate system: its markup and hosts are the same with the ads manager on or off', () => {
  const adsense = { client: 'ca-pub-1234567890123456', autoAds: true, sidebarSlot: '1234567890' };
  const a = sample({ adsense, ads: undefined }), b = sample({ adsense, ads: fullSetting() });
  assert.match(a.post, /<ins class="adsbygoogle"/);
  assert.match(a.post, /<body class="page-post" data-ads="1">/);
  const ins = (h) => h.match(/<section class="rail-mod rail-ad"[\s\S]*?<\/section>/)[0];
  assert.equal(ins(b.post), ins(a.post));
  assert.match(b.post, /<body class="page-post" data-ads="1">/);
  for (const x of directive(cspOf(a.post), 'script-src')) if (!x.startsWith("'sha256-")) assert.ok(directive(cspOf(b.post), 'script-src').includes(x), x);
  assert.equal(b.search, a.search);
  assert.equal(b.notFound, a.notFound);
  assert.equal(fs.readFileSync(path.join(ROOT, 'js', 'site.js'), 'utf8').includes('adsbygoogle.js?client='), true, 'js/site.js still loads AdSense its own way');
});

test('the owner\'s real units: printed as fields, the same unit repeating in the text, and the policy names the hosts that were stored', () => {
  const s = adsDefaults();
  s.on = true; s.pages.post = true; s.layout = 'manual'; s.amount = 'more';
  const b300 = parseTag(REAL.bannerOf(...REAL.others[1])).tag;
  s.units.postTop = { phone: parseTag(REAL.banner).tag, desktop: parseTag(REAL.bannerOf(...REAL.others[0])).tag };
  s.units.postText = { phone: b300, desktop: b300 };
  s.units.postEnd = { phone: parseTag(REAL.native).tag, desktop: { ...parseTag(REAL.adcashBanner).tag, width: 336, height: 280 } };
  s.units.sideTop = { phone: null, desktop: parseTag(REAL.bannerOf(...REAL.others[2])).tag };
  assert.deepEqual(checkAds(s), { ok: true, errors: {} });
  const cspOf = (h) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(h)[1];
  const scriptSrc = (h) => /script-src ([^;]*)/.exec(cspOf(h))[1].split(' ');
  let h = sample({ ads: s }).post;
  assert.match(h, /data-ads-slot="postTop" data-phone="adsterra:banner:bauval\.org:22\/47d45d18625ad46ec8c6be073f68eeb2:47d45d18625ad46ec8c6be073f68eeb2:320x50" data-desktop="adsterra:banner:bauval\.org:22\/d4eff03597eb2e4279de5f2886ee53be:d4eff03597eb2e4279de5f2886ee53be:728x90"/);
  assert.ok(h.match(/data-ads-slot="postText" data-phone="adsterra:banner:bauval\.org:22\/74cc6eb38da2e302f655d61ae1b2ce10:74cc6eb38da2e302f655d61ae1b2ce10:300x250"/g).length >= 5, 'the one 300x250 unit repeats in the text');
  assert.match(h, /data-ads-slot="postEnd" data-phone="adsterra:native:bauval\.org:21\/08f27b7926eb9d15b3bbf7f10b8051c3:08f27b7926eb9d15b3bbf7f10b8051c3" data-desktop="adcash:banner:12594038:336x280"/);
  assert.match(h, /data-ads-slot="sideTop" data-desktop="adsterra:banner:bauval\.org:22\/271d3414ae1f5debc2d8acc348c22534:271d3414ae1f5debc2d8acc348c22534:160x600"/);
  assert.ok(scriptSrc(h).includes('https://bauval.org') && scriptSrc(h).includes('https://acscdn.com'));
  assert.equal(scriptSrc(h).includes('https://abscloud.org'), false, 'a host no unit of this page uses is not named');
  s.auto.popunder = { on: true, tag: parseTag(REAL.popunder, 'popunder').tag };
  s.auto.socialBar = { on: true, tag: parseTag(REAL.socialBar, 'socialbar').tag };
  assert.deepEqual(checkAds(s), { ok: true, errors: {} });
  h = sample({ ads: s }).post;
  assert.match(h, /data-auto-socialbar="adsterra:socialbar:bauval\.org:14\/ece6a49dfc1438335764d75a9b67c3e1" data-auto-popunder="adsterra:popunder:abscloud\.org:1\/43145ed464cbf26e18acc56c40cd5238"/);
  assert.ok(scriptSrc(h).includes('https://abscloud.org'), 'the Popunder comes from its own host');
  assert.doesNotMatch(h, /<script[^>]+src="[^"]*(?:bauval|abscloud|acscdn)/, 'no network script is printed: js/ads.js adds them after Accept');
  openedTo(cspOf(h), 'the real units');
});

/* ------------------------------------------------------------------ video adverts */
const VIDEO_HTML = `${LONG}\n<figure class="video-figure" id="video-1">\n<video controls playsinline preload="none"><source src="/assets/video/a.mp4" type="video/mp4">Your browser cannot play this video.</video>\n</figure>\n${para(70, 99)}`;
const TUBE_HTML = `${LONG}\n<figure class="video-figure video-embed" id="video-1" data-video-embed data-provider="youtube" data-embed-id="dQw4w9WgXcQ" data-title="A film"><button class="video-load" type="button">Play</button></figure>\n${para(70, 99)}`;
const postWith = (html, ads) => renderer({ ads }).post({ ...POSTS[0], html }, 0);
const policyOf = (h) => Object.fromEntries(/<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(h)[1].split('; ').map((d) => { const [name, ...rest] = d.split(' '); return [name, rest]; }));
const VIDEO_TAG = /<script src="\/js\/ads-video\.js\?v=[^"]*" defer data-consent-key="mayobebros-cookie-consent" data-videos="\.video-figure video" data-visit-key="mayobebros-ad-video-visit" data-last-key="mayobebros-ad-video-last" data-tag="adcash:vast:12594734" data-skip-after="5" data-every-minutes="10" data-per-visit="3" data-min-seconds="60"><\/script>/;
const videoOnly = () => { const s = adsDefaults(); s.on = true; s.pages.post = true; s.video = { ...s.video, on: true, tag: { network: 'adcash', format: 'vast', zone: '12594734' } }; return s; };

test('video adverts off: an article with a video is byte for byte what it is without the ads manager', () => {
  const plain = postWith(VIDEO_HTML, undefined);
  const masterOff = videoOnly(); masterOff.on = false;
  const pageOff = videoOnly(); pageOff.pages.post = false;
  const switchOff = videoOnly(); switchOff.video.on = false;
  const broken = videoOnly(); broken.video.minSeconds = -1;
  for (const [name, s] of Object.entries({ defaults: adsDefaults(), masterOff, pageOff, switchOff, broken })) assert.equal(postWith(VIDEO_HTML, s), plain, name);
  assert.doesNotMatch(plain, /ads-video|youradexchange|data-tag=|ads\.css/);
  assert.deepEqual(policyOf(plain)['media-src'], ["'self'"]);
});

test('video adverts on: only an article with a video of the site\'s own loads the client; the rest of the page is untouched', () => {
  const s = videoOnly();
  const plain = postWith(VIDEO_HTML, undefined), on = postWith(VIDEO_HTML, s);
  assert.match(on, VIDEO_TAG);
  assert.equal(on.match(/ads-video\.js/g).length, 1);
  assert.ok(on.indexOf('js/ads-video.js') > on.indexOf('js/site.js'), 'after the script that makes the players');
  assert.match(on, /<link rel="stylesheet" href="\/css\/ads\.css[^"]*" data-extra>/);
  assert.doesNotMatch(on, /js\/ads\.js/, 'no banner on this page: the banner script is not loaded');
  const strip = (h) => h.replace(VIDEO_TAG, '').replace(/\n?<link rel="stylesheet" href="\/css\/ads\.css[^"]*" data-extra>/, '').replace(/<meta http-equiv="Content-Security-Policy" content="[^"]*">/, '');
  assert.equal(strip(on).replace(/\n\n/g, '\n'), strip(plain).replace(/\n\n/g, '\n'), 'nothing else differs: no markup is added around the video');
  assert.doesNotMatch(on, /<script[^>]+src="[^"]*youradexchange|<video[^>]+src="https?:/);
  // no such video: nothing
  for (const [name, html] of Object.entries({ youtube: TUBE_HTML, none: LONG })) {
    const h = postWith(html, s);
    assert.equal(h, postWith(html, undefined), `${name}: the page is what it is without ads`);
    assert.doesNotMatch(h, /ads-video/);
  }
  // other page kinds never, whatever they hold
  const all = sample({ ads: fullSetting() });
  for (const k of Object.keys(all)) assert.doesNotMatch(all[k], /ads-video/, `${k}: its article has no video of its own`);
});

test('policy for video adverts: only that article opens connections, media and pictures to https; scripts stay as they are', () => {
  const plain = policyOf(postWith(VIDEO_HTML, undefined)), on = policyOf(postWith(VIDEO_HTML, videoOnly()));
  assert.deepEqual(on['script-src'], plain['script-src'], 'script-src is unchanged: the client is the site\'s own file');
  assert.deepEqual(on['frame-src'], plain['frame-src']);
  assert.deepEqual(on['media-src'], ["'self'", 'https:']);
  assert.deepEqual(on['connect-src'].filter((x) => !plain['connect-src'].includes(x)), ['https://youradexchange.com', 'https:']);
  assert.deepEqual(on['img-src'].filter((x) => !plain['img-src'].includes(x)), plain['img-src'].includes('https:') ? [] : ['https:']);
  for (const d of ['default-src', 'style-src', 'font-src', 'object-src', 'base-uri', 'form-action']) assert.deepEqual(on[d], plain[d], d);
  assert.doesNotMatch(on['script-src'].join(' '), /unsafe-inline|unsafe-eval|^https:$/);
  assert.equal(on['script-src'].includes('https:'), false);
  // a page without a slot keeps media-src 'self'; a page with one opens it, for an advert that is a video
  const all = sample({ ads: fullSetting() });
  for (const k of Object.keys(all)) { const m = /media-src ([^;"]*)/.exec(all[k]); if (m) assert.equal(m[1], k in KIND ? "'self' https:" : "'self'", k); }
  assert.deepEqual(policyOf(postWith(TUBE_HTML, videoOnly()))['media-src'], ["'self'"], 'a YouTube article too');
  // banners and video together: both scripts, both widenings
  const both = postWith(VIDEO_HTML, fullSetting());
  assert.match(both, /js\/ads\.js/);
  assert.match(both, VIDEO_TAG);
  assert.ok(both.indexOf('js/ads-video.js') > both.indexOf('js/ads.js'));
});

test('the top slot of an article does not undo the rule that pulls the article up to its breadcrumbs', () => {
  // css/style.css: ".post-crumbs + .post-layout { padding-top: ... }". The slot is printed between the two, so ads.css repeats the rule for
  // that order; without it an article with ads on (even before Accept, the slot still hidden) sits 16 to 25 px lower than with ads off.
  const style = fs.readFileSync(path.join(ROOT, 'css', 'style.css'), 'utf8'), ads = fs.readFileSync(path.join(ROOT, 'css', 'ads.css'), 'utf8');
  const own = /\.post-crumbs \+ \.post-layout \{ padding-top: ([^;}]+); \}/.exec(style);
  assert.ok(own, 'style.css still has the rule');
  assert.ok(ads.includes(`.post-crumbs + .ad-slot + .post-layout { padding-top: ${own[1]}; }`), 'ads.css carries the same value for crumbs, slot, article');
  const h = renderer({ ads: fullSetting() }).post(POSTS[0], 0);
  assert.match(h, /<div class="post-crumbs wrap">.*<\/div>\s*<div class="ad-slot ad-slot--postTop"[^>]*hidden>.*?<\/div><\/div>\s*<div class="post-layout wrap">/s);
});

test('the shared files are the pinned ones (the Wildlife Universe copies must be the same bytes)', () => {
  const sha = (f) => createHash('sha256').update(fs.readFileSync(path.join(ROOT, f))).digest('hex');
  const pins = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts', 'tests', 'fixtures', 'ads-shared.json'), 'utf8'));
  assert.deepEqual({ 'ads-config.mjs': sha('scripts/lib/ads-config.mjs'), 'ads-render.mjs': sha('scripts/lib/ads-render.mjs'), 'ads.js': sha('js/ads.js'), 'ads-video.js': sha('js/ads-video.js') }, pins, 'a shared file changed: copy it to the other site and update scripts/tests/fixtures/ads-shared.json and tools/tests/ads-shared.json there');
});

test('the stylesheet: hidden slots take no room, banners are centred, print hides them', () => {
  const css = fs.readFileSync(path.join(ROOT, 'css', 'ads.css'), 'utf8');
  assert.match(css, /\.ad-slot\[hidden\] \{ display: none; \}/);
  assert.doesNotMatch(css, /is-armed/, 'no slot waits for the viewport any more');
  assert.match(css, /\.ad-slot \{[^}]*align-items: center/);
  assert.match(css, /@media print \{ \.ad-slot \{ display: none !important; \} \}/);
  assert.match(css, /color: var\(--text-3\)/, 'the label follows the light and dark themes');
  assert.doesNotMatch(css, /url\(|@import/);
});

/* ------------------------------------------------------------------ the automatic layout, on this site's own pages */
const pooled = (over = {}) => { const s = { ...adsDefaults(), on: true, pool: [parseTag(REAL.banner).tag, ...REAL.others.map((o) => parseTag(REAL.bannerOf(...o)).tag), { ...parseTag(REAL.adcashBanner).tag, width: 300, height: 250 }], ...over }; for (const k of PAGE_KINDS) s.pages[k] = true; return s; };

test('automatic: five ads added once are enough for every page of the site, and a post gets both networks', () => {
  const got = sample({ ads: pooled() });
  assert.deepEqual(slotsOf(got.post), ['postTop', 'postText', 'postText', 'postText', 'postEnd', 'sideTop', 'sideMiddle', 'sideEnd']);
  assert.deepEqual(slotsOf(got.home), ['homeTop', 'homeMid'], 'balanced: two between sections, and this sample has one of those places');
  for (const k of LISTINGS) assert.deepEqual(slotsOf(got[k]), ['listTop', 'listEnd'], k);
  assert.deepEqual([slotsOf(got.about), slotsOf(got.privacy)], [['pageEnd'], ['legalEnd']]);
  const nets = new Set([...got.post.matchAll(/data-phone="(\w+):/g)].map((m) => m[1]));
  assert.deepEqual([...nets].sort(), ['adcash', 'adsterra']);
  for (const k of NEVER) assert.equal(got[k], OFF[k], k);
});

test('beside a post: on a phone the spots lie between the column\'s own boxes, never two together', () => {
  const all = ['top', 'middle', 'low', 'end'];
  const h = sample({ ads: pooled({ side: { phone: all, desktop: all } }) }).post;
  const rail = h.match(/<aside class="post-rail"[\s\S]*?<\/aside>/)[0];
  const order = [...rail.matchAll(/class="rail-mod (rail-[a-z]+)|data-ads-slot="(side[A-Z][a-z]+)"/g)].map((m) => m[1] || m[2]);
  assert.deepEqual(order.filter((x) => /^side/.test(x)), ['sideTop', 'sideMiddle', 'sideLow', 'sideEnd']);
  order.forEach((x, i) => { if (/^side/.test(x)) assert.match(order[i - 1] || '', /^rail-/, `${x} follows a box of the site`); });
  assert.doesNotMatch(sample({ ads: pooled({ side: { phone: [], desktop: [] } }) }).post, /ad-slot--side|data-ads-column|rail-hold/);
});

test('policies: while ads are on both pages name every network by themselves, say it honestly, and lose the part again when ads go off', () => {
  const got = sample({ ads: fullSetting() });
  for (const k of POLICIES) {
    assert.match(got[k], /Adsterra and Adcash/, k);
    assert.doesNotMatch(got[k], /\{\{/, k);
    assert.doesNotMatch(OFF[k], /Adsterra|Adcash|\{\{/, k);
  }
  assert.match(got.privacy, /may play before one of our own videos/);
  assert.match(got.privacy, /may lie over a corner of the page or open a page of its own/);
  const plain = sample({ ads: pooled() });
  assert.doesNotMatch(plain.privacy, /before one of our own videos|open a page of its own/, 'only what is really on');
  const other = sample({ ads: pooled({ pool: [...pooled().pool, OTHER(320, 50, 'A-ADS')] }) });
  assert.match(other.cookies, /Adsterra, Adcash and A-ADS/);
});

test('a platform\'s site check line stands in the head of every page as soon as it is saved, also with ads off', () => {
  const got = sample({ ads: { ...adsDefaults(), verify: [{ name: 'monetag', content: 'a1b2c3d4e5' }] } });
  for (const [k, h] of Object.entries(got)) if (k !== 'sitemap') assert.equal(h.split('<meta name="monetag" content="a1b2c3d4e5">').length, 2, k);
  assert.equal(got.home.replace('\n<meta name="monetag" content="a1b2c3d4e5">', ''), OFF.home);
});

test('another platform: the page that shows its ad names its script host and allows the scripts it pulls in', () => {
  const got = sample({ ads: pooled({ pool: [OTHER()] }) });
  const csp = cspOf(got.about);
  assert.ok(directive(csp, 'script-src').includes('https://a.example.net'));
  openedTo(csp, 'another platform');
});

test('a slot written into a post or a page is not a slot: only the build prints them', () => {
  const evil = '<div DATA-ADS-SLOT="x" data-phone="other:banner:300x250:W10" data-desktop="other:banner:300x250:W10"><div></div></div>';
  for (const [text, isHtml] of [[evil, true], [`Words.\n\n${evil}\n\nMore.`, false]]) assert.doesNotMatch(bodyFacts(text, isHtml).html, /data-ads-/i);
  const about = PAGES.find((p) => p.slug === 'about');
  assert.doesNotMatch(renderer({ ads: undefined }).staticPage({ ...about, html: `${about.html}${evil}` }), /data-ads-slot/i);
});

test('the past papers list runs no automatic format, whatever is switched on; its slots stay', () => {
  const src = fs.readFileSync(path.join(ROOT, 'scripts/lib/render.mjs'), 'utf8');
  assert.match(src, /papersOn \? \{ adsQuiet: true,/);
  assert.match(src, /'listing' : '', \{ auto: !meta\.adsQuiet \}\)/);
});
