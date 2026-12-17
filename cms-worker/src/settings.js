// The owner's keys and settings (Settings > Connections, design 2026-12-15, Part K). Every route is OWNER ONLY, enforced here
// (requireSession roles), not by the menu. No route ever returns a value of a secret: the screen gets the name, whether it is set,
// where it comes from, the last 4 characters of a single-line token, who changed it and when.
//
//   GET    /v1/settings/connections             metadata of every managed name (+ the step-up state)
//   POST   /v1/settings/step-up {otp}           the owner's fresh authenticator OTP (the same lockout counters as sign-in); valid 5
//                                               minutes for THIS session; no authenticator on: 409 totp_off
//   PUT    /v1/settings/secrets/:name {value, test?}   change a key (step-up; the new value is tested first)
//   POST   /v1/settings/secrets/:name/test {value?}    test a given value (step-up) or the one in use, saving nothing
//   DELETE /v1/settings/secrets/:name           remove the saved value: the server's own is used again (step-up)
//   POST   /v1/settings/secrets/:name/restore   put the previous value back (step-up)
//   PUT    /v1/settings/plain/:name {value}     change a plain setting (step-up)
//   DELETE /v1/settings/plain/:name             remove it: the server's own is used again (step-up)
//
// Every write is audited (vault.put | vault.delete | vault.restore | vault.plain.put | vault.plain.delete: the name, who, whether it
// was forced; never a value or a hint) and sends the owner an email notice ("A connection key was changed"; the name only).
import { json, error, readJson, readBytes, requireJsonType } from './http.js';
import { requireSession } from './session.js';
import { limit } from './limits.js';
import { checkCurrent } from './login.js';
import { safeEqual } from './crypto.js';
import { resetGoogleTokenCache } from './stats/google.js';
import { audit } from './audit.js';
import { countDaily } from './challenge.js';
import { sendMail, keyNoticeEmail } from './mail.js';
import {
  kindOf, LABELS, MAX_LEN, normalizeSecret, normalizePlain, putSecret, deleteSecret, restoreSecret, putPlain, deletePlain, listConnections,
  getSecret, failHash,
} from './vault.js';
import { testSecret } from './vault-check.js';

export const STEP_UP_MS = 5 * 60 * 1000; // a fresh authenticator OTP is good for this long, in the session that gave it
export const FAIL_MS = 10 * 60 * 1000; // "Save anyway" is offered for a failed test this long
// "Save anyway" exists only when the service could not be reached (a lost connection, a timeout, an answer that is not one) or
// said it is busy (its own rate limit). A definite refusal (a refused key, token or sender, a missing permission) is final: a key
// the provider refuses must not be saved, because it could cut the owner's email (new-device OTPs) off with no way back in the app.
const FORCEABLE = new Set(['connection', 'limit']);
const canForce = (t) => !t.passed && FORCEABLE.has(t.part);
const BODY_MAX = 16 * 1024; // a Google key file is the biggest value (8,192 characters)

const fixed = (status, id, message) => error(status, id, message);

// Name of the route, as the owner may use it: secret, plain or refused. THROWS a ready answer for a name that may not be changed.
function nameOf(m, want) {
  const name = m[1];
  const kind = kindOf(name);
  if (kind === 'never') throw fixed(400, 'kept_on_server', 'This one is kept on the server and cannot be changed here.');
  if (kind !== want) throw fixed(400, 'unknown_name', 'That name is not one of the keys managed here.');
  return name;
}

// Only these body fields; anything else, or a wrong type, is a 400.
function body(b, allowed) {
  for (const k of Object.keys(b)) if (!allowed.includes(k)) throw fixed(400, 'bad_request');
  return b;
}

// Every test of a key (an outbound call, and for Resend a real message) has its own small budget, apart from the screen's
// bucket and from the mail budget the sign-in OTPs need: 5 in 10 minutes and 30 a day for the owner. THROWS a ready 429.
async function testLimit(env, user) {
  await limit(env, user, 'vaulttest');
  await limit(env, user, 'vaultday');
}

// The owner's session, and the rate limit of this screen (a person-level bucket: 30 calls in 10 minutes).
async function owner(env, request) {
  const { user, session } = await requireSession(env, request, { roles: ['owner'] });
  await limit(env, user, 'vault');
  return { user, session };
}

