// The downloader on Cloudflare (necta-worker/), offline: a stand-in NECTA, SQLite for D1, a Map for R2 and a clock that jumps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pack, unpack, readIndex, indexEnd } from '../lib/bundle.mjs';
import * as S from '../../necta-worker/src/state.js';
import { work, tick, rawFiles } from '../../necta-worker/src/download.js';
import { setup, drive, start, twice, gaps } from '../../necta-worker/dev/world.mjs';
import { ADDRESS } from '../../necta-worker/dev/stand-in.mjs';

test('a bundle gives back the same files, by reading all of it or two ranges', () => {
  const files = [{ name: 'a.gz', data: new Uint8Array([1, 2, 3]), extra: 404 }, { name: 'é/b', data: new Uint8Array(0) }, { name: 'c', data: new Uint8Array([9]) }];
  const b = pack(files);
  assert.deepEqual(unpack(b).map((f) => [f.name, [...f.data], f.extra]), [['a.gz', [1, 2, 3], 404], ['é/b', [], undefined], ['c', [9], undefined]]);
  const c = readIndex(b.slice(0, indexEnd(b.slice(0, 4))))[2];
  assert.deepEqual([...b.slice(c.start, c.start + c.length)], [9]);
  assert.throws(() => unpack(b.slice(0, -1)), /cut off/);
});

test('one run at a time, and only for a real NECTA results address', async () => {
  const x = setup();
  const id = await start(x);
  await assert.rejects(start(x), /already/);
  await S.cancelRun(x.env, id, x.clock.t);
  assert.ok(await start(x) > id);
  const y = setup();
  await assert.rejects(S.startRun(y.env, { exam: 'csee-2031', address: 'https://evil.example/results/2031/csee/index.htm', by: 1 }, 1), /address/);
  await assert.rejects(S.startRun(y.env, { exam: 'gatce-2031', address: 'https://matokeo.necta.go.tz/results/2031/gatce/index.htm', by: 1 }, 1), /not supported/);
});

