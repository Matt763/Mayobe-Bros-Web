import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, nativeTheme, net, Notification, powerMonitor, safeStorage, screen, shell } from 'electron';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { appendFileSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { windowOptions, hardenApp, debugSwitch, externalHosts, rendererDevUrl, cancelSignInWith, revealWhenReady } from './window';
import { createSecondLaunch } from './secondLaunch';
import { readBounds, writeBounds, clampToDisplays, type Rect } from './windowState';
import { createVault } from './vault';
import { appMenuTemplate } from './menu';
import { createClipboardGuard } from './clipboardGuard';
import { createVideo } from './video';
import { createAi } from './ai';
import { createApi, cmsBaseUrl } from './api';
import { registerIpc, senderCheck, pickPhotoFile, saveTextFile } from './ipc';
import { createShareLink, shareOrigins } from './shareLink';
import { startIdleLock } from './idle';
import { deviceIdStore, deviceName } from './device';
import { readThemeChoice, rendererQuery, saveThemeChoice, windowBackground, type ThemePref } from './theme';
import { createCommentWatch, pollEvery, readCursors, writeCursors } from './commentWatch';
import { createSubscriberWatch, noticeText, readMarks, writeMarks } from './subscriberWatch';
import { createNectaWatch, nectaPollEvery, readSeen, writeSeen } from './nectaWatch';
import { createOpenPreview } from './nectaPreview';
import { createUpdater, supportFor, updateFeedFrom } from './updater';
import { createSigFetch, type NetLike } from './sigFetch';
import { createReporter, firstTime, logLine, markSafeGraphics, safeGraphicsOn } from './problems';
import { RELEASES_URL, redact } from '../shared/problems';
import { createElectronDriver } from './updaterElectron';
import { ROUTES, isRouteName } from './routes';
import { readSiteChoice, writeSiteChoice } from './siteChoice';
import { UPDATE_PUBLIC_KEY, UPDATE_TEST_PUBLIC_KEY } from '../shared/updateKey';
import { AI_EVENTS, COMMENT_EVENTS, EVENTS, NECTA_EVENTS, SUBSCRIBER_EVENTS, UPDATE_EVENTS, type AppEvent } from '../shared/ipc';

declare const __ALLOW_DEBUG__: boolean; // false in every shipped build (see electron.vite.config.ts)
declare const __APP_VERSION__: string; // package.json's version, set by electron.vite.config.ts
declare const __CMS_URL__: string; // set at build time from CMS_URL by electron.vite.config.ts ('' when unset)

// The installed app opens no debugging door: a remote-debugging or inspector switch ends it before anything else runs.
if (app.isPackaged && !__ALLOW_DEBUG__ && debugSwitch(process.argv.slice(1))) app.exit(1);

// Every renderer runs in the OS sandbox; must be called before 'ready'.
app.enableSandbox();
// Linux: the window's app id (Wayland) and desktop file are 'mayobe-admin', so the dock, Alt-Tab and the launcher use the installed icon.
if (process.platform === 'linux') app.setDesktopName('mayobe-admin.desktop');
/** The hosts of the websites the server listed for this sign-in ("Visit site" of a second website); emptied at sign-out. */
let siteHosts: () => string[] = () => [];
hardenApp(app, { openExternal: (url) => shell.openExternal(url), hosts: [...externalHosts(__CMS_URL__), 'github.com'], moreHosts: () => siteHosts() }); // github.com: the "download the new version" link of an install that cannot update itself

const RENDERER_FILE = fileURLToPath(new URL('../renderer/index.html', import.meta.url));
const devUrl = rendererDevUrl(app.isPackaged, process.env.ELECTRON_RENDERER_URL);
/** MB_SPLASH=off (the e2e launcher's default): the renderer removes the splash at once (lib/splash.ts). */
const SPLASH_OFF = process.env.MB_SPLASH === 'off';

function emit(event: AppEvent): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(event);
  }
}

