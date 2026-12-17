// Workers Analytics Engine (AE) SQL client for the stats cron. Reads the engage Worker's dataset (STATS_DATASET,
// "mayobe_hits") through Cloudflare's SQL API. No dependencies.
//
// Queries are BUILT, never typed: aeSelect() accepts only the logical column names of COLUMNS, the aggregates of
// AGGREGATES, the operators of OPS and values that pass the column's own check. String values are NEVER escaped (the
// escape rule of Cloudflare's SQL dialect is not something to bet on: its docs say "standard SQL", ClickHouse also
// takes backslashes): a value is put between single quotes only when it cannot contain anything to escape. Every value
// must match a strict pattern (STRICT for path and ref, SAFE for the others: letters, digits, spaces and a few harmless
// marks), at most a field cap long; a quote of any kind (' " and the Unicode quotes), a backslash, a semicolon, NUL or
// any control character, '#', '--' and '/*' are refused by construction. A refused value throws AeValueRefused
// (message 'ae_value_refused'); the caller skips that value (e.g. counts it under "(other)"), it never reaches SQL.
// aeQuery() then refuses any SQL with a backslash or double quote anywhere, or a quote, separator or comment outside
// a plain '...' literal. So no text that came from a visitor (a path, a search term) can change a query's shape.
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

import { cfFetchText, credentials, errorDetail, CF_API } from './cf.js';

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
// The only expressions a select item may hold besides a column or an aggregate: { minute: true, as } and { timestamp: true, as } (fixed text).
export const MINUTE = "toStartOfInterval(timestamp, INTERVAL '1' MINUTE)";
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const ALIAS_RE = /^[a-z][a-z0-9_]{0,30}$/;
const DATASET_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const STRING_MAX = 200; // the field cap (cleanPath keeps at most 200 characters; terms 60, UTM values less)
// SQL words and raw AE column names may not be aliases (an alias named blob1 could shadow the column in WHERE).
const RESERVED_ALIAS = /^(blob\d+|double\d+|index\d+|timestamp|_sample_interval|select|from|where|group|by|order|limit|format|json|and|or|not|in|as|asc|desc|having|union|join|on|is|null|like|between|case|when|then|else|end|distinct|count|sum|max|min|avg)$/i;
// Paths and referrer hosts: letters, digits and - _ . / ~ ( ) : [ ] space only (no %). A percent-encoded path is skipped.
const STRICT = { path: /^\/[A-Za-z0-9._~\/-]{0,199}$/, ref: /^[a-z0-9._:()\[\] -]{0,200}$/ };
// Everything else (channel, UTM, screen, browser, os, places, hashes, event kinds and keys, flags): Unicode letters,
// marks and digits, space and _ - . , : / ( ) + & @ = ! ? only. No quote, backslash, ;, #, * or control character.
const SAFE = /^[\p{L}\p{M}\p{N} _\-.,:/()+&@=!?]*$/u;
// Letters that look like quotes (modifier apostrophes, primes): refused too, in case a parser normalises them.
const QUOTE_LIKE = /[ʹ-ʼˈˊˋ′-‷]/u;

// A value the whitelist refuses. The caller skips it; it is never put into SQL.
export class AeValueRefused extends Error {
  constructor(reason) {
    super('ae_value_refused');
    this.name = 'AeValueRefused';
    this.reason = reason;
  }
}
export const isRefusedValue = (e) => e instanceof AeValueRefused;
const LIMIT_MAX = 100_000;
const SQL_MAX = 16_000;

const bad = (reason) => Object.assign(new Error('ae_bad_query'), { reason });

// Checks one string value for a column ('' = any non-path column) and returns it between single quotes, unescaped.
// Throws AeValueRefused for anything outside the column's pattern, longer than the cap, or holding '--', '/*' or '*/'.
export function sqlString(s, col = '') {
  if (typeof s !== 'string') throw new AeValueRefused('not_string');
  if (s.length > STRING_MAX) throw new AeValueRefused('too_long');
  const re = STRICT[col] || SAFE;
  if (!re.test(s) || QUOTE_LIKE.test(s)) throw new AeValueRefused('character');
  if (s.includes('--') || s.includes('/*') || s.includes('*/')) throw new AeValueRefused('comment');
  return `'${s}'`;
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
  return sqlString(v, col);
}

function selectItem(item) {
  if (!item || typeof item !== 'object') throw bad('select');
  const as = item.as ?? item.col;
  if (typeof as !== 'string' || !ALIAS_RE.test(as) || RESERVED_ALIAS.test(as)) throw bad('alias');
  if (item.minute === true && item.col === undefined && item.agg === undefined) {
    // the start of the data point's minute (UTC, 'YYYY-MM-DD HH:MM:SS'): the real-time screen's per-minute series
    if (item.as === undefined) throw bad('alias');
    return { sql: `${MINUTE} AS ${as}`, as, group: MINUTE };
  }
  if (item.timestamp === true && item.col === undefined && item.agg === undefined && item.minute === undefined) {
    // the data point's own time ('YYYY-MM-DD HH:MM:SS', UTC): the real-time screen groups the last 30 minutes by it (its
    // per-minute series and its list of the latest arrivals). A plain column: with groupBy it joins the GROUP BY list.
    if (item.as === undefined) throw bad('alias');
    return { sql: `timestamp AS ${as}`, as, group: 'timestamp' };
  }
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
//   q.select   [{ col: 'path' } | { col: 'path', as: 'p' } | { minute: true, as: 'm' } | { agg: 'n', as: 'views' } | { agg: 'distinct', col: 'visitor', as: 'visitors' } ...]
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

// The SQL with every plain '...' literal blanked (literals never hold an escape: see sqlString).
const outsideLiterals = (sql) => sql.replace(/'[^']*'/g, "''");

// Runs one SQL statement on the AE SQL API and returns its rows (`data`), numbers as numbers.
// POST https://api.cloudflare.com/client/v4/accounts/{CF_ACCOUNT_ID}/analytics_engine/sql, body = the SQL, bearer
// CF_API_TOKEN, 10 s timeout for the whole answer (headers and body). Throws Error('ae_failed') with reason
// 'status <n>', 'timeout', 'network', 'bad_json', 'not_configured' (a non-200 also carries `detail`: the first 200
// characters of Cloudflare's error text, which echoes the SQL, never the token); Error('ae_bad_query') before any
// request for SQL that is not one plain SELECT. An empty result is [] (never null).
export async function aeQuery(env, sql) {
  if (typeof sql !== 'string' || sql.length > SQL_MAX || !/^SELECT\s/.test(sql)) throw bad('not_select');
  if (/[\\"\u0000-\u001f\u007f]/.test(sql)) throw bad('character'); // no backslash, double quote or control character anywhere
  const bare = outsideLiterals(sql);
  if (/'/.test(bare.replace(/''/g, ''))) throw bad('quote'); // an unclosed literal
  if (/;|--|\/\*|#/.test(bare)) throw bad('separator');
  const { account, token } = credentials(env, 'ae_failed');
  const url = `${CF_API}/accounts/${account}/analytics_engine/sql`;
  const { status, text } = await cfFetchText(env, url, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/plain; charset=utf-8', 'User-Agent': 'mayobe-cms' },
    body: sql,
  }, 'ae_failed');
  if (status !== 200) throw Object.assign(new Error('ae_failed'), { reason: `status ${status}`, detail: errorDetail(text) });
  let body;
  try {
    body = JSON.parse(text);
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
