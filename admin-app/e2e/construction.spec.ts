// Website > Under construction and the unpublish choices (Phase F of docs/superpowers/specs/2026-12-15-site-sync-design.md).
// The owner flips the under-construction switch (the whole website, or only chosen pages) and each save is ONE commit that
// changes only the "maintenance" line of site.config.json; turning it ON asks first. Unpublish offers a notice page ("back
// soon" or "under review", with an optional public note) or nothing, and the post file records the choice. Own dev server,
// own owner; the fake GitHub holds a copy of the real repository.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';
import { parseFrontMatter } from '../site/scripts/lib/frontmatter.mjs';

test.describe.configure({ mode: 'serial' });

const PW = 'copper-heron-violet-93';
const NAME = 'Construction Owner';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';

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
type Commit = { headline: string; body: string; additions: { path: string; text?: string }[] };
const commits = async () => (await dev('/__dev/github/commits')).commits as Commit[];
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
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-construction'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the switch starts off; turning it on for some pages needs a page, then asks first and writes only the maintenance line', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
  await nav('Website').click();
  await expect(win.getByRole('heading', { name: 'Site details', level: 2 })).toBeVisible({ timeout: 20_000 });
  await tab(/^Under construction/).click();
  const panel = win.getByTestId('site-construction');
  await expect(panel.getByTestId('construction-state')).toContainText('The website is open to everyone');
  await expect(save()).toBeDisabled();
  const before = (await commits()).length;

  await panel.getByRole('switch', { name: 'Show the under-construction page' }).check();
  await expect(panel.getByTestId('construction-state')).toContainText('Under construction: not live yet');
  await panel.getByRole('radio', { name: /Only some pages/ }).check();
  // on, for some pages, and none chosen: refused on screen, nothing is sent
  await expect(panel.getByText('Choose at least one page, or cover the whole website.')).toBeVisible();
  await expect(save()).toBeDisabled();
  await panel.getByRole('checkbox', { name: 'Home page' }).check();
  await expect(panel.getByText('Choose at least one page, or cover the whole website.')).toHaveCount(0);
  await panel.getByTestId('construction-title').fill('The home page is getting a new look');
  await save().click();

  // turning it on covers real visitors: ask first, nothing is written until the answer
  const ask = win.getByRole('dialog', { name: 'Show the under-construction page?' });
  await expect(ask).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  expect(await commits()).toHaveLength(before);
  await save().click();
  await win.getByRole('dialog', { name: 'Show the under-construction page?' }).getByRole('button', { name: 'Show the page' }).click();

  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const c = list.at(-1)!;
  expect(c.headline).toBe('Settings: Under construction');
  expect(c.additions.map((a) => a.path)).toEqual(['site.config.json']);
  const lines = changedLines(REAL, c.additions[0].text!);
  expect(lines).toHaveLength(1);
  const m = JSON.parse(c.additions[0].text!).maintenance;
  expect(m).toMatchObject({ enabled: true, scope: 'pages', pages: ['/'], title: 'The home page is getting a new look' });
});

test('turning it off again goes straight through (no question), and a category can be chosen', async () => {
  test.setTimeout(120_000);
  const head = (await dev('/__dev/github/commits')).head;
  await dev('/__dev/github/run', { sha: head, state: 'success' });
  await dev('/__dev/github/live', { sha: head });
  await expect(win.getByTestId('build-line')).toHaveText('Live', { timeout: 20_000 });
  const before = (await commits()).length;
  const panel = win.getByTestId('site-construction');
  await panel.getByRole('checkbox', { name: 'Education' }).check();
  await expect(panel.getByRole('list', { name: 'Chosen pages' })).toContainText('Category: Education');
  await panel.getByRole('switch', { name: 'Show the under-construction page' }).uncheck();
  await save().click();
  await expect(win.getByRole('dialog', { name: 'Show the under-construction page?' })).toHaveCount(0);
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const m = JSON.parse(list.at(-1)!.additions[0].text!).maintenance;
  expect(m.enabled).toBe(false);
  expect(m.pages).toEqual(['/', '/category/educational/*']);
});

