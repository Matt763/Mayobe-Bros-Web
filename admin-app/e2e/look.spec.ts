// The restyled screens (Plan 1b Task 3), on this spec's OWN dev server: owner, admin and publisher are set up over HTTP
// (one code email each), then each signs in to the app once.
//
// Contrast: on the sign-in, invite and OTP screens and on every screen of the owner (Posts, Team, Activity, Account &
// Security, Author profile, a question dialog, the lock) and of admin and publisher (Posts, Account & Security, Author
// profile), in light and in dark, the computed colour of the H1 and of every piece of text
// is read with getComputedStyle and checked against the background it sits on, composited the way the browser does
// (each translucent layer over the next, down to the page colour), at its worst over the brightest mesh pool: 4.5:1
// (3:1 for large text). Icons, field edges and the DRAWN focus ring of every focusable thing are held to 3:1 the same
// way (support/contrast.ts).
//
// The editor (Plan 1b Task 4) is measured the same way for all three: a new post, the panel hidden, the preview side
// by side and in its drawer, a live post. The Dashboard and the calendar (Plan 1b Task 6) too: this month (the draft
// chips), November 2026 (published chips and an exam season), and for the owner a failed publish (Needs you and the
// bell's panel; the fake GitHub's run for a made-up commit fails through its dev-only control).
//
// Pictures of every screen for owner, admin and publisher, light and dark, at 1440 x 900 and 1000 x 700, go to
// E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp, toPostsPage, dashboardHeading } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, phoneCode, OWNER_EMAIL } from './support/owner';
import { emailOtp } from './support/signin';
import { codeMails } from './support/mail';
import { checkContrast, checkForced, loaderGallery, splashCopy } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const LONG_NAME = 'Mwanaisha Abdallah Kassimu Mbaga Ngowi Mwakyembe Shirima Lyi';
const OWNER_PW = 'amber-signal-orchard-72';
const ADMIN = { email: 'baraka@dev.local', name: 'Baraka Admin', role: 'admin' as const, password: 'granite-harbor-willow-19' };
const PUB = { email: 'neema@dev.local', name: 'Neema Publisher', role: 'publisher' as const, password: 'cedar-lantern-meadow-46' };
const SHOTS = process.env.E2E_SHOTS;

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

async function size(app: ElectronApplication, width: number, height: number) {
  const win = await app.firstWindow();
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}

/** Light and dark at 1440 x 900 and 1000 x 700 (the drawer width); back to 1440 x 900, light. */
async function shoot(app: ElectronApplication, win: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const [w, h] of [[1440, 900], [1000, 700]] as const) {
    await size(app, w, h);
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await win.waitForTimeout(450);
      await win.screenshot({ path: join(SHOTS, `${name}-${w}-${scheme}.png`) });
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await size(app, 1440, 900);
}

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app, 1440, 900);
  await signInApp(win, email, password, who, outbox);
  return { app, win };
}

/** Like start(), but measures the authenticator OTP and email OTP screens (brand theme) on the way. */
async function startMeasured(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app, 1440, 900);
  const seen = codeMails(email, outbox).length;
  await win.getByLabel('Username').fill(email);
  await win.getByLabel('Password', { exact: true }).fill(password);
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toBeVisible({ timeout: 20_000 });
  await checkContrast(win, 'main.screen', 'Authenticator OTP');
  await shoot(app, win, 'authenticator-otp');
  await win.getByRole('textbox', { name: 'Authenticator OTP', exact: true }).fill(await phoneCode(who.secret, who.clock));
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Authenticator OTP' })).toHaveCount(0, { timeout: 20_000 });
  await expect(win.getByRole('heading', { name: 'Email OTP' })).toBeVisible({ timeout: 20_000 }); // a new computer
  const otp = await emailOtp(win, email, seen, outbox);
  await checkContrast(win, 'main.screen', 'Email OTP');
  await shoot(app, win, 'email-otp');
  await win.getByRole('textbox', { name: 'Email OTP', exact: true }).fill(otp);
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await toPostsPage(win);
  return { app, win };
}

