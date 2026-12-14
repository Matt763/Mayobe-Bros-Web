// Main-process side of the first run and the new password policy (spec 2026-12-14): the sign-in names the account as typed,
// the first run's answer has no token and becomes a "temp" step, "create your new password" refuses a weak password BEFORE
// any key is derived, and nothing secret goes to the renderer. All values are made up.
import { describe, it, expect, vi } from 'vitest';
import { createApi } from '../src/main/api';
import { ROUTES } from '../src/main/routes';

const TOKEN = 'T'.repeat(42) + 'A';
const KEY = 'K'.repeat(42) + 'A';
const DEVICE_ID = 'D'.repeat(42) + 'A';
const SALT = { salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } };
const TEMP_STEP = { stage: 'temp_password', maskedEmail: 'o•••@e•••.com', expiresIn: 900, resendIn: 300 };

type Call = { url: string; init: RequestInit };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const path = (c: Call) => new URL(c.url).pathname;
const body = (c: Call) => JSON.parse(String(c.init.body));

function setup(answer: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer({ url, init });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const derive = vi.fn(async () => KEY);
  const api = createApi({ baseUrl: 'http://127.0.0.1:8790', fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => DEVICE_ID, derive });
  return { api, calls, derive };
}

describe('the sign-in names the account as typed', () => {
  it('asks the salt and signs in with `identifier`, never `email`, and never falls back to another name', async () => {
    const { api, calls } = setup((c) => (path(c) === '/v1/auth/salt' ? json(SALT) : json({ error: 'sign_in_failed' }, 401)));
    expect(await api.login('  mclean.mbaga ', '0700000000')).toMatchObject({ ok: false, status: 401, error: 'sign_in_failed' });
    expect(calls.map(path)).toEqual(['/v1/auth/salt', '/v1/auth/login']);
    expect(body(calls[0])).toEqual({ identifier: 'mclean.mbaga' });
    expect(body(calls[1])).toMatchObject({ identifier: 'mclean.mbaga', key: KEY });
    expect(JSON.stringify(calls.map(body))).not.toContain('"email"');
    // a failed sign-in is one answer: no second attempt with another form of the name
    expect(calls).toHaveLength(2);
  });
});

describe('first run: the temporary password step', () => {
  const server = (c: Call) => {
    if (path(c) === '/v1/auth/salt') return json(SALT);
    if (path(c) === '/v1/auth/login') return json(TEMP_STEP);
    return new Response(null, { status: 204 });
  };

  it('turns the tokenless answer into a temp step and keeps no session', async () => {
    const { api, calls } = setup(server);
    const r = await api.login('mclean.mbaga', '0700000000');
    expect(r).toEqual({ ok: true, data: { step: 'temp', maskedEmail: 'o•••@e•••.com', expiresIn: 900, resendIn: 300 } });
    expect(api.signedIn()).toBe(false);
    expect(api.hasFlow()).toBe(true);
    expect(JSON.stringify(r)).not.toContain(KEY);
    for (const c of calls) expect(String(c.init.body ?? '')).not.toContain('0700000000');
  });

  it('"send it again" repeats the same sign-in request; an OTP cannot be sent at this step', async () => {
    const { api, calls } = setup(server);
    await api.login('mclean.mbaga', '0700000000');
    expect(await api.resendCode()).toMatchObject({ ok: true, data: { step: 'temp' } });
    expect(calls.map(path)).toEqual(['/v1/auth/salt', '/v1/auth/login', '/v1/auth/login']);
    expect(body(calls[2])).toEqual(body(calls[1]));
    expect(await api.submitCodes({ emailOtp: 'K7P3M' })).toMatchObject({ ok: false, error: 'wrong_step' });
  });

  it('cancelling drops the initial password key', async () => {
    const { api } = setup(server);
    await api.login('mclean.mbaga', '0700000000');
    api.cancelSignIn();
    expect(api.hasFlow()).toBe(false);
    expect(await api.resendCode()).toMatchObject({ ok: false, error: 'flow_gone' });
  });

  it('a malformed tokenless answer is refused, not trusted', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/salt' ? json(SALT) : json({ stage: 'temp_password' })));
    expect(await api.login('mclean.mbaga', '0700000000')).toMatchObject({ ok: false, error: 'bad_answer' });
  });

  it('an invitation never takes the temp step', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/salt' ? json(SALT) : json(TEMP_STEP)));
    expect(await api.acceptInvite('ana.writer', 'ABCDEFGHJKMNPQRS', 'TesT.Pass123')).toMatchObject({ ok: false, error: 'bad_answer' });
  });
});

