// One exam, from its address on NECTA to a prepared result with every check, on any machine with this checkout, Node, Chromium and cwebp.
//
//   node scripts/necta-run.mjs --index https://matokeo.necta.go.tz/results/2026/ftna/ftna.htm --run DIR --others DIR [--site DIR]
//        [--date YYYY-MM-DD] [--cover N] [--live URL] [--replay DIR]
//
// --run     everything this run makes. Run the same command again to go on where it stopped: a page that was saved is never asked for again.
// --others  the packed files of the exam's other years (<exam>/meta.json, *.txt ...): last year's figures and the school pages need them.
// --site    the checkout in which the post, its pictures and the search pages are made (default: this one). Its files are changed, never
//           committed, so every run needs a clean one: a run that broke after the post was made goes on in a fresh checkout.
// --replay  a folder of saved raw pages that stands in for NECTA. Nothing is asked of NECTA, and the clock is not the real one.
// Nothing is uploaded, committed or published here. DIR/result.json says what was made and how each check ended; exit 0 = every check passed,
// 3 = a check failed ("needs attention"), 1 = the run itself broke.
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runImport } from './necta-import.mjs';
import { examDef } from './lib/necta-exams.mjs';
import { RateLimiter } from './lib/necta-fetch.mjs';
import { decodeBuffer } from './lib/necta-parse.mjs';
import { mergeRegistry } from './lib/results-registry.mjs';
import { layoutOf, layoutReport, readRaw, comparePupils } from './lib/results-recheck.mjs';
import * as C from './lib/results-checks.mjs';
import { addExam, addSection, CATEGORIES_FILE, EXAMS_FILE, heroOf, labelCard, okLabel } from './lib/results-exams.mjs';
import { decodeCentre, decodeHeader, stats } from '../js/results-codec.js';

const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = 'https://mayobebros.com/results/data';
const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (d !== undefined) return d; throw e; } };
const writeJson = (f, o) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(o, null, 1) + '\n'); fs.renameSync(f + '.tmp', f); };
const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

net.setDefaultAutoSelectFamilyAttemptTimeout(5000); // Node gives an address only 250 ms, too little on a slow line
async function getJson(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(30e3) });
      if (!r.ok) throw new Error(`answered ${r.status}`);
      return await r.json();
    } catch (e) { if (i === 3) throw new Error(`The live exam list could not be read (${e.cause?.code || e.message})`); await sleepReal(2000 * (i + 1)); }
  }
}

/** Raised when a check fails: the run ends at "needs attention" with the check's sentence. */
class Attention extends Error { constructor(text, ask = '') { super(text); this.ask = ask; } }

/** NECTA's answers from a folder of saved pages, with a clock that jumps instead of waiting. */
export function replayOf(dir, def) {
  let t = Date.now();
  const base = new URL(def.baseDir).pathname;
  return {
    now: () => t, sleep: async (ms) => { t += ms; },
    fetchImpl: async (u) => {
      const p = decodeURIComponent(new URL(String(u)).pathname);
      const file = path.join(dir, p.startsWith(base) ? p.slice(base.length) : '_none') + '.gz';
      return file.startsWith(dir) && fs.existsSync(file) ? new Response(zlib.gunzipSync(fs.readFileSync(file))) : new Response('', { status: 404 });
    },
  };
}

/** The cover is drawn with these; with another font in their place it would look different and no check would see it. */
export async function checkFonts(match = async (f) => (await run('fc-match', ['-f', '%{family}', f])).stdout) {
  for (const f of ['Lato', 'Liberation Serif', 'Liberation Sans Narrow', 'Noto Sans']) {
    const got = await match(f);
    if (!got.split(',').some((x) => x.trim() === f)) throw new Error(`The font ${f} is not installed (fonts-lato, fonts-liberation, fonts-liberation-sans-narrow, fonts-noto-core)`);
  }
}

