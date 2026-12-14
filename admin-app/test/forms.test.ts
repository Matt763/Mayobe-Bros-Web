import { describe, it, expect } from 'vitest';
import {
  COMMON_PASSWORDS, passwordProblem, canCreate, createMessage, nameProblem, slugify, profileProblems, groupSecret, setupStep, isSetUp, pickQuality,
  signInMessage, unlockMessage, MESSAGES, LIMITS, LONG_MESSAGES, capsLockOn,
} from '../src/renderer/lib/forms';

const me = (setup: Partial<{ password: boolean; totp: boolean; totpRequired: boolean; recoveryAcked: boolean; profile: boolean }>) => ({
  id: 1, email: 'owner@dev.local', name: 'Owner', role: 'owner',
  setup: { password: true, totp: false, totpRequired: true, recoveryAcked: true, profile: false, ...setup }, profile: null,
});

describe('passwordProblem', () => {
  it('follows the policy first and names what is missing', () => {
    expect(passwordProblem('short', 'short', 'a@b.co')).toEqual({ field: 'password', message: 'Password needs 2 uppercase letters.' });
    expect(passwordProblem('ABshort', 'ABshort', 'a@b.co')?.message).toBe('Password needs 3 numbers.');
    expect(passwordProblem('ABshort123', 'ABshort123', 'a@b.co')?.message).toBe('Password needs 1 symbol.');
    expect(passwordProblem('AB.t123', 'AB.t123', 'a@b.co')?.message).toBe('Password needs 2 lowercase letters.');
    expect(passwordProblem('ñandú-ñandú-', 'ñandú-ñandú-', 'a@b.co')?.message).toBe('Password needs 2 uppercase letters.');
    expect(passwordProblem('AB.cd123', 'AB.cd123', 'a@b.co')?.message).toBe('Password needs 10 characters.');
    expect(passwordProblem('TesT.Pass123', 'TesT.Pass123', 'a@b.co')).toBeNull();
  });
  it('refuses the common list, whatever the case, once the policy is met', () => {
    expect(COMMON_PASSWORDS.size).toBeGreaterThanOrEqual(45);
    expect(passwordProblem('PAssWORD1234!', 'PAssWORD1234!', 'a@b.co')?.message).toBe('That password is too common.');
  });
  it('refuses a password holding the username (or the email name)', () => {
    expect(passwordProblem('My-Owner.Acc123', 'My-Owner.Acc123', 'owner@dev.local')?.message).toBe('Password must not contain your username.');
    expect(passwordProblem('My-Mclean.Acc123', 'My-Mclean.Acc123', 'mclean')?.message).toBe('Password must not contain your username.');
    // a one- or two-letter name would refuse too much; it is ignored
    expect(passwordProblem('Aa-long.Pass123', 'Aa-long.Pass123', 'a@b.co')).toBeNull();
  });
  it('canCreate: the policy is met and the two copies match', () => {
    expect(canCreate('TesT.Pass123', 'TesT.Pass123')).toBe(true);
    expect(canCreate('TesT.Pass123', 'TesT.Pass12')).toBe(false);
    expect(canCreate('weak', 'weak')).toBe(false);
    expect(canCreate('', '')).toBe(false);
  });
  it('needs the second copy to match', () => {
    expect(passwordProblem('River.Lantern471', 'River.Lantern481', 'x@y.z')).toEqual({ field: 'again', message: 'Passwords do not match.' });
  });
});

describe('slugify', () => {
  it('makes a site slug from a name', () => {
    expect(slugify('Dev Owner Test')).toBe('dev-owner-test');
    expect(slugify('  Zoë  Ñandú-Mwita ')).toBe('zoe-nandu-mwita');
    expect(slugify('Juma 🎉 Ali!!')).toBe('juma-ali');
    expect(slugify('***')).toBe('');
    expect(slugify('a'.repeat(80)).length).toBe(60);
    expect(slugify(`${'a'.repeat(59)} b`)).toBe('a'.repeat(59));
  });
});

