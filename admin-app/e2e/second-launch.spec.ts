// A second launch of the app while a copy is open (main/secondLaunch.ts, main/window.ts revealWhenReady). Real Electron, two real
// processes with the same profile. Found 2026-12-23 (Ubuntu 26.04, GNOME 50, Wayland): a copy whose window was never shown kept
// answering every later click from the menu, each of which ended quietly with status 0, so the app "did not open at all".
//   - the second launch ends by itself and the first copy puts its window on screen, also one that was hidden or never shown
//   - when the desktop does not bring the window forward, the first copy shows the "already open" notice
//   - Wayland: the permission the launcher gave the second launch (XDG_ACTIVATION_TOKEN) is what the first copy asks with
//   - safe graphics (the state that produced the invisible window): the window still appears and draws
//   - a first copy that has stopped answering is closed and the second launch becomes the app
import { test, expect, type ElectronApplication } from '@playwright/test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { launch, plainStart, userDir } from './support/app';
import { ALREADY_OPEN } from '../src/main/secondLaunch';

const VERSION: string = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version;
const wayland = process.platform === 'linux' && process.env.XDG_SESSION_TYPE === 'wayland' && !!process.env.WAYLAND_DISPLAY;

type WinState = { count: number; visible: boolean; minimized: boolean; focused: boolean } | null;
const windowState = (app: ElectronApplication): Promise<WinState> =>
  app.evaluate(({ BrowserWindow }) => {
    const all = BrowserWindow.getAllWindows().filter((w) => !w.isDestroyed());
    const [w] = all;
    return w ? { count: all.length, visible: w.isVisible(), minimized: w.isMinimized(), focused: w.isFocused() } : null;
  });

/** Starts the app a second time with the same profile, the way a click in the menu does, and waits for it to end. */
function secondLaunch(dir: string, env: Record<string, string> = {}): Promise<{ code: number | null; ms: number }> {
  const { file, args } = plainStart(dir);
  const t0 = Date.now();
  const child = spawn(file, args, { stdio: 'ignore', env: { ...(process.env as Record<string, string>), MB_SPLASH: 'off', ...env } });
  return new Promise((resolve) => {
    const giveUp = setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: -999, ms: Date.now() - t0 });
    }, 40_000);
    child.once('exit', (code) => {
      clearTimeout(giveUp);
      resolve({ code, ms: Date.now() - t0 });
    });
  });
}

async function opened(app: ElectronApplication) {
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await windowState(app))?.visible, { timeout: 20_000 }).toBe(true);
  return win;
}

const notices = (file: string): { text: string; kind?: string }[] =>
  existsSync(file)
    ? readFileSync(file, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
    : [];

test('a second launch ends by itself and puts a window that is not on screen back on it', async () => {
  const dir = userDir();
  const app = await launch(dir);
  try {
    await opened(app);
    // the window is there but not on screen (as one that was never shown)
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide());
    await expect.poll(async () => (await windowState(app))?.visible).toBe(false);

    const second = await secondLaunch(dir);
    expect(second.code, 'the second launch ends by itself').toBe(0);
    await expect.poll(async () => (await windowState(app))?.visible, { timeout: 10_000 }).toBe(true);
    expect((await windowState(app))?.count, 'still one window').toBe(1);

    // and again while it is on screen: nothing breaks, still one window
    const third = await secondLaunch(dir);
    expect(third.code).toBe(0);
    expect(await windowState(app)).toMatchObject({ count: 1, visible: true });
  } finally {
    await app.close();
  }
});

test('a second launch opens a window when the running app has none', async () => {
  const dir = userDir();
  const app = await launch(dir);
  try {
    await opened(app);
    // the window goes away but the app keeps running (as after a crashed screen); the listener that would quit is taken off
    await app.evaluate(({ app: a, BrowserWindow }) => {
      a.removeAllListeners('window-all-closed');
      a.on('window-all-closed', () => {});
      BrowserWindow.getAllWindows()[0].destroy();
    });
    await expect.poll(async () => await windowState(app)).toBe(null);
    expect((await secondLaunch(dir)).code).toBe(0);
    await expect.poll(async () => (await windowState(app))?.visible, { timeout: 20_000 }).toBe(true);
    expect((await windowState(app))?.count).toBe(1);
  } finally {
    await app.close();
  }
});

