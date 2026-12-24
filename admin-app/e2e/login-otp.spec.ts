// The sign-in stages against cms-worker/dev.mjs, on this spec's OWN dev server (its own email OTP budget): a new
// computer needs the email OTP after the authenticator OTP, the same computer later does not; a just-used
// authenticator OTP is refused with its own sentence; the server's idle lock (over an hour) shows the lock screen; the
// 24-hour limit signs out with its own sentence; an account locked after many wrong OTPs says so, and the owner
// unlocks it from Team. The session times and the lock are set straight in the dev server's database (no waiting).
// Email OTPs: owner 2 (helper accept, the first app sign-in), publisher 2 (helper accept, the sign-in after the
// unlock). Counted failures: none.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { launch, userDir } from './support/app';
import { outboxOf } from './support/mail';
import { totp } from './support/totp';
import { signInApp, passwordAndTotp, dashboardHeading } from './support/signin';
import { shootAt } from './support/shots';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'copper-meadow-lantern-63';
const PUB_EMAIL = 'lee@dev.local';
const PUB_PW = 'quiet-harbour-pencil-28';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let pub: { secret: string; clock: { lastStep: number } };
let ownerDir = '';
let ownerApp: ElectronApplication;
let ownerWin: Page;

const db = (run: (d: DatabaseSync) => void) => {
  const d = new DatabaseSync(join(server.dataDir, 'cms.sqlite'));
  d.exec('PRAGMA busy_timeout = 5000'); // the server may be writing at this moment
  try {
    run(d);
  } finally {
    d.close();
  }
};
const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-login-otp'));
  outbox = outboxOf(server.dataDir);
  const t = await setupTeam(server, { password: OWNER_PW, name: 'Otp Spec Owner', bio: BIO }, [
    { email: PUB_EMAIL, name: 'Lee Writer', role: 'publisher', password: PUB_PW },
  ]);
  owner = t.owner;
  pub = t.members[PUB_EMAIL];
});

test.afterAll(async () => {
  await ownerApp?.close().catch(() => {});
  await server?.stop();
});

test('a new computer needs the email OTP; the same computer later does not; a just-used authenticator OTP is refused', async () => {
  test.setTimeout(240_000);
  ownerDir = userDir();
  ownerApp = await launch(ownerDir, server.url);
  ownerWin = await ownerApp.firstWindow();
  const win = ownerWin;
  await signInApp(win, OWNER_EMAIL, OWNER_PW, owner, outbox);

  // sign out and in again on the same computer: the authenticator OTP is enough
  await win.getByRole('button', { name: 'Sign out', exact: true }).first().click();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Username').fill(OWNER_EMAIL);
  await win.getByLabel('Password', { exact: true }).fill(OWNER_PW);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText('An email OTP comes next', { exact: false })).toHaveCount(0);
  await shootAt(ownerApp, win, '02a-authenticator-otp-step');
  // the OTP of the sign-in a moment ago: refused as just used, not counted. The server accepts a step one either side
  // of its own and reads "used" only inside that window, so the test never lets the 30 s boundary fall between making
  // the OTP and the server reading it: it waits until at least 5 s of the step remain. When the earlier sign-in is
  // already more than one step old (the email OTP step can wait over a minute for its resend), it signs in once more
  // now, through the app (the normal route records the step), and comes back to this step: no database write.
  const auth = win.getByRole('textbox', { name: 'Authenticator OTP', exact: true });
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 5_000) await new Promise((r) => setTimeout(r, left + 200));
  const now = Math.floor(Date.now() / 30_000);
  if (now - owner.clock.lastStep > 1) {
    await auth.fill(totp(owner.secret, now * 30));
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
    await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
    owner.clock.lastStep = now;
    await win.getByRole('button', { name: 'Sign out', exact: true }).first().click();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
    await win.getByLabel('Username').fill(OWNER_EMAIL);
    await win.getByLabel('Password', { exact: true }).fill(OWNER_PW);
    await win.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toBeVisible({ timeout: 20_000 });
  }
  await auth.fill(totp(owner.secret, owner.clock.lastStep * 30));
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByText('That authenticator OTP was just used. Wait for the next one.')).toBeVisible({ timeout: 20_000 });
  await shootAt(ownerApp, win, '04b-totp-used');
  // the next one signs in, with no email OTP step
  let step = Math.floor(Date.now() / 30_000);
  if (step <= owner.clock.lastStep) {
    await new Promise((r) => setTimeout(r, (owner.clock.lastStep + 1) * 30_000 - Date.now() + 200));
    step = Math.floor(Date.now() / 30_000);
  }
  owner.clock.lastStep = step;
  await auth.fill(totp(owner.secret, step * 30));
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('heading', { name: 'Email OTP' })).toHaveCount(0);
});

