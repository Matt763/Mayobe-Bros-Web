// The AI tools of the editor: Claude writes, OpenAI is the second writer, Gemini makes the pictures. Reached for the first
// website as /v1/ai... and for every website as /v1/sites/<site>/ai... (feature "ai", src/sites.js).
//
//   GET  /v1/ai        -> { allowed, text: { ready, providers }, image: { ready }, limits, format }   (+ models, the owner only)
//   POST /v1/ai/text   { tool, input, avoid? }                      -> the writer's own streaming body, untouched
//   POST /v1/ai/image  { subject, shape, use, heading?, category? } -> Gemini's own JSON answer, untouched
//
// What this file does, and what it leaves alone:
//   - The Worker has about 10 ms of CPU for a request (Cloudflare's free plan), so it NEVER parses a writer's answer. It checks
//     the session, the role and the budget, builds the request, waits for the first byte and hands the provider's body on as
//     the answer's body, with x-ai-provider (claude | openai | gemini) and x-ai-model. The app's main process reads the stream.
//     Only a FAILED answer is read (at most 8 KB of it), and only for its error type: none of its words are passed on.
//   - The keys never leave the Worker: they come from the key vault (src/vault.js; a saved key is what switches a tool on) and
//     go out in a header. No key, no part of one and no provider's text is ever in an answer, an audit row or a log.
//   - Every call goes out through env.AI_FETCH (tests and the dev server; the real fetch otherwise), never following a
//     redirect, and is given up after 30 seconds without a first byte (120 for a picture). The body is not buffered.
//   - Who may use the tools is the setting AI_ACCESS (owner | admins | team), checked here on every route; the website is
//     checked before this file is reached (src/sites.js: a website the person does not work on does not exist for them).
//   - Order of the writers: Claude when it has a key; OpenAI when Claude has none, when the app asks to avoid Claude (after a
//     refusal or a broken stream), or when Claude fails BEFORE its stream starts (no answer, 401, 402, 403, 404, 429, 5xx).
//     Claude is asked with the server-side fallbacks beta; a 400 is asked once more without it, and a second 400 is final.
//   - Budgets per person (src/limits.js), counted before the provider is called: text 15 in 10 minutes and 60 a day, pictures
//     6 in 10 minutes and 20 a day.
//   - One audit row per call: who, which tool, which provider and model, which website. Never the text or the picture.
//   - Nothing an answer holds is saved or published by the Worker, and nothing of the readers (comments, subscribers,
//     addresses) is ever put in a prompt: a prompt holds what the editor sent and the fixed words of src/ai-prompts.js.
//
// Errors (fixed sentences): 403 forbidden · 409 not_set_up · 422 invalid { fields } · 429 rate_limited · 502 provider_failed
// { reason, provider, message, tried } with reason one of REASONS.
import { json, readJson } from './http.js';
import { requireSession } from './session.js';
import { limit, BUDGETS } from './limits.js';
import { audit } from './audit.js';
import { getSecret, aiSetting } from './vault.js';
import { checkText, checkImage, textPrompt, imagePrompt } from './ai-prompts.js';

export const CLAUDE_URL = 'https://api.anthropic.com/v1/messages';
export const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
export const GEMINI_URL = 'https://generativelanguage.googleapis.com/v1beta/interactions';
export const CLAUDE_VERSION = '2026-10-21';
export const CLAUDE_FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const GEMINI_REVISION = '2026-05-20';
export const TEXT_TIMEOUT_MS = 30_000;
export const IMAGE_TIMEOUT_MS = 120_000;
export const BODY_LIMIT = 96 * 1024; // the most a request to these routes may hold (24,000 characters of text and their JSON)
const ERROR_READ_MAX = 8192;

