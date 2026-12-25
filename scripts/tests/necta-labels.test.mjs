// An exam the website has no label for, from NECTA's list to the live label page (scripts/lib/results-exams.mjs), offline. The owner's words are
// the only words that reach the website; everything about the exams the site knows stays as it is.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as X from '../lib/results-exams.mjs';
import { examDef } from '../lib/necta-exams.mjs';
import { labelFiles, siteFiles } from '../lib/results-checks.mjs';
import { pack } from '../lib/bundle.mjs';
import { likeWhat } from '../../necta-worker/src/check.js';
import { guardNecta } from '../../cms-worker/src/necta-commit.js';
import { publishRun, takeOffRun } from '../../necta-worker/src/state.js';
import { setup, EXAM, JOB, LIVE, POST } from '../../necta-publish/dev/world.mjs';
import { learn, readsLike } from '../../results-worker/src/exams.js';
import { EXAMS, LEVELS } from '../../results-worker/src/util.js';
import { handle, buildPage } from '../../results-worker/src/index.js';
import { resetMemory } from '../../results-worker/src/data.js';
import { PROFILES } from '../../js/results-app.js';
import { RESULTS_SLUG_RE } from '../../worker/src/newsletter.js';
import { resultsDigestEmail } from '../../worker/src/mail-templates.js';
import { eventKey } from '../../worker/src/stats.js';

const page = (f) => fs.readFileSync(new URL(`./fixtures/diploma/${f}`, import.meta.url), 'utf8');
// the website's own file as it was before its first added label (GATCE went live on 2026-12-25)
const CATS = (() => { const o = JSON.parse(fs.readFileSync(new URL('../../content/categories.json', import.meta.url), 'utf8')), r = X.resultsLabel(o); r.sections = r.sections.filter((s) => s.slug !== 'gatce'); return JSON.stringify(o, null, 2) + '\n'; })();
const GATCE = { cat: 'gatce', reads: 'dsee', ...X.suggestLabel('gatce', 'dsee') };
const INDEX = 'https://onlinesys.necta.go.tz/results/2031/gatce/index.htm';
const b64 = (s) => Buffer.from(s).toString('base64');

test('the words: what the form begins with is good; markup, line breaks and wrong lengths are refused', () => {
  for (const c of ['gatce', 'gatscce']) assert.ok(X.okLabel({ cat: c, reads: 'dsee', ...X.suggestLabel(c, 'dsee') }));
  assert.equal(X.suggestLabel('zzz', 'csee').name, ''); assert.ok(X.okAbout(X.suggestLabel('zzz', 'csee').about));
  for (const name of ['', 'short', 'x'.repeat(91), 'Grade <b>A</b> Exam', 'Grade A "Exam"', 'Grade A\nExam', ' Grade A Exam', 'Grade A  Exam', '${a} Grade Exam', 5, null]) assert.equal(X.okName(name), false, String(name));
  for (const about of ['', 'too short', `${'word '.repeat(40)}end`, `${GATCE.about}<script>`, `${GATCE.about}\n`]) assert.equal(X.okAbout(about), false, about);
  for (const bad of [{ cat: 'guides' }, { cat: '../x' }, { reads: 'psle' }, { reads: 'constructor' }, { name: '' }]) assert.throws(() => X.okLabel({ ...GATCE, ...bad }));
});
test('the label joins the others before the guides, once, and nothing else in the file changes', () => {
  const next = X.addSection(CATS, GATCE), slugs = (t) => X.resultsLabel(JSON.parse(t)).sections.map((s) => s.slug);
  if (!slugs(CATS).includes('gatce')) assert.deepEqual(slugs(next), [...slugs(CATS).slice(0, -1), 'gatce', 'guides']);
  assert.equal(X.addSection(next, { ...GATCE, about: `${GATCE.about} Changed later` }), next); // words the owner changed on the website since then stay
  assert.ok(X.onlySection(CATS, next, GATCE));
  assert.ok(!X.onlySection(CATS, next.replace('Study Tips', 'Study tips'), GATCE)); assert.ok(!X.onlySection(CATS, next, { ...GATCE, about: `${GATCE.about} Other` }) || slugs(CATS).includes('gatce'));
  const one = X.addExam('{}\n', GATCE);
  assert.deepEqual(JSON.parse(one), { gatce: { reads: 'dsee', name: GATCE.name } }); assert.equal(X.addExam(one, GATCE), one);
  assert.throws(() => X.addSection('[]', GATCE));
});
test('an added exam is read like a known one, and only when it is said; a known exam is never read like another', () => {
  assert.throws(() => examDef('gatce-2031', INDEX), /not supported/); assert.throws(() => examDef('gatce-2031', INDEX, 'psle')); assert.throws(() => examDef('gatce-2031', INDEX.replace('necta.go.tz', 'evil.com'), 'dsee'));
  for (const c of ['dte', 'qt']) assert.throws(() => examDef(`${c}-2031`, INDEX.replace('gatce', c), 'dsee'), /not supported/); // on the website already, in an older layout only
  const d = examDef('gatce-2031', INDEX, 'dsee');
  assert.deepEqual([d.cat, d.as, d.family, d.kind, d.category], ['gatce', 'dsee', 'diploma', 'secondary', 'GATCE']);
  const c = examDef('csee-2031', INDEX.replace('gatce', 'csee'), 'dsee'); assert.deepEqual([c.as, c.family], ['csee', examDef('csee-2025').family]);
});
test('the check finds out what an unknown exam is like from its list and at most two pages', async () => {
  const ask = async (index, pages) => { let n = 0; const r = await likeWhat('gatce-2031', INDEX, index, async (u) => { n++; assert.match(u, /^https:\/\/onlinesys\.necta\.go\.tz\/results\/2031\/gatce\/results\/\w+\.htm$/); return pages; }); return [r.reads, n]; };
  assert.deepEqual(await ask(page('dsee2025_index.htm'), page('dsee2025_501.htm')), ['dsee', 1]);
  const only506 = page('dpee2026_index.htm').replace(/<a [^>]*results\/(?!506)\d+\.htm[^>]*>[^<]*(<\/a>)?/gi, '');
  assert.deepEqual(await ask(only506, page('dpee2026_506.htm')), ['dpee', 1]);
  assert.equal((await ask(page('dpee2026_index.htm'), page('dpee2026_506.htm')))[0], '', 'a page of another school proves nothing');
  const none = await ask(page('dsee2025_index.htm'), '<html><p>something new</p></html>'); assert.equal(none[0], ''); assert.ok(none[1] <= 2);
  assert.deepEqual(await ask('<a href="reg_01.htm">ARUSHA</a>', ''), ['', 0]); // by region, or a list nobody can read
});

