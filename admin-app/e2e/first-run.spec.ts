// The first run and the password rules (spec 2026-12-14), end to end against the dev server's own Worker code:
//   - the owner's first run: username + the made-up initial password 24681357 -> "Check your email" -> the temporary password
//     (read from the fake outbox, never printed) -> "Create your new password" with the live checklist and the gated button ->
//     the sign-in window with the username filled in -> a normal sign-in with the new password reaches the next step;
//   - a wrong initial password gets the one generic sentence;
//   - a weak new password keeps the button dimmed and says which rules are missing;
//   - the CEO resets a member: the temporary password is shown once with Copy and the "Emailed to" line, and the member's own
//     flow (I have a temporary password -> create -> sign in) works.
import { test, expect, type Page } from '@playwright/test';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, tempMails } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { signInApp } from './support/signin';

test.describe.configure({ mode: 'serial' });

const INITIAL = '24681357'; // made up
const NEW_PW = 'Harbour-Lamp-Quiet-471';
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
let first: DevServer;
let team: DevServer;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  first = await startDevServer(join(process.env.E2E_DIR!, 'cms-firstrun'), {}, ['--first-run']);
  team = await startDevServer(join(process.env.E2E_DIR!, 'cms-firstrun-team'));
});
test.afterAll(async () => {
  await first?.stop();
  await team?.stop();
});

const signInButton = (w: Page) => w.getByRole('button', { name: 'Sign in', exact: true });

