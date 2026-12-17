// App updates end to end (real Electron, NOT packaged) against a local fake feed (scripts/fake-update-server.mjs):
// up to date, the banner and the card for a newer version, Download with progress and verification, a bad signature that is
// refused and deleted, a good one that reaches "ready", Restart to update (the installer is stubbed: only the request is
// recorded), the plain "not installed" state of a run with no feed, light and dark contrast for all three role looks, and
// reduced motion (the banner's rise). Pictures go to /home/mclean/.cache/mayobe-admin-shots/updates (or E2E_SHOTS/updates).
// Nothing here installs anything and no real release was involved.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, homedir } from 'node:os';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';
import { startFakeFeed } from '../scripts/fake-update-server.mjs';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'harbour-meadow-copper-71';
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = join(process.env.E2E_SHOTS ?? join(homedir(), '.cache', 'mayobe-admin-shots'), 'updates');
const CURRENT: string = JSON.parse(readFileSync(fileURLToPath(new URL('../package.json', import.meta.url)), 'utf8')).version; // admin-app/package.json

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
let feed: Awaited<ReturnType<typeof startFakeFeed>>;
let work = '';
let installLog = '';
const apps: ElectronApplication[] = [];

const nav = (win: Page, name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const card = (win: Page) => win.getByTestId('updates-card');
const banner = (win: Page) => win.getByTestId('update-banner');
const state = (win: Page) => win.evaluate(() => (window as unknown as { cms: { update: { state(): Promise<{ state: string; version?: string; reason?: string }> } } }).cms.update.state());

async function shoot(win: Page, name: string) {
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(500);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

async function start(env: Record<string, string>) {
  const app = await launch(userDir(), server.url, { env });
  apps.push(app);
  const win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  return { app, win };
}

async function toAccount(win: Page) {
  await nav(win, 'Account & Security').click();
  await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
  await expect(card(win)).toBeVisible();
}

test.beforeAll(async () => {
  test.setTimeout(150_000);
  work = mkdtempSync(join(process.env.E2E_DIR ?? tmpdir(), 'upd-'));
  installLog = join(work, 'install.log');
  writeFileSync(join(work, 'current.AppImage'), 'fake current app');
  feed = await startFakeFeed({ version: CURRENT, sigDelayMs: 1200 });
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-updates'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Update Owner', bio: BIO }, []);
});

test.afterAll(async () => {
  for (const a of apps) await a.close().catch(() => {});
  await feed?.stop();
  await server?.stop();
});

let app: ElectronApplication;
let win: Page;

test('up to date: the first check finds nothing newer, the card and the menu say so, and the version shows', async () => {
  test.setTimeout(150_000);
  ({ app, win } = await start({ MB_UPDATE_FEED_URL: feed.url, APPIMAGE: join(work, 'current.AppImage'), MB_UPDATE_FIRST_CHECK_MS: '800', MB_UPDATE_INSTALL_LOG: installLog }));
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outbox);
  await expect(win.getByTestId('app-version')).toHaveText(`Version ${CURRENT}`);
  await toAccount(win);
  await expect(card(win)).toHaveAttribute('data-state', 'none', { timeout: 15_000 });
  await expect(card(win)).toContainText('You have the latest version');
  await expect(win.getByTestId('updates-version')).toHaveText(CURRENT);
  await expect(banner(win)).toHaveCount(0);
  expect(feed.requests).toContain('GET /latest-linux.yml');
  await expect(card(win).getByRole('button', { name: 'Check now' })).toBeEnabled();
  await shoot(win, 'uptodate');
});

test('a newer version: the banner and the card offer it, nothing downloads by itself, the notes are plain text', async () => {
  feed.set({ version: '9.9.9', sig: 'bad' });
  await card(win).getByRole('button', { name: 'Check now' }).click();
  await expect(card(win)).toHaveAttribute('data-state', 'available', { timeout: 15_000 });
  await expect(banner(win)).toContainText('Version 9.9.9 is available.');
  await expect(card(win)).toContainText('Version 9.9.9 is available');
  await card(win).getByText('What is new').click();
  await expect(win.getByTestId('updates-notes')).toHaveText('Fixes and small improvements.');
  await win.waitForTimeout(1500);
  expect(feed.requests.some((r) => r.includes('.AppImage'))).toBe(false); // no download until Download is pressed
  expect((await state(win)).state).toBe('available');
  await shoot(win, 'available');
  // motion: the banner rises in; with reduced motion there is no animation at all
  const anim = () => banner(win).evaluate((el) => getComputedStyle(el).animationName);
  await win.emulateMedia({ reducedMotion: 'no-preference' });
  expect(await anim()).toContain('upd-banner-in');
  await win.emulateMedia({ reducedMotion: 'reduce' });
  expect(await anim()).toBe('none');
  await win.emulateMedia({ reducedMotion: null });
});

test('contrast and sizes: card and banner, light and dark, in the owner, admin and publisher looks; targets are 44 px', async () => {
  await checkContrast(win, 'main.page', 'updates card (available)', { roles: ['admin', 'publisher'] });
  await checkContrast(win, '[data-testid="update-banner"]', 'update banner (available)', { roles: ['admin', 'publisher'], heading: false });
  for (const el of [banner(win).getByRole('button', { name: 'Download' }), banner(win).getByRole('button', { name: 'Close this notice' }), card(win).getByRole('button', { name: 'Download' })]) {
    const b = await el.boundingBox();
    expect(b && b.height >= 43.5 && b.width >= 43.5, 'a 44 px target').toBe(true);
  }
});

