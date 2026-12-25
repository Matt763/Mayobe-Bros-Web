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
  /** Share app: opens WhatsApp, Telegram or the email app with the download link (main/shareLink.ts writes the message). */
  shareLink: 'cms:share-link',
  /** NECTA Results: opens a private preview in the person's browser (main/nectaPreview.ts checks the address). */
  openPreview: 'cms:open-preview',
  /** NECTA Results: puts the report for Claude on the clipboard (plain text, at most MAX_REPORT characters). */
  copyReport: 'cms:copy-report',
  setTheme: 'cms:set-theme',
  /** Sync, asked by the preload on every load: main's current Light / Dark / System (or null when it has none). */
  themeNow: 'cms:theme-now',
  state: 'cms:state',
  /** Passkey sign-in: one channel, ops available | begin | poll | deviceOtp | cancel (the pairing stays in main). */
  passkey: 'cms:passkey',
  /** What the comment notifier in main knows: the counts of what waits (commentWatch.ts). With `true` it asks the server again first. */
  commentCounts: 'cms:comment-counts',
  /** What the subscriber notifier in main knows (subscriberWatch.ts): how many are new and the total. With 'refresh' it asks
   * the server again first; with 'seen' the person has looked at the list and nothing is new any more. */
  subscriberCounts: 'cms:subscriber-counts',
  /** Video made by ffmpeg in main (video.ts): ops tools | pick | start | status | take | cancel | discard. */
  video: 'cms:video',
  /** App updates (updater.ts): ops state | check | download | install | later. Answers the whole UpdateState. */
  update: 'cms:update',
  /** The website the person works on (sitePaths.ts): ops current | load | choose (arg: a site id the server listed). Answers SiteState. */
  site: 'cms:site',
  /** The editor's AI tools, run as one job in main (ai.ts): ops status | start | cancel | take | clear, each with the turn of the
   * website the asking screen was made on. Answers text, a checked object or a picture as a data: address; never a provider's body. */
  ai: 'cms:ai',
} as const);

/** The longest report for Claude the clipboard takes (NECTA Results; it holds the structure of a page, no pupil's data). */
export const MAX_REPORT = 100_000;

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

/** Events of the comment notifier. They are not session events (a sign-out never sends them). `changed`: the counts moved, ask
 * commentCounts(); `open`: the person pressed the operating system's notice, show the Comments screen. */
export const COMMENT_EVENTS = Object.freeze({
  changed: 'app:comments-changed',
  open: 'app:open-comments',
} as const);

/** Events of the subscriber notifier, of the same kind as the comment notifier's. `changed`: ask subscriberCounts(); `open`:
 * the person pressed the operating system's notice, show the Subscribers screen. */
export const SUBSCRIBER_EVENTS = Object.freeze({
  changed: 'app:subscribers-changed',
  open: 'app:open-subscribers',
} as const);

/** The NECTA Results watcher's event: the person pressed the operating system's notice, show that screen. */
export const NECTA_EVENTS = Object.freeze({ open: 'app:open-necta' } as const);

/** The updater's event: the state moved, ask update.state(). It carries no data. */
export const UPDATE_EVENTS = Object.freeze({ changed: 'app:update-state' } as const);

/** The AI job's event: its state moved (more text arrived, it ended), ask ai('status'). It carries no data. */
export const AI_EVENTS = Object.freeze({ changed: 'app:ai-state' } as const);

export const APP_EVENTS: readonly string[] = Object.freeze([...Object.values(EVENTS), ...Object.values(COMMENT_EVENTS), ...Object.values(SUBSCRIBER_EVENTS), ...Object.values(NECTA_EVENTS), ...Object.values(UPDATE_EVENTS), ...Object.values(AI_EVENTS)]);

/** The operations of the update channel. */
/** The operations of the site channel. */
export const SITE_OPS = Object.freeze(['current', 'load', 'choose'] as const);
export type SiteOp = (typeof SITE_OPS)[number];

export const UPDATE_OPS = Object.freeze(['state', 'check', 'download', 'install', 'later'] as const);
export type UpdateOp = (typeof UPDATE_OPS)[number];

/** What the renderer may know about updates (main sends plain text only: no release-note markup). `current` is this app's
 * version, `lastChecked` the time (ms) of the last answer from the server or null.
 *  idle: nothing asked yet · checking · none: up to date · available: a newer version (`notes` plain text, at most 600 characters) ·
 *  downloading: `percent` 0 to 100 · verifying: the file is checked against our own signature · ready: downloaded and verified
 *  (`onQuit`: it installs when the app is closed; `notice`: why the restart did not start) · error: `reason` is a plain sentence ·
 *  unsupported: this kind of install cannot update itself (`url`: where to get the new version). */
export type UpdateState = { current: string; lastChecked: number | null } & (
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'none' }
  | { state: 'available'; version: string; notes?: string }
  | { state: 'downloading'; version: string; percent: number }
  | { state: 'verifying'; version: string }
  | { state: 'ready'; version: string; onQuit: boolean; notice?: string }
  | { state: 'error'; reason: string; version?: string }
  | { state: 'unsupported'; reason: string; url: string }
);

/** The notifier's counts (never a name, an address or comment text). `state`: none (signed out, locked, or a role without comments),
 * ok, not_connected (the server has no comments address or key yet), unavailable (the last asks failed). */
export type CommentCounts = { state: 'none' | 'ok' | 'not_connected' | 'unavailable'; pending: number; needsReply: number };

/** The subscriber notifier's counts (never an address). `fresh`: people who subscribed on the website since the list was last
 * looked at; `total`: everyone subscribed now; `arrived` and `seq`: how many came in the latest arrival and its number, which
 * goes up by one each time, so the page shows each arrival once. `state` as for comments (none: signed out, locked, not the
 * owner, or a website without subscribers). */
export type SubscriberCounts = { state: 'none' | 'ok' | 'not_connected' | 'unavailable'; fresh: number; total: number; arrived: number; seq: number };
export const SUBSCRIBER_OPS = Object.freeze(['refresh', 'seen'] as const);
export type SubscriberOp = (typeof SUBSCRIBER_OPS)[number];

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

/** The ways the app's download link can be sent (Share app). */
export const SHARE_WAYS = ['whatsapp', 'telegram', 'email'] as const;
export type ShareWay = (typeof SHARE_WAYS)[number];