test('the results pages learn an exam from the live list; exams the program knows are never changed by it', async () => {
  const known = JSON.stringify([EXAMS.csee, LEVELS.csee]);
  assert.equal(learn('csee', { reads: 'dsee', name: 'Something else here' }), false); assert.equal(learn('constructor', { reads: 'dsee', name: 'Something else here' }), false);
  for (const bad of [null, {}, { reads: 'x', name: GATCE.name }, { reads: 'dsee', name: '<b>' }]) assert.equal(learn('zzz', bad), false);
  assert.equal(JSON.stringify([EXAMS.csee, LEVELS.csee]), known); assert.equal(readsLike('csee'), ''); assert.equal(EXAMS.zzz, undefined);
  const list = { v: 1, exams: [{ id: 'yatce-2031', cat: 'yatce', year: 2031, kind: 'secondary', total: 1, online: 1, key: 'k1', thin: '', label: { reads: 'dsee', name: GATCE.name } }] };
  let asked = 0;
  const env = { ORIGIN: 'https://mayobebros.com', RESULTS: { get: async (k) => { if (k === 'registry.json') { asked++; return { text: async () => JSON.stringify(list), httpEtag: '"x"' }; } return k === 'yatce-2031/meta.json' ? { text: async () => '{"m":1}', httpEtag: '"y"' } : null; }, head: async () => null } };
  const get = (p) => handle(new Request(`https://mayobebros.com${p}`), env, { waitUntil() {} }).then((r) => r.status);
  resetMemory();
  assert.equal(await get('/results/nosuch/'), 404); assert.equal(EXAMS.yatce.name, GATCE.name); assert.equal(PROFILES.yatce, PROFILES.dsee); assert.match(JSON.stringify(LEVELS.yatce), /YATCE/);
  for (let i = 0; i < 20; i++) await get(`/results/made-up-${i}/`);
  assert.equal(asked, 1, 'made-up addresses do not read the list again and again');
  assert.equal(await get('/results/data/yatce-2031/meta.json'), 200); assert.equal(await get('/results/data/../x-2031/meta.json'), 404);
  assert.equal(await buildPage(env, '/results/nosuch/s0101/2031/'), null);
  resetMemory();
});

