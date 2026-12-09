// Cover and inline pictures in the editor, end to end, on this spec's OWN dev server (its own owner and code-email
// budget: 1 helper accept + 1 sign-in = 2 of 5 an hour). The pictures are made in the app's own renderer (a canvas
// JPEG written to a file), picked through the native dialog (stubbed to answer that file), made to the site's rules by
// the app, uploaded to the draft and shown in the preview. Screenshots (light and dark) go to E2E_SHOTS when set.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const PW = 'harbour-quartz-meadow-58';
const BIO =
  'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;

let server: DevServer;
let outbox = '';
let owner: { secret: string; clock: { lastStep: number } };
let app: ElectronApplication;
let win: Page;
let files = '';

async function shoot(name: string, target?: { y: number }) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  for (const scheme of ['light', 'dark'] as const) {
    await win.emulateMedia({ colorScheme: scheme });
    await win.waitForTimeout(400);
    if (target) await win.evaluate((y) => window.scrollTo(0, y), target.y);
    await win.screenshot({ path: join(SHOTS, `${name}-${scheme}.png`) });
  }
  await win.emulateMedia({ colorScheme: 'light' });
}

/** The page's scroll place that puts `sel` `above` px under the top of the window. */
function topOf(sel: string, above = 16): Promise<number> {
  return win.evaluate(({ sel, above }) => (document.querySelector(sel) as HTMLElement).getBoundingClientRect().top + window.scrollY - above, { sel, above });
}

async function signIn() {
  await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
}

/** A picture made by the app's own renderer (canvas), saved as a JPEG file for the dialog to answer. */
async function makeJpeg(name: string, w: number, h: number, hue: number): Promise<string> {
  const b64 = await win.evaluate(async ({ w, h, hue }) => {
    const c = new OffscreenCanvas(w, h);
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, `hsl(${hue} 60% 75%)`);
    grad.addColorStop(1, `hsl(${(hue + 40) % 360} 55% 30%)`);
    g.fillStyle = grad;
    g.fillRect(0, 0, w, h);
    // a sun near the top and hills at the bottom, so the focus point shows a difference
    g.fillStyle = '#ffd24a';
    g.beginPath();
    g.arc(w * 0.7, h * 0.18, h * 0.1, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#1f5b3a';
    g.beginPath();
    g.moveTo(0, h);
    g.quadraticCurveTo(w * 0.3, h * 0.62, w * 0.6, h * 0.85);
    g.quadraticCurveTo(w * 0.85, h * 0.7, w, h * 0.8);
    g.lineTo(w, h);
    g.fill();
    const bytes = new Uint8Array(await (await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 })).arrayBuffer());
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }, { w, h, hue });
  const path = join(files, name);
  writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
}

async function answerDialog(path: string) {
  await app.evaluate(({ dialog }, p) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [p] });
  }, path);
}

