// Settings > Connections end to end, on this spec's OWN dev server (its own folder and owner). The dev server answers a key test
// "yes" unless the value has the word "invalid" in it (cms-worker/dev.mjs devKeyServices), so a test can fail and pass; nothing
// leaves this computer. The owner signs in with the authenticator OTP (one email OTP for the new computer), then:
//   - a wrong authenticator OTP is refused, the right one opens the value step
//   - a key that fails its test is not saved; "Change the value" goes back with the value kept; a good one is saved and tested
//   - the step-up stays open: the next change goes straight to its value; "Save anyway" only after a test that could not reach the
//     service (never after a refusal), and it is recorded as forced
//   - the clipboard line, and the banner when the saved keys could not be read
//   - Test, Restore previous, Remove, a plain setting, the Google key file from a file, a step-up that ran out (asks again)
//   - the value is wiped when the dialog is cancelled and is nowhere in the page, the storage or the emails
//   - Activity names the changes; contrast and pictures of the screen and every dialog state
// Pictures go to E2E_SHOTS when it is set (960 x 700 and 1280 x 800, light and dark).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { generateKeyPairSync } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { launch, userDir } from './support/app';
import { outboxOf } from './support/mail';
import { signInApp } from './support/signin';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, phoneCode, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'harbour-kettle-violet-82';
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;
const CANARY_BAD = 'invalid-canary-token-zq81-0123456789';
const GOOD_1 = 'good-token-one-0123456789-AB12';
const GOOD_2 = 'good-token-two-0123456789-CD34';
const GOOD_3 = 'good-token-three-012345678-EF56';
const ENGAGE_BAD = 'invalid-engage-token-0123456789-GH78';
const ENGAGE_LOST = 'unreachable-engage-token-0123456789-GH78'; // the dev server answers it like a lost connection
const WRONG_OTP = '000000';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const row = (name: string) => win.getByTestId(`row-${name}`);
const dlg = () => win.getByRole('dialog');
const status = () => win.getByTestId('settings-status');
/** A row's "more" menu button, and one of its items (Test, Restore previous, Remove): open the menu, then press the item. */
const more = (key: string, label: string) => row(key).getByRole('button', { name: `More actions for ${label}` });
async function pick(key: string, label: string, item: string) {
  await more(key, label).click();
  await win.getByRole('menuitem', { name: `${item} ${label}`, exact: true }).click();
}
const mails = (subject: RegExp) =>
  readFileSync(outbox, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }).filter((m) => subject.test(m.subject));
const NOTICE = /connection key was changed/i;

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

/** The step-up: the authenticator OTP of the next 30 s step, typed in the dialog's first step. */
async function stepUp() {
  await expect(dlg().getByLabel('Authenticator OTP')).toBeVisible();
  await dlg().getByLabel('Authenticator OTP').fill(await phoneCode(owner.secret, owner.clock));
  await dlg().getByRole('button', { name: 'Continue', exact: true }).click();
}

