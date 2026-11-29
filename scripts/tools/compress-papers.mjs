#!/usr/bin/env node
// compress-papers.mjs: command line for shrinking the past-paper PDFs without a visible change (the work itself is done by
// compress-papers.py next to this file; read its header for what is done to each file and how the gate decides).
//
//   node scripts/tools/compress-papers.mjs run [--workers 8] [--out DIR] [--ids FILE] [--limit N]
//        compress every PDF of the owner's papers project (read-only) into ~/papers-pdf-compressed/out/<same id>.pdf;
//        resumable (files already in the results file are skipped), results in ~/papers-pdf-compressed/results.jsonl,
//        progress in ~/papers-pdf-compressed/progress.log. A file that fails the gate or is not 3% smaller is copied unchanged.
//   node scripts/tools/compress-papers.mjs one <id> [<id> ...]      one file, prints the result row (output in out-test/)
//   node scripts/tools/compress-papers.mjs report [--out DIR]       totals per kind, exam and technique -> report-numbers.md
//   node scripts/tools/compress-papers.mjs verify [--sample N] [--dir DIR] [--results FILE]
//        opens compressed files with the same pdf.js version the site's reader uses (6.5.438) and compares the pages with the
//        originals; prints one line per file and a verdict.
//   preview with the compressed files:  PAPERS_PDF_DIR=~/papers-pdf-compressed/out node scripts/serve.mjs 8001
//
// Needs (all already installed under ~/papers-work/tools): a Python with pikepdf, PyMuPDF, Pillow, numpy, fontTools; mozjpeg built
// into ~/papers-pdf-compressed/tools/bin (mozcjpeg, mozjpegtran); opj_compress on PATH. Nothing is uploaded or moved.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = os.homedir();
const ENV_DIR = process.env.PAPERS_ENV || path.join(HOME, 'papers-work', 'tools', 'env-pdf');
const PY = process.env.PAPERS_PY || path.join(ENV_DIR, 'bin', 'python');
const ROOT = process.env.PAPERS_OUT_ROOT || path.join(HOME, 'papers-pdf-compressed');
const OWNER = process.env.PAPERS_OWNER || '/run/media/mclean/New Volume/MY WEBSITE PROJECTS/Mayobe Results Website';
const SRC = process.env.PAPERS_SRC_PDF || path.join(OWNER, 'public', 'pdf');
const NODE_DEPS = process.env.PAPERS_NODE_DEPS || path.join(HOME, 'papers-work', 'tools', 'node-deps');

const [cmd, ...rest] = process.argv.slice(2);

function python(args) {
  const env = { ...process.env, PATH: `${path.join(ENV_DIR, 'bin')}:${process.env.PATH}` };
  const r = spawnSync(PY, [path.join(HERE, 'compress-papers.py'), ...args], { stdio: 'inherit', env });
  process.exit(r.status ?? 1);
}

function opt(name, def) {
  const i = rest.indexOf(`--${name}`);
  return i >= 0 ? rest[i + 1] : def;
}

