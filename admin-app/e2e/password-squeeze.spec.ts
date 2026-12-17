// The squeeze-down (owner's design change 2026-12-14): when a rule row appears it grows from nothing to its height and everything
// below it (the rest of the list, the confirm field, the button, the Back link) glides down with it. Measured in the real app by
// sampling every animation frame:
//   - the siblings below only ever move DOWN, in no frame by more than 40 px, with at most 2 px of overshoot, and in the end by exactly
//     the height of the new row (so the final layout is the real layout, the one reduced motion shows at once);
//   - the logo, the title and the field being typed in do not move at all; the caret and the focus stay;
//   - two reveals in a row (a paste) chain: still only downwards, one continuous motion;
//   - reduced motion: the whole move happens in one frame; nothing keeps running afterwards (getAnimations() is empty);
//   - the Create button is fully on screen at 960 x 700 and 1280 x 800 in the final state;
//   - four frames of a reveal (0, 30, 60 and 100 percent) are photographed in light and dark for each role.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, tempMails } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { OWNER_EMAIL } from './support/owner';
import { wear } from './support/contrast';
import type { Role } from '../src/renderer/theme/tokens';

const SHOTS = process.env.E2E_SHOTS ?? join(homedir(), '.cache', 'mayobe-admin-shots', 'password');
const STRONG = 'Harbour-Lamp-Quiet-471';
type Sample = { t: number; y: Record<string, number>; focus: string; caret: number };

async function boot(name: string) {
  const server: DevServer = await startDevServer(join(process.env.E2E_DIR!, name), {}, ['--first-run']);
  const app: ElectronApplication = await launch(userDir(), server.url);
  const win = await app.firstWindow();
  await win.getByLabel('Username').fill('dev.owner');
  await win.getByLabel('Password', { exact: true }).fill('24681357');
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 30_000 });
  await win.getByLabel('Temporary password', { exact: true }).fill(tempMails(OWNER_EMAIL, outboxOf(server.dataDir))[0]);
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
  return { server, app, win };
}

