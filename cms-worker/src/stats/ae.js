// Workers Analytics Engine (AE) SQL client for the stats cron. Reads the engage Worker's dataset (STATS_DATASET,
// "mayobe_hits") through Cloudflare's SQL API. No dependencies.
//
// Queries are BUILT, never typed: aeSelect() accepts only the logical column names of COLUMNS, the aggregates of
// AGGREGATES, the operators of OPS and values that pass the column's own check; every string value goes through
// sqlString(). aeQuery() refuses SQL that has a statement separator or a comment outside a string literal. So no text
// that came from a visitor (a path, a search term) can change a query's shape.
//
// Counting: every count is SUM(_sample_interval) (AE may sample rows itself and records how many each row stands for);
// an estimate from the counter's own 1-in-N sampling is SUM(_sample_interval * double1) (double1 = the rate weight n).
//
// The data-point layout (written by worker/src/hit.js, Task A2; this map must follow it exactly):
//   index1 kind: 'v' view, 'e' event, 'x' set aside
//   blob1 day (Dar es Salaam, YYYY-MM-DD)    blob2 path               blob3 referrer host     blob4 channel
//   blob5 utm source   blob6 utm medium      blob7 utm campaign       blob8 utm term
//   blob9 screen class blob10 browser        blob11 os                blob12 country  blob13 region  blob14 city
//   blob15 visitor hash ('' with DNT/GPC or no salt)                   blob16 group hash (same rule)
//   blob17 event kind on 'e' points, set-aside reason on 'x' points (bot_ua, flood, bad_body, unknown_event)
//   blob18 event key   blob19 flags: comma list in this order of 404, land, dnt, ca, nosalt   blob20 spare
//   double1 rate weight n (1, 2 or 4; 1 on 'x' points)                 double2 Dar es Salaam hour 0-23
// Set-aside ('x') points carry only day, path (when clean), reason and the doubles.

import { cfFetch, credentials, CF_API } from './cf.js';

export const COLUMNS = Object.freeze({
  kind: 'index1',
  day: 'blob1',
  path: 'blob2',
  ref: 'blob3',
  channel: 'blob4',
  utm_source: 'blob5',
  utm_medium: 'blob6',
  utm_campaign: 'blob7',
  utm_term: 'blob8',
  screen: 'blob9',
  browser: 'blob10',
  os: 'blob11',
  country: 'blob12',
  region: 'blob13',
  city: 'blob14',
  visitor: 'blob15',
  group: 'blob16',
  event: 'blob17', // also the set-aside reason on 'x' points
  event_key: 'blob18',
  flags: 'blob19',
  rate: 'double1',
  hour: 'double2',
});
export const FLAGS = Object.freeze(['404', 'land', 'dnt', 'ca', 'nosalt']);
export const KINDS = Object.freeze(['v', 'e', 'x']);

// Aggregates by name. `col` (a COLUMNS name) is needed by max and distinct.
//   n         SUM(_sample_interval)                 points (count)
//   weighted  SUM(_sample_interval * double1)       points times their rate weight (estimated views)
//   max       MAX(<numeric col>)                    e.g. the highest rate in an hour
//   distinct  COUNT(DISTINCT <col>)                 e.g. distinct visitor hashes (filter out '' first)
export const AGGREGATES = Object.freeze(['n', 'weighted', 'max', 'distinct']);
export const OPS = Object.freeze(['=', '!=', '>', '>=', '<', '<=', 'IN', 'NOT IN']);

const NUMERIC = new Set(['rate', 'hour']);
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALIAS_RE = /^[a-z][a-z0-9_]{0,30}$/;
const DATASET_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const STRING_MAX = 512;
const LIMIT_MAX = 100_000;
const SQL_MAX = 16_000;

const bad = (reason) => Object.assign(new Error('ae_bad_query'), { reason });

