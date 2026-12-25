// Team, Activity and Account end to end, on this spec's OWN dev server (its own folder, owner, outbox and email OTP
// budget: setup.spec uses the run's server). The owner is set up over HTTP by a helper, then signs in to the app.
// Email OTPs used here: owner 2 (helper accept, app sign-in on a new computer), publisher 2 (invite acceptance,
// sign-in after the computer was removed); the limit is 5 an hour per person. No counted failures.
//
// The owner invites a publisher; a second app instance (its own userData) accepts it and sets up; the owner removes
// the publisher's computer (their next click: "This computer was removed. Sign in again."); the publisher signs in
// again; the owner switches the account off (their next click: "Your account is switched off. Ask the Administrator.").
// Then the Activity log and new backup OTPs from Account. Light and dark pictures go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { codeMails, nextCode, outboxOf } from './support/mail';
import { signInApp, dashboardHeading } from './support/signin';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, phoneCode, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'harbour-kettle-violet-82';
const PUB_EMAIL = 'pat@dev.local';
const PUB_USER = 'pat.writer';
const PUB_PW = 'Maple-Signal-Copper-191';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
const pubClock = { lastStep: 0 };
let pubSecret = '';

async function shoot(win: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(150);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`), fullPage: true });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function signIn(win: Page, email: string, password: string, secret: string, clock: { lastStep: number }) {
  await signInApp(win, email, password, { secret, clock }, outbox, true, email === PUB_EMAIL ? PUB_USER : email);
}

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

let ownerApp: ElectronApplication;
let ownerWin: Page;
let pubApp: ElectronApplication;
let pubWin: Page;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-team'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: OWNER_PW, name: 'Team Spec Owner', bio: BIO });
});

test.afterAll(async () => {
  await pubApp?.close().catch(() => {});
  await ownerApp?.close().catch(() => {});
  await server?.stop();
});

test('the owner signs in and sees Team and Activity in the menu', async () => {
  test.setTimeout(180_000);
  ownerApp = await launch(userDir(), server.url);
  ownerWin = await ownerApp.firstWindow();
  await signIn(ownerWin, OWNER_EMAIL, OWNER_PW, owner.secret, owner.clock);
  for (const name of ['Posts', 'Team', 'Activity', 'Settings', 'Account & Security', 'Sign out']) {
    await expect(ownerWin.getByRole('button', { name, exact: true })).toBeVisible();
  }
});

test('the owner invites a publisher: the invitation key is shown once with Copy and the two lines', async () => {
  const win = ownerWin;
  await nav(win, 'Team').click();
  await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  const form = win.getByRole('region', { name: 'Invite a person' });
  // the app's own checks first, focus on the first problem
  await form.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(form.getByText('Email is required.')).toBeVisible();
  await expect(form.getByLabel('Email')).toBeFocused();
  await form.getByLabel('Email').fill(PUB_EMAIL);
  await form.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(form.getByText('Username is required.')).toBeVisible();
  await expect(form.getByLabel('Username')).toBeFocused();
  await form.getByLabel('Username').fill('ab');
  await form.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(form.getByText('Username needs 3 to 30 letters, digits, dots, underscores or hyphens.')).toBeVisible();
  await form.getByLabel('Username').fill(PUB_USER);
  await form.getByLabel('Name', { exact: true }).fill('Pat Publisher');
  await form.getByLabel('Role').selectOption('publisher');
  await form.getByRole('button', { name: 'Invite', exact: true }).click();
  const code = (await win.getByTestId('invite-code').innerText()).trim();
  expect(code).toMatch(/^[23456789A-HJKMNP-Z]{16}$/);
  await expect(win.getByRole('heading', { name: 'Invitation key for pat@dev.local' })).toBeVisible();
  await expect(win.getByTestId('invite-username')).toContainText(PUB_USER);
  await expect(win.getByText('Send this invitation key privately. It works for 7 days.')).toBeVisible();
  await expect(win.getByText('The email OTP goes to this address when they sign in on a new device.')).toBeVisible();
  await win.getByRole('button', { name: 'Copy', exact: true }).click();
  await expect(win.getByText('Copied. Clipboard clears in 60 seconds.')).toBeVisible();
  expect(await ownerApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(code);
  await expect(win.getByRole('row', { name: /Pat Publisher/ })).toContainText('Not yet');
  await shoot(win, 'team-invite');
  // the owner's own row: no Sign out everywhere or Remove here (that would sign this app out); Account does it
  await win.getByRole('button', { name: /^Manage Team Spec Owner/ }).click();
  const own = win.locator('#person');
  await expect(own.getByText('This is your own account.', { exact: false })).toBeVisible();
  await expect(own.getByRole('button', { name: 'Sign out everywhere' })).toHaveCount(0);
  await expect(own.getByRole('button', { name: /^Remove/ })).toHaveCount(0);
  await own.getByRole('button', { name: 'Open Account' }).click();
  await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
  await nav(win, 'Team').click();
  await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  // the same email again: the server's answer lands on the Email field
  await form.getByLabel('Email').fill(PUB_EMAIL);
  await form.getByLabel('Username').fill('pat.other');
  await form.getByLabel('Name', { exact: true }).fill('Pat Other');
  await form.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(form.getByText('That email already has an account.')).toBeVisible();
  await expect(form.getByLabel('Email')).toBeFocused();
  process.env.E2E_PUB_INVITE = code;
});

test('a second app instance accepts the invite and sets up; its menu has no Team or Activity', async () => {
  test.setTimeout(240_000);
  pubApp = await launch(userDir(), server.url);
  pubWin = await pubApp.firstWindow();
  const win = pubWin;
  await win.getByRole('button', { name: 'I have an invitation key' }).click();
  await win.getByLabel('Username').fill(PUB_USER);
  await win.getByLabel('Invitation key').fill(process.env.E2E_PUB_INVITE!);
  await win.getByLabel('New password', { exact: true }).fill(PUB_PW);
  await win.getByLabel('New password again').fill(PUB_PW);
  const seen = codeMails(PUB_EMAIL, outbox).length;
  await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Email OTP' })).toBeVisible({ timeout: 20_000 });
  await win.getByRole('textbox', { name: 'Email OTP', exact: true }).fill(await nextCode(PUB_EMAIL, seen, outbox));
  await win.getByRole('button', { name: 'Accept invite', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Turn on the authenticator' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('totp-secret')).not.toBeEmpty({ timeout: 20_000 }); // the heading is there before the server has sent the key
  pubSecret = (await win.getByTestId('totp-secret').innerText()).replace(/\s+/g, '');
  await win.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill(await phoneCode(pubSecret, pubClock));
  await win.getByRole('button', { name: 'Turn on' }).click();
  await expect(win.getByRole('heading', { name: 'Save your backup OTPs' })).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('I saved them').check();
  await win.getByRole('button', { name: 'Continue' }).click();
  await expect(win.getByRole('heading', { name: 'Your author profile' })).toBeVisible();
  await win.getByLabel('Name').fill('Pat Publisher');
  await win.getByLabel('Role line').fill('Writer, Mayobe Bros');
  await win.getByLabel('Bio').fill(BIO);
  await win.getByRole('button', { name: 'Save profile' }).click();
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  await expect(nav(win, 'Account & Security')).toBeVisible();
  await expect(nav(win, 'Team')).toHaveCount(0);
  await expect(nav(win, 'Activity')).toHaveCount(0);
  await expect(nav(win, 'Settings')).toHaveCount(0);
});

test('the owner removes the publisher\'s computer: their next click says so and shows Sign in', async () => {
  const win = ownerWin;
  await nav(win, 'Posts').click();
  await nav(win, 'Team').click();
  await expect(win.getByRole('row', { name: /Pat Publisher/ })).toContainText('Done');
  await win.getByRole('button', { name: 'Manage Pat Publisher' }).click();
  await expect(win.getByRole('heading', { name: 'Pat Publisher', level: 2 })).toBeFocused();
  const computers = win.getByRole('list', { name: 'Computers of Pat Publisher' });
  await expect(computers.getByRole('listitem')).toHaveCount(1);
  await expect(win.getByRole('list', { name: 'Sessions of Pat Publisher' }).getByRole('listitem')).toHaveCount(1);
  await shoot(win, 'team-person');
  // Escape cancels the question; focus comes back to the button
  const remove = computers.getByRole('button', { name: /^Remove/ });
  await remove.click();
  const dialog = win.getByRole('dialog', { name: 'Remove this computer?' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await win.keyboard.press('Tab');
  await win.keyboard.press('Tab'); // wraps inside the dialog
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await win.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(remove).toBeFocused();
  await expect(computers.getByRole('listitem')).toHaveCount(1);
  await remove.click();
  await win.getByRole('dialog').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(win.getByText('Computer removed.')).toBeVisible();
  await expect(win.getByText('No computers.')).toBeVisible();

  await nav(pubWin, 'Account & Security').click();
  await expect(pubWin.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await expect(pubWin.getByText('This computer was removed. Sign in again.')).toBeVisible();
  expect(await pubWin.evaluate(() => (window as any).cms.state())).toMatchObject({ signedIn: false });
});

test('the publisher signs in again; the owner switches the account off; their next click says so', async () => {
  test.setTimeout(240_000);
  await signIn(pubWin, PUB_EMAIL, PUB_PW, pubSecret, pubClock);

  // a publisher is never offered what the server would refuse: no Unpublish or Delete, no Publish; "Send for review"
  // is shown switched off with its note
  await nav(pubWin, 'Posts').click();
  await expect(pubWin.getByRole('table', { name: 'Posts' }).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  await expect(pubWin.getByRole('button', { name: /^(Unpublish|Delete) / })).toHaveCount(0);
  await pubWin.getByRole('button', { name: 'New post' }).click();
  await expect(pubWin.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await expect(pubWin.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
  const review = pubWin.getByRole('button', { name: 'Send for review' });
  await expect(review).toBeDisabled();
  await expect(review).toHaveAccessibleDescription('The owner or an admin publishes it. Save your draft and tell them it is ready.');
  await expect(pubWin.getByText('The owner or an admin publishes it. Save your draft and tell them it is ready.')).toBeVisible();
  await pubWin.getByRole('button', { name: 'All posts' }).click();

  const win = ownerWin;
  await nav(win, 'Posts').click();
  await nav(win, 'Team').click();
  await win.getByRole('button', { name: 'Manage Pat Publisher' }).click();
  await expect(win.getByRole('list', { name: 'Computers of Pat Publisher' }).getByRole('listitem')).toHaveCount(1);
  await win.getByRole('button', { name: 'Switch off' }).click();
  const dialog = win.getByRole('dialog', { name: 'Switch off Pat Publisher?' });
  await expect(dialog).toBeVisible();
  await shoot(win, 'team-confirm');
  await dialog.getByRole('button', { name: 'Switch off' }).click();
  await expect(win.getByText('Account switched off. Their sessions ended.')).toBeVisible();
  await expect(win.getByRole('row', { name: /Pat Publisher/ })).toContainText('Switched off');
  await expect(win.getByRole('button', { name: 'Switch on' })).toBeVisible();

  await nav(pubWin, 'Account & Security').click();
  await expect(pubWin.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await expect(pubWin.getByText('Your account is switched off. Ask the Administrator.')).toBeVisible();
  await shoot(pubWin, 'signin-account-off');
});

test('Activity: newest first, filtered by person and action', async () => {
  const win = ownerWin;
  await nav(win, 'Activity').click();
  await expect(win.getByRole('heading', { name: 'Activity', level: 1 })).toBeVisible();
  // a timeline since Plan 1b Task 3 (it was a table)
  const rows = win.getByRole('list', { name: 'Entries' }).getByRole('listitem');
  await expect(rows.first()).toContainText('Switched an account on or off');
  await win.getByLabel('Action').selectOption({ label: 'Invited a person' });
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Team Spec Owner');
  await win.getByLabel('Action').selectOption({ label: 'Every action' });
  await win.getByLabel('Person').selectOption({ label: 'Pat Publisher' });
  for (const t of await rows.allInnerTexts()) expect(t).toContain('Pat Publisher');
  await win.getByLabel('Person').selectOption({ label: 'Everyone' });
  await shoot(win, 'activity');
});

test('Account: this computer is marked; new backup OTPs need the password and the authenticator OTP', async () => {
  test.setTimeout(120_000);
  const win = ownerWin;
  await nav(win, 'Account & Security').click();
  await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
  await expect(win.getByRole('list', { name: 'Your computers' })).toContainText('This computer');
  await expect(win.getByRole('list', { name: 'Your sessions' })).toContainText('This session');
  await shoot(win, 'account');
  await expect(win.getByTestId('backup-left')).toHaveText(/Backup OTPs left: 10/);
  const rc = win.getByRole('region', { name: 'Backup OTPs' });
  await rc.getByRole('button', { name: 'Make new backup OTPs' }).click();
  await expect(rc.getByText('Password is required.')).toBeVisible();
  await expect(rc.getByLabel('Current password', { exact: true })).toBeFocused();
  await rc.getByLabel('Current password', { exact: true }).fill(OWNER_PW);
  await rc.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill(await phoneCode(owner.secret, owner.clock));
  await rc.getByRole('button', { name: 'Make new backup OTPs' }).click();
  await expect(win.getByRole('heading', { name: 'Save your backup OTPs' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
  await win.getByLabel('I saved them').check();
  await win.getByRole('button', { name: 'Continue' }).click();
  await expect(win.getByText('New backup OTPs saved. The old ones no longer work.')).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
  // the rest of the app is open again
  await nav(win, 'Team').click();
  await expect(win.getByRole('row', { name: /Pat Publisher/ })).toBeVisible();
});
