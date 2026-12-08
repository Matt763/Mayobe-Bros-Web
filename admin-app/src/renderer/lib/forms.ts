// Pure rules and wording for the sign-in and first-login screens (no DOM, so the unit tests run in Node).
// The server checks everything again; these checks only spare a round trip and say what is wrong at once.
import type { CallResult } from '../../shared/ipc';

export type Setup = { password: boolean; totp: boolean; totpRequired: boolean; recoveryAcked?: boolean; profile: boolean };
export type Social = Partial<Record<'facebook' | 'twitter' | 'instagram' | 'linkedin', string>>;
export type Profile = { name: string; slug: string; roleLine: string; bio: string; photoAlt?: string; social?: Social };
export type Me = { id: number; email: string; name: string; role: 'owner' | 'admin' | 'publisher' | string; setup: Setup; profile: Profile | null };

export const MIN_PASSWORD = 12;
/** Character limits (the plan's Global Constraints; cms-worker/src/profile.js checks the same). */
export const LIMITS = { name: [2, 60], slug: [2, 60], roleLine: [3, 80], bio: [150, 700], photoAlt: 140, link: 200 } as const;
export const PHOTO_PX = 400;
export const PHOTO_MAX_BYTES = 120 * 1024;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Every sentence the screens show, in the site's visitor style (short; no apology, plea or exclamation mark). */
export const MESSAGES = {
  wrong: 'Email or password is wrong.',
  wrongWithCode: 'Email, password or code is wrong.',
  wrongPassword: 'Password is wrong.',
  network: 'The server cannot be reached.',
  noServer: 'No server address is set for this app.',
  busy: 'Still checking the last try.',
  server: 'Something went wrong on the server. Try again.',
  invite: 'Invite code is wrong or expired.',
  emailRequired: 'Email is required.',
  emailBad: 'Email looks incorrect.',
  passwordRequired: 'Password is required.',
  inviteRequired: 'Invite code is required.',
  short: `Password needs at least ${MIN_PASSWORD} characters.`,
  common: 'That password is too common.',
  emailPart: 'Password must not contain your email name.',
  mismatch: 'Passwords do not match.',
  codeRequired: 'Code is required.',
  codeShape: 'Code is 6 digits.',
  codeWrong: 'That code is wrong.',
  codeExpired: 'That code has expired. A new one is shown.',
  recoveryRequired: 'Recovery code is required.',
  saved: 'Saved.',
  notSaved: 'The file was not saved.',
  copied: 'Copied.',
  photoBig: 'Photo must be 10 MB or smaller.',
  photoPx: 'Photo is too large. Use one of at most 8000 pixels a side and 40 megapixels.',
  photoType: 'Photo must be a JPEG, PNG or WebP picture.',
  photoRead: 'That picture cannot be read.',
  photoSmall: 'Photo must be at least 256 pixels on its short side.',
  photoHeavy: 'Photo cannot be made small enough. Try a simpler picture.',
  altRequired: 'Alt text is required.',
  signedOut: 'You were signed out. Sign in again.',
  accountOff: 'Your account is switched off. Ask the owner.',
  deviceRemoved: 'This computer was removed. Sign in again.',
  // the code step (Task 14b): the emailed code, the phone code or a recovery code
  emailCodeRequired: 'Email code is required.',
  emailCodeShape: 'Email code is 5 characters.',
  codesWrong: 'Code is wrong.',
  codesExpired: 'The code expired. Send a new one.',
  flowGone: 'The code expired. Sign in again.',
  mailFailedSignIn: 'The code email could not be sent. Use your phone code and a recovery code, or ask the owner to check the email setup.',
  mailSetup: 'Sign-in needs the code email. Ask the owner to check the email setup.',
  mailFailedAccept: 'The code email could not be sent. Ask the owner to check the email setup.',
  codeSent: 'A new code was sent.',
} as const;

/** The owner's exact mail-failure sentence (Task 14b, decision 3) is the one message allowed past 80 characters. */
export const LONG_MESSAGES: ReadonlySet<string> = new Set(['mailFailedSignIn']);

/** The alphabet of emailed codes (cms-worker: no 0, O, 1, I or L). */
const EMAIL_CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}$/;

/** The emailed code as the server reads it: upper case, spaces and dashes left out. */
export function normEmailCode(s: string): string {
  return s.toUpperCase().replace(/[\s-]+/g, '');
}

export function emailCodeProblem(s: string): string | null {
  const c = normEmailCode(s);
  if (!c) return MESSAGES.emailCodeRequired;
  if (!EMAIL_CODE_RE.test(c)) return MESSAGES.emailCodeShape;
  return null;
}

export const codeWaitText = (seconds: number) => `A new code can be sent in ${Math.max(1, Math.ceil(seconds))} s.`;

