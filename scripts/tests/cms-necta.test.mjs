// CMS Worker: NECTA Results (src/necta.js). The SERVER refuses every wrong role and the other website on every route; a press that comes too late is
// answered 409 and changes nothing; nothing can be published before the preview was opened, and in Phase 3 not at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, makeR2, makeMail, call, acceptInvite } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret } from '../../cms-worker/src/crypto.js';
import { NECTA_ROUTES, tellOwner, minutesFor } from '../../cms-worker/src/necta.js';
import { BUDGETS } from '../../cms-worker/src/limits.js';
import { runnerApi } from '../../necta-worker/src/runner-api.js';
import { pack } from '../lib/bundle.mjs';

const KEY = Buffer.alloc(32, 7).toString('base64url'), HASH = 'a'.repeat(64), JOB = '11111111-1111-4111-8111-111111111111';
async function person(env, role) {
  const email = `${role}@example.com`, name = `Some ${role}`, slug = `some-${role}`;
  const r = await acceptInvite(env, { email, code: await createInvite(env, { email, name, role }), key: KEY });
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?').bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(newTotpSecret(), env.TOTP_KEY), slug, name.toLowerCase(), r.json.me.id).run();
  return r.json.token;
}
const text = (s) => new TextEncoder().encode(s);
const RESULT = { ok: true, hash: HASH, checks: [{ name: 'Number of schools', ok: true, warn: false, text: '2 schools.' }], page: { title: 'CSEE Results 2026', description: 'Search.', address: '/post/educational/results/necta-csee-results-2026/' }, now: { schools: 2, pupils: 30, pass: 0.9 }, last: { year: 2025, schools: 2, pupils: 28, pass: 0.8 }, school: 's0101', files: ['assets/posts/necta-csee-results-2026.webp'] };
async function setup() {
  const prepared = [], env = makeEnv({ WORK: makeR2(), NECTA_PREPARE: async (_e, w) => { prepared.push(w); } });
  const owner = await person(env, 'owner');
  const x = { env, owner, prepared };
  x.ask = (method, path, body, token = owner) => call(env, method, `/v1/necta${path}`, { token, body });
  x.find = (exam, address = `https://matokeo.necta.go.tz/results/${exam.split('-')[1]}/${exam.split('-')[0]}/index.htm`, schools = 6000) => env.DB.prepare('INSERT INTO necta_found (exam, address, schools, first_at) VALUES (?, ?, ?, 1)').bind(exam, address, schools).run();
  x.set = (o) => env.DB.prepare(`UPDATE necta_runs SET ${Object.keys(o).map((k) => `${k} = ?`).join(', ')}`).bind(...Object.values(o)).run();
  x.audit = async () => (await env.DB.prepare("SELECT action, target FROM audit WHERE action LIKE 'necta.%' ORDER BY id").all()).results.map((r) => `${r.action} ${r.target}`);
  x.ready = async () => {
    await x.find('csee-2026');
    const id = (await x.ask('POST', '/runs', { exam: 'csee-2026' })).json.run.id, at = `runs/${id}/out/${JOB}`;
    await env.WORK.put(`${at}/result.json`, JSON.stringify(RESULT));
    await env.WORK.put(`${at}/files-0.bin`, pack([{ name: 'assets/posts/necta-csee-results-2026.webp', data: text('COVER') }, { name: 'assets/share/post-necta-csee-results-2026.jpg', data: text('SHARE') }]));
    await x.set({ state: 'ready to preview', result: JOB, total: 2, done: 2 });
    return id;
  };
  return x;
}
const EVERY = [['GET', ''], ['POST', '/check', {}], ['POST', '/auto', { on: true }], ['POST', '/ignore', { exam: 'csee-2026' }], ['POST', '/restore', { exam: 'csee-2026' }], ['POST', '/runs', { exam: 'csee-2026' }], ['POST', '/labels', { exam: 'gatce-2026', name: 'Grade A Teachers Certificate Examination', about: 'Results of the exam from the National Examinations Council of Tanzania.' }],
  ...['pause', 'resume', 'cancel', 'cover', 'preview', 'take-off'].map((w) => ['POST', `/runs/1/${w}`, {}]), ['POST', '/runs/1/accept', { total: 1 }], ['POST', '/runs/1/publish', { hash: HASH }], ['GET', '/runs/1/report'], ['GET', '/runs/1/picture/cover']];

