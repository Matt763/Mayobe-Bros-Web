#!/usr/bin/env node
// Uploads the published past papers to the R2 bucket that papers-worker serves (mayobe-papers), with rclone (the same way as
// scripts/tools/r2-rclone-upload.mjs: remote "r2", S3 API token, ~/tools/rclone).
//   node scripts/tools/r2-upload-papers.mjs                 DRY RUN (the default): checks every file, reads the bucket, prints what would happen, uploads nothing
//   node scripts/tools/r2-upload-papers.mjs --yes           really upload
// Options: --dist <folder>   what to upload (default $PAPERS_DIST or ~/papers-site/dist: pdf/, view/, registry.json)
//          --bucket <name>   (default mayobe-papers)        --rclone <path>   (default $RCLONE or ~/tools/rclone)     --concurrency <n>   parallel transfers (default 4)
//          --limit <n>       only the first n papers and their view files (a trial run; registry.json is not uploaded)
//          --registry-only   only registry.json (after the files are in the bucket)
//          --dry             accepted, same as the default
// What it guarantees:
// - Only three kinds of file can go up: pdf/<16 hex>.pdf, view/<16 hex>.mbv and registry.json. Any other file or folder in dist stops everything, in a dry run too.
// - A PDF must be a real PDF whose first 16 hex of sha256 equal its name (the name of a STAMPED file, the watermarked one), and, when the stamper's
//   data/stamped.json is next to dist, it must be a file that the stamper published and NOT one of its clean "base" files. So a clean file cannot be uploaded by mistake.
// - Every .mbv has its .pdf; every registry entry has its .pdf and a valid page path; every .pdf is in the registry.
// - Resumable and safe to repeat: a file is skipped when the bucket already holds it with the same size and checksum. Nothing in the bucket is ever deleted.
// - registry.json goes LAST, and only after a second look at the bucket shows every file there.
// Credentials: rclone's own config (`rclone config`, remote named r2, type s3, provider Cloudflare, endpoint https://<account id>.r2.cloudflarestorage.com). Nothing is read or printed here.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { PAGE_RE } from '../../papers-worker/src/index.js';

