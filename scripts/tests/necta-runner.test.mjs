// The GitHub job and the addresses it may use, offline: GitHub's signed pass, the closed list of files, and a whole hand-over of one small exam.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import * as S from '../../necta-worker/src/state.js';
import { checkPass, forgetKeys } from '../../necta-worker/src/oidc.js';
import { runnerApi } from '../../necta-worker/src/runner-api.js';
import { setup, drive, start } from '../../necta-worker/dev/world.mjs';
import { fakeGithub, REPO } from '../../necta-worker/dev/github.mjs';
import { runJob, bundlesOf, stateOf } from '../necta-runner.mjs';
import { prepare } from '../necta-run.mjs';
import { checkCounts } from '../lib/results-checks.mjs';
import { pack, unpack } from '../lib/bundle.mjs';
import { startPreparation } from '../../cms-worker/src/necta.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'necta-runner-'));
const gh = await fakeGithub(), other = await fakeGithub();
async function world(o = {}) {
  forgetKeys();
  const x = setup({ schools: 60, ...o });
  Object.assign(x.env, REPO);
  x.env.WORK.head = async (k) => x.env.WORK.get(k);
  const id = await start(x);
  await drive(x, id);
  const deps = { now: () => x.clock.t, fetchImpl: async () => Response.json(gh.jwks) };
  const send = async (method, what, { job = x.prepared.at(-1).job, token, body } = {}) => runnerApi(new Request(`https://mayobebros.com/necta-run/${what}`, {
    method, body, headers: { authorization: `Bearer ${token ?? await gh.pass(x.clock.t)}`, 'x-job': job, ...(body ? { 'content-length': String(body.length) } : {}) },
  }), x.env, deps);
  return { ...x, id, send, job: x.prepared[0].job };
}

test('only a pass of our own workflow on main, started by our App on GitHub\'s machine, is accepted', async () => {
  const now = Date.now(), fetchImpl = async () => Response.json(gh.jwks);
  const ok = async (token) => { forgetKeys(); return checkPass(token, REPO, { fetchImpl, now }); };
  assert.equal(await ok(await gh.pass(now)), true);
  for (const wrong of [
    { iss: 'https://evil.example' }, { aud: 'https://github.com/owner' }, { aud: ['mayobe-necta', 'x'] }, { exp: now / 1000 - 120 }, { nbf: now / 1000 + 600 }, { exp: undefined }, { repository_id: '1' }, { repository_id: undefined },
    { repository: 'other/site' }, { ref: 'refs/heads/x' }, { ref: 'refs/pull/1/merge' }, { event_name: 'pull_request' }, { event_name: 'workflow_dispatch' }, { runner_environment: 'self-hosted' },
    { workflow_ref: 'owner/site/.github/workflows/other.yml@refs/heads/main' }, { workflow_ref: 'owner/site/.github/workflows/necta-prepare.yml@refs/heads/x' },
  ]) assert.equal(await ok(await gh.pass(now, wrong)), false, JSON.stringify(wrong));
  assert.equal(await ok(await other.pass(now)), false); // signed by somebody else
  assert.equal(await ok(await gh.pass(now, {}, { alg: 'none' })), false);
  const [h, , s] = (await gh.pass(now)).split('.'), [, p] = (await gh.pass(now, { sub: 'x' })).split('.');
  assert.equal(await ok(`${h}.${p}.${s}`), false);
  for (const junk of ['', 'a.b.c', 'a.b', null, undefined]) assert.equal(await ok(junk), false);
  forgetKeys();
  assert.equal(await checkPass(await gh.pass(now), { ...REPO, GH_REPO_ID: undefined }, { fetchImpl, now }), false);
});

test('without the pass nothing is shown; with it only this job\'s own files, by a closed list of names', async () => {
  const x = await world();
  assert.equal((await x.send('GET', `${x.id}/info`, { token: 'x' })).status, 404);
  assert.equal((await x.send('GET', `${x.id}/info`, { job: 'other' })).status, 409);
  assert.equal((await x.send('GET', `${x.id + 1}/info`)).status, 409);
  await x.env.WORK.put('packed/csee-2030/0.bin', 'x'); await x.env.WORK.put('packed/csee-2031/0.bin', 'x'); await x.env.WORK.put('packed/acsee-2030/0.bin', 'x');
  const info = await (await x.send('GET', `${x.id}/info`)).json();
  assert.deepEqual([info.exam, info.raw, info.packed], ['csee-2031', ['0.bin', '1.bin', 'index.bin'], ['csee-2030/0.bin']]);
  assert.equal((await x.send('GET', `${x.id}/raw/0.bin`)).status, 200);
  for (const bad of ['raw/../have.json', 'raw/x.bin', 'packed/csee-2030/..', 'out/result.json', 'info/x', 'list']) assert.equal((await x.send('GET', `${x.id}/${bad}`)).status, 404, bad);
  for (const bad of ['out/../../1/raw/0.bin', 'out/x', 'out/files-1.html', 'raw/0.bin']) assert.equal((await x.send('PUT', `${x.id}/${bad}`, { body: 'x' })).status, 404, bad);
  assert.equal((await x.send('PUT', `${x.id}/out/files-0.bin`, { body: 'x' })).status, 200);
  assert.equal((await x.send('POST', `${x.id}/step`, { body: '{"state":"live"}' })).status, 409);
  assert.equal((await x.send('POST', `${x.id}/end`, { body: '{"ok":true}' })).status, 400); // no result was sent
  assert.equal((await x.send('POST', `${x.id}/end`, { body: '{"ok":false,"text":"x","ask":"publish"}' })).status, 400);
  await S.pauseRun(x.env, x.id, x.clock.t);
  assert.equal((await x.send('GET', `${x.id}/info`)).status, 409);
});

