import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROUTES, type RouteName } from '../src/main/routes';
import { createApi, cmsBaseUrl, MAX_RESPONSE } from '../src/main/api';

const TOKEN = 'T'.repeat(42) + 'A';
const KEY = 'K'.repeat(42) + 'A';
const BASE = 'http://127.0.0.1:8790';
const DEVICE_ID = 'D'.repeat(42) + 'A';
const CHALLENGE = 'C'.repeat(21) + 'A';

type Call = { url: string; init: RequestInit };

function jsonRes(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
}

function setup(answer: (c: Call) => Response | Promise<Response> = () => jsonRes({ ok: 1 }), clock = { t: 1_000_000 }) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer({ url, init });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const emit = vi.fn();
  const derive = vi.fn(async () => KEY);
  const deviceId = vi.fn(async () => DEVICE_ID);
  const api = createApi({ baseUrl: BASE, fetch, vault, emit, device: 'test', deviceId, derive, now: () => clock.t });
  return { api, calls, fetch, vault, emit, derive, deviceId, clock };
}

async function signedIn(answer?: (c: Call) => Response | Promise<Response>) {
  const s = setup(answer);
  await s.api.restore({ lock: false }); // loads TOKEN from the vault
  return s;
}

describe('ROUTES matches the server route table', () => {
  const src = readFileSync(fileURLToPath(new URL('../../cms-worker/src/index.js', import.meta.url)), 'utf8');
  const server = [...src.matchAll(/\['(GET|POST|PUT|PATCH|DELETE)',\s*\/(.+?)\/,\s*\w+\]/g)].map(([, method, re]) => ({ method, re: new RegExp(re) }));
  const SAMPLE: Record<string, string> = {
    userId: '12', deviceId: '7', draftId: 'abcDEF_-12', sessionId: 'sess_ID-1', slug: 'my-post', name: 'cover.webp', n: '3', oid: 'a'.repeat(40),
  };
  const fill = (path: string) => path.replace(/:(\w+)/g, (_m, k: string) => SAMPLE[k] ?? `MISSING_${k}`);

  it('parses the server list', () => {
    expect(server.length).toBeGreaterThan(30);
    // every route regex literal in the file was understood (a route written in another form fails here)
    expect(server.length).toBe(src.match(/\/\^\\\/v1\\\//g)?.length);
  });
  it('every server route has exactly one entry', () => {
    for (const s of server) {
      const hits = Object.entries(ROUTES).filter(([, r]) => r.method === s.method && s.re.test(fill(r.path)));
      expect(hits.map(([n]) => n), `${s.method} ${s.re}`).toHaveLength(1);
    }
  });
  it('every entry is a server route', () => {
    for (const [name, r] of Object.entries(ROUTES)) {
      expect(fill(r.path), name).not.toMatch(/MISSING_/);
      const hits = server.filter((s) => s.method === r.method && s.re.test(fill(r.path)));
      expect(hits, name).toHaveLength(1);
    }
  });
});

describe('call', () => {
  it('rejects an unknown route name', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('nope' as RouteName)).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('validates the body before any request', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('team.invite', {}, { role: 'owner' })).rejects.toThrow();
    await expect(api.call('team.invite', {}, { email: 'a@b.co', name: 'Ann', role: 'owner' })).rejects.toThrow();
    await expect(api.call('team.patch', { userId: '../x' }, { active: true })).rejects.toThrow();
    await expect(api.call('drafts.create', {}, { slug: '', data: {}, body: '', clientKey: 'short' })).rejects.toThrow();
    await expect(api.call('drafts.create', {}, { fromLive: 'a', clientKey: 'k'.repeat(20) })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('publish carries the reason and, after a conflict, the live blob id it publishes over', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { reason: 'x', baseBlob: 'nope' })).rejects.toThrow();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { baseBlob: 'A'.repeat(40) })).rejects.toThrow();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { other: 1 })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'c'.repeat(40), url: 'https://mayobebros.com/post/a/b/' }));
    await api.call('drafts.publish', { draftId: 'd1' }, { reason: 'A reason of some length.', baseBlob: 'a'.repeat(40) });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ reason: 'A reason of some length.', baseBlob: 'a'.repeat(40) });
  });

  it('publish as a new post (the post it came from is gone) sends asNew: true and nothing else for it', async () => {
    const { api, fetch } = await signedIn();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { asNew: 'yes' })).rejects.toThrow();
    await expect(api.call('drafts.publish', { draftId: 'd1' }, { asNew: false })).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(jsonRes({ commit: 'c'.repeat(40), url: 'https://mayobebros.com/post/a/b/' }));
    await api.call('drafts.publish', { draftId: 'd1' }, { reason: 'A reason of some length.', asNew: true });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body))).toEqual({ reason: 'A reason of some length.', asNew: true });
  });

  it('a new post carries its request key to the server', async () => {
    const { api, fetch } = await signedIn();
    fetch.mockResolvedValueOnce(new Response(JSON.stringify({ id: 'd1' }), { status: 201, headers: { 'content-type': 'application/json' } }));
    await api.call('drafts.create', {}, { slug: '', data: {}, body: '', clientKey: 'k'.repeat(20) + '_-AZ09' });
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).clientKey).toBe('k'.repeat(20) + '_-AZ09');
  });

  it('refuses slugs that are not the site slug shape, before any request', async () => {
    const { api, fetch } = await signedIn();
    for (const slug of ['.', '..', 'a/b', 'A', 'a b', '-a', 'a--b', 'a'.repeat(201), '']) {
      await expect(api.call('posts.get', { slug })).rejects.toThrow();
      await expect(api.call('posts.unpublish', { slug })).rejects.toThrow();
      await expect(api.call('posts.delete', { slug })).rejects.toThrow();
      if (slug !== '') await expect(api.call('status', { oid: 'a'.repeat(40), slug })).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses routes that carry password keys (only main uses those)', async () => {
    const { api, fetch } = await signedIn();
    for (const n of ['auth.salt', 'auth.login', 'auth.unlock', 'setup.accept', 'me.password'] as RouteName[]) {
      await expect(api.call(n, {}, {})).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('adds the token, encodes params, sends JSON, no redirects, with a timeout', async () => {
    const { api, calls } = await signedIn(() => jsonRes({ id: 3, role: 'admin' }));
    const r = await api.call('team.patch', { userId: '3' }, { role: 'admin' });
    expect(r).toEqual({ ok: true, data: { id: 3, role: 'admin' } });
    const [c] = calls;
    expect(c.url).toBe(`${BASE}/v1/team/3`);
    expect(c.init.method).toBe('PATCH');
    expect(c.init.redirect).toBe('error');
    expect(c.init.signal).toBeInstanceOf(AbortSignal);
    const h = new Headers(c.init.headers);
    expect(h.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(h.get('content-type')).toBe('application/json');
    expect(JSON.parse(String(c.init.body))).toEqual({ role: 'admin' });
  });

  it('puts params that are not in the path into the query string, encoded', async () => {
    const { api, calls } = await signedIn(() => jsonRes({}));
    await api.call('posts.get', { slug: 'my-post' });
    await api.call('audit', { before: '12', limit: '50' });
    await api.call('status', { oid: 'a'.repeat(40), slug: 'my-post' });
    expect(calls.map((c) => c.url)).toEqual([
      `${BASE}/v1/posts/my-post`,
      `${BASE}/v1/audit?before=12&limit=50`,
      `${BASE}/v1/status/${'a'.repeat(40)}?slug=my-post`,
    ]);
  });

  it('a 401 on a signed-in route clears the token and the vault and tells every window', async () => {
    let n = 0;
    const { api, vault, emit, calls } = await signedIn(() => (n++ === 0 ? jsonRes({ error: 'session_expired' }, 401) : jsonRes({})));
    const r = await api.call('me.get');
    expect(r).toMatchObject({ ok: false, status: 401, error: 'session_expired' });
    expect(vault.clear).toHaveBeenCalled();
    expect(emit).toHaveBeenCalledWith('app:signed-out');
    expect(api.signedIn()).toBe(false);
    const again = await api.call('me.get');
    expect(again).toMatchObject({ ok: false, error: 'signed_out' });
    expect(calls).toHaveLength(1); // no request without a token
  });

  it('a session ended by deactivation or a removed device signs out with its own event', async () => {
    for (const [error, event] of [['account_off', 'app:account-off'], ['device_removed', 'app:device-removed']] as const) {
      const { api, vault, emit } = await signedIn(() => jsonRes({ error }, 401));
      const r = await api.call('me.sessions');
      expect(r).toMatchObject({ ok: false, status: 401, error });
      expect(vault.clear).toHaveBeenCalled();
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith(event);
      expect(api.signedIn()).toBe(false);
    }
  });

  it('new recovery codes: the password becomes a key in main, sent with the phone code only', async () => {
    const { api, calls, derive } = await signedIn(({ url }) => {
      if (url.endsWith('/v1/me')) return jsonRes({ email: 'a@b.co' });
      if (url.endsWith('/v1/auth/salt')) return jsonRes({ salt: 'S'.repeat(21) + 'A', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } });
      return jsonRes({ recoveryCodes: ['AAAA-BBBB'] });
    });
    const r = await api.call('me.recovery', {}, { password: 'my secret password', totp: '123456' });
    expect(r).toEqual({ ok: true, data: { recoveryCodes: ['AAAA-BBBB'] } });
    expect(derive).toHaveBeenCalledTimes(1);
    const last = calls.at(-1)!;
    expect(last.url).toBe(`${BASE}/v1/me/recovery`);
    expect(JSON.parse(String(last.init.body))).toEqual({ key: KEY, totp: '123456' });
    expect(JSON.stringify(calls)).not.toContain('my secret password');
    // a recovery code is no proof here, and both fields are needed
    await expect(api.call('me.recovery', {}, { password: 'x', recovery: 'AAAA-BBBB' })).rejects.toThrow();
    await expect(api.call('me.recovery', {}, { password: 'x' })).rejects.toThrow();
  });

  it('returns 403/404/409/422 answers with their fields', async () => {
    const { api } = await signedIn(() => jsonRes({ error: 'invalid', fields: { name: 'Name is required.' }, ok: true, status: 1 }, 422));
    const r = await api.call('me.profile', {}, { name: '', slug: 'x', roleLine: 'x', bio: 'x' });
    expect(r).toEqual({ ok: false, status: 422, error: 'invalid', fields: { name: 'Name is required.' } });
  });

  it('turns a network failure into an answer', async () => {
    const { api } = await signedIn(() => { throw new TypeError('fetch failed'); });
    expect(await api.call('me.get')).toEqual({ ok: false, status: 0, error: 'network' });
  });

  it('refuses answers over 2 MB', async () => {
    const big = 'x'.repeat(MAX_RESPONSE + 10);
    const { api } = await signedIn(() => new Response(JSON.stringify({ big }), { headers: { 'content-type': 'application/json' } }));
    expect(await api.call('site')).toMatchObject({ ok: false, error: 'too_large' });
  });

  it('sends WebP bytes for picture uploads and gets bytes back', async () => {
    const webp = new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]);
    const { api, calls } = await signedIn((c) => (c.init.method === 'GET' ? new Response(webp, { headers: { 'content-type': 'image/webp' } }) : jsonRes({ path: 'assets/posts/a.webp' })));
    expect(await api.call('media.put', { draftId: 'abc', name: 'a.webp' }, webp)).toEqual({ ok: true, data: { path: 'assets/posts/a.webp' } });
    expect(new Headers(calls[0].init.headers).get('content-type')).toBe('image/webp');
    const got = await api.call('media.get', { draftId: 'abc', name: 'a.webp' });
    expect(got.ok && got.data).toEqual(webp);
    await expect(api.call('media.put', { draftId: 'abc', name: 'a.webp' }, { not: 'bytes' })).rejects.toThrow();
  });

  it('while locked, nothing is sent until unlock', async () => {
    const { api, fetch } = await signedIn();
    api.lock();
    expect(await api.call('me.get')).toMatchObject({ ok: false, error: 'locked' });
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('password flows', () => {
  const ME = { id: 1, email: 'ann@example.com' };
  const server = (c: Call) => {
    const path = new URL(c.url).pathname;
    if (path === '/v1/auth/salt') return jsonRes({ salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } });
    if (path === '/v1/auth/login' || path === '/v1/setup/accept') {
      const b = JSON.parse(String(c.init.body));
      if (!b.challenge) return jsonRes({ error: 'code_needed', challenge: CHALLENGE, need: { totp: path === '/v1/auth/login', email: true }, resendIn: 60 }, 401);
      return jsonRes({ token: TOKEN, me: ME });
    }
    if (path === '/v1/me') return jsonRes(ME);
    return new Response(null, { status: 204 });
  };

  const body = (c: Call) => JSON.parse(String(c.init.body));
  const path = (c: Call) => new URL(c.url).pathname;

  it('login derives the key once, asks for the codes, and never sends or returns the password or token', async () => {
    const { api, calls, vault, derive } = setup(server);
    const r = await api.login('ann@example.com', 'correct horse battery');
    expect(r).toEqual({ ok: true, data: { step: 'codes', need: { totp: true, email: true }, resendIn: 60, email: 'ann@example.com' } });
    expect(derive).toHaveBeenCalledWith('correct horse battery', 'c2FsdHNhbHRzYWx0c2FsdA', expect.objectContaining({ m: 65536 }));
    expect(body(calls[1])).toEqual({ email: 'ann@example.com', key: KEY, deviceId: DEVICE_ID, device: 'test' });
    expect(api.signedIn()).toBe(false);
    expect(vault.save).not.toHaveBeenCalled();

    const done = await api.submitCodes({ emailCode: 'k7p 3m', totp: '123456' });
    expect(done).toEqual({ ok: true, data: { me: ME } });
    expect(derive).toHaveBeenCalledTimes(1); // the key was kept in main, the password not asked again
    expect(body(calls[2])).toEqual({ email: 'ann@example.com', key: KEY, deviceId: DEVICE_ID, device: 'test', challenge: CHALLENGE, emailCode: 'K7P3M', totp: '123456' });
    for (const c of calls) expect(String(c.init.body ?? '')).not.toContain('correct horse battery');
    expect(JSON.stringify([r, done])).not.toContain(TOKEN);
    expect(JSON.stringify([r, done])).not.toContain(KEY);
    expect(vault.save).toHaveBeenCalledWith(TOKEN);
    expect(api.signedIn()).toBe(true);
    // the flow is over: the key is gone
    expect(await api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ ok: false, error: 'flow_gone' });
    expect(calls).toHaveLength(3);
  });

  it('the email code may come with a recovery code instead of the phone code', async () => {
    const { api, calls } = setup(server);
    await api.login('ann@example.com', 'correct horse battery');
    expect(await api.submitCodes({ emailCode: 'K7P3M', recovery: 'abcd-efgh' })).toMatchObject({ ok: true });
    expect(body(calls[2])).toMatchObject({ challenge: CHALLENGE, emailCode: 'K7P3M', recovery: 'abcd-efgh' });
    expect(body(calls[2]).totp).toBeUndefined();
  });

  it('a wrong or expired code keeps the flow for another try; a lockout ends it', async () => {
    let answer: Response | null = null;
    const { api, calls } = setup((c) => (path(c) === '/v1/auth/login' && body(c).challenge && answer ? answer : server(c)));
    await api.login('ann@example.com', 'correct horse battery');
    answer = jsonRes({ error: 'code_wrong' }, 401);
    expect(await api.submitCodes({ emailCode: 'AAAAA', totp: '123456' })).toMatchObject({ ok: false, status: 401, error: 'code_wrong' });
    answer = jsonRes({ error: 'code_expired' }, 401);
    expect(await api.submitCodes({ emailCode: 'AAAAA', totp: '123456' })).toMatchObject({ ok: false, error: 'code_expired' });
    answer = null;
    expect(await api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ ok: true });
    expect(calls.filter((c) => path(c) === '/v1/auth/login')).toHaveLength(4);

    await api.call('auth.logout');
    await api.login('ann@example.com', 'correct horse battery');
    answer = jsonRes({ error: 'locked', retryAfter: 900 }, 429);
    expect(await api.submitCodes({ emailCode: 'AAAAA', totp: '123456' })).toMatchObject({ ok: false, status: 429, error: 'locked', retryAfter: 900 });
    expect(await api.submitCodes({ emailCode: 'AAAAA', totp: '123456' })).toMatchObject({ error: 'flow_gone' });
  });

  it('resend asks for a new code with the kept key (no challenge), and passes code_wait on', async () => {
    let wait = false;
    const { api, calls, derive } = setup((c) => (path(c) === '/v1/auth/login' && !body(c).challenge && wait ? jsonRes({ error: 'code_wait', retryAfter: 42 }, 429) : server(c)));
    await api.login('ann@example.com', 'correct horse battery');
    expect(await api.resendCode()).toEqual({ ok: true, data: { step: 'codes', need: { totp: true, email: true }, resendIn: 60, email: 'ann@example.com' } });
    expect(body(calls.at(-1)!)).toEqual({ email: 'ann@example.com', key: KEY, deviceId: DEVICE_ID, device: 'test' });
    wait = true;
    expect(await api.resendCode()).toMatchObject({ ok: false, status: 429, error: 'code_wait', retryAfter: 42 });
    expect(derive).toHaveBeenCalledTimes(1);
    expect(await api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ ok: true });
  });

  it('a code_wait at the first step keeps the key so a new code can be asked for later', async () => {
    let wait = true;
    const { api } = setup((c) => (path(c) === '/v1/auth/login' && !body(c).challenge && wait ? jsonRes({ error: 'code_wait', retryAfter: 30 }, 429) : server(c)));
    expect(await api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: false, status: 429, error: 'code_wait', retryAfter: 30 });
    wait = false;
    expect(await api.resendCode()).toMatchObject({ ok: true, data: { step: 'codes' } });
  });

  it('after mail_unavailable the phone code and a recovery code are sent without a challenge', async () => {
    const { api, calls } = setup((c) => (path(c) === '/v1/auth/login' && !body(c).challenge && !body(c).totp ? jsonRes({ error: 'mail_unavailable' }, 503) : server(c)));
    expect(await api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: false, status: 503, error: 'mail_unavailable' });
    // without a code email there is no emailed code to send
    expect(await api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ ok: false, error: 'code_expired' });
    const r = await api.submitCodes({ totp: '123456', recovery: 'ABCD-EFGH' });
    expect(body(calls.at(-1)!)).toEqual({ email: 'ann@example.com', key: KEY, deviceId: DEVICE_ID, device: 'test', totp: '123456', recovery: 'ABCD-EFGH' });
    // the server took it as a first step and sent a code (the email works again): the code step comes back
    expect(r).toMatchObject({ ok: true, data: { step: 'codes', email: 'ann@example.com' } });
  });

  it('the flow ends after 10 minutes, on cancel, on lock and on sign-out', async () => {
    const s = setup(server);
    await s.api.login('ann@example.com', 'correct horse battery');
    s.clock.t += 10 * 60 * 1000 + 1;
    expect(await s.api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ error: 'flow_gone' });
    expect(await s.api.resendCode()).toMatchObject({ error: 'flow_gone' });

    await s.api.login('ann@example.com', 'correct horse battery');
    s.api.cancelSignIn();
    expect(await s.api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ error: 'flow_gone' });

    await s.api.login('ann@example.com', 'correct horse battery');
    await s.api.call('auth.logout');
    expect(await s.api.resendCode()).toMatchObject({ error: 'flow_gone' });

    await s.api.login('ann@example.com', 'correct horse battery');
    s.api.lock();
    expect(await s.api.resendCode()).toMatchObject({ error: 'flow_gone' });
    expect(s.calls.filter((c) => path(c) === '/v1/auth/login')).toHaveLength(4);
  });

  it('a sign-in cancelled while its codes were on the way ends the session the server started', async () => {
    let release!: () => void;
    const s = setup(async (c) => {
      if (path(c) === '/v1/auth/login' && body(c).challenge) await new Promise<void>((r) => { release = r; });
      return server(c);
    });
    await s.api.login('ann@example.com', 'correct horse battery');
    const pending = s.api.submitCodes({ emailCode: 'K7P3M', totp: '123456' });
    await new Promise((r) => setTimeout(r, 5));
    s.api.cancelSignIn();
    release();
    expect(await pending).toMatchObject({ ok: false, error: 'flow_gone' });
    expect(s.api.signedIn()).toBe(false);
    const out = s.calls.at(-1)!;
    expect(path(out)).toBe('/v1/auth/logout');
    expect(new Headers(out.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(s.vault.save).not.toHaveBeenCalled();
  });

  it('a lock, cancel or sign-out during the key derivation drops the key: no flow, no sign-in request', async () => {
    for (const stop of ['lock', 'cancel', 'logout'] as const) {
      const s = setup(server);
      let release!: () => void;
      s.derive.mockImplementationOnce(() => new Promise<string>((res) => { release = () => res(KEY); }));
      const pending = s.api.login('ann@example.com', 'correct horse battery');
      await new Promise((r) => setTimeout(r, 5));
      if (stop === 'lock') s.api.lock();
      else if (stop === 'cancel') s.api.cancelSignIn();
      else await s.api.call('auth.logout');
      release();
      expect(await pending, stop).toMatchObject({ ok: false, error: 'flow_gone' });
      expect(s.calls.filter((c) => path(c) === '/v1/auth/login'), stop).toHaveLength(0);
      expect(await s.api.resendCode(), stop).toMatchObject({ error: 'flow_gone' });
    }
  });

  it('the flow is dropped by a timer after 10 minutes, even when nothing asks for it', async () => {
    vi.useFakeTimers();
    try {
      const s = setup(server, { t: 0 });
      await s.api.login('ann@example.com', 'correct horse battery');
      expect(s.api.hasFlow()).toBe(true);
      vi.advanceTimersByTime(10 * 60 * 1000 - 1000);
      expect(s.api.hasFlow()).toBe(true);
      vi.advanceTimersByTime(1001);
      expect(s.api.hasFlow()).toBe(false);
      // a new flow gets its own full time; the old timer does not end it
      await s.api.login('ann@example.com', 'correct horse battery');
      vi.advanceTimersByTime(5 * 60 * 1000);
      s.api.cancelSignIn();
      await s.api.login('ann@example.com', 'correct horse battery');
      vi.advanceTimersByTime(6 * 60 * 1000);
      expect(s.api.hasFlow()).toBe(true);
      expect(vi.getTimerCount()).toBe(1);
      s.api.cancelSignIn();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('phone + recovery code without a challenge only after this flow had a mail_unavailable', async () => {
    let wait = true;
    const { api, calls } = setup((c) => (path(c) === '/v1/auth/login' && !body(c).challenge && wait ? jsonRes({ error: 'code_wait', retryAfter: 30 }, 429) : server(c)));
    expect(await api.login('ann@example.com', 'correct horse battery')).toMatchObject({ error: 'code_wait' });
    const n = calls.length;
    // no code email failed: the stand-in form is not sent
    expect(await api.submitCodes({ totp: '123456', recovery: 'ABCD-EFGH' })).toMatchObject({ ok: false, error: 'code_expired' });
    expect(calls).toHaveLength(n);
    wait = false;
  });

  it('submitCodes checks its codes before anything is sent', async () => {
    const { api, calls } = setup(server);
    await api.login('ann@example.com', 'correct horse battery');
    const n = calls.length;
    await expect(api.submitCodes({ emailCode: 'x'.repeat(40) })).rejects.toThrow();
    await expect(api.submitCodes({ totp: 123456 } as never)).rejects.toThrow();
    await expect(api.submitCodes({ emailCode: 'K7P3M', other: 1 } as never)).rejects.toThrow();
    await expect(api.submitCodes({})).rejects.toThrow();
    expect(calls).toHaveLength(n);
  });

  it('a wrong password at login does not sign anybody out and keeps no flow', async () => {
    const { api, emit } = setup((c) => (path(c) === '/v1/auth/salt' ? server(c) : jsonRes({ error: 'sign_in_failed' }, 401)));
    expect(await api.login('ann@example.com', 'wrong password!!')).toMatchObject({ ok: false, status: 401, error: 'sign_in_failed' });
    expect(emit).not.toHaveBeenCalled();
    expect(await api.resendCode()).toMatchObject({ error: 'flow_gone' });
  });

  it('accept needs 12 characters, sends email, invite code, key and device, then the email code', async () => {
    const { api, calls, derive } = setup(server);
    await expect(api.acceptInvite('ann@example.com', 'ABCDE23456', 'short')).rejects.toThrow();
    expect(calls).toHaveLength(0);
    expect(await api.acceptInvite('ann@example.com', 'ABCDE23456', 'a long password 1')).toEqual({
      ok: true, data: { step: 'codes', need: { totp: false, email: true }, resendIn: 60, email: 'ann@example.com' },
    });
    expect(body(calls[1])).toEqual({ email: 'ann@example.com', code: 'ABCDE23456', key: KEY, deviceId: DEVICE_ID, device: 'test' });
    // accept takes only the emailed code
    await expect(api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).rejects.toThrow();
    expect(await api.submitCodes({ emailCode: 'K7P3M' })).toEqual({ ok: true, data: { me: ME } });
    expect(body(calls[2])).toEqual({ email: 'ann@example.com', code: 'ABCDE23456', key: KEY, deviceId: DEVICE_ID, device: 'test', challenge: CHALLENGE, emailCode: 'K7P3M' });
    expect(derive).toHaveBeenCalledTimes(1);
    expect(api.signedIn()).toBe(true);
  });

  it('accept with the code email failing keeps no flow (there is no other way in)', async () => {
    const { api } = setup((c) => (path(c) === '/v1/setup/accept' ? jsonRes({ error: 'mail_unavailable' }, 503) : server(c)));
    expect(await api.acceptInvite('ann@example.com', 'ABCDE23456', 'a long password 1')).toMatchObject({ status: 503, error: 'mail_unavailable' });
    expect(await api.submitCodes({ totp: '123456', recovery: 'ABCD-EFGH' })).toMatchObject({ error: 'flow_gone' });
  });

  it('unlock reads the email from the server, derives and unlocks', async () => {
    const { api, calls } = await signedIn(server);
    api.lock();
    expect(await api.unlock('correct horse battery')).toEqual({ ok: true, data: null });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/v1/me', '/v1/auth/salt', '/v1/auth/unlock']);
    expect(JSON.parse(String(calls[2].init.body))).toEqual({ key: KEY });
    expect(await api.call('me.get')).toMatchObject({ ok: true });
  });

  it('password change sends key, newKey and the code', async () => {
    const { api, calls, derive } = await signedIn(server);
    expect(await api.changePassword('correct horse battery', 'a brand new password', undefined, 'ABCD-EFGH')).toEqual({ ok: true, data: null });
    expect(derive).toHaveBeenCalledTimes(2);
    const last = calls[calls.length - 1];
    expect(new URL(last.url).pathname).toBe('/v1/me/password');
    expect(JSON.parse(String(last.init.body))).toEqual({ key: KEY, newKey: KEY, recovery: 'ABCD-EFGH' });
    await expect(api.changePassword('correct horse battery', 'too short')).rejects.toThrow();
  });

  it('logout forgets locally even when the server fails or times out', async () => {
    for (const answer of [() => { throw new TypeError('fetch failed'); }, () => jsonRes({ error: 'server_error' }, 500)]) {
      const { api, vault } = await signedIn(answer as () => Response);
      const r = await api.call('auth.logout');
      expect(r.ok).toBe(false);
      expect(vault.clear).toHaveBeenCalled();
      expect(api.signedIn()).toBe(false);
    }
  });

  it('logout is the one call allowed while locked', async () => {
    const { api, calls, vault } = await signedIn(server);
    api.lock();
    expect(await api.call('me.get')).toMatchObject({ error: 'locked' });
    expect(await api.call('auth.logout')).toEqual({ ok: true, data: null });
    expect(calls.map((c) => new URL(c.url).pathname)).toEqual(['/v1/auth/logout']);
    expect(vault.clear).toHaveBeenCalled();
    expect(api.signedIn()).toBe(false);
    expect(api.isLocked()).toBe(false);
  });

  it('an unlock refused because the server ended the session (429 or 401) signs out at once', async () => {
    for (const status of [429, 401]) {
      let meCalls = 0;
      const { api, emit } = await signedIn((c) => {
        const p = new URL(c.url).pathname;
        if (p === '/v1/auth/unlock') return jsonRes(status === 429 ? { error: 'locked', retryAfter: 900 } : { error: 'sign_in_failed' }, status);
        // the first /v1/me gives the email; the check after the refused unlock finds the session gone
        if (p === '/v1/me' && meCalls++ > 0) return jsonRes({ error: 'signed_out' }, 401);
        return server(c);
      });
      api.lock();
      const r = await api.unlock('a wrong password');
      expect(r).toMatchObject({ ok: false, status });
      expect(api.signedIn()).toBe(false);
      expect(emit).toHaveBeenCalledWith('app:signed-out');
    }
  });

  it('a wrong unlock password keeps the session when the server still has it', async () => {
    const { api, emit } = await signedIn((c) => (new URL(c.url).pathname === '/v1/auth/unlock' ? jsonRes({ error: 'sign_in_failed' }, 401) : server(c)));
    api.lock();
    expect(await api.unlock('a wrong password')).toMatchObject({ ok: false, status: 401, error: 'sign_in_failed' });
    expect(api.signedIn()).toBe(true);
    expect(api.isLocked()).toBe(true);
    expect(emit).not.toHaveBeenCalled();
  });

  it('only one key derivation runs at a time', async () => {
    const s = setup(server);
    let release!: () => void;
    s.derive.mockImplementationOnce(() => new Promise<string>((res) => { release = () => res(KEY); }));
    const first = s.api.login('ann@example.com', 'correct horse battery');
    await new Promise((r) => setTimeout(r, 5));
    expect(await s.api.login('ann@example.com', 'correct horse battery')).toEqual({ ok: false, status: 0, error: 'busy' });
    expect(await s.api.acceptInvite('ann@example.com', 'ABCDE23456', 'a long password 1')).toMatchObject({ error: 'busy' });
    release();
    expect(await first).toMatchObject({ ok: true });
    expect(await s.api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: true });
    // the code step is one flow at a time too
    let hold!: () => void;
    s.fetch.mockImplementationOnce(async (url: string, init: RequestInit) => {
      await new Promise<void>((res) => { hold = res; });
      s.calls.push({ url, init });
      return server({ url, init });
    });
    const codes = s.api.submitCodes({ emailCode: 'K7P3M', totp: '123456' });
    await new Promise((r) => setTimeout(r, 5));
    expect(await s.api.resendCode()).toMatchObject({ error: 'busy' });
    hold();
    expect(await codes).toMatchObject({ ok: true });
  });

  it('login while signed in ends the old session first, then replaces it', async () => {
    const OLD = 'O'.repeat(42) + 'A';
    const s = setup(server);
    s.vault.load.mockResolvedValueOnce(OLD);
    await s.api.restore({ lock: false });
    expect(await s.api.login('ann@example.com', 'correct horse battery')).toMatchObject({ ok: true });
    expect(await s.api.submitCodes({ emailCode: 'K7P3M', totp: '123456' })).toMatchObject({ ok: true, data: { me: ME } });
    const logout = s.calls.find((c) => new URL(c.url).pathname === '/v1/auth/logout');
    expect(new Headers(logout!.init.headers).get('authorization')).toBe(`Bearer ${OLD}`);
    const me = await s.api.call('me.get');
    expect(me.ok).toBe(true);
    expect(new Headers(s.calls.at(-1)!.init.headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('state() tells signed in, locked and remember, never the token', async () => {
    const { api } = await signedIn(server);
    expect(api.state()).toEqual({ signedIn: true, locked: false, canRemember: true });
    api.lock();
    expect(api.state()).toEqual({ signedIn: true, locked: true, canRemember: true });
    expect(JSON.stringify(api.state())).not.toContain(TOKEN);
  });

  it('logout forgets the token', async () => {
    const { api, vault } = await signedIn(server);
    expect(await api.call('auth.logout')).toEqual({ ok: true, data: null });
    expect(vault.clear).toHaveBeenCalled();
    expect(api.signedIn()).toBe(false);
  });
});

describe('restore', () => {
  it('a remembered session starts locked: nothing is sent until the password is given', async () => {
    const s = setup();
    expect(await s.api.restore()).toEqual({ signedIn: true, locked: true });
    expect(await s.api.call('me.get')).toMatchObject({ ok: false, error: 'locked' });
    expect(s.fetch).not.toHaveBeenCalled();
  });
  it('with nothing remembered it is signed out', async () => {
    const s = setup();
    s.vault.load.mockResolvedValueOnce(null);
    expect(await s.api.restore()).toEqual({ signedIn: false, locked: false });
  });
});

describe('cmsBaseUrl', () => {
  it('takes the build URL, and in dev an env override on https or localhost only', () => {
    expect(cmsBaseUrl('https://cms.example.dev', true, 'http://127.0.0.1:1')).toBe('https://cms.example.dev');
    expect(cmsBaseUrl('https://cms.example.dev', false, 'http://127.0.0.1:8790')).toBe('http://127.0.0.1:8790');
    expect(cmsBaseUrl('https://cms.example.dev', false, 'http://evil.example')).toBe('https://cms.example.dev');
    expect(cmsBaseUrl('https://cms.example.dev/', false, 'http://localhost:8790/')).toBe('http://localhost:8790');
    expect(cmsBaseUrl('http://evil.example', true, undefined)).toBeNull();
    expect(cmsBaseUrl('https://u:p@cms.example.dev', true, undefined)).toBeNull();
    expect(cmsBaseUrl('', true, undefined)).toBeNull();
  });
});
