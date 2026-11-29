// papers-worker (mayobebros.com/pdf/* and /view/*): names, headers, byte ranges, 304s, the PDF_INDEX and PDF_REDIRECT switches, the registry, failures,
// the R2 stand-ins, the upload script (against a fake rclone) and the preview server (scripts/serve.mjs). A memory bucket stands in for R2.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { handle, parseRange, parseRegistry, getRegistry, resetRegistry, filenameFor, isNavigation, PAGE_RE } from '../../papers-worker/src/index.js';
import { memoryBucket, folderBucket, findDist, registryFromStamped } from '../../papers-worker/dev/stand-in.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ORIGIN = 'https://mayobebros.com';
const NODE = process.execPath;

const H1 = '35df418b0760b114', H2 = '6f7dd8afaae9ec05', H3 = '7b72cd916dca3c00', H4 = 'ebcb454233cb9ce0';
const PAGE1 = '/past-papers/csee/additional-mathematics/2019/';
const bytesOf = (n, seed) => Uint8Array.from({ length: n }, (_, i) => (i * 7 + seed) % 251);
const PDF1 = bytesOf(1000, 1), PDF2 = bytesOf(500, 2), VIEW1 = bytesOf(203, 3);
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
const KEY_OK = /^(?:pdf\/[0-9a-f]{16}\.pdf|view\/[0-9a-f]{16}\.mbv|registry\.json)$/;

function setup(vars = {}, files = {}) {
  resetRegistry();
  const bucket = memoryBucket({
    [`pdf/${H1}.pdf`]: PDF1, [`pdf/${H2}.pdf`]: PDF2, [`view/${H1}.mbv`]: VIEW1,
    'registry.json': JSON.stringify({ [H1]: PAGE1 }), ...files,
  });
  return { env: { PAPERS: bucket, ...vars }, bucket };
}
const call = (env, p, { method = 'GET', headers = {} } = {}) => {
  const h = new Headers();
  for (const [k, v] of Object.entries(headers)) if (v !== undefined) h.set(k, v);
  return handle(new Request(ORIGIN + p, { method, headers: h }), env);
};
const body = async (res) => new Uint8Array(await res.arrayBuffer());
const NAV = { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Site': 'none' };
const FETCH = { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Site': 'same-origin' };
const objectCalls = (bucket) => bucket.calls.filter((c) => c.key !== 'registry.json');

test('names: only /pdf/<16 lower-case hex>.pdf and /view/<16 lower-case hex>.mbv exist; everything else is an uncached 404 and never reaches the bucket', async () => {
  const bad = [
    '/', '/pdf', '/pdf/', '/view/', '/pdf/index.html', '/other/' + H1 + '.pdf', `/pdf/${H1.toUpperCase()}.pdf`, `/pdf/${H1.slice(1)}.pdf`, `/pdf/${H1}0.pdf`,
    `/pdf/${H1}.pdf.pdf`, `/pdf/${H1}.PDF`, `/pdf/${H1}.pdf/`, `/pdf/${H1}`, `/pdf/${H1}.mbv`, `/view/${H1}.pdf`, `/view/${H1}.mbv/`, `/view/${H1.toUpperCase()}.mbv`,
    `/view/${H1.slice(1)}.mbv`, `/pdf//${H1}.pdf`, `//pdf/${H1}.pdf`, `/pdf/x/${H1}.pdf`, `/pdf/../registry.json`, '/pdf/..%2fregistry.json', '/pdf/%2e%2e/registry.json',
    `/pdf/%35df418b0760b114.pdf`, `/pdf/${H1}.pdf%00`, `/pdf/${H1}.pdf%2f`, '/pdf/registry.json', '/view/registry.json', `/pdf/g${H1.slice(1)}.pdf`, '/pdf/..%5cregistry.json',
  ];
  const { env, bucket } = setup();
  for (const p of bad) {
    for (const method of ['GET', 'HEAD']) {
      const r = await call(env, p, { method });
      assert.equal(r.status, 404, `${method} ${p}`);
      assert.equal(r.headers.get('cache-control'), 'no-store', p);
      assert.equal(r.headers.get('x-content-type-options'), 'nosniff', p);
      assert.equal(r.headers.get('content-disposition'), null, p);
      assert.equal(r.headers.get('link'), null, p);
      if (method === 'HEAD') assert.equal((await body(r)).length, 0);
    }
  }
  assert.deepEqual(objectCalls(bucket), [], 'a malformed name never touches an object');
  // a query string is ignored on a good name
  assert.equal((await call(env, `/pdf/${H1}.pdf?download=1&x=y`)).status, 200);
});

test('a PDF: the exact headers and the exact bytes (the default switches: indexable by canonical, no redirect, no X-Robots-Tag, no Vary)', async () => {
  const { env, bucket } = setup();
  const r = await call(env, `/pdf/${H1}.pdf`);
  assert.equal(r.status, 200);
  const h = (n) => r.headers.get(n);
  assert.equal(h('content-type'), 'application/pdf');
  assert.equal(h('content-disposition'), `inline; filename="mayobebros-csee-additional-mathematics-2019-${H1.slice(0, 6)}.pdf"`);
  assert.equal(h('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(h('x-content-type-options'), 'nosniff');
  assert.equal(h('cross-origin-resource-policy'), 'same-origin');
  assert.equal(h('link'), `<https://mayobebros.com${PAGE1}>; rel="canonical"`);
  assert.equal(h('accept-ranges'), 'bytes');
  assert.equal(h('content-length'), '1000');
  assert.equal(h('etag'), `"${md5(PDF1)}"`);
  assert.equal(h('x-robots-tag'), null, 'indexable: no X-Robots-Tag');
  assert.equal(h('vary'), null, 'nothing varies while the redirect is off');
  assert.equal(h('location'), null);
  assert.deepEqual(await body(r), PDF1);
  assert.deepEqual(bucket.calls.filter((c) => c.key === `pdf/${H1}.pdf`).map((c) => c.op), ['head', 'get']);
  // ORIGIN changes only the canonical address
  const r2 = await call({ ...env, ORIGIN: 'http://127.0.0.1:8000/' }, `/pdf/${H1}.pdf`);
  assert.equal(r2.headers.get('link'), `<http://127.0.0.1:8000${PAGE1}>; rel="canonical"`);
});

test('HEAD answers like GET without a body', async () => {
  const { env, bucket } = setup();
  const g = await call(env, `/pdf/${H1}.pdf`);
  const r = await call(env, `/pdf/${H1}.pdf`, { method: 'HEAD' });
  assert.equal(r.status, 200);
  for (const n of ['content-type', 'content-disposition', 'cache-control', 'etag', 'link', 'content-length', 'accept-ranges', 'x-content-type-options', 'cross-origin-resource-policy']) assert.equal(r.headers.get(n), g.headers.get(n), n);
  assert.equal((await body(r)).length, 0);
  const before = bucket.calls.filter((c) => c.op === 'get' && c.key === `pdf/${H1}.pdf`).length;
  await call(env, `/pdf/${H1}.pdf`, { method: 'HEAD' });
  assert.equal(bucket.calls.filter((c) => c.op === 'get' && c.key === `pdf/${H1}.pdf`).length, before, 'HEAD never calls get');
  // HEAD with a range is a 206 with the part's length
  const hr = await call(env, `/pdf/${H1}.pdf`, { method: 'HEAD', headers: { Range: 'bytes=10-19' } });
  assert.equal(hr.status, 206);
  assert.equal(hr.headers.get('content-range'), 'bytes 10-19/1000');
  assert.equal(hr.headers.get('content-length'), '10');
  // HEAD of a missing file
  assert.equal((await call(env, `/pdf/${H3}.pdf`, { method: 'HEAD' })).status, 404);
});

test('the file name: from the registry when it knows the paper, otherwise the hash; a missing registry entry means no Link', async () => {
  const { env } = setup();
  const known = await call(env, `/pdf/${H1}.pdf`);
  assert.match(known.headers.get('content-disposition'), /^inline; filename="mayobebros-csee-additional-mathematics-2019-35df41\.pdf"$/);
  const unknown = await call(env, `/pdf/${H2}.pdf`);
  assert.equal(unknown.status, 200);
  assert.equal(unknown.headers.get('content-disposition'), `inline; filename="${H2}.pdf"`);
  assert.equal(unknown.headers.get('link'), null);
  assert.equal(filenameFor(H1, PAGE1), 'mayobebros-csee-additional-mathematics-2019-35df41.pdf');
  assert.equal(filenameFor(H1, null), `${H1}.pdf`);
  assert.equal(filenameFor(H1, '/past-papers/x/../y/2019/'), `${H1}.pdf`);
  // two papers of one subject-year get different names
  const { env: e2 } = setup({}, { 'registry.json': JSON.stringify({ [H1]: PAGE1, [H2]: PAGE1 }) });
  assert.notEqual((await call(e2, `/pdf/${H1}.pdf`)).headers.get('content-disposition'), (await call(e2, `/pdf/${H2}.pdf`)).headers.get('content-disposition'));
});

test('If-None-Match: 304 for a matching, weak, listed or * tag, before any bytes are read, also with a Range', async () => {
  const { env, bucket } = setup();
  const etag = (await call(env, `/pdf/${H1}.pdf`)).headers.get('etag');
  const mark = bucket.calls.length;
  for (const inm of [etag, `W/${etag}`, `"nope", ${etag}`, '*']) {
    const r = await call(env, `/pdf/${H1}.pdf`, { headers: { 'If-None-Match': inm } });
    assert.equal(r.status, 304, inm);
    assert.equal(r.headers.get('etag'), etag);
    assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(r.headers.get('link'), `<https://mayobebros.com${PAGE1}>; rel="canonical"`);
    assert.equal((await body(r)).length, 0);
  }
  assert.ok(bucket.calls.slice(mark).every((c) => c.op !== 'get' || c.key === 'registry.json'), 'a 304 reads no bytes');
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { 'If-None-Match': '"other"' } })).status, 200);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { 'If-None-Match': etag, Range: 'bytes=0-9' } })).status, 304, 'If-None-Match is decided before Range');
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { method: 'HEAD', headers: { 'If-None-Match': etag } })).status, 304);
  assert.equal((await call(env, `/view/${H1}.mbv`, { headers: { 'If-None-Match': (await call(env, `/view/${H1}.mbv`)).headers.get('etag') } })).status, 304);
});

