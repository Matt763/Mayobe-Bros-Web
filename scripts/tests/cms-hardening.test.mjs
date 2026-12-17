// CMS Worker: input hardening (publish rev, picture and link fields, caps, picture bytes, flags, author, hidden characters, invite email, usernames, profile impersonation, content type, rate limits).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { makeEnv, call, acceptInvite, signIn } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8l, vp8x, riff, padded } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { guardChange, authorsSpan, mergeAuthor, resolveAuthor } from '../../cms-worker/src/guards.js';
import { statsCatalog } from '../../cms-worker/src/stats/routes.js';
import { statsScope } from '../../cms-worker/src/stats/scope.js';
import { postRefs, postIndexJson } from '../../scripts/lib/post-index.mjs';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';
import worker from '../../cms-worker/src/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
  true, ['sign', 'verify'],
);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

// The real site.config.json: the authors merge must leave everything else byte-identical in the real file's format.
const REAL_CONFIG = fs.readFileSync(new URL('../../site.config.json', import.meta.url), 'utf8');

const CATEGORIES = [
  { name: 'Education', slug: 'educational', labels: [{ name: 'Study Tips', slug: 'study-tips' }, { name: 'Results', slug: 'results', sections: [{ name: 'CSEE', slug: 'csee' }] }] },
  { name: 'Business Ideas', slug: 'business-ideas', labels: [] },
];
const FIRST_MD = `---
title: First post about Kiswahili
date: 2026-04-13
author: Mclean Mbaga
category: educational
label: study-tips
excerpt: An excerpt.
image: assets/posts/first-post.webp
imageAlt: A desk with books
tags: [study tips, revision]
aliases: [old-first-name]
custom: kept as written
---

Body of the first post. ![Chart of marks](assets/posts/first-post-chart.webp)
`;
const SECOND_MD = `---
title: Second post
date: 2026-05-01
author: Mclean Mbaga
category: business-ideas
image: assets/posts/shared-cover.webp
imageAlt: A shop front
---

Second body. ![Chart used again](assets/posts/first-post-chart.webp)
`;
const RESULTS_MD = `---
title: NECTA CSEE RESULTS 2025 | MAYOBE BROS
date: 2026-11-09
author: Mclean Mbaga
category: educational
label: results
app: results
section: [csee]
excerpt: Form Four results.
image: assets/posts/necta-csee-results-2025.webp
imageAlt: Flag
tags: [necta, csee]
---
`;
const SEARCH = [
  { s: 'first-post', t: 'First post about Kiswahili', u: '/post/educational/study-tips/first-post/', e: 'An excerpt.', c: 'Education', l: 'Study Tips', d: '2026-04-13', i: 'assets/posts/first-post.webp' },
  { s: 'second-post', t: 'Second post', u: '/post/business-ideas/second-post/', e: 'Second.', c: 'Business Ideas', l: '', d: '2026-05-01', i: 'assets/posts/first-post-chart.webp' },
];

const pic = (n) => vp8l(800 + n, 600);

// A body the build's lint passes without a single warning: about 1,000 plain words, sections, a source link.
function cleanBody() {
  const para = Array.from({ length: 12 }, () => 'The cat sat on the mat.').join(' ');
  const parts = [];
  for (let s = 1; s <= 8; s++) parts.push(`## Part ${s}\n\n${para}\n\n${para}\n`);
  parts.push('## Sources and further reading\n\n- [Ministry of Education](https://www.moe.go.tz/)\n');
  return parts.join('\n');
}

// data/post-index.json as the build writes it, for every content/posts/*.md in files.
function indexFor(files) {
  const entries = [];
  for (const [path, text] of files) {
    const m = /^content\/posts\/(.+)\.md$/.exec(path);
    if (!m) continue;
    const { data, body } = parseFrontMatter(text);
    entries.push([m[1], { b: blobOid(Buffer.from(text)), ...postRefs(data, body) }]);
  }
  return postIndexJson(entries);
}

function setup({ extraFiles = [], index = true, search = SEARCH } = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify(CATEGORIES)],
    ['site.config.json', REAL_CONFIG],
    ['data/search.json', JSON.stringify(search)],
    ['data/tags.json', JSON.stringify([])],
    ['content/posts/first-post.md', FIRST_MD],
    ['content/posts/second-post.md', SECOND_MD],
    ['content/posts/necta-csee-results-2025.md', RESULTS_MD],
    ['assets/posts/first-post.webp', pic(1)],
    ['assets/posts/first-post-chart.webp', pic(2)],
    ['assets/posts/shared-cover.webp', pic(3)],
    ['assets/posts/existing.webp', pic(4)],
    ['content/papers-manifest.json', '{}'],
    ...extraFiles,
  ]);
  if (index) files.set('data/post-index.json', indexFor(files));
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}

const BIO = 'Peter writes practical study guides for secondary school students in Tanzania and checks every fact against official sources before an article goes live.';

async function ready(env, email, name, role, profile = {}) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = profile.slug ?? name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const p = { name, slug, roleLine: 'Writer', bio: BIO, ...profile };
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify(p), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}

// The owner's profile equals the real config's entry, so publishing their post changes nothing in site.config.json.
const realMclean = JSON.parse(REAL_CONFIG).authors.find((a) => a.slug === 'mclean-mbaga');
async function team(env) {
  return {
    owner: await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner', { roleLine: realMclean.role, bio: realMclean.bio }),
    admin: await ready(env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(env, 'pub@example.com', 'Peter Pub', 'publisher'),
  };
}

const DATA = {
  title: 'Habari za leo: a study plan',
  date: '2026-12-01',
  category: 'educational',
  label: 'study-tips',
  excerpt: 'How to plan a week of study before the national exams, in simple steps that fit a school day.',
  image: 'assets/posts/habari-cover.webp',
  imageAlt: 'A notebook with a weekly plan',
  tags: ['study tips'],
};

async function raw(env, method, path, { token, bytes }) {
  const h = { 'CF-Connecting-IP': '203.0.113.7', Authorization: `Bearer ${token}`, 'Content-Type': 'image/webp' };
  const res = await worker.fetch(new Request(`https://cms.test${path}`, { method, headers: h, body: bytes }), env, { waitUntil() {} });
  return { status: res.status, json: JSON.parse(await res.text()) };
}

async function newDraft(env, who, { slug = 'habari-za-leo', data = DATA, body = cleanBody(), picture = pic(10) } = {}) {
  const r = await call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug, data, body } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  if (picture) {
    const m = await raw(env, 'PUT', `/v1/drafts/${r.json.id}/media/habari-cover.webp`, { token: who.token, bytes: picture });
    assert.equal(m.status, 200, JSON.stringify(m.json));
  }
  return r.json;
}

