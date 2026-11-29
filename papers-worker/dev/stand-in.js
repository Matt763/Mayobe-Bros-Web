// Stand-ins for the R2 bucket, for the tests and for scripts/serve.mjs. NOT part of the deployed Worker (wrangler bundles only what src/index.js imports).
// They follow the R2 binding as documented: head(key) -> object without body or null; get(key, { range }) -> object with `body` (a ReadableStream), or null;
// `size` is always the size of the whole object; a ranged get also carries `range: { offset, length }`; httpEtag is the quoted strong ETag.
// A range that starts at or after the end of a non-empty object throws, as R2 does (error 10039): the Worker must work out ranges itself and never rely on that.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const KEY_RE = /^(?:pdf\/[0-9a-f]{16}\.pdf|view\/[0-9a-f]{16}\.mbv|registry\.json)$/;
const toBytes = (v) => (typeof v === 'string' ? new TextEncoder().encode(v) : new Uint8Array(v));
const md5 = (bytes) => crypto.createHash('md5').update(bytes).digest('hex');

function resolveRange(range, size) {
  if (!range) return { offset: 0, length: size };
  if (typeof range.get === 'function') throw new Error('stand-in R2: a Headers object as range is not implemented, pass { offset, length }');
  if (range.suffix !== undefined) { const length = Math.min(range.suffix, size); return { offset: size - length, length }; }
  const offset = range.offset ?? 0;
  if (offset > size || (offset === size && size > 0)) throw new Error('The requested range is not satisfiable (10039)');
  const length = range.length === undefined ? size - offset : Math.min(range.length, size - offset);
  return { offset, length };
}

