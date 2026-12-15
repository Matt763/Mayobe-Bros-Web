// CMS Worker: passkeys (Part P, design 2026-12-15). Real WebCrypto throughout: the tests make real P-256 keys and build genuine
// authenticator data, attestation objects and signatures (a software authenticator below), so the verifier is exercised on the bytes a
// browser would send, not on mocks. Only fakes: no real mail, service or address is used (example.com only), a stray real fetch fails
// the test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, call, acceptInvite, ageMail, DEVICE_ID } from '../../cms-worker/test/helpers.mjs';
import { createInvite } from '../../cms-worker/src/auth.js';
import { seal, newTotpSecret, totpCode, sha256Hex } from '../../cms-worker/src/crypto.js';
import { startSession } from '../../cms-worker/src/session.js';
import {
  verifyRegistration, verifyAssertion, cborDecode, derToRaw, counterVerdict, passkeyConfig, b64url, unb64url, PasskeyError,
} from '../../cms-worker/src/passkey.js';
import { purgePairings } from '../../cms-worker/src/passkey-routes.js';
import { PAGE_CSP, PAGE_HTML, PAGE_JS, PAGE_CSS } from '../../cms-worker/src/passkey-page.js';
import cmsWorker from '../../cms-worker/src/index.js';
import { ownerResetSql, ownerUnlockSql, ownerRenewFirstRunSql } from '../../cms-worker/scripts/owner-invite.mjs';

const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { throw new Error(`a real network call was made: ${String(url)}`); };
test.after(() => { globalThis.fetch = realFetch; });

const RP = 'admin.example.com';
const ORIGIN = 'https://admin.example.com';
const KEY = Buffer.alloc(32, 7).toString('base64url');
const WRONG = Buffer.alloc(32, 5).toString('base64url');
const NEW_DEVICE = Buffer.alloc(32, 11).toString('base64url');
const enc = new TextEncoder();
const PK_VARS = { PASSKEY_RP_ID: RP, PASSKEY_ORIGIN: ORIGIN };

// ---------- a software authenticator ----------