// The tests of a key have their own small budget (5 in 10 minutes, 30 a day); a screen test that tries many keys starts each
// test with a fresh one, in the dev server's own database.
function freshTestBudget() {
  const d = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  d.prepare("DELETE FROM login_fails WHERE key LIKE 'rl:vault%'").run();
  d.close();
}
test.beforeEach(() => freshTestBudget());

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-settings'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: OWNER_PW, name: 'Settings Spec Owner', bio: BIO });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the owner opens Settings: the groups, where each key comes from, and what stays on the server', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, OWNER_PW, owner, outbox);
  await nav('Settings').click();
  await expect(win.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Connections', level: 2 })).toBeVisible();
  for (const g of ['Email', 'Cloudflare', 'Comments and reads server', 'Google Search Console']) await expect(win.getByRole('heading', { name: g, level: 3 })).toBeVisible();
  // the dev server holds a Resend key of its own (the server's), and nothing else
  await expect(row('RESEND_API_KEY')).toHaveAttribute('data-source', 'cloudflare');
  await expect(row('RESEND_API_KEY')).toContainText('Connected');
  await expect(row('RESEND_API_KEY')).toContainText('Set on the server');
  await expect(row('CF_API_TOKEN')).toHaveAttribute('data-source', 'none');
  await expect(row('CF_API_TOKEN')).toContainText('Not set');
  await expect(row('CF_API_TOKEN').getByRole('button', { name: 'Set Cloudflare token' })).toBeVisible();
  // one action on the row, the rest in its menu: nothing to test or remove while nothing is set; a key of the server's own can be tested, not removed
  await expect(row('CF_API_TOKEN').getByRole('button', { name: /^More actions/ })).toHaveCount(0);
  await more('RESEND_API_KEY', 'Resend key').click();
  await expect(win.getByRole('menuitem', { name: 'Test Resend key', exact: true })).toBeVisible();
  await expect(win.getByRole('menuitem', { name: /^Remove/ })).toHaveCount(0);
  await win.keyboard.press('Escape');
  await expect(win.getByTestId('step-state')).toContainText('Changes ask for an authenticator one-time password (OTP).');
  // what is kept on the server, with the reason
  const kept = win.getByTestId('kept');
  await expect(kept).toContainText('Kept on the server');
  await expect(kept).toContainText('cannot be seen or changed from the app');
  for (const n of ['PEPPER', 'TOTP_KEY', 'GH_APP_ID', 'GH_APP_KEY', 'GH_INSTALLATION_ID']) await expect(kept).toContainText(n);
  // no value of any key anywhere on the page
  await expect(win.locator('main.page')).not.toContainText('dev-not-a-real-key');
  await shoot('settings-start');
  await kept.scrollIntoViewIfNeeded();
  await shoot('settings-kept');
  await win.evaluate(() => window.scrollTo(0, 0));
});

test('a wrong authenticator OTP is refused in the dialog; the right one opens the value step', async () => {
  test.setTimeout(120_000);
  await row('CF_API_TOKEN').getByRole('button', { name: 'Set Cloudflare token' }).click();
  await expect(dlg().getByRole('heading', { name: 'Set Cloudflare token' })).toBeVisible();
  await expect(dlg().getByText('one-time password (OTP)')).toBeVisible();
  await expect(dlg().getByLabel('New value')).toHaveCount(0);
  await expect(dlg().getByLabel('Authenticator OTP')).toBeFocused();
  // the app's own check first
  await dlg().getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(dlg().getByText('Authenticator OTP is required.')).toBeVisible();
  await dlg().getByLabel('Authenticator OTP').fill(WRONG_OTP);
  await dlg().getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(dlg().getByText(/^The authenticator OTP is wrong\./)).toBeVisible();
  await expect(dlg().getByLabel('New value')).toHaveCount(0);
  await shoot('settings-dialog-otp');
  await dlg().getByLabel('Authenticator OTP').fill(await phoneCode(owner.secret, owner.clock));
  await dlg().getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(dlg().getByLabel('New value')).toBeVisible();
  await expect(dlg().getByLabel('New value')).toBeFocused();
  // the value is masked, never autofilled, and Show reveals it only while pressed on
  const field = dlg().getByLabel('New value');
  await expect(field).toHaveAttribute('type', 'password');
  await expect(field).toHaveAttribute('autocomplete', 'off');
  await expect(dlg().getByTestId('clipboard-note')).toHaveText('The key may still be in your clipboard. Copy something else to clear it.');
  await field.fill(GOOD_1);
  await dlg().getByRole('button', { name: 'Show the value' }).click();
  await expect(field).toHaveAttribute('type', 'text');
  await dlg().getByRole('button', { name: 'Show the value' }).click();
  await expect(field).toHaveAttribute('type', 'password');
  await shoot('settings-dialog-value');
  // Escape wipes the value: reopened (the step-up is still open), the field is empty
  await win.keyboard.press('Escape');
  await expect(dlg()).toHaveCount(0);
  await expect(row('CF_API_TOKEN').getByRole('button', { name: 'Set Cloudflare token' })).toBeFocused();
  await expect(win.getByTestId('step-state')).toContainText('Changes are open.');
  await row('CF_API_TOKEN').getByRole('button', { name: 'Set Cloudflare token' }).click();
  await expect(dlg().getByLabel('New value')).toBeVisible();
  await expect(dlg().getByLabel('New value')).toHaveValue('');
});

