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

// Stand-in for the Cloudflare Email Service binding (send_email): records every message in .sent. Set .failWith to an
// error code (e.g. 'E_RECIPIENT_NOT_ALLOWED') to make every send throw like the real binding does.
export function makeMail() {
  return {
    sent: [],
    failWith: null,
    async send(msg) {
      if (this.failWith) {
        const e = new Error('send failed');
        e.code = this.failWith;
        throw e;
      }
      this.sent.push(msg);
      return { messageId: `m${this.sent.length}` };
    },
  };
}

// The sign-in code in an email (5 characters on a line of their own, written "K7P 3M"), normalised; null when there is none.
export function codeOf(msg) {
  const m = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m.exec(msg?.text || '');
  return m ? m[1] + m[2] : null;
}

// The newest code email sent to `to` (any address when omitted).
export function lastCodeMail(env, to) {
  return [...env.EMAIL.sent].reverse().find((m) => codeOf(m) && (to === undefined || m.to === to)) || null;
}

export const DEVICE_ID = Buffer.alloc(32, 3).toString('base64url'); // what the app keeps in userData/device.json

// Ages every code email by an hour, so the per-person limits (1 a minute, 5 an hour) do not get in the way of tests
// that sign in many times. Tests of those limits never call this.
export const ageMail = (env) => env.DB.prepare("UPDATE mail_log SET at = at - 3601000 WHERE kind = 'code'").run();

// Sign-in or invite acceptance with the emailed code step done the way the app does it: the first request without the
// codes (deviceId added unless given), then, when the answer is 401 code_needed, the same request again with the
// challenge, the code from the newest email to that address and the other fields as given (totp, recovery).
// Any other first answer is returned as it is. emailCode in the body replaces the code read from the email.
export async function twoStep(env, path, body, { ip } = {}) {
  const b = { deviceId: DEVICE_ID, ...body };
  const { totp, recovery, emailCode, challenge, ...first } = b;
  let r = await call(env, 'POST', path, { body: first, ip });
  if (r.status === 429 && r.json?.error === 'code_wait') {
    await ageMail(env);
    r = await call(env, 'POST', path, { body: first, ip });
  }
  if (r.status !== 401 || r.json?.error !== 'code_needed' || !r.json.challenge) return r;
  const to = typeof b.email === 'string' ? b.email.trim().toLowerCase() : undefined;
  const code = emailCode !== undefined ? emailCode : codeOf(lastCodeMail(env, to));
  return call(env, 'POST', path, { body: { ...b, challenge: r.json.challenge, emailCode: code }, ip });
}
export const signIn = (env, body, opts) => twoStep(env, '/v1/auth/login', body, opts);
export const acceptInvite = (env, body, opts) => twoStep(env, '/v1/setup/accept', body, opts);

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
    EMAIL: makeMail(),
    MAIL_FROM: 'Mayobe Bros Admin <admin@example.com>',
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
