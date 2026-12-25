// Test harness for the CMS Worker: a fresh D1 (Node's SQLite with every migration), an in-memory R2 and fixed test secrets.
import worker from '../src/index.js';
import { makeD1 } from '../../scripts/lib/d1-shim.mjs';

// In-memory stand-in for an R2 bucket (only what the Worker uses).
export function makeR2() {
  const store = new Map();
  let seq = 0;
  const toBytes = async (v) => {
    if (v == null) return new Uint8Array(0);
    if (typeof v === 'string') return new TextEncoder().encode(v);
    if (v instanceof ArrayBuffer) return new Uint8Array(v.slice(0));
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer.slice(v.byteOffset, v.byteOffset + v.byteLength));
    return new Uint8Array(await new Response(v).arrayBuffer()); // a stream or Blob
  };
  return {
    async put(key, value, opts = {}) {
      const bytes = await toBytes(value), old = store.get(key);
      if (opts.onlyIf?.etagMatches && old?.etag !== opts.onlyIf.etagMatches) return null; // like R2: nothing is written
      store.set(key, { bytes, etag: `e${++seq}`, httpMetadata: { ...(opts.httpMetadata || {}) }, customMetadata: { ...(opts.customMetadata || {}) } });
      return { key, size: bytes.byteLength };
    },
    async get(key, { range } = {}) {
      const o = store.get(key);
      if (!o) return null;
      const copy = () => (range ? o.bytes.slice(range.offset ?? 0, (range.offset ?? 0) + (range.length ?? o.bytes.length)) : o.bytes.slice());
      return {
        key,
        size: o.bytes.byteLength,
        etag: o.etag,
        httpMetadata: { ...o.httpMetadata },
        customMetadata: { ...o.customMetadata },
        get body() { return new Response(copy()).body; },
        arrayBuffer: async () => copy().buffer,
        text: async () => new TextDecoder().decode(copy()),
      };
    },
    async head(key) { const o = store.get(key); return o ? { key, size: o.bytes.byteLength, etag: o.etag } : null; },
    async delete(keys) {
      for (const k of [].concat(keys)) store.delete(k);
    },
    async list({ prefix = '' } = {}) {
      const objects = [...store.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, size: store.get(key).bytes.byteLength }));
      return { objects, truncated: false };
    },
  };
}