test('the server locks a session idle for over an hour: the lock screen, then the password opens it', async () => {
  const win = ownerWin;
  db((d) => d.prepare('UPDATE sessions SET seen_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)').run(Date.now() - 2 * 3600_000, OWNER_EMAIL));
  // the next request (any: a background one may come first) answers 401 locked
  await win.evaluate(() => (window as any).cms.call('me.get'));
  await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible({ timeout: 20_000 });
  await shootAt(ownerApp, win, '04c-server-locked');
  await win.getByLabel('Password', { exact: true }).fill(OWNER_PW);
  await win.getByRole('button', { name: 'Unlock' }).click();
  await expect(win.getByRole('heading', { name: 'Locked' })).toHaveCount(0, { timeout: 20_000 });
  expect(await win.evaluate(() => (window as any).cms.state())).toMatchObject({ signedIn: true, locked: false });
});

test('an account locked after many wrong OTPs says so; the owner unlocks it from Team', async () => {
  test.setTimeout(240_000);
  db((d) => d.prepare('UPDATE users SET otp_fails = 100, otp_locked_at = ? WHERE email = ?').run(Date.now(), PUB_EMAIL));
  // the owner is locked too for a moment (their open session goes on): their own row must not offer Unlock (M-1)
  db((d) => d.prepare('UPDATE users SET otp_locked_at = ? WHERE email = ?').run(Date.now(), OWNER_EMAIL));
  const pubApp = await launch(userDir(), server.url);
  try {
    const pw = await pubApp.firstWindow();
    await pw.getByLabel('Username').fill(PUB_EMAIL);
    await pw.getByLabel('Password', { exact: true }).fill(PUB_PW);
    await pw.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(pw.getByText('Locked after many wrong OTPs. Ask the Administrator to unlock it.')).toBeVisible({ timeout: 20_000 });
    await shootAt(pubApp, pw, '04d-account-locked');

    const win = ownerWin;
    await nav(win, 'Team').click();
    await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
    const row = win.getByRole('row', { name: /Lee Writer/ });
    await expect(row.getByTestId('locked-tag')).toHaveText('Locked');
    const own = win.getByRole('row', { name: /Otp Spec Owner/ });
    await expect(own.getByTestId('locked-tag')).toHaveText('Locked');
    await expect(own.getByRole('button', { name: /^Unlock/ })).toHaveCount(0);
    await expect(row.getByRole('button', { name: 'Unlock Lee Writer' })).toBeVisible();
    await shootAt(ownerApp, win, '07-team-unlock');
    db((d) => d.prepare('UPDATE users SET otp_locked_at = NULL WHERE email = ?').run(OWNER_EMAIL));
    await row.getByRole('button', { name: 'Unlock Lee Writer' }).click();
    await expect(win.getByTestId('unlock-status')).toHaveText('Lee Writer: Account unlocked. They can sign in again.');
    await expect(row.getByTestId('locked-tag')).toHaveCount(0);

    // the publisher signs in again (a new computer: the email OTP too)
    await signInApp(pw, PUB_EMAIL, PUB_PW, pub, outbox);
  } finally {
    await pubApp.close();
  }
});

test('24 hours after the full sign-in the session ends with its own sentence', async () => {
  const win = ownerWin;
  db((d) => d.prepare('UPDATE sessions SET expires_at = ? WHERE user_id = (SELECT id FROM users WHERE email = ?)').run(Date.now() - 1000, OWNER_EMAIL));
  // the next request (any: a background one may come first) answers session_ended daily
  await win.evaluate(() => (window as any).cms.call('me.get'));
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText('Signed out after 24 hours. Sign in again.')).toBeVisible();
  // the same computer signs in again with the authenticator OTP only
  await passwordAndTotp(win, OWNER_EMAIL, OWNER_PW, owner);
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
});
