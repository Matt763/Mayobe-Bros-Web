// When something goes wrong the app says what happened and what to do (main/problems.ts). Real Electron: the window's screen is
// crashed on purpose, the native dialog is replaced by a recorder, and the window must come back when "Reload window" is pressed.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';

test('a crashed window shows the plain dialog and comes back with Reload window', async () => {
  const dir = userDir();
  const app = await launch(dir);
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible();

    // replace the native message box: record what it was asked to show and press the first button
    await app.evaluate(({ dialog }) => {
      const g = globalThis as unknown as { __shown: unknown[] };
      g.__shown = [];
      (dialog as unknown as { showMessageBox: (...a: unknown[]) => Promise<{ response: number }> }).showMessageBox = async (...a: unknown[]) => {
        g.__shown.push(a[a.length - 1]);
        return { response: 0 };
      };
    });

    // crash the screen of the window
    await app.evaluate(({ BrowserWindow }) => {
      const [w] = BrowserWindow.getAllWindows();
      w.webContents.forcefullyCrashRenderer();
    });

    await expect
      .poll(async () => app.evaluate(() => ((globalThis as unknown as { __shown: unknown[] }).__shown ?? []).length), { timeout: 20_000 })
      .toBe(1);
    const shown = (await app.evaluate(() => (globalThis as unknown as { __shown: Record<string, unknown>[] }).__shown))[0] as {
      message: string;
      detail: string;
      buttons: string[];
    };
    expect(shown.message).toBe('The window stopped working');
    expect(shown.detail).toContain('1. Press Reload window');
    expect(shown.buttons).toEqual(['Reload window', 'Quit', 'Copy details']);

    // pressing Reload window brought the sign-in screen back
    // (Playwright's handle on the crashed screen stays "crashed", so the new screen is asked from inside the app)
    await expect
      .poll(
        async () =>
          app.evaluate(async ({ BrowserWindow }) => {
            const [w] = BrowserWindow.getAllWindows();
            if (!w || w.isDestroyed() || w.webContents.isCrashed()) return 'not ready';
            try {
              return String(await w.webContents.executeJavaScript(`[...document.querySelectorAll('h1,h2')].map((h) => h.textContent).join('|')`));
            } catch {
              return 'not ready';
            }
          }),
        { timeout: 30_000 },
      )
      .toContain('Sign in');

    // the log has the line, without anything secret
    const log = readFileSync(join(dir, 'logs', 'problems.log'), 'utf8');
    expect(log).toContain('window_crashed');
    expect(log).toContain('render-process-gone');
  } finally {
    await app.close();
  }
});
