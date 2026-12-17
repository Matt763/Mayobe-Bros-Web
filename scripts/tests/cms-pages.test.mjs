// CMS Worker, Phase E: GET /v1/pages, GET and PUT /v1/pages/:slug change the BODY of a page of content/pages/ in ONE guarded
// commit. The registry (pages-schema.js) says who may change what; guards.js checks the same rules again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8 } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { guardChange } from '../../cms-worker/src/guards.js';
import { PAGES, PAGE_SLUGS, splitPage, checkPageBody, urlProblem, pagePicturesIn } from '../../cms-worker/src/pages-schema.js';
import { parseFrontMatter } from '../../scripts/lib/frontmatter.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PAGES_DIR = path.join(ROOT, 'content/pages');
const real = (slug) => fs.readFileSync(path.join(PAGES_DIR, `${slug}.html`), 'utf8');

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const CONFIG = '{\n  "name": "Mayobe Bros",\n  "authors": [\n    { "name": "Mclean Mbaga", "slug": "mclean-mbaga", "role": "Writer", "bio": "x" }\n  ]\n}\n';

function setup(extra = {}) {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', JSON.stringify([{ slug: 'educational', name: 'Education' }])],
    ['site.config.json', CONFIG],
    ['content/posts/one.md', '---\ntitle: One\n---\nx'],
    ['data/search.json', '[]'],
  ]);
  for (const slug of PAGE_SLUGS) files.set(`content/pages/${slug}.html`, real(slug));
  for (const [k, v] of Object.entries(extra)) files.set(k, v);
  const fake = new FakeGitHub({ files });
  const env = makeEnv({ GITHUB: fake, GH_APP_ID: '123456', GH_INSTALLATION_ID: '987', GH_APP_KEY: PEM });
  return { env, fake };
}
async function member(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY }, { ip: '203.0.113.7' });
  assert.equal(r.status, 200);
  const slug = name.toLowerCase().replace(/[^a-z]+/g, '-');
  const profile = JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'x'.repeat(160) });
  await env.DB.prepare('UPDATE users SET totp_enc = ?, totp_on = 1, profile_json = ? WHERE id = ?').bind(await seal(newTotpSecret(), env.TOTP_KEY), profile, r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
const list = (env, who) => call(env, 'GET', '/v1/pages', { token: who.token });
const one = (env, who, slug) => call(env, 'GET', `/v1/pages/${slug}`, { token: who.token });
const put = (env, who, slug, body, rev, extra = {}) => call(env, 'PUT', `/v1/pages/${slug}`, { token: who.token, body: { body, rev, ...extra } });
const file = (fake, slug) => fake.files.get(`content/pages/${slug}.html`);

// ---------- the registry ----------

test('registry: every file of content/pages/ has an entry and the entry matches its kind', () => {
  const onDisk = fs.readdirSync(PAGES_DIR).filter((f) => f.endsWith('.html')).map((f) => f.slice(0, -5)).sort();
  assert.deepEqual(onDisk, [...PAGE_SLUGS].sort(), 'a page was added or removed in content/pages/: classify it in cms-worker/src/pages-schema.js (and the app copy)');
  for (const slug of onDisk) {
    const kind = parseFrontMatter(real(slug)).data.kind;
    const tier = PAGES[slug].tier;
    if (kind === 'legal') assert.equal(tier, 'legal', slug);
    else if (kind === 'status') assert.equal(tier, 'status', slug);
    else assert.equal(tier, 'company', `${slug} (${kind})`);
    if (tier === 'status') assert.ok(PAGES[slug].why.length > 20, `${slug} has a reason`);
  }
});

test('registry: the real pages split, and every editable page passes the rules against itself', () => {
  for (const slug of PAGE_SLUGS) {
    const parts = splitPage(real(slug));
    assert.ok(parts, slug);
    assert.equal(parts.head + parts.body, real(slug), slug);
    if (PAGES[slug].tier === 'status') continue;
    const r = checkPageBody(parts.body, parts.body);
    assert.deepEqual(r.errors, [], slug);
    // and the guard lets an untouched real page through
    const text = real(slug);
    assert.doesNotThrow(() => guardChange([{ path: `content/pages/${slug}.html`, contents: Buffer.from(text).toString('base64') }], [], { files: new Map([[`content/pages/${slug}.html`, text]]) }), slug);
  }
});

// ---------- roles and reading ----------

test('pages: owner and admin see the list, a publisher and a visitor do not; status pages cannot be opened', async () => {
  const { env } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  let r = await list(env, admin);
  assert.equal(r.status, 200);
  assert.equal(r.json.pages.length, PAGE_SLUGS.length);
  const by = (res) => Object.fromEntries(res.json.pages.map((p) => [p.slug, p]));
  assert.equal(by(r).about.canEdit, true);
  assert.equal(by(r)['privacy-policy'].canEdit, false);
  assert.match(by(r)['privacy-policy'].why, /owner/);
  assert.equal(by(r).manage.canEdit, false);
  assert.ok(by(r).manage.why);
  assert.match(by(r).about.rev, /^[0-9a-f]{40}$/);
  r = await list(env, owner);
  assert.equal(by(r)['privacy-policy'].canEdit, true);
  assert.equal(by(r).newsletter.canEdit, false);
  assert.equal((await list(env, pub)).status, 403);
  assert.equal((await call(env, 'GET', '/v1/pages', {})).status, 401);
  r = await one(env, admin, 'about');
  assert.equal(r.status, 200);
  assert.equal(r.json.body, splitPage(real('about')).body);
  assert.equal(r.json.head, splitPage(real('about')).head);
  assert.equal((await one(env, admin, 'privacy-policy')).json.canEdit, false);
  assert.equal((await one(env, owner, 'manage')).status, 403);
  assert.equal((await one(env, owner, 'nothing-here')).status, 404);
  assert.equal((await one(env, pub, 'about')).status, 403);
});

// ---------- one commit ----------

test('pages: an admin edit of a company page is ONE commit that changes only that file, only its body', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await one(env, admin, 'about')).json;
  const before = fake.commits.length;
  const next = g.body.replace('We write in simple English', 'We write in plain English');
  assert.notEqual(next, g.body);
  const r = await put(env, admin, 'about', next, g.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.state, 'published');
  assert.match(r.json.commit, /^[0-9a-f]{40}$/);
  assert.equal(fake.commits.length, before + 1);
  const c = fake.commits.at(-1);
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path), ['content/pages/about.html']);
  assert.deepEqual(c.fileChanges.deletions ?? [], []);
  const now = file(fake, 'about');
  assert.equal(splitPage(now).head, g.head);
  assert.equal(splitPage(now).body, next);
  assert.match(c.message.headline, /^Page: About us/);
  const row = await env.DB.prepare("SELECT detail_json, target FROM audit WHERE action = 'page.updated'").first();
  assert.equal(row.target, 'page:about');
  const d = JSON.parse(row.detail_json);
  assert.deepEqual(Object.keys(d).sort(), ['commit', 'reasonLength', 'role', 'slug']);
  assert.equal(d.role, 'admin');
  assert.ok(!row.detail_json.includes('honest'));
  // the same text again: nothing is committed
  const g2 = (await one(env, admin, 'about')).json;
  const again = await put(env, admin, 'about', g2.body, g2.rev);
  assert.deepEqual(again.json, { state: 'unchanged', slug: 'about' });
  assert.equal(fake.commits.length, before + 1);
});

