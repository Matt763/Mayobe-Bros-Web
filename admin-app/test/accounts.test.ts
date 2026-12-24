import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createApi } from '../src/main/api';
import { ROUTES } from '../src/main/routes';
import {
  ACCOUNT_TEXT, accountMessage, needsStepUp, usernameBad, emailOtpProblem, cleanEmailOtp, identityChanges, identityProblems, namesMatch, deleteBlock,
} from '../src/renderer/lib/account';
import { actionLabel } from '../src/renderer/lib/team';

const TOKEN = 'T'.repeat(42) + 'A';
const KEY = 'K'.repeat(42) + 'A';
const BASE = 'http://127.0.0.1:8790';
const read = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => ({ ok: false as const, status, error, ...extra });

async function signedIn() {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const path = new URL(url).pathname;
    if (path === '/v1/auth/salt') return new Response(JSON.stringify({ salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (path === '/v1/me') return new Response(JSON.stringify({ id: 1, email: 'ann@example.com' }), { status: 200, headers: { 'content-type': 'application/json' } });
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } });
  });
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => TOKEN as string | null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const api = createApi({ baseUrl: BASE, fetch, vault, emit: vi.fn(), device: 't', deviceId: async () => 'D'.repeat(42) + 'A', derive: async () => KEY, now: () => 1_000_000 });
  await api.restore({ lock: false });
  return { api, calls };
}

describe('one-action step-up proofs', () => {
  it('me.stepUp takes an optional purpose of exactly three kinds and the owner confirms an email with its OTP', async () => {
    const { api, calls } = await signedIn();
    await api.call('me.stepUp', {}, { otp: '123456' });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ otp: '123456' });
    for (const purpose of ['email', 'authreset', 'delete']) {
      await api.call('me.stepUp', {}, { otp: '123456', purpose } as never);
      expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ otp: '123456', purpose });
    }
    await expect(api.call('me.stepUp', {}, { otp: '123456', purpose: 'everything' } as never)).rejects.toThrow();
    await api.call('team.emailConfirm', { userId: '7' }, { otp: 'ABCD2345' });
    expect(calls.at(-1)!.url).toBe(`${BASE}/v1/team/7/email/confirm`);
    await expect(api.call('team.emailConfirm', { userId: '7' }, { otp: 'x', extra: 1 } as never)).rejects.toThrow();
  });
  it('the screens ask for the right purpose', () => {
    const team = read('../src/renderer/screens/Team.svelte');
    const account = read('../src/renderer/screens/Account.svelte');
    const dialog = read('../src/renderer/screens/StepUpDialog.svelte');
    expect(team).toContain("'authreset'");
    expect(team).toContain("stepPurpose = 'delete'");
    expect(team).toMatch(/'email'\);\s*\n?\s*if \(Object\.keys\(rest\)/);
    expect(account).toContain("'email',\n    );");
    expect(dialog).toContain("{ otp: normalise(otp), purpose }");
    expect(accountMessage(fail(503, 'mail_unavailable'))).toBe(ACCOUNT_TEXT.mailUnavailable);
    expect(accountMessage(fail(503, 'catalog_unavailable'))).toBe(ACCOUNT_TEXT.siteUnavailable);
    expect(ACCOUNT_TEXT.identityEmailNote).not.toMatch(/\bcode\b|Sorry|Please|!/);
  });
});

