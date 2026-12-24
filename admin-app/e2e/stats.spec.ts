// Stats > Overview and Real time (Stats phase Task B4), on this spec's OWN dev server started with --seed-stats:
// 400 made-up days in the stats tables (a failed rollup day 5 days ago = a gap, sampled days 3 and 12 days ago, a
// consent-accept day 7 days ago) and a fake Analytics Engine for today and the last 30 minutes (cms-worker/dev.mjs;
// /__dev/stats/calls counts the real-time questions it was asked).
// Owner: Overview > Month shows a source under every card and the chart; "Show table" lists one row per day and the
// gap day says "No data" (never 0); the tab strip takes Left/Right/Home/End; Now opens Real time; Real time asks
// again within about 60 s while the window has focus and asks nothing while it does not. The view is remembered per
// person (mb-admin-stats-view-<id>) and the call count is the one key mb-admin-stats-calls.
// Publisher: only the Posts tab, no Overview, no Real time, no Now (the server refuses them anyway).
// Posts (B5): the five rankings with their rules; Rising on All time explains itself; the Posts row's Stats action opens a post's numbers. Not yet run (no display here).
// Pictures (E2E_SHOTS=<folder>): Overview and Real time, light and dark, 1440 x 900.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { clickTab, allTabNames } from './support/statsTabs';

test.describe.configure({ mode: 'serial' });

const TERM = 'matokeo ya kidato cha nne mwaka 2025 shule za sekondari mkoa wa kilimanjaro wilaya ya moshi';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const OWNER_PW = 'saffron-delta-orchard-47';
const PUB = { email: 'zawadi.stats@dev.local', name: 'Zawadi Publisher', role: 'publisher' as const, password: 'meadow-copper-lantern-83' };
const SHOTS = process.env.E2E_SHOTS;

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
const apps: ElectronApplication[] = [];

const eatDay = (ms: number) => new Date(ms + 3 * 3600e3).toISOString().slice(0, 10);
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDay = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  return `${day} ${MONTHS[m - 1]} ${y}`;
};
const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });

async function calls(): Promise<{ realtime: number; ae: number }> {
  const res = await fetch(`${server.url}/__dev/stats/calls`);
  expect(res.status).toBe(200);
  return res.json();
}

/** The dev server answers the next `count` requests to `path` with a server error (dev-only, loopback control). */
async function failNext(path: string, count: number, status?: number) {
  const res = await fetch(`${server.url}/__dev/fail`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path, count, ...(status ? { status } : {}) }) });
  expect(res.status).toBe(200);
}

