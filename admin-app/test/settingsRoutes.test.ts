// Settings > Connections in main: the closed route table entries, the names, the caps, and what an answer or a refusal may carry.
// The renderer never gets a key back, and a refused value is never in an error text.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ROUTES, type RouteName } from '../src/main/routes';
import { createApi } from '../src/main/api';
import { CAPS } from '../src/shared/caps';
import { VAULT_SECRETS, VAULT_PLAIN, VAULT_KEPT, AI_CLAUDE_MODELS, AI_ACCESS_VALUES, AI_MODEL_SHAPE } from '../src/shared/vault';

const TOKEN = 'T'.repeat(42) + 'A';
const KEY = 'K'.repeat(42) + 'A';
const BASE = 'http://127.0.0.1:8790';
const DEVICE_ID = 'D'.repeat(42) + 'A';
const CANARY = 'CANARY-zq81-mayobe-9f3k2m7x4p1q8-zX9Q';

type Call = { url: string; init: RequestInit };
const jsonRes = (data: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', ...headers } });

function setup(answer: (c: Call) => Response | Promise<Response> = () => jsonRes({ ok: 1 })) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return answer({ url, init });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const emit = vi.fn();
  const api = createApi({ baseUrl: BASE, fetch, vault, emit, device: 'test', deviceId: async () => DEVICE_ID, derive: async () => KEY, now: () => 1_000_000 });
  return { api, calls, fetch, emit, vault };
}
async function signedIn(answer?: (c: Call) => Response | Promise<Response>) {
  const s = setup(answer);
  await s.api.restore({ lock: false });
  return s;
}

