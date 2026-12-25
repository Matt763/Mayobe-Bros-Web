// The world of the publisher's tests: the CMS's own database and commit code, a Map for each bucket, a stand-in GitHub, the website as readers see
// it, and a clock that jumps. Nothing leaves this computer.
import { generateKeyPairSync } from 'node:crypto';
import zlib from 'node:zlib';
import { makeEnv, makeR2 } from '../../cms-worker/test/helpers.mjs';
import { FakeGitHub } from '../../cms-worker/test/fake-github.mjs';
import { publishCommit, takeOffCommit, siteStage } from '../../cms-worker/src/necta-commit.js';
import { resetTokenCache } from '../../cms-worker/src/github.js';
import { publishRun, getRun } from '../../necta-worker/src/state.js';
import { pack } from '../../scripts/lib/bundle.mjs';
import { lead, help, tick, release } from '../src/steps.js';

const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
export const EXAM = 'csee-2031', JOB = '33333333-3333-4333-8333-333333333333', POST = 'content/posts/necta-csee-results-2031.md', ORIGIN = 'https://mayobebros.com';
const bytes = (s) => (typeof s === 'string' ? new TextEncoder().encode(s) : new Uint8Array(s)), gz = (o) => zlib.gzipSync(JSON.stringify(o)), J = (o, n = 1) => `${JSON.stringify(o, null, n)}\n`;
const exam = (id, key = `k${id}`) => ({ id, cat: id.split('-')[0], year: Number(id.split('-')[1]), key, total: 3 });
const index = (group, ids) => `<?xml version="1.0"?>\n<sitemapindex xmlns="x">\n${ids.map((i) => `  <sitemap><loc>${ORIGIN}/results/sitemap-${group}${i}-1.xml</loc><lastmod>2031-01-01</lastmod></sitemap>`).join('\n')}\n</sitemapindex>\n`;
const CONFIG = (ids) => `{\n  "siteUrl": "${ORIGIN}",\n\n  "resultsData": {\n    "base": "/results/data",\n    "unavailable": ["csee-2001", "${EXAM}"],\n    "datasets": {\n${ids.map((i) => `      "${i}": { "official": "https://www.necta.go.tz/results/view/x" }`).join(',\n')}\n    }\n  },\n  "authors": []\n}\n`;
export const LIVE = ['acsee-2030', 'csee-2029', 'csee-2030', 'psle-2030'];
const WEBP = new Uint8Array([...bytes('RIFF'), 1, 2, 3, 4, ...bytes('WEBPxx')]), JPG = new Uint8Array([0xff, 0xd8, 1, 2]);