test('a whole download: every page once, one request a second, two looks 10 minutes apart, then the preparation starts', async () => {
  const x = setup({ blank: 2, notFound: 1 });
  const id = await start(x);
  await drive(x, id);
  const run = await S.getRun(x.env, id);
  assert.deepEqual([run.state, run.total, run.done, run.missing], ['checking', 100, 100, 1]);
  assert.deepEqual(x.prepared, [{ id, job: run.job }]);
  assert.deepEqual(twice(x.necta), []);
  assert.ok(Math.min(...gaps(x.necta)) >= 1000);
  assert.ok(run.look2_at - run.look1_at >= 600e3);
  assert.equal(run.look1_total, run.look2_total);
  const files = await rawFiles(x.env, id);
  assert.equal(files.filter((f) => /^results\//.test(f.name)).length, 100);
  assert.equal(files.filter((f) => f.extra === 404).length, 1);
  assert.ok(files.some((f) => f.name === 'index.htm'));
  assert.equal((await x.env.WORK.list({ prefix: `runs/${id}/part/` })).objects.length, 0); // single pages are bundled and removed
  assert.ok(x.necta.log.every((l) => l.agent === 'MayobeResultsImporter/1.0 (independent results index; polite)'));
});

test('pause stops before the next request, resume goes on, cancel ends it and empties its folder', async () => {
  const x = setup();
  const id = await start(x);
  x.necta.on = (l) => { if (l.n === 30) return S.pauseRun(x.env, id, x.clock.t); };
  await drive(x, id);
  assert.equal(x.necta.log.length, 30);
  assert.equal((await S.getRun(x.env, id)).state, 'paused');
  assert.equal((await work(x.env, x.deps, id, 'b')).end, true); // a stray worker finds nothing to do
  await tick(x.env, x.deps);
  assert.equal(x.necta.log.length, 30);
  await S.resumeRun(x.env, id, x.clock.t);
  x.necta.on = (l) => { if (l.n === 60) return S.cancelRun(x.env, id, x.clock.t); };
  await drive(x, id, { holder: 'b' });
  assert.equal(x.necta.log.length, 60);
  assert.deepEqual(twice(x.necta), []);
  assert.equal((await S.getRun(x.env, id)).state, 'cancelled');
  await tick(x.env, x.deps);
  assert.equal((await x.env.WORK.list({ prefix: `runs/${id}/` })).objects.length, 0);
  await assert.rejects(S.resumeRun(x.env, id, x.clock.t), /cannot/);
  assert.deepEqual((await S.events(x.env, id)).map((e) => e.state), ['downloading', 'paused', 'downloading', 'cancelled']);
});

test('only one worker may ask NECTA: a second one waits, and an old one that wakes up later is refused', async () => {
  const x = setup();
  const id = await start(x);
  let other;
  x.necta.on = async (l) => { if (l.n === 10) other = await work(x.env, x.deps, id, 'b'); };
  await drive(x, id, { until: (r) => r.done >= 40 });
  assert.equal(other.end, true);
  assert.equal(x.necta.log.length, 41);
  // 'a' falls asleep in the middle of a request; 'b' takes over after 5 minutes; 'a' wakes up
  let b;
  x.necta.on = async (l) => { if (l.n === 50) { x.necta.on = null; x.clock.t += 6 * 60e3; b = await work(x.env, x.deps, id, 'b'); } };
  const a = await work(x.env, x.deps, id, 'a');
  assert.deepEqual([b.end, a.end], [undefined, true]);
  await drive(x, id, { holder: 'b' });
  assert.ok(twice(x.necta).length <= 1);
  assert.equal((await rawFiles(x.env, id)).filter((f) => /^results\//.test(f.name)).length, 100);
});

test('NECTA moves the exam to its other server: each page is found at its new home', async () => {
  const x = setup({ moveAfter: 50 });
  const id = await start(x);
  await drive(x, id);
  const run = await S.getRun(x.env, id);
  assert.deepEqual([run.state, run.missing, run.home], ['checking', 0, 'onlinesys.necta.go.tz']);
  assert.ok(Math.min(...gaps(x.necta)) >= 1000);
});

test('NECTA does not answer for two hours: the run waits and goes on; after a day it asks for the owner, and Try again finishes', async () => {
  const x = setup();
  const id = await start(x);
  x.necta.downAt = [30, x.clock.t + 2 * 3600e3];
  await drive(x, id);
  assert.equal((await S.getRun(x.env, id)).state, 'checking');
  const y = setup();
  const id2 = await start(y);
  y.necta.downAt = [30, Infinity];
  await drive(y, id2);
  let run = await S.getRun(y.env, id2);
  assert.equal(run.state, 'needs attention');
  assert.match(run.note, /^NECTA's website has not answered for 24 hours\. Try again later\.$/);
  const asked = y.necta.log.length;
  assert.ok(asked < 30 + 24 * 6 * 5 + 50, `${asked} requests while it was down`);
  y.necta.downAt = null;
  await S.resumeRun(y.env, id2, y.clock.t);
  await drive(y, id2, { holder: 'c' });
  run = await S.getRun(y.env, id2);
  assert.deepEqual([run.state, run.done], ['checking', 100]);
});
test('one page that always fails is tried again at the end, then the run asks for the owner', async () => {
  const x = setup({ broken: 's1007.htm' });
  const id = await start(x);
  await drive(x, id);
  const run = await S.getRun(x.env, id);
  assert.deepEqual([run.state, run.done], ['needs attention', 99]);
  assert.match(run.note, /^1 school page could not be downloaded\. Try again\.$/);
  x.necta.fix();
  await S.resumeRun(x.env, id, x.clock.t);
  await drive(x, id);
  assert.equal((await S.getRun(x.env, id)).state, 'checking');
});

test('a list that is still growing is followed until it stays the same', async () => {
  const x = setup({ growTo: 130, growAt: 60 });
  const id = await start(x);
  await drive(x, id);
  const run = await S.getRun(x.env, id);
  assert.deepEqual([run.state, run.total, run.done], ['checking', 130, 130]);
  assert.deepEqual(twice(x.necta), []);
  assert.equal(run.look1_total, run.look2_total);
  assert.ok(run.look2_at - run.look1_at >= 600e3);
});
test('an unknown layout stops after five pages with a report that holds no pupil data', async () => {
  const x = setup({ layout: 'new' });
  const id = await start(x);
  await drive(x, id);
  const run = await S.getRun(x.env, id);
  assert.equal(run.state, 'needs attention');
  assert.match(run.note, /^NECTA changed its page layout\./);
  assert.equal(x.necta.log.length, 6);
  const report = await (await x.env.WORK.get(`runs/${id}/unknown-layout.txt`)).text();
  assert.match(report, /DARAJA/);
  assert.ok(!/S1\d\d\d|SECONDARY/.test(report));
});
test('a preparation that never reports is started once more, then the run asks for the owner', async () => {
  const x = setup({ schools: 5 });
  const id = await start(x);
  await drive(x, id);
  for (let i = 0; i < 100; i++) { await tick(x.env, x.deps); x.clock.t += 60e3; }
  assert.equal(x.prepared.length, 2);
  assert.notEqual(x.prepared[0].job, x.prepared[1].job);
  const run = await S.getRun(x.env, id);
  assert.deepEqual([run.state, run.note], ['needs attention', 'The preparation stopped without an answer. Try again.']);
  const asked = x.necta.log.length;
  await S.resumeRun(x.env, id, x.clock.t);
  await drive(x, id);
  assert.equal(x.prepared.length, 3);
  assert.equal(x.necta.log.length, asked); // the pages are there already
});
test('only the job of this try may report, and only the steps there are', async () => {
  const x = setup({ schools: 5 });
  const id = await start(x);
  await drive(x, id);
  const old = x.prepared[0].job, now = () => (x.clock.t += 1000);
  assert.equal(await S.jobStep(x.env, id, old, now(), 'live'), false);
  assert.equal(await S.jobStep(x.env, id, old, now(), 'preparing'), true);
  await S.pauseRun(x.env, id, now());
  assert.equal(await S.jobReady(x.env, id, old, now()), false);
  await S.resumeRun(x.env, id, now());
  await drive(x, id);
  const job = x.prepared[1].job;
  assert.equal(await S.jobReady(x.env, id, old, now()), false);
  assert.equal(await S.jobReady(x.env, id, null, now()), false);
  assert.equal(await S.jobStep(x.env, id, job, now(), 'making the post'), true);
  assert.equal(await S.jobReady(x.env, id, job, now()), true);
  assert.equal(await S.jobAttention(x.env, id, job, now(), 'late'), false);
  assert.deepEqual((await S.events(x.env, id)).map((e) => e.state), ['downloading', 'checking', 'preparing', 'paused', 'downloading', 'checking', 'making the post', 'ready to preview']);
});
test('"The number is right, go on" holds only for the number that was shown', async () => {
  const x = setup({ schools: 5 });
  const id = await start(x);
  await drive(x, id);
  await assert.rejects(S.acceptNumber(x.env, id, 5, x.clock.t), /cannot/);
  await S.jobAttention(x.env, id, x.prepared[0].job, x.clock.t, 'NECTA lists 5 schools, but 9 in 2030. The difference is too big.', 'number');
  await assert.rejects(S.acceptNumber(x.env, id, 6, x.clock.t), /cannot/);
  await S.acceptNumber(x.env, id, 5, x.clock.t);
  await drive(x, id);
  assert.deepEqual([x.prepared.length, (await S.getRun(x.env, id)).accepted], [2, 5]);
});
test('Try again after too many blank or missing pages asks for exactly those, and the newer page counts', async () => {
  const x = setup({ schools: 50, blank: 3, notFound: 1 });
  const id = await start(x);
  await drive(x, id);
  await S.jobAttention(x.env, id, x.prepared[0].job, x.clock.t, 'Only 46 of 50 schools have results.', 'pages');
  x.necta.fix();
  const before = x.necta.log.length;
  await S.resumeRun(x.env, id, x.clock.t);
  await drive(x, id);
  assert.deepEqual(x.necta.log.slice(before).map((l) => l.url.split('/').pop()), ['s1001.htm', 's1002.htm', 's1003.htm', 's1050.htm', 'index.htm']);
  const files = (await rawFiles(x.env, id)).filter((f) => /^results\//.test(f.name));
  assert.deepEqual([files.length, files.filter((f) => f.extra !== 200).length], [50, 0]);
});
test('a fault of the program is tried a few times, then the run asks for the owner; it never goes on for ever', async () => {
  const x = setup({ schools: 50 });
  const id = await start(x);
  x.env.WORK.put = async () => { throw new Error('a fault'); };
  for (let i = 0; i < 40 && (await S.getRun(x.env, id)).state === 'downloading'; i++) { try { await drive(x, id); } catch { /* tick starts the next one */ } }
  assert.match((await S.getRun(x.env, id)).note, /^The download stopped several times/);
  assert.ok(x.necta.log.length <= 9);
});
