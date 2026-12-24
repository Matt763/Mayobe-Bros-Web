// The quality report and AdSense readiness (Plan 1b Task 7), on this spec's OWN dev server: owner, admin and publisher
// are set up over HTTP (one email OTP each), then each signs in to the app once.
//
// Owner: a private draft is saved; the dev server's fake GitHub is told to fail ONE post file (dev-only control
// /__dev/github/fail-file in cms-worker/dev.mjs). Run report shows "N of M posts" while it runs, then the table: the
// owner's draft is a row, the failing post says "Could not load." with Retry, and after the file reads again Retry
// fills that row. The Dashboard then shows the Quality warnings card ("Quality report, <time>") and the quick action;
// a second run reads nothing again (the head is unchanged) and finishes at once. AdSense readiness: 9 lines, the
// summary never says Ready, Search Console is "Not known". Admin opens AdSense readiness from the menu (the quality
// lines are "Not known" until a report ran in that session). Publisher: no AdSense readiness in the menu or the Ctrl+K
// palette; the report lists none of the owner's drafts. Pictures (E2E_SHOTS): mid-run, finished, the failed row, the
// readiness list, for the roles, light and dark, 1440 x 900 and 1000 x 700.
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
const OWNER_PW = 'harbor-quartz-meadow-31';
const ADMIN = { email: 'amani.insight@dev.local', name: 'Amani Admin', role: 'admin' as const, password: 'lantern-cobalt-ridge-58' };
const PUB = { email: 'neema.insight@dev.local', name: 'Neema Publisher', role: 'publisher' as const, password: 'willow-ember-canyon-24' };
const SHOTS = process.env.E2E_SHOTS;
const SECRET = 'Simba private draft of the owner for the report';
const SECOND = 'Second draft with no address yet';
const LIVE_WITH_DRAFT = 'a-level-biology-topics-tanzania';
const OWN = 'Neema own draft for the report';
const FAIL_SLUG = 'how-to-find-an-internship-in-tanzania-real-or-fake';

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const table = (win: Page) => win.getByTestId('quality-table');
const progress = (win: Page) => win.getByTestId('quality-progress');

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}

async function size(app: ElectronApplication, win: Page, w: number, h: number) {
  await app.evaluate(({ BrowserWindow }, [ww, hh]) => BrowserWindow.getAllWindows()[0].setContentSize(ww, hh), [w, h]);
  await win.waitForFunction(([ww, hh]) => innerWidth === ww && innerHeight === hh, [w, h]);
}

/** Light and dark at 1440 x 900 and 1000 x 700; back to 1440 x 900, light. `quick`: one picture (light, 1440) only. */
async function shoot(app: ElectronApplication, win: Page, name: string, quick = false) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const sizes = quick ? [[1440, 900]] : [[1440, 900], [1000, 700]];
  for (const [w, h] of sizes) {
    await size(app, win, w, h);
    for (const scheme of quick ? (['light'] as const) : (['light', 'dark'] as const)) {
      await win.emulateMedia({ colorScheme: scheme });
      await win.waitForTimeout(quick ? 50 : 450);
      await win.screenshot({ path: join(SHOTS, `${name}-${w}-${scheme}.png`) });
    }
  }
  await win.emulateMedia({ colorScheme: 'light' });
  await size(app, win, 1440, 900);
}

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await size(app, win, 1440, 900);
  await signInApp(win, email, password, who, outbox, 'dashboard');
  return { app, win };
}

async function openPage(win: Page, name: string, heading: string) {
  await nav(win, name).click();
  await expect(win.getByRole('heading', { name: heading, level: 1 })).toBeVisible({ timeout: 20_000 });
}

