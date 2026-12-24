// Two websites, never mixed, in the real app on this spec's OWN dev server (two websites, each with comments of its own).
// Each test tries to make something of one website show, or be asked, under the other:
//   the first website's waiting comments and its bell, while the second website is open (and a comment that arrives then);
//   a publish made on the second website, on the first website's Dashboard;
//   a call made for the website before, sent after the change (main refuses it and sends nothing);
//   a list that is still on its way when the website changes (both directions);
//   a start with the second website remembered, with the server not answering at first: no screen of any website is shown,
//   nothing is asked of either website, then the app opens on the remembered one without one question to the first.
// What was asked is read from the server's own count of requests (GET /__dev/requests). Pictures go to E2E_SHOTS.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const SHOTS = process.env.E2E_SHOTS;
const POLL = 2000;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };
const WILD_TITLES = /Dev Lion|Dev Baobab|Dev Barn Owl/;

/** An address of the FIRST website: under its own name once the list of websites is known (/v1/sites/mayobe/...), and the
 * short addresses from before there were several (src/main/sitePaths.ts featureOfPath), which the server reads as the first. */
const OF_FIRST = /^[A-Z]+ \/v1\/(?:sites\/mayobe\/|(?:posts|drafts|status|pages|comments|stats|readiness|audience)(?:\/|$)|site(?:$|\/settings|\/pictures))/;
/** An address of the SECOND website. */
const OF_SECOND = /^[A-Z]+ \/v1\/sites\/wildlife\//;

let server: DevServer;
let app: ElectronApplication;
let win: Page;
let team: Awaited<ReturnType<typeof setupTeam>>;
let dir = '';
let notifyLog = '';
let waiting = 0; // the first website's waiting comments, as the bell first showed them
let wildWaiting = 0; // the second website's own
let firstTitles: string[] = [];

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const trigger = () => win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / });
const item = (name: string) => win.getByRole('menuitemradio', { name: new RegExp(`^${name}`) });
const said = () => win.getByTestId('site-said');
const bell = () => win.getByTestId('bell-count');
const page = () => win.locator('main.page');
const notices = (): unknown[] => (existsSync(notifyLog) ? readFileSync(notifyLog, 'utf8').split('\n').filter(Boolean) : []);

