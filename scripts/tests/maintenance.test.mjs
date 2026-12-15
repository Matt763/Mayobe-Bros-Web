// Under construction mode (scripts/lib/maintenance.mjs, css/maintenance.css, js/maintenance.js, docs/under-construction.md).
//   node --no-warnings --test scripts/tests/maintenance.test.mjs
// The setting, the build's cover pass (what is covered, what always stays normal), the page itself (policy, no style attributes, no outside
// request, honest search tags), the stylesheet (keyframes, motion rules, reduced motion, weight) and two real builds into a scratch folder.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRenderer } from '../lib/render.mjs';
import { maintenanceSetting, coverOutput, parseEntry, withGeneratedBlock, KEEP_NORMAL, MAINTENANCE_FIXED } from '../lib/maintenance.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SITE = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const CSS = read('css/maintenance.css');
const JS = read('js/maintenance.js');

const CATS = [
  { slug: 'educational', name: 'Education', labels: [{ slug: 'study-tips', name: 'Study tips' }], empty: false, image: '' },
  { slug: 'business-ideas', name: 'Business Ideas', labels: [], empty: false, image: '' },
];
const POSTS = [
  { slug: 'a-guide', path: '/post/educational/study-tips/a-guide/' },
  { slug: 'other-post', path: '/post/business-ideas/other-post/' },
];
const R = createRenderer({ config: SITE, categories: CATS, posts: [], pages: [], authors: [], versions: {} });
const TITLE = 'We are making the site better';
const MSG = 'Mayobe Bros is being updated. The articles will be back in a few minutes.';
const page = (over = {}) => R.maintenancePage({ path: '/', title: TITLE, message: MSG, eta: '', contactHref: '/contact/', ...over });

/* ------------------------------------------------------------------ the setting */
test('setting: defaults are off and read as a full-site cover when switched on', () => {
  const s = maintenanceSetting(undefined);
  assert.deepEqual(s.errors, []);
  assert.equal(s.enabled, false);
  assert.equal(s.scope, 'site');
  assert.ok(s.title && s.message);
  const on = maintenanceSetting({ enabled: true });
  assert.equal(on.enabled, true);
  assert.equal(on.scope, 'site');
});

test('setting: the shipped site.config.json key is valid and off', () => {
  assert.ok(SITE.maintenance, 'site.config.json has a "maintenance" key');
  const s = maintenanceSetting(SITE.maintenance, { posts: POSTS, categories: CATS });
  assert.deepEqual(s.errors, []);
  assert.equal(s.enabled, false, 'the committed site is not in maintenance mode');
});

test('setting: wrong types and unknown keys are errors that name the problem', () => {
  const msgs = (raw) => maintenanceSetting(raw).errors.map((e) => e.join(' '));
  assert.ok(msgs('on').some((m) => /must be an object/.test(m)));
  assert.ok(msgs({ enabled: 'yes' }).some((m) => /"enabled" must be true or false/.test(m)));
  assert.ok(msgs({ scope: 'everything' }).some((m) => /"scope" must be "site"/.test(m)));
  assert.ok(msgs({ pages: '/' }).some((m) => /"pages" must be a list/.test(m)));
  assert.ok(msgs({ title: 5 }).some((m) => /"title" must be text/.test(m)));
  assert.ok(msgs({ title: '' }).some((m) => /"title" cannot be empty/.test(m)));
  assert.ok(msgs({ message: 'x'.repeat(301) }).some((m) => /"message" is 301 characters/.test(m)));
  assert.ok(msgs({ eta: 'x'.repeat(81) }).some((m) => /"eta" is 81 characters/.test(m)));
  assert.ok(msgs({ colour: 'blue' }).some((m) => /unknown key "colour"/.test(m)));
  // a string "false" would otherwise be read as on by a loose check: it must be refused, never guessed
  assert.equal(maintenanceSetting({ enabled: 'false' }).enabled, false);
});

