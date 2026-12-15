// CMS Worker, Phase D: the media rules (media-spec.js), the guard's new allowed paths (guards.js), the hero and page picture
// route (PUT /v1/site/pictures, ONE commit with the picture and the one changed path) and a post's video files through
// the draft media routes and publish.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { vp8, vp8l, padded, riff } from '../../cms-worker/test/webp-samples.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetCatalogCache } from '../../cms-worker/src/catalog.js';
import { resetTokenCache, setClock } from '../../cms-worker/src/github.js';
import { guardChange, categoryImages, setCategoryImages, setKeys } from '../../cms-worker/src/guards.js';
import { checkMedia, kindOfPath, MEDIA_KINDS } from '../../cms-worker/src/media-spec.js';
import worker from '../../cms-worker/src/index.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const pair = await crypto.subtle.generateKey(
  { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
const pkcs8 = Buffer.from(await crypto.subtle.exportKey('pkcs8', pair.privateKey)).toString('base64');
const PEM = `-----BEGIN PRIVATE KEY-----\n${pkcs8.match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----\n`;

const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const CONFIG = read('site.config.json');
const CATEGORIES = read('content/categories.json');
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

// ---- file samples (headers only where the check reads only headers) ----
const heroOk = (w = 1600, h = 900) => vp8(w, h);
const mp4 = (extra = 0) => Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31, ...new Array(extra).fill(7)]);
const webm = (extra = 0) => Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01, 0x42, 0xf2, 0x81, 0x04, 0x42, 0xf3, 0x81, 0x08, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6d, 0x42, 0x87, 0x81, 0x04, ...new Array(extra).fill(7)]);
const vtt = (text = 'WEBVTT\n\n00:00.000 --> 00:02.000\nHello\n') => new TextEncoder().encode(text);

// ---------- media-spec: the bytes decide, never the name ----------

test('media spec: a hero or page picture is a real still WebP, banner-shaped, 1280 to 1920 px wide, at most 250,000 bytes', () => {
  assert.deepEqual(checkMedia('hero', heroOk()), { ok: true, width: 1600, height: 900 });
  assert.equal(checkMedia('page', heroOk(1280, 720)).ok, true);
  assert.equal(checkMedia('hero', heroOk(1920, 1080)).ok, true);
  assert.equal(checkMedia('hero', heroOk(1100, 620)).error, 'too_small'); // under 1280 wide
  assert.equal(checkMedia('hero', heroOk(2400, 1200)).error, 'too_wide'); // a side over 1920
  assert.equal(checkMedia('hero', heroOk(1600, 1400)).error, 'bad_shape'); // not a banner
  assert.equal(checkMedia('hero', heroOk(1900, 300)).error, 'bad_shape');
  assert.equal(checkMedia('hero', padded(1500, 260_000)).error, 'too_large');
  assert.equal(checkMedia('hero', new Uint8Array(0)).error, 'bad_file');
  assert.equal(checkMedia('hero', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])).error, 'bad_file'); // a PNG
  assert.equal(checkMedia('hero', riff([['VP8X', [0x02, 0, 0, 0, 0xff, 0x05, 0, 0x6f, 0x02, 0]], ['ANIM', [0, 0, 0, 0, 0, 0]]])).ok, false); // animated
});