test('a value with a problem is told so; a key that fails its test is not saved, and "Change the value" keeps what was typed', async () => {
  test.setTimeout(120_000);
  const field = dlg().getByLabel('New value');
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByText('Enter the value first.')).toBeVisible();
  await field.fill('has a space in it 0123456789');
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByText('There is a space or a line break in it. Paste it again.')).toBeVisible();
  await field.fill('short');
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByText('That is too short.')).toBeVisible();
  await field.fill(CANARY_BAD);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByText('It did not pass its test.')).toBeVisible({ timeout: 20_000 });
  await expect(dlg().getByRole('alert')).toContainText('Cloudflare refused this token');
  // a refusal is final: no Save anyway, and the dialog says why
  await expect(dlg().getByRole('button', { name: 'Save anyway' })).toHaveCount(0);
  await expect(dlg().getByTestId('refused-final')).toHaveText('A key that the service refused is not saved. Change the value and try again.');
  await expect(dlg().getByRole('button', { name: 'Change the value' })).toBeVisible();
  await expect(dlg().getByRole('alert')).toBeFocused();
  await shoot('settings-dialog-failed');
  // not saved
  await dlg().getByRole('button', { name: 'Cancel' }).click();
  await expect(dlg()).toHaveCount(0);
  await expect(row('CF_API_TOKEN')).toHaveAttribute('data-source', 'none');
  expect(mails(NOTICE)).toHaveLength(0);
  // back through the same steps: the failure is remembered by the server for this value only
  await row('CF_API_TOKEN').getByRole('button', { name: 'Set Cloudflare token' }).click();
  await dlg().getByLabel('New value').fill(CANARY_BAD);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByRole('button', { name: 'Change the value' })).toBeVisible({ timeout: 20_000 });
  await dlg().getByRole('button', { name: 'Change the value' }).click();
  await expect(dlg().getByLabel('New value')).toHaveValue(CANARY_BAD);
  await dlg().getByLabel('New value').fill(GOOD_1);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(status()).toContainText('Cloudflare token was saved.');
  await expect(row('CF_API_TOKEN')).toHaveAttribute('data-source', 'vault');
  await expect(row('CF_API_TOKEN')).toContainText('Connected');
  await expect(row('CF_API_TOKEN')).toContainText('Set in the app');
  await expect(row('CF_API_TOKEN')).toContainText('Ends in AB12');
  await expect(row('CF_API_TOKEN')).toContainText('Changed by Settings Spec Owner on');
  await expect(row('CF_API_TOKEN')).not.toContainText(GOOD_1);
  await expect(row('CF_API_TOKEN').getByRole('heading', { name: 'Cloudflare token' })).toBeFocused();
  await expect.poll(() => mails(NOTICE).length, { timeout: 15_000 }).toBe(1);
  await shoot('settings-saved');
});

test('the step-up stays open: the next change goes straight to its value, and "Save anyway" after a test that could not reach the service is recorded as forced', async () => {
  test.setTimeout(120_000);
  await row('ENGAGE_ADMIN_TOKEN').getByRole('button', { name: 'Set Comments server token' }).click();
  await expect(dlg().getByLabel('Authenticator OTP')).toHaveCount(0);
  await expect(dlg().getByLabel('New value')).toBeVisible();
  // a refused token: nothing to save anyway
  await dlg().getByLabel('New value').fill(ENGAGE_BAD);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByRole('alert')).toContainText('The comments and reads server refused this token', { timeout: 20_000 });
  await expect(dlg().getByRole('button', { name: 'Save anyway' })).toHaveCount(0);
  await dlg().getByRole('button', { name: 'Change the value' }).click();
  // a lost connection: the key could not be tested, so it may be saved anyway
  await dlg().getByLabel('New value').fill(ENGAGE_LOST);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByRole('alert')).toContainText('The comments and reads server could not be reached', { timeout: 20_000 });
  await expect(dlg().getByText(/the email about the change says it was saved although its test had failed/)).toBeVisible();
  await shoot('settings-dialog-save-anyway');
  await dlg().getByRole('button', { name: 'Save anyway' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(status()).toContainText('Comments server token was saved without a passing test.');
  await expect(row('ENGAGE_ADMIN_TOKEN')).toContainText('Needs attention');
  await expect(row('ENGAGE_ADMIN_TOKEN')).toContainText('Saved without a passing test.');
  await expect(row('ENGAGE_ADMIN_TOKEN')).toContainText('Ends in GH78');
  await expect.poll(() => mails(NOTICE).length, { timeout: 15_000 }).toBe(2);
  expect(mails(NOTICE)[1].text).toMatch(/saved although its test had failed/i);
});