/** What the code step says for a refused step. `fallback`: the phone and a recovery code were sent because the code
 * email could not go out; if that fails for want of the email too, only the owner can help. */
export function codeMessage(r: Extract<CallResult, { ok: false }>, ctx: { kind: 'login' | 'accept'; fallback: boolean }): string {
  if (ctx.fallback && (r.error === 'mail_unavailable' || r.error === 'code_wait')) return MESSAGES.mailSetup;
  if (r.error === 'mail_unavailable') return ctx.kind === 'accept' ? MESSAGES.mailFailedAccept : MESSAGES.mailFailedSignIn;
  if (r.error === 'code_wait') return codeWaitText(typeof r.retryAfter === 'number' ? r.retryAfter : 60);
  if (r.error === 'code_wrong') return MESSAGES.codesWrong;
  if (r.error === 'code_expired') return MESSAGES.codesExpired;
  if (r.error === 'flow_gone') return MESSAGES.flowGone;
  const c = common(r);
  if (c) return c;
  if (r.status === 401 || r.status === 400) return MESSAGES.codesWrong;
  return MESSAGES.server;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
export function waitText(seconds: unknown): string {
  const s = typeof seconds === 'number' && seconds > 0 ? seconds : 900;
  return `Too many tries. Try again in ${plural(Math.max(1, Math.ceil(s / 60)), 'minute')}.`;
}

function common(r: Extract<CallResult, { ok: false }>): string | null {
  if (r.status === 429) return waitText(r.retryAfter);
  if (r.error === 'network' || r.error === 'timeout') return MESSAGES.network;
  if (r.error === 'no_server') return MESSAGES.noServer;
  if (r.error === 'busy') return MESSAGES.busy;
  return null;
}

/** What the sign-in form says for a refused sign-in (never which of email or password was wrong). */
export function signInMessage(r: Extract<CallResult, { ok: false }>, withCode: boolean): string {
  const c = common(r);
  if (c) return c;
  if (r.error === 'invite_invalid') return MESSAGES.invite;
  if (r.status === 401 || r.status === 400) return withCode ? MESSAGES.wrongWithCode : MESSAGES.wrong;
  return MESSAGES.server;
}

export function unlockMessage(r: Extract<CallResult, { ok: false }>): string {
  const c = common(r);
  if (c) return c;
  if (r.status === 401 || r.status === 400) return MESSAGES.wrongPassword;
  return MESSAGES.server;
}

export function generalMessage(r: Extract<CallResult, { ok: false }>): string {
  return common(r) ?? MESSAGES.server;
}

// About 50 passwords that are long enough to pass the length rule and still guessed first.
export const COMMON_PASSWORDS: ReadonlySet<string> = new Set([
  'password1234', 'password12345', 'password123456', 'passwordpassword', 'password1234!', 'p@ssword1234', 'p@ssw0rd1234',
  'passw0rd1234', 'mypassword123', 'password@123', 'adminadmin123', 'administrator', 'admin1234567', 'welcome12345',
  'welcome123456', 'letmein12345', 'iloveyou1234', 'changeme1234', 'qwertyuiopas', 'qwertyuiop12', 'qwerty123456',
  'qwertyqwerty', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'zaq12wsxcde3', 'asdfghjkl123', 'asdfasdfasdf', 'zxcvbnm12345',
  '123456789012', '1234567890123', '12345678910', '123456123456', '123123123123', '111111111111', '000000000000',
  '121212121212', '987654321098', '098765432109', 'abcdefghijkl', 'abcd12345678', 'abc123abc123', 'football1234',
  'baseball1234', 'superman1234', 'sunshine1234', 'princess1234', 'dragon123456', 'monkey123456', 'trustno11234',
  'mayobebros123', 'mayobebros1234', 'tanzania1234', 'darussalaam1',
]);

/** The first problem with a new password and its second copy, or null. `field`: which field the message belongs to. */
export function passwordProblem(pw: string, again: string, email: string): { field: 'password' | 'again'; message: string } | null {
  if ([...pw].length < MIN_PASSWORD) return { field: 'password', message: MESSAGES.short };
  const lower = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return { field: 'password', message: MESSAGES.common };
  const local = email.split('@')[0]?.trim().toLowerCase() ?? '';
  if (local.length >= 3 && lower.includes(local)) return { field: 'password', message: MESSAGES.emailPart };
  if (pw !== again) return { field: 'again', message: MESSAGES.mismatch };
  return null;
}

export function emailProblem(email: string): string | null {
  const e = email.trim();
  if (!e) return MESSAGES.emailRequired;
  if (e.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) return MESSAGES.emailBad;
  return null;
}

/** A site slug from a name: accents dropped, a to z, 0 to 9 and single hyphens, at most 60 characters. */
export function slugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, LIMITS.slug[1]).replace(/-+$/, '');
}

