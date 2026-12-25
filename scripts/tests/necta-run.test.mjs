// The one-exam run (scripts/necta-run.mjs) and its parts, offline: an exam found at a new address, a move between NECTA's servers in the middle
// of a download, the second reader, the layouts, the checks, the exam list that may never lose an exam, and the closed list of files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { examDef } from '../lib/necta-exams.mjs';
import { runImport, parseArgs } from '../necta-import.mjs';
import { readRaw, comparePupils, layoutOf, layoutReport } from '../lib/results-recheck.mjs';
import { RateLimiter } from '../lib/necta-fetch.mjs';
import { mergeRegistry, lostExams } from '../lib/results-registry.mjs';
import { checkCounts, checkDownload, checkColumns, checkPrivacy, checkPass, siteFiles, pickCover, onlyNew } from '../lib/results-checks.mjs';

import { execFileSync } from 'node:child_process';
import http from 'node:http';
import zlib from 'node:zlib';
import { checkSite, checkFonts, postDate, prepare } from '../necta-run.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'necta-run-'));
const row = (cells) => `<TR>${cells.map((c) => `<TD><FONT FACE="Arial"><P>${c}</FONT></TD>`).join('')}</TR>`;
const HEAD = ['CNO', 'SEX', 'AGGT', 'DIV', 'DETAILED SUBJECTS'];
const PUPILS = [['0001', 'F', '21', 'II', "CIV - 'C' B/MATH - 'F'"], ['0002', 'M', '-', 'ABS', "CIV - 'X' B/MATH - 'X'"]];
const page = (code, pupils = PUPILS, head = HEAD) => `<HTML><H3>${code} SOME SECONDARY SCHOOL</H3><TABLE>${row(['SEX', 'I', 'II', 'III', 'IV', '0'])}${row(['F', '0', '1', '0', '0', '0'])}${row(['T', '0', '1', '0', '0', '0'])}</TABLE>
<TABLE>${row(head)}${pupils.map((p) => row([`${code}/${p[0]}`, ...p.slice(1)])).join('')}</TABLE></HTML>`;
const BLANK = `<HTML><H3>S0003 EMPTY SCHOOL</H3><TABLE>${row(HEAD)}</TABLE></HTML>`;
const rec = (code) => ({ code, candidates: PUPILS.map((p) => ({ cno: `${code}/${p[0]}`, sex: p[1], aggt: p[2], div: p[3], subjects: [['CIV', p[4][7]], ['B/MATH', p[4].at(-2)]] })) });

// ---- addresses ----
test('a new exam-year is known by the address the check found; anything but a NECTA results address is refused', () => {
  const d = examDef('csee-2031', 'https://matokeo.necta.go.tz/results/2031/csee/index.htm');
  assert.equal(d.host, 'matokeo.necta.go.tz');
  assert.equal(d.baseDir, 'https://matokeo.necta.go.tz/results/2031/csee/');
  assert.equal(d.year, 2031);
  assert.equal(d.source, 'necta');
  assert.equal(d.legacy, false);
  assert.throws(() => examDef('csee-2031'), /Unknown exam/);
  for (const bad of ['http://matokeo.necta.go.tz/results/2031/csee/index.htm', 'https://evil.example/results/2031/csee/index.htm', 'https://matokeo.necta.go.tz/results/2030/csee/index.htm',
    'https://matokeo.necta.go.tz/results/2031/acsee/index.htm', 'https://matokeo.necta.go.tz/results/2031/csee/../x.htm', 'https://matokeo.necta.go.tz/results/2031/csee/index.htm?x=1', 'https://maktaba.tetea.org/results/2031/csee/index.htm', 'nonsense']) {
    assert.throws(() => examDef('csee-2031', bad), /address/, bad);
  }
  assert.throws(() => examDef('gatce-2031', 'https://matokeo.necta.go.tz/results/2031/gatce/index.htm'), /not supported/);
  assert.equal(examDef('ftna-2026', 'https://onlinesys.necta.go.tz/results/2026/ftna/ftna.htm').host, 'onlinesys.necta.go.tz');
  assert.equal(examDef('ftna-2026').host, 'matokeo.necta.go.tz');
  assert.equal(parseArgs(['--exam', 'csee-2031', '--index', 'https://matokeo.necta.go.tz/results/2031/csee/index.htm']).index, 'https://matokeo.necta.go.tz/results/2031/csee/index.htm');
});

