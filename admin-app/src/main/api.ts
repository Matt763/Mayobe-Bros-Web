// Server calls from main. The session token lives here (and, when the OS can protect it, in the vault); it is added to
// requests in main and never sent to the renderer. Passwords arrive from the renderer once, are turned into keys here
// (kdf.ts) and dropped. Only routes in ROUTES can be called; params and body are checked before any request.
//
// Sign-in and invite acceptance take two steps (the server emails a code each time): login()/acceptInvite() derive the
// key and ask the server, which answers code_needed with a challenge; main keeps the key and the challenge in memory
// (one flow, at most FLOW_MS) so the renderer sends only the codes (submitCodes), can ask for a new code (resendCode)
// or give up (cancelSignIn). The flow ends on success, a lockout, cancel, lock or sign-out, or after FLOW_MS.
import { z } from 'zod';
import { ROUTES, isRouteName, buildPath, type RouteName, type RouteDef } from './routes';
import { deriveKey, checkKdf } from './kdf';
import type { Vault } from './vault';
import { EVENTS, type AppEvent, type AppState, type CallResult, type CodeInput, type CodeStep } from '../shared/ipc';

export const MAX_RESPONSE = 2 * 1024 * 1024;
export const TIMEOUT_MS = 20_000;
export const MIN_PASSWORD = 12;
/** How long main keeps a sign-in flow's key and challenge (the emailed code is valid 10 minutes). */
export const FLOW_MS = 10 * 60 * 1000;
const MAX_PASSWORD = 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** 401 answers that mean "wrong password or code", not "this session is gone". */
const NOT_SIGNED_OUT = new Set(['sign_in_failed', 'code_needed']);
/** 401 answers that say why the session was ended by someone else: their own event instead of signedOut. */
const ENDED: Record<string, AppEvent> = { account_off: EVENTS.accountOff, device_removed: EVENTS.deviceRemoved };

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

/** A sign-in or invite acceptance waiting for its codes. `challenge` is null when no code email went out. */
type Flow = {
  kind: 'login' | 'accept';
  email: string;
  invite?: string;
  key: string;
  challenge: string | null;
  /** The server answered mail_unavailable for this flow: phone + recovery code may stand in (sign-in only). */
  mailFailed: boolean;
  until: number;
};

const fail = (status: number, error: string): CallResult => ({ ok: false, status, error });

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
  z.string().refine((s) => [...s].length >= min && s.length <= MAX_PASSWORD, min > 1 ? 'password_too_short' : 'password_missing');
const emailArg = z.string().trim().min(3).max(254);
const codeArg = z.string().max(32).optional();
const codeInput = z
  .strictObject({ emailCode: z.string().max(16).optional(), totp: z.string().max(16).optional(), recovery: z.string().max(32).optional() })
  .refine((c) => c.emailCode !== undefined || c.totp !== undefined || c.recovery !== undefined, 'no_code');
const codeNeeded = z.object({
  error: z.literal('code_needed'),
  challenge: z.string().regex(/^[A-Za-z0-9_-]{22}$/),
  need: z.object({ totp: z.boolean(), email: z.boolean() }),
  resendIn: z.number().int().min(0).max(3600).optional(),
});
/** The emailed code as the server reads it: upper case, spaces and dashes left out. */
const normCode = (s: string) => s.toUpperCase().replace(/[\s-]+/g, '');
const saltAnswer = z.object({ salt: z.string(), kdf: z.unknown() });
const signInAnswer = z.object({ token: z.string().regex(TOKEN_RE), me: z.unknown() });
const meAnswer = z.object({ email: z.string().min(3) });