/** The dev server's Search Console controls (dev only): the property taken out or put back, the saved inspections. */
async function gsc(body: { connected?: boolean; data?: 'empty' | 'full'; indexing?: 'good' | 'low' | 'stale' | 'none' }) {
  const res = await fetch(`${server.url}/__dev/gsc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
}

/** The dev server's Cloudflare Web Analytics controls (dev only): the site tag taken out or put back, the saved days, a failed sync. */
async function cwa(body: { connected?: boolean; data?: 'empty' | 'full'; failing?: boolean }) {
  const res = await fetch(`${server.url}/__dev/cwa`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status).toBe(200);
}
/** The newest day Cloudflare's answer can hold (UTC, yesterday once it has been over for 3 hours), as the server counts it (`DELAY_MS` in `stats/cwa.js`). */
const cwaNewest = () => plusDays(new Date(Date.now() - 3 * 3600e3).toISOString().slice(0, 10), -1);

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const app = await launch(userDir(), server.url);
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1440, 900));
  await signInApp(win, email, password, who, outbox, 'dashboard');
  return { app, win };
}

async function shoot(win: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(450);
    await win.screenshot({ path: join(SHOTS, `${name}-1440-${scheme}.png`), fullPage: true });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-stats'), {}, ['--seed-stats']);
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Baraka Stats Owner', bio: BIO }, [PUB]);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await server?.stop();
});

test('owner: Overview > Month labels every number with its source; the table leaves the gap day empty; tabs take the arrow keys', async () => {
  test.setTimeout(180_000);
  const { win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  await nav(win, 'Stats').click();
  await expect(win.getByRole('heading', { name: 'Stats', level: 1 })).toBeVisible();
  const tabs = win.getByTestId('stats-tabs');
  // one row: the tabs that do not fit sit under More, and every one is still a tab
  expect(await allTabNames(win)).toEqual(['Overview', 'Real time', 'Posts', 'Pages', 'Traffic sources', 'Audience', 'Engagement', 'Google Search', 'Page speed', 'On-site search', '404 pages', 'Data quality']);
  const tabTops = await tabs.locator('[data-tabbtn]').evaluateAll((els) => new Set(els.map((e) => Math.round(e.getBoundingClientRect().top))).size);
  expect(tabTops, 'the tab strip is one row').toBe(1);
  const range = win.getByTestId('stats-range');
  await expect(range.getByRole('button', { name: 'Now' })).toBeVisible();
  await range.getByRole('button', { name: /^Month/ }).click();
  await expect(range.getByRole('button', { name: /^Month/ })).toHaveAttribute('aria-pressed', 'true');

  const overview = win.getByTestId('stats-overview');
  await expect(win.getByTestId('stats-range-label')).toContainText('Last 30 days', { timeout: 20_000 });
  // every figure and the chart name their source in the "i" next to them, in the server's words
  const cards = win.getByTestId('stats-cards').locator('section.fig');
  await expect(cards).toHaveCount(4);
  for (const testId of ['card-views', 'card-visitors', 'card-reads', 'card-newest']) {
    await expect(win.getByTestId(testId).locator('.tip-text.source')).toContainText(/Source: (our counter|reads count)/);
  }
  await expect(win.getByTestId('card-views').locator('.tip-text.source')).toContainText('Source: our counter');
  await expect(win.getByTestId('card-reads').locator('.tip-text.source')).toContainText('Source: reads count');
  await expect(win.getByTestId('card-visitors').locator('.value')).toHaveText(/^at least [\d,.]+$/);
  await expect(win.getByTestId('card-reads')).toContainText('Counted per UTC day');
  await expect(win.getByTestId('card-views').locator('.value')).toHaveText(/^[\d,]+$/);
  await expect(win.getByTestId('card-views')).toContainText(/estimated from 1 in 4 views.*14:00 to 18:00/);
  await expect(win.getByTestId('card-newest').locator('.value')).toHaveText(/^[\d,]+$/, { timeout: 20_000 });
  await expect(overview).toContainText('Some days counted only readers who accepted the cookie notice.');
  const chart = win.getByTestId('chart-views');
  await expect(chart.locator('.tip-text.source')).toContainText('Source: our counter');
  await expect(chart).toContainText('1 day has no figures yet and is left out.');
  await expect(win.getByTestId('card-views')).toContainText('1 day has no figures yet and is left out.');
  await shoot(win, 'stats-overview-month');

  // B4b: chips (a chip or "No comparison" with its reason), the sentence, the day convention (one footer for the screen), Day / Week
  await expect(win.getByTestId('chip-views')).toBeVisible();
  await expect(win.getByTestId('chip-visitors')).toBeVisible();
  await expect(win.getByTestId('chip-reads')).toBeVisible();
  await expect(win.getByTestId('chart-sentence')).toContainText('counted view');
  await expect(win.getByTestId('stats-days')).toHaveText('Days: Dar es Salaam time (UTC+3)');
  await expect(chart.locator('.tip-text.source')).toContainText('Days: Dar es Salaam time (UTC+3)');
  const gran = win.getByTestId('chart-gran');
  await expect(gran.getByRole('button', { name: 'Day' })).toHaveAttribute('aria-pressed', 'true');
  await gran.getByRole('button', { name: 'Week' }).click();
  await expect(chart).toContainText('Views per week');
  await expect(chart.locator('.tip-text.source')).toContainText('Weeks start on Monday');
  await gran.getByRole('button', { name: 'Day' }).click();
  await expect(chart).toContainText('Views per day');

  // the table: one row per day of the range; the gap day is "No data", never 0
  await chart.getByRole('button', { name: 'Show table' }).click();
  const rows = chart.locator('tbody tr');
  await expect(rows).toHaveCount(30);
  const today = eatDay(Date.now());
  const gap = rows.filter({ has: win.getByRole('rowheader', { name: longDay(plusDays(today, -5)), exact: true }) });
  await expect(gap).toHaveCount(1);
  const gapCells = gap.locator('td');
  const n = await gapCells.count();
  expect(n).toBeGreaterThanOrEqual(2);
  for (let i = 0; i < 2; i++) await expect(gapCells.nth(i)).toHaveText('No data'); // counted and estimated views; the earlier period has its own column
  const normal = rows.filter({ has: win.getByRole('rowheader', { name: longDay(plusDays(today, -2)), exact: true }) });
  await expect(normal.locator('td').first()).toHaveText(/^[\d,]+$/);

  // the table has a CSV of what it shows (a file made on this computer; the gap day says "No data")
  // (Playwright has no 'download' event for an Electron window: the link's click is caught in the page instead)
  await win.evaluate(() => {
    const w = window as unknown as { __csv?: { name: string; text: Promise<string> } };
    const make = URL.createObjectURL.bind(URL);
    const blobs = new Map<string, Blob>();
    URL.createObjectURL = (o: Blob | MediaSource) => {
      const u = make(o);
      blobs.set(u, o as Blob);
      return u;
    };
    const click = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.download && blobs.has(this.href)) w.__csv = { name: this.download, text: blobs.get(this.href)!.text() };
      else click.call(this);
    };
  });
  await chart.getByTestId('csv-download').click();
  const csv = await win.evaluate(async () => {
    const c = (window as unknown as { __csv?: { name: string; text: Promise<string> } }).__csv;
    return c ? { name: c.name, text: await c.text } : null;
  });
  expect(csv?.name).toMatch(/\.csv$/);
  expect(csv?.text).toContain('\r\n');

  // the view is remembered for this person only
  const keys = await win.evaluate(() => Object.keys(localStorage));
  expect(keys.filter((k) => k.startsWith('mb-admin-stats-view'))).toEqual([expect.stringMatching(/^mb-admin-stats-view-\d+$/)]);

  // the tab strip: roving tabindex, Left/Right/Home/End
  const ov = tabs.getByRole('tab', { name: 'Overview' });
  const rt = tabs.getByRole('tab', { name: 'Real time' });
  await expect(ov, 'the first tabs are in the strip at this width').toBeVisible();
  await expect(ov).toHaveAttribute('tabindex', '0');
  await expect(rt).toHaveAttribute('tabindex', '-1');
  await ov.focus();
  await win.keyboard.press('ArrowRight');
  await expect(rt).toHaveAttribute('aria-selected', 'true');
  await expect(rt).toBeFocused();
  await expect(rt).toHaveAttribute('tabindex', '0');
  const pt = tabs.getByRole('tab', { name: 'Posts', exact: true });
  await win.keyboard.press('ArrowRight');
  await expect(pt).toBeFocused();
  await win.keyboard.press('ArrowLeft');
  await expect(rt).toBeFocused();
  await win.keyboard.press('Home');
  await expect(ov).toBeFocused();
  await expect(ov).toHaveAttribute('aria-selected', 'true');
  await win.keyboard.press('ArrowLeft'); // wraps back to the last tab, which may sit under More: it is chosen and focused either way
  // (the chosen tab, or the More button that holds it)
  const onLast = win.getByTestId('stats-tabs').locator('[role="tab"][aria-selected="true"], [data-testid="stats-more"][data-selected="true"]').first();
  await expect(onLast).toBeFocused();
  await expect(win.getByTestId('stats-panel-quality')).toBeVisible({ timeout: 20_000 });
  await win.keyboard.press('ArrowRight'); // wraps forward
  await expect(ov).toBeFocused();
  await win.keyboard.press('End');
  await expect(onLast).toBeFocused();
  await expect(win.getByTestId('stats-panel-quality')).toBeVisible({ timeout: 20_000 });
  await win.keyboard.press('Home');
  await expect(ov).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('stats-overview')).toBeVisible();
  // wait for this Overview's own requests to finish: the next test arms a one-shot failure and must not meet them
  // (the tooltip text "Counted per UTC day" is in the card from its first paint, so the figure itself is what proves the answer came)
  await expect(win.getByTestId('card-reads').locator('.value')).toHaveText(/^[\d,]+$/, { timeout: 30_000 });
  await expect(win.getByTestId('card-views').locator('.value')).toHaveText(/^[\d,]+$/, { timeout: 30_000 });
});

test('owner: a failed request shows "Could not load this." with Retry on its own card, never zero or "Not collected yet."', async () => {
  test.setTimeout(90_000);
  const win = await apps[0].firstWindow();
  const range = win.getByTestId('stats-range');
  const cardValue = (id: string) => win.getByTestId(id).locator('.value');

  // the reads count fails once: only the Engaged reads card says so, the others keep their figures
  await failNext('/v1/stats/events', 1);
  await range.getByRole('button', { name: /^Week/ }).click();
  await expect(win.getByTestId('stats-range-label')).toContainText('Last 7 days', { timeout: 20_000 });
  const reads = win.getByTestId('card-reads');
  await expect(reads.getByTestId('fail-reads')).toContainText('Could not load this.');
  await expect(reads).not.toContainText('Not collected yet.');
  await expect(reads.getByRole('button', { name: 'Retry' })).toBeVisible();
  await expect(win.getByTestId('stats-overview').getByRole('button', { name: 'Retry' })).toHaveCount(1);
  await expect(cardValue('card-views')).toHaveText(/^[\d,]+$/);
  await expect(cardValue('card-visitors')).toHaveText(/^at least [\d,.]+$/);
  await expect(win.getByTestId('chart-views').locator('svg.svg')).toBeVisible();
  await reads.getByRole('button', { name: 'Retry' }).click();
  await expect(reads.getByTestId('fail-reads')).toHaveCount(0, { timeout: 20_000 });
  await expect(reads).toContainText('Counted per UTC day');
  await expect(reads.locator('.tip-text.source')).toContainText('Source: reads count');

  // the overview fails once: Views, visitors and the chart say so (no 0, no empty chart); Engaged reads keeps its figure
  await failNext('/v1/stats/overview', 1);
  await range.getByRole('button', { name: /^Year/ }).click();
  await expect(win.getByTestId('fail-views')).toContainText('Could not load this.', { timeout: 20_000 });
  await expect(win.getByTestId('fail-visitors')).toContainText('Could not load this.');
  await expect(win.getByTestId('fail-chart')).toContainText('Could not load this.');
  for (const id of ['card-views', 'card-visitors', 'chart-views']) {
    await expect(win.getByTestId(id)).not.toContainText('Not collected yet.');
  }
  // a failed card shows no figure at all, so a zero is not drawn either (the chart frame has no headline figure)
  for (const id of ['card-views', 'card-visitors']) await expect(win.getByTestId(id).locator('.value')).toHaveText('');
  await expect(win.getByTestId('chart-views').locator('svg.svg')).toHaveCount(0);
  await expect(reads.getByTestId('fail-reads')).toHaveCount(0, { timeout: 20_000 });
  await win.getByTestId('card-views').getByRole('button', { name: 'Retry' }).click();
  await expect(cardValue('card-views')).toHaveText(/^[\d,]+$/, { timeout: 20_000 });
  await expect(win.getByTestId('fail-chart')).toHaveCount(0);
  await expect(win.getByTestId('stats-overview').getByRole('button', { name: 'Retry' })).toHaveCount(0);
});

test('owner: Now opens Real time; it refreshes every 15 s while the window has focus and only every 120 s when it loses focus', async () => {
  test.setTimeout(450_000);
  const app = apps[0];
  const win = await app.firstWindow();
  await win.getByTestId('stats-range').getByRole('button', { name: 'Now' }).click();
  // the pointer leaves the pill row: two of four runs ended with the Today pill pressed during the blur wait (no
  // event of the page caught it; suspected: a click replayed by the window manager when Electron moves the focus)
  await win.mouse.move(2, 2);
  await expect(win.getByTestId('stats-tabs').getByRole('tab', { name: 'Real time' })).toHaveAttribute('aria-selected', 'true');
  const rt = win.getByTestId('stats-realtime');
  await expect(rt.getByTestId('chart-minutes')).toBeVisible({ timeout: 20_000 });
  await expect(rt.getByTestId('realtime-headline')).toHaveText(/^Views in the last 30 minutes: [\d,]+$/);
  await expect(rt.getByTestId('chart-minutes').getByTestId('column-chart')).toBeVisible();
  await expect(rt.getByTestId('chart-minutes').locator('.tip-text.source')).toContainText('Times: Dar es Salaam time (UTC+3)');
  for (const id of ['chart-minutes', 'chart-pages', 'chart-channels', 'chart-countries']) {
    await expect(rt.getByTestId(id).locator('.tip-text.source')).toContainText('Source: our counter');
  }
  await expect(rt.getByTestId('chart-countries')).toContainText('Tanzania');
  await expect(rt.getByTestId('realtime-status')).toContainText(/^Live, \d\d:\d\d$/);
  expect(await win.evaluate(() => localStorage.getItem('mb-admin-stats-calls'))).toMatch(/^\{"\d+":\{"day":"\d{4}-\d{2}-\d{2}","n":\d+\}\}$/);
  await shoot(win, 'stats-realtime');

  // focused: another question within about 15 s
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  const before = (await calls()).realtime;
  await expect.poll(async () => (await calls()).realtime, { timeout: 40_000, intervals: [1000] }).toBeGreaterThan(before);

  // not focused: the slow rhythm (every 120 s), so nothing for well over a minute
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].blur());
  await win.evaluate(() => window.dispatchEvent(new Event('blur'))); // also when the system gave the window no focus to lose
  // the focus() of the step before may still deliver its own event: say "blur" once more after it has had time to arrive
  await win.waitForTimeout(2_000);
  await win.evaluate(() => window.dispatchEvent(new Event('blur')));
  await win.waitForTimeout(500);
  const still = (await calls()).realtime;
  await win.waitForTimeout(75_000);
  await expect(win.getByTestId('stats-tabs').getByRole('tab', { name: 'Real time' })).toHaveAttribute('aria-selected', 'true');
  expect((await calls()).realtime).toBe(still);

  // Refresh still works by hand
  await rt.getByTestId('realtime-refresh').click();
  await expect.poll(async () => (await calls()).realtime, { timeout: 10_000 }).toBeGreaterThan(still);

  // leaving Real time (another tab) ends its timer: focused and visible, still nothing for well over a minute
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  await win.evaluate(() => window.dispatchEvent(new Event('focus')));
  await clickTab(win, 'Overview');
  await expect(win.getByTestId('stats-overview')).toBeVisible();
  await expect(win.getByTestId('stats-realtime')).toHaveCount(0);
  const closed = (await calls()).realtime;
  await win.waitForTimeout(75_000);
  expect((await calls()).realtime).toBe(closed);
});

test('owner: Pages, Traffic sources, Audience, Engagement, Site search and 404 pages: a source and a table toggle on every panel, the honest wording on each', async () => {
  test.setTimeout(240_000);
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  const range = win.getByTestId('stats-range');
  await range.getByRole('button', { name: /^Month/ }).click();
  const panels = [
    { tab: 'Pages', id: 'pages' }, { tab: 'Traffic sources', id: 'sources' }, { tab: 'Audience', id: 'audience' },
    { tab: 'Engagement', id: 'engagement' }, { tab: 'On-site search', id: 'search' }, { tab: '404 pages', id: '404' },
  ];
  // every panel: a source under every chart, a table toggle for every chart, a CSV once the table is shown
  for (const p of panels) {
    await clickTab(win, p.tab);
    const panel = win.getByTestId(p.id === '404' ? 'stats-panel-notfound' : `stats-panel-${p.id}`);
    await expect(panel.locator('figure.chart-frame').first()).toBeVisible({ timeout: 30_000 });
    const frames = panel.locator('figure.chart-frame');
    const n = await frames.count();
    expect(n, p.tab).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) {
      await expect(frames.nth(i).locator('.tip-text.source'), `${p.tab} ${i}`).toContainText(/Source: (our counter|reads count)/);
      await expect(frames.nth(i).getByRole('button', { name: /^Show (table|chart)$/ }), `${p.tab} ${i}`).toBeVisible();
    }
    await expect(win.getByTestId('panel-status')).toContainText('Last 30 days');
    await frames.first().getByRole('button', { name: 'Show table' }).click();
    await expect(frames.first().getByTestId('csv-download')).toBeVisible();
    await expect(frames.first().getByRole('button', { name: 'Show chart' })).toHaveAttribute('aria-pressed', 'true');
    await shoot(win, `stats-${p.id}`);
  }

  // Traffic sources: named rows, whole-percent shares, the vs previous column in the table
  await clickTab(win, 'Traffic sources');
  const channels = win.getByTestId('dim-channel');
  await expect(channels).toContainText('WhatsApp', { timeout: 20_000 });
  await expect(channels).toContainText('Search engines');
  await expect(channels.locator('.value').first()).toHaveText(/^[\d,]+ \(\d+%\)$/);
  await expect(channels.locator('.tip-text').first()).toContainText('whole percents');
  await channels.getByRole('button', { name: 'Show table' }).click();
  await expect(channels.getByRole('columnheader', { name: /vs previous/ })).toBeVisible();
  await expect(win.getByTestId('dim-utm_campaign')).toContainText('blog_move');

  // Audience: the sentence, a bar list (no map), places with their note
  await clickTab(win, 'Audience');
  await expect(win.getByTestId('dim-lead')).toHaveText(/^\d+% of views came from Tanzania\.$/, { timeout: 20_000 });
  await expect(win.getByTestId('dim-country')).toContainText('Tanzania');
  await expect(win.getByTestId('dim-region')).toContainText("From the network's location, often the operator's city.");
  await expect(win.getByTestId('stats-panel-audience').locator('canvas, svg.map')).toHaveCount(0);
  await expect(win.getByTestId('dim-screen')).toContainText('Phone');

  // Engagement: two groups, two sources, no total
  await clickTab(win, 'Engagement');
  await expect(win.getByTestId('engagement-counter')).toContainText('Source: our counter', { timeout: 20_000 });
  await expect(win.getByTestId('engagement-engage')).toContainText('Source: reads count');
  await expect(win.getByTestId('stats-panel-engagement')).not.toContainText(/\btotal\b/i);

  // Site search: the placeholders literally, with their explanation, and "no results" as words
  await clickTab(win, 'On-site search');
  const terms = win.getByTestId('search-terms');
  await expect(terms).toContainText('(number or address removed)', { timeout: 20_000 });
  await expect(terms).toContainText('(rare terms)');
  await expect(terms.locator('.tip-text')).toContainText('groups the terms that fewer than 2 different readers searched on a day'); // the explanation lives in the panel's "i"
  await expect(terms).toContainText('kidato cha sita (no results)');

  // 404 pages: first and last seen, a link that opens the page on the site
  await clickTab(win, '404 pages');
  const row = win.getByTestId('notfound-row').filter({ hasText: '/old-page/' });
  await expect(row).toContainText('First seen', { timeout: 20_000 });
  await expect(row.getByRole('link')).toHaveAttribute('href', 'https://mayobebros.com/old-page/');
  await expect(win.getByTestId('notfound-row').filter({ hasText: '(other paths)' }).getByRole('link')).toHaveCount(0);

  // a change of range is announced and the lists are asked again
  await range.getByRole('button', { name: /^Week/ }).click();
  await expect(win.getByTestId('panel-status')).toContainText('Last 7 days', { timeout: 20_000 });
});

test('owner: Google Search: Words and Pages, two separate charts, the Pacific-Time note, the rewrite list, a gap day as "No data"; the Overview has its own Google group', async () => {
  test.setTimeout(240_000);
  await gsc({ connected: true, indexing: 'good' });
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  const range = win.getByTestId('stats-range');
  await range.getByRole('button', { name: /^Month/ }).click();
  await clickTab(win, 'Google Search');
  const view = win.getByTestId('google-view');
  await expect(view.getByTestId('google-card-clicks')).toContainText('Source: Google Search Console', { timeout: 30_000 });
  for (const id of ['clicks', 'impressions', 'ctr', 'position']) await expect(view.getByTestId(`google-card-${id}`)).toContainText('Source: Google Search Console');
  await expect(view.getByTestId('google-card-clicks').locator('.value')).toHaveText(/^[\d,]+$/);
  await expect(view.getByTestId('google-card-position').locator('.value')).toHaveText(/^\d+(\.\d)?$/);
  // not visits, not views, not added to the counter
  await expect(view.getByTestId('google-notes')).toContainText('It is not a visit and is never added to the counter');
  await expect(view).not.toContainText(/Source: (our counter|reads count)/);

  // two separate charts, each with its own source line and the Pacific-Time footer
  const clicks = view.getByTestId('google-chart-clicks');
  const imps = view.getByTestId('google-chart-impressions');
  await expect(view.locator('figure.chart-frame')).toHaveCount(2);
  await expect(clicks.locator('figure.chart-frame')).toHaveCount(1);
  await expect(imps.locator('figure.chart-frame')).toHaveCount(1);
  await expect(clicks.locator('.tip-text.source')).toContainText('Source: Google Search Console');
  await expect(imps.locator('.tip-text.source')).toContainText('Source: Google Search Console');
  await expect(clicks.locator('.tip-text.source')).toContainText("Days: Pacific Time (Google's days)");
  await expect(imps.locator('.tip-text.source')).toContainText("Days: Pacific Time (Google's days)");
  await expect(clicks.locator('svg[role="img"], svg').first()).toBeVisible();
  await expect(view.getByTestId('google-notes')).toContainText('Pacific Time');
  await expect(view.getByTestId('google-notes')).toContainText('about 3 days behind');
  await expect(view.getByTestId('google-range')).toContainText(/Days shown: \d+ \w+ \d{4} to \d+ \w+ \d{4}/);

  // the chart's text alternative: its table, a gap day says "No data" (never 0)
  await clicks.getByRole('button', { name: 'Show table' }).click();
  await expect(clicks.locator('td.gap, th.gap').first()).toHaveText('No data');
  expect(await clicks.locator('td.gap').count()).toBeGreaterThanOrEqual(1); // the made-up gap day and failed day have no figures
  await clicks.getByRole('button', { name: 'Show chart' }).click();

  // "Good position, few clicks": the word at about position 4 with almost no clicks is listed; the one at position 30 is not
  const rewrite = view.getByTestId('google-rewrite');
  await expect(rewrite).toContainText('necta csee results');
  await expect(rewrite).toContainText('Rewrite the title and description.');
  await expect(rewrite).not.toContainText('tcu guidebook 2026');
  await expect(rewrite.getByTestId('google-rewrite-row')).toHaveCount(1);
  await expect(rewrite).toContainText('position 10 or better');

  // the table: every column sorts, a CSV is one press away, the long word is whole in the table
  const table = view.getByTestId('google-table');
  await expect(table).toContainText('tcu guidebook 2026');
  await expect(table).toContainText(TERM);
  // a search word with a right-to-left override and a zero-width space is shown plain (round 1: no direction marks reach the screen)
  await expect(table).toContainText('spoof elbat word');
  const bidi = await win.getByTestId('google-view').evaluate((el) => /[\u202a-\u202e\u2066-\u2069\u200b-\u200f\ufeff]/.test(el.textContent ?? ''));
  expect(bidi, 'no direction or zero-width character in the Google panel').toBe(false);
  await expect(view.getByTestId('google-notes')).toContainText('hidden because few people typed them');
  await expect(table.getByTestId('csv-download')).toBeVisible();
  await table.getByRole('button', { name: /^Clicks/ }).click();
  await expect(table.getByRole('columnheader', { name: /Clicks/ })).toHaveAttribute('aria-sort', 'ascending');
  await table.getByRole('button', { name: /^Clicks/ }).click();
  await expect(table.getByRole('columnheader', { name: /Clicks/ })).toHaveAttribute('aria-sort', 'descending');
  await table.getByRole('button', { name: /^Average position/ }).click();
  await expect(table.getByRole('columnheader', { name: /Average position/ })).toHaveAttribute('aria-sort', 'ascending');
  // the 44 px targets of this panel
  for (const el of [view.getByRole('tab', { name: 'Words' }), view.getByRole('tab', { name: 'Pages' }), table.getByTestId('csv-download')]) {
    const box = await el.boundingBox();
    expect(box && box.height >= 43.5 && box.width >= 43.5, 'a target of at least 44 px').toBeTruthy();
  }
  await shoot(win, 'stats-google');

  // the tab strip of the panel takes Left and Right
  await view.getByRole('tab', { name: 'Words' }).focus();
  await win.keyboard.press('ArrowRight');
  await expect(view.getByRole('tab', { name: 'Pages' })).toHaveAttribute('aria-selected', 'true');
  await expect(view.getByRole('tab', { name: 'Pages' })).toBeFocused();
  await expect(view.getByTestId('google-table')).toContainText('All pages');
  await expect(view.getByTestId('google-table')).toContainText('/post/');
  await win.keyboard.press('ArrowLeft');
  await expect(view.getByRole('tab', { name: 'Words' })).toHaveAttribute('aria-selected', 'true');

  // the Overview: the Google group is apart from the counter's cards, with its own source
  await clickTab(win, 'Overview');
  const kpis = win.getByTestId('google-kpis');
  await expect(kpis.getByTestId('kpi-clicks')).toContainText('Source: Google Search Console', { timeout: 30_000 });
  await expect(kpis.getByTestId('kpi-impressions').locator('.value')).toHaveText(/^[\d,]+$/);
  await expect(kpis.getByTestId('kpi-position').locator('.value')).toHaveText(/^\d+(\.\d)?$/);
  await expect(kpis.getByTestId('kpi-indexed').locator('.value')).toHaveText(/^[\d,]+ of [\d,]+$/);
  await expect(kpis.getByTestId('kpi-top').locator('li')).toHaveCount(10);
  // the Overview's clicks and impressions are the Pages totals the Google tab shows (not the lower Words totals), and it carries the caveat
  await expect(kpis.getByTestId('google-kpis-intro')).toContainText('lower than Search Console shows');
  await expect(kpis.getByTestId('google-kpis-intro')).toContainText('(Pacific Time). Only the top');
  await expect(kpis.getByTestId('google-kpis-intro')).toContainText("(Pacific Time). Only the top 1,000 pages");
  const kClicks = await kpis.getByTestId('kpi-clicks').locator('.value').innerText();
  const kImps = await kpis.getByTestId('kpi-impressions').locator('.value').innerText();
  await clickTab(win, 'Google Search');
  await win.getByTestId('google-view').getByRole('tab', { name: 'Pages' }).click();
  await expect(win.getByTestId('google-card-clicks').locator('.value')).toHaveText(kClicks, { timeout: 30_000 });
  await expect(win.getByTestId('google-card-impressions').locator('.value')).toHaveText(kImps);
  await clickTab(win, 'Overview');
  await expect(kpis.getByTestId('kpi-indexed')).toContainText('indexable articles', { timeout: 30_000 });
  await expect(kpis).toContainText('never added to them');
  await expect(win.getByTestId('stats-cards')).not.toContainText('Google');
  await expect(win.getByTestId('card-views')).toContainText('Source: our counter');
});

test('owner: Search Console connected but nothing saved yet: one plain sentence, no figure, no chart, never 0', async () => {
  test.setTimeout(240_000);
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  try {
    await gsc({ connected: true, data: 'empty' });
    await clickTab(win, 'Google Search');
    const empty = win.getByTestId('google-empty');
    await expect(empty).toBeVisible({ timeout: 30_000 });
    await expect(empty).toContainText('Connected. No day has been saved yet; the first one arrives within a day or two.');
    await expect(empty).toContainText('Source: Google Search Console');
    const view = win.getByTestId('google-view');
    await expect(view.locator('figure.chart-frame')).toHaveCount(0);
    await expect(view.getByTestId('google-cards')).toHaveCount(0);
    await expect(view.getByTestId('google-table')).toHaveCount(0);
    await expect(view).not.toContainText('Days shown');
    expect(await view.innerText(), 'no digit anywhere in the empty Google tab').not.toMatch(/[0-9]/);
    await view.getByRole('tab', { name: 'Pages' }).click();
    await expect(view.getByTestId('google-empty')).toBeVisible();

    await clickTab(win, 'Overview');
    const off = win.getByTestId('google-kpis-empty');
    await expect(off).toContainText('Connected. No day has been saved yet', { timeout: 30_000 });
    await expect(win.getByTestId('kpi-clicks')).toHaveCount(0);
    await expect(win.getByTestId('kpi-impressions')).toHaveCount(0);
    await expect(win.getByTestId('kpi-position')).toHaveCount(0);
    await expect(win.getByTestId('kpi-top')).toHaveCount(0);
    await expect(win.getByTestId('google-kpis')).not.toContainText('Days shown');
  } finally {
    await gsc({ connected: true, data: 'full', indexing: 'good' });
    await clickTab(win, 'Overview');
  }
});

test('owner: Search Console not connected: no figure anywhere, in words; the Indexed articles line is Pass, Fail or Not known by its rules', async () => {
  test.setTimeout(240_000);
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  try {
    await gsc({ connected: false });
    await clickTab(win, 'Google Search');
    const nc = win.getByTestId('google-not-connected');
    await expect(nc).toBeVisible({ timeout: 30_000 });
    await expect(nc).toContainText('Google Search is not connected yet.');
    await expect(nc).toContainText('The owner connects it on the server');
    await expect(win.getByTestId('google-view').locator('figure.chart-frame')).toHaveCount(0);
    await expect(win.getByTestId('google-cards')).toHaveCount(0);
    expect(await win.getByTestId('google-view').innerText()).not.toMatch(/\d/);
    await clickTab(win, 'Overview');
    await expect(win.getByTestId('google-kpis-off')).toContainText('The owner sets it up on the server', { timeout: 30_000 });
    await expect(win.getByTestId('kpi-clicks')).toHaveCount(0);

    // readiness: not connected = Not known, with who sets it up
    await nav(win, 'AdSense readiness').click();
    const line = win.locator('li[data-id="search-console"]');
    await expect(line).toContainText('Not known', { timeout: 20_000 });
    await expect(line).toContainText('Search Console is not connected. The owner sets it up on the server.');
    await expect(win.getByTestId('ready-summary')).toContainText('Not ready to apply.');

    await gsc({ connected: true, indexing: 'good' });
    await win.getByRole('button', { name: 'Check again' }).click();
    await expect(line).toContainText('Pass', { timeout: 20_000 });
    await expect(line).toContainText(/\d+ of \d+ checked articles are indexed \(9\d%\)\./);
    await expect(line).toContainText('Indexed articles');

    await gsc({ indexing: 'low' });
    await win.getByRole('button', { name: 'Check again' }).click();
    await expect(line).toContainText('Fail', { timeout: 20_000 });
    await expect(line).toContainText(/\(80%\)/);
    await expect(win.getByTestId('ready-summary')).toContainText('Not ready to apply.');

    await gsc({ indexing: 'stale' });
    await win.getByRole('button', { name: 'Check again' }).click();
    await expect(line).toContainText('Not known', { timeout: 20_000 });
    await expect(line).toContainText('more than 8 days');

    await gsc({ indexing: 'none' });
    await win.getByRole('button', { name: 'Check again' }).click();
    await expect(line).toContainText('No article has been checked yet', { timeout: 20_000 });
  } finally {
    await gsc({ connected: true, indexing: 'good' });
    // later tests expect to start on Stats
    await nav(win, 'Stats').click();
    await expect(win.getByRole('heading', { name: 'Stats', level: 1 })).toBeVisible();
  }
});

test('owner: Page speed: three vitals with a word and an icon, three charts, Cloudflare visits apart from the counter, the server\'s notes, a gap day as "No data"; the Overview has its own Cloudflare group', async () => {
  test.setTimeout(300_000);
  await cwa({ connected: true, data: 'full', failing: false });
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  const range = win.getByTestId('stats-range');
  await clickTab(win, 'Overview');
  await range.getByRole('button', { name: /^Month/ }).click();

  // the tab strip: Page speed follows Google Search and takes the arrow keys
  await clickTab(win, 'Google Search');
  await tabs.getByRole('tab', { name: 'Google Search', exact: true }).focus();
  await win.keyboard.press('ArrowRight');
  const tab = tabs.getByRole('tab', { name: 'Page speed', exact: true });
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(tab).toBeFocused();

  const view = win.getByTestId('speed-view');
  await expect(view.getByTestId('speed-card-lcp')).toBeVisible({ timeout: 30_000 });
  const SOURCE = 'Source: Cloudflare Web Analytics (sampled)';
  // within 1% of a limit the text is at full precision (2,492 ms, 200.4 ms, 0.1004) so it never contradicts the word
  const unit = { lcp: /^(\d\.\d\d s|[\d,]+(\.\d+)? ms)$/, inp: /^\d+(\.\d+)? ms$/, cls: /^\d\.\d{3,6}$/ };
  for (const id of ['lcp', 'inp', 'cls'] as const) {
    const card = view.getByTestId(`speed-card-${id}`);
    await expect(card).toContainText(SOURCE);
    await expect(card.getByTestId(`speed-${id}-latest`).locator('.value')).toHaveText(unit[id]);
    await expect(card.getByTestId(`speed-${id}-median`).locator('.value')).toHaveText(unit[id]);
    // the status is a word AND an icon
    for (const part of ['latest', 'median']) {
      const status = card.getByTestId(`speed-${id}-${part}-status`);
      await expect(status).toHaveText(/^(Good|Needs work|Poor)$/);
      await expect(status.locator('svg')).toHaveCount(1);
    }
    await expect(card).toContainText('Latest day, ');
    await expect(card).toContainText('Typical day, ');
    await expect(card.locator('.tip-text')).toContainText('Typical day: the middle of the daily 75th percentiles in this range. It is not the 75th percentile of the whole range.');
    // a chart of its own
    const chart = view.getByTestId(`speed-chart-${id}`);
    await expect(chart.locator('.tip-text.source')).toContainText(SOURCE);
    await expect(chart.locator('.tip-text.source')).toContainText('Days: UTC, as Cloudflare counts them');
  }
  expect(await view.locator('figure.chart-frame').count(), 'three vitals and the visits: four separate charts').toBe(4);

  // the notes of the server, shown in full
  const about = view.getByTestId('speed-about');
  await expect(about).toContainText('Each speed value is the 75th percentile of one day');
  await expect(about).toContainText('not a 75th percentile of the range');
  await expect(about).toContainText('Visits and page views are estimates');

  // the visits are a block of their own and never a counter figure
  const visits = view.getByTestId('speed-visits');
  await expect(visits).toContainText('Visits seen by Cloudflare (sampled)');
  await expect(visits).toContainText(SOURCE);
  await expect(visits).toContainText('never added to the counter');
  const cfVisitsText = await visits.getByTestId('speed-visits-visits').locator('.value').innerText();
  expect(cfVisitsText).toMatch(/^[\d,]+$/);
  await expect(visits.getByTestId('speed-visits-coverage')).toContainText(/\d+ of 30 days, one day has no data/);

  // the table: the gap day and the day without speed numbers
  const table = view.getByTestId('speed-table');
  const gapDay = plusDays(cwaNewest(), -6);
  const noVitals = plusDays(cwaNewest(), -3);
  const gapRow = table.locator('tr', { hasText: gapDay });
  await expect(gapRow.locator('td')).toHaveText(['No data', 'No data', 'No data', 'No data', 'No data']);
  const bare = table.locator('tr', { hasText: noVitals });
  await expect(bare.locator('td').nth(0)).toHaveText('No data');
  await expect(bare.locator('td').nth(2)).toHaveText('No data');
  await expect(bare.locator('td').nth(3)).toHaveText(/^\d+$/);
  await expect(table.getByTestId('csv-download')).toBeVisible();
  const box = await table.getByTestId('csv-download').boundingBox();
  expect(box && box.height >= 43.5 && box.width >= 43.5, 'the CSV button is a 44 px target').toBeTruthy();
  await shoot(win, 'stats-page-speed');

  // Week: the gap day is the first of the 7 days
  await range.getByRole('button', { name: /^Week/ }).click();
  await expect(view.getByTestId('speed-visits-coverage')).toHaveText('Last 7 days: 6 of 7 days, one day has no data.', { timeout: 30_000 });
  await expect(view.getByTestId('speed-gap')).toContainText('1 day has no figures yet and is left out.');
  await expect(view.getByTestId('speed-range-label')).toContainText('Last 7 days: ');

  // Today: Cloudflare's day is saved after it ends, so it shows yesterday and says so
  await range.getByRole('button', { name: /^Today/ }).click();
  await expect(view.getByTestId('speed-range-label')).toContainText('Yesterday (the newest day saved)', { timeout: 30_000 });
  await expect(view.getByTestId('speed-note-today')).toContainText('This shows yesterday (UTC)');
  await expect(view.getByTestId('speed-visits-coverage')).toHaveText('Yesterday (the newest day saved): 1 of 1 day.');

  // the Overview: the Cloudflare group is apart from the counter's cards, with its own source and its own sum
  await range.getByRole('button', { name: /^Month/ }).click();
  await clickTab(win, 'Overview');
  const group = win.getByTestId('cloudflare-visits');
  await expect(group.getByTestId('cf-visits')).toContainText(SOURCE, { timeout: 30_000 });
  await expect(group.getByTestId('cf-visits').locator('.value')).toHaveText(cfVisitsText);
  await expect(group.getByTestId('cf-pageviews')).toContainText(SOURCE);
  await expect(group.getByTestId('cf-visits')).toContainText(/Last 30 days: \d+ of 30 days, one day has no data\./);
  await expect(group.getByTestId('cloudflare-intro')).toContainText('never added to them');
  await expect(group.getByTestId('cloudflare-note-sampled')).toContainText('Visits and page views are estimates');
  // the group's history chart: the saved days as a chart of its own (a gap day is a break and "No data", never 0)
  await expect(group.locator('#cf-title > span:first-child')).toHaveText('Earlier visits (Cloudflare, sampled)');
  const history = group.getByTestId('cloudflare-chart');
  await expect(history.locator('.title > span:first-child')).toHaveText('Visits per day, counted by Cloudflare');
  await expect(history.locator('.tip-text.source')).toContainText(SOURCE);
  await expect(history.locator('.tip-text.source')).toContainText('Days: UTC, as Cloudflare counts them');
  await expect(history.locator('.note')).toContainText('A break in the line is a day Cloudflare recorded no events for. It is not zero.');
  await expect(history.locator('svg').first()).toBeVisible();
  await history.getByRole('button', { name: 'Show table' }).click();
  await expect(history.locator('tr', { hasText: longDay(plusDays(cwaNewest(), -6)) }).locator('td')).toHaveText(['No data']);
  await history.getByRole('button', { name: 'Show chart' }).click();
  await expect(win.getByTestId('cloudflare-counter-new'), 'the seeded counter has views, so no "counter is new" sentence').toHaveCount(0);
  await expect(win.getByTestId('stats-cards')).not.toContainText('Cloudflare');
  await expect(win.getByTestId('chart-views')).not.toContainText('Cloudflare');
  await expect(win.getByTestId('card-views')).toContainText('Source: our counter');
  expect(await win.getByTestId('stats-cards').locator('section.fig').count(), 'the counter keeps its four figures').toBe(4);
  await shoot(win, 'stats-overview-cloudflare');
});

test('owner: Page speed not connected, connected with nothing saved, failing: plain sentences, no figure, never 0; Retry works', async () => {
  test.setTimeout(300_000);
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  const range = win.getByTestId('stats-range');
  try {
    await range.getByRole('button', { name: /^Month/ }).click();
    // not connected
    await cwa({ connected: false });
    await clickTab(win, 'Page speed');
    const nc = win.getByTestId('speed-not-connected');
    await expect(nc).toBeVisible({ timeout: 30_000 });
    await expect(nc).toContainText('Page speed is not connected yet.');
    await expect(nc).toContainText('The owner connects Cloudflare Web Analytics on the server');
    await expect(nc).toContainText('site tag');
    expect(await win.getByTestId('speed-view').innerText(), 'no digit in the not-connected panel').not.toMatch(/\d/);
    await expect(win.getByTestId('speed-view').locator('figure.chart-frame')).toHaveCount(0);
    await clickTab(win, 'Overview');
    await expect(win.getByTestId('cloudflare-quiet')).toContainText('The owner sets it up on the server', { timeout: 30_000 });
    await expect(win.getByTestId('cf-visits')).toHaveCount(0);
    expect(await win.getByTestId('cloudflare-visits').innerText(), 'no digit in the Overview line').not.toMatch(/\d/);

    // connected, nothing saved yet
    await cwa({ connected: true, data: 'empty' });
    await clickTab(win, 'Page speed');
    const empty = win.getByTestId('speed-empty');
    await expect(empty).toContainText('Connected. No day has been saved yet; the first one arrives within a day or two.', { timeout: 30_000 });
    expect(await win.getByTestId('speed-view').innerText(), 'no digit, so no 0, in the empty panel').not.toMatch(/\d/);
    await expect(win.getByTestId('speed-view').locator('figure.chart-frame')).toHaveCount(0);
    await expect(win.getByTestId('speed-cards')).toHaveCount(0);
    await clickTab(win, 'Overview');
    await expect(win.getByTestId('cloudflare-quiet')).toContainText('Connected. No day has been saved yet', { timeout: 30_000 });
    expect(await win.getByTestId('cloudflare-visits').innerText()).not.toMatch(/\d/);

    // failing, with nothing saved
    await cwa({ connected: true, data: 'empty', failing: true });
    await clickTab(win, 'Page speed');
    const none = win.getByTestId('speed-failing');
    await expect(none).toBeVisible({ timeout: 30_000 });
    await expect(none.getByTestId('speed-failing-text')).toHaveText('Cloudflare refused the token for Web Analytics');
    await expect(none).toContainText('No day has been saved, so there are no figures to show.');
    await expect(win.getByTestId('speed-cards')).toHaveCount(0);
    await expect(win.getByTestId('speed-empty')).toHaveCount(0);
    await clickTab(win, 'Overview');
    await expect(win.getByTestId('cloudflare-quiet')).toContainText('Cloudflare refused the token for Web Analytics', { timeout: 30_000 });
    await expect(win.getByTestId('cf-visits')).toHaveCount(0);

    // failing, with older numbers: the sentence, and the numbers labelled with their last-saved day
    await cwa({ connected: true, data: 'full' });
    await cwa({ failing: true });
    await clickTab(win, 'Page speed');
    const failing = win.getByTestId('speed-failing');
    await expect(failing).toBeVisible({ timeout: 30_000 });
    await expect(win.getByTestId('speed-last-saved')).toHaveText(`The figures below were saved up to ${longDay(cwaNewest())}. They are not the newest.`);
    await expect(win.getByTestId('speed-card-lcp')).toBeVisible();
    await failing.getByRole('button', { name: 'Retry' }).click();
    await expect(failing).toBeVisible(); // still failing: the server's answer has not changed
    await clickTab(win, 'Overview');
    await expect(win.getByTestId('cloudflare-failure')).toContainText(`The figures below were saved up to ${longDay(cwaNewest())}.`, { timeout: 30_000 });
    await expect(win.getByTestId('cf-visits')).toBeVisible();

    // the sync works again: Retry brings the normal view back
    await clickTab(win, 'Page speed');
    await expect(failing).toBeVisible({ timeout: 30_000 });
    await cwa({ failing: false });
    await failing.getByRole('button', { name: 'Retry' }).click();
    await expect(win.getByTestId('speed-failing')).toHaveCount(0, { timeout: 30_000 });
    await expect(win.getByTestId('speed-card-lcp')).toBeVisible();
  } finally {
    await cwa({ connected: true, data: 'full', failing: false });
    await clickTab(win, 'Overview');
  }
});

test('owner: a refusal on the speed route says so without Retry, a 503 says so with Retry', async () => {
  test.setTimeout(180_000);
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  const range = win.getByTestId('stats-range');
  await range.getByRole('button', { name: /^Month/ }).click();
  await clickTab(win, 'Page speed');
  await expect(win.getByTestId('speed-card-lcp')).toBeVisible({ timeout: 30_000 });
  await failNext('/v1/stats/speed', 1, 403);
  await range.getByRole('button', { name: /^Week/ }).click();
  const refused = win.getByTestId('speed-fail');
  await expect(refused).toContainText('Your role cannot see these figures.', { timeout: 20_000 });
  await expect(refused.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(win.getByTestId('speed-cards')).toHaveCount(0);
  await failNext('/v1/stats/speed', 1, 503);
  await range.getByRole('button', { name: /^Month/ }).click();
  await expect(win.getByTestId('speed-fail')).toContainText('Could not load this.', { timeout: 20_000 });
  await win.getByTestId('speed-fail').getByRole('button', { name: 'Retry' }).click();
  await expect(win.getByTestId('speed-card-lcp')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('speed-fail')).toHaveCount(0);
  await clickTab(win, 'Overview');
});

test('owner: a 404 link opens through the allow-list; a refusal shows no figure; a 503 says so and Retry works', async () => {
  test.setTimeout(120_000);
  const app = apps[0];
  const win = await app.firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  const range = win.getByTestId('stats-range');
  await range.getByRole('button', { name: /^Month/ }).click();
  await clickTab(win, '404 pages');

  // the click goes through the main process's window-open handler (https://mayobebros.com only); the real browser is replaced by a recorder
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    shell.openExternal = (u: string) => {
      g.__opened.push(u);
      return Promise.resolve();
    };
  });
  const link = win.getByTestId('notfound-row').filter({ hasText: '/old-page/' }).getByRole('link');
  await expect(link).toBeVisible({ timeout: 20_000 });
  await link.click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened), { timeout: 10_000 }).toEqual(['https://mayobebros.com/old-page/']);

  // refused (403): the sentence and no figure, no Retry
  await failNext('/v1/stats/notfound', 1, 403);
  await range.getByRole('button', { name: /^Week/ }).click();
  const fail = win.getByTestId('panel-fail');
  await expect(fail).toContainText('Your role cannot see these figures.', { timeout: 20_000 });
  await expect(fail.getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(win.getByTestId('stats-panel-notfound').locator('figure.chart-frame')).toHaveCount(0);
  await expect(win.getByTestId('notfound-row')).toHaveCount(0);

  // 503 rows_budget: "Could not load this." with Retry, and Retry brings the list back
  await failNext('/v1/stats/notfound', 1, 503);
  await range.getByRole('button', { name: /^Month/ }).click();
  await expect(win.getByTestId('panel-fail')).toContainText('Could not load this.', { timeout: 20_000 });
  await win.getByTestId('panel-fail').getByRole('button', { name: 'Retry' }).click();
  await expect(win.getByTestId('notfound-row').first()).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('panel-fail')).toHaveCount(0);
});

test('owner: Data quality shows the sources, the strip calendar, a failed day and the fixed notes; a refusal shows no figure', async () => {
  test.setTimeout(120_000);
  const win = await apps[0].firstWindow();
  const tabs = win.getByTestId('stats-tabs');
  await nav(win, 'Stats').click();
  await win.getByTestId('stats-range').getByRole('button', { name: /^Month/ }).click();
  await clickTab(win, 'Data quality');
  const panel = win.getByTestId('stats-panel-quality');
  const sources = panel.getByTestId('dq-sources');
  await expect(sources).toBeVisible({ timeout: 30_000 });
  await expect(sources).toContainText('Source: our counter');
  await expect(sources.locator('li', { hasText: 'our counter' })).toContainText('Connected');
  await expect(sources.locator('li', { hasText: 'Google Search Console' })).toContainText('Connected'); // the dev seed connects it (C2); not-connected is covered in the Google tests
  // the strip calendar: a sentence, the squares, and the failed day (seed: 5 days ago) said in words as well
  await expect(panel.getByTestId('strip-summary')).toContainText(/^30 days: \d+ with figures/);
  await expect(panel.getByTestId('strip-summary')).toContainText('without figures');
  await expect(panel.locator('.cell[data-kind="gap"]').first()).toBeVisible();
  await expect(panel.getByRole('list', { name: 'Days that are not plain data' })).toContainText('no figures, counting failed');
  // failed and lost days: the job in words, the state in words, the error in plain words
  const jobs = panel.getByTestId('dq-jobs');
  await expect(jobs).toContainText('Daily roll-up');
  await expect(jobs).toContainText('Failed');
  await expect(jobs).toContainText('The analytics query failed.');
  // accepted and set aside by reason, counts only
  await expect(panel.getByTestId('dq-days')).toContainText('Known bots');
  await expect(panel.getByTestId('dq-days')).toContainText('Do Not Track or Global Privacy Control');
  await expect(panel.getByTestId('dq-rate')).toContainText('Every view is counted.');
  await expect(panel.getByTestId('dq-notes')).toContainText('Africa/Dar_es_Salaam');
  await expect(panel.getByTestId('dq-notes')).toContainText('ad blockers');
  await expect(panel.getByTestId('dq-notes')).toContainText('lower estimate');
  await expect(panel.getByTestId('dq-notes')).toContainText('accepted the cookie notice'); // the seed has a partial day
  await expect(win.getByTestId('panel-status')).toContainText('Last 30 days');
  // no visitor identifier anywhere on the panel
  await expect(panel).not.toContainText(/visitor hash|fingerprint/i);
  await shoot(win, 'stats-quality');

  // refused (403): the sentence and no figure, no Retry
  await failNext('/v1/stats/quality', 1, 403);
  await win.getByTestId('stats-range').getByRole('button', { name: /^Week/ }).click();
  await expect(win.getByTestId('panel-fail')).toContainText('Your role cannot see these figures.', { timeout: 20_000 });
  await expect(win.getByTestId('panel-fail').getByRole('button', { name: 'Retry' })).toHaveCount(0);
  await expect(panel.getByTestId('dq-sources')).toHaveCount(0);
});

test('owner: the Dashboard shows the counter figures with their source, no percent; a failed figure says so and Try again restores it', async () => {
  test.setTimeout(120_000);
  const win = await apps[0].firstWindow();
  await nav(win, 'Dashboard').click();
  const views = win.locator('.stat', { hasText: 'Views today (so far)' });
  const vis = win.locator('.stat', { hasText: 'Average daily visitors (7 days)' });
  await expect(views).toBeVisible({ timeout: 30_000 });
  await expect(views.locator('.value')).toHaveText(/^\d[\d,]*$/, { timeout: 30_000 });
  // the card names its source on its face; the rules (a day today is not finished, so it is not compared) are in its hover text
  await expect(views).toContainText('Counted by our counter');
  await expect(views).toContainText('so far, until');
  await expect(views).toHaveAttribute('title', /Today is not compared with a full day/);
  await expect(views.getByTestId('card-spark')).toHaveCount(0); // the card is numbers only now; its seven-day sentence stays for screen readers:
  await expect(views.getByTestId('card-spark-text')).toContainText('Views per day, last 7 days');
  await expect(vis.locator('.value')).toHaveText(/^at least \d+/, { timeout: 30_000 });
  await expect(vis).toContainText('Counted by our counter');
  await expect(vis).toHaveAttribute('title', /today so far is included/);
  for (const c of [views, vis]) await expect(c).not.toContainText(/%|vs previous/);
  await shoot(win, 'dashboard-site-figures');

  // the overview answers fail: no figure, no zero; Try again brings them back
  await nav(win, 'Posts').click();
  await failNext('/v1/stats/overview', 2);
  await nav(win, 'Dashboard').click();
  await expect(win.locator('.stat', { hasText: 'Views today (so far)' }).locator('.value')).toHaveText('Could not load this.', { timeout: 30_000 });
  await expect(win.locator('.stat', { hasText: 'Average daily visitors (7 days)' }).locator('.value')).toHaveText('Could not load this.');
  await win.getByTestId('site-figures-error').getByRole('button', { name: 'Try again' }).click();
  await expect(win.locator('.stat', { hasText: 'Views today (so far)' }).locator('.value')).toHaveText(/^\d[\d,]*$/, { timeout: 30_000 });

  // the quality answer is refused: no cards and no figure at all
  await nav(win, 'Posts').click();
  await failNext('/v1/stats/quality', 1, 403);
  await nav(win, 'Dashboard').click();
  await expect(win.locator('.stat', { hasText: 'Published posts' }).locator('.value')).toHaveText(/^\d+$/, { timeout: 20_000 });
  await expect(win.locator('.stat', { hasText: 'Views today' })).toHaveCount(0);
  await expect(win.locator('.stat', { hasText: 'Average daily visitors' })).toHaveCount(0);
});

test("owner: Account has \"Don't count my visits\", which opens exactly the privacy page section in the browser", async () => {
  test.setTimeout(120_000);
  const app = apps[0];
  const win = await app.firstWindow();
  await nav(win, 'Account & Security').click();
  const box = win.getByTestId('opt-out');
  await expect(box).toBeVisible({ timeout: 20_000 });
  await expect(box).toContainText('Do this once in every browser you use to read the site.');
  await app.evaluate(({ shell }) => {
    const g = globalThis as unknown as { __opened: string[] };
    g.__opened = [];
    shell.openExternal = (u: string) => {
      g.__opened.push(u);
      return Promise.resolve();
    };
  });
  await box.getByRole('link', { name: /Don't count my visits/ }).click();
  await expect.poll(() => app.evaluate(() => (globalThis as unknown as { __opened: string[] }).__opened), { timeout: 10_000 }).toEqual(['https://mayobebros.com/privacy-policy/#stats-off']);
});

test('publisher: only the Posts tab (no Overview, no Real time, no Now)', async () => {
  test.setTimeout(120_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { win } = await start(PUB.email, PUB.password, team.members[PUB.email]);
  // the Dashboard (where the sign-in lands): their own posts' card and nothing site-wide
  await expect(win.locator('.stat', { hasText: 'Views of my posts (7 days)' })).toBeVisible({ timeout: 30_000 });
  await expect(win.locator('.stat', { hasText: 'Views of my posts (7 days)' })).toContainText('Counted by our counter');
  await expect(win.locator('.stat', { hasText: 'Views today' })).toHaveCount(0);
  await expect(win.locator('.stat', { hasText: 'Average daily visitors' })).toHaveCount(0);
  await nav(win, 'Stats').click();
  await expect(win.getByRole('heading', { name: 'Stats', level: 1 })).toBeVisible();
  await expect(win.getByTestId('stats-tabs').getByRole('tab')).toHaveCount(1);
  await expect(win.getByTestId('stats-tabs').getByRole('tab', { name: 'Posts' })).toBeVisible();
  await expect(win.getByTestId('stats-tabs').getByRole('tab', { name: 'Google Search' })).toHaveCount(0);
  await expect(win.getByTestId('stats-range').getByRole('button', { name: 'Now' })).toHaveCount(0);
  // the server refuses a publisher the Google routes too (no figure, whatever the screen shows)
  const refused = await win.evaluate(async () => [await (window as any).e2eCall('stats.search', { range: 'week', by: 'query' }), await (window as any).e2eCall('stats.indexing')]);
  for (const r of refused) { expect(r.ok).toBe(false); expect(r.status).toBe(403); }
  // ... and the Page speed route (Cloudflare Web Analytics): no tab, and the server says 403
  await expect(win.getByTestId('stats-tabs').getByRole('tab', { name: 'Page speed' })).toHaveCount(0);
  const speedRefused = await win.evaluate(async () => (window as any).e2eCall('stats.speed', { range: 'week' }));
  expect(speedRefused.ok).toBe(false);
  expect(speedRefused.status).toBe(403);
  await expect(win.getByTestId('stats-overview')).toHaveCount(0);
  await expect(win.getByTestId('stats-posts')).toBeVisible();
});

test('posts: owner sees the five rankings, each with its rule; Rising on All time explains itself; the arrow keys move between them', async () => {
  test.setTimeout(120_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  await nav(win, 'Stats').click();
  await clickTab(win, 'Posts');
  const sub = win.getByRole('tablist', { name: 'Post rankings' });
  await expect(sub.getByRole('tab')).toHaveCount(5);
  await expect(win.getByTestId('posts-rule')).toContainText('most views');
  await sub.getByRole('tab', { name: 'Best' }).focus();
  await win.keyboard.press('ArrowRight');
  await expect(sub.getByRole('tab', { name: 'Weakest' })).toHaveAttribute('aria-selected', 'true');
  await expect(win.getByTestId('posts-rule')).toContainText('older than 30 days');
  await sub.getByRole('tab', { name: 'Rising' }).click();
  await expect(win.getByTestId('posts-rule')).toContainText('at least 20 views');
  await win.getByTestId('stats-range').getByRole('button', { name: 'All time' }).click();
  await clickTab(win, 'Posts');
  await sub.getByRole('tab', { name: 'Rising' }).click();
  await expect(win.getByTestId('posts-empty')).toContainText('Week, Month or Year');
  await shoot(win, 'stats-posts');
});

test('posts: the Stats action on a Posts row opens that post\'s numbers, with a way back', async () => {
  test.setTimeout(120_000);
  for (const a of apps.splice(0)) await a.close().catch(() => {});
  const { win } = await start(OWNER_EMAIL, OWNER_PW, team.owner);
  await nav(win, 'Posts').click();
  const action = win.getByTestId('row-stats').first();
  await expect(action).toBeVisible({ timeout: 20_000 });
  await action.click();
  await expect(win.getByTestId('stats-post')).toBeVisible();
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByTestId('stats-posts')).toBeVisible();
});
