// The app's side of passkeys: main's sign-in pairing (what it passes on, what it keeps, what ends it) and the renderer's readers and
// sentences (lib/passkeys.ts). The ceremony itself is in e2e/passkey.spec.ts with a real browser page.
import { describe, it, expect, vi } from 'vitest';
import { createApi } from '../src/main/api';
import { PASSKEY_TEXT, asFrom, asPairing, asPasskeys, clock, fromLine, numberGroups, passkeyMessage } from '../src/renderer/lib/passkeys';

const BASE = 'http://127.0.0.1:8790';
const TOKEN = 'T'.repeat(42) + 'A';
const ID = 'I'.repeat(21) + 'A';
const POLL = 'P'.repeat(42) + 'A';
const CH = 'C'.repeat(21) + 'A';
const LINK = `http://localhost:8790/passkey/l#${ID}.${'o'.repeat(30)}`;
type Call = { url: string; init: RequestInit };
const res = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8' } });
const path = (c: Call) => new URL(c.url).pathname;

function setup(answer: (c: Call) => Response) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => { calls.push({ url, init }); return answer({ url, init }); });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => null as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const api = createApi({ baseUrl: BASE, fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => 'D'.repeat(42) + 'A', derive: async () => 'K'.repeat(43), now: () => 1_000_000 });
  return { api, calls };
}

const begin = { id: ID, poll: POLL, url: LINK, number: '482913', expiresIn: 120, label: 'Linux, Chrome', from: { place: 'Dar es Salaam, TZ', browser: 'Chrome on Linux', at: 1_000_000 } };

describe('main: the passkey sign-in pairing', () => {
  it('begin passes on the number, the label and who is asking, and keeps the poll secret', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/passkey/begin' ? res(begin) : res({})));
    const r = await api.passkey('begin');
    expect(r).toEqual({ ok: true, data: { url: LINK, number: '482913', expiresIn: 120, label: 'Linux, Chrome', from: begin.from } });
    expect(JSON.stringify(r)).not.toContain(POLL);
    expect(JSON.stringify(r)).not.toContain(ID + '"');
  });

  it('an answer without a 6-digit number is refused', async () => {
    const { api } = setup(() => res({ ...begin, number: '12ab56' }));
    expect(await api.passkey('begin')).toMatchObject({ ok: false, error: 'bad_answer' });
  });

  it('a wait for the email OTP (otp_wait) keeps the sign-in, so "Send it again" works', async () => {
    let wait = true;
    const { api } = setup((c) => {
      const p = path(c);
      if (p === '/v1/auth/passkey/begin') return res(begin);
      if (p === '/v1/auth/passkey/poll') return res({ status: 'device_otp', challenge: CH });
      if (p === '/v1/auth/passkey/device-otp' && wait) { wait = false; return res({ error: 'otp_wait', retryAfter: 42, hourly: false }, 429); }
      if (p === '/v1/auth/passkey/device-otp') return res({ error: 'otp_needed', challenge: CH, stage: 'email', maskedEmail: 'o•••@d•••.local', expiresIn: 600, resendIn: 60 }, 401);
      return res({});
    });
    await api.passkey('begin');
    expect(await api.passkey('poll')).toEqual({ ok: true, data: { status: 'device_otp' } });
    expect(await api.passkey('deviceOtp')).toMatchObject({ ok: false, status: 429, error: 'otp_wait', retryAfter: 42 });
    expect(await api.passkey('deviceOtp')).toEqual({ ok: true, data: { status: 'email', masked: 'o•••@d•••.local' } });
  });

  it('an expired or refused pairing is forgotten at once', async () => {
    const { api } = setup((c) => (path(c) === '/v1/auth/passkey/begin' ? res(begin) : res({ status: 'expired' })));
    await api.passkey('begin');
    expect(await api.passkey('poll')).toEqual({ ok: true, data: { status: 'expired' } });
    expect(await api.passkey('poll')).toMatchObject({ ok: false, error: 'flow_gone' });
  });

  it('a refusal of the poll ends the pairing; cancel forgets it', async () => {
    let n = 0;
    const { api } = setup((c) => (path(c) === '/v1/auth/passkey/begin' ? res(begin) : (n++, res({ error: 'sign_in_failed' }, 401))));
    await api.passkey('begin');
    expect(await api.passkey('poll')).toMatchObject({ ok: false });
    expect(await api.passkey('poll')).toMatchObject({ ok: false, error: 'flow_gone' });
    expect(n).toBe(1);
    await api.passkey('begin');
    await api.passkey('cancel');
    expect(await api.passkey('poll')).toMatchObject({ ok: false, error: 'flow_gone' });
  });
});