function standIn({ moveAfter = Infinity, hosts = ['matokeo.necta.go.tz', 'onlinesys.necta.go.tz'] } = {}) {
  const asked = [];
  const files = { 'index.htm': '<A HREF="results/s0001.htm">S0001 ONE</A><A HREF="results/s0002.htm">S0002 TWO</A><A HREF="results/s0003.htm">S0003 EMPTY</A>', 's0001.htm': page('S0001'), 's0002.htm': page('S0002'), 's0003.htm': BLANK };
  return { asked, fetchImpl: async (u) => {
    const url = new URL(String(u));
    const home = asked.length >= moveAfter ? hosts[1] : hosts[0];
    asked.push(url.href);
    const body = url.hostname === home ? files[url.pathname.split('/').pop()] : undefined;
    return body === undefined ? new Response('no', { status: 404 }) : new Response(body);
  } };
}
const opts = (work, s) => ({ exam: 'csee-2031', index: 'https://matokeo.necta.go.tz/results/2031/csee/index.htm', workDir: work, legacyDir: null, workers: 1, delay: 0, backoffMs: 0, sleep: async () => {}, log() {}, fetchImpl: s.fetchImpl });

test('NECTA moves the exam to its other server in the middle of a download: nothing is lost and no page is asked for twice at its new home', async () => {
  const work = tmp();
  const s = standIn({ moveAfter: 2 });
  const r = await runImport(opts(work, s));
  assert.equal(r.done, 2);
  assert.equal(r.total, 3);
  assert.equal(r.movedTo, 'onlinesys.necta.go.tz');
  assert.equal(new Set(s.asked).size, s.asked.length);
  assert.equal(s.asked.filter((u) => u.includes('matokeo')).length, 3); // the index, one school, and the one that told us it had moved
  const again = standIn({ moveAfter: 0 });
  await runImport({ ...opts(work, again), reparse: true });
  assert.equal(again.asked.length, 0); // everything came from the saved pages
});
test('only the list can be read: the number of schools, and nothing else is asked for', async () => {
  const s = standIn();
  const r = await runImport({ ...opts(tmp(), s), indexOnly: true });
  assert.deepEqual([r.total, s.asked.length], [3, 1]);
});

