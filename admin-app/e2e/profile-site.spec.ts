// Saving the author profile puts it on the website, the way a post goes out (own dev server, own owner).
// The owner changes the role line and chooses a photo (stubbed file dialog), presses Save profile: the saved photo is
// drawn in the preview, ONE commit reaches the fake GitHub (the author entry in site.config.json and the picture file),
// and the build card follows the fake runs to Live with "View your author page". Saving again without a change says the
// website already shows it and makes no second commit. Coming back to the screen shows the saved photo.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';

test.describe.configure({ mode: 'serial' });

const PW = 'copper-heron-violet-93';
const NAME = 'Profile Site Owner';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const ROLE = 'Founder and editor, Mayobe Bros';
const ALT = 'A blue and gold test picture';

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;
let files = '';

async function dev(path: string, body?: unknown): Promise<any> {
  const res = await fetch(server.url + path, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, path).toBe(200);
  return res.json();
}
const commits = async () => (await dev('/__dev/github/commits')).commits as { headline: string; body: string; additions: { path: string; text?: string; bytes: number }[]; deletions: string[] }[];
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const build = () => win.getByTestId('build-status');
const buildLine = () => win.getByTestId('build-line');

async function makeJpeg(name: string, w: number, h: number): Promise<string> {
  const b64 = await win.evaluate(async ({ w, h }) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, w, h);
    grad.addColorStop(0, '#0b1a3a');
    grad.addColorStop(1, '#f2b134');
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, { w, h });
  const path = join(files, name);
  writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-profile-site'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
  files = join(process.env.E2E_DIR!, 'profile-site-files');
  mkdirSync(files, { recursive: true });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('Save profile sends the author entry and the photo to the site in one commit and follows the build to Live', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
  await nav('Author profile').click();
  await expect(win.getByRole('heading', { name: 'Author profile', level: 1 })).toBeVisible();
  const before = (await commits()).length;

  await win.getByLabel('Role line').fill(ROLE);
  const jpeg = await makeJpeg('me.jpg', 900, 1200);
  await app.evaluate(({ dialog }, p) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, jpeg);
  await win.getByRole('button', { name: 'Choose photo' }).click();
  await expect(win.getByText(/^Photo ready: 512 × 512, \d+ KB$/)).toBeVisible({ timeout: 20_000 });
  await win.getByLabel('Photo alt text').fill(ALT);
  await win.getByRole('button', { name: 'Save profile' }).click();

  // the website part: the build card for "Your author page"
  await expect(build()).toBeVisible({ timeout: 20_000 });
  await expect(build().getByRole('heading', { name: 'Updating “Your author page”' })).toBeVisible();
  const list = await commits();
  expect(list).toHaveLength(before + 1);
  const c = list.at(-1)!;
  expect(c.headline).toBe(`Profile: ${NAME}`);
  expect(c.body).toContain(`Published-by: ${NAME} (owner)`);
  const paths = c.additions.map((a) => a.path).sort();
  expect(paths).toHaveLength(2);
  expect(paths[0]).toMatch(/^assets\/img\/authors\/[a-z0-9-]+\.webp$/);
  expect(paths[1]).toBe('site.config.json');
  expect(c.additions.find((a) => a.path === paths[0])!.bytes).toBeGreaterThan(500);
  const entry = JSON.parse(c.additions.find((a) => a.path === 'site.config.json')!.text!).authors.find((a: { name: string }) => a.name === NAME);
  expect(entry).toMatchObject({ role: ROLE, photo: paths[0], photoAlt: ALT });
  expect(c.deletions).toEqual([]);

  // the fake runs: live
  const head = (await dev('/__dev/github/commits')).head;
  await dev('/__dev/github/run', { sha: head, state: 'success' });
  await dev('/__dev/github/live', { sha: head });
  await expect(buildLine()).toHaveText('Live', { timeout: 20_000 });
  await expect(build().getByRole('link', { name: 'View your author page' })).toHaveAttribute('href', `https://mayobebros.com/author/${entry.slug}/`);

  // the same save again: nothing to send
  await win.getByRole('button', { name: 'Save profile' }).click();
  await expect(win.getByText('Profile saved. The website already shows it.')).toBeVisible({ timeout: 20_000 });
  expect(await commits()).toHaveLength(before + 1);
});

test('the saved photo is shown when the profile screen is opened again', async () => {
  await nav('Account & Security').click();
  await nav('Author profile').click();
  await expect(win.getByRole('heading', { name: 'Author profile', level: 1 })).toBeVisible();
  await expect(win.locator('.author-box img.ap-photo')).toBeVisible({ timeout: 20_000 });
  await expect(win.getByText('Your saved photo is shown.')).toBeVisible();
  await expect(win.getByRole('button', { name: 'Choose another photo' })).toBeVisible();
});