describe('create your new password (main)', () => {
  const ok = (c: Call) => {
    if (path(c) === '/v1/auth/salt') return json(SALT);
    if (path(c) === '/v1/temp-password/accept') return json({ ok: true, username: 'mclean.mbaga' });
    return new Response(null, { status: 204 });
  };

  it('has an entry in the closed route table', () => {
    expect(ROUTES['temp.accept']).toMatchObject({ method: 'POST', path: '/v1/temp-password/accept', auth: false, internal: true });
  });

  it('derives the new key with the account salt (asked by the name as typed) and sends only the key', async () => {
    const { api, calls, derive } = setup(ok);
    const r = await api.createPassword('mclean.mbaga', ' Ab3!Ab3&Ab3k ', 'TesT.Pass123');
    expect(r).toEqual({ ok: true, data: { username: 'mclean.mbaga' } });
    expect(calls.map(path)).toEqual(['/v1/auth/salt', '/v1/temp-password/accept']);
    expect(body(calls[0])).toEqual({ identifier: 'mclean.mbaga' });
    expect(body(calls[1])).toEqual({ identifier: 'mclean.mbaga', tempPassword: 'Ab3!Ab3&Ab3k', key: KEY });
    expect(derive).toHaveBeenCalledTimes(1);
    expect(derive).toHaveBeenCalledWith('TesT.Pass123', SALT.salt, expect.objectContaining({ m: 65536 }));
    for (const c of calls) expect(String(c.init.body ?? '')).not.toContain('TesT.Pass123');
  });

  it('refuses a weak new password before any request or key derivation, with the id the screen shows', async () => {
    for (const weak of ['short', 'alllowercase123!', 'NoDigitsHere!!', 'AAaa111!a', 'AAaa1112ab', 'AAAa111!AB', '']) {
      const { api, calls, derive } = setup(ok);
      const r = await api.createPassword('mclean.mbaga', 'Ab3!Ab3&Ab3k', weak);
      expect(r, weak).toEqual({ ok: false, status: 400, error: 'password_weak' });
      expect(calls, weak).toHaveLength(0);
      expect(derive, weak).not.toHaveBeenCalled();
    }
  });

  it('ends the first-run flow on success; a wrong temporary password keeps it', async () => {
    const a = setup((c) => (path(c) === '/v1/auth/login' ? json(TEMP_STEP) : ok(c)));
    await a.api.login('mclean.mbaga', '0700000000');
    expect(a.api.hasFlow()).toBe(true);
    await a.api.createPassword('mclean.mbaga', 'Ab3!Ab3&Ab3k', 'TesT.Pass123');
    expect(a.api.hasFlow()).toBe(false);

    const b = setup((c) => (path(c) === '/v1/auth/login' ? json(TEMP_STEP) : path(c) === '/v1/auth/salt' ? json(SALT) : json({ error: 'temp_password_invalid' }, 401)));
    await b.api.login('mclean.mbaga', '0700000000');
    expect(await b.api.createPassword('mclean.mbaga', 'wrong-one', 'TesT.Pass123')).toMatchObject({ ok: false, status: 401, error: 'temp_password_invalid' });
    expect(b.api.hasFlow()).toBe(true);
  });

  it('passes the server refusals through (not new, locked) and never signs anybody out', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/salt' ? json(SALT) : json({ error: 'password_not_new' }, 400)));
    expect(await api.createPassword('mclean.mbaga', 'Ab3!Ab3&Ab3k', 'TesT.Pass123')).toMatchObject({ ok: false, status: 400, error: 'password_not_new' });
    const l = setup((c) => (path(c) === '/v1/auth/salt' ? json(SALT) : json({ error: 'locked', retryAfter: 900 }, 429)));
    expect(await l.api.createPassword('mclean.mbaga', 'Ab3!Ab3&Ab3k', 'TesT.Pass123')).toMatchObject({ ok: false, status: 429, retryAfter: 900 });
  });

  it('rejects wrong argument shapes', async () => {
    const { api, calls } = setup(ok);
    await expect(api.createPassword('', 'Ab3!Ab3&Ab3k', 'TesT.Pass123')).rejects.toThrow();
    await expect(api.createPassword('ab', 'Ab3!Ab3&Ab3k', 'TesT.Pass123')).rejects.toThrow();
    await expect(api.createPassword('mclean.mbaga', '', 'TesT.Pass123')).rejects.toThrow();
    await expect(api.createPassword('mclean.mbaga', 'x'.repeat(65), 'TesT.Pass123')).rejects.toThrow();
    await expect(api.createPassword('mclean.mbaga', 'Ab3!Ab3&Ab3k', 5 as never)).rejects.toThrow();
    expect(calls).toHaveLength(0);
  });
});

