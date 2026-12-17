// The post editor's Live view, end to end (stages 1 to 3 of docs/superpowers/specs/2026-12-16-post-editor-research.md),
// on this spec's OWN dev server: the owner and a publisher are set up over HTTP. It covers: the heading drawn without its
// "##" away from the cursor, bold by Ctrl+B and by the bubble (which never covers the words), the slash menu from the
// keyboard, the block handle's menu (Move down), the Source switch showing the exact Markdown, Ctrl+S, the contrast of
// the canvas (light and dark, owner / admin / publisher tokens), reduced motion, and the time from a key press to the
// next painted frame in the middle of a 200 KB post (printed, never turned into a promise).
// Pictures (E2E_SHOTS or ~/.cache/mayobe-admin-shots/editor/): 1440 and 1000 px, light and dark, owner and publisher.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { setupTeam, OWNER_EMAIL } from './support/owner';
import { checkContrast } from './support/contrast';

test.describe.configure({ mode: 'serial' });

const OWNER_PW = 'lantern-orchid-basalt-48';
const PUB = { email: 'neema.live@dev.local', name: 'Neema Writer', role: 'publisher' as const, password: 'cedar-lantern-meadow-47' };
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS ?? join(homedir(), '.cache', 'mayobe-admin-shots', 'editor');

let server: DevServer;
let outbox = '';
let team: Awaited<ReturnType<typeof setupTeam>>;
let app: ElectronApplication;
let win: Page;

const text = () => win.getByRole('textbox', { name: 'Text', exact: true });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function size(a: ElectronApplication, w: Page, width: number, height: number) {
  await w.waitForFunction(() => document.visibilityState === 'visible');
  await a.evaluate(({ BrowserWindow }, [x, y]) => BrowserWindow.getAllWindows()[0].setContentSize(x, y), [width, height]);
  // the window manager may give a different size on a small screen: wait a little, then go on with what there is
  await w.waitForFunction(([x, y]) => innerWidth === x && innerHeight === y, [width, height], { timeout: 4000 }).catch(() => {});
}

async function start(email: string, password: string, who: { secret: string; clock: { lastStep: number } }) {
  const a = await launch(userDir(), server.url, { editorView: 'live' });
  const w = await a.firstWindow();
  await expect(w.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 20_000 });
  await size(a, w, 1440, 900);
  await signInApp(w, email, password, who, outbox);
  await w.evaluate(() => localStorage.setItem('mb-admin-editor-view', 'live'));
  return { a, w };
}

async function newPost(w: Page) {
  await w.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Posts', exact: true }).click();
  await expect(w.getByRole('table', { name: 'Posts' }).getByRole('row').nth(1)).toBeVisible({ timeout: 20_000 });
  await w.getByRole('button', { name: 'New post' }).click();
  await expect(w.getByRole('heading', { name: 'New post', level: 1 })).toBeVisible();
  await expect(w.locator('.cm-editor.cm-mode-live')).toBeVisible();
}


/** A JPEG made by the page's canvas, saved for the open-file dialog to answer. */
async function makeJpeg(name: string): Promise<string> {
  const b64 = await win.evaluate(async () => {
    const c = new OffscreenCanvas(1600, 1000);
    const g = c.getContext('2d')!;
    const grad = g.createLinearGradient(0, 0, 0, 1000);
    grad.addColorStop(0, 'hsl(205 60% 75%)');
    grad.addColorStop(1, 'hsl(245 55% 30%)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 1600, 1000);
    const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = '';
    for (const b of buf) bin += String.fromCharCode(b);
    return btoa(bin);
  });
  const dir = join(process.env.E2E_DIR!, 'live-files');
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, Buffer.from(b64, 'base64'));
  return path;
}

/** The numbers behind the layout rules: what the page measures, not what the CSS says. */
async function layout(w: Page) {
  return w.evaluate(() => {
    const r = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
    const cover = document.querySelector('.paper.head > .cover');
    const title = document.getElementById('f-title') as HTMLElement;
    const tools = document.querySelector('.canvas > .tools');
    const bar = document.querySelector('[data-testid="save-state"]')?.closest('.bar') ?? document.querySelector('.canvas .bar');
    const ed = document.querySelector('.cm-editor') as HTMLElement;
    const topbar = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--topbar-h')) || 56;
    return {
      coverH: r(cover)?.height ?? 0,
      titleSize: parseFloat(getComputedStyle(title).fontSize),
      toolsTop: r(tools)?.top ?? -1,
      topbar,
      barBottom: r(bar)?.bottom ?? -1,
      vh: innerHeight,
      sy: scrollY,
      editorY: r(ed)?.top ?? -1,
      outline: getComputedStyle(ed).outlineStyle,
      editorBorder: getComputedStyle(ed).borderTopWidth,
    };
  });
}