const head = (major, n) => {
  if (n < 24) return [(major << 5) | n];
  if (n < 256) return [(major << 5) | 24, n];
  if (n < 65536) return [(major << 5) | 25, n >> 8, n & 255];
  return [(major << 5) | 26, (n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
};
function cbor(v) {
  if (typeof v === 'number') return Uint8Array.from(v >= 0 ? head(0, v) : head(1, -1 - v));
  if (typeof v === 'string') { const b = enc.encode(v); return Uint8Array.from([...head(3, b.length), ...b]); }
  if (v instanceof Uint8Array) return Uint8Array.from([...head(2, v.length), ...v]);
  if (v === false) return Uint8Array.from([0xf4]);
  if (v === true) return Uint8Array.from([0xf5]);
  if (Array.isArray(v)) return Uint8Array.from([...head(4, v.length), ...v.flatMap((x) => [...cbor(x)])]);
  if (v instanceof Map) return Uint8Array.from([...head(5, v.size), ...[...v].flatMap(([k, x]) => [...cbor(k), ...cbor(x)])]);
  throw new Error('cbor');
}
const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...p]));
const sha = async (b) => new Uint8Array(await crypto.subtle.digest('SHA-256', b));
const be32 = (n) => Uint8Array.from([(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]);

function rawToDer(raw) {
  const int = (b) => { let x = [...b]; while (x.length > 1 && x[0] === 0) x.shift(); if (x[0] & 0x80) x = [0, ...x]; return [0x02, x.length, ...x]; };
  const body = [...int(raw.slice(0, 32)), ...int(raw.slice(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

class Authenticator {
  constructor() { this.counter = 0; this.id = crypto.getRandomValues(new Uint8Array(32)); }
  async init() {
    this.pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    this.point = new Uint8Array(await crypto.subtle.exportKey('raw', this.pair.publicKey));
    return this;
  }
  get credId() { return b64url(this.id); }
  cose(over = {}) {
    const m = new Map([[1, over.kty ?? 2], [3, over.alg ?? -7], [-1, over.crv ?? 1], [-2, over.x ?? this.point.slice(1, 33)], [-3, over.y ?? this.point.slice(33)]]);
    return cbor(m);
  }
  clientData(type, challenge, over = {}) {
    return enc.encode(JSON.stringify({ type, challenge, origin: over.origin ?? ORIGIN, crossOrigin: false, ...over.extra }));
  }
  // The credential the page sends after create(): { id, rawId, type, response: { clientDataJSON, attestationObject } } (base64url).
  async create(challenge, o = {}) {
    const rpHash = o.rpHash ?? await sha(enc.encode(o.rpId ?? RP));
    const flags = o.flags ?? 0x45;
    const idBytes = o.idBytes ?? this.id;
    const data = cat(rpHash, [flags], be32(o.counter ?? 0), new Uint8Array(16), Uint8Array.from([idBytes.length >> 8, idBytes.length & 255]), idBytes, o.cose ?? this.cose(o.coseOver), o.tail ?? []);
    const att = cbor(new Map([['fmt', o.fmt ?? 'none'], ['attStmt', o.attStmt ?? new Map()], ['authData', o.authData ?? data]]));
    const cdj = o.cdj ?? this.clientData(o.type ?? 'webauthn.create', o.challenge ?? challenge, o);
    return { id: b64url(idBytes), rawId: b64url(idBytes), type: 'public-key', response: { clientDataJSON: b64url(cdj), attestationObject: b64url(o.attObj ?? att) } };
  }
  // The credential after get(): signed authData || SHA-256(clientDataJSON). counter: set explicitly or it rises by one.
  async get(challenge, o = {}) {
    if (o.counter === undefined) this.counter += 1; else this.counter = o.counter;
    const rpHash = o.rpHash ?? await sha(enc.encode(o.rpId ?? RP));
    const ad = o.authData ?? cat(rpHash, [o.flags ?? 0x05], be32(this.counter), o.tail ?? []);
    const cdj = o.cdj ?? this.clientData(o.type ?? 'webauthn.get', o.challenge ?? challenge, o);
    const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, o.signWith ?? this.pair.privateKey, cat(ad, await sha(cdj))));
    const sig = o.sig ?? rawToDer(raw);
    return {
      id: o.credId ?? this.credId, rawId: o.credId ?? this.credId, type: 'public-key',
      response: { clientDataJSON: b64url(cdj), authenticatorData: b64url(ad), signature: b64url(sig), userHandle: o.userHandle === undefined ? (this.handle ?? null) : o.userHandle },
    };
  }
}
const newAuthn = () => new Authenticator().init();
const bytes = (c, k) => unb64url(c.response[k]);
const reg = async (a, challenge, o) => verifyRegistration({ clientDataJSON: bytes(await a.create(challenge, o), 'clientDataJSON'), attestationObject: bytes(await a.create(challenge, o), 'attestationObject') }, { challenge, origin: ORIGIN, rpId: RP });
const regC = (cred, challenge) => verifyRegistration({ clientDataJSON: bytes(cred, 'clientDataJSON'), attestationObject: bytes(cred, 'attestationObject') }, { challenge, origin: ORIGIN, rpId: RP });
const asrt = (cred, challenge, publicKey) => verifyAssertion({ clientDataJSON: bytes(cred, 'clientDataJSON'), authenticatorData: bytes(cred, 'authenticatorData'), signature: bytes(cred, 'signature') }, { challenge, origin: ORIGIN, rpId: RP }, publicKey);
const refused = async (promise, reason) => {
  await assert.rejects(promise, (e) => e instanceof PasskeyError && (reason === undefined || e.reason === reason), `expected a refusal${reason ? ` (${reason})` : ''}`);
};
const CH = b64url(crypto.getRandomValues(new Uint8Array(32)));

// ---------- the verifier ----------

test('a genuine registration and assertion verify', async () => {
  const a = await newAuthn();
  const r = await regC(await a.create(CH, { flags: 0x45 | 0x08 | 0x10 }), CH);
  assert.equal(r.credentialId, a.credId);
  assert.equal(r.publicKey, b64url(a.point));
  assert.equal(r.counter, 0);
  assert.equal(r.backedUp, true);
  assert.equal(r.backupEligible, true);
  const g = await asrt(await a.get(CH), CH, r.publicKey);
  assert.equal(g.counter, 1);
  assert.equal(g.backedUp, false);
});

test('registration: every wrong ceremony is refused', async () => {
  const a = await newAuthn();
  const cases = {
    type: { type: 'webauthn.get' },
    challenge: { challenge: b64url(crypto.getRandomValues(new Uint8Array(32))) },
    origin: { origin: 'https://evil.example.com' },
    cross_origin: { extra: { crossOrigin: true } },
    cross_origin2: { extra: { topOrigin: 'https://other.example.com' } },
    attestation: { fmt: 'packed' },
    attestation2: { attStmt: new Map([['alg', -7]]) },
    rp_id: { rpId: 'other.example.com' },
    user_presence: { flags: 0x44 },
    user_verification: { flags: 0x41 },
    no_credential: { flags: 0x05 },
    flags: { flags: 0x45 | 0x10 },
    cose_alg: { coseOver: { alg: -257 } },
    cose_alg2: { coseOver: { kty: 3 } },
    cose_alg3: { coseOver: { crv: 2 } },
    cose: { coseOver: { x: new Uint8Array(31) } },
    credential_id: { idBytes: new Uint8Array(0) },
    credential_id2: { idBytes: new Uint8Array(513) },
    auth_data: { tail: [0] },
  };
  for (const [reason, o] of Object.entries(cases)) {
    const want = reason.replace(/[0-9]$/, '');
    const cred = await a.create(CH, o);
    await refused(regC(cred, CH), want === 'cross_origin' || want === 'attestation' ? want : undefined);
  }
  // a point that is not on the curve
  await refused(regC(await a.create(CH, { coseOver: { y: new Uint8Array(32).fill(7) } }), CH));
  // the credential id of the authenticator data is what is registered
  const wrongType = await a.create(CH, { cdj: new Uint8Array([1, 2, 3]) });
  await refused(regC(wrongType, CH), 'client_data');
  await refused(regC(await a.create(CH, { cdj: enc.encode('[]') }), CH), 'client_data');
  await refused(regC(await a.create(CH, { cdj: enc.encode('{"type":"webauthn.create","challenge":"x"') }), CH), 'client_data');
});

test('assertion: every wrong ceremony is refused', async () => {
  const a = await newAuthn();
  const pub = (await regC(await a.create(CH), CH)).publicKey;
  const other = await newAuthn();
  const cases = {
    type: { type: 'webauthn.create' },
    challenge: { challenge: b64url(crypto.getRandomValues(new Uint8Array(32))) },
    origin: { origin: 'http://admin.example.com' },
    cross_origin: { extra: { crossOrigin: true } },
    rp_id: { rpId: 'other.example.com' },
    user_presence: { flags: 0x04 },
    user_verification: { flags: 0x01 },
    auth_data: { flags: 0x45 }, // an assertion that carries a new credential
    signature: { signWith: other.pair.privateKey },
  };
  for (const [reason, o] of Object.entries(cases)) await refused(asrt(await a.get(CH, o), CH, pub), reason);
  // a changed byte anywhere
  const good = await a.get(CH);
  for (const part of ['authenticatorData', 'clientDataJSON', 'signature']) {
    const raw = bytes(good, part);
    raw[raw.length - 2] ^= 1;
    const bad = { ...good, response: { ...good.response, [part]: b64url(raw) } };
    await assert.rejects(asrt(bad, CH, pub), PasskeyError);
  }
  // the key of another credential
  await refused(asrt(await a.get(CH), CH, b64url(other.point)), 'signature');
  // DER that is not minimal, negative, with trailing bytes or a long form
  const sig = bytes(good, 'signature');
  for (const bad of [Uint8Array.from([...sig, 0]), sig.slice(0, -1), Uint8Array.from([0x31, ...sig.slice(1)]), Uint8Array.from([0x30, 0x81, sig.length - 2, ...sig.slice(2)]), new Uint8Array(0)]) {
    await assert.rejects(asrt(await a.get(CH, { sig: bad, counter: 9 }), CH, pub), PasskeyError);
  }
});

test('ES256 is the only algorithm and fmt none the only attestation (alg confusion)', async () => {
  const a = await newAuthn();
  for (const alg of [-257, -8, -36, 0, 1, -65535]) await refused(regC(await a.create(CH, { coseOver: { alg } }), CH), 'cose_alg');
  // RS256 and EdDSA style key maps are refused whole
  const rsa = cbor(new Map([[1, 3], [3, -257], [-1, new Uint8Array(256)], [-2, new Uint8Array([1, 0, 1])]]));
  await refused(regC(await a.create(CH, { cose: rsa }), CH));
  for (const fmt of ['packed', 'tpm', 'android-key', 'apple', 'fido-u2f', 'android-safetynet', '']) await refused(regC(await a.create(CH, { fmt }), CH), 'attestation');
});

test('the CBOR reader refuses everything it should and never hangs or throws another error', async () => {
  const bad = [
    new Uint8Array(0), Uint8Array.from([0xff]), Uint8Array.from([0x9f, 0xff]), Uint8Array.from([0xbf, 0xff]), Uint8Array.from([0x5f, 0xff]), Uint8Array.from([0x7f, 0xff]),
    Uint8Array.from([0xc0, 0x00]), Uint8Array.from([0xf9, 0x3c, 0x00]), Uint8Array.from([0xfa, 0, 0, 0, 0]), Uint8Array.from([0xf7]), Uint8Array.from([0xf6, 0x00]),
    Uint8Array.from([0x1b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]), Uint8Array.from([0x1c]), Uint8Array.from([0x5a, 0xff, 0xff, 0xff, 0xff]),
    Uint8Array.from([0x42, 0x01]), Uint8Array.from([0xa2, 0x01, 0x01, 0x01, 0x02]), Uint8Array.from([0xa1, 0x41, 0x61, 0x01]), Uint8Array.from([0x00, 0x00]),
    Uint8Array.from([0x61, 0xff]), Uint8Array.from([0x78, 0xff]), Uint8Array.from([0x98, 0x41]), Uint8Array.from([0xb8, 0x21]),
    Uint8Array.from(Array(40).fill(0x81).concat([0x00])), new Uint8Array(9000).fill(0),
  ];
  for (const b of bad) await assert.rejects(async () => cborDecode(b), PasskeyError);
  assert.deepEqual(cborDecode(Uint8Array.from([0x82, 0x01, 0x20])), [1, -1]);
  assert.equal(cborDecode(cbor(new Map([['fmt', 'none']]))).get('fmt'), 'none');
  // random bytes: only ever a clean refusal
  for (let i = 0; i < 3000; i++) {
    const b = crypto.getRandomValues(new Uint8Array(1 + (i % 120)));
    try { cborDecode(b); } catch (e) { assert.ok(e instanceof PasskeyError, String(e)); }
  }
  // random changes to a real attestation object
  const a = await newAuthn();
  const good = bytes(await a.create(CH), 'attestationObject');
  for (let i = 0; i < 600; i++) {
    const m = good.slice();
    m[Math.floor(Math.random() * m.length)] ^= 1 << (i % 8);
    try { await verifyRegistration({ clientDataJSON: bytes(await a.create(CH), 'clientDataJSON'), attestationObject: m }, { challenge: CH, origin: ORIGIN, rpId: RP }); } catch (e) { assert.ok(e instanceof PasskeyError, String(e)); }
  }
});

test('derToRaw makes 64 bytes and refuses what is not a minimal DER pair', async () => {
  const a = await newAuthn();
  for (let i = 0; i < 200; i++) {
    const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, a.pair.privateKey, enc.encode(`m${i}`)));
    assert.deepEqual(derToRaw(rawToDer(raw)), raw);
  }
  assert.throws(() => derToRaw(Uint8Array.from([0x30, 0x06, 0x02, 0x01, 0x80, 0x02, 0x01, 0x01])), PasskeyError); // negative r
  assert.throws(() => derToRaw(Uint8Array.from([0x30, 0x07, 0x02, 0x02, 0x00, 0x01, 0x02, 0x01, 0x01])), PasskeyError); // padded for no reason
});

test('the signature counter rule', () => {
  assert.equal(counterVerdict(0, 0), 'ok'); // synced passkeys keep 0
  assert.equal(counterVerdict(0, 1), 'ok');
  assert.equal(counterVerdict(5, 6), 'ok');
  assert.equal(counterVerdict(5, 5), 'suspect');
  assert.equal(counterVerdict(5, 3), 'suspect');
  assert.equal(counterVerdict(5, 0), 'suspect'); // a counter that was on and went to zero
  assert.equal(counterVerdict(0, 0), 'ok');
});

test('passkeyConfig: off, https only, the origin host belongs to the relying party id', () => {
  const c = (rp, origin, extra = {}) => passkeyConfig({ PASSKEY_RP_ID: rp, PASSKEY_ORIGIN: origin, ...extra });
  assert.equal(c('', ''), null);
  assert.equal(c(undefined, undefined), null);
  assert.deepEqual(c('admin.example.com', 'https://admin.example.com'), { rpId: RP, origin: ORIGIN });
  assert.deepEqual(c('example.com', 'https://admin.example.com'), { rpId: 'example.com', origin: ORIGIN });
  assert.deepEqual(c('Admin.Example.com ', 'https://admin.example.com/'), { rpId: RP, origin: ORIGIN });
  for (const [rp, origin] of [
    ['admin.example.com', ''], ['', 'https://admin.example.com'], ['admin.example.com', 'http://admin.example.com'],
    ['admin.example.com', 'https://other.example.com'], ['admin.example.com', 'https://evilexample.com'], ['example.com', 'https://notexample.com'],
    ['admin.example.com', 'https://admin.example.com/path'], ['admin.example.com', 'https://admin.example.com:8443'], ['admin.example.com', 'https://u@admin.example.com'],
    ['admin.example.com', 'not a url'], ['https://admin.example.com', 'https://admin.example.com'], ['1.2.3.4', 'https://1.2.3.4'], ['localhost', 'http://localhost:8790'],
    ['example.com', 'https://admin.example.com?x=1'], ['example.com', 'https://admin.example.com#x'],
  ]) assert.deepEqual(c(rp, origin), { error: 'misconfigured' }, `${rp} ${origin}`);
  assert.deepEqual(c('localhost', 'http://localhost:8790', { PASSKEY_ALLOW_LOCALHOST: '1' }), { rpId: 'localhost', origin: 'http://localhost:8790' });
  assert.deepEqual(c('example.com', 'http://localhost', { PASSKEY_ALLOW_LOCALHOST: '1' }), { error: 'misconfigured' });
});

// ---------- people and the routes ----------

async function ready(env, email, name, role) {
  const code = await createInvite(env, { email, name, role });
  const r = await acceptInvite(env, { email, code, key: KEY });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const secret = newTotpSecret();
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  await env.DB.prepare('UPDATE users SET profile_json = ?, totp_enc = ?, totp_on = 1, slug = ?, name_key = ? WHERE id = ?')
    .bind(JSON.stringify({ name, slug, roleLine: 'Writer', bio: 'Writer' }), await seal(secret, env.TOTP_KEY), slug, name.toLowerCase(), r.json.me.id).run();
  return { id: r.json.me.id, token: r.json.token, secret, email, name, role };
}
async function setup(extra = {}) {
  const env = makeEnv({ ...PK_VARS, ...extra });
  const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
  const pub = await ready(env, 'pub@example.com', 'Peter Pub', 'publisher');
  return { env, owner, pub };
}
const rawGet = async (env, path) => cmsWorker.fetch(new Request(`https://cms.test${path}`, { headers: { 'CF-Connecting-IP': '203.0.113.7' } }), env, { waitUntil() {} });
const free = (env) => env.DB.prepare("DELETE FROM login_fails WHERE key LIKE 'pk:%' OR key LIKE 'rl:%'").run();
const api = async (env, method, path, opts = {}) => { if (!opts.keep) await free(env); return call(env, method, path, opts); };
const browser = (env, path, body, o = {}) => api(env, 'POST', path, { body, headers: { Origin: o.origin ?? ORIGIN }, ip: o.ip, keep: o.keep });
const otp = (u) => totpCode(u.secret, Date.now() / 1000);
async function stepUp(env, u, token = u.token) {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  const r = await api(env, 'POST', '/v1/me/passkeys/step-up', { token, body: { otp: await otp(u) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}
const split = (url) => { const [, frag] = url.split('#'); const [id, one] = frag.split('.'); return { id, one }; };

// Adds a passkey for `u` through the whole ceremony. Returns { authn, passkey, pairing }.
async function addPasskey(env, u, { name = 'Pixel 8', authn, flags = 0x45 } = {}) {
  authn ??= await newAuthn();
  await stepUp(env, u);
  const b = await api(env, 'POST', '/v1/me/passkeys/begin', { token: u.token, body: { key: KEY, name } });
  assert.equal(b.status, 200, JSON.stringify(b.json));
  const { id, one } = split(b.json.url);
  const o = await browser(env, '/passkey/options', { id, one });
  assert.equal(o.status, 200, JSON.stringify(o.json));
  const f = await browser(env, '/passkey/finish', { id, one, number: b.json.number, credential: await authn.create(o.json.publicKey.challenge, { flags }) });
  assert.equal(f.status, 200, JSON.stringify(f.json));
  const p = await api(env, 'GET', `/v1/me/passkeys/poll?id=${id}`, { token: u.token, headers: { 'X-Poll': b.json.poll } });
  assert.equal(p.json.status, 'ready', JSON.stringify(p.json));
  authn.handle = (await env.DB.prepare('SELECT handle FROM passkey_users WHERE user_id = ?').bind(u.id).first()).handle; // a real device keeps it
  return { authn, passkey: p.json.passkey, pairing: { id, one, poll: b.json.poll } };
}

// Starts a passkey sign-in from the app.
async function loginBegin(env, deviceId = DEVICE_ID, opts = {}) {
  const r = await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId, deviceName: 'Test computer' }, ...opts });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return { ...r.json, ...split(r.json.url) };
}
const loginPoll = (env, b, opts = {}) => api(env, 'POST', '/v1/auth/passkey/poll', { body: { id: b.id, poll: b.poll }, ...opts });
// The browser's side of a sign-in: options, then the assertion with the number.
async function approve(env, b, authn, { number = b.number, counter, over = {}, keep } = {}) {
  const o = await browser(env, '/passkey/options', { id: b.id, one: b.one }, { keep });
  if (o.status !== 200) return o;
  // a real authenticator sends the user handle of a discoverable credential back
  const h = await env.DB.prepare('SELECT h.handle FROM passkey_users h JOIN passkeys p ON p.user_id = h.user_id WHERE p.credential_id = ?').bind(authn.credId).first();
  return browser(env, '/passkey/finish', { id: b.id, one: b.one, number, credential: await authn.get(o.json.publicKey.challenge, { counter, userHandle: h?.handle ?? b64url(crypto.getRandomValues(new Uint8Array(32))), ...over }) }, { keep });
}
const rowOf = (env, id) => env.DB.prepare('SELECT * FROM passkey_pairings WHERE id = ?').bind(id).first();
const audits = (env, action) => env.DB.prepare('SELECT * FROM audit WHERE action = ? ORDER BY id').bind(action).all().then((r) => r.results);

// ---------- off, and configuration ----------

test('passkeys off: every passkey route answers 404 passkeys_off and the availability route says no', async () => {
  for (const vars of [{}, { PASSKEY_RP_ID: '', PASSKEY_ORIGIN: '' }]) {
    const env = makeEnv(vars);
    const owner = await ready(env, 'owner@example.com', 'Mclean Mbaga', 'owner');
    const t = owner.token;
    const tries = [
      ['POST', '/v1/auth/passkey/begin', { deviceId: DEVICE_ID }], ['POST', '/v1/auth/passkey/poll', { id: 'x', poll: 'y' }], ['POST', '/v1/auth/passkey/device-otp', {}],
      ['POST', '/v1/me/passkeys/step-up', { otp: '123456' }], ['POST', '/v1/me/passkeys/begin', { key: KEY, name: 'x' }], ['GET', '/v1/me/passkeys/poll?id=x'], ['GET', '/v1/me/passkeys'],
      ['PATCH', '/v1/me/passkeys/1', { name: 'x' }], ['DELETE', '/v1/me/passkeys/1'], ['GET', `/v1/team/${owner.id}/passkeys`], ['DELETE', `/v1/team/${owner.id}/passkeys/1`],
      ['GET', '/passkey/r'], ['GET', '/passkey/l'], ['GET', '/passkey/page.js'], ['GET', '/passkey/page.css'],
      ['POST', '/passkey/options', { id: 'a', one: 'b' }], ['POST', '/passkey/finish', { id: 'a', one: 'b' }],
    ];
    for (const [m, p, body] of tries) {
      const r = await api(env, m, p, { token: t, body, headers: { Origin: ORIGIN } });
      assert.equal(r.status, 404, `${m} ${p}`);
      assert.equal(r.json?.error, 'passkeys_off', `${m} ${p}`);
    }
    const a = await api(env, 'GET', '/v1/auth/passkey/available');
    assert.deepEqual(a.json, { available: false });
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkey_pairings').first()).n, 0);
  }
});

test('passkeys on: available says yes; a bad configuration refuses to start a ceremony', async () => {
  const { env, owner } = await setup();
  assert.deepEqual((await api(env, 'GET', '/v1/auth/passkey/available')).json, { available: true });
  for (const vars of [{ PASSKEY_ORIGIN: 'http://admin.example.com' }, { PASSKEY_ORIGIN: 'https://evil.example.org' }, { PASSKEY_RP_ID: 'other.example.net' }]) {
    const bad = { ...env, ...vars };
    assert.deepEqual((await api(bad, 'GET', '/v1/auth/passkey/available')).json, { available: false });
    const b = await api(bad, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: DEVICE_ID } });
    assert.equal(b.status, 503);
    assert.equal(b.json.error, 'passkeys_misconfigured');
    assert.equal((await api(bad, 'GET', '/passkey/l')).status, 503);
    assert.equal((await api(bad, 'GET', '/v1/me/passkeys', { token: owner.token })).status, 503);
  }
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkey_pairings').first()).n, 0);
});