test('Test says whether the key in use works, and a failing one says why', async () => {
  test.setTimeout(120_000);
  await pick('CF_API_TOKEN', 'Cloudflare token', 'Test');
  await expect(win.getByTestId('test-CF_API_TOKEN')).toBeVisible({ timeout: 20_000 });
  // the dev server has no Cloudflare account set: the token is active, the statistics read is checked later
  await expect(win.getByTestId('test-CF_API_TOKEN')).toContainText('Not fully checked yet.');
  await expect(win.getByTestId('test-CF_API_TOKEN')).toContainText('checked once the Cloudflare account is set');
  await pick('ENGAGE_ADMIN_TOKEN', 'Comments server token', 'Test');
  await expect(win.getByTestId('test-ENGAGE_ADMIN_TOKEN')).toContainText('It did not pass its test.', { timeout: 20_000 });
  await expect(win.getByTestId('test-ENGAGE_ADMIN_TOKEN')).toContainText('could not be reached');
  // an untested server key with a good name: Resend's own key answers its check or says why
  await pick('RESEND_API_KEY', 'Resend key', 'Test');
  await expect(win.getByTestId('test-RESEND_API_KEY')).toBeVisible({ timeout: 20_000 });
});

test('Restore previous puts the earlier value back, and Remove goes back to the server\'s own', async () => {
  test.setTimeout(120_000);
  // a second value: the first one becomes the earlier one
  await row('CF_API_TOKEN').getByRole('button', { name: 'Change Cloudflare token' }).click();
  await dlg().getByLabel('New value').fill(GOOD_2);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(row('CF_API_TOKEN')).toContainText('Ends in CD34');
  await pick('CF_API_TOKEN', 'Cloudflare token', 'Restore previous');
  await expect(dlg().getByRole('heading', { name: 'Put back the earlier Cloudflare token' })).toBeVisible();
  await expect(dlg().getByLabel('New value')).toHaveCount(0);
  await expect(dlg().getByRole('button', { name: 'Cancel' })).toBeFocused();
  await shoot('settings-dialog-restore');
  await dlg().getByRole('button', { name: 'Put back' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(status()).toContainText('The earlier Cloudflare token is back in use.');
  await expect(row('CF_API_TOKEN')).toContainText('Ends in AB12');
  // a second Restore swaps again
  await pick('CF_API_TOKEN', 'Cloudflare token', 'Restore previous');
  await dlg().getByRole('button', { name: 'Put back' }).click();
  await expect(row('CF_API_TOKEN')).toContainText('Ends in CD34', { timeout: 20_000 });
  // Remove: a question with the key's name, Cancel first
  await pick('ENGAGE_ADMIN_TOKEN', 'Comments server token', 'Remove');
  await expect(dlg().getByRole('heading', { name: 'Remove Comments server token from the app' })).toBeVisible();
  await expect(dlg().getByRole('button', { name: 'Cancel' })).toBeFocused();
  await shoot('settings-dialog-remove');
  await dlg().getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(status()).toContainText('Comments server token was removed from the app.');
  await expect(row('ENGAGE_ADMIN_TOKEN')).toHaveAttribute('data-source', 'none');
  await expect(row('ENGAGE_ADMIN_TOKEN').getByRole('heading', { name: 'Comments server token' })).toBeFocused();
});

test('a plain setting shows its value and can be removed; the Google key file comes from a file', async () => {
  test.setTimeout(180_000);
  await row('MAIL_FROM').getByRole('button', { name: /^(Set|Change) Email sender/ }).click();
  await dlg().getByLabel('Email sender').fill('not an address');
  await dlg().getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dlg().getByText('That is not a valid value for this setting.')).toBeVisible();
  await dlg().getByLabel('Email sender').fill('Mayobe Spec <admin@dev.local>');
  await dlg().getByRole('button', { name: 'Save', exact: true }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(status()).toContainText('Email sender was saved.');
  await expect(win.getByTestId('value-MAIL_FROM')).toHaveText('Mayobe Spec <admin@dev.local>');
  await expect(row('MAIL_FROM')).toContainText('Set in the app');
  // the Google key file: a real RSA key made here, saved to a file, chosen with the file button
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
  const keyFile = JSON.stringify({ type: 'service_account', client_email: 'sa@dev.local', private_key: privateKey });
  await row('GOOGLE_SA_KEY').getByRole('button', { name: 'Set Google key file' }).click();
  await expect(dlg().getByRole('textbox', { name: 'Key file' })).toBeVisible();
  await dlg().locator('input[type="file"]').setInputFiles({ name: 'key.txt', mimeType: 'text/plain', buffer: Buffer.from(keyFile) });
  await expect(dlg().getByText('Choose a .json file.')).toBeVisible();
  await dlg().locator('input[type="file"]').setInputFiles({ name: 'key.json', mimeType: 'application/json', buffer: Buffer.from(keyFile) });
  await expect(dlg().getByRole('textbox', { name: 'Key file' })).not.toHaveValue('');
  await expect(dlg().getByRole('textbox', { name: 'Key file' })).toHaveClass(/masked/);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 30_000 });
  await expect(status()).toContainText('Google key file was saved.');
  await expect(row('GOOGLE_SA_KEY')).toContainText('Set in the app');
  await expect(row('GOOGLE_SA_KEY')).not.toContainText('Ends in'); // a key file has no last-4 hint
  await expect(win.locator('main.page')).not.toContainText('BEGIN PRIVATE KEY');
  // remove the plain setting: the server's own is used again
  await pick('MAIL_FROM', 'Email sender', 'Remove');
  await dlg().getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(row('MAIL_FROM')).not.toContainText('Set in the app');
});

