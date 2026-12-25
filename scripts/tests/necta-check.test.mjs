// The check for new results, offline: what counts as new, what is refused, and that it is polite.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, start } from '../../necta-worker/dev/world.mjs';
import { runnerApi } from '../../necta-worker/src/runner-api.js';
import { claim, due } from '../../necta-worker/src/state.js';
import { askCheck, checkFailed, quietCheck, linksOf, newOnes, olderOnes, EVERY_MS, LEASE_MS } from '../../necta-worker/src/check.js';
import { tellOwner } from '../../necta-worker/src/tell.js';

const T = Date.parse('2027-01-10T08:00:00Z');
const a = (host, y, e, f = 'index.htm') => `<a href='https://${host}.necta.go.tz/results/${y}/${e}/${f}'>x</a>`;
const LIVE = [['csee', 2025, 6700], ['csee', 2024, 6500], ['psle', 2026, 20000], ['ftna', 2026, 7212], ['dsee', 2026, 60]].map(([cat, year, total]) => ({ id: `${cat}-${year}`, cat, year, total }));
const SCHOOLS = '<A HREF="results/s0101.htm">S0101 ONE</A>\n<A HREF="results/s0102.htm">S0102 TWO</A>';
function world({ www = '', mat = '', pages = {}, live = LIVE, fail = [] } = {}) {
  const x = setup(), log = [], told = [];
  x.clock.t = T;
  x.deps.fetchImpl = async (u) => {
    const url = String(u); log.push({ url, at: x.clock.t });
    if (fail.some((f) => url.startsWith(f))) throw new Error('no line');
    if (x.slow && /necta/.test(url)) { x.clock.t += x.slow; }
    if (x.go?.[url]) return new Response(null, { status: 302, headers: { location: x.go[url] } });
    if (url === 'https://mayobebros.com/results/data/registry.json') return Response.json({ v: 1, exams: live });
    if (url === 'https://www.necta.go.tz/') return new Response(www);
    if (url === 'https://matokeo.necta.go.tz/') return new Response(mat);
    return pages[url] === undefined ? new Response('no', { status: 404 }) : new Response(pages[url]);
  };
  x.deps.check = async (t) => { const r = await runnerApi(new Request(`https://mayobebros.com/necta-run/check/${t}`, { method: 'POST' }), x.env, x.deps); if (!r.ok) throw new Error(String(r.status)); };
  x.deps.tell = async (w) => { told.push(w); };
  x.log = log; x.told = told;
  x.necta = () => log.filter((l) => /necta\.go\.tz/.test(l.url));
  x.row = () => x.env.DB.prepare('SELECT * FROM necta_check').first();
  x.found = async () => (await x.env.DB.prepare('SELECT * FROM necta_found ORDER BY exam').all()).results;
  x.check = async (by = 1) => { const t = await askCheck(x.env, x.clock.t, by); await x.deps.check(t); return x.row(); };
  return x;
}
const CSEE = 'https://onlinesys.necta.go.tz/results/2026/csee/index.htm';