test('setting: every "pages" entry is checked and the bad one is named', () => {
  const bad = (pages, ctx = { posts: POSTS, categories: CATS }, extra = {}) => maintenanceSetting({ enabled: true, scope: 'pages', pages, ...extra }, ctx).errors.map((e) => e.join(' '));
  assert.deepEqual(bad(['/', '/about/', 'post:a-guide', '/post/*', '/category/educational/*']), []);
  assert.ok(bad(['/nope/']).some((m) => m.includes('"/nope/"') && /is not known/.test(m)));
  assert.ok(bad(['post:Bad Slug']).some((m) => m.includes('"post:Bad Slug"')));
  assert.ok(bad(['/category/educational/']).some((m) => m.includes('"/category/educational/"')));
  assert.ok(bad(['/post/']).some((m) => m.includes('"/post/"')), '/post/ is written /post/* (the articles are not covered)');
  assert.ok(bad([5]).some((m) => /is not known/.test(m)));
  assert.ok(bad(['/', '/']).some((m) => /listed twice/.test(m)));
  assert.ok(bad(['post:missing']).some((m) => m.includes('"post:missing"') && /no published post/.test(m)));
  assert.ok(bad(['/category/ghost/*']).some((m) => m.includes('"/category/ghost/*"') && /no category "ghost"/.test(m)));
  assert.ok(bad([]).some((m) => /"pages" is empty/.test(m)));
  // a post or category that is not there only matters while it is covered: a draft in the list does not stop an ordinary build
  const off = maintenanceSetting({ enabled: false, scope: 'pages', pages: ['post:missing'] }, { posts: POSTS, categories: CATS });
  assert.deepEqual(off.errors, []);
  // but the shape of an entry is always checked
  assert.ok(maintenanceSetting({ enabled: false, pages: ['bogus'] }).errors.length);
});

test('setting: the command line flag wins over the file', () => {
  const file = { enabled: false, scope: 'pages', pages: ['/'] };
  const site = maintenanceSetting(file, { flag: 'site' });
  assert.equal(site.enabled, true);
  assert.equal(site.scope, 'site', '--maintenance=site covers every page whatever the file says');
  assert.deepEqual(site.errors, []);
  const off = maintenanceSetting({ enabled: true, scope: 'site' }, { flag: 'off' });
  assert.equal(off.enabled, false);
  const unknown = maintenanceSetting({}, { flag: 'maybe' });
  assert.ok(unknown.errors.some((e) => e[0] === '--maintenance' && /"maybe" is not known/.test(e[1])));
});

test('entries: parseEntry reads the five forms and nothing else', () => {
  assert.deepEqual(parseEntry('post:a-guide'), { kind: 'post', slug: 'a-guide' });
  assert.deepEqual(parseEntry('/post/*'), { kind: 'listing' });
  assert.deepEqual(parseEntry('/category/educational/*'), { kind: 'category', slug: 'educational' });
  for (const p of MAINTENANCE_FIXED) assert.deepEqual(parseEntry(p), { kind: 'page', path: p });
  for (const x of ['', '/', '/post/', '/post/*/', 'post:', '/category/*', '/category/a/b/*', '/manage/', '/privacy-policy/', null, 3]) {
    if (x === '/') continue; // "/" is a fixed address
    assert.equal(parseEntry(x), null, String(x));
  }
});

