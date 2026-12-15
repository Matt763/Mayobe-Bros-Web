// The Dashboard, the failed-publish alert and the editorial calendar (Plan 1b Task 6), on this spec's OWN dev server:
// owner, admin and publisher are set up over HTTP (one email OTP each), then each signs in to the app once.
//
// Owner: the Dashboard is the first page (CEO DASHBOARD, "Welcome back, Baraka", the cards with their sources, nothing
// in Needs you, no count on the bell). A live post is edited and published; the fake GitHub's run FAILS (dev-only
// control /__dev/github/run in cms-worker/dev.mjs): the Dashboard shows Needs you with the post's title and the bell
// counts 1, also after a reload (the status route is asked once when the Dashboard opens). The bell opens a small panel
// (Esc closes it, focus back on the bell); "Open post" opens the post; the next publish goes live and both are gone.
// The calendar: arrows, PageUp/PageDown, Home/End and Enter on the month grid; the owner's new draft is on today; an
// exam season shows in January with its note. Publisher: DASHBOARD, no Recent activity of anyone else, never the
// owner's draft (Dashboard and calendar), no alert of the owner. Pictures (E2E_SHOTS) of the Dashboard and the
// calendar for all three roles, light and dark.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp, dashboardHeading } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const OWNER_PW = 'lagoon-ember-thistle-58';
const ADMIN = { email: 'baraka.admin@dev.local', name: 'Amani Admin', role: 'admin' as const, password: 'marble-orchid-canyon-27' };
const PUB = { email: 'neema@dev.local', name: 'Neema Publisher', role: 'publisher' as const, password: 'velvet-harbor-summit-64' };
const SHOTS = process.env.E2E_SHOTS;
const TITLE = 'Ajira Portal: How to Apply for Public Service Jobs Step by Step';
const SECRET = 'Simba private draft of the owner';

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const bell = (win: Page) => win.getByRole('button', { name: 'Notifications' });
const needs = (win: Page) => win.getByTestId('needs-you');
const build = (win: Page) => win.getByTestId('build-status');
const buildLine = (win: Page) => win.getByTestId('build-line');
const grid = (win: Page) => win.getByRole('grid');

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await win.waitForFunction(() => innerWidth === 1440);
  await signInApp(win, email, password, who, outbox, 'dashboard');
  return { app, win };
}

