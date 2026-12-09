// First login end to end against cms-worker/dev.mjs: accept the owner's invite, the email OTP, the authenticator,
// backup OTPs, author profile, then Posts. Then: the lock keeps an open draft, a wrong password, a sign-in on a new
// computer (the authenticator OTP, then the email OTP: a wrong one, a new one after the countdown), a lost phone (a
// backup OTP, then the email OTP; Account & Security then sets up a new authenticator), and an invite whose email
// cannot be sent (a second dev server whose sends fail).
// The specs run in order (serial, one worker) and depend on each other: the first one accepts the dev server's single
// owner invite and turns on the authenticator, and the later ones sign in as that owner with its password,
// authenticator and backup OTPs. Email OTPs are read from the dev server's outbox. The server sends one a minute per
// person (a sign-in in that minute waits: the app shows "Resend in m:ss") and 5 an hour. BUDGET: these specs use 4
// (invite, the new-computer sign-in, its resend, the lost-phone sign-in); a 6th would wait an hour. The same computer
// (profile folder) that accepted the invite never needs one again within 30 days.
// Every run starts on a fresh dev server (global-setup: a new mkdtemp folder and dev.mjs --reset), so the budget and
// the lockout (4 counted failures here: the lock screen's wrong password, the wrong sign-in password, a wrong
// authenticator OTP, a wrong email OTP; the network's 5th would lock for 15 minutes) start at zero. Add a spec that needs another email OTP or failure only
// with a second server.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { totp } from './support/totp';
import { codeMails, nextCode, outboxOf } from './support/mail';
import { emailOtp, dashboardHeading, toPostsPage } from './support/signin';
import { shootAt } from './support/shots';
import { startDevServer } from './support/global-setup';

test.describe.configure({ mode: 'serial' });

const EMAIL = 'owner@dev.local';
const MASKED = 'o•••@d•••.local';
const PASSWORD = 'river-lantern-quiet-47';
const PHOTO = fileURLToPath(new URL('../../assets/img/icon-512.png', import.meta.url));
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
let backupOtps: string[] = [];
let totpSecret = '';
let lastStep = 0; // the server takes each authenticator OTP once and never an older one: wait for a new 30 s step

async function freshTotp(): Promise<string> {
  let step = Math.floor(Date.now() / 30_000);
  if (step <= lastStep) {
    await new Promise((r) => setTimeout(r, (lastStep + 1) * 30_000 - Date.now() + 200));
    step = Math.floor(Date.now() / 30_000);
  }
  lastStep = step;
  return totp(totpSecret, step * 30);
}

const password = (win: Page) => win.getByLabel('Password', { exact: true });

