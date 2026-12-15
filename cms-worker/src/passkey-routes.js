// Passkeys: the routes (Part P, design 2026-12-15). The verifier is passkey.js; the page the browser shows is passkey-page.js.
//
// Why a browser page: the desktop app loads from file://, which has no origin a relying party can use, so every WebAuthn ceremony runs
// in a browser on the CMS's own https address (this Worker serves the page). The app only STARTS a ceremony (a "pairing") and waits
// for it (the device-authorization pattern, RFC 10027 for the cross-device parts):
//
//   sign in    app: POST /v1/auth/passkey/begin -> {id, url, poll, number}; the app shows the QR of `url` and the 6-digit `number`;
//              the browser (a phone, or this computer) opens `url`, asks for the passkey, and the person TYPES the number on the
//              page; app: POST /v1/auth/passkey/poll {id, poll} until it answers a session (or the new-device email OTP step).
//   add one    app (signed in, password + a fresh authenticator OTP): POST /v1/me/passkeys/begin -> {id, url, poll, number, label}; the
//              browser page creates the passkey and the person TYPES the number shown in the app (the same number matching as a
//              sign-in); app: GET /v1/me/passkeys/poll.
//
// The link carries a one-time value in its #fragment (never sent to a server by the browser), the poll secret stays in the app, the
// number is never in a link, a QR or the page. All three are stored only as HMAC(PEPPER, ...). A pairing lives 2 minutes, is single
// use, and gives up after 5 wrong tries. Passkeys are OFF (404 passkeys_off) until PASSKEY_RP_ID and PASSKEY_ORIGIN are set.
import { json, error, readJson, noContent } from './http.js';
import { hmacHex, safeEqual, randomToken, sha256Hex } from './crypto.js';
import { requireSession } from './session.js';
import { checkCurrent, finish, deviceOf } from './login.js';
import { reserve, refundAll, fail, lockedAnswer, requestNet, throttle } from './lockout.js';
import { openChallenge, openRow, issueEmail, takeTry, codeMatches, claim, isDeviceId, isChallengeId } from './challenge.js';
import { deviceNeedsEmail } from './devices.js';
import { audit } from './audit.js';
import { tidy, HIDDEN } from './profile.js';
import { member, target } from './team.js';
import { needNoticeRoom, notify, notifyFirst } from './passkey-guard.js';
import {
  verifyRegistration, verifyAssertion, counterVerdict, passkeyConfig, unb64url, b64url, PasskeyError,
} from './passkey.js';
import { PAGE_HTML, PAGE_JS, PAGE_CSS, PAGE_HEADERS, ASSET_HEADERS } from './passkey-page.js';

const SMALL = 4 * 1024;
const FINISH_MAX = 16 * 1024;
export const LIFE_MS = 2 * 60 * 1000;
export const MAX_TRIES = 5;
export const MAX_PASSKEYS = 5;
const OPTIONS_MAX = 10; // how many times one page may ask for its options
const ONCE_MS = 2 * 60 * 1000; // the step-up proof for one action (the same life as account.js)
const NO_HASH = '0'.repeat(64);
const ID_RE = /^[A-Za-z0-9_-]{22}$/;
const POLL_RE = /^[A-Za-z0-9_-]{43}$/;
const ONE_RE = /^[A-Za-z0-9_-]{22}$/;
const NUMBER_RE = /^[0-9]{6}$/;

// ---------- configuration and small helpers ----------

// { rpId, origin }, or THROWS 404 passkeys_off (a variable is empty) or 503 passkeys_misconfigured (they disagree).
export function needConfig(env) {
  const c = passkeyConfig(env);
  if (c === null) throw error(404, 'passkeys_off');
  if (c.error) throw error(503, 'passkeys_misconfigured');
  return c;
}

const rateError = (wait) => new Response(JSON.stringify({ error: 'rate_limited', retryAfter: wait }), {
  status: 429,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'retry-after': String(wait) },
});

// One counter per bucket and network (or person). THROWS 429 rate_limited.
async function rate(env, key, max, windowMs) {
  const r = await throttle(env, key, max, windowMs, Date.now());
  if (!r.ok) throw rateError(r.wait);
}
const rateNet = (env, request, bucket, max, windowMs) => rate(env, `pk:${bucket}:${requestNet(request)}`, max, windowMs);

const pairingHash = {
  link: (env, one) => hmacHex(env.PEPPER, `pkl:${one}`),
  poll: (env, poll) => hmacHex(env.PEPPER, `pkp:${poll}`),
  number: (env, id, number) => hmacHex(env.PEPPER, `pkn:${id}:${number}`),
  net: (env, request) => hmacHex(env.PEPPER, `pknet:${requestNet(request)}`),
};

function randomNumber() {
  for (;;) {
    const n = new Uint32Array(1);
    crypto.getRandomValues(n);
    if (n[0] < 4294000000) return String(n[0] % 1000000).padStart(6, '0'); // 4294 * 10^6: no modulo bias
  }
}

const dayOf = (now) => new Date(now).toISOString().slice(0, 10);

// ---------- pairings ----------

