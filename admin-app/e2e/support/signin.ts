// Signs in through the app's own screens: email and password, the authenticator OTP, then the email OTP when the
// server asks for it (a new computer, a removed one, or one whose last email OTP is over 30 days old). The server
// sends one email OTP a minute per person: when the last one went out less than a minute ago the app shows the
// countdown and these helpers wait for it, then press Resend.
import { expect, type Page } from '@playwright/test';
import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { codeMails, nextCode } from './mail';
import { phoneCode } from './owner';

/** What the test servers of this run wrote last in their audit logs (the newest database first), for a failure message:
 * says whether a refused sign-in reached the server and why it was refused. Never throws. */
function lastAudit(): string {
  try {
    const root = process.env.E2E_DIR;
    if (!root) return 'no E2E_DIR';
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
    const dbs = readdirSync(root)
      .map((d) => join(root, d, 'cms.sqlite'))
      .filter((f) => { try { return statSync(f).isFile(); } catch { return false; } })
      .sort((x, y) => statSync(y).mtimeMs - statSync(x).mtimeMs)
      .slice(0, 1);
    return dbs.map((f) => {
      const db = new DatabaseSync(f, { readOnly: true });
      const rows = db.prepare('SELECT at, action, detail_json FROM audit ORDER BY id DESC LIMIT 6').all() as { at: number; action: string; detail_json: string }[];
      db.close();
      return `${f}: ${rows.map((r) => `${Date.now() - r.at}ms ago ${r.action} ${r.detail_json}`).join(' | ')}`;
    }).join('\n') || 'no database';
  } catch (e) {
    return `audit unreadable: ${String(e)}`;
  }
}

type Who = { secret: string; clock: { lastStep: number } };

/** On the email OTP step: makes sure one was sent (waiting out the resend wait) and answers it. */
export async function emailOtp(win: Page, email: string, seen: number, outbox?: string): Promise<string> {
  await expect(win.getByRole('heading', { name: 'Email OTP' })).toBeVisible({ timeout: 20_000 });
  if ((await win.getByRole('textbox', { name: 'Email OTP', exact: true }).count()) === 0) {
    const resend = win.getByRole('button', { name: /^Resend/ });
    await expect(resend).toBeEnabled({ timeout: 70_000 });
    await resend.click();
    await expect(win.getByRole('textbox', { name: 'Email OTP', exact: true })).toBeVisible({ timeout: 20_000 });
  }
  return nextCode(email, seen, outbox);
}

/** Email and password, then the authenticator OTP. Leaves the app on whatever comes next. */
export async function passwordAndTotp(win: Page, email: string, password: string, who: Who, loginName = email): Promise<void> {
  await win.getByLabel('Username').fill(loginName);
  await win.getByLabel('Password', { exact: true }).fill(password);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  try {
    await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toBeVisible({ timeout: 20_000 });
  } catch (e) {
    // a refused sign-in with the right password has been seen now and then: say what the form and the server know
    const alert = await win.getByRole('alert').allInnerTexts().catch(() => []);
    const typed = await win.getByLabel('Username').inputValue().catch(() => '?');
    throw new Error(`${(e as Error).message}\n[sign-in] alert: ${JSON.stringify(alert)}; username field: ${JSON.stringify(typed)}; server audit: ${lastAudit()}`);
  }
  await win.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill(await phoneCode(who.secret, who.clock));
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
}

/** The first page after sign-in is the Dashboard (Plan 1b Task 6); its heading greets the person. */
export const dashboardHeading = (win: Page) => win.getByRole('heading', { name: 'Dashboard', exact: true, level: 1 });

/** Waits for the Dashboard (or Posts, when it was already open) and opens Posts from the menu (the drawer below 1100 px). */
export async function toPostsPage(win: Page): Promise<void> {
  const posts = win.getByRole('heading', { name: 'Posts', level: 1 });
  await expect(dashboardHeading(win).or(posts)).toBeVisible({ timeout: 20_000 });
  if (await posts.isVisible()) return;
  const item = win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Posts', exact: true });
  if (!(await item.isVisible())) await win.getByRole('button', { name: 'Open menu' }).click();
  await item.click();
  await expect(posts).toBeVisible({ timeout: 20_000 });
}

/** A full sign-in; the email OTP only when asked. Ends on Posts (opened from the Dashboard, the first page), or stays on
 * the Dashboard with `land` 'dashboard', or on whatever comes next with `land` false. */
export async function signInApp(win: Page, email: string, password: string, who: Who, outbox?: string, land: boolean | 'dashboard' = true, loginName = email): Promise<void> {
  const seen = codeMails(email, outbox).length;
  await passwordAndTotp(win, email, password, who, loginName);
  await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toHaveCount(0, { timeout: 20_000 });
  if ((await win.getByRole('heading', { name: 'Email OTP' }).count()) > 0) {
    const otp = await emailOtp(win, email, seen, outbox);
    await win.getByRole('textbox', { name: 'Email OTP', exact: true }).fill(otp);
    await win.getByRole('button', { name: 'Continue', exact: true }).click();
  }
  if (land === 'dashboard') await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  else if (land) await toPostsPage(win);
}
