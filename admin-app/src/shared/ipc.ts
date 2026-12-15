// IPC names shared by the main process and the preload. Every channel has the fixed 'cms:' prefix.
export const CHANNELS = Object.freeze({
  call: 'cms:call',
  login: 'cms:login',
  accept: 'cms:accept',
  codes: 'cms:codes',
  resend: 'cms:resend',
  cancelSignIn: 'cms:cancel-sign-in',
  unlock: 'cms:unlock',
  password: 'cms:password',
  createPassword: 'cms:create-password',
  pickPhoto: 'cms:pick-photo',
  saveText: 'cms:save-text',
  copyText: 'cms:copy-text',
  setTheme: 'cms:set-theme',
  /** Sync, asked by the preload on every load: main's current Light / Dark / System (or null when it has none). */
  themeNow: 'cms:theme-now',
  state: 'cms:state',
  /** Passkey sign-in: one channel, ops available | begin | poll | deviceOtp | cancel (the pairing stays in main). */
  passkey: 'cms:passkey',
} as const);

/** Events main sends to every window; the only ones the renderer may listen to. A sign-out sends exactly one of
 * signedOut, accountOff, deviceRemoved, sessionDaily or sessionUnlock. `locked` also comes when the server says the
 * session was idle for over an hour (401 locked). */
export const EVENTS = Object.freeze({
  signedOut: 'app:signed-out',
  locked: 'app:locked',
  /** Signed out because the owner switched the account off (the server's 401 account_off). */
  accountOff: 'app:account-off',
  /** Signed out because this computer was removed from the account (401 device_removed). */
  deviceRemoved: 'app:device-removed',
  /** Signed out 24 hours after the full sign-in (401 session_ended, reason daily). */
  sessionDaily: 'app:session-daily',
  /** Signed out after 5 wrong passwords on the lock screen (401 session_ended, reason unlock). */
  sessionUnlock: 'app:session-unlock',
} as const);

export type AppEvent = (typeof EVENTS)[keyof typeof EVENTS];
export const APP_EVENTS: readonly string[] = Object.freeze(Object.values(EVENTS));

/** What every server call answers. `data` is parsed JSON, a Uint8Array for pictures, or null for 204. */
export type CallResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; error: string; fields?: Record<string, string>; [k: string]: unknown };

/** What the renderer may know about the session (never the token). */
export type AppState = { signedIn: boolean; locked: boolean; canRemember: boolean };


export type PhotoType = 'image/jpeg' | 'image/png' | 'image/webp';
export type PhotoPick = { name: string; type: PhotoType; bytes: Uint8Array } | { error: 'too_big' | 'too_large_px' | 'not_image' } | null;
export type SaveResult = { saved: boolean };
/** Light / Dark / System: this computer's choice (main keeps a copy for the window's first paint). */
export type ThemePref = 'light' | 'dark' | 'system';

/** One OTP for the open sign-in (or invite) step: exactly one of them. Main adds the kept key, the challenge and the
 * device. Internal names; on screen they are the authenticator OTP, a backup OTP and the email OTP. */
export type OtpInput = { totp?: string; backup?: string; emailOtp?: string };
/** What a sign-in step answers when an OTP is needed next (`data` of an ok result). Never a key or a challenge.
 * totp: the authenticator OTP (or a backup OTP); emailNext says whether an email OTP will follow.
 * email: the email OTP; `sent` is false when none went out yet (then only the resend helps). */
export type OtpStep =
  | { step: 'totp'; email: string; emailNext: boolean }
  | { step: 'email'; email: string; masked: string; expiresIn: number; resendIn: number; sent: boolean };

/** What the first run answers when the right initial password made the server email a temporary password. The key and the
 * password stay in main; `resendIn` says when "Send it again" may be asked. */
export type TempStep = { step: 'temp'; maskedEmail: string; expiresIn: number; resendIn: number };
