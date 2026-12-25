// The check for new results: reads NECTA's two front pages, compares the exams and years they link to with the live exam list, and looks once at
// the page of each new one. Asked for by the CMS (the owner's button) or every three hours by tick; it always runs behind
// mayobebros.com/necta-run/check/<ticket>, because what leaves from there carries the website's name (relay.js). It never starts a run.
import { examDef, knownExam, NECTA_HOSTS } from '../../scripts/lib/necta-exams.mjs';
import { READS } from '../../scripts/lib/results-exams.mjs';
import { layoutOf } from '../../scripts/lib/results-recheck.mjs';
import { USER_AGENT } from '../../scripts/lib/necta-fetch.mjs';
import { decodeBuffer } from '../../scripts/lib/necta-parse.mjs';
import { readList } from '../../scripts/lib/necta-list.mjs';
import { activeRun, NOBODY_ASKS, OPEN_MS } from './state.js';

export const FRONT = ['https://www.necta.go.tz/', 'https://matokeo.necta.go.tz/'];
export const EVERY_MS = 3 * 3600e3, LEASE_MS = 45e3;
const WAIT_MS = 7000, GAP_MS = 1000, NEW_MAX = 6, WHOLE_MS = 18e3; // the whole check ends before the CMS (22 s) stops waiting and long before the lease ends
const LINK = /https?:\/\/([a-z]+\.necta\.go\.tz)\/results\/(\d{4})\/([a-z]{2,8})\/([A-Za-z0-9_-]+\.html?)/gi;
const PRIMARY = ['psle', 'sfna'], SITES = ['necta.go.tz', 'www.necta.go.tz', ...NECTA_HOSTS];

/** { "csee-2026": address } of every results link on a page. */
export function linksOf(html) {
  const out = {};
  for (const [, host, year, exam, file] of String(html).matchAll(LINK)) {
    const h = host.toLowerCase(), id = `${exam.toLowerCase()}-${year}`;
    if (NECTA_HOSTS.includes(h)) out[id] ??= `https://${h}/results/${year}/${exam.toLowerCase()}/${file}`;
  }
  return out;
}
/** Exam-years newer than what the site has. An old year NECTA happens to link again is not news. */
export function newOnes(links, exams, year) {
  return Object.keys(links).filter((id) => {
    const [cat, y] = id.split('-'), have = exams.filter((e) => e.cat === cat).map((e) => e.year);
    return have.length ? Number(y) > Math.max(...have) : Number(y) >= year - 1 && Number(y) <= year + 1;
  }).sort((a, b) => b.slice(-4) - a.slice(-4) || a.localeCompare(b));
}

/** The two years before the newest one of an exam whose label the owner added: NECTA links only the newest, and the site began with that one. */
export function olderOnes(exams) {
  return [...new Set(exams.filter((e) => e.label).map((e) => e.cat))].flatMap((cat) => {
    const have = exams.filter((e) => e.cat === cat).map((e) => e.year), top = Math.max(...have);
    return [top - 1, top - 2].filter((y) => !have.includes(y)).map((y) => `${cat}-${y}`);
  });
}

/**
 * Which known exam is an unknown one like? Its list is read with every reader there is, and then its first and last page: what the readers know can
 * become a label of the website (scripts/lib/results-exams.mjs). { reads: '' } when nothing fits. `page` = the check's own way to NECTA.
 */
export async function likeWhat(id, address, html, page) {
  const seen = new Map();
  for (const reads of READS) {
    let list;
    try { list = (await readList(examDef(id, address, reads), async () => html)).list; } catch { continue; }
    for (const c of list.length ? new Set([list[0], list.at(-1)]) : []) {
      if (!seen.has(c.url) && seen.size < 2) seen.set(c.url, await page(c.url));
      if (seen.get(c.url) && layoutOf(reads, seen.get(c.url), c.code) === 'known') return { reads, schools: list.length };
    }
  }
  return { reads: '', schools: null };
}

