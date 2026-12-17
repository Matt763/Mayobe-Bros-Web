// Settings > Connections, the pure parts: reading the server's answer (never a value of a secret), the groups on screen, the status
// words, the step-up clock, and the sentence for each refusal. No DOM.
import { describe, it, expect } from 'vitest';
import { VAULT_SECRETS, VAULT_PLAIN, VAULT_KEPT } from '../src/shared/vault';
import {
  asConnections, GROUPS, LABEL, KEPT_LABEL, statusOf, sourceText, hintText, changedText, stepUpLeft, outcomeOf, describeTest, fileProblem, CONN_TEXT,
} from '../src/renderer/lib/connections';
import { OTP_TEXT } from '../src/renderer/lib/otp';

const secret = (name: string, over: Record<string, unknown> = {}) => ({
  name, kind: 'secret', set: false, source: 'none', hint: '', updatedBy: null, updatedAt: null, canRestore: false, forced: false, unreadable: false, ...over,
});
const plain = (name: string, over: Record<string, unknown> = {}) => ({ name, kind: 'plain', set: false, source: 'none', value: '', updatedBy: null, updatedAt: null, ...over });
const answer = (over: Record<string, unknown> = {}) => ({
  secrets: VAULT_SECRETS.map((n) => secret(n)), settings: VAULT_PLAIN.map((n) => plain(n)), kept: [...VAULT_KEPT], stepUp: null, maxLen: {}, totpOn: true, ...over,
});
const fail = (status: number, error: string, rest: Record<string, unknown> = {}) => ({ ok: false as const, status, error, ...rest });

describe('asConnections', () => {
  it('reads a whole answer, in the app\'s own order, with a step-up clock and the kept names', () => {
    const c = asConnections(answer({ stepUp: { until: 123 }, secrets: [...VAULT_SECRETS].reverse().map((n) => secret(n)) }))!;
    expect(c.secrets.map((s) => s.name)).toEqual([...VAULT_SECRETS]);
    expect(c.settings.map((s) => s.name)).toEqual([...VAULT_PLAIN]);
    expect(c.kept).toEqual([...VAULT_KEPT]);
    expect(c.stepUp).toEqual({ until: 123 });
  });
  it('knows when the server could not read what is saved in the app (and assumes it could when the answer says nothing)', () => {
    expect(asConnections(answer({ vaultReadable: false }))!.vaultReadable).toBe(false);
    expect(asConnections(answer({ vaultReadable: true }))!.vaultReadable).toBe(true);
    expect(asConnections(answer())!.vaultReadable).toBe(true);
  });
  it('shows a hint only when the server sent one: a short token has none, so no "Ends in" line', () => {
    const c = asConnections(answer({ secrets: VAULT_SECRETS.map((n) => secret(n, n === 'CF_API_TOKEN' ? { set: true, source: 'vault', hint: '' } : {})) }))!;
    expect(hintText(c.secrets.find((r) => r.name === 'CF_API_TOKEN')!.hint)).toBe('');
  });
  it('is null for anything that is not that: a missing name, a repeat, the wrong shape', () => {
    expect(asConnections(null)).toBeNull();
    expect(asConnections('x')).toBeNull();
    expect(asConnections({})).toBeNull();
    expect(asConnections(answer({ secrets: VAULT_SECRETS.slice(1).map((n) => secret(n)) }))).toBeNull();
    expect(asConnections(answer({ secrets: [...VAULT_SECRETS, VAULT_SECRETS[0]].map((n) => secret(n)) }))).toBeNull();
    expect(asConnections(answer({ settings: VAULT_PLAIN.slice(1).map((n) => plain(n)) }))).toBeNull();
    expect(asConnections(answer({ secrets: 'no' }))).toBeNull();
  });
  it('ignores a name it does not know instead of showing it', () => {
    const c = asConnections(answer({ secrets: [...VAULT_SECRETS.map((n) => secret(n)), secret('SOMETHING_NEW')] }))!;
    expect(c.secrets.map((s) => s.name)).not.toContain('SOMETHING_NEW');
  });
  it('keeps only the known fields of a secret: a stray value is dropped, a long hint is cut to nothing', () => {
    const c = asConnections(answer({ secrets: VAULT_SECRETS.map((n) => secret(n, { set: true, source: 'vault', hint: 'abcd', value: 'LEAK-1', token: 'LEAK-2' })) }))!;
    const text = JSON.stringify(c);
    expect(text).not.toContain('LEAK');
    expect(c.secrets[0].hint).toBe('abcd');
    const long = asConnections(answer({ secrets: VAULT_SECRETS.map((n) => secret(n, { set: true, source: 'vault', hint: 'abcdefgh' })) }))!;
    expect(long.secrets.every((s) => s.hint === '')).toBe(true);
    const odd = asConnections(answer({ secrets: VAULT_SECRETS.map((n) => secret(n, { set: true, source: 'vault', hint: 'a b\u202E' })) }))!;
    expect(odd.secrets.every((s) => s.hint === '')).toBe(true);
  });
  it('a source it does not know counts as not set; a plain value loses control and bidi characters', () => {
    const c = asConnections(answer({
      secrets: VAULT_SECRETS.map((n) => secret(n, { set: true, source: 'elsewhere' })),
      settings: VAULT_PLAIN.map((n) => plain(n, { set: true, source: 'vault', value: `a\u202Eb\u0007c` })),
    }))!;
    expect(c.secrets.every((s) => s.source === 'none')).toBe(true);
    expect(c.settings.every((s) => s.value === 'ab c')).toBe(true);
  });
});

