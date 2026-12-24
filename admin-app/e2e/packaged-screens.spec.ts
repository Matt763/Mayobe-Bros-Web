// The PACKAGED app (run with e2e/packaged.config.ts and E2E_EXECUTABLE): the owner signs in and opens Account & Security (the passkey
// card says "Not available yet", because this dev server has passkeys off) and Settings > Connections. Pictures go to E2E_SHOTS.
import { test, expect } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { launch, userDir } from './support/app';
import { signInApp } from './support/signin';
import { outboxOf } from './support/mail';
import { startDevServer } from './support/global-setup';
import { setupOwner, OWNER_EMAIL } from './support/owner';

const PW = 'lantern-orchid-basalt-47'; // made up
const BIO = 'Writes and checks guides on study, careers and small business for readers in Tanzania. Every fact is compared with an official source before it goes out.';
const SHOTS = process.env.E2E_SHOTS;

test('packaged: passkeys say Not available yet while off, and Settings > Connections opens', async () => {
  test.setTimeout(240_000);
  const server = await startDevServer(join(process.env.E2E_DIR!, 'cms-packaged-screens'));
  const outbox = outboxOf(server.dataDir);
  const owner = await setupOwner(server, { password: PW, name: 'Packaged Owner', bio: BIO });
  const app = await launch(userDir(), server.url);
  const errors: string[] = [];
  try {
    const win = await app.firstWindow();
    win.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    win.on('pageerror', (e) => errors.push(String(e)));
    await signInApp(win, OWNER_EMAIL, PW, owner, outbox);
    const nav = (name: string) => win.getByRole('navigation', { name: 'Main' }).getByRole('button', { name, exact: true });
    await nav('Account & Security').click();
    await expect(win.getByRole('heading', { name: 'Account & Security', level: 1 })).toBeVisible();
    await expect(win.getByTestId('passkeys-off')).toContainText('Not available yet');
    if (SHOTS) {
      mkdirSync(SHOTS, { recursive: true });
      await win.getByTestId('passkeys-off').scrollIntoViewIfNeeded();
      await win.screenshot({ path: join(SHOTS, 'packaged-account-passkeys-off.png') });
    }
    await nav('Settings').click();
    await expect(win.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();
    // the sections are tabs: AI tools is open first, the others open one at a time
    await expect(win.getByRole('tab')).toHaveText(['AI tools', 'Email', 'Statistics', 'Readers', 'Kept on the server']);
    for (const g of ['Claude', 'OpenAI', 'Gemini', 'Access']) await expect(win.getByRole('heading', { name: g, level: 3, exact: true })).toBeVisible();
    for (const [t, groups] of [['Email', ['Email']], ['Statistics', ['Cloudflare', 'Google Search Console']], ['Readers', ['Comments and reads server', 'IUCN Red List']]] as const) {
      await win.getByRole('tab', { name: t }).click();
      for (const g of groups) await expect(win.getByRole('heading', { name: g, level: 3 })).toBeVisible();
    }
    await win.getByRole('tab', { name: 'AI tools' }).click();
    await expect(win.getByRole('heading', { name: 'Claude', level: 3, exact: true })).toBeVisible();
    if (SHOTS) await win.screenshot({ path: join(SHOTS, 'packaged-settings-connections.png') });
    expect(errors, errors.join('\n')).toEqual([]);
  } finally {
    await app.close().catch(() => {});
    await server.stop();
  }
});
