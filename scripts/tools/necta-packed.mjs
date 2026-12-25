// The packed results of the years that are on the site, in bundles for the private bucket (packed/<exam>/<n>.bin): the preparation of a new year
// needs last year's figures and the lists of every year of that exam.
//   node scripts/tools/necta-packed.mjs --out DIR [--exam psle-2026 ...]      (reads results-data/; uploads nothing)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundlesOf } from '../necta-runner.mjs';

const a = process.argv.slice(2), out = a[a.indexOf('--out') + 1], only = a.flatMap((x, i) => (a[i - 1] === '--exam' ? [x] : []));
const data = process.env.RESULTS_DATA || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../results-data');
if (!a.includes('--out') || !out) throw new Error('--out DIR is needed');
for (const id of fs.readdirSync(data).filter((f) => /^[a-z]+-\d{4}$/.test(f) && (!only.length || only.includes(f)))) {
  let n = 0;
  fs.mkdirSync(path.join(out, id), { recursive: true });
  for (const b of bundlesOf(path.join(data, id))) fs.writeFileSync(path.join(out, id, `${n++}.bin`), b);
  console.log(id, n);
}