/** Puts a whole text in the editor in one change (typing a list or a quote would make the editor continue the marks). */
async function setMarkdown(t: string) {
  await win.evaluate((b) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = (document.querySelector('.cm-content') as any).cmTile.root.view as { dispatch: (t: unknown) => void; state: { doc: { length: number } }; focus: () => void };
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: b }, selection: { anchor: b.length } });
    v.focus();
  }, t);
}

/** The Markdown as written: the Source view's text, then back to the view it was in. */
async function markdown(): Promise<string> {
  const live = await win.locator('.cm-editor.cm-mode-live').count();
  if (live) await win.keyboard.press('Control+Shift+E');
  await expect(win.locator('.cm-editor.cm-mode-source')).toBeVisible();
  const md = await win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((l) => (l.textContent ?? '').replace(/​/g, '')).join('\n'));
  if (live) await win.keyboard.press('Control+Shift+E');
  await expect(win.locator('.cm-editor.cm-mode-live')).toBeVisible();
  return md;
}

async function shoot(a: ElectronApplication, w: Page, name: string, scroll = 0) {
  mkdirSync(SHOTS, { recursive: true });
  for (const [x, y] of [[1440, 900], [1000, 700]] as const) {
    await size(a, w, x, y);
    // the top of the page: the toolbar and the title above the text
    await w.evaluate(() => {
      window.scrollTo(0, 0);
      for (const el of document.querySelectorAll('main, .page, #main')) el.scrollTop = 0;
    });
    if (scroll) await w.evaluate((y) => window.scrollTo(0, y), scroll);
    for (const scheme of ['light', 'dark'] as const) {
      await w.emulateMedia({ colorScheme: scheme });
      await w.waitForTimeout(450);
      await w.screenshot({ path: join(SHOTS, `${name}-${x}-${scheme}.png`) });
    }
  }
  await w.emulateMedia({ colorScheme: 'light' });
  await size(a, w, 1440, 900);
}

test.beforeAll(async () => {
  test.setTimeout(180_000);
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-editor-live'));
  outbox = outboxOf(server.dataDir);
  team = await setupTeam(server, { password: OWNER_PW, name: 'Live Spec Owner', bio: BIO }, [{ email: PUB.email, name: PUB.name, role: PUB.role, password: PUB.password }]);
});

test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

test('the heading is drawn without its marks away from the cursor; bold by Ctrl+B and by the bubble', async () => {
  test.setTimeout(180_000);
  ({ a: app, w: win } = await start(OWNER_EMAIL, OWNER_PW, team.owner));
  await newPost(win);
  await text().click();
  await setMarkdown('## First part\n\nA body with two words\n\nThe last paragraph.');
  // the cursor is in the last paragraph: the heading shows its words and not its "##"
  await expect(win.locator('.cm-line.cm-live-h2')).toHaveText('First part');
  // the cursor on the heading brings the marks back (that line, nothing else)
  await win.keyboard.press('Control+Home');
  await expect(win.locator('.cm-line.cm-live-h2')).toHaveText('## First part');
  // Ctrl+B on the last two words of the middle paragraph
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('End');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.keyboard.press('Control+b');
  expect(await markdown()).toContain('A body with **two words**');
  // a selection gives the bubble: it sits clear of the selected word
  await win.keyboard.press('Control+Home');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('Home');
  await win.keyboard.press('Shift+ArrowRight');
  const bubble = win.getByRole('toolbar', { name: 'Format the selected words' });
  await expect(bubble).toBeVisible();
  const clear = await win.evaluate(() => {
    const b = document.querySelector('[aria-label="Format the selected words"]')!.getBoundingClientRect();
    const r = window.getSelection()!.getRangeAt(0).getBoundingClientRect();
    return b.bottom <= r.top + 1 || b.top >= r.bottom - 1;
  });
  expect(clear).toBe(true);
  await bubble.getByRole('button', { name: 'Italic' }).click();
  expect(await markdown()).toContain('*A* body with **two words**');
  // the keyboard reaches the bubble and Esc returns to the text
  await win.keyboard.press('Control+Shift+Slash');
  await expect(bubble.getByRole('button', { name: 'Bold' })).toBeFocused();
  await win.keyboard.press('Escape');
  await expect(text()).toBeFocused();
});

