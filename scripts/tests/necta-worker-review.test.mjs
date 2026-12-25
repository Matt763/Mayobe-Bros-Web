// The downloader, offline: the faults an independent review found (2026-12-25), each as a run that once ended wrong (see necta-worker/).
import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../necta-worker/src/state.js';
import { work, tick, rawFiles } from '../../necta-worker/src/download.js';
import { setup, drive, start, killAt, twice, gaps } from '../../necta-worker/dev/world.mjs';

const name = (l) => l.url.split('/').pop();
const schools = async (x, id) => (await rawFiles(x.env, id)).filter((f) => /^results\//.test(f.name));
const e500 = () => new Response('x', { status: 500 }), maintenance = () => new Response('<html><h1>Maintenance</h1></html>');

test('three pages that always fail, together or apart, are not taken for NECTA being down', async () => {
  for (const bad of [['s1007.htm', 's1030.htm', 's1060.htm'], ['s1005.htm', 's1006.htm', 's1007.htm']]) {
    const x = setup(), t = x.clock.t;
    x.necta.answer = (l) => (bad.includes(name(l)) ? e500() : null);
    const id = await start(x);
    await drive(x, id);
    const run = await S.getRun(x.env, id);
    assert.deepEqual([run.state, run.done, run.note], ['needs attention', 97, '3 school pages could not be downloaded. Try again.']);
    assert.ok(x.clock.t - t < 3 * 3600e3);
    x.necta.answer = null;
    await S.resumeRun(x.env, id, x.clock.t);
    await drive(x, id);
    assert.equal((await S.getRun(x.env, id)).state, 'checking');
  }
});
test('an outage while a page that always fails is next does not cost a day', async () => {
  const x = setup(), t = x.clock.t;
  x.necta.answer = (l) => (name(l) === 's1010.htm' ? e500() : null);
  x.necta.downAt = [8, t + 15 * 60e3];
  const id = await start(x);
  await drive(x, id);
  assert.match((await S.getRun(x.env, id)).note, /^1 school page could not/);
  assert.ok(x.clock.t - t < 3 * 3600e3);
});
test('killed at any write while the list grows or changes, the new list wins and is complete', async () => {
  let runs = 0;
  for (const swap of [false, true]) for (const what of ['bucket', 'row']) for (let after = what === 'bucket' ? 14 : 38; ; after++) {
    const x = setup({ schools: 10, growTo: swap ? 0 : 13, growAt: 6 });
    if (swap) x.necta.answer = (l) => (name(l) === 'index.htm' && l.n > 6 ? new Response(Array.from({ length: 10 }, (_, i) => `<A HREF="results/s${1001 + i}.htm">S${1001 + i} X</A>`).join('\n').replace(/1003/g, '1010x').replace(/<A[^>]*1010x.*/, '')) : null);
    const id = await start(x);
    const again = killAt(x, what, after);
    try { await drive(x, id, { holder: 'old' }); break; } catch { /* killed */ }
    again(); runs++;
    await drive(x, id, { holder: 'new' });
    const run = await S.getRun(x.env, id), files = await rawFiles(x.env, id), want = swap ? 9 : 13;
    assert.deepEqual([run.state, run.total, run.look1_total, run.look2_total], ['checking', want, want, want], `${swap} ${what} ${after}`);
    const index = files.find((f) => f.name === 'index.htm');
    assert.ok(index, `${swap} ${what} ${after}`);
    const list = await new Response(new Blob([index.data]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
    assert.equal(list.match(/<A /g).length, want);
    assert.ok(twice(x.necta).length <= 1);
  }
  assert.ok(runs > 40, `${runs}`);
});
test('a wrong answer for the list is not kept: Try again asks NECTA again, at the first look and at the second', async () => {
  for (const at of [1, 7]) {
    const x = setup({ schools: 5 });
    x.necta.answer = (l) => (l.n === at ? maintenance() : null);
    const id = await start(x);
    await drive(x, id);
    assert.match((await S.getRun(x.env, id)).note, /empty or has changed/);
    await S.resumeRun(x.env, id, x.clock.t);
    await drive(x, id);
    assert.equal((await S.getRun(x.env, id)).state, 'checking');
    assert.deepEqual(twice(x.necta), []);
  }
});
test('a school page that was a wrong answer once is asked for again by Try again, also after the stop for a new layout', async () => {
  const x = setup({ schools: 50 });
  x.necta.answer = (l) => (name(l) === 's1050.htm' ? maintenance() : null);
  const id = await start(x);
  await drive(x, id);
  await S.jobAttention(x.env, id, x.prepared[0].job, x.clock.t, 'NECTA changed its page layout.', 'pages');
  x.necta.answer = null;
  await S.resumeRun(x.env, id, x.clock.t);
  await drive(x, id);
  assert.deepEqual((await schools(x, id)).map((f) => f.extra).filter((s) => s !== 200), []);
  const y = setup({ schools: 50 });
  y.necta.answer = (l) => (l.n > 20 ? maintenance() : null);
  const id2 = await start(y);
  await drive(y, id2);
  assert.match((await S.getRun(y.env, id2)).note, /changed its page layout/);
  y.necta.answer = null;
  await S.resumeRun(y.env, id2, y.clock.t);
  await drive(y, id2);
  assert.deepEqual((await schools(y, id2)).map((f) => f.extra), Array(50).fill(200));
  assert.equal(twice(y.necta).length, 5);
});
test('a slow write or a new run right after a cancel never shortens the second between two requests', async () => {
  const x = setup({ schools: 5 });
  const db = x.env.DB; // the note of a request takes long to write, now and then
  let n = 0;
  x.env.DB = { ...db, prepare: (sql) => { const st = db.prepare(sql); return !/SET beat = \? WHERE id = \? AND holder/.test(sql) ? st : { bind: (...a) => ({ run: async () => { const r = await st.bind(...a).run(); if (n++ % 2 === 0) x.clock.t += 700; return r; } }) }; } };
  const id = await start(x);
  await drive(x, id, { until: (r) => r.done >= 3 });
  await S.cancelRun(x.env, id, x.clock.t);
  const next = await start(x);
  await work(x.env, x.deps, next, 'b');
  assert.ok(Math.min(...gaps(x.necta)) >= 1000, String(Math.min(...gaps(x.necta))));
});
test('Retry-After is kept: the worker ends and nothing is asked before the time is over', async () => {
  const x = setup({ schools: 5 });
  x.necta.answer = (l) => (l.n === 3 ? new Response('', { status: 503, headers: { 'retry-after': '600' } }) : null);
  const id = await start(x);
  await drive(x, id);
  assert.equal((await S.getRun(x.env, id)).state, 'checking');
  assert.ok(x.necta.log[3].at - x.necta.log[2].at >= 600e3);
});
test('one piece never lasts longer than the time Cloudflare gives a step', async () => {
  const x = setup({ schools: 60 });
  x.necta.answer = (l) => (Number(/s1(\d+)/.exec(l.url)?.[1]) % 2 ? e500() : null);
  const id = await start(x);
  let longest = 0;
  x.deps.start = async () => {};
  for (let i = 0; i < 40; i++) { const t = x.clock.t; await work(x.env, x.deps, id, 'a'); longest = Math.max(longest, x.clock.t - t); }
  assert.ok(longest < 25 * 60e3, `${longest / 60e3} minutes`);
});
test('a list in another order is the same list; one that never stops changing ends with the owner', async () => {
  const links = (codes) => new Response(codes.map((c) => `<A HREF="results/s${c}.htm">S${c} X</A>`).join('\n'));
  const x = setup({ schools: 4 });
  x.necta.answer = (l) => (name(l) === 'index.htm' && l.n > 1 ? links([1004, 1003, 1002, 1001]) : null);
  const id = await start(x);
  await drive(x, id);
  assert.equal(x.necta.log.length, 6);
  const y = setup({ schools: 5 });
  let reads = 0;
  y.necta.answer = (l) => (name(l) === 'index.htm' ? links(reads++ % 2 ? [1001, 1002] : [1001, 1003]) : null);
  const t = y.clock.t, id2 = await start(y);
  await drive(y, id2);
  assert.match((await S.getRun(y.env, id2)).note, /keeps changing/);
  assert.ok(y.clock.t - t < 6 * 3600e3);
});
test('after a cancel nothing stays in the folder while a resumed worker is still busy', async () => {
  const x = setup({ schools: 5 });
  const id = await start(x);
  await drive(x, id, { until: (r) => r.done === 5 });
  await S.pauseRun(x.env, id, x.clock.t);
  x.clock.t += 3600e3;
  await S.resumeRun(x.env, id, x.clock.t);
  x.necta.on = async (l) => { if (name(l) === 'index.htm') { await S.cancelRun(x.env, id, x.clock.t); await tick(x.env, x.deps); } };
  await drive(x, id, { holder: 'b' });
  await tick(x.env, x.deps);
  assert.deepEqual((await x.env.WORK.list({ prefix: `runs/${id}/` })).objects, []);
});
test('the timer and the step of one job reported together are both accepted', async () => {
  const x = setup({ schools: 5 });
  const id = await start(x);
  await drive(x, id);
  const job = x.prepared[0].job;
  assert.deepEqual(await Promise.all([S.jobStep(x.env, id, job, x.clock.t, 'preparing'), S.jobStep(x.env, id, job, x.clock.t, 'preparing')]), [true, true]);
});
test('a worker that can never be started is noticed', async () => {
  const x = setup();
  const id = await start(x);
  x.deps.start = async () => { throw new Error('no'); };
  for (let i = 0; i < 12; i++) { await tick(x.env, x.deps); x.clock.t += 60e3; }
  assert.match((await S.getRun(x.env, id)).note, /fault in the program/);
});