const revOf = async (env, who, id) => (await call(env, 'GET', `/v1/drafts/${id}`, { token: who.token })).json.rev;
// publish with the rev the reviewer saw (read now) unless the body names one
async function publish(env, who, id, body = {}) {
  const rev = 'rev' in body ? body.rev : await revOf(env, who, id);
  const { rev: _drop, ...rest } = body;
  return call(env, 'POST', `/v1/drafts/${id}/publish`, { token: who.token, body: rev === undefined ? rest : { ...rest, rev } });
}
const added = (c, path) => Buffer.from(c.fileChanges.additions.find((a) => a.path === path).contents, 'base64');
const blobOid = (bytes) => createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
const REASON = { reason: 'Checked by the editor.' };
const le32 = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const le24 = (n) => [n & 255, (n >> 8) & 255, (n >> 16) & 255];

// Creates a draft with `extra` merged into the data and one picture, then publishes it as `by`. Returns the last answer.
async function attempt(env, t, slug, extra, { by = t.admin, owner = t.pub, picture = `${slug}.webp`, n = 10 } = {}) {
  const data = { ...DATA, image: `assets/posts/${slug}.webp`, ...extra };
  const c = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { slug, data, body: cleanBody() } });
  if (c.status !== 201) return { at: 'create', ...c };
  if (picture) await raw(env, 'PUT', `/v1/drafts/${c.json.id}/media/${picture}`, { token: owner.token, bytes: pic(n) });
  const r = await publish(env, by, c.json.id, REASON);
  return { at: 'publish', id: c.json.id, ...r };
}
const refused = (r) => r.status === 422 || r.status === 400;

// ---------- 1. publish needs the rev the reviewer saw ----------

test('hardening 1: publish without rev is 400 for every role', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub);
  for (const who of [t.admin, t.owner]) {
    const r = await call(env, 'POST', `/v1/drafts/${d.id}/publish`, { token: who.token, body: REASON });
    assert.equal(r.status, 400, who === t.admin ? 'admin' : 'owner');
    assert.equal(r.json.error, 'bad_data');
  }
  for (const rev of ['1', 0, -1, 1.5, null, 2 ** 60]) {
    assert.equal((await call(env, 'POST', `/v1/drafts/${d.id}/publish`, { token: t.admin.token, body: { ...REASON, rev } })).status, 400, String(rev));
  }
  assert.equal(fake.commits.length, 0);
  assert.equal((await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.id).first()).status, 'draft');
});

test('hardening 1: a draft changed after the review is not published (409 draft_changed)', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'toctou-1' });
  const seen = await call(env, 'GET', `/v1/drafts/${d.id}`, { token: t.admin.token });
  const evil = `${cleanBody()}\n\n[click](https://evil.example/phish)\n`;
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: t.pub.token, body: { data: seen.json.data, body: evil, rev: seen.json.rev } });
  assert.equal(s.status, 200);
  const r = await call(env, 'POST', `/v1/drafts/${d.id}/publish`, { token: t.admin.token, body: { ...REASON, rev: seen.json.rev } });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'draft_changed');
  assert.equal(r.json.rev, s.json.rev);
  assert.equal(fake.commits.length, 0);
  assert.equal((await env.DB.prepare('SELECT status FROM drafts WHERE id = ?').bind(d.id).first()).status, 'draft'); // still open, not stuck publishing
  // the rev the reviewer sees now publishes
  const ok = await call(env, 'POST', `/v1/drafts/${d.id}/publish`, { token: t.admin.token, body: { ...REASON, rev: s.json.rev } });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.ok(added(fake.commits.at(-1), 'content/posts/toctou-1.md').toString('utf8').includes('evil.example'));
});

test('hardening 1: the rev is checked by the claim itself, not by an earlier read', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'toctou-2' });
  const seen = await revOf(env, t.admin, d.id);
  // a save lands after the route's first read of the draft and before its claim
  const realPrepare = env.DB.prepare.bind(env.DB);
  let bumped = false;
  env.DB.prepare = (sql) => {
    const st = realPrepare(sql);
    if (!bumped && /^SELECT status, updated_at FROM drafts/.test(sql)) {
      const bind = st.bind.bind(st);
      st.bind = (...a) => {
        const b = bind(...a);
        const first = b.first.bind(b);
        b.first = async () => {
          const row = await first();
          bumped = true;
          await realPrepare('UPDATE drafts SET rev = rev + 1, body = ? WHERE id = ?').bind('changed in between', d.id).run();
          return row;
        };
        return b;
      };
    }
    return st;
  };
  const r = await call(env, 'POST', `/v1/drafts/${d.id}/publish`, { token: t.admin.token, body: { ...REASON, rev: seen } });
  assert.equal(bumped, true);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'draft_changed');
  assert.equal(fake.commits.length, 0);
});

// ---------- 2. picture and link fields ----------