describe('profileProblems', () => {
  const ok = { name: 'Dev Owner', slug: 'dev-owner', roleLine: 'Editor', bio: 'b'.repeat(150), photoAlt: '', social: {} };
  it('passes a complete profile', () => {
    expect(profileProblems(ok, false)).toEqual({});
  });
  it('checks each field against the limits', () => {
    expect(LIMITS).toMatchObject({ name: [2, 60], roleLine: [3, 80], bio: [150, 700], photoAlt: 140 });
    const p = profileProblems({ ...ok, name: 'A', slug: 'Bad Slug', roleLine: 'Ed', bio: 'b'.repeat(149) }, false);
    expect(p).toEqual({
      name: 'Name needs 2 to 60 characters.',
      slug: 'Slug can use only a to z, 0 to 9 and hyphens.',
      roleLine: 'Role line needs 3 to 80 characters.',
      bio: 'Bio needs 150 to 700 characters.',
    });
    expect(profileProblems({ ...ok, name: '', bio: 'b'.repeat(701) }, false)).toEqual({ name: 'Name is required.', bio: 'Bio needs 150 to 700 characters.' });
  });
  it('needs alt text with a photo', () => {
    expect(profileProblems(ok, true)).toEqual({ photoAlt: 'Alt text is required.' });
    expect(profileProblems({ ...ok, photoAlt: 'x'.repeat(141) }, true)).toEqual({ photoAlt: 'Alt text can have at most 140 characters.' });
  });
  it('allows only https links on the four hosts', () => {
    const social = {
      facebook: 'http://facebook.com/x', twitter: 'https://twitter.com/x', instagram: 'https://evil.com/instagram.com',
      linkedin: 'https://www.linkedin.com/in/x',
    };
    expect(profileProblems({ ...ok, social }, false)).toEqual({
      'social.facebook': 'Link must start with https://.',
      'social.instagram': 'Link must be on instagram.com.',
    });
    expect(profileProblems({ ...ok, social: { twitter: 'https://x.com/a', facebook: '' } }, false)).toEqual({});
  });
});

describe('setup steps', () => {
  it('asks only for what is missing, in order', () => {
    expect(setupStep(me({}), null)).toBe('phone');
    expect(setupStep(me({ totp: true }), ['AAAA-BBBB'])).toBe('codes');
    expect(setupStep(me({ totp: true }), null)).toBe('profile');
    expect(setupStep(me({ totpRequired: false }), null)).toBe('profile');
    expect(setupStep(me({ totp: true, profile: true }), null)).toBe('done');
    expect(setupStep(me({ password: false }), null)).toBe('password');
    // TOTP on but the codes never confirmed as saved (the app closed): the codes step again, before the profile
    expect(setupStep(me({ totp: true, recoveryAcked: false }), null)).toBe('codes');
    expect(setupStep(me({ totp: true, recoveryAcked: false, profile: true }), null)).toBe('codes');
    expect(isSetUp(me({ totp: true, recoveryAcked: false, profile: true }))).toBe(false);
    // a publisher without TOTP is never held by it; with an optional (or new) phone on, the codes step comes back
    expect(isSetUp(me({ totpRequired: false, recoveryAcked: false, profile: true }))).toBe(true);
    expect(isSetUp(me({ totpRequired: false, totp: true, recoveryAcked: false, profile: true }))).toBe(false);
    expect(setupStep(me({ totpRequired: false, totp: true, recoveryAcked: false, profile: true }), null)).toBe('codes');
    expect(isSetUp(me({ totpRequired: false, totp: true, recoveryAcked: true, profile: true }))).toBe(true);
    expect(isSetUp(me({ totp: true, profile: true }))).toBe(true);
    expect(isSetUp(me({ profile: true }))).toBe(false);
  });
});

describe('pickQuality', () => {
  it('steps the quality down until the picture fits', async () => {
    const tried: number[] = [];
    const r = await pickQuality(120 * 1024, async (q) => {
      tried.push(q);
      return { size: Math.round(q * 200 * 1024) };
    });
    expect(r?.size).toBeLessThanOrEqual(120 * 1024);
    expect(tried[0]).toBe(0.9);
    expect(tried.every((q, i) => i === 0 || q < tried[i - 1])).toBe(true);
  });
  it('gives up with null when even the lowest quality is too big', async () => {
    expect(await pickQuality(10, async () => ({ size: 11 }))).toBeNull();
  });
});