test('the closed list grows by the label\'s own four files, and only for a run that adds it', () => {
  const four = labelFiles('gatce');
  assert.deepEqual(four, ['content/categories.json', 'content/results-exams.json', 'assets/img/heroes/results-gatce.webp', 'assets/share/label-educational-results-gatce.jpg']);
  assert.deepEqual(siteFiles('gatce-2031', four).send, []); assert.deepEqual(siteFiles('gatce-2031', four, true).left, []);
  assert.deepEqual(siteFiles('gatce-2031', ['assets/img/heroes/results-csee.webp', 'js/site.js', 'content/portals.json'], true).send, []);
});
test('the morning email and the counts take an added exam, also one with a long short name', () => {
  for (const [cat, year] of [['gatce', 2026], ['gatscce', 2027]]) {
    const slug = `necta-${cat}-results-${year}`, url = `https://mayobebros.com/post/educational/results/${slug}/`;
    assert.deepEqual(RESULTS_SLUG_RE.exec(slug).slice(1), [cat, String(year)]);
    const mail = resultsDigestEmail({ posts: [{ exam: cat, year, url }], unsubscribeUrl: 'https://mayobebros.com/x/' }, { origin: 'https://mayobebros.com' });
    assert.ok(mail.html.includes(url) && mail.text.includes(`${cat.toUpperCase()}\n${year}: ${url}`));
    assert.equal(eventKey('results_cand', `${cat}-${year}`), `${cat}-${year}`);
  }
});
// The publisher's world publishes csee-2031; here the website has never heard of that exam, and its label comes with it.
const OURS = { cat: 'csee', reads: 'dsee', name: 'The owner\'s own name of the exam', about: 'The words the owner wrote for this label, and no others at all.' };
const NOCSEE = (() => { const o = JSON.parse(CATS), r = X.resultsLabel(o); r.sections = r.sections.filter((s) => s.slug !== 'csee'); return `${JSON.stringify(o, null, 2)}\n`; })();
async function labelled({ label = OURS, twist = {} } = {}) {
  const x = await setup(), job = crypto.randomUUID(), old = `runs/1/out/${JOB}`, at = `runs/1/out/${job}`, main = x.main(), utf8 = (s) => new TextEncoder().encode(s);
  main.set('content/categories.json', NOCSEE); main.set('content/results-exams.json', '{}\n');
  const evil = { ...OURS, name: 'Words from the prepared file', about: 'These words were put into the prepared file by somebody who is not the owner.' };
  const more = { 'content/categories.json': utf8(X.addSection(NOCSEE, evil)), 'content/results-exams.json': utf8(X.addExam('{}\n', evil)), 'assets/img/heroes/results-csee.webp': utf8('RIFF1234WEBPhero'), 'assets/share/label-educational-results-csee.jpg': new Uint8Array([0xff, 0xd8, 9]), ...twist };
  const cards = { note: 'x', cards: { site: { hash: 'DIFFERENT' }, 'label-educational-results-csee': { hash: 'l' }, 'post-necta-csee-results-2031': { hash: 'n' } } };
  const { unpack } = await import('../lib/bundle.mjs'), had = unpack(new Uint8Array(await (await x.env.WORK.get(`${old}/files-0.bin`)).arrayBuffer())).filter((f) => f.name !== '.share-cards.json');
  const files = [...had, { name: '.share-cards.json', data: utf8(JSON.stringify(cards)) }, ...Object.entries(more).map(([name, data]) => ({ name, data }))];
  await x.env.WORK.put(`${at}/files-0.bin`, pack(files));
  for (const n of ['packed-0', 'packed-1', 'pages-0', 'pages-1', 'older-0', 'preview-0']) await x.env.WORK.put(`${at}/${n}.bin`, new Uint8Array(await (await x.env.WORK.get(`${old}/${n}.bin`)).arrayBuffer()));
  const r = JSON.parse(await (await x.env.WORK.get(`${old}/result.json`)).text()); await x.env.WORK.put(`${at}/result.json`, JSON.stringify({ ...r, files: files.map((f) => f.name) }));
  const list = { v: 1, exams: [...LIVE, EXAM].map((id) => ({ id, cat: id.split('-')[0], year: Number(id.split('-')[1]), key: `k${id}`, total: 3 })) }; Object.assign(list.exams.at(-1), { cat: 'psle', label: { reads: 'csee', name: evil.name } });
  await x.env.WORK.put(`${at}/preview-0.bin`, pack([{ name: 'post.html', data: utf8('x') }, { name: 'registry.json', data: utf8(JSON.stringify(list)) }]));
  await x.env.DB.prepare("UPDATE necta_runs SET reads = 'dsee', result = ?").bind(job).run(); x.press = () => publishRun(x.env, 1, job, null, x.clock.t); // the bundles' index is remembered by the job's number
  if (label) await x.env.DB.prepare('INSERT INTO necta_labels (exam, reads, name, about, updated_at) VALUES (?, ?, ?, ?, 1)').bind(label.cat, label.reads, label.name, label.about).run();
  const { fetchImpl } = x.deps;
  x.deps.fetchImpl = async (u, i) => (u.includes(X.labelPage('csee')) ? new Response(x.noLabelPage ? 'empty' : '<a href="/post/educational/results/necta-csee-results-2031/">') : fetchImpl(u, i));
  return x;
}
test('Publish adds the label in the same commit, in the owner\'s words, never in those of the prepared file', async () => {
  const x = await labelled(), before = new Map(x.main());
  await x.press(); await x.drive();
  assert.equal((await x.run()).state, 'live'); assert.equal(x.github.commits.length, 1);
  let main = x.main(); const changed = [...main].filter(([k, v]) => k !== 'build.json' && before.get(k) !== v).map(([k]) => k);
  assert.equal(main.get('content/categories.json'), X.addSection(NOCSEE, OURS)); assert.deepEqual(JSON.parse(main.get('content/results-exams.json')), { csee: { reads: 'dsee', name: OURS.name } });
  assert.doesNotMatch([...main.values()].join(''), /prepared file/);
  const listed = JSON.parse((await x.live())['registry.json']).exams.find((e) => e.id === EXAM);
  assert.deepEqual([listed.cat, listed.label], ['csee', { reads: 'dsee', name: OURS.name }]);
  for (const f of labelFiles('csee')) assert.ok(changed.includes(f), f);
  assert.deepEqual(siteFiles(EXAM, changed, true).left, []);
  assert.deepEqual(Object.keys(JSON.parse(main.get('.share-cards.json')).cards).sort(), ['label-educational-results-csee', 'post-necta-csee-results-2031', 'site']);
  assert.equal(JSON.parse(main.get('.share-cards.json')).cards.site.hash, 'a'); assert.match(main.get('docs/image-sources.md'), /results-csee\.webp/);
  // taken off: the post is a draft and the label stays for the next time (the website does not show a label without posts)
  assert.ok(await takeOffRun(x.env, 1, null, x.clock.t)); await x.drive(); main = x.main();
  assert.equal((await x.run()).state, 'taken off'); assert.match(main.get(POST), /draft: true/); assert.equal(main.get('content/categories.json'), X.addSection(NOCSEE, OURS));
});
test('a label that is on the website already is left as it is', async () => {
  const x = await labelled(), theirs = X.addSection(NOCSEE, { ...OURS, about: 'Words that were changed on the website after the preparation was made.' });
  x.main().set('content/categories.json', theirs);
  await x.press(); await x.drive();
  assert.equal((await x.run()).state, 'live'); assert.equal(x.main().get('content/categories.json'), theirs);
});
test('label files without the owner\'s label, a wrong picture and an empty label page stop before "live"', async () => {
  for (const [o, sent] of [[{ label: null }, 0], [{ twist: { 'assets/img/heroes/results-csee.webp': new TextEncoder().encode('<svg onload=x>') } }, 0], [{ twist: { 'js/site.js': new Uint8Array([1]) } }, 0]]) {
    const x = await labelled(o); await x.press(); await x.drive();
    assert.equal((await x.run()).state, 'needs attention'); assert.equal(x.github.commits.length, sent);
  }
  const x = await labelled(); x.noLabelPage = true; await x.press(); await x.drive();
  const r = await x.run(); assert.equal(r.state, 'needs attention'); assert.match(r.note, /CSEE label is not right/);
});
test('the last look at the shared files: only this one label, exactly', () => {
  const before = { 'content/categories.json': NOCSEE, 'content/results-exams.json': '{}\n' }, good = X.addSection(NOCSEE, OURS);
  const look = (path, text, label = OURS) => guardNecta(EXAM, [{ path, contents: b64(text) }], before, label), no = (...a) => assert.throws(() => look(...a), /blocked/);
  look('content/categories.json', good); look('content/results-exams.json', X.addExam('{}\n', OURS));
  no('content/categories.json', good, null); no('content/categories.json', good.replace('results-csee.webp', '../../x.webp')); no('content/categories.json', good.replace(OURS.about, 'x')); no('content/categories.json', X.addSection(good, GATCE));
  no('content/results-exams.json', '{"csee":{"reads":"dsee","name":"x"}}'); no('content/results-exams.json', X.addExam(X.addExam('{}\n', OURS), GATCE)); no('assets/img/heroes/results-dsee.webp', 'RIFF1234WEBP');
});
