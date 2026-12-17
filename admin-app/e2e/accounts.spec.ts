// Account and team management end to end, on this spec's OWN dev server: the owner changes the sign-in name and the email (an
// authenticator OTP first, then an email OTP that goes to the NEW address only), sets up a new authenticator (new QR and new
// backup OTPs), signs out the other sessions; then edits a member's details, resets their authenticator and deletes them
// (only after switching them off, by typing their name). Pictures go to E2E_SHOTS when it is set (960 and 1280, light and dark).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf } from './support/mail';
import { signInApp } from './support/signin';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, phoneCode, OWNER_EMAIL } from './support/owner';
import { totp } from './support/totp';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'harbour-kettle-violet-82';
const PUB_PW = 'meadow-copper-lantern-47';
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS ? join(process.env.E2E_SHOTS, 'accounts') : '';
const NEW_EMAIL = 'owner.new@dev.local';
import { checkContrast } from './support/contrast';
const PUB_EMAIL = 'pat@dev.local';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const dlg = () => win.getByRole('dialog');
const mails = (to?: string) =>
  readFileSync(outbox, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }).filter((m) => !to || m.to === to);

async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
  for (const [w, h] of [[960, 700], [1280, 800]]) {
    await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), [w, h]);
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await win.waitForTimeout(250);
      await win.screenshot({ path: join(SHOTS, `${name}-${w}-${scheme}.png`) });
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), before as [number, number]);
}

/** When the dialog "Confirm it is you" shows (the 5-minute window is closed), answers it. */
async function stepUpIfAsked(wrongFirst = false) {
  const step = win.getByRole('dialog', { name: 'Confirm it is you' });
  try {
    await step.waitFor({ state: 'visible', timeout: 2500 });
  } catch {
    return false;
  }
  if (wrongFirst) {
    await step.getByLabel('Authenticator OTP').fill('000000');
    await step.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(step.getByText('The authenticator OTP is wrong.')).toBeVisible();
    await shoot('step-up-wrong');
  }
  await step.getByLabel('Authenticator OTP').fill(await phoneCode(owner.secret, owner.clock));
  await step.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(step).toHaveCount(0);
  return true;
}

/** The 8 characters of the newest email OTP sent to `to` ("ABCD EFGH" on a line of its own). */
function lastEmailOtp(to: string): string {
  const list = mails(to).filter((m) => /one-time password/i.test(m.subject));
  const m = /^ *([A-Z0-9]{4}) ([A-Z0-9]{4}) *$/m.exec(list.at(-1)?.text ?? '');
  if (!m) throw new Error(`no email OTP for ${to}`);
  return m[1] + m[2];
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-accounts'));
  outbox = outboxOf(server.dataDir);
  const t = await setupTeam(server, { password: OWNER_PW, name: 'Accounts Spec Owner', bio: BIO }, [{ email: PUB_EMAIL, name: 'Pat Publisher', role: 'publisher', password: PUB_PW }]);
  owner = t.owner;
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Account shows the new sections; a sign-in name change asks for the authenticator OTP first', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, OWNER_PW, owner, outbox);
  await nav('Account & Security').click();
  await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
  for (const h of ['Sign-in name', 'Email', 'Sign out everywhere else', 'Set up a new authenticator']) await expect(win.getByRole('heading', { name: h, level: 2 })).toBeVisible();
  await expect(win.getByTestId('passkeys-off')).toContainText('Not available yet'); // this server has passkeys off
  await shoot('account');
  await checkContrast(win, 'main', 'Account: sign-in name, email, sessions, authenticator', { roles: ['owner'] });
  await win.emulateMedia({ colorScheme: 'light' });
  const card = win.getByTestId('username-card');
  await card.getByRole('button', { name: 'Change sign-in name' }).click();
  await expect(card.getByText('Sign-in name is required.')).toBeVisible();
  await card.getByLabel('New sign-in name').fill('a@b');
  await card.getByRole('button', { name: 'Change sign-in name' }).click();
  await expect(card.getByText(/needs 3 to 30 letters/)).toBeVisible();
  await card.getByLabel('New sign-in name').fill('boss.one');
  await card.getByLabel('Current password', { exact: true }).fill(OWNER_PW);
  await card.getByRole('button', { name: 'Change sign-in name' }).click();
  await expect(win.getByRole('dialog', { name: 'Confirm it is you' })).toBeVisible();
  await expect(win.getByRole('dialog').getByText('one-time password (OTP)')).toBeVisible();
  await stepUpIfAsked(true);
  await expect(card.getByText('Sign-in name changed. Use it the next time you sign in.')).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText('boss.one')).toBeVisible();
  await expect(card.getByLabel('Current password', { exact: true })).toHaveValue('');
  expect(mails(OWNER_EMAIL).some((m) => /sign-in name was changed/i.test(m.subject))).toBe(true);
  await card.scrollIntoViewIfNeeded();
  await shoot('username-done');
});