describe('renderer: what the screens read', () => {
  it('numbers are shown in two groups of three and the clock as m:ss', () => {
    expect(numberGroups('482913')).toBe('482 913');
    expect(numberGroups('12')).toBe('12');
    expect(clock(120)).toBe('2:00');
    expect(clock(65)).toBe('1:05');
    expect(clock(-3)).toBe('0:00');
  });

  it('asPairing takes a link of the passkey page only and a 6-digit number', () => {
    const ok = asPairing(begin);
    expect(ok).toMatchObject({ url: LINK, number: '482913', expiresIn: 120, label: 'Linux, Chrome' });
    expect(asPairing({ ...begin, url: 'javascript:alert(1)' })).toBeNull();
    expect(asPairing({ ...begin, url: 'http://localhost:8790/other#abc' })).toBeNull();
    expect(asPairing({ ...begin, number: '12345' })).toBeNull();
    expect(asPairing(null)).toBeNull();
  });

  it('who asked is cleaned of control and direction characters and cut', () => {
    const f = asFrom({ place: `Dar‮ es\u0000 Salaam`, browser: 'x'.repeat(500), at: 5 });
    expect(f?.place).toBe('Dar es Salaam');
    expect(f?.browser.length).toBe(80);
    expect(fromLine({ place: 'Dar es Salaam, TZ', browser: 'Chrome on Linux', at: 0 })).toBe('This request was made from near Dar es Salaam, TZ, Chrome on Linux.');
    expect(fromLine(null)).toBe('');
  });

  it('the list of passkeys keeps only what it shows, and needs-adding', () => {
    const d = asPasskeys({ passkeys: [{ id: 3, name: 'Office laptop', createdAt: 1, lastUsedAt: null, synced: true, needsAdding: true, publicKey: 'SECRET' }, { id: 'x' }], max: 5 });
    expect(d).toEqual({ list: [{ id: 3, name: 'Office laptop', createdAt: 1, lastUsedAt: null, synced: true, needsAdding: true }], max: 5 });
    expect(asPasskeys({})).toBeNull();
  });

  it('each refusal has its own plain sentence', () => {
    const m = (error: string, status = 400) => passkeyMessage({ ok: false, status, error } as never);
    expect(m('totp_wrong')).toBe('That authenticator OTP is not right.');
    expect(m('totp_used')).toBe('That authenticator OTP was already used. Wait for the next one.');
    expect(m('totp_off')).toBe('Turn on the authenticator in Account & Security first.');
    expect(m('sign_in_failed', 401)).toBe('That password is not right.');
    expect(m('email_otp_wrong', 401)).toBe('That email OTP is not right.');
    expect(m('email_otp_expired', 401)).toBe('That email OTP has run out. Start again.');
    expect(m('too_many_passkeys', 409)).toBe('You have the most passkeys allowed. Remove one first.');
    expect(m('whatever', 500)).toBe('That did not work. Try again.');
  });

  it('every sentence follows the wording rules', () => {
    for (const t of Object.values(PASSKEY_TEXT)) expect(t).not.toMatch(/Sorry|Please|!|\bcodes?\b(?<!QR code)/i);
    for (const e of ['totp_wrong', 'totp_used', 'totp_off', 'sign_in_failed', 'email_otp_wrong', 'email_otp_expired', 'x']) {
      expect(passkeyMessage({ ok: false, status: 400, error: e } as never)).not.toMatch(/Sorry|Please|!|\bcodes?\b/i);
    }
    expect(passkeyMessage({ ok: false, status: 503, error: 'notice_unavailable' } as never)).toBe('The security alert could not be sent, so nothing was changed. Try again later.');
  });
});