describe('the account routes', () => {
  it('are in the closed table with the server paths and methods', () => {
    const want: Record<string, [string, string]> = {
      'me.stepUp': ['POST', '/v1/me/step-up'],
      'me.username': ['PUT', '/v1/me/username'],
      'me.email': ['POST', '/v1/me/email'],
      'me.emailConfirm': ['POST', '/v1/me/email/confirm'],
      'me.authenticatorReset': ['POST', '/v1/me/authenticator/reset'],
      'me.authenticatorConfirm': ['POST', '/v1/me/authenticator/confirm'],
      'me.endOthers': ['POST', '/v1/me/sessions/end-others'],
      'team.identity': ['PATCH', '/v1/team/:userId/identity'],
      'team.authenticatorReset': ['POST', '/v1/team/:userId/authenticator/reset'],
      'team.delete': ['DELETE', '/v1/team/:userId'],
      'team.emailConfirm': ['POST', '/v1/team/:userId/email/confirm'],
    };
    const table = ROUTES as unknown as Record<string, { method: string; path: string } | undefined>;
    for (const [n, [m, p]] of Object.entries(want)) expect([table[n]?.method, table[n]?.path], n).toEqual([m, p]);
  });

  it('a username and an email change send the key, never the password', async () => {
    const { api, calls } = await signedIn();
    await api.call('me.username', {}, { username: 'new.name', password: 'my secret password' });
    const a = calls.at(-1)!;
    expect(a.url).toBe(`${BASE}/v1/me/username`);
    expect(a.init.method).toBe('PUT');
    expect(JSON.parse(String(a.init.body))).toEqual({ username: 'new.name', key: KEY });
    await api.call('me.email', {}, { newEmail: 'new@example.com', password: 'my secret password' });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ newEmail: 'new@example.com', key: KEY });
    expect(JSON.stringify(calls.map((c) => c.init.body))).not.toContain('my secret password');
  });

  it('the authenticator reset takes exactly one OTP kind; the owner routes take only their own fields', async () => {
    const { api, calls } = await signedIn();
    await api.call('me.authenticatorReset', {}, { password: 'x', totp: '123456' });
    expect(JSON.parse(String(calls.at(-1)!.init.body))).toEqual({ key: KEY, totp: '123456' });
    await expect(api.call('me.authenticatorReset', {}, { password: 'x', totp: '123456', extra: 1 } as never)).rejects.toThrow();
    await expect(api.call('team.identity', { userId: '7' }, {} as never)).rejects.toThrow();
    await expect(api.call('team.identity', { userId: '7' }, { role: 'owner' } as never)).rejects.toThrow();
    await api.call('team.identity', { userId: '7' }, { name: 'New Name' });
    expect(calls.at(-1)!.url).toBe(`${BASE}/v1/team/7/identity`);
    expect(calls.at(-1)!.init.method).toBe('PATCH');
    await api.call('team.delete', { userId: '7' });
    expect(calls.at(-1)!.init.method).toBe('DELETE');
  });
});