// ---------- the page ----------

test('the page: strict headers, one script, one style, nothing from anywhere else', async () => {
  const { env } = await setup();
  for (const [path, type] of [['/passkey/l', 'text/html'], ['/passkey/r', 'text/html'], ['/passkey/page.js', 'text/javascript'], ['/passkey/page.css', 'text/css']]) {
    const r = await rawGet(env, path);
    assert.equal(r.status, 200, path);
    assert.ok(r.headers.get('content-type').startsWith(type), path);
    assert.equal(r.headers.get('cache-control'), 'no-store');
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.headers.get('x-frame-options'), 'DENY');
    assert.equal(r.headers.get('content-security-policy'), PAGE_CSP);
  }
  assert.match(PAGE_CSP, /default-src 'none'/);
  assert.match(PAGE_CSP, /script-src 'self'(;|$)/);
  assert.match(PAGE_CSP, /frame-ancestors 'none'/);
  assert.match(PAGE_CSP, /form-action 'none'/);
  assert.match(PAGE_CSP, /connect-src 'self'/);
  assert.doesNotMatch(PAGE_CSP, /unsafe-|https?:|\*|data:/);
  for (const kind of ['login', 'register']) {
    const html = PAGE_HTML(kind);
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    assert.equal(scripts.length, 1);
    assert.match(scripts[0][1], /src="\/passkey\/page\.js"/);
    assert.equal(scripts[0][2], '', 'no inline script');
    assert.doesNotMatch(html, /\son[a-z]+\s*=/i, 'no inline handler');
    assert.doesNotMatch(html, /\sstyle\s*=/i, 'no style attribute');
    assert.doesNotMatch(html, /<style|<iframe|<img|<link(?![^>]*stylesheet)|<object|<embed|<form[^>]*action|javascript:/i);
    assert.deepEqual([...html.matchAll(/(?:src|href)="([^"]+)"/g)].map((m) => m[1]).sort(), ['/passkey/page.css', '/passkey/page.js']);
    assert.doesNotMatch(html, /https?:\/\//);
    assert.doesNotMatch(html, /[0-9]{6}/);
  }
  assert.doesNotMatch(PAGE_JS, /eval\(|new Function|innerHTML|document\.write|localStorage|sessionStorage|document\.cookie|https?:\/\//);
  assert.doesNotMatch(PAGE_CSS, /@import|url\(|https?:\/\//);
  assert.equal((await call(env, 'GET', '/passkey/x')).status, 404);
  assert.equal((await call(env, 'POST', '/passkey/r', { body: {} })).status, 405);
  // the page's own code: the fragment is removed at once, the number is typed, the words follow the rules
  assert.match(PAGE_JS, /replaceState/);
  assert.match(PAGE_JS, /location\.hash/);
  const words = (PAGE_HTML('login') + PAGE_JS).replace(/rawId|clientDataJSON|attestationObject|authenticatorData/g, '');
  assert.doesNotMatch(words, /\bcodes?\b|Sorry|Please|!['"` ]/i);
});

test('the page endpoints take this origin only, as JSON', async () => {
  const { env } = await setup();
  const body = { id: 'a'.repeat(22), one: 'b'.repeat(22) };
  for (const path of ['/passkey/options', '/passkey/finish']) {
    assert.equal((await call(env, 'POST', path, { body })).status, 403); // no Origin
    assert.equal((await browser(env, path, body, { origin: 'https://evil.example.com' })).status, 403);
    assert.equal((await browser(env, path, body, { origin: 'http://admin.example.com' })).status, 403);
    assert.equal((await api(env, 'POST', path, { body, headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
    assert.equal((await api(env, 'POST', path, { body: JSON.stringify(body), headers: { Origin: ORIGIN, 'Content-Type': 'text/plain' } })).status, 415);
    assert.equal((await api(env, 'POST', path, { body, headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin' } })).status, 400); // passes the origin check, no such pairing
  }
});

// ---------- adding a passkey ----------

test('adding a passkey: the whole ceremony, the list, the notices, nothing secret stored or shown', async () => {
  const { env, owner, pub } = await setup();
  const { passkey, authn, pairing } = await addPasskey(env, pub, { name: 'Peter phone', flags: 0x45 | 0x08 | 0x10 });
  assert.equal(passkey.name, 'Peter phone');
  assert.equal(passkey.synced, true);
  const l = await api(env, 'GET', '/v1/me/passkeys', { token: pub.token });
  assert.equal(l.status, 200);
  assert.deepEqual(Object.keys(l.json.passkeys[0]).sort(), ['createdAt', 'id', 'lastUsedAt', 'name', 'needsAdding', 'synced']);
  assert.equal(l.json.passkeys.length, 1);
  assert.equal(l.json.max, 5);
  // the row holds only public data; the pairing's secrets are only HMACs
  const p = await env.DB.prepare('SELECT * FROM passkeys').first();
  assert.equal(p.credential_id, authn.credId);
  assert.equal(p.public_key, b64url(authn.point));
  const pr = JSON.stringify(await rowOf(env, pairing.id));
  assert.ok(!pr.includes(pairing.one) && !pr.includes(pairing.poll), 'the link value and the poll secret are never stored');
  // the person and the owner were told, in fixed words
  const tos = env.MAILBOX.sent.filter((m) => /passkey was added/i.test(m.subject)).map((m) => m.to).sort();
  assert.deepEqual(tos, ['owner@example.com', 'pub@example.com']);
  for (const m of env.MAILBOX.sent.filter((x) => /passkey/i.test(x.subject))) assert.ok(!m.text.includes(authn.credId) && !m.text.includes('Peter phone'));
  assert.equal((await audits(env, 'passkey.added')).length, 1);
  assert.equal(owner.id !== pub.id, true);
});

test('adding needs the password AND a fresh passkey step-up, each used once', async () => {
  const { env, pub } = await setup();
  const begin = (key = KEY, name = 'Laptop') => api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key, name } });
  assert.equal((await begin()).status, 403); // no proof
  assert.equal((await begin()).json.error, 'step_up_required');
  await stepUp(env, pub);
  assert.equal((await begin(WRONG)).status, 401); // a wrong password is counted and the proof is kept
  assert.equal((await begin()).status, 200);
  assert.equal((await begin()).status, 403); // used up
  // another session of the same person has no proof of its own
  const other = await startSession(env, pub.id, 'Other');
  await stepUp(env, pub);
  assert.equal((await api(env, 'POST', '/v1/me/passkeys/begin', { token: other, body: { key: KEY, name: 'x' } })).status, 403);
  // a proof for another purpose does not open it
  await env.DB.prepare('DELETE FROM step_up_once').run();
  await env.DB.prepare("INSERT INTO step_up_once (session_id, purpose, at) SELECT id, 'email', ? FROM sessions WHERE user_id = ?").bind(Date.now(), pub.id).run();
  assert.equal((await begin()).status, 403);
  // an old proof
  await env.DB.prepare("INSERT INTO step_up_once (session_id, purpose, at) SELECT id, 'passkey', ? FROM sessions WHERE token_hash = ?").bind(Date.now() - 3 * 60e3, await sha256Hex(pub.token)).run();
  assert.equal((await begin()).status, 403);
});

test('names, the limit of five, and the wording of the answers', async () => {
  const { env, pub } = await setup();
  const begin = async (name) => { await stepUp(env, pub); return api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name } }); };
  for (const bad of ['', '   ', 'x'.repeat(41), 'bad\u0000name', 'zero​width']) assert.equal((await begin(bad)).status, 422, JSON.stringify(bad));
  assert.equal((await begin(42)).status, 400);
  for (let i = 0; i < 5; i++) await addPasskey(env, pub, { name: `Key ${i}` });
  const sixth = await begin('Sixth');
  assert.equal(sixth.status, 409);
  assert.equal(sixth.json.error, 'too_many_passkeys');
  assert.equal((await api(env, 'GET', '/v1/me/passkeys', { token: pub.token })).json.passkeys.length, 5);
});

test('a second registration ends the first; the registration page refuses what is not a fresh ceremony', async () => {
  const { env, pub } = await setup();
  const begin = async () => { await stepUp(env, pub); return (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'A' } })).json; };
  const first = await begin();
  const second = await begin();
  const f = split(first.url);
  assert.equal((await browser(env, '/passkey/options', f)).status, 400);
  assert.equal((await browser(env, '/passkey/options', split(second.url))).status, 200);
  const poll = await api(env, 'GET', `/v1/me/passkeys/poll?id=${f.id}`, { token: pub.token, headers: { 'X-Poll': first.poll } });
  assert.equal(poll.json.status, 'failed');
});

test('registration: a passkey already registered, the same credential twice, a stale challenge', async () => {
  const { env, owner, pub } = await setup();
  const mine = await addPasskey(env, pub);
  // the options list what is already registered, so the device refuses to make a second one
  await stepUp(env, pub);
  const b = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'B' } })).json;
  const { id, one } = split(b.url);
  const o = await browser(env, '/passkey/options', { id, one });
  assert.deepEqual(o.json.publicKey.excludeCredentials, [{ type: 'public-key', id: mine.authn.credId }]);
  assert.deepEqual(o.json.publicKey.pubKeyCredParams, [{ type: 'public-key', alg: -7 }]);
  assert.equal(o.json.publicKey.authenticatorSelection.userVerification, 'required');
  assert.equal(o.json.publicKey.authenticatorSelection.residentKey, 'required');
  assert.equal(o.json.publicKey.attestation, 'none');
  assert.equal(o.json.publicKey.rp.id, RP);
  // the same credential id for the same or another person is refused as one generic failure
  const again = await browser(env, '/passkey/finish', { id, one, number: b.number, credential: await mine.authn.create(o.json.publicKey.challenge) });
  assert.equal(again.status, 400);
  assert.equal(again.json.error, 'passkey_failed');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys').first()).n, 1);
  await stepUp(env, owner);
  const b2 = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: owner.token, body: { key: KEY, name: 'O' } })).json;
  const p2 = split(b2.url);
  const o2 = await browser(env, '/passkey/options', p2);
  const clash = await browser(env, '/passkey/finish', { id: p2.id, one: p2.one, number: b2.number, credential: await mine.authn.create(o2.json.publicKey.challenge) });
  assert.equal(clash.json.error, 'passkey_failed');
  // a challenge that belongs to another pairing
  const fresh = await newAuthn();
  const wrongChallenge = await browser(env, '/passkey/finish', { id, one, number: b.number, credential: await fresh.create(o2.json.publicKey.challenge) });
  assert.equal(wrongChallenge.json.error, 'passkey_failed');
});

test('the user handle is 32 random bytes: never the email, the id or the credential id; stable per person', async () => {
  const { env, owner, pub } = await setup();
  const handleOf = async (u) => {
    await stepUp(env, u);
    const b = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: u.token, body: { key: KEY, name: 'H' } })).json;
    const o = await browser(env, '/passkey/options', split(b.url));
    return o.json.publicKey.user;
  };
  const a = await handleOf(pub);
  const a2 = await handleOf(pub);
  const o = await handleOf(owner);
  assert.equal(a.id, a2.id);
  assert.notEqual(a.id, o.id);
  assert.equal(unb64url(a.id).length, 32);
  assert.ok(!a.id.includes('pub') && a.id !== b64url(enc.encode(pub.email)) && a.id !== b64url(enc.encode(String(pub.id))));
  assert.ok(![a.name, a.displayName].some((s) => s.includes('@')), 'the email is not shown by the device');
});

