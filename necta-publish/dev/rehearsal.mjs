// The full rehearsal of publishing and undoing, on Cloudflare's own runtime on this computer, with an exam that is already live. The start is the
// live website without that exam. Nothing is written outside --work; the live website is only read (the exam list, the sitemaps, the pages to compare).
//   node necta-publish/dev/rehearsal.mjs --wrangler FILE --exam dpee-2026 --repo CHECKOUT --data results-data --work DIR [--result DIR]
// --result: a prepared result (packed, pages, site, preview, result.json). Without it one is made from --data and the post that is on main.
// An exam the live website does not have yet works too (with --result): its pages are then compared with the prepared ones. --label dsee: it also brings
// its own label, read like that exam.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { generateKeyPairSync } from 'node:crypto';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { bundlesOf } from '../../scripts/necta-runner.mjs';
import { dropFromIndex, removeExam } from '../../scripts/lib/registry-merge.mjs';
import { dropDataset } from '../../cms-worker/src/necta-commit.js';
import { suggestLabel, resultsLabel } from '../../scripts/lib/results-exams.mjs';

const o = {}; for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].slice(2)] = process.argv[i + 1];
const HERE = path.dirname(fileURLToPath(import.meta.url)), BASE = 'http://127.0.0.1:8793', LIVE = 'https://mayobebros.com', JOB = '44444444-4444-4444-8444-444444444444';
const [cat, year] = o.exam.split('-'), slug = `necta-${cat}-results-${year}`, state = path.join(o.work, 'state'), main = path.join(o.work, 'main');
const nap = (ms) => new Promise((r) => setTimeout(r, ms)), t0 = Date.now(), say = (...a) => console.log(`${((Date.now() - t0) / 1000).toFixed(0).padStart(4)} s`, ...a);
const git = (...a) => execFileSync('git', ['-C', main, '-c', 'user.name=rehearsal', '-c', 'user.email=rehearsal@example.com', ...a], { encoding: 'utf8', maxBuffer: 1e9 });
const build = () => execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: main, stdio: 'ignore' });
const live = async (p) => { const r = await fetch(LIVE + p, { headers: { 'user-agent': 'mayobebros-rehearsal' } }); return { status: r.status, text: await r.text() }; };
const problems = []; const check = (name, ok, more = '') => { say(ok ? 'OK  ' : 'BAD ', name, more); if (!ok) problems.push(name); };
if (fs.existsSync(o.work)) throw new Error('--work must be a new folder');
fs.mkdirSync(state, { recursive: true });

