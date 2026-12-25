// Server calls from main. The session token lives here (and, when the OS can protect it, in the vault); it is added to
// requests in main and never sent to the renderer. Passwords arrive from the renderer once, are turned into keys here
// (kdf.ts) and dropped. Only routes in ROUTES can be called; params and body are checked before any request.
//
// Sign-in takes steps (owner's decisions 2026-12-09): the password, then the authenticator OTP (or a backup OTP), then
// the email OTP only on a new device. login()/acceptInvite() derive the key and ask the server, which answers
// otp_needed with a challenge and the stage; main keeps the key and the challenge in memory (one flow, at most FLOW_MS)
// so the renderer sends one OTP at a time (submitCodes), can ask for a new email OTP (resendCode) or give up
// (cancelSignIn). The flow ends on success, a lockout, an expired step, cancel, lock or sign-out, or after FLOW_MS.
// The server may also lock a session that was idle for over an hour (401 locked: the app locks, the password opens
// it) and ends it 24 hours after the full sign-in (401 session_ended, reason daily).
import { withSite, featureOfPath, sitesAnswer, SITE_ID_RE, type SiteInfo, type SiteState } from './sitePaths';
import { CAPS, PASSWORD_UNITS, cpLen } from '../shared/caps';
import { z } from 'zod';
import { ROUTES, MEDIA_MAX, isRouteName, buildPath, type RouteName, type RouteDef } from './routes';
import { deriveKey, checkKdf } from './kdf';
import { checkPassword } from '../renderer/lib/passwordPolicy';
import { plainText } from '../renderer/lib/format';
import type { Vault } from './vault';
import { EVENTS, type AppEvent, type AppState, type CallResult, type OtpInput, type OtpStep, type TempStep } from '../shared/ipc';

export const MAX_RESPONSE = 2 * 1024 * 1024;
export const TIMEOUT_MS = 20_000;
/** A file (a video is up to 8 MB) or a publish (several steps with GitHub) may take longer: on a slow line 20 s always failed. */
export const SLOW_TIMEOUT_MS = 180_000;
const SLOW_ROUTES = new Set(['drafts.publish', 'posts.unpublish', 'posts.delete', 'site.put']);
/** NECTA Results: a check waits for NECTA's own pages; a preview and a publish prepare files first. */
const OWN_TIMEOUT: Readonly<Record<string, number>> = Object.freeze({ 'necta.check': 25_000, 'necta.preview': 60_000, 'necta.publish': 60_000 });
export const timeoutFor = (name: string, raw: unknown): number => (Object.hasOwn(OWN_TIMEOUT, name) ? OWN_TIMEOUT[name] : raw || SLOW_ROUTES.has(name) ? SLOW_TIMEOUT_MS : TIMEOUT_MS);
/** How long main keeps a sign-in flow's key and challenge (the server keeps a challenge at most 20 minutes). */
export const FLOW_MS = 20 * 60 * 1000;
const MAX_PASSWORD = CAPS.password; // code points of the NFC form (cpLen), see shared/caps
/** The longest piece of server text that reaches the renderer. */
export const ERROR_TEXT_MAX = 300;
// cut by code points, so a surrogate pair is never split
const cleanText = (s: string): string => [...plainText(s)].slice(0, ERROR_TEXT_MAX).join('');
/** Every string inside an error answer, arrays and nested objects too, made safe to show. */
export function cleanDeep(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return cleanText(v);
  if (depth > 6 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.slice(0, 200).map((x) => cleanDeep(x, depth + 1));
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[cleanText(k).slice(0, 60)] = cleanDeep(x, depth + 1);
  return o;
}
/** A success answer: only what can make text read backwards or look like something else (direction overrides and isolates, tag
 * characters) is removed from its strings. Line breaks, tabs and joiners stay: a post body is real text. */
const DECEPTIVE = new RegExp('[' + ['\u202a-\u202e', '\u2066-\u2069', '\u{e0000}-\u{e007f}'].join('') + ']', 'gu');
export function cleanData(v: unknown, depth = 0): unknown {
  if (typeof v === 'string') return v.replace(DECEPTIVE, '');
  if (depth > 20 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => cleanData(x, depth + 1));
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = cleanData(x, depth + 1);
  return o;
}
/** Answer keys that hold a post's own text (the two versions in a conflict). */
const POST_TEXT_KEYS: ReadonlySet<string> = new Set(['draft', 'live']);
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** 401 answers that mean "a wrong password or OTP", not "this session is gone". */
const NOT_SIGNED_OUT = new Set([
  'sign_in_failed', 'otp_needed', 'totp_wrong', 'totp_used', 'backup_wrong', 'email_otp_wrong', 'email_otp_expired', 'challenge_expired',
  'unlock_failed',
]);
/** Refusals after which a sign-in step may be tried again; anything else ends the flow. */
const KEEP_FLOW = new Set(['totp_wrong', 'totp_used', 'backup_wrong', 'email_otp_wrong', 'network', 'timeout']);

/** The event for a 401 that ended the session: why it ended (deactivated, device removed, the daily limit, too many
 * wrong unlocks), else signedOut. */
function endedEvent(error: string, reason: unknown): AppEvent {
  if (error === 'account_off') return EVENTS.accountOff;
  if (error === 'device_removed') return EVENTS.deviceRemoved;
  if (error === 'session_ended' && reason === 'daily') return EVENTS.sessionDaily;
  if (error === 'session_ended' && reason === 'unlock') return EVENTS.sessionUnlock;
  return EVENTS.signedOut;
}

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ApiDeps {
  baseUrl: string | null;
  fetch: FetchLike;
  vault: Pick<Vault, 'save' | 'load' | 'clear' | 'canRemember'>;
  emit: (event: AppEvent) => void;
  /** This computer's name for the server (already cleaned, at most 80 characters). */
  device: string;
  /** This computer's id (device.ts); never sent to the renderer. */
  deviceId: () => Promise<string>;
  derive?: typeof deriveKey;
  now?: () => number;
}

/** A sign-in or invite acceptance waiting for its next OTP (or, on a first run, for the temporary password). */
type Flow = {
  kind: 'login' | 'accept';
  /** What the person typed to name the account: a username, or the email of an account that has none. Sent as typed. */
  email: string;
  invite?: string;
  key: string;
  /** The server's challenge; null until it answered one (an invite whose first email had to wait has none). */
  challenge: string | null;
  /** Which OTP the server waits for: 'totp' (authenticator OTP or backup OTP) or 'email'. */
  stage: 'totp' | 'email' | 'temp' | null;
  /** What passed the 'totp' stage (sent at it, kept unless refused). */
  factor: 'totp' | 'backup' | null;
  /** The email OTP could not be sent for a passing reason: the other OTP may stand in for it. */
  hatch: boolean;
  /** The email OTP was asked for once by main itself (the server's "an email OTP comes next, nothing sent yet"). */
  autoSent: boolean;
  /** The kind of the last OTP sent (a backup OTP that stood in for the email OTP counts as a backup sign-in). */
  last: keyof OtpInput | null;
  until: number;
};

type Fail = Extract<CallResult, { ok: false }>;
const fail = (status: number, error: string): Fail => ({ ok: false, status, error });

/** The CMS server origin: the build-time CMS_URL; in development (not packaged) an env CMS_URL may override it.
 * Only https, or http on localhost / 127.0.0.1; no user name or password. Null when none is usable. */
export function cmsBaseUrl(buildUrl: string | undefined, isPackaged: boolean, envUrl: string | undefined): string | null {
  const ok = (s: string | undefined): string | null => {
    if (!s) return null;
    try {
      const u = new URL(s);
      if (u.username || u.password) return null;
      if (u.protocol === 'https:') return u.origin;
      if (u.protocol === 'http:' && (u.hostname === '127.0.0.1' || u.hostname === 'localhost')) return u.origin;
      return null;
    } catch {
      return null;
    }
  };
  return (!isPackaged && ok(envUrl)) || ok(buildUrl);
}

/** The body as bytes, or null when it is bigger than `max` (the rest is not read). */
async function readCapped(res: Response, max: number): Promise<Uint8Array | null> {
  const announced = Number(res.headers.get('content-length'));
  if (Number.isFinite(announced) && announced > max) {
    await res.body?.cancel().catch(() => {});
    return null;
  }
  if (!res.body) return new Uint8Array(0);
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.byteLength;
  }
  return out;
}