/** The editor (Plan 1b Task 4) for one person: a new post, the panel hidden, both preview places, a live post. */
async function editorPass(app: ElectronApplication, win: Page, tag: string) {
  await openPage(win, 'Posts', 'Posts');
  await expect(win.getByRole('table', { name: 'Posts' }).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await expect(win.getByRole('toolbar', { name: 'Formatting' })).toBeVisible();
  await checkContrast(win, 'main.page', `Editor, new post (${tag})`);
  await shoot(app, win, `${tag}-editor-new`);
  await win.getByLabel('Title', { exact: true }).fill(`Habari za leo (${tag}): mpango wa wiki ya kujisomea kwa wanafunzi wa kidato cha nne na cha sita`);
  await win.getByRole('textbox', { name: 'Text', exact: true }).click();
  await win.keyboard.type('## First part\n\nA short body with **bold** words and a [source](https://example.org).');
  if (tag !== 'publisher') {
    // the publish dialog (owner and admin; this short post has errors and warnings): Plan 1b Task 9
    await win.getByRole('button', { name: 'Publish', exact: true }).click();
    const pd = win.getByRole('dialog', { name: /^Publish “/ });
    await expect(pd.getByRole('heading', { name: 'Errors (the build would stop)' })).toBeVisible();
    await checkContrast(win, 'dialog[open]', `Publish dialog (${tag})`);
    await shoot(app, win, `${tag}-publish-dialog`);
    await pd.getByRole('button', { name: 'Cancel' }).click();
    await expect(pd).toHaveCount(0);
  }
  await win.getByRole('button', { name: 'Hide panel' }).click();
  await expect(win.locator('#side-panel')).toBeHidden();
  await checkContrast(win, 'main.page', `Editor, panel hidden (${tag})`);
  await shoot(app, win, `${tag}-editor-panel-hidden`);
  await win.getByRole('button', { name: 'Show panel' }).click();
  await win.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(win.locator('iframe[title="Preview of the article"]')).toBeVisible();
  await checkContrast(win, 'main.page', `Editor, preview side by side (${tag})`);
  await shoot(app, win, `${tag}-editor-preview-side`);
  await win.getByRole('group', { name: 'Preview place' }).getByRole('button', { name: 'Drawer' }).click();
  await expect(win.getByRole('dialog', { name: 'Preview' })).toBeVisible();
  await checkContrast(win, 'dialog[open]', `Editor, preview drawer (${tag})`);
  await shoot(app, win, `${tag}-editor-preview-drawer`);
  await win.keyboard.press('Escape');
  await expect(win.getByRole('dialog', { name: 'Preview' })).toHaveCount(0);
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'All posts' }).click();
  // a live post: "Edit post", its address locked
  const posts = win.getByRole('table', { name: 'Posts' });
  await expect(posts.getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  if (tag === 'publisher') {
    // a publisher edits only their own drafts: reopen the one just written (its address is still free)
    await win.getByLabel('Search posts').fill(`(${tag})`);
    await posts.getByRole('button', { name: /\(publisher\)/ }).first().click();
    await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByLabel('Slug')).toBeEnabled();
  } else {
    await win.getByLabel('Search posts').fill('internship');
    await posts.getByRole('button', { name: /internship/i }).first().click();
    await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
    await expect(win.getByLabel('Slug')).toBeDisabled();
  }
  await checkContrast(win, 'main.page', `Editor, live post (${tag})`);
  await shoot(app, win, `${tag}-editor-edit`);
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });
}

/** The Ctrl+K palette (Plan 1b Task 5) with results and with none, and the shortcuts list, for one person. */
/** The shell on every screen (Task 9 fix round 1): the top bar and the open sidebar at 1440, then the drawer at 1000 px
 * opened with the menu button: drawn text, icons, edges, focus indicators, names and 24 px targets, light and dark. */
async function shellPass(app: ElectronApplication, win: Page, tag: string) {
  await checkContrast(win, '.shell > .topbar, .shell aside.side', `Shell, sidebar open (${tag})`, { heading: false });
  await size(app, 1000, 700);
  const menu = win.locator('.topbar button[aria-controls="app-sidebar"]');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await menu.click();
  await expect(menu).toHaveAttribute('aria-expanded', 'true');
  await expect(win.locator('aside.side.drawer')).toBeVisible();
  await checkContrast(win, '.shell > .topbar, .shell aside.side', `Shell, drawer open at 1000 px (${tag})`, { heading: false });
  if (SHOTS) await win.screenshot({ path: join(SHOTS, `${tag}-drawer-1000.png`) });
  await win.keyboard.press('Escape');
  await expect(menu).toHaveAttribute('aria-expanded', 'false');
  await size(app, 1440, 900);
}

