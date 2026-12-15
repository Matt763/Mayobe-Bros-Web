// Phase D end to end, in the real Electron app against the dev server (own owner, own database, a fake GitHub that holds a
// copy of the real repository): a large photo chosen for a hero slot is converted under the budget, shown with its size before
// and after and its match to the original, and saved in ONE commit holding a real WebP and the one changed picture path; a
// picture that cannot meet the budget, or is the wrong shape, is refused with the numbers and writes nothing; a video is
// converted by ffmpeg, uploaded with its poster and put in the post as the site's own ::video line (skipped, with the reason,
// when this computer has no ffmpeg). Contrast checks and screenshots (E2E_SHOTS) for the new screens.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const PW = 'copper-heron-violet-93';
const NAME = 'Media Owner';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;
const REAL = readFileSync(fileURLToPath(new URL('../../site.config.json', import.meta.url)), 'utf8');

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;
let files = '';

async function dev(path: string): Promise<any> {
  const res = await fetch(server.url + path);
  expect(res.status, path).toBe(200);
  return res.json();
}
type Commit = { headline: string; body: string; additions: { path: string; text?: string; bytes: number; magic: string }[]; deletions: string[] };
const commits = async (): Promise<Commit[]> => (await dev('/__dev/github/commits')).commits;
const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
const pictures = () => win.getByTestId('site-pictures');
const changedLines = (a: string, b: string) => {
  const x = a.split('\n');
  return b.split('\n').filter((l, i) => l !== x[i]);
};

async function shoot(name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(400);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** A picture made in the app's renderer (a canvas), saved as a JPEG file for the dialog to answer. kind: smooth shapes, or random noise. */
async function makeJpeg(name: string, w: number, h: number, kind: 'photo' | 'noise'): Promise<string> {
  const b64 = await win.evaluate(async ({ w, h, kind }) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    if (kind === 'noise') {
      const img = g.createImageData(w, h);
      let s = 987654;
      for (let i = 0; i < img.data.length; i += 4) {
        s = (s * 1103515245 + 12345) >>> 0;
        img.data[i] = s & 255;
        img.data[i + 1] = (s >>> 8) & 255;
        img.data[i + 2] = (s >>> 16) & 255;
        img.data[i + 3] = 255;
      }
      g.putImageData(img, 0, 0);
    } else {
      const grad = g.createLinearGradient(0, 0, w, h);
      grad.addColorStop(0, '#0b1a3a');
      grad.addColorStop(0.55, '#2d6a9f');
      grad.addColorStop(1, '#f2b134');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,0.85)';
      g.beginPath();
      g.arc(w * 0.72, h * 0.3, h * 0.12, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#143f2a';
      for (let i = 0; i < 6; i++) {
        g.beginPath();
        g.ellipse(w * (0.1 + i * 0.18), h, w * 0.14, h * (0.18 + 0.05 * (i % 3)), 0, Math.PI, 0);
        g.fill();
      }
    }
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.92 })).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, { w, h, kind });
  const path = join(files, name);
  writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
}

const answerDialog = (path: string) =>
  app.evaluate(({ dialog }, p) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, path);

