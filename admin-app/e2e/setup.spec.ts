// First login end to end against cms-worker/dev.mjs: accept the owner's invite, phone code, recovery codes, author
// profile, then Posts. Then: the lock keeps an open draft, a wrong password, and signing in with a recovery code.
// The specs run in order (serial, one worker) and depend on each other: the first one accepts the dev server's single
// owner invite and turns on TOTP, and the later ones sign in as that owner with its password and recovery codes.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { totp } from './support/totp';

test.describe.configure({ mode: 'serial' });

const EMAIL = 'owner@dev.local';
const PASSWORD = 'river-lantern-quiet-47';
const PHOTO = fileURLToPath(new URL('../../assets/img/icon-512.png', import.meta.url));
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
let recoveryCodes: string[] = [];

async function noMenu(win: Page) {
  await expect(win.getByRole('navigation')).toHaveCount(0);
  await expect(win.getByRole('heading', { name: 'Posts' })).toHaveCount(0);
}

async function lockFromMain(app: ElectronApplication) {
  await app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit('lock-screen');
  });
}

test('first login: invite, phone code, recovery codes, profile, then Posts', async () => {
  const dir = userDir();
  let app = await launch(dir);
  try {
    let win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await noMenu(win);

    await win.getByRole('button', { name: 'I have an invite' }).click();
    await expect(win.getByRole('heading', { name: 'Accept your invite' })).toBeVisible();
    await win.getByLabel('Email').fill(EMAIL);
    await win.getByLabel('Invite code').fill(process.env.E2E_INVITE!);
    const pw = win.getByLabel('New password', { exact: true });
    const again = win.getByLabel('New password again');

    // the app's own password rules, before anything is sent
    await pw.fill('short');
    await again.fill('short');
    await win.getByRole('button', { name: 'Accept invite' }).click();
    await expect(win.getByText('Password needs at least 12 characters.')).toBeVisible();
    await expect(pw).toBeFocused();
    await pw.fill('password1234');
    await again.fill('password1234');
    await win.getByRole('button', { name: 'Accept invite' }).click();
    await expect(win.getByText('That password is too common.')).toBeVisible();
    await pw.fill('my-owner-account-pass');
    await again.fill('my-owner-account-pass');
    await win.getByRole('button', { name: 'Accept invite' }).click();
    await expect(win.getByText('Password must not contain your email name.')).toBeVisible();
    await pw.fill(PASSWORD);
    await again.fill(PASSWORD + 'x');
    await win.getByRole('button', { name: 'Accept invite' }).click();
    await expect(win.getByText('Passwords do not match.')).toBeVisible();
    // a refused password is never left in the fields
    await expect(pw).toHaveValue('');
    await expect(again).toHaveValue('');
    await pw.fill(PASSWORD);
    await again.fill(PASSWORD);
    await win.getByRole('button', { name: 'Accept invite' }).click();

    // phone code
    await expect(win.getByRole('heading', { name: 'Turn on phone codes' })).toBeVisible({ timeout: 20_000 });
    await noMenu(win);
    await expect(win.getByRole('img', { name: /QR code/ })).toBeVisible();
    const secret = (await win.getByTestId('totp-secret').innerText()).replace(/\s+/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    const code = win.getByLabel('6-digit code');
    await expect(code).toHaveAttribute('inputmode', 'numeric');
    await expect(code).toHaveAttribute('autocomplete', 'one-time-code');
    await code.fill('000000' === totp(secret) ? '111111' : '000000');
    await win.getByRole('button', { name: 'Turn on' }).click();
    await expect(win.getByText('That code is wrong.')).toBeVisible();
    await code.fill(totp(secret));
    await win.getByRole('button', { name: 'Turn on' }).click();

    // recovery codes
    await expect(win.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible();
    await noMenu(win);
    const first = (await win.getByTestId('recovery-codes').locator('li').allInnerTexts()).map((s) => s.trim());
    expect(first).toHaveLength(10);

    // the app closes before "I saved them": the next start (same profile folder) shows NEW codes, still no menu
    await app.close();
    app = await launch(dir);
    win = await app.firstWindow();
    const st = await win.evaluate(() => (window as any).cms.state());
    if (st.signedIn) {
      // a remembered session starts locked
      await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible();
      await win.getByLabel('Password').fill(PASSWORD);
      await win.getByRole('button', { name: 'Unlock' }).click();
    } else {
      // this computer cannot keep the session: sign in again with one of the first codes
      await win.getByLabel('Email').fill(EMAIL);
      await win.getByLabel('Password').fill(PASSWORD);
      await win.getByRole('button', { name: 'Sign in' }).click();
      await win.getByRole('button', { name: 'Use a recovery code' }).click();
      await win.getByLabel('Recovery code').fill(first[0]);
      await win.getByRole('button', { name: 'Sign in' }).click();
    }
    await expect(win.getByRole('heading', { name: 'Save your recovery codes' })).toBeVisible({ timeout: 20_000 });
    await noMenu(win);
    await expect(win.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    recoveryCodes = (await win.getByTestId('recovery-codes').locator('li').allInnerTexts()).map((s) => s.trim());
    expect(recoveryCodes.some((c) => first.includes(c))).toBe(false);
    const cont = win.getByRole('button', { name: 'Continue' });
    await expect(cont).toBeDisabled();
    const file = join(userDir(), 'codes.txt');
    await app.evaluate(({ dialog }, path) => {
      (dialog as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: path });
    }, file);
    await win.getByRole('button', { name: 'Save as text file' }).click();
    await expect(win.getByText('Saved.')).toBeVisible();
    const saved = readFileSync(file, 'utf8');
    for (const c of recoveryCodes) expect(saved).toContain(c);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    await win.getByLabel('I saved them').check();
    await cont.click();

    // profile
    await expect(win.getByRole('heading', { name: 'Your author profile' })).toBeVisible();
    await noMenu(win);
    // the invite's name belongs to an existing site author linked to another email: the server's field error shows
    await win.getByLabel('Name').fill(process.env.E2E_OWNER_NAME!);
    await expect(win.getByLabel('Slug')).toHaveValue('mclean-mbaga');
    await win.getByLabel('Role line').fill('Editor, Mayobe Bros');
    await win.getByLabel('Bio').fill('Too short.');
    await win.getByRole('button', { name: 'Save profile' }).click();
    await expect(win.getByText('Bio needs 150 to 700 characters.')).toBeVisible();
    await expect(win.getByLabel('Bio')).toBeFocused();
    await win.getByLabel('Bio').fill(BIO);
    await expect(win.locator('.author-box .author-name')).toContainText('Editor, Mayobe Bros');
    await win.getByRole('button', { name: 'Save profile' }).click();
    await expect(win.getByText('That name is taken.')).toBeVisible();
    await win.getByLabel('Name').fill('Dev Owner Test');
    await expect(win.getByLabel('Slug')).toHaveValue('dev-owner-test');
    await expect(win.locator('.author-box .author-name')).toContainText('Dev Owner Test');

    await app.evaluate(({ dialog }, path) => {
      (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [path] });
    }, PHOTO);
    await win.getByRole('button', { name: 'Choose photo' }).click();
    await expect(win.locator('.author-box img.ap-photo')).toBeVisible();
    await expect(win.getByText(/^Photo ready: 400 × 400, \d+ KB$/)).toBeVisible();
    await win.getByRole('button', { name: 'Save profile' }).click();
    await expect(win.getByText('Alt text is required.')).toBeVisible();
    await win.getByLabel('Photo alt text').fill('The Mayobe Bros logo mark');
    await win.getByRole('button', { name: 'Save profile' }).click();

    // set up: Posts with the menu
    await expect(win.getByRole('heading', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByRole('navigation', { name: 'Main' })).toBeVisible();

    // the lock is an overlay: the draft is still there after unlocking
    const draft = win.getByLabel('Draft');
    await draft.fill('Half a sentence about exam dates');
    await lockFromMain(app);
    await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible();
    await expect(draft).toHaveCount(1);
    await win.getByLabel('Password').fill('not-the-right-one');
    await win.getByRole('button', { name: 'Unlock' }).click();
    await expect(win.getByText('Password is wrong.')).toBeVisible();
    await win.getByLabel('Password').fill(PASSWORD);
    await win.getByRole('button', { name: 'Unlock' }).click();
    await expect(win.getByRole('heading', { name: 'Locked' })).toHaveCount(0);
    await expect(draft).toHaveValue('Half a sentence about exam dates');
    // focus and the caret come back to where they were
    await expect(draft).toBeFocused();
    expect(await draft.evaluate((t: HTMLTextAreaElement) => t.selectionStart)).toBe('Half a sentence about exam dates'.length);
  } finally {
    await app.close();
  }
});

test('a wrong password says only that email or password is wrong', async () => {
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByLabel('Email').fill(EMAIL);
    await win.getByLabel('Password').fill('river-lantern-quiet-48');
    await win.getByRole('button', { name: 'Sign in' }).click();
    await expect(win.getByText('Email or password is wrong.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByLabel('Password')).toHaveValue('');
    await noMenu(win);
  } finally {
    await app.close();
  }
});

test('signing in asks for the phone code and takes a recovery code', async () => {
  expect(recoveryCodes.length).toBe(10);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByLabel('Email').fill(EMAIL);
    await win.getByLabel('Password').fill(PASSWORD);
    await win.getByRole('button', { name: 'Sign in' }).click();
    await expect(win.getByLabel('Phone code')).toBeVisible({ timeout: 20_000 });
    await win.getByRole('button', { name: 'Use a recovery code' }).click();
    await win.getByLabel('Recovery code').fill(recoveryCodes[0]);
    await win.getByRole('button', { name: 'Sign in' }).click();
    await expect(win.getByRole('heading', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
  }
});