describe('messages', () => {
  it('says only that email or password is wrong, and the wait in minutes', () => {
    expect(signInMessage({ ok: false, status: 401, error: 'sign_in_failed' })).toBe('Username or password is incorrect.');
    expect(signInMessage({ ok: false, status: 429, error: 'locked', retryAfter: 900 })).toBe('Too many tries. Try again in 15 minutes.');
    expect(signInMessage({ ok: false, status: 429, error: 'locked', retryAfter: 30 })).toBe('Too many tries. Try again in 1 minute.');
    expect(signInMessage({ ok: false, status: 0, error: 'network' })).toBe('The server cannot be reached.');
    expect(signInMessage({ ok: false, status: 400, error: 'invite_invalid' })).toBe('Invitation key is wrong or expired.');
    expect(signInMessage({ ok: false, status: 403, error: 'account_locked' })).toBe('Locked after many wrong OTPs. Ask the Administrator to unlock it.');
  });
  it('unlock: the tries left, the end after 5 wrong passwords, the email when the app does not know it', () => {
    expect(unlockMessage({ ok: false, status: 401, error: 'unlock_failed', left: 3 })).toBe('Password is wrong. 3 tries left.');
    expect(unlockMessage({ ok: false, status: 401, error: 'unlock_failed', left: 1 })).toBe('Password is wrong. 1 try left.');
    expect(unlockMessage({ ok: false, status: 401, error: 'unlock_failed' })).toBe('Password is wrong.');
    expect(unlockMessage({ ok: false, status: 0, error: 'need_email' })).toBe('Enter the username of this account too.');
    expect(MESSAGES.sessionDaily).toBe('Signed out after 24 hours. Sign in again.');
  });
  it('every message is short, with no apology, plea or exclamation mark', () => {
    for (const [k, m] of Object.entries(MESSAGES)) {
      expect(m).not.toMatch(/sorry|please|!/i);
      expect(m.length, k).toBeLessThanOrEqual(LONG_MESSAGES.has(k) ? 120 : 80);
    }
    expect([...LONG_MESSAGES]).toEqual(['tempWrong']); // the one sentence with the wait
  });
  it('Caps Lock is read from the key event', () => {
    expect(capsLockOn({ getModifierState: (k: string) => k === 'CapsLock' })).toBe(true);
    expect(capsLockOn({ getModifierState: () => false })).toBe(false);
    expect(capsLockOn({})).toBe(false);
  });
  it('groups the secret in fours', () => {
    expect(groupSecret('ABCDEFGHIJKLMNOP')).toBe('ABCD EFGH IJKL MNOP');
  });
});

describe('centreSquare', () => {
  it('takes the centre square of a wide or tall picture', async () => {
    const { centreSquare } = await import('../src/renderer/lib/photo');
    expect(centreSquare(800, 600)).toEqual({ sx: 100, sy: 0, side: 600 });
    expect(centreSquare(600, 900)).toEqual({ sx: 0, sy: 150, side: 600 });
    expect(centreSquare(500, 500)).toEqual({ sx: 0, sy: 0, side: 500 });
    expect(centreSquare(800, 600, -1)).toEqual({ sx: 0, sy: 0, side: 600 });
    expect(centreSquare(800, 600, 1)).toEqual({ sx: 200, sy: 0, side: 600 });
  });
});

describe('first run and create-password wording', () => {
  it('any failed sign-in or first-run step is one sentence', () => {
    for (const status of [400, 401]) expect(signInMessage({ ok: false, status, error: 'sign_in_failed' })).toBe('Username or password is incorrect.');
  });
  it('create password: the temporary password, a weak or reused password, the wait', () => {
    expect(createMessage({ ok: false, status: 401, error: 'temp_password_invalid' })).toBe('Temporary password is incorrect or has expired. If you are sure it is right, wait 5 minutes and try again.');
    expect(createMessage({ ok: false, status: 400, error: 'password_weak' })).toBe('Password does not meet the rules.');
    expect(createMessage({ ok: false, status: 400, error: 'password_not_new' })).toBe('Choose a different password.');
    expect(createMessage({ ok: false, status: 429, error: 'locked', retryAfter: 900 })).toBe('Too many tries. Try again in 15 minutes.');
    expect(createMessage({ ok: false, status: 0, error: 'network' })).toBe('The server cannot be reached.');
    expect(createMessage({ ok: false, status: 500, error: 'boom' })).toBe(MESSAGES.server);
  });
  it('the fixed sentences', () => {
    expect(MESSAGES.mismatch).toBe('Passwords do not match.');
    expect(MESSAGES.usernameTaken).toBe('Username is taken.');
    expect(MESSAGES.created).toBe('Password created. Sign in with your new password.');
    expect(MESSAGES.forgot).toBe('Forgot your password? Ask the Administrator to reset it.');
    expect(MESSAGES.checkEmail).toBe('We sent a temporary password to the email on this account.');
    expect(nameProblem('  ')).toBe('Username is required.');
    expect(nameProblem('mclean.mbaga')).toBeNull();
  });
});