test('parseRange: single ranges, suffix, open end, clamping, 416 and the forms that are ignored', () => {
  const S = 1000;
  assert.deepEqual(parseRange('bytes=0-9', S), { start: 0, end: 9 });
  assert.deepEqual(parseRange('bytes=0-0', S), { start: 0, end: 0 });
  assert.deepEqual(parseRange('bytes=990-', S), { start: 990, end: 999 });
  assert.deepEqual(parseRange('bytes=999-', S), { start: 999, end: 999 });
  assert.deepEqual(parseRange('bytes=-5', S), { start: 995, end: 999 });
  assert.deepEqual(parseRange('bytes=-5000', S), { start: 0, end: 999 });
  assert.deepEqual(parseRange('bytes=500-99999999999', S), { start: 500, end: 999 });
  assert.deepEqual(parseRange(' BYTES=1-2 ', S), { start: 1, end: 2 });
  for (const h of ['bytes=1000-', 'bytes=1000-1005', 'bytes=5000-6000', 'bytes=-0', 'bytes=99999999999999999999999-']) assert.equal(parseRange(h, S), 'unsatisfiable', h);
  assert.equal(parseRange('bytes=-1', 0), 'unsatisfiable');
  assert.equal(parseRange('bytes=0-', 0), 'unsatisfiable');
  for (const h of [null, undefined, '', 'bytes=', 'bytes=-', 'bytes=5-2', 'bytes=0-1,5-6', 'bytes=0-1, 5-6', 'items=0-5', 'bytes 0-5', 'bytes=a-b', 'bytes=1-2-3', '0-5']) assert.equal(parseRange(h, S), null, String(h));
});

test('byte ranges: 206 with the exact bytes, 416 with the size, and a whole 200 for what is not served', async () => {
  const { env, bucket } = setup();
  const ok = [['bytes=0-9', 0, 9], ['bytes=990-', 990, 999], ['bytes=-5', 995, 999], ['bytes=-5000', 0, 999], ['bytes=500-99999', 500, 999], ['bytes=0-0', 0, 0], ['bytes=999-999', 999, 999]];
  for (const [range, a, b] of ok) {
    const r = await call(env, `/pdf/${H1}.pdf`, { headers: { Range: range } });
    assert.equal(r.status, 206, range);
    assert.equal(r.headers.get('content-range'), `bytes ${a}-${b}/1000`, range);
    assert.equal(r.headers.get('content-length'), String(b - a + 1), range);
    assert.equal(r.headers.get('accept-ranges'), 'bytes');
    assert.equal(r.headers.get('content-type'), 'application/pdf');
    assert.equal(r.headers.get('etag'), `"${md5(PDF1)}"`);
    assert.equal(r.headers.get('link'), `<https://mayobebros.com${PAGE1}>; rel="canonical"`);
    assert.deepEqual(await body(r), PDF1.slice(a, b + 1), range);
  }
  // the bucket was asked for exactly the clamped range; the Worker never relies on R2 refusing a bad one
  const ranged = bucket.calls.filter((c) => c.op === 'get' && c.range).map((c) => c.range);
  assert.deepEqual(ranged[0], { offset: 0, length: 10 });
  assert.deepEqual(ranged[1], { offset: 990, length: 10 });
  assert.deepEqual(ranged[3], { offset: 0, length: 1000 });
  for (const range of ['bytes=1000-', 'bytes=5000-6000', 'bytes=-0']) {
    const mark = bucket.calls.length;
    const r = await call(env, `/pdf/${H1}.pdf`, { headers: { Range: range } });
    assert.equal(r.status, 416, range);
    assert.equal(r.headers.get('content-range'), 'bytes */1000', range);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal((await body(r)).length, 0);
    assert.ok(bucket.calls.slice(mark).every((c) => c.op !== 'get' || c.key === 'registry.json'), '416 reads no bytes');
  }
  for (const range of ['bytes=5-2', 'bytes=0-1,5-6', 'items=0-5', 'bytes=', 'junk']) {
    const r = await call(env, `/pdf/${H1}.pdf`, { headers: { Range: range } });
    assert.equal(r.status, 200, range);
    assert.equal(r.headers.get('content-range'), null);
    assert.deepEqual(await body(r), PDF1, range);
  }
  // If-Range: a matching strong tag keeps the range; anything else (other tag, weak tag, a date) gets the whole file
  const etag = `"${md5(PDF1)}"`;
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { Range: 'bytes=0-9', 'If-Range': etag } })).status, 206);
  for (const ir of ['"other"', `W/${etag}`, 'Wed, 21 Oct 2015 07:28:00 GMT']) {
    const r = await call(env, `/pdf/${H1}.pdf`, { headers: { Range: 'bytes=0-9', 'If-Range': ir } });
    assert.equal(r.status, 200, ir);
    assert.deepEqual(await body(r), PDF1);
  }
  // an empty object: any range is unsatisfiable, a plain GET is a 200 with no bytes
  const { env: e2 } = setup({}, { [`pdf/${H3}.pdf`]: new Uint8Array(0) });
  assert.equal((await call(e2, `/pdf/${H3}.pdf`, { headers: { Range: 'bytes=0-0' } })).status, 416);
  const empty = await call(e2, `/pdf/${H3}.pdf`);
  assert.equal(empty.status, 200);
  assert.equal(empty.headers.get('content-length'), '0');
});