/** An event with no payload to every window (the comment notifier's own events; a session event goes through emit above). */
function emitTo(channel: string): void {
  for (const w of BrowserWindow.getAllWindows()) {
    if (!w.isDestroyed()) w.webContents.send(channel);
  }
}

/** Notices that are on screen: a reference is kept so none is garbage collected before it is pressed. */
const liveNotices = new Set<Notification>();

/** The operating system's notice for new comments. `text` is the whole of it (commentWatch.ts: a count or a post title, never a
 * name or comment text). MB_NOTIFY_LOG (a development build only, never a packaged one) also appends the text to that file, which is
 * how the tests see what was asked. A system without notices, or one that refuses, is not an error. */
function showCommentNotice(text: string): void {
  const log = app.isPackaged ? undefined : process.env.MB_NOTIFY_LOG;
  if (log) {
    try {
      appendFileSync(log, `${JSON.stringify({ text })}\n`);
    } catch {
      /* a test seam only */
    }
  }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: text, body: 'Mayobe Bros Admin' });
  liveNotices.add(n);
  const done = () => void liveNotices.delete(n);
  n.on('close', done);
  n.on('failed', done);
  n.on('click', () => {
    done();
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    emitTo(COMMENT_EVENTS.open);
  });
  n.show();
}

/** The operating system's notice of NECTA Results: one line that names the exam (nectaWatch.ts noticeOf). Pressing it opens the screen. */
function showNectaNotice(text: string): void {
  const log = app.isPackaged ? undefined : process.env.MB_NOTIFY_LOG;
  if (log) {
    try {
      appendFileSync(log, `${JSON.stringify({ text })}\n`);
    } catch {
      /* a test seam only */
    }
  }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: text, body: 'Mayobe Bros Admin' });
  liveNotices.add(n);
  const done = () => void liveNotices.delete(n);
  n.on('close', done);
  n.on('failed', done);
  n.on('click', () => {
    done();
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    emitTo(NECTA_EVENTS.open);
  });
  n.show();
}

/** The operating system's notice for new subscribers: how many, the website and the total (subscriberWatch.ts noticeText),
 * never an address. Pressing it opens the Subscribers screen. MB_NOTIFY_LOG records it for the tests, as above. */
function showSubscriberNotice(arrived: number, total: number, site: string): void {
  const text = noticeText(arrived, total, site);
  const log = app.isPackaged ? undefined : process.env.MB_NOTIFY_LOG;
  if (log) {
    try {
      appendFileSync(log, `${JSON.stringify({ text: text.title, body: text.body })}\n`);
    } catch {
      /* a test seam only */
    }
  }
  if (!Notification.isSupported()) return;
  const n = new Notification({ title: text.title, body: text.body });
  liveNotices.add(n);
  const done = () => void liveNotices.delete(n);
  n.on('close', done);
  n.on('failed', done);
  n.on('click', () => {
    done();
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.show();
      win.focus();
    }
    emitTo(SUBSCRIBER_EVENTS.open);
  });
  n.show();
}

/** The one "already open" notice on screen: a new one replaces it, and it goes away when a window gets the focus. */
let alreadyOpenNotice: Notification | null = null;

/** The notice of a second launch whose window the desktop did not bring forward (secondLaunch.ts). Pressing it asks again: a press
 * is the person's own act, which the desktop accepts. MB_NOTIFY_LOG (a development build only) records it for the tests. */
function showAlreadyOpenNotice(text: { title: string; body: string }, onPress: () => void): void {
  const log = app.isPackaged ? undefined : process.env.MB_NOTIFY_LOG;
  if (log) {
    try {
      appendFileSync(log, `${JSON.stringify({ text: text.title, kind: 'already_open' })}\n`);
    } catch {
      /* a test seam only */
    }
  }
  if (!Notification.isSupported()) return;
  alreadyOpenNotice?.close();
  const n = new Notification({ title: text.title, body: text.body });
  alreadyOpenNotice = n;
  liveNotices.add(n);
  const done = () => {
    liveNotices.delete(n);
    if (alreadyOpenNotice === n) alreadyOpenNotice = null;
  };
  n.on('close', done);
  n.on('failed', done);
  n.on('click', () => {
    done();
    onPress();
  });
  n.show();
}