// ---- the second reader and the layouts ----
test('the second reader finds no difference in a true copy and finds every kind of change', () => {
  assert.deepEqual(comparePupils(readRaw(page('S0001'), 'S0001'), rec('S0001').candidates), { pupils: 2, wrong: 0, why: '' });
  const broken = [(c) => { c[0].subjects[0][1] = 'D'; }, (c) => { c[0].div = 'III'; }, (c) => { c[1].sex = 'F'; }, (c) => { c[0].aggt = '22'; }, (c) => c.pop(), (c) => { c[1].cno = 'S0001/0003'; }, (c) => c.push({ ...c[0], cno: 'S0001/0009' })];
  for (const change of broken) {
    const c = structuredClone(rec('S0001').candidates);
    change(c);
    const got = comparePupils(readRaw(page('S0001'), 'S0001'), c);
    assert.ok(got.wrong > 0, String(change));
    assert.ok(!/\d{4}/.test(got.why), 'no candidate number in the reason');
  }
});
test('a note on the page (ABSENT, REFERRED with grades) must be in the file too', () => {
  const p = page('S0001', [['0001', 'F', '*W', '*W', 'Results Withheld, Fee']]);
  const c = { cno: 'S0001/0001', sex: 'F', aggt: '*W', div: '*W', subjects: [] };
  assert.equal(comparePupils(readRaw(p, 'S0001'), [{ ...c, note: 'Results Withheld, Fee' }]).wrong, 0);
  assert.equal(comparePupils(readRaw(p, 'S0001'), [c]).wrong, 1);
});
test('PREM numbers and names on a raw page are seen by the second reader but never compared or reported', () => {
  const p = page('S0001', [['0001', '20261234567', 'ASHA JUMA', 'F', '21', 'II', "CIV - 'C'"]], ['CNO', 'PREM NO', 'CANDIDATE NAME', 'SEX', 'AGGT', 'DIV', 'DETAILED SUBJECTS']);
  const raw = readRaw(p, 'S0001');
  assert.deepEqual(raw.secret, ['20261234567', 'ASHA JUMA']);
  assert.ok(!JSON.stringify(raw.pupils).includes('ASHA'));
  assert.equal(comparePupils(raw, [{ cno: 'S0001/0001', sex: 'F', aggt: '21', div: 'II', subjects: [['CIV', 'C']] }]).wrong, 0);
});
test('known layouts pass, a blank page is blank, and a changed page is unknown', () => {
  assert.equal(layoutOf('csee', page('S0001'), 'S0001'), 'known');
  assert.equal(layoutOf('csee', BLANK, 'S0003'), 'blank');
  assert.equal(layoutOf('csee', page('S0001', PUPILS, ['CNO', 'GENDER', 'AGGT', 'DIV', 'DETAILED SUBJECTS']), 'S0001'), 'unknown');
  assert.equal(layoutOf('csee', page('S0001').replace('<TD>', '<!-- <TD>x</TD> --><TD>'), 'S0001'), 'unknown'); // hidden cells: only known for FTNA
  assert.equal(layoutOf('csee', '<div class="row">S0001/0001 F 21</div>', 'S0001'), 'unknown');
  assert.equal(layoutOf('csee', '<div class="card">Index number S0001-0001</div>', 'S0001'), 'unknown');
});
test('the report for a developer shows the structure and no pupil data', () => {
  const p = page('S0001', [['0001', '20261234567', 'ASHA JUMA', 'F', '21', 'II', "CIV - 'C'"]], ['CNO', 'PREM NO', 'JINA LA MTAHINIWA', 'SEX', 'POINTS', 'DIV', 'SUBJECTS']);
  const others = ['NEEMA PETER', 'JOHN ALLY'].map((x) => p.replace('ASHA JUMA', x));
  const bare = (x) => `<TABLE>${row(['Jina', x, 'F'])}</TABLE>`;
  assert.ok(!/ASHA|NEEMA|JOHN/.test(layoutReport('csee', [bare('ASHA JUMA'), bare('NEEMA PETER'), bare('JOHN ALLY')])));
  assert.ok(!/ASHA/.test(layoutReport('csee', [bare('ASHA JUMA')])));
  const r = layoutReport('csee', [p, ...others]);
  assert.match(r, /JINA LA MTAHINIWA/);
  assert.match(r, /POINTS/);
  for (const no of ['ASHA', '20261234567', 'S0001', "'C'", 'SOME SECONDARY']) assert.ok(!r.includes(no), no);
});

// ---- the exam list ----
const ex = (id, key = 'k') => ({ id, cat: id.split('-')[0], year: Number(id.split('-')[1]), key, total: 1, online: 1, thin: '' });
test('the exam list gains the new exam and can never lose one', () => {
  const live = { v: 1, exams: [ex('csee-2024'), ex('sfna-2024')] };
  const next = mergeRegistry(live, ex('csee-2025'));
  assert.deepEqual(next.exams.map((e) => e.id), ['csee-2024', 'csee-2025', 'sfna-2024']);
  assert.equal(live.exams.length, 2);
  assert.deepEqual(mergeRegistry(live, ex('csee-2024', 'new')).exams.map((e) => e.key), ['new', 'k']);
  for (const bad of [null, {}, { v: 1, exams: [] }, { v: 2, exams: [ex('a-2024')] }]) assert.throws(() => mergeRegistry(bad, ex('csee-2025')), /exam list/);
  assert.throws(() => mergeRegistry(live, { id: 'x' }), /exam list/);
  assert.deepEqual(lostExams(live, { v: 1, exams: [ex('csee-2024')] }), ['sfna-2024']);
  assert.deepEqual(lostExams(live, next), []);
});

