// Passkeys end to end, on this spec's OWN dev server (cms-worker/dev.mjs --passkeys: passkeys on for http://localhost:<port>). The
// ceremony is done by a REAL Chromium page opened on the link the app shows, with Chromium's virtual authenticator (CDP WebAuthn:
// resident key, user verification on): add a passkey (number typed, a wrong number first), sign in with it on a new computer (then the
// email OTP), five wrong numbers, a cancelled link, the countdown running out, rename and remove with their own authenticator OTP,
// and the page's own rules (headers, strict content policy, no inline script, no third-party request). Pictures go to E2E_SHOTS.
import { test, expect, chromium, type Page, type ElectronApplication, type Browser, type CDPSession } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, codeMails, nextCode } from './support/mail';
import { signInApp } from './support/signin';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, phoneCode, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'harbour-kettle-violet-82';
const PUB_PW = 'meadow-copper-lantern-47';
const PUB_EMAIL = 'pat@dev.local';
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS ? join(process.env.E2E_SHOTS, 'passkey') : '';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;
let browser: Browser;
let page: Page;
let cdp: CDPSession;
const thirdParty: string[] = [];

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

/** `at`: a selector brought into view after each resize (so the picture shows what it is named for). */
async function shoot(name: string, at = '', w: Page = win) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const before = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize());
  for (const [width, height] of [[960, 700], [1280, 800]]) {
    await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), [width, height]);
    for (const scheme of ['light', 'dark'] as const) {
      await w.emulateMedia({ colorScheme: scheme });
      if (at) await w.locator(at).first().scrollIntoViewIfNeeded();
      await w.waitForTimeout(250);
      await w.screenshot({ path: join(SHOTS, `${name}-${width}-${scheme}.png`) });
    }
  }
  await w.emulateMedia({ colorScheme: 'light' });
  await app.evaluate(({ BrowserWindow }, s) => BrowserWindow.getAllWindows()[0].setContentSize(s[0], s[1]), before as [number, number]);
}

async function shootPage(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** The newest 8-character email OTP sent to `to`. */
function lastEmailOtp(to: string): string {
  const list = readFileSync(outbox, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { to: string; subject: string; text: string }).filter((m) => m.to === to && /one-time password/i.test(m.subject));
  const m = /^ *([A-Z0-9]{3}) ([A-Z0-9]{2}) *$/m.exec(list.at(-1)?.text ?? '');
  if (!m) throw new Error(`no email OTP for ${to}`);
  return m[1] + m[2];
}

/** A fresh authenticator OTP for the owner, as the "Confirm" box of one action. */
const otp = () => phoneCode(owner.secret, owner.clock);

async function link(): Promise<string> {
  const text = await win.getByTestId('passkey-link').textContent();
  return String(text);
}
async function number(): Promise<string> {
  return String(await win.getByTestId('passkey-number').textContent()).replace(/\s+/g, '');
}

/** Opens the app's link in the browser page and passes the passkey step; leaves the number form showing. */
async function approve(url: string) {
  await page.goto('about:blank'); // a new address that differs only by its #fragment would not load the page again
  await page.goto(url);
  await expect(page.locator('#go')).toBeEnabled({ timeout: 15_000 });
  await page.locator('#go').click();
  await expect(page.locator('#numform')).toBeVisible({ timeout: 15_000 });
}
async function typeNumber(n: string) {
  await page.locator('#number').fill(n);
  await page.locator('#confirm').click();
}

test.beforeAll(async () => {
  test.setTimeout(240_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-passkey'), {}, ['--passkeys']);
  outbox = outboxOf(server.dataDir);
  const t = await setupTeam(server, { password: OWNER_PW, name: 'Passkey Spec Owner', bio: BIO }, [{ email: PUB_EMAIL, name: 'Pat Publisher', role: 'publisher', password: PUB_PW }]);
  owner = t.owner;
  // E2E_CHROMIUM=<path>: a Chromium for the ceremony page when Playwright's own download is not on this computer (headless: no window)
  browser = await chromium.launch(process.env.E2E_CHROMIUM ? { executablePath: process.env.E2E_CHROMIUM, headless: true } : {});
  const ctx = await browser.newContext();
  page = await ctx.newPage();
  const here = new URL(server.url).port;
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!(u.hostname === 'localhost' && u.port === here) && u.protocol !== 'data:' && u.protocol !== 'about:') thirdParty.push(r.url());
  });
  cdp = await ctx.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await browser?.close().catch(() => {});
  await server?.stop();
});

