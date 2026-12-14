// CMS Worker (cms-worker/): skeleton, schema and test harness.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call } from '../../cms-worker/test/helpers.mjs';
import { json, error, readJson, route } from '../../cms-worker/src/http.js';

const CORS = (headers) => [...headers.keys()].filter((k) => k.toLowerCase().startsWith('access-control-'));
const post = (body, headers = {}) => new Request('https://cms.test/x', { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body });
const LIMIT = 64 * 1024;

test('cms: unknown route is 404 {"error":"not_found"}', async () => {
  const env = makeEnv();
  const r = await call(env, 'GET', '/v1/nothing-here');
  assert.equal(r.status, 404);
  assert.deepEqual(r.json, { error: 'not_found' });
  assert.equal(r.headers.get('content-type'), 'application/json; charset=utf-8');
  assert.equal(r.headers.get('cache-control'), 'no-store');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('cms: body over the limit is 413', async () => {
  const big = JSON.stringify({ a: 'x'.repeat(LIMIT + 10) });
  // announced too large: refused before reading
  let res = await readJson(post(big), LIMIT).catch((e) => e);
  assert.ok(res instanceof Response);
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: 'too_large' });
  // not announced (streamed body, no Content-Length): refused by the bytes actually read
  const bytes = new TextEncoder().encode(big);
  const stream = new ReadableStream({ start(c) { for (let i = 0; i < bytes.length; i += 4096) c.enqueue(bytes.slice(i, i + 4096)); c.close(); } });
  const req = new Request('https://cms.test/x', { method: 'POST', body: stream, duplex: 'half', headers: { 'content-type': 'application/json' } });
  assert.equal(req.headers.get('content-length'), null);
  res = await readJson(req, LIMIT).catch((e) => e);
  assert.ok(res instanceof Response);
  assert.equal(res.status, 413);
  assert.deepEqual(await res.json(), { error: 'too_large' });
  // under the limit: parsed
  assert.deepEqual(await readJson(post('{"ok":1}'), LIMIT), { ok: 1 });
  // malformed and non-object JSON: 400 bad_json
  for (const bad of ['{nope', '', '"text"', '[1]', 'null']) {
    res = await readJson(post(bad), LIMIT).catch((e) => e);
    assert.ok(res instanceof Response, bad);
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'bad_json' });
  }
});

test('cms: OPTIONS and any Origin header get no CORS headers', async () => {
  const env = makeEnv();
  for (const origin of ['https://mayobebros.com', 'https://evil.example', 'null']) {
    const o = await call(env, 'OPTIONS', '/v1/nothing-here', { headers: { Origin: origin, 'Access-Control-Request-Method': 'POST' } });
    assert.ok([404, 405].includes(o.status));
    assert.deepEqual(CORS(o.headers), []);
    const g = await call(env, 'GET', '/v1/nothing-here', { headers: { Origin: origin } });
    assert.deepEqual(CORS(g.headers), []);
  }
});

test('cms: json, error and route helpers', async () => {
  const r = json({ a: 1 }, 201);
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { a: 1 });
  assert.deepEqual(await error(403, 'forbidden').json(), { error: 'forbidden' });
  assert.deepEqual(await error(409, 'conflict', 'Draft changed.').json(), { error: 'conflict', message: 'Draft changed.' });
  const table = [['GET', /^\/v1\/drafts\/([a-z0-9-]+)$/, (req, m) => json({ id: m[1] })]];
  const hit = await route(table, new Request('https://cms.test/v1/drafts/abc-1'));
  assert.deepEqual(await hit.json(), { id: 'abc-1' });
  const wrongMethod = await route(table, new Request('https://cms.test/v1/drafts/abc-1', { method: 'DELETE' }));
  assert.equal(wrongMethod.status, 405);
  assert.deepEqual(await wrongMethod.json(), { error: 'method_not_allowed' });
  assert.equal((await route(table, new Request('https://cms.test/v1/other'))).status, 404);
});

test('cms: schema has every table, and the harness gives D1, R2 and secrets', async () => {
  const env = makeEnv({ GITHUB: 'fake' });
  const names = (await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all()).results.map((r) => r.name);
  for (const t of ['users', 'invites', 'sessions', 'recovery_codes', 'login_fails', 'audit', 'drafts', 'draft_versions', 'draft_media']) assert.ok(names.includes(t), t);
  assert.equal(env.GITHUB, 'fake');
  assert.equal(makeEnv().GITHUB, undefined);
  assert.ok(env.PEPPER && env.TOTP_KEY);
  // role is checked, email is unique, defaults are set
  const now = Date.now();
  await env.DB.prepare("INSERT INTO users(email, name, role, created_at) VALUES('a@b.c', 'A', 'owner', ?)").bind(now).run();
  const u = await env.DB.prepare('SELECT * FROM users').first();
  assert.equal(u.active, 1);
  assert.equal(u.totp_on, 0);
  await assert.rejects(env.DB.prepare("INSERT INTO users(email, name, role, created_at) VALUES('a@b.c', 'B', 'admin', ?)").bind(now).run());
  await assert.rejects(env.DB.prepare("INSERT INTO users(email, name, role, created_at) VALUES('z@b.c', 'Z', 'king', ?)").bind(now).run());
  // R2 stub
  await env.MEDIA.put('d/1/a.webp', new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: 'image/webp' } });
  const o = await env.MEDIA.get('d/1/a.webp');
  assert.equal(o.size, 3);
  assert.deepEqual([...new Uint8Array(await o.arrayBuffer())], [1, 2, 3]);
  assert.equal(o.httpMetadata.contentType, 'image/webp');
  assert.deepEqual((await env.MEDIA.list({ prefix: 'd/1/' })).objects, [{ key: 'd/1/a.webp', size: 3 }]);
  await env.MEDIA.delete('d/1/a.webp');
  assert.equal(await env.MEDIA.get('d/1/a.webp'), null);
});