// ---- the checks ----
const T = Date.parse('2026-12-25T10:00:00Z');
test('the number of schools: within 15% of last year, the same on two looks 10 minutes apart', () => {
  const looks = [{ at: T, total: 100 }, { at: T + 600e3, total: 100 }];
  assert.equal(checkCounts({ looks, total: 100, last: { year: 2025, total: 110 } }).ok, true);
  assert.equal(checkCounts({ looks, total: 100, last: { year: 2025, total: 130 } }).ok, false);
  assert.equal(checkCounts({ looks, total: 100, last: null }).ok, true);
  assert.equal(checkCounts({ looks: [looks[0], { at: T + 599e3, total: 100 }], total: 100, last: null }).ok, false);
  assert.equal(checkCounts({ looks: [looks[0], { at: T + 900e3, total: 140 }], total: 140, last: null }).ok, false);
  assert.equal(checkCounts({ looks: [], total: 100, last: null }).ok, false);
  assert.equal(checkCounts({ looks, total: 99, last: null }).ok, false);
});
test('downloads: 97%, and every missing school explained', () => {
  assert.equal(checkDownload({ total: 100, done: 98, missing: [{ why: 'blank' }, { why: 'not found' }] }).ok, true);
  assert.equal(checkDownload({ total: 100, done: 98, missing: [{ why: 'blank' }, { why: 'network' }] }).ok, false);
  assert.equal(checkDownload({ total: 100, done: 98, missing: [{ why: 'blank' }] }).ok, false);
  assert.equal(checkDownload({ total: 100, done: 96, missing: Array(4).fill({ why: 'blank' }) }).ok, false);
  assert.equal(checkDownload({ total: 100, done: 99, missing: [{ why: 'unknown layout' }] }).ok, false);
});
test('a division that was common last year and is now zero stops the run; one that was always zero or rare does not', () => {
  const now = (columns, subjects = { CIV: 4 }, listed = { CIV: 5 }) => ({ columns, subjects, listed });
  const last = { columns: { I: 500, II: 500, 0: 0, FAIL: 1 } };
  assert.deepEqual([checkColumns(now({ I: 900, II: 100 }), last)].map((c) => [c.ok, c.warn]), [[true, false]]);
  assert.match(checkColumns(now({ I: 1000, II: 0 }), last).text, /not last year: II\./);
  assert.equal(checkColumns(now({ I: 1000, II: 0 }), last).ok, false);
  assert.equal(checkColumns(now({ I: 900, II: 100, 0: 0, FAIL: 0 }), last).ok, true); // Form Two: division 0 is called REFERRED
  assert.deepEqual([checkColumns(now({ I: 3, II: 0 }), null)].map((c) => [c.ok, c.warn]), [[true, true]]);
  assert.match(checkColumns(now({ I: 900, II: 100 }, { CIV: 4, HIST: 0 }, { CIV: 5, HIST: 20 }), last).text, /HIST/);
  assert.equal(checkColumns(now({ I: 900, II: 100 }, { CIV: 4, HIST: 0 }, { CIV: 5, HIST: 3 }), last).ok, true); // three pupils, all absent
  assert.equal(checkColumns(now({ I: 0 }, {}, {}), last).ok, false);
});
test('the pass rate is shown beside last year, and a big change is a warning, not a stop', () => {
  assert.deepEqual([checkPass({ now: 0.90, last: 0.88, year: 2025 })].map((c) => [c.ok, c.warn]), [[true, false]]);
  assert.deepEqual([checkPass({ now: 0.60, last: 0.88, year: 2025 })].map((c) => [c.ok, c.warn]), [[true, true]]);
  assert.equal(checkPass({ now: null, last: 0.88, year: 2025 }).ok, false);
});
test('privacy: a name, a PREM number or a candidate number in the wrong place stops the run and is not repeated in the reason', () => {
  const secret = ['20261234567', 'ASHA JUMA'];
  assert.equal(checkPrivacy({ files: [['s0001.txt', 'a;b', secret]], pages: [['p', '<p>94% of 112 passed</p>']] }).ok, true);
  assert.equal(checkPrivacy({ files: [], pages: [], schools: 1 }).ok, false);
  assert.equal(checkPrivacy({ files: [], pages: [['s0001', '<p>ASHA JUMA</p>', secret]], schools: 1 }).ok, false);
  assert.equal(checkPrivacy({ files: [], pages: [['s0001', '<p>94%</p>', secret], ['', 'sitemap']], schools: 1 }).ok, true);
  const fine = '<a href=\\"/results/ftna/s0101/2025/\\">2025</a><input placeholder=\\"e.g. P0134/9999\\">';
  assert.equal(checkPrivacy({ files: [], pages: [['p', fine]] }).ok, true);
  for (const more of ['s0101/2025', '/results/ftna/s0101/0012/', 'e.g. P0134/9999', 'S0102/0001', 'placeholder="e.g. P0134/0012"']) assert.equal(checkPrivacy({ files: [], pages: [['p', fine + more]] }).ok, false, more);
  for (const bad of [{ files: [['x.txt', 'ASHA JUMA', secret]], pages: [] }, { files: [['x.txt', '20261234567', secret]], pages: [] }, { files: [], pages: [['p', 'S0001/0001']] }, { files: [], pages: [['p', 'PS0101001-0001']] }]) {
    const c = checkPrivacy(bad);
    assert.equal(c.ok, false);
    assert.ok(!/ASHA|2026123|0001/.test(c.text));
  }
});