const chars = (s: string) => [...s].length;
const tidy = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim();
const SOCIAL_HOSTS: Record<keyof Social, string[]> = {
  facebook: ['facebook.com'],
  twitter: ['x.com', 'twitter.com'],
  instagram: ['instagram.com'],
  linkedin: ['linkedin.com'],
};
export const SOCIAL_KEYS = Object.keys(SOCIAL_HOSTS) as (keyof Social)[];

function linkProblem(value: string, hosts: string[]): string | null {
  if (chars(value) > LIMITS.link) return `Link can have at most ${LIMITS.link} characters.`;
  if (!value.startsWith('https://')) return 'Link must start with https://.';
  let u: URL;
  try {
    u = new URL(value);
  } catch {
    return 'Link looks incorrect.';
  }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (u.username || u.password || u.port || !hosts.includes(host)) return `Link must be on ${hosts.join(' or ')}.`;
  return null;
}

/** Field problems of a profile form, keyed like the server's 422 `fields` (name, slug, roleLine, bio, photoAlt,
 * social.<key>). Empty when all is well. */
export function profileProblems(p: Profile, hasPhoto: boolean): Record<string, string> {
  const f: Record<string, string> = {};
  const range = (k: 'name' | 'roleLine' | 'bio', label: string, value: string) => {
    const [min, max] = LIMITS[k];
    if (!value) f[k] = `${label} is required.`;
    else if (chars(value) < min || chars(value) > max) f[k] = `${label} needs ${min} to ${max} characters.`;
  };
  range('name', 'Name', tidy(p.name));
  const slug = p.slug.trim();
  if (!slug) f.slug = 'Slug is required.';
  else if (!SLUG_RE.test(slug)) f.slug = 'Slug can use only a to z, 0 to 9 and hyphens.';
  else if (slug.length < LIMITS.slug[0] || slug.length > LIMITS.slug[1]) f.slug = `Slug needs ${LIMITS.slug[0]} to ${LIMITS.slug[1]} characters.`;
  range('roleLine', 'Role line', tidy(p.roleLine));
  range('bio', 'Bio', p.bio.trim());
  const alt = (p.photoAlt ?? '').trim();
  if (chars(alt) > LIMITS.photoAlt) f.photoAlt = `Alt text can have at most ${LIMITS.photoAlt} characters.`;
  else if (hasPhoto && !alt) f.photoAlt = MESSAGES.altRequired;
  for (const k of SOCIAL_KEYS) {
    const v = (p.social?.[k] ?? '').trim();
    if (!v) continue;
    const bad = linkProblem(v, SOCIAL_HOSTS[k]);
    if (bad) f[`social.${k}`] = bad;
  }
  return f;
}

export function groupSecret(secret: string): string {
  return secret.replace(/\s+/g, '').replace(/(.{4})(?=.)/g, '$1 ');
}

export type Step = 'password' | 'phone' | 'codes' | 'profile' | 'done';

const acked = (s: Setup) => s.recoveryAcked !== false;

/** The one setup step to show: only what is missing, in order. Recovery codes come before anything else while fresh
 * ones are shown or TOTP is on (for any role, also a new phone) without them confirmed as saved (then new ones are made:
 * the app closed in between). */
export function setupStep(me: Me, freshCodes: string[] | null): Step {
  const s = me.setup;
  if (!s.password) return 'password';
  if (freshCodes && freshCodes.length) return 'codes';
  if (s.totpRequired && !s.totp) return 'phone';
  if (s.totp && !acked(s)) return 'codes';
  if (!s.profile) return 'profile';
  return 'done';
}

/** The server's own rule (session.js setupDone). */
export function isSetUp(me: Me): boolean {
  const s = me.setup;
  return s.password && s.profile && (!s.totpRequired || s.totp) && (!s.totp || acked(s));
}

export const QUALITIES = [0.9, 0.82, 0.74, 0.66, 0.58, 0.5, 0.42, 0.34] as const;

/** Encodes at falling qualities until the result is at most `limit` bytes; null when even the lowest is too big. */
export async function pickQuality<T extends { size: number }>(limit: number, encode: (q: number) => Promise<T>): Promise<T | null> {
  for (const q of QUALITIES) {
    const r = await encode(q);
    if (r.size <= limit) return r;
  }
  return null;
}

/** A Me from the server's answer, or null when it does not have the expected shape. */
export function asMe(v: unknown): Me | null {
  if (!v || typeof v !== 'object') return null;
  const m = v as Partial<Me>;
  if (typeof m.email !== 'string' || !m.setup || typeof m.setup !== 'object') return null;
  return m as Me;
}
