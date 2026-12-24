// Who works on which website, end to end, on this spec's OWN dev server (two websites, made-up audience figures).
// The owner sees each person's websites on the Team screen, chooses them at the invitation and moves a person from one
// website to all and back. On the second website the owner reads its audience (Stats), unpublishes a post (it stays as a
// draft) and deletes another. Then an admin who was given the second website only signs in on their own window: they
// land on that website, the top bar names it, there is no list of websites, nothing names the first website, and the
// server answers them as if it did not exist. Checked at 1440 x 900, 1000 x 700 and 960 x 640. Pictures go to E2E_SHOTS.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const WILD_EMAIL = 'wanjiru@dev.local';
const WILD_PW = 'copper-harbor-thistle-41';
const SHOTS = process.env.E2E_SHOTS;
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const WILD = { id: 'wildlife', name: 'Wildlife Universe', origin: 'https://www.wildlifeuniverse.org', kind: 'wildlife', ghOwner: 'dev-owner', ghRepo: 'dev-wildlife', ghBranch: 'main' };

let server: DevServer;
let app: ElectronApplication;
let win: Page;
let team: Awaited<ReturnType<typeof setupTeam>>;

const nav = (name: string, w = win) => w.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const trigger = (w = win) => w.getByTestId('site-switcher').getByRole('button', { name: /^Website: / });
type Commit = { headline: string };
const commits = async (): Promise<Commit[]> => (await (await fetch(`${server.url}/__dev/sites/wildlife/commits`)).json()).commits;

async function size(width: number, height: number, a = app, w = win) {
  await w.waitForFunction(() => document.visibilityState === 'visible');
  await a.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setContentSize(x, y), [width, height]);
  await w.waitForFunction(([x, y]) => innerWidth === x && innerHeight === y, [width, height]);
}
async function shoot(name: string, w = win) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await w.waitForTimeout(300);
  await w.screenshot({ path: join(SHOTS, `${name}.png`) });
}
/** Nothing is wider than the window (no sideways scrolling of the page). */
async function fits(w = win) {
  const wide = await w.evaluate(() => {
    const vw = window.innerWidth;
    if (document.documentElement.scrollWidth <= vw) return [];
    return [...document.querySelectorAll<HTMLElement>('body *')]
      .filter((e) => e.getBoundingClientRect().right > vw + 0.5 && getComputedStyle(e).position !== 'fixed')
      .slice(0, 6)
      .map((e) => `${e.tagName.toLowerCase()}.${String(e.className).slice(0, 40)} right=${Math.round(e.getBoundingClientRect().right)} vw=${vw}`);
  });
  expect(wide).toEqual([]);
}
/** Opens a screen from the menu (the drawer below 1100 px). */
async function open(name: string, w = win) {
  if (!(await nav(name, w).isVisible())) await w.getByRole('button', { name: 'Open menu' }).click();
  await nav(name, w).click();
}

test.beforeAll(async () => {
  test.setTimeout(200_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-site-access'), { DEV_SITES: JSON.stringify([WILD]), DEV_AUDIENCE: '1' });
  team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, [
    { email: WILD_EMAIL, name: 'Wanjiru Wild', role: 'admin', password: WILD_PW, sites: ['wildlife'] },
  ]);
  app = await launch(userDir(), server.url);
  await app.context().route(/^https:\/\//, (r) => r.abort()); // nothing here needs the internet
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir));
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Team: each person’s websites are listed, and the invitation asks which websites', async () => {
  await open('Team');
  await expect(win.getByRole('heading', { name: 'Team', level: 1 })).toBeVisible();
  await expect(win.getByRole('columnheader', { name: 'Websites' })).toBeVisible();
  await expect(win.getByRole('row', { name: /Dev Owner/ }).getByTestId('member-sites')).toHaveText('All websites');
  await expect(win.getByRole('row', { name: /Wanjiru Wild/ }).getByTestId('member-sites')).toHaveText('Wildlife Universe');

  const choice = win.getByRole('group', { name: 'Websites' }).first();
  await expect(choice).toBeVisible();
  const all = choice.getByRole('checkbox', { name: 'All websites' });
  await expect(all).toBeChecked();
  await expect(choice.getByRole('checkbox', { name: 'Wildlife Universe' })).toBeDisabled();
  await expect(choice).toContainText('Also a website added later.');
  // one website only: the choice says what it means; no website at all is refused before anything is sent
  await all.uncheck();
  await expect(choice.getByRole('checkbox', { name: 'Wildlife Universe' })).toBeEnabled();
  await expect(choice).toContainText('Nothing shows them that other websites exist.');
  await win.getByLabel('Email', { exact: true }).fill('new.person@dev.local');
  await win.getByLabel('Username').fill('new.person');
  await win.getByLabel('Name', { exact: true }).fill('New Person');
  await win.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(win.getByText('Choose at least one website.')).toBeVisible();
  await fits();
  await shoot('access-1440-team');
  await size(960, 640);
  await fits();
  await shoot('access-960-team');
  await size(1440, 900);
  await all.check();
});