/** True once start() has made the first window (a second launch before that must not make another). */
let started = false;

/** Gives up a sign-in waiting for its codes (set once the api exists). */
let cancelSignIn: () => void = () => {};

/** Where the window's size and place are kept between runs. */
const boundsFile = () => join(app.getPath('userData'), 'window.json');
/** Light / Dark / System for the first paint (the renderer tells main through setThemePref). */
const themeFile = () => join(app.getPath('userData'), 'theme.json');
/** The website chosen last on this computer ({ "site": id }); only a hint, the server's list decides (api.site.load). */
const siteFile = () => join(app.getPath('userData'), 'site.json');
/** The CURRENT choice (the one source of truth): the file's at launch, then every setThemePref. The preload asks for
 * it on every load of the page, so a reload starts from the latest choice. Null until main has one. */
let themeNow: ThemePref | null = null;

// ---- when something goes wrong (problems.ts, shared/problems.ts): a plain dialog saying what happened and what to do ----
const problemsLog = () => join(app.getPath('userData'), 'logs', 'problems.log');
const safeGraphicsFile = () => join(app.getPath('userData'), 'safe-graphics');
/** After a graphics fault the same version starts without hardware acceleration (a new version tries the normal way again). */
if (safeGraphicsOn(safeGraphicsFile(), __APP_VERSION__)) app.disableHardwareAcceleration();

function relaunchNow(): void {
  // an AppImage must be started again through its own file (process.execPath is a temporary mount)
  const appImage = process.env.APPIMAGE;
  app.relaunch(appImage ? { execPath: appImage, args: process.argv.slice(1) } : undefined);
  app.exit(0);
}

const reporter = createReporter({
  show: async (o) => {
    if (!app.isReady()) {
      // before the app is ready only the plain error box exists
      dialog.showErrorBox(o.message, o.detail);
      return Math.max(0, o.buttons.findIndex((b) => b === 'Quit'));
    }
    const r = await dialog.showMessageBox({ type: 'error', title: o.title, message: o.message, detail: o.detail, buttons: o.buttons, defaultId: o.defaultId, cancelId: o.buttons.length - 1, noLink: true });
    return r.response;
  },
  log: (line) => logLine(problemsLog(), line),
  copy: (text) => clipboard.writeText(text),
  reload: () => {
    const [w] = BrowserWindow.getAllWindows();
    if (w && !w.isDestroyed()) w.webContents.reload();
    else createWindow();
  },
  restart: relaunchNow,
  quit: () => app.quit(),
  openReleases: () => void shell.openExternal(RELEASES_URL),
  now: () => Date.now(),
  version: __APP_VERSION__,
  platform: process.platform,
  home: process.env.HOME || process.env.USERPROFILE,
});