// ---- the post's files ----
test('only the files of this exam may be sent; a picture made for another post is left out', () => {
  const r = siteFiles('ftna-2026', ['content/posts/necta-ftna-results-2026.md', 'assets/posts/necta-ftna-results-2026.webp', 'assets/share/post-necta-ftna-results-2026.jpg', 'assets/email/post-necta-ftna-results-2026.jpg',
    'assets/email/thumb-necta-ftna-results-2026.jpg', '.share-cards.json', '.email-images.json', 'content/results-manifest.json', 'site.config.json', 'docs/image-sources.md', 'assets/share/post-another.jpg', 'scripts/build.mjs', '../x']);
  assert.equal(r.send.length, 10);
  assert.deepEqual(r.left, ['assets/share/post-another.jpg', 'scripts/build.mjs', '../x']);
});
test('a shared list gains only the entries of this exam', () => {
  const before = '{\n "a": {\n  "n": 1\n },\n "z": {\n  "n": 9\n }\n}\n';
  const after = JSON.stringify({ a: { n: 2 }, mine: { n: 5 }, other: { n: 3 }, z: { n: 9 } }, null, 1) + '\n';
  assert.deepEqual(JSON.parse(onlyNew(before, after, ['mine'])), { a: { n: 1 }, mine: { n: 5 }, z: { n: 9 } });
  assert.match(onlyNew(before, after, ['mine']), /^\{\n "a": \{\n {2}"n": 1/);
  assert.throws(() => onlyNew(before, after, ['missing']), /missing/);
  const nested = JSON.parse(onlyNew('{"version":1,"images":{"a":1}}', '{"version":2,"images":{"a":2,"b":3,"c":4}}', ['b'], 'images'));
  assert.deepEqual(nested, { version: 1, images: { a: 1, b: 3 } });
});
test('the cover uses a palette and layout this exam has not used, never those of the year before', () => {
  const doc = '| csee 2024 | luxe gala | teal-pearl (x) |\n| csee 2025 | luxe salon | onyx-copper (x) |\n| ftna 2026 | luxe masthead | ink-platinum (x) |';
  const got = pickCover('csee', 2026, doc, ['onyx-copper', 'teal-pearl', 'ink-platinum'], ['salon', 'gala', 'masthead']);
  assert.deepEqual(got, { palette: 'ink-platinum', layout: 'masthead' });
  assert.notDeepEqual(pickCover('csee', 2026, doc, ['onyx-copper', 'teal-pearl', 'ink-platinum'], ['salon', 'gala', 'masthead'], 1), got); // "Try another cover"
});

test('a run refuses a checkout with real packed results, a linked results-data or uncommitted changes, and touches nothing', async () => {
  const site = tmp();
  const git = (...a) => execFileSync('git', ['-C', site, '-c', 'user.name=t', '-c', 'user.email=t@example.test', ...a], { stdio: 'pipe' });
  fs.writeFileSync(path.join(site, '.gitignore'), 'results-data\n');
  git('init', '-q'); git('add', '.'); git('commit', '-qm', 'x');
  await checkSite(site);
  fs.mkdirSync(path.join(site, 'results-data/ftna-2025'), { recursive: true });
  await assert.rejects(checkSite(site), /real files/);
  fs.writeFileSync(path.join(site, 'results-data/ftna-2025/meta.json'), '{}');
  fs.renameSync(path.join(site, 'results-data'), path.join(site, 'elsewhere')); // moved whole, so nothing was removed
  fs.symlinkSync(path.join(site, 'elsewhere'), path.join(site, 'results-data'));
  await assert.rejects(checkSite(site), /link/);
  fs.unlinkSync(path.join(site, 'results-data'));
  await assert.rejects(checkSite(site), /uncommitted/);
  assert.ok(fs.existsSync(path.join(site, 'elsewhere/ftna-2025/meta.json')));
});

// ---- the whole run, stopped by a check ----
const CLASS = ['I', 'II', 'III', 'IV', '0'].map((d, i) => [`000${i + 1}`, i % 2 ? 'M' : 'F', String(7 + i * 7), d, `CIV - '${'ABCDF'[i]}' B/MATH - '${'BCDFF'[i]}'`]);
async function smallRun(change, dir = tmp()) {
  const src = tmp(), site = tmp();
  execFileSync('git', ['-C', site, 'init', '-q']);
  fs.mkdirSync(path.join(src, 'results'));
  const codes = Array.from({ length: 40 }, (_, i) => `S${1001 + i}`);
  const files = { 'index.htm': codes.map((c) => `<A HREF="results/${c.toLowerCase()}.htm">${c} SCHOOL</A>`).join('') };
  for (const c of codes) files[`results/${c.toLowerCase()}.htm`] = page(c, CLASS);
  change?.(files);
  for (const [f, t] of Object.entries(files)) fs.writeFileSync(path.join(src, f + '.gz'), zlib.gzipSync(t));
  const server = http.createServer((q, r) => r.end(JSON.stringify({ v: 1, exams: [{ ...ex('csee-2030'), total: 40 }] }))).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  try {
    const r = await prepare({ index: 'https://matokeo.necta.go.tz/results/2031/csee/index.htm', run: dir, site, others: tmp(), replay: src, live: `http://127.0.0.1:${server.address().port}`, log() {}, skipFonts: true }).catch((e) => ({ broken: e.message }));
    return { r, dir };
  } finally { server.close(); }
}
test('a changed page layout stops the run early, with a sentence for the owner and a report without pupil data', async () => {
  const { r, dir } = await smallRun((files) => { for (const f of Object.keys(files)) files[f] = files[f].replace('<P>DIV<', '<P>DARAJA<'); });
  assert.equal(r.ok, false);
  assert.match(r.attention, /^NECTA changed its page layout\. 5 school pages could not be read\.$/);
  assert.equal(fs.readdirSync(path.join(dir, 'source/csee/2031/results')).length, 5); // the other 35 were never asked for
  const text = fs.readFileSync(path.join(dir, 'unknown-layout.txt'), 'utf8');
  assert.match(text, /DARAJA/);
  assert.ok(!/S10\d\d|SOME SECONDARY/.test(text));
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')).ok, false);
  assert.ok(!fs.existsSync(path.join(dir, 'packed')));
});
test('too many blank pages stop the run; a few are explained and it goes on to the next checks', async () => {
  const blank = (n) => (files) => Object.keys(files).filter((f) => f.startsWith('results/')).slice(0, n).forEach((f) => { files[f] = BLANK.replace('S0003', f.slice(8, -4).toUpperCase()); });
  const many = await smallRun(blank(2));
  assert.match(many.r.attention, /Only 38 of 40 schools/);
  const one = await smallRun(blank(1));
  assert.match(String(one.r.broken || one.r.attention), /csee-2030 are needed/); // past the download, the packing and the comparison with the raw pages
  const checks = JSON.parse(fs.readFileSync(path.join(one.dir, 'result.json'), 'utf8')).checks;
  assert.deepEqual(checks.map((c) => c.ok), [true, true, true]);
  assert.match(checks[1].text, /39 of 40 schools\. At NECTA, 1 page is blank/);
  assert.match(checks[2].text, /195 pupils from 39 schools/);
});

test('one request a second in all: across both servers and from one list to the next', async () => {
  let t = 0; const at = [];
  const clock = { now: () => t, sleep: async (ms) => { t += ms; } };
  const s = standIn({ moveAfter: 2 });
  const o = { ...opts(tmp(), s), ...clock, delay: undefined, limiter: new RateLimiter(1000, clock), fetchImpl: (u) => { at.push(t); return s.fetchImpl(u); } };
  await runImport({ ...o, workDir: tmp(), indexOnly: true }).catch(() => {});
  await runImport(o);
  assert.ok(at.length >= 5);
  for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= 1000, `${at[i] - at[i - 1]} ms`);
});
test('a school list that grew between the looks stops the run; the next run starts from the longer list and never shows the old answer', async () => {
  const dir = tmp();
  const first = await smallRun(null, dir);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8')).looks.length, 2);
  // as if the first list had been read when NECTA had one school less
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
  const index = path.join(dir, 'source/csee/2031/index.htm.gz');
  fs.writeFileSync(index, zlib.gzipSync(zlib.gunzipSync(fs.readFileSync(index)).toString().replace(/<A HREF="results\/s1040.*?<\/A>/, '')));
  fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify({ looks: [{ at: state.looks[0].at, total: 39 }] }));
  fs.writeFileSync(path.join(dir, 'result.json'), '{"ok":true}');
  const grew = await smallRun(null, dir);
  assert.match(grew.r.attention, /still changing: 39 schools, then 40/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'result.json'), 'utf8')).ok, false);
  const next = await smallRun(null, dir);
  assert.match(String(next.r.broken), /csee-2030 are needed/); // past the counting
  assert.equal(next.r.attention, undefined);
  assert.ok(first);
});

