import { defineConfig } from 'electron-vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const pkg = JSON.parse(readFileSync(here('./package.json'), 'utf8'));
const siteLib = here('site/scripts/lib');
const siteCss = here('site/css'); // the preview inlines css/style.css?raw
const siteImg = here('site/assets/img');
const cmsSrc = here('site/cms-worker/src'); // pages-schema.js only: the page rules, one copy for the server and the app // the top bar's logo (bundled into the app, served from 'self')

export default defineConfig({
  main: {
    // __ALLOW_DEBUG__: true only in the throw-away build the packaging tests drive with Playwright (ALLOW_DEBUG_SWITCHES=1);
    // the shipped build never sets it, so the installed app quits when given a remote-debugging or inspector switch.
    define: { __APP_VERSION__: JSON.stringify(pkg.version), __CMS_URL__: JSON.stringify(process.env.CMS_URL ?? ''), __ALLOW_DEBUG__: JSON.stringify(process.env.ALLOW_DEBUG_SWITCHES === '1') },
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
    resolve: { alias: { '@site': siteLib, '@sitecss': siteCss, '@siteimg': siteImg, '@cms': cmsSrc } },
    server: { fs: { allow: [here('./src/renderer'), here('./node_modules'), siteLib, siteCss, siteImg, cmsSrc] } },
    build: { rolldownOptions: { input: here('./src/renderer/index.html') } },
    plugins: [svelte()],
  },
});