test('a person can rename and remove only their own passkey; removal needs its own proof and is told', async () => {
  const { env, owner, pub } = await setup();
  const mine = await addPasskey(env, pub, { name: 'Old name' });
  const theirs = await addPasskey(env, owner, { name: 'Owner key' });
  assert.equal((await api(env, 'PATCH', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token, body: { name: 'New name' } })).status, 403, 'a rename needs the fresh proof too');
  await stepUp(env, pub);
  const r = await api(env, 'PATCH', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token, body: { name: 'New name' } });
  assert.equal(r.json.passkey.name, 'New name');
  assert.equal((await api(env, 'PATCH', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token, body: { name: 'Again' } })).status, 403, 'the proof is used up');
  assert.equal((await api(env, 'PATCH', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token, body: { name: '' } })).status, 422);
  await stepUp(env, pub);
  assert.equal((await api(env, 'PATCH', `/v1/me/passkeys/${theirs.passkey.id}`, { token: pub.token, body: { name: 'x' } })).status, 404);
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token })).status, 403); // no proof
  await stepUp(env, pub);
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${theirs.passkey.id}`, { token: pub.token })).status, 404);
  const sent = env.MAILBOX.sent.length;
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token })).status, 204);
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${mine.passkey.id}`, { token: pub.token })).status, 403); // proof used up
  assert.equal((await api(env, 'GET', '/v1/me/passkeys', { token: pub.token })).json.passkeys.length, 0);
  assert.deepEqual(env.MAILBOX.sent.slice(sent).filter((m) => /removed/i.test(m.subject)).map((m) => m.to).sort(), ['owner@example.com', 'pub@example.com']);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE revoked_at IS NOT NULL').first()).n, 1);
  // the removed passkey signs nobody in
  const b = await loginBegin(env);
  const f = await approve(env, b, mine.authn);
  assert.equal(f.json.error, 'passkey_failed');
});

// ---------- signing in ----------

test('a passkey sign-in: the number and the link are separate, and the session is the password sign-in\'s', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env);
  assert.match(b.number, /^[0-9]{6}$/);
  assert.match(b.url, /^https:\/\/admin\.example\.com\/passkey\/l#[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/);
  assert.ok(!b.url.includes(b.number), 'the number is not in the link, so not in the QR code of the link');
  assert.ok(!JSON.stringify(await rowOf(env, b.id)).includes(b.number));
  assert.ok(!PAGE_HTML('login').includes(b.number));
  assert.equal(b.expiresIn, 120);
  assert.deepEqual(Object.keys(b).sort(), ['expiresIn', 'from', 'id', 'label', 'number', 'one', 'poll', 'url']);
  const w = await loginPoll(env, b);
  assert.equal(w.json.status, 'wait');
  assert.equal((await approve(env, b, authn)).status, 200);
  const done = await loginPoll(env, b);
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.equal(done.json.status, 'signed_in');
  assert.match(done.json.token, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(done.json.me.email, pub.email);
  assert.ok(done.json.fullUntil > Date.now() + 23 * 3600e3);
  // the session works like any other
  const me = await api(env, 'GET', '/v1/me', { token: done.json.token });
  assert.equal(me.status, 200);
  assert.equal(me.json.email, pub.email);
  // the same shape as a password sign-in: a device row, a session on it, an audit row with the method, the lockout count cleared
  const s = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ?').bind(await sha256Hex(done.json.token)).first();
  assert.ok(s.device_id != null && s.full_at > 0 && s.expires_at - s.full_at === 24 * 3600e3);
  const pw = await api(env, 'POST', '/v1/auth/login', { body: { email: pub.email, key: KEY, deviceId: DEVICE_ID } });
  assert.equal(pw.status, 401); // the password path still asks for its second step
  assert.equal(pw.json.error, 'otp_needed');
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'passkey' }));
  // it can be collected once
  assert.equal((await loginPoll(env, b)).json.status, 'failed');
  assert.equal((await rowOf(env, b.id)).state, 'used');
});

test('a passkey sign-in with no username: the passkey says who', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, owner);
  const c = await addPasskey(env, pub);
  for (const [who, authn] of [[pub, c.authn], [owner, a.authn]]) {
    const b = await loginBegin(env);
    assert.equal((await approve(env, b, authn)).status, 200);
    assert.equal((await loginPoll(env, b)).json.me.email, who.email);
  }
});

test('the number: wrong tries count, five end the pairing, the right number after that is refused', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env);
  const wrong = b.number === '000000' ? '111111' : '000000';
  for (let i = 1; i <= 4; i++) {
    const r = await approve(env, b, authn, { number: wrong, keep: true });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'number_wrong');
    assert.equal(r.json.left, 5 - i);
  }
  const last = await approve(env, b, authn, { number: wrong, keep: true });
  assert.equal(last.json.error, 'number_wrong');
  assert.equal(last.json.left, 0);
  assert.equal((await rowOf(env, b.id)).state, 'dead');
  const late = await approve(env, b, authn, { keep: true }); // the RIGHT number, too late
  assert.equal(late.status, 400);
  assert.equal((await loginPoll(env, b)).json.status, 'failed');
  // a missing, short, long or non-digit number is a wrong try, never a success
  const b2 = await loginBegin(env);
  for (const bad of ['', '12345', '1234567', 'abcdef', '12 345', 123456, null]) {
    const r = await approve(env, b2, authn, { number: bad, keep: true });
    assert.equal(r.status, 400);
    assert.notEqual(r.status, 200);
  }
  assert.equal((await rowOf(env, b2.id)).state, 'dead');
});

test('the number cannot be brute forced: a million numbers need a million pairings', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env);
  let ok = 0;
  for (let i = 0; i < 12; i++) {
    const guess = String(100000 + i).padStart(6, '0');
    if (guess === b.number) continue;
    const r = await approve(env, b, authn, { number: guess, keep: true });
    if (r.status === 200) ok += 1;
  }
  assert.equal(ok, 0);
  assert.equal((await rowOf(env, b.id)).state, 'dead');
  assert.ok((await rowOf(env, b.id)).tries <= 5 + 0, 'no more than five tries are ever counted');
});

test('the poll secret: only the app holds it; a wrong one, a wrong id or another kind learns nothing', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env);
  await approve(env, b, authn);
  const stolen = await loginPoll(env, { id: b.id, poll: Buffer.alloc(32, 1).toString('base64url') });
  assert.equal(stolen.status, 400);
  assert.equal(stolen.json.error, 'passkey_failed');
  const noSuch = await loginPoll(env, { id: Buffer.alloc(16, 2).toString('base64url'), poll: b.poll });
  assert.deepEqual([noSuch.status, noSuch.json], [stolen.status, stolen.json]);
  for (const bad of [{ id: 1, poll: 2 }, { id: b.id }, { id: b.id, poll: b.one }, { id: b.one, poll: b.poll }]) assert.equal((await api(env, 'POST', '/v1/auth/passkey/poll', { body: bad })).status, 400);
  const row = await rowOf(env, b.id);
  assert.match(row.poll_hash, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(row).includes(b.poll));
  assert.notEqual(row.poll_hash, await sha256Hex(b.poll)); // keyed with the PEPPER, not a bare hash
  assert.notEqual(row.link_hash, await sha256Hex(b.one));
  assert.notEqual(row.number_hash, await sha256Hex(b.number));
  assert.equal((await loginPoll(env, b)).json.status, 'signed_in'); // the real secret still works
});

test('a pairing lasts 2 minutes and is single use', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const age = (b, ms) => env.DB.prepare('UPDATE passkey_pairings SET expires_at = ? WHERE id = ?').bind(Date.now() + ms, b.id).run();
  // expired before the browser comes
  const b = await loginBegin(env);
  await age(b, -1000);
  assert.equal((await browser(env, '/passkey/options', { id: b.id, one: b.one })).status, 400);
  assert.equal((await approve(env, b, authn)).status, 400);
  assert.equal((await loginPoll(env, b)).json.status, 'expired');
  // expired between the passkey and the number
  const b2 = await loginBegin(env);
  const o = await browser(env, '/passkey/options', { id: b2.id, one: b2.one });
  const cred = await authn.get(o.json.publicKey.challenge);
  await age(b2, -1000);
  assert.equal((await browser(env, '/passkey/finish', { id: b2.id, one: b2.one, number: b2.number, credential: cred })).status, 400);
  // a ready pairing that nobody collected for over a minute past its end is gone
  const b3 = await loginBegin(env);
  assert.equal((await approve(env, b3, authn)).status, 200);
  await age(b3, -61000);
  assert.equal((await loginPoll(env, b3)).json.status, 'expired');
  // one approval only
  const b4 = await loginBegin(env);
  const o4 = await browser(env, '/passkey/options', { id: b4.id, one: b4.one });
  const c4 = await authn.get(o4.json.publicKey.challenge);
  const body = { id: b4.id, one: b4.one, number: b4.number, credential: c4 };
  assert.equal((await browser(env, '/passkey/finish', body)).status, 200);
  assert.equal((await browser(env, '/passkey/finish', body)).status, 400); // the same assertion again: a replay
  assert.equal((await browser(env, '/passkey/options', { id: b4.id, one: b4.one })).status, 400);
  const life = await env.DB.prepare('SELECT expires_at - created_at AS life FROM passkey_pairings WHERE id = ?').bind(b4.id).first();
  assert.equal(life.life, 120000);
});

test('an assertion made for another pairing\'s challenge is refused', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const a = await loginBegin(env);
  const c = await loginBegin(env);
  const oa = await browser(env, '/passkey/options', { id: a.id, one: a.one });
  assert.notEqual(oa.json.publicKey.challenge, (await browser(env, '/passkey/options', { id: c.id, one: c.one })).json.publicKey.challenge);
  const forA = await authn.get(oa.json.publicKey.challenge);
  const r = await browser(env, '/passkey/finish', { id: c.id, one: c.one, number: c.number, credential: forA });
  assert.equal(r.json.error, 'passkey_failed');
  assert.equal((await loginPoll(env, c)).json.status, 'wait');
});

test('two phones racing to approve one pairing: one wins, the other is refused', async () => {
  const { env, pub } = await setup();
  const first = await addPasskey(env, pub);
  const second = await addPasskey(env, pub, { name: 'Second' });
  const b = await loginBegin(env);
  const o = await browser(env, '/passkey/options', { id: b.id, one: b.one });
  const mk = async (a) => ({ id: b.id, one: b.one, number: b.number, credential: await a.get(o.json.publicKey.challenge) });
  const bodies = [await mk(first.authn), await mk(second.authn)];
  const out = await Promise.all(bodies.map((x) => browser(env, '/passkey/finish', x, { keep: true })));
  assert.deepEqual(out.map((r) => r.status).sort(), [200, 400]);
  assert.equal((await loginPoll(env, b)).json.status, 'signed_in');
  const usedBy = (await env.DB.prepare("SELECT COUNT(*) AS n FROM passkey_pairings WHERE state = 'used' AND kind = 'login'").first()).n;
  assert.equal(usedBy, 1);
});

test('two polls with the secret: only one gets the session', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env);
  await approve(env, b, authn);
  const out = await Promise.all([loginPoll(env, b, { keep: true }), loginPoll(env, b, { keep: true })]);
  assert.deepEqual(out.map((r) => r.json.status).sort(), ['failed', 'signed_in']);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n, 2);
});

test('the signature counter: zero stays allowed, a rising one is kept, a rollback ends the passkey and tells the owner', async () => {
  const { env, owner, pub } = await setup();
  const z = await addPasskey(env, pub, { name: 'Synced' });
  for (let i = 0; i < 3; i++) {
    const b = await loginBegin(env);
    assert.equal((await approve(env, b, z.authn, { counter: 0 })).status, 200, `zero counter, round ${i}`);
    assert.equal((await loginPoll(env, b)).json.status, 'signed_in');
  }
  assert.equal((await env.DB.prepare('SELECT counter, suspect FROM passkeys WHERE id = ?').bind(z.passkey.id).first()).suspect, 0);
  // a counting authenticator
  const c = await addPasskey(env, owner, { name: 'Key' });
  for (const n of [4, 9, 10]) {
    const b = await loginBegin(env);
    assert.equal((await approve(env, b, c.authn, { counter: n })).status, 200, `counter ${n}`);
  }
  assert.equal((await env.DB.prepare('SELECT counter FROM passkeys WHERE id = ?').bind(c.passkey.id).first()).counter, 10);
  for (const n of [7, 3, 0]) {
    const sent = env.MAILBOX.sent.length;
    const fresh = await addPasskey(env, owner, { name: `Suspect ${n}` });
    const ok = await loginBegin(env);
    assert.equal((await approve(env, ok, fresh.authn, { counter: 7 })).status, 200);
    const bad = await loginBegin(env);
    const r = await approve(env, bad, fresh.authn, { counter: n });
    assert.equal(r.status, 400, `rollback to ${n}`);
    assert.equal(r.json.error, 'passkey_failed');
    const row = await env.DB.prepare('SELECT suspect, revoked_at FROM passkeys WHERE id = ?').bind(fresh.passkey.id).first();
    assert.equal(row.suspect, 1);
    assert.ok(row.revoked_at > 0);
    assert.equal((await loginPoll(env, bad)).json.status, 'failed');
    const after = await loginBegin(env);
    assert.equal((await approve(env, after, fresh.authn, { counter: 99 })).status, 400, 'an ended passkey stays ended');
    const told = env.MAILBOX.sent.slice(sent).filter((m) => /ended for safety/i.test(m.subject)).map((m) => m.to);
    assert.deepEqual(told, ['owner@example.com'], 'the owner is told, in fixed words');
    await free(env);
  }
  assert.equal((await audits(env, 'passkey.suspect')).length, 3);
});