test('Team: the owner gives a person every website, then one website again', async () => {
  await win.getByRole('button', { name: 'Manage Wanjiru Wild' }).click();
  const box = win.getByTestId('person-sites');
  await expect(box).toBeVisible();
  const save = win.getByRole('button', { name: 'Save websites' });
  await expect(box.getByRole('checkbox', { name: 'All websites' })).not.toBeChecked();
  await expect(box.getByRole('checkbox', { name: 'Wildlife Universe' })).toBeChecked();
  await expect(box.getByRole('checkbox', { name: 'Mayobe Bros' })).not.toBeChecked();
  await expect(save).toBeDisabled(); // nothing changed yet
  await box.getByRole('checkbox', { name: 'All websites' }).check();
  await save.click();
  await expect(win.getByText('Websites saved. Their sessions ended.')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('row', { name: /Wanjiru Wild/ }).getByTestId('member-sites')).toHaveText('All websites');
  await shoot('access-1440-person');
  // back to the one website (nothing ticked cannot be saved)
  if (!(await box.isVisible())) await win.getByRole('button', { name: 'Manage Wanjiru Wild' }).click();
  await box.getByRole('checkbox', { name: 'All websites' }).uncheck();
  // the earlier choice is remembered; with nothing ticked there is nothing to save
  await expect(box.getByRole('checkbox', { name: 'Wildlife Universe' })).toBeChecked();
  await box.getByRole('checkbox', { name: 'Wildlife Universe' }).uncheck();
  await expect(save).toBeDisabled();
  await expect(box).toContainText('Choose at least one website.');
  await box.getByRole('checkbox', { name: 'Wildlife Universe' }).check();
  await save.click();
  await expect(win.getByRole('row', { name: /Wanjiru Wild/ }).getByTestId('member-sites')).toHaveText('Wildlife Universe', { timeout: 20_000 });
  await fits();
});

test('the second website: the top bar names it and Stats shows its audience', async () => {
  await trigger().click();
  await win.getByRole('menuitemradio', { name: /^Wildlife Universe/ }).click();
  await expect(win.getByTestId('topbar-site')).toHaveText('Wildlife Universe');
  await open('Stats');
  await expect(win.getByRole('heading', { name: 'Audience', level: 1 })).toBeVisible();
  const visits = win.getByTestId('aud-visits').locator('.value');
  await expect(visits).toHaveText(/^[\d,]+$/, { timeout: 20_000 });
  const week = await visits.textContent();
  await expect(win.getByTestId('audience-chart')).toBeVisible();
  await expect(win.getByTestId('audience-pages')).toContainText('/animals/mammals/lion/');
  await expect(win.getByTestId('audience-referrers')).toContainText('Direct (typed, bookmark or app)');
  await expect(win.getByTestId('audience-countries')).toContainText('Tanzania');
  await fits();
  await shoot('access-1440-audience');
  await win.getByRole('button', { name: 'Last 30 days' }).click();
  await expect(win.getByRole('button', { name: 'Last 30 days' })).toHaveAttribute('aria-pressed', 'true');
  await expect(visits).not.toHaveText(week!, { timeout: 20_000 });
  for (const [w, h] of [[1000, 700], [960, 640]] as const) {
    await size(w, h);
    await expect(win.getByTestId('audience-chart')).toBeVisible();
    await fits();
    await shoot(`access-${w}-audience`);
  }
  await size(1440, 900);
});