/** The cover's page and its pictures over http on a free port. `sent` and `missing` tell whether the cover was really drawn from them. */
async function serveFolder(root) {
  const sent = [], missing = [], types = { '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript' };
  const server = http.createServer((q, r) => {
    const p = path.normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname)), file = path.join(root, p);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { if (p !== '/favicon.ico') missing.push(p); r.writeHead(404).end(); return; }
    sent.push(p); r.writeHead(200, types[path.extname(file)] ? { 'Content-Type': types[path.extname(file)] } : {}).end(fs.readFileSync(file));
  });
  await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
  return { server, sent, missing };
}

/** Pupils and grades of one packed exam folder: { pass, columns, subjects, listed }. `each(code, text, record)` sees every school. */
export function figures(dir, each) {
  const meta = readJson(path.join(dir, 'meta.json'));
  const columns = [], subjects = {}, listed = {};
  let good = 0, den = 0, words = null;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.txt'))) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const st = stats(decodeHeader(text), meta.kind, meta);
    st.total.forEach((n, i) => { columns[i] = (columns[i] || 0) + n; });
    if (meta.kind === 'primary') { // the same share as the site's own pages (results-worker/src/render.js passInfo)
      const all = st.groups.slice(0, meta.cat === 'sfna' ? 4 : undefined);
      den += all.reduce((a, b) => a + b, 0); good += st.groups.slice(0, 3).reduce((a, b) => a + b, 0);
      words = ['A', 'B', 'C', 'D', meta.cat === 'sfna' ? 'REFERRED' : 'E'];
    } else { den += st.sat; good += st.passed; words = st.words; }
    if (each) {
      const rec = decodeCentre(text, meta, f.slice(0, -4).toUpperCase());
      for (const c of rec.candidates) if (Array.isArray(c.subjects)) for (const [s, g] of c.subjects) { subjects[s] ??= 0; listed[s] = (listed[s] || 0) + 1; if (/^[A-FS0-9]/.test(g)) subjects[s]++; }
      each(rec.code, text, rec);
    }
  }
  return { pass: den ? good / den : null, columns: Object.fromEntries(columns.map((n, i) => [words[i] ?? String(i), n])), subjects, listed };
}

/**
 * The checkout a run may work in: nothing uncommitted, and no packed results of its own. The owner's site folder holds the only packed copy of
 * every exam in results-data/, so a run never replaces or removes anything there that is not a link it made itself.
 */
export async function checkSite(site) {
  const data = path.join(site, 'results-data');
  if (fs.existsSync(data) && fs.lstatSync(data).isSymbolicLink()) throw new Error(`${data} is a link: use a separate checkout (--site)`);
  for (const f of fs.existsSync(data) ? fs.readdirSync(data) : []) if (!fs.lstatSync(path.join(data, f)).isSymbolicLink()) throw new Error(`${data} holds real files: use a separate checkout (--site)`);
  const { stdout } = await run('git', ['-C', site, 'status', '--porcelain'], { maxBuffer: 64e6 });
  if (stdout.trim()) throw new Error(`${site} has uncommitted changes: use a clean checkout (--site)`);
}

/** The day of the post: `day`, but an earlier year than one on the site is dated a day before the year after it, so the newest results stay on top. */
export function postDate(site, cat, year, day) {
  for (let y = year + 1; y <= year + 30; y++) {
    const f = path.join(site, 'content/posts', `necta-${cat}-results-${y}.md`), d = fs.existsSync(f) && /^date: (\d{4}-\d{2}-\d{2})/m.exec(fs.readFileSync(f, 'utf8'))?.[1];
    if (d) return new Date(Date.parse(`${d}T00:00:00Z`) - (y - year) * 864e5).toISOString().slice(0, 10);
  }
  return day;
}