/* ------------------------------------------------------------------ the cover pass */
const REAL = (name) => `<!doctype html><html><head><title>REAL ${name}</title></head><body>real</body></html>`;
const STUB = '<!doctype html><html><head><meta http-equiv="refresh" content="0;url=/post/educational/study-tips/a-guide/"><link rel="canonical" href="https://mayobebros.com/x/"></head></html>';
const FILES = {
  html: [
    'index.html', '404.html', 'about/index.html', 'contact/index.html', 'advertise/index.html', 'popular/index.html', 'popular/page/2/index.html', 'rss/index.html', 'search/index.html', 'sitemap/index.html',
    'post/index.html', 'post/page/2/index.html', 'post/page/3/index.html',
    'post/educational/study-tips/a-guide/index.html', 'post/business-ideas/other-post/index.html',
    'category/educational/index.html', 'category/educational/page/2/index.html', 'category/educational/study-tips/index.html', 'category/educational/results/csee/index.html',
    'category/business-ideas/index.html', 'label/x/index.html', 'tag/x/index.html', 'author/mclean-mbaga/index.html', 'authors/index.html',
  ],
  normal: ['manage/index.html', 'newsletter/index.html', 'privacy-policy/index.html', 'terms-of-service/index.html', 'cookie-policy/index.html', 'comment-policy/index.html', 'ai-use-terms/index.html'],
  stub: ['old-name/index.html', 'post/educational/old-slug/index.html'],
  other: ['results-shell.html', 'sitemap.xml', 'pages-sitemap1.xml', 'feed.xml', 'robots.txt', 'data/search.json', 'css/style.css', 'js/site.js', 'assets/img/x.webp', 'ads.txt', 'CNAME'],
};
function sample() {
  const out = new Map();
  for (const f of [...FILES.html, ...FILES.normal]) out.set(f, REAL(f));
  for (const f of FILES.stub) out.set(f, STUB);
  for (const f of FILES.other) out.set(f, `OTHER ${f}`);
  return out;
}
const covered = (before, after) => [...after.keys()].filter((f) => after.get(f) !== before.get(f)).sort();
const setting = (over) => ({ enabled: true, scope: 'site', pages: [], ...over });
function run(over) {
  const before = sample();
  const out = sample();
  const render = (o) => R.maintenancePage({ ...o, title: TITLE, message: MSG, eta: '' });
  const res = coverOutput(out, setting(over), { posts: POSTS, render, contactMailto: 'mailto:team@example.com' });
  return { before, out, res, changed: covered(before, out) };
}

test('cover: switched off changes nothing', () => {
  const { changed, res } = run({ enabled: false });
  assert.deepEqual(changed, []);
  assert.equal(res.covered, 0);
});

test('cover: scope "site" replaces every public page and only those', () => {
  const { changed, out, before, res } = run({});
  assert.deepEqual(changed, [...FILES.html].sort(), 'exactly the ordinary pages are covered');
  assert.equal(res.covered, FILES.html.length);
  assert.equal(res.kept, FILES.normal.length + FILES.stub.length, 'the pages left as built are counted');
  for (const f of changed) assert.match(out.get(f), /class="mt-page"/, f);
  // the 404 page is covered too (a missing address must show the same notice), and is the only one told noindex
  assert.match(out.get('404.html'), /<meta name="robots" content="noindex, noarchive">/);
  assert.equal(out.get('404.html').includes('rel="canonical"'), true);
  assert.ok(before.has('404.html'));
});

test('cover: the email-link pages, the legal pages, redirects, the shell and every non-HTML file stay exactly as built', () => {
  const { out, before } = run({});
  for (const f of FILES.normal) assert.equal(out.get(f), before.get(f), `${f} stays normal`);
  for (const f of FILES.stub) assert.equal(out.get(f), before.get(f), `${f} (redirect) stays`);
  for (const f of FILES.other) assert.equal(out.get(f), before.get(f), `${f} untouched`);
  assert.deepEqual([...out.keys()].sort(), [...before.keys()].sort(), 'no file is added or removed');
  // the list of exceptions is the one the owner asked for
  assert.deepEqual([...KEEP_NORMAL].sort(), ['ai-use-terms', 'comment-policy', 'cookie-policy', 'manage', 'newsletter', 'privacy-policy', 'terms-of-service']);
});

test('cover: every covered page keeps its own canonical address and asks only for "noarchive"', () => {
  const { out, changed } = run({});
  for (const f of changed) {
    if (f === '404.html') continue;
    const h = out.get(f);
    const addr = f === 'index.html' ? '/' : `/${f.replace(/index\.html$/, '')}`;
    assert.ok(h.includes(`<link rel="canonical" href="https://mayobebros.com${addr}">`), `${f} canonical is ${addr}`);
    assert.ok(h.includes('<meta name="robots" content="noarchive">'), `${f} robots`);
    assert.doesNotMatch(h, /noindex|nofollow/i, `${f} must not drop out of the index`);
  }
});

test('cover: while /contact/ is covered, the page offers the team address instead of a dead link', () => {
  const all = run({});
  assert.ok(all.out.get('index.html').includes('href="mailto:team@example.com"'));
  assert.ok(!all.out.get('index.html').includes('href="/contact/"'));
  const some = run({ scope: 'pages', pages: ['/'] });
  assert.ok(some.out.get('index.html').includes('href="/contact/"'), '/contact/ still works, so the page links to it');
  assert.ok(!some.out.get('index.html').includes('mailto:'));
});

