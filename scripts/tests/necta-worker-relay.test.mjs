// What NECTA sees: every request leaves through mayobebros.com/necta-run/<run>/ask, never from the Workflow itself (Cloudflare would then name the
// account in a CF-Worker header; measured 2026-12-25). The address must be useless to everybody but the worker that holds the run.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as S from '../../necta-worker/src/state.js';
import { runnerApi } from '../../necta-worker/src/runner-api.js';
import { relayed } from '../../necta-worker/src/relay.js';
import { setup, drive, start } from '../../necta-worker/dev/world.mjs';
import { ADDRESS } from '../../necta-worker/dev/stand-in.mjs';

const BASE = 'https://mayobebros.com';
const ask = (x, id, holder, url = ADDRESS, method = 'GET') => runnerApi(new Request(`${BASE}/necta-run/${id}/ask`, { method, headers: { 'x-holder': holder, 'x-url': url } }), x.env, x.deps);
async function held() { const x = setup(), id = await start(x); await S.claim(x.env, id, 'worker-1', x.clock.t); return { x, id }; }

test('the whole download goes through the address on the website', async () => {
  const x = setup(), id = await start(x), seen = [], via = x.deps.via;
  x.deps.via = (...a) => { const f = via(...a); return (...b) => { seen.push(String(b[0])); return f(...b); }; };
  await drive(x, id);
  assert.equal((await S.getRun(x.env, id)).state, 'checking');
  assert.equal(seen.length, x.necta.log.length);
});
test('only the worker that holds a running download is served, and only for NECTA', async () => {
  const { x, id } = await held();
  const ok = await ask(x, id, 'worker-1');
  assert.equal(ok.headers.get('x-status'), '200');
  assert.match(ok.headers.get('cache-control'), /no-store/);
  const n = x.necta.log.length;
  for (const r of [ask(x, id, 'worker-2'), ask(x, id, ''), ask(x, id + 1, 'worker-1'), ask(x, id, 'worker-1', 'https://example.com/a.htm'), ask(x, id, 'worker-1', 'http://matokeo.necta.go.tz/a.htm'), ask(x, id, 'worker-1', 'nonsense'), ask(x, id, 'worker-1', ADDRESS, 'POST')]) {
    const a = await r;
    assert.equal(a.status, 404);
    assert.equal(a.headers.get('x-status'), null);
  }
  await S.pauseRun(x.env, id, x.clock.t);
  assert.equal((await ask(x, id, 'worker-1')).status, 404);
  assert.equal(x.necta.log.length, n);
});
test('a run without a holder serves nobody', async () => {
  const x = setup(), id = await start(x);
  for (const h of ['', 'null', 'undefined']) assert.equal((await ask(x, id, h)).status, 404);
  assert.equal(x.necta.log.length, 0);
});
test('NECTA\'s answer comes back as it is; a refusal of our own is never taken for "page not found"', async () => {
  const { x, id } = await held(), get = x.deps.via(id, 'worker-1');
  x.necta.answer = () => new Response('gone', { status: 404 });
  assert.equal((await get(ADDRESS)).status, 404);
  x.necta.answer = () => new Response('slow down', { status: 429, headers: { 'retry-after': '90' } });
  assert.equal((await get(ADDRESS)).headers.get('retry-after'), '90');
  x.necta.answer = () => new Response(null, { status: 302, headers: { location: '/x.htm' } });
  const r = await get(ADDRESS);
  assert.deepEqual([r.status, r.headers.get('location')], [302, '/x.htm']);
  x.necta.answer = () => { throw new Error('no line'); };
  await assert.rejects(get(ADDRESS), /did not come through/);
  await assert.rejects(x.deps.via(id, 'other')(ADDRESS), /did not come through/);
  await assert.rejects(relayed(BASE, id, 'worker-1', async () => new Response('<html>', { status: 200 }))(ADDRESS), /did not come through/);
});
test('the request to NECTA carries the truthful name and nothing of ours', async () => {
  const { x, id } = await held();
  let sent;
  x.deps.fetchImpl = async (url, init) => { sent = init; return new Response('ok'); };
  await ask(x, id, 'worker-1');
  assert.deepEqual(Object.keys(sent.headers).sort(), ['Accept', 'User-Agent']);
  assert.equal(sent.headers['User-Agent'], 'MayobeResultsImporter/1.0 (independent results index; polite)');
  assert.equal(sent.redirect, 'manual');
});
test('the Worker is set up so that this address is its own, and it has no other way to NECTA', () => {
  const c = fs.readFileSync(new URL('../../necta-worker/wrangler.jsonc', import.meta.url), 'utf8'), i = fs.readFileSync(new URL('../../necta-worker/src/index.js', import.meta.url), 'utf8');
  assert.match(c, /"global_fetch_strictly_public"/);
  assert.match(c, /"SITE": "https:\/\/mayobebros\.com"/);
  assert.match(i, /via: \(id, holder\) => relayed\(env\.SITE, id, holder/);
  assert.doesNotMatch(fs.readFileSync(new URL('../../necta-worker/src/download.js', import.meta.url), 'utf8'), /deps\.fetchImpl/);
});
