// The download, in small pieces that can be repeated. work() looks at what the bucket and the row already hold, does the next piece (at most
// PART schools) and says whether there is more to do at once ({}) or not ({ end: true }): then tick(), once a minute, starts the next worker when it
// is time. A crash at any point loses at most the one
// page that was on its way: everything else is in the bucket and is never asked for again.
//
// Bucket, under runs/<id>/: look/<n>/ (the index pages of the n-th look at the list),
// list.json ({ look, at, list }: the schools and the look they come from; written in one go, the row is brought in line with it), part/<name>.gz (single pages),
// raw/<n>.bin (bundles, scripts/lib/bundle.mjs), have.json ({ bundles, codes: { code: 200, 204 (blank), 299 (unknown layout) or 404 },
// failed: [codes], pass }; a page in a later bundle replaces the one in an earlier bundle), unknown-layout.txt.
import { examDef, NECTA_HOSTS } from '../../scripts/lib/necta-exams.mjs';
import { createFetcher, RateLimiter, FetchError, HOSTS } from '../../scripts/lib/necta-fetch.mjs';
import { decodeBuffer } from '../../scripts/lib/necta-parse.mjs';
import { readList, relOf } from '../../scripts/lib/necta-list.mjs';
import { layoutOf, layoutReport } from '../../scripts/lib/results-recheck.mjs';
import { pack, unpack } from '../../scripts/lib/bundle.mjs';
import * as S from './state.js';

export const PART = 40;
const GAP_MS = 1000, LOOK_MS = 10 * 60e3, TRIES = 5, SILENT_MS = 24 * 3600e3, JOB_SILENT_MS = 30 * 60e3;
const BACKOFF = [15e3, 30e3, 60e3, 120e3], NEXT_TRY_MS = 10 * 60e3, PIECE_MS = 15 * 60e3, LOOKS_MAX = 12;
const STRANGE_MAX = 5;

/** The run was paused, cancelled or taken over. */
class Gone extends Error {}
/** Something only the owner can decide or a developer must mend: its message is the sentence the owner reads. */
class Attention extends Error { constructor(text, ask = '') { super(text); this.ask = ask; } }
/** NECTA does not answer at all (not one page: several in a row). */
class Down extends Error {}
/** NECTA asked us to stay away for longer than a short pause: the worker ends and a new one comes back then. */
class Later extends Error { constructor(ms) { super('later'); this.ms = ms; } }

