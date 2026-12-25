// The Website screen (Phase B): the owner changes the allowed parts of site.config.json from the app and each save is ONE commit
// on the site, followed to Live. A bad value is refused with a message on its field and writes nothing; the newsletter switch
// asks for the authenticator OTP first (own dev server, own owner, the fake GitHub holds a copy of the real repository).
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, phoneCode, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const PW = 'copper-heron-violet-93';
const NAME = 'Site Settings Owner';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SLOGAN = 'Plain guides for readers in Tanzania, checked against official sources.';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}
const commits = async () => (await dev('/__dev/github/commits')).commits as { headline: string; body: string; additions: { path: string; text?: string }[] }[];
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const tab = (name: RegExp) => win.getByRole('navigation', { name: 'Website settings' }).getByRole('button', { name });
const save = () => win.getByRole('button', { name: 'Save and publish' });
const REAL = readFileSync(fileURLToPath(new URL('../site/site.config.json', import.meta.url)), 'utf8');
const changedLines = (a: string, b: string) => {
  const x = a.split('\n');
  return b.split('\n').filter((l, i) => l !== x[i]);
};

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-site-settings'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('a slogan change is one commit that moves only that line, and the build card follows it to Live', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
  await nav('Website').click();
  await expect(win.getByRole('heading', { name: 'Website', level: 1 })).toBeVisible();
  await expect(win.getByRole('heading', { name: 'Site details', level: 2 })).toBeVisible({ timeout: 20_000 });
  await expect(save()).toBeDisabled(); // nothing changed yet
  const before = (await commits()).length;

  await win.getByLabel('Slogan', { exact: true }).fill(SLOGAN);
  await expect(win.getByTestId('site-details').getByText('1 change not published')).toBeVisible();
  await save().click();

  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('build-status').getByRole('heading', { name: 'Updating “Site details”' })).toBeVisible();
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const c = list.at(-1)!;
  expect(c.headline).toBe('Settings: Site details');
  expect(c.body).toContain(`Published-by: ${NAME} (owner)`);
  expect(c.additions.map((a) => a.path)).toEqual(['site.config.json']);
  const lines = changedLines(REAL, c.additions[0].text!);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toContain(SLOGAN);

  const head = (await dev('/__dev/github/commits')).head;
  await dev('/__dev/github/run', { sha: head, state: 'success' });
  await dev('/__dev/github/live', { sha: head });
  await expect(win.getByTestId('build-line')).toHaveText('Live', { timeout: 20_000 });
  await expect(win.getByTestId('build-status').getByRole('link', { name: 'View the website' })).toHaveAttribute('href', 'https://mayobebros.com');
  await expect(win.getByTestId('site-details').getByText('No changes yet')).toBeVisible();
});

test('a link on the wrong site is refused on its field and writes nothing', async () => {
  const before = (await commits()).length;
  await tab(/^Social and contact/).click();
  await win.getByLabel('Facebook').fill('https://evil.example.com/page');
  await save().click();
  await expect(win.getByText('Link must be on facebook.com.')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByTestId('site-failure')).toContainText('Some values need fixing.');
  expect(await commits()).toHaveLength(before);
  // a right one goes through
  await win.getByLabel('Facebook').fill('https://www.facebook.com/mayobebros');
  await save().click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  expect(await commits()).toHaveLength(before + 1);
  const cfg = JSON.parse((await commits()).at(-1)!.additions[0].text!);
  expect(cfg.social.facebook).toBe('https://www.facebook.com/mayobebros');
  expect(cfg.social.whatsapp).toBeTruthy(); // a key the form does not change stays
});

test('leaving with changes that are not saved asks first; Cancel keeps them, Leave drops them', async () => {
  const before = (await commits()).length;
  await tab(/^Social and contact/).click();
  await win.getByLabel('Facebook').fill('https://www.facebook.com/mayobebros2');
  await nav('Posts').click();
  const ask = win.getByRole('dialog', { name: 'Leave this page?' });
  await expect(ask).toContainText('Your changes on this page have not been saved.');
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await expect(win.getByLabel('Facebook')).toHaveValue('https://www.facebook.com/mayobebros2');
  await nav('Posts').click();
  await ask.getByRole('button', { name: 'Leave' }).click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  // nothing is asked when nothing is waiting
  await nav('Website').click();
  await tab(/^Social and contact/).click();
  await expect(win.getByLabel('Facebook')).toHaveValue('https://www.facebook.com/mayobebros');
  await nav('Posts').click();
  await expect(win.getByRole('heading', { name: 'Posts', level: 1 })).toBeVisible();
  expect(await commits()).toHaveLength(before);
  await nav('Website').click();
});

test('the newsletter switch asks for the authenticator OTP, then goes through', async () => {
  const before = (await commits()).length;
  await tab(/^Newsletter and counter/).click();
  await win.getByLabel('Newsletter sign-up').uncheck();
  await save().click();
  const dlg = win.getByRole('dialog', { name: 'Confirm it is you' });
  await expect(dlg).toBeVisible({ timeout: 20_000 });
  expect(await commits()).toHaveLength(before);
  await dlg.getByLabel('Authenticator OTP').fill(await phoneCode(owner.secret, owner.clock));
  await dlg.getByRole('button', { name: 'Confirm', exact: true }).click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 30_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  expect(JSON.parse(list.at(-1)!.additions[0].text!).newsletterAction).toBe('');
});
