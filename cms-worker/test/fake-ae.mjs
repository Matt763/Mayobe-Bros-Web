// A stand-in for Cloudflare's Analytics Engine SQL API and GraphQL Analytics API, for tests (and A7's rollup tests).
// Put it on env.CLOUDFLARE: every outbound request of src/stats/ae.js and cf.js goes through env.CLOUDFLARE.fetch.
//
//   const ae = fakeAe([point({ kind: 'v', day: '2026-12-12', path: '/', visitor: 'h1' }), ...], { accountRequests: 1234 });
//   const env = makeEnv({ CLOUDFLARE: ae, CF_ACCOUNT_ID: ACCOUNT, CF_API_TOKEN: 'tok', STATS_DATASET: 'mayobe_hits' });
//
// It answers exactly the SQL grammar aeSelect() writes (nothing more; anything else is a 422 like the real API):
//   SELECT item, ... FROM <dataset> WHERE cond AND ... [GROUP BY col, ...] [ORDER BY alias ASC|DESC, ...] [LIMIT n] FORMAT JSON
//   item: <col> AS a | timestamp AS a | toStartOfInterval(timestamp, INTERVAL '1' MINUTE) AS a | SUM(_sample_interval) AS a | SUM(_sample_interval * double1) AS a | MAX(<col>) AS a | COUNT(DISTINCT <col>) AS a
//   cond: <col> =|!=|>|>=|<|<= <literal> | <col> [NOT] IN (<literal>, ...) | timestamp >=|< toDateTime(<seconds>)
// by running the same aggregation in JavaScript over the fixture rows. Like ClickHouse it quotes 64-bit integer
// results ("12", type UInt64), and an aggregate-only query over no rows still gives one row of zeros.
//
// Rows are raw data points: { timestamp (ms), index1, blob1..blob20, double1, double2, _sample_interval }.
// point() builds one from the logical names of COLUMNS in src/stats/ae.js (defaults: '' blobs, rate 1, hour 0,
// _sample_interval 1, timestamp = half past its hour on `day` in Dar es Salaam).
//
// Controls: ae.rows (the fixture, may be changed between calls), ae.queries (every SQL received), ae.auth (the last
// Authorization header), ae.fail = null | <HTTP status> | 'timeout' | 'network' | 'bad_json' (every request) or
// ae.failNext (the next request only), ae.accountRequests (the GraphQL answer), ae.graphql (bodies received),
// ae.calls (all requests).

import { COLUMNS } from '../src/stats/ae.js';

export const ACCOUNT = '0123456789abcdef0123456789abcdef'; // a well-formed test account id

export function point(f = {}) {
  const row = { _sample_interval: f.sample ?? 1, index1: '', double1: 1, double2: 0 };
  for (let i = 1; i <= 20; i++) row[`blob${i}`] = '';
  for (const [k, v] of Object.entries(f)) {
    if (k === 'sample' || k === 'timestamp') continue;
    if (!Object.hasOwn(COLUMNS, k)) throw new Error(`point(): unknown field ${k}`);
    row[COLUMNS[k]] = v;
  }
  // default timestamp: half past the point's Dar es Salaam hour on its day (00:00 EAT = 21:00 UTC the day before)
  const day = row.blob1 || '2026-12-12';
  row.timestamp = f.timestamp ?? Date.parse(`${day}T00:00:00Z`) - 3 * 3600e3 + row.double2 * 3600e3 + 30 * 60e3;
  return row;
}

// ---- tokenizer and parser of aeSelect()'s grammar ----
function tokens(sql) {
  const out = [];
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === "'") {
      let v = '';
      i++;
      for (;;) {
        if (i >= sql.length) throw new Error('unclosed string');
        const d = sql[i];
        if (d === '\\') throw new Error('backslash in a literal'); // aeSelect never writes one
        if (d === "'") { i++; break; }
        v += d;
        i++;
      }
      out.push({ t: 'str', v });
      continue;
    }
    const num = /^\d+(\.\d+)?/.exec(sql.slice(i));
    if (num) { out.push({ t: 'num', v: Number(num[0]) }); i += num[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_]*/.exec(sql.slice(i));
    if (id) { out.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    const op = /^(!=|>=|<=|=|>|<|\(|\)|,|\*)/.exec(sql.slice(i));
    if (op) { out.push({ t: 'op', v: op[0] }); i += op[0].length; continue; }
    throw new Error(`unexpected ${c}`);
  }
  return out;
}

const RAW = /^(index1|blob([1-9]|1\d|20)|double([1-9]|1\d|20)|_sample_interval|timestamp)$/;