/** Why a provider could not answer: the closed list the app turns into words. */
export const REASONS = Object.freeze(['key', 'credit', 'limit', 'busy', 'connection', 'model', 'request']);
const NAMES = { claude: 'Claude', openai: 'OpenAI', gemini: 'Gemini' };
const SAID = {
  key: (n) => `${n} did not accept the key. Check it in Settings.`,
  credit: (n) => `${n} says the account has no credit left.`,
  limit: (n) => `${n} says too many requests were made. Try again in a minute.`,
  busy: (n) => `${n} is busy or not working right now. Try again in a minute.`,
  connection: (n) => `${n} could not be reached. Try again in a minute.`,
  model: (n) => `${n} does not know the model chosen in Settings.`,
  request: (n) => `${n} did not accept the request.`,
};
// Google answers 400 both for a request it does not accept and for a key it does not know: by the status alone they are one
const GEMINI_REQUEST = 'Gemini did not accept the request. Check the Gemini key and the picture model in Settings.';
/** The sentence for a failure (fixed: nothing a provider said is in it). */
// Google's real answer to a key on its free plan (2026-12-24): 429 { error: { code: "too_many_requests" } } with "limit: 0 requests
// per day" only in its words, for every picture model. Nothing but the words tells it from a passing limit, so one sentence says both.
const GEMINI_LIMIT = 'Gemini says this key has reached its limit. A key on the free plan of Google cannot make pictures: billing has to be switched on for it in Google AI Studio.';
export const failureMessage = (provider, reason) => (provider === 'gemini' && reason === 'request' ? GEMINI_REQUEST : provider === 'gemini' && reason === 'limit' ? GEMINI_LIMIT : SAID[reason](NAMES[provider]));
export const MESSAGES = Object.freeze({
  forbidden: 'The AI tools are not open to your role.',
  noWriter: 'No writer is set up. The owner adds a Claude or an OpenAI key in Settings.',
  noSecond: 'The second writer is not set up. The owner adds an OpenAI key in Settings.',
  noPictures: 'Pictures are not set up. The owner adds a Gemini key in Settings.',
});

const ACCESS = { owner: ['owner'], admins: ['owner', 'admin'], team: ['owner', 'admin', 'publisher'] };
const kindOf = (env) => (env.SITE_KIND === 'wildlife' ? 'wildlife' : 'mayobe');
const siteOf = (env) => env.SITE_ID || 'mayobe';
const refuse = (status, error, message, more = {}) => json({ error, message, ...more }, status);

const PICTURE_ROLES_WILDLIFE = ['owner', 'admin'];
async function mayUse(env, user) {
  const access = await aiSetting(env, 'AI_ACCESS');
  return (ACCESS[access] ?? ACCESS.owner).includes(user.role);
}

// A key in use: the saved one, else the Worker's own; '' when there is none or it could not be a key (white space in it).
async function keyOf(env, name) {
  const key = (await getSecret(env, name)).trim();
  return key && !/\s/.test(key) ? key : '';
}

// ---------- GET /v1/ai ----------

export async function aiRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  await limit(env, user, 'read');
  const limits = { text: { window: BUDGETS.aitext[0], day: BUDGETS.aitextday[0] }, image: { window: BUDGETS.aiimage[0], day: BUDGETS.aiimageday[0] } };
  const format = kindOf(env) === 'wildlife' ? 'html' : 'markdown';
  // someone the tools are not open to learns that and nothing else (not even whether a key is saved)
  if (!(await mayUse(env, user))) return json({ allowed: false, text: { ready: false, providers: [] }, image: { ready: false }, limits, format });
  const providers = [];
  if (await keyOf(env, 'ANTHROPIC_API_KEY')) providers.push('claude');
  if (await keyOf(env, 'OPENAI_API_KEY')) providers.push('openai');
  const out = { allowed: true, text: { ready: providers.length > 0, providers }, image: { ready: !!(await keyOf(env, 'GEMINI_API_KEY')) }, limits, format };
  // which models are in use is the owner's to know (they chose them in Settings); never a key or a part of one
  if (user.role === 'owner') {
    out.models = { claude: await aiSetting(env, 'AI_CLAUDE_MODEL'), openai: await aiSetting(env, 'AI_OPENAI_MODEL'), image: await aiSetting(env, 'AI_IMAGE_MODEL') };
  }
  return json(out);
}