test('media spec: video files are judged by their own bytes and ceilings (8 MB; captions 100 KB)', () => {
  assert.equal(checkMedia('mp4', mp4()).ok, true);
  assert.equal(checkMedia('webm', webm()).ok, true);
  assert.equal(checkMedia('vtt', vtt()).ok, true);
  assert.equal(checkMedia('vtt', new Uint8Array([0xef, 0xbb, 0xbf, ...vtt()])).ok, true); // a byte order mark is allowed
  assert.equal(checkMedia('mp4', webm()).ok, false); // a WebM named .mp4
  assert.equal(checkMedia('webm', mp4()).ok, false);
  assert.equal(checkMedia('mp4', new TextEncoder().encode('MZ\x90\x00 an executable')).ok, false);
  assert.equal(checkMedia('mp4', Uint8Array.from([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x71, 0x74, 0x20, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).ok, false); // a QuickTime brand
  assert.equal(checkMedia('vtt', vtt('hello\n')).ok, false);
  assert.equal(checkMedia('vtt', vtt('WEBVTT\n\n00:00.000 --> 00:01.000\n<script>alert(1)</script>\n')).ok, false);
  assert.equal(checkMedia('vtt', Uint8Array.from([0x57, 0x45, 0x42, 0x56, 0x54, 0x54, 0x0a, 0xff, 0xfe])).ok, false); // not UTF-8
  assert.equal(checkMedia('mp4', mp4(7_999_976)).ok, true);
  assert.equal(checkMedia('mp4', mp4(8_000_000)).error, 'too_large');
  assert.equal(checkMedia('webm', webm(8_000_000)).error, 'too_large');
  assert.equal(checkMedia('vtt', vtt(`WEBVTT\n\n${'a'.repeat(100_000)}`)).error, 'too_large');
  assert.equal(MEDIA_KINDS.mp4.max, 8_000_000);
  assert.equal(kindOfPath('assets/video/clip.webm'), 'webm');
  assert.equal(kindOfPath('assets/img/heroes/about.webp'), 'hero');
  assert.equal(kindOfPath('assets/img/pages/about.webp'), 'page');
  for (const p of ['assets/video/Clip.webm', 'assets/video/a/b.webm', 'assets/video/a.mov', 'assets/video/../a.webm', 'assets/img/heroes/a/b.webp', 'assets/img/heroes/A.webp', 'assets/posts/a.webp', null]) assert.equal(kindOfPath(p), null, String(p));
});

// ---------- guardChange: new paths, bytes checked there too ----------

test('guard: hero, page and video paths are added only with bytes that are what the name says', () => {
  const before = { siteConfig: CONFIG, categoriesText: CATEGORIES };
  const ok = [
    ['assets/img/heroes/new-one.webp', heroOk()], ['assets/img/pages/new-one.webp', heroOk(1920, 900)],
    ['assets/video/clip.webm', webm()], ['assets/video/clip.mp4', mp4()], ['assets/video/clip.vtt', vtt()],
  ];
  for (const [path, bytes] of ok) assert.doesNotThrow(() => guardChange([{ path, contents: b64(bytes) }], [], before), path);
  const bad = [
    ['assets/img/heroes/x.webp', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20])], // a PNG named .webp
    ['assets/img/heroes/x.webp', padded(1500, 260_000)], // too big
    ['assets/img/heroes/x.webp', heroOk(900, 500)], // too small
    ['assets/img/pages/x.webp', heroOk(1600, 1500)], // not a banner
    ['assets/video/x.mp4', webm()], ['assets/video/x.webm', mp4()], ['assets/video/x.mp4', mp4(8_000_000)],
    ['assets/video/x.vtt', vtt('not captions')], ['assets/video/x.mp4', new TextEncoder().encode('<html>')],
  ];
  for (const [path, bytes] of bad) assert.throws(() => guardChange([{ path, contents: b64(bytes) }], [], before), { message: `blocked: ${path}` }, `${path} ${bytes.length}`);
  // paths: other types, other folders, traversal, nested folders, capitals, double hyphens
  for (const path of [
    'assets/video/x.mov', 'assets/video/x.gif', 'assets/video/x.webm.exe', 'assets/video/sub/x.webm', 'assets/video/../x.webm', 'assets/video/home/x.webm',
    'assets/img/heroes/../../index.html', 'assets/img/heroes/sub/x.webp', 'assets/img/heroes/X.webp', 'assets/img/heroes/a--b.webp', 'assets/img/heroes/x.png',
    'assets/img/topics/x.webp', 'assets/img/x.webp', 'assets/pdf/x.pdf', 'assets/img/heroes/con.webp', 'assets/video/nul.webm',
  ]) {
    assert.throws(() => guardChange([{ path, contents: b64(heroOk()) }], [], before), { message: `blocked: ${path}` }, path);
  }
  // the picture and video files may never be deleted by a person
  for (const path of ['assets/img/heroes/about.webp', 'assets/video/x.webm']) assert.throws(() => guardChange([], [path], before), { message: `blocked: ${path}` }, `delete ${path}`);
  // a bad base64 body is refused
  assert.throws(() => guardChange([{ path: 'assets/video/x.webm', contents: '***' }], [], before), { message: 'blocked: assets/video/x.webm' });
});