test('pages: a legal page is the owner\'s, needs a reason of 10+ characters, and an admin is refused by the server', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const g = (await one(env, owner, 'cache-policy')).json;
  const next = `${g.body.trimEnd()}\n<p>We checked this page again.</p>\n`;
  const commits = fake.commits.length;
  let r = await put(env, admin, 'cache-policy', next, g.rev, { reason: 'A good enough reason' });
  assert.equal(r.status, 403);
  assert.equal(r.json.error, 'forbidden');
  r = await put(env, owner, 'cache-policy', next, g.rev);
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'reason_needed');
  r = await put(env, owner, 'cache-policy', next, g.rev, { reason: 'too short' });
  assert.equal(r.status, 422);
  assert.equal(fake.commits.length, commits);
  r = await put(env, owner, 'cache-policy', next, g.rev, { reason: 'Added a line after the yearly review.' });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.length, commits + 1);
  assert.match(fake.commits.at(-1).message.body, /Reason: Added a line after the yearly review\./);
  const row = await env.DB.prepare("SELECT detail_json FROM audit WHERE action = 'page.updated'").first();
  const d = JSON.parse(row.detail_json);
  assert.equal(d.reasonLength, 'Added a line after the yearly review.'.length);
  assert.equal(d.role, 'owner');
  assert.ok(!row.detail_json.includes('review'), 'the reason text is not in the audit');
});