test('unknown, revoked, deactivated and badly signed look the same; no route says who has a passkey', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, pub);
  const gone = await addPasskey(env, owner);
  await env.DB.prepare('UPDATE passkeys SET revoked_at = ? WHERE id = ?').bind(Date.now(), gone.passkey.id).run();
  const unknown = await newAuthn();
  const ghost = async (au) => (await newAuthn(), au);
  const attempts = {
    unknown: [unknown, {}],
    revoked: [gone.authn, {}],
    badSignature: [a.authn, { signWith: unknown.pair.privateKey }],
    wrongRp: [a.authn, { rpId: 'other.example.com' }],
    noUv: [a.authn, { flags: 0x01 }],
  };
  const answers = {};
  for (const [name, [au, over]] of Object.entries(attempts)) {
    const b = await loginBegin(env);
    const r = await approve(env, b, au, { over });
    answers[name] = [r.status, JSON.stringify(r.json), [...r.headers].filter(([k]) => k !== 'content-length').sort().join()];
  }
  const first = Object.values(answers)[0];
  for (const [name, v] of Object.entries(answers)) assert.deepEqual(v, first, name);
  assert.equal(first[0], 400);
  assert.equal(JSON.parse(first[1]).error, 'passkey_failed');
  // a deactivated person, before and after the passkey was accepted
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(pub.id).run();
  const d = await loginBegin(env);
  const r = await approve(env, d, a.authn);
  assert.deepEqual([r.status, JSON.stringify(r.json)], [first[0], first[1]]);
  await env.DB.prepare('UPDATE users SET active = 1 WHERE id = ?').bind(pub.id).run();
  const d2 = await loginBegin(env);
  assert.equal((await approve(env, d2, a.authn)).status, 200);
  await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(pub.id).run();
  const p = await loginPoll(env, d2);
  assert.equal(p.status, 401);
  assert.equal(p.json.error, 'sign_in_failed');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ? AND device = ?').bind(pub.id, 'Test computer').first()).n, 0);
  void ghost;
  // the options never name an account
  const b = await loginBegin(env);
  const o = await browser(env, '/passkey/options', { id: b.id, one: b.one });
  assert.deepEqual(o.json.publicKey.allowCredentials, []);
  assert.equal(o.json.publicKey.userVerification, 'required');
  assert.ok(!JSON.stringify(o.json).includes(pub.email));
});

test('a mismatched user handle is refused', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, pub);
  const other = (await env.DB.prepare('SELECT handle FROM passkey_users WHERE user_id = ?').bind(pub.id).first()).handle;
  const b = await loginBegin(env);
  assert.equal((await approve(env, b, a.authn, { over: { userHandle: b64url(crypto.getRandomValues(new Uint8Array(32))) } })).status, 400);
  const b2 = await loginBegin(env);
  assert.equal((await approve(env, b2, a.authn, { over: { userHandle: other } })).status, 200);
  void owner;
});

test('lockout and the locked account apply as for a password sign-in', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  // DECISION (review I-3): the password backoff of the ACCOUNT does not hold a passkey sign-in back, or guessing passwords would lock
  // the person out of the strongest method. Their own lock of wrong passwords is on, the passkey still signs in.
  const b = await loginBegin(env);
  await approve(env, b, authn);
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 10, ?, ?, 1) ON CONFLICT(key) DO UPDATE SET until = excluded.until").bind(`acct:${pub.email}`, Date.now(), Date.now() + 600e3).run();
  const wasLocked = await loginPoll(env, b);
  assert.equal(wasLocked.json.status, 'signed_in', 'a password lock does not stop a passkey');
  assert.equal((await env.DB.prepare('SELECT until FROM login_fails WHERE key = ?').bind(`acct:${pub.email}`).first()).until > Date.now(), true, 'and the password lock itself is left as it was');
  await env.DB.prepare('DELETE FROM login_fails WHERE key LIKE ?').bind('acct:%').run();
  const b0 = await loginBegin(env);
  await approve(env, b0, authn);
  // the lock after 100 wrong OTPs
  await env.DB.prepare('UPDATE users SET otp_locked_at = ? WHERE id = ?').bind(Date.now(), pub.id).run();
  const l2 = await loginPoll(env, b0);
  assert.equal(l2.status, 403);
  assert.equal(l2.json.error, 'account_locked');
  await env.DB.prepare('UPDATE users SET otp_locked_at = NULL WHERE id = ?').bind(pub.id).run();
  // a network that is locked is refused first
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES ('net:203.0.113.7', 5, ?, ?, 1) ON CONFLICT(key) DO UPDATE SET until = excluded.until").bind(Date.now(), Date.now() + 600e3).run();
  assert.equal((await loginPoll(env, b0)).status, 429);
  await env.DB.prepare("DELETE FROM login_fails WHERE key = 'net:203.0.113.7'").run();
  assert.equal((await loginPoll(env, b0)).json.status, 'signed_in');
});

test('a new device still needs the email OTP; a known one does not', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  // a known device: straight in
  const known = await loginBegin(env, DEVICE_ID);
  await approve(env, known, authn);
  assert.equal((await loginPoll(env, known)).json.status, 'signed_in');
  // a computer this person never used: the passkey alone is not enough
  const b = await loginBegin(env, NEW_DEVICE);
  await approve(env, b, authn);
  const sessionsBefore = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n;
  const p = await loginPoll(env, b);
  assert.equal(p.status, 200);
  assert.equal(p.json.status, 'device_otp');
  assert.ok(!p.json.token);
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n, sessionsBefore, 'no session yet');
  assert.equal((await loginPoll(env, b)).json.status, 'failed');
  await ageMail(env);
  const dev = (body) => api(env, 'POST', '/v1/auth/passkey/device-otp', { body: { challenge: p.json.challenge, deviceId: NEW_DEVICE, deviceName: 'New laptop', ...body } });
  const sent = await dev({});
  assert.equal(sent.status, 401);
  assert.equal(sent.json.error, 'otp_needed');
  assert.equal(sent.json.stage, 'email');
  assert.match(sent.json.maskedEmail, /@/);
  const mail = [...env.MAILBOX.sent].reverse().find((m) => m.to === pub.email && /one-time password/i.test(m.subject + m.text));
  const code = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m.exec(mail.text).slice(1).join('');
  // wrong, then another computer's id, then right
  assert.equal((await dev({ emailOtp: code === 'AAAAA' ? 'BBBBB' : 'AAAAA' })).json.error, 'email_otp_wrong');
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/device-otp', { body: { challenge: p.json.challenge, deviceId: DEVICE_ID, emailOtp: code } })).status, 401);
  const ok = await dev({ emailOtp: code });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.status, 'signed_in');
  assert.equal(ok.json.me.email, pub.email);
  assert.equal((await dev({ emailOtp: code })).status, 401, 'one use');
  assert.ok((await env.DB.prepare('SELECT 1 AS x FROM devices WHERE user_id = ? AND id_hash = ? AND removed_at IS NULL').bind(pub.id, await sha256Hex(NEW_DEVICE)).first()));
  assert.ok(env.MAILBOX.sent.some((m) => m.to === pub.email && /new sign-in/i.test(m.subject)), 'the new-device notice goes out');
  assert.equal((await audits(env, 'auth.login')).at(-1).detail_json, JSON.stringify({ method: 'passkey+email' }));
  // its own old-device rule: an email OTP older than 30 days is asked again
  await env.DB.prepare('UPDATE devices SET email_ok_at = ? WHERE user_id = ? AND id_hash = ?').bind(Date.now() - 31 * 86400e3, pub.id, await sha256Hex(NEW_DEVICE)).run();
  const b2 = await loginBegin(env, NEW_DEVICE);
  await approve(env, b2, authn);
  assert.equal((await loginPoll(env, b2)).json.status, 'device_otp');
});

test('the new-device route takes only a challenge that a passkey sign-in opened', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  // a challenge made by the password route (the user has no authenticator yet in this fixture, so it is at stage email)
  await env.DB.prepare('UPDATE users SET totp_on = 0 WHERE id = ?').bind(pub.id).run();
  const pw = await api(env, 'POST', '/v1/auth/login', { body: { email: pub.email, key: KEY, deviceId: NEW_DEVICE } });
  assert.equal(pw.json.error, 'otp_needed');
  const dev = (challenge, deviceId = NEW_DEVICE) => api(env, 'POST', '/v1/auth/passkey/device-otp', { body: { challenge, deviceId, emailOtp: 'AAAAA' } });
  assert.equal((await dev(pw.json.challenge)).status, 401);
  assert.equal((await dev('x'.repeat(22))).status, 401);
  assert.equal((await dev('bad')).status, 400);
  void authn;
});

test('the sign-in answers carry no key material, and the audit holds no secret', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, pub, { name: 'My secret-name phone' });
  const b = await loginBegin(env);
  const secrets = [b.one, b.poll, b.number, a.pairing.one, a.pairing.poll];
  await approve(env, b, a.authn);
  const done = await loginPoll(env, b);
  const rows = JSON.stringify((await env.DB.prepare('SELECT * FROM audit').all()).results);
  const challenge = (await rowOf(env, b.id)).challenge;
  for (const s of [...secrets, challenge, a.authn.credId, b64url(a.authn.point), done.json.token]) assert.ok(!rows.includes(s), 'no secret in the audit');
  assert.ok(!rows.includes('My secret-name'), 'not even the name');
  const list = JSON.stringify((await api(env, 'GET', '/v1/me/passkeys', { token: pub.token })).json);
  for (const s of [a.authn.credId, b64url(a.authn.point), challenge]) assert.ok(!list.includes(s));
  void owner;
});

// ---------- limits ----------

test('rate limits: beginning, the browser page and polling are limited per network', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  await free(env);
  const dev = (i) => Buffer.from(`device-${i}`.padEnd(32, 'x')).toString('base64url');
  let last;
  // one computer: 10 in 10 minutes
  for (let i = 0; i < 11; i++) last = await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: DEVICE_ID }, keep: true });
  assert.equal(last.status, 429);
  assert.equal(last.json.error, 'rate_limited');
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  // one network: 30 in 10 minutes, whatever the computers
  await free(env);
  for (let i = 0; i < 30; i++) assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: dev(i) }, keep: true })).status, 200, `begin ${i}`);
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: dev(99) }, keep: true })).status, 429);
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: dev(98) }, ip: '198.51.100.9', keep: true })).status, 200, 'another network is not held back');
  // everybody, in a day
  await free(env);
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES ('pk:begin:all', 2000, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = 2000, first_at = excluded.first_at").bind(Date.now()).run();
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: dev(97) }, ip: '198.51.100.10', keep: true })).status, 429, 'a daily cap for anonymous pairings');
  await env.DB.prepare("DELETE FROM login_fails WHERE key = 'pk:begin:all'").run();
  await free(env);
  const b = await loginBegin(env);
  let o;
  for (let i = 0; i < 61; i++) o = await browser(env, '/passkey/options', { id: b.id, one: b.one }, { keep: true });
  assert.equal(o.status, 429);
  await free(env);
  let f;
  for (let i = 0; i < 31; i++) f = await browser(env, '/passkey/finish', { id: b.id, one: 'x'.repeat(22) }, { keep: true });
  assert.equal(f.status, 429);
  void authn;
});

test('the options of one pairing are limited, and a pairing page asks only for what it was made for', async () => {
  const { env, pub } = await setup();
  const b = await loginBegin(env);
  let r;
  for (let i = 0; i < 11; i++) r = await browser(env, '/passkey/options', { id: b.id, one: b.one });
  assert.equal(r.status, 400);
  const reg = await addPasskey(env, pub);
  void reg;
});

