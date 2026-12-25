// The steps of publishing and of taking off, in small pieces that can be repeated. The order is the brief's: data and pages, then the exam list,
// then the post, then the website's own build, then a look at the live pages as a reader sees them. The older years' pages follow when it is live.
import { examEntry, labelPage } from '../../scripts/lib/results-exams.mjs';
import { mergeRegistry, removeExam, lostExams, addToIndex, dropFromIndex } from '../../scripts/lib/registry-merge.mjs';
import { indexOf, fileOf, resultOf } from '../../necta-worker/src/result.js';
import { getRun, labelOf, move } from '../../necta-worker/src/state.js';
import { empty, keys } from '../../necta-worker/src/download.js';

export const STALE_MS = 5 * 60e3, LEASE_MS = 6 * 60e3, FILES = 500, BYTES = 6e6, TRIES = 8, HELPERS = 4;
const SITE_MS = 45 * 60e3, CHECK_MS = 15 * 60e3, POLL_MS = 15e3;
const UNBUILT = 'The results are off the site, but the website could not be built again, so the post can still be seen. Tell Claude about it.';
const LIST = 'registry.json', LIST_META = { httpMetadata: { cacheControl: 'public, max-age=300', contentType: 'application/json' } };
const INDEX = /\/results\/sitemap(?:-schools|-hubs)?\.xml\.json\.gz$/; // an index names every exam: never copied, only changed
const WRITABLE = (exam) => { const [cat, year] = exam.split('-'); return new RegExp(`^(?:${exam}/(?:meta\\.json|list\\.json|[a-z0-9]{1,20}\\.(?:txt|pm))|pages/results/${cat}/[a-z0-9/-]+/index\\.json\\.gz|pages/(?:schools-from-\\d{4}/)?results/sitemap-(?:schools-|hubs-)?${cat}-${year}-\\d+\\.xml\\.json\\.gz)$`); };

/** Something trying again would not mend: its message is the sentence the owner reads. */
export class Stop extends Error {}
/** The same before anything was sent: the run leaves publishing. Cancel only ends it (nothing to take back), and Try again prepares anew. */
export class Early extends Stop {}

// ---------- one publisher at a time ----------

const claim = async (env, id, holder, now) => !!(await env.DB.prepare('UPDATE necta_publisher SET run_id = ?, holder = ?, beat = ? WHERE id = 1 AND (holder IS NULL OR holder = ? OR beat < ?)').bind(id, holder, now, holder, now - STALE_MS).run()).meta.changes;
const beat = async (env, holder, now) => !!(await env.DB.prepare('UPDATE necta_publisher SET beat = ? WHERE id = 1 AND holder = ?').bind(now, holder).run()).meta.changes;
export const release = (env, holder) => env.DB.prepare('UPDATE necta_publisher SET holder = NULL WHERE id = 1 AND holder = ?').bind(holder).run();
const WORKS = "((state = 'publishing' AND step IN ('files', 'list', 'post', 'site', 'check')) OR (state = 'live' AND step = 'older') OR (state = 'taking off' AND step IN ('off-post', 'off-site', 'off-list', 'off-files')))";
/** To the next step. False when the row is not where it was: somebody pressed a button meanwhile. */
const next = async (env, run, to, now, set = {}) => !!(await env.DB.prepare(`UPDATE necta_runs SET step = ?, step_at = ?, step_tries = 0, step_next = 0${Object.keys(set).map((k) => `, ${k} = ?`).join('')} WHERE id = ? AND step = ? AND state = ?`).bind(to, now, ...Object.values(set), run.id, run.step, run.state).run()).meta.changes;

/** Once a minute: starts a leader for the run whose step is due, when no other one is alive. */
export async function tick(env, deps) {
  const now = deps.now(), p = await env.DB.prepare('SELECT * FROM necta_publisher WHERE id = 1').first();
  if (!p || (p.holder && p.beat >= now - STALE_MS)) return;
  // what readers wait for comes before the older years' pages
  const run = await env.DB.prepare(`SELECT id FROM necta_runs WHERE ${WORKS} AND step_next <= ? ORDER BY (step = 'older'), step_at LIMIT 1`).bind(now).first();
  if (run) await deps.start({ id: run.id });
}