async function palettePass(app: ElectronApplication, win: Page, tag: string) {
  await win.locator('main.page h1').first().focus();
  await win.keyboard.press('Control+k');
  const pal = win.getByRole('dialog', { name: 'Command palette' });
  await expect(pal).toBeVisible();
  await pal.getByRole('combobox').fill('po');
  await expect(pal.getByRole('option').first()).toBeVisible();
  await checkContrast(win, 'dialog[open]', `Palette (${tag})`);
  await shoot(app, win, `${tag}-palette`);
  await pal.getByRole('combobox').fill('zzqx nothing here');
  await expect(pal.getByText('No match.', { exact: true }).first()).toBeVisible();
  await checkContrast(win, 'dialog[open]', `Palette, no match (${tag})`);
  await shoot(app, win, `${tag}-palette-none`);
  await win.keyboard.press('Escape');
  await expect(pal).toHaveCount(0);
  await win.locator('main.page h1').first().focus();
  await win.keyboard.press('?');
  const help = win.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(help).toBeVisible();
  await checkContrast(win, 'dialog[open]', `Keyboard shortcuts (${tag})`);
  await shoot(app, win, `${tag}-shortcuts`);
  await win.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
}

/** The share pack and "Link to a post" (Plan 1b Task 8) for one person, after editorPass (which leaves their own draft):
 * a published row's Share pack dialog; in their own draft the Link to a post dialog and a link to no published post in
 * the Checks card; for owner and admin also the Share pack card in a published post's right panel. */
async function sharePass(app: ElectronApplication, win: Page, tag: string) {
  const posts = win.getByRole('table', { name: 'Posts' });
  await expect(posts.getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Search posts').fill('internship');
  await win.getByRole('button', { name: /^Share pack for /i }).first().click();
  const pack = win.getByRole('dialog', { name: 'Share pack' });
  await expect(pack.getByTestId('share-whatsapp')).toBeVisible({ timeout: 15_000 });
  await checkContrast(win, 'dialog[open]', `Share pack dialog (${tag})`);
  await shoot(app, win, `${tag}-share-row`);
  await win.keyboard.press('Escape');
  await expect(pack).toHaveCount(0);

  await win.getByLabel('Search posts').fill(`(${tag})`);
  await posts.locator('button.t-btn', { hasText: `(${tag})` }).first().click();
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
  const body = win.getByRole('textbox', { name: 'Text', exact: true });
  await body.click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\nSee [an old page](/post/educational/study-tips/an-address-that-is-not-there/).');
  const checks = win.getByRole('region', { name: 'Checks' });
  await expect(checks.getByRole('heading', { name: 'Links to posts' })).toBeVisible();
  await checks.getByRole('heading', { name: 'Links to posts' }).scrollIntoViewIfNeeded();
  await checkContrast(win, 'main.page', `Editor, link to no published post (${tag})`);
  await shoot(app, win, `${tag}-editor-links-warning`);
  await body.click();
  await win.keyboard.press('Control+Shift+L');
  const links = win.getByRole('dialog', { name: 'Link to a post' });
  await expect(links.getByRole('option').first()).toBeVisible();
  await checkContrast(win, 'dialog[open]', `Link to a post (${tag})`);
  await shoot(app, win, `${tag}-links-dialog`);
  await links.getByRole('combobox').fill('zzqx nothing here');
  await expect(links.getByText('No published post matches. Try other words.')).toBeVisible();
  await checkContrast(win, 'dialog[open]', `Link to a post, no match (${tag})`);
  await win.keyboard.press('Escape');
  await expect(links).toHaveCount(0);
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });

  if (tag !== 'publisher') {
    await win.getByLabel('Search posts').fill('internship');
    await posts.locator('button.t-btn', { hasText: /internship/i }).first().click();
    await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
    const head = win.locator('#side-panel').getByRole('heading', { name: 'Share pack', level: 2 });
    await expect(head).toBeVisible();
    await head.scrollIntoViewIfNeeded();
    await checkContrast(win, 'main.page', `Editor, share pack card (${tag})`);
    await shoot(app, win, `${tag}-editor-share`);
    await win.getByRole('button', { name: 'All posts' }).click();
    await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });
  }
  await win.getByLabel('Search posts').fill('');
}