describe('what is on screen', () => {
  it('every managed name is in exactly one group and has a label; the kept names have one too', () => {
    const inGroups = GROUPS.flatMap((g) => [...g.secrets, ...g.settings]);
    expect([...inGroups].sort()).toEqual([...VAULT_SECRETS, ...VAULT_PLAIN].sort());
    for (const n of [...VAULT_SECRETS, ...VAULT_PLAIN]) expect(LABEL[n], n).toBeTruthy();
    for (const n of VAULT_KEPT) expect(KEPT_LABEL[n], n).toBeTruthy();
  });
  it('the status word is Connected, Not set or Needs attention, and the source is its own line', () => {
    expect(statusOf({ source: 'vault', set: true }).text).toBe('Connected');
    expect(statusOf({ source: 'cloudflare', set: true }).text).toBe('Connected');
    expect(statusOf({ source: 'none', set: false }).text).toBe('Not set');
    expect(statusOf({ source: 'vault', set: true, forced: true }).text).toBe('Needs attention');
    expect(statusOf({ source: 'vault', set: true, unreadable: true }).text).toBe('Needs attention');
    expect(new Set([statusOf({ source: 'vault', set: true }).tone, statusOf({ source: 'none', set: false }).tone, statusOf({ source: 'vault', set: true, forced: true }).tone]).size).toBe(3);
    // where the value comes from is its own line, never the status word
    expect(sourceText({ source: 'vault', set: true })).toBe('Set in the app');
    expect(sourceText({ source: 'cloudflare', set: true })).toBe('Set on the server');
    expect(sourceText({ source: 'none', set: false })).toBe('');
  });
  it('the hint says only the last characters, and nothing when there are none', () => {
    expect(hintText('zX9Q')).toBe('Ends in zX9Q');
    expect(hintText('')).toBe('');
  });
  it('who changed it and when; a server value has no such line', () => {
    expect(changedText({ source: 'vault', updatedBy: 'Dev Owner', updatedAt: Date.UTC(2026, 11, 15, 9, 30) })).toMatch(/^Changed by Dev Owner on /);
    expect(changedText({ source: 'vault', updatedBy: null, updatedAt: Date.UTC(2026, 11, 15, 9, 30) })).toMatch(/^Changed on /);
    expect(changedText({ source: 'cloudflare', updatedBy: null, updatedAt: null })).toBe('');
    expect(changedText({ source: 'vault', updatedBy: 'x', updatedAt: null })).toBe('');
  });
});

describe('the step-up clock', () => {
  it('is the time left, or null once it is over or when there is none', () => {
    const now = 1_000_000;
    expect(stepUpLeft({ until: now + 4 * 60_000 + 10_000 }, now)).toEqual({ ms: 250_000, text: 'About 4 minutes left.' });
    expect(stepUpLeft({ until: now + 61_000 }, now)?.text).toBe('About 1 minute left.');
    expect(stepUpLeft({ until: now + 20_000 }, now)?.text).toBe('Less than a minute left.');
    expect(stepUpLeft({ until: now }, now)).toBeNull();
    expect(stepUpLeft({ until: now - 5 }, now)).toBeNull();
    expect(stepUpLeft(null, now)).toBeNull();
  });
});