test('guard: pageHeroes may change only to a hero or page WebP added in the same commit, never gain or lose a key', () => {
  const heroes = JSON.parse(CONFIG).pageHeroes;
  const before = { siteConfig: CONFIG, categoriesText: CATEGORIES };
  const picture = { path: 'assets/img/heroes/about-0a1b2c3d.webp', contents: b64(heroOk()) };
  const next = (m) => setKeys(CONFIG, { pageHeroes: { ...heroes, ...m } });
  const cfg = (text) => ({ path: 'site.config.json', contents: b64(new TextEncoder().encode(text)) });
  assert.doesNotThrow(() => guardChange([picture, cfg(next({ about: picture.path }))], [], before));
  // the path is not added in this commit
  assert.throws(() => guardChange([cfg(next({ about: picture.path }))], [], before), { message: 'blocked: site.config.json' });
  // an existing file of the site is not enough either
  assert.throws(() => guardChange([cfg(next({ about: 'assets/img/heroes/contact.webp' }))], [], before), { message: 'blocked: site.config.json' });
  // wrong folder, wrong type, traversal
  for (const v of ['assets/img/topics/educational-2560.webp', 'assets/img/heroes/a.png', 'assets/img/heroes/../../x.webp', 'https://example.com/x.webp', '/assets/img/heroes/x.webp']) {
    assert.throws(() => guardChange([picture, cfg(next({ about: v }))], [], before), { message: 'blocked: site.config.json' }, v);
  }
  // a key gained or lost
  assert.throws(() => guardChange([picture, cfg(next({ 'brand-new': picture.path }))], [], before), { message: 'blocked: site.config.json' });
  const { about: _drop, ...fewer } = heroes;
  assert.throws(() => guardChange([cfg(setKeys(CONFIG, { pageHeroes: fewer }))], [], before), { message: 'blocked: site.config.json' });
  // something else in the file changed with it
  assert.throws(() => guardChange([picture, cfg(next({ about: picture.path }).replace('"name": "Mayobe Bros"', '"name": "Other"'))], [], before), { message: 'blocked: site.config.json' });
});

test('guard: categories.json changes only the picture strings of its entries, to a hero or page WebP added in the same commit', () => {
  const imgs = categoryImages(CATEGORIES);
  assert.ok(imgs.size >= 30);
  assert.equal(imgs.get('educational').value, 'assets/img/topics/educational-2560.webp');
  assert.ok(imgs.has('educational/results/csee'));
  const before = { siteConfig: CONFIG, categoriesText: CATEGORIES };
  const picture = { path: 'assets/img/heroes/results-csee-aabbccdd.webp', contents: b64(heroOk()) };
  const cat = (text) => ({ path: 'content/categories.json', contents: b64(new TextEncoder().encode(text)) });
  const good = setCategoryImages(CATEGORIES, { 'educational/results/csee': picture.path });
  // exactly one line changed, the layout is the file's own
  const a = CATEGORIES.split('\n');
  const changed = good.split('\n').filter((l, i) => l !== a[i]);
  assert.equal(changed.length, 1);
  assert.match(changed[0], /"image": "assets\/img\/heroes\/results-csee-aabbccdd\.webp"/);
  assert.doesNotThrow(() => guardChange([picture, cat(good)], [], before));
  assert.throws(() => guardChange([cat(good)], [], before), { message: 'blocked: content/categories.json' }); // picture not in the commit
  assert.throws(() => guardChange([picture, cat(good.replace('"name": "Education"', '"name": "Learning"'))], [], before), { message: 'blocked: content/categories.json' });
  assert.throws(() => guardChange([picture, cat(good.replace('"slug": "educational"', '"slug": "learn"'))], [], before), { message: 'blocked: content/categories.json' });
  assert.throws(() => guardChange([picture, cat(good + ' ')], [], before), { message: 'blocked: content/categories.json' });
  assert.throws(() => guardChange([cat(good.replace(picture.path, 'assets/img/topics/x-2560.webp'))], [], before), { message: 'blocked: content/categories.json' });
  assert.throws(() => guardChange([cat(CATEGORIES.replace(/\]\s*$/, ',{"name":"X","slug":"x","image":"a"}]'))], [], before), { message: 'blocked: content/categories.json' });
  assert.throws(() => guardChange([cat('{ not json')], [], before), { message: 'blocked: content/categories.json' });
  // no categories text known: always blocked
  assert.throws(() => guardChange([picture, cat(good)], [], { siteConfig: CONFIG }), { message: 'blocked: content/categories.json' });
  assert.throws(() => setCategoryImages(CATEGORIES, { nope: picture.path }));
});