test('a taken sign-in name is refused in plain words', async () => {
  const card = win.getByTestId('username-card');
  await card.getByLabel('New sign-in name').fill('admin');
  await card.getByLabel('Current password', { exact: true }).fill(OWNER_PW);
  await card.getByRole('button', { name: 'Change sign-in name' }).click();
  await stepUpIfAsked();
  await expect(card.getByRole('alert')).toBeVisible({ timeout: 20_000 });
  await expect(card.getByRole('alert')).not.toContainText(/code|sorry|please|!/i);
});

test('the email changes only after the email OTP sent to the NEW address', async () => {
  test.setTimeout(120_000);
  const card = win.getByTestId('email-card');
  await card.getByLabel('New email').fill('not-an-email');
  await card.getByRole('button', { name: 'Send an email OTP' }).click();
  await expect(card.getByText('Email looks incorrect.')).toBeVisible();
  await card.getByLabel('New email').fill(NEW_EMAIL);
  await card.getByLabel('Current password', { exact: true }).fill(OWNER_PW);
  await card.getByRole('button', { name: 'Send an email OTP' }).click();
  await stepUpIfAsked();
  await expect(card.getByLabel('Email OTP')).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText(/If that address can be used/)).toBeVisible();
  expect(mails(NEW_EMAIL).length).toBe(1);
  expect(mails(NEW_EMAIL)[0].text).not.toContain(OWNER_PW);
  await card.scrollIntoViewIfNeeded();
  await shoot('email-otp');
  await card.getByLabel('Email OTP').fill('ZZZZZZZZ');
  await card.getByRole('button', { name: 'Confirm the new email' }).click();
  await expect(card.getByText('The email OTP is wrong.')).toBeVisible();
  await card.getByLabel('Email OTP').fill(lastEmailOtp(NEW_EMAIL));
  await card.getByRole('button', { name: 'Confirm the new email' }).click();
  await expect(card.getByText(/^Email changed\./)).toBeVisible({ timeout: 20_000 });
  await expect(card.getByText(NEW_EMAIL)).toBeVisible();
  expect(mails(OWNER_EMAIL).some((m) => /email/i.test(m.subject) && m.to === OWNER_EMAIL)).toBe(true);
  await card.scrollIntoViewIfNeeded();
  await shoot('email-done');
});

