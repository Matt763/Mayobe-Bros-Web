// The preparation on GitHub (.github/workflows/necta-prepare.yml): takes one downloaded exam from the downloader (necta-worker/src/runner-api.js),
// prepares it with scripts/necta-run.mjs and sends the result back to the private bucket. It holds no key: every request carries GitHub's own
// signed pass. It publishes nothing. The log of this public repository gets step names and counts only; the details of a fault go to the bucket.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { prepare } from './necta-run.mjs';
import { cachePathFor } from './lib/necta-fetch.mjs';
import { pack, unpack } from './lib/bundle.mjs';

const PART = 50e6;
const FAULT = 'The preparation stopped because of a fault in the program. Copy the details for Claude.';
export const stateOf = (step) => (/^(Downloading|Reading)/.test(step) ? 'checking' : /^(Packing|Comparing)/.test(step) ? 'preparing' : 'making the post');

/** The run was paused, cancelled or given to another job. */
class Gone extends Error {}

/** All files of a folder in bundles of at most `max` bytes, one at a time. */
export function* bundlesOf(root, max = PART) {
  if (!fs.existsSync(root)) return; // e.g. no older years
  let entries = [], size = 0;
  for (const f of fs.readdirSync(root, { recursive: true }).sort()) {
    const p = path.join(root, f);
    if (!fs.statSync(p).isFile()) continue;
    const data = fs.readFileSync(p);
    if (entries.length && size + data.length > max) { yield pack(entries); entries = []; size = 0; }
    entries.push({ name: f.split(path.sep).join('/'), data });
    size += data.length + f.length + 40;
  }
  if (entries.length) yield pack(entries);
}
/** Writes a bundle's file inside `root`, never outside. */
function put(root, name, data) {
  const to = path.resolve(root, name);
  if (!to.startsWith(path.resolve(root) + path.sep)) throw new Error('A bundle holds a file outside its folder');
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.writeFileSync(to, data);
}

export async function runJob({ base, run, job, pass, dir, site, live, fetchImpl = fetch, wait = (ms) => new Promise((r) => setTimeout(r, ms)), prepareImpl = prepare, log = console.log, beatMs = 60e3, more = {} }) {
  const call = async (method, what, body, type = 'application/octet-stream') => {
    for (let i = 0; ; i++) {
      let r;
      try {
        r = await fetchImpl(`${base}/necta-run/${run}/${what}`, { method, body, signal: AbortSignal.timeout(300e3), headers: { authorization: `Bearer ${await pass()}`, 'x-job': job, ...(body ? { 'content-type': type } : {}) } });
      } catch (e) { if (i === 4) throw new Error(`The downloader does not answer (${what.split('/')[0]})`); await wait(5000 * (i + 1)); continue; }
      if (r.ok) return r;
      if (r.status === 409) throw new Gone();
      if (r.status < 500 || i === 4) throw new Error(`The downloader answered ${r.status} (${what.split('/')[0]})`);
      await wait(5000 * (i + 1));
    }
  };
  const say = (what, o) => call('POST', what, JSON.stringify(o), 'application/json');
  let state = 'checking', gone = false;
  const timer = setInterval(() => { say('step', { state }).catch((e) => { gone ||= e instanceof Gone; }); }, beatMs);
  timer.unref?.();
  try {
    const info = await (await call('GET', 'info')).json();
    log(`${info.exam}: ${info.raw.length} bundles of pages, ${info.packed.length} bundles of other years`);
    const [cat, year] = info.exam.split('-');
    const source = path.join(dir, 'source', cat, year), others = path.join(dir, 'others');
    const order = (f) => (f === 'index.bin' ? -1 : parseInt(f, 10));
    for (const f of info.raw.sort((a, b) => order(a) - order(b))) {
      for (const e of unpack(new Uint8Array(await (await call('GET', `raw/${f}`)).arrayBuffer()))) {
        const to = cachePathFor(source, e.name);
        if (e.extra === 404) fs.rmSync(to, { force: true }); else put(source, path.relative(source, to), e.data);
      }
    }
    fs.mkdirSync(others, { recursive: true });
    for (const f of info.packed) {
      const id = f.split('/')[0]; // a bundle this program published itself (necta-publish) names its files with the exam's folder, and holds its own exam list
      for (const e of unpack(new Uint8Array(await (await call('GET', `packed/${f}`)).arrayBuffer()))) if (e.name !== 'registry.json') put(path.join(others, id), e.name.startsWith(`${id}/`) ? e.name.slice(id.length + 1) : e.name, e.data);
    }
    const report = await prepareImpl({
      index: info.address, run: dir, site, others, live, looks: info.looks, label: info.label ?? null, accepted: info.accepted, cover: info.cover, date: new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10), ...more,
      log: (l) => log(String(l).replace(/^(\s*\S+\s+[^:]*):[\s\S]*$/, '$1')), // the name of a check and how it ended, never its figures: they are not published yet
      onStep: async (name) => { state = stateOf(name); if (gone) throw new Gone(); await say('step', { state }); },
    });
    if (gone) throw new Gone();
    if (report.ok) for (const [root, name] of [['site', 'files'], ['packed', 'packed'], ['pages', 'pages'], ['older', 'older'], ['preview', 'preview']]) { let n = 0; for (const b of bundlesOf(path.join(dir, root))) await call('PUT', `out/${name}-${n++}.bin`, b); }
    const strange = path.join(dir, 'unknown-layout.txt');
    if (fs.existsSync(strange)) await call('PUT', 'out/unknown-layout.txt', fs.readFileSync(strange));
    await call('PUT', 'out/result.json', fs.readFileSync(path.join(dir, 'result.json')));
    await say('end', report.ok ? { ok: true } : { ok: false, text: report.attention.slice(0, 300), ask: report.ask || '' });
    log(report.ok ? 'READY' : 'NEEDS ATTENTION');
    return report.ok ? 'ready' : 'attention';
  } catch (e) {
    if (gone || e instanceof Gone) { log('The run was paused, cancelled or started again elsewhere.'); return 'gone'; }
    log('BROKEN: see the details in the app');
    const fault = `${e.message}\n${e.stderr ? String(e.stderr).slice(-3000) : ''}`;
    try { await call('PUT', 'out/result.json', JSON.stringify({ ok: false, fault })); await say('end', { ok: false, text: FAULT }); } catch { /* the run is asked about again after 30 minutes */ }
    return 'broken';
  } finally { clearInterval(timer); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const { run, job } = JSON.parse(fs.readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')).client_payload;
  const url = process.env.ACTIONS_ID_TOKEN_REQUEST_URL, token = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  delete process.env.ACTIONS_ID_TOKEN_REQUEST_URL; delete process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN; // the tools started below cannot ask for a pass
  let have = { at: 0, value: '' };
  const pass = async () => {
    if (Date.now() - have.at > 120e3) {
      const r = await fetch(`${url}&audience=mayobe-necta`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30e3) });
      if (!r.ok) throw new Error('GitHub gave no pass');
      have = { at: Date.now(), value: (await r.json()).value };
    }
    return have.value;
  };
  const dir = fs.mkdtempSync(path.join(process.env.RUNNER_TEMP, 'necta-'));
  const end = await runJob({ base: 'https://mayobebros.com', run: Number(run), job: String(job), pass, dir, site: process.cwd() });
  process.exit(end === 'broken' ? 1 : 0);
}
