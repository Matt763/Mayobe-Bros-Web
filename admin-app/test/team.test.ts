import { describe, it, expect } from 'vitest';
import {
  usernameProblem, resetResult, emailedLine, TEAM_TEXT, actionLabel, filterAudit, auditFacets, targetName, detailText, inviteMessage, teamMessage, when, day, asTeam, asAudit,
  type AuditItem, type Member,
} from '../src/renderer/lib/team';
import { MESSAGES } from '../src/renderer/lib/forms';

const items: AuditItem[] = [
  { id: 5, at: 1_700_000_500_000, actorId: 1, actorName: 'Owner One', action: 'team.invite', target: 'user:2', detail: { email: 'p@x.co', role: 'publisher' } },
  { id: 4, at: 1_700_000_400_000, actorId: 2, actorName: 'Pat Pub', action: 'auth.login', target: 'user:2', detail: { method: 'totp+email' } },
  { id: 3, at: 1_700_000_300_000, actorId: null, actorName: null, action: 'auth.login_failed', target: 'user:2', detail: { reason: 'password' } },
  { id: 2, at: 1_700_000_200_000, actorId: 1, actorName: 'Owner One', action: 'team.active', target: 'user:2', detail: { active: false } },
];
const team: Member[] = [
  { id: 1, email: 'o@x.co', name: 'Owner One', role: 'owner', active: true, setupDone: true, lastSeen: 1 },
  { id: 2, email: 'p@x.co', name: 'Pat Pub', role: 'publisher', active: false, setupDone: false, lastSeen: null },
];

describe('team screens: wording', () => {
  it('every sentence follows the visitor style (no apology, plea or exclamation mark)', () => {
    for (const [k, m] of Object.entries(TEAM_TEXT)) {
      expect(m, k).not.toMatch(/sorry|please|!/i);
      expect(m.length, k).toBeLessThanOrEqual(120);
    }
  });
  it('the brief\'s sentences are verbatim', () => {
    expect(TEAM_TEXT.codeOnce).toBe('Send this invitation key privately. It works for 7 days.');
    expect(TEAM_TEXT.verifyAddress).toBe('The email OTP goes to this address when they sign in on a new device.');
    expect(MESSAGES.accountOff).toBe('Your account is switched off. Ask the Administrator.');
    expect(MESSAGES.deviceRemoved).toBe('This computer was removed. Sign in again.');
  });
});

describe('activity log', () => {
  it('names actions in plain words; an unknown one is shown as it is', () => {
    expect(actionLabel('team.invite')).toBe('Invited a person');
    expect(actionLabel('recovery.regenerate')).toBe('Made new backup OTPs');
    expect(actionLabel('team.lock_cleared')).toBe('Unlocked an account');
    expect(actionLabel('some.new_thing')).toBe('some.new_thing');
  });
  it('names the connection changes (Settings > Connections) in plain words', () => {
    expect(actionLabel('vault.step_up')).toBe('Confirmed with the authenticator to change connections');
    expect(actionLabel('vault.put')).toBe('Changed a connection key');
    expect(actionLabel('vault.delete')).toBe('Removed a connection key');
    expect(actionLabel('vault.restore')).toBe('Put back an earlier connection key');
    expect(actionLabel('vault.plain.put')).toBe('Changed a connection setting');
    expect(actionLabel('vault.plain.delete')).toBe('Removed a connection setting');
  });
  it('filters by person and by action over the loaded entries', () => {
    expect(filterAudit(items, { person: '', action: '' }).map((i) => i.id)).toEqual([5, 4, 3, 2]);
    expect(filterAudit(items, { person: '1', action: '' }).map((i) => i.id)).toEqual([5, 2]);
    expect(filterAudit(items, { person: 'none', action: '' }).map((i) => i.id)).toEqual([3]);
    expect(filterAudit(items, { person: '1', action: 'team.active' }).map((i) => i.id)).toEqual([2]);
    expect(filterAudit(items, { person: '', action: 'auth.login' }).map((i) => i.id)).toEqual([4]);
  });
  it('offers the people and actions that occur, sorted', () => {
    const f = auditFacets(items);
    expect(f.people).toEqual([{ value: '1', label: 'Owner One' }, { value: '2', label: 'Pat Pub' }, { value: 'none', label: 'No one signed in' }]);
    expect(f.actions.map((a) => a.value)).toEqual(['auth.login', 'auth.login_failed', 'team.active', 'team.invite']);
  });
  it('names a user target from the team, and writes details as plain text', () => {
    expect(targetName('user:2', team)).toBe('Pat Pub');
    expect(targetName('user:9', team)).toBe('user:9');
    expect(targetName(null, team)).toBe('');
    expect(detailText({ email: 'p@x.co', role: 'publisher' })).toBe('email: p@x.co, role: publisher');
    expect(detailText({ active: false })).toBe('active: no');
    expect(detailText({ nested: { a: 1 } })).toBe('nested: {"a":1}');
    expect(detailText({})).toBe('');
    expect(detailText({ slug: '', fromLive: null, kept: 0 })).toBe('kept: 0');
    // identifiers the owner reads are put in words: no "code" in the Activity list
    expect(detailText({ code: 'E_RATE_LIMIT_EXCEEDED' })).toBe('error: E_RATE_LIMIT_EXCEEDED');
    expect(detailText({ reason: 'password_change_code' })).toBe('reason: password_change_otp');
  });
  it('dates are written the same way everywhere', () => {
    expect(when(null)).toBe('Never');
    expect(day(null)).toBe('Never');
    expect(day(Date.UTC(2026, 11, 9, 12, 0))).toMatch(/2026/);
    expect(day(Date.UTC(2026, 11, 9, 12, 0))).not.toMatch(/:/);
    expect(when(Date.UTC(2026, 11, 9, 8, 5))).toMatch(/2026/);
  });
  it('reads only well-shaped answers', () => {
    expect(asTeam(team)).toEqual(team);
    expect(asTeam({})).toBeNull();
    expect(asTeam([{ id: 'x' }])).toBeNull();
    expect(asAudit({ items, next: 2 })).toEqual({ items, next: 2 });
    expect(asAudit({ items: 'x' })).toBeNull();
  });
});

