import { defineConfig } from 'electron-vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const pkg = JSON.parse(readFileSync(here('./package.json'), 'utf8'));
const siteLib = here('../scripts/lib');
const siteCss = here('../css'); // the preview inlines css/style.css?raw
const siteImg = here('../assets/img'); // the top bar's logo (bundled into the app, served from 'self')

export default defineConfig({
  main: {
    define: { __CMS_URL__: JSON.stringify(process.env.CMS_URL ?? '') },
  },
  preload: {
    define: { __APP_VERSION__: JSON.stringify(pkg.version) },
    build: {
      // Sandboxed preloads cannot be ES modules.
      rolldownOptions: {
        input: { index: here('./src/preload/index.ts') },
        output: { format: 'cjs', entryFileNames: '[name].cjs' },
      },
    },
  },
  renderer: {
    root: here('./src/renderer'),
    resolve: { alias: { '@site': siteLib, '@sitecss': siteCss, '@siteimg': siteImg } },
    server: { fs: { allow: [here('./src/renderer'), here('./node_modules'), siteLib, siteCss, siteImg] } },
    build: { rolldownOptions: { input: here('./src/renderer/index.html') } },
    plugins: [svelte()],
  },
});