test('links and what counts as new', () => {
  assert.deepEqual(linksOf(`${a('onlinesys', 2026, 'CSEE')} ${a('evil', 2026, 'psle')} <a href="https://necta.go.tz.evil.com/results/2026/psle/x.htm">`), { 'csee-2026': CSEE });
  const l = Object.fromEntries(['csee-2026', 'csee-2023', 'csee-2025', 'gatce-2026', 'gatce-2019'].map((i) => [i, 'x']));
  assert.deepEqual(newOnes(l, LIVE, 2027), ['csee-2026', 'gatce-2026']);
});
test('new results are found once, with the number of schools; the known ones are not offered', async () => {
  const x = world({ www: a('matokeo', 2026, 'ftna', 'ftna.htm') + a('onlinesys', 2026, 'psle', 'psle.htm'), mat: a('onlinesys', 2026, 'csee') + a('onlinesys', 2026, 'dsee'), pages: { [CSEE]: SCHOOLS } });
  const c = await x.check();
  assert.deepEqual([c.ok, c.note, c.at, c.lease, c.ticket], [1, '', x.clock.t, 0, null]);
  assert.deepEqual((await x.found()).map((f) => [f.exam, f.address, f.schools, f.guess]), [['csee-2026', CSEE, 2, 0]]);
  assert.equal(x.necta().length, 3);
  for (let i = 1; i < 3; i++) assert.ok(x.necta()[i].at - x.necta()[i - 1].at >= 1000);
});
test('results on the site under a moved address are not new, and a dead address is tried on the other server', async () => {
  const x = world({ mat: a('matokeo', 2026, 'psle', 'psle.htm') + a('matokeo', 2026, 'csee'), pages: { [CSEE]: SCHOOLS } });
  await x.check();
  assert.deepEqual((await x.found()).map((f) => [f.exam, f.address]), [['csee-2026', CSEE]]);
  const y = world({ mat: a('matokeo', 2026, 'csee') });
  assert.deepEqual([(await y.check()).ok, (await y.found()).length], [1, 0]); // linked, but on neither server yet
});
test('a primary exam shows last year\'s number as a guess; an exam without a section is shown when its page is really there', async () => {
  const p = 'https://matokeo.necta.go.tz/results/2027/psle/psle.htm';
  const x = world({ www: a('matokeo', 2027, 'psle', 'psle.htm') + a('onlinesys', 2026, 'gatce'), pages: { [p]: '<a href="r1.htm">REGION</a>', 'https://onlinesys.necta.go.tz/results/2026/gatce/index.htm': '<p>GATCE</p>' } });
  await x.check();
  assert.deepEqual((await x.found()).map((f) => [f.exam, f.schools, f.guess]), [['gatce-2026', null, 0], ['psle-2027', 20000, 1]]);
  const y = world({ www: a('onlinesys', 2026, 'gatce') });
  assert.deepEqual([(await y.check()).ok, (await y.found()).length], [1, 0]);
});
test('NECTA silent, half silent, changed, and our own list missing: said, and nothing found is thrown away', async () => {
  const good = { mat: a('onlinesys', 2026, 'csee'), pages: { [CSEE]: SCHOOLS } };
  const cases = [[['https://www', 'https://mat', 'https://onl'], /did not answer/], [['https://www'], /Part of NECTA/], [['https://mayobebros.com'], /our own list/]];
  for (const [fail, note] of cases) {
    const x = world(good); await x.check();
    const f = x.deps.fetchImpl; x.deps.fetchImpl = async (u) => { if (fail.some((s) => String(u).startsWith(s))) throw new Error('no line'); return f(u); };
    x.clock.t += 60e3;
    const c = await x.check();
    assert.equal(c.ok, 0); assert.match(c.note, note);
    assert.equal((await x.found()).length, 1);
  }
  const x = world({ www: '<html>new design</html>', mat: '' });
  assert.match((await x.check()).note, /has changed/);
});
test('one check at a time; a ticket works once; a check that died frees its place', async () => {
  const x = world({ mat: a('onlinesys', 2025, 'csee') });
  const t = await askCheck(x.env, x.clock.t, 1);
  assert.equal(await askCheck(x.env, x.clock.t, 1), null);
  await assert.rejects(x.deps.check('00000000-0000-4000-8000-000000000000'), /404/);
  assert.equal(x.log.length, 0);
  await x.deps.check(t);
  await assert.rejects(x.deps.check(t), /404/);
  await askCheck(x.env, x.clock.t, 1);
  assert.ok(await askCheck(x.env, x.clock.t + LEASE_MS, 1));
});
test('no request beside a running download', async () => {
  const x = world({ mat: a('onlinesys', 2026, 'csee'), pages: { [CSEE]: SCHOOLS } });
  const id = await start(x), ask = () => askCheck(x.env, x.clock.t, 1), set = (o) => x.env.DB.prepare(`UPDATE necta_runs SET ${Object.keys(o).map((k) => `${k} = ?`).join(', ')}`).bind(...Object.values(o)).run();
  assert.equal(await ask(), null);
  await set({ state: 'paused', holder: 'w', beat: x.clock.t }); assert.equal(await ask(), null); // its last request may still be open
  x.clock.t += 66e3; assert.ok(await ask());
  // and the other way round: a run started while a check asks waits for its end
  await set({ state: 'downloading', holder: null, wake: 0 });
  assert.deepEqual([await claim(x.env, id, 'w2', x.clock.t), (await due(x.env, x.clock.t)).length], [null, 0]);
  await x.env.DB.prepare('UPDATE necta_check SET lease = 0').run();
  assert.equal((await due(x.env, x.clock.t)).length, 1); assert.ok(await claim(x.env, id, 'w2', x.clock.t));
  assert.equal(x.necta().length, 0);
});
test('a check keeps a second after the download\'s last request, and ends by itself when NECTA is slow', async () => {
  const x = world({ mat: ['csee', 'acsee', 'qt'].map((e) => a('onlinesys', 2027, e)).join('') }); x.slow = 6500;
  const id = await start(x); await x.env.DB.prepare("UPDATE necta_runs SET state = 'cancelled', active = NULL, holder = NULL, beat = ?").bind(x.clock.t - 100).run(); assert.ok(id);
  const from = x.clock.t, c = await x.check();
  assert.ok(x.necta()[0].at >= from + 900);
  assert.ok(x.clock.t - from <= 26e3, String(x.clock.t - from)); // the last request is cut off by its own time limit, which this clock does not know
  assert.deepEqual([c.ok, c.lease], [0, 0]); assert.match(c.note, /not complete/);
});
test('a check whose caller gave up is written down as not finished, also when it had begun', async () => {
  const x = world({ mat: a('onlinesys', 2025, 'csee') }), t = await askCheck(x.env, x.clock.t, 1);
  await x.env.DB.prepare("UPDATE necta_check SET ticket = ticket || '+'").run();
  await checkFailed(x.env, t, x.clock.t);
  assert.deepEqual([(await x.row()).ok, (await x.row()).lease], [0, 0]);
});
test('a redirect is a request of its own and stays within NECTA', async () => {
  const x = world({ mat: a('onlinesys', 2026, 'csee'), pages: { [CSEE]: SCHOOLS } });
  x.go = { 'https://www.necta.go.tz/': 'https://matokeo.necta.go.tz/' };
  assert.equal((await x.check()).ok, 1);
  for (let i = 1; i < x.necta().length; i++) assert.ok(x.necta()[i].at - x.necta()[i - 1].at >= 1000);
  x.go = { 'https://www.necta.go.tz/': 'https://example.com/' }; x.clock.t += 60e3;
  assert.equal((await x.check()).ok, 0); assert.ok(!x.log.some((l) => l.url.includes('example.com')));
});
test('many new exams at once: the ones not seen yet come first, ignored ones cost no request', async () => {
  const many = ['csee', 'acsee', 'ftna', 'psle', 'sfna', 'qt', 'dsee', 'dpee', 'gatce'], pages = Object.fromEntries(many.map((e) => [`https://onlinesys.necta.go.tz/results/2027/${e}/index.htm`, 'x']));
  const x = world({ mat: many.map((e) => a('onlinesys', 2027, e)).join(''), pages });
  await x.check(); assert.equal((await x.found()).length, 6);
  await x.env.DB.prepare('UPDATE necta_found SET ignored_at = 1').run(); x.clock.t += 60e3; const n = x.necta().length;
  await x.check(); assert.equal((await x.found()).length, 9); assert.equal(x.necta().length - n, 2 + 3);
});
test('the quiet check: every three hours, not when switched off or a run is active; it tells once and starts nothing', async () => {
  const x = world({ mat: a('onlinesys', 2026, 'csee'), pages: { [CSEE]: SCHOOLS } });
  await quietCheck(x.env, x.deps); await quietCheck(x.env, x.deps);
  assert.equal(x.necta().length, 3);
  await tellOwner(x.env, x.deps); await tellOwner(x.env, x.deps);
  assert.deepEqual(x.told, [{ kind: 'found', exam: 'csee-2026', note: '', at: (await x.found())[0].first_at }]);
  x.clock.t += EVERY_MS;
  await quietCheck(x.env, x.deps); await tellOwner(x.env, x.deps);
  assert.deepEqual([x.necta().length, x.told.length], [6, 1]);
  await x.env.DB.prepare('UPDATE necta_check SET auto = 0').run(); x.clock.t += EVERY_MS;
  await quietCheck(x.env, x.deps); assert.equal(x.necta().length, 6);
  await x.env.DB.prepare('UPDATE necta_check SET auto = 1').run(); await start(x);
  await quietCheck(x.env, x.deps); assert.equal(x.necta().length, 6);
  await x.env.DB.prepare("UPDATE necta_runs SET state = 'cancelled', active = NULL").run(); x.deps.tell = async () => { throw new Error('refused key'); }; let tries = 0; const t = x.deps.tell; x.deps.tell = (w) => { tries++; return t(w); };
  await x.env.DB.prepare('UPDATE necta_found SET told_at = NULL').run();
  for (let i = 0; i < 1440; i++) { x.clock.t += 60e3; await tellOwner(x.env, x.deps); }
  assert.ok(tries >= 5 && tries <= 13, `${tries} attempts in a day`);
  assert.equal((await x.env.DB.prepare('SELECT count(*) n FROM necta_runs').first()).n, 1); // only the one this test started
});
test('what the owner found with the button brings no email; ignored results stay ignored and silent', async () => {
  const x = world({ mat: a('onlinesys', 2026, 'csee'), pages: { [CSEE]: SCHOOLS } });
  await x.check(1); await tellOwner(x.env, x.deps);
  assert.equal(x.told.length, 0);
  await x.env.DB.prepare('UPDATE necta_found SET ignored_at = 5').run();
  await x.check(1);
  assert.equal((await x.found())[0].ignored_at, 5);
});
test('a stop and a ready preview are told once each, and again only for a new stop; a failed email is tried again', async () => {
  const x = world(), set = (s, n, at) => x.env.DB.prepare('UPDATE necta_runs SET state = ?, note = ?, updated_at = ?').bind(s, n, at).run();
  await start(x); await tellOwner(x.env, x.deps); assert.equal(x.told.length, 0);
  await set('needs attention', 'Why.', 1);
  const tell = x.deps.tell; x.deps.tell = async () => { throw new Error('mail'); };
  await tellOwner(x.env, x.deps); x.deps.tell = tell;
  await tellOwner(x.env, x.deps); assert.equal(x.told.length, 0); // it waits longer after each failure
  x.clock.t += 121e3; await tellOwner(x.env, x.deps); await tellOwner(x.env, x.deps);
  assert.deepEqual(x.told, [{ kind: 'needs attention', exam: 'csee-2031', note: 'Why.', at: 1 }]);
  await set('needs attention', 'Why.', 2); await tellOwner(x.env, x.deps);
  await set('ready to preview', '', 3); await tellOwner(x.env, x.deps); await tellOwner(x.env, x.deps);
  assert.deepEqual(x.told.map((t) => t.kind), ['needs attention', 'needs attention', 'ready to preview']);
});