// ---------- "main" and the website, without the exam ----------
execFileSync('git', ['clone', '-q', '--shared', o.repo, main]);
const KEYS = { '.share-cards.json': [`post-${slug}`, 'cards'], '.email-images.json': [`post:${slug}`, 'images'], 'content/results-manifest.json': [o.exam, ''] };
const mine = git('ls-files').split('\n').filter((f) => new RegExp(`(^|[/-])${slug}\\.(md|webp|jpg)$`).test(f));
const read = (f) => fs.readFileSync(path.join(main, f), 'utf8'), write = (f, t) => { fs.mkdirSync(path.dirname(path.join(main, f)), { recursive: true }); fs.writeFileSync(path.join(main, f), t); };
const final = path.join(o.work, 'result'); // the prepared result
if (o.result) fs.cpSync(o.result, final, { recursive: true });
else {
  for (const f of [...mine, 'site.config.json', 'docs/image-sources.md', ...Object.keys(KEYS)]) { fs.mkdirSync(path.dirname(path.join(final, 'site', f)), { recursive: true }); fs.copyFileSync(path.join(main, f), path.join(final, 'site', f)); }
  build(); // results-shell.html
  fs.symlinkSync(path.resolve(o.data), path.join(main, 'results-data'));
  const years = Object.keys(JSON.parse(read('site.config.json')).resultsData.datasets).filter((e) => e.startsWith(`${cat}-`) && e !== o.exam);
  const pre = (ids, out) => execFileSync(process.execPath, ['scripts/tools/results-prerender.mjs', '--exam', ids, '--out', path.join(final, out)], { cwd: main, stdio: 'ignore' });
  pre(o.exam, 'pages'); pre(years.join(','), 'older');
  for (const f of fs.readdirSync(path.join(final, 'older'), { recursive: true })) if (/(^|\/)sitemap[^/]*$/.test(f) || (fs.existsSync(path.join(final, 'pages', f)) && fs.statSync(path.join(final, 'pages', f)).isFile())) fs.rmSync(path.join(final, 'older', f));
  fs.unlinkSync(path.join(main, 'results-data'));
  fs.cpSync(path.join(o.data, o.exam), path.join(final, 'packed', o.exam), { recursive: true });
}
const registry = JSON.parse((await live('/results/data/registry.json')).text), fresh = !registry.exams.some((e) => e.id === o.exam), before = fresh ? registry : removeExam(registry, o.exam);
if (fresh && !o.result) throw new Error('An exam that is not live yet needs --result');
const LABEL = o.label ? ['content/categories.json', 'content/results-exams.json'] : [], words = o.label && suggestLabel(cat, o.label);
const list = (root) => (fs.existsSync(path.join(final, root)) ? fs.readdirSync(path.join(final, root), { recursive: true }).filter((f) => fs.statSync(path.join(final, root, f)).isFile()) : []);
const ours = o.result ? JSON.parse(fs.readFileSync(path.join(final, 'preview/registry.json'), 'utf8')).exams.find((e) => e.id === o.exam) : registry.exams.find((e) => e.id === o.exam);
fs.mkdirSync(path.join(final, 'preview'), { recursive: true }); fs.writeFileSync(path.join(final, 'preview/registry.json'), JSON.stringify({ ...before, exams: [...before.exams, ours] }));
const school = list('packed').find((f) => /\/[a-z]+\d+\.txt$/.test(f)).split('/')[1].replace('.txt', '');
fs.writeFileSync(path.join(final, 'result.json'), JSON.stringify({ ok: true, hash: 'a'.repeat(64), files: list('site'), school, page: { title: 'x', address: `/post/educational/results/${slug}/` }, size: { now: list('packed').length + list('pages').length, older: list('older').length } }));
for (const f of mine) fs.rmSync(path.join(main, f));
if (JSON.parse(read('site.config.json')).resultsData.datasets[o.exam]) write('site.config.json', dropDataset(read('site.config.json'), o.exam));
write('docs/image-sources.md', read('docs/image-sources.md').split('\n').filter((l) => !l.startsWith(`| ${cat} ${year} |`)).join('\n'));
for (const [f, [key, inside]] of Object.entries(KEYS)) { const t = read(f), j = JSON.parse(t); delete (inside ? j[inside] : j)[key]; write(f, JSON.stringify(j, null, /^\{\r?\n( +)/.exec(t)[1].length) + (t.endsWith('\n') ? '\n' : '')); }
git('add', '-A'); git('commit', '--allow-empty', '-qm', 'the start: without the exam'); build();
say(`the prepared result: ${list('packed').length} data files, ${list('pages').length} pages, ${list('older').length} older pages, ${list('site').length} files for the website`);

// ---------- GitHub: one branch, and a build a few seconds after every commit ----------
const tracked = ['site.config.json', 'docs/image-sources.md', ...Object.keys(KEYS), ...LABEL], files = new Map(tracked.map((f) => [f, read(f)]));
files.set('build.json', JSON.stringify({ commit: '0'.repeat(40) }));
const gh = new FakeGitHub({ files }), pem = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const commits = [];
function deploy() {
  const head = gh.head, was = commits.at(-1)?.files ?? files, changed = [...gh.files].filter(([f, v]) => f !== 'build.json' && was.get(f) !== v);
  for (const [f, v] of changed) write(f, v);
  git('add', '-A'); git('commit', '-qm', gh.commits.at(-1)?.headline ?? 'commit');
  commits.push({ files: new Map(gh.files), changed: changed.map(([f]) => f).sort() });
  setTimeout(() => { build(); gh.files.set('build.json', JSON.stringify({ commit: head })); say('the website is built again'); }, 4000);
}
const TYPES = { html: 'text/html; charset=utf-8', json: 'application/json', webp: 'image/webp', jpg: 'image/jpeg', css: 'text/css', js: 'text/javascript' };
http.createServer(async (q, r) => {
  if (q.url === '/keys') { r.end(JSON.stringify({ GH_APP_ID: '1', GH_INSTALLATION_ID: '2', GH_APP_KEY: pem })); return; }
  if (q.url === '/github') {
    const chunks = []; for await (const c of q) chunks.push(c);
    const { url, method, headers, body } = JSON.parse(Buffer.concat(chunks)), n = gh.commits.length, a = await gh.fetch(url, { method, headers, body: body ?? undefined });
    if (gh.commits.length > n) deploy();
    r.writeHead(a.status, Object.fromEntries(a.headers)); r.end(Buffer.from(await a.arrayBuffer())); return;
  }
  let f = path.join(main, decodeURIComponent(q.url.slice(5).split('?')[0])); if (f.endsWith('/')) f += 'index.html';
  if (!f.startsWith(main + path.sep) || !fs.existsSync(f) || !fs.statSync(f).isFile()) { r.statusCode = 404; r.end('Not found'); return; }
  r.writeHead(200, { 'content-type': TYPES[f.split('.').pop()] ?? 'application/octet-stream' }); r.end(fs.readFileSync(f));
}).listen(8792, '127.0.0.1');

// ---------- Cloudflare's runtime ----------
const ENV = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' };
execFileSync(process.execPath, [o.wrangler, 'd1', 'migrations', 'apply', 'proof', '-c', 'wrangler.jsonc', '--local', '--persist-to', state], { cwd: HERE, env: ENV, stdio: 'ignore' });
const dbFile = fs.readdirSync(state, { recursive: true }).map((f) => path.join(state, f)).find((f) => /d1.*\.sqlite$/.test(f) && !/metadata/.test(f));
const sql = (q, ...a) => { const db = new DatabaseSync(dbFile); try { db.exec('PRAGMA busy_timeout = 5000'); return db.prepare(q).all(...a); } finally { db.close(); } };
const run = () => sql('SELECT * FROM necta_runs WHERE id = 1')[0];
let child; const out = fs.openSync(path.join(o.work, 'wrangler.log'), 'a');
async function up() {
  child = spawn(process.execPath, [o.wrangler, 'dev', '-c', 'wrangler.jsonc', '-c', 'cms.jsonc', '-c', 'results.jsonc', '--port', '8793', '--persist-to', state, '--test-scheduled'], { cwd: HERE, detached: true, env: ENV, stdio: ['ignore', out, out] });
  for (let i = 0; i < 120; i++) { await nap(500); try { if ((await fetch(`${BASE}/__list?b=r`)).ok) return; } catch { /* not yet */ } }
  throw new Error('wrangler did not start');
}
const down = async () => { process.kill(-child.pid, 'SIGKILL'); await nap(1500); };
process.on('exit', () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } });
const put = async (b, k, body) => { const r = await fetch(`${BASE}/__put?b=${b}&k=${encodeURIComponent(k)}`, { method: 'POST', body }); if (!r.ok) throw new Error(`put ${k}: ${r.status}`); };
const many = async (items, how, at = 12) => { const todo = [...items]; await Promise.all(Array.from({ length: at }, async () => { for (let x; (x = todo.shift()) !== undefined;) await how(x); })); };
const bucket = async (b) => { const m = new Map(); let c = ''; do { const j = await (await fetch(`${BASE}/__list?b=${b}&c=${encodeURIComponent(c)}`)).json(); for (const [k, e] of j.o) m.set(k, e); c = j.c; } while (c); return m; };
const minute = () => fetch(`${BASE}/__scheduled?cron=*+*+*+*+*`).catch(() => {});
await up(); say('the servers are up');
for (const e of before.exams.filter((x) => x.cat === cat)) await many(fs.readdirSync(path.join(o.data, e.id)), (f) => put('r', `${e.id}/${f}`, fs.readFileSync(path.join(o.data, e.id, f))), 24);
await put('r', 'registry.json', JSON.stringify(before));
const INDEX = { 'sitemap-hubs.xml': 'pages/results/sitemap-hubs.xml.json.gz', 'sitemap-schools.xml': 'pages/schools-from-2026/results/sitemap-schools.xml.json.gz', 'sitemap.xml': 'pages/schools-from-2026/results/sitemap.xml.json.gz' }, liveIndex = {};
for (const [f, k] of Object.entries(INDEX)) { liveIndex[f] = (await live(`/results/${f}`)).text; await put('r', k, zlib.gzipSync(JSON.stringify({ xml: fresh ? liveIndex[f] : dropFromIndex(liveIndex[f], o.exam), modified: '2026-11-20' }))); }
for (const [root, name] of [['site', 'files'], ['packed', 'packed'], ['pages', 'pages'], ['older', 'older'], ['preview', 'preview']]) { let n = 0; for (const b of bundlesOf(path.join(final, root))) await put('w', `runs/1/out/${JOB}/${name}-${n++}.bin`, b); }
await put('w', `runs/1/out/${JOB}/result.json`, fs.readFileSync(path.join(final, 'result.json')));
const start = await bucket('r'), page = async (p) => { const r = await fetch(BASE + p, { redirect: 'manual' }); return { status: r.status, text: await r.text() }; };
const others = [...new Set([`/results/${cat}/${school}/`, ...before.exams.filter((e) => e.cat === cat).slice(-3).flatMap((e) => [`/results/${cat}/${e.year}/`, `/results/${cat}/${school}/${e.year}/`]), '/results/sitemap.xml', '/results/sitemap-hubs.xml', '/results/sitemap-schools.xml', '/results/data/registry.json'])];
const was = Object.fromEntries(await Promise.all(others.map(async (p) => [p, await page(p)])));
const HOME = ['/category/educational/results/', `/category/educational/results/${cat}/`], homes = async () => Promise.all(HOME.map(page)), homeWas = await homes();
check('before: the website\'s results pages do not list it', homeWas[0].status === 200 && homeWas.every((h) => !h.text.includes(slug)), `section page: ${homeWas[1].status}`); // an exam's section has no page before its first post
check('before: the exam is not there', (await page(`/results/${cat}/${school}/${year}/`)).status === 404 && (await page(`/post/educational/results/${slug}/`)).status === 404, `${start.size} objects in the bucket`);

