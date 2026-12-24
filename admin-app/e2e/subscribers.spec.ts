// Subscribers of two websites and the second website's comments, in the real app on this spec's OWN dev server (each website
// has its own fake readers' Workers with its own token, as in production). The owner sees the list and the total, adds one
// address and a list by hand (no confirm step), unsubscribes and removes one, and is told when somebody subscribes: the
// system's notice, the menu, the bell and the moment on the page, numbers only. Nothing of one website shows under the other.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { checkContrast } from './support/contrast';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const SHOTS = process.env.E2E_SHOTS;
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };

let server: DevServer;
let app: ElectronApplication;
let win: Page;
let dir = '';
let notifyLog = '';

type State = { people: { id: number; email: string; status: string; source: string }[]; mails: string[]; log: string[] };
const state = async (site?: string): Promise<State> => (await fetch(`${server.url}/__dev/subscribers/state${site ? `?site=${site}` : ''}`)).json();
async function dev(path: string, body: unknown): Promise<void> {
  const res = await fetch(server.url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
}
const notices = () => (existsSync(notifyLog) ? readFileSync(notifyLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { text: string; body?: string }) : []);
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const menuItem = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: new RegExp(`^${name}`) });
const dlg = () => win.getByRole('dialog');
const list = () => win.getByTestId('sub-list');
const moment = () => win.getByTestId('subscriber-moment');
const total = () => win.getByTestId('sub-total');

async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await win.waitForTimeout(700);
  await win.screenshot({ path: join(SHOTS, `${name}.png`) });
}
async function size(width: number, height: number) {
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
  await win.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
}
async function work(name: string) {
  await win.getByTestId('site-switcher').getByRole('button', { name: /^Website: / }).click();
  await win.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
  await expect(win.getByTestId('site-said')).toHaveText(`Now working on ${name}.`);
}
async function open(name: string) {
  await menuItem(name).click();
  await expect(win.getByRole('heading', { name, level: 1, exact: true })).toBeVisible({ timeout: 20_000 });
}

test.beforeAll(async () => {
  test.setTimeout(200_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-subscribers'), { DEV_SITES: JSON.stringify([WILD]) }, ['--comments']);
  const team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, []);
  notifyLog = join(process.env.E2E_DIR!, 'subscriber-notices.jsonl');
  process.env.MB_COMMENT_POLL_MS = '1000';
  process.env.MB_NOTIFY_LOG = notifyLog;
  dir = userDir();
  app = await launch(dir, server.url);
  await app.context().route(/^https:\/\//, (r) => r.abort());
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir), 'dashboard');
});
test.afterAll(async () => {
  delete process.env.MB_COMMENT_POLL_MS;
  delete process.env.MB_NOTIFY_LOG;
  await app?.close();
  await server?.stop();
});

test('the list: the total, three lists with their numbers, and a search', async () => {
  await open('Subscribers');
  await expect(total()).toHaveText('3');
  await expect(list().getByRole('listitem')).toHaveCount(3);
  await win.getByTestId('sub-tab-pending').click();
  await expect(list()).toContainText('dav@example.com');
  await expect(list().getByRole('listitem')).toHaveCount(1);
  await win.getByTestId('sub-tab-unsubscribed').click();
  await expect(list()).toContainText('gone@example.com');
  await win.getByTestId('sub-tab-active').click();
  await win.getByTestId('sub-search').fill('baraka');
  await expect(list().getByRole('listitem')).toHaveCount(1);
  await win.getByTestId('sub-search').fill('');
  await expect(list().getByRole('listitem')).toHaveCount(3);
  await checkContrast(win, 'main.page', 'Subscribers');
  await shoot('subscribers-list');
});

test('one address by hand: no confirm step, one message, and an address that left is asked about first', async () => {
  await win.getByTestId('sub-add').click();
  await win.getByTestId('sub-email').fill('not an address');
  await win.getByTestId('sub-submit').click();
  await expect(dlg().getByRole('alert')).toHaveText('Email looks incorrect.');
  await win.getByTestId('sub-email').fill('hand.added@example.com');
  await win.getByTestId('sub-submit').click();
  await expect(win.getByTestId('sub-result')).toContainText('1 person subscribed.');
  await expect(win.getByTestId('sub-result')).toContainText('The message was sent.');
  await win.getByTestId('sub-done').click();
  await expect(total()).toHaveText('4');
  await expect(list()).toContainText('hand.added@example.com');
  expect((await state()).mails).toEqual(['hand.added@example.com']);

  await win.getByTestId('sub-add').click();
  await win.getByTestId('sub-email').fill('gone@example.com');
  await win.getByTestId('sub-submit').click();
  await expect(dlg()).toContainText('This address unsubscribed before.');
  expect((await state()).people.find((p) => p.email === 'gone@example.com')?.status).toBe('unsubscribed');
  await dlg().getByRole('button', { name: 'Subscribe again' }).click();
  await expect(win.getByTestId('sub-result')).toContainText('1 person subscribed.');
  await win.getByTestId('sub-done').click();
  await expect(total()).toHaveText('5');
});