describe('team messages', () => {
  const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => ({ ok: false as const, status, error, ...extra });
  it('invite errors: field errors stay on their fields, others become one sentence', () => {
    expect(inviteMessage(fail(409, 'user_exists'))).toEqual({ fields: { email: TEAM_TEXT.userExists } });
    expect(inviteMessage(fail(422, 'invalid', { fields: { name: 'That name is taken.' } }))).toEqual({ fields: { name: 'That name is taken.' } });
    expect(inviteMessage(fail(503, 'catalog_unavailable'))).toEqual({ form: TEAM_TEXT.catalog });
    expect(inviteMessage(fail(0, 'network'))).toEqual({ form: MESSAGES.network });
  });
  it('other team errors', () => {
    expect(teamMessage(fail(409, 'inactive'))).toBe(TEAM_TEXT.inactive);
    expect(teamMessage(fail(404, 'not_found'))).toBe(TEAM_TEXT.gone);
    expect(teamMessage(fail(403, 'forbidden'))).toBe(TEAM_TEXT.forbidden);
    expect(teamMessage(fail(500, 'server_error'))).toBe(MESSAGES.server);
    expect(TEAM_TEXT.unlocked).toBe('Account unlocked. They can sign in again.');
  });
});

describe("usernames and the CEO's reset (spec 2026-12-14)", () => {
  it('a username: 3 to 30 letters, digits, dots, underscores or hyphens; never an @; saved in lower case', () => {
    expect(usernameProblem('ana.writer')).toBeNull();
    expect(usernameProblem('Ana_Writer-2')).toBeNull();
    expect(usernameProblem('a'.repeat(30))).toBeNull();
    for (const bad of ['ab', 'a'.repeat(31), 'ana writer', 'ana@example.com', 'ana!', 'ñandú']) {
      expect(usernameProblem(bad), bad).toBe('Username needs 3 to 30 letters, digits, dots, underscores or hyphens.');
    }
    expect(usernameProblem('  ')).toBe('Username is required.');
    expect(usernameProblem('')).toBe('Username is required.');
  });
  it('the invite answers a taken or a reserved username on the username field', () => {
    expect(inviteMessage({ ok: false, status: 409, error: 'username_taken' })).toEqual({ fields: { username: 'Username is taken.' } });
    expect(inviteMessage({ ok: false, status: 422, error: 'invalid', fields: { username: 'That username is not available.' } })).toEqual({ fields: { username: 'That username is not available.' } });
  });
  it('the reset answer is read from `temp`, never `code`; `emailed` decides the line', () => {
    expect(resetResult({ temp: 'Ab3!Ab3&Ab3k', expiresIn: 86400, emailed: true })).toEqual({ temp: 'Ab3!Ab3&Ab3k', emailed: true });
    expect(resetResult({ temp: 'Ab3!Ab3&Ab3k', expiresIn: 86400, emailed: false })).toEqual({ temp: 'Ab3!Ab3&Ab3k', emailed: false });
    expect(resetResult({ code: 'ABCDEFGHJKMNPQRS' })).toBeNull();
    expect(resetResult({ temp: '' })).toBeNull();
    expect(resetResult(null)).toBeNull();
    expect(resetResult({ temp: 42 })).toBeNull();
    // a missing flag is never taken for a sent email
    expect(resetResult({ temp: 'Ab3!Ab3&Ab3k' })).toEqual({ temp: 'Ab3!Ab3&Ab3k', emailed: false });
  });
  it('the lines under the temporary password', () => {
    expect(emailedLine('Ana Writer')).toBe('Emailed to Ana Writer.');
    expect(TEAM_TEXT.notEmailed).toBe('The email did not go out. Give it to them yourself.');
    expect(TEAM_TEXT.tempOnce).toBe('Send this temporary password privately. It works once, for 24 hours.');
    expect(TEAM_TEXT.resetDone).toBe('Account reset. Give them the temporary password.');
  });
  it('an entry of the team list carries the username (or null)', () => {
    const t = asTeam([{ id: 1, email: 'a@x.co', username: 'ana.writer', name: 'Ana', role: 'publisher', active: true, setupDone: true, lastSeen: null }]);
    expect(t?.[0].username).toBe('ana.writer');
  });
});
