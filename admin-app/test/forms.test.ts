import { describe, it, expect } from 'vitest';
import {
  COMMON_PASSWORDS, passwordProblem, slugify, profileProblems, groupSecret, setupStep, isSetUp, pickQuality,
  signInMessage, unlockMessage, MESSAGES, LIMITS, emailCodeProblem, normEmailCode, codeMessage, codeWaitText, LONG_MESSAGES,
} from '../src/renderer/lib/forms';

const me = (setup: Partial<{ password: boolean; totp: boolean; totpRequired: boolean; recoveryAcked: boolean; profile: boolean }>) => ({
  id: 1, email: 'owner@dev.local', name: 'Owner', role: 'owner',
  setup: { password: true, totp: false, totpRequired: true, recoveryAcked: true, profile: false, ...setup }, profile: null,
});

describe('passwordProblem', () => {
  it('needs 12 characters, counted as characters', () => {
    expect(passwordProblem('short', 'short', 'a@b.co')).toEqual({ field: 'password', message: 'Password needs at least 12 characters.' });
    expect(passwordProblem('ñandú-ñandú-', 'ñandú-ñandú-', 'a@b.co')).toBeNull();
  });
  it('refuses the common list, whatever the case', () => {
    expect(COMMON_PASSWORDS.size).toBeGreaterThanOrEqual(45);
    for (const p of ['password1234', '123456789012', 'qwertyuiopas', 'PASSWORD1234']) {
      expect(passwordProblem(p, p, 'a@b.co')?.message).toBe('That password is too common.');
    }
  });
  it('refuses a password holding the email name', () => {
    expect(passwordProblem('my-Owner-account', 'my-Owner-account', 'owner@dev.local')?.message).toBe('Password must not contain your email name.');
    // a one- or two-letter email name would refuse too much; it is ignored
    expect(passwordProblem('a-long-pass-phrase', 'a-long-pass-phrase', 'a@b.co')).toBeNull();
  });
  it('needs the second copy to match', () => {
    expect(passwordProblem('river-lantern-47', 'river-lantern-48', 'x@y.z')).toEqual({ field: 'again', message: 'Passwords do not match.' });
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
    expect(signInMessage({ ok: false, status: 401, error: 'sign_in_failed' }, false)).toBe('Email or password is wrong.');
    expect(signInMessage({ ok: false, status: 401, error: 'sign_in_failed' }, true)).toBe('Email, password or code is wrong.');
    expect(signInMessage({ ok: false, status: 429, error: 'locked', retryAfter: 900 }, false)).toBe('Too many tries. Try again in 15 minutes.');
    expect(signInMessage({ ok: false, status: 429, error: 'locked', retryAfter: 30 }, false)).toBe('Too many tries. Try again in 1 minute.');
    expect(signInMessage({ ok: false, status: 0, error: 'network' }, false)).toBe('The server cannot be reached.');
    expect(signInMessage({ ok: false, status: 400, error: 'invite_invalid' }, false)).toBe('Invite code is wrong or expired.');
    expect(unlockMessage({ ok: false, status: 401, error: 'sign_in_failed' })).toBe('Password is wrong.');
  });
  it('every message is short, with no apology, plea or exclamation mark', () => {
    for (const [k, m] of Object.entries(MESSAGES)) {
      expect(m).not.toMatch(/sorry|please|!/i);
      // the owner's exact mail-failure sentences (decision 3 of Task 14b) are the only longer ones
      expect(m.length, k).toBeLessThanOrEqual(LONG_MESSAGES.has(k) ? 120 : 80);
    }
    expect([...LONG_MESSAGES]).toEqual(['mailFailedSignIn']);
  });

  it('the emailed code: upper-cased, spaces and dashes ignored, 5 characters of the code alphabet', () => {
    expect(normEmailCode(' k7p-3m ')).toBe('K7P3M');
    expect(normEmailCode('k7p 3m')).toBe('K7P3M');
    expect(emailCodeProblem('k7p 3m')).toBeNull();
    expect(emailCodeProblem('')).toBe('Email code is required.');
    expect(emailCodeProblem('  - ')).toBe('Email code is required.');
    expect(emailCodeProblem('K7P3')).toBe('Email code is 5 characters.');
    expect(emailCodeProblem('K7P3MM')).toBe('Email code is 5 characters.');
    // 0, O, 1, I and L are never in a code
    expect(emailCodeProblem('K7P3O')).toBe('Email code is 5 characters.');
  });

  it('says what happened to the codes', () => {
    const login = { kind: 'login' as const, fallback: false };
    expect(codeMessage({ ok: false, status: 401, error: 'code_wrong' }, login)).toBe('Code is wrong.');
    expect(codeMessage({ ok: false, status: 401, error: 'code_expired' }, login)).toBe('The code expired. Send a new one.');
    expect(codeMessage({ ok: false, status: 429, error: 'code_wait', retryAfter: 42 }, login)).toBe('A new code can be sent in 42 s.');
    expect(codeMessage({ ok: false, status: 429, error: 'locked', retryAfter: 900 }, login)).toBe('Too many tries. Try again in 15 minutes.');
    expect(codeMessage({ ok: false, status: 503, error: 'mail_unavailable' }, login)).toBe(
      'The code email could not be sent. Use your phone code and a recovery code, or ask the owner to check the email setup.',
    );
    expect(codeMessage({ ok: false, status: 503, error: 'mail_unavailable' }, { kind: 'accept', fallback: false })).toBe(
      'The code email could not be sent. Ask the owner to check the email setup.',
    );
    // the phone and recovery codes could not stand in either: only the owner can help
    for (const r of [{ ok: false as const, status: 503, error: 'mail_unavailable' }, { ok: false as const, status: 429, error: 'code_wait', retryAfter: 20 }]) {
      expect(codeMessage(r, { kind: 'login', fallback: true })).toBe('Sign-in needs the code email. Ask the owner to check the email setup.');
    }
    expect(codeMessage({ ok: false, status: 401, error: 'code_wrong' }, { kind: 'login', fallback: true })).toBe('Code is wrong.');
    expect(codeMessage({ ok: false, status: 0, error: 'flow_gone' }, login)).toBe('The code expired. Sign in again.');
    expect(codeMessage({ ok: false, status: 0, error: 'network' }, login)).toBe('The server cannot be reached.');
    expect(codeWaitText(1)).toBe('A new code can be sent in 1 s.');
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
