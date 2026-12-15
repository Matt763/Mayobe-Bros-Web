// The test of a key before it is saved (Settings > Connections, design 2026-12-15 Part K "Test before save"). Each managed secret
// has one harmless check the Worker runs with the NEW value; a failing check refuses the save and says WHICH part failed in
// plain words. Nothing here ever puts the value into an answer, an error or a log: every sentence is fixed.
//
//   RESEND_API_KEY      GET api.resend.com/domains (a key restricted to sending answers 401 restricted_api_key: that still means
//                       the key is real), then ONE real email to the owner's own address sent with the new key. This is the riskiest
//                       change (the email OTP of a new device depends on it), so it is a real send.
//   CF_API_TOKEN        Cloudflare's token verify (the user endpoint, else the account one), then one GraphQL read of the account's
//                       Worker requests, which is what the stats jobs do with it.
//   ENGAGE_ADMIN_TOKEN  the comments and reads server's own admin route (stats-day, yesterday), what the rollup calls.
//   GOOGLE_SA_KEY       a token request from the service account (Search Console scope).
//   GOOGLE_GSC_*        a token request from the sign-in trio (refresh grant), the other two values taken from the vault or the Worker.
//
// Answers: { passed: true, checked: [what was proven] }, { passed: true, pending: why it could not be run yet } or
// { passed: false, part, message }. Written against the same test fakes as the stats jobs: env.MAIL_FETCH (Resend),
// env.CLOUDFLARE (Cloudflare and the engage server), env.GOOGLE (Google).
import { sendMail, keyTestEmail } from './mail.js';
import { countDaily } from './challenge.js';
import { getSecret, getSetting, normalizePlain } from './vault.js';
import { cfFetchText, timedFetchText, CF_API, GRAPHQL_URL, ACCOUNT_REQUESTS_QUERY } from './stats/cf.js';
import { googleToken, resetGoogleTokenCache, GSC_SCOPE } from './stats/google.js';
import { engageRows } from './stats/rollup.js';

const fixed = (part, message) => ({ passed: false, part, message });
const ok = (...checked) => ({ passed: true, checked });
const DAY = 86_400_000;

const MESSAGE = {
  resendKey: 'Resend refused this key. Check that it is the right key and that it is still active.',
  resendBusy: 'Resend says too many requests were made. Try again in a minute.',
  resendDown: 'Resend could not be reached. Try again in a minute.',
  resendOdd: 'Resend answered in a way the app does not know. Try again.',
  resendSender: 'Resend would not send from the sender address. Check that its domain is verified in Resend and that the key may send.',
  resendMessage: 'Resend refused the test message. Check the sender address in the settings below.',
  resendDaily: 'The daily email limit of this server is used up. Try again tomorrow.',
  resendNoSender: 'The email sender address is not set. Set it in the settings below first.',
  resendNoAddress: 'The owner account has no email address to send the test to.',
  cfToken: 'Cloudflare refused this token. Check that it is the right token and that it is still active.',
  cfStats: 'The token is active, but it cannot read statistics. It needs the permission "Account Analytics: Read".',
  cfDown: 'Cloudflare could not be reached. Try again in a minute.',
  cfPending: 'The token is active. Whether it can read statistics is checked once the Cloudflare account is set below.',
  engageSetup: 'The address of the comments and reads server is not set on the Worker, so this token cannot be tested.',
  engageToken: 'The comments and reads server refused this token.',
  engageDown: 'The comments and reads server could not be reached. Try again in a minute.',
  engageOdd: 'The comments and reads server answered in a way the app does not know.',
  googleKey: 'Google refused this key. Check that it is the right key file and that the key is still active.',
  googleFile: 'That key file could not be used. Paste the whole file again.',
  googleSignIn: 'Google refused these sign-in values. Check all three of them.',
  googleDown: 'Google could not be reached or did not answer as expected. Try again in a minute.',
  trioPending: 'Saved without a test: it is checked once all three Google sign-in values are set.',
};

