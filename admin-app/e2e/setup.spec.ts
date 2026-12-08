// First login end to end against cms-worker/dev.mjs: accept the owner's invite, the emailed code, phone code, recovery
// codes, author profile, then Posts. Then: the lock keeps an open draft, a wrong password, a sign-in that needs both the
// emailed and the phone code (a wrong email code, a new code after the countdown), the email code with a recovery code
// (lost phone), and an invite whose code email cannot be sent (a second dev server whose sends fail).
// The specs run in order (serial, one worker) and depend on each other: the first one accepts the dev server's single
// owner invite and turns on TOTP, and the later ones sign in as that owner with its password, phone and recovery codes.
// Codes are read from the dev server's outbox. The server sends one code a minute per person (a sign-in from a new
// app profile in that minute waits: the app shows the countdown) and 5 an hour. BUDGET: these specs use exactly 5
// (invite, the sign-in after the restart, a sign-in, its new code, the lost-phone sign-in); a 6th would wait an hour.
// Every run starts on a fresh dev server (global-setup: a new mkdtemp folder and dev.mjs --reset), so the budget and
// the lockout (4 counted failures here: wrong unlock, wrong password, wrong email code, reused recovery code; the 5th
// would lock for 15 minutes) start at zero. Add a spec that needs another code or failure only with a second server.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { readFileSync, statSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { totp } from './support/totp';
import { codeMails, nextCode, outboxOf } from './support/mail';
import { startDevServer } from './support/global-setup';

test.describe.configure({ mode: 'serial' });

const EMAIL = 'owner@dev.local';
const PASSWORD = 'river-lantern-quiet-47';
const PHOTO = fileURLToPath(new URL('../../assets/img/icon-512.png', import.meta.url));
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
let recoveryCodes: string[] = [];
let totpSecret = '';
let lastStep = 0; // the server takes each phone code once and never an older one: wait for a new 30 s step
const SHOTS = process.env.E2E_SHOTS; // a folder: light and dark pictures of the code step are saved there

async function freshTotp(): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  if (step <= lastStep) {
    await new Promise((r) => setTimeout(r, (lastStep + 1) * 30_000 - Date.now() + 200));
    step = Math.floor(Date.now() / 30_000);
  }
  lastStep = step;
  return totp(totpSecret, step * 30);
}