test('the browser redirect is OFF by default: a document navigation gets the PDF, whatever the Sec-Fetch headers say', async () => {
  const matrix = [['document', 'navigate'], ['iframe', 'navigate'], ['embed', 'navigate'], ['object', 'navigate'], ['Document', 'Navigate'], ['document', 'cors'], ['empty', 'cors'], ['image', 'no-cors'], [undefined, undefined]];
  for (const vars of [{}, { PDF_REDIRECT: 'off' }, { PDF_REDIRECT: 'ON' }, { PDF_REDIRECT: 'true' }, { PDF_REDIRECT: '1' }, { PDF_REDIRECT: '' }, { PDF_REDIRECT: 'on ' }]) {
    const { env, bucket } = setup(vars);
    for (const [dest, mode] of matrix) {
      for (const method of ['GET', 'HEAD']) {
        const r = await call(env, `/pdf/${H1}.pdf`, { method, headers: { 'Sec-Fetch-Dest': dest, 'Sec-Fetch-Mode': mode, 'Sec-Fetch-Site': 'none' } });
        assert.equal(r.status, 200, `${JSON.stringify(vars)} ${method} ${dest}/${mode}`);
        assert.equal(r.headers.get('content-type'), 'application/pdf');
        assert.equal(r.headers.get('location'), null);
        assert.equal(r.headers.get('vary'), null);
        if (method === 'GET') assert.deepEqual(await body(r), PDF1);
      }
    }
    // a navigation with a Range and with a conditional header is handled like any other request
    assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { ...NAV, Range: 'bytes=0-9' } })).status, 206);
    assert.ok(bucket.calls.some((c) => c.op === 'get' && c.key === `pdf/${H1}.pdf`));
  }
});

