// Pure rules and wording for the one-time passwords (OTPs) of sign-in (no DOM, so the unit tests run in Node).
// Names on screen (owner's decision 2026-12-09): "email OTP" (the 5 emailed characters), "authenticator OTP" (the
// 6 digits of the phone app), "backup OTPs" (the 10 saved spares), "invitation key". The word "code" never shows.
import type { CallResult } from '../../shared/ipc';

type Fail = Extract<CallResult, { ok: false }>;

/** The alphabet of email OTPs and backup OTPs (cms-worker: no 0, O, 1, I or L). */
const ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const EMAIL_OTP_RE = new RegExp(`^[${ALPHABET}]{5}$`);
const BACKUP_RE = new RegExp(`^[${ALPHABET}]{13}$`);
const AMBIGUOUS_RE = /[01OIL]/;

export const OTP_TEXT = {
  totpRequired: 'Authenticator OTP is required.',
  totpShape: 'An authenticator OTP has 6 digits.',
  totpWrong: 'The authenticator OTP is wrong. Check that the time on your phone is set automatically.',
  totpUsed: 'That authenticator OTP was just used. Wait for the next one.',
  backupRequired: 'Backup OTP is required.',
  backupShape: 'A backup OTP has 13 letters and digits.',
  backupWrong: 'The backup OTP is wrong or was used before.',
  emailRequired: 'Email OTP is required.',
  emailShape: 'An email OTP has 5 letters and digits.',
  emailAmbiguous: 'An email OTP never contains 0, O, 1, I or L.',
  emailWrong: 'The email OTP is wrong.',
  emailExpired: 'The email OTP expired. Send a new one.',
  hatchClosed: 'The email can be sent again now. Send a new email OTP.',
  stepExpired: 'The sign-in took too long. Sign in again.',
  sent: 'A new email OTP was sent.',
  firstSent: 'An email OTP was sent.',
  mailHatch: 'The email could not be sent. Use a backup OTP instead, or ask the Administrator to check the email setup.',
  mailHatchTotp: 'The email could not be sent. Use your authenticator OTP instead, or ask the Administrator to check the email setup.',
  mailSetup: 'The email OTP could not be sent. Ask the Administrator to check the email setup.',
  accountLocked: 'Locked after many wrong OTPs. Ask the Administrator to unlock it.',
  canSend: 'A new email OTP can be sent now.',
} as const;

/** The line under each heading of the OTP step: the first mention there, so it spells out "one-time password (OTP)"
 * (owner's rule). The email step's own line names the masked address and is written in OtpStep.svelte. */
export const OTP_LEAD = {
  totp: 'Enter the one-time password (OTP) your authenticator app shows for Mayobe Bros.',
  totpBackup: 'Enter one of the backup one-time passwords (OTPs) you saved. Each one works once, in place of the authenticator OTP.',
  emailNext: 'An email OTP comes next, because this computer is new to your account.',
  emailWait: 'A one-time password (OTP) goes to your email. Send one when the wait is over.',
  hatchBackup: 'Enter one of the backup one-time passwords (OTPs) you saved.',
  hatchTotp: 'Enter the one-time password (OTP) your authenticator app shows now.',
} as const;

/** How long an email OTP works, from the server's expiresIn (10 minutes when it is missing). */
export function worksFor(seconds: number): string {
  const m = Number.isFinite(seconds) && seconds > 0 ? Math.max(1, Math.round(seconds / 60)) : 10;
  return m === 1 ? '1 minute' : `${m} minutes`;
}

/** Sentences allowed past 80 characters (the mail-failure ones name both ways out). */
export const LONG_OTP_TEXT: ReadonlySet<string> = new Set(['totpWrong', 'mailHatch', 'mailHatchTotp']);

/** An OTP as the server reads it: upper case, spaces and dashes left out. */
export function normalise(s: string): string {
  return s.toUpperCase().replace(/[\s-]+/g, '');
}

/** "m•••@g•••.com": the first character of the address and of the domain, and the domain's last part (the server's
 * maskEmail in cms-worker/src/challenge.js does the same). */
export function maskEmail(email: string): string {
  const [local = '', domain = ''] = String(email).trim().split('@');
  const parts = domain.split('.');
  const tld = parts.length > 1 ? `.${parts.at(-1)}` : '';
  return `${local.slice(0, 1)}•••@${domain.slice(0, 1)}•••${tld}`;
}

/** A wait: "0:42" up to 10 minutes, then whole minutes ("37 min"). */
export function formatWait(seconds: number): string {
  const s = Math.max(0, Math.ceil(Number.isFinite(seconds) ? seconds : 0));
  if (s <= 600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  return `${Math.ceil(s / 60)} min`;
}

export const resendText = (seconds: number) => `Resend in ${formatWait(seconds)}`;
export const nextEmailText = (seconds: number) => `Next email OTP in ${Math.max(1, Math.ceil(seconds / 60))} min.`;

export function totpProblem(s: string): string | null {
  const c = normalise(s);
  if (!c) return OTP_TEXT.totpRequired;
  if (!/^[0-9]{6}$/.test(c)) return OTP_TEXT.totpShape;
  return null;
}

export function backupProblem(s: string): string | null {
  const c = normalise(s);
  if (!c) return OTP_TEXT.backupRequired;
  if (!BACKUP_RE.test(c)) return OTP_TEXT.backupShape;
  return null;
}

export function emailOtpProblem(s: string): string | null {
  const c = normalise(s);
  if (!c) return OTP_TEXT.emailRequired;
  if (AMBIGUOUS_RE.test(c)) return OTP_TEXT.emailAmbiguous;
  if (!EMAIL_OTP_RE.test(c)) return OTP_TEXT.emailShape;
  return null;
}

/** What the OTP step says for a refused try, or null when the screen handles the answer itself (a wait, a mail
 * failure, a refusal that ends the sign-in). */
export function otpMessage(r: Fail): string | null {
  switch (r.error) {
    case 'totp_wrong': return OTP_TEXT.totpWrong;
    case 'totp_used': return OTP_TEXT.totpUsed;
    case 'backup_wrong': return OTP_TEXT.backupWrong;
    case 'email_otp_wrong': return OTP_TEXT.emailWrong;
    case 'email_otp_expired': return OTP_TEXT.emailExpired;
    case 'hatch_closed': return OTP_TEXT.hatchClosed;
    case 'challenge_expired':
    case 'flow_gone': return OTP_TEXT.stepExpired;
    case 'account_locked': return OTP_TEXT.accountLocked;
    default: return null;
  }
}

/** Refusals after which the sign-in goes on (another try on the same step); anything else ends it. */
export const KEEPS_FLOW: ReadonlySet<string> = new Set(['totp_wrong', 'totp_used', 'backup_wrong', 'email_otp_wrong', 'email_otp_expired', 'hatch_closed', 'otp_wait', 'mail_unavailable', 'network', 'timeout', 'busy']);