async function shoot(win: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(150);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** Email and password, then (after the one-code-a-minute wait, if any) the code step. Answers the emailed code. */
async function passwordThenCode(win: Page): Promise<string> {
  const seen = codeMails(EMAIL).length;
  await win.getByLabel('Email').fill(EMAIL);
  await win.getByLabel('Password').fill(PASSWORD);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Enter your codes' })).toBeVisible({ timeout: 20_000 });
  const resend = win.getByRole('button', { name: 'Send a new code' });
  if ((await win.getByLabel(`Code sent to ${EMAIL}`).count()) === 0) {
    // a code went to this person less than a minute ago: the app waits, then sends one on request
    await expect(win.getByText(/less than a minute ago/)).toBeVisible();
    await expect(resend).toBeDisabled();
    await expect(resend).toBeEnabled({ timeout: 70_000 });
    await resend.click();
    await expect(win.getByLabel(`Code sent to ${EMAIL}`)).toBeVisible();
  }
  return nextCode(EMAIL, seen);
}
async function noMenu(win: Page) {
  await expect(win.getByRole('navigation')).toHaveCount(0);
  await expect(win.getByRole('heading', { name: 'Posts' })).toHaveCount(0);
}

async function lockFromMain(app: ElectronApplication) {
  await app.evaluate(({ powerMonitor }) => {
    powerMonitor.emit('lock-screen');
  });
}

test('first login: invite, emailed code, phone code, recovery codes, profile, then Posts', async () => {
  test.setTimeout(240_000);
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
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('Password needs at least 12 characters.')).toBeVisible();
    await expect(pw).toBeFocused();
    await pw.fill('password1234');
    await again.fill('password1234');
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('That password is too common.')).toBeVisible();
    await pw.fill('my-owner-account-pass');
    await again.fill('my-owner-account-pass');
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('Password must not contain your email name.')).toBeVisible();
    await pw.fill(PASSWORD);
    await again.fill(PASSWORD + 'x');
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('Passwords do not match.')).toBeVisible();
    // a refused password is never left in the fields
    await expect(pw).toHaveValue('');
    await expect(again).toHaveValue('');
    await pw.fill(PASSWORD);
    await again.fill(PASSWORD);
    const seen = codeMails(EMAIL).length;
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();

    // the emailed code
    await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
    await noMenu(win);
    const mailCode = win.getByLabel(`Code sent to ${EMAIL}`);
    await expect(mailCode).toBeFocused();
    await expect(mailCode).toHaveAttribute('autocomplete', 'one-time-code');
    // an invite asks for no phone code
    await expect(win.getByLabel('Code from your phone app')).toHaveCount(0);
    // a new code only after the countdown
    await expect(win.getByRole('button', { name: 'Send a new code' })).toBeDisabled();
    await expect(win.getByRole('button', { name: 'Send a new code' })).toContainText(/\(\d+ s\)/);
    const code = await nextCode(EMAIL, seen);
    // the password set nothing yet
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('Email code is required.')).toBeVisible();
    await expect(mailCode).toBeFocused();
    await shoot(win, '6-invite-code');
    // typed in lower case with a space: upper-cased as typed, the space is ignored
    await mailCode.pressSequentially(`${code.slice(0, 3).toLowerCase()} ${code.slice(3).toLowerCase()}`);
    await expect(mailCode).toHaveValue(`${code.slice(0, 3)} ${code.slice(3)}`);
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    // the device id: made once, mode 0600, never in the renderer
    const deviceFile = join(dir, 'device.json');
    const deviceId = JSON.parse(readFileSync(deviceFile, 'utf8')).id as string;
    expect(deviceId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(deviceFile).mode & 0o777).toBe(0o600);
    await expect(win.getByRole('heading', { name: 'Turn on phone codes' })).toBeVisible({ timeout: 20_000 });
    // main keeps it: not in the page, not in anything the bridge answers
    expect(await win.evaluate(() => document.documentElement.outerHTML)).not.toContain(deviceId);
    expect(await win.evaluate(() => Object.values((window as any).cms).map(String).join('\n'))).not.toContain(deviceId);
    expect(JSON.stringify(await win.evaluate(() => (window as any).cms.state()))).not.toContain(deviceId);
    expect(JSON.stringify(await win.evaluate(() => (window as any).cms.call('me.get')))).not.toContain(deviceId);

    // phone code
    await expect(win.getByRole('heading', { name: 'Turn on phone codes' })).toBeVisible({ timeout: 20_000 });
    await noMenu(win);
    await expect(win.getByRole('img', { name: /QR code/ })).toBeVisible();
    const secret = (await win.getByTestId('totp-secret').innerText()).replace(/\s+/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    totpSecret = secret;
    await expect(win.getByLabel('6-digit code')).toHaveAttribute('inputmode', 'numeric');
    await expect(win.getByLabel('6-digit code')).toHaveAttribute('autocomplete', 'one-time-code');
    const phoneCode = win.getByLabel('6-digit code');
    await phoneCode.fill('000000' === totp(secret) ? '111111' : '000000');
    await win.getByRole('button', { name: 'Turn on' }).click();
    await expect(win.getByText('That code is wrong.')).toBeVisible();
    await phoneCode.fill(await freshTotp());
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
      // this computer cannot keep the session: sign in again with the emailed code and the phone code
      const again = await passwordThenCode(win);
      await win.getByLabel('Code from your phone app').fill(await freshTotp());
      await win.getByLabel(`Code sent to ${EMAIL}`).fill(again);
      await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    }
    // the same profile folder keeps the same device id
    expect(JSON.parse(readFileSync(deviceFile, 'utf8')).id).toBe(deviceId);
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

    // the lock is an overlay: what was typed is still there after unlocking (the Posts search field; the editor's
    // own text is covered by editor.spec)
    const draft = win.getByLabel('Search posts');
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
    expect(await draft.evaluate((t: HTMLInputElement) => t.selectionStart)).toBe('Half a sentence about exam dates'.length);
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
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByText('Email or password is wrong.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByLabel('Password')).toHaveValue('');
    await noMenu(win);
  } finally {
    await app.close();
  }
});