test.beforeAll(async () => {
  test.setTimeout(120_000);
  files = join(process.env.E2E_DIR!, 'media-files');
  mkdirSync(files, { recursive: true });
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-media'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: NAME, bio: BIO });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('a large photo for a hero slot is made under the budget and saved in ONE commit: a real WebP and the one changed path', async () => {
  test.setTimeout(240_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
  await nav('Website').click();
  await expect(win.getByRole('heading', { name: 'Website', level: 1 })).toBeVisible();
  await win.getByTestId('tab-pictures').click();
  await expect(pictures().getByRole('heading', { name: 'Hero and page pictures', level: 2 })).toBeVisible({ timeout: 20_000 });
  const slot = pictures().locator('[data-testid^="slot-hero:"]').first();
  await expect(slot).toBeVisible();
  const id = (await slot.getAttribute('data-testid'))!;
  const oldPath = (await slot.locator('.path').textContent())!.trim();
  await checkContrast(win, '[data-testid="site-pictures"]', 'Website > Pictures', { roles: ['admin'] });
  await shoot('pictures-list');

  const before = (await commits()).length;
  await answerDialog(await makeJpeg('hero-big.jpg', 3600, 1800, 'photo'));
  await slot.getByRole('button', { name: 'Choose a picture' }).click();
  const made = slot.getByTestId('picture-made');
  await expect(made).toBeVisible({ timeout: 60_000 });
  await expect(slot.getByTestId('made-before')).toContainText('3600 x 1800 px');
  const afterText = (await slot.getByTestId('made-after').textContent())!;
  const m = /^(\d+) x (\d+) px, (\d+) KB, WebP$/.exec(afterText.trim());
  expect(m, afterText).not.toBeNull();
  expect(Number(m![1])).toBeLessThanOrEqual(1920);
  expect(Number(m![3])).toBeLessThanOrEqual(250);
  const ssimText = (await slot.getByTestId('made-ssim').textContent())!;
  expect(Number(/^(\d\.\d+)/.exec(ssimText.trim())![1])).toBeGreaterThanOrEqual(0.985);
  await checkContrast(win, '[data-testid="site-pictures"]', 'Website > Pictures with a converted picture', { roles: ['admin'] });
  await shoot('pictures-made');

  await slot.getByRole('button', { name: 'Publish this picture' }).click();
  await expect(win.getByTestId('build-status')).toBeVisible({ timeout: 30_000 });
  const list = await commits();
  expect(list).toHaveLength(before + 1); // ONE commit
  const c = list.at(-1)!;
  expect(c.headline).toContain('Picture');
  expect(c.body).toContain(`Published-by: ${NAME} (owner)`);
  const webp = c.additions.filter((a) => a.path.endsWith('.webp'));
  const cfg = c.additions.filter((a) => a.path === 'site.config.json');
  expect(c.additions).toHaveLength(2);
  expect(webp).toHaveLength(1);
  expect(cfg).toHaveLength(1);
  expect(webp[0].path).toMatch(/^assets\/img\/heroes\/[a-z0-9-]+-[0-9a-f]{8}\.webp$/);
  expect(webp[0].magic.startsWith('RIFF')).toBe(true);
  expect(webp[0].magic.slice(8, 12)).toBe('WEBP');
  expect(webp[0].bytes).toBeLessThanOrEqual(250_000);
  expect(webp[0].bytes).toBeGreaterThan(500);
  const lines = changedLines(REAL, cfg[0].text!);
  expect(lines).toHaveLength(1); // only the picture key moved
  expect(lines[0]).toContain(webp[0].path);
  expect(oldPath).not.toBe(webp[0].path);
  expect(c.deletions).toEqual([]);
  await shoot('pictures-published');
});

test('a picture that cannot meet the budget, and one of the wrong shape, are refused with the numbers and write nothing', async () => {
  test.setTimeout(240_000);
  const before = (await commits()).length;
  const slot = pictures().locator('[data-testid^="slot-hero:"]').nth(1);
  await expect(slot).toBeVisible();

  // random noise cannot be made smaller than 250 KB at 1280 px wide: the smallest version and the limit are said
  await answerDialog(await makeJpeg('noise.jpg', 2000, 1000, 'noise'));
  await slot.getByRole('button', { name: 'Choose a picture' }).click();
  const err = slot.getByTestId('picture-error');
  await expect(err).toBeVisible({ timeout: 120_000 });
  await expect(err).toContainText(/The picture cannot be made small enough: the smallest version is \d[\d.]* (KB|MB) at [\d,]+ px wide, and the limit is 250 KB\./);
  await shoot('pictures-refused');
  await checkContrast(win, '[data-testid="site-pictures"]', 'Website > Pictures with a refusal', { roles: ['admin'] });

  // a square picture is not a banner
  await answerDialog(await makeJpeg('square.jpg', 1600, 1600, 'photo'));
  await slot.getByRole('button', { name: 'Choose a picture' }).click();
  await expect(slot.getByTestId('picture-error')).toContainText('The picture must be a banner', { timeout: 60_000 });

  // too narrow
  await answerDialog(await makeJpeg('narrow.jpg', 1000, 500, 'photo'));
  await slot.getByRole('button', { name: 'Choose a picture' }).click();
  await expect(slot.getByTestId('picture-error')).toHaveText('Picture is too small. Use one at least 1280 px wide.', { timeout: 60_000 });

  expect(await commits()).toHaveLength(before);
});

const FFMPEG = spawnSync('ffmpeg', ['-hide_banner', '-encoders']);
const HAS_FFMPEG = FFMPEG.status === 0 && FFMPEG.stdout.toString().includes('libvpx-vp9');

test('a video is converted by ffmpeg, uploaded with its poster and put in the post as the site\'s own ::video line', async () => {
  test.skip(!HAS_FFMPEG, 'ffmpeg with libvpx-vp9 was not found on PATH of this computer');
  test.setTimeout(240_000);
  const clip = join(files, 'clip.mp4');
  const made = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc=duration=3:size=1280x720:rate=25', '-pix_fmt', 'yuv420p', '-y', clip]);
  expect(made.status).toBe(0);
  await nav('Posts').click();
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await win.getByLabel('Title', { exact: true }).fill('A study plan with a short video');
  await expect(win.getByLabel('Slug')).toHaveValue('a-study-plan-with-a-short-video');
  await win.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Video', exact: true }).click();
  const panel = win.getByTestId('video-picker');
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Choose a video' })).toBeVisible({ timeout: 20_000 });
  await shoot('video-panel');

  await app.evaluate(({ dialog }, p) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, clip);
  await panel.getByRole('button', { name: 'Choose a video' }).click();
  await expect(panel.getByTestId('video-picked')).toContainText('clip.mp4');
  await panel.getByRole('radio', { name: '480 p (smaller file)' }).check();
  // the caption is required
  await panel.getByRole('button', { name: 'Make the video' }).click();
  await expect(panel.getByText('Caption is required.')).toBeVisible();
  await panel.getByLabel('Caption').fill('A test pattern that shows the video player working');
  await panel.getByRole('button', { name: 'Make the video' }).click();
  await expect(panel.getByTestId('video-result')).toBeVisible({ timeout: 120_000 });
  await expect(panel.getByTestId('video-result')).toContainText(/WebM \d+ KB/);
  await checkContrast(win, '[data-testid="video-picker"]', 'Editor > Video panel', { heading: false, roles: ['admin'] });
  await shoot('video-ready');

  await panel.getByRole('button', { name: 'Upload and add to the post' }).click();
  await expect(win.locator('.cm-content')).toContainText(
    '::video[A test pattern that shows the video player working](assets/video/a-study-plan-with-a-short-video.webm){poster=assets/posts/a-study-plan-with-a-short-video-poster.webp}',
    { timeout: 60_000 },
  );
  await shoot('video-added');
});