// ---------- one call of a provider ----------

// The answer's headers within `ms`, or a throw (no answer, no answer in time). The body is left unread: it is the caller's
// to hand on. Once the headers are here the clock is stopped, so a long stream is never cut by it.
async function ask(env, url, init, ms) {
  const f = typeof env.AI_FETCH === 'function' ? env.AI_FETCH : fetch;
  const own = Number(env.AI_TIMEOUT_MS);
  const ac = new AbortController();
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new Error('timeout'));
    }, Number.isFinite(own) && own > 0 ? own : ms);
  });
  // a redirect is never followed: the key must not travel to another host
  const work = Promise.resolve().then(() => f(url, { redirect: 'manual', ...init, signal: ac.signal }));
  work.catch(() => {}); // a late rejection after the clock won is not unhandled
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

const drop = (res) => {
  try {
    res.body?.cancel()?.catch(() => {});
  } catch { /* already read or locked: nothing to free */ }
};

// The JSON of a failed answer (null when it is none). At most 8 KB is read; only its error fields named below are ever used.
async function errorJson(res) {
  try {
    const reader = res.body?.getReader();
    if (!reader) return null;
    const chunks = [];
    let size = 0;
    while (size < ERROR_READ_MAX) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
    reader.cancel().catch(() => {});
    const bytes = new Uint8Array(size);
    let at = 0;
    for (const c of chunks) { bytes.set(c, at); at += c.byteLength; }
    return JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    return null;
  }
}
/** error.type of a failed answer ('' when it has none): Anthropic's and OpenAI's shape. */
async function errorType(res) {
  const type = (await errorJson(res))?.error?.type;
  return typeof type === 'string' ? type : '';
}

// Google's shape, as its API answered on 2026-12-24: { error: { code, status, details: [{ reason }] } }, and the same inside a
// one-item list from the interactions address. A wrong or deleted key is HTTP 400 with status INVALID_ARGUMENT and the reason
// API_KEY_INVALID, so the HTTP status alone would call it a bad request.
const GOOGLE_STATUS = { UNAUTHENTICATED: 'key', PERMISSION_DENIED: 'key', RESOURCE_EXHAUSTED: 'limit', NOT_FOUND: 'model', UNAVAILABLE: 'busy', INTERNAL: 'busy', DEADLINE_EXCEEDED: 'busy' };
const GOOGLE_KEY_REASONS = ['API_KEY_INVALID', 'API_KEY_SERVICE_BLOCKED', 'API_KEY_HTTP_REFERRER_BLOCKED', 'API_KEY_IP_ADDRESS_BLOCKED', 'API_KEY_ANDROID_APP_BLOCKED', 'API_KEY_IOS_APP_BLOCKED'];
/** The reason for Gemini's failed answer, from its HTTP status and Google's own error fields (never from its words). */
export async function geminiReason(res) {
  const body = await errorJson(res);
  const error = (Array.isArray(body) ? body[0] : body)?.error;
  const details = Array.isArray(error?.details) ? error.details : [];
  if (details.some((d) => GOOGLE_KEY_REASONS.includes(d?.reason))) return 'key';
  if (typeof error?.status === 'string' && Object.hasOwn(GOOGLE_STATUS, error.status)) return GOOGLE_STATUS[error.status];
  return reasonOf(res.status);
}

const BY_TYPE = {
  authentication_error: 'key', permission_error: 'key', billing_error: 'credit', insufficient_quota: 'credit', not_found_error: 'model',
  rate_limit_error: 'limit', overloaded_error: 'busy', api_error: 'busy', timeout_error: 'busy', server_error: 'busy',
};
/** The reason for a failed answer, from its HTTP status and error.type alone (never from its words). */
export function reasonOf(status, type = '') {
  if (Object.hasOwn(BY_TYPE, type)) return BY_TYPE[type];
  if (status === 401 || status === 403) return 'key';
  if (status === 402) return 'credit';
  if (status === 404) return 'model';
  if (status === 429) return 'limit';
  if (status >= 500) return 'busy';
  if (status >= 300 && status < 400) return 'connection';
  return 'request';
}