// ---------- publish, killed hard in the middle of the copying and again while the website is built ----------
const now = Date.now(), wait = async (until, minutes = 12) => { let last = ''; for (let i = 0; i < minutes * 20; i++) { const r = run(), s = `${r.state} / ${r.step}`; if (s !== last) { say(s, r.note); last = s; } if (until(r)) return r; if (i % 7 === 0) await minute(); await nap(3000); } throw new Error(`stuck: ${JSON.stringify(run())}`); };
const later = () => { sql('UPDATE necta_publisher SET beat = beat - 600000'); sql('UPDATE necta_parts SET lease = 0'); sql('UPDATE necta_runs SET step_next = 0'); };
sql("INSERT INTO necta_runs (id, exam, address, home, state, active, opened, result, step, step_at, created_at, updated_at) VALUES (1, ?, 'x', 'x', 'publishing', 1, 1, ?, 'files', ?, ?, ?)", o.exam, JOB, now, now, now);
if (o.label) { sql("UPDATE necta_runs SET reads = ? WHERE id = 1", o.label); sql('INSERT INTO necta_labels (exam, reads, name, about, updated_at) VALUES (?, ?, ?, ?, ?)', cat, o.label, words.name, words.about, now); }
const pressed = Date.now(); void minute();
for (;;) { await nap(40); if ((await bucket('r')).size > start.size + 5 || !['files'].includes(run().step)) break; }
await down(); say(`killed (SIGKILL) while ${run().step}; ${sql('SELECT count(*) AS n FROM necta_parts WHERE done = 1')[0].n} of ${sql('SELECT count(*) AS n FROM necta_parts')[0].n} parts were done`);
later(); await up(); say('started again');
await wait((r) => r.step === 'site' || r.state === 'needs attention'); await down(); say('killed again, while the website is built'); later(); await up();
const end = await wait((r) => r.step === 'done' || r.state === 'needs attention');
check('published', end.state === 'live', `${Math.round((Date.now() - pressed) / 1000)} s with two kills`);
check('one commit, only the closed list', commits.length === 1 && commits[0].changed.length === list('site').length && commits[0].changed.every((f) => list('site').includes(f)), `${commits[0]?.changed.length} files`);