describe('outcomeOf: the sentence for each refusal', () => {
  it('a missing step-up sends the person back to the OTP, never an error', () => {
    expect(outcomeOf(fail(403, 'step_up_required'))).toEqual({ kind: 'step_up' });
  });
  it('a failed test keeps the plain message and whether it may be saved anyway', () => {
    expect(outcomeOf(fail(422, 'test_failed', { part: 'token', message: 'Cloudflare refused this token.', canSaveAnyway: true }))).toEqual({
      kind: 'failed_test', message: 'Cloudflare refused this token.', part: 'token', canSaveAnyway: true,
    });
    const odd = outcomeOf(fail(422, 'test_failed', { canSaveAnyway: 'yes' })) as { message: string; canSaveAnyway: boolean };
    expect(odd.canSaveAnyway).toBe(false);
    expect(odd.message).toBe(CONN_TEXT.testFailed);
  });
  it('the OTP refusals use the sign-in wording', () => {
    expect(outcomeOf(fail(401, 'totp_wrong'))).toMatchObject({ kind: 'error', text: OTP_TEXT.totpWrong });
    expect(outcomeOf(fail(401, 'totp_used'))).toMatchObject({ kind: 'error', text: OTP_TEXT.totpUsed });
    expect(outcomeOf(fail(403, 'account_locked'))).toMatchObject({ kind: 'error', text: OTP_TEXT.accountLocked });
    expect(outcomeOf(fail(409, 'totp_off'))).toMatchObject({ kind: 'error', text: CONN_TEXT.totpOff });
  });
  it('a wait is named in minutes', () => {
    expect(outcomeOf(fail(429, 'locked', { retryAfter: 300 }))).toMatchObject({ kind: 'error', text: 'Too many tries. Try again in 5 minutes.' });
    expect((outcomeOf(fail(429, 'rate_limited', { retryAfter: 30 })) as { text: string }).text).toMatch(/^Too many requests\. Try again in 30 seconds\.$/);
  });
  it('every value problem and every other id has its own sentence', () => {
    for (const id of ['value_required', 'value_spaces', 'value_characters', 'value_short', 'value_long', 'not_key_file', 'bad_value', 'bad_setting']) {
      const o = outcomeOf(fail(400, id)) as { kind: string; text: string; field?: boolean };
      expect(o.kind, id).toBe('error');
      expect(o.field, id).toBe(true);
      expect(o.text.length, id).toBeGreaterThan(8);
    }
    for (const [status, id] of [[400, 'kept_on_server'], [400, 'unknown_name'], [400, 'no_failed_test'], [404, 'not_set'], [404, 'no_previous'], [409, 'previous_unreadable'], [409, 'changed'], [403, 'forbidden']] as const) {
      const o = outcomeOf(fail(status, id)) as { kind: string; text: string };
      expect(o.kind, id).toBe('error');
      expect(o.text, id).not.toBe(CONN_TEXT.generic);
    }
  });
  it('anything unknown is the general sentence; a network problem says so', () => {
    expect(outcomeOf(fail(500, 'boom'))).toMatchObject({ kind: 'error', text: CONN_TEXT.generic });
    expect(outcomeOf(fail(0, 'network'))).toMatchObject({ kind: 'error', text: 'The server cannot be reached. Check your internet connection and try again.' });
  });
  it('no sentence names a value that was sent', () => {
    const o = outcomeOf(fail(422, 'test_failed', { part: 'token', message: 'Refused.', canSaveAnyway: true, value: 'LEAK-9' }));
    expect(JSON.stringify(o)).not.toContain('LEAK');
  });
});

describe('describeTest', () => {
  it('a pass lists what was proven; pending says what is still to do; a failure is the plain message', () => {
    expect(describeTest({ passed: true, checked: ['Cloudflare says the token is active', 'It can read statistics'] })).toEqual({
      kind: 'passed', lines: ['Cloudflare says the token is active', 'It can read statistics'],
    });
    expect(describeTest({ passed: true, checked: [], pending: 'Saved without a test: it is checked later.' })).toEqual({ kind: 'pending', lines: ['Saved without a test: it is checked later.'] });
    expect(describeTest({ passed: false, part: 'token', message: 'Refused.', checked: [] })).toEqual({ kind: 'failed', lines: ['Refused.'] });
    expect(describeTest(null)).toBeNull();
    expect(describeTest({ passed: 'yes' })).toBeNull();
  });
  it('text from the server loses control and bidi characters and is cut', () => {
    const d = describeTest({ passed: true, checked: [`ok\u202E\u0007${'x'.repeat(400)}`] })!;
    expect(d.lines[0].startsWith('ok')).toBe(true);
    expect(d.lines[0]).not.toMatch(/[\u202E\u0007]/);
    expect(d.lines[0].length).toBeLessThanOrEqual(301);
  });
});

describe('fileProblem', () => {
  it('takes a small json file and nothing else', () => {
    expect(fileProblem({ name: 'key.json', size: 2400 })).toBeNull();
    expect(fileProblem({ name: 'KEY.JSON', size: 1 })).toBeNull();
    expect(fileProblem({ name: 'key.txt', size: 100 })).toBe(CONN_TEXT.fileType);
    expect(fileProblem({ name: 'key.json', size: 8193 })).toBe(CONN_TEXT.fileSize);
    expect(fileProblem({ name: 'key.json', size: 0 })).toBe(CONN_TEXT.fileEmpty);
  });
});

describe('a refusal is final, a lost connection may be saved anyway (the server decides)', () => {
  it('reads canSaveAnyway only from the server, true only as a boolean true', () => {
    const base = { part: 'token', message: 'Cloudflare refused this token.' };
    expect(outcomeOf(fail(422, 'test_failed', { ...base, canSaveAnyway: false }))).toMatchObject({ kind: 'failed_test', canSaveAnyway: false });
    expect(outcomeOf(fail(422, 'test_failed', { part: 'connection', message: 'Cloudflare could not be reached.', canSaveAnyway: true }))).toMatchObject({ canSaveAnyway: true });
    expect(outcomeOf(fail(422, 'test_failed', { ...base }))).toMatchObject({ canSaveAnyway: false });
  });
  it('says so in plain words: a refused key is not saved', () => {
    expect(CONN_TEXT.refusedFinal).toBe('A key that the service refused is not saved. Change the value and try again.');
    expect(CONN_TEXT.clipboard).toBe('The key may still be in your clipboard. Copy something else to clear it.');
  });
});