// The provider's body as the answer's body, byte for byte. Nothing of the provider's headers but the content type.
function passOn(res, provider, model, fallbackType) {
  return new Response(res.body, {
    status: 200,
    headers: {
      'content-type': res.headers.get('content-type') || fallbackType,
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      'x-ai-provider': provider,
      'x-ai-model': model,
    },
  });
}

/** The body of a Claude request. No sampling settings, no thinking field, no prefill, no tool_choice: the model's defaults. */
export function claudeBody(model, p, withFallbacks) {
  return {
    model,
    max_tokens: p.maxTokens,
    stream: true,
    system: p.system,
    messages: [{ role: 'user', content: p.user }],
    output_config: p.schema ? { effort: p.effort, format: { type: 'json_schema', schema: p.schema } } : { effort: p.effort },
    ...(withFallbacks ? { fallbacks: 'default' } : {}),
  };
}

export function openaiBody(model, p) {
  return {
    model,
    messages: [{ role: 'developer', content: p.system }, { role: 'user', content: p.user }],
    stream: true,
    max_completion_tokens: p.maxTokens,
    reasoning_effort: p.effort,
    ...(p.schema ? { response_format: { type: 'json_schema', json_schema: { name: p.schemaName, schema: p.schema, strict: true } } } : {}),
  };
}

export function geminiBody(model, text, shape) {
  return {
    model,
    input: [{ type: 'text', text }],
    response_format: { type: 'image', mime_type: 'image/jpeg', aspect_ratio: shape, image_size: '1K' },
    generation_config: { thinking_level: 'minimal' },
  };
}

// One writer: { res } with a stream that has started, or { reason, final } (final: the second writer is not tried).
async function askClaude(env, key, model, p) {
  const send = (withFallbacks) => ask(env, CLAUDE_URL, {
    method: 'POST',
    headers: {
      'x-api-key': key,
      'anthropic-version': CLAUDE_VERSION,
      'content-type': 'application/json',
      ...(withFallbacks ? { 'anthropic-beta': CLAUDE_FALLBACK_BETA } : {}),
    },
    body: JSON.stringify(claudeBody(model, p, withFallbacks)),
  }, TEXT_TIMEOUT_MS);
  let res;
  try {
    res = await send(true);
    if (res.status === 400) {
      // the beta, or "fallbacks" for this model, may be what was refused: once more without either
      drop(res);
      res = await send(false);
    }
  } catch {
    return { reason: 'connection', final: false };
  }
  if (res.status === 200) return { res };
  if (res.status === 400) {
    drop(res);
    return { reason: 'request', final: true };
  }
  return { reason: reasonOf(res.status, await errorType(res)), final: false };
}

async function askOpenai(env, key, model, p) {
  let res;
  try {
    res = await ask(env, OPENAI_URL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify(openaiBody(model, p)),
    }, TEXT_TIMEOUT_MS);
  } catch {
    return { reason: 'connection' };
  }
  if (res.status === 200) return { res };
  return { reason: reasonOf(res.status, await errorType(res)) };
}

const failed = (tried) => refuse(502, 'provider_failed', failureMessage(tried[0].provider, tried[0].reason), { reason: tried[0].reason, provider: tried[0].provider, tried });

// ---------- POST /v1/ai/text ----------

