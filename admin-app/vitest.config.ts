import { defineConfig } from 'vitest/config';

export default defineConfig({
  // the preload reads the version that electron-vite sets at build time
  define: { __APP_VERSION__: JSON.stringify('0.0.0-test') },
  test: { include: ['test/**/*.test.ts'], environment: 'node' },
});