/** The Dashboard and the calendar (Plan 1b Task 6) for one person, after editorPass (which leaves a draft today). */
async function insightPass(app: ElectronApplication, win: Page, tag: string) {
  await nav(win, 'Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  await expect(win.locator('.stat .value').first()).toHaveText(/^\d+$/, { timeout: 20_000 });
  // the three dot colours are measured (the legend always shows all three)
  expect(await win.locator('main.page .legend [data-mark]').count()).toBe(3);
  await checkContrast(win, 'main.page', `Dashboard (${tag})`);
  await shoot(app, win, `${tag}-dashboard`);
  await openPage(win, 'Calendar', 'Calendar');
  await expect(win.locator('.grid .chip.draft').first()).toBeVisible({ timeout: 20_000 });
  await checkContrast(win, 'main.page', `Calendar (${tag})`);
  await shoot(app, win, `${tag}-calendar`);
  const month = win.locator('#cal-title');
  for (let i = 0; i < 36 && (await month.textContent()) !== 'November 2026'; i++) {
    const [y, m] = [Number((await month.textContent())!.slice(-4)), (await month.textContent())!.split(' ')[0]];
    const before = y < 2026 || (y === 2026 && ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October'].includes(m));
    await win.getByRole('button', { name: before ? 'Next month' : 'Previous month' }).click();
  }
  await expect(month).toHaveText('November 2026');
  await expect(win.locator('.grid .chip.published').first()).toBeVisible();
  await expect(win.locator('.grid .chip.exam').first()).toBeVisible();
  await checkContrast(win, 'main.page', `Calendar, November 2026 (${tag})`);
  await shoot(app, win, `${tag}-calendar-november`);
}

/** The quality report and (owner, admin) AdSense readiness (Plan 1b Task 7). For the owner one post file fails to read
 * (the dev server's fail-file control), so the failed row with Retry is measured too. */
async function qualityPass(app: ElectronApplication, win: Page, tag: string) {
  const failOne = tag === 'owner';
  const failing = (path: string | null) =>
    fetch(`${server.url}/__dev/github/fail-file`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path }) });
  if (failOne) expect((await failing('content/posts/how-to-find-an-internship-in-tanzania-real-or-fake.md')).status).toBe(200);
  await openPage(win, 'Quality', 'Quality report');
  await win.getByRole('button', { name: /^(Run report|Run again)$/ }).click();
  await expect(win.getByTestId('quality-progress')).toHaveText(/^Done: /, { timeout: 600_000 });
  if (failOne) await expect(win.locator('tbody tr.failed')).toHaveCount(1);
  await checkContrast(win, 'main.page', `Quality report (${tag})`);
  await shoot(app, win, `${tag}-quality`);
  if (failOne) expect((await failing(null)).status).toBe(200);
  if (tag === 'publisher') {
    await expect(nav(win, 'AdSense readiness')).toHaveCount(0);
    return;
  }
  await openPage(win, 'AdSense readiness', 'AdSense readiness');
  await expect(win.getByTestId('ready-summary')).toHaveText(/ of 9 checks pass\./, { timeout: 20_000 });
  await checkContrast(win, 'main.page', `AdSense readiness (${tag})`);
  await shoot(app, win, `${tag}-readiness`);
}

