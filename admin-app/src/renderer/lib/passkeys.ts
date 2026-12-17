// Passkeys in the app: the wording, and the reading of the server's answers (nothing here talks to the server).
// Wording rules (wording.test.ts): "OTP" names, never "code" except "QR code"; no "Sorry", no "Please", no exclamation marks.
import type { Fail } from './cms';
import { serverErrorText } from './serverErrors';

export const PASSKEY_TEXT = Object.freeze({
  signInButton: 'Sign in with a passkey',
  signInTitle: 'Sign in with a passkey',
  signInLead: 'Scan the QR code with your phone, or open the link in a browser on this computer. Use your passkey there, then type this number on that page.',
  addPairLead: 'Scan the QR code with your phone, or open the link in a browser on this computer. Use your passkey there, then type this number on that page.',
  numberLabel: 'Type this number on the page',
  openLink: 'Open the link in a browser',
  copyLink: 'Copy link',
  linkCopied: 'Link copied.',
  cancel: 'Cancel',
  startAgain: 'Start again',
  back: 'Back to the password',
  waiting: 'Waiting for you to use your passkey.',
  signedIn: 'Signed in.',
  timedOut: 'Timed out. Start again when you are ready.',
  notApproved: 'Not approved. Start again if you want to try again.',
  unavailable: 'Passkeys are not switched on yet.',
  emailLead: 'This computer is new to your account. An email one-time password (OTP) was sent to',
  emailAsk: 'Type the email OTP to finish signing in.',
  emailField: 'Email OTP',
  emailSend: 'Send the email OTP',
  emailGo: 'Finish signing in',
  emailWrong: 'That email OTP is not right.',
  emailExpired: 'That email OTP has run out. Start again.',
  fromLabel: 'This request was made from',
  addTitle: 'Passkeys',
  addLead: 'A passkey signs you in with your fingerprint, face, PIN or a security key, with no password to type. Mayobe Bros keeps only its public part. The passkey stays in the device\'s own store.',
  addHonest: 'Adding a passkey opens your browser on the Mayobe Bros Admin address, because only a browser can ask your device for one. The app never sees the passkey. You will type the number shown here on that page.',
  addName: 'Name for this passkey',
  addNameHint: 'For example "Office laptop" or "Pixel 8".',
  addPassword: 'Current password',
  addOtp: 'Authenticator OTP',
  addGo: 'Add a passkey',
  addWaiting: 'Waiting for the browser page.',
  addDone: 'Passkey added.',
  addTimedOut: 'Timed out. Nothing was added.',
  addNotApproved: 'Not added. Start again if you want to try again.',
  none: 'No passkeys yet.',
  off: 'Not available yet. Passkeys are not switched on for this server.',
  max: 'You have the most passkeys allowed. Remove one to add another.',
  created: 'Added',
  lastUsed: 'Last used',
  neverUsed: 'Not used yet',
  synced: 'Synced across devices',
  deviceOnly: 'This device only',
  needsAdding: 'Made for an older address. It cannot sign in. Remove it and add it again.',
  rename: 'Rename',
  remove: 'Remove',
  save: 'Save name',
  proofLead: 'Type a fresh authenticator OTP to confirm it is you.',
  removeLead: 'Removing a passkey signs nobody out. That passkey can no longer be used to sign in.',
  removed: 'Passkey removed.',
  renamed: 'Passkey renamed.',
  noAuthenticator: 'Turn on the authenticator in Account & Security first.',
  proofWrong: 'That authenticator OTP is not right.',
  proofUsed: 'That authenticator OTP was already used. Wait for the next one.',
  passwordWrong: 'That password is not right.',
  generic: 'That did not work. Try again.',
  teamTitle: 'Passkeys',
  teamNone: 'No passkeys.',
  teamRemove: 'Remove this passkey',
  teamRemoved: 'Passkey removed. The member was told by email.',
} as const);

/** "123456" as "123 456" (three and three: easier to read and to type). */
export const numberGroups = (n: string): string => (/^[0-9]{6}$/.test(n) ? `${n.slice(0, 3)} ${n.slice(3)}` : n);