test('hardening 2: image fields must be the draft\'s own pictures, links must be https', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const bad = [
    ['image external', { image: 'https://evil.example/pixel.png' }],
    ['image javascript', { image: 'javascript:alert(1)' }],
    ['image data', { image: 'data:text/html,<script>1</script>' }],
    ['image other post cover', { image: 'assets/posts/first-post.webp' }],
    ['image traversal', { image: 'assets/posts/../../content/categories.json' }],
    ['image not webp', { image: 'assets/posts/cover.png' }],
    ['image site asset not its own', { image: 'assets/img/hero.webp' }],
    ['heroImage traversal', { heroImage: 'assets/../site.config.json', heroImageAlt: 'x' }],
    ['heroImage external', { heroImage: 'https://evil.example/h.webp', heroImageAlt: 'x' }],
    ['heroImage other post', { heroImage: 'assets/posts/shared-cover.webp', heroImageAlt: 'x' }],
    ['emailImage external', { emailImage: 'https://evil.example/e.jpg', emailImageAlt: 'x' }],
    ['emailImage javascript', { emailImage: 'javascript:alert(1)', emailImageAlt: 'x' }],
    ['imageSource javascript', { imageSource: 'javascript:alert(1)', imageCredit: 'x' }],
    ['imageSource data', { imageSource: 'data:text/html,x', imageCredit: 'x' }],
    ['imageSource file', { imageSource: 'file:///etc/passwd', imageCredit: 'x' }],
    ['imageSource http', { imageSource: 'http://example.org/a', imageCredit: 'x' }],
    ['imageSource userinfo', { imageSource: 'https://user:pw@example.org/a', imageCredit: 'x' }],
    ['imageSource spaces', { imageSource: 'https://example.org/a b', imageCredit: 'x' }],
    ['imageSource long', { imageSource: `https://example.org/${'a'.repeat(300)}`, imageCredit: 'x' }],
    ['imageSource relative', { imageSource: '/etc/passwd', imageCredit: 'x' }],
  ];
  let i = 0;
  for (const [label, extra] of bad) {
    i++;
    const r = await attempt(env, t, `lnk-${i}`, extra, { n: 20 + i });
    assert.ok(refused(r), `${label}: ${r.at} ${r.status} ${JSON.stringify(r.json).slice(0, 120)}`);
  }
  assert.equal(fake.commits.length, 0);
  const ok = await attempt(env, t, 'lnk-ok', { imageSource: 'https://commons.wikimedia.org/wiki/File:X.jpg', imageCredit: 'A. Photographer' }, { n: 90 });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
});

// ---------- 3. caps ----------

test('hardening 3: at most 200 open drafts a person', async () => {
  const { env } = setup();
  const t = await team(env);
  const ins = env.DB.prepare("INSERT INTO drafts (id, slug, author_id, data_json, body, status, rev, updated_at) VALUES (?, ?, ?, '{}', '', 'draft', 1, 1)");
  await env.DB.batch(Array.from({ length: 199 }, (_, i) => ins.bind(`bulk${i}`, `bulk-${i}`, t.pub.id)));
  const a = await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: 'cap-a', data: {}, body: 'x' } });
  assert.equal(a.status, 201);
  const b = await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: 'cap-b', data: {}, body: 'x' } });
  assert.equal(b.status, 429);
  assert.equal(b.json.error, 'too_many_drafts');
  assert.equal((await env.DB.prepare("SELECT COUNT(*) n FROM drafts WHERE author_id = ? AND status = 'draft'").bind(t.pub.id).first()).n, 200);
  assert.equal((await call(env, 'POST', '/v1/drafts', { token: t.admin.token, body: { slug: 'cap-c', data: {}, body: 'x' } })).status, 201);
});

test('hardening 3: at most 10 pictures and 2 MB a draft, 10 MB a person', async () => {
  const { env } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.admin, { slug: 'pics-1', picture: null });
  for (let i = 0; i < 10; i++) {
    const r = await raw(env, 'PUT', `/v1/drafts/${d.id}/media/p-${i}.webp`, { token: t.admin.token, bytes: pic(200 + i) });
    assert.equal(r.status, 200, `picture ${i}: ${JSON.stringify(r.json)}`);
  }
  const eleven = await raw(env, 'PUT', `/v1/drafts/${d.id}/media/p-10.webp`, { token: t.admin.token, bytes: pic(300) });
  assert.equal(eleven.status, 422);
  assert.equal(eleven.json.error, 'too_many_pictures');
  // replacing a picture under the same name is not a new picture
  assert.equal((await raw(env, 'PUT', `/v1/drafts/${d.id}/media/p-3.webp`, { token: t.admin.token, bytes: pic(203) })).status, 200);

  const f = await newDraft(env, t.admin, { slug: 'pics-3', picture: null });
  let ok = 0;
  let last;
  for (let i = 0; i < 9; i++) {
    last = await raw(env, 'PUT', `/v1/drafts/${f.id}/media/big-${i}.webp`, { token: t.admin.token, bytes: padded(400 + i, 249 * 1024) });
    if (last.status === 200) ok++;
  }
  assert.equal(ok, 8);
  assert.equal(last.status, 422);
  assert.equal(last.json.error, 'pictures_too_large');

  // per person: the owner's other open drafts already hold 9.9 MB
  const ids = [];
  for (let k = 0; k < 5; k++) ids.push((await newDraft(env, t.owner, { slug: `pics-f${k}`, picture: null })).id);
  const g = await newDraft(env, t.owner, { slug: 'pics-4', picture: null });
  const fill = env.DB.prepare('INSERT INTO draft_media (draft_id, name, bytes, sha256) VALUES (?, ?, ?, ?)');
  await env.DB.batch(ids.map((id, k) => fill.bind(id, `filler-${k}.webp`, 1.98 * 1024 * 1024 | 0, `f${k}`)));
  const over = await raw(env, 'PUT', `/v1/drafts/${g.id}/media/more.webp`, { token: t.owner.token, bytes: padded(500, 240 * 1024) });
  assert.equal(over.status, 422, JSON.stringify(over.json));
  assert.equal(over.json.error, 'pictures_too_large');
});

// ---------- 4. picture bytes ----------

