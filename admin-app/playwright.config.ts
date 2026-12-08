import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'e2e',
  testIgnore: 'support/**',
  globalSetup: './e2e/support/global-setup.ts',
  timeout: 90_000,
  workers: 1, // one dev server and one owner: the specs share its state and run in file order
  reporter: 'list',
});