test('cover: scope "pages" covers only the entries named', () => {
  assert.deepEqual(run({ scope: 'pages', pages: ['/'] }).changed, ['index.html']);
  assert.deepEqual(run({ scope: 'pages', pages: ['/about/', '/contact/'] }).changed, ['about/index.html', 'contact/index.html']);
  assert.deepEqual(run({ scope: 'pages', pages: ['/popular/'] }).changed, ['popular/index.html'], 'a fixed address is that page only, not its pager pages');
  assert.deepEqual(run({ scope: 'pages', pages: ['/search/', '/rss/', '/advertise/'] }).changed, ['advertise/index.html', 'rss/index.html', 'search/index.html']);
});

test('cover: "post:<slug>" is that one article at its real address', () => {
  assert.deepEqual(run({ scope: 'pages', pages: ['post:a-guide'] }).changed, ['post/educational/study-tips/a-guide/index.html']);
  assert.deepEqual(run({ scope: 'pages', pages: ['post:other-post'] }).changed, ['post/business-ideas/other-post/index.html']);
  const { out } = run({ scope: 'pages', pages: ['post:a-guide'] });
  assert.ok(out.get('post/educational/study-tips/a-guide/index.html').includes('href="https://mayobebros.com/post/educational/study-tips/a-guide/"'));
});

test('cover: "/post/*" is the list of all articles and its pager pages, never an article', () => {
  assert.deepEqual(run({ scope: 'pages', pages: ['/post/*'] }).changed, ['post/index.html', 'post/page/2/index.html', 'post/page/3/index.html']);
});

test('cover: "/category/<slug>/*" is that category, its pages, labels and sections, never an article or another category', () => {
  assert.deepEqual(run({ scope: 'pages', pages: ['/category/educational/*'] }).changed, [
    'category/educational/index.html', 'category/educational/page/2/index.html', 'category/educational/results/csee/index.html', 'category/educational/study-tips/index.html',
  ]);
  assert.deepEqual(run({ scope: 'pages', pages: ['/category/business-ideas/*'] }).changed, ['category/business-ideas/index.html']);
});

test('cover: entries add up and the pages an entry names but the build did not write are simply absent', () => {
  const r = run({ scope: 'pages', pages: ['/', 'post:a-guide', '/post/*'] });
  assert.equal(r.changed.length, 5);
  // a covered post is not in the build (a draft): nothing is created for it
  const none = run({ scope: 'pages', pages: ['post:gone-post'] });
  assert.deepEqual(none.changed, []);
});

test('cover: scope "pages" never touches the legal pages or email links even when an entry would match them', () => {
  const r = run({ scope: 'pages', pages: ['/', '/about/', '/contact/', '/post/*', '/category/educational/*'] });
  for (const f of [...FILES.normal, ...FILES.stub, ...FILES.other]) assert.equal(r.out.get(f), r.before.get(f), f);
});

