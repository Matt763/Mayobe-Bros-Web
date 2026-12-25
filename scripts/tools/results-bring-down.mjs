// Brings the exams that the admin app published down into results-data/, so that this folder knows every exam that is live.
//   node scripts/tools/results-bring-down.mjs            (--dry-run: only says which)
// Reads the live bucket and changes nothing there. An exam that is here already is not touched. The exam list here gets the new entries last, when
// every file of an exam is down, so an interrupted run is simply started again.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mergeRegistry } from '../lib/registry-merge.mjs';

const ROOT = process.env.RESULTS_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = path.join(ROOT, 'results-data'), LIST = path.join(DATA, 'registry.json');
const RCLONE = process.env.RCLONE || path.join(os.homedir(), 'tools', 'rclone'), BUCKET = 'r2:mayobe-results-data';
const stop = (m) => { console.error(m); process.exit(1); };
const cat = spawnSync(RCLONE, ['cat', `${BUCKET}/registry.json`], { encoding: 'utf8', maxBuffer: 64e6 });
let live;
try { live = JSON.parse(cat.stdout); if (!live.exams.length) throw new Error('empty'); } catch { stop('The live exam list could not be read. Nothing was changed.'); }
const here = () => JSON.parse(fs.readFileSync(LIST, 'utf8')), known = new Set(here().exams.map((e) => e.id));
const missing = live.exams.filter((e) => !known.has(e.id) || !fs.existsSync(path.join(DATA, e.id, 'meta.json')));
if (!missing.length) { console.log('Every exam that is live is here already.'); process.exit(0); }
console.log(`Live but not here: ${missing.map((e) => e.id).join(', ')}`);
if (process.argv.includes('--dry-run')) process.exit(0);
for (const e of missing) {
  if (!/^[a-z]+-\d{4}$/.test(e.id)) stop(`Strange exam in the live list: ${e.id}`);
  const r = spawnSync(RCLONE, ['copy', `${BUCKET}/${e.id}`, path.join(DATA, e.id), '--checksum', '--transfers', '32', '--checkers', '32', '--retries', '5'], { stdio: ['ignore', 'inherit', 'inherit'] });
  if (r.status !== 0 || !fs.existsSync(path.join(DATA, e.id, 'meta.json'))) stop(`${e.id} did not come down completely. Run this again.`);
  const tmp = `${LIST}.new`;
  fs.writeFileSync(tmp, JSON.stringify(mergeRegistry(here(), e)));
  fs.renameSync(tmp, LIST);
  console.log(`${e.id} is here now`);
}