// Who is asking, as the SERVER saw it: country and city from Cloudflare (request.cf) and a coarse browser and system kind. Shown on the
// approving page. Never the address, never the full User-Agent.
export function askerOf(request) {
  const cf = request.cf || {};
  const clean = (v, max) => (typeof v === 'string' ? v.replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, max) : '');
  const place = [clean(cf.city, 40), clean(cf.country, 2)].filter(Boolean).join(', ');
  const ua = request.headers.get('user-agent') || '';
  const system = /Windows/i.test(ua) ? 'Windows' : /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iOS/i.test(ua) ? 'iOS' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /Linux|X11/i.test(ua) ? 'Linux' : '';
  const app = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : '';
  return { place, browser: [app, system].filter(Boolean).join(' on ') };
}

async function newPairing(env, request, { kind, userId = null, label = '', deviceHash = null, withNumber = false }) {
  const who = askerOf(request);
  const now = Date.now();
  const id = randomToken(16);
  const one = randomToken(16);
  const poll = randomToken(32);
  const number = withNumber ? randomNumber() : null;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM passkey_pairings WHERE expires_at < ?').bind(now - 24 * 3600e3),
    // one registration in progress per person: an earlier one ends
    ...(kind === 'register' ? [env.DB.prepare("UPDATE passkey_pairings SET state = 'dead' WHERE user_id = ? AND kind = 'register' AND state IN ('wait', 'ready')").bind(userId)] : []),
    env.DB.prepare(
      `INSERT INTO passkey_pairings (id, kind, user_id, link_hash, poll_hash, number_hash, challenge, state, tries, opts, device_label, device_hash, expires_at, created_at, net_hash, place, browser)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'wait', 0, 0, ?, ?, ?, ?, ?, ?, ?)`,
    ).bind(
      id, kind, userId, await pairingHash.link(env, one), await pairingHash.poll(env, poll),
      number == null ? null : await pairingHash.number(env, id, number), randomToken(32), label, deviceHash, now + LIFE_MS, now, await pairingHash.net(env, request), who.place, who.browser,
    ),
  ]);
  return { id, one, poll, number, from: { place: who.place, browser: who.browser, at: now } };
}

const pageUrl = (cfg, kind, id, one) => `${cfg.origin}/passkey/${kind === 'register' ? 'r' : 'l'}#${id}.${one}`;

// The pairing `id` when `poll` is its poll secret (the hash is always computed, so a wrong id and a wrong secret take the same work); else null.
async function pairingForPoll(env, id, poll) {
  const ok = ID_RE.test(String(id)) && POLL_RE.test(String(poll));
  const row = ok ? await env.DB.prepare('SELECT * FROM passkey_pairings WHERE id = ?').bind(id).first() : null;
  const given = await pairingHash.poll(env, ok ? poll : 'x');
  return row && safeEqual(given, row.poll_hash) ? row : null;
}

// The waiting pairing for the page's link (id + one-time value), or null: unknown, wrong value, not waiting or past its 2 minutes.
async function pairingForLink(env, id, one, now) {
  const ok = ID_RE.test(String(id)) && ONE_RE.test(String(one));
  const row = ok ? await env.DB.prepare('SELECT * FROM passkey_pairings WHERE id = ?').bind(id).first() : null;
  const given = await pairingHash.link(env, ok ? one : 'x');
  if (!row || !safeEqual(given, row.link_hash) || row.state !== 'wait' || row.expires_at <= now) return null;
  return row;
}

const fromOf = (row) => ({ place: row.place || '', browser: row.browser || '', at: row.created_at });

const statusOf = (row, now) => (row.expires_at <= now && row.state === 'wait' ? 'expired' : row.state === 'dead' ? 'failed' : row.state);

// ---------- passkey rows ----------

