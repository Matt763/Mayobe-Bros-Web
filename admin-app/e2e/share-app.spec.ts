// "Share app" end to end on its own dev server: the owner opens the download page, copies the link, a browser presses a button on
// that page, the count shows in the app, and the owner turns the page off. Pictures go to E2E_SHOTS when it is set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { shootAt } from './support/shots';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'quartz-meadow-lantern-58';
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';

let server: DevServer;
let app: ElectronApplication;
let win: Page;
let link = '';

const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const size = (width: number, height: number) => app.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0].setContentSize(w, h), [width, height]);
const fits = async () => expect(await win.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

test.beforeAll(async () => {
  test.setTimeout(150_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-share'));
  const team = await setupTeam(server, { password: OWNER_PW, name: 'Dev Owner', bio: BIO }, []);
  app = await launch(userDir(), server.url);
  await app.context().route(/^https:\/\//, (r) => r.abort());
  win = await app.firstWindow();
  await expect(win.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(1440, 900);
  await signInApp(win, OWNER_EMAIL, OWNER_PW, team.owner, outboxOf(server.dataDir));
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Share app opens the page, gives the link and copies it', async () => {
  await nav('Share app').click();
  await expect(win.getByRole('heading', { name: 'Share app', level: 1 })).toBeVisible();
  await expect(win.getByTestId('share-card')).toContainText('The download page is switched off');
  await expect(win.getByTestId('share-count-all')).toHaveText('No downloads yet');
  await shootAt(app, win, 'share-off');
  await checkContrast(win, 'main', 'Share app, switched off');
  await win.getByTestId('share-open').click();
  await expect(win.getByTestId('share-link')).toHaveValue(/\/get-app\/[a-z0-9]{10}$/);
  link = await win.getByTestId('share-link').inputValue();
  await expect(win.getByTestId('share-left')).toHaveText(/^Closes in (23 h 59 min|24 h)\. Opened by Dev Owner\.$/);
  await win.getByTestId('share-copy').click();
  await expect(win.getByTestId('share-status')).toHaveText('Link copied.');
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(link);
});

test('a press of a download button on the page is counted and shown in the app', async () => {
  const page = await fetch(link);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain('Download for Windows');
  const press = await fetch(`${link}/windows`, { method: 'POST', redirect: 'manual' });
  expect(press.status).toBe(303);
  expect(press.headers.get('location')).toBe('https://github.com/Matt763/Mayobe-Bros-Web/releases/download/admin-v1.2.3/Mayobe-Admin-1.2.3-x64.exe');
  await nav('Dashboard').click();
  await nav('Share app').click();
  await expect(win.getByTestId('share-count-link')).toHaveText('1 download: 1 Windows, 0 Linux');
  await shootAt(app, win, 'share-on');
  await checkContrast(win, 'main', 'Share app, open');
  await size(960, 640);
  await fits();
  await size(1440, 900);
});

test('Turn off now asks first, then the link stops working', async () => {
  await win.getByTestId('share-stop').click();
  await win.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(win.getByTestId('share-link')).toHaveValue(link);
  await win.getByTestId('share-stop').click();
  await win.getByRole('dialog').getByRole('button', { name: 'Turn off now' }).click();
  await expect(win.getByTestId('share-card')).toContainText('The download page is switched off');
  await expect(win.getByTestId('share-count-all')).toHaveText('1 download: 1 Windows, 0 Linux');
  const gone = await fetch(link);
  expect(gone.status).toBe(410);
  expect(await gone.text()).toContain('This link is switched off');
});
