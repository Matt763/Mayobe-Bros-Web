// Launches the built app against the dev server from global-setup, each time with its own user-data folder (so a
// remembered session never leaks between launches unless a test reuses the folder on purpose).
import { _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

// E2E_EXECUTABLE=<path to an unpacked electron-builder app>: drive the PACKAGED binary instead of out/main/index.js.
const EXEC = process.env.E2E_EXECUTABLE;
export const MAIN = fileURLToPath(new URL('../../out/main/index.js', import.meta.url));
// Only for machines whose chrome-sandbox helper is not setuid root; the app itself never turns the sandbox off.
// E2E_HEADLESS=1: no window on the desktop. Without it a test window takes the keyboard, and what the person at the computer types
// lands in it (seen as refused sign-ins and a username with one letter too many).
// The screen size is given because the headless default is so small that the app folds its side menu away.
const extra = [...(process.env.E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), ...(process.env.E2E_HEADLESS === '1' ? ['--ozone-platform=headless', '--ozone-override-screen-size=1600,1000'] : [])];

/** The command line of a plain second start of the same app with profile `dir` (no Playwright: it hands over and ends). */
export function plainStart(dir: string): { file: string; args: string[] } {
  const file = EXEC ?? (createRequire(import.meta.url)('electron') as unknown as string);
  return { file, args: [...extra, `--user-data-dir=${dir}`, ...(EXEC ? [] : [MAIN])] };
}

export function userDir(): string {
  return mkdtempSync(join(process.env.E2E_DIR || tmpdir(), 'user-'));
}

export type LaunchOptions = {
  /** Play the splash at launch (default false: MB_SPLASH=off, so no test waits for it; e2e/splash.spec.ts plays it). */
  splash?: boolean;
  /** Extra Chromium switches before the app (for example --force-device-scale-factor=2). */
  args?: string[];
  /** Playwright emulates a light computer by default; null leaves prefers-color-scheme to the app (nativeTheme). */
  colorScheme?: null | 'light' | 'dark';
  /** Extra environment variables for the app (for example MB_UPDATE_FEED_URL for the update tests). */
  env?: Record<string, string>;
  /** The post editor's view when it opens (default 'source', see launch()). */
  editorView?: 'live' | 'source';
  /** How long the launch may take (default: Playwright's 30 s). A launch that first waits for a copy that does not answer needs more. */
  timeout?: number;
};

/** `cmsUrl`: another dev server than the run's (default: the one from global-setup). */
export async function launch(dir = userDir(), cmsUrl = process.env.CMS_URL ?? '', opts: LaunchOptions = {}): Promise<ElectronApplication> {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), CMS_URL: cmsUrl, ...(opts.env ?? {}) };
  if (opts.splash) delete env.MB_SPLASH;
  else env.MB_SPLASH = 'off';
  const app = await electron.launch({
    ...(EXEC ? { executablePath: EXEC } : {}),
    args: [...extra, ...(opts.args ?? []), `--user-data-dir=${dir}`, ...(EXEC ? [] : [MAIN])],
    env,
    ...('colorScheme' in opts ? { colorScheme: opts.colorScheme } : {}),
    ...(opts.timeout ? { timeout: opts.timeout } : {}),
  });
  // The post editor opens in Live view by default. Most specs type and read plain Markdown, so they start in Source;
  // e2e/editor-live.spec.ts asks for 'live' and the choice is also what a person's own saved choice does.
  const view = opts.editorView ?? 'source';
  // A test that asks the server "as the page" uses window.e2eCall(name, params, body). The page's own bridge adds the turn of
  // the website being worked on to every call (src/renderer/lib/cms.ts), and main refuses a call for a website's address
  // without it; e2eCall does the same for a test: it reads the turn from main and sends it along.
  const helper = () => {
    const w = window as unknown as { cms?: { call(...a: unknown[]): Promise<unknown>; site: { current(): Promise<{ turn: number }> } }; e2eCall?: unknown };
    w.e2eCall = (name: string, params?: unknown, body?: unknown) => w.cms!.site.current().then((s) => w.cms!.call(name, params, body, s.turn));
  };
  await app.context().addInitScript(helper).catch(() => {});
  void app
    .firstWindow()
    .then(async (w) => {
      await w.waitForLoadState('domcontentloaded');
      await w.addInitScript(helper); // also here: the one above can come too early while the app starts, and a reload would lose the helper
      await w.evaluate(helper);
      await w.evaluate((v) => localStorage.setItem('mb-admin-editor-view', v), view);
    })
    .catch(() => {});
  return app;
}

/** Presses a toolbar tool by its name; a narrow window keeps some tools in the "More tools" menu, so it opens that when the button is not shown. */
export async function pressTool(win: import('@playwright/test').Page, name: string) {
  const bar = win.getByRole('toolbar', { name: 'Formatting' });
  const btn = bar.getByRole('button', { name, exact: true });
  if ((await btn.count()) && (await btn.first().isVisible())) {
    await btn.first().click();
    return;
  }
  await bar.getByRole('button', { name: 'More tools' }).click();
  await win.getByRole('menuitem', { name, exact: true }).click();
}