const publicOf = (p, rpId) => ({
  id: p.id, name: p.name, createdAt: p.created_at, lastUsedAt: p.last_used_at ?? null,
  synced: p.backed_up === 1, // BS: the authenticator says it is backed up, so it is on more than one device
  // made for another relying party (the RP ID was changed): it cannot sign in any more; remove it and add it again
  needsAdding: rpId !== undefined && p.rp_id !== rpId,
});
const listOf = async (env, userId, rpId) => (await env.DB.prepare(
  'SELECT id, name, created_at, last_used_at, backed_up, rp_id FROM passkeys WHERE user_id = ? AND revoked_at IS NULL ORDER BY created_at, id',
).bind(userId).all()).results.map((p) => publicOf(p, rpId));
// how many count toward the limit: only those of the current relying party
const activeCount = async (env, userId, rpId) => (await env.DB.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE user_id = ? AND revoked_at IS NULL AND rp_id = ?').bind(userId, rpId).first()).n;

async function handleOf(env, userId) {
  await env.DB.prepare('INSERT OR IGNORE INTO passkey_users (user_id, handle) VALUES (?, ?)').bind(userId, randomToken(32)).run();
  return (await env.DB.prepare('SELECT handle FROM passkey_users WHERE user_id = ?').bind(userId).first()).handle;
}

const cleanName = (raw) => {
  if (typeof raw !== 'string') return null;
  const t = tidy(raw);
  if (!t || [...t].length > 40 || HIDDEN.test(t)) return null;
  return t;
};

// ---------- the answers of the browser page ----------

export const html = (kind) => new Response(PAGE_HTML(kind), { status: 200, headers: PAGE_HEADERS });
export const asset = (text, type) => new Response(text, { status: 200, headers: { ...ASSET_HEADERS, 'content-type': type } });
const failure = () => error(400, 'passkey_failed'); // ONE answer for every refusal of the page's finish (unknown, revoked, wrong, off)

// GET /passkey/r, /passkey/l and the page's own script and style. 404 passkeys_off while passkeys are off.
export async function pageRoute(request, m, env) {
  needConfig(env);
  if (m[1] === 'r') return html('register');
  if (m[1] === 'l') return html('login');
  return error(404, 'not_found');
}
export async function assetRoute(request, m, env) {
  needConfig(env);
  return m[1] === 'js' ? asset(PAGE_JS, 'text/javascript; charset=utf-8') : asset(PAGE_CSS, 'text/css; charset=utf-8');
}

// Same-origin only: the browser's Origin header must be exactly the configured origin (and, when the browser sends it, Sec-Fetch-Site
// must not say cross-site). THROWS 403 bad_origin.
function sameOrigin(request, cfg) {
  const site = request.headers.get('sec-fetch-site');
  if (request.headers.get('origin') !== cfg.origin || (site && site !== 'same-origin')) throw error(403, 'bad_origin');
}

const dummy = { key: null };
// A valid public key nobody holds, made once: an unknown or revoked passkey is verified against it, so the answer takes the same work.
async function dummyKey() {
  if (!dummy.key) {
    const k = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
    dummy.key = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey)));
  }
  return dummy.key;
}

// POST /passkey/options {id, one} -> {kind, label, from, publicKey}: what navigator.credentials.create() or .get() needs, and who is
// asking (`from`: place and browser as the server saw them, the time; `label`: the computer's or the new passkey's name). Consumes
// nothing but one of 10 asks of this pairing and is limited per network. The link's one-time value is removed from the address bar by
// the page, so a reload shows "start again in the app" (the value is not kept anywhere).
export async function optionsRoute(request, _m, env) {
  const cfg = needConfig(env);
  sameOrigin(request, cfg);
  await rateNet(env, request, 'opts', 60, 10 * 60e3);
  const b = await readJson(request, SMALL);
  const now = Date.now();
  const row = await pairingForLink(env, b.id, b.one, now);
  if (!row) return failure();
  const taken = await env.DB.prepare("UPDATE passkey_pairings SET opts = opts + 1 WHERE id = ? AND state = 'wait' AND opts < ? RETURNING id").bind(row.id, OPTIONS_MAX).first();
  if (!taken) return failure();
  const timeout = Math.max(10000, row.expires_at - now);
  if (row.kind === 'login') {
    return json({ kind: 'login', label: row.device_label, from: fromOf(row), publicKey: { challenge: row.challenge, rpId: cfg.rpId, timeout, userVerification: 'required', allowCredentials: [] } });
  }
  const u = await env.DB.prepare('SELECT id, name, username, email FROM users WHERE id = ? AND active = 1').bind(row.user_id).first();
  if (!u) return failure();
  const exclude = (await env.DB.prepare('SELECT credential_id FROM passkeys WHERE user_id = ? AND revoked_at IS NULL AND rp_id = ?').bind(u.id, cfg.rpId).all()).results
    .map((r) => ({ type: 'public-key', id: r.credential_id }));
  return json({
    kind: 'register',
    label: row.device_label,
    from: fromOf(row),
    publicKey: {
      rp: { id: cfg.rpId, name: 'Mayobe Bros Admin' },
      user: { id: await handleOf(env, u.id), name: u.username || u.name, displayName: u.name },
      challenge: row.challenge,
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
      timeout,
      excludeCredentials: exclude,
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'required' },
      attestation: 'none',
    },
  });
}

// One try of a pairing, taken before anything is compared. Returns the new count, or null when the pairing is not waiting any more.
async function takeTryOf(env, id, now) {
  const r = await env.DB.prepare("UPDATE passkey_pairings SET tries = tries + 1 WHERE id = ? AND state = 'wait' AND tries < ? AND expires_at > ? RETURNING tries")
    .bind(id, MAX_TRIES, now).first();
  return r ? r.tries : null;
}
const endIfSpent = (env, id) => env.DB.prepare("UPDATE passkey_pairings SET state = 'dead' WHERE id = ? AND state = 'wait' AND tries >= ?").bind(id, MAX_TRIES).run();

const bytesOf = (v, max) => unb64url(v, max);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);

// POST /passkey/finish {id, one, number?, credential} -> {ok: true}, or 400 number_wrong {left}, or 400 passkey_failed (every other
// refusal looks the same). Every call that gets past the link counts one try; the 5th ends the pairing.
export async function finishRoute(request, _m, env, ctx) {
  const cfg = needConfig(env);
  sameOrigin(request, cfg);
  await rateNet(env, request, 'fin', 30, 10 * 60e3);
  const b = await readJson(request, FINISH_MAX);
  const now = Date.now();
  const row = await pairingForLink(env, b.id, b.one, now);
  if (!row) return failure();
  const tries = await takeTryOf(env, row.id, now);
  if (tries == null) return failure();
  try {
    return row.kind === 'login' ? await finishLogin(env, ctx, cfg, row, b, tries, now) : await finishRegister(env, ctx, cfg, row, b, tries, now);
  } catch (e) {
    if (e instanceof Response) throw e;
    if (!(e instanceof PasskeyError) && !(e instanceof TypeError) && !(e instanceof RangeError)) throw e;
    return failure();
  } finally {
    await endIfSpent(env, row.id);
  }
}

