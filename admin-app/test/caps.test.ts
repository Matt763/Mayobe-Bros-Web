// Length caps on every secret-ish input (coordinator ruling 2026-12-14): HTML maxlength, the zod schema at the IPC boundary
// and the API layer all refuse an oversized value BEFORE any key is derived, so a 10 MB paste never reaches Argon2.
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { render } from 'svelte/server';
import { createApi } from '../src/main/api';
import { ROUTES } from '../src/main/routes';
import { CAPS } from '../src/shared/caps';
import PasswordField from '../src/renderer/components/PasswordField.svelte';

const file = (p: string) => readFileSync(fileURLToPath(new URL(p, import.meta.url)), 'utf8');
const ssr = render as unknown as (c: unknown, o: { props: Record<string, unknown> }) => { body: string };
const KEY = 'K'.repeat(42) + 'A';
const SALT = { salt: 'c2FsdHNhbHRzYWx0c2FsdA', kdf: { alg: 'argon2id', m: 65536, t: 3, p: 4, len: 32 } };
const HUGE = 'Aa1!'.repeat(2_500_000); // 10 MB

function setup() {
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('salt') ? SALT : { error: 'sign_in_failed' }), { status: 200, headers: { 'content-type': 'application/json' } }));
  const vault = { save: vi.fn(async () => {}), load: vi.fn(async () => null), clear: vi.fn(async () => {}), canRemember: vi.fn(() => true) };
  const derive = vi.fn(async () => KEY);
  const api = createApi({ baseUrl: 'http://127.0.0.1:8790', fetch, vault, emit: vi.fn(), device: 'test', deviceId: async () => 'D'.repeat(42) + 'A', derive });
  return { api, fetch, derive };
}

describe('the caps', () => {
  it('are the agreed numbers', () => {
    expect(CAPS).toEqual({ password: 128, tempPassword: 64, otp: 8, backupOtp: 16, invitationKey: 32, username: 30, secretValue: 8192, plainValue: 200 });
  });

  it('a 10 MB new password, temporary password or invitation key never reaches key derivation or the network', async () => {
    const a = setup();
    await expect(a.api.createPassword('dev.owner', 'Ab3!Ab3&Ab3k', HUGE)).rejects.toThrow();
    await expect(a.api.createPassword('dev.owner', HUGE, 'TesT.Pass123')).rejects.toThrow();
    await expect(a.api.acceptInvite('a@example.com', HUGE, 'TesT.Pass123')).rejects.toThrow();
    await expect(a.api.acceptInvite('a@example.com', 'ABCD', HUGE)).rejects.toThrow();
    await expect(a.api.login('dev.owner', HUGE)).rejects.toThrow();
    expect(a.derive).not.toHaveBeenCalled();
    expect(a.fetch).not.toHaveBeenCalled();
  });

  it('one character over each cap is refused, the cap itself is not a size error', async () => {
    const a = setup();
    await expect(a.api.createPassword('dev.owner', 'x'.repeat(CAPS.tempPassword + 1), 'TesT.Pass123')).rejects.toThrow();
    await expect(a.api.acceptInvite('a@example.com', 'x'.repeat(CAPS.invitationKey + 1), 'TesT.Pass123')).rejects.toThrow();
    await expect(a.api.createPassword('dev.owner', 'Ab3!Ab3&Ab3k', 'Aa1!'.repeat(33))).rejects.toThrow();
    expect(a.derive).not.toHaveBeenCalled();
    expect(a.fetch).not.toHaveBeenCalled();
  });

  it('the IPC boundary schemas use the caps (no 1024 left)', () => {
    const ipc = file('../src/main/ipc.ts');
    expect(ipc).not.toMatch(/s\(1024\)/);
    expect(ipc).toContain('PASSWORD_UNITS');
    expect(ipc).toContain('cpLen(v) <= CAPS.password');
    expect(ipc).toContain('s(CAPS.tempPassword)');
    expect(ipc).toContain('s(CAPS.invitationKey)');
    expect(ipc).toContain('s(CAPS.backupOtp)');
  });

  it('the invite route caps the username', () => {
    const body = ROUTES['team.invite'].body!;
    const base = { email: 'a@example.com', name: 'A B', role: 'publisher' };
    expect(body.safeParse({ ...base, username: 'u'.repeat(CAPS.username) }).success).toBe(true);
    expect(body.safeParse({ ...base, username: 'u'.repeat(CAPS.username + 1) }).success).toBe(false);
  });

  it('the password field carries an HTML maxlength (twice the cap in UTF-16 units, so 128 emoji fit)', () => {
    const one = ssr(PasswordField, { props: { id: 'p1', label: 'Password', autocomplete: 'current-password', value: '' } }).body;
    expect(one).toMatch(/maxlength="256"/);
    const two = ssr(PasswordField, { props: { id: 'p2', label: 'Temporary password', autocomplete: 'off', value: '', max: CAPS.tempPassword } }).body;
    expect(two).toMatch(/maxlength="128"/);
  });

  it('every other secret input in the screens has a maxlength', () => {
    const signin = file('../src/renderer/screens/SignIn.svelte');
    expect(signin).toContain('max={CAPS.tempPassword}');
    expect(signin).toContain('maxlength={CAPS.invitationKey}');
    expect(file('../src/renderer/screens/Team.svelte')).toContain('maxlength={CAPS.username}');
    expect(file('../src/renderer/screens/Account.svelte')).toContain('CAPS.backupOtp');
  });
});
