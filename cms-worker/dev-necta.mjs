// Development only: NECTA Results on this computer. The real code of the CMS and of the downloader runs; made up are NECTA (saved or invented pages),
// the preparation on GitHub (it only waits and hands over a finished result), the commit of the post and the website's build, and the clock (a ten-minute wait takes seconds).
//   DPEE 2026   goes well, the real results and a working preview (with --necta-data); without it CSEE 2027 goes well, with invented results
//   CSEE 2026   the number of schools is too low: "The number is right, go on"
//   ACSEE 2027  some pages are blank at first: "Try again" finds them
//   FTNA 2027   NECTA changed its page layout: "Copy report for Claude"
//   GATCE 2026  an exam the website has no label for, with invented teachers' colleges: its label is added first, then it goes well
//   REGNA 2026  not supported yet: an invented exam arranged by region
// POST /__dev/necta { silent?: bool, publishing?: bool, fails?: bool (the website's build), rate?: 1..200 } changes the situation. Never deployed.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { makeR2 } from './test/helpers.mjs';
import { runnerApi } from '../necta-worker/src/runner-api.js';
import { relayed } from '../necta-worker/src/relay.js';
import { work, tick } from '../necta-worker/src/download.js';
import { tellOwner } from '../necta-worker/src/tell.js';
import { lead, help, tick as publishTick } from '../necta-publish/src/steps.js';
import { quietCheck } from '../necta-worker/src/check.js';
import * as S from '../necta-worker/src/state.js';
import { CATEGORIES_FILE, heroOf, labelPage } from '../scripts/lib/results-exams.mjs';
import { standIn } from '../necta-worker/dev/stand-in.mjs';
import { tellOwner as email } from './src/necta.js';
import { bundlesOf } from '../scripts/necta-runner.mjs';
import { pack } from '../scripts/lib/bundle.mjs';