test('pages: a status page is never changed, by anyone', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const commits = fake.commits.length;
  for (const slug of ['manage', 'newsletter']) {
    const r = await put(env, owner, slug, '<p>New</p>', 'a'.repeat(40), { reason: 'Trying to change it anyway' });
    assert.equal(r.status, 403, slug);
    assert.equal(r.json.error, 'not_editable');
  }
  assert.equal((await put(env, owner, 'not-a-page', '<p>New</p>', 'a'.repeat(40))).status, 404);
  assert.equal(fake.commits.length, commits);
});

// ---------- every refusal ----------

const HIDDEN = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);
const REFUSED = [
  ['a removed token', (b) => b.replace('{{email:general}}', 'info@example.com'), 'tokens', /\{\{email:general\}\}/],
  ['a removed block closer', (b) => b.replace('{{/comments}}', ''), 'tokens', /comments/],
  ['an added token', (b) => `${b}<p>{{email:support}}</p>`, 'tokens', /added/],
  ['an unknown token', (b) => `${b}<p>{{secret-thing}}</p>`, 'tokens', /secret-thing|added/],
  ['a stray brace pair', (b) => `${b}<p>{{ broken</p>`, 'token', /\{\{/],
  ['a script', (b) => `${b}<script>alert(1)</script>`, 'tag', /script/],
  ['an iframe', (b) => `${b}<iframe src="https://example.com"></iframe>`, 'tag', /iframe/],
  ['an object', (b) => `${b}<object data="https://example.com/x"></object>`, 'tag', /object/],
  ['an embed', (b) => `${b}<embed src="https://example.com/x">`, 'tag', /embed/],
  ['a form', (b) => `${b}<form action="https://example.com"><input name="a"></form>`, 'tag', /form/],
  ['a style block', (b) => `${b}<style>body{display:none}</style>`, 'tag', /style/],
  ['a style attribute', (b) => `${b}<p style="color:red">x</p>`, 'attr', /style/],
  ['an svg', (b) => `${b}<svg><circle r="1"></circle></svg>`, 'tag', /svg/],
  ['an inline handler', (b) => `${b}<p onclick="steal()">x</p>`, 'attr', /onclick/],
  ['a handler with odd spacing and capitals', (b) => `${b}<img src="https://example.com/a.png" alt="" OnErRoR = "steal()">`, 'attr', /onerror/],
  ['a javascript link', (b) => `${b}<a href="javascript:steal()">x</a>`, 'url', /javascript/],
  ['a disguised javascript link', (b) => `${b}<a href="  Java&#x09;Script&colon;steal()">x</a>`, 'url', /&amp;/],
  ['a javascript link hidden behind leading zeros', (b) => `${b}<a href="&#00000106;avascript:steal()">x</a>`, 'url', /&amp;/],
  ['a javascript link hidden behind hex leading zeros', (b) => `${b}<a href="&#x0000006A;avascript:steal()">x</a>`, 'url', /&amp;/],
  ['a javascript link with no semicolon', (b) => `${b}<a href="&#106avascript:steal()">x</a>`, 'url', /&amp;/],
  ['a javascript link written as AMP then a reference', (b) => `${b}<a href="&AMP;#106;avascript:steal()">x</a>`, 'url', /&amp;/],
  ['a data link', (b) => `${b}<a href="data:text/html,x">x</a>`, 'url', /data/],
  ['a data picture', (b) => `${b}<img src="data:image/png;base64,AAAA" alt="">`, 'url', /data/],
  ['a protocol-relative link', (b) => `${b}<a href="//example.com/x">x</a>`, 'url', /slashes/],
  ['a loose less-than sign', (b) => `${b}<p>1 < 2</p>`, 'lt', /</],
  ['a comment', (b) => `${b}<!-- note -->`, 'lt', /</],
  ['a direction-changing character', (b) => `${b}<p>${HIDDEN}text</p>`, 'hidden', /hidden/],
  ['a zero-width character', (b) => `${b}<p>te${ZWSP}xt</p>`, 'hidden', /hidden/],
  ['a too long text', (b) => `${b}<p>${'a'.repeat(210 * 1024)}</p>`, 'size', /200 KB/],
  ['an empty text', () => '  \n', 'empty', /empty/],
  ['a noscript with a closing tag hidden in an attribute (mutation XSS)', (b) => `${b}<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript>`, 'tag', /noscript/],
  ['a plain new noscript note', (b) => `${b}<noscript><p>Turn on scripts.</p></noscript>`, 'tag', /noscript/],
  ['an attribute value with a greater-than sign', (b) => `${b}<a href="/contact/" title="a > b">x</a>`, 'attr', /"<" or ">"/],
  ['an attribute value with a less-than sign (single quotes)', (b) => `${b}<a href="/contact/" title='<b>'>x</a>`, 'attr', /"<" or ">"/],
  ['a textarea', (b) => `${b}<textarea></textarea>`, 'tag', /textarea/],
  ['a title element', (b) => `${b}<title>x</title>`, 'tag', /title/],
  ['xmp, noembed, noframes and plaintext', (b) => `${b}<xmp>x</xmp><noembed>x</noembed><noframes>x</noframes><plaintext>`, 'tag', /xmp/],
  ['a mixed-case script', (b) => `${b}<ScRiPt>alert(1)</sCrIpT>`, 'tag', /script/],
  ['a mixed-case closing iframe', (b) => `${b}</IFrame>`, 'tag', /iframe/],
  ['a tag split across lines with a handler', (b) => `${b}<img\n  src="https://example.com/a.png"\n  alt=""\n  onerror\n  =\n  "alert(1)"\n>`, 'attr', /onerror/],
  ['a link split across lines with a javascript address', (b) => `${b}<a\nhref\n=\n"java\nscript:alert(1)"\n>x</a>`, 'url', /javascript/],
  ['a data attribute', (b) => `${b}<p data-x="1">x</p>`, 'attr', /data-x/],
];

for (const [name, change, rule, message] of REFUSED) {
  test(`pages: ${name} is refused with 422 and nothing is committed`, async () => {
    const { env, fake } = setup();
    const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
    const g = (await one(env, admin, 'contact')).json;
    const commits = fake.commits.length;
    const r = await put(env, admin, 'contact', change(g.body), g.rev);
    assert.equal(r.status, 422, JSON.stringify(r.json).slice(0, 300));
    assert.equal(r.json.error === 'invalid' || r.json.error === 'reason_needed', true);
    assert.ok(r.json.rules.includes(rule), `${rule} in ${r.json.rules}`);
    assert.match(r.json.errors.join(' '), message);
    assert.equal(fake.commits.length, commits);
    assert.equal(file(fake, 'contact'), real('contact'));
  });
}

test('pages: the note that is already on the Privacy Policy stays; a changed or extra noscript is refused', () => {
  const { body } = splitPage(real('privacy-policy'));
  assert.match(body, /<noscript><p>Without JavaScript nothing is counted\.<\/p><\/noscript>/);
  assert.deepEqual(checkPageBody(body, body).errors, []);
  assert.equal(checkPageBody(body, body.replace('nothing is counted', 'nothing is counted here')).ok, false);
  assert.equal(checkPageBody(body, `${body}<noscript><p>Without JavaScript nothing is counted.</p></noscript>`).ok, false, 'a second copy');
  assert.equal(checkPageBody(body.replace(/<noscript>[\s\S]*?<\/noscript>/, ''), body).ok, false, 'a page that has none cannot gain one');
});

test('pages: removing an id other pages link to is refused (the counter opt-out on the Privacy Policy)', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const g = (await one(env, owner, 'privacy-policy')).json;
  assert.match(g.body, /id="stats-opt-out"/);
  const commits = fake.commits.length;
  let r = await put(env, owner, 'privacy-policy', g.body.replace('id="stats-opt-out"', ''), g.rev, { reason: 'Tidying up the headings' });
  assert.equal(r.status, 422);
  assert.ok(r.json.rules.includes('id'));
  assert.match(r.json.errors.join(' '), /stats-opt-out/);
  r = await put(env, owner, 'privacy-policy', g.body.replace('id="stats-off"', 'id="other"'), g.rev, { reason: 'Tidying up the headings' });
  assert.equal(r.status, 422);
  assert.match(r.json.errors.join(' '), /stats-off/);
  assert.equal(fake.commits.length, commits);
});

test('pages: moving a token inside the text is allowed when the blocks stay balanced', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await one(env, admin, 'advertise')).json;
  const next = g.body.replace('Email {{email:general}} or use', 'Use');
  const r = await put(env, admin, 'advertise', `${next.trimEnd()}\n<p>Write to {{email:general}}.</p>\n`, g.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.at(-1).fileChanges.additions.length, 1);
});