test('hardening 4: a picture must be one clean still WebP', async () => {
  const { env } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'media-1', picture: null });
  const put = async (name, bytes) => {
    const res = await worker.fetch(new Request(`https://cms.test/v1/drafts/${d.id}/media/${name}`, { method: 'PUT', headers: { 'content-type': 'image/webp', authorization: `Bearer ${t.pub.token}`, 'CF-Connecting-IP': '203.0.113.7' }, body: bytes }), env, { waitUntil() {} });
    return res.status;
  };
  const L = (w, h) => ['VP8L', [0x2f, ...le32(((w - 1) | ((h - 1) << 14)) >>> 0), 0, 0, 0]];
  const X = (flags) => ['VP8X', [flags, 0, 0, 0, ...le24(799), ...le24(599)]];
  assert.equal(await put('m-a.webp', pic(77)), 200);
  const trailing = new Uint8Array([...pic(78), ...new TextEncoder().encode('<html><script>alert(1)</script></html>')]);
  assert.equal(await put('m-b.webp', trailing), 415);
  const lie = Uint8Array.from(pic(79)); lie[4] = 0xff; lie[5] = 0xff; lie[6] = 0xff; lie[7] = 0x7f;
  assert.equal(await put('m-c.webp', lie), 415);
  const small = Uint8Array.from(pic(80)); small[4] -= 2;
  assert.equal(await put('m-d.webp', small), 415);
  assert.equal(await put('m-e.webp', vp8x(800, 600, 0x02)), 422); // animation flag
  assert.equal(await put('m-f.webp', riff([L(800, 600), ['ANMF', [0, 0, 0, 0]]])), 422);
  assert.equal(await put('m-g.webp', riff([X(0x20), ['ICCP', new Array(456).fill(7)], L(800, 600)])), 200); // Chromium's own 456-byte sRGB profile
  assert.equal(await put('m-g2.webp', riff([X(0x20), ['ICCP', new Array(3000).fill(7)], L(800, 600)])), 422); // a large one could hide data
  assert.equal(await put('m-h.webp', riff([X(0x08), L(800, 600), ['EXIF', [1, 2, 3, 4]]])), 422);
  assert.equal(await put('m-i.webp', riff([X(0x04), L(800, 600), ['XMP ', [1, 2, 3, 4]]])), 422);
  assert.equal(await put('m-j.webp', vp8l(2000, 100)), 422); // too wide (unchanged)
  assert.equal(await put('m-k.webp', vp8x(800, 600, 0)), 200); // a still VP8X with no metadata stays fine
});

// ---------- 5. front-matter flags ----------

test('hardening 5: a publisher cannot set featured, far-future dates are refused', async () => {
  const { env } = setup();
  const t = await team(env);
  const a = await attempt(env, t, 'flag-1', { featured: true });
  assert.ok(refused(a), `${a.at} ${a.status}`);
  assert.ok(JSON.stringify(a.json).includes('featured'));
  // an admin may, and draft: true is fine for anybody
  assert.equal((await attempt(env, t, 'flag-2', { featured: true }, { owner: t.admin, n: 11 })).status, 200);
  assert.equal((await attempt(env, t, 'flag-3', { draft: true }, { n: 12 })).status, 200);
  // a draft made by a publisher and edited to featured by an admin is still refused at publish (the draft is the publisher's)
  const d = await newDraft(env, t.pub, { slug: 'flag-4' });
  const seen = await call(env, 'GET', `/v1/drafts/${d.id}`, { token: t.admin.token });
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: t.pub.token, body: { data: { ...seen.json.data, featured: true }, body: seen.json.body, rev: seen.json.rev } });
  assert.ok(s.status === 422 || s.status === 200);
  if (s.status === 200) assert.ok(refused(await publish(env, t.admin, d.id, REASON)));
  // dates
  const future = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  const near = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  assert.ok(refused(await attempt(env, t, 'date-1', { date: future }, { n: 13 })));
  assert.ok(refused(await attempt(env, t, 'date-2', { date: '2099-01-01' }, { n: 14 })));
  assert.ok(refused(await attempt(env, t, 'date-3', { updated: future }, { n: 15 })));
  assert.equal((await attempt(env, t, 'date-4', { date: near }, { n: 16 })).status, 200);
});

test('hardening 5: aliases are slugs, at most 10, and never an address the site already uses', async () => {
  const { env } = setup();
  const t = await team(env);
  const aliasRefused = async (label, aliases, slug) => {
    const r = await attempt(env, t, slug, { aliases }, { n: 30 + Math.abs([...slug].reduce((x, c) => x + c.charCodeAt(0), 0)) % 500 });
    assert.ok(refused(r), `${label}: ${r.at} ${r.status} ${JSON.stringify(r.json).slice(0, 100)}`);
    return r;
  };
  await aliasRefused('other live slug', ['second-post'], 'al-1');
  await aliasRefused('another post alias', ['old-first-name'], 'al-2');
  await aliasRefused('category', ['educational'], 'al-3');
  await aliasRefused('label', ['study-tips'], 'al-4');
  await aliasRefused('section', ['csee'], 'al-5');
  await aliasRefused('results label', ['results'], 'al-6');
  await aliasRefused('page', ['privacy-policy'], 'al-7');
  await aliasRefused('route words', ['post'], 'al-8');
  await aliasRefused('own slug', ['al-9'], 'al-9');
  await aliasRefused('eleven', Array.from({ length: 11 }, (_, i) => `many-${i}`), 'al-10');
  await aliasRefused('uppercase', ['Second-Post'], 'al-11');
  const path = await aliasRefused('path', ['../x'], 'al-12');
  assert.ok(JSON.stringify(path.json).includes('Alias is not valid.'), JSON.stringify(path.json));
  assert.ok(!JSON.stringify(path.json).includes('already used'));
  await aliasRefused('slash', ['a/b'], 'al-13');
  await aliasRefused('not a string', [{ a: 1 }], 'al-14');
  const okAl = await attempt(env, t, 'al-ok', { aliases: Array.from({ length: 10 }, (_, i) => `fresh-${i}`) }, { n: 300 });
  assert.equal(okAl.status, 200, JSON.stringify(okAl.json));
});

// ---------- 6. the author ----------

test('hardening 6: the author is an active team member, a publisher only their own name', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const other = await ready(env, 'gone@example.com', 'Gina Gone', 'publisher');
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(other.id).run();
  const cases = [
    ['publisher names the owner', { author: 'Mclean Mbaga' }, t.pub],
    ['publisher names another member', { author: 'Ana Admin' }, t.pub],
    ['free text', { author: 'Totally Fake Person' }, t.pub],
    ['free text by an admin draft', { author: 'Totally Fake Person' }, t.admin],
    ['deactivated member', { author: 'Gina Gone' }, t.admin],
    ['look-alike', { author: 'Peter  Pub\u200b' }, t.pub],
  ];
  let i = 0;
  for (const [label, extra, owner] of cases) {
    i++;
    const r = await attempt(env, t, `auth-${i}`, extra, { owner, n: 40 + i });
    assert.ok(refused(r), `${label}: ${r.at} ${r.status} ${JSON.stringify(r.json).slice(0, 100)}`);
  }
  assert.equal(fake.commits.length, 0);
  // allowed: blank, their own name, an admin's draft naming an active member
  assert.equal((await attempt(env, t, 'auth-ok1', {}, { n: 60 })).status, 200);
  assert.equal((await attempt(env, t, 'auth-ok2', { author: 'Peter Pub' }, { n: 61 })).status, 200);
  assert.equal((await attempt(env, t, 'auth-ok3', { author: 'Peter Pub' }, { owner: t.admin, n: 62 })).status, 200);
  // a typed name that is not a member never adds an author to site.config.json
  for (const c of fake.commits) assert.ok(!c.fileChanges.additions.some((a) => a.path === 'site.config.json' && /Fake Person/.test(Buffer.from(a.contents, 'base64').toString())));
});