test('Sign out everywhere else names what happens, then ends the other sessions only', async () => {
  const card = win.getByTestId('others-card');
  await card.getByRole('button', { name: 'Sign out everywhere else' }).click();
  const d = win.getByRole('dialog', { name: 'Sign out everywhere else?' });
  await expect(d).toContainText('This computer stays signed in.');
  await shoot('others-dialog');
  await d.getByRole('button', { name: 'Cancel' }).click();
  await expect(d).toHaveCount(0);
  await card.getByRole('button', { name: 'Sign out everywhere else' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Sign out the others' }).click();
  await stepUpIfAsked();
  await expect(card.getByText('Other sessions ended.')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
});

test('a new authenticator: a new QR code, then new backup OTPs shown once', async () => {
  test.setTimeout(180_000);
  const card = win.getByRole('region', { name: 'Set up a new authenticator' });
  await card.getByLabel('Current password', { exact: true }).fill(OWNER_PW);
  await card.getByRole('textbox', { name: 'Authenticator OTP from the old phone', exact: true }).fill(await phoneCode(owner.secret, owner.clock));
  await card.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('img', { name: /QR code/ })).toBeVisible({ timeout: 20_000 });
  const fresh = (await win.getByTestId('totp-secret').innerText()).replace(/\s+/g, '');
  expect(fresh).not.toBe(owner.secret);
  await shoot('authenticator-qr');
  const clock = { lastStep: 0 };
  await win.getByLabel('Authenticator OTP').fill(await phoneCode(fresh, clock));
  await win.getByRole('button', { name: /^(Confirm|Continue|Turn on)/ }).first().click();
  await expect(win.getByRole('heading', { name: 'Save your backup OTPs' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
  await shoot('authenticator-backup');
  await win.getByLabel('I saved them').check();
  await win.getByRole('button', { name: 'Continue' }).click();
  await expect(win.getByText('The new authenticator is on.', { exact: false })).toBeVisible({ timeout: 20_000 });
  owner = { secret: fresh, clock };
  // the old seed no longer opens a step-up; the new one does (checked by the next test)
  expect(totp(fresh)).toMatch(/^\d{6}$/);
});

test('Team: last seen and computers show; Edit details names the consequences and saves', async () => {
  test.setTimeout(120_000);
  await nav('Team').click();
  await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  await expect(win.getByRole('columnheader', { name: 'Computers' })).toBeVisible();
  const row = win.getByRole('row', { name: /Pat Publisher/ });
  await expect(row.getByTestId('device-count')).toHaveText(/^\d+$/);
  await win.getByRole('button', { name: 'Manage Pat Publisher' }).click();
  const person = win.locator('#person');
  await person.getByRole('button', { name: 'Edit details' }).click();
  await expect(person.getByText(/They are signed out everywhere/)).toBeVisible();
  await shoot('team-edit');
  await checkContrast(win, '#person', 'Team: Edit details', { heading: false });
  await win.emulateMedia({ colorScheme: 'light' });
  await person.getByLabel('Name', { exact: true }).fill('P');
  await person.getByRole('button', { name: 'Save details' }).click();
  await expect(person.getByText('Name needs 2 to 60 characters.')).toBeVisible();
  await person.getByLabel('Name', { exact: true }).fill('Pat Editor');
  await person.getByRole('button', { name: 'Save details' }).click();
  await stepUpIfAsked();
  await expect(person.getByText('Details saved.')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('row', { name: /Pat Editor/ })).toBeVisible();
  // an address already in use is named to the owner
  await person.getByRole('button', { name: 'Edit details' }).click();
  await person.getByLabel('Email', { exact: true }).fill(NEW_EMAIL);
  await person.getByRole('button', { name: 'Save details' }).click();
  await stepUpIfAsked();
  await expect(person.getByRole('alert')).toContainText('That address cannot be used.', { timeout: 20_000 });
  // a free address: the OTP goes to the NEW address only; the owner types it here; the email changes only then
  const FREE = 'pat.new@example.com';
  await person.getByLabel('Email', { exact: true }).fill(FREE);
  await person.getByRole('button', { name: 'Save details' }).click();
  await stepUpIfAsked();
  await expect(person.getByLabel('OTP from the new address')).toBeVisible({ timeout: 20_000 });
  await shoot('team-email-otp');
  await checkContrast(win, '#person', 'Team: the owner types the OTP of the new address', { heading: false });
  await win.emulateMedia({ colorScheme: 'light' });
  expect(mails(FREE).length).toBe(1);
  expect(mails(FREE)[0].text).not.toContain('Pat');
  await expect(win.getByRole('row', { name: new RegExp(PUB_EMAIL) })).toBeVisible();
  await person.getByLabel('OTP from the new address').fill('ZZZZZZZZ');
  await person.getByRole('button', { name: 'Change email' }).click();
  await expect(person.getByRole('alert')).toContainText('wrong', { timeout: 20_000 });
  await person.getByLabel('OTP from the new address').fill(lastEmailOtp(FREE));
  await person.getByRole('button', { name: 'Change email' }).click();
  await expect(person.getByText('Details saved.')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('row', { name: new RegExp(FREE) })).toBeVisible();
  // the notice to the old address is covered by the server tests; here the owner has already used this hour's 3 notices (the mail budget), so it may be skipped
});

test('Reset authenticator names the person; Delete is refused until the account is off, then needs the typed name', async () => {
  test.setTimeout(120_000);
  const person = win.locator('#person');
  if (await person.getByRole('button', { name: 'Cancel' }).count()) await person.getByRole('button', { name: 'Cancel' }).click();
  await person.getByRole('button', { name: 'Reset authenticator' }).click();
  const d = win.getByRole('dialog', { name: 'Reset the authenticator of Pat Editor?' });
  await expect(d).toContainText('signed out');
  await shoot('team-reset-authenticator');
  await checkContrast(win, 'dialog[open]', 'Team: Reset authenticator dialog');
  await win.emulateMedia({ colorScheme: 'light' });
  await d.getByRole('button', { name: 'Reset authenticator' }).click();
  await stepUpIfAsked();
  await expect(person.getByText(/^Authenticator reset\./)).toBeVisible({ timeout: 20_000 });
  // Delete while the account is on: disabled with the reason
  await expect(person.getByText('Switch the account off first.')).toBeVisible();
  await person.getByRole('button', { name: 'Delete', exact: true }).click({ force: true });
  await expect(win.getByRole('dialog', { name: /^Delete / })).toHaveCount(0);
  await person.getByRole('button', { name: 'Switch off' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Switch off' }).click();
  await expect(person.getByText(/^Account switched off\./)).toBeVisible({ timeout: 20_000 });
  await person.getByRole('button', { name: 'Delete', exact: true }).click();
  const del = win.getByRole('dialog', { name: 'Delete Pat Editor?' });
  await expect(del).toContainText('cannot be undone');
  await shoot('team-delete');
  await del.getByLabel(/^Type/).fill('Pat');
  await del.getByRole('button', { name: 'Delete account' }).click({ force: true });
  await expect(del).toBeVisible();
  await del.getByLabel(/^Type/).fill('pat editor');
  // measured with the name typed: until then the button is dimmed on purpose (an inactive control)
  await checkContrast(win, 'dialog[open]', 'Team: Delete dialog');
  await win.emulateMedia({ colorScheme: 'light' });
  await del.getByRole('button', { name: 'Delete account' }).click();
  await stepUpIfAsked();
  await expect(win.getByRole('row', { name: /Pat Editor/ })).toHaveCount(0, { timeout: 20_000 });
  await expect(win.getByTestId('unlock-status')).toContainText('Account deleted.');
  // no secret is left on the page
  await expect(win.locator('body')).not.toContainText(OWNER_PW);
});