/* ---------------------------------------------------------------- verify: the site's own pdf.js */
async function verify() {
  const dir = opt('dir', path.join(ROOT, 'out'));
  const sample = Number(opt('sample', 40));
  const lib = await import(pathToFileURL(path.join(NODE_DEPS, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href);
  const standardFontDataUrl = path.join(NODE_DEPS, 'node_modules/pdfjs-dist/standard_fonts') + '/';
  const wasmUrl = path.join(NODE_DEPS, 'node_modules/pdfjs-dist/wasm') + '/';
  const resultsFile = opt('results', path.join(ROOT, 'results.jsonl'));
  const rows = fs.existsSync(resultsFile)
    ? fs.readFileSync(resultsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.status === 'compressed')
    : [];
  // the biggest savings, the biggest files and an even spread, so every technique is looked at
  const byId = new Map(rows.map((r) => [r.id, r]));
  const ids = [];
  const take = (list) => { for (const r of list) if (ids.length < sample && !ids.includes(r.id)) ids.push(r.id); };
  const pool = [...byId.values()];
  take([...pool].sort((a, b) => b.orig - a.orig).slice(0, Math.ceil(sample / 4)));
  take([...pool].sort((a, b) => (a.new / a.orig) - (b.new / b.orig)).slice(0, Math.ceil(sample / 4)));
  const rnd = [...pool].sort(() => Math.random() - 0.5);
  take(rnd);
  const warnings = [];
  const origLog = console.log;
  let bad = 0;
  const read = async (file) => {
    const data = new Uint8Array(fs.readFileSync(file));
    const task = lib.getDocument({ data, standardFontDataUrl, wasmUrl, verbosity: 1, isEvalSupported: false, useSystemFonts: false });
    const doc = await task.promise;
    doc.task = task;
    return doc;
  };
  const gray = (img) => {
    const n = img.width * img.height; const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (img.data[4 * i] * 77 + img.data[4 * i + 1] * 151 + img.data[4 * i + 2] * 28) >> 8;
    return out;
  };
  const render = async (doc, n) => {
    const page = await doc.getPage(n);
    const vp = page.getViewport({ scale: 1.2 });
    const cc = doc.canvasFactory.create(Math.ceil(vp.width), Math.ceil(vp.height));
    cc.context.fillStyle = '#fff';
    cc.context.fillRect(0, 0, cc.canvas.width, cc.canvas.height);
    await page.render({ canvasContext: cc.context, viewport: vp, canvas: cc.canvas }).promise;
    const img = cc.context.getImageData(0, 0, cc.canvas.width, cc.canvas.height);
    const g = gray(img);
    const text = (await page.getTextContent()).items.map((i) => i.str).join('').replace(/\s+/g, '');
    return { g, w: cc.canvas.width, h: cc.canvas.height, text };
  };
  for (const id of ids) {
    const row = byId.get(id);
    const before = warnings.length;
    console.log = (...a) => { const s = a.join(' '); if (/^Warning:/.test(s)) warnings.push(`${id}: ${s.slice(0, 140)}`); else origLog(...a); };
    let line;
    try {
      const a = await read(path.join(SRC, `${id}.pdf`));
      const b = await read(path.join(dir, `${id}.pdf`));
      if (a.numPages !== b.numPages) throw new Error(`pages ${a.numPages} vs ${b.numPages}`);
      let worst = 0; let mean = 0; let count = 0; let textOk = true;
      for (const n of [1, Math.ceil(a.numPages / 2), a.numPages].filter((v, i, arr) => arr.indexOf(v) === i)) {
        const ra = await render(a, n); const rb = await render(b, n);
        if (ra.w !== rb.w || ra.h !== rb.h) throw new Error(`page ${n} size differs`);
        let sum = 0; for (let i = 0; i < ra.g.length; i++) sum += Math.abs(ra.g[i] - rb.g[i]);
        const mad = sum / ra.g.length; mean += mad; count++; worst = Math.max(worst, mad);
        if (ra.text !== rb.text) textOk = false;
      }
      mean /= count;
      const flag = worst > 6 || !textOk || warnings.length > before;
      if (flag) bad++;
      line = `${flag ? 'CHECK' : 'ok   '} ${id} ${(row.orig / 1e3).toFixed(0).padStart(6)} KB -> ${(row.new / 1e3).toFixed(0).padStart(6)} KB  pages ${a.numPages}  mean abs diff ${mean.toFixed(2)} worst ${worst.toFixed(2)}  text ${textOk ? 'same' : 'DIFFERENT'}${warnings.length > before ? '  warnings ' + (warnings.length - before) : ''}`;
      await a.task.destroy(); await b.task.destroy();
    } catch (e) {
      bad++;
      line = `FAIL  ${id}: ${e.message}`;
    } finally {
      console.log = origLog;
    }
    console.log(line);
  }
  if (warnings.length) { console.log('\npdf.js warnings:'); for (const w of warnings.slice(0, 20)) console.log('  ' + w); }
  console.log(`\n${ids.length} files opened with pdf.js ${lib.version || ''}: ${ids.length - bad} fine, ${bad} to look at`);
  process.exit(bad ? 2 : 0);
}

switch (cmd) {
  case 'run': case 'one': case 'report': python([cmd, ...rest]); break;
  case 'verify': await verify(); break;
  default:
    console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').filter((l) => l.startsWith('//')).map((l) => l.slice(3)).join('\n'));
    process.exit(cmd ? 1 : 0);
}