test('the "already open" notice is shown when the desktop does not bring the window forward, and not when it does', async () => {
  const dir = userDir();
  const log = join(mkdtempSync(join(process.env.E2E_DIR || tmpdir(), 'notices-')), 'notify.log');
  const app = await launch(dir, undefined, { env: { MB_NOTIFY_LOG: log } });
  try {
    await opened(app);
    // the desktop refuses (what GNOME on Wayland does for a launch that brings no permission): the window never reports focus
    await app.evaluate(({ BrowserWindow }) => {
      const [w] = BrowserWindow.getAllWindows();
      (w as unknown as { isFocused: () => boolean }).isFocused = () => false;
    });
    expect((await secondLaunch(dir)).code).toBe(0);
    await expect.poll(() => notices(log).filter((n) => n.kind === 'already_open').length, { timeout: 10_000 }).toBe(1);
    expect(notices(log).find((n) => n.kind === 'already_open')?.text).toBe(ALREADY_OPEN.title);

    // the desktop brings it forward: no further notice
    await app.evaluate(({ BrowserWindow }) => {
      const [w] = BrowserWindow.getAllWindows();
      (w as unknown as { isFocused: () => boolean }).isFocused = () => true;
    });
    expect((await secondLaunch(dir)).code).toBe(0);
    await new Promise((r) => setTimeout(r, 4000));
    expect(notices(log).filter((n) => n.kind === 'already_open').length).toBe(1);
  } finally {
    await app.close();
  }
});

test('Wayland: the first copy asks for the front with the permission the launcher gave the second launch', async () => {
  test.skip(!wayland || process.env.E2E_HEADLESS === '1', 'needs a Wayland session and a real window (not E2E_HEADLESS)');
  const dir = userDir();
  // WAYLAND_DEBUG=1 makes the first copy print what it says to the desktop
  const app = await launch(dir, undefined, { env: { WAYLAND_DEBUG: '1' } });
  let said = '';
  const hear = (d: Buffer) => {
    said += d.toString('latin1');
    if (said.length > 4_000_000) said = said.slice(-2_000_000);
  };
  app.process().stderr?.on('data', hear);
  app.process().stdout?.on('data', hear);
  /** The tokens of the requests for the front the first copy has made so far (the trace is coloured when a colour variable is set). */
  const asked = () => [...said.replace(/\x1b\[[0-9;]*m/g, '').matchAll(/xdg_activation_v1#\d+\.activate\("([^"]*)"/g)].map((m) => m[1]);
  try {
    await opened(app);
    const token = `mbtest-${Date.now()}`;
    const second = await secondLaunch(dir, { XDG_ACTIVATION_TOKEN: token, DESKTOP_STARTUP_ID: token });
    expect(second.code).toBe(0);
    await expect.poll(() => asked(), { timeout: 10_000, message: 'the first copy asks the desktop for the front with the token of the second launch' }).toContain(token);
  } finally {
    await app.close();
  }
});

test('safe graphics: the window still appears and draws', async () => {
  // the marker a graphics fault leaves (main/problems.ts): this version then starts without hardware acceleration
  const dir = userDir();
  writeFileSync(join(dir, 'safe-graphics'), `${VERSION}\n`);
  const app = await launch(dir);
  try {
    const win = await app.firstWindow();
    expect(await app.evaluate(({ app: a }) => String((a.getGPUFeatureStatus() as unknown as Record<string, string>).gpu_compositing))).toContain('disabled');
    await expect.poll(async () => (await windowState(app))?.visible, { timeout: 30_000, message: 'the window is put on screen' }).toBe(true);
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 30_000 });
    // frames reach the page once it is on screen
    const frames = await win.evaluate(
      () =>
        new Promise<number>((resolve) => {
          let n = 0;
          const t0 = performance.now();
          const tick = () => {
            n += 1;
            if (n >= 5 || performance.now() - t0 > 8000) resolve(n);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
          setTimeout(() => resolve(n), 9000);
        }),
    );
    expect(frames).toBeGreaterThanOrEqual(5);
  } finally {
    await app.close();
  }
});

test('a second launch takes over from a copy that has stopped answering', async () => {
  test.skip(process.platform === 'win32', 'how Windows ends a copy that does not answer is not measured');
  test.setTimeout(240_000);
  const dir = userDir();
  const first = await launch(dir);
  const firstProc = first.process();
  let second: ElectronApplication | null = null;
  try {
    await opened(first);
    const firstGone = new Promise<void>((r) => firstProc.once('exit', () => r()));
    // the main process stops answering, the way a frozen app does (a loop that never yields)
    await first.evaluate(() => {
      setTimeout(() => {
        const end = Date.now() + 200_000;
        while (Date.now() < end) {
          /* frozen */
        }
      }, 300);
    });
    await new Promise((r) => setTimeout(r, 1500));
    // the launch waits for an answer, closes the copy that gives none, and becomes the app
    second = await launch(dir, undefined, { timeout: 150_000 });
    await firstGone;
    await opened(second);
    expect((await windowState(second))?.count).toBe(1);
  } finally {
    if (second) await second.close().catch(() => {});
    if (firstProc.exitCode === null && firstProc.signalCode === null) firstProc.kill('SIGKILL');
  }
});