const argv = process.argv.slice(2);
const FLAGS = new Set(['--yes', '--dry', '--registry-only']);
const OPTS = new Set(['--dist', '--bucket', '--rclone', '--concurrency', '--limit']);
for (let i = 0; i < argv.length; i++) {
  if (FLAGS.has(argv[i])) continue;
  if (OPTS.has(argv[i]) && i + 1 < argv.length && !argv[i + 1].startsWith('--')) { i++; continue; }
  console.error(`Unknown or incomplete option: ${argv[i]}\nSee the top of scripts/tools/r2-upload-papers.mjs.`);
  process.exit(2);
}
const opt = (n, d) => { const i = argv.indexOf(n); return i > -1 ? argv[i + 1] : d; };
const YES = argv.includes('--yes') && !argv.includes('--dry');
const DIST = path.resolve(opt('--dist', process.env.PAPERS_DIST || path.join(os.homedir(), 'papers-site', 'dist')));
const BUCKET = opt('--bucket', 'mayobe-papers');
const RCLONE = opt('--rclone', process.env.RCLONE || path.join(os.homedir(), 'tools', 'rclone'));
const CONC = Math.max(1, Number(opt('--concurrency', 4)) || 4);
const LIMIT = opt('--limit', '') === '' ? 0 : Math.max(1, Number(opt('--limit')) || 0);
const REGISTRY_ONLY = argv.includes('--registry-only');
const TYPES = { pdf: 'application/pdf', view: 'application/octet-stream', registry: 'application/json' };
const CACHE = { pdf: 'public, max-age=31536000, immutable', view: 'public, max-age=31536000, immutable', registry: 'public, max-age=300' };
const log = (m = '') => console.log(m);
const fmt = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} bytes`);

/* ---------- 1. check every file ---------- */
const errors = [];
const warnings = [];
const bad = (m) => errors.push(m);
const list = (dir) => { try { return fs.readdirSync(dir, { withFileTypes: true }); } catch { return null; } };

const top = list(DIST);
if (!top) { console.error(`No such folder: ${DIST}`); process.exit(1); }
for (const e of top) if (!['pdf', 'view', 'registry.json'].includes(e.name)) bad(`${DIST}/${e.name}: not part of what is published (only pdf/, view/ and registry.json may be in the folder)`);

const pdfs = new Map(); // hash -> { rel, file, size, md5 }
const views = new Map();
function scan(sub, ext, into) {
  const entries = list(path.join(DIST, sub));
  if (!entries) { bad(`${DIST}/${sub}/ is missing`); return; }
  const re = new RegExp(`^([0-9a-f]{16})\\.${ext}$`);
  for (const e of entries) {
    const m = re.exec(e.name);
    if (!m || !e.isFile()) { bad(`${sub}/${e.name}: not a file named <16 hex>.${ext}`); continue; }
    const file = path.join(DIST, sub, e.name);
    const bytes = fs.readFileSync(file);
    if (!bytes.length) { bad(`${sub}/${e.name}: empty`); continue; }
    if (ext === 'pdf') {
      if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') bad(`${sub}/${e.name}: does not start with %PDF-`);
      const sha = crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
      if (sha !== m[1]) bad(`${sub}/${e.name}: its sha256 starts with ${sha}, not with its name (a stamped file is named after its own checksum; is this a clean or edited file?)`);
    }
    into.set(m[1], { rel: `${sub}/${e.name}`, file, size: bytes.length, md5: crypto.createHash('md5').update(bytes).digest('hex') });
  }
}
scan('pdf', 'pdf', pdfs);
scan('view', 'mbv', views);
for (const h of views.keys()) if (!pdfs.has(h)) bad(`view/${h}.mbv has no pdf/${h}.pdf`);

// registry.json
let registry = null, registryBytes = null;
try {
  registryBytes = fs.readFileSync(path.join(DIST, 'registry.json'));
  registry = JSON.parse(registryBytes.toString('utf8'));
  if (!registry || typeof registry !== 'object' || Array.isArray(registry)) throw new Error('not an object');
} catch (e) { bad(`registry.json: ${e.code === 'ENOENT' ? 'missing' : 'cannot be read as JSON (' + e.message + ')'}`); registry = null; }
if (registry) {
  for (const [k, v] of Object.entries(registry)) {
    if (!/^[0-9a-f]{16}$/.test(k)) { bad(`registry.json: "${k}" is not a 16 hex name`); continue; }
    if (typeof v !== 'string' || !PAGE_RE.test(v)) bad(`registry.json: ${k} -> ${JSON.stringify(v)} is not a /past-papers/<exam>/<subject>/<year>/ path`);
    if (!pdfs.has(k)) bad(`registry.json lists ${k} but pdf/${k}.pdf is not in the folder`);
  }
  for (const h of pdfs.keys()) if (!Object.hasOwn(registry, h)) bad(`pdf/${h}.pdf is not in registry.json (its Link header and page would be missing)`);
}

// the stamper's record: no clean ("base") file may be here
const stampedFile = [path.join(DIST, 'data', 'stamped.json'), path.join(DIST, '..', 'data', 'stamped.json')].find((f) => fs.existsSync(f));
if (stampedFile) {
  try {
    const docs = Object.values(JSON.parse(fs.readFileSync(stampedFile, 'utf8')).docs || {});
    const served = new Set(docs.map((d) => d.file)), clean = new Set(docs.map((d) => d.base).filter(Boolean));
    for (const h of pdfs.keys()) {
      if (clean.has(h) && !served.has(h)) bad(`pdf/${h}.pdf is a CLEAN file (a "base" id in ${stampedFile}); only stamped files may be uploaded`);
      else if (!served.has(h)) bad(`pdf/${h}.pdf is not a file the stamper published (${stampedFile})`);
    }
  } catch (e) { bad(`${stampedFile} cannot be read: ${e.message}`); }
} else warnings.push('data/stamped.json was not found next to the folder: the check against clean files used only the name, the %PDF- start and the checksum');

log(`${YES ? 'UPLOAD' : 'DRY RUN (nothing is uploaded; add --yes)'}   folder ${DIST}   bucket r2:${BUCKET}`);
log(`found ${pdfs.size} pdf (${fmt([...pdfs.values()].reduce((s, f) => s + f.size, 0))}), ${views.size} view (${fmt([...views.values()].reduce((s, f) => s + f.size, 0))}), registry ${registryBytes ? fmt(registryBytes.length) : 'none'}${registry ? `, ${Object.keys(registry).length} entries` : ''}`);
for (const w of warnings) log(`warning: ${w}`);
if (errors.length) {
  log(`\n${errors.length} problem(s). NOTHING was uploaded and nothing will be until they are fixed:`);
  for (const e of errors.slice(0, 40)) log(`  - ${e}`);
  if (errors.length > 40) log(`  ... and ${errors.length - 40} more`);
  process.exit(1);
}

/* ---------- 2. look at the bucket ---------- */
function rclone(args) { return spawnSync(RCLONE, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); }
function remoteListing() {
  const r = rclone(['lsjson', '-R', '--files-only', '--hash', '--no-modtime', '--no-mimetype', '--s3-no-check-bucket', `r2:${BUCKET}`]);
  if (r.error) throw new Error(`cannot run ${RCLONE} (${r.error.code || r.error.message})`);
  if (r.status === 3) return new Map(); // directory not found: nothing there yet
  if (r.status !== 0) throw new Error(`rclone lsjson failed (exit ${r.status}): ${String(r.stderr).trim().split('\n').slice(-2).join(' | ')}`);
  return new Map(JSON.parse(r.stdout || '[]').map((o) => [o.Path, { size: o.Size, md5: o.Hashes && o.Hashes.md5 }]));
}
let remote;
try { remote = remoteListing(); } catch (e) {
  if (YES) { log(`\nCannot read the bucket: ${e.message}\nNothing was uploaded.`); process.exit(1); }
  log(`\nwarning: cannot read the bucket (${e.message}); this dry run assumes it is empty.`);
  remote = new Map();
}
const same = (f) => { const r = remote.get(f.rel); return !!r && r.size === f.size && (!r.md5 || r.md5 === f.md5); };

let hashes = [...pdfs.keys()].sort();
if (LIMIT) hashes = hashes.slice(0, LIMIT);
const jobs = { pdf: [], view: [] };
const skipped = { pdf: 0, view: 0 };
if (!REGISTRY_ONLY) {
  for (const h of hashes) {
    for (const [kind, map] of [['pdf', pdfs], ['view', views]]) {
      const f = map.get(h);
      if (!f) continue;
      (same(f) ? (skipped[kind]++, []) : jobs[kind]).push(f);
    }
  }
}
const bytesOf = (a) => a.reduce((s, f) => s + f.size, 0);
log('');
log(`would upload: ${jobs.pdf.length} pdf (${fmt(bytesOf(jobs.pdf))}), ${jobs.view.length} view (${fmt(bytesOf(jobs.view))})`);
log(`skipped, already in the bucket with the same size and checksum: ${skipped.pdf} pdf, ${skipped.view} view`);
const known = new Set([...pdfs.values(), ...views.values()].map((f) => f.rel).concat('registry.json'));
const extra = [...remote.keys()].filter((k) => !known.has(k));
if (extra.length) log(`in the bucket but not in the folder: ${extra.length} (this script never deletes anything)`);
const regSame = registryBytes && remote.get('registry.json') && remote.get('registry.json').size === registryBytes.length && remote.get('registry.json').md5 === crypto.createHash('md5').update(registryBytes).digest('hex');
const sendRegistry = !LIMIT;
log(sendRegistry ? `registry.json: ${regSame ? 'already in the bucket, unchanged' : 'would be uploaded last'}` : 'registry.json: not uploaded with --limit (use --registry-only when the files are in)');
if (!YES) { log('\nDRY RUN: nothing was uploaded. Run again with --yes to upload.'); process.exit(0); }

/* ---------- 3. upload ---------- */
const common = ['--s3-no-check-bucket', '--retries', '5', '--low-level-retries', '20', '--stats', '30s', '--stats-one-line', '-v'];
function upload(kind) {
  const files = jobs[kind];
  if (!files.length) return true;
  const listFile = path.join(os.tmpdir(), `r2-papers-${process.pid}-${kind}.txt`);
  fs.writeFileSync(listFile, files.map((f) => f.rel).join('\n') + '\n');
  log(`\nuploading ${files.length} ${kind} file(s), ${CONC} at a time...`);
  const r = spawnSync(RCLONE, ['copy', DIST, `r2:${BUCKET}`, '--files-from', listFile, '--checksum', '--transfers', String(CONC), '--checkers', String(CONC),
    '--header-upload', `Content-Type: ${TYPES[kind]}`, '--header-upload', `Cache-Control: ${CACHE[kind]}`, ...common], { stdio: 'inherit' });
  fs.rmSync(listFile, { force: true });
  return r.status === 0;
}
if (!REGISTRY_ONLY) {
  for (const kind of ['pdf', 'view']) if (!upload(kind)) { log(`\nrclone failed while uploading ${kind} files. registry.json was NOT uploaded. Run the same command again: it continues where it stopped.`); process.exit(1); }
}

// a second look at the bucket: every file the registry names must be there before the registry goes up
let after;
try { after = remoteListing(); } catch (e) { log(`\nCannot read the bucket again: ${e.message}\nregistry.json was NOT uploaded.`); process.exit(1); }
const missing = [...pdfs.values()].filter((f) => !LIMIT || hashes.includes(path.basename(f.rel, '.pdf'))).filter((f) => !after.get(f.rel) || after.get(f.rel).size !== f.size).map((f) => f.rel);
if (REGISTRY_ONLY) { const lacking = Object.keys(registry).filter((h) => !after.has(`pdf/${h}.pdf`)); missing.push(...lacking.map((h) => `pdf/${h}.pdf`)); }
if (missing.length) { log(`\n${missing.length} file(s) are not in the bucket yet (${missing.slice(0, 3).join(', ')}...). registry.json was NOT uploaded.`); process.exit(1); }
if (sendRegistry) {
  const g = spawnSync(RCLONE, ['copyto', path.join(DIST, 'registry.json'), `r2:${BUCKET}/registry.json`, '--header-upload', `Content-Type: ${TYPES.registry}`, '--header-upload', `Cache-Control: ${CACHE.registry}`, '--s3-no-check-bucket'], { stdio: 'inherit' });
  if (g.status !== 0) { log('\nregistry.json FAILED to upload. Run the same command again.'); process.exit(1); }
  log('\nregistry.json uploaded (last).');
}
log('done.');