test('ticking a page while the switch is off turns it on, and the last page taken away turns it off (owner, 24 Dec 2026)', async () => {
  test.setTimeout(150_000);
  const built = async () => {
    const head = (await dev('/__dev/github/commits')).head;
    await dev('/__dev/github/run', { sha: head, state: 'success' });
    await dev('/__dev/github/live', { sha: head });
    await expect(win.getByTestId('build-line')).toHaveText('Live', { timeout: 20_000 });
  };
  const saved = async () => JSON.parse((await commits()).at(-1)!.additions[0].text!).maintenance;
  await built();
  const panel = win.getByTestId('site-construction');
  const state = panel.getByTestId('construction-state');
  // two pages are still in the list from before, and the switch is off: the screen says they are open
  await expect(panel.getByTestId('construction-idle')).toContainText('open to everyone');
  await panel.getByRole('checkbox', { name: 'Advertise', exact: true }).check();
  await expect(state).toContainText('Under construction: not live yet');
  await expect(panel.getByRole('switch', { name: 'Show the under-construction page' })).toBeChecked();
  await expect(panel.getByTestId('construction-idle')).toHaveCount(0);
  if (process.env.E2E_SHOTS) await win.screenshot({ path: `${process.env.E2E_SHOTS}/construction-on.png` });
  await save().click();
  const ask = win.getByRole('dialog', { name: 'Show the under-construction page?' });
  await expect(ask).toContainText('Home page, Category: Education, Advertise');
  if (process.env.E2E_SHOTS) await win.screenshot({ path: `${process.env.E2E_SHOTS}/construction-ask.png` });
  let before = (await commits()).length;
  await ask.getByRole('button', { name: 'Show the page' }).click();
  await expect.poll(async () => (await commits()).length, { timeout: 20_000 }).toBe(before + 1);
  expect(await saved()).toMatchObject({ enabled: true, scope: 'pages', pages: ['/', '/category/educational/*', '/advertise/'] });
  await built();
  await expect(state).toContainText('Visitors see it on 3 pages');

  for (const name of ['Home page', 'Education', 'Advertise']) await panel.getByRole('checkbox', { name, exact: true }).uncheck();
  await expect(state).toContainText('Under construction: still live');
  before = (await commits()).length;
  await save().click();
  await expect.poll(async () => (await commits()).length, { timeout: 20_000 }).toBe(before + 1);
  expect(await saved()).toMatchObject({ enabled: false, pages: [] });
});

test('Unpublish offers a notice or nothing, and the post file records the choice', async () => {
  test.setTimeout(180_000);
  await nav('Posts').click();
  const title = 'AFCON 2027 in Tanzania: Dates, Venues and What Is Confirmed';
  const slug = 'afcon-2027-tanzania-what-is-confirmed';
  await win.getByLabel('Search posts').fill('AFCON 2027');
  await win.getByRole('button', { name: `More actions for ${title}` }).click();
  await win.getByRole('button', { name: `Unpublish ${title}` }).click();
  const ask = win.getByRole('dialog', { name: `Unpublish “${title}”?` });
  await expect(ask.getByRole('radio', { name: /Back soon/ })).toBeChecked();
  await expect(ask.getByRole('button', { name: 'Cancel' })).toBeFocused();
  // a note is refused on screen when it is too long; nothing is sent
  const note = ask.getByLabel('Public note (optional)');
  await ask.getByRole('radio', { name: /Under review/ }).check();
  await note.fill('x'.repeat(141));
  await expect(ask.getByText('Note can have at most 140 characters.')).toBeVisible();
  await expect(ask.getByRole('button', { name: 'Unpublish' })).toHaveAttribute('aria-disabled', 'true');
  const before = (await commits()).length;
  await ask.getByRole('button', { name: 'Unpublish' }).click({ force: true });
  await expect(ask).toBeVisible();
  expect(await commits()).toHaveLength(before);
  await note.fill('We are checking one figure.');
  await ask.getByRole('button', { name: 'Unpublish' }).click();
  await expect(win.getByTestId('build-status').getByRole('heading', { name: `Unpublishing “${title}”` })).toBeVisible({ timeout: 20_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const file = list.at(-1)!.additions.find((a) => a.path === `content/posts/${slug}.md`)!.text!;
  const data = parseFrontMatter(file).data as Record<string, unknown>;
  expect(data.draft).toBe(true);
  expect(data.unpublished).toBe('review');
  expect(data.unpublishedNote).toBe('We are checking one figure.');
  expect(String(data.unpublishedAt)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
});