describe('main: the pairing of a passkey being ADDED (Account) keeps its poll secret too', () => {
  const addBegin = { id: ID, poll: POLL, url: `http://localhost:8790/passkey/r#${ID}.${'o'.repeat(30)}`, number: '482913', expiresIn: 120, label: 'Office laptop', from: { place: 'Dar es Salaam, TZ', browser: 'Chrome on Linux', at: 1_000_000 } };
  async function signedIn(answer: (c: Call) => Response) {
    const s = setup((c) => {
      if (path(c) === '/v1/auth/passkey/begin') return res(begin);
      if (path(c) === '/v1/auth/salt') return res({ salt: 'S'.repeat(22), kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } });
      if (path(c) === '/v1/auth/passkey/poll') return res({ status: 'signed_in', token: TOKEN, me: { email: 'owner@example.com', username: 'owner' } });
      return answer(c);
    });
    await s.api.passkey('begin');
    expect((await s.api.passkey('poll')).ok).toBe(true);
    return s;
  }

  it('the answer to begin has no id and no poll secret; the poll asks with nothing and sends the secret in a header', async () => {
    const { api, calls } = await signedIn((c) => (path(c) === '/v1/me/passkeys/begin' ? res(addBegin) : res({ status: 'wait' })));
    const r = await api.call('passkey.begin', {}, { password: 'x'.repeat(12), name: 'Office laptop' });
    expect(r.ok).toBe(true);
    const data = (r as { data: Record<string, unknown> }).data;
    expect(Object.keys(data).sort()).toEqual(['expiresIn', 'from', 'label', 'number', 'url']);
    expect(JSON.stringify(r)).not.toContain(POLL);
    expect(JSON.stringify(r)).not.toContain(`"id":"${ID}"`);
    const p = await api.call('passkey.poll', {});
    expect(p).toEqual({ ok: true, data: { status: 'wait' } });
    const last = calls.filter((c) => path(c) === '/v1/me/passkeys/poll').at(-1)!;
    expect(new Headers(last.init.headers).get('x-poll')).toBe(POLL);
    expect(last.url).not.toContain(POLL);
    // the screen cannot choose another pairing: ids and secrets it sends are refused
    await expect(api.call('passkey.poll', { id: ID, poll: POLL })).rejects.toThrow();
  });

  it('with no pairing the poll answers flow_gone; a finished, refused or cancelled pairing is forgotten', async () => {
    let status: unknown = 'wait';
    const { api } = await signedIn((c) => (path(c) === '/v1/me/passkeys/begin' ? res(addBegin) : status === 'err' ? res({ error: 'passkey_failed' }, 400) : res({ status })));
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false, error: 'flow_gone' });
    const begin2 = () => api.call('passkey.begin', {}, { password: 'x'.repeat(12), name: 'A' });
    await begin2();
    status = 'ready';
    expect((await api.call('passkey.poll', {})).ok).toBe(true);
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false, error: 'flow_gone' });
    await begin2();
    status = 'err';
    expect((await api.call('passkey.poll', {})).ok).toBe(false);
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false, error: 'flow_gone' });
    status = 'wait';
    await begin2();
    await api.passkey('cancel');
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false, error: 'flow_gone' });
  });

  it('locking the app or signing out forgets it', async () => {
    const { api } = await signedIn((c) => (path(c) === '/v1/me/passkeys/begin' ? res(addBegin) : res({ status: 'wait' })));
    await api.call('passkey.begin', {}, { password: 'x'.repeat(12), name: 'A' });
    api.lock();
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false });
    expect((await api.unlock('x'.repeat(12))).ok).toBe(true);
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false, error: 'flow_gone' }); // not picked up again after the unlock
    await api.call('passkey.begin', {}, { password: 'x'.repeat(12), name: 'A' });
    await api.call('auth.logout');
    expect(await api.call('passkey.poll', {})).toMatchObject({ ok: false });
  });
});