/** Runs the report to the end; returns how long it took (ms). */
async function runReport(win: Page, app?: ElectronApplication, shotName?: string): Promise<number> {
  const t0 = Date.now();
  await win.getByRole('button', { name: /^(Run report|Run again)$/ }).click();
  await expect(win.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
  if (app && shotName) {
    await expect(progress(win)).toHaveText(/^[1-9][\d,]* of [\d,]+ posts$/, { timeout: 30_000 });
    await shoot(app, win, shotName, true);
  }
  await expect(progress(win)).toHaveText(/^Done: [\d,]+ of [\d,]+ posts$/, { timeout: 600_000 });
  return Date.now() - t0;
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-insight'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Baraka Insight Owner', bio: BIO }, [ADMIN, PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

test('owner: runs the report and sees rows; a post that fails says so with Retry; the Dashboard card; readiness never says Ready', async () => {
  test.setTimeout(900_000);
  const { app, win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  // no report yet: no card (the quick action to the report is always there)
  await expect(win.locator('.stat', { hasText: 'Quality warnings' })).toHaveCount(0);
  await expect(win.getByRole('region', { name: 'Quick actions' }).getByRole('button', { name: 'Quality report' })).toBeVisible();
  // two drafts with no address yet (both slug ''), and an open draft of a published post
  for (const t of [SECRET, SECOND]) {
    const made = await win.evaluate((x) => (window as any).e2eCall('drafts.create', {}, { slug: '', data: { title: x }, body: 'A private draft.' }), t);
    expect(made.ok, JSON.stringify(made)).toBe(true);
  }
  const fromLive = await win.evaluate((s) => (window as any).e2eCall('drafts.create', {}, { fromLive: s }), LIVE_WITH_DRAFT);
  expect(fromLive.ok, JSON.stringify(fromLive)).toBe(true);
  // a copy of a published post that was never saved is not a draft (the server leaves it out of every list since
  // 2026-12-16), so this one is saved once: then the post has an open draft
  const kept = await win.evaluate((d) => (window as any).e2eCall('drafts.save', { draftId: d.id }, { data: d.data, body: `${d.body}\n\nOne more line.`, rev: d.rev }), fromLive.data);
  expect(kept.ok, JSON.stringify(kept)).toBe(true);
  await dev('/__dev/github/fail-file', { path: `content/posts/${FAIL_SLUG}.md` });

  await openPage(win, 'Quality', 'Quality report');
  await expect(win.getByText(/^No report yet\. Run report checks [\d,]+ posts/)).toBeVisible({ timeout: 20_000 });
  const took = await runReport(win, app, 'owner-quality-running');
  console.log(`[insight] owner full report: ${took} ms`);
  const rows = table(win).locator('tbody tr');
  expect(await rows.count()).toBeGreaterThan(100);
  await expect(table(win).getByRole('button', { name: SECRET, exact: true })).toBeVisible();
  // the failing post is first (it needs a Retry) and says so in words
  const bad = table(win).locator('tbody tr.failed');
  await expect(bad).toHaveCount(1);
  await expect(bad).toContainText('Could not load.');
  await expect(bad).toContainText(FAIL_SLUG);
  await expect(win.locator('.sum')).toContainText('1 post could not be loaded');
  // sorting: a real table with aria-sort on its headers
  await expect(table(win).getByRole('columnheader', { name: /Errors/ })).toHaveAttribute('aria-sort', 'descending');
  await table(win).getByRole('button', { name: /^Words/ }).click();
  await expect(table(win).getByRole('columnheader', { name: /Words/ })).toHaveAttribute('aria-sort', 'descending');
  await expect(table(win).getByRole('columnheader', { name: /Errors/ })).toHaveAttribute('aria-sort', 'none');
  await table(win).getByRole('button', { name: /^Errors/ }).click();
  await shoot(app, win, 'owner-quality-failed');

  // readiness with a failed post: the quality lines that cannot be sure are "Not known"
  await openPage(win, 'AdSense readiness', 'AdSense readiness');
  await expect(win.getByTestId('ready-summary')).toHaveText(/^\d of 9 checks pass\. Not ready to apply\.$/, { timeout: 20_000 });
  await expect(win.getByTestId('ready-lines').locator('li')).toHaveCount(9);
  await expect(win.locator('li[data-id="search-console"]')).toContainText('Not known');
  await expect(win.locator('li[data-id="search-console"]')).toContainText('Search Console is not connected. The owner sets it up on the server.');
  await expect(win.locator('li[data-id="empty-topics"]')).toContainText('Pass');
  await expect(win.getByTestId('ads-approved')).toHaveText('Not recorded');
  await shoot(app, win, 'owner-readiness');

  // the file reads again: Retry fills the row
  await dev('/__dev/github/fail-file', { path: null });
  await openPage(win, 'Quality', 'Quality report');
  await expect(table(win).locator('tbody tr.failed')).toHaveCount(1);
  await table(win).getByRole('button', { name: /^Retry / }).click();
  await expect(table(win).locator('tbody tr.failed')).toHaveCount(0, { timeout: 30_000 });
  await expect(progress(win)).toHaveText(/^Done: /, { timeout: 30_000 });
  await expect(win.locator('.sum')).not.toContainText('could not be loaded');
  await shoot(app, win, 'owner-quality-done');

  // a published line whose post has an open draft opens the published page on the site; its Draft line the draft
  const liveLine = table(win).locator('tbody tr', { hasText: LIVE_WITH_DRAFT }).filter({ hasText: 'Published' });
  await expect(liveLine.locator('a.open')).toHaveAttribute('href', new RegExp(`^https://mayobebros\\.com/post/.+/${LIVE_WITH_DRAFT}/$`));
  await expect(liveLine.locator('a.open')).toHaveAttribute('target', '_blank');
  await expect(table(win).locator('tbody tr', { hasText: LIVE_WITH_DRAFT }).filter({ hasText: 'Draft' }).locator('button.open')).toHaveCount(1);

  // each draft line opens ITS OWN draft (both have no address: opened by draft id), the second first
  for (const t of [SECOND, SECRET]) {
    await openPage(win, 'Quality', 'Quality report');
    await table(win).getByRole('button', { name: t, exact: true }).click();
    await expect(win.getByLabel('Title', { exact: true })).toHaveValue(t, { timeout: 20_000 });
    await win.getByRole('button', { name: 'All posts' }).click();
    await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible({ timeout: 20_000 });
  }

  // the Dashboard: the card names its source, the quick action is there
  await nav(win, 'Dashboard').click();
  await expect(dashboardHeading(win)).toBeVisible({ timeout: 20_000 });
  const card = win.locator('.stat', { hasText: 'Quality warnings' });
  await expect(card).toHaveAttribute('title', /^Quality report, /);
  await expect(card.locator('.value')).toHaveText(/^\d+$/);
  await expect(win.getByRole('region', { name: 'Quick actions' }).getByRole('button')).toHaveText(['New post', 'Posts', 'Calendar', 'Quality report']);
  await shoot(app, win, 'owner-dashboard-quality');

  // a second run reads nothing again (the head is unchanged): it ends at once
  await openPage(win, 'Quality', 'Quality report');
  const again = await runReport(win);
  console.log(`[insight] owner second report (session cache): ${again} ms`);
  expect(again).toBeLessThan(took);

  // readiness after a full report: still never "Ready" (Search Console is not known)
  await openPage(win, 'AdSense readiness', 'AdSense readiness');
  await expect(win.getByTestId('ready-summary')).toHaveText(/ checks pass\. Not ready to apply\.$/, { timeout: 20_000 });
  await expect(win.locator('li[data-id="no-errors"] .state')).not.toHaveText('Not known');
  await shoot(app, win, 'owner-readiness-after-report');
  // the covers line's Fix opens the report showing only the posts with a cover problem, each naming it
  await expect(win.locator('li[data-id="covers"] .state')).toHaveText('Fail');
  await win.locator('li[data-id="covers"]').getByRole('button', { name: 'Show the cover problems' }).click();
  await expect(win.getByRole('heading', { name: 'Quality report', level: 1 })).toBeVisible();
  await expect(win.getByRole('button', { name: /^Cover problems \(\d+\)$/ })).toHaveAttribute('aria-pressed', 'true');
  const covRows = table(win).locator('tbody tr');
  expect(await covRows.count()).toBeGreaterThan(0);
  for (const cell of await table(win).locator('tbody td.cov').all()) await expect(cell).toHaveText(/No cover|No alt text|No credit|Shared cover/);
  await shoot(app, win, 'owner-quality-covers');
});

test('admin: opens AdSense readiness from the menu; without a report the quality lines are not known', async () => {
  test.setTimeout(240_000);
  const { app, win } = await start(ADMIN.email, ADMIN.password, team.members[ADMIN.email]);
  await openPage(win, 'AdSense readiness', 'AdSense readiness');
  await expect(win.getByTestId('ready-summary')).toHaveText(/^\d of 9 checks pass\. Not ready to apply\.$/, { timeout: 20_000 });
  for (const id of ['no-errors', 'warnings', 'covers']) {
    await expect(win.locator(`li[data-id="${id}"] .state`)).toHaveText('Not known');
    await expect(win.locator(`li[data-id="${id}"]`).getByRole('button', { name: 'Open the quality report' })).toBeVisible();
  }
  await shoot(app, win, 'admin-readiness');
  await win.locator('li[data-id="no-errors"]').getByRole('button', { name: 'Open the quality report' }).click();
  await expect(win.getByRole('heading', { name: 'Quality report', level: 1 })).toBeVisible();
});

test("publisher: no AdSense readiness in the menu or the palette; the report lists none of the owner's drafts", async () => {
  test.setTimeout(900_000);
  const { app, win } = await start(PUB.email, PUB.password, team.members[PUB.email]);
  await expect(nav(win, 'AdSense readiness')).toHaveCount(0);
  await expect(nav(win, 'Quality')).toBeVisible();
  await win.keyboard.press('Control+k');
  const pal = win.getByRole('dialog', { name: 'Command palette' });
  await pal.getByRole('combobox', { name: 'Search pages, posts and actions' }).fill('readiness');
  await expect(pal.getByRole('option', { name: /AdSense readiness/ })).toHaveCount(0);
  await pal.getByRole('combobox', { name: 'Search pages, posts and actions' }).fill('quality');
  await expect(pal.getByRole('option', { name: /Quality/ }).first()).toBeVisible();
  await win.keyboard.press('Escape');

  const made = await win.evaluate((t) => (window as any).e2eCall('drafts.create', {}, { slug: '', data: { title: t }, body: 'Her own draft.' }), OWN);
  expect(made.ok, JSON.stringify(made)).toBe(true);
  await openPage(win, 'Quality', 'Quality report');
  await runReport(win);
  await expect(table(win).getByRole('button', { name: OWN, exact: true })).toBeVisible();
  await expect(win.locator('main.page')).not.toContainText(SECRET);
  await expect(win.locator('main.page')).not.toContainText(SECOND);
  await shoot(app, win, 'publisher-quality-done');
});
