// The owner's own upload script and the bring-down command against a folder that stands in for the bucket; and the results server's saved copies.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { makeR2 } from '../../cms-worker/test/helpers.mjs';
import { handle } from '../../results-worker/src/index.js';
import { resetShell } from '../../results-worker/src/shell.js';

const TOOLS = path.resolve(import.meta.dirname, '../tools');
const list = (...ids) => JSON.stringify({ v: 1, exams: ids.map((id) => ({ id, cat: id.split('-')[0], year: Number(id.split('-')[1]), key: id })) });
function world(t, { here, live }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'live-tools-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bucket = path.join(dir, 'bucket'), data = path.join(dir, 'results-data'), rclone = path.join(dir, 'rclone');
  for (const [root, ids] of [[bucket, live], [data, here]]) { for (const id of ids) { fs.mkdirSync(path.join(root, id), { recursive: true }); fs.writeFileSync(path.join(root, id, 'meta.json'), `${id}`); } fs.writeFileSync(path.join(root, 'registry.json'), list(...ids)); }
  fs.writeFileSync(path.join(dir, 'site.config.json'), JSON.stringify({ resultsData: { datasets: Object.fromEntries(here.map((i) => [i, {}])) } }));
  fs.writeFileSync(rclone, `#!/bin/sh\nB="${bucket}"\necho "$1" >> "${dir}/calls"\np() { echo "$1" | sed "s#^r2:mayobe-results-data#$B#"; }\ncase "$1" in\n cat) cat "$(p "$2")";;\n copyto) cp "$(p "$2")" "$(p "$3")";;\n copy) mkdir -p "$(p "$3")" && cp -r "$(p "$2")/." "$(p "$3")/.tmp-in" 2>/dev/null || { mkdir -p "$(p "$3")/.tmp-in"; cp -r "$(p "$2")/." "$(p "$3")/.tmp-in"; }; [ "$2" = "${data}" ] && rm "$(p "$3")/.tmp-in/registry.json"; cp -r "$(p "$3")/.tmp-in/." "$(p "$3")"; rm -r "$(p "$3")/.tmp-in";;\nesac\n`, { mode: 0o755 });
  const run = (tool, ...a) => spawnSync(process.execPath, [path.join(TOOLS, tool), ...a], { encoding: 'utf8', env: { ...process.env, RESULTS_ROOT: dir, RCLONE: rclone } });
  const ids = (root) => JSON.parse(fs.readFileSync(path.join(root, 'registry.json'), 'utf8')).exams.map((e) => e.id).sort();
  return { dir, bucket, data, run, ids, calls: () => fs.readFileSync(path.join(dir, 'calls'), 'utf8') };
}
test('the upload script refuses, before it sends anything, when the website would lose an exam', (t) => {
  const x = world(t, { here: ['csee-2025', 'dsee-2025'], live: ['csee-2025', 'csee-2026'] }), r = x.run('r2-rclone-upload.mjs');
  assert.equal(r.status, 1); assert.match(r.stdout, /REFUSED: csee-2026 .*results-bring-down/);
  assert.deepEqual(x.ids(x.bucket), ['csee-2025', 'csee-2026']); assert.equal(x.calls(), 'cat\n');
  const pages = spawnSync('bash', [path.join(TOOLS, 'r2-rclone-pages.sh'), 'run'], { encoding: 'utf8', env: { ...process.env, HOME: x.dir, NODE: process.execPath, RESULTS_ROOT: x.dir, RCLONE: path.join(x.dir, 'rclone') } });
  assert.equal(pages.status, 1); assert.match(pages.stdout, /REFUSED/); assert.doesNotMatch(pages.stdout, /started/);
  fs.writeFileSync(path.join(x.bucket, 'registry.json'), '<html>'); assert.equal(x.run('r2-rclone-upload.mjs').status, 1); // unreadable: refused too
});
test('bring down: the new exam arrives, the list here gets it, and then the upload goes through', (t) => {
  const x = world(t, { here: ['csee-2025', 'dsee-2025'], live: ['csee-2025', 'csee-2026'] });
  assert.match(x.run('results-bring-down.mjs', '--dry-run').stdout, /csee-2026/); assert.deepEqual(x.ids(x.data), ['csee-2025', 'dsee-2025']);
  assert.equal(x.run('results-bring-down.mjs').status, 0);
  assert.deepEqual(x.ids(x.data), ['csee-2025', 'csee-2026', 'dsee-2025']); assert.equal(fs.readFileSync(path.join(x.data, 'csee-2026/meta.json'), 'utf8'), 'csee-2026');
  assert.match(x.run('results-bring-down.mjs').stdout, /here already/);
  assert.equal(x.run('r2-rclone-upload.mjs').status, 1); // still not in site.config.json
  fs.writeFileSync(path.join(x.dir, 'site.config.json'), JSON.stringify({ resultsData: { datasets: { 'csee-2025': {}, 'csee-2026': {}, 'dsee-2025': {} } } }));
  const r = x.run('r2-rclone-upload.mjs'); assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(x.ids(x.bucket), ['csee-2025', 'csee-2026', 'dsee-2025']);
});
test('a stored page that was replaced or removed is never answered from the saved copy', async (t) => {
  const store = new Map(), old = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  t.after(() => { if (old) Object.defineProperty(globalThis, 'caches', old); else delete globalThis.caches; });
  Object.defineProperty(globalThis, 'caches', { configurable: true, writable: true, value: { default: { match: async (k) => store.get(k.url)?.clone(), put: async (k, r) => { store.set(k.url, r); } } } });
  const shell = '<!doctype html><title>%%TITLEFULL%%</title>%%ROBOTS%%%%APPJS%%%%JSONLD%%<main>%%MAIN%%</main>';
  resetShell();
  const RESULTS = makeR2(), env = { RESULTS, ORIGIN: 'https://mayobebros.com', RESULTS_INDEX: 'all', FETCH_SHELL: async () => new Response(shell) };
  const key = 'pages/results/csee/s1001/2031/index.json.gz', page = (main) => zlib.gzipSync(JSON.stringify({ page: { title: 'T', description: 'D', kind: 'year', ok: true, main, year: 2031, jsonld: [] } }));
  const get = async () => { const r = await handle(new Request('https://mayobebros.com/results/csee/s1001/2031/'), env, {}); return [r.status, await r.text()]; };
  await RESULTS.put('registry.json', '{"v":1,"exams":[]}');
  await RESULTS.put(key, page('<p>first</p>')); assert.match((await get())[1], /first/); assert.match((await get())[1], /first/); assert.equal(store.size, 1);
  await RESULTS.put(key, page('<p>second</p>')); assert.match((await get())[1], /second/);
  await RESULTS.delete(key); const [status, text] = await get(); assert.equal(status, 404); assert.doesNotMatch(text, /first|second/);
});
test('pages that were made before an exam went live are refused, those that know it are not', (t) => {
  const x = world(t, { here: ['csee-2025', 'csee-2026'], live: ['csee-2025', 'csee-2026'] }), index = (...ids) => zlib.gzipSync(JSON.stringify({ xml: ids.map((i) => `<loc>https://mayobebros.com/results/sitemap-hubs-${i}-1.xml</loc>`).join('') }));
  const f = 'results/sitemap-hubs.xml.json.gz', made = path.join(x.dir, 'made');
  for (const [root, ids] of [[path.join(x.bucket, 'pages'), ['csee-2025', 'csee-2026']], [made, ['csee-2025']]]) { fs.mkdirSync(path.join(root, 'results'), { recursive: true }); fs.writeFileSync(path.join(root, f), index(...ids)); }
  const r = x.run('r2-rclone-upload.mjs', '--check-pages', made); assert.equal(r.status, 1); assert.match(r.stdout, /REFUSED.*csee-2026/);
  fs.writeFileSync(path.join(made, f), index('csee-2025', 'csee-2026')); assert.equal(x.run('r2-rclone-upload.mjs', '--check-pages', made).status, 0);
  fs.writeFileSync(path.join(x.bucket, 'registry.json'), list('csee-2025')); fs.writeFileSync(path.join(x.bucket, 'pages', f), index('csee-2025')); // taken off meanwhile
  const back = x.run('r2-rclone-upload.mjs', '--check-pages', made); assert.equal(back.status, 1); assert.match(back.stdout, /REFUSED.*csee-2026, which is not on the website/);
  assert.doesNotMatch(x.calls(), /cop/);
});