const TYPES = { html: 'text/html; charset=utf-8', css: 'text/css', js: 'text/javascript', json: 'application/json', webp: 'image/webp', jpg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', woff2: 'font/woff2' };
const nap = (ms) => new Promise((r) => setTimeout(r, ms));
const bytes = (s) => new TextEncoder().encode(s);
const EXAMS = { 'csee-2027': { schools: 54 }, 'csee-2026': { schools: 48 }, 'acsee-2027': { schools: 45, blank: 6 }, 'ftna-2027': { schools: 40, layout: 'new' } };
// GATCE: a list of colleges and their pages as NECTA writes DSEE's, which likeWhat() (necta-worker/src/check.js) has to find out by itself
const COLLEGES = ['MFANO', 'JARIBIO', 'KIELELEZO', 'ZOEZI', 'MAONYESHO'].map((name, i) => ({ no: 901 + i, name: `${name} TEACHERS' COLLEGE` }));
const PUPILS = [['F', '3.4', 'CREDIT', 'B'], ['M', '2.9', 'PASS', 'C'], ['F', '2.6', 'PASS', 'D']];
const row = (cells) => `<TR>${cells.map((c) => `<TD><FONT FACE="Arial" SIZE=1><P>${c}</FONT></TD>`).join('')}</TR>`;
function college(file) {
  if (file === 'index.htm') return `<HTML><H3>GATCE 2026 EXAMINATION RESULTS ENQUIRIES</H3><TABLE><TR>${COLLEGES.map((c) => `<TD><A HREF="results/${c.no}.htm">${c.no} ${c.name}</A></TD>`).join('')}</TR></TABLE></HTML>`;
  const c = COLLEGES.find((x) => file === `results/${x.no}.htm`);
  return c && `<HTML><H1>GATCE 2026 EXAMINATION RESULTS</H1><H3>${c.no} ${c.name}<H3>DISTINCTION = 0; CREDITS = 1; PASS = 2; SUPP = 0; FLD = 0; </H3><TABLE>${row(['CNO', 'SEX', 'AGGT', 'DIV', 'DETAILED SUBJECTS'])}${PUPILS.map(([sex, gpa, div, g], i) => row([`E0${c.no}/000${i + 1}`, sex, gpa, div, `COMM SKILLS - '${g}'   KISWAHILI - '${g}'`])).join('')}</TABLE></HTML>`;
}
const LIVE = [['dsee', 2026, 62], ['csee', 2025, 6712], ['acsee', 2026, 1105], ['ftna', 2026, 7212], ['psle', 2026, 20131], ['sfna', 2026, 20977]].map(([cat, year, total]) => ({ id: `${cat}-${year}`, cat, year, total, key: `dev${year}`, kind: cat === 'psle' || cat === 'sfna' ? 'primary' : 'secondary' }));

export async function nectaDev(env, { origin, data, pages, site }) {
  let v0 = Date.now(), r0 = Date.now(), rate = 1, slow = 4, silent = false, fails = false;
  const now = () => Math.round(v0 + (Date.now() - r0) * rate);
  const setRate = (r) => { if (r === rate) return; v0 = now(); r0 = Date.now(); rate = r; };
  const real = !!data, live = [...LIVE], log = [];
  const files = (root) => fs.readdirSync(root, { recursive: true }).map(String);
  const necta = Object.fromEntries(Object.entries(EXAMS).map(([id, o]) => [id, standIn({ ...o, now })]));
  const saved = (rel) => { const f = path.join(pages || '', `${rel}.gz`); return pages && fs.existsSync(f) ? zlib.gunzipSync(fs.readFileSync(f)) : null; };
  const nectaFetch = async (u) => {
    if (silent) throw new Error('no line');
    const url = new URL(u), m = /^\/results\/(\d{4})\/([a-z]+)\/(.+)$/.exec(url.pathname);
    log.push(url.href);
    if (!m) return new Response([real ? 'dpee-2026' : 'csee-2027', 'csee-2026', 'gatce-2026', 'regna-2026', 'dsee-2026', 'psle-2026'].concat(url.hostname.startsWith('www') ? ['acsee-2027', 'ftna-2027'] : []).map((id) => { const [c, y] = id.split('-'); return `<a href="https://matokeo.necta.go.tz/results/${y}/${c}/index.htm">${id}</a>`; }).join('\n'));
    const id = `${m[2]}-${m[1]}`;
    if (url.hostname !== 'matokeo.necta.go.tz') return new Response('', { status: 404 });
    if (id === 'dpee-2026' && pages) { const b = saved(m[3]); return b ? new Response(b) : new Response('', { status: 404 }); }
    if (id === 'gatce-2026') { const page = college(m[3]); return page ? new Response(page) : new Response('', { status: 404 }); }
    if (id === 'regna-2026') return new Response('<H1>REGNA 2026</H1><A HREF="regions/reg_01.htm">ARUSHA</A> <A HREF="regions/reg_02.htm">DODOMA</A>');
    if (!necta[id]) return new Response('', { status: 404 });
    return necta[id].fetch(u, { headers: {} });
  };
  const fetchImpl = async (u) => {
    const url = new URL(String(u));
    if (url.hostname.endsWith('necta.go.tz')) return nectaFetch(url.href);
    if (url.pathname === '/results/data/registry.json') return new Response(await (await env.RESULTS.get('registry.json')).arrayBuffer());
    return file(url.pathname.slice(1)) ?? new Response('', { status: 404 });
  };
  function file(rel) {
    if (!site || rel.includes('..')) return null;
    let f = path.join(site, rel);
    if (rel === '' || rel.endsWith('/')) f = path.join(f, 'index.html');
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) return null;
    return new Response(fs.readFileSync(f), { headers: { 'content-type': TYPES[f.split('.').pop()] ?? 'application/octet-stream', 'cache-control': 'no-store' } });
  }

  Object.assign(env, { WORK: makeR2(), RESULTS: makeR2(), SITE: origin, NECTA_SITE: origin, NECTA_NOW: now });
  const deps = {
    now, sleep: (ms) => nap(ms / rate), fetchImpl,
    via: (id, holder) => relayed(origin, id, holder, (u, i) => runnerApi(new Request(u, i), env, deps)),
    prepare: (w) => { void prepare(w).catch((e) => console.error(`[necta] ${e.stack}`)); },
    tell: (w) => email(env, w),
    check: async (t) => { const r = await runnerApi(new Request(`${origin}/necta-run/check/${t}`, { method: 'POST' }), env, deps); if (!r.ok) throw new Error(String(r.status)); },
    start: async (id) => { void (async () => { const me = crypto.randomUUID(); while (!(await work(env, deps, id, me)).end); })().catch((e) => console.error(`[necta] ${e.stack}`)); },
  };
  env.NECTA_PREPARE = async (_e, w) => deps.prepare(w);
  env.NECTA = { fetch: (u, i) => runnerApi(new Request(u, i), env, deps) };

  /** Stands in for the job on GitHub: the same steps and the same files, none of the work. */
  async function prepare({ id, job }) {
    const run = await S.getRun(env, id), at = `runs/${id}/out/${job}`;
    for (const s of ['checking', 'preparing', 'making the post']) { await nap(1800); if (!await S.jobStep(env, id, job, now(), s)) return; }
    await nap(1500);
    if (run.exam === 'csee-2026' && run.accepted !== run.total) return S.jobAttention(env, id, job, now(), `NECTA lists ${run.total} schools. Last year there were 6,712, so some may still be missing.`, 'number');
    if (run.exam === 'acsee-2027' && !run.accepted && !necta['acsee-2027'].fixed) { necta['acsee-2027'].fixed = true; necta['acsee-2027'].fix(); return S.jobAttention(env, id, job, now(), '6 of 45 schools have a blank page at NECTA. That is more than usual.', 'pages'); }
    const [cat, year] = run.exam.split('-'), slug = `necta-${cat}-results-${year}`;
    if (real && run.exam === 'dpee-2026') {
      for (const [root, name] of [['site', 'files'], ['packed', 'packed'], ['pages', 'pages'], ['preview', 'preview']]) { let n = 0; for (const b of bundlesOf(path.join(data, root))) await env.WORK.put(`${at}/${name}-${n++}.bin`, b); }
      await env.WORK.put(`${at}/result.json`, JSON.stringify({ size: { now: 188, older: 0 }, ...JSON.parse(fs.readFileSync(path.join(data, 'result.json'), 'utf8')) }));
    } else {
      const some = (dir, i) => { const d = path.join(site || path.resolve(import.meta.dirname, '..'), dir), l = fs.existsSync(d) ? files(d).filter((f) => /necta-.*results-\d{4}\.(webp|jpg)$/.test(f)).sort() : []; return l.length ? fs.readFileSync(path.join(d, l[i % l.length])) : bytes('no picture'); };
      const title = `${cat.toUpperCase()} Results ${year} (invented, for testing)`, school = run.reads ? `e0${COLLEGES[0].no}` : 's1001';
      // an exam the website does not know brings its label along, until one of its posts has been on the website
      const adds = run.reads && !await env.DB.prepare('SELECT 1 AS x FROM necta_runs WHERE exam LIKE ? AND commit_oid IS NOT NULL').bind(`${cat}-%`).first();
      const label = adds ? [{ name: CATEGORIES_FILE, data: bytes('[]') }, { name: heroOf(cat), data: fs.readFileSync(path.resolve(import.meta.dirname, '..', heroOf('dsee'))) }] : [];
      await env.WORK.put(`${at}/files-0.bin`, pack([{ name: `assets/posts/${slug}.webp`, data: some('assets/posts', run.cover) }, { name: `assets/share/post-${slug}.jpg`, data: some('assets/share', run.cover) }, ...label]));
      await env.WORK.put(`${at}/packed-0.bin`, pack(['meta.json', 'list.json', `${school}.txt`].map((f) => ({ name: `${run.exam}/${f}`, data: bytes('{}') }))));
      await env.WORK.put(`${at}/pages-0.bin`, pack([{ name: `pages/results/${cat}/${school}/${year}/index.json.gz`, data: zlib.gzipSync(JSON.stringify({ page: { main: school.toUpperCase() } })) }]));
      await env.WORK.put(`${at}/preview-0.bin`, pack([{ name: 'registry.json', data: bytes(JSON.stringify({ v: 1, exams: [...live, { id: run.exam, cat, year: Number(year), total: run.total, key: job }] })) }, { name: 'post.html', data: bytes(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1><img alt="" src="/assets/posts/${slug}.webp"></body></html>`) }]));
      const checks = [['Number of schools', `${run.total} schools.`], ['Schools downloaded', `All ${run.total} schools.`], ['Compared with NECTA\'s pages', '2,310 pupils from 45 schools are the same as on NECTA\'s pages.'], ['Divisions and subjects', 'Every division and every subject has results.'], ['Pass rate', '91.4%. Last year it was 84.9%, so look at this one yourself.', true], ['Cover and post', `NECTA ${cat.toUpperCase()} RESULTS ${year}, cover 121 KB.`], ['Privacy', 'No names or PREM numbers in the results files.'], ['Site tests', '228 tests passed.']];
      await env.WORK.put(`${at}/result.json`, JSON.stringify({ ok: true, size: { now: 188, older: 0 }, exam: run.exam, hash: (job.replace(/-/g, '') + job.replace(/-/g, '')).slice(0, 64), checks: checks.map(([name, text, warn = false]) => ({ name, ok: true, warn, text })), files: [`assets/posts/${slug}.webp`, `assets/share/post-${slug}.jpg`, ...label.map((f) => f.name)],
        page: { title, description: 'Search results by school name, school number or candidate number. Invented figures for testing.', address: `/post/educational/results/${slug}/` }, now: { schools: run.total, pupils: 2310, pass: 0.914 }, last: run.reads ? null : { year: Number(year) - 1, schools: run.total - 2, pupils: 2240, pass: 0.849 }, school }));
    }
    await S.jobReady(env, id, job, now());
  }
  const set = (id, state, more = '') => env.DB.prepare(`UPDATE necta_runs SET state = ?, updated_at = ?${more} WHERE id = ?`).bind(state, now(), id).run();
  const event = (id, state) => env.DB.prepare('INSERT INTO necta_events (run_id, at, state) VALUES (?, ?, ?)').bind(id, now(), state).run();
  // Publishing is the real code too (necta-publish/), into a bucket in memory; made up are the commit and the website's build.
  await env.RESULTS.put('registry.json', JSON.stringify({ v: 1, exams: live }));
  let built = 0;
  const labels = {}; // the label pages of the stand-in website, each with the post it lists
  const pub = {
    now, sleep: (ms) => nap(Math.min(ms, 1500)), killed: () => false,
    start: async ({ id, helper }) => { void (async () => { const me = crypto.randomUUID(); while (!(await (helper ? help : lead)(env, pub, id, me)).end) await nap(400); })().catch((e) => console.error(`[necta] ${e.stack}`)); },
    cms: {
      publishCommit: async ({ id }) => { const [cat, year] = (await S.getRun(env, id)).exam.split('-'); labels[labelPage(cat)] = `/post/educational/results/necta-${cat}-results-${year}/`; built = Date.now() + 2500; return { oid: 'a'.repeat(40) }; },
      takeOffCommit: async () => { built = Date.now() + 2500; return { oid: 'b'.repeat(40) }; },
      siteStage: async () => ({ stage: fails ? 'failed' : Date.now() > built ? 'live' : 'waiting' }),
    },
    fetchImpl: async (u) => {
      const p = new URL(u).pathname, o = p.startsWith('/results/data/') ? await env.RESULTS.get(p.slice(14)) : p.startsWith('/results/') ? await env.RESULTS.get(`pages${p}index.json.gz`) : null;
      if (p.startsWith('/post/')) return new Response(`data-exam="${/necta-([a-z]+)-results-(\d{4})/.exec(p).slice(1).join('-')}"`);
      if (labels[p]) return new Response(`<a href="${labels[p]}">The post</a>`);
      if (!o) return new Response('', { status: 404 });
      const b = Buffer.from(await o.arrayBuffer());
      return new Response(p.startsWith('/results/data/') ? b : JSON.stringify(JSON.parse(zlib.gunzipSync(b))));
    },
  };
  env.NECTA_PUBLISH = 'on';
  await env.DB.prepare('UPDATE necta_check SET asked_at = ? WHERE id = 1').bind(now()).run(); // the first check is the button's
  await env.DB.prepare('UPDATE necta_runs SET holder = NULL, wake = 0 WHERE active = 1').run();
  await env.DB.prepare("UPDATE necta_runs SET state = 'cancelled', active = NULL, ended_at = updated_at WHERE active = 1").run(); // the bucket is in memory: a run of an earlier start is gone

  let busy = false;
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const run = await S.activeRun(env);
      setRate(run?.state !== 'downloading' ? 1 : run.wake > now() ? 100 : slow);
      for (const job of [tick, tellOwner, quietCheck]) await job(env, deps);
      await publishTick(env, pub);
    } catch (e) { console.error(`[necta] ${e.message}`); } finally { busy = false; }
  }, 500);
  timer.unref();
  console.log(`NECTA Results with a stand-in NECTA (development only). ${real ? 'DPEE 2026 is the real exam, from saved pages.' : 'All results are invented.'}`);
  return {
    log,
    async answer(request) {
      const p = new URL(request.url).pathname;
      if (p.startsWith('/necta-run/')) return runnerApi(request, env, deps);
      return p.startsWith('/v1/') || p.startsWith('/get-app') ? null : request.method === 'GET' ? file(decodeURIComponent(p.slice(1))) : null;
    },
    async control(b) {
      if (typeof b.silent === 'boolean') silent = b.silent;
      if (typeof b.publishing === 'boolean') env.NECTA_PUBLISH = b.publishing ? 'on' : undefined;
      if (typeof b.fails === 'boolean') fails = b.fails;
      if (Number.isInteger(b.rate) && b.rate >= 1 && b.rate <= 200) slow = b.rate;
      return { silent, publishing: env.NECTA_PUBLISH === 'on', rate: slow, asked: log.length, run: await S.activeRun(env) };
    },
  };
}