test('Account shows an empty Passkeys card, and the add form asks for a name, the password and an authenticator OTP', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, OWNER_PW, owner, outbox);
  await nav('Account & Security').click();
  const card = win.getByTestId('passkeys-card');
  await expect(card.getByRole('heading', { name: 'Passkeys', level: 2 })).toBeVisible();
  await expect(win.getByTestId('passkeys-none')).toBeVisible();
  await expect(card).toContainText('stays in the device');
  await expect(card).toContainText('opens your browser on the Mayobe Bros Admin address');
  await card.scrollIntoViewIfNeeded();
  await shoot('account-empty', '[data-testid=passkeys-card]');
  await win.getByTestId('passkey-add').click();
  await expect(win.getByTestId('passkey-form')).toBeVisible();
  await win.getByTestId('passkey-form').getByRole('button', { name: 'Add a passkey' }).click();
  await expect(win.getByTestId('passkey-error')).toBeVisible();
  await shoot('account-add-form', '[data-testid=passkeys-card]');
  await checkContrast(win, '[data-testid=passkeys-card]', 'Account: Passkeys card', { roles: ['owner', 'admin', 'publisher'] });
});

test('adding a passkey: the number is shown large, the link has no number in it, a wrong number is refused, then it is added', async () => {
  test.setTimeout(240_000);
  const form = win.getByTestId('passkey-form');
  await form.getByLabel('Name for this passkey').fill('Office laptop');
  await form.getByLabel('Current password', { exact: true }).fill(OWNER_PW);
  await form.getByLabel('Authenticator OTP').fill(await otp());
  await form.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(win.getByTestId('passkey-pair')).toBeVisible({ timeout: 30_000 });
  const n = await number();
  expect(n).toMatch(/^[0-9]{6}$/);
  const url = await link();
  expect(url).toMatch(/^http:\/\/localhost:\d+\/passkey\/r#/);
  expect(url).not.toContain(n); // the number is never in the link
  await expect(win.getByTestId('passkey-qr')).toHaveAttribute('src', /^data:image\/png/);
  await expect(win.getByTestId('passkey-qr')).toHaveAttribute('data-qr-text', url);
  await expect(win.getByTestId('passkey-label')).toContainText(/\S/);
  await expect(win.getByTestId('passkey-countdown')).toHaveText(/^[01]:[0-9]{2}$/);
  await shoot('add-pairing', '[data-testid=passkey-pair]');
  await checkContrast(win, '[data-testid=passkeys-card]', 'Account: add a passkey, QR and number', { roles: ['owner', 'admin', 'publisher'] });

  // the browser page
  const first = await page.request.get(url.split('#')[0]);
  const h = first.headers();
  expect(h['content-security-policy']).toContain("default-src 'none'");
  expect(h['content-security-policy']).toContain("script-src 'self'");
  expect(h['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(h['cache-control']).toBe('no-store');
  expect(h['referrer-policy']).toBe('no-referrer');
  expect(h['x-content-type-options']).toBe('nosniff');
  expect(h['x-frame-options']).toBe('DENY');
  expect(h['x-robots-tag']).toMatch(/noindex/);
  await page.goto(url);
  await expect(page.locator('#go')).toBeEnabled({ timeout: 15_000 });
  expect(await page.locator('script:not([src])').count()).toBe(0);
  expect(await page.locator('[style]').count()).toBe(0);
  expect(await page.content()).not.toContain(n); // the number is not in the page's HTML
  expect(page.url()).not.toContain('#'); // the fragment is removed at once
  await expect(page.locator('#device')).toContainText(/\S/);
  await expect(page.locator('#warn')).toContainText('Only continue if you started this yourself');
  await shootPage('page-register');
  await page.locator('#go').click();
  await expect(page.locator('#numform')).toBeVisible({ timeout: 15_000 });
  const wrong = n === '000000' ? '111111' : '000000';
  await typeNumber(wrong);
  await expect(page.locator('#status')).toHaveAttribute('data-tone', 'bad', { timeout: 15_000 });
  await shootPage('page-wrong-number');
  await expect(page.locator('#go')).toBeVisible();
  // after a wrong number the page asks for the passkey again
  await page.locator('#go').click();
  await expect(page.locator('#numform')).toBeVisible({ timeout: 15_000 });
  await typeNumber(n);
  await expect(page.locator('#status')).toHaveAttribute('data-tone', 'ok', { timeout: 15_000 });
  await shootPage('page-done');
  await expect(win.getByTestId('passkey-status-line')).toHaveText('Passkey added.', { timeout: 30_000 });
  const row = win.getByTestId('passkey-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Office laptop');
  await expect(row).toContainText('Not used yet');
  await win.getByTestId('passkeys-card').scrollIntoViewIfNeeded();
  await shoot('account-list', '[data-testid=passkeys-card]');
  expect(thirdParty, 'the page asked only this origin').toEqual([]);
  expect(mailSubjects(OWNER_EMAIL).some((s) => /passkey/i.test(s))).toBe(true); // the owner was told
});

const mailSubjects = (to: string) =>
  readFileSync(outbox, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as { to: string; subject: string }).filter((m) => m.to === to).map((m) => m.subject);

test('signing in with the passkey on a NEW computer: QR, number, who is asking, then the email OTP, then the app opens', async () => {
  test.setTimeout(240_000);
  await app.close();
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  const btn = win.getByTestId('passkey-signin');
  await expect(btn).toBeVisible({ timeout: 20_000 });
  await shoot('signin-button');
  await btn.click();
  await expect(win.getByTestId('passkey-pair')).toBeVisible({ timeout: 20_000 });
  const n = await number();
  const url = await link();
  expect(url).toMatch(/\/passkey\/l#/);
  expect(url).not.toContain(n);
  await expect(win.getByTestId('passkey-from')).toContainText(/Chrom|Electron|browser|at /i);
  await shoot('signin-pairing');
  await shoot('signin-countdown', '[data-testid=passkey-cancel]');
  await checkContrast(win, 'main', 'Sign in with a passkey: QR, number, countdown', { roles: ['owner', 'admin', 'publisher'] });
  await page.goto('about:blank');
  await page.goto(url);
  await expect(page.locator('#warn')).toContainText('Only approve if you started this sign-in yourself');
  await expect(page.locator('#go')).toBeEnabled({ timeout: 15_000 });
  await page.locator('#go').click();
  await expect(page.locator('#numform')).toBeVisible({ timeout: 15_000 });
  const seen = codeMails(OWNER_EMAIL, outbox).length;
  await typeNumber(n);
  await expect(page.locator('#status')).toHaveAttribute('data-tone', 'ok', { timeout: 15_000 });
  // a computer this account never used: the email OTP still comes
  await expect(win.getByRole('heading', { name: 'Sign in with a passkey' })).toBeVisible();
  const field = win.getByRole('textbox', { name: 'Email OTP', exact: true });
  await expect(field).toBeVisible({ timeout: 30_000 });
  await shoot('signin-email-otp');
  await win.waitForTimeout(1500);
  if (codeMails(OWNER_EMAIL, outbox).length <= seen) {
    // the server sends one email OTP a minute: the screen says so and offers "Send it again" when the wait is over
    await expect(win.getByRole('alert')).toContainText('went out a moment ago');
    await shoot('signin-email-wait');
    const again = win.getByTestId('passkey-email-again');
    await expect(again).toBeEnabled({ timeout: 80_000 });
    await again.click();
  }
  const code = await nextCode(OWNER_EMAIL, seen, outbox);
  await field.fill(code);
  await win.getByRole('button', { name: 'Finish signing in' }).click();
  await expect(win.getByTestId('passkey-result')).toContainText('Signed in.', { timeout: 20_000 });
  await shoot('signin-signed-in');
  await expect(win.getByRole('heading', { name: 'Dashboard', exact: true, level: 1 })).toBeVisible({ timeout: 20_000 });
});

test('five wrong numbers end the sign-in: "Not approved", and a new start works', async () => {
  test.setTimeout(240_000);
  await app.close();
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await win.getByTestId('passkey-signin').click();
  await expect(win.getByTestId('passkey-pair')).toBeVisible({ timeout: 20_000 });
  const n = await number();
  const wrong = n === '000000' ? '111111' : '000000';
  const url = await link();
  await approve(url);
  for (let i = 0; i < 5; i++) {
    await typeNumber(wrong);
    await expect(page.locator('#status')).toHaveAttribute('data-tone', 'bad', { timeout: 15_000 });
    if (i < 4) {
      await page.locator('#go').click(); // the page asks for the passkey again, in place
      await expect(page.locator('#numform')).toBeVisible({ timeout: 15_000 });
    }
  }
  await expect(win.getByTestId('passkey-result')).toContainText('Not approved', { timeout: 30_000 });
  await shoot('signin-not-approved');
  await win.getByTestId('passkey-again').click();
  await expect(win.getByTestId('passkey-pair')).toBeVisible({ timeout: 20_000 });
});

test('Cancel returns to the password; a damaged or made-up link is dead on the page', async () => {
  const url = await link();
  await win.getByTestId('passkey-cancel').click();
  await expect(win.getByLabel('Username')).toBeVisible({ timeout: 20_000 });
  // the app has forgotten the poll secret, so nobody can finish that sign-in even with the link; a link with a changed
  // value answers like any unknown link, in the same plain words
  const broken = url.slice(0, -1) + (url.endsWith('a') ? 'b' : 'a');
  await page.goto('about:blank');
  await page.goto(broken);
  await expect(page.locator('#status')).toContainText('Start again in the app', { timeout: 20_000 });
  await shootPage('page-dead-link');
  await page.goto('about:blank');
  await page.goto(`${url.split('#')[0]}`); // no fragment at all
  await expect(page.locator('#status')).toContainText('Start again in the app', { timeout: 20_000 });
  await expect(page.locator('#go')).toBeDisabled();
});

test('the two minutes run out: "Timed out" and a way to start again', async () => {
  test.setTimeout(220_000);
  await win.getByTestId('passkey-signin').click();
  await expect(win.getByTestId('passkey-pair')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('passkey-countdown')).toHaveText(/^[01]:[0-9]{2}$/);
  await expect(win.getByTestId('passkey-result')).toContainText('Timed out', { timeout: 150_000 });
  await shoot('signin-timed-out');
  await expect(win.getByTestId('passkey-again')).toBeVisible();
});

test('rename and remove each ask for their own fresh authenticator OTP; the owner is told', async () => {
  test.setTimeout(240_000);
  await app.close();
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, OWNER_PW, owner, outbox);
  await nav('Account & Security').click();
  const row = win.getByTestId('passkey-row');
  await expect(row).toHaveCount(1);
  await row.getByRole('button', { name: /^Rename/ }).click();
  const form = win.getByTestId('passkey-form');
  await form.getByLabel('Name for this passkey').fill('Kitchen laptop');
  await form.getByRole('button', { name: 'Save name' }).click(); // no OTP typed: refused
  await expect(win.getByTestId('passkey-error')).toBeVisible();
  await form.getByLabel('Authenticator OTP').fill(await otp());
  await form.getByRole('button', { name: 'Save name' }).click();
  await expect(win.getByTestId('passkey-status-line')).toHaveText('Passkey renamed.', { timeout: 30_000 });
  await expect(row).toContainText('Kitchen laptop');
  await row.getByRole('button', { name: /^Remove/ }).click();
  await win.getByTestId('passkey-form').getByLabel('Authenticator OTP').fill(await otp());
  await win.getByTestId('passkey-form').getByRole('button', { name: 'Remove' }).click();
  await expect(win.getByTestId('passkey-status-line')).toHaveText('Passkey removed.', { timeout: 30_000 });
  await expect(win.getByTestId('passkeys-none')).toBeVisible();
  expect(mailSubjects(OWNER_EMAIL).filter((s) => /passkey/i.test(s)).length).toBeGreaterThanOrEqual(2);
});

test('Team > Manage shows a member\'s passkeys (none here) and never the owner\'s', async () => {
  await nav('Team').click();
  await win.getByRole('button', { name: /^Manage Pat/ }).click();
  await expect(win.getByTestId('team-passkeys')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('team-passkeys-none')).toBeVisible();
  await win.getByTestId('team-passkeys').scrollIntoViewIfNeeded();
  await shoot('team-passkeys', '[data-testid=team-passkeys]');
  await checkContrast(win, '[data-testid=team-passkeys]', 'Team: passkeys of a member', { roles: ['owner', 'admin', 'publisher'], heading: false });
});