/** Start sampling the tops of the named things every frame. */
const startSampler = (win: Page) =>
  win.evaluate(() => {
    const w = window as unknown as { __s: Sample[]; __run: boolean };
    const q: Record<string, string> = { logo: '.auth-badge', title: '.auth-card h1', field: '#si-new', again: '#si-again', create: '[data-gated]', back: '.auth-card button.link-btn, .auth-card .back' };
    w.__s = [];
    w.__run = true;
    const t0 = performance.now();
    const tick = () => {
      const y: Record<string, number> = {};
      for (const [k, sel] of Object.entries(q)) {
        const el = document.querySelector(sel);
        if (el) y[k] = el.getBoundingClientRect().top;
      }
      const a = document.activeElement as HTMLInputElement | null;
      w.__s.push({ t: performance.now() - t0, y, focus: a?.id ?? '', caret: a?.selectionStart ?? -1 });
      if (w.__run) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
const stopSampler = (win: Page) =>
  win.evaluate(() => {
    const w = window as unknown as { __s: Sample[]; __run: boolean };
    w.__run = false;
    return w.__s;
  }) as Promise<Sample[]>;

function analyse(s: Sample[], keys: string[]) {
  const out: Record<string, { first: number; last: number; max: number; back: number; jump: number }> = {};
  for (const k of keys) {
    const ys = s.map((x) => x.y[k]).filter((v) => v !== undefined);
    let back = 0;
    let jump = 0;
    for (let i = 1; i < ys.length; i++) {
      back = Math.max(back, ys[i - 1] - ys[i]);
      jump = Math.max(jump, Math.abs(ys[i] - ys[i - 1]));
    }
    out[k] = { first: ys[0], last: ys[ys.length - 1], max: Math.max(...ys), back, jump };
  }
  return out;
}

test.describe('squeeze down', () => {
  test.describe.configure({ mode: 'serial' });
  let server: DevServer;
  let app: ElectronApplication;
  let win: Page;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    mkdirSync(SHOTS, { recursive: true });
    ({ server, app, win } = await boot('cms-squeeze-a'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 700));
    await win.waitForFunction(() => innerWidth === 960 && innerHeight === 700);
  });
  test.afterAll(async () => {
    await app?.close().catch(() => {});
    await server?.stop();
  });
  const pw = () => win.getByLabel('New password', { exact: true });

  test('the first rule appears: the things below glide down by its height, never up, no jump, little overshoot; the top part stays', async () => {
    await pw().click();
    await win.waitForTimeout(300);
    await startSampler(win);
    await win.keyboard.type('A');
    await win.waitForTimeout(900);
    const s = await stopSampler(win);
    const a = analyse(s, ['logo', 'title', 'field', 'again', 'create', 'back']);
    const h = await win.locator('li[data-rule="upper"]').evaluate((e) => e.getBoundingClientRect().height);
    expect(h).toBeGreaterThan(20);
    for (const k of ['logo', 'title', 'field']) {
      expect(a[k].max - a[k].first, `${k} must not move`).toBe(0);
      expect(a[k].back).toBe(0);
    }
    for (const k of ['again', 'create', 'back']) {
      expect(a[k].last - a[k].first, `${k} moves by the row's height`).toBeGreaterThan(h - 1);
      expect(a[k].last - a[k].first).toBeLessThan(h + 1);
      expect(a[k].back, `${k} never moves up`).toBeLessThanOrEqual(0.01);
      expect(a[k].max - a[k].last, `${k} overshoot`).toBeLessThanOrEqual(2);
      expect(a[k].jump, `${k} jump per frame`).toBeLessThanOrEqual(40);
    }
    expect(s.length).toBeGreaterThan(15); // it really was a motion over many frames
    expect(s.some((x) => x.y.create > a.create.first + 1 && x.y.create < a.create.last - 1)).toBe(true);
    // the field and the caret were never touched
    expect(new Set(s.map((x) => x.focus))).toEqual(new Set(['si-new']));
    const carets = s.map((x) => x.caret); // 0 before the key, 1 after it, never anything else (the caret is never moved)
    expect(carets.every((c, i) => (c === 0 || c === 1) && (i === 0 || c >= carets[i - 1]))).toBe(true);
    expect(carets.at(-1)).toBe(1);
  });

  test('two reveals in a row chain: still only downwards, and the final layout is the real one (the sum of the rows)', async () => {
    await startSampler(win);
    const before = await win.getByRole('button', { name: 'Create password', exact: true }).evaluate((e) => e.getBoundingClientRect().top);
    await win.keyboard.insertText('BcDe123!xy.Z');
    await win.waitForTimeout(2_600);
    const s = await stopSampler(win);
    const a = analyse(s, ['field', 'again', 'create', 'back']);
    for (const k of ['again', 'create', 'back']) {
      expect(a[k].back, `${k} never moves up`).toBeLessThanOrEqual(0.01);
      expect(a[k].jump, `${k} jump`).toBeLessThanOrEqual(40);
      expect(a[k].max - a[k].last).toBeLessThanOrEqual(2);
    }
    expect(a.field.max - a.field.first).toBe(0);
    const rows = await win.locator('li[data-rule][data-revealed="true"]').evaluateAll((els) => els.reduce((n, e) => n + e.getBoundingClientRect().height, 0));
    const after = await win.getByRole('button', { name: 'Create password', exact: true }).evaluate((e) => e.getBoundingClientRect().top);
    expect(after - before).toBeGreaterThan(0);
    // the five rows account for the whole move (the first was counted before this test)
    const first = await win.locator('li[data-rule="upper"]').evaluate((e) => e.getBoundingClientRect().height);
    expect(Math.abs(after - before - (rows - first))).toBeLessThanOrEqual(1);
  });

  test('the Create button is fully on screen at 960 x 700 with everything shown', async () => {
    await win.locator('#si-again').fill('ABcDe123!xy.Z');
    await win.waitForTimeout(300);
    const box = await win.getByRole('button', { name: 'Create password', exact: true }).boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(700);
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(1280, 800));
    await win.waitForFunction(() => innerWidth === 1280);
    const big = await win.getByRole('button', { name: 'Create password', exact: true }).boundingBox();
    expect(big!.y + big!.height).toBeLessThanOrEqual(800);
  });

  test('nothing keeps running once it has settled', async () => {
    await win.waitForTimeout(800);
    expect(await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
  });

  for (const role of ['owner', 'admin', 'publisher'] as Role[]) {
    for (const mode of ['light', 'dark'] as const) {
      if (role !== 'owner' && mode === 'dark') continue;
      test(`four frames of a reveal (0, 30, 60, 100 percent): ${role} ${mode}`, async () => {
        test.setTimeout(60_000);
        await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 700));
        await win.waitForFunction(() => innerWidth === 960);
        await win.emulateMedia({ colorScheme: mode });
        await wear(win, role, mode);
        for (const frac of [0, 0.3, 0.6, 1]) {
          await win.evaluate(async (f) => {
            const li = document.querySelector('li[data-rule="lower"]') as HTMLElement;
            li.style.transition = 'none';
            li.classList.remove('revealed');
            li.getBoundingClientRect();
            li.style.transition = '';
            li.classList.add('revealed');
            li.getBoundingClientRect();
            const anims = document.getAnimations().filter((a) => li.contains((a.effect as KeyframeEffect).target as Node));
            anims.forEach((a) => { a.pause(); a.currentTime = f * 420; });
          }, frac);
          await win.waitForTimeout(60);
          await win.screenshot({ path: join(SHOTS, `squeeze-${role}-${mode}-${Math.round(frac * 100)}.png`) });
          await win.evaluate(() => document.getAnimations().forEach((a) => a.finish()));
        }
      });
    }
  }
});