const job = (x, o) => runJob({ base: 'https://mayobebros.com', run: x.id, job: x.job, pass: () => gh.pass(x.clock.t), dir: tmp(), site: tmp(), wait: async () => {}, log() {}, fetchImpl: (u, i) => x.send(i.method, u.split('/necta-run/')[1], { body: i.body, job: i.headers['x-job'] }), ...o });
test('a hand-over: every page arrives as it was, the steps are told, the result comes back whole', async () => {
  const x = await world({ notFound: 1 });
  await x.env.WORK.put('packed/csee-2030/0.bin', pack([{ name: 'meta.json', data: Buffer.from('{}') }]));
  const seen = [];
  const end = await job(x, {
    prepareImpl: async (o) => {
      const src = path.join(o.run, 'source/csee/2031');
      assert.equal(fs.readdirSync(path.join(src, 'results')).length, 59);
      assert.match(zlib.gunzipSync(fs.readFileSync(path.join(src, 'results/s1001.htm.gz'))).toString(), /^<HTML><H3>S1001/);
      assert.ok(fs.existsSync(path.join(o.others, 'csee-2030/meta.json')));
      assert.equal(o.looks[1].at - o.looks[0].at >= 600e3, true);
      for (const s of ['Downloading', 'Packing', 'Making the post', 'Privacy']) { await o.onStep(s); seen.push((await S.getRun(x.env, x.id)).state); }
      for (const [f, t] of [['site/content/posts/a.md', 'post'], ['packed/registry.json', '{}'], ['pages/pages/x', 'page'], ['preview/post.html', '<p>'], ['result.json', '{"ok":true}']]) { fs.mkdirSync(path.dirname(path.join(o.run, f)), { recursive: true }); fs.writeFileSync(path.join(o.run, f), t); }
      return { ok: true };
    },
  });
  assert.equal(end, 'ready');
  assert.deepEqual(seen, ['checking', 'preparing', 'making the post', 'making the post']);
  const run = await S.getRun(x.env, x.id);
  assert.deepEqual([run.state, run.result, run.job], ['ready to preview', x.job, null]);
  const got = await x.env.WORK.get(`runs/${x.id}/out/${x.job}/files-0.bin`);
  assert.deepEqual(unpack(new Uint8Array(await got.arrayBuffer())).map((f) => [f.name, Buffer.from(f.data).toString()]), [['content/posts/a.md', 'post']]);
});
test('a stop, a fault and a pause each end as they should, and a fault tells the public log nothing', async () => {
  const a = await world();
  assert.equal(await job(a, { prepareImpl: async (o) => { fs.writeFileSync(path.join(o.run, 'result.json'), '{}'); return { ok: false, attention: 'NECTA lists 60 schools, but 9 in 2030. The difference is too big.', ask: 'number' }; } }), 'attention');
  assert.deepEqual([(await S.getRun(a.env, a.id)).state, (await S.getRun(a.env, a.id)).ask], ['needs attention', 'number']);
  const b = await world(), lines = [];
  assert.equal(await job(b, { log: (l) => lines.push(l), prepareImpl: async () => { throw Object.assign(new Error('tool failed'), { stderr: 'S1001/0001 F I' }); } }), 'broken');
  assert.ok(!/S1001|tool failed/.test(lines.join('\n')));
  assert.match((await S.getRun(b.env, b.id)).note, /fault in the program/);
  assert.match(await (await b.env.WORK.get(`runs/${b.id}/out/${b.job}/result.json`)).text(), /tool failed/);
  const c = await world();
  assert.equal(await job(c, { prepareImpl: async (o) => { await S.pauseRun(c.env, c.id, c.clock.t); await o.onStep('Packing'); } }), 'gone');
  assert.equal((await S.getRun(c.env, c.id)).state, 'paused');
});
test('the real script takes the downloaded pages, asks NECTA for nothing and stops at the number of schools until it is confirmed', async () => {
  const x = await world({ schools: 60 });
  const site = tmp();
  const { execFileSync } = await import('node:child_process');
  execFileSync('git', ['-C', site, 'init', '-q']);
  const http = await import('node:http');
  const server = http.createServer((q, r) => r.end(JSON.stringify({ v: 1, exams: [{ id: 'csee-2030', cat: 'csee', year: 2030, total: 40, done: 40, withResults: 40, candidates: 200 }] }))).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const go = () => job(x, { site, job: x.prepared.at(-1).job, live: `http://127.0.0.1:${server.address().port}`, more: { skipFonts: true } });
    assert.equal(await go(), 'attention');
    let run = await S.getRun(x.env, x.id);
    assert.deepEqual([run.state, run.ask, run.note], ['needs attention', 'number', 'NECTA lists 60 schools, but 40 in 2030. The difference is too big.']);
    const asked = x.necta.log.length;
    await S.acceptNumber(x.env, x.id, 60, x.clock.t);
    await drive(x, x.id);
    assert.equal(await go(), 'broken'); // past the number: it now needs last year's packed files, which this small world does not have
    run = await S.getRun(x.env, x.id);
    assert.match(await (await x.env.WORK.get(`runs/${x.id}/out/${x.prepared.at(-1).job}/result.json`)).text(), /csee-2030 are needed/);
    assert.equal(x.necta.log.length, asked);
  } finally { server.close(); }
});

