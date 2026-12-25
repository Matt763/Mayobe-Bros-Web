// Fast upload of results-data/ to the R2 bucket with rclone (S3 API token, remote "r2"). Replaces r2-upload-results.mjs (wrangler, ~4 objects/s).
// - Which exams: every exam in site.config.json resultsData.datasets that has results-data/<exam>/meta.json (partial exams are not in datasets).
// - Skips files already in the bucket (--checksum: single-part ETag = md5). Safe to run again after more exams are packed.
// - registry.json goes LAST, filtered to the exams that are in the bucket (the Worker never lists an exam whose files are not all there).
// - Refuses, before anything is sent, when the website has an exam that would be lost: the admin app publishes exams too, and this folder does not
//   know them. Then run: node scripts/tools/results-bring-down.mjs
// Run detached: bash scripts/tools/r2-rclone-detached.sh run|status|stop
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { lostExams } from '../lib/registry-merge.mjs';
const ROOT = process.env.RESULTS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..'); // RESULTS_ROOT, RCLONE: the tests
const DATA = path.join(ROOT, 'results-data');
const RCLONE = process.env.RCLONE || path.join(os.homedir(), 'tools', 'rclone');
const BUCKET = 'r2:mayobe-results-data';
const log = (m) => console.log(`${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${m}`);
const cfg = JSON.parse(fs.readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
const exams = Object.keys(cfg.resultsData.datasets || {}).filter((id) => fs.existsSync(path.join(DATA, id, 'meta.json'))).sort();
const reg = JSON.parse(fs.readFileSync(path.join(DATA, 'registry.json'), 'utf8'));
const done = new Set(exams);
const filtered = { ...reg, exams: reg.exams.filter((e) => done.has(e.id)) };
/** The live list, read again right before it is replaced: an exam can go live while the files are copied. */
function refuseLoss() {
  const l = spawnSync(RCLONE, ['cat', `${BUCKET}/registry.json`], { encoding: 'utf8', maxBuffer: 64e6 });
  let lost, live;
  try { live = JSON.parse(l.stdout); lost = lostExams(live, filtered); } catch { log('The live exam list could not be read: nothing was changed'); process.exit(1); }
  if (lost.length) { log(`REFUSED: ${lost.join(', ')} would disappear from the website. Run: node scripts/tools/results-bring-down.mjs, and see that site.config.json lists them (git pull)`); process.exit(1); }
  return live;
}
const live = refuseLoss(), added = lostExams(filtered, live);
const at = process.argv.indexOf('--check-pages');
if (at > 0) { // r2-rclone-pages.sh: pages that were made before the app published an exam have sitemap indexes without it
  const root = process.argv[at + 1], locs = (b) => [...JSON.parse(zlib.gunzipSync(b)).xml.matchAll(/<loc>([^<]+)/g)].map((m) => m[1]);
  for (const f of fs.readdirSync(root, { recursive: true }).map(String).filter((x) => /(^|\/)sitemap(-hubs|-schools)?\.xml\.json\.gz$/.test(x))) {
    const l = spawnSync(RCLONE, ['cat', `${BUCKET}/pages/${f}`], { maxBuffer: 64e6 });
    if (!l.stdout.length) { if (l.status === 0 || l.status === 3) continue; log(`The live ${f} could not be read: nothing was changed`); process.exit(1); } // 3 = there is none
    const made = locs(fs.readFileSync(path.join(root, f)));
    // an exam that was taken off the site must not come back with old pages
    const gone = [...new Set(made.map((u) => /-([a-z]+-\d{4})-\d+\.xml$/.exec(u)?.[1]).filter((id) => id && !live.exams.some((e) => e.id === id)))];
    if (gone.length) { log(`REFUSED: the made pages hold ${gone.join(', ')}, which is not on the website. Upload the exam's data first (r2-rclone-upload.mjs), or make the pages again without it`); process.exit(1); }
    const mine = new Set(made), lost = locs(l.stdout).filter((u) => !mine.has(u));
    if (lost.length) { log(`REFUSED: ${f} would lose ${lost.length} sitemaps, e.g. ${lost[0]}. Make the pages again (scripts/tools/results-prerender.mjs)`); process.exit(1); }
  }
  process.exit(0);
}
const list = path.join(os.tmpdir(), 'r2-rclone-include.txt');
fs.writeFileSync(list, exams.map((id) => `/${id}/**`).join('\n') + '\n');
log(`${exams.length} exams to sync${added.length ? `; NEW on the website: ${added.join(', ')}` : ''}`);
const r = spawnSync(RCLONE, ['copy', DATA, BUCKET, '--include-from', list, '--checksum', '--transfers', '32', '--checkers', '32', '--s3-upload-concurrency', '4',
  '--retries', '5', '--low-level-retries', '20', '--stats', '60s', '--stats-one-line', '-v', '--s3-no-check-bucket'], { stdio: 'inherit' });
if (r.status !== 0) { log(`rclone exit ${r.status}: registry NOT uploaded`); process.exit(1); }
refuseLoss();
const tmp = path.join(os.tmpdir(), 'registry-upload.json');
fs.writeFileSync(tmp, JSON.stringify(filtered));
const g = spawnSync(RCLONE, ['copyto', tmp, `${BUCKET}/registry.json`, '--header-upload', 'Cache-Control: public, max-age=300', '--header-upload', 'Content-Type: application/json', '--s3-no-check-bucket'], { stdio: 'inherit' });
log(g.status === 0 ? `registry.json uploaded with ${filtered.exams.length} of ${reg.exams.length} exams` : 'registry.json FAILED');
process.exit(g.status === 0 ? 0 : 1);
