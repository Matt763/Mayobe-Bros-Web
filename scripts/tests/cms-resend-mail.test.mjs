// sendMail (cms-worker/src/mail.js) through Resend: the request it makes, the error codes it maps, the timeout, and that
// the API key and the OTP never leave in a result, an error or a log line. Nothing here touches the network:
// env.MAIL_FETCH is a fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sendMail, codeEmail, TRANSIENT_MAIL } from '../../cms-worker/src/mail.js';

const KEY = 're_test_key_0123456789_not_real';
const MSG = { to: 'ana@example.com', subject: 'Hello', text: 't', html: '<p>h</p>' };
const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status });
function env(fetchFn, over = {}) {
  const calls = [];
  return { calls, MAIL_FROM: 'Mayobe Bros Admin <admin@example.com>', RESEND_API_KEY: KEY, MAIL_FETCH: async (u, i) => { calls.push({ u, i }); return fetchFn(u, i); }, ...over };
}

test('resend mail: POSTs JSON to api.resend.com/emails with a Bearer key and no tracking fields', async () => {
  const e = env(() => reply(200, { id: 'x' }));
  assert.deepEqual(await sendMail(e, MSG), { ok: true });
  const { u, i } = e.calls[0];
  assert.equal(u, 'https://api.resend.com/emails');
  assert.equal(i.method, 'POST');
  assert.equal(i.headers.Authorization, `Bearer ${KEY}`);
  assert.equal(i.headers['Content-Type'], 'application/json');
  assert.ok(i.signal instanceof AbortSignal);
  const b = JSON.parse(i.body);
  assert.deepEqual(Object.keys(b).sort(), ['from', 'html', 'subject', 'text', 'to']);
  assert.equal(b.from, 'Mayobe Bros Admin <admin@example.com>');
  assert.deepEqual(b.to, ['ana@example.com']);
});

test('resend mail: the subject and address are cleaned (no header injection)', async () => {
  const e = env(() => reply(200, { id: 'x' }));
  await sendMail(e, { ...MSG, to: 'a@example.com', subject: 'Hi\r\nBcc: x@y.z' });
  const b = JSON.parse(e.calls[0].i.body);
  assert.equal(b.subject, 'Hi Bcc: x@y.z');
  assert.equal(b.to[0], 'a@example.com');
});

test('resend mail: no key or no MAIL_FROM is E_NOT_CONFIGURED and nothing is fetched; env.EMAIL is never used', async () => {
  let used = 0;
  const legacy = { send: async () => { used++; } };
  for (const over of [{ RESEND_API_KEY: '' }, { RESEND_API_KEY: undefined }, { RESEND_API_KEY: '   ' }, { MAIL_FROM: '' }, { MAIL_FROM: 'not an address' }]) {
    const e = env(() => reply(200, {}), { EMAIL: legacy, ...over });
    assert.deepEqual(await sendMail(e, MSG), { ok: false, code: 'E_NOT_CONFIGURED' }, JSON.stringify(over));
    assert.equal(e.calls.length, 0);
  }
  assert.deepEqual(await sendMail({ EMAIL: legacy, MAIL_FROM: 'A <a@example.com>' }, MSG), { ok: false, code: 'E_NOT_CONFIGURED' });
  assert.equal(used, 0);
});

test('resend mail: Resend failures map to the known codes; only 429 is transient', async () => {
  const cases = [
    [429, { name: 'rate_limit_exceeded' }, 'E_RATE_LIMIT_EXCEEDED'],
    [429, { name: 'daily_quota_exceeded' }, 'E_DAILY_LIMIT_EXCEEDED'],
    [429, { name: 'monthly_quota_exceeded' }, 'E_DAILY_LIMIT_EXCEEDED'],
    [429, {}, 'E_RATE_LIMIT_EXCEEDED'],
    [401, { name: 'invalid_api_key' }, 'E_NOT_CONFIGURED'],
    [403, { name: 'restricted_api_key' }, 'E_SENDER_NOT_VERIFIED'],
    [403, { name: 'validation_error' }, 'E_SENDER_NOT_VERIFIED'],
    [400, { name: 'invalid_parameter' }, 'E_VALIDATION_ERROR'],
    [422, { name: 'validation_error' }, 'E_VALIDATION_ERROR'],
    [500, { name: 'internal_server_error' }, 'E_UNKNOWN'],
    [502, '<html>bad gateway</html>', 'E_UNKNOWN'],
    [418, {}, 'E_UNKNOWN'],
  ];
  for (const [status, body, code] of cases) {
    const r = await sendMail(env(() => reply(status, body)), MSG);
    assert.deepEqual(r, { ok: false, code }, `${status} ${JSON.stringify(body)}`);
    assert.equal(TRANSIENT_MAIL.includes(code), status === 429, code);
  }
});

test('resend mail: a network error is E_UNKNOWN and never throws', async () => {
  for (const make of [() => { throw new TypeError('fetch failed'); }, async () => { throw new Error('boom'); }]) {
    assert.deepEqual(await sendMail(env(make), MSG), { ok: false, code: 'E_UNKNOWN' });
  }
});

test('resend mail: a hung connection is cut at the timeout (E_UNKNOWN) and the timer is cleared', async () => {
  const hang = (u, i) => new Promise((_, rej) => i.signal.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError'))));
  const t0 = Date.now();
  const r = await sendMail(env(hang, { MAIL_TIMEOUT_MS: 30 }), MSG);
  assert.deepEqual(r, { ok: false, code: 'E_UNKNOWN' });
  assert.ok(Date.now() - t0 < 2000);
  // MAIL_TIMEOUT_MS can only shorten the limit: the default stays 10 s
  const e = env((u, i) => { assert.equal(i.signal.aborted, false); return reply(200, { id: 'x' }); }, { MAIL_TIMEOUT_MS: 10 ** 9 });
  assert.equal((await sendMail(e, MSG)).ok, true);
});

test('resend mail: the real fetch is used when MAIL_FETCH is absent', async () => {
  const real = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (u, i) => { seen.push(u); return reply(200, { id: 'x' }); };
  try {
    assert.equal((await sendMail({ MAIL_FROM: 'a@example.com', RESEND_API_KEY: KEY }, MSG)).ok, true);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(seen, ['https://api.resend.com/emails']);
});

test('resend mail: the key and the OTP are in no result and no log line, even when Resend echoes them back', async () => {
  const logs = [];
  const saved = {};
  for (const k of ['log', 'error', 'warn', 'info', 'debug']) { saved[k] = console[k]; console[k] = (...a) => logs.push(a.map(String).join(' ')); }
  try {
    const m = codeEmail({ code: 'K7P3M', device: 'x', at: 0 });
    assert.ok(!m.subject.includes('K7P'));
    const echo = (u, i) => reply(500, { name: 'internal_server_error', message: `bad ${i.headers.Authorization} ${i.body}` });
    const results = [await sendMail(env(echo), { to: 'ana@example.com', ...m }), await sendMail(env(() => { throw new Error(KEY + ' K7P 3M'); }), { to: 'ana@example.com', ...m })];
    for (const r of results) {
      const s = JSON.stringify(r);
      assert.ok(!s.includes(KEY) && !s.includes('K7P') && !s.includes('ana@example.com'), s);
    }
  } finally {
    Object.assign(console, saved);
  }
  assert.equal(logs.filter((l) => l.includes(KEY) || l.includes('K7P')).length, 0);
});