// ---------- PUT /v1/site/pictures ----------

function setup() {
  setClock(() => Date.now());
  resetTokenCache();
  resetCatalogCache();
  const files = new Map([
    ['content/categories.json', CATEGORIES],
    ['site.config.json', CONFIG],
    ['data/search.json', '[]'],
    ['data/tags.json', '[]'],
    ['data/post-index.json', '[]'],
    ['assets/img/heroes/about.webp', heroOk(1920, 1080)],
  ]);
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
const getSlots = (env, who) => call(env, 'GET', '/v1/site/pictures', { token: who.token });
const putPic = (env, who, slot, bytes, rev) => call(env, 'PUT', '/v1/site/pictures', { token: who.token, body: { slot, bytes: typeof bytes === 'string' ? bytes : b64(bytes), rev } });
const lastCommit = (fake) => fake.commits.at(-1);
const addedBytes = (c, path) => Buffer.from(c.fileChanges.additions.find((a) => a.path === path).contents, 'base64');

test('pictures: GET lists every hero slot and category picture; publishers and strangers are refused', async () => {
  const { env } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const r = await getSlots(env, admin);
  assert.equal(r.status, 200);
  const heroKeys = Object.keys(JSON.parse(CONFIG).pageHeroes);
  assert.equal(r.json.slots.filter((s) => s.id.startsWith('hero:')).length, heroKeys.length);
  assert.ok(r.json.slots.find((s) => s.id === 'hero:about' && s.path === 'assets/img/heroes/about.webp' && s.group === 'Pages'));
  const csee = r.json.slots.find((s) => s.id === 'cat:educational/results/csee');
  assert.equal(csee.group, 'Sections');
  assert.equal(csee.label, 'NECTA CSEE Results');
  assert.equal(r.json.slots.find((s) => s.id === 'cat:educational').group, 'Categories');
  assert.deepEqual(r.json.limits, { maxBytes: 250_000, maxSide: 1920, minWidth: 1280, ratioMin: 1.3, ratioMax: 2.4 });
  assert.match(r.json.rev, /^[0-9a-f]{32}$/);
  assert.equal((await getSlots(env, pub)).status, 403);
  assert.equal((await call(env, 'GET', '/v1/site/pictures', {})).status, 401);
});

test('pictures: a hero picture is ONE commit: the WebP under a new hashed name and the one changed key', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const slots = await getSlots(env, admin);
  const bytes = heroOk(1920, 1080);
  const n = fake.commits.length;
  const r = await putPic(env, admin, 'hero:about', bytes, slots.json.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.state, 'published');
  assert.equal(r.json.path, `assets/img/heroes/about-${sha(bytes).slice(0, 8)}.webp`);
  assert.deepEqual([r.json.width, r.json.height, r.json.size], [1920, 1080, bytes.length]);
  assert.equal(fake.commits.length, n + 1);
  const c = lastCommit(fake);
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path).sort(), ['site.config.json', r.json.path].sort());
  assert.deepEqual(c.fileChanges.deletions ?? [], []);
  assert.deepEqual(new Uint8Array(addedBytes(c, r.json.path)), bytes); // the bytes the Worker checked are the bytes committed
  const lines = CONFIG.split('\n');
  const changed = fake.files.get('site.config.json').split('\n').filter((l, i) => l !== lines[i]);
  const was = lines.find((l) => l.includes('"about": "assets/img/heroes/about.webp"'));
  assert.deepEqual(changed, [was.replace('assets/img/heroes/about.webp', r.json.path)]);
  assert.ok(fake.files.has('assets/img/heroes/about.webp')); // the old picture is not deleted
  // the same slot again with the same bytes: nothing changes
  const g2 = await getSlots(env, admin);
  const again = await putPic(env, admin, 'hero:about', bytes, g2.json.rev);
  assert.equal(again.json.state, 'unchanged');
  assert.equal(fake.commits.length, n + 1);
  // and the audit row names the slot and the commit, never the bytes
  const row = await env.DB.prepare("SELECT detail_json FROM audit WHERE action = 'site.picture'").first();
  assert.equal(JSON.parse(row.detail_json).slot, 'hero:about');
});