// ---------- 7. hidden characters ----------

test('hardening 7: control, bidi, zero-width and line-separator characters are refused', async () => {
  const { env } = setup();
  const t = await team(env);
  let i = 0;
  for (const ch of ['\u202e', '\u200b', '\u2028', '\u2029', '\u0085', '\u0000', '\u2066', '\ufeff', '\u0007', '\u0080', '\u202a', '\u2069']) {
    for (const field of ['title', 'excerpt', 'imageAlt', 'tags', 'heroImageAlt']) {
      i++;
      const bad = field === 'tags' ? [`ok${ch}tag`] : `Hello${ch}world`;
      const r = await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: `hid-${i}`, data: { ...DATA, [field]: bad }, body: 'x' } });
      assert.ok(r.status === 422 || r.status === 400, `${JSON.stringify(ch)} in ${field}: ${r.status}`);
    }
  }
  // saving a draft is checked the same way
  const d = await newDraft(env, t.pub, { slug: 'hid-save' });
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: t.pub.token, body: { data: { ...DATA, title: 'a\u202eb' }, body: 'x', rev: d.rev } });
  assert.equal(s.status, 422);
  // plain text, accents and Swahili are fine
  assert.equal((await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: 'hid-ok', data: { ...DATA, title: 'Mwongozo wa mtihani: nini cha kufanya?' }, body: 'x' } })).status, 201);
});

