// The whole-app picture matrix (Plan 1b Task 9), skipped unless SHOTS=1: for owner, admin and publisher, light and
// dark, at 1440 x 900, 1280 x 800 and 1000 x 700 (the drawer width), every screen the role has: Dashboard, Posts, the
// editor with its panel open, the publish dialog (owner, admin), Calendar, Quality after a run, AdSense readiness
// (owner, admin), Team and Activity (owner), Account & Security, Author profile and the Ctrl+K palette; plus the
// sign-in screen (the brand theme, before any role). Pictures go to ~/.cache/mayobe-admin-shots/1b-final/
// <role>-<mode>-<width>-<screen>.png (OUT overrides the folder). Nothing is asserted beyond reaching each screen: the
// pictures are looked at by a person, the contrast is measured by look.spec.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });
test.skip(process.env.SHOTS !== '1', 'pictures only with SHOTS=1');

const OUT = process.env.OUT || join(homedir(), '.cache', 'mayobe-admin-shots', '1b-final');
const SIZES = [[1440, 900], [1280, 800], [1000, 700]] as const;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
// a long name on purpose (Review Focus 1): the sidebar footer, the top bar and the greeting must hold it
const OWNER = { name: 'Mwanaisha Abdallah Kassimu Mbaga Ngowi Mwakyembe Shirima Lyi', password: 'amber-signal-orchard-72' };
const ADMIN = { email: 'baraka@dev.local', name: 'Baraka Admin', role: 'admin' as const, password: 'granite-harbor-willow-19' };
const PUB = { email: 'neema@dev.local', name: 'Neema Publisher', role: 'publisher' as const, password: 'cedar-lantern-meadow-46' };

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

async function size(app: ElectronApplication, win: Page, width: number, height: number) {
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}

/** Six pictures of what is on screen (three sizes, light and dark); back to 1440 x 900, light. */
async function shoot(app: ElectronApplication, win: Page, role: string, screen: string) {
  mkdirSync(OUT, { recursive: true });
  for (const [w, h] of SIZES) {
    await size(app, win, w, h);
    for (const mode of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: mode });
      await expect(win.locator('html')).toHaveAttribute('data-mode', mode);
      await win.waitForTimeout(450); // transitions and the rise-in settle
      await win.screenshot({ path: join(OUT, `${role}-${mode}-${w}-${screen}.png`) });
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await size(app, win, 1440, 900);
}

async function openPage(win: Page, name: string, heading: string) {
  await nav(win, name).click();
  await expect(win.getByRole('heading', { name: heading, level: 1 })).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-shots'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER.password, name: OWNER.name, bio: BIO }, [ADMIN, PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

test('sign-in (brand theme)', async () => {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await shoot(app, win, 'brand', 'signin');
  await app.close();
});

for (const [role, email, password] of [
  ['owner', OWNER_EMAIL, OWNER.password],
  ['admin', ADMIN.email, ADMIN.password],
  ['publisher', PUB.email, PUB.password],
] as const) {
  test(`${role}: every screen at three sizes, light and dark`, async () => {
    test.setTimeout(1_200_000);
    const app = await launch(userDir(), server.url);
    apps.push(app);
    const win = await app.firstWindow();
    await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
    await size(app, win, 1440, 900);
    const who = role === 'owner' ? team.owner : team.members[email];
    await signInApp(win, email, password, who, outbox, 'dashboard');
    await expect(win.locator('.stat .value').first()).toHaveText(/^\d+$/, { timeout: 20_000 });
    await shoot(app, win, role, 'dashboard');

    // the drawer at 1000 px, opened with the menu button (light and dark)
    await size(app, win, 1000, 700);
    const menu = win.locator('.topbar button[aria-controls="app-sidebar"]');
    await menu.click();
    await expect(win.locator('aside.side.drawer')).toBeVisible();
    for (const mode of ['light', 'dark'] as const) {
      await win.emulateMedia({ colorScheme: mode });
      await expect(win.locator('html')).toHaveAttribute('data-mode', mode);
      await win.waitForTimeout(450);
      await win.screenshot({ path: join(OUT, `${role}-${mode}-1000-drawer.png`) });
    }
    await win.keyboard.press('Escape');
    await expect(menu).toHaveAttribute('aria-expanded', 'false');
    await win.emulateMedia({ colorScheme: 'light' });
    await size(app, win, 1440, 900);

    await openPage(win, 'Posts', 'Posts');
    await expect(win.getByRole('table', { name: 'Posts' }).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
    await shoot(app, win, role, 'posts');

    // the editor, panel open, with a long Swahili title and a little text
    await win.getByRole('button', { name: 'New post' }).click();
    await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
    await win.getByLabel('Title', { exact: true }).fill(`Mpango wa wiki ya kujisomea kwa wanafunzi wa kidato cha nne na cha sita (${role})`);
    await win.getByRole('textbox', { name: 'Text', exact: true }).click();
    await win.keyboard.type('## First part\n\nA short body with **bold** words and a [source](https://example.org).');
    await expect(win.locator('#side-panel')).toBeVisible();
    await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
    await win.locator('main.page h1').first().focus();
    await shoot(app, win, role, 'editor');
    if (role !== 'publisher') {
      await win.getByRole('button', { name: 'Publish', exact: true }).click();
      const pd = win.getByRole('dialog', { name: /^Publish “/ });
      await expect(pd).toBeVisible();
      await shoot(app, win, role, 'publish-dialog');
      await pd.getByRole('button', { name: 'Cancel' }).click();
      await expect(pd).toHaveCount(0);
    }
    await win.getByRole('button', { name: 'All posts' }).click();
    await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });

    await openPage(win, 'Calendar', 'Calendar');
    await expect(win.locator('.grid .chip').first()).toBeVisible({ timeout: 20_000 });
    await shoot(app, win, role, 'calendar');

    await openPage(win, 'Quality', 'Quality report');
    await win.getByRole('button', { name: /^(Run report|Run again)$/ }).click();
    await expect(win.getByTestId('quality-progress')).toHaveText(/^Done: /, { timeout: 600_000 });
    await shoot(app, win, role, 'quality');

    if (role !== 'publisher') {
      await openPage(win, 'AdSense readiness', 'AdSense readiness');
      await expect(win.getByTestId('ready-summary')).toHaveText(/ of 9 checks pass\./, { timeout: 20_000 });
      await shoot(app, win, role, 'readiness');
    }
    if (role === 'owner') {
      await openPage(win, 'Team', 'Team');
      await expect(win.getByRole('table').first()).toBeVisible({ timeout: 20_000 });
      await shoot(app, win, role, 'team');
      await openPage(win, 'Activity', 'Activity');
      await win.waitForTimeout(500);
      await shoot(app, win, role, 'activity');
    }
    await openPage(win, 'Account & Security', 'Account & Security');
    await shoot(app, win, role, 'account');
    await openPage(win, 'Author profile', 'Author profile');
    await shoot(app, win, role, 'profile');

    await openPage(win, 'Dashboard', 'Welcome back');
    await win.locator('main.page h1').first().focus();
    await win.keyboard.press('Control+k');
    const pal = win.getByRole('dialog', { name: 'Command palette' });
    await expect(pal).toBeVisible();
    await pal.getByRole('combobox').fill('po');
    await expect(pal.getByRole('option').first()).toBeVisible();
    await shoot(app, win, role, 'palette');
    await win.keyboard.press('Escape');
    await app.close();
  });
}
