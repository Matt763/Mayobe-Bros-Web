// Sandboxed preload (CommonJS). Exposes exactly window.cms (frozen) and the app version; never ipcRenderer itself.
// Passwords pass through once to main, which turns them into keys; the session token never comes back here.
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, APP_EVENTS } from '../shared/ipc';

declare const __APP_VERSION__: string; // set from package.json by electron.vite.config.ts
const VERSION: string = __APP_VERSION__;

const cms = Object.freeze({
  /** `turn`: the number main gave with the website being worked on (site.current/load/choose); main refuses a call for a
   * website's own address made for another turn, so a screen of one website can never reach the other. */
  call: (name: string, params?: unknown, body?: unknown, turn?: number) => ipcRenderer.invoke(CHANNELS.call, name, params, body, turn),
  /** Sign-in step 1. Answers {step:'totp'|'email', ...}, {me}, or a failure. Main keeps the key. */
  deriveAndLogin: (email: string, password: string) => ipcRenderer.invoke(CHANNELS.login, email, password),
  acceptInvite: (email: string, code: string, password: string) => ipcRenderer.invoke(CHANNELS.accept, email, code, password),
  /** The next step: exactly one of {totp, backup, emailOtp} for the sign-in or invite waiting in main. */
  submitCodes: (otp: { emailOtp?: string; totp?: string; backup?: string }) => ipcRenderer.invoke(CHANNELS.codes, otp),
  resendCode: () => ipcRenderer.invoke(CHANNELS.resend),
  cancelSignIn: () => ipcRenderer.invoke(CHANNELS.cancelSignIn),
  unlock: (password: string, email?: string) => ipcRenderer.invoke(CHANNELS.unlock, password, email),
  changePassword: (current: string, next: string, totp?: string, backup?: string) =>
    ipcRenderer.invoke(CHANNELS.password, current, next, totp, backup),
  /** "Create your new password": username (or email), the temporary password, the new password. Main checks the policy, derives the key and asks the server; answers {username} or a failure. */
  createPassword: (who: string, temp: string, next: string) => ipcRenderer.invoke(CHANNELS.createPassword, who, temp, next),
  /** A JPEG, PNG or WebP of at most 10 MB for the author photo (cropped and made WebP in the renderer). */
  pickPhoto: () => ipcRenderer.invoke(CHANNELS.pickPhoto),
  /** Asks where to save `text` (at most 4 KB) as a .txt file readable by this user only. Answers {saved}. */
  saveText: (suggestedName: string, text: string) => ipcRenderer.invoke(CHANNELS.saveText, suggestedName, text),
  /** Puts `text` (at most 1000 characters: an invitation key, a share pack text) on the clipboard. `secret` (a temporary
   * password, an invitation key, the authenticator seed) is cleared again after 60 seconds if still there. Answers nothing. */
  copyText: (text: string, secret?: boolean) => (secret ? ipcRenderer.invoke(CHANNELS.copyText, text, true) : ipcRenderer.invoke(CHANNELS.copyText, text)),
  /** Share app: opens 'whatsapp' | 'telegram' | 'email' with the download link; main checks the link and writes the message. Answers whether it opened. */
  shareLink: (way: string, link: string, expiresAt: number) => ipcRenderer.invoke(CHANNELS.shareLink, way, link, expiresAt),
  /** NECTA Results: opens a private preview address in the browser; main checks it. Answers whether it opened. */
  openPreview: (url: string) => ipcRenderer.invoke(CHANNELS.openPreview, url),
  /** NECTA Results: puts the report for Claude on the clipboard. Answers nothing. */
  copyReport: (text: string) => ipcRenderer.invoke(CHANNELS.copyReport, text),
  /** Tells main the Light / Dark / System choice ('light' | 'dark' | 'system'), kept for the window's first paint. Answers nothing. */
  setThemePref: (pref: string) => ipcRenderer.invoke(CHANNELS.setTheme, pref),
  /** Passkey sign-in: 'available' | 'begin' (answers {url, number, expiresIn}) | 'poll' | 'deviceOtp' (arg: the email OTP) | 'cancel'. */
  passkey: (op: string, arg?: string) => (arg === undefined ? ipcRenderer.invoke(CHANNELS.passkey, op) : ipcRenderer.invoke(CHANNELS.passkey, op, arg)),
  /** The comment notifier's counts { state, pending, needsReply } (never a name or text). `true` asks the server again first. */
  commentCounts: (refresh?: boolean) => (refresh === true ? ipcRenderer.invoke(CHANNELS.commentCounts, true) : ipcRenderer.invoke(CHANNELS.commentCounts)),
  /** The subscriber notifier's numbers { state, fresh, total, arrived, seq } (never an address). 'refresh' asks the server again first; 'seen' says the list was looked at. */
  subscriberCounts: (op?: 'refresh' | 'seen') => (op === 'refresh' || op === 'seen' ? ipcRenderer.invoke(CHANNELS.subscriberCounts, op) : ipcRenderer.invoke(CHANNELS.subscriberCounts)),
  /** Video for a post, made in main with ffmpeg: 'tools' | 'pick' | 'start' (arg: { height: 720 | 480, keepSound }) | 'status' | 'take' | 'cancel' | 'discard'. */
  video: (op: string, arg?: unknown) => (arg === undefined ? ipcRenderer.invoke(CHANNELS.video, op) : ipcRenderer.invoke(CHANNELS.video, op, arg)),
  /** App updates: each answers the whole state (idle, checking, none, available, downloading, verifying, ready, error, unsupported). The state moving is the event 'app:update-state'. */
  update: Object.freeze({
    state: () => ipcRenderer.invoke(CHANNELS.update, 'state'),
    check: () => ipcRenderer.invoke(CHANNELS.update, 'check'),
    download: () => ipcRenderer.invoke(CHANNELS.update, 'download'),
    install: () => ipcRenderer.invoke(CHANNELS.update, 'install'),
    later: () => ipcRenderer.invoke(CHANNELS.update, 'later'),
  }),
  /** The website the person works on. Each answers { site, sites }: the chosen site's id (null while the server gives no list) and
   * the sites this sign-in may work on. `choose` takes an id from that list; main then sends every post, draft, comment and stats
   * call to that site. */
  site: Object.freeze({
    current: () => ipcRenderer.invoke(CHANNELS.site, 'current'),
    load: () => ipcRenderer.invoke(CHANNELS.site, 'load'),
    choose: (id: string) => ipcRenderer.invoke(CHANNELS.site, 'choose', id),
  }),
  /** The editor's AI tools, one job at a time in main: 'status' | 'start' (arg: { kind: 'text', tool, input } or { kind: 'image',
   * subject, shape, use, ... }) | 'cancel' | 'take' | 'clear'. `turn`: as for call(); a job of another website answers "idle". */
  ai: (op: string, arg?: unknown, turn?: number) => ipcRenderer.invoke(CHANNELS.ai, op, arg ?? null, turn ?? -1),
  state: () => ipcRenderer.invoke(CHANNELS.state),
  /** Listens to one of APP_EVENTS (signed out, account off, device removed, the daily end, the unlock end, locked, comments changed, open comments); the callback gets no arguments. Returns an unsubscribe function. */
  on: (event: string, cb: () => void): (() => void) => {
    if (!APP_EVENTS.includes(event)) throw new Error('unknown event');
    if (typeof cb !== 'function') throw new Error('callback must be a function');
    const listener = () => cb();
    ipcRenderer.on(event, listener);
    return () => {
      ipcRenderer.removeListener(event, listener);
    };
  },
});

contextBridge.exposeInMainWorld('cms', cms);
/** Main's CURRENT Light / Dark / System, asked on every load (a reload included), so the page always starts from the
 * latest choice: main is the one source of truth (theme/apply.ts). Null when main has none yet. */
function themeNow(): 'light' | 'dark' | 'system' | null {
  try {
    const v: unknown = ipcRenderer.sendSync(CHANNELS.themeNow);
    return v === 'light' || v === 'dark' || v === 'system' ? v : null;
  } catch {
    return null;
  }
}

contextBridge.exposeInMainWorld('mayobe', Object.freeze({ version: VERSION, theme: themeNow() }));