test('pictures: a category picture changes only that line of content/categories.json', async () => {
  const { env, fake } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const slots = await getSlots(env, owner);
  const bytes = heroOk(1800, 1000);
  const r = await putPic(env, owner, 'cat:educational/results/csee', bytes, slots.json.rev);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(r.json.path, /^assets\/img\/heroes\/results-csee-[0-9a-f]{8}\.webp$/);
  const c = lastCommit(fake);
  assert.deepEqual(c.fileChanges.additions.map((a) => a.path).sort(), ['content/categories.json', r.json.path].sort());
  const was = CATEGORIES.split('\n');
  const changed = fake.files.get('content/categories.json').split('\n').filter((l, i) => l !== was[i]);
  assert.equal(changed.length, 1);
  assert.ok(changed[0].includes(r.json.path));
  // a category that used the topics picture family
  const g = await getSlots(env, owner);
  const r2 = await putPic(env, owner, 'cat:educational', heroOk(1700, 1000), g.json.rev);
  assert.equal(r2.status, 200, JSON.stringify(r2.json));
  assert.match(r2.json.path, /^assets\/img\/heroes\/educational-2560-[0-9a-f]{8}\.webp$/);
});

test('pictures: every refusal says why and writes nothing', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const pub = await member(env, 'pub@example.com', 'Pia Pub', 'publisher');
  const { rev } = (await getSlots(env, admin)).json;
  const n = fake.commits.length;
  const reason = async (bytes) => {
    const r = await putPic(env, admin, 'hero:about', bytes, rev);
    assert.equal(r.status, 422, JSON.stringify(r.json));
    assert.equal(r.json.error, 'picture_invalid');
    return r.json;
  };
  assert.equal((await reason(padded(1500, 260_000))).reason, 'too_large');
  assert.equal((await reason(padded(1500, 260_000))).max, 250_000);
  assert.equal((await reason(heroOk(900, 500))).reason, 'too_small');
  assert.equal((await reason(heroOk(2500, 1400))).reason, 'too_wide');
  assert.equal((await reason(heroOk(1600, 1600))).reason, 'bad_shape');
  assert.equal((await reason(new TextEncoder().encode('<html>not a picture</html>'))).reason, 'bad_file');
  assert.equal((await reason(mp4())).reason, 'bad_file');
  // not base64, or a slot that does not exist, a stale revision, a role that may not
  assert.equal((await putPic(env, admin, 'hero:about', 'not base64 !!', rev)).status, 400);
  assert.equal((await putPic(env, admin, 'hero:nope', heroOk(), rev)).status, 400);
  assert.equal((await putPic(env, admin, 'cat:nope/nope', heroOk(), rev)).status, 400);
  assert.equal((await putPic(env, admin, '../../etc', heroOk(), rev)).status, 400);
  const stale = await putPic(env, admin, 'hero:about', heroOk(), '0'.repeat(32));
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error, 'live_changed');
  assert.ok(stale.json.live.length > 20);
  assert.equal((await putPic(env, pub, 'hero:about', heroOk(), rev)).status, 403);
  assert.equal((await call(env, 'PUT', '/v1/site/pictures', { body: { slot: 'hero:about', bytes: b64(heroOk()), rev } })).status, 401);
  assert.equal(fake.commits.length, n);
});

test('pictures: one picture, one place: the same bytes on a second slot are refused', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const bytes = heroOk(1700, 900);
  assert.equal((await putPic(env, admin, 'hero:about', bytes, (await getSlots(env, admin)).json.rev)).status, 200);
  const n = fake.commits.length;
  const r = await putPic(env, admin, 'hero:contact', bytes, (await getSlots(env, admin)).json.rev);
  assert.equal(r.status, 409);
  assert.equal(r.json.error, 'picture_in_use');
  assert.equal(fake.commits.length, n);
});