// ---------- copying ----------

const bundles = async (env, run, kind) => { const at = `runs/${run.id}/out/${run.result}/`, n = (k) => Number(/-(\d+)\.bin$/.exec(k)?.[1]); return (await keys(env, at)).filter((k) => new RegExp(`/${kind}-\\d+\\.bin$`).test(k)).sort((a, b) => n(a) - n(b)); };
const skip = (name) => name === LIST || INDEX.test(name);

/** Cuts the bundles into parts. Written in one go, so a crash leaves all of them or none. */
async function plan(env, run, kinds) {
  if (await env.DB.prepare('SELECT 1 AS x FROM necta_parts WHERE run_id = ? AND step = ? LIMIT 1').bind(run.id, run.step).first()) return;
  const rows = [], ok = WRITABLE(run.exam);
  for (const kind of kinds) for (const key of await bundles(env, run, kind)) {
    const files = [...(await indexOf(env, key)).values()];
    for (const f of files) if (!skip(f.name) && !ok.test(f.name)) throw new (run.step === 'files' ? Early : Stop)('The prepared result holds a file that does not belong to this exam, and it was not sent. Tell Claude about it.');
    let first = 0, size = 0;
    files.forEach((f, i) => { if (i - first === FILES || (i > first && size + f.length > BYTES)) { rows.push([key, first, i]); first = i; size = 0; } size += f.length; });
    if (files.length > first) rows.push([key, first, files.length]);
  }
  if (!rows.length) { if (run.step === 'older') return; throw new Early('The prepared result is empty. Try again prepares it anew.'); }
  await env.DB.batch(rows.map(([key, a, b], n) => env.DB.prepare('INSERT INTO necta_parts (run_id, step, n, bundle, first, last) VALUES (?, ?, ?, ?, ?, ?)').bind(run.id, run.step, n, key, a, b)));
}
/** Copies one part. False when none is free. */
async function copyOne(env, deps, run) {
  const now = deps.now();
  const p = await env.DB.prepare(`UPDATE necta_parts SET lease = ?1, tries = tries + 1 WHERE run_id = ?2 AND step = ?3 AND n = (SELECT n FROM necta_parts WHERE run_id = ?2 AND step = ?3 AND done = 0 AND lease < ?4 ORDER BY n LIMIT 1) AND done = 0 AND lease < ?4
    AND EXISTS (SELECT 1 FROM necta_runs WHERE id = ?2 AND step = ?3 AND state IN ('publishing', 'live')) RETURNING *`).bind(now + LEASE_MS, run.id, run.step, now).first();
  if (!p) return false;
  if (p.tries > TRIES && run.step === 'files') throw new Stop('A part of the files could not be sent after several tries. Try again, or take back what was sent.');
  if (!run.sent) await env.DB.prepare('UPDATE necta_runs SET sent = 1 WHERE id = ?').bind(run.id).run();
  const files = [...(await indexOf(env, p.bundle)).values()].slice(p.first, p.last), from = files[0].start, to = files.at(-1).start + files.at(-1).length;
  const o = await env.WORK.get(p.bundle, { range: { offset: from, length: Math.max(1, to - from) } });
  if (!o) throw new Error('a bundle is missing');
  const data = new Uint8Array(await o.arrayBuffer());
  if (data.length < to - from) throw new Error('a bundle is cut off');
  // An older year may have been taken off meanwhile: its pages must not come back. Read after the lease was taken, and 'off-files' waits for leases.
  // A school's page of all years names every exam: when another exam came or went since, the page that is there (or is built when asked for) is the right one.
  const now2 = run.step === 'older' ? await liveList(env) : null, live = now2 && new Set(now2.exams.map((e) => e.id)), changed = now2 && sameKind(now2, run.exam) !== sameKind(await prepared(env, run), run.exam);
  const overview = /^pages\/results\/[a-z]+\/[a-z]{1,2}\d+\/index\.json\.gz$/, yearOf = (name) => /^pages\/results\/([a-z]+)\/(?:[a-z]{1,2}\d+\/)?(\d{4})\//.exec(name);
  const todo = files.filter((f) => { const y = live && yearOf(f.name); return !skip(f.name) && !(y && !live.has(`${y[1]}-${y[2]}`)) && !(changed && overview.test(f.name)); });
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let f; (f = todo.pop());) {
      if (deps.now() - now > LEASE_MS - 60e3) throw new Error('copying is too slow'); // the lease ends: another one may have the part now
      await env.RESULTS.put(f.name, data.slice(f.start - from, f.start - from + f.length));
    }
  }));
  await env.DB.batch([
    env.DB.prepare('UPDATE necta_parts SET done = 1, lease = 0 WHERE run_id = ? AND step = ? AND n = ?').bind(run.id, run.step, p.n),
    env.DB.prepare('UPDATE necta_runs SET step_tries = 0 WHERE id = ? AND step = ?').bind(run.id, run.step), // it gets further
  ]);
  return true;
}
export async function help(env, deps, id) {
  const run = await getRun(env, id);
  return run && ['files', 'older'].includes(run.step) && await copyOne(env, deps, run) ? {} : { end: true };
}
/** One part of the copying. True when everything is copied. */
async function copy(env, deps, run, kinds) {
  await plan(env, run, kinds);
  if (await copyOne(env, deps, run)) return false;
  if (!await env.DB.prepare('SELECT 1 AS x FROM necta_parts WHERE run_id = ? AND step = ? AND done = 0 LIMIT 1').bind(run.id, run.step).first()) return true;
  await deps.sleep(3000); // a helper is still at the last parts
  return false;
}