/** The R2 methods over any source that can say what an object is: lookup(key) -> { size, etag, read(offset, length) -> bytes } or null. `calls` records every call. */
function bucketOver(lookup, calls) {
  const info = (key, o) => ({ key, size: o.size, etag: o.etag, httpEtag: `"${o.etag}"`, uploaded: new Date(0), httpMetadata: {}, customMetadata: {} });
  return {
    calls,
    async head(key) {
      calls.push({ op: 'head', key });
      const o = await lookup(key);
      return o ? info(key, o) : null;
    },
    async get(key, opts = {}) {
      calls.push({ op: 'get', key, range: opts.range || null });
      if (opts.onlyIf) throw new Error('stand-in R2: onlyIf is not implemented');
      const o = await lookup(key);
      if (!o) return null;
      const { offset, length } = resolveRange(opts.range, o.size);
      const bytes = length ? await o.read(offset, length) : new Uint8Array(0);
      const res = {
        ...info(key, o),
        body: new Blob([bytes]).stream(),
        bodyUsed: false,
        async arrayBuffer() { return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
        async text() { return new TextDecoder().decode(bytes); },
      };
      if (opts.range) res.range = { offset, length };
      return res;
    },
  };
}

/**
 * A bucket held in memory: files is { key: string | bytes }. Extra helpers for tests: set(key, value), remove(key), fail(op, error, key) to make every
 * later `head`, `get` (or `*` for both) throw (only for `key`, when one is given), and `calls` (the log).
 */
export function memoryBucket(files = {}) {
  const store = new Map(Object.entries(files).map(([k, v]) => [k, toBytes(v)]));
  const calls = [];
  const failing = new Map();
  const bucket = bucketOver(async (key) => {
    const bytes = store.get(key);
    return bytes ? { size: bytes.length, etag: md5(bytes), read: async (offset, length) => bytes.slice(offset, offset + length) } : null;
  }, calls);
  for (const op of ['head', 'get']) {
    const real = bucket[op];
    bucket[op] = async (...a) => {
      const f = [failing.get(op), failing.get('*')].find((x) => x && (!x.key || x.key === a[0]));
      if (f) { calls.push({ op, key: a[0], failed: true }); throw f.error; }
      return real(...a);
    };
  }
  return Object.assign(bucket, {
    store,
    set(key, value) { store.set(key, toBytes(value)); },
    remove(key) { store.delete(key); },
    fail(op, error = new Error('R2 is down'), key = '') { if (error === null) failing.delete(op); else failing.set(op, { error, key }); },
  });
}

/**
 * Where the preview finds the published files: PAPERS_DIST, else ~/papers-site/dist, else ~/papers-site/trial (each with pdf/ and view/). Null when none exists.
 * A default folder counts only when pdf/ holds at least one .pdf (a dist folder that the stamper has created but not filled yet is passed over); a folder named
 * by PAPERS_DIST counts as soon as it has a pdf/ folder and is never replaced by another.
 */
export function findDist(vars = process.env, home = os.homedir()) {
  const isDir = (d) => { try { return fs.statSync(path.join(d, 'pdf')).isDirectory(); } catch { return false; } };
  const filled = (d) => { try { return fs.readdirSync(path.join(d, 'pdf')).some((n) => n.endsWith('.pdf')); } catch { return false; } };
  const explicit = !!vars.PAPERS_DIST;
  const list = explicit ? [vars.PAPERS_DIST] : [path.join(home, 'papers-site', 'dist'), path.join(home, 'papers-site', 'trial')];
  const dir = list.find((d) => (explicit ? isDir(d) : filled(d)));
  return dir ? { dir, tried: list } : { dir: null, tried: list };
}

/** The stamper's own record of what it published (data/stamped.json): next to the dist folder, or inside it (the trial folder). */
function stampedPath(dir) {
  return [path.join(dir, 'data', 'stamped.json'), path.join(dir, '..', 'data', 'stamped.json')].find((f) => fs.existsSync(f)) || null;
}

/** registry.json made from stamped.json: { "<hash16>": "/past-papers/<exam>/<subject>/<year>/" } */
export function registryFromStamped(stamped) {
  const out = {};
  for (const d of Object.values((stamped && stamped.docs) || {})) {
    if (!d || !/^[0-9a-f]{16}$/.test(d.file || '') || !d.url) continue;
    try { out[d.file] = new URL(d.url).pathname; } catch { /* not an address */ }
  }
  return out;
}

/**
 * A bucket over a folder shaped like dist/: pdf/<hash>.pdf, view/<hash>.mbv, registry.json. Only those three kinds of key exist; anything else is "not found".
 * A missing registry.json is made on the fly from stamped.json when that can be found.
 */
export function folderBucket(dir) {
  const memo = new Map(); // key -> { sig, etag }
  let reg = null; // { sig, bytes }
  const lookup = async (key) => {
    if (!KEY_RE.test(key)) return null;
    const file = path.join(dir, key);
    if (key === 'registry.json' && !fs.existsSync(file)) {
      const sp = stampedPath(dir);
      if (!sp) return null;
      const st = fs.statSync(sp), sig = `${st.size}-${st.mtimeMs}`;
      if (!reg || reg.sig !== sig) reg = { sig, bytes: toBytes(JSON.stringify(registryFromStamped(JSON.parse(fs.readFileSync(sp, 'utf8'))))) };
      return { size: reg.bytes.length, etag: md5(reg.bytes), read: async (offset, length) => reg.bytes.slice(offset, offset + length) };
    }
    let st;
    try { st = fs.statSync(file); } catch { return null; }
    if (!st.isFile()) return null;
    const sig = `${st.size}-${st.mtimeMs}`;
    let m = memo.get(key);
    if (!m || m.sig !== sig) { m = { sig, etag: md5(fs.readFileSync(file)) }; memo.set(key, m); }
    return {
      size: st.size,
      etag: m.etag,
      async read(offset, length) {
        const fh = await fs.promises.open(file, 'r');
        try { const buf = Buffer.alloc(length); const { bytesRead } = await fh.read(buf, 0, length, offset); return new Uint8Array(buf.buffer, buf.byteOffset, bytesRead); } finally { await fh.close(); }
      },
    };
  };
  return bucketOver(lookup, { push() {} }); // the preview server runs for hours: no call log
}
