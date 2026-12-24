// CMS Worker: "Share app" (src/app-share.js). The owner or an administrator opens a download page for the admin app for 24 hours, on a
// new private link each time; the page is outside search engines, hands out the installers of the newest release and counts the people
// who pressed a download button (one per browser per link). The SERVER refuses every wrong role.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import worker from '../../cms-worker/src/index.js';
import { makeEnv, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { resetAppShareCache, SHARE_MS } from '../../cms-worker/src/app-share.js';

const KEY = Buffer.alloc(32, 7).toString('base64url');
const PAGE = 'https://mayobebros.com';
const REL = 'https://github.com/Matt763/Mayobe-Bros-Web/releases';
const LINK_RE = /^https:\/\/mayobebros\.com\/get-app\/([abcdefghjkmnpqrstuvwxyz23456789]{10})$/;

function setup(over = {}) {
  resetAppShareCache();
  const asked = [];
  const env = makeEnv({
    APP_PAGE_ORIGIN: PAGE,
    APP_FETCH: async (url) => { asked.push(String(url)); return new Response('version: 0.3.9\nfiles:\n  - url: x\n'); },
    ...over,
  });
  return { env, asked };
}

async function ready(env, email, name, role) {
  const invite = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code: invite, key: KEY });
  assert.equal(r.status, 200);
  const id = r.json.me.id;
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), id).run();
  return { id, token: r.json.token };
}
async function team(env) {
  return {
    owner: await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner'),
    admin: await ready(env, 'admin@example.com', 'Ana Admin', 'admin'),
    pub: await ready(env, 'pub@example.com', 'Peter Pub', 'publisher'),
  };
}