process.on('uncaughtException', (e) => {
  void reporter.report('unexpected', String((e as Error)?.stack ?? e));
});
process.on('unhandledRejection', (e) => {
  // logged only: a refused request is not a reason to stop the person's work
  logLine(problemsLog(), `${new Date().toISOString()} unhandled_rejection ${redact(String((e as Error)?.message ?? e), process.env.HOME || process.env.USERPROFILE)}`);
});
app.on('child-process-gone', (_e, details) => {
  if (details.type === 'GPU' && details.reason !== 'clean-exit') {
    markSafeGraphics(safeGraphicsFile(), __APP_VERSION__);
    void reporter.report('graphics_failed', `gpu process gone: ${details.reason}`);
  }
});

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
  // on screen once it is painted, and also when that signal never comes (window.ts: with safe graphics it did not)
  revealWhenReady(win, {
    onReveal: () => {
      if (b?.maximized) win.maximize();
    },
  });
  win.on('close', () => writeBounds(boundsFile(), { ...win.getNormalBounds(), maximized: win.isMaximized() }));
  cancelSignInWith(win, () => cancelSignIn());
  win.webContents.on('render-process-gone', (_e, details) => void reporter.windowGone(details.reason));
  win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, _url, isMainFrame) => {
    // -3 is a load that was stopped on purpose (a reload); anything else on the main page means the app's own files are not there
    if (isMainFrame && errorCode !== -3) void reporter.report('app_files_damaged', `did-fail-load ${errorCode} ${errorDescription}`);
  });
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
  // Linux with no secure password store: the app works but cannot stay signed in. Said once, in an installed app only.
  if (app.isPackaged && process.platform === 'linux' && !vault.canRemember() && firstTime(join(app.getPath('userData'), 'seen-no-keyring'))) {
    void reporter.report('no_keyring', 'safeStorage unavailable or basic_text');
  }
  siteHosts = () => api.site.current().sites.map((s) => new URL(s.origin).hostname);
  // set once the AI job runner exists: a lock or the end of a session drops the job and whatever it had written
  let stopAi: () => void = () => {};
  const api = createApi({
    baseUrl: cmsBaseUrl(__CMS_URL__, app.isPackaged, process.env.CMS_URL),
    fetch: (url, init) => net.fetch(url, init),
    vault,
    // every event the API raises ends or locks a session: a secret still waiting on the clipboard goes with it
    emit: (event) => {
      clipboardGuard.flush();
      emit(event);
      stopAi();
    },
    device: deviceName(hostname()),
    deviceId: deviceIdStore(join(app.getPath('userData'), 'device.json')),
  });
  await api.restore();
  // comments from the website: counts for the bell and the dock, and one notice when something new arrives (commentWatch.ts)
  const cursorFile = join(app.getPath('userData'), 'comments-cursor.json');
  const watch = createCommentWatch({
    // the watcher says which turn each question is for, and belongs to the website being worked on (never two mixed)
    call: (name, params, turn) => api.call(name, params, undefined, turn),
    state: () => api.state(),
    site: () => api.site.watching(),
    notify: showCommentNotice,
    onChange: (c) => {
      try {
        app.setBadgeCount(c.state === 'ok' ? c.pending + c.needsReply : 0); // dock or launcher count where the system has one
      } catch {
        /* no badge on this system */
      }
      emitTo(COMMENT_EVENTS.changed);
    },
    readCursors: () => readCursors(cursorFile),
    writeCursors: (m) => writeCursors(cursorFile, m),
    pollMs: pollEvery(process.env.MB_COMMENT_POLL_MS, app.isPackaged),
    tickMs: Math.min(5000, pollEvery(process.env.MB_COMMENT_POLL_MS, app.isPackaged)),
  });
  app.on('before-quit', () => watch.stop());
  // new subscribers of the website being worked on (the owner only): numbers for the page, and one notice when somebody arrives
  const marksFile = join(app.getPath('userData'), 'subscribers-mark.json');
  const subWatch = createSubscriberWatch({
    call: (name, params, turn) => api.call(name, params, undefined, turn),
    state: () => api.state(),
    site: () => api.site.watchingSubscribers(),
    notify: showSubscriberNotice,
    onChange: () => emitTo(SUBSCRIBER_EVENTS.changed),
    readMarks: () => readMarks(marksFile),
    writeMarks: (m) => writeMarks(marksFile, m),
    pollMs: pollEvery(process.env.MB_COMMENT_POLL_MS, app.isPackaged),
    tickMs: Math.min(5000, pollEvery(process.env.MB_COMMENT_POLL_MS, app.isPackaged)),
  });
  app.on('before-quit', () => subWatch.stop());
  // NECTA Results (the owner, mayobebros.com): a notice when results are found, a preview is ready, a run stopped or an exam is live
  const nectaFile = join(app.getPath('userData'), 'necta-told.json');
  const nectaWatch = createNectaWatch({
    call: (name, params, turn) => api.call(name, params, undefined, turn),
    state: () => api.state(),
    site: () => api.site.watchingNecta(),
    notify: showNectaNotice,
    readSeen: () => readSeen(nectaFile),
    writeSeen: (m) => writeSeen(nectaFile, m),
    pollMs: nectaPollEvery(process.env.MB_NECTA_POLL_MS, app.isPackaged),
    tickMs: Math.min(5000, nectaPollEvery(process.env.MB_NECTA_POLL_MS, app.isPackaged)),
  });
  app.on('before-quit', () => nectaWatch.stop());
  // App updates (updater.ts): idle = not locked and no save or publish from the window in flight
  let inflight = 0;
  const tracked = {
    ...api,
    call: async (name: Parameters<typeof api.call>[0], params?: unknown, body?: unknown, turn?: number) => {
      const writes = isRouteName(name) && ROUTES[name].method !== 'GET';
      if (name === 'auth.logout') stopAi(); // signing out by hand raises no event: the job ends here
      if (writes) inflight += 1;
      try {
        const r = await api.call(name, params, body, turn);
        // what the person sees on the NECTA Results screen needs no notice (behind another window it does)
        if (r.ok && typeof name === 'string' && name.startsWith('necta.')) nectaWatch.saw(r.data, BrowserWindow.getFocusedWindow() !== null);
        return r;
      } finally {
        if (writes) inflight -= 1;
      }
    },
  };
  const feedUrl = updateFeedFrom(process.env.MB_UPDATE_FEED_URL, app.isPackaged);
  const updater = createUpdater({
    support: supportFor({ packaged: app.isPackaged, platform: process.platform, appImage: process.env.APPIMAGE, feedUrl }),
    current: __APP_VERSION__, // package.json's version (an unpackaged run's app.getVersion() is Electron's)
    driver: () =>
      createElectronDriver({
        owner: 'Matt763',
        repo: 'Mayobe-Bros-Web',
        ...(feedUrl ? { current: __APP_VERSION__ } : {}),
        ...(feedUrl ? { feed: { url: feedUrl, configDir: app.getPath('userData') } } : {}),
        ...(feedUrl && process.env.MB_UPDATE_INSTALL_LOG ? { installLog: process.env.MB_UPDATE_INSTALL_LOG } : {}),
      }),
    idle: () => !api.isLocked() && inflight === 0 && !ai.busy(),
    emit: () => emitTo(UPDATE_EVENTS.changed),
    fetch: createSigFetch(net as unknown as NetLike), // the signature's request: net.fetch throws on a manual redirect (sigFetch.ts)
    publicKey: feedUrl ? UPDATE_TEST_PUBLIC_KEY : UPDATE_PUBLIC_KEY,
    ...(feedUrl ? { allowInsecureLoopback: true } : {}),
    ...(feedUrl && process.env.MB_UPDATE_FIRST_CHECK_MS && /^\d{1,6}$/.test(process.env.MB_UPDATE_FIRST_CHECK_MS) ? { firstCheckMs: Number(process.env.MB_UPDATE_FIRST_CHECK_MS) } : {}),
  });
  app.on('before-quit', () => updater.stop());
  // The editor's AI tools (ai.ts): one job, read here, bound to the website turn it was started on. Nothing is written to disk.
  const ai = createAi({
    stream: (name, body, turn, signal) => api.stream(name, body, turn, signal),
    writers: async (turn) => {
      const r = await api.call('ai.get', {}, undefined, turn);
      const list = r.ok ? (r.data as { text?: { providers?: unknown } } | null)?.text?.providers : null;
      return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
    },
    turn: () => api.site.current().turn,
    emit: () => emitTo(AI_EVENTS.changed),
  });
  stopAi = () => ai.stop();
  app.on('before-quit', () => ai.stop());
  const video = createVideo({ resourcesPath: process.resourcesPath });
  // a lock or a sign-out forgets the picked file and anything made
  app.on('before-quit', () => void video.discard());
  registerIpc({
    ipcMain,
    api: tracked,
    update: (op) => (op === 'state' ? updater.state() : op === 'check' ? updater.check() : op === 'download' ? updater.download() : op === 'install' ? updater.install() : updater.later()),
    pickPhoto: (event) => pickPhotoFile(dialog, windowOf(event)),
    saveText: (event, name, text) => saveTextFile(dialog, windowOf(event), name, text),
    copyText: (text, secret) => clipboardGuard.copy(text, secret),
    shareLink: createShareLink({ openExternal: (url) => shell.openExternal(url), origins: shareOrigins(cmsBaseUrl(__CMS_URL__, app.isPackaged, process.env.CMS_URL)) }),
    openPreview: createOpenPreview({ openExternal: (url) => shell.openExternal(url), packaged: app.isPackaged }),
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
    site: async (op, id) => {
      const next = op === 'current' ? api.site.current() : op === 'load' ? await api.site.load(readSiteChoice(siteFile())) : api.site.choose(id);
      if (op === 'choose') writeSiteChoice(siteFile(), next.site);
      // another website: its comment counts replace the ones shown (they go to nothing first), asked now and not a minute later
      if (op !== 'current') {
        ai.siteChanged(); // an answer on its way for the website before is dropped
        void watch.refresh().catch(() => {});
        void subWatch.refresh().catch(() => {});
      }
      return next;
    },
    commentCounts: (refresh) => (refresh ? watch.refresh() : Promise.resolve(watch.counts())),
    subscriberCounts: (op) => (op === 'refresh' ? subWatch.refresh() : Promise.resolve(op === 'seen' ? subWatch.seen() : subWatch.counts())),
    ai: (op, arg, turn) =>
      op === 'start' && arg ? ai.start(arg, turn) : op === 'cancel' ? ai.cancel(turn) : op === 'take' ? ai.take(turn) : op === 'clear' ? ai.clear(turn) : ai.status(turn),
    video: async (event, op, arg) => {
      if (op === 'tools') return video.tools();
      if (op === 'pick') {
        // the only way a path reaches video.ts: the system file dialog
        const options = { title: 'Choose a video', properties: ['openFile' as const], filters: [{ name: 'Video', extensions: ['mp4', 'm4v', 'mov', 'webm', 'mkv', 'avi'] }] };
        const win = windowOf(event);
        const show = dialog.showOpenDialog as (...a: unknown[]) => Promise<{ canceled: boolean; filePaths: string[] }>;
        const res = await (win ? show(win, options) : show(options));
        if (res.canceled || res.filePaths.length !== 1) return null;
        return video.setPicked(res.filePaths[0]);
      }
      if (op === 'start' && arg) return video.start(arg);
      if (op === 'status') return video.status();
      if (op === 'take') return video.take();
      if (op === 'cancel') return video.cancel();
      if (op === 'discard') return video.discard();
      return null;
    },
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
      stopAi();
      if (api.lock()) emit(EVENTS.locked);
    },
  });
  createWindow();
  started = true;
  watch.start();
  subWatch.start();
  nectaWatch.start();
  updater.start(); // the first check comes 30 seconds from now
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // The app was started again while this copy is open. The menu entry must never look dead: a window that is not on screen
  // (never shown, hidden, minimised) is put on it and asked to the front, a copy with no window opens one, and when the desktop
  // does not bring the window forward the "already open" notice says so (secondLaunch.ts).
  const secondLaunch = createSecondLaunch({
    windows: () => BrowserWindow.getAllWindows(),
    started: () => started,
    createWindow,
    notice: showAlreadyOpenNotice,
    setTimeout: (fn, ms) => setTimeout(fn, ms),
  });
  app.on('second-instance', () => void secondLaunch.onSecondLaunch());
  app.on('browser-window-focus', () => alreadyOpenNotice?.close());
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
