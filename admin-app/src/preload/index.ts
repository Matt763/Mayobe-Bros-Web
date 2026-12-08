// Sandboxed preload (CommonJS). Exposes exactly window.cms (frozen) and the app version; never ipcRenderer itself.
// Passwords pass through once to main, which turns them into keys; the session token never comes back here.
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, APP_EVENTS } from '../shared/ipc';

declare const __APP_VERSION__: string; // set from package.json by electron.vite.config.ts
const VERSION: string = __APP_VERSION__;

const cms = Object.freeze({
  call: (name: string, params?: unknown, body?: unknown) => ipcRenderer.invoke(CHANNELS.call, name, params, body),
  /** Sign-in step 1. Answers {step:'codes', need, resendIn, email}, {me}, or a failure. Main keeps the key. */
  deriveAndLogin: (email: string, password: string) => ipcRenderer.invoke(CHANNELS.login, email, password),
  acceptInvite: (email: string, code: string, password: string) => ipcRenderer.invoke(CHANNELS.accept, email, code, password),
  /** Step 2: {emailCode?, totp?, recovery?} for the sign-in or invite waiting in main. */
  submitCodes: (codes: { emailCode?: string; totp?: string; recovery?: string }) => ipcRenderer.invoke(CHANNELS.codes, codes),
  resendCode: () => ipcRenderer.invoke(CHANNELS.resend),
  cancelSignIn: () => ipcRenderer.invoke(CHANNELS.cancelSignIn),
  unlock: (password: string) => ipcRenderer.invoke(CHANNELS.unlock, password),
  changePassword: (current: string, next: string, totp?: string, recovery?: string) =>
    ipcRenderer.invoke(CHANNELS.password, current, next, totp, recovery),
  pickImage: () => ipcRenderer.invoke(CHANNELS.pickImage),
  /** A JPEG, PNG or WebP of at most 10 MB for the author photo (cropped and made WebP in the renderer). */
  pickPhoto: () => ipcRenderer.invoke(CHANNELS.pickPhoto),
  /** Asks where to save `text` (at most 4 KB) as a .txt file readable by this user only. Answers {saved}. */
  saveText: (suggestedName: string, text: string) => ipcRenderer.invoke(CHANNELS.saveText, suggestedName, text),
  /** Puts `text` (at most 200 characters, e.g. an invite code) on the clipboard. Answers nothing. */
  copyText: (text: string) => ipcRenderer.invoke(CHANNELS.copyText, text),
  state: () => ipcRenderer.invoke(CHANNELS.state),
  /** Listens to app:signed-out, app:account-off, app:device-removed or app:locked; the callback gets no arguments. Returns an unsubscribe function. */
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
contextBridge.exposeInMainWorld('mayobe', Object.freeze({ version: VERSION }));