test('PDF_REDIRECT "on" (not recommended): only a document, iframe, embed or object NAVIGATION is sent to the page; the reader, crawlers and download managers get the file', async () => {
  const { env, bucket } = setup({ PDF_REDIRECT: 'on' });
  const redirects = [['document', 'navigate'], ['iframe', 'navigate'], ['embed', 'navigate'], ['object', 'navigate'], ['DOCUMENT', 'Navigate']];
  const files = [['empty', 'cors'], ['empty', 'navigate'], ['document', 'cors'], ['document', 'no-cors'], ['document', undefined], [undefined, 'navigate'], ['image', 'no-cors'], ['frame', 'navigate'],
    ['script', 'no-cors'], ['worker', 'same-origin'], ['serviceworker', 'same-origin'], ['style', 'no-cors'], ['audio', 'no-cors'], [undefined, undefined]];
  for (const [dest, mode] of redirects) {
    for (const method of ['GET', 'HEAD']) {
      const r = await call(env, `/pdf/${H1}.pdf`, { method, headers: { 'Sec-Fetch-Dest': dest, 'Sec-Fetch-Mode': mode, 'Sec-Fetch-Site': 'cross-site' } });
      assert.equal(r.status, 302, `${method} ${dest}/${mode}`);
      assert.equal(r.headers.get('location'), PAGE1);
      assert.equal(r.headers.get('cache-control'), 'no-store');
      assert.equal(r.headers.get('vary'), 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site');
      assert.equal((await body(r)).length, 0);
    }
  }
  assert.deepEqual(objectCalls(bucket), [], 'a redirect never touches the bucket object');
  for (const [dest, mode] of files) {
    const r = await call(env, `/pdf/${H1}.pdf`, { headers: { 'Sec-Fetch-Dest': dest, 'Sec-Fetch-Mode': mode } });
    assert.equal(r.status, 200, `${dest}/${mode}`);
    assert.equal(r.headers.get('vary'), 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site', 'the answer now depends on those headers, so it says so');
    assert.deepEqual(await body(r), PDF1);
  }
  // the reader's fetch, with and without a range; a download manager (no Sec-Fetch headers at all)
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: FETCH })).status, 200);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { ...FETCH, Range: 'bytes=0-9' } })).status, 206);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { Range: 'bytes=0-9' } })).status, 206);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { Range: 'bytes=99999-' } })).headers.get('vary'), 'Sec-Fetch-Dest, Sec-Fetch-Mode, Sec-Fetch-Site');
  // the redirect wins over a Range and over If-None-Match on a navigation
  const etag = (await call(env, `/pdf/${H1}.pdf`)).headers.get('etag');
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { ...NAV, Range: 'bytes=0-9' } })).status, 302);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { ...NAV, 'If-None-Match': etag } })).status, 302);
  // no page known for the paper: nothing to redirect to, so a navigation gets the file (or a 404 when there is no such file)
  assert.equal((await call(env, `/pdf/${H2}.pdf`, { headers: NAV })).status, 200);
  assert.equal((await call(env, `/pdf/${H3}.pdf`, { headers: NAV })).status, 404);
  // views are never redirected
  assert.equal((await call(env, `/view/${H1}.mbv`, { headers: NAV })).status, 200);
  // the helper
  assert.equal(isNavigation(new Headers({ 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' })), true);
  assert.equal(isNavigation(new Headers({ 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'cors' })), false);
  assert.equal(isNavigation(new Headers()), false);
});

test('PDF_INDEX: canonical (default) = Link and no X-Robots-Tag; exactly "noindex" = X-Robots-Tag and no Link; never both', async () => {
  const cases = [[{}, 'canonical'], [{ PDF_INDEX: 'canonical' }, 'canonical'], [{ PDF_INDEX: 'NOINDEX' }, 'canonical'], [{ PDF_INDEX: 'index' }, 'canonical'], [{ PDF_INDEX: 'noindex' }, 'noindex']];
  for (const [vars, mode] of cases) {
    const { env } = setup(vars);
    const etag = (await call(env, `/pdf/${H1}.pdf`)).headers.get('etag');
    for (const [method, headers, status] of [['GET', {}, 200], ['HEAD', {}, 200], ['GET', { Range: 'bytes=0-9' }, 206], ['GET', { 'If-None-Match': etag }, 304]]) {
      const r = await call(env, `/pdf/${H1}.pdf`, { method, headers });
      assert.equal(r.status, status);
      const robots = r.headers.get('x-robots-tag'), link = r.headers.get('link');
      assert.equal(robots, mode === 'noindex' ? 'noindex' : null, `${JSON.stringify(vars)} ${method}`);
      assert.equal(link, mode === 'noindex' ? null : `<https://mayobebros.com${PAGE1}>; rel="canonical"`, `${JSON.stringify(vars)} ${method}`);
      assert.ok(!(robots && link), 'never both');
    }
    // the view files are always noindex, nofollow, and never carry a Link
    const v = await call(env, `/view/${H1}.mbv`);
    assert.equal(v.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.equal(v.headers.get('link'), null);
  }
});

test('the view route: octet-stream, noindex nofollow, immutable, same-origin, ranges, never a redirect or a Link', async () => {
  const { env } = setup({ PDF_REDIRECT: 'on', PDF_INDEX: 'canonical' });
  const r = await call(env, `/view/${H1}.mbv`, { headers: NAV });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'application/octet-stream');
  assert.equal(r.headers.get('x-robots-tag'), 'noindex, nofollow');
  assert.equal(r.headers.get('cache-control'), 'public, max-age=31536000, immutable');
  assert.equal(r.headers.get('cross-origin-resource-policy'), 'same-origin');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(r.headers.get('content-length'), '203');
  assert.equal(r.headers.get('content-disposition'), null);
  assert.equal(r.headers.get('link'), null);
  assert.equal(r.headers.get('location'), null);
  assert.equal(r.headers.get('vary'), null);
  assert.deepEqual(await body(r), VIEW1);
  const part = await call(env, `/view/${H1}.mbv`, { headers: { Range: 'bytes=-3' } });
  assert.equal(part.status, 206);
  assert.deepEqual(await body(part), VIEW1.slice(200));
  assert.equal((await call(env, `/view/${H2}.mbv`)).status, 404, 'no view file for that paper');
  assert.equal((await call(env, `/view/${H1}.mbv`, { method: 'HEAD' })).status, 200);
});

test('methods: only GET and HEAD are served', async () => {
  const { env } = setup();
  for (const method of ['POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']) {
    const p = await call(env, `/pdf/${H1}.pdf`, { method });
    assert.equal(p.status, 405, method);
    assert.equal(p.headers.get('allow'), 'GET, HEAD');
    assert.equal((await call(env, `/view/${H1}.mbv`, { method })).status, 405);
    assert.equal((await call(env, '/other/', { method })).status, 404);
  }
});

test('the registry: read from R2, kept 5 minutes, tolerated when missing, damaged or unreadable; bad entries are ignored', async () => {
  // kept in memory for 5 minutes, then read again
  const { env, bucket } = setup();
  const reads = () => bucket.calls.filter((c) => c.key === 'registry.json' && c.op === 'get').length;
  await call(env, `/pdf/${H1}.pdf`);
  await call(env, `/pdf/${H1}.pdf`);
  assert.equal(reads(), 1);
  const t0 = Date.now();
  await getRegistry(env, t0 + 299_000);
  assert.equal(reads(), 1);
  bucket.set('registry.json', JSON.stringify({ [H1]: '/past-papers/psle/kiswahili/2004/' }));
  await getRegistry(env, t0 + 301_000);
  assert.equal(reads(), 2);
  assert.equal((await call(env, `/pdf/${H1}.pdf`)).headers.get('link'), '<https://mayobebros.com/past-papers/psle/kiswahili/2004/>; rel="canonical"');
  // concurrent first requests share one read
  const { env: e1, bucket: b1 } = setup();
  await Promise.all([1, 2, 3, 4].map(() => call(e1, `/pdf/${H1}.pdf`)));
  assert.equal(b1.calls.filter((c) => c.key === 'registry.json').length, 1);

  // missing: files are served, no Link, no redirect, hash as the file name
  const { env: e2 } = setup({ PDF_REDIRECT: 'on' }, {});
  e2.PAPERS.remove('registry.json');
  const missing = await call(e2, `/pdf/${H1}.pdf`, { headers: NAV });
  assert.equal(missing.status, 200);
  assert.equal(missing.headers.get('link'), null);
  assert.equal(missing.headers.get('location'), null);
  assert.equal(missing.headers.get('content-disposition'), `inline; filename="${H1}.pdf"`);
  // damaged, a list, not JSON, unreadable
  for (const text of ['{ not json', '[1,2,3]', 'null', '"x"', '42', '']) {
    const { env: e3 } = setup({ PDF_REDIRECT: 'on' }, { 'registry.json': text });
    const r = await call(e3, `/pdf/${H1}.pdf`, { headers: NAV });
    assert.equal(r.status, 200, text);
    assert.equal(r.headers.get('link'), null);
  }
  const { env: e4 } = setup({ PDF_REDIRECT: 'on' });
  e4.PAPERS.fail('get', new Error('R2 is down'), 'registry.json');
  const down = await call(e4, `/pdf/${H1}.pdf`, { headers: NAV });
  assert.equal(down.status, 200, 'an unreadable registry never stops a file from being served');
  assert.equal(down.headers.get('link'), null);
  // the last good registry survives a failed re-read
  const { env: e5 } = setup();
  await call(e5, `/pdf/${H1}.pdf`);
  e5.PAPERS.fail('get', new Error('R2 is down'), 'registry.json');
  await getRegistry(e5, Date.now() + 400_000);
  assert.equal((await call(e5, `/pdf/${H1}.pdf`)).headers.get('link'), `<https://mayobebros.com${PAGE1}>; rel="canonical"`);

  // entries that are not a 16-hex name plus a /past-papers/<exam>/<subject>/<year>/ path are ignored (no header injection, no open redirect)
  const evil = {
    [H1]: PAGE1, [H2]: 'https://evil.example/past-papers/a/b/2019/', [H3]: '//evil.example/past-papers/a/b/2019/', [H4]: `${PAGE1}\r\nSet-Cookie: x=1`,
    '0123456789abcdef': '/past-papers/../../etc/2019/', fedcba9876543210: '/past-papers/a/b/2019/x/', NOTHEXNOTHEXNOTH: '/past-papers/a/b/2019/', v: 1, '__proto__': '/past-papers/a/b/2019/',
  };
  const map = parseRegistry(JSON.parse(JSON.stringify(evil).replace('"v":1', '"v":1')));
  assert.deepEqual([...map.keys()], [H1]);
  const files = {};
  for (const h of [H3, H4, '0123456789abcdef']) files[`pdf/${h}.pdf`] = PDF2;
  const { env: e6 } = setup({ PDF_REDIRECT: 'on' }, { ...files, 'registry.json': JSON.stringify(evil) });
  for (const h of [H2, H3, H4, '0123456789abcdef']) {
    const r = await call(e6, `/pdf/${h}.pdf`, { headers: NAV });
    assert.equal(r.status, 200, h);
    assert.equal(r.headers.get('link'), null, h);
    assert.equal(r.headers.get('location'), null, h);
    assert.equal(r.headers.get('content-disposition'), `inline; filename="${h}.pdf"`);
  }
  assert.equal((await call(e6, `/pdf/${H1}.pdf`, { headers: NAV })).status, 302);
  assert.ok(PAGE_RE.test(PAGE1));
});

test('failures never crash: R2 down, a missing object, a vanished body, no binding at all', async () => {
  const { env, bucket } = setup();
  assert.equal((await call(env, `/pdf/${H3}.pdf`)).status, 404, 'valid name, no such object');
  assert.equal((await call(env, `/pdf/${H3}.pdf`)).headers.get('cache-control'), 'no-store');
  bucket.fail('head', new Error('R2 is down'), `pdf/${H1}.pdf`);
  const down = await call(env, `/pdf/${H1}.pdf`);
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('cache-control'), 'no-store');
  assert.equal(down.headers.get('retry-after'), '30');
  bucket.fail('head', null);
  bucket.fail('get', new Error('R2 is down'), `pdf/${H1}.pdf`);
  assert.equal((await call(env, `/pdf/${H1}.pdf`)).status, 503);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { headers: { Range: 'bytes=0-9' } })).status, 503);
  assert.equal((await call(env, `/pdf/${H1}.pdf`, { method: 'HEAD' })).status, 200, 'HEAD needs no bytes');
  // the head said one size, the bytes are another object: not served
  const odd = { head: async () => ({ size: 10, httpEtag: '"a"' }), get: async (k) => (k === 'registry.json' ? null : { size: 99, body: new Blob(['x']).stream() }) };
  resetRegistry();
  assert.equal((await call({ PAPERS: odd }, `/pdf/${H1}.pdf`)).status, 503);
  // no binding at all, and a binding whose methods throw synchronously
  resetRegistry();
  assert.equal((await call({}, `/pdf/${H1}.pdf`)).status, 503);
  resetRegistry();
  assert.equal((await call({ PAPERS: { get() { throw new Error('boom'); }, head() { throw new Error('boom'); } } }, `/view/${H1}.mbv`)).status, 503);
});