/** A failed publish for the owner: this computer's note of a made-up commit whose fake run fails. */
async function alertPass(app: ElectronApplication, win: Page) {
  const oid = 'f'.repeat(40);
  await win.evaluate(async (o) => {
    const r = await (window as any).cms.call('me.get');
    localStorage.setItem('mb-admin-last-publish', JSON.stringify({ [r.data.id]: { last: { oid: o, title: 'A post whose build failed', slug: 'a-post-whose-build-failed', at: Date.now() } } }));
  }, oid);
  const res = await fetch(`${server.url}/__dev/github/run`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sha: oid, state: 'failure' }) });
  expect(res.status).toBe(200);
  await nav(win, 'Dashboard').click();
  await expect(win.getByTestId('needs-you')).toBeVisible({ timeout: 20_000 });
  await checkContrast(win, 'main.page', 'Dashboard, Needs you');
  await shoot(app, win, 'owner-dashboard-needs-you');
  await win.getByRole('button', { name: 'Notifications' }).click();
  await checkContrast(win, '.bell', 'The bell, its count and its panel');
  await shoot(app, win, 'owner-bell');
  await win.keyboard.press('Escape');
  await win.evaluate(() => localStorage.removeItem('mb-admin-last-publish'));
}

async function openPage(win: Page, name: string, heading: string) {
  await nav(win, name).click();
  await expect(win.getByRole('heading', { name: heading, level: 1 })).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-look'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: LONG_NAME, bio: BIO }, [ADMIN, PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

test('sign-in (brand theme): the centred glass card passes contrast in light and dark', async () => {
  test.setTimeout(150_000);
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app, 1440, 900);
  await checkContrast(win, 'main.screen', 'Sign in');
  await shoot(app, win, 'signin');
  await win.getByRole('button', { name: 'I have an invitation key' }).click();
  await expect(win.getByRole('heading', { name: 'Accept your invite' })).toBeVisible();
  await checkContrast(win, 'main.screen', 'Accept your invite');
  await shoot(app, win, 'invite');
  // the launch splash's words ("Mayobe Bros", "Admin") over its own background, light and dark and forced colours
  // (the copy as built; every other spec launches with the splash off)
  const built = readFileSync(fileURLToPath(new URL('../out/renderer/index.html', import.meta.url)), 'utf8');
  const splash = built.slice(built.indexOf('<div id="splash"'), built.indexOf('<div id="app"')).trim();
  expect(splash).toContain('Mayobe Bros');
  const root = await splashCopy(win, splash);
  await checkContrast(win, root, 'Splash', { heading: false });
  await checkForced(win, root, 'Splash');
  await win.evaluate(() => document.getElementById('splash')?.remove());
  // the boot wait under the splash (its "Loading…" shows only when the splash had to leave first): the brand theme
  const g = await loaderGallery(win, 'main.screen');
  await checkContrast(win, g, 'Loaders on the sign-in screen (brand)', { heading: false });
  await win.evaluate(() => document.getElementById('mb-loaders')?.remove());
  await app.close();
});