test('a wrong initial password gets the one generic sentence, and no other step opens', async () => {
  const app = await launch(userDir(), first.url);
  try {
    const win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(signInButton(win)).toBeDisabled();
    await win.getByLabel('Username').fill('dev.owner');
    await expect(signInButton(win)).toBeDisabled(); // both fields are needed
    await win.getByLabel('Password', { exact: true }).fill('0700000001');
    await expect(signInButton(win)).toBeEnabled(); // no format gating at sign-in
    await signInButton(win).click();
    await expect(win.getByText('Username or password is incorrect.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByRole('heading', { name: 'Check your email' })).toHaveCount(0);
    expect(tempMails(OWNER_EMAIL, outboxOf(first.dataDir))).toHaveLength(0);
    // the e-mail address is not another way in for an account that has a username
    await win.getByLabel('Username').fill(OWNER_EMAIL);
    await win.getByLabel('Password', { exact: true }).fill(INITIAL);
    await signInButton(win).click();
    await expect(win.getByText('Username or password is incorrect.')).toBeVisible({ timeout: 20_000 });
    expect(tempMails(OWNER_EMAIL, outboxOf(first.dataDir))).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test('the owner\'s first run: check your email, create a password with the checklist, sign in', async () => {
  test.setTimeout(180_000);
  const app = await launch(userDir(), first.url);
  try {
    const win = await app.firstWindow();
    await win.getByLabel('Username').fill('dev.owner');
    await win.getByLabel('Password', { exact: true }).fill(INITIAL);
    await signInButton(win).click();
    await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByText('We sent a temporary password to the email on this account.')).toBeVisible();
    await expect(win.getByRole('button', { name: /^Send it again/ })).toBeDisabled();
    const mails = tempMails(OWNER_EMAIL, outboxOf(first.dataDir));
    expect(mails).toHaveLength(1);
    // a wrong temporary password: the same screen, one sentence
    await win.getByLabel('Temporary password', { exact: true }).fill('WrongWrong12');
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await win.getByLabel('New password', { exact: true }).fill('Harbour-Lamp-Quiet-471');
    await win.getByLabel('New password again').fill('Harbour-Lamp-Quiet-471');
    await win.getByRole('button', { name: 'Create password', exact: true }).click();
    await expect(win.getByText('Temporary password is incorrect or has expired.')).toBeVisible({ timeout: 20_000 });
    await expect(win.getByLabel('Temporary password', { exact: true })).toBeFocused();
    // the right one
    await win.getByLabel('Temporary password', { exact: true }).fill(mails[0]);
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
    const pw = win.getByLabel('New password', { exact: true });
    const again = win.getByLabel('New password again');
    const create = win.getByRole('button', { name: 'Create password', exact: true });
    await expect(pw).toHaveAttribute('autocomplete', 'new-password');
    // what was typed before the refused temporary password is still there (review round 1); start the checks from empty fields
    await expect(pw).toHaveValue('Harbour-Lamp-Quiet-471');
    await expect(again).toHaveValue('Harbour-Lamp-Quiet-471');
    await pw.fill('');
    await again.fill('');
    await expect(create).toBeDisabled();
    await expect(create).toHaveAttribute('aria-disabled', 'true');
    // a weak password keeps the button dimmed and says which rules are missing
    await pw.fill('abc');
    await again.fill('abc');
    await expect(create).toBeDisabled();
    const summary = win.locator('#si-rules-summary');
    await expect(summary).toContainText('2 uppercase letters');
    await expect(summary).toContainText('3 numbers');
    await expect(summary).toContainText('1 symbol');
    await expect(summary).toContainText('10 characters');
    await expect(summary).not.toContainText('2 lowercase letters');
    // every rule met but the copy does not match
    await pw.fill(NEW_PW);
    await again.fill(NEW_PW + 'x');
    await expect(create).toBeDisabled();
    await expect(win.getByText('Passwords do not match.').first()).toBeAttached();
    await again.fill(NEW_PW);
    await expect(create).toBeEnabled();
    await expect(create).not.toHaveAttribute('aria-disabled', 'true');
    await create.click();
    // back to the sign-in window: username filled in, password empty, one calm line
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByText('Password created. Sign in with your new password.')).toBeVisible();
    await expect(win.getByLabel('Username')).toHaveValue('dev.owner');
    await expect(win.getByLabel('Password', { exact: true })).toHaveValue('');
    // the temporary password is spent; the initial password no longer works
    await win.getByLabel('Password', { exact: true }).fill(INITIAL);
    await signInButton(win).click();
    await expect(win.getByText('Username or password is incorrect.')).toBeVisible({ timeout: 20_000 });
    // the new password signs in: the next step is the email OTP (first sign-in on a fresh account)
    await win.getByLabel('Password', { exact: true }).fill(NEW_PW);
    await signInButton(win).click();
    await expect(win.getByRole('heading', { name: 'Email OTP' })).toBeVisible({ timeout: 20_000 });
  } finally {
    await app.close();
  }
});

test('the CEO resets a member: the temporary password is shown once; the member creates a new one', async () => {
  test.setTimeout(300_000);
  const outbox = outboxOf(team.dataDir);
  const t = await setupTeam(team, { password: 'Saffron-Delta-Orchard-471', name: 'First Run Owner', bio: BIO }, [
    { email: 'mia@dev.local', name: 'Mia Member', role: 'publisher', password: 'Maple-Signal-Copper-191' },
  ]);
  const ownerApp = await launch(userDir(), team.url);
  const ownerWin = await ownerApp.firstWindow();
  try {
    await signInApp(ownerWin, OWNER_EMAIL, 'Saffron-Delta-Orchard-471', t.owner, outbox, false);
    await ownerWin.getByRole('button', { name: 'Team', exact: true }).first().click().catch(async () => {
      await ownerWin.getByRole('button', { name: 'Open menu' }).click();
      await ownerWin.getByRole('button', { name: 'Team', exact: true }).click();
    });
    await expect(ownerWin.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible({ timeout: 20_000 });
    await ownerWin.getByRole('button', { name: 'Manage Mia Member' }).click();
    await ownerWin.getByRole('button', { name: 'Reset password', exact: true }).click();
    await ownerWin.getByRole('dialog').getByRole('button', { name: 'Reset password', exact: true }).click();
    const shown = ownerWin.getByTestId('temp-password');
    await expect(shown).toBeVisible({ timeout: 20_000 });
    const temp = (await shown.innerText()).trim();
    expect(temp).toHaveLength(12);
    await expect(ownerWin.getByTestId('temp-emailed')).toHaveText('Emailed to Mia Member.');
    await ownerWin.getByRole('button', { name: 'Copy', exact: true }).click();
    expect(await ownerApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(temp);
    // shown once: hiding it removes it for good
    await ownerWin.getByRole('button', { name: 'Done, hide the password' }).click();
    await expect(ownerWin.getByTestId('temp-password')).toHaveCount(0);
    expect(tempMails('mia@dev.local', outbox)).toContain(temp);
    // the member's flow
    const member = await launch(userDir(), team.url);
    try {
      const w = await member.firstWindow();
      await w.getByRole('button', { name: 'I have a temporary password' }).click();
      await expect(w.getByRole('heading', { name: 'Use your temporary password' })).toBeVisible();
      await w.getByLabel('Username').fill('mia@dev.local');
      await w.getByLabel('Temporary password', { exact: true }).fill(temp);
      await w.getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(w.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
      await w.getByLabel('New password', { exact: true }).fill('Garden-Lamp-Ocean-382');
      await w.getByLabel('New password again').fill('Garden-Lamp-Ocean-382');
      await w.getByRole('button', { name: 'Create password', exact: true }).click();
      await expect(w.getByText('Password created. Sign in with your new password.')).toBeVisible({ timeout: 20_000 });
      await expect(w.getByLabel('Username')).toHaveValue('mia@dev.local');
      await w.getByLabel('Password', { exact: true }).fill('Garden-Lamp-Ocean-382');
      await signInButton(w).click();
      await expect(w.getByRole('heading', { name: /Email OTP|Turn on the authenticator/ })).toBeVisible({ timeout: 20_000 });
    } finally {
      await member.close();
    }
    // Account > Change password: the same checklist and gate; the button also needs the current password and an OTP
    const open = ownerWin.getByRole('button', { name: 'Account & Security', exact: true });
    if (!(await open.isVisible())) await ownerWin.getByRole('button', { name: 'Open menu' }).click();
    await open.click();
    const card = ownerWin.getByRole('region', { name: 'Change password' });
    const change = card.getByRole('button', { name: 'Change password', exact: true });
    await expect(change).toBeDisabled();
    await card.getByLabel('Current password', { exact: true }).fill('Saffron-Delta-Orchard-471');
    await card.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill('123456');
    await card.getByLabel('New password', { exact: true }).fill('weak');
    await card.getByLabel('New password again').fill('weak');
    await expect(change).toBeDisabled();
    await expect(card.locator('#ap-rules-summary')).toContainText('Add ');
    await card.getByLabel('New password', { exact: true }).fill('Saffron-Delta-Orchard-472');
    await card.getByLabel('New password again').fill('Saffron-Delta-Orchard-472');
    await expect(change).toBeEnabled();
    await card.getByLabel('New password again').fill('Saffron-Delta-Orchard-473');
    await expect(change).toBeDisabled();
  } finally {
    await ownerApp.close();
  }
});