test('a list: pasted in any form, counted before it is sent, and what was left out is named', async () => {
  await win.getByTestId('sub-add').click();
  await win.getByTestId('sub-mode-many').click();
  await win.getByTestId('sub-list-text').fill('Name,Email\nAsha <asha@example.com>; juma@example.org\nasha@example.com\nbroken@\nbaraka@example.org');
  await expect(win.getByTestId('sub-found')).toContainText('3 addresses');
  await expect(win.getByTestId('sub-found')).toContainText('1 repeated');
  await expect(win.getByTestId('sub-found')).toContainText('1 not usable');
  await checkContrast(win, 'dialog[open]', 'Add subscribers: a list');
  await shoot('subscribers-import');
  await win.getByTestId('sub-submit').click();
  await expect(win.getByTestId('sub-result')).toContainText('2 people subscribed.');
  await expect(win.getByTestId('sub-result')).toContainText('1 was already subscribed.');
  await win.getByTestId('sub-done').click();
  await expect(total()).toHaveText('7');
  expect((await state()).mails, 'a list sends nothing unless the box is ticked').toEqual(['hand.added@example.com', 'gone@example.com']);
});

test('unsubscribing and removing one person', async () => {
  await win.getByRole('button', { name: 'Unsubscribe juma@example.org' }).click();
  await expect(list()).not.toContainText('juma@example.org');
  await expect(total()).toHaveText('6');
  await win.getByRole('button', { name: 'Remove asha@example.com' }).click();
  await dlg().getByRole('button', { name: 'Remove' }).click();
  await expect(list()).not.toContainText('asha@example.com');
  await expect(total()).toHaveText('5');
  const now = (await state()).people;
  expect(now.find((p) => p.email === 'juma@example.org')?.status).toBe('unsubscribed');
  expect(now.some((p) => p.email === 'asha@example.com')).toBe(false);
});

test('somebody subscribes on the website: the notice, the menu, the bell and the moment, numbers only', async () => {
  await open('Dashboard');
  const before = notices().length;
  await dev('/__dev/subscribers/arrive', { email: 'brand.new@example.com' });
  await expect(moment()).toBeVisible({ timeout: 20_000 });
  await expect(moment()).toContainText('New subscriber');
  await expect(moment()).toContainText('6 people now receive your updates.');
  await expect(win.getByTestId('subscriber-moment-total')).toHaveText('6');
  await checkContrast(win, '[data-testid="subscriber-moment"]', 'The new subscriber moment', { heading: false });
  await shoot('subscribers-moment');
  expect(notices().slice(before)).toEqual([{ text: 'New subscriber', body: 'Mayobe Bros: 6 in total' }]);
  await win.getByTestId('bell').click();
  await expect(win.getByTestId('bell-subscribers')).toContainText('1 new subscriber');
  await win.keyboard.press('Escape');
  await expect(win.locator('body')).not.toContainText('brand.new@example.com');
  await moment().getByRole('button', { name: 'See subscribers' }).click();
  await expect(win.getByRole('heading', { name: 'Subscribers', level: 1 })).toBeVisible();
  await expect(win.getByTestId('sub-fresh')).toContainText('+1');
  await expect(list().getByRole('listitem').first()).toContainText('brand.new@example.com');
  await expect(list().getByRole('listitem').first()).toContainText('New');
  await expect(moment()).toHaveCount(0);
  // looked at: nothing is new any more
  await open('Dashboard');
  await win.getByTestId('bell').click();
  await expect(win.getByTestId('bell-subscribers')).toHaveCount(0);
  await win.keyboard.press('Escape');
});

test('the other website has its own subscribers and its own comments, and neither website shows the other\'s', async () => {
  await work('Wildlife Universe');
  await open('Subscribers');
  await expect(total()).toHaveText('2');
  await expect(list()).toContainText('first.reader@example.org');
  await expect(list()).not.toContainText('example.com');
  await win.getByTestId('sub-add').click();
  await win.getByTestId('sub-email').fill('ranger@example.org');
  await win.getByTestId('sub-submit').click();
  await expect(win.getByTestId('sub-result')).toContainText('1 person subscribed.');
  await win.getByTestId('sub-done').click();
  await expect(total()).toHaveText('3');
  expect((await state()).people.some((p) => p.email === 'ranger@example.org')).toBe(false);
  expect((await state('wildlife')).people.some((p) => p.email === 'ranger@example.org')).toBe(true);

  await open('Comments');
  await expect(win.getByTestId('comments-list').getByRole('listitem')).toHaveCount(3);
  await win.getByTestId('comments-list').getByRole('button', { name: 'Approve' }).first().click();
  await expect(win.getByTestId('comments-list').getByRole('listitem')).toHaveCount(2);
  await shoot('wildlife-comments');

  await work('Mayobe Bros');
  await open('Subscribers');
  await expect(total()).toHaveText('6');
  await expect(list()).not.toContainText('ranger@example.org');
  await open('Comments');
  await expect(win.getByTestId('comments-list').getByRole('listitem')).toHaveCount(3);
});

test('looks: small window and dark; no address is kept on this computer', async () => {
  await open('Subscribers');
  await size(960, 700); // the smallest window the app allows is 960 wide
  expect(await win.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shoot('subscribers-small');
  await size(1440, 900);
  await win.emulateMedia({ colorScheme: 'dark' });
  await checkContrast(win, 'main.page', 'Subscribers in dark');
  await shoot('subscribers-dark');
  await win.emulateMedia({ colorScheme: null });
  expect(await win.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(/@example\./);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.json'))) expect(readFileSync(join(dir, f), 'utf8'), f).not.toMatch(/@example\./);
});