// Stand-in for Resend: env.MAIL_FETCH(url, init) answers like api.resend.com/emails. Every accepted message is recorded in
// .sent in the shape the tests read ({ to, from, subject, text, html }); .calls keeps the raw url and init (headers, body).
// Set .failWith to an error code the mapper knows (a key of FAIL below) to make every send fail like Resend does, or
// .fetchWith to a function to replace the whole answer (it may throw, like a network error).
const FAIL = {
  E_RATE_LIMIT_EXCEEDED: [429, 'rate_limit_exceeded'],
  E_DAILY_LIMIT_EXCEEDED: [429, 'daily_quota_exceeded'],
  E_NOT_CONFIGURED: [401, 'invalid_api_key'],
  E_SENDER_NOT_VERIFIED: [403, 'validation_error'],
  E_VALIDATION_ERROR: [422, 'validation_error'],
  E_UNKNOWN: [500, 'internal_server_error'],
};
export function makeMail() {
  const mail = {
    sent: [],
    calls: [],
    failWith: null,
    fetchWith: null,
    async fetch(url, init = {}) {
      mail.calls.push({ url, init });
      if (mail.fetchWith) return mail.fetchWith(url, init);
      // a read (the key vault's test of a Resend key asks GET /domains): answered with an empty list unless .getWith decides
      if ((init.method || 'GET') === 'GET') {
        if (mail.getWith) return mail.getWith(url, init);
        return new Response(JSON.stringify({ data: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (mail.failWith) {
        const [status, name] = FAIL[mail.failWith] || [418, 'unmapped'];
        return new Response(JSON.stringify({ statusCode: status, name, message: 'failed' }), { status, headers: { 'content-type': 'application/json' } });
      }
      const b = JSON.parse(init.body);
      mail.sent.push({ to: b.to[0], from: b.from, subject: b.subject, text: b.text, html: b.html });
      return new Response(JSON.stringify({ id: `m${mail.sent.length}` }), { status: 200, headers: { 'content-type': 'application/json' } });
    },
  };
  return mail;
}

// The sign-in code in an email (5 characters on a line of their own, written "K7P 3M"), normalised; null when there is none.
export function codeOf(msg) {
  const m = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m.exec(msg?.text || '');
  return m ? m[1] + m[2] : null;
}

// The newest code email sent to `to` (any address when omitted).
export function lastCodeMail(env, to) {
  return [...env.MAILBOX.sent].reverse().find((m) => codeOf(m) && (to === undefined || m.to === to)) || null;
}

export const DEVICE_ID = Buffer.alloc(32, 3).toString('base64url'); // what the app keeps in userData/device.json

// Ages every code email by an hour, so the per-person limits (1 a minute, 5 an hour) do not get in the way of tests
// that sign in many times. Tests of those limits never call this.
export const ageMail = (env) => env.DB.prepare("UPDATE mail_log SET at = at - 3601000 WHERE kind = 'code'").run();

// Sign-in or invite acceptance done the way the app does it: the first request without any OTP (deviceId added unless
// given); then, while the answer is 401 otp_needed, the next stage: "totp" sends the given totp or backup, "email"
// sends the email OTP from the newest email to that address (or the emailOtp given in the body). A 429 otp_wait is
// retried after ageing the email slots (the first request again, or a resend: the challenge alone). Any other answer
// is returned as it is (also otp_needed at stage totp when the body has neither totp nor backup).
export async function twoStep(env, path, body, { ip } = {}) {
  const b = { deviceId: DEVICE_ID, ...body };
  const { totp, backup, emailOtp, challenge, mailTo, ...first } = b;
  // the address the email OTP went to: `mailTo` when given (a request that names a username has no email field), else the email field
  const to = typeof mailTo === 'string' ? mailTo.trim().toLowerCase() : typeof b.email === 'string' ? b.email.trim().toLowerCase() : undefined;
  let r = await call(env, 'POST', path, { body: first, ip });
  let ch = null;
  for (let i = 0; i < 4; i++) {
    if (r.status === 429 && r.json?.error === 'otp_wait') {
      await ageMail(env);
      r = await call(env, 'POST', path, { body: ch ? { ...first, challenge: ch } : first, ip });
      continue;
    }
    if (r.status !== 401 || r.json?.error !== 'otp_needed' || !r.json.challenge) return r;
    ch = r.json.challenge;
    if (r.json.stage === 'totp') {
      if (totp === undefined && backup === undefined) return r;
      r = await call(env, 'POST', path, { body: { ...first, challenge: ch, ...(totp !== undefined ? { totp } : { backup }) }, ip });
    } else if (r.json.maskedEmail === undefined) {
      // the email stage was announced but nothing sent yet (no authenticator): the challenge alone sends it
      r = await call(env, 'POST', path, { body: { ...first, challenge: ch }, ip });
    } else {
      const code = emailOtp !== undefined ? emailOtp : codeOf(lastCodeMail(env, to));
      r = await call(env, 'POST', path, { body: { ...first, challenge: ch, emailOtp: code }, ip });
    }
  }
  return r;
}
export const signIn = (env, body, opts) => twoStep(env, '/v1/auth/login', body, opts);
export const acceptInvite = (env, body, opts) => twoStep(env, '/v1/setup/accept', body, opts);

// overrides: anything to add or replace, e.g. { GITHUB: new FakeGitHub() }. GITHUB stays undefined unless given.
let envCount = 0;
export function makeEnv(overrides = {}) {
  const env = {
    VAULT_CACHE_KEY: `test-env-${++envCount}`, // the key vault keeps one cache per isolate: every test database gets its own
    DB: makeD1(new URL('../migrations/', import.meta.url)),
    MEDIA: makeR2(),
    SITE_ORIGIN: 'https://mayobebros.com',
    GH_OWNER: 'Matt763',
    GH_REPO: 'Mayobe-Bros-Web',
    GH_BRANCH: 'main',
    PEPPER: 'test-pepper-0123456789abcdef0123456789abcdef',
    TOTP_KEY: 'dGVzdC10b3RwLWtleS0zMi1ieXRlcy0wMTIzNDU2Nzg=', // 32 bytes, base64 (test value only)
    GITHUB: undefined,
    MAILBOX: undefined,
    MAIL_FETCH: undefined,
    RESEND_API_KEY: 'test-resend-key-not-real',
    MAIL_FROM: 'Mayobe Bros Admin <admin@example.com>',
    LIVE_CACHE_MS: 0, // the live stats answers are shared for 10 s per isolate in production; a test database must never see an earlier test's answer
    ...overrides,
  };
  // MAILBOX is the recorder; MAIL_FETCH (what mail.js calls) is its fetch unless a test gives another.
  env.MAILBOX ??= makeMail();
  if (!overrides.MAIL_FETCH) env.MAIL_FETCH = (url, init) => env.MAILBOX.fetch(url, init);
  return env;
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