const zip = async (buf) => new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const unzip = async (buf) => new Uint8Array(await new Response(new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer());
const json = async (o, d) => (o ? JSON.parse(await o.text()) : d);
const bytes = async (o) => new Uint8Array(await o.arrayBuffer());
export async function keys(env, prefix) {
  const out = [];
  let cursor;
  do { const r = await env.WORK.list({ prefix, cursor }); out.push(...r.objects.map((o) => o.key)); cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
export async function empty(env, prefix) { const k = await keys(env, prefix); for (let i = 0; i < k.length; i += 1000) await env.WORK.delete(k.slice(i, i + 1000)); }

/** Asks NECTA for one page: leave from the row first, a second after the last request, slower and slower after errors, then the other server. */
function asker(env, deps, run, holder) {
  const limiter = new RateLimiter(GAP_MS, deps);
  limiter.pauseUntil(run.beat + GAP_MS);
  const hosts = Object.fromEntries(NECTA_HOSTS.map((h) => [h, HOSTS[h]]));
  // leave is asked for at the last moment, after the limiter's wait, and the next second is counted from there: also between two workers. The
  // fetcher takes every error of a request for a network error, so an error that is not one is kept and thrown again below.
  const send = deps.via(run.id, holder); // through our own address, see relay.js
  let stop = null;
  const leave = async () => { if (!(await S.beat(env, run.id, holder, deps.now()))) throw new Gone(); };
  const fetchImpl = async (...a) => {
    try { await leave(); } catch (e) { stop = e; throw e; }
    limiter.pauseUntil(deps.now() + GAP_MS);
    return send(...a);
  };
  const fetcher = createFetcher({ hosts, fetchImpl, now: deps.now, sleep: deps.sleep, limiter, maxRetries: 0 });
  let home = run.home;
  const one = async (url, host) => {
    const u = new URL(url); u.hostname = host;
    for (let i = 0; ; i++) {
      try { return (await fetcher.get(u.href)).buf; } catch (e) {
        if (stop) throw stop;
        if (deps.killed?.() || !(e instanceof FetchError) || !e.retryable || i === (run.silent ? 0 : TRIES - 1)) throw e; // after an outage: one knock, not five
        if (e.retryAfterMs > BACKOFF[3]) throw new Later(e.retryAfterMs);
        for (let left = Math.max(BACKOFF[i], e.retryAfterMs || 0); left > 0; left -= 30e3) { await deps.sleep(Math.min(left, 30e3)); await leave(); }
      }
    }
  };
  /** The page, or null when neither server has it. */
  return async (url) => {
    try { return await one(url, home); } catch (e) {
      if (!(e instanceof FetchError) || e.status !== 404) throw e;
      const other = NECTA_HOSTS.find((h) => h !== home);
      try {
        const buf = await one(url, other);
        home = other;
        await S.setCounts(env, run.id, { home });
        return buf;
      } catch (e2) { if (e2 instanceof FetchError && e2.status === 404) return null; throw e2; }
    }
  };
}



/** Reads NECTA's list of schools into `to`/; the index pages already there are not asked for again. */
async function look(env, run, holder, ask, def, dir) {
  const read = async (url) => {
    const key = `${dir}/${encodeURIComponent(relOf(def, url))}`;
    const old = await env.WORK.get(key);
    if (old) return decodeBuffer(await unzip(await bytes(old)));
    const buf = await ask(url);
    if (!(await S.mine(env, run.id, holder))) throw new Gone();
    if (!buf) { await empty(env, `${dir}/`); throw new Attention('NECTA\'s list of schools is not there any more. Check for new results again.'); }
    await env.WORK.put(key, await zip(buf));
    return decodeBuffer(buf);
  };
  const { list } = await readList(def, read);
  if (!list.length) { await empty(env, `${dir}/`); throw new Attention('NECTA\'s list of schools is empty or has changed its layout.'); } // not kept: Try again must ask NECTA, not our copy
  return list.map((c) => ({ code: c.code, url: c.url }));
}

/** One part: at most PART schools that are in no bundle yet. Returns false when nothing was left. */
async function part(env, deps, run, holder, def, ask, at, list, have) {
  const failed = new Set(have.failed);
  const todo = [];
  for (const c of list) { if (!(c.code in have.codes) && !failed.has(c.code)) { todo.push(c); if (todo.length === PART) break; } }
  if (!todo.length) return false;
  const name = (c) => relOf(def, c.url), key = (c, missing) => `${at}/part/${encodeURIComponent(name(c))}${missing ? '.404' : '.gz'}`;
  const saved = new Set(await keys(env, `${at}/part/`));
  const base = Object.keys(have.codes).length;
  let done = todo.filter((c) => saved.has(key(c)) || saved.has(key(c, true))).length, bad = 0, strange = run.strange;
  const began = deps.now(), odd = [];
  for (const c of todo) {
    if (saved.has(key(c)) || saved.has(key(c, true))) continue;
    if (deps.now() - began > PIECE_MS) break; // slow answers: what is here is stored now, the rest is the next piece
    let buf;
    try { buf = await ask(c.url); bad = 0; } catch (e) {
      if (!(e instanceof FetchError) || deps.killed?.()) throw e;
      failed.add(c.code);
      if (++bad === (run.silent ? 1 : 3)) {
        // NECTA down, or only these pages? The list of schools, which was there, tells.
        try { await ask(run.address); } catch (e2) { if (e2 instanceof FetchError && !deps.killed?.()) throw new Down(); throw e2; }
        bad = 0; run.silent = 0;
      }
      continue;
    }
    if (!(await S.mine(env, run.id, holder))) throw new Gone(); // cancelled or taken over while NECTA was answering
    if (buf) await env.WORK.put(key(c), await zip(buf)); else await env.WORK.put(key(c, true), '');
    saved.add(key(c, !buf));
    done++;
    if (buf && layoutOf(def.as, decodeBuffer(buf), c.code) === 'unknown') {
      await env.WORK.put(`${at}/strange/${strange}`, buf);
      strange++;
      odd.push(key(c));
    }
    await S.setCounts(env, run.id, { done: base + done, strange });
    if (strange >= STRANGE_MAX) {
      const pages = [];
      for (const k of (await keys(env, `${at}/strange/`)).slice(0, STRANGE_MAX)) pages.push(decodeBuffer(await bytes(await env.WORK.get(k))));
      await env.WORK.put(`${at}/unknown-layout.txt`, layoutReport(def.cat, pages));
      await env.WORK.delete(odd); // Try again asks for these again
      throw new Attention('NECTA changed its page layout. Copy the report for Claude, then try again when the reader is updated.', 'pages');
    }
  }
  // the bundle first, then the note that it exists, then the single pages go: a crash between any two of these repeats the step with the same result
  const files = [], codes = {};
  for (const c of todo) {
    if (saved.has(key(c))) files.push({ name: name(c), data: await bytes(await env.WORK.get(key(c))), extra: 0 });
    else if (saved.has(key(c, true))) files.push({ name: name(c), data: new Uint8Array(0), extra: 404 });
    else continue;
    const f = files.at(-1);
if (!f.extra) { const layout = layoutOf(def.as, decodeBuffer(await unzip(f.data)), c.code); f.extra = layout === 'blank' ? 204 : layout === 'unknown' ? 299 : 200; }
    codes[c.code] = f.extra;
  }
  const still = async () => { if (!(await S.mine(env, run.id, holder))) throw new Gone(); }; // a worker that slept while another took over writes nothing
  await still();
  if (files.length) await env.WORK.put(`${at}/raw/${have.bundles}.bin`, pack(files));
  await still();
  const next = { ...have, bundles: have.bundles + (files.length ? 1 : 0), codes: { ...have.codes, ...codes }, failed: [...failed] };
  await env.WORK.put(`${at}/have.json`, JSON.stringify(next));
  const old = todo.flatMap((c) => [key(c), key(c, true)]).filter((k) => saved.has(k));
  if (old.length) await env.WORK.delete(old);
  await S.setCounts(env, run.id, { done: Object.keys(next.codes).length, missing: Object.values(next.codes).filter((s) => s === 404).length });
  return true;
}

async function piece(env, deps, run, holder) {
  const def = examDef(run.exam, run.address, run.reads), at = `runs/${run.id}`, ask = asker(env, deps, run, holder);
  let stored = await json(await env.WORK.get(`${at}/list.json`), null);
  if (!stored) {
    const list = await look(env, run, holder, ask, def, `${at}/look/1`);
    stored = { look: 1, at: deps.now(), list };
    await env.WORK.put(`${at}/list.json`, JSON.stringify(stored));
  }
  const { list } = stored;
  if (run.look1_at !== stored.at) { // a new list, or killed before the row was told
    await S.setCounts(env, run.id, { total: list.length, look1_at: stored.at, look1_total: list.length, look2_at: null, look2_total: null });
    return {};
  }
  let have = await json(await env.WORK.get(`${at}/have.json`), { bundles: 0, codes: {}, failed: [], pass: 1 });
  if (run.again) { // the owner asked to try again after too many blank or missing pages: exactly those are asked for again
    have = { ...have, codes: Object.fromEntries(Object.entries(have.codes).filter(([, s]) => s === 200)), failed: [], pass: 1 };
    await env.WORK.put(`${at}/have.json`, JSON.stringify(have));
    await empty(env, `${at}/look/${stored.look + 1}/`); // the list is looked at afresh too
    await empty(env, `${at}/strange/`);
    await S.setCounts(env, run.id, { again: 0, done: Object.keys(have.codes).length });
  }
  if (await part(env, deps, run, holder, def, ask, at, list, have)) return {};
  if (have.failed.length) {
    await env.WORK.put(`${at}/have.json`, JSON.stringify({ ...have, failed: [], pass: have.pass + 1 })); // the next pass asks only for these again
    if (have.pass % 2 === 0) throw new Attention(`${have.failed.length} school ${have.failed.length === 1 ? 'page' : 'pages'} could not be downloaded. Try again.`);
    return {};
  }
  // everything is here: is the list still the same, at least 10 minutes after the first look?
  if (!run.look2_at) {
    const wait = run.look1_at + LOOK_MS - deps.now();
    if (wait > 0) return { wait };
    const again = await look(env, run, holder, ask, def, `${at}/look/${stored.look + 1}`);
    if (!(await S.beat(env, run.id, holder, deps.now()))) throw new Gone();
    const now = deps.now(), known = new Set(list.map((c) => c.code));
    if (again.length === list.length && again.every((c) => known.has(c.code))) { await S.setCounts(env, run.id, { look2_at: now, look2_total: again.length }); return {}; }
    // NECTA is still changing the list: the new one becomes the first look, and only the new schools are downloaded
    await env.WORK.put(`${at}/list.json`, JSON.stringify({ look: stored.look + 1, at: now, list: again }));
    if (stored.look % LOOKS_MAX === 0) throw new Attention('NECTA\'s list of schools keeps changing. Try again later.');
    return {};
  }
  const pages = [];
  for (const k of await keys(env, `${at}/look/${stored.look}/`)) pages.push({ name: decodeURIComponent(k.slice(`${at}/look/${stored.look}/`.length)), data: await bytes(await env.WORK.get(k)), extra: 200 });
  await env.WORK.put(`${at}/raw/index.bin`, pack(pages));
  return { ready: true };
}

/** One piece of the download, for the worker that is (or becomes) the holder. */
export async function work(env, deps, id, holder) {
  const run = await S.claim(env, id, holder, deps.now());
  if (!run) return { end: true };
  let r = {};
  try {
    r = await piece(env, deps, run, holder);
    await S.setCounts(env, id, { silent: 0, faults: 0 });
  } catch (e) {
    if (deps.killed?.()) throw e;
    if (e instanceof Gone) r = { gone: true };
    else if (e instanceof Attention) await S.attention(env, id, deps.now(), e.message, e.ask);
    else if (e instanceof Down || e instanceof Later || e instanceof FetchError) {
      const since = run.silent || deps.now();
      if (deps.now() - since >= SILENT_MS) await S.attention(env, id, deps.now(), 'NECTA\'s website has not answered for 24 hours. Try again later.');
      else { await S.setCounts(env, id, { silent: since, faults: 0 }); r = { wait: Math.max(NEXT_TRY_MS, e.ms || 0) }; }
    } else { await S.release(env, id, holder, deps.now() + 60e3); throw e; } // a fault of ours: tried again a few times, see `faults`
  }
  if (r.ready && await S.toChecking(env, id, deps.now(), crypto.randomUUID())) await send(env, deps, await S.getRun(env, id));
  if (r.wait || r.ready || r.gone || (await S.getRun(env, id)).state !== 'downloading') { await S.release(env, id, holder, r.wait ? deps.now() + r.wait : 0); return { end: true }; }
  return {};
}

/** Asks GitHub to prepare the result. When that fails, tick() asks again after JOB_SILENT_MS, as for a job that died. */
async function send(env, deps, run) {
  try { await deps.prepare({ id: run.id, job: run.job }); } catch (e) { console.error(`necta: the preparation of run ${run.id} could not be started: ${e.message}`); }
}

/** Once a minute: starts the download worker when one is due, sends a silent preparation once more, empties the folders of cancelled runs. */
export async function tick(env, deps) {
  for (const run of await S.due(env, deps.now())) {
    // `faults` counts the starts since the last piece that went well, so a worker that always dies, or cannot even start, is noticed
    if (run.faults >= S.FAULTS_MAX) { await S.attention(env, run.id, deps.now(), 'The download stopped several times because of a fault in the program. Copy the details for Claude.'); continue; }
    await S.setCounts(env, run.id, { faults: run.faults + 1 });
    try { await deps.start(run.id); } catch (e) { console.error(`necta: run ${run.id} could not be started: ${e.message}`); }
  }
  const run = await S.activeRun(env);
  if (run && S.JOB.includes(run.state) && deps.now() - run.beat >= JOB_SILENT_MS) {
    if (run.job_tries >= 2) await S.jobAttention(env, run.id, run.job, deps.now(), 'The preparation stopped without an answer. Try again.');
    else { const job = crypto.randomUUID(); if (await S.newJob(env, run, deps.now(), job)) await send(env, deps, { ...run, job }); }
  }
  for (const { id } of await S.toEmpty(env, deps.now())) { await empty(env, `runs/${id}/`); await S.setCounts(env, id, { cleaned: 1 }); }
}

/** Every downloaded page of a run: [{ name, data (gzip), extra: 200, 204 (blank) or 404 }]. For tests; the GitHub job reads bundle by bundle. */
export async function rawFiles(env, id) {
  const out = new Map(), order = (k) => Number(/(\d+)\.bin$/.exec(k)?.[1] ?? -1);
  for (const k of (await keys(env, `runs/${id}/raw/`)).sort((a, b) => order(a) - order(b))) for (const f of unpack(await bytes(await env.WORK.get(k)))) out.set(f.name, f);
  return [...out.values()];
}