test('no response ever names a clean file or reads anything but pdf/<hash>.pdf, view/<hash>.mbv and registry.json', async () => {
  const decoys = {
    'retyped/csee-2019-additional-mathematics-paper/csee-2019-additional-mathematics-paper.pdf': PDF2, 'data/retyped/published.json': '{}', 'data/stamped.json': '{"docs":{}}',
    'pristine/4cccd5aa62e80974.pdf': PDF2, [`${H1}.pdf`]: PDF2, 'pdf/index.json': '[]', 'pdf/.hidden': 'x',
  };
  const { env, bucket } = setup({ PDF_REDIRECT: 'on' }, decoys);
  const urls = [
    `/pdf/${H1}.pdf`, `/pdf/${H2}.pdf`, `/pdf/${H3}.pdf`, `/view/${H1}.mbv`, `/view/${H3}.mbv`, '/pdf/index.json', '/pdf/.hidden', `/${H1}.pdf`, '/data/stamped.json', '/data/retyped/published.json',
    '/retyped/csee-2019-additional-mathematics-paper/csee-2019-additional-mathematics-paper.pdf', '/pdf/../data/stamped.json', '/pdf/..%2fdata%2fstamped.json', '/pdf/%2e%2e%2fretyped%2fx.pdf',
    '/view/..%2fpdf%2f' + H1 + '.pdf', '/pdf/4cccd5aa62e80974.pdf', '/pristine/4cccd5aa62e80974.pdf', '/registry.json', '/pdf/registry.json',
  ];
  const seen = [];
  for (const u of urls) {
    for (const headers of [{}, NAV, FETCH, { Range: 'bytes=0-9' }]) {
      for (const method of ['GET', 'HEAD']) {
        const r = await call(env, u, { method, headers });
        const text = [...r.headers].map(([k, v]) => `${k}: ${v}`).join('\n') + '\n' + (r.headers.get('content-type') === 'application/pdf' || r.headers.get('content-type') === 'application/octet-stream' ? '' : await r.text());
        seen.push(text);
      }
    }
  }
  const all = seen.join('\n');
  for (const needle of ['retyped', 'data/', 'stamped', 'published.json', 'pristine', 'clean', '4cccd5aa62e80974', '.hidden', 'index.json']) assert.ok(!all.includes(needle), `no response contains "${needle}"`);
  assert.ok(bucket.calls.every((c) => KEY_OK.test(c.key)), 'only the three kinds of key are ever read: ' + [...new Set(bucket.calls.map((c) => c.key).filter((k) => !KEY_OK.test(k)))].join(', '));
  assert.ok(bucket.calls.every((c) => c.op === 'head' || c.op === 'get'));
});

/* ---------- the stand-ins ---------- */

test('stand-in R2: ranges and sizes follow the binding, an out-of-range start throws like R2 does', async () => {
  const b = memoryBucket({ a: 'hello world' });
  assert.equal(await b.head('missing'), null);
  assert.equal(await b.get('missing'), null);
  const h = await b.head('a');
  assert.equal(h.size, 11);
  assert.equal(h.httpEtag, `"${h.etag}"`);
  assert.equal(h.body, undefined);
  const part = await b.get('a', { range: { offset: 6, length: 3 } });
  assert.equal(await part.text(), 'wor');
  assert.equal(part.size, 11, 'size is the whole object');
  assert.deepEqual(part.range, { offset: 6, length: 3 });
  assert.equal(await (await b.get('a', { range: { suffix: 5 } })).text(), 'world');
  assert.equal(await (await b.get('a', { range: { offset: 6 } })).text(), 'world');
  await assert.rejects(() => b.get('a', { range: { offset: 11 } }), /not satisfiable/);
  await assert.rejects(() => b.get('a', { range: { offset: 50, length: 1 } }), /not satisfiable/);
  assert.equal(await new Response((await b.get('a')).body).text(), 'hello world');
});