test('the second website: a post is unpublished (it stays as a draft) and another is deleted', async () => {
  test.setTimeout(180_000);
  await open('Posts');
  const owl = 'Dev Barn Owl (Tyto alba)';
  await expect(win.getByRole('row', { name: /Dev Barn Owl/ })).toBeVisible({ timeout: 20_000 });
  const before = (await commits()).length;
  await win.getByRole('button', { name: `More actions for ${owl}` }).click();
  await win.getByRole('button', { name: `Unpublish ${owl}` }).click();
  const ask = win.getByRole('dialog', { name: `Unpublish “${owl}”?` });
  await expect(ask).toContainText('It leaves the site and stays here as a draft.');
  await expect(ask.getByRole('radio')).toHaveCount(0); // no notice page on this kind of website
  await shoot('access-1440-unpublish');
  await ask.getByRole('button', { name: 'Unpublish' }).click();
  await expect(win.getByTestId('build-status').getByRole('heading', { name: new RegExp(`“${owl.replace(/[()]/g, '\\$&')}”`) })).toBeVisible({ timeout: 20_000 });
  let list = await commits();
  expect(list).toHaveLength(before + 1);
  expect(list.at(-1)!.headline).toBe(`Unpublish: ${owl}`);
  await win.getByRole('button', { name: 'All posts' }).click();
  const row = win.getByRole('row', { name: /Dev Barn Owl/ });
  await expect(row).toContainText('Draft', { timeout: 20_000 });
  await expect(row.getByRole('link', { name: /^View / })).toHaveCount(0);

  const tree = 'Dev Baobab (Adansonia digitata)';
  await win.getByRole('button', { name: `More actions for ${tree}` }).click();
  await win.getByRole('button', { name: `Delete ${tree}` }).click();
  const del = win.getByRole('dialog', { name: `Delete “${tree}”?` });
  await expect(del).toContainText('Its text is not kept as a draft.');
  await del.getByRole('button', { name: 'Delete' }).click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 20_000 });
  list = await commits();
  expect(list.at(-1)!.headline).toBe(`Delete: ${tree}`);
  await win.getByRole('button', { name: 'All posts' }).click();
  await expect(win.getByRole('row', { name: /Dev Lion/ })).toBeVisible({ timeout: 20_000 });
  await expect(win.getByRole('row', { name: /Dev Baobab/ })).toHaveCount(0);
  await fits();
});

test('someone given one website sees that website only', async () => {
  test.setTimeout(240_000);
  const theirs = await launch(userDir(), server.url);
  try {
    await theirs.context().route(/^https:\/\//, (r) => r.abort());
    const w = await theirs.firstWindow();
    await expect(w.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
    await size(1440, 900, theirs, w);
    await signInApp(w, WILD_EMAIL, WILD_PW, team.members[WILD_EMAIL], outboxOf(server.dataDir), false);
    // their website, named in the top bar; no list of websites anywhere
    await expect(w.getByTestId('topbar-site')).toHaveText('Wildlife Universe', { timeout: 20_000 });
    await expect(w.getByTestId('site-switcher')).toHaveCount(0);
    await expect(w.getByRole('img', { name: 'Mayobe Bros' })).toHaveCount(0);
    expect(await w.evaluate(() => (window as any).cms.site.current().then((s: { sites: { id: string }[] }) => s.sites.map((x) => x.id)))).toEqual(['wildlife']);
    // the menu: what that website has, for an admin
    await open('Posts', w);
    await expect(w.getByRole('row', { name: /Dev Lion/ })).toBeVisible({ timeout: 20_000 });
    for (const gone of ['Comments', 'Pages', 'Calendar', 'Quality', 'Team', 'Activity']) await expect(nav(gone, w)).toHaveCount(0);
    await expect(w.getByRole('alert')).toHaveCount(0);
    await fits(w);
    await shoot('access-member-1440-posts', w);
    // the dashboard and their own account: nothing asks the first website, nothing fails, nothing names it
    await open('Dashboard', w);
    await expect(w.getByRole('heading', { name: /^(Good|Dashboard)/, level: 1 })).toBeVisible({ timeout: 20_000 });
    await w.waitForTimeout(1500);
    await expect(w.getByRole('alert')).toHaveCount(0);
    await expect(w.getByText(/could not be loaded/)).toHaveCount(0);
    for (const gone of ['Calendar', 'Quality report', 'Open calendar']) await expect(w.getByRole('button', { name: gone, exact: true })).toHaveCount(0);
    expect(await w.evaluate(() => /mayobe/i.test(document.body.innerText))).toBe(false);
    await shoot('access-member-1440-dashboard', w);
    await open('Author profile', w);
    await expect(w.getByRole('heading', { name: 'Author profile', level: 1 })).toBeVisible();
    await w.waitForTimeout(1000);
    await expect(w.getByRole('alert')).toHaveCount(0);
    await expect(w.getByText('A short form of your name')).toBeVisible();
    expect(await w.evaluate(() => /mayobebros\.com|, Mayobe Bros\./i.test(document.body.innerText))).toBe(false);
    await shoot('access-member-1440-profile', w);
    await open('Stats', w);
    await expect(w.getByRole('heading', { name: 'Audience', level: 1 })).toBeVisible();
    await expect(w.getByTestId('aud-visits').locator('.value')).toHaveText(/^[\d,]+$/, { timeout: 20_000 });
    // nothing on the screen names the first website
    expect(await w.evaluate(() => /mayobe/i.test(document.body.innerText))).toBe(false);
    for (const [x, y] of [[1000, 700], [960, 640]] as const) {
      await size(x, y, theirs, w);
      await fits(w);
      await shoot(`access-member-${x}-audience`, w);
    }
  } finally {
    await theirs.close().catch(() => {});
  }
});