const LABEL = { reads: 'dsee', name: 'Grade A Teachers Certificate Examination' };
const COLLEGES = '<A HREF="results/504.htm">504 KATOKE TEACHERS\' COLLEGE</A>\n<A HREF="results/506.htm">506 MARANGU TEACHERS\' COLLEGE</A>';
const GATCE = (y, h = 'onlinesys') => `https://${h}.necta.go.tz/results/${y}/gatce/index.htm`;
const WITH = [...LIVE, { id: 'gatce-2026', cat: 'gatce', year: 2026, total: 12, label: LABEL }];
test('the two years before an added exam are offered, those of every other exam are not', () => {
  assert.deepEqual(olderOnes(WITH), ['gatce-2025', 'gatce-2024']);
  assert.deepEqual(olderOnes([...WITH, { ...WITH.at(-1), id: 'gatce-2025', year: 2025 }]), ['gatce-2024']);
  assert.deepEqual(olderOnes([2027, 2026, 2025, 2024].map((year) => ({ id: `gatce-${year}`, cat: 'gatce', year, label: LABEL }))), []);
  assert.deepEqual(olderOnes(LIVE), []);
});
test('an earlier year of an added exam: found with its number of colleges and what it is read like, one request each, no email', async () => {
  const x = world({ www: a('onlinesys', 2026, 'gatce'), live: WITH, pages: { [GATCE(2025)]: COLLEGES, [GATCE(2024, 'matokeo')]: COLLEGES } });
  const c = await x.check(null);
  assert.deepEqual([c.ok, c.note], [1, '']);
  assert.deepEqual((await x.found()).map((f) => [f.exam, f.address, f.schools, f.reads, f.told_at !== null]), [['gatce-2024', GATCE(2024, 'matokeo'), 2, 'dsee', true], ['gatce-2025', GATCE(2025), 2, 'dsee', true]]);
  assert.equal(x.necta().length, 5); // two front pages, 2025, and 2024 on both servers
  await tellOwner(x.env, x.deps);
  assert.equal(x.told.length, 0);
});
test('an earlier year NECTA does not have any more is not offered, and one put aside costs no request', async () => {
  const x = world({ www: a('onlinesys', 2026, 'gatce'), live: WITH, pages: { [GATCE(2025)]: COLLEGES } });
  await x.check();
  assert.deepEqual((await x.found()).map((f) => f.exam), ['gatce-2025']);
  await x.env.DB.prepare("UPDATE necta_found SET ignored_at = 1 WHERE exam = 'gatce-2025'").run();
  const n = x.necta().length; await x.check();
  assert.ok(!x.necta().slice(n).some((l) => l.url === GATCE(2025)));
  assert.equal((await x.found()).length, 1);
});
