// Window options and app-wide hardening. Only type imports from 'electron', so the tests run in plain Node.
import type { App, BrowserWindowConstructorOptions, WebContents } from 'electron';
import { fileURLToPath } from 'node:url';

/** How long after a click or key press a link may still open in the system browser. */
export const GESTURE_MS = 1000;

export function windowOptions(packaged = false): BrowserWindowConstructorOptions {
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
      // no developer tools in the installed app (an unpackaged run keeps them for development)
      devTools: !packaged,
    },
  };
}

const SITE_HOSTS = ['mayobebros.com', 'www.mayobebros.com'];

/** Hosts the system browser may be sent to: the site, plus the CMS server's host when CMS_URL is set. */
export function externalHosts(cmsUrl?: string): string[] {
  const hosts = [...SITE_HOSTS];
  try {
    if (cmsUrl) {
      const h = new URL(cmsUrl).hostname;
      if (h && !hosts.includes(h)) hosts.push(h);
    }
  } catch {
    /* no valid CMS_URL: the site hosts only */
  }
  return hosts;
}

/**
 * The normalised address to open in the system browser, or null. Only https:, no user name or password,
 * a host on the allowlist, and asked for within GESTURE_MS of a click or Enter.
 */
export function allowExternal(url: string, msSinceInput: number, hosts: readonly string[]): string | null {
  if (!(msSinceInput >= 0 && msSinceInput <= GESTURE_MS)) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.username || u.password || u.port !== '') return null; // the default port only
  if (!hosts.includes(u.hostname)) return null;
  return u.href;
}

/** Chromium switches that open a debugging door (remote debugging, the Node inspector). The fuses switch off the Node
 * ones; Chromium reads --remote-debugging-port before any app code runs, so the packaged app quits at once when one is given. */
export function debugSwitch(argv: readonly string[]): string | null {
  for (const a of argv) {
    const m = /^--(remote-debugging-[a-z-]+|remote-allow-origins|inspect(?:-brk|-port|-publish-uid)?|debug(?:-port)?)(?:=|$)/.exec(a);
    if (m) return `--${m[1]}`;
  }
  return null;
}

/** The dev server address to load, or null for the built files: only unpackaged, only http on localhost or 127.0.0.1. */
export function rendererDevUrl(isPackaged: boolean, envUrl: string | undefined): string | null {
  if (isPackaged || !envUrl) return null;
  try {
    const u = new URL(envUrl);
    if (u.protocol !== 'http:' || u.username || u.password) return null;
    if (u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    return u.href;
  } catch {
    return null;
  }
}

type InputLike = { type: string; keyCode?: string };
const isGesture = (i: InputLike) => i.type === 'mouseUp' || (i.type === 'keyUp' && (i.keyCode === 'Enter' || i.keyCode === 'Return'));

export interface HardenOptions {
  openExternal: (url: string) => Promise<void>;
  hosts: readonly string[];
}

/** Blocks navigation, webviews, new windows, permissions and devices for every web contents the app ever creates. */
export function hardenApp(app: App, { openExternal, hosts }: HardenOptions): void {
  app.on('web-contents-created', (_e, contents: WebContents) => {
    let lastInput = -Infinity;
    contents.on('input-event', (_ev, input) => {
      if (isGesture(input as InputLike)) lastInput = Date.now();
    });
    contents.on('will-navigate', (ev) => ev.preventDefault());
    contents.on('will-frame-navigate', (ev) => {
      if (!ev.isSameDocument) ev.preventDefault();
    });
    contents.on('will-attach-webview', (ev) => ev.preventDefault());
    contents.setWindowOpenHandler(({ url }) => {
      const href = allowExternal(url, Date.now() - lastInput, hosts);
      if (href) {
        lastInput = -Infinity; // one gesture opens one link
        openExternal(href).catch(() => {});
      }
      return { action: 'deny' };
    });
    contents.session.setPermissionRequestHandler((_wc, _perm, callback) => callback(false));
    contents.session.setPermissionCheckHandler(() => false);
    contents.session.setDevicePermissionHandler(() => false);
  });
}

type Emitter = { on(event: string, fn: (...a: never[]) => void): unknown };

/** A sign-in waiting for its codes belongs to the screen that started it: a reload or new page in the window, a crashed
 * renderer or a closed window gives it up (main forgets the key at once instead of after 10 minutes). */
export function cancelSignInWith(win: Emitter & { webContents: Emitter }, cancel: () => void): void {
  win.webContents.on('did-start-navigation', (d: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
    if (d?.isMainFrame && !d.isSameDocument) cancel();
  });
  win.webContents.on('render-process-gone', () => cancel());
  win.on('closed', () => cancel());
}