async function finishLogin(env, ctx, cfg, row, b, tries, now) {
  const wrong = await numberRefusal(env, row, b, tries);
  const cred = isObj(b.credential) && isObj(b.credential.response) ? b.credential : null;
  if (wrong) return wrong;
  if (!cred || typeof cred.id !== 'string' || cred.id.length > 700) throw new PasskeyError('shape');
  const r = cred.response;
  const stored = await env.DB.prepare(
    `SELECT p.*, u.active AS u_active, u.email AS u_email, u.id AS u_id FROM passkeys p JOIN users u ON u.id = p.user_id
     WHERE p.credential_id = ? AND p.revoked_at IS NULL`,
  ).bind(cred.id).first();
  const parts = {
    clientDataJSON: bytesOf(r.clientDataJSON, 4096),
    authenticatorData: bytesOf(r.authenticatorData, 4096),
    signature: bytesOf(r.signature, 128),
  };
  const expect = { challenge: row.challenge, origin: cfg.origin, rpId: cfg.rpId };
  if (!stored || stored.u_active !== 1) {
    await verifyAssertion(parts, expect, await dummyKey()).catch(() => {}); // the same work for an unknown or revoked passkey
    throw new PasskeyError('unknown');
  }
  // The sign-in names nobody, so the authenticator must send back the user handle (L3 7.2 step 6) and it must be this person's.
  if (typeof r.userHandle !== 'string' || r.userHandle === '') throw new PasskeyError('handle');
  const h = await env.DB.prepare('SELECT handle FROM passkey_users WHERE user_id = ?').bind(stored.user_id).first();
  if (!h || !safeEqual(r.userHandle, h.handle)) throw new PasskeyError('handle');
  if (stored.rp_id !== cfg.rpId) throw new PasskeyError('rp_id');
  const res = await verifyAssertion(parts, { ...expect, eligible: stored.eligible === 1 }, stored.public_key);
  if (counterVerdict(stored.counter, res.counter) === 'suspect') {
    await env.DB.prepare('UPDATE passkeys SET suspect = 1, revoked_at = ? WHERE id = ? AND revoked_at IS NULL').bind(now, stored.id).run();
    await env.DB.prepare("UPDATE passkey_pairings SET state = 'dead' WHERE id = ?").bind(row.id).run();
    await audit(env, stored.user_id, 'passkey.suspect', target(stored.user_id), { passkey: stored.id });
    await notify(env, ctx, stored.user_id, 'passkey_suspect');
    throw new PasskeyError('counter');
  }
  // the counter is moved only from the value that was read (two replays of one assertion: one wins)
  const moved = await env.DB.prepare(
    'UPDATE passkeys SET counter = ?, backed_up = ?, last_used_at = ? WHERE id = ? AND counter = ? AND revoked_at IS NULL RETURNING id', // BE is never overwritten
  ).bind(res.counter, res.backedUp ? 1 : 0, now, stored.id, stored.counter).first();
  if (!moved) throw new PasskeyError('race');
  const won = await env.DB.prepare(
    "UPDATE passkey_pairings SET state = 'ready', approved_credential = ?, user_id = ? WHERE id = ? AND state = 'wait' AND expires_at > ? RETURNING id",
  ).bind(stored.id, stored.user_id, row.id, now).first();
  if (!won) throw new PasskeyError('race'); // another phone approved this pairing first
  await audit(env, stored.user_id, 'passkey.approved', target(stored.user_id), { passkey: stored.id });
  return json({ ok: true });
}

// The number the app shows, typed on the page: the same for sign-in and for adding a passkey. A wrong, missing or malformed one is a
// counted try (taken before this runs); the 5th ends the pairing.
async function numberRefusal(env, row, b, tries) {
  const given = typeof b.number === 'string' && NUMBER_RE.test(b.number) ? b.number : 'x';
  const ok = safeEqual(await pairingHash.number(env, row.id, given), row.number_hash ?? NO_HASH) && given !== 'x';
  if (ok) return null;
  // the challenge is made again: the assertion that was sent with the wrong number cannot be tried a second time
  await env.DB.prepare("UPDATE passkey_pairings SET challenge = ? WHERE id = ? AND state = 'wait'").bind(randomToken(32), row.id).run();
  return json({ error: 'number_wrong', left: Math.max(0, MAX_TRIES - tries) }, 400);
}

