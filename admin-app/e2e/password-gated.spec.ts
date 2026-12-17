// Review round 1 (2026-12-14), in the real app against the dev server:
//   - the gated "Create password" button is aria-disabled and FOCUSABLE (not `disabled`); Enter in a field and a click on it, while
//     a rule is unmet, send NOTHING (the server's request log shows no accept call), move focus to the field that needs attention
//     and say one sentence of what is missing in a polite live region;
//   - a mismatch is said once ("Passwords do not match.") and the confirm field gets the focus;
//   - a wrong temporary password costs nothing already typed: back on "Check your email" with the generic sentence, the temporary
//     password corrected, Continue, and the new password and its copy are still there.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, tempMails } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const STRONG = 'Harbour-Lamp-Quiet-471';
const ACCEPT = 'POST /v1/temp-password/accept';
let server: DevServer;
let app: ElectronApplication;
let win: Page;

const accepts = async (): Promise<number> => {
  const r = await fetch(`${server.url}/__dev/requests`);
  const j = (await r.json()) as Record<string, number>;
  return j[ACCEPT] ?? 0;
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-gated'), {}, ['--first-run']);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await win.getByLabel('Username').fill('dev.owner');
  await win.getByLabel('Password', { exact: true }).fill('24681357');
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
  // a WRONG temporary password first: it is only checked when the new password is sent
  await win.getByLabel('Temporary password', { exact: true }).fill('Wrong-Temp-Pass-1');
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
});
test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

const pw = () => win.getByLabel('New password', { exact: true });
const again = () => win.getByLabel('New password again');
const create = () => win.getByRole('button', { name: 'Create password', exact: true });
const say = () => win.getByTestId('gated-say');

test('gated: aria-disabled, focusable, never `disabled`; Enter and a click send nothing and say what is missing', async () => {
  await expect(create()).toHaveAttribute('aria-disabled', 'true');
  expect(await create().evaluate((b) => (b as HTMLButtonElement).disabled)).toBe(false);
  await create().focus();
  await expect(create()).toBeFocused(); // reachable by keyboard
  const before = await accepts();
  await pw().fill('abc');
  await pw().press('Enter');
  await expect(pw()).toBeFocused();
  await expect(say()).toContainText('Add 2 uppercase letters', { timeout: 3_000 });
  await create().click({ force: true });
  await expect(pw()).toBeFocused();
  expect(await accepts()).toBe(before);
});

test('a mismatch is said once and the confirm field gets the focus', async () => {
  const before = await accepts();
  await pw().fill(STRONG);
  await again().fill(STRONG + 'x');
  await create().click({ force: true });
  await expect(again()).toBeFocused();
  await expect(win.locator('.field-error', { hasText: 'Passwords do not match.' })).toHaveCount(1); // the visible message; the live region stays silent
  await expect(say()).toHaveText('');
  expect(await accepts()).toBe(before);
});

test('a wrong temporary password keeps the new password; the right one then finishes', async () => {
  await again().fill(STRONG);
  await expect(create()).toHaveAttribute('data-gated', 'on');
  await create().click();
  await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText('Temporary password is incorrect or has expired. If you are sure it is right, wait 5 minutes and try again.')).toBeVisible();
  // the temporary password field still holds what was typed; correct it
  await expect(win.getByLabel('Temporary password', { exact: true })).toHaveValue('Wrong-Temp-Pass-1');
  await win.getByLabel('Temporary password', { exact: true }).fill(tempMails(OWNER_EMAIL, outboxOf(server.dataDir))[0]);
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
  await expect(pw()).toHaveValue(STRONG);
  await expect(again()).toHaveValue(STRONG);
  await create().click();
  await expect(win.getByText('Password created. Sign in with your new password.')).toBeVisible({ timeout: 30_000 });
});