const bearer = (token) => ({ Authorization: `Bearer ${token}`, 'User-Agent': 'mayobe-cms/1.0' });
const json = (text) => {
  try {
    const v = JSON.parse(text);
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
};

async function testResend(env, value, ctx) {
  const doFetch = typeof env.MAIL_FETCH === 'function' ? env.MAIL_FETCH : fetch;
  let res;
  try {
    res = await timedFetchText(env, doFetch, 'https://api.resend.com/domains', { method: 'GET', headers: bearer(value) }, 'resend_failed');
  } catch {
    return fixed('connection', MESSAGE.resendDown);
  }
  const named = json(res.text)?.name;
  const restricted = res.status === 401 && named === 'restricted_api_key'; // a key made to send only: real, and what we recommend
  if (res.status === 429) return fixed('key', MESSAGE.resendBusy);
  if (!(res.status === 200 || restricted)) {
    if (res.status === 401 || res.status === 403) return fixed('key', MESSAGE.resendKey);
    return fixed('connection', res.status >= 500 ? MESSAGE.resendDown : MESSAGE.resendOdd);
  }
  const to = String(ctx.user?.email || '').trim();
  if (!to) return fixed('message', MESSAGE.resendNoAddress);
  const from = String(await getSetting(env, 'MAIL_FROM')).trim();
  if (!from) return fixed('sender', MESSAGE.resendNoSender);
  if (!(await countDaily(env, ctx.now))) return fixed('limit', MESSAGE.resendDaily);
  const sent = await sendMail(env, { to, ...keyTestEmail({ at: ctx.now }) }, { apiKey: value, from });
  if (sent.ok) return ok('Resend accepted the key', 'A test message was sent to your own address');
  switch (sent.code) {
    case 'E_NOT_CONFIGURED': return fixed('key', MESSAGE.resendKey);
    case 'E_SENDER_NOT_VERIFIED': return fixed('sender', MESSAGE.resendSender);
    case 'E_VALIDATION_ERROR': return fixed('sender', MESSAGE.resendMessage);
    case 'E_RATE_LIMIT_EXCEEDED':
    case 'E_DAILY_LIMIT_EXCEEDED': return fixed('limit', MESSAGE.resendBusy);
    default: return fixed('connection', MESSAGE.resendDown);
  }
}

async function testCloudflare(env, value, ctx) {
  const account = String(await getSetting(env, 'CF_ACCOUNT_ID')).trim().toLowerCase();
  const hasAccount = normalizePlain('CF_ACCOUNT_ID', account).ok === true;
  const verify = async (url) => {
    const r = await cfFetchText(env, url, { method: 'GET', headers: bearer(value) }, 'cf_failed');
    const body = json(r.text);
    return { status: r.status, active: r.status === 200 && body?.success === true && body?.result?.status === 'active' };
  };
  let verified;
  try {
    verified = await verify(`${CF_API}/user/tokens/verify`);
    // a token made for the account (not for a person) is verified on the account's own address
    if (!verified.active && hasAccount) verified = await verify(`${CF_API}/accounts/${account}/tokens/verify`);
  } catch {
    return fixed('connection', MESSAGE.cfDown);
  }
  if (!verified.active) return fixed('token', verified.status >= 500 ? MESSAGE.cfDown : MESSAGE.cfToken);
  if (!hasAccount) return { passed: true, checked: ['Cloudflare says the token is active'], pending: MESSAGE.cfPending };
  const day = new Date(ctx.now - DAY).toISOString().slice(0, 10);
  const start = `${day}T00:00:00Z`;
  const end = new Date(Date.parse(start) + DAY).toISOString().replace('.000Z', 'Z');
  let read;
  try {
    read = await cfFetchText(env, GRAPHQL_URL, {
      method: 'POST',
      headers: { ...bearer(value), 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: ACCOUNT_REQUESTS_QUERY, variables: { accountTag: account, start, end } }),
    }, 'cf_failed');
  } catch {
    return fixed('connection', MESSAGE.cfDown);
  }
  const body = json(read.text);
  if (read.status !== 200 || !body?.data || (Array.isArray(body.errors) && body.errors.length)) {
    return fixed('statistics', read.status >= 500 ? MESSAGE.cfDown : MESSAGE.cfStats);
  }
  return ok('Cloudflare says the token is active', 'The token can read statistics');
}