async function finishRegister(env, _ctx, cfg, row, b, tries, now) {
  const wrong = await numberRefusal(env, row, b, tries);
  if (wrong) return wrong;
  const cred = isObj(b.credential) && isObj(b.credential.response) ? b.credential : null;
  if (!cred || typeof cred.id !== 'string') throw new PasskeyError('shape');
  const u = await env.DB.prepare('SELECT id FROM users WHERE id = ? AND active = 1').bind(row.user_id).first();
  if (!u) throw new PasskeyError('user');
  const out = await verifyRegistration(
    { clientDataJSON: bytesOf(cred.response.clientDataJSON, 4096), attestationObject: bytesOf(cred.response.attestationObject, 8192) },
    { challenge: row.challenge, origin: cfg.origin, rpId: cfg.rpId },
  );
  if (cred.id !== out.credentialId) throw new PasskeyError('credential_id');
  // The notice goes out BEFORE the passkey exists: a person who cannot be told never gets a new passkey (fail closed).
  await notifyFirst(env, row.user_id, 'passkey_added');
  const [ins] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO passkeys (user_id, credential_id, public_key, counter, backed_up, eligible, name, created_at, rp_id)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?11
       WHERE EXISTS (SELECT 1 FROM passkey_pairings WHERE id = ?9 AND state = 'wait' AND expires_at > ?8)
         AND (SELECT COUNT(*) FROM passkeys WHERE user_id = ?1 AND revoked_at IS NULL AND rp_id = ?11) < ?10
       RETURNING id`,
    ).bind(row.user_id, out.credentialId, out.publicKey, out.counter, out.backedUp ? 1 : 0, out.backupEligible ? 1 : 0, row.device_label || 'Passkey', now, row.id, MAX_PASSKEYS, cfg.rpId),
    env.DB.prepare(
      "UPDATE passkey_pairings SET state = 'ready', approved_credential = (SELECT id FROM passkeys WHERE credential_id = ?1 AND user_id = ?2) WHERE id = ?3 AND state = 'wait' AND EXISTS (SELECT 1 FROM passkeys WHERE credential_id = ?1 AND user_id = ?2 AND created_at = ?4)",
    ).bind(out.credentialId, row.user_id, row.id, now),
  ]).catch(async (e) => {
    await audit(env, row.user_id, 'passkey.notice_without_change', target(row.user_id), { kind: 'passkey_added' });
    if (/UNIQUE|constraint/i.test(String(e?.message))) throw new PasskeyError('duplicate');
    throw e;
  });
  const created = ins?.results?.[0];
  if (!created) {
    await audit(env, row.user_id, 'passkey.notice_without_change', target(row.user_id), { kind: 'passkey_added' }); // the person was told, nothing was added
    throw new PasskeyError('not_added');
  }
  await audit(env, row.user_id, 'passkey.added', target(row.user_id), { passkey: created.id, synced: out.backedUp });
  return json({ ok: true });
}

// ---------- the app: availability ----------

// GET /v1/auth/passkey/available -> {available}. The one passkey route that answers while passkeys are off (the app shows or hides the
// button from it). Says nothing about any account.
export async function availableRoute(_request, _m, env) {
  const c = passkeyConfig(env);
  return json({ available: Boolean(c && !c.error) });
}

// ---------- the app: sign in ----------

// POST /v1/auth/passkey/begin {deviceId, deviceName?} -> {id, url, poll, number, expiresIn: 120}. No username: the passkey says who.
export async function loginBeginRoute(request, _m, env) {
  const cfg = needConfig(env);
  // Three limits: per network (its own bucket, not the sign-in's), per computer (the device id the app sends), and for everybody in a
  // day, so nobody can fill the table or use up a shared network's room (rows live 24 hours).
  await rateNet(env, request, 'begin', 30, 10 * 60e3);
  await rate(env, 'pk:begin:all', 2000, 86400e3);
  const b = await readJson(request, SMALL);
  const device = deviceOf(b.deviceName);
  if (!isDeviceId(b.deviceId) || device === null) return error(400, 'bad_request');
  const deviceHash = await sha256Hex(b.deviceId);
  await rate(env, `pk:begin:dev:${deviceHash}`, 10, 10 * 60e3);
  const p = await newPairing(env, request, { kind: 'login', label: device, deviceHash, withNumber: true });
  return json({ id: p.id, url: pageUrl(cfg, 'login', p.id, p.one), poll: p.poll, number: p.number, label: device, from: p.from, expiresIn: LIFE_MS / 1000 });
}

// The user a pairing was approved for, with the passkey that did it; null when either is gone.
async function approvedFor(env, row) {
  const p = row.approved_credential == null ? null : await env.DB.prepare('SELECT * FROM passkeys WHERE id = ?').bind(row.approved_credential).first();
  const u = p ? await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(p.user_id).first() : null;
  return p && u ? { p, u } : null;
}


// The conditions a passkey sign-in's session needs AT THE MOMENT it is written (one statement with the insert): the passkey that
// approved is still active and the pairing is still the one that was collected (review N-7).
const issueGuard = (passkeyId, pairingId) => ({
  sql: "EXISTS (SELECT 1 FROM passkeys WHERE id = ? AND revoked_at IS NULL) AND EXISTS (SELECT 1 FROM passkey_pairings WHERE id = ? AND state = 'used')",
  binds: [passkeyId, pairingId],
});

const sessionAnswer = async (res) => {
  if (!res.ok) return res;
  return json({ status: 'signed_in', ...(await res.json()) });
};

// POST /v1/auth/passkey/poll {id, poll} -> {status: 'wait'} | {status: 'expired'} | {status: 'failed'} | {status: 'signed_in', token, me,
// fullUntil} | {status: 'device_otp', challenge} (a computer this person never used here: the email OTP step follows). 400
// passkey_failed for a wrong id or poll secret; 429 locked / rate_limited; 403 account_locked.
export async function loginPollRoute(request, _m, env, ctx) {
  const cfg = needConfig(env); // eslint-disable-line no-unused-vars
  await rateNet(env, request, 'poll', 400, 10 * 60e3);
  const body = await readJson(request, SMALL);
  const row = await pairingForPoll(env, body.id, body.poll);
  if (!row || row.kind !== 'login') return failure();
  const now = Date.now();
  const st = statusOf(row, now);
  if (st === 'wait') return json({ status: 'wait', expiresIn: Math.max(0, Math.ceil((row.expires_at - now) / 1000)) });
  if (st !== 'ready') return json({ status: st === 'expired' ? 'expired' : 'failed' });
  if (row.expires_at + 60e3 <= now) return json({ status: 'expired' }); // a ready pairing is collected within a minute of its end
  const a = await approvedFor(env, row);
  if (!a) return json({ status: 'failed' });
  const { u } = a;
  // DECISION (review I-3): a passkey sign-in is NOT held back by the password backoff of the account, or anybody who knows a team email
  // could lock the person out of the phishing-resistant method by guessing passwords. Still in force: the owner-cleared hard lock
  // below, deactivation, the network's limits, and the pairing's own number and try counters.
  const { wait, slots } = await reserve(env, [requestNet(request)], now);
  if (wait) return lockedAnswer(wait);
  if (u.otp_locked_at != null) {
    await refundAll(env, slots);
    return error(403, 'account_locked'); // checked before the pairing is used, so it is not lost
  }
  const claimed = await env.DB.prepare("UPDATE passkey_pairings SET state = 'used' WHERE id = ? AND state = 'ready' RETURNING id").bind(row.id).first();
  if (!claimed) {
    await refundAll(env, slots);
    return json({ status: 'failed' }); // another poll with the same secret collected it first
  }
  if (a.p.revoked_at != null || u.active !== 1 || u.pw_hash == null) {
    return (await fail(env, slots, now, u.id, 'passkey', undefined, ctx)).res;
  }
  const deviceHash = row.device_hash;
  if (await deviceNeedsEmail(env, u.id, deviceHash, now)) {
    const challenge = await openChallenge(env, u.id, 'login', deviceHash, 'email', now);
    await env.DB.prepare('UPDATE passkey_pairings SET device_challenge = ? WHERE id = ?').bind(challenge, row.id).run();
    await refundAll(env, slots);
    return json({ status: 'device_otp', challenge });
  }
  return sessionAnswer(await finish(env, ctx, u, slots, now, { deviceHash, device: row.device_label, method: 'passkey', emailOk: false, guard: issueGuard(a.p.id, row.id) }));
}

// POST /v1/auth/passkey/device-otp {challenge, deviceId, deviceName?, emailOtp?}: the new-device email OTP after a passkey. Without
// emailOtp the email OTP is sent (or sent again): 401 otp_needed {challenge, stage: 'email', maskedEmail, expiresIn, resendIn},
// 429 otp_wait, 503 mail_unavailable. With it: 200 {status: 'signed_in', token, me, fullUntil}, or 401 email_otp_wrong (counted) /
// email_otp_expired. Only a challenge that a passkey sign-in opened is accepted.
export async function deviceOtpRoute(request, _m, env, ctx) {
  needConfig(env);
  await rateNet(env, request, 'devotp', 30, 10 * 60e3);
  const b = await readJson(request, SMALL);
  const device = deviceOf(b.deviceName);
  if (!isChallengeId(b.challenge) || !isDeviceId(b.deviceId) || device === null || (b.emailOtp !== undefined && typeof b.emailOtp !== 'string')) return error(400, 'bad_request');
  const now = Date.now();
  const deviceHash = await sha256Hex(b.deviceId);
  const row = await env.DB.prepare("SELECT * FROM passkey_pairings WHERE device_challenge = ? AND kind = 'login' AND state = 'used'").bind(b.challenge).first();
  const a = row && row.device_hash === deviceHash ? await approvedFor(env, row) : null;
  if (!a || a.p.revoked_at != null || a.u.active !== 1) return error(401, 'email_otp_expired');
  const { u } = a;
  const { wait, slots } = await reserve(env, [requestNet(request)], now); // see the poll route: not the account's password backoff
  if (wait) return lockedAnswer(wait);
  if (u.otp_locked_at != null) {
    await refundAll(env, slots);
    return error(403, 'account_locked');
  }
  if (b.emailOtp === undefined) {
    await refundAll(env, slots);
    if (!(await openRow(env, b.challenge, u.id, 'login', deviceHash, now))) return error(401, 'email_otp_expired');
    return issueEmail(env, u, b.challenge, 'login', device || row.device_label, now);
  }
  const t = await takeTry(env, b.challenge, u.id, 'login', deviceHash, now);
  if (!t) {
    await refundAll(env, slots);
    return error(401, 'email_otp_expired');
  }
  if (!(await codeMatches(env, t, b.emailOtp))) return (await fail(env, slots, now, u.id, 'email_otp', 'email_otp_wrong', ctx)).res;
  if (!(await claim(env, t, now))) {
    await refundAll(env, slots);
    return error(401, 'email_otp_expired');
  }
  return sessionAnswer(await finish(env, ctx, u, slots, now, { deviceHash, device: device || row.device_label, method: 'passkey+email', emailOk: true, guard: issueGuard(a.p.id, row.id) }));
}

// ---------- the app: my passkeys ----------

// POST /v1/me/passkeys/step-up {otp} -> {until}: a fresh authenticator OTP, for ONE passkey action (adding or removing), used up by it
// and good 2 minutes. The same lockout counters as every step-up. 409 totp_off, 401 totp_wrong / totp_used, 429.
export async function stepUpRoute(request, _m, env, ctx) {
  needConfig(env);
  const { user, session } = await requireSession(env, request);
  await rate(env, `rl:passkeystep:${user.id}`, 30, 10 * 60e3);
  const b = await readJson(request, SMALL);
  if (typeof b.otp !== 'string' || b.otp.length > 32) return error(400, 'bad_request');
  if (user.totp_on !== 1) return error(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const refused = await checkCurrent(env, request, user, { code: true, totp: b.otp }, 'step_up', ctx);
  if (refused) return refused.res;
  const now = Date.now();
  await env.DB.prepare("INSERT INTO step_up_once (session_id, purpose, at) VALUES (?1, 'passkey', ?2) ON CONFLICT(session_id, purpose) DO UPDATE SET at = excluded.at")
    .bind(session.id, now).run();
  await audit(env, user.id, 'account.step_up', target(user.id), { purpose: 'passkey' });
  return json({ until: now + ONCE_MS });
}

async function peekProof(env, user, session) {
  if (user.totp_on !== 1) throw error(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const row = await env.DB.prepare("SELECT at FROM step_up_once WHERE session_id = ? AND purpose = 'passkey'").bind(session.id).first();
  const now = Date.now();
  if (!row || !(row.at > 0) || row.at > now || now - row.at >= ONCE_MS) throw error(403, 'step_up_required');
}
async function takeProof(env, user, session) {
  await peekProof(env, user, session);
  const now = Date.now();
  const got = await env.DB.prepare("DELETE FROM step_up_once WHERE session_id = ? AND purpose = 'passkey' AND at > ? AND at <= ? RETURNING at")
    .bind(session.id, now - ONCE_MS, now).first();
  if (!got) throw error(403, 'step_up_required');
}

// GET /v1/me/passkeys -> {passkeys: [{id, name, createdAt, lastUsedAt, synced}], max}. Never key material.
export async function listRoute(request, _m, env) {
  const cfg = needConfig(env);
  const { user } = await requireSession(env, request);
  return json({ passkeys: await listOf(env, user.id, cfg.rpId), max: MAX_PASSKEYS });
}

// POST /v1/me/passkeys/begin {key, name} -> {id, url, poll, expiresIn}. The password AND a fresh passkey step-up proof; at most 5.
// 422 fields.name, 409 too_many_passkeys, 403 step_up_required, 401 sign_in_failed (counted), 503 notice_unavailable.
export async function registerBeginRoute(request, _m, env, ctx) {
  const cfg = needConfig(env);
  const { user, session } = await requireSession(env, request);
  await rate(env, `rl:passkey:${user.id}`, 10, 3600e3);
  const b = await readJson(request, SMALL);
  if (typeof b.key !== 'string' || typeof b.name !== 'string') return error(400, 'bad_request');
  const name = cleanName(b.name);
  if (!name) return json({ error: 'invalid', fields: { name: 'Name needs 1 to 40 letters or digits.' } }, 422);
  if ((await activeCount(env, user.id, cfg.rpId)) >= MAX_PASSKEYS) return error(409, 'too_many_passkeys');
  await peekProof(env, user, session);
  const refused = await checkCurrent(env, request, user, { key: b.key }, 'passkey_add', ctx);
  if (refused) return refused.res;
  await takeProof(env, user, session);
  await needNoticeRoom(env, user.id);
  const p = await newPairing(env, request, { kind: 'register', userId: user.id, label: name, withNumber: true });
  await audit(env, user.id, 'passkey.begin', target(user.id), {});
  return json({ id: p.id, url: pageUrl(cfg, 'register', p.id, p.one), poll: p.poll, number: p.number, label: name, from: p.from, expiresIn: LIFE_MS / 1000 });
}

// GET /v1/me/passkeys/poll?id=<pairing id> with the header X-Poll (the poll secret) -> {status: 'wait' | 'expired' | 'failed' | 'ready',
// passkey?}. 400 passkey_failed for a wrong id or secret. The secret is never in the address.
export async function registerPollRoute(request, _m, env) {
  needConfig(env);
  const { user } = await requireSession(env, request);
  await rate(env, `rl:passkeypoll:${user.id}`, 400, 10 * 60e3);
  const row = await pairingForPoll(env, new URL(request.url).searchParams.get('id'), request.headers.get('x-poll'));
  if (!row || row.kind !== 'register' || row.user_id !== user.id) return failure();
  const now = Date.now();
  const st = statusOf(row, now);
  if (st === 'wait') return json({ status: 'wait', expiresIn: Math.max(0, Math.ceil((row.expires_at - now) / 1000)) });
  if (st !== 'ready') return json({ status: st === 'expired' ? 'expired' : 'failed' });
  const claimed = await env.DB.prepare("UPDATE passkey_pairings SET state = 'used' WHERE id = ? AND state = 'ready' RETURNING approved_credential").bind(row.id).first();
  if (!claimed) return json({ status: 'failed' });
  const p = await env.DB.prepare('SELECT id, name, created_at, last_used_at, backed_up FROM passkeys WHERE id = ? AND user_id = ?').bind(claimed.approved_credential, user.id).first();
  return json({ status: 'ready', passkey: p ? publicOf(p) : null });
}

// PATCH /v1/me/passkeys/:id {name} -> {passkey}. 404 for another person's or an ended one.
export async function renameRoute(request, m, env) {
  const cfg = needConfig(env);
  const { user, session } = await requireSession(env, request);
  await rate(env, `rl:passkey:${user.id}`, 10, 3600e3);
  const b = await readJson(request, SMALL);
  const name = typeof b.name === 'string' ? cleanName(b.name) : null;
  if (!name) return json({ error: 'invalid', fields: { name: 'Name needs 1 to 40 letters or digits.' } }, 422);
  await takeProof(env, user, session); // a renamed passkey can hide which device it is: the same fresh authenticator OTP as adding or removing
  const row = await env.DB.prepare('UPDATE passkeys SET name = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL RETURNING id, name, created_at, last_used_at, backed_up, rp_id')
    .bind(name, Number(m[1]), user.id).first();
  if (!row) return error(404, 'not_found');
  await audit(env, user.id, 'passkey.renamed', target(user.id), { passkey: row.id });
  return json({ passkey: publicOf(row, cfg.rpId) });
}

// DELETE /v1/me/passkeys/:id -> 204; the "passkey" step-up proof is used up. 403 step_up_required, 404 not_found, 503 notice_unavailable.
export async function removeRoute(request, m, env) {
  needConfig(env);
  const { user, session } = await requireSession(env, request);
  await rate(env, `rl:passkey:${user.id}`, 10, 3600e3);
  const id = Number(m[1]);
  const mine = await env.DB.prepare('SELECT id FROM passkeys WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(id, user.id).first();
  await peekProof(env, user, session);
  if (!mine) return error(404, 'not_found');
  await needNoticeRoom(env, user.id);
  await takeProof(env, user, session);
  await notifyFirst(env, user.id, 'passkey_removed'); // the notice first: 503 notice_unavailable leaves the passkey as it is
  const r = await env.DB.prepare('UPDATE passkeys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL RETURNING id').bind(Date.now(), id, user.id).first();
  if (!r) {
    await audit(env, user.id, 'passkey.notice_without_change', target(user.id), { kind: 'passkey_removed' });
    return error(404, 'not_found');
  }
  await audit(env, user.id, 'passkey.removed', target(user.id), { passkey: id });
  return noContent();
}

// ---------- the owner: a member's passkeys ----------

// GET /v1/team/:id/passkeys (owner only) -> {passkeys}. DELETE /v1/team/:id/passkeys/:pid (owner only) -> 204, audited, the member is told.
export async function teamListRoute(request, m, env) {
  const cfg = needConfig(env);
  await requireSession(env, request, { roles: ['owner'] });
  const u = await member(env, m[1], { allowOwner: true });
  return json({ passkeys: await listOf(env, u.id, cfg.rpId) });
}
export async function teamRemoveRoute(request, m, env) {
  needConfig(env);
  const { user } = await requireSession(env, request, { roles: ['owner'] });
  const u = await member(env, m[1]); // never an owner: the owner's own passkeys go through /v1/me/passkeys (fresh proof, notice)
  const mine = await env.DB.prepare('SELECT id FROM passkeys WHERE id = ? AND user_id = ? AND revoked_at IS NULL').bind(Number(m[2]), u.id).first();
  if (!mine) return error(404, 'not_found');
  await notifyFirst(env, u.id, 'passkey_removed_owner'); // the member is told first; no room, no removal
  const r = await env.DB.prepare('UPDATE passkeys SET revoked_at = ? WHERE id = ? AND user_id = ? AND revoked_at IS NULL RETURNING id').bind(Date.now(), mine.id, u.id).first();
  if (!r) {
    await audit(env, user.id, 'passkey.notice_without_change', target(u.id), { kind: 'passkey_removed_owner' });
    return error(404, 'not_found');
  }
  await audit(env, user.id, 'passkey.removed_by_owner', target(u.id), { passkey: mine.id });
  return noContent();
}

// Housekeeping, from the daily cron: pairings that ended more than a day ago.
export const purgePairings = (env, now) => env.DB.prepare('DELETE FROM passkey_pairings WHERE expires_at < ?').bind(now - 24 * 3600e3).run();
