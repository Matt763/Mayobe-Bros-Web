// Launches the built app against the dev server from global-setup, each time with its own user-data folder (so a
// remembered session never leaks between launches unless a test reuses the folder on purpose).
import { _electron as electron, type ElectronApplication } from '@playwright/test';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

export const MAIN = fileURLToPath(new URL('../../out/main/index.js', import.meta.url));
// Only for machines whose chrome-sandbox helper is not setuid root; the app itself never turns the sandbox off.
const extra = process.env.E2E_NO_SANDBOX === '1' ? ['--no-sandbox'] : [];

export function userDir(): string {
  return mkdtempSync(join(process.env.E2E_DIR || tmpdir(), 'user-'));
}

/** `cmsUrl`: another dev server than the run's (default: the one from global-setup). */
export async function launch(dir = userDir(), cmsUrl = process.env.CMS_URL ?? ''): Promise<ElectronApplication> {
  return electron.launch({
    args: [...extra, `--user-data-dir=${dir}`, MAIN],
    env: { ...process.env, CMS_URL: cmsUrl } as Record<string, string>,
  });
}
