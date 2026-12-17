// Smoke test of the PACKAGED app (run with e2e/packaged.config.ts and E2E_EXECUTABLE): the window opens, the owner signs
// in, a new post is saved as a draft, nothing is printed to the console as an error, a second launch hands over to the
// first (single instance), and the app quits cleanly. Pictures go to E2E_SHOTS.
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';

const PW = 'lantern-orchid-basalt-47'; // made up
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;

test('packaged: splash ends, sign in, a draft saves, no console errors, single instance, clean quit', async () => {
  test.setTimeout(240_000);
  const server = await startDevServer(join(process.env.E2E_DIR!, 'cms-packaged'));
  const outbox = outboxOf(server.dataDir);
  const owner = await setupOwner(server, { password: PW, name: 'Packaged Owner', bio: BIO });
  const dir = userDir();
  const app = await launch(dir, server.url, { splash: true });
  const errors: string[] = [];
  let exitCode: number | null = -1;
  try {
    const win = await app.firstWindow();
    win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    win.on('pageerror', (e) => errors.push(String(e)));
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
    await expect(win.locator('html')).toHaveAttribute('data-splash', 'done', { timeout: 15_000 });
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await win.screenshot({ path: join(SHOTS, 'packaged-signin.png') });
    }
    await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
    await win.getByRole('button', { name: 'New post' }).click();
    await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
    await win.getByLabel('Title', { exact: true }).fill('Packaged smoke draft');
    await win.getByRole('textbox', { name: 'Text', exact: true }).click();
    await win.keyboard.type('## First part\n\nA short body.');
    await expect(win.getByTestId('save-state')).toHaveText(/Saved/i, { timeout: 20_000 });
    if (SHOTS) await win.screenshot({ path: join(SHOTS, 'packaged-editor.png') });
    // a second launch with the same profile hands over to this one and exits by itself
    const exe = process.env.E2E_EXECUTABLE!;
    const second = spawn(exe, ['--no-sandbox', `--user-data-dir=${dir}`], { stdio: 'ignore' });
    const code = await new Promise<number | null>((r) => {
      const t = setTimeout(() => {
        second.kill();
        r(-999);
      }, 15_000);
      second.once('exit', (c) => {
        clearTimeout(t);
        r(c);
      });
    });
    expect(code).not.toBe(-999);
    expect(app.windows().length).toBe(1);
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    const child = app.process();
    const closed = new Promise<number | null>((r) => child.once('exit', (c) => r(c)));
    await app.close().catch(() => {});
    exitCode = await closed;
    await server.stop();
  }
  expect(exitCode, 'the app quits cleanly').toBe(0);
});
