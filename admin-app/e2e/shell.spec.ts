// The shell end to end (Plan 1b Task 2), on this spec's OWN dev server: owner, admin and publisher are set up over HTTP
// by a helper (one code email each), then each signs in to the app once (one more each; the limit is 5 an hour).
//
// Owner: the FULL ACCESS strip and the CEO badge (never clipped), a 60-character name that does not widen the 256 px
// sidebar, the rail (64 px, items keep their names) surviving a reload, and at 1000 x 700 the drawer: opened from the
// menu button, Tab stays inside, Esc closes it and focus returns to the menu button. Admin and publisher: their badge
// and menu. Pictures (light and dark at 1440 x 900, the drawer at 1000 x 700) go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp, dashboardHeading } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const LONG_NAME = 'Mwanaisha Abdallah Kassimu Mbaga Ngowi Mwakyembe Shirima Lyi'; // 60 characters, the profile maximum
const OWNER_PW = 'quartz-meadow-lantern-58';
const ADMIN = { email: 'asha@dev.local', name: 'Asha Admin', role: 'admin' as const, password: 'copper-willow-harbor-31' };
const PUB = { email: 'pili@dev.local', name: 'Pili Publisher', role: 'publisher' as const, password: 'velvet-canyon-signal-64' };
const SHOTS = process.env.E2E_SHOTS;

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const side = (win: Page) => win.locator('#app-sidebar');
const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

async function size(app: ElectronApplication, width: number, height: number) {
  const win = await app.firstWindow();
  // only once the window is shown (a resize before ready-to-show leaves it without frames)
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}

