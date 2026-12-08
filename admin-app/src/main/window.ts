// Window options and app-wide hardening. Only type imports from 'electron', so the tests run in plain Node.
import type { App, BrowserWindowConstructorOptions, WebContents } from 'electron';
import { fileURLToPath } from 'node:url';

/** How long after a click or key press a link may still open in the system browser. */
export const GESTURE_MS = 1000;

export function windowOptions(): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 640,
    show: false,
    title: 'Mayobe Bros Admin',
    autoHideMenuBar: true,
    webPreferences: {
      preload: fileURLToPath(new URL('../preload/index.cjs', import.meta.url)),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
      spellcheck: true,
    },
  };
}

/** True only for an https: address asked for within GESTURE_MS of real user input. */
export function allowExternal(url: string, msSinceInput: number): boolean {
  if (!(msSinceInput >= 0 && msSinceInput <= GESTURE_MS)) return false;
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

const GESTURES = new Set(['mouseUp', 'keyUp']);

/** Blocks navigation, webviews, new windows and permissions for every web contents the app ever creates. */
export function hardenApp(app: App, openExternal: (url: string) => Promise<void>): void {
  app.on('web-contents-created', (_e, contents: WebContents) => {
    let lastInput = -Infinity;
    contents.on('input-event', (_ev, input) => {
      if (GESTURES.has(input.type)) lastInput = Date.now();
    });
    contents.on('will-navigate', (ev) => ev.preventDefault());
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      if (allowExternal(url, Date.now() - lastInput)) {
        lastInput = -Infinity; // one gesture opens one link
        openExternal(url).catch(() => {});
      }
      return { action: 'deny' };
    });
    contents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
  });
}
