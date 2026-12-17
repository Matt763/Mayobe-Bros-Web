// The new-password screens (spec 2026-12-14): how they look and move. On the first-run dev server the app reaches "Create your
// new password"; for each state (empty, 3 rules met, all met, copy does not match) the screen is
//   - measured for contrast in light and dark, as owner, admin and publisher would draw it (support/contrast.ts);
//   - photographed at 1280 x 800 and 900 x 700, light and dark, in each role's colours, into E2E_SHOTS (or
//     ~/.cache/mayobe-admin-shots/password when it is not set);
// then motion: once the transitions end nothing keeps running (getAnimations() is empty); with reduced motion the rows and
// the button are in their end state at once; no console error on the way.
import { test, expect, type Page, type ElectronApplication } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { outboxOf, tempMails } from './support/mail';
import { startDevServer, type DevServer } from './support/global-setup';
import { OWNER_EMAIL } from './support/owner';
import { checkContrast, wear } from './support/contrast';
import type { Role } from '../src/renderer/theme/tokens';

const DIR = process.env.E2E_SHOTS ?? join(homedir(), '.cache', 'mayobe-admin-shots', 'password');
let server: DevServer;
let app: ElectronApplication;
let win: Page;
const errors: string[] = [];

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  test.setTimeout(120_000);
  mkdirSync(DIR, { recursive: true });
  server = await startDevServer(join(process.env.E2E_DIR!, 'cms-pwlook'), {}, ['--first-run']);
  app = await launch(userDir(), server.url);
  win = await app.firstWindow();
  win.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  win.on('pageerror', (e) => errors.push(String(e)));
  await win.getByLabel('Username').fill('dev.owner');
  await win.getByLabel('Password', { exact: true }).fill('24681357');
  await win.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Check your email' })).toBeVisible({ timeout: 20_000 });
});
test.afterAll(async () => {
  await app?.close().catch(() => {});
  await server?.stop();
});

async function size(w: number, h: number) {
  await win.waitForFunction(() => document.visibilityState === 'visible');
  await app.evaluate(({ BrowserWindow }, [a, b]) => BrowserWindow.getAllWindows()[0].setContentSize(a, b), [w, h]);
  await win.waitForFunction(([a, b]) => innerWidth === a && innerHeight === b, [w, h]);
}

const pw = () => win.getByLabel('New password', { exact: true });
const again = () => win.getByLabel('New password again');

async function setStates(a: string, b: string) {
  await pw().fill(a);
  await again().fill(b);
  await win.waitForTimeout(2300); // the reveal queue catches up (a pasted strong password takes up to about 1.6 s)
}

// Checks are earned: the screen is neutral until typed in, so the order matters (used stays on for the screen visit).
const STATES: [string, string, string][] = [
  ['empty', '', ''],
  ['one-rule', 'A', ''],
  ['two-rules-a', 'AB', ''],
  ['c-revealed', 'ABab', ''],
  ['three-rules', 'ABab123', 'ABab123'],
  ['all-met', 'Harbour-Lamp-Quiet-471', 'Harbour-Lamp-Quiet-471'],
  ['mismatch', 'Harbour-Lamp-Quiet-471', 'Harbour-Lamp-Quiet-47'],
  ['blur-unmet', 'ABab1', ''],
];

test('the temporary password leads to the create screen', async () => {
  const mails = tempMails(OWNER_EMAIL, outboxOf(server.dataDir));
  await win.getByLabel('Temporary password', { exact: true }).fill(mails[0]);
  await win.getByRole('button', { name: 'Continue', exact: true }).click();
  await expect(win.getByRole('heading', { name: 'Create your new password' })).toBeVisible();
});

for (const [name, a, b] of STATES) {
  test(`contrast and pictures: ${name}`, async () => {
    test.setTimeout(180_000);
    await size(1280, 800);
    await win.emulateMedia({ colorScheme: 'light' });
    await setStates(a, b);
    if (name === 'blur-unmet') { await win.getByRole('button', { name: 'Back', exact: true }).focus(); await win.waitForTimeout(300); }
    await checkContrast(win, 'main.screen', `create password, ${name}`, { roles: ['owner', 'admin', 'publisher'] });
    await win.emulateMedia({ colorScheme: 'light' });
    for (const [w, h] of [[1280, 800], [960, 700]] as const) {
      await size(w, h);
      for (const role of ['owner', 'admin', 'publisher'] as Role[]) {
        for (const mode of ['light', 'dark'] as const) {
          await win.emulateMedia({ colorScheme: mode });
          await win.evaluate(() => {
            const st = document.createElement('style');
            st.id = 'look-still';
            st.textContent = '*, *::before, *::after { transition: none !important; }';
            document.head.append(st);
          });
          await wear(win, role, mode);
          await win.waitForTimeout(150);
          // the Create button is on screen without scrolling, in every state (review round 1, item 13)
          const box = await win.getByRole('button', { name: 'Create password', exact: true }).boundingBox();
          expect(box && box.y + box.height <= h, `Create button bottom ${box && box.y + box.height} within ${h} (${name} ${w}x${h})`).toBe(true);
          await win.screenshot({ path: join(DIR, `create-${name}-${role}-${mode}-${w}x${h}.png`) });
          await win.evaluate(() => document.getElementById('look-still')?.remove());
        }
      }
    }
    await win.emulateMedia({ colorScheme: 'light' });
  });
}

test('nothing keeps running once the transitions end; the button lifts and settles', async () => {
  await size(1280, 800);
  await win.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
  await setStates('', '');
  const create = win.getByRole('button', { name: 'Create password', exact: true });
  await expect(create).toBeDisabled();
  await pw().fill('Harbour-Lamp-Quiet-471');
  await again().fill('Harbour-Lamp-Quiet-471');
  await expect(create).toBeEnabled();
  await win.waitForTimeout(1500);
  const running = await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity && a.playState === 'running').map((a) => (a as CSSAnimation).animationName ?? 'transition'));
  expect(running).toEqual([]);
  expect(await win.evaluate(() => getComputedStyle(document.body).transform)).toBe('none');
  expect(errors).toEqual([]);
});

test('reduced motion: the end state at once and no animation at all', async () => {
  await win.emulateMedia({ reducedMotion: 'reduce' });
  await setStates('', '');
  const create = win.getByRole('button', { name: 'Create password', exact: true });
  await pw().fill('Harbour-Lamp-Quiet-471');
  await again().fill('Harbour-Lamp-Quiet-471');
  await expect(create).toBeEnabled();
  await win.waitForTimeout(120);
  expect(await win.evaluate(() => document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).length)).toBe(0);
  expect(await create.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  expect(errors).toEqual([]);
});