// THROWS 409 totp_off (no authenticator, no write) or 403 step_up_required (no fresh OTP in this session).
export async function needStepUp(env, user, session) {
  if (user.totp_on !== 1) throw fixed(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const row = await env.DB.prepare('SELECT at FROM step_up WHERE session_id = ?').bind(session.id).first();
  const now = Date.now();
  if (!row || !(row.at > 0) || row.at > now || now - row.at >= STEP_UP_MS) throw fixed(403, 'step_up_required');
}

const stepUpOf = async (env, session) => {
  const row = await env.DB.prepare('SELECT at FROM step_up WHERE session_id = ?').bind(session.id).first();
  const now = Date.now();
  return row && row.at > 0 && row.at <= now && now - row.at < STEP_UP_MS ? { until: row.at + STEP_UP_MS } : null;
};

// The answer of every read and write: the metadata (never a value), and the step-up state.
async function answer(env, session, extra = {}, status = 200) {
  return json({ ...(await listConnections(env)), stepUp: await stepUpOf(env, session), maxLen: MAX_LEN, ...extra }, status);
}

// The email notice to the owner, after the answer: counted against the CMS's daily total; a failed or skipped one is audited
// (mail.fail, error code only) and never changes the answer. It carries the plain name of the key, never a value.
async function sendNotice(env, ctx, user, name, action, forced) {
  const send = async () => {
    try {
      const now = Date.now();
      const r = (await countDaily(env, now))
        ? await sendMail(env, { to: user.email, ...keyNoticeEmail({ what: LABELS[name] || name, action, name: user.name, at: now, forced }) })
        : { ok: false, code: 'E_DAILY_LIMIT_CMS' };
      if (!r.ok) await audit(env, user.id, 'mail.fail', `vault:${name}`, { code: r.code });
    } catch {
      // a notice never turns into an error
    }
  };
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(send());
  else await send();
}

// The failed-test marker of this session (name, a keyed hash of the value, when): "Save anyway" needs it.
async function markFailed(env, session, name, value) {
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO step_up (session_id, at, fail_name, fail_hash, fail_at) VALUES (?1, 0, ?2, ?3, ?4)
     ON CONFLICT(session_id) DO UPDATE SET fail_name = excluded.fail_name, fail_hash = excluded.fail_hash, fail_at = excluded.fail_at`,
  ).bind(session.id, name, await failHash(env, name, value), now).run();
}
async function failedBefore(env, session, name, value) {
  const row = await env.DB.prepare('SELECT fail_name, fail_hash, fail_at FROM step_up WHERE session_id = ?').bind(session.id).first();
  if (!row || row.fail_name !== name || !row.fail_hash || !(Date.now() - row.fail_at < FAIL_MS)) return false;
  return safeEqual(row.fail_hash, await failHash(env, name, value));
}
const clearFailed = (env, session) => env.DB.prepare('UPDATE step_up SET fail_name = NULL, fail_hash = NULL, fail_at = NULL WHERE session_id = ?').bind(session.id).run();

// GET /v1/settings/connections
export async function connectionsRoute(request, _m, env) {
  const { user, session } = await owner(env, request);
  return answer(env, session, { totpOn: user.totp_on === 1 });
}

// POST /v1/settings/step-up {otp} -> {until}. 400 bad_request, 409 totp_off, 401 totp_wrong (counted) / totp_used (not
// counted), 429 locked (the sign-in lockout counters), 403 account_locked.
export async function stepUpRoute(request, _m, env, ctx) {
  const { user, session } = await owner(env, request);
  const b = body(await readJson(request, 1024), ['otp']);
  if (typeof b.otp !== 'string' || b.otp.length > 32) return fixed(400, 'bad_request');
  if (user.totp_on !== 1) return fixed(409, 'totp_off', 'Turn on the authenticator in Account & Security first.');
  const refused = await checkCurrent(env, request, user, { code: true, totp: b.otp }, 'step_up', ctx);
  if (refused) return refused.res;
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO step_up (session_id, at) VALUES (?1, ?2) ON CONFLICT(session_id) DO UPDATE SET at = excluded.at`,
  ).bind(session.id, now).run();
  await audit(env, user.id, 'vault.step_up', `user:${user.id}`, {});
  return json({ until: now + STEP_UP_MS });
}

// A test that did not pass, as the answer: 422 test_failed with the part and the plain sentence (fixed text, no value).
const failedAnswer = (t) => json({ error: 'test_failed', part: t.part, message: t.message, canSaveAnyway: canForce(t) }, 422);

// PUT /v1/settings/secrets/:name {value, test?: 'run' | 'skip_after_fail'}
export async function putSecretRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  const name = nameOf(m, 'secret');
  const b = body(await readJson(request, BODY_MAX), ['value', 'test']);
  if (b.test !== undefined && b.test !== 'run' && b.test !== 'skip_after_fail') return fixed(400, 'bad_request');
  await needStepUp(env, user, session);
  if (typeof b.value !== 'string') return fixed(400, 'bad_value', 'The value is missing.');
  const v = normalizeSecret(name, b.value);
  if (!v.ok) return fixed(400, v.error, v.message);
  let result = { passed: true, checked: [] };
  let forced = false;
  if (b.test === 'skip_after_fail') {
    if (!(await failedBefore(env, session, name, v.value))) return fixed(400, 'no_failed_test', 'Test the key first. Saving without a passing test is offered only after a test fails.');
    forced = true;
    result = { passed: false, forced: true, checked: [] };
  } else {
    await testLimit(env, user);
    result = await testSecret(env, name, v.value, { user, now: Date.now() });
    if (!result.passed) {
      if (canForce(result)) await markFailed(env, session, name, v.value);
      else await clearFailed(env, session); // a refusal cancels an earlier "could not reach" of the same value
      return failedAnswer(result);
    }
  }
  const version = await putSecret(env, name, v.value, v.hint, { by: user.id, forced });
  if (name.startsWith('GOOGLE_')) resetGoogleTokenCache(); // a job must not go on with the token of the old key
  await clearFailed(env, session);
  await audit(env, user.id, 'vault.put', name, { by: user.name, forced, version });
  await sendNotice(env, ctx, user, name, 'put', forced);
  return answer(env, session, { test: result });
}