export function parse(sql) {
  const tk = tokens(sql);
  let p = 0;
  const peek = (v) => tk[p] && (v === undefined || tk[p].v === v);
  const take = (v) => {
    const t = tk[p];
    if (!t || (v !== undefined && t.v !== v)) throw new Error(`expected ${v} at ${p}, got ${t ? t.v : 'end'}`);
    p++;
    return t;
  };
  const minute = () => {
    take('toStartOfInterval'); take('('); take('timestamp'); take(','); take('INTERVAL');
    const n = take();
    if (n.t !== 'str' || n.v !== '1') throw new Error('bad interval');
    take('MINUTE'); take(')');
    return MINUTE_COL;
  };
  const col = () => {
    if (peek('toStartOfInterval')) return minute();
    const t = take();
    if (t.t !== 'id' || !RAW.test(t.v) || t.v === '_sample_interval') throw new Error(`bad column ${t.v}`);
    return t.v === 'timestamp' ? TS_COL : t.v; // 'timestamp' as a column is aeSelect's { timestamp: true } item (WHERE reads it apart)
  };
  const literal = () => {
    const t = take();
    if (t.t !== 'str' && t.t !== 'num') throw new Error('bad literal');
    return t.v;
  };
  take('SELECT');
  const items = [];
  for (;;) {
    let item;
    if (peek('SUM')) {
      take('SUM'); take('('); take('_sample_interval');
      if (peek('*')) { take('*'); item = { agg: 'weighted', col: col() }; } else item = { agg: 'n' };
      take(')');
    } else if (peek('MAX')) {
      take('MAX'); take('('); item = { agg: 'max', col: col() }; take(')');
    } else if (peek('COUNT')) {
      take('COUNT'); take('('); take('DISTINCT'); item = { agg: 'distinct', col: col() }; take(')');
    } else {
      item = { col: col() };
    }
    take('AS');
    item.as = take().v;
    items.push(item);
    if (peek(',')) { take(','); continue; }
    break;
  }
  take('FROM');
  const dataset = take().v;
  take('WHERE');
  const where = [];
  for (;;) {
    if (peek('timestamp')) {
      take('timestamp');
      const op = take().v;
      take('toDateTime'); take('(');
      const s = take();
      take(')');
      if (op !== '>=' && op !== '<') throw new Error('bad time op');
      where.push({ col: 'timestamp', op, value: s.v * 1000 });
    } else {
      const c = col();
      let op = take().v;
      if (op === 'NOT') { take('IN'); op = 'NOT IN'; }
      if (op === 'IN' || op === 'NOT IN') {
        take('(');
        const vals = [literal()];
        while (peek(',')) { take(','); vals.push(literal()); }
        take(')');
        where.push({ col: c, op, value: vals });
      } else {
        if (!['=', '!=', '>', '>=', '<', '<='].includes(op)) throw new Error(`bad op ${op}`);
        where.push({ col: c, op, value: literal() });
      }
    }
    if (peek('AND')) { take('AND'); continue; }
    break;
  }
  let groupBy = null;
  if (peek('GROUP')) {
    take('GROUP'); take('BY');
    groupBy = [col()];
    while (peek(',')) { take(','); groupBy.push(col()); }
  }
  let orderBy = null;
  if (peek('ORDER')) {
    take('ORDER'); take('BY');
    orderBy = [];
    for (;;) {
      const by = take().v;
      const dir = take().v;
      if (dir !== 'ASC' && dir !== 'DESC') throw new Error('bad dir');
      orderBy.push({ by, dir });
      if (peek(',')) { take(','); continue; }
      break;
    }
  }
  let limit = null;
  if (peek('LIMIT')) { take('LIMIT'); limit = take().v; }
  take('FORMAT'); take('JSON');
  if (p !== tk.length) throw new Error('trailing tokens');
  return { items, dataset, where, groupBy, orderBy, limit };
}

// The pseudo column of aeSelect's { minute: true } item: the start of the point's minute, 'YYYY-MM-DD HH:MM:SS' (UTC).
const MINUTE_COL = '__minute';
// The pseudo column of aeSelect's { timestamp: true } item: the point's own time, 'YYYY-MM-DD HH:MM:SS' (UTC).
const TS_COL = '__timestamp';
const tsOf = (ms) => new Date(Math.floor(ms / 1000) * 1000).toISOString().slice(0, 19).replace('T', ' ');
const minuteOf = (ms) => new Date(Math.floor(ms / 60e3) * 60e3).toISOString().slice(0, 19).replace('T', ' ');

function test(row, w) {
  const v = row[w.col];
  switch (w.op) {
    case '=': return v === w.value;
    case '!=': return v !== w.value;
    case '>': return v > w.value;
    case '>=': return v >= w.value;
    case '<': return v < w.value;
    case '<=': return v <= w.value;
    case 'IN': return w.value.includes(v);
    case 'NOT IN': return !w.value.includes(v);
    default: throw new Error('op');
  }
}

