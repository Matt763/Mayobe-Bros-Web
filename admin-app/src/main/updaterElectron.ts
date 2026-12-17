// electron-updater behind the UpdateDriver interface (updater.ts). Loaded only on an install that can update itself, so a .deb or a
// development run never touches the library. This file is the one place that knows electron-updater's shape.
import { basename, join } from 'node:path';
import { rm, writeFile } from 'node:fs/promises';
import type { FoundUpdate, UpdateDriver } from './updater';
import { githubReleaseBase } from './updater';

type Info = { version?: unknown; releaseNotes?: unknown; tag?: unknown };
type Updater = {
  autoDownload: boolean;
  autoInstallOnAppQuit: boolean;
  allowDowngrade: boolean;
  allowPrerelease: boolean;
  disableDifferentialDownload: boolean;
  forceDevUpdateConfig: boolean;
  updateConfigPath: string | null;
  logger: unknown;
  checkForUpdates(): Promise<{ isUpdateAvailable?: boolean; updateInfo: Info } | null>;
  downloadUpdate(): Promise<string[]>;
  quitAndInstall(isSilent?: boolean, isForceRunAfter?: boolean): void;
  on(event: 'download-progress', cb: (p: { percent?: number }) => void): unknown;
  removeAllListeners(event: string): unknown;
  addQuitHandler?: () => void;
  downloadedUpdateHelper?: { clear?: () => Promise<void> } | null;
};

export type DriverOptions = {
  /** Where releases live; the tag in latest.yml is added to it. */
  owner: string;
  repo: string;
  /** Unpackaged test run only: a generic feed (MB_UPDATE_FEED_URL) and a folder for its throw-away update config. */
  feed?: { url: string; configDir: string };
  /** Unpackaged test run only: do not start the installer; write one line to this file instead. */
  installLog?: string;
  /** Unpackaged test run only: the version to compare with (an unpackaged app.getVersion() is Electron's). */
  current?: string;
};

export async function createElectronDriver(opts: DriverOptions): Promise<UpdateDriver> {
  const mod = (await import('electron-updater')) as unknown as { default?: { autoUpdater: Updater }; autoUpdater?: Updater };
  const au: Updater = (mod.default ?? mod).autoUpdater as Updater;
  // The settings the design requires. (Setting `channel` is left alone on purpose: its setter also turns downgrades on, and the
  // default channel is already "latest".)
  au.autoDownload = false;
  au.autoInstallOnAppQuit = false;
  au.allowDowngrade = false;
  au.allowPrerelease = false;
  au.logger = { info() {}, warn() {}, debug() {}, error: (m: unknown) => console.error(String(m).slice(0, 300)) };
  if (opts.feed) {
    // a test run: the feed is a local server; the update config is a file made here (electron-updater reads it for its cache name)
    const config = join(opts.feed.configDir, 'dev-app-update.yml');
    await writeFile(config, `provider: generic\nurl: ${JSON.stringify(opts.feed.url)}\nupdaterCacheDirName: mayobe-admin-updater-test\n`, 'utf8');
    au.updateConfigPath = config;
    au.forceDevUpdateConfig = true;
    au.disableDifferentialDownload = true;
    if (opts.current) {
      const cv = (au as unknown as { currentVersion: { constructor: new (v: string) => unknown } }).currentVersion;
      (au as unknown as { currentVersion: unknown }).currentVersion = new cv.constructor(opts.current);
    }
  }
  let latest: FoundUpdate | null = null;
  let percent: ((n: number) => void) | null = null;
  au.removeAllListeners('download-progress');
  au.on('download-progress', (p) => percent?.(typeof p.percent === 'number' ? p.percent : 0));

  return {
    async check() {
      const r = await au.checkForUpdates();
      if (!r || r.isUpdateAvailable !== true) {
        latest = null;
        return null;
      }
      const info = r.updateInfo;
      const tag = typeof info.tag === 'string' ? info.tag : '';
      const releaseBase = opts.feed ? `${opts.feed.url.replace(/\/*$/, '/')}` : githubReleaseBase(opts.owner, opts.repo, tag);
      latest = { version: String(info.version ?? ''), notes: info.releaseNotes, releaseBase };
      return latest;
    },
    async download(onPercent) {
      percent = onPercent;
      try {
        const files = await au.downloadUpdate();
        const path = files[0];
        if (typeof path !== 'string' || !path) throw new Error('no file');
        return { file: path, fileName: basename(path) };
      } finally {
        percent = null;
      }
    },
    installOnQuit(on) {
      au.autoInstallOnAppQuit = on;
      // the library adds its quit handler only when the download finishes with this switch on: add it now
      if (on && !opts.installLog && typeof au.addQuitHandler === 'function') au.addQuitHandler(); // (a test run never installs on quit)
    },
    quitAndInstall() {
      if (opts.installLog) {
        // tests: say that it was asked, and do not install
        void writeFile(opts.installLog, `${JSON.stringify({ quitAndInstall: true })}\n`, { flag: 'a' });
        return;
      }
      au.quitAndInstall(true, true);
    },
    async discard(file) {
      try {
        await au.downloadedUpdateHelper?.clear?.();
      } catch {
        /* the cache helper is best effort */
      }
      await rm(file, { force: true });
    },
  };
}