test('adding is limited per person; the notices have their own budget and the sign-in OTP pool is not touched', async () => {
  const { env, pub } = await setup();
  await addPasskey(env, pub);
  const pool = (await env.DB.prepare('SELECT * FROM login_fails WHERE key LIKE ?').bind('nb:o:%').all()).results.length;
  assert.equal(pool, 0, 'no sign-in OTP budget was spent');
  // the person's notice cap is full: the next add is refused BEFORE anything changes
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 20, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = 20, first_at = excluded.first_at").bind(`nc:${pub.id}`, Date.now()).run();
  await stepUp(env, pub);
  const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkey_pairings').first()).n;
  const r = await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'Late' } });
  assert.equal(r.status, 503);
  assert.equal(r.json.error, 'notice_unavailable');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkey_pairings').first()).n, before);
  // and removing is refused the same way, nothing is removed
  const list = (await api(env, 'GET', '/v1/me/passkeys', { token: pub.token })).json.passkeys;
  await stepUp(env, pub);
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${list[0].id}`, { token: pub.token })).status, 503);
  assert.equal((await api(env, 'GET', '/v1/me/passkeys', { token: pub.token })).json.passkeys.length, 1);
  // the day's pool of 200 messages being used up refuses too
  await env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(`nc:${pub.id}`).run();
  await env.DB.prepare('INSERT INTO mail_daily (day, n) VALUES (?, 200) ON CONFLICT(day) DO UPDATE SET n = 200').bind(new Date().toISOString().slice(0, 10)).run();
  await stepUp(env, pub);
  assert.equal((await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'Late' } })).status, 503);
});

test('the proof table still takes its old purposes and refuses others', async () => {
  const { env, pub } = await setup();
  const sid = (await env.DB.prepare('SELECT id FROM sessions WHERE user_id = ?').bind(pub.id).first()).id;
  for (const purpose of ['email', 'authreset', 'delete', 'passkey']) await env.DB.prepare('INSERT INTO step_up_once (session_id, purpose, at) VALUES (?, ?, ?)').bind(sid, purpose, Date.now()).run();
  await assert.rejects(env.DB.prepare("INSERT INTO step_up_once (session_id, purpose, at) VALUES (?, 'other', 1)").bind(sid).run());
});

// ---------- the owner ----------

test('the owner sees and removes a member\'s passkeys; nobody else can', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, pub, { name: 'Peter key' });
  const l = await api(env, 'GET', `/v1/team/${pub.id}/passkeys`, { token: owner.token });
  assert.equal(l.status, 200);
  assert.deepEqual(l.json.passkeys.map((p) => p.name), ['Peter key']);
  assert.equal((await api(env, 'GET', `/v1/team/${owner.id}/passkeys`, { token: pub.token })).status, 403);
  assert.equal((await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/${a.passkey.id}`, { token: pub.token })).status, 403);
  assert.equal((await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/999`, { token: owner.token })).status, 404);
  assert.equal((await api(env, 'GET', '/v1/team/9999/passkeys', { token: owner.token })).status, 404);
  const sent = env.MAILBOX.sent.length;
  assert.equal((await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/${a.passkey.id}`, { token: owner.token })).status, 204);
  assert.equal((await audits(env, 'passkey.removed_by_owner')).length, 1);
  assert.deepEqual(env.MAILBOX.sent.slice(sent).filter((m) => /owner removed/i.test(m.subject)).map((m) => m.to), ['pub@example.com']);
  const b = await loginBegin(env);
  assert.equal((await approve(env, b, a.authn)).status, 400);
  assert.equal((await api(env, 'GET', `/v1/team/${pub.id}/passkeys`, { token: owner.token })).json.passkeys.length, 0);
});

test('a pairing is the person\'s own: another person\'s poll secret is useless to a third', async () => {
  const { env, owner, pub } = await setup();
  await stepUp(env, pub);
  const b = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'A' } })).json;
  const { id } = split(b.url);
  const as = (u) => api(env, 'GET', `/v1/me/passkeys/poll?id=${id}`, { token: u.token, headers: { 'X-Poll': b.poll } });
  assert.equal((await as(owner)).status, 400);
  assert.equal((await as(pub)).json.status, 'wait');
  assert.equal((await api(env, 'GET', `/v1/me/passkeys/poll?id=${id}`, { token: pub.token, headers: { 'X-Poll': 'x'.repeat(43) } })).status, 400);
  assert.equal((await api(env, 'GET', `/v1/me/passkeys/poll?id=${id}`, { token: pub.token })).status, 400);
  assert.equal((await api(env, 'GET', `/v1/me/passkeys/poll?id=${id}&poll=${b.poll}`, { token: pub.token })).status, 400, 'the secret is never read from the address');
  // a login pairing cannot be polled as a registration, nor the reverse
  const l = await loginBegin(env);
  assert.equal((await api(env, 'GET', `/v1/me/passkeys/poll?id=${l.id}`, { token: pub.token, headers: { 'X-Poll': l.poll } })).status, 400);
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/poll', { body: { id, poll: b.poll } })).status, 400);
});

test('the daily housekeeping removes old pairings and keeps recent ones', async () => {
  const { env } = await setup();
  const old = await loginBegin(env);
  const fresh = await loginBegin(env);
  await env.DB.prepare('UPDATE passkey_pairings SET expires_at = ? WHERE id = ?').bind(Date.now() - 2 * 86400e3, old.id).run();
  await purgePairings(env, Date.now());
  assert.equal(await rowOf(env, old.id), null);
  assert.ok(await rowOf(env, fresh.id));
  // the cron entry runs it
  await env.DB.prepare('UPDATE passkey_pairings SET expires_at = ? WHERE id = ?').bind(Date.now() - 2 * 86400e3, fresh.id).run();
  const at = new Date(); at.setUTCHours(3, 5, 0, 0);
  const ctx = { waitUntil: (p) => p };
  await Promise.all([cmsWorker.scheduled({ scheduledTime: at.getTime() }, env, { waitUntil: (p) => { ctx.last = p; } })].filter(Boolean));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(await rowOf(env, fresh.id), null);
});

test('begin validates the device id and the name of the computer', async () => {
  const { env } = await setup();
  for (const body of [{}, { deviceId: 'short' }, { deviceId: DEVICE_ID, deviceName: 5 }, { deviceId: DEVICE_ID, deviceName: 'x'.repeat(81) }]) assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body })).status, 400);
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: DEVICE_ID } })).status, 200);
  assert.equal((await api(env, 'POST', '/v1/auth/passkey/begin', { body: [1] })).status, 400);
});

test('the browser page cannot be used with another pairing\'s link value or a made-up id', async () => {
  const { env, pub } = await setup();
  const a = await loginBegin(env);
  const b = await loginBegin(env);
  assert.equal((await browser(env, '/passkey/options', { id: a.id, one: b.one })).status, 400);
  assert.equal((await browser(env, '/passkey/options', { id: a.id, one: a.poll.slice(0, 22) })).status, 400);
  assert.equal((await browser(env, '/passkey/options', { id: 'z'.repeat(22), one: a.one })).status, 400);
  assert.equal((await browser(env, '/passkey/options', {})).status, 400);
  assert.equal((await browser(env, '/passkey/options', { id: a.id, one: a.one })).status, 200);
  const { authn } = await addPasskey(env, pub);
  const bad = await browser(env, '/passkey/finish', { id: a.id, one: a.one, number: a.number, credential: { id: authn.credId, response: {} } });
  assert.equal(bad.json.error, 'passkey_failed');
  const junk = await browser(env, '/passkey/finish', { id: b.id, one: b.one, number: b.number, credential: 'nope' });
  assert.equal(junk.json.error, 'passkey_failed');
});

// ---------- recovery: passkeys do not outlive it; the team route never touches the owner's own ----------

const shared = async (env, u, purpose) => {
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(u.id).run();
  const r = await api(env, 'POST', '/v1/me/step-up', { token: u.token, body: { otp: await otp(u), ...(purpose ? { purpose } : {}) } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
};
const active = (env, id) => env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ? AND revoked_at IS NULL').bind(id).first().then((r) => r.n);
// A member with a passkey, a register pairing in progress and a sign-in the passkey already approved but the app has not collected.
async function withOpenWork(env, owner, pub) {
  const a = await addPasskey(env, pub);
  await stepUp(env, pub);
  const reg = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'Second' } })).json;
  const login = await loginBegin(env);
  assert.equal((await approve(env, login, a.authn)).status, 200);
  assert.equal(await active(env, pub.id), 1);
  return { a, reg, login };
}
async function ended(env, pub, w) {
  assert.equal(await active(env, pub.id), 0, 'every passkey ended');
  assert.equal((await env.DB.prepare("SELECT COUNT(*) AS n FROM passkey_pairings WHERE state IN ('wait', 'ready') AND (user_id = ? OR approved_credential IN (SELECT id FROM passkeys WHERE user_id = ?))").bind(pub.id, pub.id).first()).n, 0, 'no pairing left open');
  assert.equal((await loginPoll(env, w.login)).json.status, 'failed', 'the approved sign-in was not left usable');
  const b = await loginBegin(env);
  assert.equal((await approve(env, b, w.a.authn)).json.error, 'passkey_failed', 'the generic failure');
}

test('recovery: the owner\'s reset of a member\'s password ends their passkeys and open pairings', async () => {
  const { env, owner, pub } = await setup();
  const w = await withOpenWork(env, owner, pub);
  assert.equal((await api(env, 'POST', `/v1/team/${pub.id}/reset`, { token: owner.token })).status, 200);
  await ended(env, pub, w);
});

test('recovery: the owner\'s reset of a member\'s authenticator ends their passkeys and open pairings', async () => {
  const { env, owner, pub } = await setup();
  const w = await withOpenWork(env, owner, pub);
  await shared(env, owner, 'authreset');
  assert.equal((await api(env, 'POST', `/v1/team/${pub.id}/authenticator/reset`, { token: owner.token })).status, 200);
  await ended(env, pub, w);
});

test('recovery: the owner changing a member\'s username or email, or deactivating them, ends their passkeys', async () => {
  const { env, owner, pub } = await setup();
  const w = await withOpenWork(env, owner, pub);
  await shared(env, owner);
  assert.equal((await api(env, 'PATCH', `/v1/team/${pub.id}/identity`, { token: owner.token, body: { username: 'peter.new' } })).status, 200);
  await ended(env, pub, w);
  await addPasskey(env, pub, { name: 'After' });
  // the email path: the OTP goes to the new address and the owner types it
  await shared(env, owner, 'email');
  const started = await api(env, 'PATCH', `/v1/team/${pub.id}/identity`, { token: owner.token, body: { email: 'peter.new@example.com' } });
  assert.equal(started.status, 200, JSON.stringify(started.json));
  assert.equal(await active(env, pub.id), 1, 'nothing changes until the OTP is typed');
  const msg = env.MAILBOX.sent.filter((m) => m.to === 'peter.new@example.com').at(-1);
  const code = /^ *([23456789A-HJKMNP-Z]{4}) ([23456789A-HJKMNP-Z]{4}) *$/m.exec(msg.text).slice(1).join('');
  assert.equal((await api(env, 'POST', `/v1/team/${pub.id}/email/confirm`, { token: owner.token, body: { otp: code } })).status, 200);
  assert.equal(await active(env, pub.id), 0, 'the email change ended them');
  // deactivation (the email change ended their sessions: a new one)
  await addPasskey(env, { ...pub, token: await startSession(env, pub.id, 'Again') }, { name: 'Again' });
  assert.equal((await api(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } })).status, 200);
  assert.equal(await active(env, pub.id), 0);
});

test('recovery: deleting an account removes its passkeys with it (foreign keys)', async () => {
  const { env, pub } = await setup();
  await addPasskey(env, pub);
  // a delete of the person cascades: every table of this feature is tied to users with ON DELETE CASCADE
  for (const t of ['passkeys', 'passkey_users', 'passkey_pairings']) {
    const sql = (await env.DB.prepare('SELECT sql FROM sqlite_master WHERE name = ?').bind(t).first()).sql;
    assert.match(sql, /REFERENCES users\(id\) ON DELETE CASCADE/, t);
  }
});

test('recovery: a person changing their OWN password keeps their passkeys and is told they remain; no room for the notice refuses the change', async () => {
  const { env, pub } = await setup();
  const a = await addPasskey(env, pub);
  const NEWKEY = Buffer.alloc(32, 9).toString('base64url');
  const sent = env.MAILBOX.sent.length;
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(pub.id).run();
  const r = await api(env, 'POST', '/v1/me/password', { token: pub.token, body: { key: KEY, newKey: NEWKEY, totp: await otp(pub) } });
  assert.equal(r.status, 204, JSON.stringify(r.json));
  assert.equal(await active(env, pub.id), 1, 'the passkey stays');
  const told = env.MAILBOX.sent.slice(sent).filter((m) => m.to === 'pub@example.com' && /passkeys still work/i.test(m.subject));
  assert.equal(told.length, 1);
  assert.ok(!told[0].text.includes(a.authn.credId));
  const b = await loginBegin(env);
  assert.equal((await approve(env, b, a.authn)).status, 200, 'and it still signs in');
  // the cap of critical notices is full: refused, nothing changed
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 20, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = 20, first_at = excluded.first_at").bind(`nc:${pub.id}`, Date.now()).run();
  await env.DB.prepare('UPDATE users SET totp_last_step = 0 WHERE id = ?').bind(pub.id).run();
  const pw = (await env.DB.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(pub.id).first()).pw_hash;
  const refused = await api(env, 'POST', '/v1/me/password', { token: pub.token, body: { key: NEWKEY, newKey: KEY, totp: await otp(pub) }, keep: true });
  assert.equal(refused.status, 503);
  assert.equal(refused.json.error, 'notice_unavailable');
  assert.equal((await env.DB.prepare('SELECT pw_hash FROM users WHERE id = ?').bind(pub.id).first()).pw_hash, pw, 'the password did not change');
});

test('recovery: the critical-notice cap here equals account.js\'s', async () => {
  const { CRITICAL_CAP } = await import('../../cms-worker/src/account.js');
  const { NOTICE_CAP } = await import('../../cms-worker/src/passkey-guard.js');
  assert.deepEqual([...NOTICE_CAP], [...CRITICAL_CAP]);
});