describe('account wording and rules', () => {
  it('maps the server ids to plain sentences', () => {
    expect(accountMessage(fail(409, 'username_taken'))).toBe(ACCOUNT_TEXT.usernameTaken);
    expect(accountMessage(fail(409, 'has_work'))).toBe(ACCOUNT_TEXT.deleteHasWork);
    expect(accountMessage(fail(409, 'not_deactivated'))).toBe(ACCOUNT_TEXT.deleteNotOff);
    expect(accountMessage(fail(400, 'otp_expired'))).toBe(ACCOUNT_TEXT.emailOtpExpired);
    expect(accountMessage(fail(400, 'otp_too_many'))).toBe(ACCOUNT_TEXT.emailOtpTooMany);
    expect(accountMessage(fail(409, 'totp_off'))).toBe(ACCOUNT_TEXT.stepOff);
    expect(accountMessage(fail(429, 'rate_limited', { retryAfter: 30 }))).toMatch(/30 seconds/);
  });
  it('knows a missing step-up', () => {
    expect(needsStepUp(fail(403, 'step_up_required'))).toBe(true);
    expect(needsStepUp(fail(403, 'forbidden'))).toBe(false);
  });
  it('checks the sign-in name and the email OTP', () => {
    expect(usernameBad('ab')).not.toBeNull();
    expect(usernameBad('a@b.com')).not.toBeNull();
    expect(usernameBad('good.name-1')).toBeNull();
    expect(emailOtpProblem('')).toBe(ACCOUNT_TEXT.emailOtpRequired);
    expect(emailOtpProblem('ABCD')).not.toBeNull();
    expect(emailOtpProblem('ab cd-2345')).toBeNull();
    expect(cleanEmailOtp('ab cd-2345')).toBe('ABCD2345');
  });
  it('sends only what changed', () => {
    const before = { name: 'Ann Lee', username: 'ann', email: 'ann@example.com' };
    expect(identityChanges(before, { name: 'Ann Lee', username: 'ann', email: 'ANN@example.com' })).toEqual({});
    expect(identityChanges(before, { name: 'Ann L', username: 'Ann2', email: 'ann@example.com' })).toEqual({ name: 'Ann L', username: 'ann2' });
    expect(identityProblems({ name: 'A', username: '', email: 'x' })).toHaveProperty('name');
    expect(identityProblems({ name: 'Ann Lee', username: 'ok.name', email: 'ann@example.com' })).toEqual({});
  });
  it('Delete asks for the name and is blocked with a reason', () => {
    expect(namesMatch(' ann lee ', 'Ann Lee')).toBe(true);
    expect(namesMatch('', 'Ann Lee')).toBe(false);
    expect(namesMatch('Ann', 'Ann Lee')).toBe(false);
    expect(deleteBlock({ id: 2, role: 'publisher', active: true }, 1)).toBe(ACCOUNT_TEXT.deleteNotOff);
    expect(deleteBlock({ id: 2, role: 'publisher', active: false }, 1)).toBeNull();
    expect(deleteBlock({ id: 1, role: 'owner', active: false }, 1)).toBe(ACCOUNT_TEXT.deleteSelf);
  });
  it('the Activity list names every new audit action', () => {
    for (const a of ['account.username', 'account.email', 'account.email_change_started', 'account.email_change_taken', 'account.authenticator_reset_started', 'account.sessions_end_others', 'team.identity', 'team.identity_refused', 'team.authenticator_reset', 'team.delete']) {
      expect(actionLabel(a), a).not.toBe(a);
    }
  });
  it('every audit action the server writes has a label', () => {
    const src = read('../site/cms-worker/src/account.js');
    for (const m of src.matchAll(/audit\(env, [\w.]+, '([a-z_.]+)'/g)) {
      if (m[1] === 'mail.fail') continue;
      expect(actionLabel(m[1]), m[1]).not.toBe(m[1]);
    }
  });
});

describe('the screens keep no secret', () => {
  const account = read('../src/renderer/screens/Account.svelte');
  const team = read('../src/renderer/screens/Team.svelte');
  const step = read('../src/renderer/screens/StepUpDialog.svelte');
  it('Account drops passwords, OTPs and the seed on a lock and when it closes', () => {
    expect(account).toMatch(/\$effect\(\(\) => \{\s*if \(\$locked\) dropSecrets\(\);/);
    expect(account).toContain('onDestroy(dropSecrets)');
    for (const v of ['unPw', 'emPw', 'emOtp', 'rcPw', 'naPw', 'naOtp', 'pwCur', 'naSetup', 'fresh']) expect(account, v).toMatch(new RegExp(`dropSecrets\\(\\) \\{[\\s\\S]*?${v} =`));
  });
  it('a cancelled step-up forgets the passwords', () => {
    expect(account).toMatch(/function stepCancelled\(\) \{[^}]*unPw = '';[^}]*emPw = '';/);
  });
  it('the step-up dialog empties its field after every try and when it goes', () => {
    expect(step).toMatch(/busy = false;\s*otp = '';/);
    expect(step).toContain('onDestroy');
  });
  it('Team clears the typed name on a lock and has no raw HTML', () => {
    expect(team).toMatch(/if \(\$locked\) \{\s*pendingOtp = '';\s*delTyped = '';/);
    for (const f of [account, team, step]) expect(f).not.toContain('{@html');
  });
  it('the email OTP is never kept after the change or a refusal', () => {
    expect(account).toMatch(/emBusy = false;\s*emOtp = '';/);
  });
});