/** "2:00" from whole seconds. */
export const clock = (s: number): string => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.max(0, s) % 60).padStart(2, '0')}`;

export interface From { place: string; browser: string; at: number }
export interface Pairing { url: string; number: string; expiresIn: number; label: string; from: From | null }

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').slice(0, max) : '');

/** The facts about who asked, only what is text, cut and cleaned (it came from a server; shown with textContent only). */
export function asFrom(v: unknown): From | null {
  if (!v || typeof v !== 'object') return null;
  const d = v as Record<string, unknown>;
  return { place: str(d.place, 80), browser: str(d.browser, 80), at: typeof d.at === 'number' && Number.isFinite(d.at) ? d.at : 0 };
}

/** One sentence that says who asked: place, browser and time. */
export function fromLine(f: From | null, at = f?.at ?? 0): string {
  if (!f) return '';
  const bits: string[] = [];
  if (f.place) bits.push(`near ${f.place}`);
  if (f.browser) bits.push(f.browser);
  if (at) bits.push(`at ${new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`);
  return bits.length ? `${PASSKEY_TEXT.fromLabel} ${bits.join(', ')}.` : '';
}

/** The pairing main returns from begin, or null for anything else. */
export function asPairing(v: unknown): Pairing | null {
  const d = v as Record<string, unknown> | null;
  if (!d || typeof d.url !== 'string' || typeof d.number !== 'string' || !/^[0-9]{6}$/.test(d.number) || typeof d.expiresIn !== 'number') return null;
  if (!/^https?:\/\/[^\s]+\/passkey\/[rl]#[A-Za-z0-9_.-]+$/.test(d.url)) return null;
  return { url: d.url, number: d.number, expiresIn: Math.max(1, Math.min(600, Math.floor(d.expiresIn))), label: str(d.label, 80), from: asFrom(d.from) };
}

export interface Passkey { id: number; name: string; createdAt: number; lastUsedAt: number | null; synced: boolean; needsAdding: boolean }

export function asPasskeys(v: unknown): { list: Passkey[]; max: number } | null {
  const d = v as { passkeys?: unknown; max?: unknown } | null;
  if (!d || !Array.isArray(d.passkeys)) return null;
  const list: Passkey[] = [];
  for (const p of d.passkeys.slice(0, 20)) {
    const x = p as Record<string, unknown>;
    if (!x || typeof x.id !== 'number' || typeof x.name !== 'string' || typeof x.createdAt !== 'number') continue;
    list.push({
      id: x.id, name: str(x.name, 60), createdAt: x.createdAt,
      lastUsedAt: typeof x.lastUsedAt === 'number' ? x.lastUsedAt : null, synced: x.synced === true, needsAdding: x.needsAdding === true,
    });
  }
  return { list, max: typeof d.max === 'number' && d.max > 0 && d.max <= 20 ? d.max : 5 };
}

/** The plain sentence for a refusal of a passkey call. */
export function passkeyMessage(r: Fail): string {
  const own = serverErrorText(r);
  if (own) return own;
  if (r.error === 'totp_off') return PASSKEY_TEXT.noAuthenticator;
  if (r.error === 'totp_wrong') return PASSKEY_TEXT.proofWrong;
  if (r.error === 'totp_used') return PASSKEY_TEXT.proofUsed;
  if (r.error === 'sign_in_failed') return PASSKEY_TEXT.passwordWrong;
  if (r.error === 'email_otp_wrong') return PASSKEY_TEXT.emailWrong;
  if (r.error === 'email_otp_expired') return PASSKEY_TEXT.emailExpired;
  if (r.status === 429) return 'Too many tries. Wait a few minutes and try again.';
  return PASSKEY_TEXT.generic;
}

/** The format of an OTP typed for a passkey step: six digits, spaces allowed. */
export const cleanOtp = (v: string): string => v.replace(/\s+/g, '');
export const otpOk = (v: string): boolean => /^[0-9]{6}$/.test(cleanOtp(v));