// ---------- the same as the live website (or, for an exam it does not have, as the prepared pages)? ----------
const regNow = JSON.parse((await page('/results/data/registry.json')).text), ids = (l) => JSON.stringify(l.map((e) => e.id).sort());
check(fresh ? 'the exam list is the live one and this exam' : 'the exam list is the live one', ids(regNow.exams) === ids(fresh ? [...registry.exams, ours] : registry.exams), `${regNow.exams.length} exams`);
for (const f of Object.keys(INDEX)) { const l = (x) => [...x.matchAll(/<loc>([^<]+)/g)].map((m) => m[1]).sort().join(), t = (await page(`/results/${f}`)).text, rest = fresh ? t.replace(new RegExp(`<loc>[^<]*-${o.exam}-\\d+\\.xml</loc>`, 'g'), '') : t; check(`${f} names the same files as the live one`, l(rest) === l(liveIndex[f]) && (!fresh || rest !== t || f === 'sitemap-schools.xml'), `${l(t).split(',').length} files`); }
const addresses = [...list('packed').filter((f) => f !== 'registry.json').map((f) => `/results/data/${f}`), ...list('pages').filter((f) => f.endsWith('/index.json.gz')).map((f) => `/${f.replace(/^pages\//, '').replace(/index\.json\.gz$/, '')}`)];
const some = addresses.length > 300 ? addresses.filter((_, i) => i % Math.ceil(addresses.length / 300) === 0) : addresses, diff = [], bare = (t) => { const m = /<main id="main">[\s\S]*<\/main>/.exec(t); return m ? m[0] : t; };
const keyLive = (registry.exams.find((e) => e.id === o.exam) ?? ours).key, plain = (t) => t.replaceAll(ours.key, 'KEY').replaceAll(keyLive, 'KEY').replace(/\b20\d\d-\d\d-\d\d\b/g, 'DATE'); // the day the results were checked is a fact of the run
let dated = 0;
/** What the website must answer: the live website's own page, or the prepared one. */
const wanted = async (p) => { if (!fresh) return live(p); const data = p.startsWith('/results/data/'), f = path.join(final, data ? `packed/${p.slice(14)}` : `pages/pages${p}index.json.gz`); return { status: 200, text: data ? fs.readFileSync(f, 'utf8') : JSON.parse(zlib.gunzipSync(fs.readFileSync(f))).page.main }; };
const same = (a, b) => a === b || (fresh && !!b && a.includes(b.trim()));
await many(some, async (p) => { const [a, b] = await Promise.all([page(p), wanted(p)]), x = bare(a.text), y = bare(b.text); if (a.status === b.status && same(x, y)) return; if (a.status === b.status && plain(x) === plain(y)) dated++; else diff.push([p, a.status, b.status, x.length, y.length]); }, 6);
fs.writeFileSync(path.join(o.work, 'diff.json'), JSON.stringify(diff, null, 1));
check(fresh ? 'every page and file is the prepared one' : 'the same as the live website', !diff.length, `${some.length} addresses (of ${addresses.length}): ${some.length - diff.length - dated} the same, ${dated} but for the day of the check, ${diff.length} different ${diff.slice(0, 3).map((d) => d.join(' ')).join(' | ')}`);
const wantPost = fresh ? { status: 200, text: '' } : await live(`/post/educational/results/${slug}/`), gotPost = await page(`/post/educational/results/${slug}/`);
check('the post is there, with the search app', gotPost.status === 200 && wantPost.status === 200 && gotPost.text.includes(`data-exam="${o.exam}"`), bare(gotPost.text) === bare(wantPost.text) ? 'its text is the live one' : 'its text differs from the live one');
const after = await bucket('r'), older = new Set(list('older'));
check('nothing of another exam changed', [...start].every(([k, e]) => after.get(k) === e || k === 'registry.json' || Object.values(INDEX).includes(k) || older.has(k)));
check('the website\'s results pages list it', (await homes()).every((h) => h.status === 200 && h.text.includes(slug)));
if (o.label) { const l = resultsLabel(JSON.parse(read(LABEL[0]))).sections.find((s) => s.slug === cat); check('the new label is on main, in the stored words', l?.description === words.about && JSON.parse(read(LABEL[1]))[cat]?.name === words.name, l?.name); }
check('packed files are kept for next year', [...await bucket('w')].some(([k]) => k.startsWith(`packed/${o.exam}/`)));