export async function setup() {
  resetTokenCache();
  const post = `---\ntitle: NECTA CSEE RESULTS 2031\napp: results\n---\n<div></div>\n`, slug = 'necta-csee-results-2031';
  const github = new FakeGitHub({ files: new Map([
    ['site.config.json', CONFIG(LIVE)], ['docs/image-sources.md', '# Pictures\n\n| csee 2030 | luxe gala | onyx-copper (2030-12-24) |\n'], ['content/results-manifest.json', J({ 'csee-2030': { total: 3 } }, 2)],
    ['.share-cards.json', J({ note: 'x', cards: { site: { hash: 'a' } } })], ['.email-images.json', J({ note: 'x', images: { logo: { hash: 'a' } } })], ['content/posts/other.md', '---\ntitle: Other\n---\nx\n'], ['build.json', '{"commit":""}'],
  ]) });
  const env = makeEnv({ GITHUB: github, GH_APP_ID: '1', GH_INSTALLATION_ID: '2', GH_APP_KEY: PEM, WORK: makeR2(), RESULTS: makeR2(), SITE: ORIGIN, INDEXNOW_KEY: 'k'.repeat(32) });
  const clock = { t: Date.parse('2031-01-10T08:00:00Z') }, x = { env, github, clock, sent: [], dead: false };
  // the live bucket
  await env.RESULTS.put('registry.json', JSON.stringify({ v: 1, exams: LIVE.map((i) => exam(i)) }));
  await env.RESULTS.put('csee-2030/s1001.txt', 'old'); await env.RESULTS.put('pages/results/csee/s1001/index.json.gz', gz({ page: { main: 'before' } }));
  await env.RESULTS.put('pages/results/csee/s1001/2030/index.json.gz', gz({ page: { main: '2030 before' } }));
  const indexes = [['pages/results/sitemap-hubs.xml.json.gz', 'hubs-'], ['pages/schools-from-2026/results/sitemap-schools.xml.json.gz', 'schools-'], ['pages/schools-from-2026/results/sitemap.xml.json.gz', '']];
  for (const [k, g] of indexes) await env.RESULTS.put(k, gz({ xml: index(g, LIVE), modified: '2031-01-01' }));
  // the prepared result: its indexes know this exam only, as on GitHub
  const at = `runs/1/out/${JOB}`, put = (name, files) => env.WORK.put(`${at}/${name}`, pack(Object.entries(files).map(([n, d]) => ({ name: n, data: bytes(d) }))));
  x.packed = { [`${EXAM}/meta.json`]: '{"m":1}', [`${EXAM}/list.json`]: '[]', [`${EXAM}/s1001.txt`]: 'S1001 results', [`${EXAM}/s1002.txt`]: 'two' };
  await put('packed-0.bin', { ...x.packed, 'registry.json': '{"v":1,"exams":["ONLY THIS ONE"]}' }); await put('packed-1.bin', { [`${EXAM}/s1003.txt`]: '' });
  await put('pages-0.bin', { 'pages/results/csee/s1001/index.json.gz': gz({ page: { main: 'S1001 all years' } }), 'pages/results/csee/s1001/2031/index.json.gz': gz({ page: { main: 'S1001 2031' } }), 'pages/results/csee/2031/index.json.gz': gz({ page: { main: 'list' } }), [`pages/schools-from-2026/results/sitemap-schools-${EXAM}-1.xml.json.gz`]: gz({ xml: '<urlset/>' }) });
  await put('pages-1.bin', Object.fromEntries(indexes.map(([k, g]) => [k, gz({ xml: index(g, [EXAM]), modified: '2031-01-10' })])));
  await put('older-0.bin', { 'pages/results/csee/s1001/2030/index.json.gz': gz({ page: { main: '2030 with a link to 2031' } }) });
  await put('preview-0.bin', { 'post.html': 'x', 'registry.json': JSON.stringify({ v: 1, exams: [...LIVE.map((i) => exam(i)), exam(EXAM)] }) });
  const files = { [POST]: post, [`assets/posts/${slug}.webp`]: WEBP, [`assets/share/post-${slug}.jpg`]: JPG, [`assets/email/post-${slug}.jpg`]: JPG,
    'site.config.json': CONFIG([...LIVE, EXAM]), 'docs/image-sources.md': '# Pictures\n\n| csee 2031 | luxe gala-right | indigo-amber (2031-01-10) |\n', 'content/results-manifest.json': J({ 'csee-2030': { total: 3 }, [EXAM]: { total: 3 } }, 2),
    '.share-cards.json': J({ note: 'x', cards: { site: { hash: 'DIFFERENT' }, [`post-${slug}`]: { hash: 'n' } } }), '.email-images.json': J({ note: 'x', images: { logo: { hash: 'a' }, [`post:${slug}`]: { hash: 'n' } } }) };
  await put('files-0.bin', files);
  await env.WORK.put(`${at}/result.json`, JSON.stringify({ files: Object.keys(files), school: 's1001', page: { address: `/post/educational/results/${slug}/` }, size: { now: 9, older: 1 } }));
  await env.WORK.put('runs/1/raw/0.bin', 'raw');
  await env.DB.prepare("INSERT INTO necta_runs (id, exam, address, home, state, active, opened, result, created_at, updated_at) VALUES (1, ?, 'a', 'h', 'ready to preview', 1, 1, ?, 1, 1)").bind(EXAM, JOB).run();
  /** The website's own build: main, a while after a commit. */
  x.builds = true;
  x.build = () => { if (x.builds === 'fails') { if (github.commits.length && !github.runs.length) github.addRun(github.head, 'failure'); } else if (x.builds) github.files.set('build.json', JSON.stringify({ commit: github.head })); };
  const store = async (k) => { const o = await env.RESULTS.get(k); return o && new Uint8Array(await o.arrayBuffer()); };
  const site = async (u, init) => {
    if (u.startsWith('https://api.indexnow.org/')) { x.sent.push(JSON.parse(init.body)); return new Response('', { status: 200 }); }
    const p = new URL(u).pathname;
    if (p.startsWith('/results/data/')) { const b = await store(p.slice(14)); return b ? new Response(b) : new Response('', { status: 404 }); }
    if (p.startsWith('/results/')) { const b = await store(`pages${p}index.json.gz`); return b ? new Response(JSON.parse(zlib.gunzipSync(b)).page.main) : new Response('', { status: 404 }); }
    const md = github.files.get(POST);
    return p.includes(slug) && md && !/draft: true/.test(md) ? new Response(`<div data-exam="${EXAM}">`) : new Response('', { status: 404 });
  };
  x.queue = [];
  x.deps = {
    now: () => clock.t, sleep: async (ms) => { clock.t += ms; x.build(); }, fetchImpl: site, start: async (p) => { x.queue.push(p); }, killed: () => x.dead,
    cms: { publishCommit: (w) => publishCommit(x.cmsEnv, w), takeOffCommit: (w) => takeOffCommit(x.cmsEnv, w), siteStage: (w) => siteStage(x.cmsEnv, w) },
  };
  x.cmsEnv = env; x.penv = env;
  x.run = () => getRun(env, 1);
  x.press = () => publishRun(env, 1, JOB, null, clock.t);
  x.main = () => github.files;
  x.live = async () => Object.fromEntries(await Promise.all((await env.RESULTS.list()).objects.map(async ({ key }) => { const b = await store(key); return [key, key.endsWith('.gz') ? zlib.gunzipSync(b).toString() : new TextDecoder().decode(b)]; })));
  let n = 0;
  /** Lives like Cloudflare: the clock once a minute, and the instances it starts, until the run rests. */
  x.drive = async ({ minutes = 200, until = (r) => ['needs attention', 'taken off'].includes(r.state) || r.step === 'done' } = {}) => {
    for (let i = 0; i < minutes; i++) {
      if (until(await x.run())) return;
      try {
        await tick(x.penv, x.deps);
        while (x.queue.length) {
          const p = x.queue.shift(), me = `w${n++}`;
          for (let k = 0; ; k++) { if ((await (p.helper ? help : lead)(x.penv, x.deps, p.id, me)).end) break; if (k === 14 && !p.helper) { await release(x.penv, me); x.queue.push(p); break; } }
        }
      } catch (e) { if (!x.dead) throw e; return 'killed'; }
      clock.t += 60e3; x.build();
    }
    throw new Error(`never ended: ${JSON.stringify(await x.run())}`);
  };
  /** The process is gone at the n-th write (bucket, database or commit), before or after it was done. */
  x.killAt = (at, after) => {
    let w = 0;
    const guard = (counts, f) => async (...a) => {
      if (x.dead) throw new Error('killed');
      const now = counts && ++w === at;
      if (now && !after) { x.dead = true; throw new Error('killed'); }
      const r = await f(...a);
      if (now) { x.dead = true; throw new Error('killed'); }
      return r;
    };
    const bucket = (b) => ({ get: guard(false, b.get), list: guard(false, b.list), head: guard(false, b.head), put: guard(true, b.put), delete: guard(true, b.delete) });
    const wrap = (st) => ({ st, bind: (...a) => wrap(st.bind(...a)), first: guard(false, () => st.first()), all: guard(false, () => st.all()), run: guard(true, () => st.run()) });
    x.penv = { ...env, WORK: bucket(env.WORK), RESULTS: bucket(env.RESULTS), DB: { prepare: (s) => wrap(env.DB.prepare(s)), batch: guard(true, (l) => env.DB.batch(l.map((q) => q.st))) } };
    const real = x.deps.cms;
    x.deps.cms = Object.fromEntries(Object.entries(real).map(([k, f]) => [k, guard(k !== 'siteStage', f)]));
    x.writes = () => w;
    return () => { const was = x.dead; x.dead = false; x.penv = env; x.deps.cms = real; x.queue = []; clock.t += 7 * 60e3; return was; };
  };
  return x;
}