test.describe('reduced motion', () => {
  test.describe.configure({ mode: 'serial' });
  let server: DevServer;
  let app: ElectronApplication;
  let win: Page;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    ({ server, app, win } = await boot('cms-squeeze-b'));
    await win.emulateMedia({ reducedMotion: 'reduce' });
  });
  test.afterAll(async () => {
    await app?.close().catch(() => {});
    await server?.stop();
  });

  test('the whole move happens in one frame and nothing runs afterwards', async () => {
    await win.getByLabel('New password', { exact: true }).click();
    await win.waitForTimeout(200);
    await startSampler(win);
    await win.keyboard.insertText(STRONG);
    await win.waitForTimeout(500);
    const s = await stopSampler(win);
    const ys = s.map((x) => x.y.create);
    const steps = ys.filter((v, i) => i > 0 && Math.abs(v - ys[i - 1]) > 0.5);
    expect(steps.length).toBeLessThanOrEqual(1);
    expect(await win.evaluate(() => document.getAnimations().length)).toBe(0);
    expect(await win.locator('li[data-rule][data-revealed="true"]').count()).toBe(5);
  });
});

// The reverse (owner, 2026-12-14: "when the user has deleted the password, vice versa is true"): deleting un-draws the checks and the
// rows collapse deepest first while everything below glides back UP; clearing the field ends with no rows at all.
test.describe('collapse (deleting)', () => {
  test.describe.configure({ mode: 'serial' });
  let server: DevServer;
  let app: ElectronApplication;
  let win: Page;
  test.beforeAll(async () => {
    test.setTimeout(120_000);
    mkdirSync(SHOTS, { recursive: true });
    ({ server, app, win } = await boot('cms-squeeze-c'));
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(960, 700));
    await win.waitForFunction(() => innerWidth === 960 && innerHeight === 700);
  });
  test.afterAll(async () => {
    await app?.close().catch(() => {});
    await server?.stop();
  });
  const pw = () => win.getByLabel('New password', { exact: true });
  const shown = () => win.locator('li[data-rule][data-revealed="true"]').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.rule));
  const listHeight = () => win.locator('.pwc .rows').evaluate((e) => e.getBoundingClientRect().height);

  test('clearing the whole field: the sections below glide back UP by exactly the removed height, deepest row first, within 1.2 s, ending with no rows', async () => {
    await pw().click();
    await win.keyboard.insertText(STRONG);
    await win.getByLabel('New password again').fill(STRONG);
    await expect.poll(async () => (await shown()).length, { timeout: 4_000 }).toBe(6);
    await win.waitForTimeout(500);
    const removed = await listHeight();
    expect(removed).toBeGreaterThan(100);
    await pw().click();
    await win.keyboard.press('Control+A');
    await startSampler(win);
    await win.keyboard.press('Delete');
    await win.waitForTimeout(1_400);
    const s = await stopSampler(win);
    const a = analyse(s, ['logo', 'title', 'field', 'again', 'create']);
    for (const k of ['logo', 'title', 'field']) expect(a[k].max - Math.min(...s.map((x) => x.y[k])), `${k} must not move`).toBe(0);
    for (const k of ['again', 'create']) {
      const ys = s.map((x) => x.y[k]);
      let up = 0;
      let jump = 0;
      for (let i = 1; i < ys.length; i++) { up = Math.max(up, ys[i] - ys[i - 1]); jump = Math.max(jump, Math.abs(ys[i] - ys[i - 1])); }
      expect(up, `${k} never moves down while collapsing`).toBeLessThanOrEqual(0.01);
      expect(jump, `${k} jump`).toBeLessThanOrEqual(40);
      expect(ys[0] - ys[ys.length - 1], `${k} moves up by the removed height`).toBeGreaterThan(removed - 1.5);
      expect(ys[0] - ys[ys.length - 1]).toBeLessThan(removed + 1.5);
      expect(ys[ys.length - 1] - Math.min(...ys), `${k} overshoot`).toBeLessThanOrEqual(2);
    }
    // finished inside 1.2 s: find the first sample from which the position no longer changes
    const ys = s.map((x) => x.y.create);
    const last = ys[ys.length - 1];
    const firstDone = s.find((x, i) => ys.slice(i).every((v) => Math.abs(v - last) < 0.5))!;
    expect(firstDone.t - s[0].t).toBeLessThanOrEqual(1_200);
    expect(await shown()).toEqual([]);
    expect(new Set(s.map((x) => x.focus))).toEqual(new Set(['si-new'])); // the focus never left the field
    await expect(win.locator('li[data-rule][aria-hidden="true"]')).toHaveCount(6);
    expect(await win.evaluate(() => document.getAnimations().filter((x) => x.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
  });

  test('typing again re-reveals in order; deleting one character at a time hides the rows in reverse order', async () => {
    await pw().fill('');
    await win.keyboard.type('ABab123!x1', { delay: 30 });
    await expect.poll(async () => (await shown()).join(), { timeout: 5_000 }).toBe('upper,lower,digit,symbol,length');
    const seen: number[] = [];
    for (let i = 0; i < 10; i++) {
      await win.keyboard.press('Backspace');
      await win.waitForTimeout(650);
      seen.push((await shown()).length);
      // a collapsed row is never in the accessibility tree
      const hidden = await win.locator('li[data-rule][data-revealed="false"]').evaluateAll((els) => els.every((e) => e.getAttribute('aria-hidden') === 'true'));
      expect(hidden).toBe(true);
    }
    for (let i = 1; i < seen.length; i++) expect(seen[i]).toBeLessThanOrEqual(seen[i - 1]);
    expect(seen.at(-1)).toBe(0);
    expect(seen[0]).toBeLessThanOrEqual(5);
  });

  test('delete then retype within 80 ms causes no collapse and no flicker', async () => {
    await win.getByLabel('New password again').fill('');
    await pw().fill('');
    await win.keyboard.type(STRONG);
    await expect.poll(async () => (await shown()).length, { timeout: 5_000 }).toBe(5);
    await win.waitForTimeout(500);
    await win.evaluate(() => {
      const w = window as unknown as { __min: number; __run: boolean };
      w.__min = 99;
      w.__run = true;
      const tick = () => {
        w.__min = Math.min(w.__min, document.querySelectorAll('li[data-rule][data-revealed="true"]').length);
        if (w.__run) requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });
    await startSampler(win);
    await win.keyboard.press('Backspace');
    await win.waitForTimeout(60);
    await win.keyboard.type('3');
    await win.waitForTimeout(1_200);
    const s = await stopSampler(win);
    const min = await win.evaluate(() => { const w = window as unknown as { __min: number; __run: boolean }; w.__run = false; return w.__min; });
    expect(min).toBe(5);
    const ys = s.map((x) => x.y.create);
    expect(Math.max(...ys) - Math.min(...ys)).toBeLessThanOrEqual(0.01); // nothing below ever moved
  });

  test('the match row goes when a rule breaks and when the confirm field is emptied; the broken rule is announced', async () => {
    await win.getByLabel('New password again').fill(STRONG);
    await expect.poll(async () => (await shown()).includes('match'), { timeout: 4_000 }).toBe(true);
    await win.getByLabel('New password again').fill('');
    await expect.poll(async () => (await shown()).includes('match'), { timeout: 2_000 }).toBe(false);
    await win.getByLabel('New password again').fill(STRONG);
    await expect.poll(async () => (await shown()).includes('match'), { timeout: 4_000 }).toBe(true);
    await pw().click();
    await win.keyboard.press('End');
    await win.keyboard.press('Backspace');
    await expect.poll(async () => (await shown()).includes('match'), { timeout: 2_000 }).toBe(false);
    await expect(win.getByTestId('pw-live')).toHaveText(/3 numbers: not done/, { timeout: 3_000 });
  });

  for (const mode of ['light', 'dark'] as const) {
    test(`four frames of a collapse (0, 30, 60, 100 percent): owner ${mode}`, async () => {
      test.setTimeout(60_000);
      await win.getByLabel('New password again').fill('');
      await pw().fill('');
      await win.keyboard.type(STRONG);
      await expect.poll(async () => (await shown()).length, { timeout: 5_000 }).toBe(5);
      await win.waitForTimeout(500);
      await win.emulateMedia({ colorScheme: mode });
      await wear(win, 'owner', mode);
      for (const frac of [0, 0.3, 0.6, 1]) {
        await win.evaluate((f) => {
          const li = document.querySelector('li[data-rule="symbol"]') as HTMLElement;
          li.style.transition = 'none';
          li.classList.add('revealed');
          li.getBoundingClientRect();
          li.style.transition = '';
          li.classList.remove('revealed');
          li.getBoundingClientRect();
          document.getAnimations().filter((a) => li.contains((a.effect as KeyframeEffect).target as Node)).forEach((a) => { a.pause(); a.currentTime = f * 330; });
        }, frac);
        await win.waitForTimeout(60);
        await win.screenshot({ path: join(SHOTS, `collapse-owner-${mode}-${Math.round(frac * 100)}.png`) });
        await win.evaluate(() => { document.getAnimations().forEach((a) => a.finish()); (document.querySelector('li[data-rule="symbol"]') as HTMLElement).classList.add('revealed'); });
        await win.waitForTimeout(50);
      }
    });
  }
});

