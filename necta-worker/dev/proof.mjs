// The proof of Phase 2 on Cloudflare's own runtime, on this computer: one real exam from saved pages, killed hard in the middle, then started
// again. Nothing is asked of NECTA and nothing leaves this computer (the preparation reads the public exam list of mayobebros.com).
//   node necta-worker/dev/proof.mjs --wrangler FILE --pages DIR --exam dpee-2026 --index index.htm --data DIR --site CHECKOUT --work DIR [--kill 25]
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawn, execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { fakeGithub } from './github.mjs';
import { runJob, bundlesOf } from '../../scripts/necta-runner.mjs';

const o = {}; for (let i = 2; i < process.argv.length; i += 2) o[process.argv[i].slice(2)] = process.argv[i + 1];
const HERE = path.dirname(fileURLToPath(import.meta.url)), PORT = 8791, BASE = `http://127.0.0.1:${PORT}`;
const [cat, year] = o.exam.split('-'), folder = `/results/${year}/${cat}/`, state = path.join(o.work, 'state');
const say = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a), nap = (ms) => new Promise((r) => setTimeout(r, ms));
fs.mkdirSync(state, { recursive: true });
const gh = await fakeGithub(), log = [], jobs = [];
http.createServer((q, r) => {
  if (q.url === '/prepare') { let t = ''; q.on('data', (d) => { t += d; }).on('end', () => { jobs.push(JSON.parse(t)); r.end(); }); return; }
  const u = new URL(q.headers['x-url']);
  if (u.hostname === 'token.actions.githubusercontent.com') { r.end(JSON.stringify(gh.jwks)); return; }
  log.push({ at: Date.now(), url: u.href, agent: q.headers['x-agent'] });
  const f = path.join(o.pages, u.pathname.slice(folder.length) + '.gz');
  if (u.hostname !== 'matokeo.necta.go.tz' || !u.pathname.startsWith(folder) || !fs.existsSync(f)) { r.statusCode = 404; r.end('Not found'); return; }
  r.end(zlib.gunzipSync(fs.readFileSync(f)));
}).listen(8790, '127.0.0.1');

const wrangler = (...a) => execFileSync(process.execPath, [o.wrangler, ...a, '--local', '--persist-to', state], { cwd: HERE, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', 'pipe', 'pipe'] });
let child;
async function up() {
  child = spawn(process.execPath, [o.wrangler, 'dev', '-c', 'wrangler.jsonc', '-c', 'stand-in.jsonc', '--port', String(PORT), '--persist-to', state, '--test-scheduled'], { cwd: HERE, detached: true, env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', fs.openSync(path.join(o.work, 'wrangler.log'), 'a'), fs.openSync(path.join(o.work, 'wrangler.log'), 'a')] });
  for (let i = 0; i < 60; i++) { await nap(500); try { if ((await fetch(`${BASE}/necta-run/1/info`)).status === 404) return; } catch { /* not yet */ } }
  throw new Error('wrangler did not start');
}
const kill = () => { process.kill(-child.pid, 'SIGKILL'); };
const minute = () => fetch(`${BASE}/__scheduled?cron=*+*+*+*+*`).catch(() => {});
let file;
const sql = (q, ...a) => { const db = new DatabaseSync(file); try { db.exec('PRAGMA busy_timeout = 5000'); return db.prepare(q).all(...a); } finally { db.close(); } };
const row = () => sql('SELECT * FROM necta_runs')[0];

wrangler('d1', 'migrations', 'apply', 'proof', '-c', 'wrangler.jsonc');
file = fs.readdirSync(state, { recursive: true }).map((f) => path.join(state, f)).find((f) => /d1.*\.sqlite$/.test(f) && !/metadata/.test(f));
for (const id of fs.readdirSync(o.data).filter((f) => f.startsWith(`${cat}-`) && f !== o.exam)) {
  let n = 0;
  for (const b of bundlesOf(path.join(o.data, id))) { const t = path.join(o.work, 'one.bin'); fs.writeFileSync(t, b); wrangler('r2', 'object', 'put', `proof-work/packed/${id}/${n++}.bin`, '--file', t, '-c', 'wrangler.jsonc'); }
}
const now = Date.now();
sql("INSERT INTO necta_runs (exam, address, home, state, active, created_at, updated_at) VALUES (?, ?, 'matokeo.necta.go.tz', 'downloading', 1, ?, ?)", o.exam, `https://matokeo.necta.go.tz${folder}${o.index}`, now, now);
await up(); say('started'); await minute();
while (log.length < Number(o.kill || 25)) await nap(100);
kill(); await nap(1500);
const before = log.length; say(`killed (SIGKILL) after ${before} requests; the row says ${row().done} of ${row().total}`);
sql('UPDATE necta_runs SET beat = beat - 360000'); // six minutes later
await up(); say('started again'); await minute();
// the second look comes ten real minutes after the first; here the clock is Cloudflare's cron, once a minute
for (let told = false; !jobs.length; await nap(15e3)) {
  if (!told && row().wake > Date.now()) { told = true; say(`all ${row().done} pages are here; waiting for the second look, ten minutes after the first`); }
  await minute();
}
const school = log.filter((l) => !l.url.endsWith(o.index)).map((l) => l.url), gaps = log.slice(1).map((l, i) => l.at - log[i].at);
say(`downloaded: ${row().done} of ${row().total}, ${row().missing} missing`);
console.log(JSON.stringify({ requests: log.length, schoolPages: school.length, askedTwice: school.length - new Set(school).size, listRead: log.length - school.length, smallestGapMs: Math.min(...gaps), agents: [...new Set(log.map((l) => l.agent))] }, null, 1));
if (o.site) {
  const dir = path.join(o.work, 'job'); fs.mkdirSync(dir);
  const end = await runJob({ base: BASE, run: jobs[0].id, job: jobs[0].job, pass: () => gh.pass(), dir, site: o.site });
  say('the job ended:', end, '| the run says:', row().state, row().note);
  console.log(sql('SELECT at, state FROM necta_events ORDER BY id').map((e) => e.state).join(' > '));
}
kill(); process.exit(0);