test('every route: an administrator, a publisher, nobody and the other website are refused', async () => {
  const x = await setup(), admin = await person(x.env, 'admin'), pub = await person(x.env, 'publisher');
  assert.equal(EVERY.length, NECTA_ROUTES.length);
  for (const [m, p, b] of EVERY) {
    assert.equal((await x.ask(m, p, b, admin)).status, 403, p);
    assert.equal((await x.ask(m, p, b, pub)).status, 403, p);
    assert.equal((await x.ask(m, p, b, null)).status, 401, p);
    assert.ok([404, 403].includes((await call(x.env, m, `/v1/sites/wildlife/necta${p}`, { token: x.owner, body: b })).status), p);
  }
  assert.deepEqual(await x.audit(), []);
});
test('from found to a run; one at a time; GATCE is shown and refused; strict bodies', async () => {
  const x = await setup();
  await x.find('csee-2026'); await x.find('gatce-2026'); await x.find('psle-2027');
  const s = (await x.ask('GET', '')).json;
  assert.deepEqual(s.found.map((f) => [f.exam, f.name, f.supported, f.minutes]), [['csee-2026', 'CSEE 2026', true, minutesFor(6000)], ['psle-2027', 'PSLE 2027', true, minutesFor(6000)], ['gatce-2026', 'GATCE 2026', false, null]]);
  assert.deepEqual([s.run, s.history, s.publishing, s.check], [null, [], false, { at: null, ok: true, running: false, note: '', auto: true }]);
  for (const b of [{}, { exam: 'csee-2026', x: 1 }, { exam: '../x' }, [], { exam: 5 }]) assert.equal((await x.ask('POST', '/runs', b)).status, 400);
  assert.equal((await x.ask('POST', '/runs', { exam: 'gatce-2026' })).json.error, 'not_supported');
  assert.equal((await x.ask('POST', '/runs', { exam: 'dsee-2027' })).status, 404);
  const r = (await x.ask('POST', '/runs', { exam: 'csee-2026' })).json;
  assert.deepEqual([r.run.exam, r.run.state, r.run.steps.map((e) => e.state), r.found.map((f) => f.exam)], ['csee-2026', 'downloading', ['downloading'], ['psle-2027', 'gatce-2026']]);
  assert.equal((await x.ask('POST', '/runs', { exam: 'psle-2027' })).json.error, 'run_active');
  assert.deepEqual(await x.audit(), ['necta.started csee-2026']);
});
const WORDS = { name: 'The owner\'s name for this exam', about: 'The owner\'s own words about the new label on the website.' };
test('an exam without a label: the form\'s beginning, one press for the label and the work, the owner\'s words kept after Cancel', async () => {
  const x = await setup(), add = (b, t) => x.ask('POST', '/labels', b, t), good = { exam: 'gatce-2026', ...WORDS };
  await x.find('gatce-2026', undefined, 12); await x.find('csee-2026');
  assert.equal((await add(good)).json.error, 'not_supported'); // the check could not read its pages: no label either
  await x.env.DB.prepare("UPDATE necta_found SET reads = 'dsee' WHERE exam = 'gatce-2026'").run();
  const f = (await x.ask('GET', '')).json.found.find((e) => e.exam === 'gatce-2026');
  assert.deepEqual([f.supported, f.minutes, f.label.name, f.label.title], [false, minutesFor(12), 'Grade A Teachers Certificate Examination', 'NECTA GATCE Results']); // the old app sees supported: false and starts nothing
  assert.equal((await x.ask('POST', '/runs', { exam: 'gatce-2026' })).json.error, 'not_supported');
  for (const b of [{}, { exam: 'gatce-2026' }, { ...good, x: 1 }, { ...good, name: 'x' }, { ...good, name: '<img src=x onerror=1>' }, { ...good, about: 'short' }, { ...good, about: 'word '.repeat(60) }, { ...good, exam: '../x' }]) assert.equal((await add(b)).status, 400, JSON.stringify(b).slice(0, 60));
  assert.equal((await add({ ...good, exam: 'csee-2026' })).json.error, 'not_supported'); assert.equal((await add({ ...good, exam: 'abcde-2026' })).status, 404);
  assert.equal((await x.env.DB.prepare('SELECT count(*) n FROM necta_labels').first()).n, 0);
  const both = await Promise.all([add(good), add(good)]);
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const run = await x.env.DB.prepare('SELECT * FROM necta_runs').first();
  assert.deepEqual([run.exam, run.reads, run.state], ['gatce-2026', 'dsee', 'downloading']);
  assert.deepEqual((await x.audit()).sort(), ['necta.label_added gatce-2026', 'necta.started gatce-2026']);
  await x.ask('POST', `/runs/${run.id}/cancel`, {});
  const again = (await x.ask('GET', '')).json.found.find((e) => e.exam === 'gatce-2026');
  assert.deepEqual([again.supported, again.label.name, again.label.about], [false, WORDS.name, WORDS.about]);
  // its post was on the website once: the label is there, and the next year is like any other exam
  await x.env.DB.prepare("UPDATE necta_runs SET commit_oid = 'a'").run(); await x.find('gatce-2027', undefined, 60); await x.env.DB.prepare("UPDATE necta_found SET reads = 'dsee'").run();
  const next = (await x.ask('GET', '')).json.found.find((e) => e.exam === 'gatce-2027'); assert.deepEqual([next.supported, next.label], [true, null]);
  assert.equal((await add({ ...good, exam: 'gatce-2027' })).json.error, 'not_supported');
  assert.equal((await x.ask('POST', '/runs', { exam: 'gatce-2027' })).json.run.exam, 'gatce-2027');
});
test('ready with a new label: its words, its address and its picture; without one there is none', async () => {
  const x = await setup(), id = await x.ready(), at = `runs/${id}/out/${JOB}`;
  assert.equal((await x.ask('GET', '')).json.run.result.label, null); assert.equal((await x.ask('GET', `/runs/${id}/picture/label`)).status, 404);
  const job = '22222222-2222-4222-8222-222222222222', to = at.replace(JOB, job);
  await x.env.WORK.put(`${to}/result.json`, JSON.stringify({ ...RESULT, files: ['content/categories.json'] })); await x.env.WORK.put(`${to}/files-0.bin`, pack([{ name: 'assets/img/heroes/results-gatce.webp', data: text('HERO') }]));
  await x.env.DB.prepare("INSERT INTO necta_labels (exam, reads, name, about, updated_at) VALUES ('gatce', 'dsee', ?, ?, 1)").bind(WORDS.name, WORDS.about).run();
  await x.set({ exam: 'gatce-2026', reads: 'dsee', result: job });
  assert.deepEqual((await x.ask('GET', '')).json.run.result.label, { title: 'NECTA GATCE Results', ...WORDS, address: 'https://mayobebros.com/category/educational/results/gatce/' });
  assert.deepEqual((await x.ask('GET', `/runs/${id}/picture/label`)).json, { type: 'image/webp', data: btoa('HERO') });
});
test('ignore and bring back; the switch', async () => {
  const x = await setup(); await x.find('csee-2026');
  assert.deepEqual((await x.ask('POST', '/ignore', { exam: 'csee-2026' })).json.ignored.map((f) => f.exam), ['csee-2026']);
  assert.equal((await x.ask('POST', '/runs', { exam: 'csee-2026' })).status, 404);
  assert.equal((await x.ask('POST', '/restore', { exam: 'csee-2026' })).json.found.length, 1);
  assert.equal((await x.ask('POST', '/ignore', { exam: 'dsee-2027' })).status, 404);
  assert.equal((await x.ask('POST', '/auto', { on: false })).json.check.auto, false);
  assert.equal((await x.ask('POST', '/auto', { on: 1 })).status, 400);
});
test('pause, go on, confirm the number, cancel: a press that comes too late changes nothing', async () => {
  const x = await setup(); await x.find('csee-2026');
  const id = (await x.ask('POST', '/runs', { exam: 'csee-2026' })).json.run.id, on = (w, b = {}) => x.ask('POST', `/runs/${id}/${w}`, b);
  assert.equal((await on('resume')).json.error, 'not_now');
  assert.equal((await on('pause')).json.run.state, 'paused');
  assert.equal((await on('pause')).status, 409);
  assert.equal((await on('resume')).json.run.state, 'downloading');
  await x.set({ state: 'needs attention', ask: 'number', total: 5000, note: 'Too few.' });
  assert.equal((await on('accept', { total: 4999 })).status, 409);
  assert.equal((await on('accept', { total: 5000 })).json.run.state, 'downloading');
  for (const w of ['cover', 'preview']) assert.equal((await on(w)).status, 409);
  const end = (await on('cancel')).json;
  assert.deepEqual([end.run, end.history[0].state, end.history[0].url, end.found.length], [null, 'cancelled', null, 1]);
  assert.equal((await on('cancel')).status, 409);
  assert.equal((await x.audit()).length, 5);
});
test('ready: what it shows, its pictures, the private address, another cover', async () => {
  const x = await setup(), id = await x.ready();
  const r = (await x.ask('GET', '')).json.run;
  assert.deepEqual(r.result, { hash: HASH, title: 'CSEE Results 2026', description: 'Search.', address: 'https://mayobebros.com/post/educational/results/necta-csee-results-2026/', checks: RESULT.checks, now: RESULT.now, last: RESULT.last, minutesToLive: null, older: 0, opened: false, preview: null, label: null });
  assert.deepEqual((await x.ask('GET', `/runs/${id}/picture/cover`)).json, { type: 'image/webp', data: btoa('COVER') });
  assert.deepEqual((await x.ask('GET', `/runs/${id}/picture/share`)).json, { type: 'image/jpeg', data: btoa('SHARE') });
  const p = (await x.ask('POST', `/runs/${id}/preview`, {})).json;
  assert.match(p.url, /^https:\/\/mayobebros\.com\/necta-run\/p\/[A-Za-z0-9_-]{43}\/post\/$/);
  assert.equal(p.school, p.url.replace('post/', 'results/csee/s0101/2026/'));
  assert.equal((await x.ask('POST', `/runs/${id}/preview`, {})).json.url, p.url); // the open page stays good
  await x.set({ preview: null });
  const two = await Promise.all([1, 2].map(() => x.ask('POST', `/runs/${id}/preview`, {}))); // two presses at once: one address
  assert.equal(two[0].json.url, two[1].json.url);
  p.url = two[0].json.url;
  assert.equal((await x.ask('GET', '')).json.run.result.opened, true);
  assert.doesNotMatch(JSON.stringify((await x.env.DB.prepare('SELECT * FROM audit').all()).results), new RegExp(p.url.split('/')[5]));
  const again = (await x.ask('POST', `/runs/${id}/cover`, {})).json.run;
  assert.deepEqual([again.state, again.result, x.prepared.length], ['checking', null, 1]);
  const row = await x.env.DB.prepare('SELECT * FROM necta_runs').first();
  assert.deepEqual([row.cover, row.opened, row.preview, row.job], [1, 0, null, x.prepared[0].job]);
});
test('publish and take off are switched off; when they are on, only the opened and unchanged result is taken', async () => {
  const x = await setup(), id = await x.ready(), pub = (hash = HASH) => x.ask('POST', `/runs/${id}/publish`, { hash });
  assert.deepEqual([(await pub()).status, (await pub()).json.error, (await x.ask('POST', `/runs/${id}/take-off`, {})).json.error], [503, 'publish_off', 'publish_off']);
  x.env.NECTA_PUBLISH = 'on';
  assert.equal((await pub()).json.error, 'not_opened');
  await x.ask('POST', `/runs/${id}/preview`, {});
  assert.equal((await pub('b'.repeat(64))).json.error, 'changed');
  assert.equal((await pub('x')).status, 400);
  assert.equal((await x.ask('POST', `/runs/${id}/take-off`, {})).json.error, 'not_now');
  const both = await Promise.all([pub(), pub()]); // two presses at once: one publishing
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
  const row = await x.env.DB.prepare('SELECT * FROM necta_runs').first();
  assert.deepEqual([row.state, row.step, row.acted_by], ['publishing', 'files', (await x.env.DB.prepare("SELECT id FROM users WHERE role = 'owner'").first()).id]);
  const shown = (await x.ask('GET', '')).json;
  assert.deepEqual([shown.publishing, shown.run.publish], [true, { step: 'files', done: 0, total: 0, trying: false }]);
  for (const w of ['pause', 'cancel', 'cover', 'preview', 'resume']) assert.equal((await x.ask('POST', `/runs/${id}/${w}`, {})).json.error, 'not_now', w);
  // it stopped half way: Try again keeps the prepared result and the step, Cancel takes back what was sent
  await x.set({ state: 'needs attention', step: 'site' });
  assert.equal((await x.ask('POST', `/runs/${id}/resume`, {})).json.run.state, 'publishing');
  assert.ok(await x.env.WORK.head(`runs/${id}/out/${JOB}/result.json`));
  await x.set({ state: 'needs attention', sent: 1 }); // with nothing sent, Cancel only ends the run (necta-publish.test.mjs)
  const off = (await x.ask('POST', `/runs/${id}/cancel`, {})).json;
  assert.deepEqual([off.run, off.history[0].state, (await x.env.DB.prepare('SELECT step FROM necta_runs').first()).step], [null, 'taking off', 'off-post']);
  await x.set({ state: 'live', active: null, step: 'done' }); assert.deepEqual((await x.ask('GET', '')).json.found, []); // live: not offered again
  assert.equal((await x.ask('POST', `/runs/${id}/take-off`, {})).json.history[0].state, 'taking off');
  assert.equal((await x.ask('POST', `/runs/${id}/take-off`, {})).json.error, 'not_now');
  assert.deepEqual((await x.ask('GET', '')).json.found, []); // not offered again before it is gone
  assert.equal((await x.ask('POST', '/runs', { exam: 'csee-2026' })).json.error, 'taking_off');
});
test('Copy report for Claude: the page structure or the fault, and only then', async () => {
  const x = await setup(), id = await x.ready(), get = () => x.ask('GET', `/runs/${id}/report`);
  assert.equal((await get()).status, 404);
  await x.set({ state: 'needs attention', note: 'x' });
  await x.env.WORK.put(`runs/${id}/out/${JOB}/result.json`, JSON.stringify({ ok: false, fault: 'TypeError: y' }));
  assert.match((await get()).json.text, /CSEE 2026, run \d+\nTypeError: y/);
  await x.env.WORK.put(`runs/${id}/unknown-layout.txt`, 'TABLE > TR');
  assert.equal((await get()).json.text, 'TABLE > TR');
  assert.equal((await x.ask('GET', '')).json.run.report, true);
  await x.ask('POST', `/runs/${id}/resume`, {}); // tried again, and stopped for another reason: the old report is gone
  await x.set({ state: 'needs attention', note: 'The site tests failed.' });
  assert.equal((await get()).status, 404);
});
test('Check for new results goes out through the website, waits for the answer, and says when it could not be done', async () => {
  const x = await setup(), asked = [];
  const deps = { now: Date.now, sleep: async () => {}, fetchImpl: async (v) => (/registry/.test(v) ? Response.json({ exams: [{ id: 'gatce-2025', cat: 'gatce', year: 2025, total: 1 }] }) : /gatce/.test(v) ? new Response('<p>schools</p>') : new Response('<a href="https://onlinesys.necta.go.tz/results/2026/gatce/index.htm">')) };
  const serve = (u, init) => { asked.push(u); return runnerApi(new Request(u, init), { ...x.env, SITE: 'https://mayobebros.com' }, deps); };
  deps.check = (t) => serve(`https://mayobebros.com/necta-run/check/${t}`, { method: 'POST' });
  x.env.NECTA = { fetch: serve };
  const s = (await x.ask('POST', '/check', {})).json;
  assert.match(asked[0], /^https:\/\/mayobebros\.com\/necta-run\/check\/[0-9a-f-]{36}\/go$/);
  assert.deepEqual([s.check.ok, s.check.running, s.found.map((f) => f.exam)], [true, false, ['gatce-2026']]);
  x.env.NECTA = { fetch: async () => { throw new Error('no line'); } };
  const bad = (await x.ask('POST', '/check', {})).json;
  assert.deepEqual([bad.check.ok, bad.check.note, bad.found.length], [false, 'The check did not finish. Try again in a minute.', 1]);
  await x.find('csee-2026'); await x.ask('POST', '/runs', { exam: 'csee-2026' });
  assert.equal((await x.ask('POST', '/check', {})).json.error, 'download_running');
  for (let i = 0; i < BUDGETS.nectacheck[0]; i++) await x.ask('POST', '/check', {});
  assert.equal((await x.ask('POST', '/check', {})).status, 429);
});
test('the emails: to the owner only, plain words, and an email that fails is reported', async () => {
  const mail = makeMail(), x = await setup(); await person(x.env, 'admin'); x.env.MAIL_FETCH = mail.fetch;
  for (const kind of ['found', 'ready to preview', 'needs attention', 'live']) await tellOwner(x.env, { kind, exam: 'csee-2026', note: kind === 'needs attention' ? 'NECTA changed its page layout.' : '', at: 5 });
  const out = [...mail.sent];
  assert.equal(mail.calls.at(-1).init.headers['Idempotency-Key'], `necta/${1}/live/csee-2026/5`);
  assert.deepEqual(out.map((m) => m.to), Array(4).fill('owner@example.com'));
  assert.match(out[2].text, /NECTA changed its page layout\./);
  for (const m of out) { assert.match(m.subject, /CSEE 2026/); assert.doesNotMatch(m.text, /!|\bcode\b|sorry|please|sign-in or a security/i); }
  await tellOwner(x.env, { kind: 'found', exam: 'gatce-2026', note: '', at: 6 });
  assert.doesNotMatch(mail.sent.at(-1).text, /no label/); // not on the list any more: nothing is claimed about it
  await x.find('gatce-2026'); await tellOwner(x.env, { kind: 'found', exam: 'gatce-2026', note: '', at: 7 });
  assert.match(mail.sent.at(-1).text, /cannot read its pages/); assert.doesNotMatch(mail.sent.at(-1).text, /create the post or/);
  await x.env.DB.prepare("UPDATE necta_found SET reads = 'dsee'").run(); await tellOwner(x.env, { kind: 'found', exam: 'gatce-2026', note: '', at: 8 });
  assert.match(mail.sent.at(-1).text, /add the label and create the post/); assert.doesNotMatch(mail.sent.at(-1).text, /!|\bcode\b|sorry|please/i);
  const same = () => tellOwner(x.env, { kind: 'live', exam: 'csee-2026', note: '', at: 5 }).then(() => mail.calls.at(-1).init.body); assert.equal(await same(), await same()); // one key, one text
  mail.failWith = 'E_UNKNOWN';
  await assert.rejects(tellOwner(x.env, { kind: 'live', exam: 'csee-2026', note: '' }));
});
