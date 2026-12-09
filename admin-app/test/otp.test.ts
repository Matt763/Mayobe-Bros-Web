import { describe, it, expect } from 'vitest';
import {
  normalise, maskEmail, formatWait, resendText, nextEmailText, totpProblem, backupProblem, emailOtpProblem, otpMessage, OTP_TEXT,
  LONG_OTP_TEXT, KEEPS_FLOW, worksFor,
} from '../src/renderer/lib/otp';

const fail = (error: string, extra: Record<string, unknown> = {}) => ({ ok: false as const, status: 401, error, ...extra });

describe('OTP input', () => {
  it('normalises: upper case, spaces and dashes left out', () => {
    expect(normalise(' ab-c 23 ')).toBe('ABC23');
    expect(normalise('123 456')).toBe('123456');
    expect(normalise('abcd-efgh-jkmnp')).toBe('ABCDEFGHJKMNP');
  });

  it('the authenticator OTP: 6 digits, a pasted "123 456" is fine', () => {
    expect(totpProblem('123 456')).toBeNull();
    expect(totpProblem('123-456')).toBeNull();
    expect(totpProblem('')).toBe('Authenticator OTP is required.');
    expect(totpProblem('12345')).toBe('An authenticator OTP has 6 digits.');
    expect(totpProblem('12a456')).toBe('An authenticator OTP has 6 digits.');
  });

  it('the email OTP: 5 characters of the alphabet; 0, O, 1, I or L get their own sentence (L-8)', () => {
    expect(emailOtpProblem('k7p 3m')).toBeNull();
    expect(emailOtpProblem('k7p-3m')).toBeNull();
    expect(emailOtpProblem('')).toBe('Email OTP is required.');
    expect(emailOtpProblem(' - ')).toBe('Email OTP is required.');
    expect(emailOtpProblem('K7P3')).toBe('An email OTP has 5 letters and digits.');
    expect(emailOtpProblem('K7P3MM')).toBe('An email OTP has 5 letters and digits.');
    for (const bad of ['K7P30', 'K7P3O', 'K7P31', 'K7P3I', 'K7P3L', 'k7p3l']) expect(emailOtpProblem(bad), bad).toBe('An email OTP never contains 0, O, 1, I or L.');
  });

  it('a backup OTP: 13 characters, shown as XXXX-XXXX-XXXXX, any case', () => {
    expect(backupProblem('abcd-efgh-jkmnp')).toBeNull();
    expect(backupProblem('')).toBe('Backup OTP is required.');
    expect(backupProblem('ABCD-EFGH')).toBe('A backup OTP has 13 letters and digits.');
  });
});

describe('OTP display', () => {
  it('masks the address like the server', () => {
    expect(maskEmail('mclean@gmail.com')).toBe('m•••@g•••.com');
    expect(maskEmail('owner@dev.local')).toBe('o•••@d•••.local');
  });

  it('writes waits as m:ss up to 10 minutes, then in minutes (L-9)', () => {
    expect(formatWait(42)).toBe('0:42');
    expect(formatWait(60)).toBe('1:00');
    expect(formatWait(59.2)).toBe('1:00');
    expect(formatWait(600)).toBe('10:00');
    expect(formatWait(2220)).toBe('37 min');
    expect(formatWait(0)).toBe('0:00');
    expect(resendText(42)).toBe('Resend in 0:42');
    expect(nextEmailText(2220)).toBe('Next email OTP in 37 min.');
  });
});

describe('OTP messages', () => {
  it('tells each OTP apart (M-4)', () => {
    expect(otpMessage(fail('totp_wrong'))).toBe('The authenticator OTP is wrong. Check that the time on your phone is set automatically.');
    expect(otpMessage(fail('totp_used'))).toBe('That authenticator OTP was just used. Wait for the next one.');
    expect(otpMessage(fail('backup_wrong'))).toBe('The backup OTP is wrong or was used before.');
    expect(otpMessage(fail('email_otp_wrong'))).toBe('The email OTP is wrong.');
    expect(otpMessage(fail('email_otp_expired'))).toBe('The email OTP expired. Send a new one.');
    expect(otpMessage(fail('challenge_expired'))).toBe('The sign-in took too long. Sign in again.');
    expect(otpMessage({ ok: false, status: 403, error: 'account_locked' })).toBe('This account is locked after many wrong OTPs. Ask the owner to unlock it.');
    expect(otpMessage(fail('otp_wait'))).toBeNull();
  });

  it('a wrong OTP keeps the sign-in; an expired one or a lock ends it', () => {
    for (const e of ['totp_wrong', 'totp_used', 'backup_wrong', 'email_otp_wrong', 'otp_wait', 'mail_unavailable', 'network']) expect(KEEPS_FLOW.has(e), e).toBe(true);
    for (const e of ['challenge_expired', 'account_locked', 'locked', 'sign_in_failed']) expect(KEEPS_FLOW.has(e), e).toBe(false);
  });

  it('every sentence is short, with no apology, plea, exclamation mark or "code"', () => {
    for (const [k, m] of Object.entries(OTP_TEXT)) {
      expect(m, k).not.toMatch(/sorry|please|!|\bcodes?\b/i);
      expect(m.length, k).toBeLessThanOrEqual(LONG_OTP_TEXT.has(k) ? 120 : 80);
    }
  });
});

describe('fix round 1', () => {
  it('an expired email OTP keeps the sign-in and offers a new one (M-3)', () => {
    expect(OTP_TEXT.emailExpired).toBe('The email OTP expired. Send a new one.');
    expect(KEEPS_FLOW.has('email_otp_expired')).toBe(true);
    expect(KEEPS_FLOW.has('challenge_expired')).toBe(false);
  });
  it('a refused stand-in has its own sentence (M-6)', () => {
    expect(KEEPS_FLOW.has('hatch_closed')).toBe(true);
    expect(otpMessage({ ok: false, status: 401, error: 'hatch_closed' })).toBe('The email can be sent again now. Send a new email OTP.');
  });
  it('the first email OTP is not called new (M-4)', () => {
    expect(OTP_TEXT.firstSent).toBe('An email OTP was sent.');
    expect(OTP_TEXT.sent).toBe('A new email OTP was sent.');
  });
  it('how long an email OTP works comes from the server (M-10)', () => {
    expect(worksFor(600)).toBe('10 minutes');
    expect(worksFor(60)).toBe('1 minute');
    expect(worksFor(299)).toBe('5 minutes');
    expect(worksFor(0)).toBe('10 minutes');
    expect(worksFor(Number.NaN)).toBe('10 minutes');
  });
});