test('stand-in folder bucket: only dist-shaped keys, ranges from disk, registry made from stamped.json when missing; findDist falls back to trial', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-folder-'));
  try {
    fs.mkdirSync(path.join(tmp, 'pdf')); fs.mkdirSync(path.join(tmp, 'view')); fs.mkdirSync(path.join(tmp, 'data'));
    fs.writeFileSync(path.join(tmp, 'pdf', `${H1}.pdf`), PDF1); fs.writeFileSync(path.join(tmp, 'view', `${H1}.mbv`), VIEW1); fs.writeFileSync(path.join(tmp, 'secret.txt'), 'no');
    fs.writeFileSync(path.join(tmp, 'data', 'stamped.json'), JSON.stringify({ docs: { 'x:served': { base: 'aaaaaaaaaaaaaaaa', file: H1, url: `https://mayobebros.com${PAGE1}` }, 'y:served': { file: 'bad', url: 'x' } } }));
    const b = folderBucket(tmp);
    assert.equal(await b.get('secret.txt'), null);
    assert.equal(await b.get('../secret.txt'), null);
    assert.equal(await b.get(`pdf/../secret.txt`), null);
    assert.equal(await b.head(`pdf/${H2}.pdf`), null);
    assert.deepEqual(new Uint8Array(await (await b.get(`pdf/${H1}.pdf`, { range: { offset: 10, length: 5 } })).arrayBuffer()), PDF1.slice(10, 15));
    assert.equal((await b.head(`pdf/${H1}.pdf`)).httpEtag, `"${md5(PDF1)}"`);
    const reg = JSON.parse(await (await b.get('registry.json')).text());
    assert.deepEqual(reg, { [H1]: PAGE1 });
    fs.writeFileSync(path.join(tmp, 'registry.json'), JSON.stringify({ [H1]: '/past-papers/a/b/2020/' }));
    assert.equal(JSON.parse(await (await b.get('registry.json')).text())[H1], '/past-papers/a/b/2020/', 'a real registry.json wins');
    assert.deepEqual(registryFromStamped({ docs: { k: { file: H2, url: 'https://x.test/past-papers/psle/kiswahili/2004/' } } }), { [H2]: '/past-papers/psle/kiswahili/2004/' });
    // the worker over the folder
    resetRegistry();
    const r = await handle(new Request(`${ORIGIN}/pdf/${H1}.pdf`, { headers: { Range: 'bytes=0-4' } }), { PAPERS: b });
    assert.equal(r.status, 206);
    assert.deepEqual(await body(r), PDF1.slice(0, 5));
    // findDist: PAPERS_DIST wins; else dist; else trial
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-home-'));
    try {
      assert.equal(findDist({}, home).dir, null);
      fs.mkdirSync(path.join(home, 'papers-site', 'trial', 'pdf'), { recursive: true });
      fs.mkdirSync(path.join(home, 'papers-site', 'dist', 'pdf'), { recursive: true });
      assert.equal(findDist({}, home).dir, null, 'folders with no .pdf in them are passed over');
      fs.writeFileSync(path.join(home, 'papers-site', 'trial', 'pdf', `${H1}.pdf`), PDF1);
      assert.equal(findDist({}, home).dir, path.join(home, 'papers-site', 'trial'), 'dist exists but is still empty: the trial folder is used');
      fs.writeFileSync(path.join(home, 'papers-site', 'dist', 'pdf', `${H1}.pdf`), PDF1);
      assert.equal(findDist({}, home).dir, path.join(home, 'papers-site', 'dist'));
      assert.equal(findDist({ PAPERS_DIST: tmp }, home).dir, tmp);
      assert.equal(findDist({ PAPERS_DIST: path.join(home, 'nope') }, home).dir, null, 'an explicit folder that does not exist is not replaced by another');
    } finally { fs.rmSync(home, { recursive: true, force: true }); }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

/* ---------- the upload script ---------- */

const UPLOAD = path.join(ROOT, 'scripts/tools/r2-upload-papers.mjs');
function makeDist(root, { n = 2 } = {}) {
  const dist = path.join(root, 'dist');
  fs.mkdirSync(path.join(dist, 'pdf'), { recursive: true }); fs.mkdirSync(path.join(dist, 'view'), { recursive: true }); fs.mkdirSync(path.join(root, 'data'), { recursive: true });
  const registry = {}, docs = {}, hashes = [];
  for (let i = 0; i < n; i++) {
    const bytes = Buffer.from(`%PDF-1.4\n% stamped paper ${i}\n${'x'.repeat(300 + i)}\n%%EOF\n`);
    const h = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
    fs.writeFileSync(path.join(dist, 'pdf', `${h}.pdf`), bytes);
    fs.writeFileSync(path.join(dist, 'view', `${h}.mbv`), Buffer.from(`patch ${i}`));
    registry[h] = `/past-papers/csee/physics/${2000 + i}/`;
    docs[`d${i}:served`] = { base: crypto.createHash('sha256').update(`clean ${i}`).digest('hex').slice(0, 16), file: h, url: `https://mayobebros.com${registry[h]}` };
    hashes.push(h);
  }
  fs.writeFileSync(path.join(dist, 'registry.json'), JSON.stringify(registry));
  fs.writeFileSync(path.join(root, 'data', 'stamped.json'), JSON.stringify({ docs }));
  return { dist, registry, docs, hashes };
}
function makeStub(root, remote = {}) {
  const state = path.join(root, 'stub-state.json');
  fs.writeFileSync(state, JSON.stringify({ remote, calls: [] }));
  const mjs = path.join(root, 'rclone-stub.mjs');
  fs.writeFileSync(mjs, `import fs from 'node:fs'; import path from 'node:path'; import crypto from 'node:crypto';
const args = process.argv.slice(2), file = ${JSON.stringify(state)}, st = JSON.parse(fs.readFileSync(file, 'utf8'));
st.calls.push(args);
const md5 = (b) => crypto.createHash('md5').update(b).digest('hex');
if (args[0] === 'lsjson') console.log(JSON.stringify(Object.entries(st.remote).map(([p, v]) => ({ Path: p, Name: path.basename(p), Size: v.size, IsDir: false, Hashes: { md5: v.md5 } }))));
if (args[0] === 'copy') for (const rel of fs.readFileSync(args[args.indexOf('--files-from') + 1], 'utf8').split('\\n').filter(Boolean)) { const b = fs.readFileSync(path.join(args[1], rel)); st.remote[rel] = { size: b.length, md5: md5(b) }; }
if (args[0] === 'copyto') { const b = fs.readFileSync(args[1]); st.remote[args[2].replace(/^r2:[^/]+\\//, '')] = { size: b.length, md5: md5(b) }; }
fs.writeFileSync(file, JSON.stringify(st));
`);
  const sh = path.join(root, 'rclone');
  fs.writeFileSync(sh, `#!/bin/sh\nexec "${NODE}" "${mjs}" "$@"\n`, { mode: 0o755 });
  return { sh, state: () => JSON.parse(fs.readFileSync(state, 'utf8')) };
}
const upload = (args, root) => spawnSync(NODE, [UPLOAD, ...args], { encoding: 'utf8', env: { ...process.env, HOME: root } });

test('upload script: a dry run checks and reports and uploads nothing; --yes uploads pdf, view, then registry.json last, with the right headers', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-up-'));
  try {
    const { dist, hashes } = makeDist(root, { n: 3 });
    const stub = makeStub(root);
    let r = upload(['--dist', dist, '--rclone', stub.sh], root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /DRY RUN/);
    assert.match(r.stdout, /found 3 pdf .*3 view .*registry .*3 entries/);
    assert.match(r.stdout, /would upload: 3 pdf .*3 view/);
    assert.match(r.stdout, /registry\.json: would be uploaded last/);
    assert.deepEqual(stub.state().calls.map((c) => c[0]), ['lsjson'], 'a dry run only looks at the bucket');
    assert.ok(!stub.state().calls.some((c) => c[0] === 'copy' || c[0] === 'copyto'));
    // --dry together with --yes is still a dry run
    r = upload(['--dist', dist, '--rclone', stub.sh, '--yes', '--dry'], root);
    assert.match(r.stdout, /DRY RUN/);
    assert.ok(!stub.state().calls.some((c) => c[0] === 'copy'));

    // skip what is already there with the same size and checksum; upload what differs
    const f0 = fs.readFileSync(path.join(dist, 'pdf', `${hashes[0]}.pdf`)), f1 = fs.readFileSync(path.join(dist, 'pdf', `${hashes[1]}.pdf`));
    const stub2 = makeStub(root, { [`pdf/${hashes[0]}.pdf`]: { size: f0.length, md5: md5(f0) }, [`pdf/${hashes[1]}.pdf`]: { size: f1.length, md5: 'ffffffffffffffffffffffffffffffff' }, 'pdf/stray.pdf': { size: 1, md5: 'x' } });
    r = upload(['--dist', dist, '--rclone', stub2.sh], root);
    assert.match(r.stdout, /would upload: 2 pdf .*3 view/);
    assert.match(r.stdout, /skipped, already in the bucket with the same size and checksum: 1 pdf, 0 view/);
    assert.match(r.stdout, /in the bucket but not in the folder: 1 \(this script never deletes/);

    // the real thing
    const stub3 = makeStub(root);
    r = upload(['--dist', dist, '--rclone', stub3.sh, '--yes'], root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    const calls = stub3.state().calls;
    assert.deepEqual(calls.map((c) => c[0]), ['lsjson', 'copy', 'copy', 'lsjson', 'copyto'], 'pdf, view, a second look, registry last');
    const [, pdfCopy, viewCopy, , reg] = calls;
    const arg = (c, n) => c[c.indexOf(n) + 1];
    assert.ok(pdfCopy.includes('Content-Type: application/pdf') && pdfCopy.includes('Cache-Control: public, max-age=31536000, immutable'));
    assert.ok(viewCopy.includes('Content-Type: application/octet-stream') && viewCopy.includes('Cache-Control: public, max-age=31536000, immutable'));
    assert.equal(arg(pdfCopy, '--transfers'), '4');
    assert.equal(arg(viewCopy, '--transfers'), '4');
    assert.ok(pdfCopy.includes('--checksum'));
    assert.ok(reg.includes('Content-Type: application/json') && reg.includes('Cache-Control: public, max-age=300'));
    assert.equal(reg[2], 'r2:mayobe-papers/registry.json');
    assert.deepEqual(Object.keys(stub3.state().remote).sort(), [...hashes.map((h) => `pdf/${h}.pdf`), ...hashes.map((h) => `view/${h}.mbv`), 'registry.json'].sort());
    // a second run has nothing to do
    r = upload(['--dist', dist, '--rclone', stub3.sh], root);
    assert.match(r.stdout, /would upload: 0 pdf .*0 view/);
    assert.match(r.stdout, /registry\.json: already in the bucket, unchanged/);

    // --limit does not send the registry; --registry-only sends only it, and only when the files are there
    const stub4 = makeStub(root);
    r = upload(['--dist', dist, '--rclone', stub4.sh, '--yes', '--limit', '1'], root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(!stub4.state().calls.some((c) => c[0] === 'copyto'), 'no registry with --limit');
    assert.equal(Object.keys(stub4.state().remote).length, 2);
    r = upload(['--dist', dist, '--rclone', stub4.sh, '--yes', '--registry-only'], root);
    assert.equal(r.status, 1, 'the other papers are not in the bucket yet');
    assert.match(r.stdout, /registry\.json was NOT uploaded/);
    assert.ok(!stub4.state().remote['registry.json']);
    const stub5 = makeStub(root);
    upload(['--dist', dist, '--rclone', stub5.sh, '--yes'], root);
    fs.writeFileSync(path.join(dist, 'registry.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dist, 'registry.json'), 'utf8')) }, null, 1));
    r = upload(['--dist', dist, '--rclone', stub5.sh, '--yes', '--registry-only'], root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.equal(stub5.state().calls.filter((c) => c[0] === 'copy').length, 2, 'registry-only copies no files');
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('upload script: refuses anything that is not a stamped paper, a view file with its paper, or registry.json; nothing is uploaded and rclone is not even asked', () => {
  const cases = {
    'a stray file in pdf/': (d) => fs.writeFileSync(path.join(d, 'pdf', 'notes.txt'), 'x'),
    'a pdf named like a title': (d) => fs.writeFileSync(path.join(d, 'pdf', 'csee-2019-physics-paper.pdf'), '%PDF-1.4'),
    'an upper-case name': (d, h) => fs.renameSync(path.join(d, 'pdf', `${h[0]}.pdf`), path.join(d, 'pdf', `${h[0].toUpperCase()}.pdf`)),
    'a sub-folder in pdf/': (d) => fs.mkdirSync(path.join(d, 'pdf', 'old')),
    'a view file with no paper': (d) => fs.writeFileSync(path.join(d, 'view', '0123456789abcdef.mbv'), 'patch'),
    'a folder next to pdf/ (data/)': (d) => fs.mkdirSync(path.join(d, 'data')),
    'a file next to registry.json': (d) => fs.writeFileSync(path.join(d, 'stamped.json'), '{}'),
    'a pdf whose checksum is not its name': (d, h) => fs.appendFileSync(path.join(d, 'pdf', `${h[0]}.pdf`), 'edited'),
    'a pdf that is not a pdf': (d, h) => fs.writeFileSync(path.join(d, 'pdf', `${h[0]}.pdf`), 'hello'),
    'an empty view file': (d, h) => fs.writeFileSync(path.join(d, 'view', `${h[0]}.mbv`), ''),
    'a pdf missing from the registry': (d, h) => { const r = JSON.parse(fs.readFileSync(path.join(d, 'registry.json'), 'utf8')); delete r[h[0]]; fs.writeFileSync(path.join(d, 'registry.json'), JSON.stringify(r)); },
    'a registry entry with no pdf': (d) => { const r = JSON.parse(fs.readFileSync(path.join(d, 'registry.json'), 'utf8')); r['0123456789abcdef'] = '/past-papers/a/b/2019/'; fs.writeFileSync(path.join(d, 'registry.json'), JSON.stringify(r)); },
    'a registry entry with a bad page path': (d, h) => { const r = JSON.parse(fs.readFileSync(path.join(d, 'registry.json'), 'utf8')); r[h[0]] = 'https://evil.example/'; fs.writeFileSync(path.join(d, 'registry.json'), JSON.stringify(r)); },
    'a missing registry': (d) => fs.rmSync(path.join(d, 'registry.json')),
    'a registry that is not JSON': (d) => fs.writeFileSync(path.join(d, 'registry.json'), '{ nope'),
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-bad-'));
    try {
      const { dist, hashes } = makeDist(root);
      const stub = makeStub(root);
      mutate(dist, hashes);
      for (const args of [[], ['--yes']]) {
        const r = upload(['--dist', dist, '--rclone', stub.sh, ...args], root);
        assert.equal(r.status, 1, `${name} ${args}\n${r.stdout}${r.stderr}`);
        assert.match(r.stdout, /NOTHING was uploaded/, name);
      }
      assert.deepEqual(stub.state().calls, [], `${name}: rclone was never run`);
    } finally { fs.rmSync(root, { recursive: true, force: true }); }
  }
});

test('upload script: a CLEAN file (a "base" id in the stamper\'s record) or a file the stamper never published cannot go up', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-clean-'));
  try {
    const { dist, hashes, docs } = makeDist(root);
    const stub = makeStub(root);
    // the "clean" file is also named after its own checksum (a pristine file looks like a stamped one by name), and sits in dist/pdf/
    const clean = Buffer.from('%PDF-1.4\nclean pristine paper\n%%EOF\n');
    const ch = crypto.createHash('sha256').update(clean).digest('hex').slice(0, 16);
    fs.writeFileSync(path.join(dist, 'pdf', `${ch}.pdf`), clean);
    const reg = JSON.parse(fs.readFileSync(path.join(dist, 'registry.json'), 'utf8')); reg[ch] = '/past-papers/csee/physics/2010/'; fs.writeFileSync(path.join(dist, 'registry.json'), JSON.stringify(reg));
    let r = upload(['--dist', dist, '--rclone', stub.sh, '--yes'], root);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /not a file the stamper published/);
    // now the record says it is the base of a published file
    docs['d0:served'].base = ch;
    fs.writeFileSync(path.join(root, 'data', 'stamped.json'), JSON.stringify({ docs }));
    r = upload(['--dist', dist, '--rclone', stub.sh, '--yes'], root);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /is a CLEAN file/);
    assert.deepEqual(stub.state().calls, []);
    assert.ok(hashes.length === 2);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('upload script: cannot read the bucket = a warning in a dry run, a stop with --yes; unknown options are refused', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-nobucket-'));
  try {
    const { dist } = makeDist(root);
    let r = upload(['--dist', dist, '--rclone', path.join(root, 'no-such-rclone')], root);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /warning: cannot read the bucket/);
    assert.match(r.stdout, /DRY RUN: nothing was uploaded/);
    r = upload(['--dist', dist, '--rclone', path.join(root, 'no-such-rclone'), '--yes'], root);
    assert.equal(r.status, 1);
    assert.match(r.stdout, /Cannot read the bucket/);
    r = upload(['--dist', dist, '--yess'], root);
    assert.equal(r.status, 2);
    r = upload(['--dist', path.join(root, 'missing-folder')], root);
    assert.equal(r.status, 1);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

/* ---------- the preview server ---------- */

const freePort = () => new Promise((resolve, reject) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); }); s.on('error', reject); });
const request = (port, p, { method = 'GET', headers = {} } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, path: p, method, headers }, (res) => { const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) })); });
  req.on('error', reject); req.end();
});
async function withServer(env, fn) {
  const port = await freePort();
  const child = spawn(NODE, [path.join(ROOT, 'scripts/serve.mjs'), String(port)], { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('serve.mjs did not start')), 15000);
      child.stdout.on('data', (d) => { if (String(d).includes('Preview:')) { clearTimeout(t); resolve(); } });
      child.on('exit', (c) => reject(new Error('serve.mjs exited ' + c)));
    });
    await fn(port);
  } finally { child.kill('SIGTERM'); }
}