// ---------- conflict ----------

test('pages: a stale revision is a conflict with the live body, and writes nothing', async () => {
  const { env, fake } = setup();
  const a = await member(env, 'a@example.com', 'Ada Admin', 'admin');
  const b = await member(env, 'b@example.com', 'Bo Admin', 'admin');
  const g = (await one(env, a, 'about')).json;
  const first = await put(env, b, 'about', `${g.body.trimEnd()}\n<p>Added by Bo.</p>\n`, g.rev);
  assert.equal(first.status, 200);
  const commits = fake.commits.length;
  const r = await put(env, a, 'about', `${g.body.trimEnd()}\n<p>Added by Ada.</p>\n`, g.rev);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'live_changed');
  assert.match(r.json.live.body, /Added by Bo/);
  assert.match(r.json.live.rev, /^[0-9a-f]{40}$/);
  assert.equal(fake.commits.length, commits);
});

// ---------- pictures ----------

const toB64 = (u8) => Buffer.from(u8).toString('base64');

test('pages: a page picture goes in the SAME commit; an unused, broken or taken one is refused', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const g = (await one(env, admin, 'about')).json;
  const pic = vp8(1600, 900);
  const body = `${g.body.trimEnd()}\n<p><img src="/assets/img/pages/team-photo.webp" alt="The team at work" width="1600" height="900"></p>\n`;
  const commits = fake.commits.length;
  let r = await put(env, admin, 'about', g.body, g.rev, { pictures: [{ name: 'team-photo.webp', bytes: toB64(pic) }] });
  assert.equal(r.status, 422, 'a picture the text does not use');
  assert.equal(r.json.error, 'picture_invalid');
  r = await put(env, admin, 'about', body, g.rev, { pictures: [{ name: 'team-photo.webp', bytes: toB64(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16])) }] });
  assert.equal(r.status, 422, 'not a WebP');
  r = await put(env, admin, 'about', body, g.rev, { pictures: [{ name: 'Team Photo.webp', bytes: toB64(pic) }] });
  assert.equal(r.status, 400, 'a bad name');
  assert.equal(fake.commits.length, commits);
  r = await put(env, admin, 'about', body, g.rev, { pictures: [{ name: 'team-photo.webp', bytes: toB64(pic) }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.length, commits + 1);
  assert.deepEqual(fake.commits.at(-1).fileChanges.additions.map((a) => a.path).sort(), ['assets/img/pages/team-photo.webp', 'content/pages/about.html']);
  // the name is taken by a different picture now
  const g2 = (await one(env, admin, 'about')).json;
  r = await put(env, admin, 'about', `${g2.body.trimEnd()}\n<p>More.</p>\n`, g2.rev, { pictures: [{ name: 'team-photo.webp', bytes: toB64(vp8(1700, 900)) }] });
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'picture_in_use');
});