async function shoot(win: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(500);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`), fullPage: true });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function openDashboard(win: Page) {
  await nav(win, 'Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
}

async function openCalendar(win: Page) {
  await nav(win, 'Calendar').click();
  await expect(win.getByRole('heading', { name: 'Calendar', level: 1 })).toBeVisible({ timeout: 20_000 });
}

/** Edits the live post (a line at the end) and publishes it; returns the commit. */
async function publishEdit(win: Page, line: string): Promise<string> {
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
  // the server refuses a named author who is not on the team (hardening 2026-12-14), and this fixture post names someone else: the owner is
  // chosen as the author first, like e2e/publish.spec.ts does (the server rule is not relaxed)
  await win.getByLabel('Author', { exact: true }).selectOption({ label: 'Baraka Dashboard Owner' });
  await win.getByRole('textbox', { name: 'Text', exact: true }).click();
  await win.keyboard.press('Control+End');
  await win.keyboard.insertText(line);
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'Update', exact: true }).click();
  const pd = win.getByRole('dialog', { name: `Publish “${TITLE}”?` });
  await expect(pd).toBeVisible();
  const why = pd.getByLabel('Reason for publishing with warnings');
  if (await why.count()) await why.fill('A line added for the dashboard test.');
  await pd.getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(build(win)).toBeVisible({ timeout: 20_000 });
  return (await dev('/__dev/github/commits')).head as string;
}

const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const nextDay = (s: string) => {
  const t = new Date(`${s}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + 1);
  return t.toISOString().slice(0, 10);
};

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-dashboard'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Baraka Dashboard Owner', bio: BIO }, [ADMIN, PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

let win: Page;

test('owner: the Dashboard is the first page; a failed publish shows in Needs you and on the bell until the next publish goes live', async () => {
  test.setTimeout(300_000);
  ({ win } = await start(OWNER_EMAIL, OWNER_PW, team.owner));
  await expect(win.locator('main.page .eyebrow')).toHaveText('CEO DASHBOARD');
  await expect(dashboardHeading(win)).toHaveText('Welcome back, Baraka');
  await expect(nav(win, 'Dashboard')).toHaveAttribute('aria-current', 'page');
  // every number names its source
  const published = win.locator('.stat', { hasText: 'Published posts' });
  await expect(published).toHaveAttribute('title', 'Posts on the site');
  await expect(published.locator('.value')).toHaveText(/^\d+$/, { timeout: 20_000 });
  await expect(win.locator('.stat', { hasText: 'Drafts' })).toHaveAttribute('title', 'CMS drafts');
  await expect(win.locator('.stat', { hasText: 'Last publish' }).locator('.value')).toHaveText('None yet');
  // this dev server has no counter connected (no Cloudflare credentials): stats.quality says so, so the owner gets no site
  // figure cards at all (cards only for a source that exists), and no invented zero
  await expect(win.locator('.stat', { hasText: 'Views today' })).toHaveCount(0);
  await expect(win.locator('.stat', { hasText: 'Average daily visitors' })).toHaveCount(0);
  await expect(win.getByTestId('site-figures-error')).toHaveCount(0);
  // nothing waits: no Needs you, no count on the bell; Recent activity is the activity log (the owner's)
  await expect(needs(win)).toHaveCount(0);
  await expect(win.getByTestId('bell-count')).toHaveCount(0);
  await expect(win.getByTestId('recent-activity')).toContainText('Baraka Dashboard Owner');
  await expect(win.getByTestId('recent-posts').getByRole('listitem')).toHaveCount(6);
  // no quality report yet: no Quality warnings card; the quick action to the report is always there
  await expect(win.locator('.stat', { hasText: /quality/i })).toHaveCount(0);
  await expect(win.getByRole('region', { name: 'Quick actions' }).getByRole('button')).toHaveText(['New post', 'Posts', 'Calendar', 'Quality report']);
  await shoot(win, 'owner-dashboard');

  // Posts from the quick actions; the live post edited and published; the fake run fails
  await win.getByRole('region', { name: 'Quick actions' }).getByRole('button', { name: 'Posts' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  await win.getByLabel('Search posts').fill('Ajira Portal');
  await win.getByRole('button', { name: TITLE, exact: true }).click();
  const first = await publishEdit(win, '\n\nA line added before a failed build.');
  await dev('/__dev/github/run', { sha: first, state: 'failure' });
  await expect(buildLine(win)).toHaveText('The build failed. The site still shows the previous version.', { timeout: 20_000 });
  await expect(win.getByTestId('bell-count')).toHaveText('1');
  await expect(bell(win)).toHaveAccessibleDescription('1 item needs you');

  await openDashboard(win);
  await expect(needs(win)).toContainText(`Publishing “${TITLE}” failed.`);
  await expect(win.locator('.stat', { hasText: 'Last publish' }).locator('.value')).toHaveText('Failed');
  // a reload forgets everything but this computer's note: the Dashboard asks the status route once and shows it again
  await win.reload();
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  await expect(needs(win)).toContainText(TITLE, { timeout: 20_000 });
  await expect(win.getByTestId('bell-count')).toHaveText('1');
  await expect(nav(win, 'Posts')).toHaveAccessibleDescription(/1/);
  await shoot(win, 'owner-dashboard-needs-you');

  // the bell: a small panel (a disclosure), Esc closes it and the focus returns
  await bell(win).click();
  await expect(bell(win)).toHaveAttribute('aria-expanded', 'true');
  const panel = win.getByRole('group', { name: 'Notifications' });
  await expect(panel).toContainText(TITLE);
  await expect(panel.getByRole('button', { name: 'Open post' })).toBeFocused();
  await shoot(win, 'owner-bell');
  await win.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(bell(win)).toBeFocused();

  // "Open post" in Needs you opens the post; the next publish goes live: Needs you and the count are gone
  await needs(win).getByRole('button', { name: 'Open post' }).click();
  await expect(win.getByLabel('Title', { exact: true })).toHaveValue(TITLE, { timeout: 20_000 });
  const second = await publishEdit(win, '\n\nA line added after the fix.');
  await dev('/__dev/github/run', { sha: second, state: 'success' });
  await dev('/__dev/github/live', { sha: second });
  await expect(buildLine(win)).toHaveText('Live', { timeout: 20_000 });
  await expect(win.getByTestId('bell-count')).toHaveCount(0);
  await win.getByRole('button', { name: 'All posts' }).click();
  await openDashboard(win);
  await expect(needs(win)).toHaveCount(0);
  await expect(win.getByTestId('bell-count')).toHaveCount(0);
  await expect(win.locator('.stat', { hasText: 'Last publish' }).locator('.value')).toHaveText('Live');
  await expect(nav(win, 'Posts')).not.toHaveAttribute('aria-describedby', /.+/);
});

test('owner: the calendar grid (arrows, PageUp/PageDown, Home/End, Enter), a new draft on today, an exam season with its note', async () => {
  test.setTimeout(240_000);
  // a draft of the owner's (a publisher must never see it)
  await win.getByRole('region', { name: 'Quick actions' }).getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Title', { exact: true }).fill(SECRET);
  await win.getByRole('textbox', { name: 'Text', exact: true }).click();
  await win.keyboard.type('A private draft.');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('table', { name: 'Posts' }).getByRole('button', { name: SECRET, exact: true })).toBeVisible({ timeout: 20_000 });

  await openCalendar(win);
  const t = today();
  const cell = grid(win).locator(`[data-date="${t}"]`);
  await expect(cell).toHaveAttribute('tabindex', '0');
  await expect(cell).toHaveAttribute('aria-current', 'date');
  await expect(cell).toContainText(SECRET);
  await expect(grid(win).locator('td[tabindex="0"]')).toHaveCount(1);
  await shoot(win, 'owner-calendar');

  // the keys
  const month = win.locator('#cal-title');
  const title0 = await month.textContent();
  await cell.focus();
  await win.keyboard.press('ArrowRight');
  await expect(grid(win).locator(`[data-date="${nextDay(t)}"]`)).toBeFocused();
  await win.keyboard.press('ArrowLeft');
  await expect(cell).toBeFocused();
  await win.keyboard.press('Home');
  await expect(grid(win).locator(':focus')).toHaveAttribute('data-date', /\d/);
  const monday = await grid(win).locator(':focus').getAttribute('data-date');
  expect(new Date(`${monday}T12:00:00Z`).getUTCDay()).toBe(1);
  await win.keyboard.press('End');
  expect(new Date(`${await grid(win).locator(':focus').getAttribute('data-date')}T12:00:00Z`).getUTCDay()).toBe(0);
  await win.keyboard.press('PageDown');
  await expect(month).not.toHaveText(title0!);
  await win.keyboard.press('PageUp');
  await expect(month).toHaveText(title0!);
  // the next January: the CSEE results season, its note in the tooltip
  for (let i = 0; i < 12 && !/^January /.test((await month.textContent()) ?? ''); i++) await win.keyboard.press('PageDown');
  await expect(month).toHaveText(/^January \d{4}$/);
  const year = (await month.textContent())!.slice(-4);
  const exam = grid(win).locator(`[data-date="${year}-01-25"]`).locator('.chip.exam', { hasText: 'CSEE results' });
  await expect(exam).toHaveAttribute('title', 'CSEE results. Approximate. Check the official date.');
  await expect(win.getByTestId('cal-note')).toContainText('Exam seasons are approximate. Check the official date.');
  await shoot(win, 'owner-calendar-january');
  // without hover: a press on the season shows the day with its note, and closing returns to the day
  await exam.click();
  const day = win.getByRole('dialog');
  await expect(day).toContainText('Approximate. Check the official date.');
  await day.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(day).toHaveCount(0);
  await expect(grid(win).locator(`[data-date="${year}-01-25"]`)).toBeFocused();

  // Today, then Enter on today opens the owner's draft (the only post of the day) or the day's list
  await win.getByRole('button', { name: 'Today', exact: true }).click();
  await expect(month).toHaveText(title0!);
  await cell.focus();
  await win.keyboard.press('Enter');
  const list = win.getByRole('dialog');
  await expect(win.getByRole('heading', { name: 'Edit post', level: 1 }).or(list)).toBeVisible({ timeout: 20_000 });
  if (await list.isVisible()) {
    await list.getByRole('button', { name: SECRET, exact: true }).click();
    await expect(win.getByRole('heading', { name: 'Edit post', level: 1 })).toBeVisible({ timeout: 20_000 });
  }
  await expect(win.getByLabel('Title', { exact: true })).toHaveValue(SECRET);
  await win.getByRole('button', { name: 'All posts' }).click();
});

test('admin: ADMIN DASHBOARD, own activity only, no Team or Activity', async () => {
  test.setTimeout(180_000);
  const { win: w } = await start(ADMIN.email, ADMIN.password, team.members[ADMIN.email]);
  await expect(w.locator('main.page .eyebrow')).toHaveText('ADMIN DASHBOARD');
  await expect(dashboardHeading(w)).toHaveText('Welcome back, Amani');
  await expect(nav(w, 'Team')).toHaveCount(0);
  await expect(w.getByRole('region', { name: 'Recent activity' })).not.toContainText('Baraka Dashboard Owner');
  await expect(w.getByTestId('bell-count')).toHaveCount(0);
  await shoot(w, 'admin-dashboard');
  await openCalendar(w);
  await shoot(w, 'admin-calendar');
});

test("publisher: DASHBOARD, no Recent activity of others, never the owner's draft, no alert of the owner", async () => {
  test.setTimeout(180_000);
  const { win: w } = await start(PUB.email, PUB.password, team.members[PUB.email]);
  await expect(w.locator('main.page .eyebrow')).toHaveText('DASHBOARD');
  await expect(dashboardHeading(w)).toHaveText('Welcome back, Neema');
  for (const n of ['Team', 'Activity', 'Settings', 'AdSense readiness']) await expect(nav(w, n)).toHaveCount(0);
  const activity = w.getByRole('region', { name: 'Recent activity' });
  await expect(activity).toContainText('Nothing of yours yet.', { timeout: 20_000 });
  await expect(activity).not.toContainText('Baraka');
  await expect(activity.getByRole('button', { name: /View all/ })).toHaveCount(0);
  await expect(w.getByTestId('recent-posts')).not.toContainText(SECRET);
  await expect(w.locator('main.page')).not.toContainText(SECRET);
  await expect(w.locator('.stat', { hasText: 'Your drafts' }).locator('.value')).toHaveText('0');
  // a publisher gets the card of their own posts and nothing site-wide
  await expect(w.locator('.stat', { hasText: 'Views of my posts (7 days)' })).toBeVisible({ timeout: 20_000 });
  await expect(w.locator('.stat', { hasText: 'Views today' })).toHaveCount(0);
  await expect(w.locator('.stat', { hasText: 'Average daily visitors' })).toHaveCount(0);
  await expect(needs(w)).toHaveCount(0);
  await expect(w.getByTestId('bell-count')).toHaveCount(0);
  await shoot(w, 'publisher-dashboard');
  await openCalendar(w);
  await expect(grid(w).locator(`[data-date="${today()}"]`)).toBeVisible();
  await expect(w.locator('main.page')).not.toContainText(SECRET);
  await shoot(w, 'publisher-calendar');
  // Posts still opens from the menu
  await nav(w, 'Posts').click();
  await expect(w.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });

  // her own draft saved under the name she had before (a renamed person): still hers everywhere, because the server's
  // author-id filter decides, not the name written in the draft
  const OWN = 'Neema draft under her former name';
  const made = await w.evaluate((t) => (window as any).cms.call('drafts.create', {}, { slug: '', data: { title: t, author: 'Neema Former Name' }, body: 'Text.' }), OWN);
  expect(made.ok, JSON.stringify(made)).toBe(true);
  await nav(w, 'Calendar').click();
  await nav(w, 'Posts').click(); // Posts asks the server again when it opens
  await expect(w.getByRole('table', { name: 'Posts' }).getByRole('button', { name: OWN, exact: true })).toBeVisible({ timeout: 20_000 });
  await nav(w, 'Dashboard').click();
  await expect(w.locator('.stat', { hasText: 'Your drafts' }).locator('.value')).toHaveText('1', { timeout: 20_000 });
  await expect(w.getByTestId('recent-posts')).toContainText(OWN);
  await expect(w.locator('main.page')).not.toContainText(SECRET);
  await openCalendar(w);
  await expect(grid(w).locator(`[data-date="${today()}"]`)).toContainText(OWN);
  await w.keyboard.press('Control+k');
  const pal = w.getByRole('dialog', { name: 'Command palette' });
  await pal.getByRole('combobox', { name: 'Search pages, posts and actions' }).fill('former name');
  await expect(pal.getByRole('option', { name: new RegExp(OWN) })).toBeVisible();
  await w.keyboard.press('Escape');
});