test('the Source switch shows the exact Markdown; Ctrl+S saves; the choice is remembered', async () => {
  test.setTimeout(120_000);
  await win.keyboard.press('Control+Shift+E');
  await expect(win.locator('.cm-editor.cm-mode-source')).toBeVisible();
  const md = await win.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((l) => (l.textContent ?? '')).join('\n'));
  expect(md).toContain('*A* body with **two words**');
  expect(md).toContain('The last paragraph.');
  expect(await win.evaluate(() => getComputedStyle(document.querySelector('.cm-scroller')!).fontFamily)).toMatch(/mono|Menlo|Consolas/i);
  expect(await win.evaluate(() => localStorage.getItem('mb-admin-editor-view'))).toBe('source');
  await win.keyboard.press('Control+s');
  await expect(win.getByTestId('save-state')).toHaveText('Saved', { timeout: 10_000 });
  await win.keyboard.press('Control+Shift+E');
  await expect(win.locator('.cm-editor.cm-mode-live')).toBeVisible();
  expect(await win.evaluate(() => localStorage.getItem('mb-admin-editor-view'))).toBe('live');
  expect(await win.evaluate(() => getComputedStyle(document.querySelector('.cm-scroller')!).fontFamily)).not.toMatch(/mono/i);
});

test('the slash menu from the keyboard: filter, choose, the empty answer and Esc', async () => {
  test.setTimeout(120_000);
  await text().click();
  await win.keyboard.press('Control+End');
  await win.keyboard.type('\n\n/');
  const list = win.getByRole('listbox', { name: 'Insert' });
  await expect(list).toBeVisible();
  // the text field names the open menu and its highlighted choice (the combobox pattern)
  await expect(text()).toHaveAttribute('aria-expanded', 'true');
  await expect(text()).toHaveAttribute('aria-activedescendant', /^slash-opt-/);
  await win.keyboard.type('head');
  await expect(list.getByRole('option', { name: /Heading 2/ })).toBeVisible();
  await win.keyboard.press('Enter');
  await expect(list).toHaveCount(0);
  await win.keyboard.type('Added heading');
  await win.keyboard.press('Enter');
  await win.keyboard.press('Enter');
  await win.keyboard.type('/zzzz');
  await expect(win.locator('p.none')).toHaveText('No match. Press Esc to type the slash.');
  await win.keyboard.press('Escape');
  await expect(list).toHaveCount(0);
  await expect(text()).toBeFocused();
  const md = await markdown();
  expect(md).toContain('## Added heading');
  expect(md).toContain('/zzzz');
  await setMarkdown('Alpha\n\nBeta');
  // Ctrl+/ on a line with words has its own search box
  await win.keyboard.press('Control+Slash');
  await expect(win.getByRole('combobox', { name: 'Insert' })).toBeFocused();
  await win.keyboard.press('Escape');
  await expect(text()).toBeFocused();
});

test('the block handle: its menu moves a block down; Alt+Up moves it back', async () => {
  test.setTimeout(120_000);
  await win.locator('.cm-line', { hasText: 'Alpha' }).hover();
  const grip = win.locator('[data-handle-grip]').getByRole('button', { name: 'Block menu' });
  await expect(grip).toBeVisible();
  await grip.click();
  await win.getByRole('menuitem', { name: /Move down/ }).click();
  expect(await markdown()).toBe('Beta\n\nAlpha');
  await expect(text()).toBeFocused();
  await win.keyboard.press('Alt+ArrowUp');
  expect(await markdown()).toBe('Alpha\n\nBeta');
  // the keyboard opens the same menu
  await win.keyboard.press('Control+Shift+M');
  await expect(win.getByRole('menu', { name: 'Block menu' })).toBeVisible();
  await win.keyboard.press('Escape');
  await expect(text()).toBeFocused();
});