// ---------- the guard on its own ----------

test('guard: a page path is written only for an editable slug, with the front matter as it was and a body that passes', () => {
  const text = real('about');
  const parts = splitPage(text);
  const add = (slug, t) => [{ path: `content/pages/${slug}.html`, contents: Buffer.from(t).toString('base64') }];
  const files = (slug, t) => ({ files: new Map([[`content/pages/${slug}.html`, t]]) });
  assert.doesNotThrow(() => guardChange(add('about', parts.head + parts.body.replace('honest', 'plain')), [], files('about', text)));
  // front matter changed by one byte
  assert.throws(() => guardChange(add('about', text.replace('title: About us', 'title: About us!')), [], files('about', text)), /blocked/);
  assert.throws(() => guardChange(add('about', text.replace('menu: true', 'menu: false')), [], files('about', text)), /blocked/);
  // a status page, a slug outside the registry, no pre-image, no front matter
  const status = real('manage');
  assert.throws(() => guardChange(add('manage', `${status}<p>x</p>`), [], files('manage', status)), /blocked/);
  assert.throws(() => guardChange(add('surprise', text), [], files('surprise', text)), /blocked/);
  assert.throws(() => guardChange(add('about', text), [], {}), /blocked/);
  assert.throws(() => guardChange(add('about', parts.body), [], files('about', text)), /blocked/);
  // a page file is never deleted
  assert.throws(() => guardChange([], ['content/pages/about.html'], files('about', text)), /blocked/);
});