/** Leave to check now: a ticket for one check, or null while another one is running or a download may still have a request open at NECTA. */
export async function askCheck(env, now, by = null) {
  const ticket = crypto.randomUUID();
  const r = await env.DB.prepare(`UPDATE necta_check SET ticket = ?, lease = ?, asked_at = ?, asked_by = ? WHERE id = 1 AND lease <= ? AND ${NOBODY_ASKS}`).bind(ticket, now + LEASE_MS, now, by, now, now - OPEN_MS).run();
  return r.meta.changes ? ticket : null;
}
const end = (env, ticket, now, ok, note) => env.DB.prepare('UPDATE necta_check SET at = ?, ok = ?, note = ?, ticket = NULL, lease = 0 WHERE id = 1 AND ticket = ?').bind(now, ok ? 1 : 0, note, ticket).run();
/** Whoever waited for the check gave up. The check may have begun (runCheck changed the ticket); what it still writes after this counts for nothing. */
export const checkFailed = async (env, ticket, now) => { for (const t of [ticket, `${ticket}+`]) await end(env, t, now, false, 'The check did not finish. Try again in a minute.'); };

/** The check itself. False when the ticket is not the one that was given out, or was used before. */
export async function runCheck(env, deps, ticket) {
  const took = await env.DB.prepare('UPDATE necta_check SET ticket = ? WHERE id = 1 AND ticket = ? AND lease > ?').bind(`${ticket}+`, ticket, deps.now()).run();
  if (!took.meta.changes) return false;
  ticket = `${ticket}+`;
  const until = deps.now() + WHOLE_MS, by = (await env.DB.prepare('SELECT asked_by FROM necta_check WHERE id = 1').first()).asked_by;
  // a second after whatever we asked NECTA last, also when that was a download or an earlier check
  let last = (await env.DB.prepare('SELECT max(coalesce((SELECT max(beat) FROM necta_runs), 0), coalesce((SELECT at FROM necta_check WHERE id = 1), 0)) AS at').first()).at;
  /** One page as text, null when it is not there. */
  const page = async (url) => {
    for (let hop = 0; hop < 3; hop++) {
      const wait = Math.min(GAP_MS, last + GAP_MS - deps.now());
      if (wait > 0) await deps.sleep(wait);
      const left = until - deps.now();
      if (left < 500) throw new Error('no time left');
      last = deps.now();
      const r = await deps.fetchImpl(url, { redirect: 'manual', headers: { 'User-Agent': USER_AGENT, Accept: 'text/html' }, signal: AbortSignal.timeout(Math.min(WAIT_MS, left)) });
      if (r.status === 404) return null;
      if (r.ok) return decodeBuffer(new Uint8Array(await r.arrayBuffer()));
      const to = r.status >= 300 && r.status < 400 && r.headers.get('location');
      if (!to) throw new Error(`answered ${r.status}`);
      const u = new URL(to, url); // a redirect is a request of its own: a second later, and only within NECTA
      if (u.protocol !== 'https:' || !SITES.includes(u.hostname)) throw new Error('sent elsewhere');
      url = u.href;
    }
    throw new Error('sent around');
  };
  try {
    const live = await (await deps.fetchImpl(`${env.SITE}/results/data/registry.json`, { headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(WAIT_MS) })).json();
    if (!Array.isArray(live?.exams) || !live.exams.length) throw new Error('no exam list');
    const links = {};
    let silent = 0;
    for (const url of FRONT) { try { Object.assign(links, { ...linksOf(await page(url) ?? ''), ...links }); } catch { silent++; } }
    if (silent === FRONT.length) { await end(env, ticket, deps.now(), false, 'NECTA\'s website did not answer. Try again later.'); return true; }
    // both answered and link to no results at all: the pages have changed, and "nothing new" would be a guess
    if (!Object.keys(links).length) { await end(env, ticket, deps.now(), false, 'NECTA\'s front page has changed and could not be read. Look at NECTA\'s website yourself, and tell Claude.'); return true; }
    const now = new Date(deps.now()).getUTCFullYear(), older = olderOnes(live.exams), fresh = newOnes(links, live.exams, now), kept = [];
    for (const id of older) { const [cat, y] = id.split('-'); links[id] ??= `https://${NECTA_HOSTS[0]}/results/${y}/${cat}/index.htm`; }
    const had = new Map((await env.DB.prepare('SELECT * FROM necta_found').all()).results.map((f) => [f.exam, f]));
    let unread = 0, looked = 0;
    for (const id of [...fresh.sort((a, b) => had.has(a) - had.has(b)), ...older]) { // the ones not seen before come first, earlier years last
      const [cat] = id.split('-'), before = live.exams.filter((e) => e.cat === cat).sort((a, b) => b.year - a.year)[0];
      const known = had.get(id);
      let def = null, address = links[id], html = null, schools = null, reads = knownExam(cat) ? '' : known?.reads || (older.includes(id) && before.label.reads) || '';
      try { def = examDef(id, address, reads); } catch { /* an exam nobody knows yet: likeWhat() */ }
      if (known?.ignored_at || looked++ >= NEW_MAX) { if (known) kept.push(id); continue; } // its turn comes at a later check
      {
        const at = new URL(address).hostname;
        try {
          for (const host of [at, NECTA_HOSTS.find((h) => h !== at)]) { // NECTA links addresses it has moved away from
            const u = new URL(address); u.hostname = host;
            html = await page(u.href);
            if (html !== null) { address = u.href; break; }
          }
        } catch { unread++; if (known) kept.push(id); continue; }
        if (html === null) continue; // linked, but not there yet
        if (!def) { try { ({ reads, schools } = await likeWhat(id, address, html, page)); } catch { unread++; } }
        else if (!PRIMARY.includes(cat)) { try { schools = (await readList(examDef(id, address, reads), async () => html)).list.length || null; } catch { /* the download will say what is wrong */ } }
      }
      kept.push(id);
      const guess = def && !schools && before ? 1 : 0;
      await env.DB.prepare(`INSERT INTO necta_found (exam, address, schools, guess, first_at, told_at, reads) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
        ON CONFLICT(exam) DO UPDATE SET address = excluded.address, schools = excluded.schools, guess = excluded.guess, reads = excluded.reads`).bind(id, address, guess ? before.total : schools, guess, deps.now(), by || older.includes(id) ? deps.now() : null, reads).run(); // the owner who pressed the button sees it, and an earlier year is no news: no email
    }
    const on = new Set(live.exams.map((e) => e.id));
    for (const { exam } of (await env.DB.prepare('SELECT exam FROM necta_found').all()).results) if (on.has(exam) || (!silent && !unread && !kept.includes(exam))) await env.DB.prepare('DELETE FROM necta_found WHERE exam = ? AND (ignored_at IS NULL OR ?)').bind(exam, on.has(exam) ? 1 : 0).run();
    const part = silent || unread;
    await end(env, ticket, deps.now(), !part, part ? 'Part of NECTA\'s website did not answer, so this check is not complete. Try again later.' : '');
  } catch {
    await end(env, ticket, deps.now(), false, 'The check could not be done: our own list of exams did not answer. Try again in a minute.');
  }
  return true;
}

/** Once a minute, from the cron: a quiet check when three hours have passed, unless it is switched off or a run is active. */
export async function quietCheck(env, deps) {
  const c = await env.DB.prepare('SELECT * FROM necta_check WHERE id = 1').first();
  if (!c?.auto || deps.now() - c.asked_at < EVERY_MS || await activeRun(env)) return;
  const ticket = await askCheck(env, deps.now());
  if (ticket) { try { await deps.check(ticket); } catch { await checkFailed(env, ticket, deps.now()); } }
}