test('the canvas passes the contrast checker in light and dark for the three roles; reduced motion draws no animation', async () => {
  test.setTimeout(180_000);
  await text().click();
  await setMarkdown('## A heading\n\nWords with **bold**, *italic*, ~~gone~~ and `mono` and a [link](https://example.org).\n\n- one\n- two\n\n> A quote.\n\n---\n\n::video[Caption of the clip](assets/video/clip.mp4){poster=assets/posts/clip.webp}\n\nEnd.');
  await win.keyboard.press('Control+End');
  await expect(win.locator('.cm-live-card')).toBeVisible();
  await checkContrast(win, 'main.page', 'Editor, Live view', { roles: ['owner', 'admin', 'publisher'] });
  // a selection shows the bubble: measured too
  await win.keyboard.press('Control+Home');
  await win.keyboard.press('Shift+End');
  await expect(win.getByRole('toolbar', { name: 'Format the selected words' })).toBeVisible();
  await checkContrast(win, 'main.page', 'Editor, Live view with the bubble', { roles: ['owner', 'publisher'] });
  await win.keyboard.press('ArrowRight');
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await win.keyboard.press('Control+Slash');
  await expect(win.getByRole('combobox', { name: 'Insert' })).toBeVisible();
  await win.waitForTimeout(400);
  expect(await win.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running' && !(a.effect as KeyframeEffect | null)?.target?.closest('.cm-cursorLayer')).length)).toBe(0);
  await win.keyboard.press('Escape');
  await win.emulateMedia({ reducedMotion: 'no-preference' });
});

test('typing in the middle of a 200 KB post: key press to next painted frame', async () => {
  test.setTimeout(240_000);
  const rounds = 6;
  const make = (n: number) => Array.from({ length: n }, (_, i) => (i % 25 === 0 ? `## Part ${i / 25 + 1}\n\n` : '') + `Paragraph ${i} has **bold** words, *italic* ones and a [link](https://example.org/${i}) with enough plain words to wrap on a line or two when it is drawn in the page.`).join('\n\n');
  const body = make(1300).slice(0, 200_000);
  await win.evaluate((b) => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const v = (document.querySelector('.cm-content') as any).cmTile.root.view as { dispatch: (t: unknown) => void; state: { doc: { length: number } } };
    v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: b } });
  }, body);
  const measure = async (label: string) => {
    await win.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const v = (document.querySelector('.cm-content') as any).cmTile.root.view as { dispatch: (t: unknown) => void; state: { doc: { length: number } }; focus: () => void };
      const mid = Math.floor(v.state.doc.length / 2);
      v.dispatch({ selection: { anchor: mid }, scrollIntoView: true });
      v.focus();
      const w = window as unknown as { __lat: number[]; __t0: number };
      w.__lat = [];
      document.addEventListener('keydown', () => (w.__t0 = performance.now()), true);
      new MutationObserver(() => {
        const t0 = w.__t0;
        requestAnimationFrame(() => requestAnimationFrame(() => t0 && w.__lat.push(performance.now() - t0)));
      }).observe(document.querySelector('.cm-content')!, { childList: true, subtree: true, characterData: true });
    });
    await win.waitForTimeout(500);
    for (let i = 0; i < 40; i++) {
      await win.keyboard.type('x');
      await win.waitForTimeout(70);
    }
    await win.waitForTimeout(600);
    const lat = (await win.evaluate(() => (window as unknown as { __lat: number[] }).__lat)).sort((a, b) => a - b);
    const pick = (q: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(q * lat.length))] * 10) / 10;
    const line = `${label}: ${lat.length} frames, median ${pick(0.5)} ms, 95th ${pick(0.95)} ms, worst ${pick(1)} ms`;
    console.log(`LATENCY ${line}`);
    test.info().annotations.push({ type: 'latency', description: line });
    expect(lat.length).toBeGreaterThan(20);
    return lat;
  };
  void rounds;
  await measure('Live view, 200 KB');
  await win.keyboard.press('Control+Shift+E');
  await expect(win.locator('.cm-editor.cm-mode-source')).toBeVisible();
  await measure('Source view, 200 KB');
  await win.keyboard.press('Control+Shift+E');
  await sleep(100);
});