test('rules: addresses never decode references: any & except a plain &amp; is refused, even with leading zeros', () => {
  for (const bad of ['&#00000106;avascript:x', '&#0000000106;avascript:x', '&#x0000006A;avascript:x', '&#106avascript:x', '&#106;avascript:x', '&Tab;javascript:x', '&NewLine;javascript:x', 'java&#115;cript:x', '&AMP;x', '/a?b=1&c=2', '&#0;x', '&#1114112;x']) assert.notEqual(urlProblem(bad), '', bad);
  for (const ok of ['/a?b=1&amp;c=2', 'https://example.com/?a=1&amp;b=2']) assert.equal(urlProblem(ok), '', ok);
  // once, "&amp;" becomes "&", and what follows is plain text: "&amp;#106;" is the five characters "&#106;", not a "j"
  assert.equal(urlProblem('/x&amp;#106;avascript:y'), '');
});

test('rules: addresses are seen through spaces, control characters and capitals', () => {
  for (const bad of ['javascript:x', ' JAVASCRIPT:x', 'java\tscript:x', 'vbscript:x', 'data:text/html,x', 'blob:x', 'file:///etc/passwd', '//evil.example/x']) assert.notEqual(urlProblem(bad), '', bad);
  for (const ok of ['https://example.com', 'http://example.com', 'mailto:a@example.com', 'tel:+255123', '/contact/', '#top', '{{base}}/about/', 'assets/img/pages/a.webp', '{{mail:general}}']) assert.equal(urlProblem(ok), '', ok);
});

test('rules: pictures a body uses are found with or without {{base}} and a leading slash', () => {
  assert.deepEqual(pagePicturesIn('<img src="assets/img/pages/a.webp"><img src="/assets/img/pages/b-c.webp"><img src="{{base}}/assets/img/pages/d.webp"><img src="assets/posts/e.webp">').sort(), ['a.webp', 'b-c.webp', 'd.webp']);
});