test('the team route can never remove the owner\'s own passkey; a member\'s removal always notifies', async () => {
  const { env, owner, pub } = await setup();
  const mine = await addPasskey(env, owner, { name: 'Owner key' });
  const sent = env.MAILBOX.sent.length;
  assert.equal((await api(env, 'DELETE', `/v1/team/${owner.id}/passkeys/${mine.passkey.id}`, { token: owner.token })).status, 403);
  assert.equal(await active(env, owner.id), 1, 'nothing was removed');
  assert.equal(env.MAILBOX.sent.length, sent);
  const stolen = await startSession(env, owner.id, 'Stolen');
  assert.equal((await api(env, 'DELETE', `/v1/team/${owner.id}/passkeys/${mine.passkey.id}`, { token: stolen })).status, 403);
  // the one way is the person's own route with its proof, and it notifies
  await stepUp(env, owner);
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${mine.passkey.id}`, { token: owner.token })).status, 204);
  assert.ok(env.MAILBOX.sent.slice(sent).some((m) => m.to === 'owner@example.com' && /removed/i.test(m.subject)));
  const theirs = await addPasskey(env, pub);
  const before = env.MAILBOX.sent.length;
  assert.equal((await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/${theirs.passkey.id}`, { token: owner.token })).status, 204);
  assert.ok(env.MAILBOX.sent.slice(before).some((m) => m.to === 'pub@example.com'));
});

// ---------- adding a passkey needs the number, as a sign-in does ----------

test('adding: the number is shown to the app only, is not in the link or the page, and the passkey is not added without it', async () => {
  const { env, pub } = await setup();
  await stepUp(env, pub);
  const b = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'Office laptop' } })).json;
  assert.match(b.number, /^[0-9]{6}$/);
  assert.equal(b.label, 'Office laptop');
  assert.ok(!b.url.includes(b.number));
  const { id, one } = split(b.url);
  assert.ok(!JSON.stringify(await rowOf(env, id)).includes(b.number));
  assert.ok(!PAGE_HTML('register').includes(b.number));
  const o = await browser(env, '/passkey/options', { id, one });
  assert.equal(o.json.label, 'Office laptop', 'the page can show what is being added');
  assert.ok(!JSON.stringify(o.json).includes(b.number));
  const a = await newAuthn();
  const cred = await a.create(o.json.publicKey.challenge);
  // no number, a malformed one, a wrong one: refused, counted, nothing inserted
  const wrong = b.number === '000000' ? '111111' : '000000';
  for (const [i, number] of [undefined, '12', 'abcdef', wrong].entries()) {
    const r = await browser(env, '/passkey/finish', { id, one, number, credential: cred }, { keep: true });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, 'number_wrong');
    assert.equal(r.json.left, 4 - i);
  }
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys').first()).n, 0);
  // the challenge was made again with the wrong number: the old assertion is no use, the page asks for its options and the device again
  const o2 = await browser(env, '/passkey/options', { id, one });
  assert.notEqual(o2.json.publicKey.challenge, o.json.publicKey.challenge);
  const ok = await browser(env, '/passkey/finish', { id, one, number: b.number, credential: await a.create(o2.json.publicKey.challenge) }, { keep: true });
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys').first()).n, 1);
});

test('adding: five wrong numbers end the pairing; the right one afterwards adds nothing', async () => {
  const { env, pub } = await setup();
  await stepUp(env, pub);
  const b = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'Phone' } })).json;
  const { id, one } = split(b.url);
  const o = await browser(env, '/passkey/options', { id, one });
  const cred = await (await newAuthn()).create(o.json.publicKey.challenge);
  const wrong = b.number === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await browser(env, '/passkey/finish', { id, one, number: wrong, credential: cred }, { keep: true })).json.error, 'number_wrong');
  assert.equal((await rowOf(env, id)).state, 'dead');
  assert.equal((await browser(env, '/passkey/finish', { id, one, number: b.number, credential: cred }, { keep: true })).json.error, 'passkey_failed');
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys').first()).n, 0);
});

test('a wrong number makes the challenge again: the assertion made for the old one is refused with the right number', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env);
  const o = await browser(env, '/passkey/options', { id: b.id, one: b.one });
  const cred = await authn.get(o.json.publicKey.challenge);
  const wrong = b.number === '000000' ? '111111' : '000000';
  assert.equal((await browser(env, '/passkey/finish', { id: b.id, one: b.one, number: wrong, credential: cred }, { keep: true })).json.error, 'number_wrong');
  assert.equal((await browser(env, '/passkey/finish', { id: b.id, one: b.one, number: b.number, credential: cred }, { keep: true })).json.error, 'passkey_failed');
  const o2 = await browser(env, '/passkey/options', { id: b.id, one: b.one });
  assert.notEqual(o2.json.publicKey.challenge, o.json.publicKey.challenge);
});

// ---------- the review of the server commit (2026-12-15): each attack kept as a regression test ----------

const NN = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
const noRoom = (env, id) => env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 20, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = 20, first_at = excluded.first_at").bind(`nc:${id}`, Date.now()).run();

test('I-1: deactivating then reactivating a member does not bring their old passkeys back', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, pub);
  assert.equal((await api(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: false } })).status, 200);
  assert.equal((await api(env, 'PATCH', `/v1/team/${pub.id}`, { token: owner.token, body: { active: true } })).status, 200);
  assert.equal(await active(env, pub.id), 0, 'a reactivated account starts with no passkeys');
  const b = await loginBegin(env);
  assert.equal((await approve(env, b, a.authn)).json.error, 'passkey_failed');
});

test('I-2: the approving page can say who is asking, and warns; the server vouches for the place, the app-chosen name is secondary', async () => {
  const { askerOf } = await import('../../cms-worker/src/passkey-routes.js');
  const who = askerOf({ cf: { country: 'TZ', city: 'Dar es Salaam' }, headers: new Headers({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64) AppleWebKit/537.36 Chrome/120 Safari/537.36' }) });
  assert.deepEqual(who, { place: 'Dar es Salaam, TZ', browser: 'Chrome on Windows' });
  assert.equal(askerOf({ cf: { city: '<script>x</script>', country: 'T<Z' }, headers: new Headers() }).place, 'scriptxscript, TZ');
  assert.deepEqual(askerOf({ headers: new Headers() }), { place: '', browser: '' });
  const { env } = await setup();
  const r = await api(env, 'POST', '/v1/auth/passkey/begin', { body: { deviceId: DEVICE_ID, deviceName: 'Front desk' }, headers: { 'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) Firefox/121.0' } });
  assert.equal(r.json.from.browser, 'Firefox on Linux');
  assert.equal(r.json.label, 'Front desk');
  const o = await browser(env, '/passkey/options', split(r.json.url));
  assert.equal(o.json.from.browser, 'Firefox on Linux');
  assert.equal(o.json.label, 'Front desk');
  assert.equal(typeof o.json.from.at, 'number');
  assert.match(PAGE_HTML('login'), /Only approve if you started this sign-in yourself on your own computer\. If someone sent you this link, close the page\./);
  assert.match(PAGE_HTML('register'), /Only continue if you started this yourself in the Mayobe Bros Admin app\. If someone sent you this link, close the page\./);
  // what the server sends is shown as text, never as markup
  assert.ok(/askerEl\.textContent/.test(PAGE_JS) && /deviceEl\.textContent/.test(PAGE_JS) && !/innerHTML|insertAdjacentHTML|document\.write/.test(PAGE_JS));
});

test('I-4: the BE flag is permanent: a sign-in with another BE is refused and the stored flags are not overwritten; BS may change', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub, { flags: 0x45 | 0x08 | 0x10 }); // eligible and backed up
  const stored = async () => ({ ...(await env.DB.prepare('SELECT eligible, backed_up FROM passkeys WHERE user_id = ?').bind(pub.id).first()) });
  assert.deepEqual(await stored(), { eligible: 1, backed_up: 1 });
  const ask = async (flags) => approve(env, await loginBegin(env), authn, { over: { flags } });
  assert.equal((await ask(0x05)).json.error, 'passkey_failed', 'BE 1 -> 0');
  assert.deepEqual(await stored(), { eligible: 1, backed_up: 1 });
  assert.equal((await ask(0x05 | 0x10)).json.error, 'passkey_failed', 'BS without BE is impossible');
  assert.equal((await ask(0x05 | 0x08)).status, 200, 'BS 1 -> 0 is allowed and stored');
  assert.deepEqual(await stored(), { eligible: 1, backed_up: 0 });
  assert.equal((await ask(0x05 | 0x08 | 0x10)).status, 200);
  assert.deepEqual(await stored(), { eligible: 1, backed_up: 1 });
  // a credential that was never eligible cannot become so
  const two = await addPasskey(env, pub, { name: 'Key', flags: 0x45 });
  const row = () => env.DB.prepare('SELECT eligible FROM passkeys WHERE credential_id = ?').bind(two.authn.credId).first();
  assert.equal((await row()).eligible, 0);
  assert.equal((await approve(env, await loginBegin(env), two.authn, { over: { flags: 0x05 | 0x08 } })).json.error, 'passkey_failed');
  assert.equal((await row()).eligible, 0);
});

test('I-5: the notice goes out before the change; a notice that cannot go leaves everything as it was (adding, removing, the owner removing)', async () => {
  const { env, owner, pub } = await setup();
  // adding: the room is there at the start and gone at the end
  await stepUp(env, pub);
  const b = (await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'Late' } })).json;
  const { id, one } = split(b.url);
  const o = await browser(env, '/passkey/options', { id, one });
  const a = await newAuthn();
  await noRoom(env, pub.id);
  const full = await browser(env, '/passkey/finish', { id, one, number: b.number, credential: await a.create(o.json.publicKey.challenge) }, { keep: true });
  assert.deepEqual([full.status, full.json.error], [503, 'notice_unavailable']);
  assert.equal(await active(env, pub.id), 0, 'no passkey without the notice');
  await env.DB.prepare('DELETE FROM login_fails WHERE key = ?').bind(`nc:${pub.id}`).run();
  // the mail itself fails
  env.MAILBOX.failWith = 'E_UNKNOWN';
  const down = await browser(env, '/passkey/finish', { id, one, number: b.number, credential: await a.create(o.json.publicKey.challenge) }, { keep: true });
  assert.deepEqual([down.status, down.json.error], [503, 'notice_unavailable']);
  assert.equal(await active(env, pub.id), 0);
  env.MAILBOX.failWith = null;
  const sent = env.MAILBOX.sent.length;
  const done = await browser(env, '/passkey/finish', { id, one, number: b.number, credential: await a.create(o.json.publicKey.challenge) }, { keep: true });
  assert.equal(done.status, 200, JSON.stringify(done.json));
  assert.ok(env.MAILBOX.sent.slice(sent).some((m) => m.to === 'pub@example.com'), 'the person was told');
  assert.equal(await active(env, pub.id), 1);
  // removing
  const only = (await env.DB.prepare('SELECT id FROM passkeys WHERE user_id = ?').bind(pub.id).first()).id;
  await stepUp(env, pub);
  env.MAILBOX.failWith = 'E_UNKNOWN';
  const rm = await api(env, 'DELETE', `/v1/me/passkeys/${only}`, { token: pub.token });
  assert.deepEqual([rm.status, rm.json.error], [503, 'notice_unavailable']);
  assert.equal(await active(env, pub.id), 1, 'the passkey is still there');
  // the owner removing a member's
  const rm2 = await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/${only}`, { token: owner.token });
  assert.deepEqual([rm2.status, rm2.json.error], [503, 'notice_unavailable']);
  assert.equal(await active(env, pub.id), 1);
  env.MAILBOX.failWith = null;
  assert.equal((await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/${only}`, { token: owner.token })).status, 204);
  assert.equal(await active(env, pub.id), 0);
});

test('M-1: a public suffix is not an RP ID', () => {
  const c = (rp, origin) => passkeyConfig({ PASSKEY_RP_ID: rp, PASSKEY_ORIGIN: origin });
  for (const [rp, origin] of [['workers.dev', 'https://x.workers.dev'], ['pages.dev', 'https://a.pages.dev'], ['co.uk', 'https://admin.co.uk'], ['co.tz', 'https://admin.co.tz']]) {
    assert.deepEqual(c(rp, origin), { error: 'misconfigured' }, rp);
  }
  assert.deepEqual(c('admin.example.com', 'https://admin.example.com'), { rpId: 'admin.example.com', origin: 'https://admin.example.com' });
});

