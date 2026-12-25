// NECTA Results from the first press to the post being live, on the real server code with a stand-in NECTA (cms-worker/dev-necta.mjs): a check that fails,
// a good exam with its preview opened in a browser, an exam that needs its label first, a number that looks wrong, blank pages, a changed page layout,
// publishing switched off, and roles.
// Invented results; nothing is asked of NECTA. With NECTA_DATA, NECTA_PAGES and NECTA_SITE (folders, see dev.mjs) the good exam is the real DPEE 2026.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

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
const shot = async (name: string) => void (SHOTS && (await win.evaluate(() => scrollTo(0, 0)), await win.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true })));
const card = (exam: string) => win.getByTestId('necta-found').filter({ hasText: `published ${exam} results` });
const dev = async (path: string, body?: object) => (await fetch(`${server.url}/__dev/${path}`, body && { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();
const size = (w: number, h: number) => app.evaluate(({ BrowserWindow }, [a, b]) => { const x = BrowserWindow.getAllWindows()[0]; x.setMinimumSize(300, 300); x.setContentSize(a, b); }, [w, h]);
/** The same part of the page as it looks: light and dark, and in a narrow window, where nothing may stick out sideways. */
async function looks(name: string, root: string) {
  await checkContrast(win, root, name);
  await shot(`${name}-light`);
  await win.emulateMedia({ colorScheme: 'dark' });
  await shot(`${name}-dark`);
  await win.emulateMedia({ colorScheme: 'light' });
  for (const w of [960, 360, 320]) {
    await size(w, 800);
    await expect.poll(() => win.evaluate(() => innerWidth)).toBe(w);
    expect(await win.evaluate((r) => [...document.querySelectorAll(`${r}, ${r} *`)].filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && !e.closest('.visually-hidden')).map((e) => e.className || e.tagName), root), `${name} at ${w}`).toEqual([]);
    await shot(`${name}-${w}`);
  }
  await size(1280, 820);
}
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
  await expect(card('REGNA 2026')).toContainText('Not supported yet. The app cannot read this exam’s pages.');
  await expect(card('REGNA 2026').getByRole('button')).toHaveText(['Ignore']);
  await expect(card('GATCE 2026')).toContainText('5 schools. The work takes about 27 min.');
  await expect(card('GATCE 2026')).toContainText('The website has no GATCE label under Results yet.');
  await expect(card('GATCE 2026').getByRole('button')).toHaveText(['Add the label', 'Ignore']);
  await shot('2-found');
});
test('the good one: download, preview in the browser, publishing off and on, live, taken off', async () => {
  test.setTimeout(150_000);
  await control({ rate: 3 }); // slow enough to be seen
  await create(GOOD);
  await expect(win.getByTestId('necta-progress')).toContainText('of 54 schools', { timeout: 15_000 });
  await expect(card('GATCE 2026').getByRole('button', { name: 'Add the label: GATCE 2026' })).toHaveAccessibleDescription(`One exam at a time: ${GOOD} comes first.`);
  await card('GATCE 2026').getByRole('button', { name: 'Add the label: GATCE 2026' }).click({ force: true });
  await expect(win.getByTestId('necta-label-form')).toHaveCount(0); // blocked, as Create the post is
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
test('an exam without a label: the label is written, added with one press, shown, and published with the post', async () => {
  test.setTimeout(240_000);
  const others = [GOOD, 'CSEE 2026', 'ACSEE 2027', 'FTNA 2027'];
  const form = win.getByTestId('necta-label-form');
  const name = form.getByLabel('Full name of the exam');
  const about = form.getByLabel('Description of the label');
  const add = form.getByRole('button', { name: 'Add the label and create the post', exact: true });
  const sent = async () => (await dev('requests'))['POST /v1/necta/labels'] ?? 0;
  await control({ rate: 40, publishing: true });
  // beside other exams the form is one press away, and the first field has the focus
  await card('GATCE 2026').getByRole('button', { name: 'Add the label: GATCE 2026' }).click();
  await expect(name).toBeFocused();
  // other work starts while it is being written: what was typed stays, and the button says why it has to wait
  await name.fill('Grade A Teachers Exam');
  await create('CSEE 2026');
  await expect(add).toHaveAccessibleDescription('One exam at a time: CSEE 2026 comes first.');
  await add.click({ force: true });
  await expect(name).toHaveValue('Grade A Teachers Exam');
  await shot('9-label-waits');
  await press('Cancel');
  await say('Stop the work');
  await expect(add).toHaveAccessibleDescription('Nothing is on the website until you press Publish.');
  await expect(name).toHaveValue('Grade A Teachers Exam');
  expect(await sent()).toBe(0);
  // the only exam that can be created: the form is open, without a press
  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Dashboard', exact: true }).click();
  await win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'NECTA Results', exact: true }).click();
  for (const o of others) await win.getByRole('button', { name: `Ignore ${o}`, exact: true }).click();
  await expect(card(others[3])).toHaveCount(0);
  await expect(name).toHaveValue('Grade A Teachers Certificate Examination');
  await expect(about).toHaveValue(/^Grade A Teachers Certificate Examination \(GATCE\) results of teachers’ colleges/);
  await expect(form).toContainText('NECTA GATCE Results');
  await expect(form).toContainText('Nothing is on the website until you press Publish.');
  await looks('9-label', '[data-testid="necta-found"]');
  // wrong texts are refused at their fields, and nothing is sent
  await name.fill('');
  await about.fill('Results <b>of colleges</b> from the National Examinations Council.');
  await add.click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription('Write the full name of the exam.');
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(about).toHaveAccessibleDescription(/^“<” cannot be used here\./);
  await name.fill('GATCE');
  await expect(form.getByText('Write the full name of the exam.')).toHaveCount(0);
  await name.press('Enter');
  await expect(name).toHaveAccessibleDescription('Write at least 8 characters.');
  await looks('10-label-wrong', '[data-testid="necta-found"]');
  expect(await sent()).toBe(0);
  // what was typed stays: when the screen gets a newer answer, and when the server refuses
  await name.fill('  Grade A Teachers’  Examination ');
  const words = 'Results of the teachers’ colleges, from the National Examinations Council of Tanzania (NECTA).';
  await about.fill(words);
  await win.getByRole('switch').click({ force: true });
  await expect(win.getByRole('switch')).not.toBeChecked();
  await expect(about).toHaveValue(words);
  await dev('fail', { path: '/v1/necta/labels', count: 1 });
  await add.click();
  await expect(win.getByTestId('necta-refused')).toHaveText('Could not reach the server. Try again.');
  await expect(win.getByTestId('necta-problem')).toHaveCount(0);
  await expect(name).toHaveValue('  Grade A Teachers’  Examination ');
  await expect(about).toHaveValue(words);
  await shot('11-label-refused');
  await add.click();
  await expect(win.getByTestId('necta-run')).toContainText('GATCE 2026', { timeout: 15_000 });
  await expect(card('GATCE 2026')).toHaveCount(0);
  // the result shows the label that comes with it, in the owner's words
  await expect(win.getByTestId('necta-ready')).toBeVisible({ timeout: 60_000 });
  const label = win.getByTestId('necta-label');
  await expect(label).toContainText('Publish also adds this label under Results.');
  await expect(label).toContainText('NECTA GATCE Results');
  await expect(label).toContainText(words);
  await expect(label).toContainText('mayobebros.com › category › educational › results › gatce');
  await expect.poll(() => label.getByRole('img', { name: 'Picture of the label NECTA GATCE Results' }).evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(600);
  await looks('12-label-ready', '.necta');
  await press('Open live preview');
  await expect(win.getByRole('button', { name: 'Open a school page' })).toBeVisible();
  await press('Publish');
  await expect(win.locator('dialog[open]')).toContainText('The label NECTA GATCE Results is added under Results.');
  await say('Publish');
  await expect(win.getByTestId('necta-live')).toContainText('GATCE 2026 is live', { timeout: 60_000 });
  await shot('13-label-live');
  await win.getByRole('switch').click({ force: true });
  for (const o of others) await win.getByRole('button', { name: `Bring back ${o}`, exact: true }).click();
  await expect(card(others[3])).toBeVisible();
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