test('the banner can be closed for that version and the card still has the update', async () => {
  await banner(win).getByRole('button', { name: 'Close this notice' }).click();
  await expect(banner(win)).toHaveCount(0);
  await expect(card(win)).toHaveAttribute('data-state', 'available');
});

test('a bad signature: the download shows progress, is checked, refused, deleted, and never offered again in this session', async () => {
  const cache = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'mayobe-admin-updater-test'); // electron-updater's own cache folder (dev-app-update.yml: updaterCacheDirName)
  await card(win).getByRole('button', { name: 'Download' }).click();
  await expect(card(win)).toHaveAttribute('data-state', 'downloading', { timeout: 10_000 });
  await expect(win.getByTestId('updates-progress')).toBeVisible();
  await shoot(win, 'downloading');
  await expect(card(win)).toHaveAttribute('data-state', 'verifying', { timeout: 15_000 });
  await expect(card(win)).toContainText('checked against the Mayobe Bros signature');
  await expect(card(win)).toHaveAttribute('data-state', 'error', { timeout: 15_000 });
  await expect(card(win)).toContainText('The update could not be verified and was not installed.');
  await expect(card(win).getByRole('button', { name: 'Download' })).toHaveCount(0);
  await expect(banner(win)).toHaveCount(0);
  // the file is gone from electron-updater's cache
  const left = existsSync(join(cache, 'pending')) ? readdirSync(join(cache, 'pending')).filter((f) => f.endsWith('.AppImage')) : [];
  expect(left).toEqual([]);
  expect(readFileSync(installLog, { flag: 'a+' }).toString()).toBe(''); // nothing was installed
  await shoot(win, 'refused');
  // a new check finds the same version and still refuses it
  await card(win).getByRole('button', { name: 'Check now' }).click();
  await expect(card(win)).toContainText('could not be verified', { timeout: 15_000 });
  await expect(card(win).getByRole('button', { name: 'Download' })).toHaveCount(0);
  await checkContrast(win, 'main.page', 'updates card (refused)', { roles: ['admin', 'publisher'] });
});

test('a good signature reaches "ready", the banner offers the restart, and Restart to update asks the installer (stubbed)', async () => {
  feed.set({ version: '9.9.10', sig: 'good' });
  await card(win).getByRole('button', { name: 'Check now' }).click();
  await expect(card(win)).toHaveAttribute('data-state', 'available', { timeout: 15_000 });
  await expect(banner(win)).toContainText('Version 9.9.10 is available.');
  await card(win).getByRole('button', { name: 'Download' }).click();
  await expect(card(win)).toHaveAttribute('data-state', 'downloading', { timeout: 10_000 });
  await expect(card(win)).toHaveAttribute('data-state', 'verifying', { timeout: 15_000 });
  await expect(card(win)).toHaveAttribute('data-state', 'ready', { timeout: 15_000 });
  await expect(banner(win)).toContainText('Version 9.9.10 is ready. Restart to update.');
  await expect(card(win)).toContainText('Version 9.9.10 is ready');
  expect(readFileSync(installLog, { flag: 'a+' }).toString()).toBe(''); // ready is not installed
  await shoot(win, 'ready');
  await checkContrast(win, 'main.page', 'updates card (ready)', { roles: ['admin', 'publisher'] });
  await checkContrast(win, '[data-testid="update-banner"]', 'update banner (ready)', { roles: ['admin', 'publisher'], heading: false });
  await banner(win).getByRole('button', { name: 'Restart to update' }).click();
  await expect.poll(() => readFileSync(installLog, 'utf8').trim().split('\n').filter(Boolean).length, { timeout: 10_000 }).toBe(1);
  expect(JSON.parse(readFileSync(installLog, 'utf8').trim().split('\n')[0])).toEqual({ quitAndInstall: true });
});

test('Install when I close the app: the card says so and the banner steps aside', async () => {
  await card(win).getByRole('button', { name: 'Install when I close the app' }).click();
  await expect(card(win)).toContainText('It installs when you close the app.');
  await expect(banner(win)).toHaveCount(0);
  expect(await win.evaluate(() => (window as unknown as { cms: { update: { state(): Promise<{ onQuit?: boolean }> } } }).cms.update.state().then((s) => s.onQuit))).toBe(true);
});

test('an install that cannot update itself (no feed: a development run) says so plainly and offers the download page', async () => {
  test.setTimeout(150_000);
  const plain = await start({});
  const w = plain.win;
  await signInApp(w, OWNER_EMAIL, OWNER_PW, team.owner, outbox);
  await expect(nav(w, 'Account & Security')).toBeVisible({ timeout: 30_000 });
  await toAccount(w);
  await expect(card(w)).toHaveAttribute('data-state', 'unsupported');
  await expect(card(w)).toContainText('Updates are off for this install');
  await expect(card(w)).toContainText('not installed');
  await expect(card(w).getByRole('link', { name: /Download the new version/ })).toHaveAttribute('href', 'https://github.com/Matt763/Mayobe-Bros-Web/releases/latest');
  await expect(card(w).getByRole('button')).toHaveCount(0);
  await expect(banner(w)).toHaveCount(0);
  await shoot(w, 'unsupported');
  await checkContrast(w, 'main.page', 'updates card (unsupported)', { roles: ['admin', 'publisher'] });
});