export async function aiTextRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  if (!(await mayUse(env, user))) return refuse(403, 'forbidden', MESSAGES.forbidden);
  const checked = checkText(await readJson(request, BODY_LIMIT));
  if (checked.fields) return json({ error: 'invalid', fields: checked.fields }, 422);
  const { tool, input, avoid } = checked;
  const claudeKey = await keyOf(env, 'ANTHROPIC_API_KEY');
  const openaiKey = await keyOf(env, 'OPENAI_API_KEY');
  if (!claudeKey && !openaiKey) return refuse(409, 'not_set_up', MESSAGES.noWriter);
  if (avoid === 'claude' && !openaiKey) return refuse(409, 'not_set_up', MESSAGES.noSecond);
  await limit(env, user, 'aitext');
  await limit(env, user, 'aitextday');

  const site = siteOf(env);
  const prompt = textPrompt(kindOf(env), tool, input);
  const tried = [];
  if (claudeKey && avoid !== 'claude') {
    const model = await aiSetting(env, 'AI_CLAUDE_MODEL');
    const r = await askClaude(env, claudeKey, model, prompt);
    if (r.res) {
      await audit(env, user.id, 'ai.text', `site:${site}`, { tool, provider: 'claude', model, site });
      return passOn(r.res, 'claude', model, 'text/event-stream');
    }
    tried.push({ provider: 'claude', reason: r.reason });
    if (r.final || !openaiKey) {
      await audit(env, user.id, 'ai.text_failed', `site:${site}`, { tool, site, tried });
      return failed(tried);
    }
  }
  const model = await aiSetting(env, 'AI_OPENAI_MODEL');
  const r = await askOpenai(env, openaiKey, model, prompt);
  if (r.res) {
    await audit(env, user.id, 'ai.text', `site:${site}`, { tool, provider: 'openai', model, site, ...(tried.length ? { after: tried } : {}) });
    return passOn(r.res, 'openai', model, 'text/event-stream');
  }
  tried.push({ provider: 'openai', reason: r.reason });
  await audit(env, user.id, 'ai.text_failed', `site:${site}`, { tool, site, tried });
  return failed(tried);
}

// ---------- POST /v1/ai/image ----------

export async function aiImageRoute(request, _m, env) {
  const { user } = await requireSession(env, request);
  if (!(await mayUse(env, user))) return refuse(403, 'forbidden', MESSAGES.forbidden);
  const kind = kindOf(env);
  // a wildlife picture can only be used through the picture library, which is the owner's and the admins' (sites.js
  // FEATURE_ROLES.media): nobody else is to make, and be charged for, a picture they could not use
  if (kind === 'wildlife' && !PICTURE_ROLES_WILDLIFE.includes(user.role)) return refuse(403, 'forbidden', MESSAGES.forbidden);
  const input = checkImage(kind, await readJson(request, BODY_LIMIT));
  if (input.fields) return json({ error: 'invalid', fields: input.fields }, 422);
  const key = await keyOf(env, 'GEMINI_API_KEY');
  if (!key) return refuse(409, 'not_set_up', MESSAGES.noPictures);
  await limit(env, user, 'aiimage');
  await limit(env, user, 'aiimageday');

  const site = siteOf(env);
  const model = await aiSetting(env, 'AI_IMAGE_MODEL');
  const detail = { tool: 'image', use: input.use, shape: input.shape, provider: 'gemini', model, site };
  let res = null;
  let reason = 'connection';
  try {
    res = await ask(env, GEMINI_URL, {
      method: 'POST',
      headers: { 'x-goog-api-key': key, 'Content-Type': 'application/json', 'Api-Revision': GEMINI_REVISION },
      body: JSON.stringify(geminiBody(model, imagePrompt(kind, input), input.shape)),
    }, IMAGE_TIMEOUT_MS);
  } catch {
    res = null;
  }
  if (res?.status === 200) {
    await audit(env, user.id, 'ai.image', `site:${site}`, detail);
    return passOn(res, 'gemini', model, 'application/json');
  }
  if (res) {
    reason = await geminiReason(res); // reads at most 8 KB of the answer and lets the rest go
  }
  const tried = [{ provider: 'gemini', reason }];
  await audit(env, user.id, 'ai.image_failed', `site:${site}`, { tool: 'image', site, tried });
  return failed(tried);
}