test('pictures: the generic settings route cannot write pageHeroes', async () => {
  const { env, fake } = setup();
  const admin = await member(env, 'admin@example.com', 'Ada Admin', 'admin');
  const n = fake.commits.length;
  const r = await call(env, 'PUT', '/v1/site/settings/pictures', { token: admin.token, body: { rev: 'x', values: { pageHeroes: { about: 'assets/img/heroes/x.webp' } } } });
  assert.equal(r.status, 400);
  assert.equal(fake.commits.length, n);
});

// ---------- a post's video files through the draft routes and publish ----------

const raw = async (env, method, path, { token, bytes, type }) => {
  const h = { 'CF-Connecting-IP': '203.0.113.7', Authorization: `Bearer ${token}`, 'Content-Type': type };
  const res = await worker.fetch(new Request(`https://cms.test${path}`, { method, headers: h, body: bytes }), env, { waitUntil() {} });
  return { status: res.status, json: JSON.parse((await res.text()) || '{}') };
};

test('draft media: video and captions upload under their own names, caps and types; the bytes must match', async () => {
  const { env } = setup();
  const owner = await member(env, 'owner@example.com', 'Olu Owner', 'owner');
  const d = await call(env, 'POST', '/v1/drafts', { token: owner.token, body: { slug: 'clip-post', data: { title: 'Clip post' }, body: 'x' } });
  assert.equal(d.status, 201);
  const put = (name, bytes, type) => raw(env, 'PUT', `/v1/drafts/${d.json.id}/media/${name}`, { token: owner.token, bytes, type });
  let r = await put('clip-post.webm', webm(1000), 'video/webm');
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(r.json.path, 'assets/video/clip-post.webm');
  assert.equal((await put('clip-post.vtt', vtt(), 'text/vtt')).status, 200);
  assert.equal((await put('clip-post-poster.webp', vp8l(900, 500), 'image/webp')).status, 200); // a picture, as before
  // a wrong type header, a disguised file, an oversize file
  assert.equal((await put('clip-post.mp4', mp4(), 'video/webm')).status, 415);
  assert.equal((await put('clip-post.mp4', webm(), 'video/mp4')).status, 415);
  assert.equal((await put('clip-post.mp4', new TextEncoder().encode('<html>x</html>'), 'video/mp4')).status, 415);
  assert.equal((await put('clip-post.mp4', mp4(8_000_000), 'video/mp4')).status, 413);
  assert.equal((await put('clip-post.vtt', vtt('nope'), 'text/vtt')).status, 415);
  assert.equal((await put('clip-post.mov', mp4(), 'video/quicktime')).status, 422);
  assert.equal((await put('..%2Fx.webm', webm(), 'video/webm')).status, 422);
  assert.equal((await put('con.webm', webm(), 'video/webm')).status, 422);
  // the draft's own room is 18 MiB of video: two 7.9 MB files fit, a third does not
  assert.equal((await put('clip-post.mp4', mp4(7_900_000), 'video/mp4')).status, 200);
  assert.equal((await put('clip-post-big.webm', webm(7_900_000), 'video/webm')).status, 200);
  r = await put('clip-post-big2.webm', webm(7_900_000), 'video/webm');
  assert.equal(r.status, 422);
  assert.equal(r.json.error, 'files_too_large');
  // and none of it used up the pictures' room: 10 pictures still fit around them
  for (let i = 0; i < 9; i++) assert.equal((await put(`clip-post-pic-${i}.webp`, vp8l(900 + i, 500), 'image/webp')).status, 200, `picture ${i}`);
  // read back, then remove
  const res = await worker.fetch(new Request(`https://cms.test/v1/drafts/${d.json.id}/media/clip-post.webm`, { headers: { Authorization: `Bearer ${owner.token}`, 'CF-Connecting-IP': '203.0.113.7' } }), env, { waitUntil() {} });
  assert.equal(res.headers.get('content-type'), 'video/webm');
  assert.equal((await call(env, 'DELETE', `/v1/drafts/${d.json.id}/media/clip-post.webm`, { token: owner.token })).status, 204);
});

// ---------- publishing a post with its own video ----------