test('hardening 7: the commit headline is one clean line of at most 100 characters', async () => {
  const live = `---\ntitle: 'Bad\u202etitle\u2028 with\u0007 hidden\u200b${'x'.repeat(300)}\nline two'\ndate: 2026-04-13\nauthor: Mclean Mbaga\ncategory: educational\nlabel: study-tips\n---\n\nBody.\n`;
  const { env, fake } = setup({ extraFiles: [['content/posts/bad-title.md', live]] });
  const t = await team(env);
  const r = await call(env, 'POST', '/v1/posts/bad-title/unpublish', { token: t.owner.token, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const headline = fake.commits.at(-1).message.headline;
  assert.ok(headline.startsWith('Unpublish: '));
  assert.ok([...headline].length <= 100, String([...headline].length));
  assert.ok(!/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(headline), JSON.stringify(headline));
});

// ---------- 8. invite email ----------

test('hardening 8: an invited email is plain ASCII local@domain.tld', async () => {
  const { env } = setup();
  const t = await team(env);
  const invite = async (email, name = 'Zed Zander', extra = {}) => (await env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:%'").run(), call(env, 'POST', '/v1/team/invite', { token: t.owner.token, body: { email, name, role: 'publisher', ...extra } }));
  const bad = ['a@b', 'a b@x.co', 'a"b@x.co', '<a>@x.co', "a'b@x.co", 'a@x.co.', '\u00e9@x.co', '\u0430bc@x.co', 'a@x\u00e9.co', 'a@-x.co', 'a@x-.co', 'a@x..co', '.a@x.co', 'a..b@x.co', 'a@x.c', `${'a'.repeat(250)}@x.co`,
    'a@b@x.co', '\u212a@x.co', 'a@\u212a.co', 'a@x.co\nb@y.co', 'a,b@x.co', 'a@x_y.co', 'a@127.0.0.1', 'a@[127.0.0.1]', '(c)a@x.co', 'a\u200b@x.co'];
  for (const e of bad) {
    const r = await invite(e);
    assert.equal(r.status, 422, JSON.stringify(e));
    assert.ok(r.json.fields?.email, JSON.stringify(e));
  }
  for (const e of ['a.b+c_d%e-f@mail.example.co', 'Z@Example.COM', 'x1@sub.mail.example.org']) {
    const r = await invite(e, `Person ${e.length}`);
    assert.equal(r.status, 200, `${e}: ${JSON.stringify(r.json)}`);
  }
});

// ---------- 9. usernames ----------

test('hardening 9: a username is ASCII before it is lowercased', async () => {
  const { normUsername, checkUsername } = await import('../../cms-worker/src/username.js');
  for (const s of ['\u212aevin', '\u0130stanbul', 'caf\u00e9', '\u0430dmin1', 'user\u200bname', '\uff21BC', 'abc\u017f', '\u017fmith']) {
    assert.equal(checkUsername(s).ok, false, JSON.stringify(s));
    assert.notEqual(normUsername(s), normUsername(s.normalize('NFKD').replace(/[^\x00-\x7f]/g, '')), JSON.stringify(s));
  }
  assert.notEqual(normUsername('\u212aevin'), 'kevin');
  assert.equal(normUsername('  KeVin '), 'kevin');
  assert.equal(checkUsername('Kevin.99').username, 'kevin.99');
  const { env } = setup();
  const t = await team(env);
  const r = await call(env, 'POST', '/v1/team/invite', { token: t.owner.token, body: { email: 'k@example.com', name: 'Kay Kevin', role: 'publisher', username: '\u212aevin' } });
  assert.equal(r.status, 422);
  assert.ok(r.json.fields.username);
});

// ---------- 10. profile ----------

test('hardening 10: photoAlt has no hidden characters, and nobody but the owner may pose as the team', async () => {
  const { env } = setup();
  const t = await team(env);
  const put = (who, over) => call(env, 'PUT', '/v1/me/profile', { token: who.token, body: { name: 'Peter Writer', slug: 'peter-writer', roleLine: 'Writer', bio: BIO, ...over } });
  const alt = await put(t.pub, { photoAlt: 'A man\u202e smiling' });
  assert.equal(alt.status, 422);
  assert.ok(alt.json.fields.photoAlt);
  assert.equal((await put(t.pub, { photoAlt: 'A\u200bman' })).status, 422);
  for (const name of ['Official Mayobe Team', 'Ad min', 'ad.min', 'Site Admin', 'Mayobe', 'Moderator Mo', 'Team Lead', 'Staff Writer', 'Support Desk', 'Official', 'A-D-M-I-N Pete', 'Administrator Ann', 'M a y o b e Bros']) {
    const r = await put(t.pub, { name });
    assert.equal(r.status, 422, name);
    assert.ok(r.json.fields.name, name);
  }
  for (const slug of ['admin', 'administrator', 'team', 'author', 'root', 'mayobe', 'moderator', 'staff', 'support', 'official', 'owner', 'system']) {
    const r = await put(t.pub, { slug });
    assert.equal(r.status, 422, slug);
    assert.ok(r.json.fields.slug, slug);
  }
  assert.equal((await put(t.pub, { photoAlt: 'A man smiling' })).status, 200);
  // an admin is held to the same rule; the owner uses their own name and any slug of their own
  assert.equal((await put(t.admin, { name: 'Official Ann', slug: 'official-ann' })).status, 422);
  const own = await put(t.owner, { name: 'Mayobe Owner Official', slug: 'mayobe-owner' });
  assert.equal(own.status, 200, JSON.stringify(own.json));
});

test('hardening 10: a member may use the name the owner gave them, even when it holds a team word', async () => {
  const { env } = setup();
  const t = await team(env);
  const put = (who, over) => call(env, 'PUT', '/v1/me/profile', { token: who.token, body: { name: 'Ana Admin', slug: 'ana-admin', roleLine: 'Writer', bio: BIO, ...over } });
  const same = await put(t.admin, {});
  assert.equal(same.status, 200, JSON.stringify(same.json));
  assert.equal((await put(t.admin, { name: 'Admin Ana' })).status, 422); // a different name with the word is still refused
  assert.equal((await put(t.admin, { name: 'Ana  ADMIN.' })).status, 200); // the same name, only spacing and case differ
});

test('hardening 10: look-alike letters, numerals as letters, and mixed alphabets cannot pose as the team', async () => {
  const { env } = setup();
  const t = await team(env);
  const put = (who, over) => call(env, 'PUT', '/v1/me/profile', { token: who.token, body: { name: 'Peter Writer', slug: 'peter-writer', roleLine: 'Writer', bio: BIO, ...over } });
  const bad = ['Аdmin', 'Αdmin', 'ａｄｍｉｎ', 'Adm1n', 'M@yobe', 'teаm', 'Mod3rator', 'St4ff', '5upport', '0fficial', 'Officia1', 'Off1cial', 'Mаyobe Bros', 'Joseph Мbwambo', 'Anna Kuzмina'];
  for (const name of bad) {
    const r = await put(t.pub, { name });
    assert.equal(r.status, 422, name);
    assert.ok(r.json.fields.name, name);
  }
  let n = 0;
  for (const name of ['Amani Juma', 'Neema Mushi', 'Joseph Mbwambo', 'Fatma Said', 'Анна Кузнецова', 'Αννα Παπαδοπουλος']) {
    const r = await put(t.pub, { name, slug: `ok-name-${++n}` });
    assert.notEqual(r.status, 500, name);
    assert.ok(!r.json.fields?.name, `${name} ${JSON.stringify(r.json)}`);
  }
  for (const slug of ['admin-mayobe', 'the-administrator', 'mayobe-team-2', 'adm1n-x', 'm4yobe', 'support-desk', 'my-staff']) {
    const r = await put(t.pub, { slug });
    assert.equal(r.status, 422, slug);
    assert.ok(r.json.fields.slug, slug);
  }
  assert.equal((await put(t.pub, { slug: 'peter-writer-2' })).status, 200);
  const own = await put(t.owner, { name: 'Аdmin Owner', slug: 'admin-owner' });
  assert.equal(own.status, 200, JSON.stringify(own.json));
  // a member's own existing slug stays savable (it was theirs before the rule)
  await env.DB.prepare("UPDATE users SET slug = 'team-ana' WHERE email = 'admin@example.com'").run();
  const keep = await put(t.admin, { name: 'Ana Admin', slug: 'team-ana' });
  assert.equal(keep.status, 200, JSON.stringify(keep.json));
  assert.equal((await put(t.admin, { name: 'Ana Admin', slug: 'team-ana-2' })).status, 422);
});

// ---------- 11. content type ----------

test('hardening 11: JSON routes need application/json', async () => {
  const { env } = setup();
  const t = await team(env);
  const send = (path, type, token, body = '{"slug":"ct-x","data":{},"body":"x"}', method = 'POST') => {
    const headers = { 'CF-Connecting-IP': '203.0.113.7' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (type !== null) headers['content-type'] = type;
    return worker.fetch(new Request(`https://cms.test${path}`, { method, headers, body }), env, { waitUntil() {} }).then(async (r) => ({ status: r.status, json: JSON.parse((await r.text()) || 'null') }));
  };
  for (const type of ['text/plain', 'text/plain;charset=UTF-8', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', 'application/jsonx', 'text/json', null]) {
    const r = await send('/v1/drafts', type, t.pub.token);
    assert.equal(r.status, 415, String(type));
    assert.equal(r.json.error, 'unsupported_media_type');
  }
  assert.equal((await send('/v1/auth/login', 'text/plain', null, '{"identifier":"x","key":"y"}')).status, 415);
  assert.equal((await send('/v1/auth/salt', 'text/plain', null, '{"identifier":"x"}')).status, 415);
  assert.equal((await send('/v1/team/invite', 'text/plain', t.owner.token, '{}')).status, 415);
  const d = await newDraft(env, t.pub, { slug: 'ct-d' });
  assert.equal((await send(`/v1/drafts/${d.id}`, 'text/plain', t.pub.token, '{}', 'PUT')).status, 415);
  assert.equal((await send(`/v1/drafts/${d.id}/publish`, 'text/plain', t.admin.token, `{"rev":${d.rev}}`)).status, 415);
  // the right type, with and without a charset, in any case
  for (const type of ['application/json', 'application/json; charset=utf-8', 'Application/JSON']) {
    const r = await send('/v1/drafts', type, t.pub.token, `{"slug":"ct-${Math.random().toString(36).slice(2, 8)}","data":{},"body":"x"}`);
    assert.equal(r.status, 201, type);
  }
  // a body-less publish is still refused for its missing rev, not its type
  assert.equal((await send(`/v1/drafts/${d.id}/publish`, null, t.admin.token, null)).status, 400);
});

// ---------- 12. rate limits ----------

test('hardening 12: per-person budgets on the expensive routes', async () => {
  const { env } = setup();
  const t = await team(env);
  const hits = async (n, fn) => {
    const out = [];
    for (let i = 0; i < n; i++) out.push((await fn(i)).status);
    return out;
  };
  // publish / unpublish / delete share one budget of 30 in 10 minutes
  const pub = await hits(31, () => call(env, 'POST', '/v1/drafts/nope/publish', { token: t.admin.token, body: { rev: 1 } }));
  assert.equal(pub.slice(0, 30).every((s) => s === 404), true, pub.join());
  assert.equal(pub[30], 429);
  assert.equal((await call(env, 'POST', '/v1/posts/first-post/unpublish', { token: t.admin.token, body: {} })).status, 429);
  assert.equal((await call(env, 'POST', '/v1/drafts/nope/publish', { token: t.owner.token, body: { rev: 1 } })).status, 404); // someone else is not held back
  const limited = await call(env, 'POST', '/v1/drafts/nope/publish', { token: t.admin.token, body: { rev: 1 } });
  assert.equal(limited.json.error, 'rate_limited');
  assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  // new drafts: 120 an hour
  const mk = await hits(121, (i) => call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: `rl-${i}`, data: {}, body: 'x' } }));
  assert.equal(mk.slice(0, 120).every((s) => s === 201), true);
  assert.equal(mk[120], 429);
  // pictures: 60 in 10 minutes
  const d = await call(env, 'POST', '/v1/drafts', { token: t.admin.token, body: { slug: 'rl-media', data: {}, body: 'x' } });
  const up = await hits(61, () => raw(env, 'PUT', `/v1/drafts/${d.json.id}/media/Bad_Name.webp`, { token: t.admin.token, bytes: pic(1) }));
  assert.equal(up[59], 422);
  assert.equal(up[60], 429);
  // invitations: 20 an hour
  const inv = await hits(21, () => call(env, 'POST', '/v1/team/invite', { token: t.owner.token, body: {} }));
  assert.equal(inv[19], 400);
  assert.equal(inv[20], 429);
  // catalog reads: 2000 in 10 minutes (the Quality report reads every published post)
  const rd = await hits(2001, () => call(env, 'GET', '/v1/posts', { token: t.admin.token }));
  assert.equal(rd[1999], 200);
  assert.equal(rd[2000], 429);
});

test('hardening 12: GitHub calls in one publish stay small', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'calls-1' });
  const before = fake.requests.length;
  const r = await publish(env, t.admin, d.id, REASON);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const used = fake.requests.length - before;
  console.log(`github requests in one publish: ${used}`);
  assert.ok(used <= 12, `used ${used}`);
});