test('a step-up that ran out asks again in the same dialog, with the value kept', async () => {
  test.setTimeout(150_000);
  // the server forgets the step-up (as it does after 5 minutes); the page still shows the open state
  const d = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  d.prepare('UPDATE step_up SET at = at - 600000 WHERE at > 0').run();
  d.close();
  await row('CF_API_TOKEN').getByRole('button', { name: 'Change Cloudflare token' }).click();
  await dlg().getByLabel('New value').fill(GOOD_3);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByLabel('Authenticator OTP')).toBeVisible({ timeout: 20_000 });
  await expect(dlg().getByText('The last authenticator OTP is more than 5 minutes old. Enter a new one to go on.')).toBeVisible();
  await shoot('settings-dialog-again');
  await stepUp();
  await expect(dlg().getByLabel('New value')).toHaveValue(GOOD_3);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 20_000 });
  await expect(row('CF_API_TOKEN')).toContainText('Ends in EF56');
});

test('the Resend key is tested with a real send to the owner before it is saved', async () => {
  test.setTimeout(120_000);
  const before = mails(/./).length;
  await row('RESEND_API_KEY').getByRole('button', { name: 'Set Resend key' }).click();
  await dlg().getByLabel('New value').fill('invalid-resend-key-0123456789-ZZ99');
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByText('It did not pass its test.')).toBeVisible({ timeout: 20_000 });
  await dlg().getByRole('button', { name: 'Cancel' }).click();
  await expect(row('RESEND_API_KEY')).toHaveAttribute('data-source', 'cloudflare');
  await row('RESEND_API_KEY').getByRole('button', { name: 'Set Resend key' }).click();
  await dlg().getByLabel('New value').fill('re_dev_resend_key_0123456789_QQ11');
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg()).toHaveCount(0, { timeout: 30_000 });
  await expect(row('RESEND_API_KEY')).toHaveAttribute('data-source', 'vault');
  await expect(row('RESEND_API_KEY')).toContainText('Ends in QQ11');
  expect(mails(/./).length).toBeGreaterThan(before);
});