test('signing in needs the emailed code and the phone code; a wrong one, then a new code after the countdown', async () => {
  test.setTimeout(240_000);
  expect(totpSecret).not.toBe('');
  const app = await launch();
  try {
    const win = await app.firstWindow();
    const first = await passwordThenCode(win);
    const phone = win.getByLabel('Code from your phone app');
    const mailCode = win.getByLabel(`Code sent to ${EMAIL}`);
    await expect(phone).toBeFocused();
    await expect(mailCode).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(win.getByText(`A code was sent to ${EMAIL}`)).toBeVisible();
    const resend = win.getByRole('button', { name: 'Send a new code' });
    await expect(resend).toBeDisabled();
    // the countdown is told to screen readers, not every second
    await expect(win.locator('#cs-wait')).toHaveAttribute('aria-live', 'polite');
    await expect(win.locator('#cs-wait')).toHaveText(/^A new code can be sent in \d+ s\.$/);

    // nothing typed: both fields say so, focus goes to the first
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByText('Code is required.', { exact: true })).toBeVisible();
    await expect(win.getByText('Email code is required.')).toBeVisible();
    await expect(phone).toBeFocused();
    await shoot(win, '7-sign-in-codes-errors');

    // a wrong email code (the phone code is not spent: the email code is checked first)
    const wrong = first === '23456' ? '34567' : '23456';
    await phone.fill(await freshTotp());
    await mailCode.fill(wrong);
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByText('Code is wrong.')).toBeVisible({ timeout: 20_000 });
    await expect(phone).toBeFocused();
    await noMenu(win);
    await shoot(win, '8-sign-in-code-wrong');

    // after the countdown a new code can be sent; it replaces the first
    const seen = codeMails(EMAIL).length;
    await expect(resend).toBeEnabled({ timeout: 70_000 });
    await resend.click();
    const second = await nextCode(EMAIL, seen);
    await expect(win.getByText('A new code was sent.')).toBeVisible();
    await expect(resend).toBeDisabled();
    await expect(mailCode).toHaveValue('');
    await phone.fill(await freshTotp());
    // with a dash, as some people copy it
    await mailCode.fill(`${second.slice(0, 3)}-${second.slice(3)}`);
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByRole('heading', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
  }
});

test('a lost phone: the emailed code and a recovery code sign in', async () => {
  test.setTimeout(240_000);
  expect(recoveryCodes.length).toBe(10);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    const code = await passwordThenCode(win);
    await win.getByRole('button', { name: 'Use a recovery code instead of the phone code' }).click();
    await expect(win.getByLabel('Code from your phone app')).toHaveCount(0);
    const rc = win.getByLabel('Recovery code');
    await expect(rc).toBeFocused();
    await rc.fill(recoveryCodes[0]);
    await win.getByLabel(`Code sent to ${EMAIL}`).fill(code.toLowerCase());
    await shoot(win, '9-sign-in-recovery');
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByRole('heading', { name: 'Posts' })).toBeVisible({ timeout: 20_000 });
    // the same recovery code is refused a second time (checked where no code email is needed: a password change)
    const reused = await win.evaluate(
      ([pw, rc]) => (window as any).cms.changePassword(pw, `${pw}-new`, undefined, rc),
      [PASSWORD, recoveryCodes[0]] as const,
    );
    expect(reused).toMatchObject({ ok: false, status: 401 });
    // a refused code does not end the session
    expect(await win.evaluate(() => (window as any).cms.state())).toMatchObject({ signedIn: true });
  } finally {
    await app.close();
  }
});

test('an invite whose code email cannot be sent says to ask the owner', async () => {
  const server = await startDevServer(join(process.env.E2E_DIR!, 'cms-mail-fail'), { MAYOBE_CMS_DEV_MAIL_FAIL: '1' });
  const app = await launch(userDir(), server.url);
  try {
    const win = await app.firstWindow();
    await win.getByRole('button', { name: 'I have an invite' }).click();
    await win.getByLabel('Email').fill(EMAIL);
    await win.getByLabel('Invite code').fill(server.invite);
    await win.getByLabel('New password', { exact: true }).fill(PASSWORD);
    await win.getByLabel('New password again').fill(PASSWORD);
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('The code email could not be sent. Ask the owner to check the email setup.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByRole('heading', { name: 'Accept your invite' })).toBeVisible();
    await expect(win.getByLabel('New password', { exact: true })).toHaveValue('');
    await expect(win.getByLabel('New password', { exact: true })).toBeFocused();
    await noMenu(win);
    expect(codeMails(EMAIL, outboxOf(server.dataDir))).toHaveLength(0);
    await shoot(win, '10-invite-mail-failed');
  } finally {
    await app.close();
    await server.stop();
  }
});