// ---------- the live lists ----------

const text = async (o) => new TextDecoder().decode(new Uint8Array(await o.arrayBuffer()));
const gzip = async (s) => new Uint8Array(await new Response(new Blob([s]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer());
const gunzip = async (b) => new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
/** Reads, changes and writes one object; refused when it was changed by somebody else in between. */
async function change(env, key, how, meta = {}, keep = null) {
  const o = await env.RESULTS.get(key);
  if (!o) return false;
  const was = new Uint8Array(await o.arrayBuffer()), now = await how(was);
  if (now === null) return true;
  if (keep && !await env.WORK.head(keep)) await env.WORK.put(keep, was);
  if (!await env.RESULTS.put(key, now, { ...meta, onlyIf: { etagMatches: o.etag } })) throw new Error(`${key} was changed at the same moment`);
  return true;
}
const liveList = async (env) => { const o = await env.RESULTS.get(LIST); if (!o) throw new Error('the live exam list could not be read'); return JSON.parse(await text(o)); };
const prepared = async (env, run) => JSON.parse(new TextDecoder().decode(await fileOf(env, run, 'preview', LIST)));
const setList = (env, how, keep) => change(env, LIST, async (b) => { const live = JSON.parse(new TextDecoder().decode(b)), n = how(live); return JSON.stringify(n) === JSON.stringify(live) ? null : new TextEncoder().encode(JSON.stringify(n)); }, LIST_META, keep).then((ok) => { if (!ok) throw new Error('the live exam list could not be read'); });
async function setIndexes(env, run, how) {
  for (const key of await bundles(env, run, 'pages')) for (const f of (await indexOf(env, key)).values()) if (INDEX.test(f.name)) {
    const made = JSON.parse(await gunzip(await fileOf(env, run, 'pages', f.name)));
    // not stored: the results server works the index out by itself, from the exam list
    await change(env, f.name, async (b) => { const j = JSON.parse(await gunzip(b)), xml = how(j.xml, made.xml); return xml === j.xml ? null : gzip(JSON.stringify({ ...j, xml, modified: made.modified })); });
  }
}
const sameKind = (list, exam) => JSON.stringify(list.exams.filter((e) => e.cat === exam.split('-')[0] && e.id !== exam).map((e) => [e.id, e.key]).sort());

// ---------- the steps ----------

const STEPS = {
  async files(env, deps, run) {
    if ((await liveList(env)).exams.some((e) => e.id === run.exam)) throw new Early('These results are on the website already, published in another way. Cancel ends only this run, not the results on the website.');
    if (!await env.DB.prepare('SELECT 1 AS x FROM necta_parts WHERE run_id = ? AND step = ? LIMIT 1').bind(run.id, 'files').first()) {
      const live = await liveList(env), ours = await prepared(env, run);
      if (sameKind(live, run.exam) !== sameKind(ours, run.exam)) throw new Early('The exams on the website changed after this was prepared, and nothing was sent. Try again prepares it anew.');
      await plan(env, run, ['packed', 'pages']);
      await helpers(env, deps, run);
    }
    if (!await copy(env, deps, run, ['packed', 'pages'])) return;
    // every data file must be there, with its size, before the exam list names the exam
    const there = new Map(await listed(env.RESULTS, `${run.exam}/`));
    for (const key of await bundles(env, run, 'packed')) for (const f of (await indexOf(env, key)).values()) if (!skip(f.name) && there.get(f.name) !== f.length) { await env.DB.prepare('UPDATE necta_parts SET done = 0 WHERE run_id = ? AND step = ?').bind(run.id, run.step).run(); throw new Error('a copied file is missing'); }
    return 'list';
  },
  async list(env, deps, run) {
    const prep = await prepared(env, run), cat = run.exam.split('-')[0], words = run.reads ? await labelOf(env, cat) : null;
    if (run.reads && !words) throw new Stop('The words of the new label are missing. Take back what was sent, then add the label again.');
    // which exam it is and its label's words come from our own database, never from the prepared file
    const { label: _, ...rest } = prep.exams.find((e) => e.id === run.exam), ours = { ...rest, cat, ...(words && { label: examEntry(words) }) };
    await env.DB.prepare('UPDATE necta_runs SET listed = 1 WHERE id = ? AND step = ?').bind(run.id, 'list').run();
    await setList(env, (live) => {
      const there = live.exams.find((e) => e.id === run.exam);
      if (there && there.key !== ours.key) throw new Early('These results are on the website already, published in another way. Cancel ends only this run, not the results on the website.');
      if (sameKind(live, run.exam) !== sameKind(prep, run.exam)) throw new Stop('The exams on the website changed while this was sent. Cancel, then create the post again.');
      const n = mergeRegistry(live, ours); if (lostExams(live, n).length) throw new Error('an exam would be lost'); return n;
    }, `runs/${run.id}/registry-before.json`);
    await setIndexes(env, run, (live, made) => addToIndex(live, made, run.exam));
    return 'post';
  },
  async post(env, deps, run) {
    const r = await deps.cms.publishCommit({ id: run.id });
    if (r.stop) throw new Stop(r.stop);
    return ['site', { commit_oid: r.oid }];
  },
  site: (env, deps, run) => onSite(env, deps, run, 'check'),
  async check(env, deps, run) {
    const why = await looksRight(env, deps, run);
    if (why) {
      if (deps.now() - run.step_at > CHECK_MS) throw new Stop(why);
      await deps.sleep(POLL_MS);
      return;
    }
    const now = deps.now();
    if (await move(env, run.id, ['publishing'], 'live', now, '', { active: null, listed: 2, preview: null, preview_until: null, ended_at: now, step: 'older', step_at: now, step_tries: 0, step_next: 0 })) await env.DB.prepare('UPDATE necta_publisher SET sent_at = 0 WHERE id = 1').run(); // the search engines hear of it now, not tomorrow
  },
  async older(env, deps, run) {
    if (!await env.DB.prepare('SELECT 1 AS x FROM necta_parts WHERE run_id = ? AND step = ? LIMIT 1').bind(run.id, 'older').first()) {
      // next year's preparation needs this exam's packed files, whatever becomes of the older pages
      let n = 0;
      for (const key of await bundles(env, run, 'packed')) { const o = await env.WORK.get(key); await env.WORK.put(`packed/${run.exam}/${n++}.bin`, o.body); }
      await plan(env, run, ['older']); await helpers(env, deps, run);
    }
    if (!await copy(env, deps, run, ['older'])) return;
    await empty(env, `runs/${run.id}/raw/`);
    return 'done';
  },
  async 'off-post'(env, deps, run) { return ['off-site', { commit_oid: (await deps.cms.takeOffCommit({ id: run.id })).oid }]; },
  'off-site': (env, deps, run) => onSite(env, deps, run, 'off-list'),
  async 'off-list'(env, deps, run) {
    // It went live by this run: the owner wants it gone. A run that stopped before that takes away only its own entry, never one that was put there in another way.
    const ours = (await prepared(env, run)).exams.find((e) => e.id === run.exam), mine = (e) => run.listed === 2 || (run.listed === 1 && e.key === ours.key);
    await setList(env, (live) => { const e = live.exams.find((x) => x.id === run.exam); return e && mine(e) ? removeExam(live, run.exam) : live; }, `runs/${run.id}/registry-before-off.json`);
    if (!(await liveList(env)).exams.some((e) => e.id === run.exam)) await setIndexes(env, run, (live) => dropFromIndex(live, run.exam));
    return 'off-files';
  },
  /** Also the pages of the school's other years: they named this exam, and without a stored page the results server makes them from the exam list. */
  async 'off-files'(env, deps, run, holder) {
    if (await env.DB.prepare("SELECT 1 AS x FROM necta_parts p JOIN necta_runs r ON r.id = p.run_id WHERE p.done = 0 AND p.lease > ? AND r.exam LIKE ? || '-%' LIMIT 1").bind(deps.now(), run.exam.split('-')[0]).first()) { await deps.sleep(POLL_MS); return; } // a copier is not finished yet
    const ok = WRITABLE(run.exam), [cat, year] = run.exam.split('-'), own = new RegExp(`^(pages/results/${cat}/[a-z0-9-]+/)${year}(/index\\.json\\.gz)$`);
    // a year that went live after this one links to it as well
    const now0 = await liveList(env), foreign = now0.exams.some((e) => e.id === run.exam);
    if (foreign) { // published in another way meanwhile: its files and pages stay
      if (await move(env, run.id, ['taking off'], 'cancelled', deps.now(), 'These results are on the website, published in another way. They were left as they are.', { step: 'done', step_at: deps.now() })) await empty(env, `runs/${run.id}/`);
      return;
    }
    const olderSent = !!await env.DB.prepare("SELECT 1 AS x FROM necta_parts WHERE run_id = ? AND step = 'older' AND tries > 0 LIMIT 1").bind(run.id).first();
    const later = !run.listed ? [] : now0.exams.filter((e) => e.cat === cat && e.year > Number(year)).map((e) => e.year);
    for (const kind of ['packed', 'pages', ...(olderSent ? ['older'] : [])]) for (const key of await bundles(env, run, kind)) {
      const names = [...(await indexOf(env, key)).keys()].filter((n) => !skip(n) && ok.test(n)).flatMap((n) => [n, ...(own.test(n) ? later.map((y) => n.replace(own, `$1${y}$2`)) : [])]);
      for (let i = 0; i < names.length; i += 1000) { await env.RESULTS.delete(names.slice(i, i + 1000)); await beat(env, holder, deps.now()); }
    }
    await env.RESULTS.delete((await listed(env.RESULTS, `${run.exam}/`)).map(([k]) => k).slice(0, 1000));
    await empty(env, `packed/${run.exam}/`);
    await env.DB.prepare('DELETE FROM necta_parts WHERE run_id = ?').bind(run.id).run();
    const now = deps.now();
    if (await move(env, run.id, ['taking off'], 'taken off', now, run.unbuilt ? UNBUILT : '', { step: 'done', step_at: now })) await empty(env, `runs/${run.id}/`);
  },
};
async function listed(bucket, prefix) {
  const out = [];
  let cursor;
  do { const r = await bucket.list({ prefix, cursor }); out.push(...r.objects.map((o) => [o.key, o.size])); cursor = r.truncated ? r.cursor : undefined; } while (cursor);
  return out;
}
async function helpers(env, deps, run) {
  const { n } = await env.DB.prepare('SELECT count(*) AS n FROM necta_parts WHERE run_id = ? AND step = ?').bind(run.id, run.step).first();
  for (let i = 0; i < Math.min(HELPERS, n - 1); i++) await deps.start({ id: run.id, helper: true });
}
async function onSite(env, deps, run, to) {
  const { stage } = await deps.cms.siteStage({ oid: run.commit_oid });
  if (stage === 'live') return to;
  // taking off goes on without the build: the results themselves must be gone, and the post is a draft from the next build on
  if (to === 'off-list' && (stage === 'failed' || deps.now() - run.step_at > SITE_MS)) return [to, { unbuilt: 1 }];
  if (stage === 'failed') throw new Stop('The website could not be built with the new post. Readers still see the website as it was.');
  if (deps.now() - run.step_at > SITE_MS) throw new Stop('The website has not been updated for 45 minutes. Try again looks once more.');
  await deps.sleep(POLL_MS);
}
/** Looks at the live website as a reader does. '' when everything is right, otherwise the sentence for the owner. */
async function looksRight(env, deps, run) {
  const r = await resultOf(env, run), [cat, year] = run.exam.split('-');
  const get = async (p) => { const a = await deps.fetchImpl(`${env.SITE}${p}`, { headers: { 'user-agent': 'mayobebros-necta-publish', 'cache-control': 'no-cache' }, signal: AbortSignal.timeout(20e3) }); return a.ok ? a.text() : ''; };
  const data = `${run.exam}/${r.school}.txt`, bad = (what) => `${what} is not right on the live website yet. Try again looks once more.`;
  if (!JSON.parse(await get(`/results/data/${LIST}`) || '{"exams":[]}').exams.some((e) => e.id === run.exam)) return bad('The list of exams');
  if (await get(`/results/data/${data}`) !== new TextDecoder().decode(await fileOf(env, run, 'packed', data))) return bad('A school\'s results file');
  if (!(await get(`/results/${cat}/${r.school}/${year}/`)).includes(r.school.toUpperCase())) return bad('A school page');
  if (!(await get(r.page.address)).includes(`data-exam="${run.exam}"`)) return bad('The post');
  if (run.reads && !(await get(labelPage(cat))).includes(r.page.address)) return bad(`The ${cat.toUpperCase()} label`);
  return '';
}

/** One piece for the leader: { end } when there is nothing more to do now. */
export async function lead(env, deps, id, holder) {
  if (!await claim(env, id, holder, deps.now())) return { end: true };
  const run = await env.DB.prepare(`SELECT * FROM necta_runs WHERE id = ? AND ${WORKS}`).bind(id).first();
  if (!run) { await release(env, holder); return { end: true }; }
  // The older years' pages give way to an exam that readers wait for, or that must be gone
  if (run.step === 'older' && await env.DB.prepare(`SELECT 1 AS x FROM necta_runs WHERE ${WORKS} AND step != 'older' AND step_next <= ? LIMIT 1`).bind(deps.now()).first()) { await release(env, holder); return { end: true }; }
  try {
    const r = await STEPS[run.step](env, deps, run, holder);
    if (r) { const [to, set] = Array.isArray(r) ? r : [r]; await next(env, run, to, deps.now(), set); } 
    return {};
  } catch (e) {
    if (deps.killed?.()) throw e;
    const now = deps.now(), tries = run.step_tries + 1, stop = e instanceof Stop;
    if (!stop) console.error(`necta: publishing run ${id}, ${run.step}: ${e.message}`);
    if (run.state === 'publishing' && (stop || tries >= TRIES)) await move(env, id, ['publishing'], 'needs attention', now, stop ? e.message : 'Publishing did not get further after several tries. Try again, or take back what was sent.', { step_tries: 0, step_next: 0, ask: '', ...(e instanceof Early ? { step: '', result: null, opened: 0, preview: null, preview_until: null } : {}) });
    else await env.DB.prepare('UPDATE necta_runs SET step_tries = ?, step_next = ?, note = ? WHERE id = ? AND step = ?').bind(tries, now + Math.min(30, 2 ** Math.min(tries - 1, 5)) * 60e3, run.state === 'taking off' && tries >= 3 ? `Not everything is off the site yet. It is tried again every ${tries > 5 ? 'half hour' : 'few minutes'}.` : '', id, run.step).run();
    if (e instanceof Early) await env.DB.prepare('DELETE FROM necta_parts WHERE run_id = ?').bind(id).run();
    await release(env, holder);
    return { end: true };
  }
}