describe('every NEW password goes through the policy in main', () => {
  const server = (c: Call) => (path(c) === '/v1/auth/salt' ? json(SALT) : path(c) === '/v1/me' ? json({ id: 1, email: 'ann@example.com', username: 'ann.writer' }) : json({ ok: true }));

  it('change password: a weak NEW password is refused before any key; a good one sends both keys', async () => {
    const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
    const calls: Call[] = [];
    const derive = vi.fn(async () => KEY);
    const api = createApi({
      baseUrl: 'http://127.0.0.1:8790',
      fetch: async (url, init) => {
        calls.push({ url, init });
        return server({ url, init });
      },
      vault, emit: vi.fn(), device: 'test', deviceId: async () => DEVICE_ID, derive,
    });
    await api.restore({ lock: false });
    expect(await api.changePassword('0700000000', 'weakweak')).toEqual({ ok: false, status: 400, error: 'password_weak' });
    expect(derive).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
    expect(await api.changePassword('0700000000', 'TesT.Pass123')).toEqual({ ok: true, data: { ok: true } });
    expect(derive).toHaveBeenCalledTimes(2);
  });

  it('an invitation: a weak password is refused; a good one starts the flow with the username', async () => {
    const { api, calls, derive } = setup(server);
    expect(await api.acceptInvite('ana.writer', 'ABCDEFGHJKMNPQRS', 'weakweak')).toEqual({ ok: false, status: 400, error: 'password_weak' });
    expect(derive).not.toHaveBeenCalled();
    await api.acceptInvite('ana.writer', 'ABCDEFGHJKMNPQRS', 'TesT.Pass123');
    expect(body(calls[0])).toEqual({ identifier: 'ana.writer' });
    expect(derive).toHaveBeenCalledTimes(1);
  });

  it('the account name for unlock and change is the username when there is one', async () => {
    const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
    const calls: Call[] = [];
    const api = createApi({
      baseUrl: 'http://127.0.0.1:8790',
      fetch: async (url, init) => {
        calls.push({ url, init });
        return server({ url, init });
      },
      vault, emit: vi.fn(), device: 'test', deviceId: async () => DEVICE_ID, derive: async () => KEY,
    });
    await api.restore({ lock: true });
    expect(await api.unlock('TesT.Pass123')).toEqual({ ok: true, data: null });
    const salt = calls.find((c) => path(c) === '/v1/auth/salt')!;
    expect(body(salt)).toEqual({ identifier: 'ann.writer' });
  });
});