type Asked = Record<string, number>;
const asked = async (): Promise<Asked> => (await fetch(`${server.url}/__dev/requests`)).json();
/** What was asked between two readings: 'METHOD /path' of every request made in between. */
const between = (a: Asked, b: Asked): string[] => Object.keys(b).filter((k) => b[k] > (a[k] ?? 0));
async function dev(path: string, body: unknown): Promise<void> {
  const res = await fetch(server.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
}

async function size(width: number, height: number) {
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}
async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(SHOTS, `${name}.png`) });
}
async function fits() {
  const wide = await win.evaluate(() => {
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth <= vw) return [];
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((e) => e.getBoundingClientRect().right > vw + 0.5 && getComputedStyle(e).position !== 'fixed')
      .slice(0, 6)
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} right=${Math.round(e.getBoundingClientRect().right)} vw=${vw}`);
  });
  expect(wide).toEqual([]);
}
/** Changes website from the switcher and waits until the app says so. */
async function work(name: 'Mayobe Bros' | 'Wildlife Universe') {
  await trigger().click();
  await item(name).click();
  await expect(said()).toHaveText(`Now working on ${name}.`);
  await expect(trigger()).toHaveAccessibleName(`Website: ${name}. Choose a website`);
}
async function open(name: string, heading = name) {
  await nav(name).click();
  await expect(win.getByRole('heading', { name: heading, level: 1, exact: true })).toBeVisible({ timeout: 20_000 });
}
/** The rows of the Posts list on screen (without the heading row). */
const postRows = () => page().getByRole('row').filter({ has: win.getByRole('cell') });

test.beforeAll(async () => {
  test.setTimeout(200_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-site-isolation'), { DEV_SITES: JSON.stringify([WILD]) }, ['--comments']);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, []);
  notifyLog = join(process.env.E2E_DIR!, 'isolation-notices.jsonl');
  process.env.MB_COMMENT_POLL_MS = String(POLL);
  process.env.MB_NOTIFY_LOG = notifyLog;
  dir = userDir();
  app = await launch(dir, server.url);
  await app.context().route(/^https:\/\//, (r) => r.abort()); // nothing here needs the internet
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir), 'dashboard');
});

test.afterAll(async () => {
  delete process.env.MB_COMMENT_POLL_MS;
  delete process.env.MB_NOTIFY_LOG;
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the first website: its comments wait, and the bell counts them', async () => {
  await expect(trigger()).toHaveAccessibleName('Website: Mayobe Bros. Choose a website');
  await expect(bell()).toBeVisible({ timeout: 20_000 });
  waiting = Number(await bell().innerText());
  expect(waiting).toBeGreaterThan(0);
  await expect(win.getByTestId('needs-comments')).toContainText('waiting for approval');
  // the Dashboard has no publish yet
  await expect(page().getByText('None yet', { exact: true })).toBeVisible();
  const list = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  firstTitles = (list.data as { title: string }[]).map((r) => r.title).filter(Boolean);
  expect(firstTitles.length).toBeGreaterThan(0);
  // what "asked of the first website" looks like on the server (the checks below look for exactly this)
  const got = Object.keys(await asked());
  expect(got.filter((k) => OF_FIRST.test(k)).length).toBeGreaterThan(0);
  expect(got).toContain('GET /v1/sites/mayobe/posts');
  expect(got.filter((k) => OF_SECOND.test(k))).toEqual([]);
});

test('the second website: none of the first website’s comments, not when a new one arrives, and nothing is asked of the first', async () => {
  test.setTimeout(90_000);
  await work('Wildlife Universe');
  await expect(win.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  // this website has comments of its own (its own readers' Worker): the bell and the Dashboard count those
  await expect(bell()).toBeVisible({ timeout: 20_000 });
  await win.waitForTimeout(POLL * 2); // settled on this website's own count
  wildWaiting = Number(await bell().innerText());
  const own = (await (await fetch(`${server.url}/__dev/comments/site-log?site=wildlife`)).json()).log as unknown[];
  expect(own.length, 'the second website asked its own readers\' Worker').toBeGreaterThan(0);
  // its list holds comments on its own posts, and not one title of the first website
  await open('Comments');
  await expect(page().getByRole('button', { name: /^Open post: Dev (Lion|Baobab|Barn Owl)/ }).first()).toBeVisible({ timeout: 20_000 });
  for (const t of firstTitles) await expect(page().getByText(t, { exact: true })).toHaveCount(0);
  await shoot('iso-1440-wildlife-comments');
  await win.waitForTimeout(600); // what was on its way at the change has ended
  const a = await asked();
  const seen = notices().length;
  const firstLog = async () => ((await (await fetch(`${server.url}/__dev/comments/log`)).json()).log as unknown[]).length;
  const firstAsked = await firstLog();
  await dev('/__dev/comments/arrive', { body: 'A comment on the first website while the second one is open.' });
  await open('Posts');
  await expect(page().getByRole('row', { name: /Dev Lion/ })).toBeVisible({ timeout: 20_000 });
  await win.waitForTimeout(POLL * 3); // three rounds of the comment watcher
  await expect(bell()).toHaveText(String(wildWaiting)); // the first website's new comment is not counted here
  expect(notices().length).toBe(seen); // and no notice on the desktop
  expect(await firstLog(), 'the first website\'s readers\' Worker was asked while the second was open').toBe(firstAsked);
  const got = between(a, await asked());
  expect(got.filter((k) => OF_FIRST.test(k)), 'asked of the first website while the second was open').toEqual([]);
  expect(got.some((k) => OF_SECOND.test(k))).toBe(true);
  // the list shows this website's posts and not one title of the first
  for (const t of firstTitles) await expect(page().getByText(t, { exact: true })).toHaveCount(0);
  await nav('Dashboard').click();
  await expect(win.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  await fits();
  await shoot('iso-1440-wildlife-dashboard');
});

test('back on the first website: the comment that arrived meanwhile is counted there, and nothing is asked of the second', async () => {
  test.setTimeout(60_000);
  await work('Mayobe Bros');
  await expect(bell()).toHaveText(String(waiting + 1), { timeout: 20_000 });
  await expect(win.getByTestId('needs-comments')).toContainText('waiting for approval');
  await win.waitForTimeout(600);
  const a = await asked();
  // the watcher is back on this website (it asks when its next round is due: at most two rounds away)
  await expect.poll(async () => between(a, await asked()).includes('GET /v1/sites/mayobe/comments/feed'), { timeout: 20_000 }).toBe(true);
  await win.waitForTimeout(POLL);
  const got = between(a, await asked());
  expect(got.filter((k) => OF_SECOND.test(k)), 'asked of the second website while the first was open').toEqual([]);
});

test('a publish on the second website is its own: the first website’s Dashboard does not show it', async () => {
  test.setTimeout(120_000);
  await work('Wildlife Universe');
  await open('Posts');
  await win.getByRole('button', { name: /^Edit Dev Lion/ }).click();
  await expect(win.getByTestId('wild-editor')).toBeVisible();
  await win.getByLabel('Excerpt').fill('A made-up lion, with an excerpt changed for the isolation test.');
  await expect(win.getByTestId('wild-save')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'Update', exact: true }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Update', exact: true }).click();
  await expect(win.locator('#bs-title')).toBeVisible({ timeout: 20_000 });
  // kept on this computer under this website's own name, never under the person alone
  const kept = await win.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('mb-admin-last-publish') ?? '{}')));
  expect(kept.length).toBeGreaterThan(0);
  expect(kept.every((k) => /^\d+@wildlife$/.test(k)), kept.join(', ')).toBe(true);
  await nav('Dashboard').click();
  await expect(page().getByText(/^Last publish, /)).toBeVisible({ timeout: 20_000 });
  // the test server has no build for this website, so its Dashboard and its bell say this publish did not reach the site
  await expect(win.getByTestId('needs-you')).toContainText('Dev Lion', { timeout: 20_000 });
  await expect(bell()).toHaveText(String(wildWaiting + 1));
  // "Recent activity" of this website holds its publish
  await expect(win.getByTestId('recent-activity')).toContainText('Published a post');
  await shoot('iso-1440-wildlife-published');
  await work('Mayobe Bros');
  await expect(win.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  await expect(page().getByText('Last publish', { exact: true })).toBeVisible({ timeout: 20_000 });
  await expect(page().getByText(/^Last publish, /)).toHaveCount(0);
  await expect(page().getByText('None yet', { exact: true })).toBeVisible();
  await expect(page().getByText(/Dev Lion/)).toHaveCount(0);
  // the bell of the first website counts its own waiting comments and nothing of the other website's publish
  await expect(bell()).toHaveText(String(waiting + 1), { timeout: 20_000 });
  await win.getByTestId('bell').click();
  await expect(win.getByTestId('bell-comments')).toBeVisible();
  await expect(win.getByText(/Dev Lion/)).toHaveCount(0);
  await win.keyboard.press('Escape');
  // "Recent activity" of the first website: the account's own entries, and not the other website's post or draft
  await expect(win.getByTestId('recent-activity')).toContainText('Signed in');
  await expect(win.getByTestId('recent-activity')).not.toContainText('Published a post');
  await expect(win.getByTestId('recent-activity')).not.toContainText('Started a draft');
  // the Activity screen holds everything, and says which website each post was on
  await open('Activity');
  const entry = win.locator('li.entry', { hasText: 'Published a post' }).first();
  await expect(entry.getByTestId('entry-site')).toHaveText('Wildlife Universe');
  await expect(win.locator('li.entry', { hasText: 'Signed in' }).first().getByTestId('entry-site')).toHaveCount(0);
  await fits();
  await shoot('iso-1440-activity');
  await nav('Dashboard').click();
  await expect(win.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  // and the first website's repository got nothing
  expect((await (await fetch(`${server.url}/__dev/github/commits`)).json()).commits.length).toBe(0);
  await shoot('iso-1440-first-dashboard');
});

test('a call made for the website before is refused by main, and nothing is sent', async () => {
  const before = await win.evaluate(() => (window as any).cms.site.current().then((s: any) => s.turn));
  await work('Wildlife Universe');
  await win.waitForTimeout(600);
  const a = await asked();
  const refused = { ok: false, status: 0, error: 'site_changed' };
  // as an old screen would send it: with the turn it was made in
  expect(await win.evaluate((t) => (window as any).cms.call('posts.list', {}, undefined, t), before)).toEqual(refused);
  expect(await win.evaluate((t) => (window as any).cms.call('pages.list', {}, undefined, t), before)).toEqual(refused);
  // with no turn at all: a website's address is never sent "to whichever website is open"
  expect(await win.evaluate(() => (window as any).cms.call('posts.list'))).toEqual(refused);
  const got = between(a, await asked());
  expect(got.filter((k) => OF_FIRST.test(k))).toEqual([]);
  // the account's own addresses belong to no website and go on working
  expect((await win.evaluate(() => (window as any).cms.call('me.get'))).ok).toBe(true);
  // and the same call with this website's turn is answered with this website's posts
  const mine = await win.evaluate(() => (window as any).e2eCall('posts.list'));
  expect(mine.ok && mine.data.map((x: any) => x.slug).sort()).toEqual(['dev-baobab', 'dev-barn-owl', 'dev-lion']);
});

test('a list still on its way when the website changes never shows under the other website (both ways)', async () => {
  test.setTimeout(120_000);
  // 1. the first website's list is slow; the person changes to the second website before it arrives
  await work('Mayobe Bros');
  await nav('Dashboard').click();
  await expect(win.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  await win.waitForTimeout(600);
  await dev('/__dev/delay', { ms: 2500, path: '/v1/sites/mayobe/posts' });
  await nav('Posts').click();
  await work('Wildlife Universe');
  await expect(page().getByRole('row', { name: /Dev Lion/ })).toBeVisible({ timeout: 20_000 });
  await win.waitForTimeout(3500); // the slow answer has arrived by now
  await expect(postRows()).toHaveCount(3);
  for (const row of await postRows().all()) await expect(row).toContainText(WILD_TITLES);
  for (const t of firstTitles) await expect(page().getByText(t, { exact: true })).toHaveCount(0);
  await dev('/__dev/delay', { ms: 0 });

  // 2. the other way: the second website's list is slow; the person changes to the first website
  await nav('Dashboard').click();
  await expect(win.getByRole('heading', { name: 'Dashboard', level: 1, exact: true })).toBeVisible();
  await win.waitForTimeout(600);
  await dev('/__dev/delay', { ms: 2500, path: '/v1/sites/wildlife/posts' });
  await nav('Posts').click();
  await work('Mayobe Bros');
  await expect(postRows().first()).toBeVisible({ timeout: 20_000 });
  await win.waitForTimeout(3500);
  await expect(page().getByText(WILD_TITLES)).toHaveCount(0);
  // every row on screen is a post of the first website (the list shows a page of them)
  const rows = await postRows().allInnerTexts();
  expect(rows.length).toBeGreaterThan(3);
  for (const text of rows) expect(firstTitles.some((t) => text.includes(t)), text.slice(0, 80)).toBe(true);
  await dev('/__dev/delay', { ms: 0 });
});

test('started again with the second website remembered and the server silent: no website is shown or asked, then the app opens there', async () => {
  test.setTimeout(180_000);
  await work('Wildlife Universe');
  await expect.poll(() => readFileSync(join(dir, 'site.json'), 'utf8').trim()).toBe('{"site":"wildlife"}');
  await app.close();
  // the list of websites cannot be asked: every such question is answered with a server error
  await dev('/__dev/fail', { path: '/v1/sites', count: 20 });
  const a = await asked();
  app = await launch(dir, server.url);
  await app.context().route(/^https:\/\//, (r) => r.abort());
  win = await app.firstWindow();
  const locked = win.getByRole('heading', { name: 'Locked' });
  const signIn = win.getByRole('heading', { name: 'Sign in' });
  await expect(locked.or(signIn)).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  if (await locked.isVisible()) {
    await win.locator('#lock-password').fill(OWNER_PW);
    await win.keyboard.press('Enter');
  } else {
    console.log('restart: no session kept on this computer (no keyring), signing in again');
    await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir), false);
  }
  const stuck = win.getByTestId('sites-waiting');
  await expect(stuck).toBeVisible({ timeout: 30_000 });
  await expect(stuck).toContainText('The server cannot be reached. Trying again.');
  await expect(stuck.getByRole('button', { name: 'Try again now' })).toBeVisible();
  await expect(stuck.getByRole('button', { name: 'Sign out' })).toBeVisible();
  // no screen of any website: no menu, no page, no bell
  await expect(win.getByRole('navigation', { name: 'Main' })).toHaveCount(0);
  await expect(win.locator('main.page')).toHaveCount(0);
  await fits();
  await shoot('iso-1440-waiting');
  await size(960, 640);
  await fits();
  await shoot('iso-960-waiting');
  await win.emulateMedia({ colorScheme: 'dark' });
  await shoot('iso-960-waiting-dark');
  await win.emulateMedia({ colorScheme: 'light' });
  await size(1440, 900);
  await win.waitForTimeout(POLL * 3); // the comment watcher has had its rounds: it asks nothing either
  const quiet = between(a, await asked());
  expect(quiet.filter((k) => OF_FIRST.test(k)), 'asked of the first website before the list was known').toEqual([]);
  expect(quiet.filter((k) => OF_SECOND.test(k)), 'asked of the second website before the list was known').toEqual([]);
  expect(quiet).toContain('GET /v1/sites'); // it did ask, and asked again

  // the server answers again: the app opens on the website remembered, by itself or at "Try again now"
  await dev('/__dev/fail', { path: '/v1/sites', count: 0 });
  await stuck.getByRole('button', { name: 'Try again now' }).click().catch(() => {}); // (it may have left by itself)
  await expect(trigger()).toHaveAccessibleName('Website: Wildlife Universe. Choose a website', { timeout: 30_000 });
  // the bell holds this website's own notices (its publish, see above, and its own comments): the first website has one
  // comment more waiting, and that count never shows here
  await expect(bell()).toHaveText(String(wildWaiting + 1), { timeout: 20_000 });
  await open('Posts');
  await expect(page().getByRole('row', { name: /Dev Lion/ })).toBeVisible({ timeout: 20_000 });
  await expect(postRows()).toHaveCount(3);
  await win.waitForTimeout(POLL * 3);
  const all = between(a, await asked());
  expect(all.filter((k) => OF_FIRST.test(k)), 'asked of the first website on a start that belongs to the second').toEqual([]);
  expect(all.some((k) => OF_SECOND.test(k))).toBe(true);
});

test('sign-out: nothing of either website stays on this computer’s page, and the next sign-in starts clean', async () => {
  test.setTimeout(120_000);
  await win.locator('#app-sidebar').getByRole('button', { name: 'Sign out' }).click();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  const keys = await win.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('mb-admin-quality')));
  expect(keys).toEqual([]);
  const st = await win.evaluate(() => (window as any).cms.site.current());
  expect(st.site).toBe(null);
  expect(st.sites).toEqual([]);
  // a website's address is refused while nobody is signed in to a website
  const r = await win.evaluate(() => (window as any).cms.call('posts.list', {}, undefined, 0).catch((e: any) => ({ ok: false, thrown: String(e) })));
  expect(r.ok).toBe(false);
});