test('pictures: owner and publisher, light and dark, 1440 and 1000 px', async () => {
  test.setTimeout(240_000);
  await win.getByLabel('Title', { exact: true }).fill('A guide to reading your results page by page');
  await text().click();
  await setMarkdown('## What the page shows\n\nThe page lists every subject with its grade. Read the **grade** first, then the *remarks* beside it, and keep the [official site](https://necta.go.tz) open for checking.\n\n### Three steps\n\n- Find your number.\n- Read the grade.\n- Note the remark.\n\n> Check every figure against the official page.\n\n---\n\n::youtube[How to read the results page](https://youtu.be/dQw4w9WgXcQ){poster=assets/posts/results.webp}\n\nThe last line.');
  await win.keyboard.press('Control+Home');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('Control+Shift+ArrowRight');
  await win.keyboard.press('Control+Shift+ArrowRight');
  await shoot(app, win, 'owner-live-bubble');
  await win.keyboard.press('ArrowRight');
  await win.keyboard.press('Control+End');
  await shoot(app, win, 'owner-live');
  await win.keyboard.press('Control+Shift+E');
  await shoot(app, win, 'owner-source');
  await win.keyboard.press('Control+Shift+E');
  await win.locator('.cm-line', { hasText: 'Find your number' }).hover();
  await win.locator('[data-handle-grip]').getByRole('button', { name: 'Block menu' }).click();
  await shoot(app, win, 'owner-handle-menu');
  await win.keyboard.press('Escape');

  // the layout rules, measured (coordinator's list a to f)
  await size(app, win, 1440, 1200);
  await win.evaluate(() => window.scrollTo(0, 0));
  const top = await layout(win);
  console.log('LAYOUT top', JSON.stringify(top));
  expect(top.coverH, 'no cover: one compact row').toBeLessThanOrEqual(44);
  expect(top.titleSize, 'the title is about 2rem').toBe(32);
  expect(top.outline === 'none' || top.outline === 'auto', 'no box outline on the text').toBe(true);
  expect(top.editorBorder).toBe('0px');
  const long = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of the guide, with enough words to fill a line and show that the page scrolls as one document.`).join('\n\n');
  await setMarkdown(long);
  await win.keyboard.press('Control+Home');
  await win.evaluate(() => window.scrollTo(0, 600));
  await win.waitForTimeout(300);
  const mid = await layout(win);
  console.log('LAYOUT scrolled', JSON.stringify(mid));
  expect(mid.sy).toBeGreaterThan(300);
  expect(Math.abs(mid.toolsTop - mid.topbar), 'the toolbar sticks just under the app header').toBeLessThanOrEqual(2);
  expect(Math.abs(mid.barBottom - mid.vh), 'the status bar sticks to the bottom of the window').toBeLessThanOrEqual(2);
  await shoot(app, win, 'owner-live-scrolled', 600);
  await win.evaluate(() => window.scrollTo(0, 0));
  await setMarkdown('## What the page shows\n\nThe page lists every subject with its grade.');

  // a cover: one small row with Change; the group Cover picture still works in the side panel
  const cover = win.getByRole('group', { name: 'Cover picture' });
  await app.evaluate(async ({ dialog }, f) => {
    (dialog as { showOpenDialog: unknown }).showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, await makeJpeg('cover.jpg'));
  await cover.getByRole('button', { name: 'Choose a picture' }).click();
  await expect(win.getByTestId('picture-result-cover')).toContainText('1400 x 875 px', { timeout: 20_000 });
  await cover.getByLabel('Alt text').fill('A blue evening sky over dark hills');
  await cover.getByLabel('I made this picture').check();
  await cover.getByRole('button', { name: 'Upload picture' }).click();
  await expect(win.getByRole('button', { name: 'Change the cover picture' })).toBeVisible({ timeout: 20_000 });
  const withCover = await layout(win);
  console.log('LAYOUT cover', JSON.stringify(withCover));
  expect(withCover.coverH, 'with a cover: still one row').toBeLessThanOrEqual(48);
  await shoot(app, win, 'owner-live-cover');
  await app.close();
  const p = await start(PUB.email, PUB.password, team.members[PUB.email]);
  app = p.a;
  win = p.w;
  await newPost(win);
  await win.getByLabel('Title', { exact: true }).fill('Notes for a new writer on the team');
  await text().click();
  await setMarkdown('## A first heading\n\nSome words with **bold** and a [link](https://example.org).\n\n- one\n- two');
  await win.keyboard.press('Control+Home');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('ArrowDown');
  await win.keyboard.press('Shift+End');
  await shoot(app, win, 'publisher-live-bubble');
});

// 2026-12-16, owner: "do not test only small windows". The way users really have the screen: 1920 x 1080 and 2560 x 1440 (and 1440 x 900,
// 1000 px), the side panel shown and hidden, an empty post, a short one and a long one scrolled, the owner and a publisher, light and dark
// (the scheme alternates over the cases so both are drawn at every size), and the editor's own focus mode. Every case is measured:
// no sideways scroll, the toolbar and the status bar where they stick, the text column's width, nothing over the title.
const BIG: [number, number][] = [[1920, 1080], [2560, 1440], [1440, 900], [1000, 700]];
const SHORT = '## What the page shows\n\nThe page lists every subject with its grade. Read the **grade** first, then the *remarks* beside it.\n\n- Find your number.\n- Read the grade.\n\n---\n\n::youtube[How to read the results page](https://youtu.be/dQw4w9WgXcQ){poster=assets/posts/results.webp}';
const LONG = Array.from({ length: 70 }, (_, i) => (i % 9 === 0 ? `## Part ${i / 9 + 1}` : `Paragraph ${i + 1} of the guide, with enough words to fill a line and show that the page scrolls as one document, the way a long article does.`)).join('\n\n');

async function bigMetrics(w: Page) {
  return w.evaluate(() => {
    const r = (el: Element | null) => (el ? el.getBoundingClientRect() : null);
    const title = document.getElementById('f-title');
    const tools = document.querySelector('.canvas > .tools');
    const bar = document.querySelector('.canvas .bar');
    const content = document.querySelector('.cm-content');
    const panel = document.querySelector('.side-panel');
    const canvas = document.querySelector('.canvas');
    return {
      iw: innerWidth, ih: innerHeight, sx: document.documentElement.scrollWidth,
      sy: Math.round(scrollY),
      canvasW: Math.round(r(canvas)?.width ?? 0),
      textW: Math.round(r(content)?.width ?? 0),
      titleBottom: Math.round(r(title)?.bottom ?? 0),
      toolsTop: Math.round(r(tools)?.top ?? -1),
      barBottom: Math.round(r(bar)?.bottom ?? -1),
      panelW: Math.round(r(panel)?.width ?? 0),
      panelShown: !!panel && (r(panel)?.width ?? 0) > 0,
    };
  });
}

async function bigRun(role: 'owner' | 'publisher') {
  const prefix = `big-${role}`;
  let n = 0;
  for (const [x, y] of BIG) {
    await size(app, win, x, y);
    for (const panel of [true, false]) {
      const hide = win.getByRole('button', { name: 'Hide panel' });
      const show = win.getByRole('button', { name: 'Show panel' });
      if (panel && (await show.count())) await show.click();
      if (!panel && (await hide.count())) await hide.click();
      for (const state of ['empty', 'short', 'long'] as const) {
        n++;
        const scheme = n % 2 ? 'light' : 'dark';
        await win.emulateMedia({ colorScheme: scheme });
        await setMarkdown(state === 'empty' ? '' : state === 'short' ? SHORT : LONG);
        await win.keyboard.press('Control+Home');
        await win.evaluate((st) => window.scrollTo(0, st === 'long' ? 700 : 0), state);
        await win.waitForTimeout(500);
        const m = await bigMetrics(win);
        console.log('BIG', role, x, y, panel ? 'panel' : 'nopanel', state, scheme, JSON.stringify(m));
        expect(m.sx, `no sideways scroll at ${x}`).toBeLessThanOrEqual(m.iw);
        expect(Math.abs(m.barBottom - m.ih), 'the status bar is at the window bottom').toBeLessThanOrEqual(2);
        if (state === 'long') expect(Math.abs(m.toolsTop - 56), 'the toolbar sticks under the header').toBeLessThanOrEqual(2);
        else expect(m.toolsTop, 'the toolbar is under the title').toBeGreaterThanOrEqual(m.titleBottom);
        expect(m.textW, 'the text column is a reading width, not stretched').toBeLessThanOrEqual(56 * 16);
        await win.screenshot({ path: join(SHOTS, `${prefix}-${x}-${panel ? 'panel' : 'nopanel'}-${state}-${scheme}.png`) });
      }
    }
    // the editor's own full screen
    await win.getByRole('button', { name: 'Show panel' }).click().catch(() => {});
    await win.emulateMedia({ colorScheme: x % 2 ? 'light' : 'dark' });
    await setMarkdown(SHORT);
    await win.evaluate(() => window.scrollTo(0, 0));
    await win.getByRole('button', { name: 'Focus mode' }).click();
    await win.waitForTimeout(600);
    const f = await win.evaluate(() => {
      const e = document.querySelector('.editor.focus')!.getBoundingClientRect();
      const c = document.querySelector('.cm-content')!.getBoundingClientRect();
      return { ew: Math.round(e.width), eh: Math.round(e.height), textW: Math.round(c.width), textLeft: Math.round(c.left), iw: innerWidth, ih: innerHeight };
    });
    console.log('FOCUS', role, x, y, JSON.stringify(f));
    expect(Math.abs(f.ew - f.iw), 'focus mode covers the window').toBeLessThanOrEqual(2);
    await win.screenshot({ path: join(SHOTS, `${prefix}-${x}-focus.png`) });
    await win.getByRole('button', { name: 'Focus mode' }).click();
    await win.waitForTimeout(300);
  }
}

test('big screens: owner, 1920 x 1080 and 2560 x 1440 and the smaller ones, panel shown and hidden, three post lengths, focus mode', async () => {
  test.setTimeout(900_000);
  await app?.close().catch(() => {});
  ({ a: app, w: win } = await start(OWNER_EMAIL, OWNER_PW, team.owner));
  await newPost(win);
  await win.getByLabel('Title', { exact: true }).fill('A guide to reading your results page by page');
  await text().click();
  await bigRun('owner');
  // the handle, the bubble and the slash menu at a big size
  await size(app, win, 2560, 1440);
  await win.emulateMedia({ colorScheme: 'light' });
  await setMarkdown('## What the page shows\n\nThe page lists every subject with its grade.\n\n- Find your number.\n- Read the grade.');
  await win.locator('.cm-line', { hasText: 'Find your number' }).hover();
  await win.waitForTimeout(300);
  const gap = await win.evaluate(() => {
    const g = document.querySelector('[data-handle-grip]')!.getBoundingClientRect();
    const line = [...document.querySelectorAll('.cm-line')].find((l) => (l.textContent ?? '').includes('Find your number'))!;
    const range = document.createRange();
    range.selectNodeContents(line.querySelector('.cm-live-li, .cm-live-bullet') ?? line);
    const t = line.getBoundingClientRect();
    return { gripRight: Math.round(g.right), lineLeft: Math.round(t.left), gripTop: Math.round(g.top), lineTop: Math.round(t.top) };
  });
  console.log('HANDLE 2560', JSON.stringify(gap));
  expect(gap.gripRight, 'the handle stays left of the line').toBeLessThanOrEqual(gap.lineLeft);
  await win.screenshot({ path: join(SHOTS, 'big-owner-2560-handle.png') });
  await win.locator('.cm-line', { hasText: 'The page lists' }).click();
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.keyboard.press('Control+Shift+ArrowLeft');
  await win.waitForTimeout(300);
  await win.screenshot({ path: join(SHOTS, 'big-owner-2560-bubble.png') });
  await win.keyboard.press('Control+End');
  await win.keyboard.press('Enter');
  await win.keyboard.press('Enter');
  await win.keyboard.type('/');
  await win.waitForTimeout(300);
  await expect(win.getByRole('listbox', { name: 'Insert' })).toBeVisible();
  await win.screenshot({ path: join(SHOTS, 'big-owner-2560-slash.png') });
  await win.keyboard.press('Escape');
  await app.close();

  const p = await start(PUB.email, PUB.password, team.members[PUB.email]);
  app = p.a;
  win = p.w;
  await newPost(win);
  await win.getByLabel('Title', { exact: true }).fill('Notes for a new writer on the team');
  await text().click();
  await bigRun('publisher');
});