/** Every step for one exam. Returns the report that is also written to <run>/result.json. */
export async function prepare(opts) {
  const m = /\/results\/(\d{4})\/([a-z]+)\//.exec(opts.index || '');
  if (!m) throw new Error('--index needs a NECTA results address');
  const id = `${m[2]}-${m[1]}`, cat = m[2], year = Number(m[1]);
  const label = opts.label ? okLabel({ ...opts.label, cat }) : null; // an exam the website did not know: scripts/lib/results-exams.mjs
  const def = examDef(id, opts.index, label?.reads);
  const log = opts.log || console.log;
  const dir = path.resolve(opts.run), site = path.resolve(opts.site || ROOT), out = path.join(dir, 'packed');
  // opts.looks: everything was downloaded before (scripts/necta-runner.mjs): the pages are in DIR/source and nothing is asked of NECTA
  const from = opts.replay || opts.looks ? replayOf(path.resolve(opts.replay || path.join(dir, '_none')), def) : { now: Date.now, sleep: sleepReal, fetchImpl: undefined };
  const stateFile = path.join(dir, 'state.json');
  const state = readJson(stateFile, { looks: [] });
  if (opts.looks) state.looks = opts.looks;
  const checks = [], times = {};
  const report = { exam: id, index: opts.index, replay: !!opts.replay, ok: false, checks, times };
  fs.rmSync(path.join(dir, 'result.json'), { force: true }); // an old answer must never be taken for this run's
  await checkSite(site);
  if (!opts.skipFonts) await checkFonts();
  const add = (c) => { checks.push(c); log(`  ${c.ok ? (c.warn ? 'LOOK' : 'ok  ') : 'STOP'} ${c.name}: ${c.text}`); return c.ok; };
  const need = (...cs) => { if (cs.map(add).includes(false)) { const c = cs.find((x) => !x.ok); throw new Attention(c.text, c.ask); } };
  const step = async (name, fn) => { const t = Date.now(); log(`${name} ...`); await opts.onStep?.(name); try { return await fn(); } finally { times[name] = Math.round((Date.now() - t) / 100) / 10; } };
  const tool = (...a) => { const env = typeof a[0] === 'object' ? a.shift() : {}; return run(process.execPath, [path.join(site, a[0]), ...a.slice(1)], { cwd: site, maxBuffer: 64e6, env: { ...process.env, ...opts.env, ...env } }); };
  const slug = `necta-${cat}-results-${year}`;

  try {
    // ---- 1. download, one request a second, one at a time ----
    const common = { exam: id, index: opts.index, reads: label?.reads, legacyDir: null, workers: 1, limiter: new RateLimiter(1000, from), now: from.now, sleep: from.sleep, fetchImpl: from.fetchImpl, log: () => {} };
    // The second look is always a new one. When it finds another number of schools, its list becomes the first look of the next run, so that run
    // downloads only what is new; every school page that was saved stays.
    const look2 = path.join(dir, 'look2');
    fs.rmSync(look2, { recursive: true, force: true });
    if (!opts.looks) state.looks.length = Math.min(state.looks.length, 1);
    const look = async (n) => {
      if (state.looks[n]) return;
      const at = from.now();
      const r = await runImport({ ...common, workDir: n ? look2 : dir, indexOnly: true });
      state.looks[n] = { at, total: r.total };
      writeJson(stateFile, state);
    };
    const pages = new Map(), unknown = [], strange = [];
    const got = await step('Downloading', async () => {
      await look(0);
      const r = await runImport({
        ...common, workDir: dir, reparse: true, retryFailed: true,
        onPage: (code, html, file, stop) => {
          const layout = layoutOf(def.as, html, code);
          pages.set(code, { file, layout });
          if (layout === 'unknown') { unknown.push(code); if (strange.length < 5) strange.push(html); }
          if (unknown.length === 5) stop(); // NECTA changed its pages: asking for thousands more would be of no use
        },
      });
      if (unknown.length < 5 && !r.stopped) {
        const wait = state.looks[0].at + C.LOOK_GAP_MS - from.now();
        if (wait > 0) await from.sleep(wait);
        await look(1);
      }
      if (strange.length) fs.writeFileSync(path.join(dir, 'unknown-layout.txt'), layoutReport(cat, strange) + '\n');
      return r;
    });
    const failed = readJson(path.join(dir, 'status', `${id}.json`)).failedList;
    const missing = Object.entries(failed).map(([code, f]) => ({ why: pages.get(code)?.layout === 'blank' && f.reason === 'no candidates found' ? 'blank' : f.permanent ? 'not found' : 'other' }));
    for (const code of unknown) if (!failed[code]) missing.push({ why: 'unknown layout' }); else missing[Object.keys(failed).indexOf(code)].why = 'unknown layout';
    const live = await step('Reading the live exam list', async () => {
      return getJson(`${opts.live || LIVE}/registry.json`);
    });
    const cfg = () => readJson(path.join(site, 'site.config.json'), { resultsData: { datasets: {} } }).resultsData;
    const shown = Object.keys(cfg().datasets).filter((x) => !live.exams.some((e) => e.id === x));
    if (shown.length) throw new Error(`The live exam list is not complete: ${shown.join(', ')} is on the site but not in it`);
    const last = live.exams.filter((e) => e.cat === cat && e.year < year).sort((a, b) => b.year - a.year)[0] || null;
    if (unknown.length || got.stopped) need(C.checkDownload({ total: got.total, done: got.done, missing }));
    const looks = [...state.looks];
    if (looks[1].total !== looks[0].total) { fs.cpSync(path.join(look2, 'source'), path.join(dir, 'source'), { recursive: true }); state.looks = [looks[1]]; writeJson(stateFile, state); }
    need(C.checkCounts({ looks, total: got.total, last, accepted: opts.accepted }), C.checkDownload({ total: got.total, done: got.done, missing }));

    // ---- 2. pack and check against the raw pages ----
    await step('Packing', async () => {
      fs.rmSync(out, { recursive: true, force: true });
      const empty = path.join(dir, 'empty'); fs.mkdirSync(empty, { recursive: true });
      const a = ['--exam', id, '--src', empty, '--work', dir, '--out', out];
      try { await run(process.execPath, [path.join(ROOT, 'scripts/results-data.mjs'), ...a], { maxBuffer: 64e6 }); } catch { throw new Attention('The packed results are not the same as the downloaded ones.'); }
      if (cat === 'psle' || cat === 'sfna') await run(process.execPath, [path.join(ROOT, 'scripts/tools/results-prem.mjs'), id, '--work', dir, '--out', out], { maxBuffer: 64e6 });
    });
    const packed = path.join(out, id);
    const now = await step('Comparing with NECTA\'s pages', async () => {
      const sum = { pupils: 0, schools: 0, wrong: 0, why: '' }, files = [];
      const f = figures(packed, (code, text, rec) => {
        const raw = readRaw(decodeBuffer(zlib.gunzipSync(fs.readFileSync(pages.get(code).file))), code);
        const r = comparePupils(raw, rec.candidates);
        sum.pupils += r.pupils; sum.schools++; sum.wrong += r.wrong; sum.why ||= r.why;
        files.push([code.toLowerCase(), text, raw.secret]);
      });
      report.compared = { pupils: sum.pupils, schools: sum.schools };
      need(C.checkRecheck({ ...sum, allSchools: sum.schools }));
      return { ...f, files };
    });
    const before = last && fs.existsSync(path.join(opts.others || '', last.id, 'meta.json')) ? figures(path.join(opts.others, last.id)) : null;
    if (last && !before) throw new Error(`The packed files of ${last.id} are needed (--others)`);
    need(C.checkColumns(now, before), C.checkPass({ now: now.pass, last: before && before.pass, year: last && last.year }));

    // ---- 3. the live exam list with this exam added ----
    const entry = readJson(path.join(out, 'registry.json')).exams.find((e) => e.id === id);
    const siteText = (f) => fs.readFileSync(path.join(site, f), 'utf8'), texts = label && [[EXAMS_FILE, addExam(siteText(EXAMS_FILE), label)], [CATEGORIES_FILE, addSection(siteText(CATEGORIES_FILE), label)]];
    if (label) entry.label = JSON.parse(texts[0][1])[cat]; // from here the results pages and the preview learn the exam
    const registry = mergeRegistry(live, entry);
    fs.writeFileSync(path.join(dir, 'registry.json'), JSON.stringify(registry));

    // ---- 4. the post, its pictures, the site and the pages for search engines ----
    const git = async (...a) => (await run('git', ['-C', site, ...a], { maxBuffer: 256e6 })).stdout;
    const changed = await step('Making the post', async () => {
      const data = path.join(site, 'results-data');
      fs.mkdirSync(data, { recursive: true });
      for (const f of fs.readdirSync(data)) fs.unlinkSync(path.join(data, f)); // links of an earlier run (checkSite: nothing else is there)
      fs.rmSync(path.join(dir, 'site'), { recursive: true, force: true });
      const had = cfg();
      const put = (name, from) => { const to = path.join(data, name); fs.rmSync(to, { force: true }); fs.symlinkSync(from, to); };
      put(id, packed); put('registry.json', path.join(dir, 'registry.json'));
      for (const e of live.exams) if (e.cat === cat && e.id !== id) { const other = path.join(path.resolve(opts.others || ''), e.id); if (!fs.existsSync(path.join(other, 'meta.json'))) throw new Error(`The packed files of ${e.id} are needed (--others)`); put(e.id, other); }
      // the label's own files that are not on the website yet: all four for a new label, none when it is there
      const lacks = !label ? [] : C.labelFiles(cat).filter((f) => { const t = texts.find(([x]) => x === f); return t ? t[1] !== siteText(f) : !fs.existsSync(path.join(site, f)); });
      // taken off before: the post is still there as a draft, and is made anew
      const old = path.join(site, 'content/posts', `${slug}.md`);
      if (fs.existsSync(old) && /^draft:\s*true\s*$/m.test(fs.readFileSync(old, 'utf8').split(/^---\s*$/m)[1] || '')) for (const f of [old, path.join(site, 'assets/posts', `${slug}.webp`)]) fs.rmSync(f, { force: true });
      for (const [f, t] of texts || []) fs.writeFileSync(path.join(site, f), t);
      if (label && !fs.existsSync(path.join(site, heroOf(cat)))) await tool({ HERO_PREVIEW: path.join(dir, 'hero') }, 'scripts/tools/hero-res-make.mjs', `added:${cat}`);
      await tool('scripts/tools/sync-results-datasets.mjs', '--work', dir, ...(label ? ['--official', opts.index] : []));
      const added = Object.keys(cfg().datasets).filter((x) => !(x in had.datasets));
      if (added.join() !== id || Object.keys(cfg().datasets).length !== Object.keys(had.datasets).length + 1) throw new Error(`The site's list of exams changed by ${added.join(', ') || 'nothing'}, not by ${id}`);
      const src = fs.readFileSync(path.join(site, 'scripts/tools/make-results-posts.mjs'), 'utf8');
      const names = (block) => [...new RegExp(`const ${block} = \\{([\\s\\S]*?)\\n\\};`).exec(src)[1].matchAll(/(?:^|[,{]\s*|\n\s*)'?([a-z][a-z-]+)'?: ['[]/g)].map((x) => x[1]);
      const cover = C.pickCover(cat, year, fs.readFileSync(path.join(site, 'docs/image-sources.md'), 'utf8'), names('PALETTES'), names('LAYOUTS'), opts.cover || 0);
      report.cover = cover;
      const art = await serveFolder(path.join(site, 'scripts/tools'));
      try {
        await tool({ ART_PORT: String(art.server.address().port) }, 'scripts/tools/make-results-posts.mjs', `${cat}:${year}-${year}:${cover.palette}/${cover.layout}`, '--date', postDate(site, cat, year, opts.date || new Date().toISOString().slice(0, 10)));
      } finally { art.server.close(); }
      if (!art.sent.includes('/results-post-art.html') || art.missing.length) throw new Error(`The cover was not drawn from its own page (${art.missing.join(', ') || 'never asked for'})`);
      await tool('scripts/build.mjs');
      const all = (await git('status', '--porcelain', '-uall', '-z')).split('\0').filter(Boolean).map((l) => l.slice(3)).filter((f) => !f.startsWith('results-data'));
      const { send, left } = C.siteFiles(id, all, !!label), card = label ? [labelCard(cat)] : [];
      for (const [f, keys, inside] of [['.share-cards.json', [`post-${slug}`, ...card], 'cards'], ['.email-images.json', [`post:${slug}`], 'images'], ['content/results-manifest.json', [id]]]) {
        fs.writeFileSync(path.join(site, f), C.onlyNew(await git('show', `HEAD:${f}`), fs.readFileSync(path.join(site, f), 'utf8'), keys, inside));
      }
      report.left = left;
      for (const f of [`content/posts/${slug}.md`, `assets/posts/${slug}.webp`, `assets/share/post-${slug}.jpg`, `assets/email/post-${slug}.jpg`, 'site.config.json', 'content/results-manifest.json', ...lacks]) if (!send.includes(f)) throw new Error(`${f} was not made: is ${id} on the site already?`);
      for (const f of send) { const to = path.join(dir, 'site', f); fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(path.join(site, f), to); }
      return send;
    });
    report.files = changed;
    // what the private preview and the app show (necta-worker/src/preview.js, cms-worker/src/necta.js)
    fs.rmSync(path.join(dir, 'preview'), { recursive: true, force: true }); fs.mkdirSync(path.join(dir, 'preview'));
    const made = [`post/educational/results/${slug}/index.html`].find((f) => fs.existsSync(path.join(site, f)));
    if (!made) throw new Error('The finished page was not made');
    const html = fs.readFileSync(path.join(site, made), 'utf8'), plain = (s) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    fs.writeFileSync(path.join(dir, 'preview', 'post.html'), html); fs.copyFileSync(path.join(dir, 'registry.json'), path.join(dir, 'preview', 'registry.json'));
    report.page = { title: plain(/<title>([^<]*)<\/title>/.exec(html)[1]), description: plain(/<meta name="description" content="([^"]*)"/.exec(html)[1]), address: `/${made.replace(/index\.html$/, '')}` };
    const sum = (x) => Object.values(x.columns).reduce((a, b) => a + b, 0);
    report.now = { schools: got.done, pupils: report.compared.pupils, pass: now.pass };
    report.last = before ? { year: last.year, schools: last.total, pupils: sum(before), pass: before.pass } : null;
    report.school = [...now.files].sort((a, b) => b[1].length - a[1].length)[0][0]; // the largest one, for the preview's school page
    add(C.checkCover(fs.readFileSync(path.join(dir, 'site/assets/posts', `${slug}.webp`)), fs.readFileSync(path.join(dir, 'site/content/posts', `${slug}.md`), 'utf8'), cat, year)) || (() => { throw new Attention(checks.at(-1).text); })();
    await step('Making the school pages', async () => {
      fs.rmSync(path.join(dir, 'pages'), { recursive: true, force: true });
      await tool('scripts/tools/results-prerender.mjs', '--exam', id, '--out', path.join(dir, 'pages'));
    });
    // The other years' school pages link to the new year: they are sent after everything else is live. Their sitemaps do not change.
    fs.rmSync(path.join(dir, 'older'), { recursive: true, force: true }); fs.mkdirSync(path.join(dir, 'older'));
    const years = live.exams.filter((e) => e.cat === cat && e.id !== id).map((e) => e.id);
    if (years.length) await step('Making the older years\' pages', async () => {
      await tool('scripts/tools/results-prerender.mjs', '--exam', years.join(','), '--out', path.join(dir, 'older'));
      for (const f of fs.readdirSync(path.join(dir, 'older'), { recursive: true })) if (/(^|\/)sitemap[^/]*$/.test(f) || fs.existsSync(path.join(dir, 'pages', f)) && fs.statSync(path.join(dir, 'pages', f)).isFile()) fs.rmSync(path.join(dir, 'older', f));
    });
    const count = (r) => fs.readdirSync(path.join(dir, r), { recursive: true }).filter((f) => fs.statSync(path.join(dir, r, f)).isFile()).length;
    report.size = { now: count('packed') + count('pages'), older: count('older') };
    await step('Privacy', async () => {
      const secrets = new Map(now.files.map(([code, , s]) => [code, s]));
      const made = function* () { for (const f of fs.readdirSync(path.join(dir, 'pages'), { recursive: true })) { const p = path.join(dir, 'pages', f); if (fs.statSync(p).isFile()) { const b = fs.readFileSync(p); const code = /\/([a-z]{1,2}\d{3,9})\//.exec(f)?.[1]; yield [code || '', (b[0] === 0x1f && b[1] === 0x8b ? zlib.gunzipSync(b) : b).toString('utf8'), secrets.get(code)]; report.pages = (report.pages || 0) + 1; } } };
      need(C.checkPrivacy({ files: now.files, pages: made(), schools: now.files.length }));
    });
    await step('Testing the site', async () => {
      // The site's own tests read the packed data of every exam or of none. With all of them in --others they all run; otherwise the data is
      // taken away first and those tests are counted as skipped.
      const data = path.join(site, 'results-data');
      const whole = registry.exams.every((e) => fs.existsSync(path.join(data, e.id, 'meta.json')) || fs.existsSync(path.join(path.resolve(opts.others || ''), e.id, 'meta.json')));
      if (whole) { for (const e of registry.exams) if (!fs.existsSync(path.join(data, e.id))) fs.symlinkSync(path.join(path.resolve(opts.others), e.id), path.join(data, e.id)); } else for (const f of fs.readdirSync(data)) fs.unlinkSync(path.join(data, f));
      const tests = fs.readdirSync(path.join(site, 'scripts/tests')).filter((f) => /^(results-.*|necta-run|necta-prem|necta-parse-ftna-sfna|email-images|share|validate|pictures|generated-ignored)\.test\.mjs$/.test(f)).map((f) => `scripts/tests/${f}`);
      let text = '';
      try { text = (await run(process.execPath, ['--test', '--test-reporter=tap', ...tests], { cwd: site, maxBuffer: 256e6, env: { ...process.env, ...opts.env } })).stdout; } catch (e) { text = String(e.stdout); fs.writeFileSync(path.join(dir, 'tests.log'), text); }
      const n = (w) => Number(new RegExp(`^# ${w} (\\d+)`, 'm').exec(text)?.[1] ?? -1);
      report.tests = { pass: n('pass'), fail: n('fail'), skipped: n('skipped') };
      need(C.checkTests(report.tests));
    });
    const hash = crypto.createHash('sha256');
    hash.update(JSON.stringify(entry));
    for (const root of ['packed', 'site', 'pages', 'older']) for (const f of fs.readdirSync(path.join(dir, root), { recursive: true }).sort()) { const p = path.join(dir, root, f); if (fs.statSync(p).isFile()) hash.update(`${root}/${f}\0`).update(fs.readFileSync(p)); }
    report.hash = hash.digest('hex'); // Publish must be given exactly the result that was previewed
    report.ok = true;
  } catch (e) {
    if (!(e instanceof Attention)) throw e;
    report.attention = e.message;
    report.ask = e.ask || '';
  } finally { writeJson(path.join(dir, 'result.json'), report); }
  return report;
}

function args(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i].replace(/^--/, '');
    if (['index', 'run', 'others', 'site', 'date', 'live', 'replay', 'cover'].includes(k) && argv[i + 1]) o[k] = argv[++i];
    else throw new Error(`Unknown option ${argv[i]}`);
  }
  if (!o.index || !o.run) throw new Error('--index and --run are needed');
  if (o.date && !/^\d{4}-\d{2}-\d{2}$/.test(o.date)) throw new Error('--date needs YYYY-MM-DD');
  if (o.cover !== undefined) o.cover = Math.max(0, Math.trunc(Number(o.cover)) || 0);
  return o;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const r = await prepare(args(process.argv.slice(2)));
    console.log(r.ok ? `READY: ${r.exam}` : `NEEDS ATTENTION: ${r.attention}`);
    process.exitCode = r.ok ? 0 : 3;
  } catch (e) { console.error(`BROKEN: ${e.message}\n${e.stderr ? String(e.stderr).slice(-1500) : ''}`); process.exitCode = 1; }
}