test('a machine without the cover\'s fonts is refused', async () => {
  await checkFonts(async (f) => f);
  await assert.rejects(checkFonts(async (f) => (f === 'Liberation Serif' ? 'DejaVu Serif' : f)), /Liberation Serif/);
});

test('an earlier year\'s post is dated a day before the next year\'s, so the newest results stay on top; a new year gets the day itself', () => {
  const site = fs.mkdtempSync(path.join(os.tmpdir(), 'dates-')), posts = path.join(site, 'content/posts');
  fs.mkdirSync(posts, { recursive: true });
  const put = (y, d) => fs.writeFileSync(path.join(posts, `necta-gatce-results-${y}.md`), `---\ntitle: X\ndate: ${d}\n---\n`);
  put(2026, '2026-12-25');
  assert.equal(postDate(site, 'gatce', 2027, '2027-12-20'), '2027-12-20');
  assert.equal(postDate(site, 'gatce', 2025, '2026-12-26'), '2026-12-24');
  assert.equal(postDate(site, 'gatce', 2024, '2026-12-26'), '2026-12-23'); // whichever of the two is made first
  put(2025, '2026-12-24');
  assert.equal(postDate(site, 'gatce', 2024, '2026-12-26'), '2026-12-23');
  assert.equal(postDate(site, 'csee', 2026, '2026-12-26'), '2026-12-26');
});
