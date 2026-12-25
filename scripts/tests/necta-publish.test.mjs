// Publishing one NECTA exam and taking it off again (necta-publish/, cms-worker/src/necta-commit.js), offline: the order, nothing of another exam
// lost, one commit only, and the same end wherever the program is killed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, EXAM, POST, LIVE, JOB, ORIGIN } from '../../necta-publish/dev/world.mjs';
import { guardNecta, addDataset, dropDataset } from '../../cms-worker/src/necta-commit.js';
import { takeOffRun, resumeRun, cancelRun, publishRun } from '../../necta-worker/src/state.js';
import { addToIndex, dropFromIndex, removeExam } from '../lib/registry-merge.mjs';
import { wave } from '../../necta-publish/src/indexnow.js';

const exams = async (x) => JSON.parse((await x.live())['registry.json']).exams.map((e) => e.id);
const off = async (x) => { assert.ok(await takeOffRun(x.env, 1, null, x.clock.t)); };
const B = (s) => btoa(s);

test('everything goes live, in the order of the brief, and nothing of another exam changes', async () => {
  const x = await setup(), before = await x.live(), order = [];
  const { put } = x.env.RESULTS; x.env.RESULTS.put = (k, ...a) => { order.push(k); return put(k, ...a); };
  const { publishCommit } = x.deps.cms; x.deps.cms.publishCommit = (w) => { order.push('COMMIT'); return publishCommit(w); };
  assert.ok(await x.press());
  await x.drive();
  const r = await x.run(), live = await x.live();
  assert.deepEqual([r.state, r.step, r.active, r.preview], ['live', 'done', null, null]);
  assert.deepEqual(await exams(x), [...LIVE, EXAM].sort());
  for (const [k, v] of Object.entries(x.packed)) assert.equal(live[k], v);
  assert.equal(live[`${EXAM}/s1003.txt`], '');
  assert.match(live['pages/results/csee/s1001/2030/index.json.gz'], /link to 2031/);
  assert.equal(live['csee-2030/s1001.txt'], before['csee-2030/s1001.txt']);
  // every index still names all the others
  for (const k of Object.keys(before).filter((f) => /sitemap(-schools|-hubs)?\.xml/.test(f))) for (const id of [...LIVE, EXAM]) assert.match(JSON.parse(live[k]).xml, new RegExp(`-${id}-1\\.xml`), `${k} ${id}`);
  const at = (k) => order.indexOf(k), last = Math.max(...Object.keys(x.packed).map(at), at('pages/results/csee/s1001/2031/index.json.gz'));
  assert.ok(last < at('registry.json') && at('registry.json') < at('COMMIT') && at('COMMIT') < at('pages/results/csee/s1001/2030/index.json.gz'), order.join());
  assert.deepEqual((await x.env.WORK.list({ prefix: `packed/${EXAM}/` })).objects.length, 2); // next year's preparation needs them
  assert.equal(JSON.parse(await (await x.env.WORK.get('runs/1/registry-before.json')).text()).exams.length, LIVE.length);
});
test('the commit: one, on main, only the closed list, and only this exam in the shared files', async () => {
  const x = await setup(), before = new Map(x.main()), head = x.github.head;
  await x.press(); await x.drive();
  assert.equal(x.github.commits.length, 1);
  assert.equal(x.github.parents.get(x.github.head), head);
  const changed = [...x.main()].filter(([k, v]) => k !== 'build.json' && before.get(k) !== v).map(([k]) => k).sort();
  assert.deepEqual(changed, ['.email-images.json', '.share-cards.json', 'assets/email/post-necta-csee-results-2031.jpg', 'assets/posts/necta-csee-results-2031.webp', 'assets/share/post-necta-csee-results-2031.jpg', POST, 'content/results-manifest.json', 'docs/image-sources.md', 'site.config.json'].sort());
  assert.equal(JSON.parse(x.main().get('.share-cards.json')).cards.site.hash, 'a'); // the prepared file had another one
  const c = JSON.parse(x.main().get('site.config.json')).resultsData;
  assert.deepEqual([Object.keys(c.datasets), c.unavailable], [[...LIVE, EXAM], ['csee-2001']]);
  assert.match(x.main().get('docs/image-sources.md'), /csee 2030[\s\S]*csee 2031/);
});
test('main moved while we worked: the small changes are made again on the new head, and nothing of the other push is lost', async () => {
  const x = await setup();
  x.github.moveHeadOnCommit = 2;
  x.github.onMoveHead = () => { x.github.files.set('site.config.json', addDataset(x.github.files.get('site.config.json'), 'dsee-2031', { official: 'https://www.necta.go.tz/results/view/dsee' })); };
  await x.press(); await x.drive();
  assert.equal((await x.run()).state, 'live');
  assert.deepEqual(Object.keys(JSON.parse(x.main().get('site.config.json')).resultsData.datasets), [...LIVE, 'dsee-2031', EXAM]);
});
test('killed at every single write, before it and after it: the same end, and never a second commit', async () => {
  const good = await setup(); await good.press(); await good.drive();
  const want = await good.live(), files = (x) => Object.fromEntries([...x.main()].filter(([k]) => k !== 'build.json')), main = files(good);
  let n = 0;
  for (const after of [false, true]) for (let at = 1; ; at++) {
    const x = await setup(); await x.press();
    const wake = x.killAt(at, after);
    await x.drive().catch((e) => { if (!x.dead) throw e; });
    if (!wake()) break;
    n++;
    await x.drive();
    assert.equal((await x.run()).state, 'live', `${after} ${at}`);
    assert.deepEqual(await x.live(), want, `${after} ${at}`);
    assert.deepEqual(files(x), main); assert.equal(x.github.commits.length, 1, `commits ${after} ${at}`);
  }
  assert.ok(n > 60, `${n} places`);
});
test('taken off: gone for readers, the post is a draft, every other exam as before; also when killed at every write', async () => {
  const start = async () => { const x = await setup(), before = await x.live(); await x.press(); await x.drive(); await off(x); return { x, before }; };
  const check = async (x, before, at) => {
    const live = await x.live(), r = await x.run();
    assert.deepEqual([r.state, r.step], ['taken off', 'done'], at);
    assert.deepEqual(live['registry.json'], before['registry.json']);
    assert.deepEqual(Object.keys(live).filter((k) => k.includes('2031')), []);
    for (const k of Object.keys(before)) {
      if (/^pages\/results\/csee\//.test(k)) assert.equal(live[k], undefined, `${k}: made from the exam list again`);
      else if (/sitemap/.test(k)) assert.equal(JSON.parse(live[k]).xml, JSON.parse(before[k]).xml, k);
      else assert.equal(live[k], before[k], k);
    }
    assert.match(x.main().get(POST), /^---\n[\s\S]*draft: true\n---/);
    assert.equal(JSON.parse(x.main().get('site.config.json')).resultsData.datasets[EXAM], undefined);
    assert.equal(JSON.parse(x.main().get('content/results-manifest.json'))[EXAM], undefined);
    assert.equal(x.github.commits.length, 2, at);
    assert.deepEqual((await x.env.WORK.list({ prefix: `packed/${EXAM}/` })).objects, []);
  };
  const { x, before } = await start(); await x.drive(); await check(x, before, 'whole');
  for (const after of [false, true]) for (let at = 1; ; at++) {
    const { x, before } = await start(), wake = x.killAt(at, after);
    await x.drive().catch((e) => { if (!x.dead) throw e; });
    if (!wake()) break;
    await x.drive(); await check(x, before, `${after} ${at}`);
  }
});
test('taking off after a newer exam of the same kind went live keeps the newer one everywhere', async () => {
  const x = await setup(); await x.press(); await x.drive();
  const o = JSON.parse(await (await x.env.RESULTS.get('registry.json')).text());
  o.exams.push({ id: 'csee-2032', cat: 'csee', year: 2032, key: 'new' });
  await x.env.RESULTS.put('registry.json', JSON.stringify(o));
  await x.env.RESULTS.put('pages/results/csee/s1001/2032/index.json.gz', 'links to 2031'); await x.env.RESULTS.put('csee-2032/s1001.txt', 'newer');
  await off(x); await x.drive();
  assert.equal((await x.env.RESULTS.head('pages/results/csee/s1001/2032/index.json.gz')), null); assert.ok(await x.env.RESULTS.head('csee-2032/s1001.txt'));
  assert.deepEqual(await exams(x), [...LIVE, 'csee-2032']);
});
test('refused before anything is sent: a changed list of years, an exam that is live already, a file of another exam', async () => {
  for (const [spoil, says] of [
    [async (x) => { const o = JSON.parse(await (await x.env.RESULTS.get('registry.json')).text()); o.exams[1].key = 'changed'; await x.env.RESULTS.put('registry.json', JSON.stringify(o)); }, /changed after this was prepared/],
    [async (x) => { const o = JSON.parse(await (await x.env.RESULTS.get('registry.json')).text()); o.exams.push({ id: EXAM, cat: 'csee', year: 2031, key: 'theirs' }); await x.env.RESULTS.put('registry.json', JSON.stringify(o)); }, /on the website already/],
    [async (x) => { const { pack } = await import('../lib/bundle.mjs'); await x.env.WORK.put(`runs/1/out/${JOB}/packed-2.bin`, pack([{ name: 'csee-2030/s1001.txt', data: new Uint8Array([1]) }])); }, /does not belong to this exam/],
  ]) {
    const x = await setup(); await spoil(x); const before = await x.live();
    await x.press(); await x.drive();
    const r = await x.run();
    assert.equal(r.state, 'needs attention'); assert.match(r.note, says);
    assert.deepEqual(await x.live(), before); assert.equal(x.github.commits.length, 0);
    assert.deepEqual([r.step, r.result, r.opened], ['', null, 0]);
    // Cancel ends the run and touches nothing: these files, this post are not the run's
    await cancelRun(x.env, 1, x.clock.t); assert.equal((await x.run()).state, 'cancelled');
    await x.drive({ minutes: 5, until: () => false }).catch(() => {}); assert.deepEqual(await x.live(), before); assert.equal(x.github.commits.length, 0);
  }
});
test('the website build fails: the owner is told; Try again goes on, Cancel takes everything back', async () => {
  for (const button of ['again', 'cancel']) {
    const x = await setup(), before = await exams(x); x.builds = 'fails';
    await x.press(); await x.drive();
    assert.deepEqual([(await x.run()).state, (await x.run()).step], ['needs attention', 'site']); assert.match((await x.run()).note, /could not be built/);
    x.github.runs = []; x.builds = true;
    if (button === 'again') { await resumeRun(x.env, 1, x.clock.t); await x.drive(); assert.equal((await x.run()).state, 'live'); assert.equal(x.github.commits.length, 1); } else {
      await cancelRun(x.env, 1, x.clock.t); await x.drive();
      assert.equal((await x.run()).state, 'taken off'); assert.deepEqual(await exams(x), before); assert.match(x.main().get(POST), /draft: true/);
    }
  }
});
test('stopped before the commit, then cancelled: no commit at all, and the files are gone', async () => {
  const x = await setup(), before = await x.live();
  x.deps.cms = { ...x.deps.cms, publishCommit: async () => { throw new Error('GitHub is down'); } };
  await x.press(); await x.drive();
  assert.equal((await x.run()).state, 'needs attention'); assert.match((await x.run()).note, /after several tries/);
  await cancelRun(x.env, 1, x.clock.t); await x.drive();
  assert.equal(x.github.commits.length, 0);
  assert.equal((await x.live())['registry.json'], before['registry.json']);
});
test('a post that is on the website already is not written over', async () => {
  const x = await setup(); x.github.moveHead({ [POST]: '---\ntitle: Written by hand\napp: results\n---\nx\n' });
  await x.press(); await x.drive();
  assert.match((await x.run()).note, /already on the website/); assert.equal(x.github.commits.length, 0);
  await cancelRun(x.env, 1, x.clock.t); await x.drive(); // what the run sent is taken back, the post of somebody else is not touched
  assert.equal((await x.run()).state, 'taken off'); assert.equal(x.github.commits.length, 0); assert.match(x.main().get(POST), /Written by hand/); assert.ok(!(await exams(x)).includes(EXAM));
});
test('the live pages are looked at as a reader does; a wrong one stops with a sentence', async () => {
  const x = await setup(), { fetchImpl } = x.deps;
  x.deps.fetchImpl = (u, i) => (u.endsWith('/s1001/2031/') ? new Response('', { status: 404 }) : fetchImpl(u, i));
  await x.press(); await x.drive();
  assert.match((await x.run()).note, /A school page is not right/);
});
test('two leaders, or two presses, do the work once', async () => {
  const x = await setup();
  assert.deepEqual([await x.press(), await x.press(), await publishRun(x.env, 1, 'other', null, 1)], [true, false, false]);
  const { lead } = await import('../../necta-publish/src/steps.js');
  const [a, b] = await Promise.all([lead(x.env, x.deps, 1, 'a'), lead(x.env, x.deps, 1, 'b')]);
  assert.deepEqual([!!a.end, !!b.end].sort(), [false, true]);
});
test('the last look: another path, another exam, another setting are all refused', async () => {
  const x = await setup(), cfg = x.main().get('site.config.json'), before = { 'site.config.json': cfg, 'content/results-manifest.json': '{"a":1}\n' };
  const refuse = (path, text, was = before) => assert.throws(() => guardNecta(EXAM, [{ path, contents: B(text) }], was), /blocked/, path);
  for (const p of ['js/site.js', '.github/workflows/deploy.yml', 'content/posts/other.md', 'content/posts/necta-csee-results-2030.md', 'assets/posts/other.webp', '../x', 'data/stats-rate.json']) refuse(p, 'x');
  refuse('site.config.json', dropDataset(cfg, 'csee-2030')); refuse('site.config.json', cfg.replace('"/results/data"', '"/evil"'));
  refuse('content/results-manifest.json', '{"a":2}\n'); refuse('assets/posts/necta-csee-results-2031.webp', '<script>');
  refuse('docs/image-sources.md', 'x', { 'docs/image-sources.md': 'long text' }); refuse(POST, '---\ntitle: x\n---\n<script>');
  guardNecta(EXAM, [{ path: 'site.config.json', contents: B(addDataset(cfg, EXAM, { official: 'https://www.necta.go.tz/results/view/csee' })) }], before);
  assert.throws(() => addDataset(cfg, EXAM, { official: 'https://evil.example/x' }));
  for (const id of LIVE) assert.deepEqual(Object.keys(JSON.parse(dropDataset(cfg, id)).resultsData.datasets), LIVE.filter((i) => i !== id));
  assert.equal(dropDataset(addDataset(cfg, EXAM, { official: 'https://www.necta.go.tz/results/view/csee' }), EXAM), cfg);
});
test('the sitemap index: in and out again is the same text; a damaged one is refused', async () => {
  const live = JSON.parse((await (await setup()).live())['pages/results/sitemap-hubs.xml.json.gz']).xml, made = live.replace(/acsee-2030/, EXAM);
  const added = addToIndex(live, made, EXAM);
  assert.equal((added.match(/<loc>/g) || []).length, LIVE.length + 1); assert.equal(dropFromIndex(added, EXAM), live); assert.equal(addToIndex(added, made, EXAM), added);
  assert.throws(() => addToIndex('<html>error</html>', made, EXAM)); assert.throws(() => dropFromIndex('', EXAM));
  assert.throws(() => removeExam({ v: 1, exams: [] }, EXAM));
});
test('IndexNow: right after going live, then once a day; without a state, or after a refusal, nothing is marked as sent', async () => {
  const x = await setup(), urls = Array.from({ length: 12 }, (_, i) => `${ORIGIN}/results/csee/s${i}/2031/`), { fetchImpl } = x.deps;
  let status = 200;
  x.deps.fetchImpl = async (u, i) => (u.endsWith('/results/sitemap.xml') ? new Response(`<sitemap><loc>${ORIGIN}/results/sitemap-csee-2031-1.xml</loc><lastmod>2031-01-10</lastmod></sitemap>`) : u.endsWith('2031-1.xml') ? new Response(urls.map((l) => `<url><loc>${l}</loc></url>`).join('')) : status !== 200 && u.includes('indexnow') ? new Response('', { status }) : fetchImpl(u, i));
  await wave(x.env, x.deps); assert.equal(x.sent.length, 0);
  await x.env.WORK.put('indexnow/state.json', JSON.stringify({ files: {}, sent: '2031-01-09T00:00:00Z' }));
  await x.press(); await x.drive();
  status = 429; await assert.rejects(wave(x.env, x.deps)); assert.equal(x.sent.length, 0);
  status = 200; await wave(x.env, x.deps); assert.equal(x.sent.length, 0); // it waits an hour
  x.clock.t += 3601e3; await wave(x.env, x.deps);
  assert.deepEqual([x.sent.length, x.sent[0].host, x.sent[0].urlList.length, x.sent[0].urlList[0]], [1, 'mayobebros.com', 13, `${ORIGIN}/post/educational/results/necta-csee-results-2031/`]);
  await wave(x.env, x.deps); x.clock.t += 25 * 3600e3; await wave(x.env, x.deps);
  assert.equal(x.sent.length, 1); // everything was sent
});
test('a file that can never be sent ends in "needs attention", not in an endless circle; Cancel then takes back the rest', async () => {
  const x = await setup(), before = await x.live(), { put } = x.env.RESULTS;
  x.env.RESULTS.put = async (k, ...a) => { if (k === `${EXAM}/s1003.txt`) throw new Error('refused'); return put(k, ...a); };
  await x.press(); await x.drive({ minutes: 400 });
  assert.equal((await x.run()).state, 'needs attention'); assert.match((await x.run()).note, /several tries/);
  await cancelRun(x.env, 1, x.clock.t); await x.drive();
  assert.equal((await x.run()).state, 'taken off'); assert.deepEqual((await x.live())['registry.json'], before['registry.json']); assert.deepEqual(Object.keys(await x.live()).filter((k) => k.includes('2031')), []);
});
test('a file that vanishes after it was sent: the exam is never listed without it', async () => {
  const x = await setup(), { put } = x.env.RESULTS;
  x.env.RESULTS.put = async (k, ...a) => (k === `${EXAM}/s1002.txt` ? {} : put(k, ...a)); // says yes, keeps nothing
  await x.press(); await x.drive({ minutes: 400 });
  assert.equal((await x.run()).state, 'needs attention'); assert.ok(!(await exams(x)).includes(EXAM)); assert.equal(x.github.commits.length, 0);
});
test('published in another way while this run was sending: it stops, and Cancel leaves the other one alone', async () => {
  const x = await setup(); await x.press();
  const { get } = x.env.RESULTS, listed = JSON.stringify({ v: 1, exams: [...LIVE.map((i) => ({ id: i, cat: i.split('-')[0], year: 1, key: `k${i}` })), { id: EXAM, cat: 'csee', year: 2031, key: 'theirs' }] });
  let n = 0; x.env.RESULTS.get = async (k, ...a) => { if (k === 'registry.json' && ++n === 4) await x.env.RESULTS.put('registry.json', listed); return get(k, ...a); };
  await x.drive();
  assert.match((await x.run()).note, /published in another way/);
  await cancelRun(x.env, 1, x.clock.t); assert.equal((await x.run()).state, 'cancelled');
  assert.ok((await exams(x)).includes(EXAM)); assert.ok((await x.live())[`${EXAM}/s1001.txt`]); assert.equal(x.github.commits.length, 0);
});
test('an older year taken off while a newer one still sends its older pages: they do not come back', async () => {
  const x = await setup(); await x.press();
  await x.drive(); // it ends within the minute; so the copying of the older years is started once more
  await x.env.DB.prepare("UPDATE necta_runs SET step = 'older'").run(); await x.env.DB.prepare("DELETE FROM necta_parts WHERE step = 'older'").run();
  const o = JSON.parse(await (await x.env.RESULTS.get('registry.json')).text());
  await x.env.RESULTS.put('registry.json', JSON.stringify(removeExam(o, 'csee-2030'))); const { pack } = await import('../lib/bundle.mjs'); await x.env.WORK.put(`runs/1/out/${JOB}/older-1.bin`, pack([{ name: 'pages/results/csee/s9/index.json.gz', data: new Uint8Array([1]) }])); await x.env.RESULTS.delete('pages/results/csee/s1001/2030/index.json.gz');
  await x.drive();
  assert.equal((await x.run()).step, 'done'); assert.equal(await x.env.RESULTS.head('pages/results/csee/s1001/2030/index.json.gz'), null); assert.equal(await x.env.RESULTS.head('pages/results/csee/s9/index.json.gz'), null);
});
test('taking off goes on when the website cannot be built, and says so when something keeps failing', async () => {
  const x = await setup(); await x.press(); await x.drive(); await off(x); x.builds = false;
  const { takeOffCommit } = x.deps.cms; let down = true; x.deps.cms = { ...x.deps.cms, takeOffCommit: async (w) => { if (down) throw new Error('GitHub is down'); return takeOffCommit(w); } };
  await x.drive({ until: (r) => r.step_tries >= 3 }); assert.match((await x.run()).note, /not everything is off/i);
  down = false; await x.drive({ minutes: 400 });
  assert.equal((await x.run()).state, 'taken off'); assert.ok(!(await exams(x)).includes(EXAM)); assert.match((await x.run()).note, /post can still be seen/);
});
test('the note that the post can still be seen survives faults that come after it', async () => {
  const x = await setup(); await x.press(); await x.drive(); await off(x); x.builds = false;
  const { put } = x.env.RESULTS; let faults = 4; x.env.RESULTS.put = async (k, ...a) => { if (k === 'registry.json' && faults-- > 0) throw new Error('down'); return put(k, ...a); };
  await x.drive({ minutes: 400 });
  assert.ok(faults <= 0); assert.equal((await x.run()).state, 'taken off'); assert.match((await x.run()).note, /post can still be seen/);
});
const theirs = async (x) => { const o = JSON.parse(await (await x.env.RESULTS.get('registry.json')).text()); await x.env.RESULTS.put('registry.json', JSON.stringify({ ...o, exams: [...o.exams.filter((e) => e.id !== EXAM), { id: EXAM, cat: 'csee', year: 2031, key: 'theirs' }] })); };
test('the run stopped, then the owner published the exam by hand, then Cancel: theirs stays, listed and with its files', async () => {
  for (const at of ['files', 'post']) {
    const x = await setup(), { put } = x.env.RESULTS;
    if (at === 'files') x.env.RESULTS.put = async (k, ...a) => { if (k === `${EXAM}/s1003.txt`) throw new Error('refused'); return put(k, ...a); };
    else x.deps.cms = { ...x.deps.cms, publishCommit: async () => ({ stop: 'A post is already on the website.' }) };
    await x.press(); await x.drive({ minutes: 400 }); assert.deepEqual([(await x.run()).state, (await x.run()).step], ['needs attention', at]);
    await theirs(x); x.github.files.set('site.config.json', addDataset(x.github.files.get('site.config.json'), EXAM, { official: 'https://www.necta.go.tz/results/view/csee' }));
    const before = await x.live(), config = x.main().get('site.config.json');
    await cancelRun(x.env, 1, x.clock.t); await x.drive({ until: (r) => r.state === 'cancelled' });
    assert.deepEqual(await x.live(), before, at); assert.equal(x.main().get('site.config.json'), config); assert.match((await x.run()).note, /published in another way/); assert.equal(x.github.commits.length, 0);
  }
});
test('stopped before a single file was sent: Cancel only ends the run', async () => {
  const x = await setup(), before = await x.live(), { get } = x.env.WORK;
  await x.press(); x.env.WORK.get = async (k, ...a) => { if (k.includes('registry')) throw new Error('down'); return get(k, ...a); };
  const { getRun } = await import('../../necta-worker/src/state.js');
  await x.env.DB.prepare("UPDATE necta_runs SET state = 'needs attention'").run();
  await cancelRun(x.env, 1, x.clock.t); assert.equal((await getRun(x.env, 1)).state, 'cancelled'); assert.deepEqual(await x.live(), before);
});
test('Cancel before the older pages were sent leaves the older pages that were there', async () => {
  const x = await setup(), old = (await x.live())['pages/results/csee/s1001/2030/index.json.gz']; x.builds = 'fails';
  await x.press(); await x.drive(); x.github.runs = []; x.builds = true;
  await cancelRun(x.env, 1, x.clock.t); await x.drive();
  assert.equal((await x.run()).state, 'taken off'); assert.equal((await x.live())['pages/results/csee/s1001/2030/index.json.gz'], old);
});