const serverList = (name: string): string[] => {
  const src = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/vault.js', import.meta.url)), 'utf8');
  const start = src.indexOf(`export const ${name} = Object.freeze([`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return [...src.slice(start, src.indexOf(']', start)).matchAll(/'([^']+)'/g)].map((x) => x[1]);
};

describe('the names', () => {
  it("equal the server's closed lists, in order", () => {
    expect([...VAULT_SECRETS]).toEqual(serverList('SECRET_NAMES'));
    expect([...VAULT_PLAIN]).toEqual(serverList('PLAIN_NAMES'));
    expect([...VAULT_KEPT]).toEqual(serverList('NEVER'));
  });
  it('the AI lists and shapes equal the server\'s: the Claude models, who may use the tools, and the two model name checks', () => {
    expect([...AI_CLAUDE_MODELS]).toEqual(serverList('AI_CLAUDE_MODELS'));
    expect([...AI_ACCESS_VALUES]).toEqual(serverList('AI_ACCESS_VALUES'));
    const src = readFileSync(fileURLToPath(new URL('../site/cms-worker/src/vault.js', import.meta.url)), 'utf8');
    for (const n of ['AI_OPENAI_MODEL', 'AI_IMAGE_MODEL'] as const) {
      const m = new RegExp(`${n}: \\(v\\) => \\((/.+?/)\\.test\\(v\\)`).exec(src);
      expect(m, n).toBeTruthy();
      expect(String(AI_MODEL_SHAPE[n]), n).toBe(m![1]);
    }
    for (const n of ['ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'GEMINI_API_KEY', 'IUCN_API_TOKEN']) expect(VAULT_SECRETS as readonly string[]).toContain(n);
    for (const n of ['AI_CLAUDE_MODEL', 'AI_OPENAI_MODEL', 'AI_IMAGE_MODEL', 'AI_ACCESS']) expect(VAULT_PLAIN as readonly string[]).toContain(n);
  });
  it('the root of trust is in no managed list', () => {
    for (const k of VAULT_KEPT) {
      expect(VAULT_SECRETS as readonly string[]).not.toContain(k);
      expect(VAULT_PLAIN as readonly string[]).not.toContain(k);
    }
  });
  it('the caps are the ones the brief names (a key file up to 8,192, an OTP up to 8)', () => {
    expect(CAPS.secretValue).toBe(8192);
    expect(CAPS.otp).toBe(8);
    expect(CAPS.plainValue).toBe(200);
  });
});

describe('the route table entries', () => {
  const NAMES = ['settings.get', 'settings.stepUp', 'settings.put', 'settings.test', 'settings.delete', 'settings.restore', 'settings.putPlain', 'settings.deletePlain'] as const;
  it('are all there, signed in, none internal, and none carries a password key', () => {
    for (const n of NAMES) {
      const r = ROUTES[n as RouteName];
      expect(r, n).toBeTruthy();
      expect(r.auth, n).toBe(true);
      expect(r.internal, n).toBeUndefined();
      expect(r.passwordKey, n).toBeUndefined();
    }
  });
  it('use the server methods and paths', () => {
    const want: Record<string, [string, string]> = {
      'settings.get': ['GET', '/v1/settings/connections'], 'settings.stepUp': ['POST', '/v1/settings/step-up'],
      'settings.put': ['PUT', '/v1/settings/secrets/:secret'], 'settings.test': ['POST', '/v1/settings/secrets/:secret/test'],
      'settings.delete': ['DELETE', '/v1/settings/secrets/:secret'], 'settings.restore': ['POST', '/v1/settings/secrets/:secret/restore'],
      'settings.putPlain': ['PUT', '/v1/settings/plain/:plain'], 'settings.deletePlain': ['DELETE', '/v1/settings/plain/:plain'],
    };
    for (const [n, [m, p]] of Object.entries(want)) expect([ROUTES[n as RouteName].method, ROUTES[n as RouteName].path], n).toEqual([m, p]);
  });
});

describe('what main sends', () => {
  it('reads the list with the token and no body', async () => {
    const { api, calls } = await signedIn(() => jsonRes({ secrets: [], settings: [], kept: [] }));
    const r = await api.call('settings.get' as RouteName);
    expect(r.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(`${BASE}/v1/settings/connections`);
    expect(calls[0].init.method).toBe('GET');
    expect(calls[0].init.body).toBeUndefined();
    expect((calls[0].init.headers as Headers).get('authorization')).toBe(`Bearer ${TOKEN}`);
  });

  it('sends the step-up OTP as JSON, at most 8 characters, nothing else', async () => {
    const { api, calls, fetch } = await signedIn();
    await api.call('settings.stepUp' as RouteName, {}, { otp: '123456' });
    expect(calls[0].url).toBe(`${BASE}/v1/settings/step-up`);
    expect(calls[0].init.body).toBe(JSON.stringify({ otp: '123456' }));
    fetch.mockClear();
    for (const bad of [{ otp: '123456789' }, { otp: '1', extra: 1 }, { otp: 123456 }, {}, { totp: '123456' }]) {
      await expect(api.call('settings.stepUp' as RouteName, {}, bad), JSON.stringify(bad)).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('saves a key: PUT to the key\'s own address with the value and the test choice', async () => {
    const { api, calls } = await signedIn();
    await api.call('settings.put' as RouteName, { secret: 'CF_API_TOKEN' }, { value: CANARY });
    await api.call('settings.put' as RouteName, { secret: 'GOOGLE_SA_KEY' }, { value: '{"a":1}', test: 'skip_after_fail' });
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['PUT', `${BASE}/v1/settings/secrets/CF_API_TOKEN`],
      ['PUT', `${BASE}/v1/settings/secrets/GOOGLE_SA_KEY`],
    ]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ value: CANARY });
    expect(JSON.parse(String(calls[1].init.body))).toEqual({ value: '{"a":1}', test: 'skip_after_fail' });
    expect((calls[0].init.headers as Headers).get('content-type')).toBe('application/json');
  });

  it('refuses a name that is not managed, before anything is sent: the root of trust, unknown names, a plain name on the secret route', async () => {
    const { api, fetch } = await signedIn();
    const bad = [...VAULT_KEPT, 'NOT_A_KEY', 'resend_api_key', 'RESEND_API_KEY ', '../x', '', 'MAIL_FROM', 'CF_ACCOUNT_ID'];
    for (const n of bad) {
      for (const route of ['settings.put', 'settings.test', 'settings.delete', 'settings.restore']) {
        await expect(api.call(route as RouteName, { secret: n }, route === 'settings.put' ? { value: CANARY } : undefined), `${route} ${n}`).rejects.toThrow();
      }
    }
    for (const n of [...VAULT_KEPT, 'NOT_A_KEY', 'CF_API_TOKEN', 'RESEND_API_KEY']) {
      await expect(api.call('settings.putPlain' as RouteName, { plain: n }, { value: 'x'.repeat(20) }), `plain ${n}`).rejects.toThrow();
      await expect(api.call('settings.deletePlain' as RouteName, { plain: n }), `plain delete ${n}`).rejects.toThrow();
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refuses a body that is too long, the wrong type, with another key or a test choice it does not know, and never prints the value', async () => {
    const { api, fetch } = await signedIn();
    const p = { secret: 'CF_API_TOKEN' };
    const bodies: unknown[] = [
      { value: CANARY + 'x'.repeat(CAPS.secretValue) }, { value: 12345 }, { value: null }, {}, { value: CANARY, extra: 1 }, { value: CANARY, test: 'maybe' }, { value: CANARY, test: 'skip' },
    ];
    for (const b of bodies) {
      const err = await api.call('settings.put' as RouteName, p, b).then(() => null, (e: Error) => e);
      expect(err, JSON.stringify(b).slice(0, 40)).toBeInstanceOf(Error);
      expect(String(err?.message), 'the error never holds the value').not.toContain('CANARY');
    }
    const longPlain = await api.call('settings.putPlain' as RouteName, { plain: 'MAIL_FROM' }, { value: 'x'.repeat(CAPS.plainValue + 1) }).then(() => null, (e: Error) => e);
    expect(longPlain).toBeInstanceOf(Error);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('tests a key with a body of its own value, or with no body at all (the one in use)', async () => {
    const { api, calls } = await signedIn();
    await api.call('settings.test' as RouteName, { secret: 'RESEND_API_KEY' }, { value: CANARY });
    await api.call('settings.test' as RouteName, { secret: 'RESEND_API_KEY' });
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([['POST', `${BASE}/v1/settings/secrets/RESEND_API_KEY/test`], ['POST', `${BASE}/v1/settings/secrets/RESEND_API_KEY/test`]]);
    expect(JSON.parse(String(calls[0].init.body))).toEqual({ value: CANARY });
    expect(calls[1].init.body).toBeUndefined();
  });

  it('removes, restores and saves plain settings with the right method and address', async () => {
    const { api, calls } = await signedIn();
    await api.call('settings.delete' as RouteName, { secret: 'CF_API_TOKEN' });
    await api.call('settings.restore' as RouteName, { secret: 'CF_API_TOKEN' });
    await api.call('settings.putPlain' as RouteName, { plain: 'MAIL_FROM' }, { value: 'Mayobe Bros Admin <admin@dev.local>' });
    await api.call('settings.deletePlain' as RouteName, { plain: 'MAIL_FROM' });
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['DELETE', `${BASE}/v1/settings/secrets/CF_API_TOKEN`],
      ['POST', `${BASE}/v1/settings/secrets/CF_API_TOKEN/restore`],
      ['PUT', `${BASE}/v1/settings/plain/MAIL_FROM`],
      ['DELETE', `${BASE}/v1/settings/plain/MAIL_FROM`],
    ]);
    expect(calls[0].init.body).toBeUndefined();
    await expect(api.call('settings.delete' as RouteName, { secret: 'CF_API_TOKEN' }, { value: 'x' })).rejects.toThrow();
    // the AI tools: a key and a setting of each kind go to their own addresses; an AI setting is not a secret and a key is not a setting
    calls.length = 0;
    await api.call('settings.put' as RouteName, { secret: 'ANTHROPIC_API_KEY' }, { value: CANARY });
    await api.call('settings.test' as RouteName, { secret: 'GEMINI_API_KEY' });
    await api.call('settings.putPlain' as RouteName, { plain: 'AI_CLAUDE_MODEL' }, { value: 'claude-sonnet-5-6' });
    await api.call('settings.putPlain' as RouteName, { plain: 'AI_ACCESS' }, { value: 'admins' });
    await api.call('settings.deletePlain' as RouteName, { plain: 'AI_IMAGE_MODEL' });
    expect(calls.map((c) => [c.init.method, c.url])).toEqual([
      ['PUT', `${BASE}/v1/settings/secrets/ANTHROPIC_API_KEY`],
      ['POST', `${BASE}/v1/settings/secrets/GEMINI_API_KEY/test`],
      ['PUT', `${BASE}/v1/settings/plain/AI_CLAUDE_MODEL`],
      ['PUT', `${BASE}/v1/settings/plain/AI_ACCESS`],
      ['DELETE', `${BASE}/v1/settings/plain/AI_IMAGE_MODEL`],
    ]);
    await expect(api.call('settings.put' as RouteName, { secret: 'AI_ACCESS' }, { value: CANARY })).rejects.toThrow();
    await expect(api.call('settings.putPlain' as RouteName, { plain: 'OPENAI_API_KEY' }, { value: 'x'.repeat(20) })).rejects.toThrow();
    await expect(api.call('settings.putPlain' as RouteName, { plain: 'AI_ACCESS' }, { value: '' })).rejects.toThrow();
    expect(calls).toHaveLength(5);
  });

  it('sends nothing while the app is locked (423), and the key stays unsent', async () => {
    const s = await signedIn();
    s.api.lock();
    s.fetch.mockClear();
    const r = await s.api.call('settings.put' as RouteName, { secret: 'CF_API_TOKEN' }, { value: CANARY });
    expect(r).toMatchObject({ ok: false, status: 423, error: 'locked' });
    expect(s.fetch).not.toHaveBeenCalled();
  });
});

describe('what comes back', () => {
  it('a refused test keeps its plain parts (part, message, canSaveAnyway) and the app stays signed in', async () => {
    const { api, emit } = await signedIn(() => jsonRes({ error: 'test_failed', part: 'token', message: 'Cloudflare refused this token.', canSaveAnyway: true }, 422));
    const r = await api.call('settings.put' as RouteName, { secret: 'CF_API_TOKEN' }, { value: CANARY });
    expect(r).toMatchObject({ ok: false, status: 422, error: 'test_failed', part: 'token', message: 'Cloudflare refused this token.', canSaveAnyway: true });
    expect(JSON.stringify(r)).not.toContain('CANARY');
    expect(emit).not.toHaveBeenCalled();
  });
  it('a step-up refusal (403) and a wrong OTP (401 totp_wrong) do not sign the app out', async () => {
    const a = await signedIn(() => jsonRes({ error: 'step_up_required' }, 403));
    expect(await a.api.call('settings.put' as RouteName, { secret: 'CF_API_TOKEN' }, { value: CANARY })).toMatchObject({ ok: false, status: 403, error: 'step_up_required' });
    expect(a.emit).not.toHaveBeenCalled();
    const b = await signedIn(() => jsonRes({ error: 'totp_wrong' }, 401));
    expect(await b.api.call('settings.stepUp' as RouteName, {}, { otp: '000000' })).toMatchObject({ ok: false, status: 401, error: 'totp_wrong' });
    expect(b.emit).not.toHaveBeenCalled();
    expect(b.vault.clear).not.toHaveBeenCalled();
  });
  it('a rate limit carries Retry-After', async () => {
    const { api } = await signedIn(() => jsonRes({ error: 'rate_limited' }, 429, { 'retry-after': '120' }));
    expect(await api.call('settings.get' as RouteName)).toMatchObject({ ok: false, status: 429, error: 'rate_limited', retryAfter: 120 });
  });
  it('control and bidirectional characters in a server sentence are removed', async () => {
    const { api } = await signedIn(() => jsonRes({ error: 'test_failed', part: 'token', message: 'Refused\u202E by\u0007 Cloudflare.', canSaveAnyway: true }, 422));
    const r = await api.call('settings.test' as RouteName, { secret: 'CF_API_TOKEN' }, { value: CANARY });
    expect(r).toMatchObject({ ok: false, message: 'Refused by Cloudflare.' });
  });
  it('the metadata answer arrives whole; it has no value field of any secret', async () => {
    const answer = { secrets: [{ name: 'CF_API_TOKEN', kind: 'secret', set: true, source: 'vault', hint: 'zX9Q', updatedBy: 'A', updatedAt: 1, canRestore: false, forced: false, unreadable: false }], settings: [], kept: [], stepUp: null };
    const { api } = await signedIn(() => jsonRes(answer));
    const r = await api.call('settings.get' as RouteName);
    expect(r).toEqual({ ok: true, data: answer });
  });
});
