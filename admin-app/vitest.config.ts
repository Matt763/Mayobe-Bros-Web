import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  // .svelte files compile for server rendering (svelte/server render) in the chart kit's component tests
  plugins: [svelte()],
  // the preload reads the version that electron-vite sets at build time
  define: { __APP_VERSION__: JSON.stringify('0.0.0-test') },
  // the same aliases as the renderer (electron.vite.config.ts): the site's own rules and its stylesheet
  resolve: { alias: { '@site': here('site/scripts/lib'), '@sitecss': here('site/css'), '@cms': here('site/cms-worker/src') } },
  // css: the preview inlines css/style.css?raw, which Vitest would otherwise answer with an empty string
  test: { include: ['test/**/*.test.ts'], environment: 'node', css: true },
});