/** A browser: no sign-in, any method, the answer as text. */
async function web(env, method, path, { cookie, ip = '203.0.113.50' } = {}) {
  const headers = { 'CF-Connecting-IP': ip, ...(cookie ? { cookie } : {}) };
  const res = await worker.fetch(new Request(`https://mayobebros.com${path}`, { method, headers, redirect: 'manual' }), env, { waitUntil() {} });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const share = async (env, token) => (await call(env, 'POST', '/v1/app-share', { token, body: {} })).json;
const keyOf = (url) => url.match(LINK_RE)[1];
const counts = async (env, token) => (await call(env, 'GET', '/v1/app-share', { token })).json;

test('only the owner and an administrator may see, open or close the download page', async () => {
  const { env } = setup();
  const t = await team(env);
  for (const [method, body] of [['GET'], ['POST', {}], ['DELETE']]) {
    assert.equal((await call(env, method, '/v1/app-share', { body })).status, 401, `${method} signed out`);
    assert.equal((await call(env, method, '/v1/app-share', { token: t.pub.token, body })).status, 403, `${method} publisher`);
  }
  assert.equal((await counts(env, t.admin.token)).active, false);
  assert.equal((await share(env, t.admin.token)).active, true);
  assert.equal((await call(env, 'DELETE', '/v1/app-share', { token: t.owner.token })).status, 200);
});

test('off until someone shares: then a private link for exactly 24 hours, the same link while it is open', async () => {
  const { env } = setup();
  const t = await team(env);
  const before = await counts(env, t.owner.token);
  assert.deepEqual(before, { active: false, url: null, expiresAt: null, by: null, link: { windows: 0, linux: 0, total: 0 }, all: { windows: 0, linux: 0, total: 0 } });
  const at = Date.now();
  const a = await share(env, t.owner.token);
  assert.match(a.url, LINK_RE);
  assert.equal(SHARE_MS, 24 * 3600 * 1000);
  assert.ok(a.expiresAt >= at + SHARE_MS && a.expiresAt <= Date.now() + SHARE_MS);
  assert.equal(a.by, 'Mclean Mbaga');
  const again = await share(env, t.admin.token);
  assert.equal(again.url, a.url, 'a second press does not break the link already sent');
  assert.equal(again.expiresAt, a.expiresAt);
  const audit = await env.DB.prepare("SELECT action FROM audit WHERE action LIKE 'app.%'").all();
  assert.deepEqual(audit.results.map((r) => r.action), ['app.share_started']);
});

test('the page: one hero with two download buttons, hidden from search engines, no script, never cached', async () => {
  const { env } = setup();
  const t = await team(env);
  const { url } = await share(env, t.owner.token);
  const p = await web(env, 'GET', `/get-app/${keyOf(url)}`);
  assert.equal(p.status, 200);
  assert.match(p.headers.get('content-type'), /^text\/html/);
  assert.equal(p.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(p.headers.get('cache-control'), 'no-store');
  assert.equal(p.headers.get('referrer-policy'), 'no-referrer');
  const csp = p.headers.get('content-security-policy');
  assert.match(csp, /default-src 'none'/);
  assert.doesNotMatch(csp, /unsafe|script-src/);
  assert.match(p.text, /<meta name="robots" content="noindex, nofollow">/);
  // the domain's own header rule replaces the header above on mayobebros.com, so the page carries the same rules itself
  const meta = /<meta http-equiv="content-security-policy" content="([^"]+)">/.exec(p.text);
  assert.ok(meta, 'the page states its own content rules');
  assert.equal(meta[1], csp.replace("frame-ancestors 'none'; ", ''));
  assert.doesNotMatch(p.text, /<script/i);
  // the hero and nothing else (owner, 2026-12-24): the logo, the titles, two buttons, one line, the laptop
  assert.deepEqual([...p.text.matchAll(/action="\/get-app\/[a-z0-9]{10}\/([a-z]+)"/g)].map((m) => m[1]), ['windows', 'linux']);
  const words = p.text.replace(/<head>[\s\S]*<\/head>/, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(words, /Download for Windows/);
  assert.match(words, /Download for Linux/);
  assert.equal((p.text.match(/<h1/g) || []).length, 1);
  assert.equal((p.text.match(/<section/g) || []).length, 1);
  assert.doesNotMatch(p.text, /<nav|<h2|<footer/);
  assert.match(p.text, /Version 0\.3\.9/);
  assert.doesNotMatch(p.text, /\bcode\b|sorry|please/i);
  const css = await web(env, 'GET', '/get-app/page.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type'), /^text\/css/);
  assert.match(css.text, /@media \(prefers-reduced-motion: reduce\)/, 'the motion stops for people who switch it off');
  assert.doesNotMatch(css.text, /url\((?!"?\/get-app\/f\/)/, 'nothing from another address');
});

test('the pictures and the font of the page: served here, kept by the browser, outside search engines, nothing else in that folder', async () => {
  const { env } = setup();
  const t = await team(env);
  const { url } = await share(env, t.owner.token);
  const p = await web(env, 'GET', `/get-app/${keyOf(url)}`);
  const css = (await web(env, 'GET', '/get-app/page.css')).text;
  const used = [...new Set([...(p.text + css).matchAll(/\/get-app\/f\/([a-z0-9.-]+)/g)].map((m) => m[1]))];
  const TYPES = { avif: 'image/avif', webp: 'image/webp', jpg: 'image/jpeg', woff2: 'font/woff2' };
  assert.ok(used.length >= 5, used.join(' '));
  let bytes = 0;
  for (const name of used) {
    const res = await worker.fetch(new Request(`${PAGE}/get-app/f/${name}`), env, { waitUntil() {} });
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get('content-type'), TYPES[name.split('.').pop()], name);
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow', name);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable', name);
    const body = Buffer.from(await res.arrayBuffer());
    assert.match(name, new RegExp(`\\.${createHash('sha256').update(body).digest('hex').slice(0, 8)}\\.`), `${name} names its own content`);
    assert.ok(body.length > 500 && body.length < 250_000, `${name}: ${body.length} bytes`);
    bytes += body.length;
  }
  assert.ok(bytes < 700_000, `${bytes} bytes in all`);
  for (const bad of ['laptop.avif', '..%2Fpage.css', 'constructor', '__proto__']) assert.notEqual((await web(env, 'GET', `/get-app/f/${bad}`)).status, 200, bad);
  // the preview WhatsApp and Telegram draw under the link: only while the link is open
  assert.match(p.text, /<meta property="og:image" content="https:\/\/mayobebros\.com\/get-app\/f\/preview\.[0-9a-f]{8}\.jpg">/);
  assert.doesNotMatch((await web(env, 'GET', '/get-app')).text, /og:image/);
});

test('switched off: a wrong link, no link, a finished day and a closed share all show the same page with no button', async () => {
  const { env } = setup();
  const t = await team(env);
  const off = async (path, why) => {
    const p = await web(env, 'GET', path);
    assert.equal(p.status, 410, why);
    assert.match(p.text, /switched off/i, why);
    assert.doesNotMatch(p.text, /<form/i, why);
    assert.equal(p.headers.get('x-robots-tag'), 'noindex, nofollow', why);
  };
  await off('/get-app', 'never shared');
  await off('/get-app/', 'never shared, slash');
  await off('/get-app/abcdefghjk', 'a made-up link');
  const first = await share(env, t.owner.token);
  await off('/get-app/abcdefghjk', 'a wrong link while open');
  await off('/get-app', 'the bare address while open');
  await env.DB.prepare('UPDATE app_shares SET expires_at = ?').bind(Date.now()).run();
  await off(`/get-app/${keyOf(first.url)}`, 'after 24 hours');
  assert.equal((await counts(env, t.owner.token)).active, false);
  const second = await share(env, t.admin.token);
  assert.notEqual(second.url, first.url, 'a new link each time');
  await off(`/get-app/${keyOf(first.url)}`, 'the old link stays off');
  assert.equal((await web(env, 'GET', `/get-app/${keyOf(second.url)}`)).status, 200);
  const stopped = await call(env, 'DELETE', '/v1/app-share', { token: t.owner.token });
  assert.equal(stopped.json.active, false);
  await off(`/get-app/${keyOf(second.url)}`, 'closed by hand');
});

test('a download button sends the newest installer and counts one person per browser', async () => {
  const { env, asked } = setup();
  const t = await team(env);
  const { url } = await share(env, t.owner.token);
  const k = keyOf(url);
  const win = await web(env, 'POST', `/get-app/${k}/windows`);
  assert.equal(win.status, 303);
  assert.equal(win.headers.get('location'), `${REL}/download/admin-v0.3.9/Mayobe-Admin-0.3.9-x64.exe`);
  assert.equal(win.headers.get('referrer-policy'), 'no-referrer');
  const cookie = win.headers.get('set-cookie');
  assert.match(cookie, /^mb_get=[A-Za-z0-9_-]{16,}; Path=\/get-app; Max-Age=86400; Secure; HttpOnly; SameSite=Lax$/);
  const mine = cookie.split(';')[0];
  assert.equal((await web(env, 'POST', `/get-app/${k}/linux`, { cookie: mine })).headers.get('location'), `${REL}/download/admin-v0.3.9/Mayobe-Admin-0.3.9-amd64.deb`);
  assert.deepEqual((await counts(env, t.owner.token)).link, { windows: 0, linux: 1, total: 1 }, 'the same browser is one person');
  assert.equal((await web(env, 'POST', `/get-app/${k}/appimage`, { ip: '203.0.113.50' })).headers.get('location'), `${REL}/download/admin-v0.3.9/Mayobe-Admin-0.3.9-x86_64.AppImage`);
  await web(env, 'POST', `/get-app/${k}/windows`);
  assert.deepEqual((await counts(env, t.owner.token)).link, { windows: 1, linux: 2, total: 3 }, 'another browser on the same network is another person');
  assert.equal(asked.filter((u) => u === `${REL}/latest/download/latest.yml`).length, 1, 'the version is asked once, then remembered');
  const rows = (await env.DB.prepare('SELECT * FROM app_downloads').all()).results;
  assert.ok(!JSON.stringify(rows).includes(mine.split('=')[1]) && !JSON.stringify(rows).includes('203.0.113'), 'no cookie value and no address is stored');
  assert.match((await web(env, 'GET', `/get-app/${k}`)).text, /3 downloads/);
  // the next link starts from zero; the total keeps counting
  await call(env, 'DELETE', '/v1/app-share', { token: t.owner.token });
  const next = await share(env, t.owner.token);
  await web(env, 'POST', `/get-app/${keyOf(next.url)}/windows`, { cookie: mine });
  const c = await counts(env, t.owner.token);
  assert.deepEqual(c.link, { windows: 1, linux: 0, total: 1 });
  assert.deepEqual(c.all, { windows: 2, linux: 2, total: 4 });
});

test('a closed link hands out nothing and counts nothing', async () => {
  const { env } = setup();
  const t = await team(env);
  const { url } = await share(env, t.owner.token);
  await call(env, 'DELETE', '/v1/app-share', { token: t.owner.token });
  const r = await web(env, 'POST', `/get-app/${keyOf(url)}/windows`);
  assert.equal(r.status, 410);
  assert.equal(r.headers.get('location'), null);
  assert.equal((await counts(env, t.owner.token)).all.total, 0);
  assert.equal((await web(env, 'GET', `/get-app/${keyOf(url)}/windows`)).status, 405, 'a link preview cannot press the button');
});

test('when the release cannot be read, nothing is counted and the page says to try again', async () => {
  for (const answer of [async () => { throw new Error('offline'); }, async () => new Response('no', { status: 500 }), async () => new Response('version: 1.0.0/../../x\n')]) {
    const { env } = setup({ APP_FETCH: answer });
    const t = await team(env);
    const { url } = await share(env, t.owner.token);
    const r = await web(env, 'POST', `/get-app/${keyOf(url)}/windows`);
    assert.equal(r.status, 503);
    assert.equal(r.headers.get('location'), null);
    assert.match(r.text, /Try again/);
    assert.equal((await counts(env, t.owner.token)).all.total, 0);
    assert.equal((await web(env, 'GET', `/get-app/${keyOf(url)}`)).status, 200, 'the page itself still opens');
  }
});

test('one address cannot press without end', async () => {
  const { env } = setup();
  const t = await team(env);
  const { url } = await share(env, t.owner.token);
  let last;
  for (let i = 0; i < 31; i++) last = await web(env, 'POST', `/get-app/${keyOf(url)}/windows`, { ip: '198.51.100.9' });
  assert.equal(last.status, 429);
  assert.equal((await counts(env, t.owner.token)).link.total, 30);
});