test('owner: every screen passes contrast in light and dark; pictures of each', async () => {
  test.setTimeout(720_000);
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  const posts = win.getByRole('table', { name: 'Posts' });
  await expect(posts.getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  // the status chips, the density toggle remembered
  await expect(win.getByRole('group', { name: 'Show' }).getByRole('button', { name: 'All', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await checkContrast(win, 'main.page', 'Posts');
  // every loader label where loaders sit (on the page, in a card, inline, in a button): owner, admin and publisher,
  // light and dark (six variants), and forced colours
  const loaders = await loaderGallery(win);
  await checkContrast(win, loaders, 'Loaders', { roles: ['admin', 'publisher'], heading: false });
  await checkForced(win, loaders, 'Loaders');
  await win.evaluate(() => document.getElementById('mb-loaders')?.remove());
  await shoot(app, win, 'owner-posts');
  await shellPass(app, win, 'owner');
  await win.getByRole('button', { name: 'Compact rows' }).click();
  await expect(win.getByRole('button', { name: 'Compact rows' })).toHaveAttribute('aria-pressed', 'true');
  expect(await win.evaluate(() => localStorage.getItem('mb-admin-density'))).toBe('compact');
  await shoot(app, win, 'owner-posts-compact');
  await win.getByRole('button', { name: 'Comfortable rows' }).click();

  // the More menu and a question dialog
  const more = win.getByRole('button', { name: /^More actions for / }).first();
  await more.click();
  await win.getByRole('button', { name: /^Delete / }).first().click();
  const ask = win.getByRole('dialog');
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await checkContrast(win, 'dialog[open]', 'Delete question');
  await shoot(app, win, 'owner-confirm');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(more).toBeFocused();
  // More is a disclosure (aria-expanded, no aria-haspopup); Tab out of its last button goes on in the page's order
  await expect(more).not.toHaveAttribute('aria-haspopup', /.*/);
  await more.click();
  await expect(more).toHaveAttribute('aria-expanded', 'true');
  await expect(win.getByRole('button', { name: /^Unpublish / }).first()).toBeFocused();
  await win.keyboard.press('Tab');
  await expect(win.getByRole('button', { name: /^Delete / }).first()).toBeFocused();
  // read-only posts above it have no More, so it need not be the first row
  const rowNow = await more.evaluate((b) => [...document.querySelectorAll('table tbody tr')].indexOf(b.closest('tr')!));
  await win.keyboard.press('Tab');
  await expect(win.locator('#post-menu')).toHaveCount(0);
  await expect(more).toHaveAttribute('aria-expanded', 'false');
  expect(await win.evaluate(() => [...document.querySelectorAll('table tbody tr')].indexOf(document.activeElement?.closest('tr') as HTMLTableRowElement))).toBe(rowNow + 1);

  for (const [menu, heading, name] of [
    ['Team', 'Team', 'owner-team'],
    ['Activity', 'Activity', 'owner-activity'],
    ['Account & Security', 'Account & Security', 'owner-account'],
    ['Author profile', 'Author profile', 'owner-profile'],
  ] as const) {
    await openPage(win, menu, heading);
    await checkContrast(win, 'main.page', heading);
    await shoot(app, win, name);
    if (menu === 'Account & Security') {
      // the setup step (the same PhoneStep as first-run setup): open it, measure, cancel
      await win.locator('#na-pw').fill(OWNER_PW);
      await win.locator('#na-otp').fill(await phoneCode(team.owner.secret, team.owner.clock));
      await win.locator('section[aria-labelledby="na-title"]').getByRole('button', { name: 'Continue', exact: true }).click();
      await expect(win.getByRole('heading', { name: 'Set up a new authenticator', level: 2 })).toBeVisible({ timeout: 20_000 });
      await expect(win.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();
      await checkContrast(win, 'main.page', 'Set up a new authenticator');
      await shoot(app, win, 'owner-new-authenticator');
      await win.getByRole('button', { name: 'Cancel', exact: true }).click();
      await expect(win.locator('#na-pw')).toBeVisible({ timeout: 20_000 });
    }
  }

  await editorPass(app, win, 'owner');
  await palettePass(app, win, 'owner');
  await sharePass(app, win, 'owner');
  await alertPass(app, win);
  await insightPass(app, win, 'owner');
  await qualityPass(app, win, 'owner');

  // the lock screen (brand theme over the open page)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('app:locked'));
  await expect(win.getByRole('heading', { name: 'Locked' })).toBeVisible({ timeout: 20_000 });
  await checkContrast(win, '.lock', 'Locked');
  await shoot(app, win, 'owner-locked');
  await app.close();
});

test('admin and publisher: pictures of their screens, the publisher sees no Unpublish or Delete', async () => {
  test.setTimeout(900_000);
  for (const [who, tag] of [[ADMIN, 'admin'], [PUB, 'publisher']] as const) {
    const { app, win } = tag === 'admin' ? await startMeasured(who.email, who.password, team.members[who.email]) : await start(who.email, who.password, team.members[who.email]);
    await expect(win.getByRole('table', { name: 'Posts' }).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
    if (tag === 'publisher') await expect(win.getByRole('button', { name: /^More actions for / })).toHaveCount(0);
    await checkContrast(win, 'main.page', `Posts (${tag})`);
    await shoot(app, win, `${tag}-posts`);
    await shellPass(app, win, tag);
    for (const [menu, heading] of [['Account & Security', 'Account & Security'], ['Author profile', 'Author profile']] as const) {
      await openPage(win, menu, heading);
      await checkContrast(win, 'main.page', `${heading} (${tag})`);
      await shoot(app, win, `${tag}-${heading === 'Author profile' ? 'profile' : 'account'}`);
    }
    await editorPass(app, win, tag);
    await palettePass(app, win, tag);
    await sharePass(app, win, tag);
    await insightPass(app, win, tag);
    await qualityPass(app, win, tag);
    await app.close();
  }
});