// A JSON object body that may be left out: no body, or zero bytes, is {} (a Node request with an empty body is not null). Anything else
// is checked like readJson: the type, the size and an object. THROWS a ready Response.
async function optionalJson(request, maxBytes) {
  if (!request.body) return {};
  const bytes = await readBytes(request, maxBytes);
  if (bytes.byteLength === 0) return {};
  requireJsonType(request);
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw error(400, 'bad_json');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw error(400, 'bad_json');
  return value;
}

// POST /v1/settings/secrets/:name/test {value?} -> 200 {test: {passed, checked, pending?, part?, message?, canSaveAnyway?}}. Saves nothing.
// Tests the value given (it needs the step-up like a save: this is a way to learn whether a key works), or else the one in use (the
// app's, else the server's). 400 not_set when there is nothing to test. Every test is counted on the test budget (429).
export async function testSecretRoute(request, m, env) {
  const { user, session } = await owner(env, request);
  const name = nameOf(m, 'secret');
  const b = body(await optionalJson(request, BODY_MAX), ['value']);
  let value;
  if (b.value !== undefined) {
    await needStepUp(env, user, session);
    if (typeof b.value !== 'string') return fixed(400, 'bad_value', 'The value is missing.');
    const v = normalizeSecret(name, b.value);
    if (!v.ok) return fixed(400, v.error, v.message);
    value = v.value;
  } else {
    value = (await getSecret(env, name)).trim();
    if (!value) return fixed(400, 'not_set', 'Nothing is set for this key yet.');
  }
  await testLimit(env, user);
  const result = await testSecret(env, name, value, { user, now: Date.now() });
  if (result.passed) return json({ test: result });
  const forceable = canForce(result);
  if (b.value !== undefined) {
    if (forceable) await markFailed(env, session, name, value);
    else await clearFailed(env, session);
  }
  return json({ test: { ...result, canSaveAnyway: forceable } });
}

// DELETE /v1/settings/secrets/:name
export async function deleteSecretRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  const name = nameOf(m, 'secret');
  await needStepUp(env, user, session);
  if (!(await deleteSecret(env, name))) return fixed(404, 'not_set', 'Nothing is saved in the app for this key.');
  if (name.startsWith('GOOGLE_')) resetGoogleTokenCache();
  await audit(env, user.id, 'vault.delete', name, { by: user.name });
  await sendNotice(env, ctx, user, name, 'delete', false);
  return answer(env, session);
}

// POST /v1/settings/secrets/:name/restore
export async function restoreSecretRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  const name = nameOf(m, 'secret');
  await needStepUp(env, user, session);
  let version;
  try {
    version = await restoreSecret(env, name, { by: user.id });
  } catch (e) {
    if (e?.message === 'unreadable') return fixed(409, 'previous_unreadable', 'The previous value cannot be opened.');
    return fixed(409, 'changed', 'The key changed while this ran. Look at it again.');
  }
  if (version == null) return fixed(404, 'no_previous', 'There is no previous value to put back.');
  if (name.startsWith('GOOGLE_')) resetGoogleTokenCache();
  await audit(env, user.id, 'vault.restore', name, { by: user.name, version });
  await sendNotice(env, ctx, user, name, 'restore', false);
  return answer(env, session);
}

// PUT /v1/settings/plain/:name {value}
export async function putPlainRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  const name = nameOf(m, 'plain');
  const b = body(await readJson(request, 2048), ['value']);
  await needStepUp(env, user, session);
  if (typeof b.value !== 'string') return fixed(400, 'bad_value', 'The value is missing.');
  const v = normalizePlain(name, b.value);
  if (!v.ok) return fixed(400, v.error, v.message);
  await putPlain(env, name, v.value, { by: user.id });
  await audit(env, user.id, 'vault.plain.put', name, { by: user.name });
  await sendNotice(env, ctx, user, name, 'plain', false);
  return answer(env, session);
}

// DELETE /v1/settings/plain/:name
export async function deletePlainRoute(request, m, env, ctx) {
  const { user, session } = await owner(env, request);
  const name = nameOf(m, 'plain');
  await needStepUp(env, user, session);
  if (!(await deletePlain(env, name))) return fixed(404, 'not_set', 'Nothing is saved in the app for this setting.');
  await audit(env, user.id, 'vault.plain.delete', name, { by: user.name });
  await sendNotice(env, ctx, user, name, 'plain_delete', false);
  return answer(env, session);
}