const cover = () => win.getByRole('group', { name: 'Cover picture' });
const preview = () => win.frameLocator('iframe[title="Preview of the article"]');
const body = () => win.getByRole('textbox', { name: 'Text', exact: true });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-pictures'));
  outbox = outboxOf(server.dataDir);
  owner = await setupOwner(server, { password: PW, name: 'Picture Spec Owner', bio: BIO });
  files = join(process.env.E2E_DIR!, 'picture-files');
  mkdirSync(files, { recursive: true });
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('cover: too small is refused, a big JPEG is made to the rules, alt text blocks upload, the crop follows the slider', async () => {
  test.setTimeout(180_000);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  await signIn();
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await win.getByLabel('Title', { exact: true }).fill('Picture test post');

  // under 600 px wide: refused with the site's words
  await answerDialog(await makeJpeg('small.jpg', 400, 300, 200));
  await cover().getByRole('button', { name: 'Choose a picture' }).click();
  await expect(cover().getByRole('alert')).toHaveText('Picture is too small. Use one at least 600 px wide.');

  // 3000 x 2000: shown as 1400 x 933 WebP with its size and quality
  await answerDialog(await makeJpeg('big.jpg', 3000, 2000, 205));
  await cover().getByRole('button', { name: 'Choose a picture' }).click();
  const result = win.getByTestId('picture-result-cover');
  await expect(result).toContainText('1400 x 933 px', { timeout: 20_000 });
  await expect(result).toContainText(/\d+ KB/);
  await expect(result).toContainText(/Quality \d+%/);
  const kb = Number((await result.textContent())!.match(/(\d+) KB/)![1]);
  expect(kb).toBeLessThanOrEqual(245);

  await shoot('picker-result', { y: await topOf('fieldset.picker') });
  // the picker's colours, drawn, in light and dark, for this owner and as admin and publisher draw it (Plan 1b Task 9)
  await checkContrast(win, 'main.page', 'Cover picture picker, result', { roles: ['admin', 'publisher'] });
  // upload is blocked until the alt text (and the credit) is filled
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByText('Alt text is required.')).toBeVisible();
  await expect(win.getByLabel('Alt text').first()).toBeFocused();
  await expect(cover().getByText('Describe what the picture shows.')).toBeVisible();
  await cover().getByLabel('Alt text').fill('A yellow sun over green hills under a blue sky');
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByText('Credit is required unless you made the picture.')).toBeVisible();
  await cover().getByLabel('I made this picture').check();
  await expect(cover().getByLabel('Credit')).toHaveValue('Photo: Picture Spec Owner.');
  await checkContrast(win, 'main.page', 'Cover picture picker, field errors', { roles: ['admin', 'publisher'] });
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByLabel('Cover picture file')).toHaveValue('assets/posts/picture-test-post.webp', { timeout: 20_000 });
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  // the preview (opened from the top bar since Plan 1b Task 4) shows the draft's picture as the hero
  await win.getByRole('button', { name: 'Preview', exact: true }).click();
  await expect(preview().locator('img.hero-img')).toHaveAttribute('src', /^data:image\/webp;base64,/);

  // the focus slider is a real range input with a visible value; the crop box follows it
  const slider = cover().getByRole('slider', { name: 'Link preview focus' });
  await expect(cover().locator('output')).toHaveText('40 (default)');
  await slider.focus();
  for (let i = 0; i < 30; i++) await win.keyboard.press('ArrowRight');
  await expect(cover().locator('output')).toHaveText('70');
  await expect(win.getByTestId('crop-preview').locator('img')).toHaveCSS('object-position', '50% 70%');
  const box = await win.getByTestId('crop-preview').boundingBox();
  expect(Math.abs(box!.width / box!.height - 1200 / 630)).toBeLessThan(0.02);
  await expect(win.getByTestId('picture-result-cover')).toContainText('Uploaded');
  // the whole crop box at the bottom of the window, the slider and the stats above it
  await shoot('picker-crop', { y: await win.evaluate(() => {
    const r = document.querySelector('[data-testid="crop-preview"]')!.getBoundingClientRect();
    return r.bottom + window.scrollY - window.innerHeight + 24;
  }) });
});

test('inline: the picture goes in at the cursor with its credit line; Remove takes the file and the lines away', async () => {
  test.setTimeout(120_000);
  await body().click();
  await win.keyboard.type('First paragraph.');
  await win.keyboard.press('Enter');
  await win.keyboard.press('Enter');
  await answerDialog(await makeJpeg('inline.jpg', 1600, 1000, 20));
  await win.getByRole('toolbar', { name: 'Formatting' }).getByRole('button', { name: 'Picture' }).click();
  const panel = win.getByRole('group', { name: 'Picture in the text' });
  await panel.getByRole('button', { name: 'Choose a picture' }).click();
  await expect(win.getByTestId('picture-result-inline')).toContainText('1400 x 875 px', { timeout: 20_000 });
  await panel.getByLabel('Alt text').fill('An orange sky over dark hills');
  await panel.getByLabel('Credit').fill('Photo: Asha Juma, CC BY 4.0');
  await panel.getByRole('button', { name: 'Upload and insert' }).click();
  await expect(panel).toHaveCount(0, { timeout: 20_000 });
  const text = await body().textContent();
  expect(text).toContain('![An orange sky over dark hills](assets/posts/picture-test-post-2.webp)');
  expect(text).toContain('*Photo: Asha Juma, CC BY 4.0*');
  await expect(preview().locator('.article-content img[src^="data:image/webp"]')).toHaveCount(1, { timeout: 2000 });
  await expect(win.getByRole('list', { name: 'Pictures uploaded for the text' })).toContainText('picture-test-post-2.webp');
  await win.getByRole('button', { name: 'Remove picture picture-test-post-2.webp' }).click();
  await expect(win.getByRole('list', { name: 'Pictures uploaded for the text' })).toHaveCount(0);
  const after = await body().textContent();
  expect(after).not.toContain('picture-test-post-2.webp');
  expect(after).not.toContain('Asha Juma');
});

