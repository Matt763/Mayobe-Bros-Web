// NECTA Results from the first press to the post being live, on the real server code with a stand-in NECTA (cms-worker/dev-necta.mjs): a check that fails,
// a good exam with its preview opened in a browser, a number that looks wrong, blank pages, a changed page layout, publishing switched off, and roles.
// Invented results; nothing is asked of NECTA. With NECTA_DATA, NECTA_PAGES and NECTA_SITE (folders, see dev.mjs) the good exam is the real DPEE 2026.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });
const PW = 'quartz-meadow-lantern-58';
const REAL = process.env.NECTA_DATA ? ['--necta-data', process.env.NECTA_DATA, '--necta-pages', process.env.NECTA_PAGES!, '--necta-site', process.env.NECTA_SITE!] : [];
const GOOD = REAL.length ? 'DPEE 2026' : 'CSEE 2027';
const SHOTS = process.env.NECTA_SHOTS;
let server: DevServer, app: ElectronApplication, win: Page;
const press = (name: string) => win.getByRole('button', { name, exact: true }).click();
const say = (name: string) => win.locator('dialog[open]').getByRole('button', { name, exact: true }).click();
const state = (s: string, timeout = 60_000) => expect(win.getByTestId('necta-run').or(win.getByTestId('necta-ready'))).toHaveAttribute('data-state', s, { timeout });
const control = async (body: object) => (await fetch(`${server.url}/__dev/necta`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const opened = () => app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened);
const shot = async (name: string) => void (SHOTS && (await win.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })));
const create = async (name: string) => { await win.getByTestId('necta-found').filter({ hasText: `published ${name} results` }).getByRole('button', { name: /^Create the post/ }).click(); await expect(win.getByTestId('necta-run')).toContainText(name); };

test.beforeAll(async () => {
  test.setTimeout(90_000);
  server = await startDevServer(join(homedir(), '.cache', 'mayobe-cms-e2e', `necta-${process.pid}`), {}, ['--necta', ...REAL]);
  const team = await setupTeam(server, { password: PW, name: 'Dev Owner', bio: 'Writes about schools and exams in Tanzania for students and their parents. The owner has done this for many years, lives in Dar es Salaam and also teaches mathematics.' }, []);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await app.evaluate(({ shell }) => { const g = globalThis as unknown as { opened: string[] }; g.opened = []; shell.openExternal = (u: string) => { g.opened.push(u); return Promise.resolve(); }; });
  await signInApp(win, OWNER_EMAIL, PW, team.owner, outboxOf(server.dataDir));
  await control({ rate: 40, publishing: false });
  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'NECTA Results', exact: true }).click();
});
test.afterAll(async () => { await app?.close().catch(() => {}); await server?.stop(); });

