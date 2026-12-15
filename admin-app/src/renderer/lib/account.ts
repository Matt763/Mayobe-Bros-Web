// Pure rules and wording for the account changes on Account (sign-in name, email, authenticator, other sessions) and the owner's
// edits of a member on Team (details, authenticator, delete). No DOM, so the unit tests run in Node. The first mention on a screen of
// an OTP spells out "one-time password (OTP)"; the word "code" never appears (only "QR code").
import type { CallResult } from '../../shared/ipc';
import { MESSAGES, emailProblem, generalMessage, waitText } from './forms';
import { otpMessage } from './otp';
import { rateLimitedText } from './serverErrors';

type Fail = Extract<CallResult, { ok: false }>;

export const ACCOUNT_TEXT = {
  stepTitle: 'Confirm it is you',
  stepWrong: 'The authenticator OTP is wrong.',
  mailUnavailable: 'The email could not be sent. Try again later.',
  siteUnavailable: 'The site could not be read just now. Try again later.',
  emailPendingOwner: 'A one-time password (OTP) was sent to the new address. Ask the person to read it to you and type it here.',
  emailConfirmLabel: 'OTP from the new address',
  stepOff: 'Turn on the authenticator in Account & Security first.',
  usernameDone: 'Sign-in name changed. Use it the next time you sign in.',
  usernameTaken: 'That sign-in name is taken.',
  emailSent: 'If that address can be used, an email OTP is on its way to it. It works for 10 minutes.',
  emailDone: 'Email changed. Your other sessions ended, and the old address was told.',
  emailUnavailable: 'That address cannot be used.',
  emailOtpWrong: 'The email OTP is wrong.',
  emailOtpExpired: 'The email OTP expired. Ask for a new one.',
  emailOtpTooMany: 'Too many wrong tries. Ask for a new email OTP.',
  emailOtpRequired: 'Email OTP is required.',
  authDone: 'The new authenticator is on. The old one no longer works, and your other sessions ended.',
  othersTitle: 'Sign out everywhere else?',
  othersText: 'Every other session of your account ends at once. This computer stays signed in.',
  othersDone: 'Other sessions ended.',
  identitySaved: 'Details saved.',
  identityNone: 'Nothing changed.',
  identityEmailNote: 'A one-time password (OTP) goes to the new address only. The person reads it to you, you type it here, and only then does the email change. They are signed out everywhere and the old address is told.',
  identityUsernameNote: 'Changing the username changes what they type to sign in. Tell them the new one.',
  authResetDone: 'Authenticator reset. They set up a new one the next time they sign in.',
  authResetOff: 'Their authenticator is not on.',
  deleteDone: 'Account deleted.',
  deleteNotOff: 'Switch the account off first.',
  deleteHasWork: 'This person has published posts, so the account stays. Switch it off instead.',
  deleteSelf: 'You cannot delete your own account.',
  forbidden: 'Only the owner can do that.',
} as const;

/** One sentence for a refusal of an account route. Falls back to the common wording. */
export function accountMessage(r: Fail): string {
  if (r.error === 'rate_limited' || r.status === 429) return rateLimitedText(r.retryAfter);
  switch (r.error) {
    case 'username_taken': return ACCOUNT_TEXT.usernameTaken;
    case 'email_taken':
    case 'email_unavailable': return ACCOUNT_TEXT.emailUnavailable;
    case 'mail_unavailable': return ACCOUNT_TEXT.mailUnavailable;
    case 'catalog_unavailable':
    case 'index_stale': return ACCOUNT_TEXT.siteUnavailable;
    case 'otp_expired': return ACCOUNT_TEXT.emailOtpExpired;
    case 'otp_too_many': return ACCOUNT_TEXT.emailOtpTooMany;
    case 'otp_invalid': return ACCOUNT_TEXT.emailOtpWrong;
    case 'totp_off': return ACCOUNT_TEXT.stepOff;
    case 'authenticator_off': return ACCOUNT_TEXT.authResetOff;
    case 'not_deactivated': return ACCOUNT_TEXT.deleteNotOff;
    case 'has_work': return ACCOUNT_TEXT.deleteHasWork;
    case 'sign_in_failed': return MESSAGES.wrongPassword;
    case 'password_weak': return MESSAGES.weak;
  }
  if (r.status === 403 && r.error === 'forbidden') return ACCOUNT_TEXT.forbidden;
  return otpMessage(r) ?? (r.status === 429 ? waitText(r.retryAfter) : generalMessage(r));
}

/** The server wants a fresh authenticator OTP first (a 5-minute window): the screen asks for it and tries again. */
export const needsStepUp = (r: Fail): boolean => r.status === 403 && r.error === 'step_up_required';

/** The sign-in name rules, as on first run: 3 to 30 letters, digits, dots, underscores or hyphens. */
export function usernameBad(v: string): string | null {
  const u = v.trim();
  if (!u) return 'Sign-in name is required.';
  return /^[A-Za-z0-9._-]{3,30}$/.test(u) ? null : 'Sign-in name needs 3 to 30 letters, digits, dots, underscores or hyphens.';
}

/** An email OTP as the server reads it: upper case, spaces and dashes left out. */
export const cleanEmailOtp = (v: string): string => v.toUpperCase().replace(/[\s-]+/g, '');

/** An email OTP as typed: 8 letters or digits. */
export function emailOtpProblem(v: string): string | null {
  const t = cleanEmailOtp(v);
  if (!t) return ACCOUNT_TEXT.emailOtpRequired;
  return /^[A-Z0-9]{8}$/.test(t) ? null : 'An email OTP has 8 letters and digits.';
}

/** Which of a member's details changed, as the three fields the route takes (an unchanged one is left out). */
export function identityChanges(
  before: { name: string; username?: string | null; email: string },
  next: { name: string; username: string; email: string },
): { name?: string; username?: string; email?: string } {
  const out: { name?: string; username?: string; email?: string } = {};
  const n = next.name.trim();
  const u = next.username.trim().toLowerCase();
  const e = next.email.trim();
  if (n && n !== before.name) out.name = n;
  if (u && u !== (before.username ?? '')) out.username = u;
  if (e && e.toLowerCase() !== before.email.toLowerCase()) out.email = e;
  return out;
}

/** The problems of the edit form, by field (empty when it can be sent). A username is checked when one is typed. */
export function identityProblems(next: { name: string; username: string; email: string }): Record<string, string> {
  const p: Record<string, string> = {};
  const len = [...next.name.trim()].length;
  if (len < 2 || len > 60) p.name = 'Name needs 2 to 60 characters.';
  if (next.username.trim()) {
    const u = usernameBad(next.username);
    if (u) p.username = u;
  }
  const e = emailProblem(next.email);
  if (e) p.email = e;
  return p;
}

/** Whether the typed text names the member (trimmed, not case-sensitive): the key of the Delete dialog. */
export const namesMatch = (typed: string, name: string): boolean => typed.trim().length > 0 && typed.trim().toLowerCase() === name.trim().toLowerCase();

/** Why Delete is not offered for this member, or null when it is. */
export function deleteBlock(m: { role: string; active: boolean; id: number }, selfId: number | undefined): string | null {
  if (m.id === selfId || m.role === 'owner') return ACCOUNT_TEXT.deleteSelf;
  if (m.active) return ACCOUNT_TEXT.deleteNotOff;
  return null;
}