test('no value is in the page, the storage or any email; Activity names the changes', async () => {
  test.setTimeout(120_000);
  const everything = await win.evaluate(() => `${document.documentElement.outerHTML}\n${JSON.stringify({ ...localStorage })}\n${JSON.stringify({ ...sessionStorage })}`);
  for (const v of [CANARY_BAD, GOOD_1, GOOD_2, GOOD_3, ENGAGE_BAD, ENGAGE_LOST, 'BEGIN PRIVATE KEY', 're_dev_resend_key_0123456789_QQ11']) expect(everything, v).not.toContain(v);
  const sent = readFileSync(outbox, 'utf8');
  for (const v of [CANARY_BAD, GOOD_1, GOOD_2, GOOD_3, ENGAGE_BAD, ENGAGE_LOST, 'BEGIN PRIVATE KEY', 're_dev_resend_key_0123456789_QQ11']) expect(sent, v).not.toContain(v);
  expect(mails(NOTICE).length).toBeGreaterThanOrEqual(5);
  await nav('Activity').click();
  await expect(win.getByRole('heading', { name: 'Activity', level: 1 })).toBeVisible();
  await expect(win.locator('li.entry').getByText('Changed a connection key').first()).toBeVisible({ timeout: 20_000 });
  await expect(win.locator('li.entry').getByText('Confirmed with the authenticator to change connections').first()).toBeVisible();
  await expect(win.locator('li.entry').getByText('Removed a connection key').first()).toBeVisible();
  await expect(win.locator('li.entry').getByText('Put back an earlier connection key').first()).toBeVisible();
  await expect(win.locator('main.page')).not.toContainText(GOOD_1);
});

test('looks: contrast of the screen and of each dialog state, in light and dark', async () => {
  test.setTimeout(240_000);
  await nav('Settings').click();
  await expect(win.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
  await expect(row('CF_API_TOKEN')).toBeVisible();
  await checkContrast(win, 'main.page', 'Settings');
  await shoot('settings-list');
  // a row's menu: opens on Enter with the first item focused, the arrows move, Escape closes it and the focus goes back to its button
  await more('CF_API_TOKEN', 'Cloudflare token').focus();
  await win.keyboard.press('Enter');
  await expect(win.getByRole('menuitem').first()).toBeFocused();
  await expect(more('CF_API_TOKEN', 'Cloudflare token')).toHaveAttribute('aria-expanded', 'true');
  await win.keyboard.press('ArrowDown');
  await expect(win.getByRole('menuitem').nth(1)).toBeFocused();
  await checkContrast(win, 'main.page', 'Settings: a row menu open');
  await shoot('settings-menu');
  await win.keyboard.press('Escape');
  await expect(win.getByRole('menu')).toHaveCount(0);
  await expect(more('CF_API_TOKEN', 'Cloudflare token')).toBeFocused();
  // every button of a row is at least 44 px tall
  for (const b of await row('CF_API_TOKEN').getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await row('CF_API_TOKEN').getByRole('button', { name: 'Change Cloudflare token' }).click();
  await expect(dlg().getByLabel('New value')).toBeVisible();
  await dlg().getByLabel('New value').fill(CANARY_BAD);
  await dlg().getByRole('button', { name: 'Test and save' }).click();
  await expect(dlg().getByText('It did not pass its test.')).toBeVisible({ timeout: 20_000 });
  await checkContrast(win, 'dialog[open]', 'Settings dialog: a failed test');
  for (const b of await dlg().getByRole('button').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  await dlg().getByRole('button', { name: 'Cancel' }).click();
  await row('GOOGLE_SA_KEY').getByRole('button', { name: 'Change Google key file' }).click();
  await expect(dlg().getByRole('textbox', { name: 'Key file' })).toBeVisible();
  await checkContrast(win, 'dialog[open]', 'Settings dialog: the key file');
  await shoot('settings-dialog-keyfile');
  await dlg().getByRole('button', { name: 'Cancel' }).click();
});

test('when the saved keys cannot be read, a banner says so and the rows show what the server has', async () => {
  test.setTimeout(120_000);
  const d = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  d.exec('ALTER TABLE vault RENAME TO vault_off');
  try {
    await nav('Dashboard').click();
    await nav('Settings').click();
    await expect(win.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    await expect(win.getByTestId('vault-unreadable')).toContainText('The keys saved in the app could not be read just now.', { timeout: 20_000 });
    await checkContrast(win, 'main.page', 'Settings: the saved keys could not be read');
    await shoot('settings-unreadable');
  } finally {
    d.exec('ALTER TABLE vault_off RENAME TO vault');
    d.close();
  }
  await nav('Dashboard').click();
  await nav('Settings').click();
  await expect(win.getByRole('heading', { name: 'Connections', level: 2 })).toBeVisible();
  await expect(win.getByTestId('vault-unreadable')).toHaveCount(0, { timeout: 40_000 });
});