test('the confirmed number holds for that number only, and says who confirmed it', () => {
  const looks = (n) => [{ at: 0, total: n }, { at: 600e3, total: n }], last = { year: 2030, total: 100 };
  assert.deepEqual([checkCounts({ looks: looks(60), total: 60, last }).ok, checkCounts({ looks: looks(60), total: 60, last, accepted: 61 }).ok], [false, false]);
  const c = checkCounts({ looks: looks(60), total: 60, last, accepted: 60 });
  assert.deepEqual([c.ok, c.warn, c.text], [true, true, '60 schools, confirmed by you. 2030 had 100.']);
});
test('what arrives after a cancel is not kept, and the public log names a check without its figures', async () => {
  const x = await world(), put = x.env.WORK.put;
  x.env.WORK.put = async (...a) => { await S.cancelRun(x.env, x.id, x.clock.t); return put(...a); };
  assert.equal((await x.send('PUT', `${x.id}/out/files-0.bin`, { body: 'x' })).status, 409);
  assert.equal(await x.env.WORK.get(`runs/${x.id}/out/${x.job}/files-0.bin`), null);
  const y = await world(), lines = [];
  await job(y, { log: (l) => lines.push(l), prepareImpl: async (o) => { o.log('Packing ...'); o.log('  STOP Pass rate: 45.7%. 2030 was 50.0%.'); fs.writeFileSync(path.join(o.run, 'result.json'), '{}'); return { ok: false, attention: 'x' }; } });
  assert.deepEqual(lines.slice(1), ['Packing ...', '  STOP Pass rate', 'NEEDS ATTENTION']);
});
test('bundles are cut at the size limit and hold every file once', () => {
  const dir = tmp();
  for (let i = 0; i < 9; i++) fs.writeFileSync(path.join(dir, `f${i}`), Buffer.alloc(300, i));
  const b = [...bundlesOf(dir, 1000)];
  assert.equal(b.length, 3);
  assert.deepEqual(b.flatMap((x) => unpack(x).map((f) => f.name)), Array.from({ length: 9 }, (_, i) => `f${i}`));
  assert.equal(stateOf('Reading the live exam list'), 'checking');
});
test('the CMS starts the job at GitHub with the run and the job\'s name and nothing else', async () => {
  const calls = [];
  const { generateKeyPairSync } = await import('node:crypto');
  const env = {
    ...REPO, GH_BRANCH: 'main', GH_APP_ID: '1', GH_INSTALLATION_ID: '2', GH_APP_KEY: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }),
    GITHUB: { fetch: async (u, i) => { calls.push([u, i]); return u.endsWith('/dispatches') ? new Response(null, { status: 204 }) : Response.json({ token: 't', expires_at: new Date(Date.now() + 3600e3).toISOString() }); } },
  };
  await startPreparation(env, { id: 7, job: '11111111-2222-4333-8444-555555555555' });
  assert.equal(calls.at(-1)[0], 'https://api.github.com/repos/owner/site/dispatches');
  assert.deepEqual(JSON.parse(calls.at(-1)[1].body), { event_type: 'necta-prepare', client_payload: { run: 7, job: '11111111-2222-4333-8444-555555555555' } });
  await assert.rejects(startPreparation(env, { id: '7', job: 'x' }), /bad request/);
});
test('the workflow file asks for no secret, writes nothing and prints nothing of the message that started it', () => {
  const y = fs.readFileSync(new URL('../../.github/workflows/necta-prepare.yml', import.meta.url), 'utf8');
  assert.ok(!/secrets\.|client_payload|contents: write|upload-artifact|pull_request/.test(y));
  assert.match(y, /^permissions: \{\}$/m);
  for (const u of y.matchAll(/uses: (\S+)/g)) assert.match(u[1], /@[0-9a-f]{40}$/);
});