export function createApi({ baseUrl, fetch, vault, emit, device, deviceId, derive = deriveKey, now = Date.now }: ApiDeps) {
  let token: string | null = null;
  let locked = false;
  let busy = false; // a password flow (Argon2id) or a code step is running; a second one is refused, never queued
  let flow: Flow | null = null; // the sign-in waiting for its codes (key and challenge stay here, in main)
  let flowTimer: ReturnType<typeof setTimeout> | null = null; // drops the flow after FLOW_MS
  let gen = 0; // bumped by every end of a flow (cancel, lock, sign-out): a derivation started earlier is dropped

  /** Ends the open flow (its key and challenge leave memory) and anything still on its way to start one. */
  function endFlow(): void {
    flow = null;
    gen++;
    if (flowTimer) clearTimeout(flowTimer);
    flowTimer = null;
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
    token = null;
    locked = false;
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
  /** `tok`: the session to use (default the current one). A 401 signs out only while that session is still current. */
  async function send(name: RouteName, params: Record<string, unknown>, body: unknown, tok: string | null = token): Promise<CallResult> {
    const def: RouteDef = ROUTES[name];
    if (!baseUrl) return fail(0, 'no_server');
    if (def.auth && !tok) return fail(401, 'signed_out');
    const headers = new Headers({ accept: def.bytes ? 'image/webp' : 'application/json' });
    if (def.auth) headers.set('authorization', `Bearer ${tok}`);
    let payload: BodyInit | undefined;
    if (body !== undefined) {
      if (def.raw) {
        headers.set('content-type', def.raw);
        payload = body as Uint8Array<ArrayBuffer>;
      } else {
        headers.set('content-type', 'application/json');
        payload = JSON.stringify(body);
      }
    }
    let res: Response;
    try {
      res = await fetch(baseUrl + buildPath(def.path, params), {
        method: def.method,
        headers,
        body: payload,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(TIMEOUT_MS),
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
      try {
        return { ok: true, data: parseJson(bytes) };
      } catch {
        return fail(res.status, 'bad_answer');
      }
    }

    let answer: Record<string, unknown> = {};
    try {
      const v = parseJson(bytes);
      if (v && typeof v === 'object' && !Array.isArray(v)) answer = v as Record<string, unknown>;
    } catch {
      /* not JSON: the status says enough */
    }
    const error = typeof answer.error === 'string' ? answer.error : `http_${res.status}`;
    if (res.status === 401 && def.auth && !NOT_SIGNED_OUT.has(error) && tok === token) await forget(Object.hasOwn(ENDED, error) ? ENDED[error] : EVENTS.signedOut);
    const { ok: _ok, status: _status, error: _error, fields, ...rest } = answer;
    const out: CallResult = { ...rest, ok: false, status: res.status, error };
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) out.fields = fields as Record<string, string>;
    return out;
  }

  /** The key for `pw` with this email's salt (from the server, with KDF parameters checked). */
  async function keyFor(email: string, pw: string): Promise<{ key: string } | { fail: CallResult }> {
    const s = await send('auth.salt', {}, { email });
    if (!s.ok) return { fail: s };
    const a = saltAnswer.safeParse(s.data);
    if (!a.success) return { fail: fail(0, 'bad_answer') };
    try {
      return { key: await derive(pw, a.data.salt, checkKdf(a.data.kdf)) };
    } catch {
      return { fail: fail(0, 'bad_answer') };
    }
  }

  /** The signed-in user's email, read from the server (so unlock and password change need no stored copy). */
  async function myEmail(): Promise<{ email: string } | { fail: CallResult }> {
    const me = await send('me.get', {}, undefined);
    if (!me.ok) return { fail: me };
    const a = meAnswer.safeParse(me.data);
    return a.success ? { email: a.data.email } : { fail: fail(0, 'bad_answer') };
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

  /** One request of a flow: the kept key and invite, this device, plus `extra` (a challenge and codes, or nothing).
   * Turns the answer into what the renderer may see and keeps or ends the flow. */
  async function flowStep(f: Flow, extra: Record<string, unknown>): Promise<CallResult> {
    const route = f.kind === 'login' ? 'auth.login' : 'setup.accept';
    const id = await deviceId();
    const base: Record<string, unknown> = { email: f.email, ...(f.invite !== undefined ? { code: f.invite } : {}), key: f.key, deviceId: id };
    if (device) base.device = device;
    const body = check(ROUTES[route].body!, { ...base, ...extra }, 'body');
    const r = await send(route, {}, body);
    if (flow !== f) {
      // cancelled, locked or replaced while the request ran: a session the server started anyway is ended at once
      const late = r.ok ? signInAnswer.safeParse(r.data) : null;
      if (late?.success) await send('auth.logout', {}, undefined, late.data.token);
      return fail(0, 'flow_gone');
    }
    if (r.ok) {
      endFlow();
      const a = signInAnswer.safeParse(r.data);
      if (!a.success) return fail(0, 'bad_answer');
      await startSession(a.data.token);
      return { ok: true, data: { me: a.data.me } };
    }
    if (r.error === 'code_needed') {
      const a = codeNeeded.safeParse(r);
      if (!a.success) {
        endFlow();
        return fail(0, 'bad_answer');
      }
      f.challenge = a.data.challenge;
      f.mailFailed = false;
      const step: CodeStep = { step: 'codes', need: a.data.need, resendIn: a.data.resendIn ?? 0, email: f.email };
      return { ok: true, data: step };
    }
    if (r.error === 'mail_unavailable') {
      f.challenge = null; // the server deleted it; a sign-in may go on with the phone and a recovery code
      f.mailFailed = true;
      if (f.kind === 'accept') endFlow(); // an invite has no way in without the email
      return r;
    }
    // kept for another try: a wrong or expired code, the wait before a new code, a network problem
    if (['code_wrong', 'code_expired', 'code_wait', 'network', 'timeout'].includes(r.error)) return r;
    endFlow(); // anything else (a lockout, a refused key, a bad request) ends the flow
    return r;
  }

  /** The first step of a sign-in or invite acceptance: the key is derived once and kept with the flow. */
  async function startFlow(f: Omit<Flow, 'key' | 'challenge' | 'mailFailed' | 'until'>, pw: string): Promise<CallResult> {
    endFlow();
    if (token) await signOut(); // a new sign-in replaces the old session
    const started = gen;
    const k = await keyFor(f.email, pw);
    if ('fail' in k) return k.fail;
    // cancelled, locked or signed out while the key was being derived: the key is dropped, nothing is sent
    if (gen !== started) return fail(0, 'flow_gone');
    const next: Flow = { ...f, key: k.key, challenge: null, mailFailed: false, until: now() + FLOW_MS };
    setFlow(next);
    return flowStep(next, {});
  }

  return {
    /** The renderer's call: any non-internal route. THROWS for an unknown route or bad params/body (nothing is sent). */
    async call(name: RouteName, params?: unknown, body?: unknown): Promise<CallResult> {
      if (!isRouteName(name)) throw new Error('unknown_route');
      const def: RouteDef = ROUTES[name];
      if (def.internal) throw new Error('internal_route');
      const p = check(def.params, params ?? {}, 'params') as Record<string, unknown>;
      let b: unknown;
      if (def.body) b = check(def.body, body, 'body');
      else if (body !== undefined && body !== null) throw new Error('bad_body: no body expected');
      if (name === 'auth.logout') return signOut(); // the one call allowed while locked; always forgets locally
      if (locked) return fail(423, 'locked');
      if (def.passwordKey && b && typeof (b as { password?: unknown }).password === 'string') {
        const { password: pw, ...restBody } = b as { password: string } & Record<string, unknown>;
        return exclusive(async () => {
          const me = await myEmail();
          if ('fail' in me) return me.fail;
          const k = await keyFor(me.email, pw);
          if ('fail' in k) return k.fail;
          return send(name, p, { ...restBody, key: k.key });
        });
      }
      return send(name, p, b);
    },

    /** Sign-in, step 1: answers {step:'codes', need, resendIn, email} (the code email went out), {me} (signed in),
     * or a failure (mail_unavailable and code_wait keep the flow, so the codes or a new code can follow). */
    async login(email: unknown, pw: unknown): Promise<CallResult> {
      const e = check(emailArg, email, 'email');
      const p = check(password(1), pw, 'password');
      return exclusive(() => startFlow({ kind: 'login', email: e }, p));
    },

    /** Invite acceptance, step 1: like login; the password is set only after the emailed code. */
    async acceptInvite(email: unknown, code: unknown, pw: unknown): Promise<CallResult> {
      const e = check(emailArg, email, 'email');
      const c = check(z.string().trim().min(1).max(64), code, 'code');
      const p = check(password(MIN_PASSWORD), pw, 'password');
      return exclusive(() => startFlow({ kind: 'accept', email: e, invite: c }, p));
    },

    /** Step 2: the codes for the open flow. Without a code email (challenge null) only phone + recovery code. */
    async submitCodes(input: unknown): Promise<CallResult> {
      const c = check(codeInput, input, 'codes') as CodeInput;
      return exclusive(async () => {
        const f = liveFlow();
        if (!f) return fail(0, 'flow_gone');
        if (f.kind === 'accept' && (c.totp !== undefined || c.recovery !== undefined || c.emailCode === undefined)) {
          throw new Error('bad_codes: accept takes the emailed code only');
        }
        const codes: Record<string, string> = {};
        if (c.emailCode !== undefined) codes.emailCode = normCode(c.emailCode);
        if (c.totp !== undefined) codes.totp = c.totp.trim();
        if (c.recovery !== undefined) codes.recovery = c.recovery.trim();
        if (f.challenge === null) {
          // the code email could not be sent for this flow: only the phone code and a recovery code together may
          // stand in for it (no challenge for any other reason, e.g. a wait, means there is no code to send)
          if (f.kind !== 'login' || !f.mailFailed || codes.emailCode !== undefined || codes.totp === undefined || codes.recovery === undefined) return fail(401, 'code_expired');
          return flowStep(f, codes);
        }
        return flowStep(f, { challenge: f.challenge, ...codes });
      });
    },

    /** Asks for a new code email (the server answers the same code again within its minute). */
    async resendCode(): Promise<CallResult> {
      return exclusive(async () => {
        const f = liveFlow();
        if (!f) return fail(0, 'flow_gone');
        return flowStep(f, {});
      });
    },

    /** Ends the open flow: its key and challenge are forgotten. */
    cancelSignIn(): void {
      endFlow();
    },

    /** Whether a sign-in is waiting for its codes (for tests and the window hooks; never the key). */
    hasFlow: (): boolean => liveFlow() != null,

    async unlock(pw: unknown): Promise<CallResult> {
      const p = check(password(1), pw, 'password');
      if (!token) return fail(401, 'signed_out');
      return exclusive(async () => {
        const me = await myEmail();
        if ('fail' in me) return me.fail;
        const k = await keyFor(me.email, p);
        if ('fail' in k) return k.fail;
        const r = await send('auth.unlock', {}, { key: k.key });
        if (r.ok) {
          locked = false;
        } else if (r.status === 401 || r.status === 429) {
          // A refusal that locked the account also ended this session on the server; ask once and, if it is gone,
          // sign out now (send() forgets and tells the windows on the 401).
          await send('me.get', {}, undefined);
        }
        return r;
      });
    },

    async changePassword(current: unknown, next: unknown, totp?: unknown, recovery?: unknown): Promise<CallResult> {
      const cur = check(password(1), current, 'password');
      const nxt = check(password(MIN_PASSWORD), next, 'new_password');
      const t = check(codeArg, totp, 'totp');
      const rc = check(codeArg, recovery, 'recovery');
      if (locked) return fail(423, 'locked');
      return exclusive(async () => {
        const me = await myEmail();
        if ('fail' in me) return me.fail;
        const a = await keyFor(me.email, cur);
        if ('fail' in a) return a.fail;
        const b = await keyFor(me.email, nxt);
        if ('fail' in b) return b.fail;
        return send('me.password', {}, check(ROUTES['me.password'].body!, { key: a.key, newKey: b.key, totp: t, recovery: rc }, 'body'));
      });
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
      endFlow(); // a sign-in waiting for codes is given up too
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