async function testEngage(env, value, ctx) {
  const raw = typeof env.ENGAGE_ORIGIN === 'string' ? env.ENGAGE_ORIGIN.trim().replace(/\/+$/, '') : '';
  let url;
  try {
    url = new URL(raw);
  } catch {
    return fixed('setup', MESSAGE.engageSetup);
  }
  const local = url.hostname === '127.0.0.1' || url.hostname === 'localhost';
  if (url.origin !== raw || !(url.protocol === 'https:' || (local && url.protocol === 'http:'))) return fixed('setup', MESSAGE.engageSetup);
  const day = new Date(ctx.now + 3 * 3600e3 - DAY).toISOString().slice(0, 10); // yesterday in Dar es Salaam, as the rollup asks
  let r;
  try {
    r = await cfFetchText(env, `${url.origin}/v1/admin/stats-day?day=${day}`, { method: 'GET', headers: { ...bearer(value), Accept: 'application/json' } }, 'engage_failed');
  } catch {
    return fixed('connection', MESSAGE.engageDown);
  }
  if (r.status === 401 || r.status === 403) return fixed('token', MESSAGE.engageToken);
  if (r.status !== 200) return fixed('connection', r.status >= 500 ? MESSAGE.engageDown : MESSAGE.engageOdd);
  try {
    engageRows(json(r.text), day); // the same check the rollup makes on the answer
  } catch {
    return fixed('connection', MESSAGE.engageOdd);
  }
  return ok('The comments and reads server accepted the token');
}

// A Google token request with exactly these values. The token cache is keyed by who asks, not by the secret, so it is emptied
// before (a wrong secret must not pass on an earlier token) and after (a tested value must not become the real token).
async function googleAsks(env, creds) {
  resetGoogleTokenCache();
  try {
    return await googleToken({ GOOGLE: env.GOOGLE, CF_TIMEOUT_MS: env.CF_TIMEOUT_MS, ...creds }, GSC_SCOPE);
  } finally {
    resetGoogleTokenCache();
  }
}

async function testGoogleKey(env, value) {
  try {
    await googleAsks(env, { GOOGLE_SA_KEY: value });
    return ok('Google accepted the key');
  } catch (e) {
    if (e?.message === 'google_refused') return fixed('google', MESSAGE.googleKey);
    if (e?.reason === 'bad_key') return fixed('file', MESSAGE.googleFile);
    return fixed('connection', MESSAGE.googleDown);
  }
}

async function testGoogleTrio(env, name, value) {
  const creds = {};
  for (const n of ['GOOGLE_GSC_CLIENT', 'GOOGLE_GSC_SECRET', 'GOOGLE_GSC_REFRESH']) creds[n] = n === name ? value : String(await getSecret(env, n)).trim();
  if (Object.values(creds).some((v) => !v)) return { passed: true, checked: [], pending: MESSAGE.trioPending };
  try {
    await googleAsks(env, creds);
    return ok('Google accepted the sign-in values');
  } catch (e) {
    if (e?.message === 'google_refused') return fixed('google', MESSAGE.googleSignIn);
    return fixed('connection', MESSAGE.googleDown);
  }
}

/**
 * Runs the check of secret `name` with `value` (already checked and trimmed by normalizeSecret). ctx: { user (the owner: the test
 * email goes to user.email), now }. Never throws and never returns or logs the value.
 */
export async function testSecret(env, name, value, ctx = {}) {
  const c = { now: Date.now(), ...ctx };
  try {
    switch (name) {
      case 'RESEND_API_KEY': return await testResend(env, value, c);
      case 'CF_API_TOKEN': return await testCloudflare(env, value, c);
      case 'ENGAGE_ADMIN_TOKEN': return await testEngage(env, value, c);
      case 'GOOGLE_SA_KEY': return await testGoogleKey(env, value);
      case 'GOOGLE_GSC_CLIENT':
      case 'GOOGLE_GSC_SECRET':
      case 'GOOGLE_GSC_REFRESH': return await testGoogleTrio(env, name, value);
      default: return fixed('name', 'That key cannot be tested here.');
    }
  } catch {
    return fixed('connection', 'The test could not be completed. Try again in a minute.');
  }
}
