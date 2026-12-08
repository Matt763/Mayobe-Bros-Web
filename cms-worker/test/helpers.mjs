// Test harness for the CMS Worker: a fresh D1 (Node's SQLite with every migration), an in-memory R2 and fixed test secrets.
import worker from '../src/index.js';
import { makeD1 } from '../../scripts/lib/d1-shim.mjs';

// In-memory stand-in for an R2 bucket (only what the Worker uses).
export function makeR2() {
  const store = new Map();
  const toBytes = async (v) => {
    if (v == null) return new Uint8Array(0);
    if (typeof v === 'string') return new TextEncoder().encode(v);
    if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0));
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    return new Uint8Array(await new Response(v).arrayBuffer()); // a stream or Blob
  };
  return {
    async put(key, value, opts = {}) {
      const bytes = await toBytes(value);
      store.set(key, { bytes, httpMetadata: { ...(opts.httpMetadata || {}) }, customMetadata: { ...(opts.customMetadata || {}) } });
      return { key, size: bytes.byteLength };
    },
    async get(key) {
      const o = store.get(key);
      if (!o) return null;
      const copy = () => o.bytes.slice();
      return {
        key,
        size: o.bytes.byteLength,
        httpMetadata: { ...o.httpMetadata },
        customMetadata: { ...o.customMetadata },
        get body() { return new Response(copy()).body; },
        arrayBuffer: async () => copy().buffer,
        text: async () => new TextDecoder().decode(o.bytes),
      };
    },
    async delete(keys) {
      for (const k of [].concat(keys)) store.delete(k);
    },
    async list({ prefix = '' } = {}) {
      const objects = [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, size: store.get(key).bytes.byteLength }));
      return { objects, truncated: false };
    },
  };
}

// overrides: anything to add or replace, e.g. { GITHUB: new FakeGitHub() }. GITHUB stays undefined unless given.
export function makeEnv(overrides = {}) {
  return {
    DB: makeD1(new URL('../migrations/', import.meta.url)),
    MEDIA: makeR2(),
    SITE_ORIGIN: 'https://mayobebros.com',
    GH_OWNER: 'Matt763',
    GH_REPO: 'Mayobe-Bros-Web',
    GH_BRANCH: 'main',
    PEPPER: 'test-pepper-0123456789abcdef0123456789abcdef',
    TOTP_KEY: 'dGVzdC10b3RwLWtleS0zMi1ieXRlcy0wMTIzNDU2Nzg=', // 32 bytes, base64 (test value only)
    GITHUB: undefined,
    ...overrides,
  };
}

// One request to the Worker. Returns { status, json, headers }; json is null for an empty body.
export async function call(env, method, path, { body, token, ip = '203.0.113.7', headers = {} } = {}) {
  const h = { 'CF-Connecting-IP': ip, ...headers };
  if (token) h.Authorization = `Bearer ${token}`;
  let payload;
  if (body !== undefined) {
    payload = typeof body === 'string' ? body : JSON.stringify(body);
    h['Content-Type'] ??= 'application/json';
  }
  const pending = [];
  const ctx = { waitUntil: (p) => { pending.push(p); }, passThroughOnException() {} };
  const res = await worker.fetch(new Request(`https://cms.test${path}`, { method, headers: h, body: payload }), env, ctx);
  await Promise.all(pending);
  const text = await res.text();
  return { status: res.status, json: text ? JSON.parse(text) : null, headers: res.headers };
}
