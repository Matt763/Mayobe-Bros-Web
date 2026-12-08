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
  pickImage: 'cms:pick-image',
  pickPhoto: 'cms:pick-photo',
  saveText: 'cms:save-text',
  copyText: 'cms:copy-text',
  state: 'cms:state',
} as const);

/** Events main sends to every window; the only ones the renderer may listen to. A sign-out sends exactly one of
 * signedOut, accountOff or deviceRemoved. */
export const EVENTS = Object.freeze({
  signedOut: 'app:signed-out',
  locked: 'app:locked',
  /** Signed out because the owner switched the account off (the server's 401 account_off). */
  accountOff: 'app:account-off',
  /** Signed out because this computer was removed from the account (401 device_removed). */
  deviceRemoved: 'app:device-removed',
} as const);

export type AppEvent = (typeof EVENTS)[keyof typeof EVENTS];
export const APP_EVENTS: readonly string[] = Object.freeze(Object.values(EVENTS));

/** What every server call answers. `data` is parsed JSON, a Uint8Array for pictures, or null for 204. */
export type CallResult =
  | { ok: true; data: unknown }
  | { ok: false; status: number; error: string; fields?: Record<string, string>; [k: string]: unknown };

/** What the renderer may know about the session (never the token). */
export type AppState = { signedIn: boolean; locked: boolean; canRemember: boolean };

export type PickResult = { name: string; bytes: Uint8Array } | { error: 'too_big' | 'not_webp' } | null;

export type PhotoType = 'image/jpeg' | 'image/png' | 'image/webp';
export type PhotoPick = { name: string; type: PhotoType; bytes: Uint8Array } | { error: 'too_big' | 'too_large_px' | 'not_image' } | null;
export type SaveResult = { saved: boolean };

/** The codes of the sign-in (or invite) code step. Main adds the kept key, the challenge and the device. */
export type CodeInput = { emailCode?: string; totp?: string; recovery?: string };
/** What the first step answers when codes are needed (`data` of an ok result). Never a key or a challenge. */
export type CodeStep = { step: 'codes'; need: { totp: boolean; email: boolean }; resendIn: number; email: string };