async function shoot(win: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(500);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function signIn(win: Page, email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  // lands on the Dashboard, then opens Posts (support/signin.ts)
  await signInApp(win, email, password, who, outbox);
}

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(app, 1440, 900);
  await signIn(win, email, password, who);
  return { app, win };
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-shell'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: LONG_NAME, bio: BIO }, [ADMIN, PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

let ownerApp: ElectronApplication;
let ownerWin: Page;

test('owner: FULL ACCESS, the CEO badge whole, a 60-character name inside a 256 px sidebar', async () => {
  test.setTimeout(150_000);
  ({ app: ownerApp, win: ownerWin } = await start(OWNER_EMAIL, OWNER_PW, team.owner));
  const win = ownerWin;
  await expect(side(win).getByText('Full access')).toBeVisible();
  const badge = win.getByTestId('role-badge');
  await expect(badge).toHaveText('CEO');
  const b = await badge.boundingBox();
  const vw = await win.evaluate(() => window.innerWidth);
  expect(b && b.x >= 0 && b.x + b.width <= vw).toBe(true);
  expect(await badge.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  // the long name: truncated with its full text in a tooltip, the sidebar keeps its width
  const name = side(win).locator('.who-name');
  await expect(name).toHaveAttribute('title', LONG_NAME);
  expect(Math.round((await side(win).boundingBox())!.width)).toBe(256);
  expect(await name.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  // the owner's menu: every built page, Configuration included
  for (const n of ['Dashboard', 'Posts', 'Calendar', 'Team', 'Activity', 'Settings', 'Account & Security', 'Author profile']) await expect(nav(win, n)).toBeVisible();
  // signInApp opens Posts after landing (the Dashboard as the first page is checked in dashboard.spec)
  await expect(nav(win, 'Posts')).toHaveAttribute('aria-current', 'page');
  await expect(win.getByRole('link', { name: 'Visit site' })).toHaveAttribute('href', 'https://mayobebros.com/');
  await expect(win.getByText('Live', { exact: true })).toBeVisible();
  await shoot(win, 'owner-1440');
});

test('owner: the rail (64 px, names kept) survives a reload, then opens again', async () => {
  const win = ownerWin;
  await win.getByRole('button', { name: 'Collapse menu' }).click();
  await expect.poll(async () => Math.round((await side(win).boundingBox())!.width)).toBe(64);
  await expect(nav(win, 'Team')).toHaveAttribute('title', 'Team');
  // FULL ACCESS keeps its words for screen readers in the rail (visually hidden, not display: none)
  await expect(side(win).getByText('Full access')).toHaveCount(1);
  expect(await side(win).locator('.ftext').evaluate((el) => getComputedStyle(el).display)).not.toBe('none');
  await expect(side(win).locator('.full')).toMatchAriaSnapshot('- paragraph: Full access');
  await nav(win, 'Team').click();
  await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  await win.reload();
  await expect(win.getByRole('heading', { name: 'Team', level: 1 }).or(dashboardHeading(win))).toBeVisible({ timeout: 20_000 });
  await expect.poll(async () => Math.round((await side(win).boundingBox())!.width)).toBe(64);
  await expect(win.getByRole('button', { name: 'Expand menu' })).toHaveAttribute('aria-expanded', 'false');
  await win.getByRole('button', { name: 'Expand menu' }).click();
  await expect.poll(async () => Math.round((await side(win).boundingBox())!.width)).toBe(256);
  // Author profile (split out of Account): the profile form, the heading focused
  await nav(win, 'Author profile').click();
  await expect(win.getByRole('heading', { name: 'Author profile', level: 1 })).toBeFocused();
  await expect(win.getByLabel('Name', { exact: true })).toHaveValue(LONG_NAME);
});

test('owner: a theme choice survives a reload (main is the one source of truth): renderer, theme.json and window agree', async () => {
  const win = ownerWin;
  const app = ownerApp;
  const file = join(await app.evaluate(({ app: a }) => a.getPath('userData')), 'theme.json');
  const radio = (n: string) => side(win).getByRole('radio', { name: n, exact: true });
  const native = () => app.evaluate(({ nativeTheme, BrowserWindow }) => ({ source: nativeTheme.themeSource, bg: BrowserWindow.getAllWindows()[0].getBackgroundColor().toLowerCase() }));
  // Light first (so the launch's own choice, whatever it was, is not what we switch to), then a reload, then Dark
  for (const pref of ['light', 'dark'] as const) {
    // the label is what a person clicks (the radio itself sits under its words)
    await side(win).locator('fieldset.seg label', { hasText: pref === 'light' ? 'Light' : 'Dark' }).click();
    await expect(win.locator('html')).toHaveAttribute('data-mode', pref);
    await expect.poll(() => readFileSync(file, 'utf8')).toBe(JSON.stringify({ pref }));
    await win.reload();
    await expect(dashboardHeading(win).or(win.getByRole('heading', { level: 1 }).first())).toBeVisible({ timeout: 20_000 });
    // the renderer started from main's CURRENT choice, not from what the window was opened with
    await expect(win.locator('html')).toHaveAttribute('data-mode', pref);
    await expect(radio(pref === 'light' ? 'Light' : 'Dark')).toBeChecked();
    expect(await win.evaluate(() => [localStorage.getItem('mb-admin-theme'), (window as unknown as { mayobe: { theme: string } }).mayobe.theme])).toEqual([pref, pref]);
    expect(readFileSync(file, 'utf8')).toBe(JSON.stringify({ pref }));
    expect(await native()).toEqual({ source: pref, bg: pref === 'dark' ? '#070d2b' : '#f4f7fc' });
  }
  // the default menu (Reload, the developer tools) is gone on Windows and Linux
  expect(await app.evaluate(({ Menu }) => Menu.getApplicationMenu() === null)).toBe(process.platform !== 'darwin');
  // back to System for the tests after this one
  await side(win).locator('fieldset.seg label', { hasText: 'System' }).click();
  await expect.poll(() => readFileSync(file, 'utf8')).toBe(JSON.stringify({ pref: 'system' }));
});

test('owner at 1000 x 700: the drawer keeps focus inside, Esc closes it, focus returns to the menu button', async () => {
  const win = ownerWin;
  await size(ownerApp, 1000, 700);
  await expect(side(win)).toBeHidden();
  const menu = win.getByRole('button', { name: 'Open menu' });
  await menu.focus();
  await win.keyboard.press('Enter');
  const drawer = win.getByRole('dialog', { name: 'Menu' });
  await expect(drawer).toBeVisible();
  await expect.poll(() => win.evaluate(() => !!document.activeElement?.closest('#app-sidebar'))).toBe(true);
  for (let i = 0; i < 25; i++) {
    await win.keyboard.press(i % 7 === 6 ? 'Shift+Tab' : 'Tab');
    expect(await win.evaluate(() => !!document.activeElement?.closest('#app-sidebar')), `tab ${i}`).toBe(true);
  }
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    for (const scheme of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: scheme });
      await win.waitForTimeout(500);
      await win.screenshot({ path: join(SHOTS, `owner-1000-drawer-${scheme}.png`) });
    }
    await win.emulateMedia({ colorScheme: 'light' });
  }
  await win.keyboard.press('Escape');
  await expect(side(win)).toBeHidden();
  await expect(win.getByRole('button', { name: 'Open menu' })).toBeFocused();
  // the scrim closes it too, and choosing a page closes it and opens the page
  await win.getByRole('button', { name: 'Open menu' }).click();
  await expect(drawer).toBeVisible();
  await win.mouse.click(800, 400);
  await expect(side(win)).toBeHidden();
  await win.getByRole('button', { name: 'Open menu' }).click();
  await nav(win, 'Activity').click();
  await expect(win.getByRole('heading', { name: 'Activity', level: 1 })).toBeVisible();
  await expect(side(win)).toBeHidden();
  // choosing the page already open: the drawer closes and focus lands on the page heading, never on <body>
  await win.getByRole('button', { name: 'Open menu' }).click();
  await nav(win, 'Activity').click();
  await expect(side(win)).toBeHidden();
  await expect(win.getByRole('heading', { name: 'Activity', level: 1 })).toBeFocused();
  await size(ownerApp, 1440, 900);
  await expect.poll(async () => Math.round((await side(win).boundingBox())?.width ?? 0)).toBe(256);
});

test('admin: the ADMIN badge, no Team or Activity, no FULL ACCESS', async () => {
  test.setTimeout(150_000);
  const { win } = await start(ADMIN.email, ADMIN.password, team.members[ADMIN.email]);
  await expect(win.getByTestId('role-badge')).toHaveText('ADMIN');
  await expect(side(win).getByText('Full access')).toHaveCount(0);
  await expect(nav(win, 'Team')).toHaveCount(0);
  await expect(nav(win, 'Activity')).toHaveCount(0);
  await expect(nav(win, 'Settings')).toHaveCount(0); // the key vault is the owner's only
  await expect(nav(win, 'Account & Security')).toBeVisible();
  await shoot(win, 'admin-1440');
});

test('publisher: the PUBLISHER badge and the publisher menu', async () => {
  test.setTimeout(150_000);
  const { win } = await start(PUB.email, PUB.password, team.members[PUB.email]);
  await expect(win.getByTestId('role-badge')).toHaveText('PUBLISHER');
  await expect(nav(win, 'Team')).toHaveCount(0);
  await expect(nav(win, 'Activity')).toHaveCount(0);
  await expect(nav(win, 'Settings')).toHaveCount(0);
  await expect(win.getByRole('navigation', { name: 'Main' }).getByRole('list', { name: 'Configuration' })).toHaveCount(0);
  await expect(nav(win, 'Author profile')).toBeVisible();
  await shoot(win, 'publisher-1440');
});