/* ------------------------------------------------------------------ the page */
const sha = (s) => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`;
const csp = (h) => /<meta http-equiv="Content-Security-Policy" content="([^"]*)"/.exec(h)?.[1] || '';

test('page: one h1 that is the configured title, the same text in <title>, English, a message and a way to get in touch', () => {
  const h = page({ title: 'Back soon', message: 'A short note.' });
  assert.equal((h.match(/<h1\b/g) || []).length, 1);
  assert.match(h, /<h1 class="mt-title">Back soon<\/h1>/);
  assert.match(h, /<title>Back soon<\/title>/);
  assert.match(h, /<html lang="en">/);
  assert.match(h, /<p class="mt-message">A short note\.<\/p>/);
  assert.match(h, /<nav class="mt-links" aria-label="Get in touch">/);
  assert.match(h, />Contact us<\/span>/);
  assert.match(page({ contactHref: 'mailto:team@example.com' }), />Email us<\/span>/);
  for (const [k, label] of [['whatsapp', 'WhatsApp channel'], ['facebook', 'Facebook']]) {
    if (/^https:\/\//.test(SITE.social?.[k] || '')) assert.ok(page().includes(`>${label}</span>`), label);
  }
});

test('page: the "Back by" line appears only when there is a time to give, and everything typed is escaped', () => {
  assert.doesNotMatch(page(), /mt-eta/);
  const h = page({ eta: 'Today, 18:00' });
  assert.match(h, /<p class="mt-eta">[\s\S]*Back by <strong>Today, 18:00<\/strong>/);
  const evil = page({ title: '<img src=x onerror=alert(1)>', message: '"><script>alert(2)</script>', eta: '<b>soon</b>' });
  assert.doesNotMatch(evil, /<img src=x/);
  assert.doesNotMatch(evil, /<script>alert/);
  assert.doesNotMatch(evil, /<b>soon<\/b>/);
  assert.match(evil, /&lt;img src=x onerror=alert\(1\)&gt;/);
});

test('page: search tags are honest, the page keeps its address and is not noindex', () => {
  const h = page({ path: '/about/' });
  assert.ok(h.includes('<link rel="canonical" href="https://mayobebros.com/about/">'));
  assert.ok(h.includes('<meta name="robots" content="noarchive">'));
  assert.doesNotMatch(h, /<meta name="robots" content="[^"]*(noindex|nofollow)/);
  assert.match(page({ is404: true }), /<meta name="robots" content="noindex, noarchive">/);
});

test('page: the policy lists only this site, hashes every inline script and allows no unsafe script', () => {
  const h = page();
  const p = csp(h);
  assert.ok(p, 'a Content-Security-Policy meta is present');
  const script = /script-src ([^;]*)/.exec(p)[1];
  assert.doesNotMatch(script, /unsafe-inline|unsafe-eval|https?:|\*/);
  assert.match(script, /^'self' ('sha256-[A-Za-z0-9+/=]+' ?)+$/);
  const inline = [...h.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.ok(inline.length >= 1);
  for (const body of inline) assert.ok(script.includes(sha(body)), 'each inline script is allowed by its hash');
  assert.match(p, /default-src 'self'/);
  assert.match(p, /connect-src 'self'(;|$)/, 'the page may ask for nothing but this site');
  assert.match(p, /frame-src 'none'/);
  assert.match(p, /object-src 'none'/);
  assert.match(p, /base-uri 'self'/);
  assert.doesNotMatch(p, /https?:\/\//, 'no outside origin in the policy');
});

test('page: no style attributes, no inline event handlers, no frames', () => {
  const h = page({ eta: 'Soon' });
  assert.doesNotMatch(h, /\sstyle\s*=/i);
  assert.doesNotMatch(h, /\son[a-z]+\s*=/i);
  assert.doesNotMatch(h, /<iframe|<object|<embed|<form/i);
});

test('page: no outside request of any kind (only this site\'s own files; social links are plain links a visitor chooses)', () => {
  const h = page();
  const loaders = [...h.matchAll(/<(script|link|img|source|video|audio)\b[^>]*>/gi)].map((m) => m[0]);
  for (const tag of loaders) {
    for (const m of tag.matchAll(/\s(?:src|href|srcset|imagesrcset)="([^"]*)"/g)) {
      if (/rel="(canonical|license|alternate)"/.test(tag)) continue; // identity links, never fetched by the page
      assert.ok(m[1].startsWith('/'), `${tag.slice(0, 80)} loads ${m[1]}`);
    }
  }
  for (const bad of ['adsbygoogle', 'googlesyndication', 'googletagmanager', 'google-analytics', 'cloudflareinsights', 'turnstile', 'youtube', 'fonts.googleapis', 'workers.dev', 'js/engage.js', 'js/site.js', 'js/subscribe.js', 'js/stats.js', 'js/reads.js']) {
    assert.ok(!h.includes(bad), `the page must not mention ${bad}`);
  }
  // every outside link is a plain anchor that opens in a new tab with noopener
  for (const m of h.matchAll(/<a\b[^>]*href="(https?:[^"]*)"[^>]*>/g)) assert.match(m[0], /rel="noopener noreferrer"/);
  assert.ok(!/@import|url\(\s*["']?https?:/i.test(CSS), 'the stylesheet loads nothing from outside');
});

test('page: the scene is decorative, every control has a name and a 44 px target', () => {
  const h = page();
  assert.match(h, /<div class="mt-stage" aria-hidden="true" data-mt-stage>/);
  assert.equal((h.match(/aria-hidden="true"/g) || []).length >= 2, true);
  for (const m of h.matchAll(/<a\b[^>]*>([\s\S]*?)<\/a>/g)) assert.ok(m[1].replace(/<[^>]+>/g, '').trim().length > 2, 'link with no words');
  assert.match(CSS, /\.mt-btn \{[^}]*min-height: 2\.75rem;[^}]*min-width: 2\.75rem/);
  assert.match(CSS, /:focus-visible \{ outline: 3px solid var\(--mt-ring\)/);
});

test('page: light and dark both come from the device and from the site\'s saved choice', () => {
  assert.match(CSS, /:root\.dark \{/);
  assert.match(CSS, /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\.light\)/);
  assert.match(page(), /localStorage\.getItem\('theme'\)/);
});

test('page: weight under 150 KB with the stylesheet and the script, and the markup itself under 60 KB', () => {
  const h = page({ eta: 'Soon' });
  const total = Buffer.byteLength(h) + Buffer.byteLength(CSS) + Buffer.byteLength(JS);
  assert.ok(Buffer.byteLength(h) < 60 * 1024, `markup ${Buffer.byteLength(h)} bytes`);
  assert.ok(total < 150 * 1024, `page + css + js = ${total} bytes`);
  assert.ok(Buffer.byteLength(JS) < 4 * 1024, 'the script is small');
});

/* ------------------------------------------------------------------ the stylesheet */
const KEYFRAMES = [...CSS.matchAll(/@keyframes\s+([A-Za-z0-9_-]+)\s*\{/g)];
/** the text between the braces that open at index `open` (the matching close) */
function block(text, open) {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}' && --depth === 0) return text.slice(open + 1, i);
  }
  throw new Error('unbalanced braces');
}
const keyframeBodies = KEYFRAMES.map((m) => ({ name: m[1], body: block(CSS, m.index + m[0].length - 1) }));

test('css: every keyframe name starts with mt- and is used once in the whole stylesheet folder', () => {
  assert.ok(keyframeBodies.length >= 40, 'the story has many keyframes');
  const names = keyframeBodies.map((k) => k.name);
  for (const n of names) assert.match(n, /^mt-/, `${n} is not prefixed`);
  assert.equal(new Set(names).size, names.length, 'a repeated @keyframes name silently replaces the first');
  for (const f of fs.readdirSync(path.join(ROOT, 'css')).filter((x) => x.endsWith('.css') && x !== 'maintenance.css')) {
    const other = read(`css/${f}`);
    for (const n of names) assert.ok(!new RegExp(`@keyframes\\s+${n}\\b`).test(other), `${n} also defined in css/${f}`);
  }
});

test('css: keyframes move only transform and opacity (and the progress ring\'s stroke-dashoffset)', () => {
  const allowed = new Set(['transform', 'opacity', 'stroke-dashoffset', 'animation-timing-function']);
  for (const { name, body } of keyframeBodies) {
    // inside a keyframe the declarations sit in nested { } of each step
    for (const step of body.matchAll(/\{([^{}]*)\}/g)) {
      for (const d of step[1].split(';').map((x) => x.trim()).filter(Boolean)) {
        const prop = d.split(':')[0].trim();
        assert.ok(allowed.has(prop), `@keyframes ${name} animates "${prop}"`);
      }
    }
  }
});

test('css: every animation runs only when motion is welcome; reduced motion gets a still scene and one gentle fade', () => {
  // find the media blocks
  const medias = [...CSS.matchAll(/@media\s*([^{]+)\{/g)].map((m) => ({ query: m[1].trim(), body: block(CSS, m.index + m[0].length - 1), start: m.index, end: m.index + m[0].length + block(CSS, m.index + m[0].length - 1).length + 1 }));
  const noPref = medias.filter((m) => /prefers-reduced-motion:\s*no-preference/.test(m.query));
  const reduce = medias.filter((m) => /prefers-reduced-motion:\s*reduce/.test(m.query));
  assert.ok(noPref.length >= 1, 'a no-preference block holds the motion');
  assert.ok(reduce.length >= 1, 'a prefers-reduced-motion: reduce block exists');
  const inside = (i, list) => list.some((m) => i > m.start && i < m.end);
  for (const m of CSS.matchAll(/animation(?:-name)?\s*:\s*([^;}]*)/g)) {
    const names = [...m[1].matchAll(/\bmt-[a-z0-9-]+/g)].map((x) => x[0]);
    if (!names.length && /none|paused|running/.test(m[1])) continue;
    if (inside(m.index, noPref)) continue;
    // anything else must be inside the reduce block and be the single fade-in
    assert.ok(inside(m.index, reduce) && names.every((n) => n === 'mt-in'), `animation outside the no-preference block: ${m[0].trim()}`);
  }
  const fade = /@keyframes mt-in \{([^}]*\{[^}]*\}[^}]*)\}/.exec(CSS);
  assert.ok(fade && !/transform/.test(fade[1]), 'the reduced-motion fade is opacity only');
  // (the base state is the finished picture: the loop above proved no plain rule starts an animation)
});

test('css: the story pauses when the tab is hidden or the scene is off screen, and the reduced-transparency block exists', () => {
  assert.match(CSS, /\.is-paused[^{]*\{[^}]*animation-play-state: paused/);
  assert.match(JS, /visibilitychange/);
  assert.match(JS, /is-paused/);
  assert.match(CSS, /@media \(prefers-reduced-transparency: reduce\)/);
  assert.match(CSS, /@media \(forced-colors: active\)/);
});

test('css: will-change only on the few moving groups, and nothing ever sits on html or body that would pin fixed boxes', () => {
  const wc = [...CSS.matchAll(/will-change/g)].length;
  assert.ok(wc <= 8, `${wc} will-change declarations`);
  for (const m of CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const sel = m[1].trim();
    if (/^(?:html|body|:root)(?:[.:\s]|$)|^html:has\(body\.mt-page\)|^\.mt-page$|^:root\./.test(sel) && !/\s/.test(sel.replace(/html:has\(body\.mt-page\)/, 'x'))) {
      assert.doesNotMatch(m[2], /(?<![-\w])(?:transform|filter|will-change|contain|perspective)\s*:/, `${sel} must not hold a transform, filter or will-change`);
    }
  }
});

test('css: the generated block of the story is the one the generator writes (run: node scripts/lib/maintenance.mjs --write-css)', () => {
  assert.equal(withGeneratedBlock(CSS), CSS);
});

test('css: the scene scales from container units, so it needs no fixed pixel size and cannot overflow a 320 px screen', () => {
  assert.match(CSS, /\.mt-stage \{[^}]*container-type: inline-size/);
  assert.match(CSS, /\.mt-stage \{[^}]*aspect-ratio: 1000 \/ 540/);
  assert.match(CSS, /overflow-x: clip/);
});

test('js: the script only tilts the scene and pauses it; it makes no request and stores nothing', () => {
  assert.doesNotMatch(JS, /\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|importScripts|localStorage|sessionStorage|document\.cookie|\beval\s*\(|new Function|innerHTML|document\.write|location\./);
  assert.doesNotMatch(JS, /\.style\.(?!transform)\w+/, 'only style.transform is set');
  assert.match(JS, /pointer: fine/, 'the tilt is for a mouse or pen only');
  assert.match(JS, /prefers-reduced-motion/);
});

/* ------------------------------------------------------------------ the real build */
function build(args, extraEnv = {}) {
  return execFileSync(process.execPath, ['--no-warnings', path.join(ROOT, 'scripts', 'build.mjs'), ...args], { cwd: ROOT, encoding: 'utf8', timeout: 180000, env: { ...process.env, ...extraEnv }, stdio: ['ignore', 'pipe', 'pipe'] });
}
function walk(dir, base = dir, acc = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, base, acc);
    else acc.push(path.relative(base, p).split(path.sep).join('/'));
  }
  return acc;
}
const hash = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');

test('build: a real --maintenance=site build covers the public pages, keeps the exceptions and every non-HTML file, and leaves the project alone', { timeout: 240000 }, (t) => {
  const cache = path.join(os.homedir(), '.cache');
  fs.mkdirSync(cache, { recursive: true });
  const dirOn = fs.mkdtempSync(path.join(cache, 'mt-test-on-'));
  const dirOff = fs.mkdtempSync(path.join(cache, 'mt-test-off-'));
  t.after(() => { fs.rmSync(dirOn, { recursive: true, force: true }); fs.rmSync(dirOff, { recursive: true, force: true }); });
  const before = execFileSync('git', ['status', '--short'], { cwd: ROOT, encoding: 'utf8' });
  const logOn = build(['--maintenance=site', `--out=${dirOn}`]);
  const logOff = build(['--maintenance=off', `--out=${dirOff}`]);
  assert.equal(execFileSync('git', ['status', '--short'], { cwd: ROOT, encoding: 'utf8' }), before, 'a --out build writes nothing into the project');

  const m = /UNDER CONSTRUCTION is ON \(every page\): (\d+) pages? show the under-construction page, (\d+) left as built/.exec(logOn);
  assert.ok(m, `the build says how many pages were covered:\n${logOn.slice(-600)}`);
  assert.doesNotMatch(logOff, /UNDER CONSTRUCTION is ON/);
  assert.match(logOff, /--maintenance=off: the site is shown as normal/);

  const on = walk(dirOn);
  const off = walk(dirOff);
  assert.deepEqual(on.sort(), off.sort(), 'the same files exist either way');
  let coveredCount = 0;
  for (const f of on) {
    const same = hash(path.join(dirOn, f)) === hash(path.join(dirOff, f));
    const isPage = f === '404.html' || f === 'index.html' || f.endsWith('/index.html');
    if (!isPage || f === 'results-shell.html') { assert.ok(same, `${f} (not a page) must be identical`); continue; }
    if (!same) coveredCount++;
  }
  assert.equal(coveredCount, Number(m[1]), 'the count in the build line is the count of pages that changed');
  for (const f of ['manage/index.html', 'newsletter/index.html', 'privacy-policy/index.html', 'terms-of-service/index.html', 'cookie-policy/index.html', 'comment-policy/index.html', 'ai-use-terms/index.html']) {
    if (fs.existsSync(path.join(dirOff, f))) assert.equal(hash(path.join(dirOn, f)), hash(path.join(dirOff, f)), `${f} stays as built`);
  }
  for (const f of ['index.html', 'about/index.html', 'popular/index.html', '404.html']) {
    if (!fs.existsSync(path.join(dirOn, f))) continue;
    assert.match(fs.readFileSync(path.join(dirOn, f), 'utf8'), /class="mt-page"/, `${f} shows the under-construction page`);
    assert.doesNotMatch(fs.readFileSync(path.join(dirOff, f), 'utf8'), /class="mt-page"/);
  }
  // a published article is covered at its own address; a redirect stub is not
  const article = on.find((f) => /^post\/[^/]+\/(?:[^/]+\/)?[^/]+\/index\.html$/.test(f) && !/mt-page/.test(fs.readFileSync(path.join(dirOff, f), 'utf8')) && !/http-equiv="refresh"/.test(fs.readFileSync(path.join(dirOff, f), 'utf8').slice(0, 4000)));
  if (article) assert.match(fs.readFileSync(path.join(dirOn, article), 'utf8'), /class="mt-page"/);
  const stubs = on.filter((f) => /http-equiv="refresh" content="0;/.test(fs.readFileSync(path.join(dirOff, f), 'utf8').slice(0, 4000)));
  for (const f of stubs.slice(0, 50)) assert.equal(hash(path.join(dirOn, f)), hash(path.join(dirOff, f)), `${f} (redirect) stays`);
  // the committed site is off: the same build without a flag equals the --maintenance=off build in what it says
  assert.equal(SITE.maintenance.enabled, false);
});

test('build: a wrong --maintenance value stops the build and names the flag', () => {
  let err = null;
  try { build(['--check', '--maintenance=maybe']); } catch (e) { err = e; }
  assert.ok(err, 'the build must fail');
  assert.ok(err.status !== 0);
  assert.match(String(err.stdout || '') + String(err.stderr || ''), /--maintenance[\s\S]*"maybe" is not known/);
});