test('the same picture on a second post is refused, naming the post that has it; Remove clears the cover', async () => {
  test.setTimeout(120_000);
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByRole('button', { name: 'New post' }).click();
  await win.getByLabel('Title', { exact: true }).fill('Second picture post');
  await answerDialog(join(files, 'big.jpg'));
  await cover().getByRole('button', { name: 'Choose a picture' }).click();
  await expect(win.getByTestId('picture-result-cover')).toContainText('1400 x 933 px', { timeout: 20_000 });
  await cover().getByLabel('Alt text').fill('A yellow sun over green hills');
  await cover().getByLabel('I made this picture').check();
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByRole('alert')).toHaveText('This picture is already used on Picture test post.', { timeout: 20_000 });

  // the same slug as the first draft: its name (picture-test-post.webp) is held there, so the next free one is used
  await win.getByLabel('Title', { exact: true }).fill('Picture test post');
  await expect(win.getByLabel('Slug')).toHaveValue('picture-test-post');
  await answerDialog(await makeJpeg('third.jpg', 1400, 900, 120));
  await cover().getByRole('button', { name: 'Choose another picture' }).click();
  await expect(win.getByTestId('picture-result-cover')).toContainText('Ready', { timeout: 20_000 });
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByLabel('Cover picture file')).toHaveValue('assets/posts/picture-test-post-2.webp', { timeout: 20_000 });
  await expect(cover().getByRole('alert')).toHaveCount(0);
  await win.getByLabel('Title', { exact: true }).fill('Second picture post');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });

  // back on the first post, Remove deletes the draft file and clears the cover fields
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByLabel('Search posts').fill('Picture test post');
  await win.getByRole('button', { name: 'Picture test post', exact: true }).click();
  await expect(cover().getByLabel('Cover picture file')).toHaveValue('assets/posts/picture-test-post.webp', { timeout: 20_000 });
  await cover().getByRole('button', { name: 'Remove picture' }).click();
  await expect(cover().getByLabel('Cover picture file')).toHaveValue('');
  await expect(cover().getByLabel('Alt text')).toHaveValue('');
  await expect(cover().getByLabel('Credit')).toHaveValue('');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
});

/** Drops a file onto `selector` with a real DataTransfer (dragenter, dragover, drop), as a pointer drag from the desktop
 * does. The bytes are made in the page, so no path reaches the renderer. */
async function dropOn(selector: string, file: { name: string; type: string; b64: string }) {
  const dt = await win.evaluateHandle(({ name, type, b64 }) => {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const d = new DataTransfer();
    d.items.add(new File([bytes], name, { type }));
    return d;
  }, file);
  for (const type of ['dragenter', 'dragover', 'drop']) await win.dispatchEvent(selector, type, { dataTransfer: dt });
}

test('a picture dropped onto the cover goes through the same picker: a text file is refused in plain words, a JPEG becomes the cover and the draft saves', async () => {
  test.setTimeout(150_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await win.getByLabel('Title', { exact: true }).fill('Dropped cover post');
  const coverBlock = 'button.cover';
  await expect(win.locator(coverBlock)).toHaveAccessibleName('Add a cover picture');

  // anything but a JPEG, PNG or WebP: said in plain words in the cover picker
  await dropOn(coverBlock, { name: 'notes.txt', type: 'text/plain', b64: Buffer.from('not a picture').toString('base64') });
  await expect(cover().getByRole('alert')).toHaveText('Picture must be a JPEG, PNG or WebP file.');

  // a real JPEG: made to the site's rules, then uploaded like a picked one
  const path = await makeJpeg('dropped.jpg', 2000, 1200, 300);
  await dropOn(coverBlock, { name: 'dropped.jpg', type: 'image/jpeg', b64: readFileSync(path).toString('base64') });
  await expect(win.getByTestId('picture-result-cover')).toContainText('1400 x 840 px', { timeout: 20_000 });
  await expect(cover().getByRole('alert')).toHaveCount(0);
  await cover().getByLabel('Alt text').fill('A purple sky over green hills');
  await cover().getByLabel('I made this picture').check();
  await cover().getByRole('button', { name: 'Upload picture' }).click();
  await expect(cover().getByLabel('Cover picture file')).toHaveValue('assets/posts/dropped-cover-post.webp', { timeout: 20_000 });
  await expect(win.locator(coverBlock)).toHaveAccessibleName('Change the cover picture');
  await expect(win.locator(`${coverBlock} img`)).toHaveAttribute('src', /^data:image\/webp;base64,/);
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 15_000 });
});

test('a picture pasted with a real Ctrl+V onto the focused cover goes through the same picker (Plan 1b Task 9)', async () => {
  test.setTimeout(150_000);
  await win.getByRole('button', { name: 'All posts' }).click();
  await win.getByRole('button', { name: 'New post' }).click();
  await expect(win.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await win.getByLabel('Title', { exact: true }).fill('Pasted cover post');
  // a picture on the system clipboard (as a screenshot tool or an image editor puts it there), then Ctrl+V on the cover
  const path = await makeJpeg('pasted.jpg', 1800, 1200, 200);
  await app.evaluate(({ clipboard, ClipboardItem, nativeImage }, p) =>
    clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(nativeImage.createFromPath(p).toPNG())], { type: 'image/png' }) })]), path);
  await win.locator('button.cover').focus();
  await win.keyboard.press('Control+v');
  await expect(win.getByTestId('picture-result-cover')).toContainText('1400 x 933 px', { timeout: 20_000 });
  await expect(cover().getByRole('alert')).toHaveCount(0);
  await app.evaluate(({ clipboard }) => clipboard.clear());
});