test('M-2: passkeys made for another RP ID are listed as needing to be added again, do not count toward the limit, and cannot sign in', async () => {
  const { env, owner, pub } = await setup();
  const old = [];
  for (let i = 0; i < 5; i++) old.push(await addPasskey(env, pub, { name: `Old ${i}` }));
  env.PASSKEY_RP_ID = 'example.com'; // the parent: the page's origin is still a subdomain of it
  const l = await api(env, 'GET', '/v1/me/passkeys', { token: pub.token });
  assert.deepEqual(l.json.passkeys.map((p) => p.needsAdding), [true, true, true, true, true]);
  await stepUp(env, pub);
  assert.equal((await api(env, 'POST', '/v1/me/passkeys/begin', { token: pub.token, body: { key: KEY, name: 'New' } })).status, 200, 'five stale ones do not fill the limit');
  const b = await loginBegin(env);
  // even an authenticator that now signs for the new RP ID is refused: the credential belongs to the old one
  assert.equal((await approve(env, b, old[0].authn, { over: { rpId: 'example.com' } })).json.error, 'passkey_failed');
  // the owner can remove a stale one, as the README says
  const t = await api(env, 'GET', `/v1/team/${pub.id}/passkeys`, { token: owner.token });
  assert.equal(t.json.passkeys[0].needsAdding, true);
  assert.equal((await api(env, 'DELETE', `/v1/team/${pub.id}/passkeys/${t.json.passkeys[0].id}`, { token: owner.token })).status, 204);
});

test('M-3: a sign-in must send the user handle back', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  for (const userHandle of [null, '']) assert.equal((await approve(env, await loginBegin(env), authn, { over: { userHandle } })).json.error, 'passkey_failed');
  assert.equal((await approve(env, await loginBegin(env), authn)).status, 200);
});

test('M-8: a high-S signature is the same signature as its low-S twin', async () => {
  const a = await newAuthn();
  const stored = (await reg(a, CH)).publicKey;
  const cred = await a.get(CH);
  const raw = derToRaw(unb64url(cred.response.signature));
  let s = 0n;
  for (let i = 32; i < 64; i++) s = (s << 8n) | BigInt(raw[i]);
  const twin = Uint8Array.from(raw);
  for (let i = 63, v = NN - s; i >= 32; i--, v >>= 8n) twin[i] = Number(v & 0xffn);
  const swapped = { ...cred, response: { ...cred.response, signature: b64url(rawToDer(twin)) } };
  await asrt(cred, CH, stored);
  await asrt(swapped, CH, stored);
});

test('M-7: a reload is told to start again in the app, not left blank', () => {
  assert.match(PAGE_JS, /start again in the app/i);
  assert.ok(/replaceState/.test(PAGE_JS), 'the one-time value is taken out of the address bar');
  // the page shows the number form after the passkey is accepted (adding and signing in alike), who is asking, and asks again after a wrong number
  assert.match(PAGE_JS, /form\.hidden = false;\s*say\('Passkey accepted\./);
  assert.match(PAGE_JS, /deviceEl\.hidden = false/);
  assert.match(PAGE_JS, /askerEl\.hidden = false/);
  assert.match(PAGE_JS, /loadOptions\(true\)/);
});

// ---------- review round 3 ----------

// A DB whose statement `INSERT INTO sessions ...` (or any other matched by `re`) first runs `hook()`: what lands between the
// route's earlier reads and the write that issues the session.
function interleave(env, re, hook) {
  const real = env.DB;
  env.DB = new Proxy(real, {
    get(t, k) {
      if (k === 'prepare') return (sql) => { if (re.test(sql) && hook) { const h = hook; hook = null; h(); } return t.prepare(sql); };
      const v = t[k];
      return typeof v === 'function' ? v.bind(t) : v;
    },
  });
}

test('N-1: the owner\'s break-glass reset (owner-invite --reset) ends the owner\'s passkeys and open pairings', async () => {
  const { env, owner } = await setup();
  const w = await withOpenWork(env, owner, owner); // a passkey, a registration in progress, a sign-in approved but not collected
  for (const st of ownerResetSql({ email: 'owner@example.com', pepper: env.PEPPER }).sql) env.DB.raw.exec(st);
  assert.equal(await active(env, owner.id), 0, 'every passkey of the owner is revoked');
  assert.ok((await env.DB.prepare('SELECT revoked_at FROM passkeys WHERE user_id = ?').bind(owner.id).first()).revoked_at > 0, 'revoked_at is set');
  const open = await env.DB.prepare("SELECT COUNT(*) AS n FROM passkey_pairings WHERE state IN ('wait', 'ready') AND (user_id = ?1 OR approved_credential IN (SELECT id FROM passkeys WHERE user_id = ?1))").bind(owner.id).first();
  assert.equal(open.n, 0, 'no pairing of the owner is left open');
  assert.equal((await loginPoll(env, w.login)).json.status, 'failed', 'the approved sign-in cannot be collected');
  // the reset touches only the active OWNER with that email: a member with the same kind of data is left alone
  const { env: e2, owner: o2, pub: p2 } = await setup();
  await addPasskey(e2, p2);
  for (const st of ownerResetSql({ email: 'owner@example.com', pepper: e2.PEPPER }).sql) e2.DB.raw.exec(st);
  assert.equal(await active(e2, p2.id), 1, 'a member\'s passkey is not the owner\'s reset\'s business');
  assert.ok(o2.id);
});

test('N-1: the other owner commands are not recoveries: unlock keeps passkeys; the first-run commands only reach an account with no password yet', async () => {
  const { env, owner } = await setup();
  await addPasskey(env, owner);
  for (const st of ownerUnlockSql({ email: 'owner@example.com' }).sql) env.DB.raw.exec(st);
  assert.equal(await active(env, owner.id), 1, 'unlock only clears the lockout');
  // renew-first-run applies to `pw_hash IS NULL` accounts only: this owner has set a password, so nothing happens to it
  const r = await ownerRenewFirstRunSql({ email: 'owner@example.com', pepper: env.PEPPER, password: 'a-made-up-initial-1', derive: async () => 'k'.repeat(43) });
  for (const st of r.sql) env.DB.raw.exec(st);
  assert.equal(await active(env, owner.id), 1);
  assert.ok(r.sql.every((q) => !/passkey/i.test(q)) && r.sql.some((q) => /pw_hash IS NULL/.test(q)));
});

test('N-7: a revoked passkey, a dead pairing or a deactivated person between the read and the session issue no session', async () => {
  for (const hook of [
    (env, pub, row) => env.DB.raw.exec('UPDATE passkeys SET revoked_at = 1 WHERE user_id = ' + pub.id),
    (env, pub, row) => env.DB.raw.exec("UPDATE passkey_pairings SET state = 'dead' WHERE id = '" + row.id + "'"),
    (env, pub) => env.DB.raw.exec('UPDATE users SET active = 0 WHERE id = ' + pub.id),
  ]) {
    const { env, pub } = await setup();
    const { authn } = await addPasskey(env, pub);
    const b = await loginBegin(env);
    assert.equal((await approve(env, b, authn)).status, 200);
    const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n;
    const row = await rowOf(env, b.id);
    interleave(env, /^INSERT INTO sessions/, () => hook(env, pub, row));
    const out = await loginPoll(env, b);
    assert.notEqual(out.json.status, 'signed_in', JSON.stringify(out.json));
    assert.equal(out.json.token, undefined, 'no token');
    assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n, before, 'no session row');
  }
});

test('N-7: the same holds after the new-device email OTP', async () => {
  const { env, pub } = await setup();
  const { authn } = await addPasskey(env, pub);
  const b = await loginBegin(env, NEW_DEVICE);
  assert.equal((await approve(env, b, authn)).status, 200);
  const p = await loginPoll(env, b);
  assert.equal(p.json.status, 'device_otp', JSON.stringify(p.json));
  await ageMail(env);
  const sent = await api(env, 'POST', '/v1/auth/passkey/device-otp', { body: { challenge: p.json.challenge, deviceId: NEW_DEVICE, deviceName: 'Test computer' } });
  assert.equal(sent.status, 401, JSON.stringify(sent.json));
  const mail = [...env.MAILBOX.sent].reverse().find((m) => m.to === pub.email && /one-time password/i.test(m.subject + m.text));
  const code = /^ *([23456789A-HJKMNP-Z]{3}) ([23456789A-HJKMNP-Z]{2}) *$/m.exec(mail.text).slice(1).join('');
  const before = (await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n;
  interleave(env, /^INSERT INTO sessions/, () => env.DB.raw.exec('UPDATE passkeys SET revoked_at = 1 WHERE user_id = ' + pub.id));
  const done = await api(env, 'POST', '/v1/auth/passkey/device-otp', { body: { challenge: p.json.challenge, deviceId: NEW_DEVICE, deviceName: 'Test computer', emailOtp: code } });
  assert.equal(done.json.token, undefined, JSON.stringify(done.json));
  assert.equal((await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?').bind(pub.id).first()).n, before);
});

test('N-3: a notice is all or nothing: with room for the person\'s copy only, nothing is sent and nothing changes', async () => {
  const { env, owner, pub } = await setup();
  const a = await addPasskey(env, pub);
  const id = (await env.DB.prepare('SELECT id FROM passkeys WHERE user_id = ?').bind(pub.id).first()).id;
  const setN = (n) => env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, ?, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = excluded.n, first_at = excluded.first_at").bind(`nc:${pub.id}`, n, Date.now()).run();
  await setN(19); // room for one copy, not two
  await stepUp(env, pub);
  const sent = env.MAILBOX.sent.length;
  const rm = await api(env, 'DELETE', `/v1/me/passkeys/${id}`, { token: pub.token });
  assert.deepEqual([rm.status, rm.json.error], [503, 'notice_unavailable']);
  assert.equal(await active(env, pub.id), 1, 'the passkey is still there');
  assert.equal(env.MAILBOX.sent.length, sent, 'no half-sent notice');
  await setN(18); // room for both
  await stepUp(env, pub);
  assert.equal((await api(env, 'DELETE', `/v1/me/passkeys/${id}`, { token: pub.token })).status, 204);
  const to = env.MAILBOX.sent.slice(sent).map((m) => m.to);
  assert.ok(to.includes('pub@example.com') && to.includes('owner@example.com'), 'the person and the owner were both told');
  assert.ok(owner.id && a.authn);
});

test('N-3: when the write loses a race after the notice went out, the row is audited notice_without_change and the answer is the plain not found', async () => {
  const { env, pub } = await setup();
  await addPasskey(env, pub);
  const id = (await env.DB.prepare('SELECT id FROM passkeys WHERE user_id = ?').bind(pub.id).first()).id;
  await stepUp(env, pub);
  interleave(env, /^UPDATE passkeys SET revoked_at = \? WHERE id = \? AND user_id = \? AND revoked_at IS NULL RETURNING id/, () => env.DB.raw.exec('UPDATE passkeys SET revoked_at = 1 WHERE user_id = ' + pub.id));
  const rm = await api(env, 'DELETE', `/v1/me/passkeys/${id}`, { token: pub.token });
  assert.equal(rm.status, 404);
  const rows = await audits(env, 'passkey.notice_without_change');
  assert.equal(rows.length, 1);
  assert.deepEqual(JSON.parse(rows[0].detail_json).kind, 'passkey_removed');
});

test('N-4: the approve page puts what the server saw first and says the name and the browser are given by the requester and not checked', () => {
  assert.ok(PAGE_HTML('login').indexOf('id="asker"') < PAGE_HTML('login').indexOf('id="device"'), 'the server-seen line comes first');
  assert.match(PAGE_JS, /given by whoever started this\. They are not checked\./);
  assert.match(PAGE_JS, /Our server saw this request/);
  for (const t of [PAGE_JS, PAGE_HTML('login'), PAGE_HTML('register')]) assert.ok(!/\bPlease\b/.test(t) && !/[A-Za-z]!(?!=)/.test(t.replace(/!==|!=|<!DOCTYPE|<!--/g, '')), 'no Please, no exclamation mark');
});

test('N-3: the after-the-fact notice of a counter rollback is also all or nothing for a member (person and owner), and the passkey still ends', async () => {
  const { env, pub } = await setup();
  const z = await addPasskey(env, pub, { name: 'Counting' });
  const ok = await loginBegin(env);
  assert.equal((await approve(env, ok, z.authn, { counter: 7 })).status, 200);
  await env.DB.prepare("INSERT INTO login_fails (key, n, first_at, until, locks) VALUES (?, 19, ?, NULL, 0) ON CONFLICT(key) DO UPDATE SET n = 19, first_at = excluded.first_at").bind(`nc:${pub.id}`, Date.now()).run();
  const sent = env.MAILBOX.sent.length;
  const bad = await loginBegin(env);
  assert.equal((await approve(env, bad, z.authn, { counter: 3 })).status, 400);
  assert.equal((await env.DB.prepare('SELECT suspect FROM passkeys WHERE id = ?').bind(z.passkey.id).first()).suspect, 1, 'the passkey ended');
  assert.equal(env.MAILBOX.sent.length, sent, 'no half-sent notice');
  assert.ok((await audits(env, 'passkey.notice_skipped')).length >= 1, 'the skip is audited');
});
