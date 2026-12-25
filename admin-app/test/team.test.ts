import { describe, it, expect } from 'vitest';
import {
  usernameProblem, resetResult, emailedLine, TEAM_TEXT, actionLabel, filterAudit, auditFacets, targetName, detailText, inviteMessage, teamMessage, when, day, asTeam, asAudit, auditSite, auditForSite, auditSiteName,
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

describe('the activity log and several websites', () => {
  const row = (action: string, target: string | null = null, detail: Record<string, unknown> = {}, id = 1): AuditItem => ({ id, at: id, actorId: 1, actorName: 'Ann', action, target, detail });

  it('an entry about a website says which one; an entry about an account, the team or a connection says none', () => {
    // the first website: no name in front (its entries are written as they always were)
    expect(auditSite(row('post.published', 'post:my-post', { commit: 'a'.repeat(40) }))).toBe('');
    expect(auditSite(row('draft.create', 'draft:abc', { slug: 'x' }))).toBe('');
    expect(auditSite(row('media.add', 'draft:abc', { name: 'cover.webp' }))).toBe('');
    expect(auditSite(row('page.updated', 'page:privacy-policy'))).toBe('');
    expect(auditSite(row('comment.replied', 'comment:7'))).toBe('');
    expect(auditSite(row('site.settings', null))).toBe('');
    expect(auditSite(row('necta.published', 'csee-2026', { run: 3 }))).toBe('');
    for (const a of ['checked', 'quiet_check', 'ignored', 'restored', 'label_added', 'started', 'paused', 'resumed', 'cancelled', 'number_confirmed', 'another_cover', 'preview_opened', 'post_published', 'post_taken_off', 'published', 'taken_off']) expect(actionLabel(`necta.${a}`), a).not.toContain(a);
    expect(auditSite(row('subscriber.added', 'subscribers', { added: 2 }))).toBe('');
    expect(auditSite(row('subscriber.added', 'wildlife:subscribers', { added: 2 }))).toBe('wildlife');
    expect(auditSite(row('subscriber.removed', 'wildlife:subscriber:4', { id: 4 }))).toBe('wildlife');
    expect(auditSite(row('comment.approved', 'wildlife:comment:4', { id: 4 }))).toBe('wildlife');
    expect(auditSite(row('profile.published', 'user:3'))).toBe(''); // the author pages are on the first website
    expect(auditSite(row('profile.linked', 'user:3'))).toBe('');
    // another website: named in the detail, or in front of the target
    expect(auditSite(row('post.published', 'wildlife:post:dev-lion', { site: 'wildlife', slug: 'dev-lion' }))).toBe('wildlife');
    expect(auditSite(row('post.deleted', 'wildlife:post:dev-owl', {}))).toBe('wildlife');
    expect(auditSite(row('draft.create', 'wildlife:draft:abc', { slug: 'x' }))).toBe('wildlife');
    expect(auditSite(row('post.published', 'mayobe:post:a', { site: 'mayobe' }))).toBe(''); // the first website by its own name
    // no website
    for (const a of ['auth.login', 'team.invite', 'team.sites', 'vault.put', 'device.new', 'profile.saved', 'mail.fail', 'passkey.added']) expect(auditSite(row(a, 'user:5', { site: 'wildlife' })), a).toBe(null);
    // what is not a website's name is not taken for one
    expect(auditSite(row('post.published', '../x:post:a', { site: 'NOT A SITE' }))).toBe('');
    expect(auditSite(row('post.published', null, { site: 7 }))).toBe('');
  });

  it('the Dashboard of a website: its own entries and the account’s, never another website’s', () => {
    const items = [
      row('post.published', 'wildlife:post:dev-lion', { site: 'wildlife' }, 6),
      row('auth.login', null, {}, 5),
      row('post.published', 'post:study-tips', {}, 4),
      row('draft.create', 'wildlife:draft:abc', {}, 3),
      row('team.sites', 'user:5', { to: ['wildlife'] }, 2),
      row('media.add', 'draft:d1', {}, 1),
    ];
    expect(auditForSite(items, '').map((i) => i.id)).toEqual([5, 4, 2, 1]);
    expect(auditForSite(items, 'wildlife').map((i) => i.id)).toEqual([6, 5, 3, 2]);
    expect(auditForSite(items, 'another').map((i) => i.id)).toEqual([5, 2]);
  });

  it('the website’s name for an entry, only when there is more than one website to tell apart', () => {
    const sites = [{ id: 'mayobe', name: 'Mayobe Bros' }, { id: 'wildlife', name: 'Wildlife Universe' }];
    expect(auditSiteName(row('post.published', 'post:a'), sites)).toBe('Mayobe Bros');
    expect(auditSiteName(row('post.published', 'wildlife:post:a', { site: 'wildlife' }), sites)).toBe('Wildlife Universe');
    expect(auditSiteName(row('auth.login'), sites)).toBe('');
    // one website (or a server without a list): nothing to tell apart, nothing is added
    expect(auditSiteName(row('post.published', 'post:a'), [sites[0]])).toBe('');
    expect(auditSiteName(row('post.published', 'post:a'), [])).toBe('');
    // a website this person no longer has in the list is still named, by its id
    expect(auditSiteName(row('post.published', 'old-site:post:a'), sites)).toBe('old-site');
  });
});