test('the preview server answers /pdf and /view with the Worker code: default no redirect, Range, HEAD, 404; PDF_REDIRECT=on redirects navigations only', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-serve-'));
  try {
    const { dist, registry, hashes } = makeDist(root);
    fs.rmSync(path.join(dist, 'registry.json')); // the server makes it from data/stamped.json, next to the folder
    const h = hashes[0], page = registry[h];
    const pdf = fs.readFileSync(path.join(dist, 'pdf', `${h}.pdf`));
    await withServer({ PAPERS_DIST: dist, PDF_REDIRECT: '', PDF_INDEX: '' }, async (port) => {
      let r = await request(port, `/pdf/${h}.pdf`, { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' } });
      assert.equal(r.status, 200, 'a document navigation gets the PDF');
      assert.equal(r.headers['content-type'], 'application/pdf');
      assert.deepEqual(r.body, pdf);
      assert.match(r.headers.link, new RegExp(`^<http://127\\.0\\.0\\.1:${port}${page}>; rel="canonical"$`));
      assert.equal(r.headers['x-robots-tag'], undefined);
      assert.equal(r.headers['cache-control'], 'public, max-age=31536000, immutable');
      r = await request(port, `/pdf/${h}.pdf`, { headers: { Range: 'bytes=0-9' } });
      assert.equal(r.status, 206);
      assert.equal(r.headers['content-range'], `bytes 0-9/${pdf.length}`);
      assert.deepEqual(r.body, pdf.subarray(0, 10));
      r = await request(port, `/pdf/${h}.pdf`, { headers: { Range: 'bytes=-4' } });
      assert.deepEqual(r.body, pdf.subarray(pdf.length - 4));
      r = await request(port, `/pdf/${h}.pdf`, { headers: { Range: 'bytes=99999-' } });
      assert.equal(r.status, 416);
      r = await request(port, `/pdf/${h}.pdf`, { method: 'HEAD' });
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-length'], String(pdf.length));
      assert.equal(r.body.length, 0);
      const etag = (await request(port, `/pdf/${h}.pdf`)).headers.etag;
      r = await request(port, `/pdf/${h}.pdf`, { headers: { 'If-None-Match': etag } });
      assert.equal(r.status, 304);
      r = await request(port, `/view/${h}.mbv`);
      assert.equal(r.status, 200);
      assert.equal(r.headers['x-robots-tag'], 'noindex, nofollow');
      assert.equal(r.body.toString(), 'patch 0');
      assert.equal((await request(port, '/pdf/0000000000000000.pdf')).status, 404);
      assert.equal((await request(port, `/pdf/${h.toUpperCase()}.pdf`)).status, 404);
      assert.equal((await request(port, '/pdf/')).status, 404);
      assert.equal((await request(port, '/index.html')).status, 200, 'the rest of the preview still works');
    });
    await withServer({ PAPERS_DIST: dist, PDF_REDIRECT: 'on', PDF_INDEX: 'noindex' }, async (port) => {
      let r = await request(port, `/pdf/${h}.pdf`, { headers: { 'Sec-Fetch-Dest': 'document', 'Sec-Fetch-Mode': 'navigate' } });
      assert.equal(r.status, 302);
      assert.equal(r.headers.location, page);
      assert.equal(r.headers['cache-control'], 'no-store');
      r = await request(port, `/pdf/${h}.pdf`, { headers: { 'Sec-Fetch-Dest': 'empty', 'Sec-Fetch-Mode': 'cors' } });
      assert.equal(r.status, 200);
      assert.equal(r.headers['x-robots-tag'], 'noindex');
      assert.equal(r.headers.link, undefined);
      r = await request(port, `/pdf/${h}.pdf`);
      assert.equal(r.status, 200, 'no Sec-Fetch headers: the file');
    });
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
