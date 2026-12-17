// A D1 wrapper for tests that records every statement that is PREPARED and every batch that is SENT (sql and binds), so a
// test can say which statements ran and in which round trip. It passes everything through to the real (SQLite) database.
// A heavy statement is one that groups rows of a big per-day table (the rows-read guard's subject).
const HEAVY_TABLES = /FROM (st_page_day|st_dim_day|st_engage_day|st_event_day|st_gsc_page_day|st_gsc_query_day)\b/;
export const isHeavy = (sql) => /\bGROUP BY\b/.test(sql) && HEAVY_TABLES.test(sql);

export function spyDb(env) {
  const db = env.DB;
  const log = { prepared: [], batches: [], reset() { this.prepared.length = 0; this.batches.length = 0; } };
  const wrap = (sql, inner, args) => ({
    sql, args, _inner: inner,
    bind: (...a) => wrap(sql, inner.bind(...a), a),
    first: (...a) => inner.first(...a),
    all: (...a) => inner.all(...a),
    run: (...a) => inner.run(...a),
    _exec: (...a) => inner._exec(...a),
  });
  env.DB = {
    prepare: (sql) => { log.prepared.push(sql); return wrap(sql, db.prepare(sql), []); },
    batch: (list) => { log.batches.push(list.map((s) => ({ sql: s.sql, args: s.args }))); return db.batch(list); },
    raw: db.raw,
  };
  return log;
}

// The heavy statements per batch, in order: [[batch 1's heavy], [batch 2's heavy], ...]
export const heavyByBatch = (log) => log.batches.map((b) => b.filter((s) => isHeavy(s.sql)));