// ---------- the undo, killed in the middle too ----------
sql("UPDATE necta_runs SET state = 'taking off', step = 'off-post', step_at = ?, step_tries = 0, step_next = 0 WHERE id = 1", Date.now());
const undo = Date.now(); void minute();
await wait((r) => r.step === 'off-site'); await down(); say('killed (SIGKILL) during the undo'); later(); await up();
const gone = await wait((r) => r.state === 'taken off');
check('taken off', gone.step === 'done', `${Math.round((Date.now() - undo) / 1000)} s with a kill`);
const back = await bucket('r'), left = [...back.keys()].filter((k) => !start.has(k)), lost = [...start.keys()].filter((k) => !back.has(k));
check('the bucket holds what it held before', !left.length && !lost.length, `${back.size} objects, ${left.length} too many, ${lost.length} missing ${[...left, ...lost].slice(0, 3)}`);
check('every data file is byte for byte as before', [...start].every(([k, e]) => Object.values(INDEX).includes(k) || k === 'registry.json' || back.get(k) === e));
const norm = (p, t) => (p.endsWith('registry.json') ? JSON.stringify(JSON.parse(t).exams) : bare(t)), moved = [];
for (const p of others) { const n = await page(p); if (n.status !== was[p].status || norm(p, n.text) !== norm(p, was[p].text)) moved.push(p); }
check('other years, lists and sitemaps read as before', !moved.length, `${others.length} addresses ${moved.slice(0, 3)}`);
check('the exam is gone for readers', (await page(`/results/${cat}/${school}/${year}/`)).status === 404 && (await page(`/post/educational/results/${slug}/`)).status === 404 && (await page(`/results/data/${o.exam}/meta.json`)).status === 404);
check('the post is a draft on main', /^draft: true$/m.test(read(`content/posts/${slug}.md`)) && !JSON.parse(read('site.config.json')).resultsData.datasets[o.exam]);
check('the website\'s results page reads as before', (await homes()).every((h, i) => h.status === homeWas[i].status && bare(h.text) === bare(homeWas[i].text)));
check('the private work folder is empty', ![...await bucket('w')].some(([k]) => k.startsWith('runs/') || k.startsWith(`packed/${o.exam}/`)));
say(problems.length ? `PROBLEMS: ${problems.join('; ')}` : 'EVERYTHING OK');
process.exit(problems.length ? 1 : 0);