// Runs a parsed query over rows. Returns { meta, data } shaped like the SQL API's JSON.
export function run(q, rows) {
  if (q.items.some((i) => i.col === MINUTE_COL)) rows = rows.map((r) => ({ ...r, [MINUTE_COL]: minuteOf(r.timestamp) }));
  if (q.items.some((i) => i.col === TS_COL)) rows = rows.map((r) => ({ ...r, [TS_COL]: tsOf(r.timestamp) }));
  const hits = rows.filter((r) => q.where.every((w) => test(r, w)));
  const plain = q.items.filter((i) => !i.agg);
  const aggs = q.items.filter((i) => i.agg);
  if (plain.length && !q.groupBy) {
    if (aggs.length) throw new Error('plain columns need GROUP BY');
  }
  if (q.groupBy) {
    for (const i of plain) if (!q.groupBy.includes(i.col)) throw new Error(`${i.col} is not grouped`);
  }
  const groups = new Map();
  if (q.groupBy) {
    for (const r of hits) {
      const key = JSON.stringify(q.groupBy.map((c) => r[c]));
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(r);
    }
  } else if (aggs.length) {
    groups.set('[]', hits);
  } else {
    hits.forEach((r, n) => groups.set(String(n), [r]));
  }
  let data = [...groups.values()].map((list) => {
    const o = {};
    for (const i of q.items) {
      if (!i.agg) o[i.as] = list[0][i.col];
      else if (i.agg === 'n') o[i.as] = list.reduce((s, r) => s + r._sample_interval, 0);
      else if (i.agg === 'weighted') o[i.as] = list.reduce((s, r) => s + r._sample_interval * r[i.col], 0);
      else if (i.agg === 'max') o[i.as] = list.length ? Math.max(...list.map((r) => r[i.col])) : 0;
      else if (i.agg === 'distinct') o[i.as] = new Set(list.map((r) => r[i.col])).size;
    }
    return o;
  });
  if (q.orderBy) {
    data.sort((a, b) => {
      for (const { by, dir } of q.orderBy) {
        if (a[by] < b[by]) return dir === 'ASC' ? -1 : 1;
        if (a[by] > b[by]) return dir === 'ASC' ? 1 : -1;
      }
      return 0;
    });
  }
  if (q.limit !== null) data = data.slice(0, q.limit);
  const type = (i) => {
    if (i.agg === 'n' || i.agg === 'distinct') return 'UInt64';
    if (i.agg) return 'Float64';
    return /^double/.test(i.col) ? 'Float64' : 'String';
  };
  const meta = q.items.map((i) => ({ name: i.as, type: type(i) }));
  // ClickHouse quotes 64-bit integers in JSON
  data = data.map((o) => {
    const c = { ...o };
    for (const i of q.items) if (type(i) === 'UInt64') c[i.as] = String(c[i.as]);
    return c;
  });
  return { meta, data, rows: data.length, rows_before_limit_at_least: data.length };
}

const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

export function fakeAe(rows = [], { accountRequests = 0, dataset = 'mayobe_hits', account = ACCOUNT } = {}) {
  return {
    rows,
    queries: [],
    graphql: [],
    calls: 0,
    auth: null,
    fail: null,
    failNext: null,
    accountRequests,
    async fetch(url, init = {}) {
      this.calls++;
      const h = new Headers(init.headers || {});
      this.auth = h.get('Authorization');
      const failure = this.failNext ?? this.fail;
      this.failNext = null;
      if (failure === 'timeout') {
        return new Promise((_, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        });
      }
      if (failure === 'network') throw new TypeError('fetch failed');
      if (failure === 'bad_json') return reply(200, 'not json');
      if (typeof failure === 'number') return reply(failure, { errors: [{ message: 'failure' }] });
      if (url === 'https://api.cloudflare.com/client/v4/graphql') {
        const body = JSON.parse(init.body);
        this.graphql.push(body);
        return reply(200, { data: { viewer: { accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: this.accountRequests } }] }] } }, errors: null });
      }
      if (url !== `https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`) return reply(404, { errors: [{ message: 'not found' }] });
      if (init.method !== 'POST') return reply(405, 'method');
      const sql = String(init.body);
      this.queries.push(sql);
      let q;
      try {
        q = parse(sql);
      } catch (e) {
        return reply(422, `cannot parse: ${e.message}`);
      }
      if (q.dataset !== dataset) return reply(422, 'unknown dataset');
      return reply(200, run(q, this.rows));
    },
  };
}