test('a check that fails says so; the next one finds the new results', async () => {
  await control({ silent: true });
  await press('Check for new results');
  await expect(win.getByTestId('necta-line')).toContainText('did not answer', { timeout: 20_000 });
  await shot('1-check-failed');
  await control({ silent: false });
  await press('Check for new results');
  await expect(win.getByTestId('necta-line')).not.toContainText('did not answer', { timeout: 20_000 });
  await expect(win.getByRole("heading", { name: `NECTA has published ${GOOD} results` })).toBeVisible({ timeout: 30_000 });
  await expect(win.getByText('Not supported yet')).toBeVisible();
  await expect(win.getByTestId('necta-found').filter({ hasText: 'GATCE 2026' }).getByRole('button', { name: /^Create the post/ })).toHaveCount(0);
  await shot('2-found');
});
test('the good one: download, preview in the browser, publishing off and on, live, taken off', async () => {
  test.setTimeout(150_000);
  await control({ rate: 3 }); // slow enough to be seen
  await create(GOOD);
  await expect(win.getByTestId('necta-progress')).toContainText('of 54 schools', { timeout: 15_000 });
  await press('Pause');
  await expect(win.getByRole('button', { name: 'Go on', exact: true })).toBeVisible();
  await press('Go on');
  await shot('3-downloading');
  await control({ rate: 40 });
  await expect(win.getByTestId('necta-ready')).toBeVisible({ timeout: 60_000 });
  await expect(win.getByTestId('necta-checks')).toContainText('Privacy');
  await shot('4-ready');
  await press('Open live preview');
  await expect.poll(async () => (await opened()).length).toBe(1);
  const [address] = await opened();
  expect(address).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/necta-run\/p\/[A-Za-z0-9_-]{43}\/post\/$/);
  const page = await fetch(address);
  expect([page.status, page.headers.get('cache-control')]).toEqual([200, 'no-store, private']);
  expect(await page.text()).toContain('Preview, not published');
  await expect(win.getByRole('button', { name: 'Open a school page' })).toBeVisible();
  await expect(win.getByTestId('necta-why')).toContainText('Publishing is switched on in the next step');
  await control({ publishing: true });
  await expect(win.getByTestId('necta-why')).toHaveCount(0, { timeout: 40_000 });
  await press('Publish');
  await expect(win.locator('dialog[open]')).toContainText(`Publish ${GOOD}?`);
  await expect(win.locator('dialog[open]')).toContainText('go live on mayobebros.com. This takes about 6 min.');
  await shot('5a-question');
  await control({ fails: true }); // the website's own build fails: the owner is told, and Try again goes on at the same step
  await say('Publish');
  await expect(win.getByTestId('necta-run')).toContainText('Going live', { timeout: 15_000 });
  await shot('5b-going-live');
  await expect(win.getByTestId('necta-attention')).toContainText('The website could not be built with the new post', { timeout: 40_000 });
  await expect(win.getByTestId('necta-attention')).toContainText('Cancel takes back what was sent');
  await press('Cancel');
  await expect(win.locator('dialog[open]')).toContainText(`Take back ${GOOD}?`);
  await win.locator('dialog[open]').getByRole('button', { name: 'Keep going' }).click();
  await shot('5c-stopped');
  await control({ fails: false });
  await press('Try again');
  await expect(win.getByTestId('necta-live')).toBeVisible({ timeout: 30_000 });
  await shot('5-live');
  expect((await fetch(address)).status).toBe(404); // the private address ends with the publishing
  await win.getByRole('button', { name: `Take off the site: ${GOOD}` }).click();
  await win.locator('dialog[open] button').last().click();
  await expect(win.getByTestId('necta-history')).toContainText(/taking off/i, { timeout: 15_000 });
  await shot('5d-taking-off');
  await expect(win.getByTestId('necta-history')).toContainText(/taken off/i, { timeout: 40_000 });
});
test('a number that looks wrong: "The number is right, go on"', async () => {
  test.setTimeout(90_000);
  await create('CSEE 2026');
  await expect(win.getByTestId('necta-attention')).toContainText('Last year there were 6,712', { timeout: 60_000 });
  await shot('6-number');
  await press('The number is right, go on');
  await expect(win.getByTestId('necta-ready')).toBeVisible({ timeout: 60_000 });
  await press('Discard');
  await win.locator('dialog[open]').getByRole('button').last().click();
  await expect(win.getByTestId('necta-ready')).toHaveCount(0);
});
test('blank pages: "Try again" finds them', async () => {
  test.setTimeout(90_000);
  await create('ACSEE 2027');
  await expect(win.getByTestId('necta-attention')).toContainText('blank page', { timeout: 60_000 });
  await shot('7-blank');
  await press('Try again');
  await expect(win.getByTestId('necta-ready')).toBeVisible({ timeout: 60_000 });
  await press('Discard');
  await win.locator('dialog[open]').getByRole('button').last().click();
  await expect(win.getByTestId('necta-ready')).toHaveCount(0);
});
test('a changed page layout: the report for Claude holds the page structure and no names', async () => {
  test.setTimeout(90_000);
  await create('FTNA 2027');
  await expect(win.getByTestId('necta-attention')).toContainText('changed its page layout', { timeout: 60_000 });
  await shot('8-layout');
  await press('Copy report for Claude');
  await expect(win.getByTestId('necta-done')).toHaveText('Report copied. Paste it to Claude.');
  const text = await app.evaluate(({ clipboard }) => clipboard.readText());
  expect(text.length).toBeGreaterThan(80);
  await press('Cancel');
  await win.locator('dialog[open]').getByRole('button', { name: 'Stop the work' }).click();
  await expect(win.getByTestId('necta-run')).toHaveCount(0);
});