const parseJson = (bytes: Uint8Array): unknown => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));

/** Zod errors name only the paths that failed, never the values (a body may hold a password). */
function check<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const r = schema.safeParse(value);
  if (!r.success) throw new Error(`bad_${what}: ${r.error.issues.map((i) => i.path.join('.') || '(root)').join(', ')}`);
  return r.data;
}

const password = (min: number) =>
  z.string().refine((s) => [...s].length >= min && s.length <= PASSWORD_UNITS && cpLen(s) <= MAX_PASSWORD, min > 1 ? 'password_too_short' : 'password_missing');
/** A NEW password (first run, a reset, change password, an invitation): the policy is checked here, in main, before any
 * key is derived. The server only ever sees a key, so this is the one place the format is enforced. */
const newPassword = z.string().max(PASSWORD_UNITS).refine((s) => cpLen(s) <= MAX_PASSWORD, 'password_too_long');
const weak = (pw: string): boolean => !checkPassword(pw).allMet;
const WEAK = (): CallResult => fail(400, 'password_weak');
const emailArg = z.string().trim().min(3).max(254);
const otpArg = z.string().max(CAPS.backupOtp).optional();
const otpInput = z
  .strictObject({ emailOtp: z.string().max(CAPS.otp).optional(), totp: z.string().max(CAPS.otp).optional(), backup: z.string().max(CAPS.backupOtp).optional() })
  .refine((c) => [c.emailOtp, c.totp, c.backup].filter((v) => v !== undefined).length === 1, 'one_otp');
const otpNeeded = z.object({
  error: z.literal('otp_needed'),
  challenge: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  stage: z.enum(['totp', 'email']),
  need: z.object({ totp: z.boolean(), email: z.boolean() }).optional(),
  maskedEmail: z.string().max(260).optional(),
  expiresIn: z.number().int().min(0).max(3600).optional(),
  resendIn: z.number().int().min(0).max(3600).optional(),
});
/** An OTP as the server reads it: upper case, spaces and dashes left out (the authenticator OTP is digits anyway). */
const normOtp = (s: string) => s.toUpperCase().replace(/[\s-]+/g, '');
const optOtp = (s: string | undefined) => (s === undefined ? undefined : normOtp(s));
const saltAnswer = z.object({ salt: z.string(), kdf: z.unknown() });
const signInAnswer = z.object({ token: z.string().regex(TOKEN_RE), me: z.unknown() });
const meAnswer = z.object({ email: z.string().min(3), username: z.string().min(3).nullable().optional() });
/** The name that reaches this account: its username, or its email when it has none (the server reaches an account by one only). */
const idOf = (m: { email: string; username?: string | null }): string => m.username || m.email;
const tempAnswer = z.object({
  stage: z.literal('temp_password'),
  maskedEmail: z.string().max(260),
  expiresIn: z.number().int().min(0).max(172800),
  resendIn: z.number().int().min(0).max(3600),
});
const tempDone = z.object({ ok: z.literal(true), username: z.string().nullable().optional() });
const pairingAnswer = z.object({
  id: z.string().max(64), poll: z.string().max(64), url: z.string().max(500), number: z.string().regex(/^[0-9]{6}$/), expiresIn: z.number().int().min(1).max(600),
  label: z.string().max(120).optional(), from: z.object({ place: z.string().max(120), browser: z.string().max(120), at: z.number() }).optional(),
});
const unlockEmail = z.string().trim().min(3).max(254).optional();