/** Email and password, up to the authenticator OTP step. */
async function toTotp(win: Page) {
  await win.getByLabel('Email').fill(EMAIL);
  await password(win).fill(PASSWORD);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toBeVisible({ timeout: 20_000 });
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

test('first login: invite, email OTP, authenticator, backup OTPs, profile, then Posts', async () => {
  test.setTimeout(240_000);
  const dir = userDir();
  let app = await launch(dir);
  try {
    let win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await noMenu(win);
    await expect(win.getByText('Forgot your password? Ask the owner to reset your account.')).toBeVisible();
    await shootAt(app, win, '01-password-step');

    await win.getByRole('button', { name: 'I have an invitation key' }).click();
    await expect(win.getByRole('heading', { name: 'Accept your invite' })).toBeVisible();
    await win.getByLabel('Email').fill(EMAIL);
    await win.getByLabel('Invitation key').fill(process.env.E2E_INVITE!);
    const pw = win.getByLabel('New password', { exact: true });
    const again = win.getByLabel('New password again');
    await expect(pw).toHaveAttribute('autocomplete', 'new-password');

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
    // nothing was sent: both passwords stay to be checked with Show password (M-9)
    await expect(pw).toHaveValue(PASSWORD);
    await expect(again).toHaveValue(PASSWORD + 'x');
    // an error on another field keeps them too (L-6)
    await win.getByLabel('Invitation key').fill('');
    await again.fill(PASSWORD);
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('Invitation key is required.')).toBeVisible();
    await expect(pw).toHaveValue(PASSWORD);
    await win.getByLabel('Invitation key').fill(process.env.E2E_INVITE!);
    const seen = codeMails(EMAIL).length;
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();

    // the email OTP
    await expect(win.getByRole('heading', { name: 'Email OTP' })).toBeVisible({ timeout: 20_000 });
    await noMenu(win);
    await expect(win.getByText(`A one-time password (OTP) was sent to ${MASKED}`)).toBeVisible();
    const mailOtp = win.getByRole('textbox', { name: 'Email OTP', exact: true });
    await expect(mailOtp).toBeFocused();
    await expect(mailOtp).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(mailOtp).toHaveAttribute('autocapitalize', 'characters');
    await expect(mailOtp).toHaveAttribute('spellcheck', 'false');
    // an invite asks for no authenticator OTP
    await expect(win.getByRole('textbox', { name: 'Authenticator OTP', exact: true })).toHaveCount(0);
    // a new email OTP only after the countdown, shown as m:ss
    const resend = win.getByRole('button', { name: /^Resend/ });
    await expect(resend).toBeDisabled();
    await expect(resend).toHaveText(/^Resend in 0:\d\d$/);
    const otp = await nextCode(EMAIL, seen);
    // the password set nothing yet
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('Email OTP is required.')).toBeVisible();
    await expect(mailOtp).toBeFocused();
    await shootAt(app, win, '03-email-otp-step');
    // typed in lower case with a space: upper-cased as typed, the space is ignored
    await mailOtp.pressSequentially(`${otp.slice(0, 3).toLowerCase()} ${otp.slice(3).toLowerCase()}`);
    await expect(mailOtp).toHaveValue(`${otp.slice(0, 3)} ${otp.slice(3)}`);
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    // the device id: made once, mode 0600, never in the renderer
    const deviceFile = join(dir, 'device.json');
    await expect(win.getByRole('heading', { name: 'Turn on the authenticator' })).toBeVisible({ timeout: 20_000 });
    const deviceId = JSON.parse(readFileSync(deviceFile, 'utf8')).id as string;
    expect(deviceId).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(statSync(deviceFile).mode & 0o777).toBe(0o600);
    // main keeps it: not in the page, not in anything the bridge answers
    expect(await win.evaluate(() => document.documentElement.outerHTML)).not.toContain(deviceId);
    expect(await win.evaluate(() => Object.values((window as any).cms).map(String).join('\n'))).not.toContain(deviceId);
    expect(JSON.stringify(await win.evaluate(() => (window as any).cms.state()))).not.toContain(deviceId);
    expect(JSON.stringify(await win.evaluate(() => (window as any).cms.call('me.get')))).not.toContain(deviceId);

    // the authenticator
    await noMenu(win);
    await expect(win.getByRole('img', { name: /QR code/ })).toBeVisible();
    const secret = (await win.getByTestId('totp-secret').innerText()).replace(/\s+/g, '');
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    totpSecret = secret;
    const setupOtp = win.getByRole('textbox', { name: 'Authenticator OTP', exact: true });
    await expect(setupOtp).toHaveAttribute('inputmode', 'numeric');
    await expect(setupOtp).toHaveAttribute('autocomplete', 'one-time-code');
    await setupOtp.fill('000000' === totp(secret) ? '111111' : '000000');
    await win.getByRole('button', { name: 'Turn on' }).click();
    await expect(win.getByText('That authenticator OTP is wrong.')).toBeVisible();
    await setupOtp.fill(await freshTotp());
    await win.getByRole('button', { name: 'Turn on' }).click();

    // backup OTPs
    await expect(win.getByRole('heading', { name: 'Save your backup OTPs' })).toBeVisible();
    await noMenu(win);
    const first = (await win.getByTestId('recovery-codes').locator('li').allInnerTexts()).map((s) => s.trim());
    expect(first).toHaveLength(10);

    // the app closes before "I saved them": the next start (same profile folder) shows NEW ones, still no menu
    await app.close();
    app = await launch(dir);
    win = await app.firstWindow();
    const st = await win.evaluate(() => (window as any).cms.state());
    if (st.signedIn) {
      // a remembered session starts locked
      await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible();
      await password(win).fill(PASSWORD);
      await win.getByRole('button', { name: 'Unlock' }).click();
    } else {
      // this computer cannot keep the session: sign in again; the same computer needs no email OTP
      await toTotp(win);
      await win.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill(await freshTotp());
      await win.getByRole('button', { name: 'Continue', exact: true }).click();
    }
    // the same profile folder keeps the same device id
    expect(JSON.parse(readFileSync(deviceFile, 'utf8')).id).toBe(deviceId);
    await expect(win.getByRole('heading', { name: 'Save your backup OTPs' })).toBeVisible({ timeout: 20_000 });
    await noMenu(win);
    await expect(win.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    backupOtps = (await win.getByTestId('recovery-codes').locator('li').allInnerTexts()).map((s) => s.trim());
    expect(backupOtps.some((c) => first.includes(c))).toBe(false);
    const cont = win.getByRole('button', { name: 'Continue' });
    await expect(cont).toBeDisabled();
    const file = join(userDir(), 'backup.txt');
    await app.evaluate(({ dialog }, path) => {
      (dialog as { showSaveDialog: unknown }).showSaveDialog = async () => ({ canceled: false, filePath: path });
    }, file);
    await win.getByRole('button', { name: 'Save as text file' }).click();
    await expect(win.getByText('Saved.')).toBeVisible();
    const saved = readFileSync(file, 'utf8');
    for (const c of backupOtps) expect(saved).toContain(c);
    expect(saved).toContain('backup OTP');
    expect(saved.toLowerCase()).not.toContain('code');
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

    // set up: the Dashboard with the menu, then Posts
    await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
    await expect(win.getByRole('navigation', { name: 'Main' })).toBeVisible();
    await toPostsPage(win);

    // the lock is an overlay: what was typed is still there after unlocking (the Posts search field; the editor's
    // own text is covered by editor.spec)
    const draft = win.getByLabel('Search posts');
    await draft.fill('Half a sentence about exam dates');
    await lockFromMain(app);
    await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible();
    await expect(draft).toHaveCount(1);
    await password(win).fill('not-the-right-one');
    await win.getByRole('button', { name: 'Unlock' }).click();
    // a wrong password on the lock screen says how many tries are left (5 end the session)
    await expect(win.getByText(/^Password is wrong\. 4 tries left\.$/)).toBeVisible();
    await password(win).fill(PASSWORD);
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

test('a wrong password says only that email or password is wrong; the password can be shown', async () => {
  const app = await launch();
  try {
    const win = await app.firstWindow();
    await win.getByLabel('Email').fill(EMAIL);
    const pw = password(win);
    await expect(pw).toHaveAttribute('type', 'password');
    await expect(pw).toHaveAttribute('autocomplete', 'current-password');
    await pw.fill('river-lantern-quiet-48');
    const eye = win.getByRole('button', { name: 'Show password' });
    await expect(eye).toHaveAttribute('aria-pressed', 'false');
    await eye.click();
    await expect(pw).toHaveAttribute('type', 'text');
    await expect(eye).toHaveAttribute('aria-pressed', 'true');
    await eye.click();
    await expect(pw).toHaveAttribute('type', 'password');
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByText('Email or password is wrong.')).toBeVisible({ timeout: 20_000 });
    await expect(pw).toHaveValue('');
    await noMenu(win);
  } finally {
    await app.close();
  }
});

test('a new computer: the authenticator OTP, then the email OTP; a wrong one, then a new one after the countdown', async () => {
  test.setTimeout(240_000);
  expect(totpSecret).not.toBe('');
  const app = await launch();
  try {
    const win = await app.firstWindow();
    const seen = codeMails(EMAIL).length;
    await toTotp(win);
    const auth = win.getByRole('textbox', { name: 'Authenticator OTP', exact: true });
    await expect(auth).toBeFocused();
    await expect(auth).toHaveAttribute('autocomplete', 'one-time-code');
    await expect(auth).toHaveAttribute('inputmode', 'numeric');
    await expect(auth).toHaveAttribute('maxlength', '7');
    await expect(win.getByText('An email OTP comes next, because this computer is new to your account.')).toBeVisible();

    // nothing typed, then a wrong one: the hint about the phone's clock
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(win.getByText('Authenticator OTP is required.')).toBeVisible();
    await expect(auth).toBeFocused();
    await auth.fill('000000' === totp(totpSecret) ? '111111' : '000000');
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(win.getByText('The authenticator OTP is wrong. Check that the time on your phone is set automatically.')).toBeVisible({ timeout: 20_000 });
    await shootAt(app, win, '02-authenticator-otp-wrong');

    // a real paste (clipboard, then Ctrl+V) of an OTP with a space works (M-11)
    const now = await freshTotp();
    await app.evaluate(({ clipboard }, t) => clipboard.writeText(t), `${now.slice(0, 3)} ${now.slice(3)}`);
    await auth.fill('');
    await auth.focus();
    await win.keyboard.press('Control+V');
    await expect(auth).toHaveValue(`${now.slice(0, 3)} ${now.slice(3)}`);
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    const first = await emailOtp(win, EMAIL, seen);
    const mailOtp = win.getByRole('textbox', { name: 'Email OTP', exact: true });
    await expect(mailOtp).toBeFocused();
    await expect(win.getByText(`A one-time password (OTP) was sent to ${MASKED}`)).toBeVisible();
    const resend = win.getByRole('button', { name: /^Resend/ });
    await expect(resend).toBeDisabled();
    await expect(resend).toHaveText(/^Resend in 0:\d\d$/);
    // the countdown is told to screen readers, not every second
    await expect(win.locator('#otp-wait')).toHaveAttribute('aria-live', 'polite');
    await shootAt(app, win, '03b-email-otp-masked');

    // a wrong email OTP, and one with letters an email OTP never has
    await mailOtp.fill('0OI1L');
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(win.getByText('An email OTP never contains 0, O, 1, I or L.')).toBeVisible();
    const wrong = first === '23456' ? '34567' : '23456';
    await mailOtp.fill(wrong);
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(win.getByText('The email OTP is wrong.')).toBeVisible({ timeout: 20_000 });
    await expect(mailOtp).toBeFocused();
    await noMenu(win);
    await shootAt(app, win, '04-email-otp-wrong');

    // after the countdown a new email OTP can be sent; it replaces the first
    const seen2 = codeMails(EMAIL).length;
    await expect(resend).toBeEnabled({ timeout: 70_000 });
    await expect(resend).toHaveText('Resend email OTP');
    await resend.click();
    const second = await nextCode(EMAIL, seen2);
    await expect(win.getByText('A new email OTP was sent.')).toBeVisible();
    await expect(resend).toBeDisabled();
    await expect(mailOtp).toHaveValue('');
    // with a dash, as some people copy it
    await mailOtp.fill(`${second.slice(0, 3)}-${second.slice(3)}`);
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
  }
});

test('a lost phone: a backup OTP and the email OTP sign in; Account & Security sets up a new authenticator', async () => {
  test.setTimeout(240_000);
  expect(backupOtps.length).toBe(10);
  const app = await launch();
  try {
    const win = await app.firstWindow();
    const seen = codeMails(EMAIL).length;
    await toTotp(win);
    await win.getByRole('button', { name: 'Lost your phone? Use a backup OTP' }).click();
    await expect(win.getByRole('heading', { name: 'Backup OTP' })).toBeVisible();
    await expect(win.getByRole('textbox', { name: 'Authenticator OTP', exact: true })).toHaveCount(0);
    const bk = win.getByRole('textbox', { name: 'Backup OTP', exact: true });
    await expect(bk).toBeFocused();
    await bk.fill(backupOtps[0].toLowerCase());
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    const otp = await emailOtp(win, EMAIL, seen);
    await win.getByRole('textbox', { name: 'Email OTP', exact: true }).fill(otp.toLowerCase());
    await win.getByRole('button', { name: 'Continue', exact: true }).click();

    // after a backup OTP the app opens Account & Security and offers a new authenticator
    await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByText('You signed in with a backup OTP.', { exact: false })).toBeVisible();
    await expect(win.getByTestId('backup-left')).toHaveText(/Backup OTPs left: 9/);
    await shootAt(app, win, '06-account-backup-left');

    // a used backup OTP is refused a second time: covered by scripts/tests (a 5th counted failure here would lock
    // this network for 15 minutes)
    // a new authenticator: the password and another backup OTP
    await win.getByRole('button', { name: 'Set up a new authenticator' }).click();
    const card = win.getByRole('region', { name: 'Set up a new authenticator' });
    await expect(card.getByLabel('Current password', { exact: true })).toBeFocused();
    await card.getByLabel('Current password', { exact: true }).fill(PASSWORD);
    await card.getByRole('textbox', { name: 'Backup OTP', exact: true }).fill(backupOtps[1]);
    await card.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(win.getByRole('heading', { name: 'Set up a new authenticator', level: 2 })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByRole('img', { name: /QR code/ })).toBeVisible();
    const fresh = (await win.getByTestId('totp-secret').innerText()).replace(/\s+/g, '');
    expect(fresh).not.toBe(totpSecret);
    totpSecret = fresh;
    await shootAt(app, win, '05-lost-phone-setup');
    await win.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill(await freshTotp());
    await win.getByRole('button', { name: 'Turn on' }).click();
    await expect(win.getByRole('heading', { name: 'Save your backup OTPs' })).toBeVisible({ timeout: 20_000 });
    backupOtps = (await win.getByTestId('recovery-codes').locator('li').allInnerTexts()).map((s) => s.trim());
    await win.getByLabel('I saved them').check();
    await win.getByRole('button', { name: 'Continue' }).click();
    await expect(win.getByText('The new authenticator is on. The old one no longer works.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByTestId('backup-left')).toHaveText(/Backup OTPs left: 10/);
    await expect(win.getByText('You signed in with a backup OTP.', { exact: false })).toHaveCount(0);
  } finally {
    await app.close();
  }
});

test('an invite whose email cannot be sent says to ask the owner', async () => {
  const server = await startDevServer(join(process.env.E2E_DIR!, 'cms-mail-fail'), { MAYOBE_CMS_DEV_MAIL_FAIL: '1' });
  const app = await launch(userDir(), server.url);
  try {
    const win = await app.firstWindow();
    await win.getByRole('button', { name: 'I have an invitation key' }).click();
    await win.getByLabel('Email').fill(EMAIL);
    await win.getByLabel('Invitation key').fill(server.invite);
    await win.getByLabel('New password', { exact: true }).fill(PASSWORD);
    await win.getByLabel('New password again').fill(PASSWORD);
    await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
    await expect(win.getByText('The email OTP could not be sent. Ask the owner to check the email setup.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByRole('heading', { name: 'Accept your invite' })).toBeVisible();
    await expect(win.getByLabel('New password', { exact: true })).toHaveValue('');
    await expect(win.getByLabel('New password', { exact: true })).toBeFocused();
    await noMenu(win);
    expect(codeMails(EMAIL, outboxOf(server.dataDir))).toHaveLength(0);
  } finally {
    await app.close();
    await server.stop();
  }
});