// A ClickHouse string literal. Refuses anything but a string of at most 512 characters without control characters;
// backslashes and single quotes are escaped.
export function sqlString(s) {
  if (typeof s !== 'string') throw bad('not_string');
  if (s.length > STRING_MAX) throw bad('too_long');
  if (/[\u0000-\u001f\u007f]/.test(s)) throw bad('control_char');
  return `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

function column(name) {
  if (typeof name !== 'string' || !Object.hasOwn(COLUMNS, name)) throw bad('column');
  return COLUMNS[name];
}

function literal(col, v) {
  if (NUMERIC.has(col)) {
    if (typeof v !== 'number' || !Number.isFinite(v)) throw bad('number');
    return String(v);
  }
  if (col === 'day' && (typeof v !== 'string' || !DAY_RE.test(v))) throw bad('day');
  if (col === 'kind' && !KINDS.includes(v)) throw bad('kind');
  return sqlString(v);
}

function selectItem(item) {
  if (!item || typeof item !== 'object') throw bad('select');
  const as = item.as ?? item.col;
  if (typeof as !== 'string' || !ALIAS_RE.test(as)) throw bad('alias');
  if (item.col !== undefined && item.agg === undefined) return { sql: `${column(item.col)} AS ${as}`, as, group: column(item.col) };
  switch (item.agg) {
    case 'n': return { sql: `SUM(_sample_interval) AS ${as}`, as };
    case 'weighted': return { sql: `SUM(_sample_interval * ${COLUMNS.rate}) AS ${as}`, as };
    case 'max':
      if (!NUMERIC.has(item.col)) throw bad('max_col');
      return { sql: `MAX(${column(item.col)}) AS ${as}`, as };
    case 'distinct': return { sql: `COUNT(DISTINCT ${column(item.col)}) AS ${as}`, as };
    default: throw bad('aggregate');
  }
}

function condition(w) {
  if (!w || typeof w !== 'object') throw bad('where');
  const col = column(w.col);
  const op = w.op ?? '=';
  if (!OPS.includes(op)) throw bad('op');
  if (op === 'IN' || op === 'NOT IN') {
    if (!Array.isArray(w.value) || w.value.length < 1 || w.value.length > 50) throw bad('in_list');
    return `${col} ${op} (${w.value.map((v) => literal(w.col, v)).join(', ')})`;
  }
  return `${col} ${op} ${literal(w.col, w.value)}`;
}

function epochSeconds(ms) {
  if (typeof ms !== 'number' || !Number.isInteger(ms) || ms < 0) throw bad('time');
  return Math.floor(ms / 1000);
}

// Builds one SELECT over the dataset.
//   q.select   [{ col: 'path' } | { col: 'path', as: 'p' } | { agg: 'n', as: 'views' } | { agg: 'distinct', col: 'visitor', as: 'visitors' } ...]
//   q.where    [{ col: 'kind', value: 'v' }, { col: 'day', value: '2026-12-12' }, { col: 'visitor', op: '!=', value: '' }, { col: 'event', op: 'IN', value: [...] }]
//   q.since / q.until   milliseconds; timestamp >= since AND timestamp < until (keeps the scan to a few days)
//   q.groupBy  true = every plain column of select (the only grouping allowed)
//   q.orderBy  [{ by: <alias in select>, dir: 'DESC' | 'ASC' }]
//   q.limit    1 to 100,000
// The output always has the same shape, in this order:
//   SELECT <items> FROM <dataset> WHERE <conds joined by AND> [GROUP BY <cols>] [ORDER BY <alias dir, ...>] [LIMIT n] FORMAT JSON
export function aeSelect(env, q) {
  const dataset = datasetOf(env);
  if (!q || typeof q !== 'object' || !Array.isArray(q.select) || q.select.length < 1 || q.select.length > 24) throw bad('select');
  const items = q.select.map(selectItem);
  const aliases = new Set();
  for (const it of items) {
    if (aliases.has(it.as)) throw bad('alias_twice');
    aliases.add(it.as);
  }
  if (!Array.isArray(q.where ?? [])) throw bad('where');
  const where = (q.where || []).map(condition);
  if (q.since !== undefined) where.push(`timestamp >= toDateTime(${epochSeconds(q.since)})`);
  if (q.until !== undefined) where.push(`timestamp < toDateTime(${epochSeconds(q.until)})`);
  if (!where.length) throw bad('no_where'); // never scan the whole dataset by accident
  let sql = `SELECT ${items.map((i) => i.sql).join(', ')} FROM ${dataset} WHERE ${where.join(' AND ')}`;
  const groups = items.filter((i) => i.group).map((i) => i.group);
  if (q.groupBy) {
    if (!groups.length) throw bad('group');
    sql += ` GROUP BY ${groups.join(', ')}`;
  } else if (groups.length && groups.length !== items.length) {
    throw bad('group_missing'); // plain columns next to aggregates need GROUP BY
  }
  if (q.orderBy !== undefined) {
    if (!Array.isArray(q.orderBy) || q.orderBy.length < 1 || q.orderBy.length > 4) throw bad('order');
    sql += ` ORDER BY ${q.orderBy.map((o) => {
      if (!o || !aliases.has(o.by)) throw bad('order');
      const dir = o.dir ?? 'DESC';
      if (dir !== 'DESC' && dir !== 'ASC') throw bad('order');
      return `${o.by} ${dir}`;
    }).join(', ')}`;
  }
  if (q.limit !== undefined) {
    if (!Number.isInteger(q.limit) || q.limit < 1 || q.limit > LIMIT_MAX) throw bad('limit');
    sql += ` LIMIT ${q.limit}`;
  }
  return `${sql} FORMAT JSON`;
}

export function datasetOf(env) {
  const d = env?.STATS_DATASET ?? 'mayobe_hits';
  if (typeof d !== 'string' || !DATASET_RE.test(d)) throw bad('dataset');
  return d;
}

// The SQL with every string literal blanked, to look for what may only appear outside literals.
const outsideLiterals = (sql) => sql.replace(/'(?:[^'\\]|\\.)*'/g, "''");

// Runs one SQL statement on the AE SQL API and returns its rows (`data`), numbers as numbers.
// POST https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/analytics_engine/sql, body = the SQL, bearer
// CF_API_TOKEN, 10 s timeout. Throws Error('ae_failed') with reason 'status <n>', 'timeout', 'network', 'bad_json',
// 'not_configured'; Error('ae_bad_query') before any request for SQL that is not one plain SELECT.
// An empty result is [] (never null).
export async function aeQuery(env, sql) {
  if (typeof sql !== 'string' || sql.length > SQL_MAX || !/^SELECT\s/.test(sql)) throw bad('not_select');
  const bare = outsideLiterals(sql);
  if (/'/.test(bare.replace(/''/g, ''))) throw bad('quote'); // an unclosed literal
  if (/;|--|\/\*|#/.test(bare)) throw bad('separator');
  const { account, token } = credentials(env, 'ae_failed');
  const url = `${CF_API}/accounts/${account}/analytics_engine/sql`;
  const res = await cfFetch(env, url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain; charset=utf-8', 'User-Agent': 'mayobe-cms' },
    body: sql,
  }, 'ae_failed');
  if (res.status !== 200) throw Object.assign(new Error('ae_failed'), { reason: `status ${res.status}` });
  let body;
  try {
    body = await res.json();
  } catch {
    throw Object.assign(new Error('ae_failed'), { reason: 'bad_json' });
  }
  if (!body || typeof body !== 'object' || (body.data !== undefined && !Array.isArray(body.data))) {
    throw Object.assign(new Error('ae_failed'), { reason: 'bad_json' });
  }
  return toNumbers(body.data || [], body.meta || []);
}

// ClickHouse quotes 64-bit integers in JSON ("12"); the meta types say which columns are numbers.
const NUM_TYPE = /^(Nullable\()?(U?Int\d+|Float\d+|Decimal)/;
export function toNumbers(rows, meta) {
  const numeric = new Set(meta.filter((m) => m && typeof m.name === 'string' && NUM_TYPE.test(String(m.type))).map((m) => m.name));
  if (!numeric.size) return rows;
  return rows.map((r) => {
    const o = { ...r };
    for (const k of numeric) if (o[k] !== null && o[k] !== undefined) o[k] = Number(o[k]);
    return o;
  });
}