function cleanBody(extra = '') {
  const para = Array.from({ length: 12 }, () => 'The cat sat on the mat.').join(' ');
  const parts = [];
  for (let s = 1; s <= 8; s++) parts.push(`## Part ${s}\n\n${para}\n\n${para}\n`);
  parts.push(extra);
  parts.push('## Sources and further reading\n\n- [Ministry of Education](https://www.moe.go.tz/)\n');
  return parts.join('\n');
}
const realMclean = JSON.parse(CONFIG).authors.find((a) => a.slug === 'mclean-mbaga');
async function theOwner(env) {
  const email = 'owner2@example.com';
  const code = await createInvite(env, { email, name: 'Mclean Mbaga', role: 'owner' });
  const r = await acceptInvite(env, { email, code, key: KEY });
  const p = { name: 'Mclean Mbaga', slug: 'mclean-mbaga', roleLine: realMclean.role, bio: realMclean.bio, ...(realMclean.social ? { social: realMclean.social } : {}) };
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify(p), await seal(newTotpSecret(), env.TOTP_KEY), 'mclean-mbaga', 'mclean mbaga', r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token };
}
const VIDEO_LINE = '::video[A short clip that shows the study plan on a desk](assets/video/study-clip.webm){poster=assets/posts/study-clip-poster.webp captions=assets/video/study-clip.vtt}';
const POST_DATA = {
  title: 'A study plan with a short video', date: '2026-12-01', category: 'educational', label: 'study-tips',
  excerpt: 'How to plan a week of study before the national exams, in simple steps that fit a school day.',
  image: 'assets/posts/study-clip-cover.webp', imageAlt: 'A notebook with a weekly plan', tags: ['study tips'],
};

test('publish: the video, its poster and its captions go in the same commit as the post, under assets/video', async () => {
  const { env, fake } = setup();
  const who = await theOwner(env);
  const d = await call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug: 'study-clip', data: POST_DATA, body: cleanBody(VIDEO_LINE) } });
  assert.equal(d.status, 201, JSON.stringify(d.json));
  const put = (name, bytes, type) => raw(env, 'PUT', `/v1/drafts/${d.json.id}/media/${name}`, { token: who.token, bytes, type });
  const video = webm(3000);
  for (const [n, b, t] of [['study-clip-cover.webp', vp8l(900, 500), 'image/webp'], ['study-clip-poster.webp', vp8l(901, 500), 'image/webp'], ['study-clip.webm', video, 'video/webm'], ['study-clip.vtt', vtt(), 'text/vtt']]) {
    assert.equal((await put(n, b, t)).status, 200, n);
  }
  const seen = await call(env, 'GET', `/v1/drafts/${d.json.id}`, { token: who.token });
  const before = fake.commits.length;
  const r = await call(env, 'POST', `/v1/drafts/${d.json.id}/publish`, { token: who.token, body: { rev: seen.json.rev, reason: 'Reviewed the clip and the captions.' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(fake.commits.length, before + 1);
  const add = fake.commits.at(-1).fileChanges.additions;
  assert.deepEqual(add.map((a) => a.path).sort(), ['assets/posts/study-clip-cover.webp', 'assets/posts/study-clip-poster.webp', 'assets/video/study-clip.vtt', 'assets/video/study-clip.webm', 'content/posts/study-clip.md'].sort());
  assert.deepEqual(new Uint8Array(Buffer.from(add.find((a) => a.path === 'assets/video/study-clip.webm').contents, 'base64')), video);
});

test('publish: a post that names a video that is neither uploaded nor on the site is refused', async () => {
  const { env, fake } = setup();
  const who = await theOwner(env);
  const d = await call(env, 'POST', '/v1/drafts', { token: who.token, body: { slug: 'study-clip', data: POST_DATA, body: cleanBody(VIDEO_LINE) } });
  assert.equal((await raw(env, 'PUT', `/v1/drafts/${d.json.id}/media/study-clip-cover.webp`, { token: who.token, bytes: vp8l(900, 500), type: 'image/webp' })).status, 200);
  const seen = await call(env, 'GET', `/v1/drafts/${d.json.id}`, { token: who.token });
  const before = fake.commits.length;
  const r = await call(env, 'POST', `/v1/drafts/${d.json.id}/publish`, { token: who.token, body: { rev: seen.json.rev, reason: 'Reviewed everything twice.' } });
  assert.equal(r.status, 422);
  assert.ok(JSON.stringify(r.json).includes('study-clip'));
  assert.equal(fake.commits.length, before);
});