export function createApi({ baseUrl, fetch, vault, emit, device, deviceId, derive = deriveKey, now = Date.now }: ApiDeps) {
  let token: string | null = null;
  let locked = false;
  let account: string | null = null; // the signed-in email, once known (unlock needs it while the server says locked)
  let busy = false; // a password flow (Argon2id) or a code step is running; a second one is refused, never queued
  let flow: Flow | null = null; // the sign-in waiting for its codes (key and challenge stay here, in main)
  let flowTimer: ReturnType<typeof setTimeout> | null = null; // drops the flow after FLOW_MS
  let pk: { id: string; poll: string; challenge: string | null; until: number } | null = null; // the passkey sign-in's pairing
  let add: { id: string; poll: string } | null = null; // the pairing of a passkey being ADDED (Account): its poll secret stays here too
  let site: string | null = null; // the website the person works on (sitePaths.ts); null while the server has given no list
  let sites: SiteInfo[] = []; // what GET /v1/sites last answered: the only ids that can be chosen
  let home: string | null = null; // the server's first website (its drafts, cursors and keys are the ones from before there were several)
  // Two websites, never mixed. `turn` goes up every time the website changes (or is forgotten). A call is addressed to the website
  // chosen when it was MADE, a call made for an earlier turn is refused before anything is sent, and an answer that arrives after the
  // turn moved is not handed over (test/siteTurn.test.ts). No screen can get around this: it is decided here.
  let turn = 0;
  // Whether the server has been asked which websites this sign-in has, and answered (a list, or "no list" from an older
  // server). Until then NOTHING is sent to a website's own address: the app does not know yet whether this person works on the
  // first website at all, or was last on another one.
  let listed = false;
  // Goes up at every sign-out. An answer to a question asked before a sign-out belongs to the person before and is thrown away
  // (the list of websites above all: it must never reach the next person on this computer).
  let era = 0;
  const setSite = (next: string | null, list: SiteInfo[]) => {
    if (next !== site) turn += 1;
    site = next;
    sites = list;
  };
  const siteChanged = (): Fail => fail(0, 'site_changed');
  let gen = 0; // bumped by every end of a flow (cancel, lock, sign-out): a derivation started earlier is dropped

  /** Ends the open flow (its key and challenge leave memory) and anything still on its way to start one. */
  function endFlow(): void {
    flow = null;
    gen++;
    if (flowTimer) clearTimeout(flowTimer);
    flowTimer = null;
  }

  /** The answer of passkey.begin carries the pairing's id and poll secret: they stay here and the screen gets the rest. */
  function keepAdd(name: RouteName, r: CallResult): CallResult {
    if (name !== 'passkey.begin') return r;
    add = null;
    if (!r.ok) return r;
    const a = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{22}$/), poll: z.string().regex(/^[A-Za-z0-9_-]{43}$/) }).safeParse(r.data);
    if (!a.success) return fail(0, 'bad_answer');
    add = { id: a.data.id, poll: a.data.poll };
    const { id: _id, poll: _poll, ...rest } = r.data as Record<string, unknown>;
    return { ok: true, data: rest };
  }

  function setFlow(f: Flow): void {
    endFlow();
    flow = f;
    flowTimer = setTimeout(() => {
      if (flow === f) endFlow();
    }, FLOW_MS);
    (flowTimer as { unref?: () => void }).unref?.();
  }

  /** Runs one password flow at a time: a renderer cannot pile up key derivations. */
  async function exclusive(fn: () => Promise<CallResult>): Promise<CallResult> {
    if (busy) return fail(0, 'busy');
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  }

  /** `tell`: the event for the windows (signedOut, or why the session ended), or false for none. */
  async function forget(tell: AppEvent | false) {
    era += 1;
    token = null;
    locked = false;
    account = null;
    add = null;
    setSite(null, []);
    home = null;
    listed = false;
    endFlow();
    await vault.clear().catch(() => {});
    if (tell) emit(tell);
  }

  async function startSession(t: string) {
    token = t;
    locked = false;
    if (vault.canRemember()) await vault.save(t).catch(() => {});
  }

  /** One request for a checked route. Never throws: every problem is an answer. */
  /** `tok`: the session to use (default the current one). A 401 signs out only while that session is still current.
   * `at`: the website the call is for (default the one chosen now); `call` passes the one chosen when the call was made. */
  async function send(name: RouteName, params: Record<string, unknown>, body: unknown, tok: string | null = token, at: string | null = site): Promise<CallResult> {
    const def: RouteDef = ROUTES[name];
    if (!baseUrl) return fail(0, 'no_server');
    if (def.auth && !tok) return fail(401, 'signed_out');
    const headers = new Headers({ accept: def.bytes ? 'image/webp' : 'application/json' });
    if (def.auth) headers.set('authorization', `Bearer ${tok}`);
    // the pairing's poll secret travels in a header, never in the address
    if (name === 'passkey.poll') {
      const { poll, ...rest } = params as { poll?: string };
      if (typeof poll === 'string') headers.set('x-poll', poll);
      params = rest;
    }
    let payload: BodyInit | undefined;
    if (body !== undefined) {
      if (def.raw) {
        const ext = String(params.name ?? '').split('.').pop();
        headers.set('content-type', def.raw === 'by-name' ? (ext === 'webm' ? 'video/webm' : ext === 'mp4' ? 'video/mp4' : 'image/webp') : def.raw);
        payload = body as Uint8Array<ArrayBuffer>;
      } else {
        headers.set('content-type', 'application/json');
        payload = JSON.stringify(body);
      }
    }
    let res: Response;
    try {
      res = await fetch(baseUrl + buildPath(withSite(def.path, at), params), {
        method: def.method,
        headers,
        body: payload,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(timeoutFor(name, def.raw)),
      });
    } catch (e) {
      return fail(0, (e as Error)?.name === 'TimeoutError' ? 'timeout' : 'network');
    }
    let bytes: Uint8Array | null;
    try {
      bytes = await readCapped(res, MAX_RESPONSE);
    } catch {
      return fail(res.status, 'network');
    }
    if (bytes === null) return fail(res.status, 'too_large');

    if (res.ok) {
      if (res.status === 204 || bytes.byteLength === 0) return { ok: true, data: null };
      if (def.bytes) return { ok: true, data: bytes };
      let data: unknown;
      try {
        data = parseJson(bytes);
      } catch {
        return fail(res.status, 'bad_answer');
      }
      if (name === 'me.get' && tok === token) {
        const a = meAnswer.safeParse(data);
        if (a.success) account = idOf(a.data);
      }
      return { ok: true, data: cleanData(data) };
    }

    return refusal(def, res, bytes, tok);
  }

  /** A refused answer (not 2xx) as what the caller gets: the server's error id and what it said, made safe to show. A 401 that
   * means the session is gone signs the app out (or locks it), as long as that session is still the current one. */
  async function refusal(def: RouteDef, res: Response, bytes: Uint8Array, tok: string | null): Promise<Fail> {
    let answer: Record<string, unknown> = {};
    try {
      const v = parseJson(bytes);
      if (v && typeof v === 'object' && !Array.isArray(v)) answer = v as Record<string, unknown>;
    } catch {
      /* not JSON: the status says enough */
    }
    const error = typeof answer.error === 'string' ? answer.error : `http_${res.status}`;
    if (res.status === 401 && def.auth && tok === token && token) {
      if (error === 'locked') {
        // idle for over an hour: the server keeps the session but takes only the password (unlock) or sign-out
        endFlow();
        add = null;
        if (!locked) {
          locked = true;
          emit(EVENTS.locked);
        }
      } else if (!NOT_SIGNED_OUT.has(error)) {
        await forget(endedEvent(error, answer.reason));
      }
    }
    const { ok: _ok, status: _status, error: _error, fields, ...rest } = answer;
    // what the server says is shown as text: control and bidi characters out, at most ERROR_TEXT_MAX characters each (Electron review M6)
    // the two versions of a post in a 409 live_changed answer are real text (line breaks matter): they are cleaned like a success answer
    const cleanRest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rest)) cleanRest[cleanText(k).slice(0, 60)] = POST_TEXT_KEYS.has(k) ? cleanData(v) : cleanDeep(v);
    const out: Fail = { ...cleanRest, ok: false, status: res.status, error: cleanText(error) };
    // Retry-After (whole seconds, 1 to 86,400) when the answer's own body did not say: a 429 tells the person how long to wait
    const header = Number(res.headers.get('retry-after'));
    if (typeof out.retryAfter !== 'number' && Number.isInteger(header) && header >= 1 && header <= 86_400) out.retryAfter = header;
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      const f: Record<string, string> = {};
      for (const [k, v] of Object.entries(fields)) if (typeof v === 'string') f[cleanText(k).slice(0, 60)] = cleanText(v);
      out.fields = f;
    }
    return out;
  }

  /** The key for `pw` with this account's salt (from the server, with KDF parameters checked). `who` is the name as typed. */
  async function keyFor(who: string, pw: string): Promise<{ key: string } | { fail: CallResult }> {
    const s = await send('auth.salt', {}, { identifier: who });
    if (!s.ok) return { fail: s };
    const a = saltAnswer.safeParse(s.data);
    if (!a.success) return { fail: fail(0, 'bad_answer') };
    try {
      return { key: await derive(pw, a.data.salt, checkKdf(a.data.kdf)) };
    } catch {
      return { fail: fail(0, 'bad_answer') };
    }
  }

  /** The signed-in user's email: known since the sign-in or the last me, else read from the server. While the server
   * holds the session locked it answers nothing but unlock: then `typed` (from the lock screen) is used, or need_email. */
  async function myEmail(typed?: string): Promise<{ email: string } | { fail: CallResult }> {
    if (account) return { email: account };
    const me = await send('me.get', {}, undefined);
    if (!me.ok) {
      if (me.status === 401 && me.error === 'locked') return typed ? { email: typed } : { fail: fail(0, 'need_email') };
      return { fail: me };
    }
    const a = meAnswer.safeParse(me.data);
    return a.success ? { email: idOf(a.data) } : { fail: fail(0, 'bad_answer') };
  }

  /** Ends the current session: forgotten here at once (memory and vault), then the server is told (best effort). */
  async function signOut(): Promise<CallResult> {
    const old = token;
    await forget(false);
    return send('auth.logout', {}, undefined, old);
  }

  /** The open flow, or null when there is none or its time is up (then it is dropped). */
  function liveFlow(): Flow | null {
    if (flow && now() > flow.until) endFlow();
    return flow;
  }

  /** One request of a flow: the kept key and invitation key, this device, plus `extra` (a challenge and an OTP, or
   * nothing). Turns the answer into what the renderer may see and keeps or ends the flow. */
  async function flowStep(f: Flow, extra: Record<string, unknown>): Promise<CallResult> {
    const route = f.kind === 'login' ? 'auth.login' : 'setup.accept';
    const id = await deviceId();
    const base: Record<string, unknown> = { identifier: f.email, ...(f.invite !== undefined ? { code: f.invite } : {}), key: f.key, deviceId: id };
    if (device) base.deviceName = device;
    const body = check(ROUTES[route].body!, { ...base, ...extra }, 'body');
    const r = await send(route, {}, body);
    if (flow !== f) {
      // cancelled, locked or replaced while the request ran: a session the server started anyway is ended at once
      const late = r.ok ? signInAnswer.safeParse(r.data) : null;
      if (late?.success) await send('auth.logout', {}, undefined, late.data.token);
      return fail(0, 'flow_gone');
    }
    if (r.ok) {
      // the first run: the right initial password made the server email a temporary password (no token yet)
      const t = f.kind === 'login' ? tempAnswer.safeParse(r.data) : null;
      if (t?.success) {
        f.stage = 'temp';
        const step: TempStep = { step: 'temp', maskedEmail: t.data.maskedEmail, expiresIn: t.data.expiresIn, resendIn: t.data.resendIn };
        return { ok: true, data: step };
      }
      endFlow();
      const a = signInAnswer.safeParse(r.data);
      if (!a.success) return fail(0, 'bad_answer');
      await startSession(a.data.token);
      const m = meAnswer.safeParse(a.data.me);
      if (m.success) account = idOf(m.data);
      return { ok: true, data: { me: a.data.me, usedBackup: f.factor === 'backup' || f.last === 'backup' } };
    }
    if (r.error === 'otp_needed') {
      const a = otpNeeded.safeParse(r);
      if (!a.success) {
        endFlow();
        return fail(0, 'bad_answer');
      }
      f.challenge = a.data.challenge;
      if (a.data.stage === 'totp') {
        f.stage = 'totp';
        const step: OtpStep = { step: 'totp', email: f.email, emailNext: a.data.need?.email ?? true };
        return { ok: true, data: step };
      }
      f.stage = 'email';
      const wasHatch = f.hatch;
      f.hatch = false;
      // the stand-in was refused (the mail window has passed): say so; the person asks for the email OTP (M-6)
      if (wasHatch && a.data.maskedEmail === undefined) return fail(401, 'hatch_closed');
      if (a.data.maskedEmail === undefined && !f.autoSent) {
        // "an email OTP comes next" with nothing sent yet (no authenticator yet, new device): ask for it once
        f.autoSent = true;
        return flowStep(f, { challenge: f.challenge });
      }
      const step: OtpStep = {
        step: 'email',
        email: f.email,
        masked: a.data.maskedEmail ?? '',
        expiresIn: a.data.expiresIn ?? 0,
        resendIn: a.data.resendIn ?? 0,
        sent: a.data.maskedEmail !== undefined,
      };
      return { ok: true, data: step };
    }
    if (r.error === 'otp_wait') {
      // no new email OTP may go out yet; a wait past the flow's end ends it now (L-9)
      f.stage = 'email';
      const wait = typeof r.retryAfter === 'number' ? r.retryAfter : 60;
      if (now() + wait * 1000 > f.until) {
        endFlow();
        return { ...r, flowEnded: true };
      }
      return r;
    }
    if (r.error === 'mail_unavailable') {
      if (f.kind === 'accept') {
        endFlow(); // an invite has no way in without the email
        return r;
      }
      f.stage = 'email';
      f.hatch = r.backupAllowed === true && f.factor !== null;
      return f.hatch ? { ...r, hatch: f.factor === 'backup' ? 'totp' : 'backup' } : r;
    }
    // the email OTP expired but the challenge lives on: a new one can be sent (M-3)
    if (r.error === 'email_otp_expired' && f.stage === 'email' && !f.hatch) return r;
    if (KEEP_FLOW.has(r.error)) {
      if (f.stage === 'totp' && r.error !== 'network' && r.error !== 'timeout') f.factor = null; // refused: nothing passed
      return r;
    }
    endFlow(); // anything else (an expired step, a lockout, a refused key, a bad request) ends the flow
    return r;
  }

  /** The first step of a sign-in or invite acceptance: the key is derived once and kept with the flow. */
  async function startFlow(f: Pick<Flow, 'kind' | 'email' | 'invite'>, pw: string): Promise<CallResult> {
    endFlow();
    if (token) await signOut(); // a new sign-in replaces the old session
    const started = gen;
    const k = await keyFor(f.email, pw);
    if ('fail' in k) return k.fail;
    // cancelled, locked or signed out while the key was being derived: the key is dropped, nothing is sent
    if (gen !== started) return fail(0, 'flow_gone');
    const next: Flow = { ...f, key: k.key, challenge: null, stage: null, factor: null, hatch: false, autoSent: false, last: null, until: now() + FLOW_MS };
    setFlow(next);
    return flowStep(next, {});
  }

  /** Whether the open step takes this OTP: the authenticator OTP or a backup OTP at 'totp'; at 'email' the email OTP,
   * or, after a passing mail failure, the OTHER one of the two (an invite takes only the email OTP). */
  function takes(f: Flow, kind: keyof OtpInput): boolean {
    if (!f.challenge) return false;
    if (f.kind === 'accept') return f.stage === 'email' && kind === 'emailOtp';
    if (f.stage === 'totp') return kind === 'totp' || kind === 'backup';
    if (f.stage === 'email') return f.hatch ? kind === (f.factor === 'backup' ? 'totp' : 'backup') : kind === 'emailOtp';
    return false;
  }

  return {
    /** The renderer's call: any non-internal route. THROWS for an unknown route or bad params/body (nothing is sent).
     * `madeFor`: the turn the caller believes it is in (see `turn` above). A call for a website's own address made for another
     * turn answers site_changed and sends nothing; without it (main's own callers) only the late-answer rule applies. */
    async call(name: RouteName, params?: unknown, body?: unknown, madeFor?: number): Promise<CallResult> {
      if (!isRouteName(name)) throw new Error('unknown_route');
      const def: RouteDef = ROUTES[name];
      if (def.internal) throw new Error('internal_route');
      if (madeFor !== undefined && !(Number.isSafeInteger(madeFor) && madeFor >= -1)) throw new Error('bad_arguments: turn');
      // read NOW, before anything is awaited: the website this call is for
      const here = site;
      const was = turn;
      const scoped = featureOfPath(def.path) !== null;
      const late = (r: CallResult): CallResult => (scoped && turn !== was ? siteChanged() : r);
      const p = check(def.params, params ?? {}, 'params') as Record<string, unknown>;
      let b: unknown;
      if (def.body) b = check(def.body, body, 'body');
      else if (body !== undefined && body !== null) throw new Error('bad_body: no body expected');
      if (name === 'media.put' && String(p.name).endsWith('.webp') && (b as Uint8Array).byteLength > MEDIA_MAX) throw new Error('bad_body: picture too big');
      if (name === 'auth.logout') return signOut(); // the one call allowed while locked; always forgets locally
      if (locked) return fail(423, 'locked');
      if (scoped && (!listed || (madeFor !== undefined && madeFor !== was))) return siteChanged();
      if (name === 'passkey.poll') {
        // the pairing's id and poll secret are kept here; the screen asks with nothing and learns only the status
        if (!add) return fail(0, 'flow_gone');
        const cur = add;
        const r = await send(name, { id: cur.id, poll: cur.poll }, undefined);
        if (!r.ok) {
          if (r.status !== 0 && r.error !== 'network' && r.error !== 'timeout' && add === cur) add = null; // a refusal ends the pairing
          return r;
        }
        const st = (r.data as { status?: unknown } | null)?.status;
        if (add === cur && st !== 'wait') add = null;
        return r;
      }
      // a change of the sign-in name or of the email changes what reaches the account: the name kept for the next key is renewed
      const renew = async (r: CallResult): Promise<CallResult> => {
        if (r.ok && (name === 'me.username' || name === 'me.emailConfirm')) {
          const m = meAnswer.safeParse(r.data);
          if (m.success) account = idOf(m.data);
        }
        return r;
      };
      if (def.passwordKey && b && typeof (b as { password?: unknown }).password === 'string') {
        const { password: pw, ...restBody } = b as { password: string } & Record<string, unknown>;
        return exclusive(async () => {
          const me = await myEmail();
          if ('fail' in me) return me.fail;
          const k = await keyFor(me.email, pw);
          if ('fail' in k) return k.fail;
          return late(keepAdd(name, await renew(await send(name, p, { ...restBody, key: k.key }, token, here))));
        });
      }
      return late(keepAdd(name, await renew(await send(name, p, b, token, here))));
    },

    /** An AI answer, for main's job runner alone (ai.ts; no IPC channel reaches this): the request of a `stream` route, and the
     * provider's body handed over UNREAD when the server said yes. THROWS for another route or a bad body (nothing is sent).
     * Like call(): addressed to the website chosen when it was made, refused for another turn, and `stale()` says, at any later
     * moment, that the answer is no longer this person's on this website (the website changed, the app locked, the session
     * ended): the runner then drops it. A refusal is read here (at most 64 KB) and answered as any refused call. */
    async stream(name: RouteName, body: unknown, madeFor: number, signal: AbortSignal): Promise<{ ok: true; res: Response; stale: () => boolean } | Fail> {
      if (!isRouteName(name) || !ROUTES[name].stream) throw new Error('unknown_route');
      const def: RouteDef = ROUTES[name];
      const here = site;
      const was = turn;
      const tok = token;
      const b = check(def.body!, body, 'body');
      if (locked) return fail(423, 'locked');
      if (!listed || madeFor !== was) return siteChanged();
      if (!baseUrl) return fail(0, 'no_server');
      if (!tok) return fail(401, 'signed_out');
      const stale = () => turn !== was || locked || token !== tok;
      let res: Response;
      try {
        res = await fetch(baseUrl + buildPath(withSite(def.path, here), {}), {
          method: def.method,
          headers: new Headers({ accept: def.stream === 'image' ? 'application/json' : 'text/event-stream, application/json', authorization: `Bearer ${tok}`, 'content-type': 'application/json' }),
          body: JSON.stringify(b),
          redirect: 'error',
          credentials: 'omit',
          cache: 'no-store',
          signal,
        });
      } catch {
        return fail(0, signal.aborted ? 'aborted' : 'network');
      }
      if (stale()) {
        await res.body?.cancel().catch(() => {});
        return turn !== was ? siteChanged() : fail(locked ? 423 : 401, locked ? 'locked' : 'signed_out');
      }
      if (res.ok) return { ok: true, res, stale };
      let bytes: Uint8Array | null;
      try {
        bytes = await readCapped(res, 64 * 1024);
      } catch {
        return fail(res.status, 'network');
      }
      return refusal(def, res, bytes ?? new Uint8Array(0), tok);
    },

    /** Sign-in, step 1: answers {step:'totp', email, emailNext}, {step:'email', ...} (no authenticator yet), {me}
     * (signed in), or a failure. */
    async login(email: unknown, pw: unknown): Promise<CallResult> {
      const e = check(emailArg, email, 'email');
      const p = check(password(1), pw, 'password');
      return exclusive(() => startFlow({ kind: 'login', email: e }, p));
    },

    /** Invite acceptance, step 1: like login; the email OTP is sent now and the password is set only after it. */
    async acceptInvite(email: unknown, invitation: unknown, pw: unknown): Promise<CallResult> {
      const e = check(emailArg, email, 'email');
      const c = normOtp(check(z.string().trim().min(1).max(CAPS.invitationKey), invitation, 'invitation'));
      const p = check(newPassword, pw, 'password');
      if (weak(p)) return WEAK();
      return exclusive(() => startFlow({ kind: 'accept', email: e, invite: c }, p));
    },

    /** The next step: exactly one OTP for the open flow. One the step does not take answers wrong_step (nothing sent). */
    async submitCodes(input: unknown): Promise<CallResult> {
      const c = check(otpInput, input, 'otp') as OtpInput;
      return exclusive(async () => {
        const f = liveFlow();
        if (!f) return fail(0, 'flow_gone');
        const kind = (['totp', 'backup', 'emailOtp'] as const).find((k) => c[k] !== undefined)!;
        if (!takes(f, kind)) return fail(0, 'wrong_step');
        if (f.stage === 'totp') f.factor = kind === 'backup' ? 'backup' : 'totp';
        f.last = kind;
        return flowStep(f, { challenge: f.challenge, [kind]: normOtp(c[kind]!) });
      });
    },

    /** Asks for a new email OTP (the server's own limits answer otp_wait). */
    async resendCode(): Promise<CallResult> {
      return exclusive(async () => {
        const f = liveFlow();
        if (!f) return fail(0, 'flow_gone');
        if (f.stage !== 'email' && f.stage !== 'temp') return fail(0, 'wrong_step');
        // an invite whose first email had to wait has no challenge yet: it starts again
        return flowStep(f, f.challenge ? { challenge: f.challenge } : {});
      });
    },

    /** Ends the open flow: its key and challenge are forgotten. */
    cancelSignIn(): void {
      endFlow();
      pk = null;
    },

    /** Passkey sign-in (the pairing lives here: the poll secret never reaches the renderer). ops: available, begin, poll,
     * deviceOtp (a computer this person never used: the email OTP still follows), cancel. */
    async passkey(op: unknown, arg?: unknown): Promise<CallResult> {
      if (op === 'cancel') {
        pk = null;
        add = null;
        return { ok: true, data: null };
      }
      if (op === 'available') {
        const r = await send('passkey.available', {}, undefined);
        const a = r.ok ? z.object({ available: z.boolean() }).safeParse(r.data) : null;
        return { ok: true, data: { available: !!a?.success && a.data.available } };
      }
      if (op === 'begin') {
        endFlow();
        if (token) await signOut();
        const id = await deviceId();
        const body = check(ROUTES['passkey.loginBegin'].body!, { deviceId: id, ...(device ? { deviceName: device } : {}) }, 'body');
        const r = await send('passkey.loginBegin', {}, body);
        if (!r.ok) return r;
        const a = pairingAnswer.safeParse(r.data);
        if (!a.success) return fail(0, 'bad_answer');
        pk = { id: a.data.id, poll: a.data.poll, challenge: null, until: now() + a.data.expiresIn * 1000 };
        return { ok: true, data: { url: a.data.url, number: a.data.number, expiresIn: a.data.expiresIn, label: a.data.label ?? '', from: a.data.from ?? null } };
      }
      if (!pk) return fail(0, 'flow_gone');
      const cur = pk;
      const finish = async (r: CallResult): Promise<CallResult> => {
        const a = r.ok ? signInAnswer.safeParse(r.data) : null;
        if (!a?.success) return r.ok ? fail(0, 'bad_answer') : r;
        if (pk !== cur) {
          await send('auth.logout', {}, undefined, a.data.token); // cancelled while the request ran
          return fail(0, 'flow_gone');
        }
        pk = null;
        await startSession(a.data.token);
        const m = meAnswer.safeParse(a.data.me);
        if (m.success) account = idOf(m.data);
        return { ok: true, data: { status: 'signed_in', me: a.data.me } };
      };
      if (op === 'poll') {
        const r = await send('passkey.loginPoll', {}, { id: cur.id, poll: cur.poll });
        if (!r.ok) {
          if (r.status !== 0 && r.error !== 'network' && r.error !== 'timeout') pk = null; // a refusal ends the pairing
          return r;
        }
        const st = (r.data as { status?: unknown } | null)?.status;
        if (st === 'wait') return { ok: true, data: { status: 'wait' } };
        if (st === 'expired' || st === 'failed') {
          pk = null;
          return { ok: true, data: { status: st } };
        }
        if (st === 'device_otp') {
          const ch = (r.data as { challenge?: unknown }).challenge;
          if (typeof ch !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(ch)) return fail(0, 'bad_answer');
          cur.challenge = ch;
          return { ok: true, data: { status: 'device_otp' } };
        }
        if (st === 'signed_in') return finish(r);
        return fail(0, 'bad_answer');
      }
      if (op === 'deviceOtp') {
        if (!cur.challenge) return fail(0, 'wrong_step');
        const emailOtp = arg === undefined || arg === null ? undefined : normOtp(check(z.string().max(CAPS.otp), arg, 'otp'));
        const id = await deviceId();
        const body = check(ROUTES['passkey.deviceOtp'].body!, { challenge: cur.challenge, deviceId: id, ...(device ? { deviceName: device } : {}), ...(emailOtp ? { emailOtp } : {}) }, 'body');
        const r = await send('passkey.deviceOtp', {}, body);
        if (!r.ok && r.error === 'otp_needed') {
          const masked = typeof r.maskedEmail === 'string' ? r.maskedEmail : '';
          return { ok: true, data: { status: 'email', masked } };
        }
        if (!r.ok && !['email_otp_wrong', 'email_otp_expired', 'otp_wait', 'mail_unavailable', 'rate_limited'].includes(r.error) && r.status !== 0 && r.status !== 429) pk = null; // a wait or a busy mail server keeps the sign-in
        return r.ok ? finish(r) : r;
      }
      return fail(0, 'bad_request');
    },

    /** Whether a sign-in is waiting for an OTP (for tests and the window hooks; never the key). */
    hasFlow: (): boolean => liveFlow() != null,

    /** The lock screen's password (and, when the app does not know the account, its email). 401 unlock_failed {left}
     * keeps the session; the 5th wrong one ends it (session_ended, reason unlock: send() signs out). */
    async unlock(pw: unknown, email?: unknown): Promise<CallResult> {
      const p = check(password(1), pw, 'password');
      const typed = check(unlockEmail, email ?? undefined, 'email');
      if (!token) return fail(401, 'signed_out');
      return exclusive(async () => {
        const me = await myEmail(typed);
        if ('fail' in me) return me.fail;
        const k = await keyFor(me.email, p);
        if ('fail' in k) return k.fail;
        const r = await send('auth.unlock', {}, { key: k.key });
        if (!r.ok) return r;
        locked = false;
        account = me.email;
        return { ok: true, data: null };
      });
    },

    async changePassword(current: unknown, next: unknown, totp?: unknown, backup?: unknown): Promise<CallResult> {
      const cur = check(password(1), current, 'password');
      const nxt = check(newPassword, next, 'new_password');
      const t = optOtp(check(otpArg, totp, 'totp'));
      const bk = optOtp(check(otpArg, backup, 'backup'));
      if (locked) return fail(423, 'locked');
      if (weak(nxt)) return WEAK();
      return exclusive(async () => {
        const me = await myEmail();
        if ('fail' in me) return me.fail;
        const a = await keyFor(me.email, cur);
        if ('fail' in a) return a.fail;
        const b = await keyFor(me.email, nxt);
        if ('fail' in b) return b.fail;
        return send('me.password', {}, check(ROUTES['me.password'].body!, { key: a.key, newKey: b.key, totp: t, backup: bk }, 'body'));
      });
    },

    /** "Create your new password": the temporary password (from the first-run email or the CEO's reset) opens it. The policy is
     * checked here BEFORE any key is derived; the new password's key uses the account's salt, asked with the name as typed.
     * The temporary password goes to the server as it is typed; the new password never leaves main except as its key. On success
     * the first-run flow (which holds the INITIAL password's key) is dropped. */
    async createPassword(identifier: unknown, temp: unknown, newPass: unknown): Promise<CallResult> {
      const who = check(emailArg, identifier, 'identifier');
      const t = check(z.string().trim().min(1).max(CAPS.tempPassword), temp, 'temp_password');
      const nxt = check(newPassword, newPass, 'new_password');
      if (weak(nxt)) return WEAK();
      return exclusive(async () => {
        const k = await keyFor(who, nxt);
        if ('fail' in k) return k.fail;
        const r = await send('temp.accept', {}, check(ROUTES['temp.accept'].body!, { identifier: who, tempPassword: t, key: k.key }, 'body'));
        if (!r.ok) return r;
        endFlow();
        const a = tempDone.safeParse(r.data);
        if (!a.success) return fail(0, 'bad_answer');
        return { ok: true, data: { username: a.data.username ?? null } };
      });
    },

    /** The website the person works on. The renderer never names a site in a call: it chooses one here and main adds it to the
     * address of every content route (sitePaths.ts), so a screen cannot send one site's post to another. */
    site: {
      current: (): SiteState => ({ site, sites, turn }),
      /** For the comment watcher (commentWatch.ts): the website whose comments are asked about now ('' for the first or only
       * one, so its cursors keep the keys they had), whether that website has comments at all, and the turn. */
      watching: (): { key: string; on: boolean; turn: number } => ({
        key: site && site !== home ? site : '',
        on: listed && (!site || !!sites.find((x) => x.id === site)?.features.includes('comments')),
        turn,
      }),
      /** For the subscriber watcher (subscriberWatch.ts): the same, for the website's subscribers. They exist only on a
       * server that lists its websites and offers this person the feature (the owner), and the website's name goes in the notice. */
      watchingSubscribers: (): { key: string; on: boolean; turn: number; name: string } => {
        const now = site ? sites.find((x) => x.id === site) : undefined;
        return { key: site && site !== home ? site : '', on: listed && !!now?.features.includes('subscribers'), turn, name: now?.name ?? '' };
      },
      /** For the NECTA Results watcher (nectaWatch.ts): only the owner, and only while the first website is the one worked on. */
      watchingNecta: (): { key: string; on: boolean; turn: number } => {
        const now = site ? sites.find((x) => x.id === site) : undefined;
        return { key: site ?? '', on: listed && now?.kind === 'mayobe' && now.role === 'owner', turn };
      },
      /** Asks the server for the list. `preferred`: the site chosen last time on this computer, kept when it is still listed.
       * A server without a list (an older one answers 404) or a list that is not as agreed leaves the app on its one site.
       * No answer at all (no network, a server error, too many requests, a session that just ended) is NOT "one site": the
       * answer then says `pending` and nothing changes, and the page asks again before it shows any screen of a website. */
      async load(preferred?: string | null): Promise<SiteState> {
        const asked = era;
        const r = await send('sites.list', {}, undefined);
        if (era !== asked) return { site, sites, turn, pending: true }; // signed out meanwhile: not this person's answer
        if (!r.ok && r.status === 403 && r.error === 'no_site') {
          // An answer, and a clear one: this person works on no website (none was given, or the one they had is gone). A
          // website kept from before is forgotten, and nothing goes to any website's address until a list arrives. The
          // page says so and offers to ask again or to sign out; it does not ask again by itself.
          setSite(null, []);
          home = null;
          listed = false;
          return { site, sites, turn, pending: true, none: true };
        }
        if (!r.ok && r.status !== 404) return { site, sites, turn, pending: true };
        listed = true;
        const a = r.ok ? sitesAnswer.safeParse(r.data) : null;
        if (!a?.success) {
          setSite(null, []);
          home = null;
          return { site, sites, turn };
        }
        const list = a.data.sites;
        const keep = [site, preferred, a.data.default].find((id) => typeof id === 'string' && list.some((x) => x.id === id));
        home = list.some((x) => x.id === a.data.default) ? a.data.default : list[0].id;
        setSite(keep ?? list[0].id, list);
        return { site, sites, turn };
      },
      /** THROWS unknown_site for anything the server did not list. */
      choose(id: unknown): SiteState {
        if (typeof id !== 'string' || !SITE_ID_RE.test(id) || !sites.some((x) => x.id === id)) throw new Error('unknown_site');
        setSite(id, sites);
        return { site, sites, turn };
      },
    },

    /** At start: a remembered token is taken back, locked by default (the password is asked before anything is sent). */
    async restore({ lock = true }: { lock?: boolean } = {}): Promise<{ signedIn: boolean; locked: boolean }> {
      const t = await vault.load().catch(() => null);
      if (t && TOKEN_RE.test(t)) {
        token = t;
        locked = lock;
      } else {
        token = null;
        locked = false;
      }
      return { signedIn: token != null, locked };
    },

    /** Locks the app (idle or the computer locked). The token stays; unlock() needs the password. */
    lock(): boolean {
      endFlow(); // a sign-in waiting for an OTP is given up too
      add = null;
      if (!token || locked) return false;
      locked = true;
      return true;
    },
    isLocked: () => locked,
    /** What the renderer may know; never the token. */
    state: (): AppState => ({ signedIn: token != null, locked, canRemember: vault.canRemember() }),
    signedIn: () => token != null,
  };
}

export type Api = ReturnType<typeof createApi>;
