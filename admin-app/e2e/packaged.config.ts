// Runs specs against a PACKAGED binary (E2E_EXECUTABLE) with no shared dev server: each spec starts its own on
// E2E_FIXED_PORT, the address baked into the test build. Needs E2E_DIR (a folder for dev data and profiles).
import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: ['packaged.spec.ts', 'launch.spec.ts', 'first-run.spec.ts', 'editor.spec.ts', 'splash.spec.ts', 'packaged-screens.spec.ts'],
  timeout: 120_000,
  workers: 1,
  reporter: 'list',
});
