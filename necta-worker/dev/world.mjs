// The world of the downloader's tests: SQLite for D1, a Map for R2, the stand-in NECTA and a clock that jumps. Nothing leaves this computer.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { wrapD1 } from '../../scripts/lib/d1-shim.mjs';
import { makeR2 } from '../../cms-worker/test/helpers.mjs';
import * as S from '../src/state.js';
import { runnerApi } from '../src/runner-api.js';
import { relayed } from '../src/relay.js';
import { work, tick } from '../src/download.js';
import { standIn, ADDRESS } from './stand-in.mjs';

const TABLES = ['0027_necta.sql', '0028_necta_check.sql', '0029_necta_publish.sql', '0030_necta_labels.sql'].map((f) => fs.readFileSync(new URL(`../../cms-worker/migrations/${f}`, import.meta.url), 'utf8')).join('\n');
const makeD1 = () => { const db = new DatabaseSync(':memory:'); db.exec(TABLES); return wrapD1(db); };
export function setup(nectaOpts = {}) {
  const env = { DB: makeD1(), WORK: makeR2(), SITE: 'https://mayobebros.com' };
  const clock = { t: Date.parse('2031-01-10T08:00:00Z') };
  const necta = standIn({ schools: 100, ...nectaOpts, now: () => clock.t });
  const prepared = [];
  const deps = { now: () => clock.t, sleep: async (ms) => { clock.t += ms; }, fetchImpl: necta.fetch, prepare: async (r) => { prepared.push(r); } };
  deps.via = (id, holder) => relayed('https://mayobebros.com', id, holder, (url, init) => runnerApi(new Request(url, init), env, deps));
  return { env, clock, necta, deps, prepared };
}
/** Lives like Cloudflare: tick() once a minute, and the workers it starts, until the run leaves the download or `until` says stop. */
export async function drive(x, id, { holder = 'a', max = 3000, until = (run) => run.state !== 'downloading' } = {}) {
  let started = false;
  x.deps.start = async () => { started = true; };
  for (let i = 0; i < max; i++) {
    if (until(await S.getRun(x.env, id))) return;
    if (!started) { await tick(x.env, x.deps); if (!started) { x.clock.t += 60e3; continue; } }
    if ((await work(x.env, x.deps, id, holder)).end) started = false;
  }
  throw new Error('the run never ended');
}
/** From the n-th use of `what` on, this process is gone: no network, no bucket, no database, no clean-up. Gives back what brings a new one. */
export function killAt(x, what, after) {
  const real = { fetchImpl: x.deps.fetchImpl, DB: x.env.DB, WORK: x.env.WORK };
  let n = 0, dead = false;
  const gone = () => { throw new Error('killed'); };
  const guard = (kind, f) => async (...a) => { if (dead || (kind === what && ++n > after)) { dead = true; gone(); } return f(...a); };
  x.deps.fetchImpl = guard('fetch', real.fetchImpl);
  x.env.WORK = { ...real.WORK, put: guard('bucket', real.WORK.put), delete: guard('bucket', real.WORK.delete), get: guard('', real.WORK.get), list: guard('', real.WORK.list) };
  x.env.DB = { prepare: (sql) => { const wrap = (st) => ({ bind: (...a) => wrap(st.bind(...a)), first: guard('', () => st.first()), all: guard('', () => st.all()), run: guard('row', () => st.run()) }); return wrap(real.DB.prepare(sql)); } };
  x.deps.killed = () => dead;
  return () => { assert.ok(dead, `never reached ${what} ${after}`); x.deps.fetchImpl = real.fetchImpl; Object.assign(x.env, { DB: real.DB, WORK: real.WORK }); x.deps.killed = () => false; x.clock.t += 6 * 60e3; };
}
export const start = (x) => S.startRun(x.env, { exam: 'csee-2031', address: ADDRESS, by: 1 }, x.clock.t);
export const twice = (necta) => necta.log.filter((l) => /\/s\d+\.htm$/.test(l.url)).map((l) => l.host + l.url).filter((u, i, a) => a.indexOf(u) !== i);
export const gaps = (necta) => necta.log.slice(1).map((l, i) => l.at - necta.log[i].at);