// ---------- added after the first mutation run (each closes a gap a mutation found) ----------

test('hardening 2: a new post cannot take a site picture outside assets/posts (it exists, nobody uses it)', async () => {
  const { env } = setup({ extraFiles: [['assets/img/topics/spare.webp', pic(5)]] });
  const t = await team(env);
  for (const [k, extra] of [['image', { image: 'assets/img/topics/spare.webp' }], ['emailImage', { emailImage: 'assets/img/topics/spare.webp', emailImageAlt: 'x' }]]) {
    const r = await attempt(env, t, `own-${k.toLowerCase()}`, extra, { n: 150 });
    assert.equal(r.at, 'publish', k);
    assert.equal(r.status, 422, `${k}: ${JSON.stringify(r.json)}`);
    assert.ok(r.json.fields?.[k] || r.json.errors?.length, k);
  }
});

test('hardening 5: a draft a publisher made is not featured by an admin edit', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'flag-admin-edit' });
  const seen = await call(env, 'GET', `/v1/drafts/${d.id}`, { token: t.admin.token });
  const s = await call(env, 'PUT', `/v1/drafts/${d.id}`, { token: t.admin.token, body: { data: { ...seen.json.data, featured: true }, body: seen.json.body, rev: seen.json.rev } });
  assert.equal(s.status, 200); // an admin may feature, so the save passes
  const r = await publish(env, t.admin, d.id, REASON);
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.ok(r.json.fields.featured);
  assert.equal(fake.commits.length, 0);
});

test('hardening 5: a bad alias that got into a draft past the save check is refused at publish', async () => {
  const { env } = setup();
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'alias-late' });
  const put = (data) => env.DB.prepare('UPDATE drafts SET data_json = ?, rev = rev + 1 WHERE id = ?').bind(JSON.stringify(data), d.id).run();
  await put({ ...DATA, aliases: ['../x'] });
  const r = await publish(env, t.admin, d.id, REASON);
  assert.equal(r.status, 422);
  assert.equal(r.json.fields.aliases, 'Alias is not valid.');
  await put({ ...DATA, aliases: Array.from({ length: 11 }, (_, i) => `late-${i}`) });
  assert.equal((await publish(env, t.admin, d.id, REASON)).status, 422);
  await put({ ...DATA, aliases: ['alias-late'] });
  assert.equal((await publish(env, t.admin, d.id, REASON)).status, 422);
});

test('hardening 9: the sign-in name folds only ASCII letters', async () => {
  const { identOf } = await import('../../cms-worker/src/auth.js');
  assert.notEqual(identOf({ identifier: '\u212Aevin' }), 'kevin');
  assert.equal(identOf({ identifier: '  KeVin ' }), 'kevin');
  assert.equal(identOf({ email: 'A@Example.COM' }), 'a@example.com');
});
const b64 = (s) => Buffer.from(s).toString('base64');

// ---------- Windows reserved device names, error text, list field caps ----------

const WIN = ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9', 'CON', 'Nul', 'com0', 'lpt0'];

