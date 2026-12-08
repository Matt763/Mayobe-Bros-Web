// Server calls from main. The session token lives here (and, when the OS can protect it, in the vault); it is added to
// requests in main and never sent to the renderer. Passwords arrive from the renderer once, are turned into keys here
// (kdf.ts) and dropped. Only routes in ROUTES can be called; params and body are checked before any request.
import { z } from 'zod';
import { ROUTES, isRouteName, buildPath, type RouteName, type RouteDef } from './routes';
import { deriveKey, checkKdf } from './kdf';
import type { Vault } from './vault';
import { EVENTS, type AppEvent, type AppState, type CallResult } from '../shared/ipc';

export const MAX_RESPONSE = 2 * 1024 * 1024;
export const TIMEOUT_MS = 20_000;
export const MIN_PASSWORD = 12;
const MAX_PASSWORD = 1024;
const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** 401 answers that mean "wrong password or code", not "this session is gone". */
const NOT_SIGNED_OUT = new Set(['sign_in_failed', 'code_needed']);

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

export interface ApiDeps {
  baseUrl: string | null;
  fetch: FetchLike;
  vault: Pick<Vault, 'save' | 'load' | 'clear' | 'canRemember'>;
  emit: (event: AppEvent) => void;
  device: string;
  derive?: typeof deriveKey;
}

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
const saltAnswer = z.object({ salt: z.string(), kdf: z.unknown() });
const signInAnswer = z.object({ token: z.string().regex(TOKEN_RE), me: z.unknown() });
const meAnswer = z.object({ email: z.string().min(3) });

export function createApi({ baseUrl, fetch, vault, emit, device, derive = deriveKey }: ApiDeps) {
  let token: string | null = null;
  let locked = false;
  let busy = false; // a password flow (Argon2id) is running; a second one is refused, never queued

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

  async function forget(tell: boolean) {
    token = null;
    locked = false;
    await vault.clear().catch(() => {});
    if (tell) emit(EVENTS.signedOut);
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
    if (res.status === 401 && def.auth && !NOT_SIGNED_OUT.has(error) && tok === token) await forget(true);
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

  async function signIn(route: 'auth.login' | 'setup.accept', body: Record<string, unknown>): Promise<CallResult> {
    const checked = check(ROUTES[route].body!, body, 'body');
    if (token) await signOut(); // a new sign-in replaces the old session
    const r = await send(route, {}, checked);
    if (!r.ok) return r;
    const a = signInAnswer.safeParse(r.data);
    if (!a.success) return fail(0, 'bad_answer');
    await startSession(a.data.token);
    return { ok: true, data: { me: a.data.me } };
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

    async login(email: unknown, pw: unknown, totp?: unknown, recovery?: unknown): Promise<CallResult> {
      const e = check(emailArg, email, 'email');
      const p = check(password(1), pw, 'password');
      const t = check(codeArg, totp, 'totp');
      const rc = check(codeArg, recovery, 'recovery');
      return exclusive(async () => {
        const k = await keyFor(e, p);
        if ('fail' in k) return k.fail;
        return signIn('auth.login', { email: e, key: k.key, totp: t, recovery: rc, device });
      });
    },

    async acceptInvite(email: unknown, code: unknown, pw: unknown): Promise<CallResult> {
      const e = check(emailArg, email, 'email');
      const c = check(z.string().trim().min(1).max(64), code, 'code');
      const p = check(password(MIN_PASSWORD), pw, 'password');
      return exclusive(async () => {
        const k = await keyFor(e, p);
        if ('fail' in k) return k.fail;
        return signIn('setup.accept', { email: e, code: c, key: k.key, device });
      });
    },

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
