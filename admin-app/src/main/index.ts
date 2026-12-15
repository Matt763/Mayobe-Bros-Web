import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, powerMonitor, safeStorage, screen, shell } from 'electron';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { windowOptions, hardenApp, debugSwitch, externalHosts, rendererDevUrl, cancelSignInWith } from './window';
import { readBounds, writeBounds, clampToDisplays, type Rect } from './windowState';
import { createVault } from './vault';
import { appMenuTemplate } from './menu';
import { createClipboardGuard } from './clipboardGuard';
import { createApi, cmsBaseUrl } from './api';
import { registerIpc, senderCheck, pickPhotoFile, saveTextFile } from './ipc';
import { startIdleLock } from './idle';
import { deviceIdStore, deviceName } from './device';
import { readThemeChoice, rendererQuery, saveThemeChoice, windowBackground, type ThemePref } from './theme';
import { EVENTS, type AppEvent } from '../shared/ipc';

declare const __ALLOW_DEBUG__: boolean; // false in every shipped build (see electron.vite.config.ts)
declare const __CMS_URL__: string; // set at build time from CMS_URL by electron.vite.config.ts ('' when unset)

// The installed app opens no debugging door: a remote-debugging or inspector switch ends it before anything else runs.
if (app.isPackaged && !__ALLOW_DEBUG__ && debugSwitch(process.argv.slice(1))) app.exit(1);

// Every renderer runs in the OS sandbox; must be called before 'ready'.
app.enableSandbox();
// Linux: the window's app id (Wayland) and desktop file are 'mayobe-admin', so the dock, Alt-Tab and the launcher use the installed icon.
if (process.platform === 'linux') app.setDesktopName('mayobe-admin.desktop');
hardenApp(app, { openExternal: (url) => shell.openExternal(url), hosts: externalHosts(__CMS_URL__) });

const RENDERER_FILE = fileURLToPath(new URL('../renderer/index.html', import.meta.url));
const devUrl = rendererDevUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);
/** MB_SPLASH=off (the e2e launcher's default): the renderer removes the splash at once (lib/splash.ts). */
const SPLASH_OFF = process.env.MB_SPLASH === 'off';

function emit(event: AppEvent): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(event);
  }
}

/** Gives up a sign-in waiting for its codes (set once the api exists). */
let cancelSignIn: () => void = () => {};

/** Where the window's size and place are kept between runs. */
const boundsFile = () => join(app.getPath('userData'), 'window.json');
/** Light / Dark / System for the first paint (the renderer tells main through setThemePref). */
const themeFile = () => join(app.getPath('userData'), 'theme.json');
/** The CURRENT choice (the one source of truth): the file's at launch, then every setThemePref. The preload asks for
 * it on every load of the page, so a reload starts from the latest choice. Null until main has one. */
let themeNow: ThemePref | null = null;

function createWindow(): void {
  // the last size and place, brought onto a display that is still there (the primary one's work area first)
  const primary = screen.getPrimaryDisplay();
  const areas: Rect[] = [primary, ...screen.getAllDisplays().filter((d) => d.id !== primary.id)].map((d) => d.workArea);
  const saved = readBounds(boundsFile());
  const b = saved ? clampToDisplays(saved, areas) : null;
  // the person's Light / Dark / System before anything paints: the window's own colour, and prefers-color-scheme for
  // the splash (System follows the computer)
  if (themeNow === null) themeNow = readThemeChoice(themeFile());
  nativeTheme.themeSource = themeNow ?? 'system';
  const backgroundColor = windowBackground(nativeTheme.shouldUseDarkColors);
  // the circle logo as the window and taskbar icon (admin-app/build/icon.png, made by scripts/tools/make-admin-icon.mjs)
  const iconFile = join(app.getAppPath(), 'build', 'icon.png');
  const win = new BrowserWindow({ ...windowOptions(app.isPackaged), backgroundColor, ...(existsSync(iconFile) ? { icon: iconFile } : {}), ...(b ? { x: b.x, y: b.y, width: b.width, height: b.height } : {}) });
  win.once('ready-to-show', () => {
    if (b?.maximized) win.maximize();
    win.show();
  });
  win.on('close', () => writeBounds(boundsFile(), { ...win.getNormalBounds(), maximized: win.isMaximized() }));
  cancelSignInWith(win, () => cancelSignIn());
  // the renderer starts from main's current choice, asked by the preload on every load (theme/apply.ts)
  const query = rendererQuery({ splashOff: SPLASH_OFF });
  if (devUrl) {
    const u = new URL(devUrl);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    void win.loadURL(u.href);
  } else {
    void win.loadFile(RENDERER_FILE, Object.keys(query).length ? { query } : undefined);
  }
}

const windowOf = (event: unknown): BrowserWindow | undefined =>
  BrowserWindow.fromWebContents((event as Electron.IpcMainInvokeEvent).sender) ?? undefined;

async function start(): Promise<void> {
  const clipboardGuard = createClipboardGuard(clipboard);
  app.on('before-quit', () => clipboardGuard.flush());
  const vault = createVault({ safeStorage, file: join(app.getPath('userData'), 'session.bin'), platform: process.platform });
  await vault.init();
  const api = createApi({
    baseUrl: cmsBaseUrl(__CMS_URL__, app.isPackaged, process.env.CMS_URL),
    fetch: (url, init) => net.fetch(url, init),
    vault,
    // every event the API raises ends or locks a session: a secret still waiting on the clipboard goes with it
    emit: (event) => {
      clipboardGuard.flush();
      emit(event);
    },
    device: deviceName(hostname()),
    deviceId: deviceIdStore(join(app.getPath('userData'), 'device.json')),
  });
  await api.restore();
  registerIpc({
    ipcMain,
    api,
    pickPhoto: (event) => pickPhotoFile(dialog, windowOf(event)),
    saveText: (event, name, text) => saveTextFile(dialog, windowOf(event), name, text),
    copyText: (text, secret) => clipboardGuard.copy(text, secret),
    setThemePref: (pref) => {
      themeNow = pref;
      saveThemeChoice(themeFile(), pref, (msg) => console.error(msg));
      // only a real change (the renderer reports its choice as soon as it starts; that same value needs nothing)
      if (nativeTheme.themeSource === pref) return;
      nativeTheme.themeSource = pref;
      const bg = windowBackground(nativeTheme.shouldUseDarkColors);
      for (const w of BrowserWindow.getAllWindows()) w.setBackgroundColor(bg);
    },
    themeNow: () => themeNow,
    isTrusted: senderCheck({ rendererFile: RENDERER_FILE, devUrl }),
  });
  cancelSignIn = () => api.cancelSignIn();
  // a sign-in waiting for its codes is given up when the computer locks (its key leaves memory)
  powerMonitor.on('lock-screen', () => {
    api.cancelSignIn();
    clipboardGuard.flush();
  });
  startIdleLock({
    powerMonitor,
    isLocked: api.isLocked,
    isSignedIn: api.signedIn,
    onLock: () => {
      clipboardGuard.flush();
      if (api.lock()) emit(EVENTS.locked);
    },
  });
  createWindow();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(async () => {
    // no default menu anywhere: it held Reload and the developer tools' shortcuts. Windows and Linux have none; macOS gets a
    // minimal explicit one (Edit and Quit only: Cut, Copy and Paste in text fields need it).
    const template = appMenuTemplate(process.platform);
    Menu.setApplicationMenu(template ? Menu.buildFromTemplate(template) : null);
    await start();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