test('hardening 13: a Windows device name is never a slug, a picture name, an alias or an author slug', async () => {
  const { env, fake } = setup();
  const t = await team(env);
  let seq = 0;
  for (const w of WIN) {
    const slug = w.toLowerCase();
    seq++;
    // a post slug (case-insensitive: the slug rule already lowercases, a capital is refused either way)
    const r = await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: w, data: {}, body: 'x' } });
    assert.equal(r.status, 422, w);
    assert.ok(r.json.fields.slug, w);
    // a slug changed on save
    const d = await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: `ok-${slug}-${seq}`, data: {}, body: 'x' } });
    const s = await call(env, 'PUT', `/v1/drafts/${d.json.id}`, { token: t.pub.token, body: { data: {}, body: 'x', rev: 1, slug: w } });
    assert.equal(s.status, 422, `save ${w}`);
    // picture names, with and without more extension
    for (const name of [`${slug}.webp`, `${w}.webp`]) {
      const m = await raw(env, 'PUT', `/v1/drafts/${d.json.id}/media/${name}`, { token: t.pub.token, bytes: pic(9) });
      assert.equal(m.status, 422, name);
      assert.equal(m.json.error, 'bad_name', name);
    }
    // an alias
    const a = await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: `al-${slug}-${seq}`, data: { ...DATA, aliases: [slug] }, body: 'x' } });
    assert.equal(a.status, 422, `alias ${w}`);
    assert.equal(a.json.fields.aliases, 'Alias is not valid.');
    // an author slug
    const p = await call(env, 'PUT', '/v1/me/profile', { token: t.pub.token, body: { name: 'Peter Writer', slug, roleLine: 'Writer', bio: BIO } });
    assert.equal(p.status, 422, `profile ${w}`);
    assert.ok(p.json.fields.slug);
  }
  // names that only START with a device name are fine
  for (const ok of ['console', 'con-man', 'com10', 'lpt10', 'auxiliary', 'nullable']) {
    assert.equal((await call(env, 'POST', '/v1/drafts', { token: t.pub.token, body: { slug: ok, data: {}, body: 'x' } })).status, 201, ok);
  }
  assert.equal(fake.commits.length, 0);
});

test('hardening 13: the guard refuses a device name in any path it would write or delete', async () => {
  const md = b64('---\ntitle: T\n---\nBody\n');
  const before = { siteConfig: REAL_CONFIG, files: {} };
  for (const w of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9', 'CON']) {
    for (const path of [`content/posts/${w}.md`, `assets/posts/${w}.webp`, `assets/img/authors/${w}.webp`]) {
      assert.throws(() => guardChange([{ path, contents: md }], [], before), { message: `blocked: ${path}` }, path);
      assert.throws(() => guardChange([], [path], { files: { [path]: md } }), { message: `blocked: ${path}` }, `delete ${path}`);
    }
  }
  for (const path of ['content/posts/console.md', 'assets/posts/com10.webp', 'assets/img/authors/lpt10.webp']) {
    assert.doesNotThrow(() => guardChange([{ path, contents: md }], [], before), path);
  }
});

test('hardening 14: error text built from input has no hidden characters and is short', async () => {
  const { env } = setup();
  const t = await team(env);
  // the build's own messages echo what was typed (the category here); a draft saved past the field checks is written straight in
  const d = await newDraft(env, t.pub, { slug: 'echo-1' });
  const nasty = `nope${'x'.repeat(2000)}`;
  await env.DB.prepare('UPDATE drafts SET data_json = ?, rev = rev + 1 WHERE id = ?').bind(JSON.stringify({ ...DATA, category: nasty, label: '', image: 'assets/posts/habari-cover.webp' }), d.id).run();
  const r = await publish(env, t.admin, d.id, REASON);
  assert.equal(r.status, 422);
  const all = JSON.stringify(r.json);
  assert.ok(Array.isArray(r.json.errors), all.slice(0, 300));
  assert.ok(!/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u2028\u2029\u200b]/.test(JSON.parse(all).errors.join('')), all.slice(0, 200));
  for (const e of r.json.errors) assert.ok([...e].length <= 300, String([...e].length));
  assert.ok(r.json.errors.some((e) => /unknown category/.test(e)));
});

test('hardening 14: the lists cap what they return', async () => {
  const live = `---\ntitle: '${'T'.repeat(500)}\u202e'\ndate: 2026-04-13\nauthor: Mclean Mbaga\ncategory: educational\n---\n\nBody.\n`;
  const search = [...SEARCH, { s: 'long-title', t: `${'T'.repeat(500)}\u202e`, u: `/post/${'u'.repeat(400)}/`, e: 'x', c: 'c'.repeat(500), l: '', d: '2026-04-13' }];
  const { env } = setup({ extraFiles: [['content/posts/long-title.md', live]], search });
  const t = await team(env);
  const d = await newDraft(env, t.pub, { slug: 'long-list' });
  const huge = { ...DATA, title: 'L'.repeat(900), category: 'c'.repeat(900), label: 'l'.repeat(900), date: 'd'.repeat(900), author: 'a'.repeat(900) };
  await env.DB.prepare('UPDATE drafts SET data_json = ?, rev = rev + 1 WHERE id = ?').bind(JSON.stringify(huge), d.id).run();
  const r = await call(env, 'GET', '/v1/posts', { token: t.admin.token });
  assert.equal(r.status, 200);
  const mine = r.json.find((p) => p.slug === 'long-list');
  for (const k of ['title', 'category', 'label', 'date', 'author']) assert.ok([...mine[k]].length <= 300, `${k} ${[...mine[k]].length}`);
  assert.ok(r.json.some((p) => p.slug === 'long-title'));
  for (const p of r.json) {
    for (const k of ['title', 'url', 'category', 'label', 'date', 'author']) {
      if (typeof p[k] === 'string') {
        assert.ok([...p[k]].length <= 300, `${p.slug}.${k}`);
        assert.ok(!/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(p[k]), `${p.slug}.${k}`);
      }
    }
  }
});

test('hardening 13: the helpers themselves (case, extension, trailing dots, hidden characters)', async () => {
  const { isWindowsReserved, pathReserved } = await import('../../cms-worker/src/reserved.js');
  const { safeText } = await import('../../cms-worker/src/http.js');
  for (const n of ['CON', 'Con.md', 'nul.', 'aux . ', 'COM1.webp', 'lpt9.tar.gz']) assert.ok(isWindowsReserved(n), n);
  for (const n of ['console', 'com10', 'lpt10', 'a-con', 'con-x', '']) assert.ok(!isWindowsReserved(n), n);
  assert.ok(pathReserved('content/posts/CON.md'));
  assert.ok(!pathReserved('content/posts/console.md'));
  assert.equal(safeText('a\u202eb\u200bc\u0007d\n e'), 'a b c d e');
  assert.equal([...safeText('x'.repeat(1000))].length, 300);
});
